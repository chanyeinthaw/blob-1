import SwiftUI

/// An icon that all of our apps share, from `icons` in the repository. Its line and solid versions take the text's colour.
struct Icon: View {
    enum Style: String { case color, line, solid }

    let name: String
    var style = Style.color
    let side: CGFloat

    var body: some View { Image("\(style.rawValue)-\(name)").resizable().scaledToFit().frame(width: side, height: side).accessibilityHidden(true) }
}

/// The look of the app's pages: near white, with outlined cards on them.
extension Color {
    static let page = Color(UIColor { $0.userInterfaceStyle == .dark ? .black : UIColor(white: 0.988, alpha: 1) })
    /// A card that lies on the page, which in the dark only a lighter shade can show.
    static let raised = Color(UIColor { $0.userInterfaceStyle == .dark ? .secondarySystemBackground : .white })
    static let edge = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.09) : UIColor(white: 0, alpha: 0.09) })
}

extension View {
    /// A list or form on the app's page. Its rows need `cardRows`.
    func onPage() -> some View { scrollContentBackground(.hidden).background(Color.page.ignoresSafeArea()) }
    /// Gives the rows of a grouped list one outline around each section.
    func cardRows() -> some View { listRowBackground(CardRow()) }
    /// A search field at the bottom of the page.
    func searchField(_ text: Binding<String>, _ prompt: String = "Search") -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                SearchField(text: text, prompt: prompt)
                TabSpace()
            }
            .veiled()
        }
    }
    /// Lets the page fade out behind the controls at its bottom.
    func veiled() -> some View { background { Veil().ignoresSafeArea(edges: .bottom) } }
    /// Keeps the end of a page clear of the tabs, which lie over it. Every page under them needs this or `searchField`.
    func aboveTabs() -> some View { modifier(BottomBar()) }
    /// The outlined square that a list's icon is in.
    func iconTile(_ side: CGFloat = 44) -> some View {
        frame(width: side, height: side).background(Color.raised, in: .rect(cornerRadius: side * 0.27))
            .overlay { RoundedRectangle(cornerRadius: side * 0.27).strokeBorder(Color.edge) }
    }
}

/// The solid end of a page, with room for the tabs. A line marks its top while more of the page is under it.
private struct BottomBar: ViewModifier {
    @State private var hasMore = false
    @Environment(\.displayScale) private var scale

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height + $0.contentInsets.bottom - $0.contentOffset.y - $0.containerSize.height > 1 } action: { _, more in hasMore = more }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                TabSpace()
                    .frame(maxWidth: .infinity)
                    .background { Color.page.ignoresSafeArea(edges: .bottom) }
                    .overlay(alignment: .top) { Rectangle().fill(Color.edge).frame(height: 1 / scale).opacity(hasMore ? 1 : 0) }
            }
    }
}

/// The room that the tabs take.
struct TabSpace: View {
    @Environment(Navigator.self) private var navigator

    var body: some View { if !navigator.isTyping { Color.clear.frame(height: 58) } }
}

/// What lies behind a message box or search field and the tabs, as one: clear at its top, where the page scrolls in under it, and
/// solid at the end of the screen. It is part of each page, so that it moves and dims with it.
private struct Veil: View {
    var body: some View {
        VStack(spacing: 0) {
            fade([(0, 0), (0.25, 0.35), (0.6, 0.82), (1, 0.98)]).frame(height: 56)
            fade([(0, 0.98), (0.3, 1), (1, 1)])
        }
        .allowsHitTesting(false)
    }

    private func fade(_ stops: [(at: CGFloat, opacity: Double)]) -> LinearGradient {
        LinearGradient(stops: stops.map { .init(color: .page.opacity($0.opacity), location: $0.at) }, startPoint: .top, endPoint: .bottom)
    }
}

/// The part of a section's outline that belongs to one row. SwiftUI does not say where a row is in its section, but the
/// collection view under a list does.
private struct CardRow: UIViewRepresentable {
    func makeUIView(context: Context) -> CardEdge { CardEdge() }
    func updateUIView(_ view: CardEdge, context: Context) { view.setNeedsLayout() }
}

private final class CardEdge: UIView {
    override static var layerClass: AnyClass { CAShapeLayer.self }
    private var shape: CAShapeLayer { layer as! CAShapeLayer }
    private weak var cell: UICollectionViewCell?
    private weak var list: UICollectionView?
    private var watches: [NSKeyValueObservation] = []

