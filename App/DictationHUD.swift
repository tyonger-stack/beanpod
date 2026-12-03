import SwiftUI

struct DictationHUD: View {
    let dictation: Dictation
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var levels = Array(repeating: CGFloat.zero, count: 16)

    private var message: String {
        switch dictation.phase {
        case .idle: ""
        case .preparing: String(localized: "准备中…")
        case .listening:
            dictation.liveText.isEmpty ? String(localized: "在听，松开结束") : dictation.liveText
        case .working:
            dictation.liveText.isEmpty ? String(localized: "正在转成文字…") : dictation.liveText
        case .done(let text): text
        case .copied: String(localized: "没有插入，已复制，按 ⌘V 粘贴")
        case .failed(let reason): reason
        }
    }

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 12) {
                Image(systemName: "mic.fill")
                    .font(.system(size: 13, weight: .medium))
                    .accessibilityHidden(true)
                Text("转录")
                    .font(.system(size: 12, weight: .medium))
                    .fixedSize()
                indicator
                    .frame(width: 94, height: 28)
            }
            .frame(maxWidth: .infinity)

            Text(message)
                .font(.system(size: 12.5, weight: .medium))
                .lineLimit(1)
                .truncationMode(dictation.phase == .listening ? .head : .tail)
                .frame(maxWidth: .infinity, minHeight: 17, alignment: .leading)
                .accessibilityLabel(message)
        }
        .foregroundStyle(Color.white.opacity(0.92))
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(red: 25 / 255, green: 25 / 255, blue: 27 / 255),
                    in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(Color.white.opacity(0.13), lineWidth: 1)
        }
        .task(id: dictation.phase == .listening) {
            levels = Array(repeating: 0, count: 16)
            while dictation.phase == .listening, !Task.isCancelled {
                let level = dictation.liveLevel.isFinite ? CGFloat(dictation.liveLevel) : 0
                levels.removeFirst()
                levels.append(min(1, max(0, level)))
                do { try await Task.sleep(for: .milliseconds(50)) } catch { return }
            }
        }
    }

    @ViewBuilder
    private var indicator: some View {
        switch dictation.phase {
        case .preparing, .working:
            ProgressView()
                .controlSize(.small)
                .colorScheme(.dark)
                .accessibilityLabel(dictation.phase == .preparing ? "准备中" : "正在转成文字")
        case .done:
            Image(systemName: "checkmark")
                .font(.system(size: 12, weight: .semibold))
                .accessibilityLabel("转录完成")
        case .copied:
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
        case .failed:
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 14, weight: .medium))
                .accessibilityLabel("转录失败")
        case .idle, .listening:
            HStack(spacing: 2.6) {
                ForEach(levels.indices, id: \.self) { index in
                    Capsule()
                        .fill(.linearGradient(colors: [.white.opacity(0.98), .white.opacity(0.8)],
                                              startPoint: .top, endPoint: .bottom))
                        .frame(width: 3, height: 4 + levels[index] * 20)
                }
            }
            .animation(reduceMotion ? nil : .linear(duration: 0.05), value: levels)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("输入音量")
        }
    }
}
