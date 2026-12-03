import AVFoundation
import Foundation

nonisolated enum SpeakerRelabel {
    struct Snapshot: Sendable {
        let transcript: String?
        let segments: [Segment]
        let speakers: [String]

        init(_ recording: Recording) {
            transcript = recording.transcript
            segments = recording.segments
            speakers = recording.speakers
        }

        func matches(_ recording: Recording) -> Bool {
            transcript == recording.transcript && segments == recording.segments && speakers == recording.speakers
        }
    }

    struct Job: Equatable {
        enum Phase { case preparing, separating, cancelling }
        let token = UUID()
        var phase: Phase = .preparing
    }

    struct Result: Sendable {
        let assignments: [Int?]
        let names: [String]

        func applying(to recording: Recording, matching snapshot: Snapshot) throws -> Recording {
            guard snapshot.matches(recording) else { throw Failure.stale }
            guard assignments.count == recording.segments.count, assignments.contains(where: { $0 != nil }),
                  assignments.compactMap({ $0 }).allSatisfy({ names.indices.contains($0) }) else {
                throw Failure.noAssignments
            }
            var updated = recording
            for index in updated.segments.indices { updated.segments[index].speaker = assignments[index] }
            updated.speakers = names
            return updated
        }
    }

    enum Failure: LocalizedError {
        case missingSource, noAssignments, stale

        var errorDescription: String? {
            switch self {
            case .missingSource: "需要本机音频和带时间的文字稿才能重新区分说话人。"
            case .noAssignments: "没有找到能可靠对应到现有文字稿的说话人，原标记和名称已保留。"
            case .stale: "区分期间文字稿或说话人已被修改，或录音已被移除，已保留当前内容。"
            }
        }
    }

    static func count(from text: String) -> Int32? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.utf8.allSatisfy({ (48...57).contains($0) }),
              let count = Int32(value), count > 0 else { return nil }
        return count
    }

    static func wavSource(_ url: URL) throws -> (data: Data, duration: Double) {
        if let file = try? AVAudioFile(forReading: url), file.length > 0,
           file.fileFormat.sampleRate == 16000, file.fileFormat.channelCount == 1,
           file.fileFormat.commonFormat == .pcmFormatInt16 {
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            if data.prefix(4).elementsEqual("RIFF".utf8) {
                return (data, Double(file.length) / 16000)
            }
        }
        let samples = try QwenASR.loadMono16k(url)
        return (QwenASR.wav(samples), Double(samples.count) / 16000)
    }

    static func align(segments: [Segment], windows: [SpeakerDiarization.Window], duration: Double) throws -> Result {
        guard duration.isFinite, duration > 0, !segments.isEmpty,
              segments.allSatisfy({ $0.start.isFinite && $0.start >= 0 }) else { throw Failure.missingSource }
        let starts = Array(Set(segments.map(\.start))).sorted()
        var ends: [Double: Double] = [:]
        for (index, start) in starts.enumerated() {
            ends[start] = index + 1 < starts.count ? min(starts[index + 1], duration) : duration
        }
        let assignments: [Int?] = segments.map { segment in
            let end = ends[segment.start] ?? duration
            guard end > segment.start else { return nil }
            var covered = 0.0
            var votes: [Int: Double] = [:]
            for window in windows {
                let overlap = max(0, min(end, window.end) - max(segment.start, window.start))
                covered += overlap
                if let speaker = window.speaker { votes[speaker, default: 0] += overlap }
            }
            guard covered > 0, let winner = votes.max(by: { $0.value < $1.value }),
                  winner.value >= covered * 0.7 else { return nil }
            return winner.key
        }
        guard assignments.contains(where: { $0 != nil }), let highest = windows.compactMap(\.speaker).max(), highest >= 0 else {
            throw Failure.noAssignments
        }
        return Result(assignments: assignments, names: (0...highest).map { "说话人 \($0 + 1)" })
    }
}

extension BeanStore {
    func canRelabelSpeakers(_ recording: Recording) -> Bool {
        recording.downloaded && !recording.textOnly && !recording.inProgress && !recording.segments.isEmpty
            && recording.segments.allSatisfy { $0.start.isFinite && $0.start >= 0 }
            && stages[recording.id] == nil && speakerRelabelJobs[recording.id] == nil
            && FileManager.default.fileExists(atPath: wavURL(recording.id).path)
    }

    func relabelSpeakers(_ id: UInt32, speakerCount: Int32?) {
        guard let recording = recordings.first(where: { $0.id == id }), canRelabelSpeakers(recording),
              speakerCount == nil || speakerCount! > 0 else { return }
        let snapshot = SpeakerRelabel.Snapshot(recording)
        let job = SpeakerRelabel.Job()
        let audio = wavURL(id)
        speakerRelabelJobs[id] = job
        speakerRelabelTasks[id] = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.speakerRelabelJobs[id]?.token == job.token {
                    self.speakerRelabelJobs[id] = nil
                    self.speakerRelabelTasks[id] = nil
                }
            }
            do {
                let inference = Task.detached {
                    try Task.checkCancellation()
                    let wave = try SpeakerRelabel.wavSource(audio)
                    try Task.checkCancellation()
                    await self.speakerRelabelPrepared(id, token: job.token)
                    let windows = try await SpeakerDiarization.windows(wav: wave.data, duration: wave.duration,
                                                                      speakerCount: speakerCount, mergeSilenceGaps: false)
                    try Task.checkCancellation()
                    return try SpeakerRelabel.align(segments: snapshot.segments, windows: windows, duration: wave.duration)
                }
                let result = try await withTaskCancellationHandler {
                    try await inference.value
                } onCancel: {
                    inference.cancel()
                }
                try Task.checkCancellation()
                guard self.speakerRelabelJobs[id]?.token == job.token else { return }
                try self.commitSpeakerRelabel(id, snapshot: snapshot, result: result)
                self.toast("person.2", "已重新区分说话人")
            } catch is CancellationError {
                self.toast("person.2", "已取消，原说话人标记和名称已保留")
            } catch {
                self.problem = Problem(title: "没能重新区分说话人", detail: error.localizedDescription)
            }
        }
    }

    private func speakerRelabelPrepared(_ id: UInt32, token: UUID) {
        guard speakerRelabelJobs[id]?.token == token, speakerRelabelJobs[id]?.phase != .cancelling else { return }
        speakerRelabelJobs[id]?.phase = .separating
    }

    func cancelSpeakerRelabel(_ id: UInt32) {
        speakerRelabelJobs[id]?.phase = .cancelling
        speakerRelabelTasks[id]?.cancel()
    }
}
