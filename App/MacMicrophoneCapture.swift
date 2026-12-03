@preconcurrency import AVFoundation
import Foundation

final class MacMicrophoneCapture {
    let url: URL
    let sink: Sink
    private let engine = AVAudioEngine()

    private enum ProcessingError: LocalizedError {
        case unavailable
        var errorDescription: String? {
            String(localized: "麦克风语音处理未能启动。请更换输入设备，或在设置 → 语音输入中将麦克风处理改为原声后重试。")
        }
    }

    init(processing: AppSettings.MicrophoneProcessing, captions: Bool) throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-mic-\(UUID().uuidString).wav")
        let input = engine.inputNode
        if processing != .raw {
            do { try input.setVoiceProcessingEnabled(true) }
            catch { throw ProcessingError.unavailable }
            input.isVoiceProcessingBypassed = false
            input.isVoiceProcessingAGCEnabled = processing == .speechWithGain
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
            guard input.isVoiceProcessingEnabled, !input.isVoiceProcessingBypassed,
                  input.isVoiceProcessingAGCEnabled == (processing == .speechWithGain) else {
                throw ProcessingError.unavailable
            }
        }
        let hardwareFormat = input.outputFormat(forBus: 0)
        guard hardwareFormat.sampleRate > 0, hardwareFormat.channelCount > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                  sampleRate: hardwareFormat.sampleRate, channels: 1, interleaved: false) else {
            throw CocoaError(.fileWriteUnknown)
        }
        sink = try Sink(url: url, format: format, captions: captions)
        // AVAudioEngine calls this on its audio thread.
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: format) { @Sendable [sink] buffer, _ in
            sink.ingest(buffer)
        }
        do { try engine.start() } catch {
            engine.inputNode.removeTap(onBus: 0)
            sink.close()
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    func stop() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        sink.close()
    }

    nonisolated struct Chunk: Sendable {
        let start: TimeInterval
        let samples: [Float]
    }

    nonisolated final class Sink: @unchecked Sendable {
        private let lock = NSLock()
        private var file: AVAudioFile?
        private let converter: AVAudioConverter
        private let outputFormat: AVAudioFormat
        private let captions: Bool
        private var samples: [Float] = []
        private var firstSample = 0
        private var captionRevision = 0
        private var previewEnd: Int?
        private var paused = false
        private var level: Float = 0.02
        private var failure: String?
        private var dropped = false
        private var firstBuffer: Date?

        var startedAt: Date? { lock.withLock { firstBuffer } }
        var currentLevel: Float { lock.withLock { level } }
        var captureError: String? { lock.withLock { failure } }

        init(url: URL, format: AVAudioFormat, captions: Bool = true) throws {
            self.captions = captions
            guard format.sampleRate > 0, format.channelCount > 0,
                  let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
                  let converter = AVAudioConverter(from: format, to: mono) else {
                throw CocoaError(.fileWriteUnknown)
            }
            outputFormat = mono
            self.converter = converter
            file = try AVAudioFile(forWriting: url, settings: format.settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
        }

        func ingest(_ buffer: AVAudioPCMBuffer) {
            lock.lock(); defer { lock.unlock() }
            guard !paused, let file else { return }
            do { try file.write(from: buffer) } catch {
                failure = error.localizedDescription
                return
            }
            if firstBuffer == nil, buffer.frameLength > 0 {
                firstBuffer = Date().addingTimeInterval(-Double(buffer.frameLength) / buffer.format.sampleRate)
            }
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16000 / buffer.format.sampleRate)) + 32
            guard let output = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: output, error: &error) { _, status in
                if supplied { status.pointee = .noDataNow; return nil }
                supplied = true
                status.pointee = .haveData
                return buffer
            }
            guard error == nil, let data = output.floatChannelData?[0] else {
                failure = error?.localizedDescription ?? "PCM conversion failed"
                return
            }
            let incoming = Array(UnsafeBufferPointer(start: data, count: Int(output.frameLength)))
            queueCaptions(incoming)
        }

        /// 接收已解码的 16 kHz 单声道音频，保留整个 WAV，字幕只读取自己的队列。
        func ingestMono16k(_ incoming: [Float], captions: Bool) {
            guard !incoming.isEmpty else { return }
            lock.lock(); defer { lock.unlock() }
            guard let file,
                  let buffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: AVAudioFrameCount(incoming.count)),
                  let channel = buffer.floatChannelData?[0] else { return }
            buffer.frameLength = AVAudioFrameCount(incoming.count)
            incoming.withUnsafeBufferPointer { source in
                if let baseAddress = source.baseAddress { channel.update(from: baseAddress, count: source.count) }
            }
            do { try file.write(from: buffer) } catch {
                failure = error.localizedDescription
                return
            }
            if firstBuffer == nil { firstBuffer = .now }
            queueCaptions(incoming, enabled: captions)
        }

        private func queueCaptions(_ incoming: [Float], enabled: Bool = true) {
            guard !incoming.isEmpty else { return }
            let rms = sqrt(incoming.reduce(Float(0)) { $0 + $1 * $1 } / Float(incoming.count))
            level = max(0.02, min(1, (20 * log10(max(rms, 0.00001)) + 50) / 45))
            guard enabled, captions else { return }
            samples.append(contentsOf: incoming)
            let overflow = samples.count - 24 * 16000
            if overflow > 0 {
                samples.removeFirst(overflow)
                firstSample += overflow
                dropped = true
                captionRevision += 1
                previewEnd = nil
            }
        }

        func setPaused(_ value: Bool) {
            lock.lock(); defer { lock.unlock() }
            paused = value
        }

        func status() -> (level: Float, error: String?, dropped: Bool) {
            lock.lock(); defer { lock.unlock() }
            let result = (level, failure, dropped)
            dropped = false
            return result
        }

        /// 独占队列的听写会话每次取走尚未发送的音频。
        func drainLiveSamples() -> (samples: [Float], dropped: Bool) {
            lock.withLock {
                let result = (samples, dropped)
                firstSample += samples.count
                samples = []
                dropped = false
                return result
            }
        }

        func takeChunk(final: Bool = false, maximumSeconds: Int = 12) -> Chunk? {
            let limit = maximumSeconds * 16000
            let snapshot: (start: Int, window: [Float])? = lock.withLock {
                guard samples.count >= (final ? 4800 : 32000) else { return nil }
                return (firstSample, Array(samples.prefix(limit)))
            }
            guard let (start, window) = snapshot else { return nil }
            let cut: Int
            if final { cut = window.count }
            else if let frames = BeanStore.lastPause(in: window, forced: window.count >= limit) { cut = min(window.count, frames * 320) }
            else { return nil }
            guard cut > 0 else { return nil }
            return lock.withLock {
                guard firstSample == start else { return nil }
                samples.removeFirst(cut)
                firstSample += cut
                return Chunk(start: Double(start) / 16000, samples: Array(window.prefix(cut)))
            }
        }

        struct CaptionUpdate: Sendable {
            let chunk: Chunk
            let committed: Bool
            let revision: Int
            let nextSample: Int
        }

        func captionIsCurrent(_ update: CaptionUpdate) -> Bool {
            lock.withLock { file != nil && captionRevision == update.revision && firstSample == update.nextSample }
        }

        /// Start with half a second of speech and revise after each 0.6 seconds of new audio.
        func takeCaptionUpdate(final: Bool = false, maximumSeconds: Int = 12, firstWindowSamples: Int = 8000, strideSamples: Int = 9600, requireRawSpeech: Bool = true) -> CaptionUpdate? {
            let limit = maximumSeconds * 16000
            let snapshot: (Int, Int, Int?, [Float])? = lock.withLock {
                guard samples.count >= (final ? 4800 : firstWindowSamples) else { return nil }
                return (firstSample, captionRevision, previewEnd, Array(samples.prefix(limit)))
            }
            guard let (start, revision, previousEnd, window) = snapshot else { return nil }
            let cut = final ? window.count : (window.count >= 32000
                ? BeanStore.lastPause(in: window, forced: window.count >= limit).map { min(window.count, $0 * 320) }
                : nil)
            let end = start + window.count
            if cut == nil {
                if let previousEnd, end - previousEnd < strideSamples { return nil }
                guard !requireRawSpeech || BeanStore.hasSpeech(window) else { return nil }
            }
            return lock.withLock {
                guard firstSample == start, captionRevision == revision, previewEnd == previousEnd else { return nil }
                if let cut, cut > 0 {
                    samples.removeFirst(cut)
                    firstSample += cut
                    previewEnd = nil
                    return CaptionUpdate(chunk: Chunk(start: Double(start) / 16000,
                        samples: Array(window.prefix(cut))), committed: true, revision: revision, nextSample: firstSample)
                }
                previewEnd = end
                return CaptionUpdate(chunk: Chunk(start: Double(start) / 16000, samples: window),
                    committed: false, revision: revision, nextSample: start)
            }
        }

        func close() {
            lock.lock(); defer { lock.unlock() }
            file = nil
        }
    }
}
