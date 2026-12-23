// The macOS controls that background input has trouble with, one of each. Every effect is one line in the log.
// Usage: open -g -n Controls.app --args <log file> <folder the Open panel starts in>
import AppKit

let logPath = CommandLine.arguments[1]
let folder = CommandLine.arguments[2]
func record(_ line: String) {
  if !FileManager.default.fileExists(atPath: logPath) { FileManager.default.createFile(atPath: logPath, contents: nil) }
  let file = FileHandle(forWritingAtPath: logPath)!
  file.seekToEndOfFile(); file.write((line + "\n").data(using: .utf8)!); file.closeFile()
}
func floating(_ frame: NSRect, level: NSWindow.Level, content: NSView) -> NSPanel {
  let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  panel.level = level; panel.hidesOnDeactivate = false; panel.contentView = content
  return panel
}

/// A menu the app draws itself: its own window far above the normal level, with nothing for accessibility to name.
final class DrawnMenu: NSView {
  let items = ["New Group", "New Secret Chat", "New Channel"]
  override var isFlipped: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func draw(_ dirty: NSRect) {
    NSColor.windowBackgroundColor.setFill(); bounds.fill()
    for (i, item) in items.enumerated() { (item as NSString).draw(at: NSPoint(x: 16, y: CGFloat(i) * 33 + 8), withAttributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: NSColor.labelColor]) }
  }
  override func mouseDown(with event: NSEvent) {
    let row = Int(convert(event.locationInWindow, from: nil).y / 33)
    if items.indices.contains(row) { record("drawn-menu:\(items[row])"); window?.orderOut(nil) }
  }
}

final class Completions: NSView {
  var rows: [String] = [] { didSet { needsDisplay = true } }
  override var isFlipped: Bool { true }
  override func draw(_ dirty: NSRect) {
    NSColor.controlBackgroundColor.setFill(); bounds.fill()
    for (i, row) in rows.enumerated() { (row as NSString).draw(at: NSPoint(x: 8, y: CGFloat(i) * 22 + 4), withAttributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.labelColor]) }
  }
}

final class DragArea: NSView {
  var start = CGPoint.zero
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func draw(_ dirty: NSRect) { NSColor.systemTeal.setFill(); bounds.fill() }
  override func mouseDown(with event: NSEvent) { start = event.locationInWindow }
  override func mouseUp(with event: NSEvent) { record("drag:\(Int(event.locationInWindow.x - start.x))") }
}

