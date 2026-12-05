import AppKit
import Foundation

@MainActor
final class DesktopPet: NSObject, NSApplicationDelegate {
    private let chromeBundle = "com.google.Chrome"
    private let originX = "DesktopPetOriginX"
    private let originY = "DesktopPetOriginY"
    private let size = NSSize(width: 120, height: 112)
    private var panel: NSPanel?
    private var face: PetFace?
    private var tick: Timer?
    private var lastStudioOpen: TimeInterval = -.infinity

    func applicationDidFinishLaunching(_ notification: Notification) {
        let panel = NSPanel(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.title = RecorderIdentity.name
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false

        let view = PetFace(frame: NSRect(origin: .zero, size: size))
        view.openStudio = { [weak self] in self?.openStudio() }
        view.dragFinished = { [weak self] in self?.rememberPosition() }
        view.menu = makeMenu()
        panel.contentView = view
        self.panel = panel
        self.face = view
        restorePosition()
        refresh()
        panel.orderFrontRegardless()

        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        RunLoop.main.add(timer, forMode: .common)
        tick = timer
        openStudio()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel?.orderFrontRegardless()
        openStudio()
        return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if urls.contains(where: { $0.scheme == "liverecorderpet" && $0.host == "studio" }) {
            openStudio()
        }
    }

    private func restorePosition() {
        guard let panel, let screen = NSScreen.main else { return }
        let visible = screen.visibleFrame
        let defaults = UserDefaults.standard
        if let x = defaults.object(forKey: originX) as? Double,
           let y = defaults.object(forKey: originY) as? Double {
            panel.setFrameOrigin(NSPoint(x: x, y: y))
            if NSScreen.screens.contains(where: { $0.visibleFrame.contains(panel.frame) }) { return }
        }
        panel.setFrameOrigin(NSPoint(x: visible.maxX - size.width - 32, y: visible.minY + 110))
    }

    private func rememberPosition() {
        guard let panel, let screen = panel.screen else { return }
        let visible = screen.visibleFrame.insetBy(dx: 6, dy: 6)
        let x = min(max(visible.minX, panel.frame.minX), visible.maxX - panel.frame.width)
        let y = min(max(visible.minY, panel.frame.minY), visible.maxY - panel.frame.height)
        panel.setFrameOrigin(NSPoint(x: x, y: y))
        UserDefaults.standard.set(x, forKey: originX)
        UserDefaults.standard.set(y, forKey: originY)
    }

    private func refresh() {
        let latest = PetStatus.read()
        let isConnected = latest?.connected == true
        let now = Date()
        let fresh = latest.map { now.timeIntervalSince($0.updatedAt) < 8 } ?? false
        let snapshot = isConnected ? latest?.recorder : nil
        switch snapshot?.phase {
        case .recording:
            if let started = snapshot?.startedAt {
                let seconds = max(0, Int(now.timeIntervalSince1970 - started / 1000))
                let time = seconds < 3600
                    ? String(format: "%02d:%02d", seconds / 60, seconds % 60)
                    : String(format: "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
                let name = (snapshot?.active ?? 0) > 1 ? "\(snapshot?.active ?? 0) 场" : snapshot?.platform?.title ?? "录制"
                face?.update(text: "\(name)  \(time)", light: .recording)
            } else {
                face?.update(text: "录制中", light: .recording)
            }
        case .starting:
            face?.update(text: "正在启动", light: .working)
        case .saving:
            face?.update(text: "正在保存", light: .working)
        case .saved where fresh:
            face?.update(text: "已保存", light: .success)
        case .incomplete where fresh:
            face?.update(text: "请查看工作台", light: .working)
        default:
            if isConnected {
                face?.update(text: "录制待命", light: .idle)
            } else {
                face?.update(text: "双击工作台", light: .offline)
            }
        }
    }

    private func chromeOpen(_ address: String) {
        let runningChrome = NSRunningApplication.runningApplications(withBundleIdentifier: chromeBundle).first?.bundleURL
        guard let url = URL(string: address),
              let chrome = runningChrome ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: chromeBundle) else {
            openGuide()
            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.open([url], withApplicationAt: chrome, configuration: configuration) { [weak self] _, error in
            if error != nil {
                Task { @MainActor [weak self] in self?.openGuide() }
            }
        }
    }

    @objc private func openStudio() {
        // Finder and a URL-open event can arrive together on a cold launch.
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastStudioOpen >= NSEvent.doubleClickInterval else { return }
        lastStudioOpen = now
        chromeOpen("chrome-extension://\(RecorderIdentity.extensionID)/launch.html")
    }

    @objc private func openGuide() {
        guard let path = Bundle.main.object(forInfoDictionaryKey: "LiveRecorderGuidePath") as? String else { return }
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }

    @objc private func openExtensions() {
        chromeOpen("chrome://extensions/")
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }

    private func makeMenu() -> NSMenu {
        let menu = NSMenu()
        let actions: [(String, Selector)] = [
            ("打开录制工作台", #selector(openStudio)),
            ("打开 Chrome 扩展管理", #selector(openExtensions)),
            ("安装与连接说明", #selector(openGuide)),
        ]
        for (title, action) in actions {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "退出桌宠", action: #selector(quit), keyEquivalent: "")
        quitItem.target = self
        menu.addItem(quitItem)
        return menu
    }
}

@MainActor
final class PetFace: NSView {
    enum Light {
        case idle, recording, working, success, offline

        var color: NSColor {
            switch self {
            case .idle, .success: return PetArtwork.teal
            case .recording: return PetArtwork.red
            case .working: return PetArtwork.gold
            case .offline: return PetArtwork.neutral
            }
        }
    }

    var openStudio: (() -> Void)?
    var dragFinished: (() -> Void)?
    private var pointerStart = NSPoint.zero
    private var frameStart = NSPoint.zero
    private var dragging = false
    private var text = "双击工作台"
    private var light: Light = .offline

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(RecorderIdentity.name + " · 桌宠")
        setAccessibilityValue(text)
        toolTip = "双击打开录制操作台，拖动可移动桌宠。"
        setAccessibilityHelp("双击打开录制操作台，拖动可移动桌宠，右键显示菜单。")
    }

    required init?(coder: NSCoder) {
        nil
    }

    override func accessibilityPerformPress() -> Bool {
        openStudio?()
        return true
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .pointingHand)
    }

    override func mouseDown(with event: NSEvent) {
        pointerStart = NSEvent.mouseLocation
        frameStart = window?.frame.origin ?? .zero
        dragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        let cursor = NSEvent.mouseLocation
        let dx = cursor.x - pointerStart.x
        let dy = cursor.y - pointerStart.y
        guard dragging || hypot(dx, dy) > 4 else { return }
        dragging = true
        window?.setFrameOrigin(NSPoint(x: frameStart.x + dx, y: frameStart.y + dy))
    }

    override func mouseUp(with event: NSEvent) {
        if dragging {
            dragFinished?()
        } else if event.clickCount == 2 && bounds.contains(convert(event.locationInWindow, from: nil)) {
            openStudio?()
        }
        dragging = false
    }

    override func rightMouseDown(with event: NSEvent) {
        if let menu { NSMenu.popUpContextMenu(menu, with: event, for: self) }
    }

    func update(text: String, light: Light) {
        if self.text != text { setAccessibilityValue(text) }
        self.text = text
        self.light = light
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let seconds = Date().timeIntervalSinceReferenceDate
        let blink = Int(seconds * 2) % 17 == 0
        let color = light == .recording && Int(seconds * 2) % 4 == 0
            ? light.color.withAlphaComponent(0.62) : light.color
        PetArtwork.drawComputer(light: color, blinking: blink, happy: light == .success)

        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedDigitSystemFont(ofSize: 10.5, weight: .semibold),
            .foregroundColor: PetArtwork.color(0xFBF5D7),
        ]
        let title = NSAttributedString(string: text, attributes: attrs)
        let width = min(112, max(66, title.size().width + 27))
        let left = (bounds.width - width) / 2
        PetArtwork.round(PetArtwork.rect(left, 1, width, 18), 9, fill: PetArtwork.dark,
                         stroke: light.color.withAlphaComponent(0.36))
        PetArtwork.dot(left + 8, 7, 5, color)
        title.draw(at: NSPoint(x: left + 18, y: 4))
    }
}

@main
struct RecorderPet {
    @MainActor
    static func main() throws {
        let arguments = CommandLine.arguments
        if arguments.count == 4, arguments[1] == "--make-icon", let size = Int(arguments[2]) {
            try PetArtwork.exportIcon(size: size, to: URL(fileURLWithPath: arguments[3]))
            return
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = DesktopPet()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
