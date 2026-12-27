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
        var s: Int?
        var w: CGFloat?
        var h: CGFloat?
        var data: String?
        var url: String?
        var fields: [Field]?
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
    var mode = Mode.touch { didSet { stage.place() } }
    var isWide = false { didSet { stage.measure() } }
    fileprivate(set) var isTyping = false
    /// The next letter goes with ⌘.
    var isCommand = false
    fileprivate(set) var percent = 100

    @ObservationIgnored let stage = PageStage()
    @ObservationIgnored fileprivate var fields: [Field] = []
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var sent = 0
    @ObservationIgnored private var server: Server?
    @ObservationIgnored private var ask = ""

    init() { stage.link = self }

    func open(_ server: Server, _ ask: String) {
        (self.server, self.ask, isTaken, isOver) = (server, ask, false, false)
        connect()
    }

    func close() {
        isOver = true
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
    }

    func send(_ kind: String, _ values: [String: Any] = [:]) {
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

    nonisolated private static func read(_ message: URLSessionWebSocketTask.Message) async -> (Said, UIImage?)? {
        guard case .string(let text) = message, let said = try? JSONDecoder().decode(Said.self, from: Data(text.utf8)) else { return nil }
        guard let data = said.data, let raw = Data(base64Encoded: data) else { return (said, nil) }
        return (said, await UIImage(data: raw)?.byPreparingForDisplay())
    }

    private func listen(_ current: URLSessionWebSocketTask) async {
        while socket === current, let message = try? await current.receive() {
            guard let (said, picture) = await Self.read(message), socket === current else { continue }
            hear(said, picture)
        }
        guard socket === current, !isOver, !isTaken else { return }
        socket = nil
        try? await Task.sleep(for: .seconds(1))
        if socket == nil, !isOver, !isTaken { connect() }
    }

    private func hear(_ said: Said, _ picture: UIImage?) {
        switch said.t {
        case "frame":
            send("ack", ["s": said.s ?? 0])
            if let picture { stage.show(picture, CGSize(width: said.w ?? 0, height: said.h ?? 0)) }
        case "still":
            if let picture { stage.sharpen(picture) }
        case "page":
            fields = said.fields ?? []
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

/// The part of the screen that holds the page.
final class PageStage: FingerView, UIKeyInput {
    fileprivate weak var link: PageLink?

    private let page = UIImageView()
    private let sharp = UIImageView()
    private let pointerView = UIImageView(image: UIImage(systemName: "cursorarrow", withConfiguration: UIImage.SymbolConfiguration(pointSize: 20, weight: .medium)))
    /// The page's size, and the highest the stage was at this width, so a keyboard does not squeeze it.
    private var size = CGSize.zero
    private var tallest = CGSize.zero
    private var zoom: CGFloat = 1
    /// Where the page's corner is on the stage.
    private var at = CGPoint.zero
    private var pointer = CGPoint.zero
    private var isRough = false
    private var clip: CGRect?
    private var resting: Task<Void, Never>?

    private let wide: CGFloat = 1280
    private let mostZoom: CGFloat = 5
    /// How far a tap may miss, in points on the screen.
    private let reach: CGFloat = 18

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        backgroundColor = .secondarySystemBackground
        pointerView.tintColor = .black
        pointerView.layer.shadowColor = UIColor.white.cgColor
        pointerView.layer.shadowOpacity = 1
        pointerView.layer.shadowRadius = 1.5
        pointerView.layer.shadowOffset = .zero
        for view in [page, sharp, pointerView] { addSubview(view) }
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
        guard let link, bounds.width > 0 else { return }
        if tallest.width != bounds.width { tallest = CGSize(width: bounds.width, height: 0) }
        if !link.isTyping || tallest.height == 0 { tallest.height = max(tallest.height, bounds.height) }
        let next = link.isWide ? CGSize(width: wide, height: (wide * tallest.height / bounds.width).rounded()) : CGSize(width: bounds.width.rounded(), height: tallest.height.rounded())
        if next != size {
            if next.width != size.width {
                (size, zoom, at) = (next, 1, .zero)
                zoom = least
                pointer = CGPoint(x: next.width / 2, y: min(next.height / 2, 300))
            }
            size = next
            link.send("size", ["w": Int(next.width), "h": Int(next.height), "phone": !link.isWide])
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
            y: h <= bounds.height ? 0 : min(0, max(bounds.height - h, at.y))
        )
        page.frame = CGRect(origin: at, size: CGSize(width: w, height: h))
        if let clip { sharp.frame = CGRect(x: at.x + clip.minX * zoom, y: at.y + clip.minY * zoom, width: clip.width * zoom, height: clip.height * zoom) }
        pointerView.isHidden = link.mode != .pad
        pointerView.frame.origin = CGPoint(x: at.x + pointer.x * zoom - 3, y: at.y + pointer.y * zoom - 2)
        hands = link.mode == .pad ? pointing : touching
        let percent = Int((zoom / least * 100).rounded())
        if link.percent != percent { link.percent = percent }
        askSharp()
    }

    fileprivate func show(_ picture: UIImage, _ size: CGSize) {
        // The first after a new size can still have the old shape.
        guard size.height > 0, picture.size.height > 0, abs(picture.size.width / picture.size.height - size.width / size.height) < 0.01 else { return }
        page.image = picture
        sharp.isHidden = true
        clip = nil
        isRough = true
        askSharp()
    }

    /// Once the page is at rest, a picture as sharp as the screen takes the place of the video's.
    private func askSharp() {
        resting?.cancel()
        guard isRough, size.width > 0 else { return }
        resting = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(160))
            guard !Task.isCancelled, let self else { return }
            let scale = min(4, traitCollection.displayScale * zoom)
            let (x, y) = (max(0, -at.x / zoom), max(0, -at.y / zoom))
            let part = CGRect(x: x, y: y, width: min(size.width - x, bounds.width / zoom), height: min(size.height - y, bounds.height / zoom))
            guard scale > 1.05, part.width >= 1, part.height >= 1 else { return }
            isRough = false
            clip = part
            link?.send("still", ["x": part.minX, "y": part.minY, "w": part.width, "h": part.height, "scale": scale])
        }
    }

    fileprivate func sharpen(_ picture: UIImage) {
        // Without a part in mind the page moved on while the picture was made.
        guard clip != nil else { return }
        sharp.image = picture
        sharp.isHidden = false
        place()
    }

    private func toPage(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - at.x) / zoom, y: (p.y - at.y) / zoom) }

    /// Zooms so that `fixed`, a point of the page, stays where it is on the screen.
    private func zoom(to next: CGFloat, _ fixed: CGPoint) {
        let to = min(mostZoom * least, max(least, next))
        at = CGPoint(x: at.x + fixed.x * (zoom - to), y: at.y + fixed.y * (zoom - to))
        zoom = to
        isRough = true
        place()
    }

    /// Zooms by `factor` around the pointer or the middle, or all the way out for 0.
    func step(_ factor: CGFloat) {
        zoom(to: factor == 0 ? least : zoom * factor, link?.mode == .pad ? pointer : toPage(CGPoint(x: bounds.midX, y: bounds.midY)))
    }

    /// Moves the view while there is more of it, and hands the rest to the page.
    private func scroll(_ dx: CGFloat, _ dy: CGFloat, _ on: CGPoint) {
        let rest = pan(dx, dy)
        guard abs(rest.x) >= 0.5 || abs(rest.y) >= 0.5 else { return }
        link?.send("wheel", ["x": on.x, "y": on.y, "dx": rest.x / zoom, "dy": rest.y / zoom])
    }

    @discardableResult
    private func pan(_ dx: CGFloat, _ dy: CGFloat) -> CGPoint {
        let from = at
        at = CGPoint(x: at.x - dx, y: at.y - dy)
        isRough = isRough || zoom > least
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
                if let field = link?.fields.first(where: { $0.rect.contains(self.pointer) }) { openKeyboard(field) }
            },
            glides: false
        )
    }

    private func tap(_ p: CGPoint) {
        let near = reach / zoom
        if let field = link?.fields.first(where: { $0.rect.insetBy(dx: -near, dy: -near).contains(p) }) { openKeyboard(field) } else if isFirstResponder { resignFirstResponder() }
        link?.send("tap", ["x": p.x, "y": p.y, "r": near])
    }

    private func press(_ kind: String, _ count: Int = 1) {
        link?.send("mouse", ["k": kind, "x": pointer.x, "y": pointer.y, "b": "left", "bs": kind == "up" ? 0 : 1, "c": count])
    }

    private func movePointer(_ dx: CGFloat, _ dy: CGFloat, _ isDragging: Bool) {
        pointer = CGPoint(x: min(size.width - 1, max(0, pointer.x + dx * 1.4 / zoom)), y: min(size.height - 1, max(0, pointer.y + dy * 1.4 / zoom)))
        // The view follows once the pointer nears its edge.
        let edge: CGFloat = 28
        let (x, y) = (at.x + pointer.x * zoom, at.y + pointer.y * zoom)
        at.x += x < edge ? edge - x : min(0, bounds.width - edge - x)
        at.y += y < edge ? edge - y : min(0, bounds.height - edge - y)
        isRough = isRough || zoom > least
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
            isRough = true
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
