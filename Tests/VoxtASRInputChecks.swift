import Foundation

actor QwenASR {
    static let shared = QwenASR()
    enum Selection { case qwen }
    private var received: [[Float]] = []
    func warmUp(serverPath: String, selection: Selection) {}
    func transcribe(samples: [Float], serverPath: String, selection: Selection) throws -> String {
        received.append(samples)
        return "recognized"
    }
    func calls() -> [[Float]] { received }
    func reset() { received = [] }
}
nonisolated enum BeanStore {
    static func lastPause(in samples: [Float], forced: Bool) -> Int? { nil }
}

@main
struct VoxtASRInputChecks {
    @MainActor
    static func main() async throws {
        if CommandLine.arguments[1] == "--prepare-only" {
            let prepared = try await VoxtASRInput.prepare(URL(fileURLWithPath: CommandLine.arguments[2]), enabled: true)
            let size = try FileManager.default.attributesOfItem(atPath: prepared.path)[.size]!
            try FileManager.default.removeItem(at: prepared)
            print("PASS bounded file processing bytes=\(size)")
            return
        }
        let output = URL(fileURLWithPath: CommandLine.arguments[1])
        for path in CommandLine.arguments.dropFirst(2) {
            let original = URL(fileURLWithPath: path)
            let bytes = try Data(contentsOf: original)
            let input = try QwenASR.loadMono16k(original)
            let bypass = try await VoxtASRInput.prepare(original, enabled: false)
            precondition(bypass == original)
            let processed = try await VoxtASRInput.prepare(original, enabled: true)
            precondition(processed != original)
            let actual = try QwenASR.loadMono16k(processed)
            precondition(actual.count == input.count)
            let expectedWav: Data
            if input.count > 300 * 16000 {
                var stream = VoxtAudioProcessing.Stream()
                var samples: [Float] = []
                for at in stride(from: 0, to: input.count, by: 4096) {
                    samples += stream.process(Array(input[at..<min(at + 4096, input.count)]))
                }
                expectedWav = QwenASR.wav(samples)
                let asynchronous = try await VoxtAudioProcessing.fileAsync(input)
                precondition(asynchronous == samples)
                print("PASS long dictation asynchronous processing matches continuous stream")
            } else { expectedWav = QwenASR.wav(VoxtAudioProcessing.file(input)) }
            let actualWav = try Data(contentsOf: processed)
            precondition(actualWav == expectedWav)
            let unchanged = try Data(contentsOf: original)
            precondition(unchanged == bytes)
            try actualWav.write(to: output.appendingPathComponent("processed-" + original.lastPathComponent))
            try FileManager.default.removeItem(at: processed)
            precondition(!FileManager.default.fileExists(atPath: processed.path))
            print("PASS real file \(original.lastPathComponent) raw bytes unchanged; off returns original; on temporary WAV exact; count=\(actual.count); temporary removed")
        }
        if let longPath = CommandLine.arguments.last {
            let directory = output.appendingPathComponent("cancellation-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: directory) }
            func temporaryFiles() throws -> Set<String> {
                Set(try FileManager.default.contentsOfDirectory(atPath: directory.path).filter { $0.hasPrefix("beanpod-voxt-") })
            }
            let before = try temporaryFiles()
            let work = Task { try await VoxtASRInput.prepare(URL(fileURLWithPath: longPath), enabled: true, temporaryDirectory: directory) }
            let deadline = ContinuousClock.now + .seconds(10)
            while try temporaryFiles().isEmpty {
                precondition(ContinuousClock.now < deadline, "Processing never created its temporary WAV")
                await Task.yield()
            }
            work.cancel()
            do { _ = try await work.value; preconditionFailure("Cancelled processing returned a file") }
            catch is CancellationError {}
            let after = try temporaryFiles()
            precondition(after == before)
            print("PASS cancelled preparation throws and removes temporary WAV")
        }
        let input = (0..<33000).map { Float(sin(Double($0) * 0.08) * 0.02) }
        for enabled in [false, true] {
            await QwenASR.shared.reset()
            let session = QwenDictationStream(serverPath: "test", optimizeAudio: enabled)
            let (previews, continuation) = AsyncStream<String>.makeStream()
            try await session.open { continuation.yield($0) }
            try session.append(Array(input.prefix(16000)))
            try session.append(Array(input.dropFirst(16000)))
            for await _ in previews { break }
            continuation.finish()
            _ = try await session.finish(samples: input)
            let calls = await QwenASR.shared.calls()
            precondition(calls.count >= 2)
            var processor = VoxtAudioProcessing.Stream()
            let first = processor.process(Array(input.prefix(16000)))
            let second = processor.process(Array(input.dropFirst(16000)))
            precondition(calls.first == (enabled ? first + second : input))
            precondition(calls.last == (enabled ? VoxtAudioProcessing.file(input) : input))
            print("PASS dictation optimize=\(enabled) preview append-only; final processes complete original independently")
        }
    }
}
