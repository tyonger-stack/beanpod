import Foundation

struct LLMConfig: Sendable {}
enum AppSettings { enum TranscriptAssist: Sendable { case off, local, analysis } }
struct Vocabulary { let wrong: String; let right: String }
struct Settings {
    var liveTranscriptAssist = true
    var transcriptAssist = AppSettings.TranscriptAssist.analysis
    var vocabulary: [Vocabulary] = []
    var llamaServerPath = ""
    var localAnalysisModel = ""
}
struct Segment { let id: Double; let start: Double; let text: String }
@MainActor final class BeanStore {
    var settings = Settings()
    var liveAssistCursor = 0
    var liveAssistVisible = false
    var liveAssist = LiveTranscriptAssistState()
    var liveAssistTask: Task<Void, Never>?
    var liveSegments: [Segment] = []
    var calls = 0
    func withLLM<T: Sendable>(_ work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        calls += 1
        return try await work(LLMConfig())
    }
}
actor LocalLLM {
    static let shared = LocalLLM()
    func withRunning<T: Sendable>(serverPath: String, selection: String, work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        try await work(LLMConfig())
    }
}
enum Analyzer {
    static func chat(_ config: LLMConfig, system: String, user: String, json: Bool, maxTokens: Int) async throws -> String {
        if user.contains("SLOW_TEST") { try await Task.sleep(for: .seconds(30)) }
        if user.contains("FAIL_TEST") { throw NSError(domain: "test", code: 1) }
        try await Task.sleep(for: .milliseconds(30))
        return #"{"lines":[{"index":0,"text":"我们今天讨论项目。"}]}"#
    }
}
@main struct Checks {
    @MainActor static func main() async {
        var state = LiveTranscriptAssistState()
        let raw = "我们今天讨论项目"
        state.append(id: 0, start: 0, source: raw)
        assert(state.captions[0].source == raw && state.captions[0].correction == nil)
        let first = state.next()!
        assert(state.next() == nil)
        state.complete(first, response: #"{"lines":[{"index":0,"text":"我们今天讨论项目。"}]}"#)
        assert(state.captions[0].correction == raw + "。" && state.captions[0].phase == .draft)
        state.append(id: 2, start: 2, source: "下一句")
        let revision = state.next()!
        assert(revision.id == 0 && revision.revision && revision.context == "下一句")
        state.complete(revision, response: #"{"lines":[{"index":0,"text":"我们今天讨论项目！"}]}"#)
        assert(state.captions[0].phase == .confirmed && state.captions[0].attempts == 2)
        let frozen = state.captions[0].correction
        state.complete(first, response: #"{"lines":[{"index":0,"text":"我们今天讨论项目？"}]}"#)
        assert(state.captions[0].correction == frozen && state.captions[0].source == raw)
        let stale = state.next()!
        state.reset()
        state.append(id: 2, start: 2, source: "新录音")
        state.complete(stale, response: #"{"lines":[{"index":0,"text":"下一句。"}]}"#)
        assert(state.captions[0].correction == nil)
        for i in 3...100 { state.append(id: Double(i), start: Double(i), source: raw) }
        assert(state.captions.filter { $0.phase != .confirmed }.count == 2)
        let delayed = state.next()!
        state.append(id: 101, start: 101, source: raw)
        state.complete(delayed, response: #"{"lines":[{"index":0,"text":"我们今天讨论项目。"}]}"#)
        assert(state.captions.first { $0.id == delayed.id }!.correction == nil)
        assert(LiveTranscriptAssistState.parse(#"{"lines":[{"index":0,"text":"不要支付30元"}]}"#, source: "不要支付20元") == nil)
        assert(LiveTranscriptAssistState.parse(#"{"lines":[{"index":0,"text":"要支付20元"}]}"#, source: "不要支付20元") == nil)
        assert(LiveTranscriptAssistState.parse(#"{"lines":[{"index":0,"text":"原句。"}],"extra":true}"#, source: "原句") == nil)
        var retry = LiveTranscriptAssistState()
        retry.append(id: 0, start: 0, source: raw)
        let failedFirst = retry.next()!
        retry.complete(failedFirst, response: nil)
        assert(retry.next() == nil)
        retry.append(id: 1, start: 1, source: "后文")
        let retried = retry.next()!
        assert(retried.id == 0 && retried.revision)
        retry.complete(retried, response: nil)
        assert(retry.captions[0].phase == .confirmed && retry.captions[0].attempts == 2)
        print("PASS failed initial request receives one contextual retry")
        print("PASS immediate raw; one in flight; one contextual revision; confirmed history immutable; stale session ignored; queue bounded; numeric/negation/strict JSON rejection")
        let store = BeanStore()
        store.liveSegments = [.init(id: 0, start: 0, text: raw)]
        store.setLiveTranscriptAssistVisible(true)
        assert(store.liveAssist.captions[0].source == raw)
        try? await Task.sleep(for: .milliseconds(100))
        assert(store.liveAssist.captions[0].correction == raw + "。")
        store.setLiveTranscriptAssistVisible(false)
        assert(store.liveAssistTask == nil && store.liveAssist.captions[0].phase == .confirmed)
        let disabled = BeanStore()
        disabled.settings.liveTranscriptAssist = false
        disabled.liveSegments = store.liveSegments
        disabled.setLiveTranscriptAssistVisible(true)
        assert(disabled.calls == 0)
        let cancelled = BeanStore()
        cancelled.liveSegments = store.liveSegments
        cancelled.setLiveTranscriptAssistVisible(true)
        try? await Task.sleep(for: .milliseconds(5))
        cancelled.setLiveTranscriptAssistVisible(false)
        try? await Task.sleep(for: .milliseconds(80))
        assert(cancelled.liveAssist.captions[0].correction == nil)
        let local = BeanStore()
        local.settings.transcriptAssist = .local
        local.liveSegments = store.liveSegments
        local.setLiveTranscriptAssistVisible(true)
        try? await Task.sleep(for: .milliseconds(80))
        assert(local.calls == 0 && local.liveAssist.captions[0].correction == raw + "。")
        let failed = BeanStore()
        failed.liveSegments = [.init(id: 0, start: 0, text: "FAIL_TEST")]
        failed.setLiveTranscriptAssistVisible(true)
        try? await Task.sleep(for: .milliseconds(80))
        assert(failed.liveAssist.captions[0].source == "FAIL_TEST" && failed.liveAssist.captions[0].correction == nil)
        assert(failed.liveAssistTask == nil)
        let slow = BeanStore()
        slow.liveSegments = [.init(id: 0, start: 0, text: "SLOW_TEST")]
        slow.setLiveTranscriptAssistVisible(true)
        let deadline = ContinuousClock.now.advanced(by: .seconds(12))
        while slow.liveAssistTask != nil && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        assert(slow.liveAssistTask == nil && slow.liveAssist.captions[0].correction == nil)
        print("PASS 8-second deadline cancels cooperative transport and preserves raw")
        print("PASS cancellation in flight ignores late output; local route uses no analysis calls; model failure preserves source")
        print("PASS production integration consumes raw, applies validated correction, hide cancels/freezes, disabled sends zero requests")
    }
}
