import SwiftUI

/// Stands in front of the app while its server has no main model, which a computer sets up.
struct SetupGate: View {
    @Environment(Server.self) private var server
    @State private var needsSetup = false

    var body: some View {
        Group {
            if needsSetup {
                ContentUnavailableView {
                    Label("Finish Setup on a Computer", systemImage: "desktopcomputer")
                } description: {
                    Text("Blob-1 needs a model first. Open it on a Mac or in a browser there.")
                } actions: {
                    Button("Change Server") { server.changeServer() }
                }
            } else {
                Shell()
            }
        }
        .task(id: server.revision("models")) {
            guard server.isConnected, let models = try? await server.call("models.get", as: Models.self) else { return }
            needsSetup = models.main == nil
        }
    }
}

/// The signed-in app: three tabs, and a menu that slides in over the page while that blurs.
struct Shell: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges
    @State private var main = Conversation()
    /// How far the menu is open while a finger moves it, from 0 to 1.
    @State private var dragged: CGFloat?

    var body: some View {
        @Bindable var navigator = navigator
        let shown = dragged ?? (navigator.showsMenu ? 1 : 0)
        ZStack(alignment: .leading) {
            // The system's own bar cannot look like this one, which stays while pages open and close above it.
            TabView(selection: $navigator.place) {
                Tab(value: .chat) { ChatPlace(main: main).toolbarVisibility(.hidden, for: .tabBar) }
                Tab(value: .inbox) { InboxPlace().toolbarVisibility(.hidden, for: .tabBar) }
                Tab(value: .more) { MorePlace(main: main).toolbarVisibility(.hidden, for: .tabBar) }
            }
            .overlay(alignment: .bottom) { if showsTabs { TabBar().transition(.opacity) } }
            // Pages fade out under their header, without a line.
            .scrollEdgeEffectStyle(.soft, for: .top)
            .blur(radius: shown * 16)
            .allowsHitTesting(shown == 0)
            .accessibilityHidden(navigator.showsMenu)
            if shown > 0 {
                LinearGradient(colors: [Color(.secondarySystemBackground), Color(.secondarySystemBackground).opacity(0.75), Color(.systemBackground).opacity(0.1)], startPoint: .leading, endPoint: .trailing)
                    .ignoresSafeArea()
                    .opacity(shown)
                    .contentShape(.rect)
                    .onTapGesture { navigator.setMenu(false) }
                    .accessibilityLabel("Close menu")
                    .accessibilityAddTraits(.isButton)
                SideMenu(main: main).offset(x: (shown - 1) * 90).opacity(shown)
            }
        }
        .gesture(MenuPan(isOpen: navigator.showsMenu, isEnabled: navigator.isAtRoot) { distance in
            if dragged == nil { endEditing() }
            dragged = min(max((navigator.showsMenu ? 1 : 0) + distance / 260, 0), 1)
        } ended: { speed in
            let opens = abs(speed) > 350 ? speed > 0 : (dragged ?? 0) > 0.5
            withAnimation(.snappy(duration: 0.32)) {
                navigator.showsMenu = opens
                dragged = nil
            }
        })
        .sensoryFeedback(.impact(weight: .light), trigger: navigator.showsMenu)
        .sensoryFeedback(.selection, trigger: navigator.place)
        .onChange(of: navigator.showsMenu) { _, shows in if shows { endEditing() } }
        .task(id: server.revision("chat", "inbox")) { if server.isConnected { await badges.refresh(server) } }
        // So that these can be read offline before they were ever opened.
        .task(id: server.revision("inbox")) {
            if server.isConnected { _ = try? await server.call("inbox.list", InboxRequest(status: "open"), as: InboxPage.self, keep: "inbox-open") }
        }
        .task(id: server.revision("schedule")) {
            if server.isConnected { _ = try? await server.call("schedules.get", as: ScheduleState.self, keep: "schedules") }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in withAnimation(.snappy(duration: 0.25)) { navigator.isTyping = true } }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in withAnimation(.snappy(duration: 0.25)) { navigator.isTyping = false } }
    }

    /// Not in a conversation or something from the Inbox, which have a message box there.
    private var showsTabs: Bool { !navigator.isTyping && (navigator.place == .more || navigator.isAtRoot) }

    private func endEditing() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}

