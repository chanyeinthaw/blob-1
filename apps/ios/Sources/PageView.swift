import SwiftUI

/// A page of the server's browser on this phone: its picture, and what fingers and keys do to it.
/// The server's side is `packages/browser/src/view.blood`.
@MainActor @Observable
final class PageLink {
    struct Field: Decodable {
        let box: [CGFloat]
        let kind: String
        let focus: Bool
        var rect: CGRect { box.count == 4 ? CGRect(x: box[0], y: box[1], width: box[2], height: box[3]) : .zero }
    }

    struct Option: Decodable {
        let label: String
        let off: Bool
    }

    struct List {
        let at: Int
        let options: [Option]
    }

    struct Question {
        let kind: String
        let message: String
    }

    nonisolated private struct Said: Decodable {
        let t: String
        var url: String?
        var fields: [Field]?
        var low: Bool?
        var at: Int?
        var options: [Option]?
        var kind: String?
        var message: String?
        var value: String?
        var text: String?
    }

    enum Mode { case touch, pad }

    private(set) var host = ""
    private(set) var isTaken = false
    private(set) var isOver = false
    var list: List?
    var question: Question?
    var answer = ""
    var mode = UserDefaults.standard.bool(forKey: "handoffPad") ? Mode.pad : .touch {
        didSet {
            UserDefaults.standard.set(mode == .pad, forKey: "handoffPad")
            stage.place()
        }
    }
    var isWide = false { didSet { stage.measure() } }
    fileprivate(set) var isTyping = false
    /// The next letter goes with ⌘.
    var isCommand = false

    @ObservationIgnored let stage = PageStage()
    @ObservationIgnored fileprivate var fields: [Field] = []
    /// Whether the page cannot be scrolled further down.
    @ObservationIgnored fileprivate var isLow = false
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var sent = 0
    @ObservationIgnored private var scrolled: (on: CGPoint, by: CGPoint)?
    @ObservationIgnored private var server: Server?
    @ObservationIgnored private var ask = ""

    init() {
        stage.link = self
        // The trackpad takes its gestures from the stage, also when it is open from the start.
        stage.place()
    }

    func open(_ server: Server, _ ask: String) {
        (self.server, self.ask, isTaken, isOver) = (server, ask, false, false)
        connect()
    }

    func close() {
        isOver = true
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
    }

    /// Scrolls wait for a frame, so that many go as one.
    fileprivate func scroll(_ on: CGPoint, _ dx: CGFloat, _ dy: CGFloat) {
        if scrolled == nil {
            Task {
                try? await Task.sleep(for: .milliseconds(16))
                flushScroll()
            }
        }
        scrolled = (on, CGPoint(x: (scrolled?.by.x ?? 0) + dx, y: (scrolled?.by.y ?? 0) + dy))
    }

    private func flushScroll() {
        guard let (on, by) = scrolled else { return }
        scrolled = nil
        send("wheel", ["x": on.x, "y": on.y, "dx": by.x, "dy": by.y])
    }