    init() {
        super.init(frame: .zero)
        shape.lineWidth = 1
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: CardEdge, _) in view.setNeedsLayout() }
    }

    required init?(coder: NSCoder) { nil }

    /// Finds the cell this is in now. A list uses its cells again for other rows, and only moves them then, so the row is
    /// looked up by where the cell is. When a row comes or goes, the list's size tells the ones beside it.
    private func settle() {
        var view = superview
        while let now = view, !(now is UICollectionViewCell) { view = now.superview }
        let found = view as? UICollectionViewCell
        while let now = view, !(now is UICollectionView) { view = now.superview }
        guard found !== cell || view !== list else { return }
        (cell, list) = (found, view as? UICollectionView)
        watches = []
        guard let cell, let list else { return }
        watches = [
            cell.observe(\.center) { [weak self] _, _ in MainActor.assumeIsolated { self?.setNeedsLayout() } },
            list.observe(\.contentSize) { [weak self] _, _ in MainActor.assumeIsolated { self?.setNeedsLayout() } },
        ]
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        settle()
        guard let cell, let list, let at = list.indexPathForItem(at: cell.center) ?? list.indexPath(for: cell) else { return }
        let count = list.numberOfItems(inSection: at.section)
        let (isFirst, isLast) = (at.item == 0, at.item == count - 1)
        let box = bounds.insetBy(dx: 0.5, dy: 0)
        let (top, bottom, r) = (isFirst ? 0.5 : -1, isLast ? bounds.height - 0.5 : bounds.height + 1, min(26, bounds.height / 2))
        let path = UIBezierPath()
        path.move(to: .init(x: box.minX, y: isLast ? bottom - r : bottom))
        path.addLine(to: .init(x: box.minX, y: isFirst ? top + r : top))
        if isFirst {
            path.addArc(withCenter: .init(x: box.minX + r, y: top + r), radius: r, startAngle: .pi, endAngle: .pi * 1.5, clockwise: true)
            path.addLine(to: .init(x: box.maxX - r, y: top))
            path.addArc(withCenter: .init(x: box.maxX - r, y: top + r), radius: r, startAngle: .pi * 1.5, endAngle: 0, clockwise: true)
        } else { path.move(to: .init(x: box.maxX, y: top)) }
        path.addLine(to: .init(x: box.maxX, y: isLast ? bottom - r : bottom))
        if isLast {
            path.addArc(withCenter: .init(x: box.maxX - r, y: bottom - r), radius: r, startAngle: 0, endAngle: .pi / 2, clockwise: true)
            path.addLine(to: .init(x: box.minX + r, y: bottom))
            path.addArc(withCenter: .init(x: box.minX + r, y: bottom - r), radius: r, startAngle: .pi / 2, endAngle: .pi, clockwise: true)
        }
        shape.path = path.cgPath
        shape.fillColor = nil
        shape.strokeColor = UIColor(Color.edge).resolvedColor(with: traitCollection).cgColor
        backgroundColor = UIColor(Color.raised)
        layer.cornerRadius = r
        layer.maskedCorners = isFirst && isLast ? [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner]
            : isFirst ? [.layerMinXMinYCorner, .layerMaxXMinYCorner] : isLast ? [.layerMinXMaxYCorner, .layerMaxXMaxYCorner] : []
    }
}

/// The choices at the top of a page, of which one is on.
struct FilterTabs<Value: Hashable>: View {
    let options: [(value: Value, label: String, count: Int)]
    @Binding var choice: Value

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 2) { ForEach(options, id: \.value) { tab($0.value, $0.label, $0.count) } }.padding(.horizontal, 14)
        }
        .scrollIndicators(.hidden)
        .padding(.bottom, 8)
        .sensoryFeedback(.selection, trigger: choice)
    }

    private func tab(_ value: Value, _ label: String, _ count: Int) -> some View {
        let isOn = choice == value
        return Button { withAnimation(.snappy(duration: 0.2)) { choice = value } } label: {
            HStack(spacing: 5) {
                Text(label)
                if count > 0 { Text(count, format: .number).font(.subheadline).foregroundStyle(Color.secondary) }
            }
            .fontWeight(.medium)
            .foregroundStyle(isOn ? Color.primary : Color.secondary)
            .padding(.horizontal, 16).frame(height: 44)
            .background(isOn ? Color(.tertiarySystemFill) : .clear, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

/// The search field at the bottom of a page. While it is in use an X beside it ends that.
struct SearchField: View {
    @Binding var text: String
    var prompt = "Search"
    /// Set for a page that is only there to search: it starts with the keyboard up, and the X leaves it.
    var leave: (() -> Void)?
    @FocusState private var isFocused: Bool

    private var isInUse: Bool { isFocused || !text.isEmpty || leave != nil }

    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 12) {
                Icon(name: "search", style: .line, side: 23)
                TextField(prompt, text: $text, prompt: Text(isInUse ? prompt : "")).focused($isFocused)
                    .autocorrectionDisabled().submitLabel(.search)
            }
            .padding(.horizontal, 16).frame(height: 48)
            .overlay { if !isInUse { Text(prompt).foregroundStyle(Color.secondary).allowsHitTesting(false).accessibilityHidden(true) } }
            .contentShape(.capsule)
            .onTapGesture { isFocused = true }
            .glassEffect(.regular.interactive(), in: .capsule)
            if isInUse {
                Button("Close", systemImage: "xmark") {
                    text = ""
                    isFocused = false
                    leave?()
                }
                .labelStyle(.iconOnly).font(.title3.weight(.medium)).buttonStyle(.plain)
                .frame(width: 48, height: 48).contentShape(.circle)
                .glassEffect(.regular.interactive(), in: .circle)
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 8)
        .animation(.snappy(duration: 0.25), value: isInUse)
        .onAppear { if leave != nil { isFocused = true } }
    }
}