/// The tabs, at the bottom of the app. What marks the chosen one lies flat and grey, and turns to glass while it moves:
/// from tab to tab after a tap, or under a finger that is dragged along.
struct TabBar: View {
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges
    /// Where the mark is while a finger moves it, from the left.
    @State private var held: CGFloat?
    @State private var isGlass = false
    /// Counts moves, so that only the end of the last one lays the mark flat again.
    @State private var moves = 0

    private static let places: [Navigator.Place] = [.chat, .inbox, .more]
    private static let size = CGSize(width: 70, height: 46)
    private static let step: CGFloat = 84

    private var chosen: Int { Self.places.firstIndex(of: navigator.place) ?? 0 }
    /// The tab that the mark is over.
    private var over: Int { held.map(Self.nearest) ?? chosen }

    private static func nearest(_ x: CGFloat) -> Int { min(max(Int((x / step).rounded()), 0), places.count - 1) }

    var body: some View {
        HStack(spacing: Self.step - Self.size.width) {
            tab(0, "Blob", count: badges.chat) { color, _ in BlobFace(isAwake: false, color: color).frame(width: 27, height: 27) }
            tab(1, "Inbox", count: badges.inbox) { Icon(name: "inbox", style: $1, side: 25).foregroundStyle($0) }
            tab(2, "More", count: 0) { Icon(name: "more", style: $1, side: 25).foregroundStyle($0) }
        }
        .font(.title3.weight(.medium))
        .background(alignment: .leading) { mark }
        .contentShape(.rect)
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { drag in
                    let x = min(max(drag.location.x - Self.size.width / 2, 0), Self.step * CGFloat(Self.places.count - 1))
                    // A finger that only taps moves the mark when it lets go.
                    guard held != nil || abs(drag.translation.width) > 8 else { return }
                    moves += 1
                    withAnimation(.spring(duration: 0.25, bounce: 0.2)) { (held, isGlass) = (x, true) }
                }
                .onEnded { drag in choose(Self.nearest(drag.location.x - Self.size.width / 2)) }
        )
        .padding(.top, 4).padding(.bottom, 0)
        .frame(maxWidth: .infinity)
        .sensoryFeedback(.selection, trigger: over)
    }

    private var mark: some View {
        ZStack {
            Capsule().fill(Color(.secondarySystemFill)).opacity(isGlass ? 0 : 1)
            if isGlass { Color.clear.glassEffect(.regular.interactive(), in: .capsule).transition(.opacity) }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .scaleEffect(x: isGlass ? 1.16 : 1, y: isGlass ? 1.1 : 1)
        .offset(x: held ?? CGFloat(chosen) * Self.step)
    }

    private func choose(_ index: Int) {
        moves += 1
        let move = moves
        withAnimation(.easeOut(duration: 0.12)) { isGlass = true }
        withAnimation(.spring(duration: 0.38, bounce: 0.25)) {
            held = nil
            navigator.place = Self.places[index]
        } completion: {
            guard move == moves else { return }
            withAnimation(.easeOut(duration: 0.2)) { isGlass = false }
        }
    }

    private func tab(_ index: Int, _ name: String, count: Int, @ViewBuilder _ picture: (Color, Icon.Style) -> some View) -> some View {
        let isOn = over == index
        return picture(isOn ? .primary : .secondary, isOn ? .solid : .line)
            .frame(width: Self.size.width, height: Self.size.height)
            .overlay(alignment: .topTrailing) {
                if count > 0, !isOn {
                    Text(count, format: .number).font(.caption2.weight(.bold)).foregroundStyle(.white)
                        .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18).background(.brand, in: .capsule).offset(x: -10, y: 3)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityValue(count > 0 ? "\(count) unread" : "")
            .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { choose(index) }
    }
}

/// What the other tabs do not have, as tiles. A page grows out of its tile, and goes back into it.
struct MorePlace: View {
    let main: Conversation
    @Environment(Navigator.self) private var navigator
    @Namespace private var tiles

    var body: some View {
        @Bindable var navigator = navigator
        NavigationStack(path: $navigator.more) {
            ScrollView {
                LazyVGrid(columns: [GridItem(spacing: 14), GridItem()], spacing: 14) {
                    tile(.tasks, "Tasks", count: main.tasks)
                    tile(.schedules, "Schedules")
                    tile(.files, "Files")
                    tile(.machines, "Devices")
                    tile(.skills, "Skills")
                    tile(.browser, "Browser")
                }
                .padding(16)
            }
            .background(Color.page)
            .aboveTabs()
            .navigationTitle("More")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                MenuButton()
                ToolbarItem(placement: .topBarTrailing) { NavigationLink(value: Navigator.Section.settings) { Label { Text("Settings") } icon: { Icon(name: "settings", style: .line, side: 25) } }.tint(Color.primary) }
                    .matchedTransitionSource(id: Navigator.Section.settings, in: tiles)
            }
            .navigationDestination(for: Navigator.Section.self) { page in
                Group {
                    switch page {
                    case .tasks: TasksPlace()
                    case .schedules: SchedulesPlace()
                    case .files: FilesPlace()
                    case .machines: MachinesPlace()
                    case .skills: SkillSettings()
                    case .browser: BrowserSettings()
                    case .settings: SettingsPage()
                    }
                }
                .background { NoPullToClose().frame(width: 0, height: 0) }
                .navigationTransition(.zoom(sourceID: page, in: tiles))
            }
        }
    }

    private func tile(_ page: Navigator.Section, _ name: String, count: Int = 0) -> some View {
        NavigationLink(value: page) {
            VStack(alignment: .leading) {
                HStack {
                    Text(name).font(.headline.weight(.medium))
                    Spacer(minLength: 0)
                    if count > 0 { Text(count, format: .number).font(.footnote.weight(.semibold)).foregroundStyle(Color.secondary) }
                }
                Spacer(minLength: 0)
                Icon(name: name.lowercased(), side: 34)
            }
            .padding(18)
            .frame(height: 118)
            .background(Color.raised, in: .rect(cornerRadius: 28))
            .overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(Color.edge) }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .matchedTransitionSource(id: page, in: tiles) { $0.background(Color.raised).clipShape(.rect(cornerRadius: 28)) }
        .shadow(color: .black.opacity(0.05), radius: 12, y: 5)
    }
}

