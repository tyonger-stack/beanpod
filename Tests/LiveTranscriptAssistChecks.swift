import Foundation

struct LLMConfig: Sendable { var model = "测试云端" }
enum AppSettings { enum TranscriptAssist: Sendable { case off, local, analysis } }
struct Vocabulary { let wrong: String; let right: String }
struct Settings {
    var liveTranscriptAssist = true
    var transcriptAssist = AppSettings.TranscriptAssist.analysis
    var vocabulary: [Vocabulary] = []
    var llamaServerPath = ""
    var localAnalysisModel = ""
}
struct Segment: Equatable, Sendable {
    let start: TimeInterval
    let text: String
    var speaker: Int? = nil
    var id: TimeInterval { start }
}
func stripFillers(_ text: String) -> String { text }

@MainActor final class BeanStore {
    var settings = Settings()
    var liveAssistCursor = 0
    var liveAssistVisible = false
    var liveAssist = LiveTranscriptAssistState()
    var liveAssistTask: Task<Void, Never>?
    var liveSegments: [Segment] = [] { didSet { syncLiveTranscriptAssist() } }
    var calls = 0

    func withLLM<T: Sendable>(_ work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        calls += 1
        return try await work(LLMConfig())
    }
}

actor LocalLLM {
    static let shared = LocalLLM()
    func withRunning<T: Sendable>(serverPath: String, selection: String,
                                  work: @Sendable (LLMConfig) async throws -> T) async throws -> T {
        try await work(LLMConfig(model: "测试本机"))
    }
}

enum Analyzer {
    static func chat(_ config: LLMConfig, system: String, user: String, json: Bool, maxTokens: Int) async throws -> String {
        if user.contains("SLOW_TEST") { try await Task.sleep(for: .seconds(30)) }
        if user.contains("FAIL_TEST") { throw NSError(domain: "test", code: 1) }
        try await Task.sleep(for: .milliseconds(30))
        if user.contains("在干嘛呢") {
            return #"{"lines":[{"index":0,"text":"你现在","join_previous":false},{"index":1,"text":"在干嘛呢？","join_previous":true}]}"#
        }
        return #"{"lines":[{"index":0,"text":"你现在？","join_previous":false}]}"#
    }
}

@main struct Checks {
    typealias State = LiveTranscriptAssistState
    static let first = Segment(start: 5, text: "你现在？", speaker: 0)
    static let second = Segment(start: 7, text: "呃，在干嘛呢？", speaker: 0)
    static let joined = State.ModelReply(
        text: #"{"lines":[{"index":0,"text":"你现在","join_previous":false},{"index":1,"text":"在干嘛呢？","join_previous":true}]}"#,
        model: "测试云端"
    )
    static let negativeFirst = Segment(start: 22, text: "还挺讨厌的，今天不是。", speaker: 0)
    static let negativeSecond = Segment(start: 24, text: "特别满意，对今天的工作。", speaker: 0)
    static let negativeText = "还挺讨厌的，今天不是特别满意，对今天的工作。"

    static func rows(_ state: State, _ segments: [Segment], provisional: Segment? = nil,
                     revising: Bool = true, latestOnly: Bool = false) -> [State.DisplayRow] {
        state.displayRows(segments, provisional: provisional, revising: revising, tidy: false, latestOnly: latestOnly)
    }

