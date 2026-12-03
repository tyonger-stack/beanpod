import AppKit
import AVFoundation
import ApplicationServices
import BeanKit
import SwiftUI

/// 按住快捷键采集选中的音源，松开后将定稿输入到会话开始时的光标。
@Observable
final class Dictation {
    enum Phase: Equatable { case idle, preparing, listening, working, done(String), copied, failed(String) }

    var phase: Phase = .idle
    var lastText = ""
    var liveText = ""
    var liveLevel: Float = 0

    @ObservationIgnored private weak var store: BeanStore?
    @ObservationIgnored private var monitors: [Any] = []
    @ObservationIgnored private var holding = false
    private struct Session {
        enum Source { case bean, mac(BeanStore.MacSource) }
        let id = UUID()
        let source: Source
        let key: Int
        let model: AppSettings.LocalASRModel
        let serverPath: String
        let dryRun: Bool
        let trialSeconds: Double?
        let insertion: DictationInsertionTarget?
        let realtime: Bool
        let voxtAudioProcessing: Bool
    }
    @ObservationIgnored private var activeSession: Session?
    @ObservationIgnored private var cancelled = false
    @ObservationIgnored private var microphone: MacMicrophoneCapture?
    @ObservationIgnored private var systemTap: SystemAudioTap?
    @ObservationIgnored private var trialTask: Task<Void, Never>?
    @ObservationIgnored private var liveTask: Task<Void, Never>?
    @ObservationIgnored private var workTask: Task<Void, Never>?
    @ObservationIgnored private var realtimeStream: QwenDictationStream?
    @ObservationIgnored private var captureStopped = false
    @ObservationIgnored private var hud: NSPanel?

    /// 能用来「按住说话」的键：都是修饰键，单独按住不会往输入框里打出字符。
    static let keys: [(code: Int, name: String)] = [
        (61, String(localized: "右 Option ⌥")), (54, String(localized: "右 Command ⌘")), (62, String(localized: "右 Control ⌃")), (60, String(localized: "右 Shift ⇧")),
        (63, String(localized: "Fn / 地球仪键")), (58, String(localized: "左 Option ⌥")), (59, String(localized: "左 Control ⌃")),
    ]

    static func name(of code: Int) -> String { keys.first { $0.code == code }?.name ?? String(localized: "按键 \(code)") }

    /// 这个键对应哪个修饰标志，用来判断它是按下还是松开。
    static func flag(for code: Int) -> NSEvent.ModifierFlags? {
        switch code {
        case 54, 55: .command
        case 56, 60: .shift
        case 58, 61: .option
        case 59, 62: .control
        case 63: .function
        default: nil
        }
    }

    /// 正在等用户按下想用的键（设置里点「录制」之后）。
    var recordingKey = false

    var accessibilityGranted: Bool { AXIsProcessTrusted() }

    func attach(_ store: BeanStore) {
        self.store = store
        refresh()
    }