    func send(_ kind: String, _ values: [String: Any] = [:]) {
        // What came before it goes first.
        flushScroll()
        guard let socket else { return }
        sent += 1
        let order = values.merging(["t": kind, "n": sent]) { $1 }
        guard let data = try? JSONSerialization.data(withJSONObject: order) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    private func connect() {
        guard let next = server?.webSocket("/api/browser/view?ask=\(ask)") else { return }
        socket = next
        sent = 0
        next.resume()
        stage.startOver()
        Task { await listen(next) }
    }

    private enum Heard { case said(Said), picture(UIImage?, CGSize) }

    /// A picture comes as the page's width and height, two bytes each, and a JPEG.
    nonisolated private static func read(_ message: URLSessionWebSocketTask.Message) async -> Heard? {
        switch message {
        case .string(let text): return (try? JSONDecoder().decode(Said.self, from: Data(text.utf8))).map(Heard.said)
        case .data(let data) where data.count > 4:
            let about = [UInt8](data.prefix(4)).map(CGFloat.init)
            let size = CGSize(width: about[0] + about[1] * 256, height: about[2] + about[3] * 256)
            return .picture(await UIImage(data: data.dropFirst(4))?.byPreparingForDisplay(), size)
        default: return nil
        }
    }

    private func listen(_ current: URLSessionWebSocketTask) async {
        while socket === current, let message = try? await current.receive() {
            guard let heard = await Self.read(message), socket === current else { continue }
            switch heard {
            case .said(let said): hear(said)
            case .picture(let picture, let size):
                // The server sends the next ones as these are answered.
                send("ack")
                if let picture { stage.show(picture, size) }
            }
        }
        guard socket === current, !isOver, !isTaken else { return }
        socket = nil
        try? await Task.sleep(for: .seconds(1))
        if socket == nil, !isOver, !isTaken { connect() }
    }

    private func hear(_ said: Said) {
        switch said.t {
        case "page":
            fields = said.fields ?? []
            isLow = said.low ?? false
            host = said.url.flatMap { URL(string: $0)?.host() } ?? ""
            if let field = fields.first(where: \.focus) { stage.suit(field) }
        case "select": list = List(at: said.at ?? -1, options: said.options ?? [])
        case "dialog":
            answer = said.value ?? ""
            let kind = said.kind ?? ""
            question = kind.isEmpty ? nil : Question(kind: kind, message: kind == "beforeunload" ? "Leave this page?" : said.message ?? "")
        case "copied":
            if let text = said.text, !text.isEmpty { UIPasteboard.general.string = text }
        case "taken":
            isTaken = true
            socket?.cancel(with: .normalClosure, reason: nil)
            socket = nil
        case "ended": isOver = true
        default: break
        }
    }

    func reply(_ ok: Bool) {
        question = nil
        send("dialog", ["ok": ok, "text": answer])
    }

    func paste() {
        if let text = UIPasteboard.general.string { send("text", ["text": text]) }
    }

    /// Types what the keyboard gave, or does what it means with ⌘.
    fileprivate func type(_ text: String) {
        if isCommand {
            isCommand = false
            switch text.lowercased() {
            case "v": paste()
            case "c": send("edit", ["do": "copy"])
            case "x": send("edit", ["do": "cut"])
            case "a": send("edit", ["do": "selectAll"])
            case "z": send("edit", ["do": "undo"])
            default: break
            }
        } else if text == "\n" {
            send("press", ["key": "Enter"])
        } else if text.utf8.count == 1, text >= " ", text <= "~" {
            send("press", ["key": text])
        } else {
            send("text", ["text": text])
        }
    }
}

/// Where a finger or the pointer is on the page: a dot in a circle, seen on light and dark.
private final class Mark: UIView {
    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 28, height: 28))
        isUserInteractionEnabled = false
        let ring = CAShapeLayer()
        ring.path = UIBezierPath(ovalIn: bounds.insetBy(dx: 2, dy: 2)).cgPath
        ring.fillColor = UIColor.black.withAlphaComponent(0.12).cgColor
        ring.strokeColor = UIColor.white.cgColor
        ring.lineWidth = 2
        let dot = CAShapeLayer()
        dot.path = UIBezierPath(ovalIn: bounds.insetBy(dx: 11, dy: 11)).cgPath
        dot.fillColor = UIColor.white.cgColor
        layer.addSublayer(ring)
        layer.addSublayer(dot)
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.7
        layer.shadowRadius = 2
        layer.shadowOffset = .zero
    }

    required init?(coder: NSCoder) { nil }
}

/// The part of the screen that holds the page.
final class PageStage: FingerView, UIKeyInput {
    fileprivate weak var link: PageLink?

    private let page = UIImageView()
    private let pointerView = Mark()
    private let touch = UIImpactFeedbackGenerator(style: .light)
    /// The page's size, and the highest the stage was at this width, so a keyboard does not squeeze it.
    private var size = CGSize.zero
    private var tallest = CGSize.zero
    private var zoom: CGFloat = 1
    /// Where the page's corner is on the stage.
    private var at = CGPoint.zero
    private var pointer = CGPoint.zero
    /// Where what floats over the page begins, on the screen. The page can be lifted that far.
    var coverTop: CGFloat? { didSet { if coverTop != oldValue { uncover() } } }
    /// How much of the stage the bar takes at its bottom, where the page ends, so that nothing of it is under the bar.
    private var barHeight: CGFloat { link?.isTyping == true ? 0 : 60 + (window?.safeAreaInsets.bottom ?? 0) }