    static func groupingChecks() throws {
        var state = State()
        state.append(first)
        assert(rows(state, [first]).first?.text == first.text)
        let initial = state.next()!
        assert(initial.sources == [first] && state.next() == nil)
        state.append(second)
        assert(rows(state, [first, second]).count == 2)
        state.complete(initial, response: nil)
        let contextual = state.next()!
        assert(contextual.sources == [first, second])
        let json = try JSONSerialization.jsonObject(with: Data(contextual.input().utf8)) as! [String: Any]
        let inputs = json["lines"] as! [[String: Any]]
        assert(inputs[0]["can_join_previous"] as? Bool == false)
        assert(inputs[1]["can_join_previous"] as? Bool == true)
        state.complete(contextual, response: joined)
        let sources = [first, second]
        let display = rows(state, sources)
        assert(display.count == 1 && display[0].text == "你现在在干嘛呢？")
        assert(display[0].sources == sources && display[0].model == "测试云端")
        assert(rows(state, sources, revising: false).map(\.text) == sources.map(\.text))
        assert(rows(state, sources, latestOnly: true)[0].sources == sources)
        let provisional = Segment(start: 9, text: "我刚才")
        assert(rows(state, sources, provisional: provisional).last?.sources == [provisional])
        assert(rows(state, sources, provisional: second).count == 1)

        let newer = (0..<3).map { Segment(start: 9 + Double($0) * 2, text: "新句子 \($0)") }
        newer.forEach { state.append($0) }
        let newWindow = state.next()!
        state.complete(newWindow, response: nil)
        state.append(Segment(start: 15, text: "后续"))
        if let followUp = state.next() { state.complete(followUp, response: nil) }
        let retained = rows(state, sources + newer).first!
        assert(retained.phase == .confirmed, "older joined row must remain confirmed, got \(String(describing: retained.phase))")
        assert(retained.sources == sources, "older joined row must remain whole")

        state.append(Segment(start: 20, text: "未完成"))
        let stale = state.next()!
        state.reset()
        sources.forEach { state.append($0) }
        state.complete(stale, response: joined)
        assert(rows(state, sources).map(\.text) == sources.map(\.text))
        print("PASS raw now, adjacent repair, original times, consistent display, stable group, stale-session rejection")
    }

    static func rejects(_ sources: [Segment], _ reply: String) {
        var state = State()
        sources.forEach { state.append($0) }
        state.complete(state.next()!, response: .init(text: reply, model: "测试云端"))
        assert(rows(state, sources).map(\.text) == sources.map(\.text))
        assert(rows(state, sources).allSatisfy { $0.model == nil })
    }

    static func negativeBoundaryChecks() {
        let sources = [negativeFirst, negativeSecond]
        let malformed = #"{"lines":[{"index":0,"text":"还挺讨厌的，今天不是。","join_previous":false},{"index":1,"text":"特别满意，对今天的工作。","join_previous":true}],"extra":true}"#
        let noOp = #"{"lines":[{"index":0,"text":"还挺讨厌的，今天不是。","join_previous":false},{"index":1,"text":"特别满意，对今天的工作。","join_previous":false}]}"#
        let responses: [State.ModelReply?] = [nil, .init(text: malformed, model: "测试云端"), .init(text: noOp, model: "测试云端")]
        for response in responses {
            var state = State()
            sources.forEach { state.append($0) }
            state.complete(state.next()!, response: response)
            let full = rows(state, sources)
            let latest = rows(state, sources, latestOnly: true)
            assert(full.count == 1 && full[0].text == negativeText)
            assert(latest.count == 1 && latest[0].text == negativeText)
            assert(full[0].sources == sources && latest[0].sources == sources)
            assert(full[0].model == nil && latest[0].model == nil)
            let raw = rows(state, sources, revising: false)
            assert(raw.map(\.text) == sources.map(\.text))
            assert(raw.map { $0.sources[0].start } == [22, 24])
            let provisional = rows(State(), [negativeFirst], provisional: negativeSecond)
            assert(provisional.count == 1 && provisional[0].text == negativeText)
            assert(provisional[0].sources == sources && provisional[0].model == nil)
        }

        var modelState = State()
        sources.forEach { modelState.append($0) }
        let retainedPunctuation = #"{"lines":[{"index":0,"text":"还挺讨厌的，今天不是。","join_previous":false},{"index":1,"text":"特别满意，对今天的工作。","join_previous":true}]}"#
        modelState.complete(modelState.next()!, response: .init(text: retainedPunctuation, model: "测试云端"))
        let modelRow = rows(modelState, sources)[0]
        assert(modelRow.text == negativeText && modelRow.model == "测试云端")

        var earlyEdit = State()
        earlyEdit.append(negativeFirst)
        let beforeContinuation = #"{"lines":[{"index":0,"text":"还挺讨厌的，今天不是的。","join_previous":false}]}"#
        earlyEdit.complete(earlyEdit.next()!, response: .init(text: beforeContinuation, model: "测试云端"))
        assert(rows(earlyEdit, [negativeFirst])[0].text.hasSuffix("不是的。"))
        let preview = rows(earlyEdit, [negativeFirst], provisional: negativeSecond)
        assert(preview.count == 1 && preview[0].text == negativeText && preview[0].model == nil,
               "later speech must supersede a premature rewrite that changed the negative boundary")
        earlyEdit.append(negativeSecond)
        earlyEdit.complete(earlyEdit.next()!, response: nil)
        assert(rows(earlyEdit, sources)[0].text == negativeText)

        let similar = [Segment(start: 12, text: "我最近并不。"), Segment(start: 14, text: "非常认可这个做法。")]
        assert(rows(State(), similar).map(\.text) == ["我最近并不非常认可这个做法。"])
        let answer = [Segment(start: 20, text: "今天也是你值班吗？"),
                      Segment(start: 22, text: "今天不是。"), negativeSecond]
        assert(rows(State(), answer).map(\.text) == answer.map(\.text))

        let counterexamples: [[Segment]] = [
            [Segment(start: 22, text: "不是。", speaker: 0), negativeSecond],
            [Segment(start: 30, text: "你满意吗？", speaker: 0), Segment(start: 32, text: "我很满意。", speaker: 0)],
            [negativeFirst, Segment(start: 24, text: negativeSecond.text, speaker: 1)],
            [negativeFirst, Segment(start: 38, text: negativeSecond.text, speaker: 0)],
            [Segment(start: 50, text: "特别满意。", speaker: 0), Segment(start: 52, text: "对今天的工作。", speaker: 0)],
            [Segment(start: 22, text: "还挺讨厌的，今天不。", speaker: 0), negativeSecond],
            [Segment(start: 70, text: "我不是。", speaker: 0), Segment(start: 72, text: "很好，我们继续。", speaker: 0)],
            [negativeFirst, Segment(start: 24, text: "特别好。", speaker: 0)],
            [negativeFirst, Segment(start: 24, text: "特别满意的是昨天。", speaker: 0)]
        ]
        for pair in counterexamples {
            var state = State()
            pair.forEach { state.append($0) }
            state.complete(state.next()!, response: nil)
            assert(rows(state, pair).count == 2)
        }
        print("PASS negative boundary local merge, raw times, provisional parity, model proof and counterexamples")
    }