/// The logo's shape: the same curves as the web app's `blob-icon.svg`.
struct BlobMark: Shape {
    private static let start = CGPoint(x: 43.6, y: -58.9)
    private static let curves: [[CGFloat]] = [
        [55.7, -49.6, 64, -35.5, 68.6, -20.1], [73.3, -4.7, 74.2, 12, 67.9, 25.3], [61.6, 38.6, 48, 48.6, 33.2, 56.4],
        [18.4, 64.2, 2.3, 69.8, -14.4, 69.4], [-31.1, 68.9, -48.3, 62.3, -58.6, 49.8], [-68.9, 37.3, -72.2, 18.6, -70.8, 1.4],
        [-69.4, -15.8, -63.3, -31.6, -52.6, -41.4], [-41.9, -51.2, -26.6, -55, -11.9, -61.8], [2.8, -68.6, 31.5, -68.2, 43.6, -58.9],
    ]

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 144
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.midX + x * scale, y: rect.midY + y * scale) }
        return Path { path in
            path.move(to: at(Self.start.x, Self.start.y))
            for c in Self.curves { path.addCurve(to: at(c[4], c[5]), control1: at(c[0], c[1]), control2: at(c[2], c[3])) }
            path.closeSubpath()
        }
    }
}

/// The logo with eyes: closed while Blob-1 rests, open while it works.
struct BlobFace: View {
    let isAwake: Bool
    var color = Color.brand
    /// Whether it moves by itself: at rest it looks up now and then, and at work it looks around.
    var isLively = false
    /// When something went wrong.
    var looksDown = false
    @Environment(\.accessibilityReduceMotion) private var isStill
    @State private var isPeeking = false
    @State private var isBlinking = false
    @State private var gaze: CGFloat = 0
    @State private var tilt = 0.0
    @State private var stretch: CGFloat = 1

    private struct Mood: Hashable { let isAwake, moves: Bool }

    private var eyes: Color { color == .brand ? .white : Color(.systemBackground) }
    private var isOpen: Bool { (isAwake || isPeeking || looksDown) && !isBlinking }

    var body: some View {
        BlobMark().fill(color).overlay {
            GeometryReader { space in
                let side = min(space.size.width, space.size.height)
                HStack(spacing: side * 0.12) { eye(side); eye(side) }
                    .frame(maxWidth: .infinity).offset(x: gaze * side * 0.07, y: side * (looksDown ? 0.5 : 0.38))
            }
        }
        .scaleEffect(x: stretch, y: 2 - stretch, anchor: .bottom)
        .rotationEffect(.degrees(tilt), anchor: .bottom)
        .task(id: Mood(isAwake: isAwake, moves: isLively && !isStill)) {
            withAnimation(.snappy) { (isPeeking, isBlinking, gaze, tilt, stretch) = (false, false, 0, 0, 1) }
            guard isLively, !isStill else { return }
            while !Task.isCancelled { if isAwake { await work() } else { await rest() } }
        }
        .animation(.snappy(duration: 0.25), value: isAwake)
        .animation(.snappy(duration: 0.25), value: looksDown)
        .accessibilityElement()
        .accessibilityLabel(isAwake ? "Blob-1 is working" : "Blob-1")
    }

