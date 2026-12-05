import AVFoundation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 不连录音豆也能录：用这台 Mac（或这台 iPhone）。Mac 上可以录麦克风、录电脑里播放的声音，或者两路一起录；iPhone 上只有麦克风。
/// 录完和录音豆的录音走同一条路——转写、整理、进知识库。
extension BeanStore {
    enum MacRec { case off, recording, paused }

    /// 界面上怎么称呼正在用的这台机器。
    #if os(macOS)
    static let thisDevice = String(localized: "这台 Mac"), deviceShort = "Mac"
    #else
    static let thisDevice = "这台 iPhone", deviceShort = "iPhone"
    #endif

    /// 用 Mac 录音时录哪一路。
    enum MacSource: String, CaseIterable, Identifiable {
        case mic, system, both
        var id: String { rawValue }
        var name: String {
            switch self {
            case .mic: String(localized: "麦克风")
            case .system: String(localized: "电脑里的声音")
            case .both: String(localized: "麦克风 + 电脑里的声音")
            }
        }
        /// 写进录音 origin 的那一路名字，存的是数据，固定中文（旧录音库里就是这么写的）。
        var storedName: String {
            switch self {
            case .mic: "麦克风"
            case .system: "电脑里的声音"
            case .both: "麦克风 + 电脑里的声音"
            }
        }
        var hint: String {
            switch self {
            case .mic: String(localized: "外界的声音：面对面开会、自己口述")
            case .system: String(localized: "电脑里播放的声音：视频、播客、网课")
            case .both: String(localized: "你说的话加对方的声音：线上会议、语音通话")
            }
        }
        var icon: String {
            switch self {
            case .mic: "mic"
            case .system: "desktopcomputer"
            case .both: "mic.badge.plus"
            }
        }
        var usesMic: Bool { self != .system }
        var usesSystem: Bool { self != .mic }
    }