    /// 按设置开关监听。监听别的 App 里的按键、往别的 App 里打字，都需要「辅助功能」权限。
    func refresh() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors = []
        if store?.settings.dictationEnabled != true || recordingKey, activeSession != nil {
            cancel()
        }
        guard store?.settings.dictationEnabled == true || recordingKey else { return }
        let handler: (NSEvent) -> Void = { [weak self] event in
            let code = Int(event.keyCode)
            let flags = event.modifierFlags
            Task { @MainActor in
                guard let self, let store = self.store else { return }
                // 设置里正在录制新按键：记下按到的第一个修饰键
                if self.recordingKey {
                    if let f = Self.flag(for: code), flags.contains(f) {
                        store.settings.dictationKey = code
                        self.recordingKey = false
                    }
                    return
                }
                guard store.settings.dictationEnabled else { return }
                let key = self.activeSession?.key ?? store.settings.dictationKey
                guard self.activeSession?.dryRun != true, code == key, let mine = Self.flag(for: code) else { return }
                // 同时按着别的修饰键就不算，避免和快捷键冲突
                let others = flags.intersection([.command, .control, .shift, .option]).subtracting(mine)
                if flags.contains(mine), others.isEmpty { self.press() } else { self.release() }
            }
        }
        let events: NSEvent.EventTypeMask = [.flagsChanged, .keyDown]
        let watch: (NSEvent) -> Void = { [weak self] event in
            if event.type == .flagsChanged { handler(event) }
            else if event.keyCode == 53 { Task { @MainActor in self?.cancel() } }
        }
        if let g = NSEvent.addGlobalMonitorForEvents(matching: events, handler: watch) { monitors.append(g) }
        if let l = NSEvent.addLocalMonitorForEvents(matching: events, handler: { watch($0); return $0 }) { monitors.append(l) }
    }

    func requestAccessibility() {
        let key = "AXTrustedCheckOptionPrompt"   // 即 kAXTrustedCheckOptionPrompt 的值
        _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
    }

    /// 试录从采集就绪后计时，只显示结果。
    func tryOnce(seconds: Double = 5) {
        press(dryRun: true, trialSeconds: max(0, seconds))
    }

    private func isCurrent(_ session: Session) -> Bool { activeSession?.id == session.id }

    private func press(dryRun: Bool = false, trialSeconds: Double? = nil) {
        guard activeSession == nil, let store else { return }
        guard store.dictationCaptureID == nil, store.macRec == .off, !store.macStarting, !store.xiaomiRecording,
              store.live == nil, store.info?.recording != true, store.pull == nil else {
            flash(.failed(String(localized: "录音或下载正在进行，请结束后再用语音输入"))); return
        }
        let source: Session.Source = store.usesMacSource ? .mac(store.macSource) : .bean
        if case .bean = source {
            guard store.encryptionReady else { flash(.failed(String(localized: "密盒还没准备好，稍等一下"))); return }
            let current = store.currentDeviceFile
            guard current == 0 || store.scratchFiles.contains(current) else {
                flash(.failed(String(localized: "密盒里有一条暂停中的录音，先把它下载或结束"))); return
            }
        }
        let realtime: Bool
        if case .mac(.mic) = source {
            realtime = store.settings.dictationRealtimeEnabled && store.settings.localASRModel == .qwen
        } else { realtime = false }
        guard store.asrAvailable else {
            flash(.failed(store.localASRReadinessHint ?? String(localized: "还没有转写模型，先到设置里下载"))); return
        }
        let session = Session(source: source, key: store.settings.dictationKey, model: store.settings.localASRModel,
                              serverPath: store.settings.llamaServerPath, dryRun: dryRun, trialSeconds: trialSeconds,
                              insertion: dryRun ? nil : DictationInsertionTarget.capture(),
                              realtime: realtime, voxtAudioProcessing: store.settings.voxtAudioProcessing)
        activeSession = session
        store.dictationCaptureID = session.id
        holding = true
        cancelled = false
        captureStopped = false
        liveText = ""
        liveLevel = 0
        phase = .preparing
        showHUD()
        Task { await prepare(store, session: session) }
    }

    private func prepare(_ store: BeanStore, session: Session) async {
        guard isCurrent(session), holding, !cancelled else { complete(store, session: session); return }
        switch session.source {
        case .bean:
            var capture = BeanStore.LiveCapture()
            let current = store.currentDeviceFile
            if current != 0 { capture.fileID = current }
            store.live = capture
            store.send(Command.startRecording())
            if current != 0 { store.send(Command.pullFile(current, offset: 0, realtime: true)) }
            for _ in 0..<60 {
                try? await Task.sleep(for: .milliseconds(50))
                guard isCurrent(session), holding, !cancelled else {
                    store.send(Command.stopRecording())
                    let fid = store.live?.fileID
                    store.live = nil
                    cleanUp(store, fid)
                    complete(store, session: session)
                    return
                }
                if store.live?.frames.isEmpty == false { listening(session); return }
            }
            store.send(Command.stopRecording())
            let fid = store.live?.fileID
            store.live = nil
            cleanUp(store, fid)
            flash(.failed(String(localized: "密盒没有开始传声音，松开再试一次")))
            complete(store, session: session)
        case .mac(let source):
            do {
                if source.usesMic {
                    let allowed = await AVCaptureDevice.requestAccess(for: .audio)
                    guard isCurrent(session), holding, !cancelled else { await abandonMac(store, session: session); return }
                    guard allowed else {
                        throw CaptureFailure.message(String(localized: "请在系统设置的「隐私与安全性 → 麦克风」中允许密盒助手使用麦克风"))
                    }
                }
                if source.usesSystem {
                    let tap = SystemAudioTap()
                    systemTap = tap
                    do { try await tap.start() } catch {
                        throw CaptureFailure.message(String(localized: "电脑声音采集未能启动，请检查「屏幕与系统音频录制」权限后重试"))
                    }
                    // start() owns the stream until it returns, so release must wait before stopping it.
                    guard isCurrent(session), holding, !cancelled else { await abandonMac(store, session: session); return }
                }
                if source.usesMic {
                    microphone = try MacMicrophoneCapture(processing: store.settings.microphoneProcessing, captions: session.realtime)
                }
                guard isCurrent(session), holding, !cancelled else { await abandonMac(store, session: session); return }
                listening(session)
            } catch {
                if holding, !cancelled { flash(.failed(error.localizedDescription)) }
                await abandonMac(store, session: session)
            }
        }
    }

    private enum CaptureFailure: LocalizedError {
        case message(String)
        var errorDescription: String? {
            switch self { case .message(let text): text }
        }
    }

    private func listening(_ session: Session) {
        phase = .listening
        if session.realtime, let sink = microphone?.sink {
            liveTask = Task { await streamDictation(session, sink: sink) }
        } else {
            NSSound(named: "Tink")?.play()
            Task { await QwenASR.shared.warmUp(serverPath: session.serverPath, selection: session.model) }
        }
        if let seconds = session.trialSeconds {
            trialTask = Task {
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                guard isCurrent(session), holding else { return }
                release()
            }
        }
    }

    private func streamDictation(_ session: Session, sink: MacMicrophoneCapture.Sink) async {
        do {
            let stream = QwenDictationStream(serverPath: session.serverPath, optimizeAudio: session.voxtAudioProcessing)
            realtimeStream = stream
            try await stream.open { [weak self] text in
                guard let self, isCurrent(session), holding, !cancelled else { return }
                liveText = text
            }
            while isCurrent(session), !cancelled, !captureStopped {
                try Task.checkCancellation()
                let audio = sink.drainLiveSamples()
                if audio.dropped { store?.addLog("实时预览音频缓冲已满，松开后将使用完整录音定稿") }
                if phase == .listening { liveLevel = sink.currentLevel }
                try stream.append(audio.samples)
                try await Task.sleep(for: .milliseconds(50))
            }
        } catch {
            if !Task.isCancelled, !cancelled { store?.addLog("Qwen 实时转录：\(error.localizedDescription)") }
        }
    }

    private func complete(_ store: BeanStore, session: Session) {
        guard isCurrent(session) else { return }
        trialTask?.cancel(); trialTask = nil
        workTask = nil
        liveTask?.cancel(); liveTask = nil
        realtimeStream?.close(); realtimeStream = nil
        if store.dictationCaptureID == session.id { store.dictationCaptureID = nil }
        activeSession = nil
        holding = false
        if cancelled { phase = .idle; hud?.orderOut(nil) }
    }

    private func stopMac() async -> (micURL: URL?, systemURL: URL?, micStarted: Date?, systemStarted: Date?, error: String?) {
        let mic = microphone, tap = systemTap
        microphone = nil; systemTap = nil
        mic?.stop()
        await tap?.stop()
        return (mic?.url, tap?.url, mic?.sink.startedAt, tap?.startedAt, mic?.sink.captureError ?? tap?.error)
    }

    private func abandonMac(_ store: BeanStore, session: Session) async {
        let capture = await stopMac()
        for url in [capture.micURL, capture.systemURL].compactMap({ $0 }) { try? FileManager.default.removeItem(at: url) }
        complete(store, session: session)
    }

    private func cancel() {
        guard activeSession != nil else { return }
        cancelled = true
        liveTask?.cancel()
        realtimeStream?.close()
        release()
        workTask?.cancel()
        phase = .idle
        hud?.orderOut(nil)
    }

    private func release() {
        guard holding, let store, let session = activeSession else { return }
        holding = false
        trialTask?.cancel(); trialTask = nil
        if phase == .preparing {
            if !cancelled { flash(.failed(String(localized: "按住，等出现「在听」再说话"))) }
            return
        }
        phase = .working
        workTask = Task {
            defer { complete(store, session: session) }
            switch session.source {
            case .bean:
                store.send(Command.stopRecording())
                await finishBean(store, session: session)
            case .mac:
                let capture = await stopMac()
                captureStopped = true
                defer { for url in [capture.micURL, capture.systemURL].compactMap({ $0 }) { try? FileManager.default.removeItem(at: url) } }
                guard isCurrent(session), !cancelled else { return }
                if let error = capture.error { flash(.failed(error)); return }
                let samples = await Task.detached {
                    BeanStore.mixMacAudio(micURL: capture.micURL, systemURL: capture.systemURL,
                                         micStarted: capture.micStarted, systemStarted: capture.systemStarted)
                }.value
                guard isCurrent(session), !cancelled else { return }
                guard samples.count > 1600 else { flash(.failed(String(localized: "没听到声音"))); return }
                await transcribe(samples, store: store, session: session)
            }
        }
    }

    private func finishBean(_ store: BeanStore, session: Session) async {
        // 等最后一点声音传完：0.45 秒没有新数据就算完，最多等 3 秒
        await settle(store, quiet: 0.45, limit: 3)

        let capture = store.live
        store.live = nil
        defer { cleanUp(store, capture?.fileID) }
        guard isCurrent(session), !cancelled else { return }

        // 实时传输从请求那一刻开始，所以帧号不从 0 起；取收到的连续那一段
        var audio = Data()
        if let capture, let first = capture.firstSequence {
            var n = first
            while let f = capture.frames[n] { audio.append(contentsOf: f); n += 1 }
        }
        guard let capture, audio.count >= OggOpus.frameSize * 10 else {
            flash(.failed(capture?.fileID == nil ? String(localized: "密盒没有响应") : String(localized: "没听到声音")))
            return
        }
        guard capture.decryptor != nil else {
            store.addLog("语音输入：没拿到这条录音的解密信息")
            flash(.failed(String(localized: "这次没接上，再按一次")))
            return
        }
        store.addLog("语音输入：收到 \(capture.packets) 个切片，实时从第 \(capture.firstSequence ?? 0) 帧起，可用 \(audio.count / OggOpus.frameSize) 帧")
        do {
            let wav = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-dictation-\(session.id).wav")
            defer { try? FileManager.default.removeItem(at: wav) }
            try OpusDecoder.writeWAV(packets: OggOpus.frames(fromRaw: audio), to: wav)
            let samples = try QwenASR.loadMono16k(wav)
            await transcribe(samples, store: store, session: session)
        } catch {
            if !cancelled { flash(.failed(error.localizedDescription)) }
        }
    }

    private func transcribe(_ samples: [Float], store: BeanStore, session: Session) async {
        do {
            let selection = session.model
            let recognizedBy = selection == .qwen ? QwenASR.displayName : selection.asrName
            let text: String
            if session.realtime {
                await liveTask?.value
                guard isCurrent(session), !cancelled, !Task.isCancelled else { return }
                if let stream = realtimeStream {
                    text = try await stream.finish(samples: samples)
                } else {
                    let asrSamples = session.voxtAudioProcessing ? try await VoxtAudioProcessing.fileAsync(samples) : samples
                    try Task.checkCancellation()
                    guard isCurrent(session), !cancelled else { return }
                    text = try await QwenASR.shared.transcribe(samples: asrSamples, serverPath: session.serverPath, selection: selection)
                }
            } else {
                let asrSamples = session.voxtAudioProcessing ? try await VoxtAudioProcessing.fileAsync(samples) : samples
                try Task.checkCancellation()
                guard isCurrent(session), !cancelled else { return }
                text = try await QwenASR.shared.transcribe(samples: asrSamples, serverPath: session.serverPath, selection: selection)
            }
            try await deliver(text, recognizedBy: recognizedBy, samples: samples, store: store, session: session)
        } catch {
            guard isCurrent(session), !cancelled, !Task.isCancelled else { return }
            store.addLog("语音输入失败：\(error.localizedDescription)")
            flash(.failed(error.localizedDescription))
        }
    }

    private func deliver(_ raw: String, recognizedBy: String, samples: [Float], store: BeanStore, session: Session) async throws {
        guard isCurrent(session), !cancelled, !Task.isCancelled else { return }
        let raw = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { flash(.failed(String(localized: "没听清"))); return }
        var text = try await store.tidyDictation(raw, mode: store.settings.transcriptAssist)
        guard isCurrent(session), !cancelled, !Task.isCancelled else { return }
        if session.model == .gemma, recognizedBy == session.model.asrName { text = ChineseScript.simplified(text) }
        lastText = text
        var delivery = DictationInsertionTarget.Delivery.failed
        if !session.dryRun, !text.isEmpty {
            delivery = await DictationInsertionTarget.deliver(text, to: session.insertion)
        }
        guard isCurrent(session), !cancelled, !Task.isCancelled else { return }
        if !session.dryRun, store.settings.dictationSave {
            store.saveDictation(samples: samples, text: raw, app: delivery == .inserted ? session.insertion?.applicationName : nil,
                                model: recognizedBy, clean: text == raw ? nil : text, preserveRaw: true)
        }
        if session.dryRun || text.isEmpty || delivery == .inserted {
            flash(.done(text))
        } else if delivery == .copied {
            flash(.copied)
        } else {
            flash(.failed(store.settings.dictationSave
                ? String(localized: "未能插入或复制，可在语音输入中查看结果")
                : String(localized: "未能插入或复制，请重试")))
        }
    }

    private func settle(_ store: BeanStore, quiet: TimeInterval, limit: TimeInterval) async {
        let deadline = Date.now.addingTimeInterval(limit)
        while Date.now < deadline, !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(100))
            guard let l = store.live else { return }
            if !l.frames.isEmpty, Date.now.timeIntervalSince(l.lastActivity) > quiet { return }
        }
    }

    /// 语音输入留在录音豆里的临时录音，用完删掉。
    private func cleanUp(_ store: BeanStore, _ fileID: UInt32?) {
        guard let fileID, store.scratchFiles.contains(fileID) else { return }
        Task {
            try? await Task.sleep(for: .seconds(1.5))   // 等设备把文件收尾
            store.deleteFromDevice(fileID)
        }
    }

    // MARK: 悬浮提示

    private func flash(_ result: Phase) {
        phase = result
        showHUD()
        Task {
            try? await Task.sleep(for: .seconds(result == .idle ? 0 : 1.8))
            if phase == result { phase = .idle; hud?.orderOut(nil) }
        }
    }

    private func showHUD() {
        if hud == nil {
            let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 76),
                                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.level = .statusBar
            panel.ignoresMouseEvents = true
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.contentView = NSHostingView(rootView: DictationHUD(dictation: self))
            hud = panel
        }
        let cursor = NSEvent.mouseLocation
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(cursor) }) ?? NSScreen.main, let hud {
            let f = screen.visibleFrame
            let width = min(520, f.width - 24)
            hud.setFrame(NSRect(x: f.midX - width / 2, y: f.minY + 30, width: width, height: 76), display: true)
        }
        hud?.orderFrontRegardless()
    }
}


