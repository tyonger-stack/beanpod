import AppKit
import ApplicationServices
import Foundation

struct Target {
    let pid: pid_t
    let window: AXUIElement
    let created: Date
}
var targets: [String: Target] = [:]
func focusedWindow() -> (pid_t, AXUIElement)? {
    guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication else { return nil }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 1.0)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXFocusedWindowAttribute as CFString, &value) == .success,
          let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (app.processIdentifier, unsafeBitCast(value, to: AXUIElement.self))
}
func matches(_ target: Target) -> Bool {
    guard Date().timeIntervalSince(target.created) < 300, let current = focusedWindow() else { return false }
    return current.0 == target.pid && CFEqual(current.1, target.window)
}
func answer(_ request: [String: Any]) -> [String: Any] {
    targets = targets.filter { Date().timeIntervalSince($0.value.created) < 300 }
    guard let action = request["action"] as? String else { return ["error": "invalid action"] }
    if action == "keyState" {
        guard AXIsProcessTrusted() else { return ["error": "请在系统设置中允许辅助功能以检测按键松开"] }
        guard let shortcut = request["shortcut"] as? String else { return ["error": "invalid shortcut"] }
        let keys: [CGKeyCode]
        switch shortcut {
        case "F8": keys = [100]
        case "F9": keys = [101]
        case "F10": keys = [109]
        case "CommandOrControl+Shift+Space": keys = [49]
        default: return ["error": "invalid shortcut"]
        }
        let flags = CGEventSource.flagsState(.combinedSessionState)
        let modifiers = shortcut != "CommandOrControl+Shift+Space" || (flags.contains(.maskCommand) && flags.contains(.maskShift))
        return ["down": modifiers && keys.allSatisfy { CGEventSource.keyState(.combinedSessionState, key: $0) }]
    }
    if action == "permission" { return ["trusted": AXIsProcessTrusted()] }
    if action == "foreground" {
        guard let current = focusedWindow() else { return ["target": NSNull(), "trusted": AXIsProcessTrusted()] }
        if let existing = targets.first(where: { $0.value.pid == current.0 && CFEqual($0.value.window, current.1) }) { return ["target": existing.key, "trusted": true] }
        if targets.count >= 32 { targets.removeAll() }
        let token = UUID().uuidString
        targets[token] = Target(pid: current.0, window: current.1, created: Date())
        return ["target": token, "trusted": true]
    }
    if action == "paste" {
        guard AXIsProcessTrusted() else { return ["pasted": false, "reason": "accessibility"] }
        guard let token = request["target"] as? String, let target = targets[token],
              let text = request["text"] as? String, !text.isEmpty, text.count <= 200000,
              matches(target) else { return ["pasted": false, "reason": "focus"] }
        guard NSPasteboard.general.string(forType: .string) == text else { return ["pasted": false, "reason": "clipboard"] }
        guard let source = CGEventSource(stateID: .combinedSessionState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false) else { return ["pasted": false, "reason": "event"] }
        guard matches(target), NSPasteboard.general.string(forType: .string) == text else { return ["pasted": false, "reason": "changed"] }
        down.flags = .maskCommand; up.flags = .maskCommand
        down.postToPid(target.pid); up.postToPid(target.pid)
        targets.removeValue(forKey: token)
        return ["pasted": true]
    }
    return ["error": "invalid action"]
}
while let line = readLine() {
    autoreleasepool {
        guard line.utf8.count <= 1024 * 1024, let data = line.data(using: .utf8),
              let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = request["id"] as? Int else { return }
        var response = answer(request); response["id"] = id
        if let result = try? JSONSerialization.data(withJSONObject: response), let text = String(data: result, encoding: .utf8) {
            print(text); fflush(stdout)
        }
    }
}
