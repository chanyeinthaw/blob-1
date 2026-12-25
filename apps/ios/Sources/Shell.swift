import SwiftUI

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
        .task(id: server.revision) {
            guard server.isConnected else { return }
            await badges.refresh(server)
            // So that these can be read offline before they were ever opened.
            _ = try? await server.call("inbox.list", InboxRequest(status: "open"), as: InboxPage.self, keep: "inbox-open")
            _ = try? await server.call("schedules.get", as: ScheduleState.self, keep: "schedules")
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
            }
        }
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

/// The button at the head of each page that opens the menu.
struct MenuButton: ToolbarContent {
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button("Menu", systemImage: "line.3.horizontal") { navigator.setMenu(true) }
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
                                    if thread.unreadCount ?? 0 > 0 { Circle().fill(.brand).frame(width: 8, height: 8) }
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