    static func requestQueueChecks() {
        let segments = [negativeFirst, negativeSecond, Segment(start: 38, text: "今天的安排。", speaker: 0),
                        Segment(start: 40, text: "先开会。", speaker: 0), Segment(start: 43, text: "再写记录。", speaker: 0)]
        var state = State()
        state.append(segments[0])
        let held = state.next()!
        segments.dropFirst().forEach { state.append($0) }
        var requests = [held]
        state.complete(held, response: nil)
        while let request = state.next() {
            requests.append(request)
            state.complete(request, response: nil)
        }
        let adjacentPairs = Set(requests.flatMap { request in
            zip(request.sources, request.sources.dropFirst()).compactMap { left, right in
                State.Request.canJoin(left, right) ? "\(left.start)-\(right.start)" : nil
            }
        })
        assert(adjacentPairs.isSuperset(of: ["22.0-24.0", "38.0-40.0", "40.0-43.0"]))
        assert(!adjacentPairs.contains("24.0-38.0"))
        let display = rows(state, segments)
        assert(display.count == 4 && display[0].sources == [segments[0], segments[1]])
        assert(display.dropFirst().allSatisfy { $0.sources.count == 1 })

        var overlong = State()
        let huge = Segment(start: 100, text: String(repeating: "长", count: 3301))
        let afterHuge = Segment(start: 102, text: "尾句。")
        overlong.append(huge)
        overlong.append(afterHuge)
        let tailRequest = overlong.next()!
        assert(tailRequest.sources == [afterHuge])
        overlong.complete(tailRequest, response: nil)
        assert(overlong.next() == nil)
        print("PASS held 22 request, later eligible boundaries, independent questions and finite queue")
    }

