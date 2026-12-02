import AppKit
import ApplicationServices
import Carbon

@MainActor
struct DictationInsertionTarget {
    private let application: NSRunningApplication
    private let element: AXUIElement
    private enum EditingMethod { case selectedText, paste }
    private let editingMethod: EditingMethod
    private let selection: CFRange
    private let originalValue: String?
    private static var pastePending = false

    enum Delivery { case inserted, copied, failed }

    var applicationName: String? { application.localizedName }

    static func capture() -> Self? {
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
              let application = NSWorkspace.shared.frontmostApplication,
              let element = focusedElement(in: application),
              let editingMethod = editingMethod(for: element), let selection = selectedRange(in: element) else { return nil }
        let target = Self(application: application, element: element, editingMethod: editingMethod, selection: selection,
                          originalValue: attribute(kAXValueAttribute, of: element) as? String)
        return target.isCurrent ? target : nil
    }

    static func deliver(_ text: String, to target: Self?) async -> Delivery {
        guard !text.isEmpty, !Task.isCancelled, !pastePending else { return .failed }
        let pasteboard = NSPasteboard.general
        guard let target, target.isCurrent else { return copy(text, to: pasteboard) }
        if target.editingMethod == .selectedText {
            var settable = DarwinBoolean(false)
            if AXUIElementIsAttributeSettable(target.element, kAXSelectedTextAttribute as CFString, &settable) == .success,
               settable.boolValue {
                // An AX error can follow a partial edit. Never retry the insertion.
                _ = AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString, text as CFString)
                return target.hasLanded(text) ? .inserted : copy(text, to: pasteboard)
            }
        }
        return await target.paste(text, using: pasteboard)
    }

    private static func copy(_ text: String, to pasteboard: NSPasteboard) -> Delivery {
        let item = NSPasteboardItem()
        guard item.setString(text, forType: .string) else { return .failed }
        pasteboard.clearContents()
        return pasteboard.writeObjects([item]) ? .copied : .failed
    }

    private func hasLanded(_ text: String) -> Bool {
        guard !application.isTerminated, !IsSecureEventInputEnabled(),
              Self.editingMethod(for: element) != nil,
              let current = Self.selectedRange(in: element), current.length == 0,
              selection.location <= Int.max - text.utf16.count,
              current.location == selection.location + text.utf16.count else { return false }
        if let originalValue {
            let original = originalValue as NSString
            guard selection.location <= original.length,
                  selection.length <= original.length - selection.location else { return false }
            let expected = original.replacingCharacters(in: NSRange(location: selection.location, length: selection.length), with: text)
            return Self.attribute(kAXValueAttribute, of: element) as? String == expected
        }
        return true
    }

    private var isCurrent: Bool {
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(), !application.isTerminated,
              NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier,
              let focused = Self.focusedElement(in: application), CFEqual(focused, element),
              Self.editingMethod(for: element) != nil, let current = Self.selectedRange(in: element),
              current.location == selection.location, current.length == selection.length else { return false }
        if let originalValue {
            guard let currentValue = Self.attribute(kAXValueAttribute, of: element) as? String,
                  currentValue == originalValue else { return false }
        }
        return true
    }

    private func paste(_ text: String, using pasteboard: NSPasteboard) async -> Delivery {
        guard let source = CGEventSource(stateID: .privateState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false) else {
            return Self.copy(text, to: pasteboard)
        }
        let saved = ClipboardSnapshot(pasteboard)
        guard !Task.isCancelled else { return .failed }
        guard Self.copy(text, to: pasteboard) == .copied else { return .failed }
        let writtenChangeCount = pasteboard.changeCount
        guard isCurrent, !Task.isCancelled else {
            return pasteboard.changeCount == writtenChangeCount ? .copied : .failed
        }
        guard pasteboard.changeCount == writtenChangeCount else { return .failed }
        Self.pastePending = true
        defer { Self.pastePending = false }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.postToPid(application.processIdentifier)
        up.postToPid(application.processIdentifier)
        let deadline = ContinuousClock.now.advanced(by: .seconds(1))
        while true {
            if hasLanded(text) {
                // A later copy owns the clipboard, even if its text is identical.
                if pasteboard.changeCount == writtenChangeCount { saved?.restore(to: pasteboard) }
                return .inserted
            }
            if Task.isCancelled || ContinuousClock.now >= deadline { break }
            do { try await Task.sleep(for: .milliseconds(50)) } catch { break }
        }
        return pasteboard.changeCount == writtenChangeCount ? .copied : .failed
    }

    private static func focusedElement(in application: NSRunningApplication) -> AXUIElement? {
        guard !application.isTerminated,
              let value = attribute(kAXFocusedUIElementAttribute,
                                    of: AXUIElementCreateApplication(application.processIdentifier)),
              CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        let element = value as! AXUIElement
        var pid: pid_t = 0
        guard AXUIElementGetPid(element, &pid) == .success, pid == application.processIdentifier else { return nil }
        return element
    }

    private static func editingMethod(for element: AXUIElement) -> EditingMethod? {
        guard let role = attribute(kAXRoleAttribute, of: element) as? String,
              [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(role),
              attribute(kAXEnabledAttribute, of: element) as? Bool != false,
              attribute("AXEditable", of: element) as? Bool != false else { return nil }
        var method = EditingMethod.selectedText
        var ancestor = element
        var visited: [AXUIElement] = []
        while !visited.contains(where: { CFEqual($0, ancestor) }) {
            visited.append(ancestor)
            if attribute(kAXRoleAttribute, of: ancestor) as? String == "AXWebArea" { method = .paste }
            if attribute(kAXSubroleAttribute, of: ancestor) as? String == kAXSecureTextFieldSubrole ||
                attribute("AXProtectedContent", of: ancestor) as? Bool == true { return nil }
            guard let parent = attribute(kAXParentAttribute, of: ancestor),
                  CFGetTypeID(parent) == AXUIElementGetTypeID() else { return method }
            ancestor = parent as! AXUIElement
        }
        return nil
    }

    private static func selectedRange(in element: AXUIElement) -> CFRange? {
        guard let value = attribute(kAXSelectedTextRangeAttribute, of: element),
              CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        let rangeValue = value as! AXValue
        guard AXValueGetType(rangeValue) == .cfRange else { return nil }
        var range = CFRange()
        guard AXValueGetValue(rangeValue, .cfRange, &range), range.location >= 0, range.length >= 0 else { return nil }
        return range
    }

    private static func attribute(_ name: String, of element: AXUIElement) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private struct ClipboardSnapshot {
        let changeCount: Int
        let items: [NSPasteboardItem]

        init?(_ pasteboard: NSPasteboard) {
            changeCount = pasteboard.changeCount
            var copies: [NSPasteboardItem] = []
            guard let originals = pasteboard.pasteboardItems else {
                guard pasteboard.types?.isEmpty != false, pasteboard.changeCount == changeCount else { return nil }
                items = []
                return
            }
            for item in originals {
                let copy = NSPasteboardItem()
                for type in item.types {
                    guard let data = item.data(forType: type), copy.setData(data, forType: type) else { return nil }
                }
                copies.append(copy)
            }
            guard pasteboard.changeCount == changeCount else { return nil }
            items = copies
        }

        func restore(to pasteboard: NSPasteboard) {
            pasteboard.clearContents()
            if !items.isEmpty { pasteboard.writeObjects(items) }
        }
    }
}