    private let wide: CGFloat = 1280
    private let mostZoom: CGFloat = 5
    /// How far a tap may miss, in points on the screen.
    private let reach: CGFloat = 18

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        backgroundColor = .systemBackground
        for view in [page, pointerView] { addSubview(view) }
        hands = touching
        isAccessibilityElement = true
        accessibilityLabel = "The page"
        accessibilityTraits = .allowsDirectInteraction
    }

    required init?(coder: NSCoder) { nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        measure()
    }

    // MARK: Its size and picture

    fileprivate func startOver() {
        size = .zero
        measure()
    }

    fileprivate func measure() {
        guard let link, window != nil, bounds.width > 0 else { return }
        if tallest.width != bounds.width { tallest = CGSize(width: bounds.width, height: 0) }
        if !link.isTyping || tallest.height == 0 { tallest.height = max(tallest.height, bounds.height - barHeight) }
        let next = link.isWide ? CGSize(width: wide, height: (wide * tallest.height / bounds.width).rounded()) : CGSize(width: bounds.width.rounded(), height: tallest.height.rounded())
        if next != size {
            if next.width != size.width {
                (size, zoom, at) = (next, 1, .zero)
                zoom = least
                pointer = CGPoint(x: next.width / 2, y: min(next.height / 2, 300))
            }
            size = next
            link.send("size", ["w": Int(next.width), "h": Int(next.height), "d": 2, "phone": !link.isWide])
        }
        zoom = max(zoom, least)
        place()
    }

    private var least: CGFloat { size.width == 0 ? 1 : min(1, bounds.width / size.width) }

    fileprivate func place() {
        guard let link else { return }
        let (w, h) = (size.width * zoom, size.height * zoom)
        at = CGPoint(
            x: w <= bounds.width ? (bounds.width - w) / 2 : min(0, max(bounds.width - w, at.x)),
            y: min(0, max(bounds.height - h - max(covered, barHeight), at.y))
        )
        page.frame = CGRect(origin: at, size: CGSize(width: w, height: h))
        pointerView.isHidden = link.mode != .pad
        pointerView.center = CGPoint(x: at.x + pointer.x * zoom, y: at.y + pointer.y * zoom)
        hands = link.mode == .pad ? pointing : touching
    }

    /// How much of the stage is under what floats over it.
    private var covered: CGFloat { coverTop.map { max(0, convert(bounds, to: nil).maxY - $0) } ?? 0 }

    private func uncover() {
        UIView.animate(withDuration: 0.25) { [self] in
            if link?.mode == .pad { follow() }
            place()
        }
    }

    /// Moves the view once the pointer nears its edge.
    private func follow() {
        let edge: CGFloat = 28
        let (x, y) = (at.x + pointer.x * zoom, at.y + pointer.y * zoom)
        at.x += x < edge ? edge - x : min(0, bounds.width - edge - x)
        at.y += y < edge ? edge - y : min(0, bounds.height - max(covered, barHeight) - edge - y)
    }

    fileprivate func show(_ picture: UIImage, _ size: CGSize) {
        // The first after a new size can still have the old shape.
        guard size.height > 0, picture.size.height > 0, abs(picture.size.width / picture.size.height - size.width / size.height) < 0.01 else { return }
        page.image = picture
    }

    private func toPage(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - at.x) / zoom, y: (p.y - at.y) / zoom) }

    /// Zooms so that `fixed`, a point of the page, stays where it is on the screen.
    private func zoom(to next: CGFloat, _ fixed: CGPoint) {
        let to = min(mostZoom * least, max(least, next))
        at = CGPoint(x: at.x + fixed.x * (zoom - to), y: at.y + fixed.y * (zoom - to))
        zoom = to
        place()
    }

    /// Moves the view while there is more of it, and hands the rest to the page.
    private func scroll(_ dx: CGFloat, _ dy: CGFloat, _ on: CGPoint) {
        guard let link else { return }
        // Only at its end the page is lifted over the trackpad. Before that it scrolls.
        let room = max(0, at.y - (bounds.height - barHeight - size.height * zoom))
        let up = link.isLow ? dy : min(dy, room)
        let left = pan(dx, up)
        let rest = CGPoint(x: left.x, y: left.y + dy - up)
        guard abs(rest.x) >= 0.5 || abs(rest.y) >= 0.5 else { return }
        link.scroll(on, rest.x / zoom, rest.y / zoom)
    }

    @discardableResult
    private func pan(_ dx: CGFloat, _ dy: CGFloat) -> CGPoint {
        let from = at
        at = CGPoint(x: at.x - dx, y: at.y - dy)
        place()
        return CGPoint(x: dx - (from.x - at.x), y: dy - (from.y - at.y))
    }

    // MARK: Fingers

    /// What fingers do to the page itself.
    private var touching: Hands {
        Hands(
            pinch: { [weak self] by, from, to in
                guard let self else { return }
                zoom(to: zoom * by, toPage(to))
                pan(from.x - to.x, from.y - to.y)
            },
            slide: nil,
            move: { [weak self] dx, dy, from, _ in
                guard let self else { return }
                scroll(-dx, -dy, toPage(from))
            },
            drag: nil,
            drop: {},
            tap: { [weak self] p, count in
                guard let self, let link else { return }
                if count == 2, link.isWide { zoom(to: zoom > least * 1.2 ? least : least * 2.4, toPage(p)) } else { tap(toPage(p)) }
            },
            glides: true
        )
    }

    /// What they do when they move a pointer, as on a trackpad.
    private var pointing: Hands {
        Hands(
            pinch: { [weak self] by, _, _ in
                guard let self else { return }
                zoom(to: zoom * by, pointer)
            },
            slide: { [weak self] from, to in
                guard let self else { return }
                scroll(from.x - to.x, from.y - to.y, pointer)
            },
            move: { [weak self] dx, dy, _, isDragging in self?.movePointer(dx, dy, isDragging) },
            drag: { [weak self] in self?.press("down") },
            drop: { [weak self] in self?.press("up") },
            tap: { [weak self] _, count in
                guard let self else { return }
                press("down", count)
                press("up", count)
                confirm(pointerView)
                if let field = link?.fields.first(where: { $0.rect.contains(self.pointer) }) { openKeyboard(field) }
            },
            glides: false
        )
    }

    private func tap(_ p: CGPoint) {
        let near = reach / zoom
        if let field = link?.fields.first(where: { $0.rect.insetBy(dx: -near, dy: -near).contains(p) }) { openKeyboard(field) } else if isFirstResponder { resignFirstResponder() }
        link?.send("tap", ["x": p.x, "y": p.y, "r": near])
        let mark = Mark()
        mark.center = CGPoint(x: at.x + p.x * zoom, y: at.y + p.y * zoom)
        addSubview(mark)
        confirm(mark) { mark.removeFromSuperview() }
    }

    /// Shows and lets feel at once that a tap was taken, before the page answers.
    private func confirm(_ mark: Mark, then done: @escaping () -> Void = {}) {
        touch.impactOccurred()
        mark.transform = CGAffineTransform(scaleX: 0.65, y: 0.65)
        UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
            mark.transform = .identity
            if mark !== self.pointerView { mark.alpha = 0 }
        } completion: { _ in done() }
    }

    private func press(_ kind: String, _ count: Int = 1) {
        link?.send("mouse", ["k": kind, "x": pointer.x, "y": pointer.y, "b": "left", "bs": kind == "up" ? 0 : 1, "c": count])
    }

    private func movePointer(_ dx: CGFloat, _ dy: CGFloat, _ isDragging: Bool) {
        pointer = CGPoint(x: min(size.width - 1, max(0, pointer.x + dx * 1.4 / zoom)), y: min(size.height - 1, max(0, pointer.y + dy * 1.4 / zoom)))
        follow()
        place()
        link?.send("mouse", ["k": "move", "x": pointer.x, "y": pointer.y, "b": "none", "bs": isDragging ? 1 : 0, "c": 0])
    }

    // MARK: Keys

    var keyboardType = UIKeyboardType.default
    var autocorrectionType = UITextAutocorrectionType.no
    var autocapitalizationType = UITextAutocapitalizationType.none
    var spellCheckingType = UITextSpellCheckingType.no
    var smartQuotesType = UITextSmartQuotesType.no
    var smartDashesType = UITextSmartDashesType.no
    var hasText: Bool { true }

    override var canBecomeFirstResponder: Bool { true }

    override func becomeFirstResponder() -> Bool {
        let has = super.becomeFirstResponder()
        if has { link?.isTyping = true }
        return has
    }

    @discardableResult
    override func resignFirstResponder() -> Bool {
        let gone = super.resignFirstResponder()
        if gone {
            link?.isTyping = false
            link?.isCommand = false
        }
        return gone
    }

    func insertText(_ text: String) { link?.type(text) }
    func deleteBackward() { link?.send("press", ["key": "Backspace"]) }

    /// Gives the keyboard the keys a field wants.
    fileprivate func suit(_ field: PageLink.Field) {
        let type: UIKeyboardType = switch field.kind {
        case "email": .emailAddress
        case "tel": .phonePad
        case "url": .URL
        case "numeric": .numberPad
        case "decimal", "number": .decimalPad
        case "search": .webSearch
        default: .default
        }
        guard type != keyboardType else { return }
        keyboardType = type
        reloadInputViews()
    }

    func openKeyboard() { openKeyboard(link?.fields.first(where: \.focus)) }

    private func openKeyboard(_ field: PageLink.Field?) {
        if let field { suit(field) }
        _ = becomeFirstResponder()
        guard let field else { return }
        Task { [weak self] in
            // Once the keyboard is up, the field sits in the middle of what is left.
            try? await Task.sleep(for: .milliseconds(400))
            guard let self else { return }
            at = CGPoint(x: bounds.midX - field.rect.midX * zoom, y: bounds.midY - field.rect.midY * zoom)
            place()
        }
    }
}

struct PageStageView: UIViewRepresentable {
    let link: PageLink
    func makeUIView(context: Context) -> PageStage { link.stage }
    func updateUIView(_ view: PageStage, context: Context) {}
}

/// The pad under the page, whose fingers do what they do on the page in this mode.
struct TrackpadView: UIViewRepresentable {
    let link: PageLink

    func makeUIView(context: Context) -> FingerView {
        let pad = FingerView()
        pad.isAccessibilityElement = true
        pad.accessibilityLabel = "Trackpad"
        pad.accessibilityTraits = .allowsDirectInteraction
        pad.hands = link.stage.hands
        return pad
    }

    func updateUIView(_ pad: FingerView, context: Context) { pad.hands = link.stage.hands }
}
