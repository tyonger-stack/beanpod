import Foundation
import Speech

func emit(_ value: Any) {
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), let text = String(data: data, encoding: .utf8) { print(text) }
}
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(message.utf8)); exit(1)
}
let arguments = CommandLine.arguments
if arguments.count == 2 && arguments[1] == "--list" {
    let locales = SFSpeechRecognizer.supportedLocales().sorted { $0.identifier < $1.identifier }
    let recognizers: [[String: String]] = locales.compactMap { locale in
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else { return nil }
        return ["id": locale.identifier, "language": locale.identifier, "name": Locale.current.localizedString(forIdentifier: locale.identifier) ?? locale.identifier]
    }
    emit(["recognizers": recognizers, "authorization": SFSpeechRecognizer.authorizationStatus().rawValue]); exit(0)
}
guard arguments.count == 4 && arguments[1] == "--transcribe" else { fail("Usage: --list | --transcribe <locale> <wav>") }
var authorization: SFSpeechRecognizerAuthorizationStatus?
SFSpeechRecognizer.requestAuthorization { authorization = $0 }
let deadline = Date().addingTimeInterval(300)
while authorization == nil && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
guard authorization == .authorized else { fail("Apple Speech 未获授权。请在系统设置 → 隐私与安全性 → 语音识别允许 Beanpod Speech；终端启动时也请检查终端权限。") }
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: arguments[2])), recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { fail("Apple Speech 的此语言当前不支持本机识别。请在系统设置安装听写语言，或选择 Whisper。") }
let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: arguments[3]))
request.requiresOnDeviceRecognition = true
request.shouldReportPartialResults = false
request.addsPunctuation = true
var finished = false
var failure: String?
var output: [[String: Any]] = []
var transcript = ""
let task = recognizer.recognitionTask(with: request) { result, error in
    guard !finished else { return }
    if let result = result, result.isFinal {
        transcript = result.bestTranscription.formattedString
        output = result.bestTranscription.segments.map { ["text": $0.substring, "start": $0.timestamp, "end": $0.timestamp + $0.duration] }
        finished = true
    } else if let error = error { failure = error.localizedDescription; finished = true }
}
while !finished && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
if !finished { task.cancel(); fail("Apple Speech 识别超时。") }
if let failure = failure { fail("Apple Speech 转写失败：\(failure)") }
emit(["segments": output, "transcript": transcript])