    func startMacRecording(_ source: MacSource? = nil) {
        guard dictationCaptureID == nil else { toast("waveform", String(localized: "语音输入正在进行，请稍后再录音")); return }
        #if os(macOS)
        guard !xiaomiRecording else { return }
        #endif
        guard macRec == .off, !macStarting else { return }
        let source = source ?? macSource
        macSource = source
        macStarting = true
        Task {
            defer { macStarting = false }
            var recorder: AVAudioRecorder?
            var tap: SystemAudioTap?
            var captionNote: String?
            #if os(macOS)
            var microphone: MacMicrophoneCapture?
            if source != .mic {
                captionNote = String(localized: "实时字幕目前只支持麦克风。电脑声音和混合录音会在结束后完整转写。")
            } else if !settings.wantsLiveCaptions {
                captionNote = String(localized: "未开启「边录边出字」。录音结束后会完整转写。")
            } else if !asrAvailable {
                captionNote = localASRReadinessHint
            }
            #endif
            if source.usesMic {
                guard await AVCaptureDevice.requestAccess(for: .audio) else {
                    problem = Problem(title: String(localized: "密盒助手用不了\(Self.thisDevice)的麦克风"),
                                      detail: String(localized: "到系统设置的「隐私与安全性 → 麦克风」里把密盒助手打开，再点一次录音。"), action: .micPermission)
                    return
                }
            }
            if source.usesSystem {
                let t = SystemAudioTap()
                do { try await t.start() } catch {
                    problem = Problem(title: String(localized: "密盒助手还不能录电脑里的声音"),
                                      detail: String(localized: "系统要你亲自允许一次：到「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」里把密盒助手打开，然后退出密盒助手再重新打开。\n密盒助手只取其中的声音，不会保存屏幕画面。"), action: .screenPermission)
                    addLog("系统声音没开始：\(error.localizedDescription)")
                    return
                }
                tap = t
            }
            if source.usesMic {
                #if os(iOS)
                // 手机上要先向系统申请「我要录音」，否则录音器开不起来；允许蓝牙耳机，别的声音压低
                let session = AVAudioSession.sharedInstance()
                try? session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
                try? session.setActive(true)
                #endif
                #if os(macOS)
                do { microphone = try MacMicrophoneCapture(processing: settings.microphoneProcessing,
                    captions: source == .mic && settings.wantsLiveCaptions && asrAvailable) }
                catch {
                    await tap?.stop()
                    if let url = tap?.url { try? FileManager.default.removeItem(at: url) }
                    problem = Problem(title: String(localized: "麦克风没有开始录音"), detail: error.localizedDescription)
                    addLog("麦克风启动失败：\(error.localizedDescription)")
                    return
                }
                let needsRecorder = false
                #else
                let needsRecorder = true
                #endif
                if needsRecorder {
                    let url = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-mac-\(UUID().uuidString).wav")
                    let format: [String: Any] = [
                        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1,
                        AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
                    ]
                    guard let r = try? AVAudioRecorder(url: url, settings: format), r.record() else {
                        await tap?.stop()
                        problem = Problem(title: String(localized: "\(Self.thisDevice)的麦克风没有开始录音"), detail: String(localized: "可能有别的软件正占着麦克风，或者没有接入任何麦克风。"))
                        return
                    }
                    r.isMeteringEnabled = true
                    recorder = r
                }
                macMicStarted = .now
            }
            macRecorder = recorder
            macTap = tap
            macRec = .recording
            elapsedBase = 0
            recordingSince = .now
            liveMarks = []; liveSegments = []; liveLevels = []; liveLevelTotal = 0
            #if os(macOS)
            liveCaptionEnds = [:]
            #endif
            liveNote = captionNote
            #if os(macOS)
            macMicrophone = microphone
            if let microphone, source == .mic, settings.wantsLiveCaptions, asrAvailable {
                beginLocalCaptions(microphone.sink)
            }
            #endif
            addLog("开始用\(Self.thisDevice)录音：\(source.name)")
            macMeter?.cancel()
            macMeter = Task { [weak self] in
                while let self, !Task.isCancelled, self.macRec != .off {
                    try? await Task.sleep(for: .milliseconds(100))
                    guard self.macRec == .recording else { continue }
                    var level: Float = 0.02
                    if let r = self.macRecorder {
                        r.updateMeters()
                        // 分贝换成 0…1：-50 dB 以下当作安静，-5 dB 算顶
                        level = max(level, min(1, (r.averagePower(forChannel: 0) + 50) / 45))
                    }
                    #if os(macOS)
                    if let microphone = self.macMicrophone {
                        let status = microphone.sink.status()
                        level = max(level, status.level)
                        if status.error != nil {
                            self.liveNote = String(localized: "麦克风采集出现错误，请结束录音并检查输入设备。")
                        } else if status.dropped {
                            self.liveNote = String(localized: "字幕处理较慢，已跳过部分实时字幕。完整录音仍会在结束后转写。")
                        }
                    }
                    #endif
                    if let t = self.macTap { level = max(level, t.takeLevel()) }
                    self.liveLevels = Array((self.liveLevels + [level]).suffix(240))
                    self.liveLevelTotal += 1
                }
            }
        }
    }