    /// Still for a while, then a look around with a blink.
    private func rest() async {
        await pause(.random(in: 5...9))
        guard !Task.isCancelled else { return }
        withAnimation(.snappy(duration: 0.3)) { (isPeeking, stretch) = (true, 0.96) }
        await pause(0.35)
        withAnimation(.snappy(duration: 0.35)) { (gaze, stretch) = (Bool.random() ? 1 : -1, 1) }
        await pause(0.8)
        await blink()
        withAnimation(.snappy(duration: 0.3)) { gaze = 0 }
        await pause(0.7)
        withAnimation(.snappy(duration: 0.3)) { isPeeking = false }
    }

    /// Leans to a side and looks there, then to the other.
    private func work() async {
        for side in [1.0, -1.0] {
            withAnimation(.spring(duration: 0.55, bounce: 0.45)) { (gaze, tilt, stretch) = (side, side * 7, 1.05) }
            await pause(0.45)
            withAnimation(.spring(duration: 0.5, bounce: 0.4)) { stretch = 0.98 }
            await pause(.random(in: 0.6...1.3))
            if Bool.random() { await blink() }
            if Task.isCancelled { return }
        }
    }

    private func blink() async {
        withAnimation(.easeOut(duration: 0.08)) { isBlinking = true }
        await pause(0.12)
        withAnimation(.easeOut(duration: 0.1)) { isBlinking = false }
    }

    private func pause(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func eye(_ side: CGFloat) -> some View {
        ZStack {
            Circle().fill(eyes).scaleEffect(y: isOpen ? 1 : 0.05).opacity(isOpen ? 1 : 0).frame(width: side * 0.11, height: side * 0.11)
            ClosedEye().stroke(eyes, style: .init(lineWidth: max(side * 0.045, 1.3), lineCap: .round)).opacity(isOpen ? 0 : 1).frame(width: side * 0.16, height: side * 0.06)
        }
        .frame(width: side * 0.16, height: side * 0.12)
    }
}

private struct ClosedEye: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: .init(x: rect.minX, y: rect.minY))
            path.addQuadCurve(to: .init(x: rect.maxX, y: rect.minY), control: .init(x: rect.midX, y: rect.maxY * 2))
        }
    }
}

/// The face above the chat, which is awake while a reply is written or a task runs.
struct ChatFace: View {
    let chat: Conversation

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { now in
            BlobFace(isAwake: chat.tasks > 0 || chat.typingUntil > now.date, isLively: true).frame(width: 46, height: 46)
        }
    }
}

/// The button at the head of each tab that opens the menu.
struct MenuButton: ToolbarContent {
    @Environment(Navigator.self) private var navigator

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { navigator.setMenu(true) } label: {
                Image(size: .init(width: 24, height: 24), label: Text("Menu")) { drawing in
                    for (y, width) in [(7.0, 20.0), (15.0, 13.0)] { drawing.fill(Path(roundedRect: .init(x: 2, y: y, width: width, height: 2.2), cornerRadius: 1.1), with: .color(.black)) }
                }
                .renderingMode(.template)
            }
            .tint(Color.primary)
        }
    }
}

struct SideMenu: View {
    let main: Conversation
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges

