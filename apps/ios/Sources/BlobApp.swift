import SwiftUI

/// Where the person is in the app. `blob1://` links from the web app's alerts move it.
@MainActor @Observable
final class Navigator {
    /// The tabs.
    enum Place { case chat, inbox, more }
    /// The pages under More.
    enum Section: Hashable { case tasks, schedules, files, machines, skills, browser, settings }
    /// A page over the main chat.
    enum Page: Hashable { case thread(Int), found(Int), inbox(Int), search }

    struct OpenFile: Identifiable { let id: String }

    var place = Place.chat
    var chat: [Page] = []
    var inbox: [Int] = []
    var more: [Section] = []
    /// The file whose sheet is up over the files.
    var file: OpenFile?
    var showsMenu = false
    /// Whether the keyboard is up, which takes the place of the tabs.
    var isTyping = false

    /// Whether the tab's first page is showing, from which a drag opens the menu.
    var isAtRoot: Bool {
        switch place {
        case .chat: chat.isEmpty
        case .inbox: inbox.isEmpty
        case .more: more.isEmpty
        }
    }

    /// Whether the chat shows its search or what that found, which have no tabs.
    var isFinding: Bool {
        switch chat.last {
        case .search, .found: true
        default: false
        }
    }

    /// Closes the pages over the first one of the tab.
    func goToRoot() {
        switch place {
        case .chat: chat = []
        case .inbox: inbox = []
        case .more: more = []
        }
    }

    func setMenu(_ shows: Bool) { withAnimation(.snappy(duration: 0.32)) { showsMenu = shows } }

    /// Shows a tab with pages open over its first one, and closes the menu.
    func go(to place: Place, chat: [Page] = [], inbox: [Int] = [], more: [Section] = [], file: OpenFile? = nil) {
        self.place = place
        self.chat = chat
        self.inbox = inbox
        self.more = more
        self.file = file
        setMenu(false)
    }

    func openThread(_ id: Int) {
        place = .chat
        chat.append(.thread(id))
    }

    /// Opens `blob1://t/12`, `blob1://inbox/34` or `blob1://chat`: the web app's own paths.
    func open(_ url: URL) {
        let id = Int(url.lastPathComponent)
        switch url.host() {
        case "t": go(to: .chat, chat: id.map { [.thread($0)] } ?? [])
        case "inbox": go(to: .inbox, inbox: id.map { [$0] } ?? [])
        case "schedules": go(to: .more, more: [.schedules])
        case "files": go(to: .more, more: [.files], file: url.lastPathComponent.contains(".") ? OpenFile(id: url.lastPathComponent) : nil)
        case "machines": go(to: .more, more: [.machines])
        default: go(to: .chat)
        }
    }
}

/// The unread counts behind the tabs' badges.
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
                case .outdated: OutdatedNotice()
                case .signedIn: SetupGate().id(server.address)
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

/// What a page shows until it has loaded: its outline, or why it could not.
struct Waiting: View {
    let problem: String
    var look = Skeleton.Look.list

    var body: some View {
        if problem.isEmpty { Skeleton(look: look).allowsHitTesting(false) } else { ContentUnavailableView("Couldn't Load", systemImage: "exclamationmark.triangle", description: Text(problem)) }
    }
}

extension Color {
    static let brand = Color(red: 0x5e / 255, green: 0x6a / 255, blue: 0xd2 / 255)
}

extension ShapeStyle where Self == Color {
    static var brand: Color { .brand }
}
