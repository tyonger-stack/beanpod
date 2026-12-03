import Foundation

struct LLMConfig: Sendable { let local: Bool }
enum AppSettings {
    enum TranscriptAssist: Sendable { case off, local, analysis }
}
struct Vocabulary { let wrong: String; let right: String }
struct Settings {
    let vocabulary = [Vocabulary(wrong: "密和", right: "密盒"), Vocabulary(wrong: "不相关", right: "不要发")]
    let llamaServerPath = ""
    let localAnalysisModel = "local"
}
@MainActor final class BeanStore {
    let settings = Settings()
    var analysisCalls = 0
    func withLLM<T: Sendable>(_ work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        analysisCalls += 1
        return try await work(LLMConfig(local: false))
    }
}
actor LocalLLM {
    static let shared = LocalLLM()
    var calls = 0
    func withRunning<T: Sendable>(serverPath: String, selection: String, work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        calls += 1
        return try await work(LLMConfig(local: true))
    }
}
actor Responses {
    static let shared = Responses()
    var delay = false
    var fail = false
    var systems: [String] = []
    func configure(delay: Bool = false, fail: Bool = false) { self.delay = delay; self.fail = fail }
    func reply(system: String, user: String) async throws -> String {
        systems.append(system)
        if delay { try await Task.sleep(for: .seconds(2)) }
        if fail { throw URLError(.cannotConnectToHost) }
        return user
    }
}
enum Analyzer {
    static func chat(_ config: LLMConfig, system: String, user: String, json: Bool, maxTokens: Int?) async throws -> String {
        try await Responses.shared.reply(system: system, user: user)
    }
}
@main struct Checks {
    @MainActor static func main() async throws {
        let input = [TranscriptCorrection.Line(index: 3, text: "密和今天收入123.5元")]
        func validate(_ text: String) -> [Int: String] { TranscriptCorrection.validate(text, against: input) }
        precondition(validate(#"{"lines":[{"index":3,"text":"密盒今天收入123.5元。"}]}"#)[3] != nil)
        for invalid in [#"{"lines":[{"index":3,"text":"密盒今天收入123.6元。"}]}"#,
                        #"{"lines":[{"index":4,"text":"密盒今天收入123.5元。"}]}"#,
                        #"{"lines":[{"index":3,"text":""}]}"#,
                        #"{"lines":[{"index":3,"text":"以下是密盒今天收入123.5元。"}]}"#,
                        "Here is the answer", #"{"lines":[]}"#] {
            precondition(validate(invalid).isEmpty)
        }
        precondition(validate(#"{"lines":[{"index":3,"text":"密盒今天收入123.5元。","extra":true}]}"#).isEmpty)
        let negative = [TranscriptCorrection.Line(index: 0, text: "今天不要发货")]
        precondition(TranscriptCorrection.validate(#"{"lines":[{"index":0,"text":"今天要发货。"}]}"#, against: negative).isEmpty)
        precondition(TranscriptCorrection.validate(#"{"lines":[{"index":0,"text":"今天不要发货"}]}"#, against: negative).isEmpty)
        let lines = Array(repeating: String(repeating: "测试", count: 100), count: 30) + [String(repeating: "大", count: 4000)]
        let batches = TranscriptCorrection.batches(lines, eligible: lines.map { _ in true })
        precondition(batches.flatMap { $0 }.count == 30)
        for batch in batches {
            precondition(batch.count <= 12)
            let encoded = try JSONEncoder().encode(TranscriptCorrection.Reply(lines: batch))
            precondition(encoded.count <= 3200)
        }
        precondition(TranscriptCorrection.batches(["manual", "raw"], eligible: [false, true]).first?.first?.index == 1)
        print("PASS strict indexed JSON, numeric preservation, empty/explanatory rejection, UTF-8/line limits, manual-clean eligibility")
        let store = BeanStore()
        let off = try await store.assistTranscript(["密和"], mode: .off, seconds: 1)
        precondition(off.isEmpty && store.analysisCalls == 0)
        let vocabularyResult = try await store.assistTranscript(["密和"], mode: .local, seconds: 1)
        precondition(vocabularyResult[0] == "密盒")
        precondition(store.analysisCalls == 0)
        let localCalls = await LocalLLM.shared.calls
        precondition(localCalls == 1)
        _ = try await store.assistTranscript(["密和"], mode: .analysis, seconds: 1)
        precondition(store.analysisCalls == 1)
        let systems = await Responses.shared.systems
        precondition(systems.allSatisfy { $0.contains("密和 → 密盒") && !$0.contains("不相关") })
        await Responses.shared.configure(fail: true)
        let failed = try await store.assistTranscript(["raw"], mode: .local, seconds: 1)
        precondition(failed.isEmpty && store.analysisCalls == 1)
        let fallback = try await store.assistTranscript(["密和"], mode: .local, seconds: 1)
        precondition(fallback[0] == "密盒")
        await Responses.shared.configure(delay: true)
        let start = ContinuousClock.now
        let timed = try await store.assistTranscript(["raw"], mode: .analysis, seconds: 0.05)
        precondition(timed.isEmpty && start.duration(to: .now) < .seconds(1))
        let task = Task { try await store.assistTranscript(["raw"], mode: .local, seconds: 1) }
        try await Task.sleep(for: .milliseconds(10))
        task.cancel()
        do { _ = try await task.value; fatalError("Cancellation swallowed") } catch is CancellationError {}
        print("PASS off, local without analysis fallback, analysis route, relevant vocabulary, fail-open, cooperative total deadline, user cancellation")
    }
}
