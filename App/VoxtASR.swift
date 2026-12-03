import Foundation

@MainActor
final class QwenDictationStream {
    private enum State { case new, listening, finishing, closed }
    private var state: State = .new
    private let serverPath: String
    private let optimizeAudio: Bool
    private var audioProcessor = VoxtAudioProcessing.Stream()
    private var samples: [Float] = []
    private var preview: Task<Void, Never>?
    private var onPartial: ((String) -> Void)?

    init(serverPath: String, optimizeAudio: Bool = false) {
        self.serverPath = serverPath
        self.optimizeAudio = optimizeAudio
    }

    func open(onPartial: @escaping (String) -> Void) async throws {
        guard state == .new else { throw CancellationError() }
        state = .listening
        self.onPartial = onPartial
        await QwenASR.shared.warmUp(serverPath: serverPath, selection: .qwen)
        try Task.checkCancellation()
        guard state == .listening else { throw CancellationError() }
        preview = Task { [weak self] in
            guard let self else { return }
            var decodedCount = 0
            var confirmedSamples = 0
            var confirmedText = ""
            while state == .listening, !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(250))
                    guard samples.count - decodedCount >= 16000 else { continue }
                    let available = samples.count - confirmedSamples
                    let commitsSegment = available >= 28 * 16000
                    let end = commitsSegment ? confirmedSamples + 24 * 16000 : samples.count
                    decodedCount = end
                    // Freeze completed segments while revising only a bounded tail.
                    let window = Array(samples[confirmedSamples..<end])
                    let text = try await QwenASR.shared.transcribe(samples: window, serverPath: serverPath, selection: .qwen)
                    guard state == .listening, !Task.isCancelled else { return }
                    let joined = confirmedText + text
                    if !joined.isEmpty { self.onPartial?(joined) }
                    if commitsSegment {
                        confirmedSamples = end
                        confirmedText = joined
                    }
                } catch {
                    if Task.isCancelled { return }
                }
            }
        }
    }

    func append(_ audio: [Float]) throws {
        guard state == .listening else { throw CancellationError() }
        samples.append(contentsOf: optimizeAudio ? audioProcessor.process(audio) : audio)
    }

    func finish(samples recording: [Float]? = nil) async throws -> String {
        guard state == .listening else { throw CancellationError() }
        state = .finishing
        preview?.cancel()
        await preview?.value
        try Task.checkCancellation()
        guard state == .finishing else { throw CancellationError() }
        defer { close() }
        let finalSamples: [Float]
        if let recording {
            finalSamples = optimizeAudio ? try await VoxtAudioProcessing.fileAsync(recording) : recording
        } else { finalSamples = samples }
        try Task.checkCancellation()
        guard state == .finishing else { throw CancellationError() }
        let text = try await QwenASR.shared.transcribe(samples: finalSamples, serverPath: serverPath, selection: .qwen)
        try Task.checkCancellation()
        guard state == .finishing else { throw CancellationError() }
        return text
    }

    func close() {
        state = .closed
        preview?.cancel()
        onPartial = nil
        samples = []
    }
}
