import Foundation

@main
struct VoxtStreamingChecks {
    static func log(_ text: String) {
        FileHandle.standardOutput.write(Data((text + "\n").utf8))
    }

    @MainActor
    static func main() async throws {
        guard CommandLine.arguments.count >= 3 else {
            fatalError("Usage: streaming-checks audio.wav /path/to/llama-server [expected text] [repetitions]")
        }
        log("tier \(QwenASR.activeTier.rawValue), draft enabled \(QwenASR.draftEnabled), paired installed \(QwenDraftModels.installed(QwenASR.activeTier) != nil)")
        let source = try QwenASR.loadMono16k(URL(filePath: CommandLine.arguments[1]))
        let repetitions = CommandLine.arguments.count > 4 ? max(1, Int(CommandLine.arguments[4]) ?? 1) : 1
        let input = Array(repeating: source, count: repetitions).flatMap { $0 }
        let serverPath = CommandLine.arguments[2]
        let expected = CommandLine.arguments.count > 3 ? CommandLine.arguments[3] : "评审"
        let stream = QwenDictationStream(serverPath: serverPath)
        var partials: [String] = []
        var released = false
        try await stream.open {
            precondition(!released, "No preview may arrive after release")
            if !$0.isEmpty, partials.last != $0 {
                partials.append($0)
                log("partial \($0)")
            }
        }
        for index in stride(from: 0, to: input.count, by: 1600) {
            try stream.append(Array(input[index..<min(index + 1600, input.count)]))
            try await Task.sleep(for: .milliseconds(100))
        }
        precondition(!partials.isEmpty, "Expected real ASR text before release")
        if input.count > 30 * 16000 {
            precondition((partials.last ?? "").components(separatedBy: expected).count >= 4, "Long preview must retain earlier spoken sentences")
            log("PASS long preview retains confirmed prefix")
        }
        released = true
        log("release with \(partials.count) partial revisions")
        let final = try await stream.finish(samples: input)
        log("final \(final)")
        precondition(final.contains(expected), "Expected the supplied spoken phrase")
        let draftCounts = await QwenASR.shared.lastDraftCounts
        do {
            _ = try await stream.finish()
            preconditionFailure("A session must emit final only once")
        } catch { log("PASS duplicate final rejected") }
        let cancelled = QwenDictationStream(serverPath: serverPath)
        try await cancelled.open { _ in preconditionFailure("Cancelled session emitted preview") }
        try cancelled.append(input)
        cancelled.close()
        do {
            _ = try await cancelled.finish()
            preconditionFailure("Cancelled stream must not produce final output")
        } catch { log("PASS cancel prevents final output") }
        let interrupted = QwenDictationStream(serverPath: serverPath)
        var stopped = false
        try await interrupted.open { _ in precondition(!stopped, "Stale preview after cancel") }
        try interrupted.append(input)
        try await Task.sleep(for: .milliseconds(300))
        interrupted.close()
        stopped = true
        try await Task.sleep(for: .seconds(1))
        log("PASS in-flight cancellation suppresses stale preview")
        if let counts = draftCounts {
            log("draft proposed=\(counts.proposed) accepted=\(counts.accepted)")
            precondition(counts.proposed > 0 && counts.accepted > 0, "Paired draft must be exercised")
        } else { preconditionFailure("Draft timings missing") }
        await QwenASR.shared.stop()
        log("PASS native llama.cpp streaming, final, cancellation")
    }
}
