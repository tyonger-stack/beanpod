@preconcurrency import AVFoundation
import Foundation

nonisolated enum VoxtASRInput {
    static func prepare(_ original: URL, enabled: Bool, temporaryDirectory: URL = FileManager.default.temporaryDirectory) async throws -> URL {
        guard enabled else { return original }
        let worker = Task.detached {
            let temporary = temporaryDirectory
                .appendingPathComponent("beanpod-voxt-\(UUID().uuidString).wav")
            do {
                try Task.checkCancellation()
                let source = try AVAudioFile(forReading: original)
                if Double(source.length) / source.processingFormat.sampleRate > 300 {
                    try streamFile(source, to: temporary)
                } else {
                    let samples = try QwenASR.loadMono16k(original)
                    try Task.checkCancellation()
                    let processed = VoxtAudioProcessing.file(samples)
                    try Task.checkCancellation()
                    try QwenASR.wav(processed).write(to: temporary, options: .atomic)
                }
                try Task.checkCancellation()
                return temporary
            } catch {
                try? FileManager.default.removeItem(at: temporary)
                throw error
            }
        }
        return try await withTaskCancellationHandler {
            let temporary = try await worker.value
            if Task.isCancelled {
                try? FileManager.default.removeItem(at: temporary)
                throw CancellationError()
            }
            return temporary
        } onCancel: { worker.cancel() }
    }

    // Long files use Voxt's continuous stream leveler to bound memory. This
    // follows speech over time instead of selecting one gain for the file.
    private static func streamFile(_ source: AVAudioFile, to url: URL) throws {
        guard let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: source.processingFormat, to: target),
              let input = AVAudioPCMBuffer(pcmFormat: source.processingFormat, frameCapacity: 8192),
              let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: 4096) else { throw ASRError.badAudio }
        try QwenASR.wav([]).write(to: url)
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        try handle.seekToEnd()
        var processor = VoxtAudioProcessing.Stream()
        var sampleCount = 0
        var ended = false
        while !ended {
            try Task.checkCancellation()
            var conversionError: NSError?
            nonisolated(unsafe) var readError: Error?
            let status = converter.convert(to: output, error: &conversionError) { _, status in
                do {
                    try Task.checkCancellation()
                    if source.framePosition >= source.length { status.pointee = .endOfStream; return nil }
                    try source.read(into: input)
                    guard input.frameLength > 0 else { status.pointee = .endOfStream; return nil }
                    status.pointee = .haveData
                    return input
                } catch {
                    readError = error
                    status.pointee = .endOfStream
                    return nil
                }
            }
            if let readError { throw readError }
            if let conversionError { throw conversionError }
            guard status != .error, let channel = output.floatChannelData?[0] else { throw ASRError.badAudio }
            let count = Int(output.frameLength)
            if count > 0 {
                let samples = Array(UnsafeBufferPointer(start: channel, count: count))
                let processed = processor.process(samples)
                try handle.write(contentsOf: QwenASR.wav(processed).dropFirst(44))
                sampleCount += processed.count
            }
            ended = status == .endOfStream
            if count == 0 && !ended { throw ASRError.badAudio }
        }
        guard sampleCount <= (Int(UInt32.max) - 36) / 2 else { throw ASRError.badAudio }
        func size(_ value: Int, at offset: UInt64) throws {
            var value = UInt32(value).littleEndian
            try handle.seek(toOffset: offset)
            try withUnsafeBytes(of: &value) { try handle.write(contentsOf: $0) }
        }
        try size(sampleCount * 2 + 36, at: 4)
        try size(sampleCount * 2, at: 40)
    }
}
