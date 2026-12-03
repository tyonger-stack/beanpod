import Foundation

// 和 App/SpeakerDiarization.swift 一起编译（scripts/check-speaker-diarization.sh）。
// 这里只验解析：不起 sherpa，不碰真实录音。
@main
struct SpeakerDiarizationChecks {
    /// 该被拒绝的输出。返回 true 表示确实抛了错。
    static func rejects(_ output: String, _ duration: Double) -> Bool {
        do { _ = try SpeakerDiarization.parse(output, duration: duration); return false }
        catch { return true }
    }

    @MainActor static func main() async throws {
        // 应用里 sherpa 对一条 4.72 秒录音的真实输出：末段越过音频末尾 0.053 秒
        let real = "0.031 -- 0.638 speaker_02\n1.685 -- 4.773 speaker_01\n"
        let windows = try SpeakerDiarization.parse(real, duration: 4.72)
        precondition(windows.count == 2, "应该得到 2 个窗口，实际 \(windows.count)")
        precondition(windows.last?.end == 4.72, "末段应该截到 4.72，实际 \(windows.last?.end ?? -1)")
        precondition(windows.last?.start == 1.685, "末段起点应该是 1.685，实际 \(windows.last?.start ?? -1)")
        print("PASS 末段越界 0.053 秒照样解析：\(windows.count) 个窗口，末段截到 \(windows.last!.end)")

        let rejectsCases: [(output: String, duration: Double, why: String)] = [
            ("0 -- 9 speaker_01", 4, "远超时长"),
            ("4.01 -- 4.05 speaker_01", 4, "起点在时长之后"),
            ("-1 -- 2 speaker_01", 4, "起点为负"),
            ("3 -- 2 speaker_01", 4, "结束早于开始"),
            ("0 -- NaN speaker_01", 4, "不是有限数"),
        ]
        for c in rejectsCases {
            precondition(rejects(c.output, c.duration), "应该拒绝：\(c.why)")
            print("PASS 拒绝\(c.why)：\(c.output)")
        }
        print("PASS 说话人分离解析检查全部通过")
    }
}
