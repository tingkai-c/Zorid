import AppKit
import CoreGraphics

func point(_ arguments: [String], _ index: Int) -> CGPoint {
    CGPoint(x: Double(arguments[index])!, y: Double(arguments[index + 1])!)
}

func mouse(_ type: CGEventType, at location: CGPoint) {
    let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: location, mouseButton: .left)
    if type == .leftMouseDown || type == .leftMouseUp {
        event?.setIntegerValueField(.mouseEventClickState, value: 1)
    }
    event?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.08)
}

let arguments = CommandLine.arguments
switch arguments[1] {
case "can-post":
    print(CGPreflightPostEventAccess())
    exit(0)
case "drag":
    let start = point(arguments, 2)
    let end = point(arguments, 4)
    mouse(.mouseMoved, at: start)
    mouse(.leftMouseDown, at: start)
    let steps: [CGFloat] = [0.25, 0.5, 0.75, 1.0]
    for fraction in steps {
        mouse(.leftMouseDragged, at: CGPoint(
            x: start.x + (end.x - start.x) * fraction,
            y: start.y + (end.y - start.y) * fraction
        ))
    }
    mouse(.leftMouseUp, at: end)
    exit(0)
case "click":
    let location = point(arguments, 2)
    mouse(.mouseMoved, at: location)
    mouse(.leftMouseDown, at: location)
    mouse(.leftMouseUp, at: location)
    exit(0)
default:
    break
}

let pid = Int(arguments[1])!
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
guard let window = windows.first(where: {
    ($0[kCGWindowOwnerPID as String] as? Int) == pid &&
    ($0[kCGWindowLayer as String] as? Int) == 0
}), let id = window[kCGWindowNumber as String] as? Int else {
    fatalError("No visible window for process \(pid)")
}
print(id)