    #if os(macOS)
    func beginLocalCaptions(_ sink: MacMicrophoneCapture.Sink, maximumSeconds: Int = 12) {
        let session = UUID()
        macCaptionTask?.cancel()
        macCaptionSession = session
        liveProvisional = nil
        let server = settings.llamaServerPath, selection = settings.localASRModel
        let streaming = selection == .qwen
        let audioProcessor = settings.voxtAudioProcessing ? VoxtAudioProcessing.Windows() : nil
        liveNote = String(localized: "正在准备本机字幕模型，录音已开始…")
        macCaptionTask = Task { [weak self] in
            await QwenASR.shared.warmUp(serverPath: server, selection: selection)
            if let self, self.macCaptionSession == session, !Task.isCancelled {
                self.liveNote = streaming ? String(localized: "在听，字幕会随说话更新…") : String(localized: "在听，停顿后会显示字幕…")
            }
            while !Task.isCancelled {
                guard let self, self.macCaptionSession == session else { break }
                let update = streaming ? sink.takeCaptionUpdate(final: self.recState == .paused, maximumSeconds: maximumSeconds, requireRawSpeech: audioProcessor == nil) : nil
                let chunk = streaming ? update?.chunk : sink.takeChunk(final: self.recState == .paused, maximumSeconds: maximumSeconds)
                if let update, self.liveProvisional?.start != update.chunk.start { self.liveProvisional = nil }
                guard let chunk else {
                    do { try await Task.sleep(for: .milliseconds(streaming ? 100 : 350)) } catch { break }
                    continue
                }
                let asrSamples = audioProcessor?.process(chunk.samples, start: Int((chunk.start * 16000).rounded())) ?? chunk.samples
                guard (audioProcessor == nil && update?.committed == false) || Self.hasSpeech(asrSamples) else {
                    if update?.committed == true { self.liveProvisional = nil }
                    continue
                }
                self.liveNote = String(localized: "正在本机识别这一句…")
                do {
                    let text = try await QwenASR.shared.transcribe(samples: asrSamples, serverPath: server, selection: selection)
                    guard !Task.isCancelled, self.macCaptionSession == session else { break }
                    if let update, !sink.captionIsCurrent(update) {
                        self.liveProvisional = nil
                        continue
                    }
                    if update?.committed != false { self.liveProvisional = nil }
                    if !text.isEmpty, !Self.isFiller(text) {
                        let segment = Segment(start: chunk.start, text: self.applyVocabulary(text))
                        if update?.committed == false {
                            if self.liveProvisional?.text != segment.text { self.liveProvisional = segment }
                        } else {
                            self.liveCaptionEnds[chunk.start] = chunk.start + Double(chunk.samples.count) / 16000
                            self.liveSegments.append(segment)
                        }
                    }
                    self.liveNote = streaming ? String(localized: "在听，字幕会随说话更新…") : String(localized: "在听，停顿后会显示字幕…")
                } catch {
                    guard !Task.isCancelled, self.macCaptionSession == session else { break }
                    self.liveNote = String(localized: "实时字幕识别失败，录音继续，结束后会重新转写。")
                    self.addLog("本机字幕识别失败：\(error.localizedDescription)")
                    do { try await Task.sleep(for: .seconds(2)) } catch { break }
                }
            }
            if self?.macCaptionSession == nil || self?.macCaptionSession == session {
                await QwenASR.shared.stopIfIdle()
            }
        }
    }
    #endif

    func pauseMacRecording() {
        guard macRec == .recording else { return }
        #if os(macOS)
        macMicrophone?.sink.setPaused(true)
        #endif
        macRecorder?.pause()
        macTap?.setPaused(true)
        elapsedBase = elapsed(); recordingSince = nil
        macRec = .paused
    }

    func resumeMacRecording() {
        guard macRec == .paused else { return }
        #if os(macOS)
        macMicrophone?.sink.setPaused(false)
        #endif
        macRecorder?.record()
        macTap?.setPaused(false)
        recordingSince = .now
        macRec = .recording
    }