final class App: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
  var window: NSWindow!, other: NSWindow!, menu: NSPanel!, list: NSPanel?, field: NSTextField!

  func applicationDidFinishLaunching(_ notification: Notification) {
    window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 480, height: 420), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "Controls"
    let view = window.contentView!
    func button(_ title: String, _ action: Selector?, _ x: CGFloat, _ y: CGFloat, _ width: CGFloat = 130) -> NSButton {
      let button = NSButton(title: title, target: self, action: action); button.frame = NSRect(x: x, y: y, width: width, height: 32); view.addSubview(button); return button
    }
    _ = button("Drawn menu", #selector(showDrawnMenu), 16, 372)
    _ = button("System menu", #selector(showSystemMenu), 330, 372)
    _ = button("Open file", #selector(openFile), 330, 300)
    _ = button("Save file", #selector(saveFile), 330, 268)
    _ = button("Delete note", #selector(ask), 330, 100)
    _ = button("Other document", #selector(otherDocument), 330, 336)
    _ = button("Save over", #selector(saveOver), 200, 100, 120)
    let choice = NSPopUpButton(frame: NSRect(x: 16, y: 40, width: 160, height: 28), pullsDown: false)
    choice.addItems(withTitles: ["Small", "Medium", "Large"]); choice.target = self; choice.action = #selector(picked); view.addSubview(choice)
    let context = NSMenu()
    for title in ["Copy link", "Pin"] { context.addItem(item(title)) }
    button("Right click me", nil, 260, 40, 160).menu = context
    field = NSTextField(frame: NSRect(x: 16, y: 320, width: 220, height: 24)); field.delegate = self; view.addSubview(field)
    view.addSubview(DragArea(frame: NSRect(x: 16, y: 160, width: 200, height: 60)))
    let scroll = NSScrollView(frame: NSRect(x: 240, y: 150, width: 220, height: 100)); scroll.hasVerticalScroller = true
    let text = NSTextView(frame: NSRect(x: 0, y: 0, width: 205, height: 100)); text.string = (1...80).map { "line \($0)" }.joined(separator: "\n"); text.isEditable = false
    scroll.documentView = text; view.addSubview(scroll); text.sizeToFit()
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: .main) { _ in record("scroll:\(Int(scroll.contentView.bounds.origin.y))") }
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [unowned self] event in
      if event.keyCode == 53, menu?.isVisible == true { menu.orderOut(nil); record("escape:drawn-menu"); return nil }
      return event
    }
    // Behind whatever the person has open.
    window.orderBack(nil); record("ready")
  }
  func item(_ title: String) -> NSMenuItem { let item = NSMenuItem(title: title, action: #selector(chose), keyEquivalent: ""); item.target = self; return item }
  @objc func chose(_ item: NSMenuItem) { record("system-menu:\(item.title)") }
  @objc func picked(_ choice: NSPopUpButton) { record("popup-button:\(choice.titleOfSelectedItem ?? "")") }
  @objc func showDrawnMenu() {
    let origin = window.convertPoint(toScreen: NSPoint(x: 16, y: 372 - 99))
    menu = floating(NSRect(origin: origin, size: NSSize(width: 200, height: 99)), level: NSWindow.Level(rawValue: 1000), content: DrawnMenu(frame: NSRect(x: 0, y: 0, width: 200, height: 99)))
    menu.orderFrontRegardless()
  }
  @objc func showSystemMenu(_ sender: NSButton) {
    let menu = NSMenu()
    for title in ["Rename", "Archive"] { menu.addItem(item(title)) }
    record("system-menu-open")
    DispatchQueue.main.async { menu.popUp(positioning: nil, at: NSPoint(x: 0, y: -4), in: sender); record("system-menu-closed") }
  }
  @objc func openFile() {
    let panel = NSOpenPanel()
    panel.directoryURL = URL(fileURLWithPath: folder)
    panel.beginSheetModal(for: window) { record("open:\($0 == .OK ? panel.url!.lastPathComponent : "cancel")") }
  }
  @objc func saveFile() {
    let panel = NSSavePanel()
    panel.beginSheetModal(for: window) { record("save:\($0 == .OK ? "saved" : "cancel")") }
  }
  /// A Save panel whose name is already taken, so that saving puts "Replace?" on top of it.
  @objc func saveOver() {
    let panel = NSSavePanel()
    panel.directoryURL = URL(fileURLWithPath: folder)
    panel.nameFieldStringValue = "a.txt"
    panel.beginSheetModal(for: window) { record("save-over:\($0 == .OK ? "saved" : "cancel")") }
  }
  @objc func ask() {
    let alert = NSAlert()
    alert.messageText = "Delete this note?"
    for title in ["Delete", "Keep"] { alert.addButton(withTitle: title) }
    alert.beginSheetModal(for: window) { record("alert:\($0 == .alertFirstButtonReturn ? "Delete" : "Keep")") }
    // Where "Keep" is in the sheet, in points from its top left, and how wide the sheet is.
    DispatchQueue.main.async {
      let keep = alert.buttons[1], middle = keep.convert(NSPoint(x: keep.bounds.midX, y: keep.bounds.midY), to: nil)
      record("keep-at:\(Int(middle.x)),\(Int(alert.window.frame.height - middle.y)),\(Int(alert.window.frame.width))")
    }
  }
  /// A second window of the app, in front of the first, with a Save panel of its own.
  @objc func otherDocument() {
    other = NSWindow(contentRect: NSRect(x: 330, y: 200, width: 480, height: 420), styleMask: [.titled], backing: .buffered, defer: false)
    other.title = "Other document"; other.isReleasedWhenClosed = false
    other.order(.above, relativeTo: window.windowNumber)
    let panel = NSSavePanel()
    panel.beginSheetModal(for: other) { record("other:\($0 == .OK ? "saved" : "cancel")"); self.other.orderOut(nil) }
  }
  func controlTextDidChange(_ notification: Notification) {
    record("field:\(field.stringValue)")
    let origin = window.convertPoint(toScreen: NSPoint(x: 16, y: 320 - 92))
    let list = self.list ?? floating(NSRect(origin: origin, size: NSSize(width: 220, height: 88)), level: .popUpMenu, content: Completions(frame: NSRect(x: 0, y: 0, width: 220, height: 88)))
    self.list = list
    (list.contentView as! Completions).rows = ["one", "two", "three"].map { "\(field.stringValue) \($0)" }
    if field.stringValue.isEmpty { list.orderOut(nil) } else { list.setFrameOrigin(origin); list.orderFrontRegardless() }
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(NSResponder.cancelOperation(_:)), list?.isVisible == true { list?.orderOut(nil); record("escape:completions"); return true }
    return false
  }
}

let app = NSApplication.shared
let delegate = App(); app.delegate = delegate; app.setActivationPolicy(.regular); app.run()
