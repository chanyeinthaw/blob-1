import QuickLook
import SwiftUI

struct InboxPlace: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var items: [InboxItem] = []
    @State private var hasMore = false
    @State private var isLoaded = false
    @State private var status = "open"
    @State private var filter = Filter.all
    @State private var query = ""
    @State private var problem = ""
    @State private var overview: CatchUpOverview?
    /// The kept list that `items` is.
    @State private var shown: String?

    private enum Filter { case all, notices, threads, catchUp }

    private var listed: [InboxItem] { filter == .all ? items : items.filter { $0.isThread == (filter == .threads) } }

    private struct Wanted: Hashable {
        let revision: Int
        let status: String
        let query: String
    }

    var body: some View {
        @Bindable var navigator = navigator
        NavigationStack(path: $navigator.inbox) {
            Group { if filter == .catchUp { CatchUpList(overview: overview) } else { mail } }
            .navigationTitle("Inbox")
            // A large title shrinks as the list scrolls, which moves the tabs and the list with them, which
            // brings the large title back. The two could go on like that for good.
            .navigationBarTitleDisplayMode(.inline)
            .navigationSubtitle(server.isOffline ? "Offline" : "")
            .safeAreaBar(edge: .top) { tabs }
            .toolbar { MenuButton() }
            .navigationDestination(for: Int.self) { InboxDetail(id: $0).id($0) }
            .task(id: Wanted(revision: server.revision, status: status, query: query)) {
                if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
                if !Task.isCancelled { await refresh() }
            }
            .task(id: server.revision) {
                if overview == nil { overview = server.kept("catchup-overview") }
                if let got = try? await server.call("catchup.overview", as: CatchUpOverview.self, keep: "catchup-overview") { overview = got }
            }
        }
    }

    /// What was sent to the owner: notifications and threads.
    private var mail: some View {
        List {
            ForEach(listed) { item in
                NavigationLink(value: item.id) { InboxRow(item: item) }
                    .swipeActions(allowsFullSwipe: true) {
                        if status == "open", query.isEmpty {
                            Button("Done", systemImage: "checkmark") { act("inbox.read", item) }.tint(.green)
                        } else if item.archived == true || status == "done" {
                            Button("Reopen", systemImage: "tray.and.arrow.up") { act("inbox.reopen", item) }.tint(.brand)
                        }
                    }
            }
            // Every open thread comes with the first page.
            if hasMore, filter != .threads { ProgressView().frame(maxWidth: .infinity).task(id: items.last?.id) { await older() } }
        }
        .listStyle(.plain)
        .overlay {
            if !isLoaded {
                Waiting(problem: problem)
            } else if listed.isEmpty {
                if query.isEmpty { ContentUnavailableView(emptyLabel, systemImage: "tray") } else { ContentUnavailableView.search(text: query) }
            }
        }
        .searchable(text: $query)
        .refreshable { await refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Show", systemImage: "line.3.horizontal.decrease") {
                    Picker("Show", selection: $status) {
                        Label("Open", systemImage: "tray").tag("open")
                        Label("Done", systemImage: "checkmark").tag("done")
                    }
                    if status == "open" {
                        Button("Mark All Done", systemImage: "checkmark.circle") {
                            Task {
                                try? await server.run("inbox.readAll")
                                await refresh()
                            }
                        }
                    }
                }
            }
        }
    }

    private var tabs: some View {
        let threads = items.count(where: \.isThread)
        return ScrollView(.horizontal) {
            HStack(spacing: 6) {
                tab("All", .all, items.count)
                tab("Notifications", .notices, items.count - threads)
                tab("Threads", .threads, threads)
                tab("Catch Up", .catchUp, overview?.unread ?? 0)
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .padding(.bottom, 8)
    }

    private func tab(_ label: String, _ value: Filter, _ count: Int) -> some View {
        let isOn = filter == value
        return Button { filter = value } label: {
            HStack(spacing: 5) {
                Text(label)
                if count > 0 { Text(count, format: .number).foregroundStyle(.secondary) }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(isOn ? Color.primary : Color.secondary)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(isOn ? Color(.secondarySystemFill) : .clear, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    private var emptyLabel: String {
        if status == "done" { return "Nothing Done Yet" }
        return switch filter {
        case .all: "All Caught Up"
        case .notices: "No Notifications"
        case .threads, .catchUp: "No Thread Updates"
        }
    }

    private func wanted(before: Int? = nil) -> InboxRequest {
        let words = query.trimmingCharacters(in: .whitespaces)
        return InboxRequest(before: before, status: words.isEmpty ? status : "all", query: words.isEmpty ? nil : words)
    }

    private func refresh() async {
        let name = query.isEmpty ? "inbox-\(status)" : nil
        if let name, shown != name, let kept = server.kept(name, as: InboxPage.self) { show(kept, name) }
        do {
            let page = try await server.call("inbox.list", wanted(), as: InboxPage.self, keep: name)
            if !Task.isCancelled { show(page, name) }
        } catch { problem = error.localizedDescription }
    }

    private func show(_ page: InboxPage, _ name: String?) {
        items = page.items
        hasMore = page.hasMore
        isLoaded = true
        shown = name
    }

    private func older() async {
        guard let last = items.last, let page = try? await server.call("inbox.list", wanted(before: last.id), as: InboxPage.self), !Task.isCancelled else { return }
        let have = Set(items.map(\.id))
        items += page.items.filter { !have.contains($0.id) }
        hasMore = page.hasMore && !page.items.isEmpty
    }

    private func act(_ method: String, _ item: InboxItem) {
        withAnimation { items.removeAll { $0.id == item.id } }
        Task {
            try? await server.run(method, IdRequest(id: item.id))
            await refresh()
        }
    }
}

struct InboxRow: View {
    let item: InboxItem

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle().fill(item.isUnread ? Color.brand : .clear).frame(width: 9, height: 9).padding(.top, 6)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(item.heading).fontWeight(item.isUnread ? .semibold : .regular).lineLimit(1)
                    Spacer()
                    Text(when).font(.footnote).foregroundStyle(.secondary)
                }
                Text(preview).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
        }
    }

    private var when: String {
        Calendar.current.isDateInToday(item.date) ? item.date.formatted(date: .omitted, time: .shortened) : item.date.formatted(.dateTime.day().month())
    }

    private var preview: String {
        let text = String(inline(String(item.text.prefix(300))).characters).replacing("\n", with: " ")
        return item.replyCount > 0 ? "\(item.replyCount) repl\(item.replyCount == 1 ? "y" : "ies") · \(text)" : text
    }
}

/// An inbox item. One that is a thread shows the thread itself.
struct InboxDetail: View {
    let id: Int
    @Environment(Server.self) private var server
    @State private var item: InboxItem?
    @State private var isMissing = false
    @State private var problem = ""
    @State private var chat = Conversation()
    @State private var followUps: [Message] = []
    @State private var opened: URL?

    var body: some View {
        Group {
            if let item {
                if item.isThread { ThreadPage(id: id) } else { page(item) }
            } else if isMissing {
                ContentUnavailableView("Not Found", systemImage: "tray")
            } else {
                Waiting(problem: problem)
            }
        }
        .toolbar {
            if let item {
                ToolbarItem(placement: .topBarTrailing) {
                    let isDone = item.archived == true
                    Button(isDone ? "Reopen" : "Done", systemImage: isDone ? "tray.and.arrow.up" : "checkmark") {
                        Task {
                            try? await server.run(isDone ? "inbox.reopen" : "inbox.read", IdRequest(id: id))
                            await refresh()
                        }
                    }
                }
            }
        }
        .task(id: server.revision) { await refresh() }
        .task { try? await server.run("inbox.seen", IdRequest(id: id)) }
    }

    private func refresh() async {
        if item == nil {
            item = ["inbox-open", "inbox-done"].lazy.compactMap { server.kept($0, as: InboxPage.self)?.items.first { $0.id == id } }.first
                ?? server.kept("item-\(id)", as: InboxReply.self)?.item
        }
        do {
            let reply = try await server.call("inbox.get", IdRequest(id: id), as: InboxReply.self, keep: "item-\(id)")
            item = reply.item
            isMissing = reply.item == nil
        } catch {
            problem = error.localizedDescription
            return
        }
        if let got = try? await server.call("inbox.followUps", IdRequest(id: id), as: FollowUps.self) { followUps = got.messages }
    }

    private func attachment(_ file: Attachment) -> some View {
        Button {
            Task {
                if let data = try? await server.http("GET", "/api/files/\(file.id)?download=1") { opened = save(data, as: file.name) }
            }
        } label: {
            HStack {
                Label(file.name, systemImage: "doc").lineLimit(1)
                Text(file.size.formatted(.byteCount(style: .file))).foregroundStyle(.secondary)
            }
        }
    }

    private func page(_ item: InboxItem) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(item.date, format: .dateTime.weekday(.wide).day().month(.wide).hour().minute()).font(.footnote).foregroundStyle(.secondary)
                if let failure = item.failure { Failure(kind: failure, text: item.text) } else { Markdown(item.text) }
                if let images = item.images, !images.isEmpty { Pictures(ids: images) }
                ForEach(item.files ?? [], content: attachment)
                if let form = item.ui, form.component == "SecretRequest" { SecretCard(form: form) }
                if !followUps.isEmpty { Divider() }
                ForEach(followUps) { MessageRow(message: $0, chat: chat) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .bottom) { FollowUpBox(item: item, sent: refresh) }
        .navigationTitle(item.heading)
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($opened)
    }
}

/// Replies about an inbox item go to the main chat, quoting it.
private struct FollowUpBox: View {
    let item: InboxItem
    let sent: () async -> Void
    @State private var chat = Conversation()
    @Environment(Server.self) private var server

    var body: some View {
        Composer(chat: chat) { chat.quoted = message }
            .onChange(of: chat.sending) { _, now in if now == nil { Task { await sent() } } }
    }

    private var message: Message { Message(id: item.id, bot: item.bot, text: item.heading, createdAt: item.createdAt) }
}
