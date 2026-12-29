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

/// The signed-in app: one page at a time, on a card that slides right to uncover the menu under it.
struct Shell: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges
    @State private var main = Conversation()
    /// How far the card is slid while a finger moves it, from 0 to 1.
    @State private var dragged: CGFloat?

    var body: some View {
        @Bindable var navigator = navigator
        GeometryReader { space in
            let width = min(space.size.width * 0.78, 330)
            let shown = dragged ?? (navigator.showsMenu ? 1 : 0)
            ZStack(alignment: .leading) {
                Color(.secondarySystemBackground).ignoresSafeArea()
                SideMenu(main: main)
                    .frame(width: width)
                    .offset(x: (shown - 1) * 40)
                    .opacity(0.3 + shown * 0.7)
                    .accessibilityHidden(!navigator.showsMenu)
                card(shown)
                    .offset(x: shown * width)
            }
            .gesture(MenuPan(isOpen: navigator.showsMenu, isEnabled: navigator.isAtRoot) { distance in
                if dragged == nil { endEditing() }
                dragged = min(max((navigator.showsMenu ? 1 : 0) + distance / width, 0), 1)
            } ended: { speed in
                let opens = abs(speed) > 350 ? speed > 0 : (dragged ?? 0) > 0.5
                withAnimation(.snappy(duration: 0.32)) {
                    navigator.showsMenu = opens
                    dragged = nil
                }
            })
        }
        .sensoryFeedback(.impact(weight: .light), trigger: navigator.showsMenu)
        .onChange(of: navigator.showsMenu) { _, shows in if shows { endEditing() } }
        .task(id: server.revision("chat", "inbox")) { if server.isConnected { await badges.refresh(server) } }
        // So that these can be read offline before they were ever opened.
        .task(id: server.revision("inbox")) {
            if server.isConnected { _ = try? await server.call("inbox.list", InboxRequest(status: "open"), as: InboxPage.self, keep: "inbox-open") }
        }
        .task(id: server.revision("schedule")) {
            if server.isConnected { _ = try? await server.call("schedules.get", as: ScheduleState.self, keep: "schedules") }
        }
        .sheet(isPresented: $navigator.showsSettings) { SettingsSheet() }
    }

    private func card(_ shown: CGFloat) -> some View {
        Group {
            switch navigator.place {
            case .chat: ChatPlace(main: main)
            case .inbox: InboxPlace()
            case .tasks: TasksPlace()
            case .schedules: SchedulesPlace()
            case .files: FilesPlace()
            case .machines: MachinesPlace()
            }
        }
        // Pages fade out under their header, without a line.
        .scrollEdgeEffectStyle(.soft, for: .top)
        .allowsHitTesting(shown == 0)
        .accessibilityHidden(navigator.showsMenu)
        .overlay {
            if shown > 0 {
                Color(.systemBackground).opacity(shown * 0.35)
                    .contentShape(.rect)
                    .onTapGesture { navigator.setMenu(false) }
                    .accessibilityLabel("Close menu")
                    .accessibilityAddTraits(.isButton)
            }
        }
        .background(Color(.systemBackground))
        .clipShape(.rect(cornerRadius: shown == 0 ? 0 : 46, style: .continuous))
        .shadow(color: .black.opacity(shown * 0.16), radius: 22, x: -6)
        .ignoresSafeArea(.container)
    }

    private func endEditing() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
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

/// The button at the head of each page that opens the menu.
struct MenuButton: ToolbarContent {
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { navigator.setMenu(true) } label: { BlobMark().fill(.brand).frame(width: 25, height: 25) }
                .accessibilityLabel("Menu")
                .badge(badges.inbox + (navigator.place == .chat ? 0 : badges.chat))
        }
    }
}

struct SideMenu: View {
    let main: Conversation
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button { navigator.go(to: .chat, chat: [.search]) } label: {
                Label("Search", systemImage: "magnifyingglass")
                    .foregroundStyle(Color.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(Color(.systemBackground), in: .capsule)
            }
            .padding(.bottom, 12)
            row(.chat, "Chat", "bubble.left", count: badges.chat, .red)
            row(.inbox, "Inbox", "tray", count: badges.inbox, .red)
            row(.tasks, "Tasks", "checklist", count: main.tasks, .orange)
            row(.schedules, "Schedules", "calendar", count: 0, .red)
            row(.files, "Files", "folder", count: 0, .red)
            row(.machines, "Machines", "laptopcomputer", count: 0, .red)
            if main.threads.isEmpty {
                Spacer()
            } else {
                Text("Threads").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 14).padding(.top, 20).padding(.bottom, 4)
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(main.threads) { thread in
                            Button { navigator.go(to: .chat, chat: [.thread(thread.id)]) } label: {
                                HStack {
                                    Text(thread.heading).lineLimit(1)
                                    Spacer(minLength: 6)
                                    if thread.unreadCount > 0 { Circle().fill(.brand).frame(width: 8, height: 8) }
                                }
                                .padding(.horizontal, 14).padding(.vertical, 10)
                                .contentShape(.rect)
                            }
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            Button { navigator.showsSettings = true } label: { label("Settings", "gearshape") }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func row(_ place: Navigator.Place, _ name: String, _ symbol: String, count: Int, _ color: Color) -> some View {
        Button { navigator.go(to: place) } label: {
            HStack {
                label(name, symbol)
                if count > 0 {
                    Text("\(count)").font(.caption.weight(.semibold)).foregroundStyle(.white)
                        .padding(.horizontal, 7).padding(.vertical, 2).background(color, in: .capsule).padding(.trailing, 12)
                }
            }
            .background(navigator.place == place ? Color(.systemBackground) : .clear, in: .rect(cornerRadius: 14))
        }
        .accessibilityAddTraits(navigator.place == place ? .isSelected : [])
    }

    private func label(_ name: String, _ symbol: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(.brand).frame(width: 24)
            Text(name).fontWeight(.medium)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12).padding(.vertical, 12)
        .contentShape(.rect)
    }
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