    var body: some View {
        // Beside and between its parts, a tap goes through to what closes the menu.
        ZStack(alignment: .bottomTrailing) {
            list.frame(maxWidth: 290, maxHeight: .infinity).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 4) {
                Button { navigator.go(to: .chat, chat: [.search]) } label: { Label { Text("Search") } icon: { Icon(name: "search", style: .line, side: 25) } }.frame(width: 54, height: 50).contentShape(.rect)
                Button { navigator.go(to: .more, more: [.settings]) } label: { Label { Text("Settings") } icon: { Icon(name: "settings", style: .line, side: 25) } }.frame(width: 54, height: 50).contentShape(.rect)
            }
            .labelStyle(.iconOnly).font(.title3.weight(.medium)).buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .capsule)
            .padding(.trailing, 24).padding(.bottom, 6)
        }
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                row(.chat, "Blob", count: badges.chat) { BlobFace(isAwake: false, color: .primary).frame(width: 27, height: 27) }
                row(.inbox, "Inbox", count: badges.inbox) { Icon(name: "inbox", style: .line, side: 27) }
                row(.more, "Files", pages: [.files], count: 0) { Icon(name: "files", style: .line, side: 27) }
                row(.more, "More", count: 0) { Icon(name: "more", style: .line, side: 27) }
                if !main.threads.isEmpty {
                    Text("Threads").font(.headline).padding(.top, 26).padding(.bottom, 6)
                    ForEach(main.threads) { thread in
                        Button { navigator.go(to: .chat, chat: [.thread(thread.id)]) } label: {
                            HStack {
                                Text(thread.heading).lineLimit(1)
                                Spacer(minLength: 6)
                                if thread.unreadCount > 0 { Circle().fill(.brand).frame(width: 8, height: 8) }
                            }
                            .frame(minHeight: 46)
                            .contentShape(.rect)
                        }
                    }
                }
            }
            .padding(.leading, 28).padding(.top, 26).padding(.bottom, 80)
        }
        .scrollIndicators(.hidden)
        .buttonStyle(.plain)
    }

    private func row(_ place: Navigator.Place, _ name: String, pages: [Navigator.Section] = [], count: Int, @ViewBuilder _ mark: () -> some View) -> some View {
        Button { navigator.go(to: place, more: pages) } label: {
            HStack(spacing: 16) {
                mark().frame(width: 28)
                Text(name)
                if count > 0 {
                    Text(count, format: .number).font(.caption.weight(.bold)).foregroundStyle(.white)
                        .padding(.horizontal, 7).padding(.vertical, 2).background(.brand, in: .capsule)
                }
                Spacer(minLength: 0)
            }
            .font(.title2.weight(.medium))
            .frame(minHeight: 54)
            .contentShape(.rect)
        }
        .accessibilityAddTraits(navigator.place == place ? .isSelected : [])
    }
}

/// A page that grew out of its tile would also close when pulled down, which is for refreshing here. SwiftUI cannot turn
/// that off, so this looks for the gesture by its name. Swiping back from the left stays.
private struct NoPullToClose: UIViewRepresentable {
    final class Finder: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            Task {
                // It is added once the page is there.
                for _ in 0..<20 where window != nil {
                    var view: UIView? = self
                    while let now = view {
                        for gesture in now.gestureRecognizers ?? [] where gesture.name == "com.apple.UIKit.ZoomInteractiveDismissSwipeDown" { gesture.isEnabled = false }
                        view = now.superview
                    }
                    try? await Task.sleep(for: .milliseconds(100))
                }
            }
        }
    }

    func makeUIView(context: Context) -> Finder { Finder() }
    func updateUIView(_ view: Finder, context: Context) {}
}

/// A sideways drag that opens or closes the menu. It leaves up and down to lists, and a drag over
/// something that itself scrolls sideways, such as code, to that, except at the screen's left edge.
private struct MenuPan: UIGestureRecognizerRepresentable {
    let isOpen: Bool
    /// False while a page is open over the first one, where a drag goes back instead.
    let isEnabled: Bool
    let changed: (CGFloat) -> Void
    let ended: (CGFloat) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var pan: MenuPan

        init(pan: MenuPan) { self.pan = pan }

        /// Lists wait for this to turn a drag down, which it does as soon as one goes up or down.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard pan.isEnabled || pan.isOpen, let recognizer = recognizer as? UIPanGestureRecognizer else { return false }
            let speed = recognizer.velocity(in: recognizer.view)
            guard abs(speed.x) > abs(speed.y) * 1.3 else { return false }
            if pan.isOpen { return true }
            guard speed.x > 0 else { return false }
            // Along the tabs, a drag moves what marks the chosen one.
            if let window = recognizer.view?.window, recognizer.location(in: window).y > window.bounds.height - window.safeAreaInsets.bottom - 54 { return false }
            let start = recognizer.location(in: nil).x - recognizer.translation(in: nil).x
            if start < 28 { return true }
            var view = recognizer.view.flatMap { $0.hitTest(recognizer.location(in: $0), with: nil) }
            while let current = view {
                if let scroll = current as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1 { return false }
                view = current.superview
            }
            return true
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(pan: self) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer = UIPanGestureRecognizer()
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) { context.coordinator.pan = self }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began, .changed: changed(recognizer.translation(in: nil).x)
        case .ended: ended(recognizer.velocity(in: nil).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }
}
