import Foundation
import Darwin

nonisolated enum SpeakerDiarization {
    struct Window: Equatable, Sendable {
        let start: Double
        var end: Double
        let speaker: Int?
    }

    enum Failure: LocalizedError {
        case unavailable, invalidOutput, timedOut, exited(Int32), countMismatch(expected: Int32, actual: Int)
        var errorDescription: String? {
            switch self {
            case .unavailable: "说话人区分组件不完整，请安装完整版本。"
            case .invalidOutput: "说话人区分没有返回有效的时间片段，原文字稿已保留。"
            case .timedOut: "说话人区分超时，请稍后重试。"
            case .exited(let code): "说话人区分失败（\(code)），原文字稿已保留。"
            case .countMismatch(let expected, let actual): "指定了 \(expected) 人，但只得到 \(actual) 组说话人，原标记和名称已保留。请尝试较少人数或 Auto。"
            }
        }
    }

    static func windows(wav: Data, duration: Double, speakerCount: Int32? = nil,
                        mergeSilenceGaps: Bool = true) async throws -> [Window] {
        try Task.checkCancellation()
        guard speakerCount == nil || speakerCount! > 0 else { throw Failure.invalidOutput }
        let override = ProcessInfo.processInfo.environment["BEANPOD_DIARIZATION_DIR"].map { URL(fileURLWithPath: $0) }
        let helpers = override ?? Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/speaker-diarization")
        let resources = override ?? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/speaker-diarization")
        let executable = helpers.appendingPathComponent("bin/sherpa-onnx-offline-speaker-diarization")
        let segmentation = resources.appendingPathComponent("segmentation.onnx")
        let embedding = resources.appendingPathComponent("camplus.onnx")
        guard FileManager.default.isExecutableFile(atPath: executable.path),
              [segmentation, embedding].allSatisfy({ FileManager.default.fileExists(atPath: $0.path) }) else { throw Failure.unavailable }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("beanpod-speakers-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let audio = folder.appendingPathComponent("audio.wav"), output = folder.appendingPathComponent("output.txt")
        try wav.write(to: audio)
        FileManager.default.createFile(atPath: output.path, contents: nil)
        let handle = try FileHandle(forWritingTo: output)
        defer { try? handle.close() }
        let process = Process()
        process.executableURL = executable
        process.arguments = ["--embedding.model=\(embedding.path)", "--segmentation.pyannote-model=\(segmentation.path)",
                             "--embedding.num-threads=2", "--segmentation.num-threads=2", "--min-duration-off=0.15"]
        if let speakerCount { process.arguments?.append("--clustering.num-clusters=\(speakerCount)") }
        process.arguments?.append(audio.path)
        process.standardOutput = handle
        process.standardError = FileHandle.nullDevice
        try process.run()
        let deadline = ContinuousClock.now.advanced(by: .seconds(max(300, duration * 4)))
        do {
            while process.isRunning {
                try Task.checkCancellation()
                guard ContinuousClock.now < deadline else { throw Failure.timedOut }
                try await Task.sleep(for: .milliseconds(50))
            }
            try Task.checkCancellation()
        } catch {
            if process.isRunning { process.terminate() }
            await Task.detached {
                try? await Task.sleep(for: .milliseconds(200))
                if process.isRunning { kill(process.processIdentifier, SIGKILL) }
                while process.isRunning { try? await Task.sleep(for: .milliseconds(20)) }
            }.value
            throw error
        }
        guard process.terminationStatus == 0 else { throw Failure.exited(process.terminationStatus) }
        return try parse(String(contentsOf: output, encoding: .utf8), duration: duration,
                         mergeSilenceGaps: mergeSilenceGaps, expectedCount: speakerCount)
    }

    static func parse(_ output: String, duration: Double, mergeSilenceGaps: Bool = true,
                      expectedCount: Int32? = nil) throws -> [Window] {
        guard duration.isFinite, duration > 0 else { throw Failure.invalidOutput }
        // sherpa 的末段常常越过音频末尾几十毫秒（实测最多 0.083 秒），下面本来就会截到 duration，校验别先把它挡掉
        let tolerance = 0.5
        var rows: [(start: Double, end: Double, label: String)] = []
        for line in output.split(whereSeparator: \.isNewline) {
            let fields = line.split(whereSeparator: \.isWhitespace)
            guard fields.count >= 2, fields[1] == "--" else { continue }
            guard fields.count == 4, fields[3].hasPrefix("speaker_"),
                  let label = Int(fields[3].dropFirst(8)), label >= 0,
                  let start = Double(fields[0]), let end = Double(fields[2]),
                  start.isFinite, end.isFinite, start >= 0, end > start,
                  start < duration, end <= duration + tolerance else { throw Failure.invalidOutput }
            rows.append((start, min(end, duration), String(fields[3])))
        }
        guard !rows.isEmpty else { throw Failure.invalidOutput }
        let count = Set(rows.map(\.label)).count
        if let expectedCount, count != Int(expectedCount) {
            throw Failure.countMismatch(expected: expectedCount, actual: count)
        }
        rows.sort { $0.start == $1.start ? $0.label < $1.label : $0.start < $1.start }
        var ids: [String: Int] = [:]
        for row in rows where ids[row.label] == nil { ids[row.label] = ids.count }
        var events: [Double: [(String, Int)]] = [:]
        for row in rows {
            events[row.start, default: []].append((row.label, 1))
            events[row.end, default: []].append((row.label, -1))
        }
        let boundaries = events.keys.sorted()
        var active: [String: Int] = [:]
        var result: [Window] = []
        for (index, start) in boundaries.dropLast().enumerated() {
            for (label, change) in events[start] ?? [] {
                active[label, default: 0] += change
                if active[label] == 0 { active.removeValue(forKey: label) }
            }
            guard !active.isEmpty else { continue }
            let end = boundaries[index + 1]
            let speaker = active.count == 1 ? ids[active.keys.first!] : nil
            if let last = result.last, last.speaker == speaker, start - last.end <= (mergeSilenceGaps ? 0.45 : 0) {
                result[result.count - 1].end = end
            } else {
                result.append(Window(start: start, end: end, speaker: speaker))
            }
        }
        return result
    }
}