    func finishMacRecording() {
        guard macRec != .off else { return }
        let marks = Self.mergeMarks(liveMarks)
        let recorder = macRecorder, tap = macTap, source = macSource, micStarted = macMicStarted
        #if os(macOS)
        let microphone = macMicrophone
        microphone?.stop()
        macMicrophone = nil
        let captions = liveSegments
        var captionEnds = liveCaptionEnds
        let captionSink = microphone?.sink
        macCaptionSession = nil
        liveProvisional = nil
        macCaptionTask?.cancel()
        macCaptionTask = nil
        let capturedMicURL = microphone?.url ?? recorder?.url
        #else
        let capturedMicURL = recorder?.url
        #endif
        recorder?.stop()
        macMeter?.cancel(); macMeter = nil
        macRecorder = nil; macTap = nil
        macRec = .off
        elapsedBase = 0; recordingSince = nil
        Task {
            await tap?.stop()
            if let reason = tap?.error { addLog("系统声音采集中途报错：\(reason)") }
            // 把两路声音合成一个文件：各自解成 16 kHz 单声道，按开始时间对齐后相加
            let micURL = capturedMicURL, systemURL = tap?.url, systemStarted = tap?.startedAt
            let mixed: URL? = await Task.detached {
                let out = Self.mixMacAudio(micURL: micURL, systemURL: systemURL, micStarted: micStarted, systemStarted: systemStarted)
                guard out.count > 1600 else { return nil }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-mac-\(UUID().uuidString).wav")
                return (try? QwenASR.wav(out).write(to: url, options: .atomic)) != nil ? url : nil
            }.value
            for u in [micURL, systemURL].compactMap({ $0 }) { try? FileManager.default.removeItem(at: u) }
            guard let mixed else {
                problem = Problem(title: String(localized: "这次没有录到声音"),
                                  detail: source.usesSystem ? String(localized: "电脑里这段时间没有播放任何声音，或者系统没有把声音交给密盒助手。") : String(localized: "麦克风没有录到内容。"))
                return
            }
            let before = Set(recordings.map(\.id))
            #if os(macOS)
            var rows = captions
            if source == .mic, let captionSink, let update = captionSink.takeCaptionUpdate(final: true, maximumSeconds: 12, requireRawSpeech: false), !update.chunk.samples.isEmpty {
                let text = try? await QwenASR.shared.transcribe(samples: update.chunk.samples, serverPath: settings.llamaServerPath, selection: settings.localASRModel)
                if let text, !text.isEmpty, !Self.isFiller(text) {
                    rows.append(Segment(start: update.chunk.start, text: applyVocabulary(text)))
                    captionEnds[update.chunk.start] = update.chunk.start + Double(update.chunk.samples.count) / 16000
                }
            }
            let duration = Double((try? QwenASR.loadMono16k(mixed))?.count ?? 0) / 16000
            let plan = Self.liveCaptionPlan(segments: rows, ends: captionEnds, duration: duration)
            let keepLive = source == .mic && plan.useLive
            #else
            let keepLive = false
            #endif
            // 开着「录完先问一句」时先不整理，等用户说留着再整理。麦克风实时字幕够完整时直接留下，不再整段重转。
            importFile(mixed, consume: true, processNow: !settings.askKeep && !keepLive)
            if let i = recordings.firstIndex(where: { !before.contains($0.id) }) {
                recordings[i].origin = Self.deviceShort + " · " + source.storedName
                recordings[i].title = nil
                recordings[i].marks = marks.filter { $0 <= recordings[i].duration + 1 }
                #if os(macOS)
                if keepLive {
                    recordings[i].segments = plan.segments
                    recordings[i].transcript = plan.segments.map(\.text).joined(separator: "\n")
                    recordings[i].transcribedBy = "实时字幕"
                    saveLibrary()
                    if !plan.gaps.isEmpty { await fillMacCaptionGaps(id: recordings[i].id, gaps: plan.gaps) }
                    if !settings.askKeep { adoptLiveTranscript(recordings[i].id) }
                } else { saveLibrary() }
                #else
                saveLibrary()
                #endif
                addLog("Mac 录音结束（\(source.name)）：\(Int(recordings[i].duration)) 秒，\(marks.count) 个标记")
                if settings.askKeep { offerKeep(id: recordings[i].id, seconds: recordings[i].duration, from: Self.thisDevice, onMac: true) }
            }
        }
    }
    nonisolated static func mixMacAudio(micURL: URL?, systemURL: URL?, micStarted: Date?, systemStarted: Date?) -> [Float] {
        let mic = micURL.flatMap { decodeAnyAudio($0) } ?? []
        var system = systemURL.flatMap { decodeAnyAudio($0) } ?? []
        if let a = micStarted, let b = systemStarted, !mic.isEmpty, !system.isEmpty {
            let offset = Int(b.timeIntervalSince(a) * 16000)
            if offset > 0 { system = [Float](repeating: 0, count: offset) + system }
            else if offset < 0 { system = Array(system.dropFirst(min(-offset, system.count))) }
        }
        var out = [Float](repeating: 0, count: max(mic.count, system.count))
        for i in mic.indices { out[i] += mic[i] }
        for i in system.indices { out[i] += system[i] }
        if !mic.isEmpty, !system.isEmpty {
            for i in out.indices { out[i] = max(-1, min(1, out[i])) }
        }
        return out
    }

