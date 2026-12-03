import SwiftUI

struct SpeakerRelabelSheet: View {
    @Environment(BeanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let recording: Recording
    @State private var automatic = true
    @State private var count = "3"

    private var validCount: Int32? { SpeakerRelabel.count(from: count) }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("重新区分说话人").font(.title2.bold())
            Text("根据本机音频更新说话人标记和名称，沿用现有文字稿和时间点。")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Picker("说话人数", selection: $automatic) {
                Text("自动").tag(true)
                Text("指定人数").tag(false)
            }
            .pickerStyle(.radioGroup)
            if !automatic {
                TextField("人数", text: $count).textFieldStyle(.roundedBorder)
                    .accessibilityLabel("指定说话人数")
                if validCount == nil {
                    Text("请输入 1 到 2147483647 之间的整数。")
                        .font(.caption).foregroundStyle(.red)
                }
            }
            HStack {
                Spacer()
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("开始区分") {
                    store.relabelSpeakers(recording.id, speakerCount: automatic ? nil : validCount)
                    dismiss()
                }
                .keyboardShortcut(.defaultAction)
                .disabled((!automatic && validCount == nil) || !store.canRelabelSpeakers(recording))
            }
        }
        .padding(24).frame(width: 440)
    }
}