    static func validationChecks() {
        rejects([first, Segment(start: 16, text: second.text, speaker: 0)], joined.text)
        rejects([first, Segment(start: 7, text: second.text, speaker: 1)], joined.text)
        rejects([first, second], #"{"lines":[{"index":1,"text":"在干嘛呢？","join_previous":true},{"index":0,"text":"你现在","join_previous":false}]}"#)
        rejects([first, second], #"{"lines":[{"index":0,"text":"你现在","join_previous":false}],"extra":true}"#)
        rejects([first, second], #"{"lines":[{"index":0,"text":"你现在","join_previous":false},{"index":1,"text":"","join_previous":true}]}"#)
        rejects([first, second], #"{"lines":[{"index":0,"text":"你现在","join_previous":false},{"index":1,"text":"在干嘛呢？","join_previous":1}]}"#)

        let payment = Segment(start: 2, text: "不要支付20元")
        rejects([payment], #"{"lines":[{"index":0,"text":"不要支付30元","join_previous":false}]}"#)
        rejects([payment], #"{"lines":[{"index":0,"text":"要支付20元","join_previous":false}]}"#)
        rejects([first, Segment(start: 7, text: "沿用这份"), Segment(start: 9, text: "新材料。", speaker: 1)],
                #"{"lines":[{"index":0,"text":"你现在","join_previous":false},{"index":1,"text":"沿用这份","join_previous":true},{"index":2,"text":"新材料。","join_previous":true}]}"#)

        var english = State()
        let sentence = [Segment(start: 2, text: "Please send"), Segment(start: 4, text: "the report.")]
        sentence.forEach { english.append($0) }
        english.complete(english.next()!, response: .init(
            text: #"{"lines":[{"index":0,"text":"Please send","join_previous":false},{"index":1,"text":"the report.","join_previous":true}]}"#,
            model: "测试云端"
        ))
        assert(rows(english, sentence)[0].text == "Please send the report.")
        print("PASS conservative edits, exact reply, boundary protection and English spacing")
    }

    @MainActor static func waitForWork(_ store: BeanStore, seconds: Double = 1) async {
        let deadline = ContinuousClock.now.advanced(by: .seconds(seconds))
        while store.liveAssistTask != nil && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(20))
        }
        assert(store.liveAssistTask == nil)
    }

    @MainActor static func main() async throws {
        try groupingChecks()
        negativeBoundaryChecks()
        requestQueueChecks()
        validationChecks()

        let store = BeanStore()
        store.setLiveTranscriptAssistVisible(true)
        store.liveSegments = [first]
        await waitForWork(store)
        store.liveSegments.append(second)
        await waitForWork(store)
        assert(store.calls == 2 && rows(store.liveAssist, store.liveSegments)[0].text == "你现在在干嘛呢？")
        store.setLiveTranscriptAssistVisible(false)
        assert(rows(store.liveAssist, store.liveSegments)[0].phase == .confirmed)

        let disabled = BeanStore()
        disabled.settings.liveTranscriptAssist = false
        disabled.liveSegments = [negativeFirst, negativeSecond]
        disabled.setLiveTranscriptAssistVisible(true)
        assert(disabled.calls == 0)
        assert(rows(disabled.liveAssist, disabled.liveSegments, revising: false).map(\.text) ==
               [negativeFirst.text, negativeSecond.text])

        let local = BeanStore()
        local.settings.transcriptAssist = .local
        local.liveSegments = [first, second]
        local.setLiveTranscriptAssistVisible(true)
        await waitForWork(local)
        assert(local.calls == 0 && rows(local.liveAssist, local.liveSegments)[0].model == "测试本机")

        let cancelled = BeanStore()
        cancelled.liveSegments = [first, second]
        cancelled.setLiveTranscriptAssistVisible(true)
        try? await Task.sleep(for: .milliseconds(5))
        cancelled.setLiveTranscriptAssistVisible(false)
        try? await Task.sleep(for: .milliseconds(80))
        assert(rows(cancelled.liveAssist, cancelled.liveSegments).map(\.text) == [first.text, second.text])

        for (text, duration) in [("FAIL_TEST", 1.0), ("SLOW_TEST", 12.0)] {
            let failing = BeanStore()
            failing.liveSegments = [.init(start: 0, text: text)]
            failing.setLiveTranscriptAssistVisible(true)
            await waitForWork(failing, seconds: duration)
            assert(rows(failing.liveAssist, failing.liveSegments)[0].text == text)
            assert(rows(failing.liveAssist, failing.liveSegments)[0].model == nil)
        }
        print("PASS cloud and local selection, off, contextual retry, cancellation and 8-second timeout")
    }
}
