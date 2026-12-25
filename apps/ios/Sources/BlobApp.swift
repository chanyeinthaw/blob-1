import SwiftUI

/// Where the person is in the app. `blob1://` links from the web app's alerts move it.
@MainActor @Observable
final class Navigator {
    enum Tab { case chat, inbox, schedules }

    var tab = Tab.chat
    /// A page over the main chat.
    enum Page: Hashable { case thread(Int), found(Int), search }

    var chat: [Page] = []
    var inbox: [Int] = []
    var showsTasks = false
    var showsSettings = false

    func openThread(_ id: Int) {
        tab = .chat
        chat.append(.thread(id))
    }

    /// Opens `blob1://t/12`, `blob1://inbox/34` or `blob1://chat`: the web app's own paths.
    func open(_ url: URL) {
        showsTasks = false
        showsSettings = false
        let id = Int(url.lastPathComponent)
        switch url.host() {
        case "t":
            tab = .chat
            chat = id.map { [.thread($0)] } ?? []
        case "inbox":
            tab = .inbox
            inbox = id.map { [$0] } ?? []
        case "schedules":
            tab = .schedules
        default:
            tab = .chat
            chat = []
        }
    }
}

/// The unread counts behind the tab badges.
@MainActor @Observable
final class Badges {
    var chat = 0
    var inbox = 0

    func refresh(_ server: Server) async {
        guard let unread = try? await server.call("chat.unread", as: Unread.self) else { return }
        chat = unread.mainUnread
        inbox = unread.inboxUnread
    }
}

@main
struct BlobApp: App {
    @State private var server = Server()
    @State private var navigator = Navigator()
    @State private var badges = Badges()
    @Environment(\.scenePhase) private var scene

    var body: some Scene {
        WindowGroup {
            Group {
                switch server.phase {
                case .connecting: ProgressView()
                case .noServer: ServerForm()
                case .signedOut: PasswordForm()
                case .elsewhere: LockedNotice()
                case .signedIn: Tabs().id(server.address)
                }
            }
            .tint(.brand)
            .environment(server)
            .environment(navigator)
            .environment(badges)
            .task { await server.start() }
            .onOpenURL { navigator.open($0) }
            .onChange(of: scene) { _, now in
                guard now != .inactive else { return }
                Task { await server.setActive(now == .active) }
            }
        }
    }
}

struct Tabs: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(Badges.self) private var badges

    var body: some View {
        @Bindable var navigator = navigator
        TabView(selection: $navigator.tab) {
            Tab(value: .chat) { ChatTab() } label: { icon("bubble.left.and.bubble.right", "Chat") }.badge(badges.chat)
            Tab(value: .inbox) { InboxTab() } label: { icon("tray", "Inbox") }.badge(badges.inbox)
            Tab(value: .schedules) { SchedulesTab() } label: { icon("calendar", "Schedules") }
        }
        .task(id: server.revision) {
            guard server.isConnected else { return }
            await badges.refresh(server)
            // So that these can be read offline before they were ever opened.
            _ = try? await server.call("inbox.list", InboxRequest(status: "open"), as: InboxPage.self, keep: "inbox-open")
            _ = try? await server.call("schedules.get", as: ScheduleState.self, keep: "schedules")
        }
        .sheet(isPresented: $navigator.showsTasks) { TasksSheet() }
        .sheet(isPresented: $navigator.showsSettings) { SettingsSheet() }
    }

    /// The bar shows no words, so VoiceOver is told them.
    private func icon(_ symbol: String, _ name: String) -> some View {
        Image(systemName: symbol).accessibilityLabel(name)
    }
}

/// What a page shows until it has loaded: progress, or why it could not.
struct Waiting: View {
    let problem: String

    var body: some View {
        if problem.isEmpty { ProgressView() } else { ContentUnavailableView("Couldn't Load", systemImage: "exclamationmark.triangle", description: Text(problem)) }
    }
}

extension Color {
    static let brand = Color(red: 0x5e / 255, green: 0x6a / 255, blue: 0xd2 / 255)
}

extension ShapeStyle where Self == Color {
    static var brand: Color { .brand }
}