extension BeanStore {
    /// 语音输入说的一段话存成一条录音：声音 + 识别出的文字（原话，没润色），场合先记成「灵感」，再交给整理。
    func saveDictation(samples: [Float], text: String, app: String? = nil, model: String = QwenASR.displayName, clean: String? = nil, preserveRaw: Bool = false) {
        var id = UInt32(Date.now.timeIntervalSince1970)
        while recordings.contains(where: { $0.id == id }) { id += 1 }
        do { try QwenASR.wav(samples).write(to: wavURL(id), options: .atomic) } catch {
            addLog("语音输入没能存进录音：\(error.localizedDescription)")
            return
        }
        var rec = Recording(id: id, size: UInt32(samples.count * 2), date: .now, duration: Double(samples.count) / 16000)
        rec.downloaded = true
        rec.origin = Recording.dictationOrigin
        rec.typedInto = app
        rec.title = String(text.prefix(40))
        rec.scene = .memo
        rec.segments = [Segment(start: 0, text: preserveRaw ? text : applyVocabulary(text), clean: clean)]
        rec.transcript = rec.segments.map(\.text).joined(separator: "\n")
        rec.transcribedBy = model
        recordings.insert(rec, at: 0)
        saveLibrary()
        addLog("语音输入存成录音 \(id)（\(Int(rec.duration)) 秒）")
        // 不做 AI 整理：它就是打出去的那句话。想整理的话在「语音输入」里点「转成录音」
    }
}