    #if os(macOS)
    /// 实时字幕盖住了大部分时间就留下。超过 8 秒的空洞记下来，空洞超过整段的四分之一才放弃、改走整段转写。
    static func liveCaptionPlan(segments: [Segment], ends: [TimeInterval: TimeInterval], duration: TimeInterval) -> (useLive: Bool, segments: [Segment], gaps: [(TimeInterval, TimeInterval)]) {
        let rows: [(start: TimeInterval, end: TimeInterval, text: String)] = segments.compactMap { segment in
            let text = segment.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard segment.start.isFinite, segment.start >= 0, !text.isEmpty else { return nil }
            let end = ends[segment.start].map { $0 > segment.start ? $0 : segment.start } ?? segment.start
            return (segment.start, end, text)
        }.sorted { $0.start < $1.start }
        guard !rows.isEmpty, duration > 0 else { return (false, [], []) }
        var gaps: [(TimeInterval, TimeInterval)] = []
        var cursor = 0.0
        for row in rows {
            if row.start - cursor > 8 { gaps.append((cursor, row.start)) }
            cursor = max(cursor, row.end)
        }
        if duration - cursor > 8 { gaps.append((cursor, duration)) }
        let missing = gaps.reduce(0.0) { $0 + ($1.1 - $1.0) }
        let useLive = missing / duration < 0.25
        return (useLive, rows.map { Segment(start: $0.start, text: $0.text) }, useLive ? gaps : [])
    }

    func fillMacCaptionGaps(id: UInt32, gaps: [(TimeInterval, TimeInterval)]) async {
        guard let samples = try? QwenASR.loadMono16k(wavURL(id)) else { return }
        let server = settings.llamaServerPath, selection = settings.localASRModel
        var extra: [Segment] = []
        for gap in gaps where gap.1 - gap.0 > 8 {
            let start = max(0, Int((gap.0 * 16000).rounded()))
            let end = min(samples.count, Int((gap.1 * 16000).rounded()))
            guard end - start > 16000 * 8 else { continue }
            let piece = Array(samples[start..<end])
            for range in QwenASR.sentenceChunks(piece) {
                let slice = Array(piece[range])
                guard Self.hasSpeech(slice) else { continue }
                guard let text = try? await QwenASR.shared.transcribe(samples: slice, serverPath: server, selection: selection),
                      !text.isEmpty, !Self.isFiller(text) else { continue }
                extra.append(Segment(start: gap.0 + Double(range.lowerBound) / 16000, text: applyVocabulary(text)))
            }
        }
        guard !extra.isEmpty, let i = index(id) else { return }
        let merged = (recordings[i].segments + extra).sorted { $0.start < $1.start }
        recordings[i].segments = merged
        recordings[i].transcript = merged.map(\.text).joined(separator: "\n")
        saveLibrary()
    }

    /// 实时字幕已经是文字稿。长录音只在后台补说话人，不再把整段重听一遍。
    func adoptLiveTranscript(_ id: UInt32) {
        guard let recording = recordings.first(where: { $0.id == id }), recording.transcribedBy == "实时字幕" else { return }
        if settings.speakerDiarizationEnabled, recording.duration > 600, recording.segments.allSatisfy({ $0.speaker == nil }) {
            scheduleSpeakerFollowUp(id)
        }
        if (recording.summary ?? "").isEmpty || settings.autoProcess { process(id) }
    }
    #endif

}
