import SwiftUI

/// Finds messages in the chat and its threads, and what the inbox was told.
struct SearchList: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var query = ""
    @State private var found: [Message] = []
    @State private var notices: [InboxItem] = []
    @State private var hasMore = false
    @State private var answered = ""
    @State private var problem = ""
    @State private var recent: [Message] = []

    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            Group {
                if words.isEmpty, !recent.isEmpty {
                    Section {
                        ForEach(recent) { thread in
                            Button { navigator.chat.append(.thread(thread.id)) } label: { row("bubble", thread.heading, thread.lastReplyAt.map(Date.init(timeIntervalSince1970:)), thread.text) }
                        }
                    } header: { title("Recents") }
                }
                if !notices.isEmpty {
                    Section {
                        ForEach(notices) { item in
                            Button { navigator.chat.append(.inbox(item.id)) } label: { row("tray", item.heading, item.date, item.text) }
                        }
                    } header: { title("Inbox") }
                }
                if !found.isEmpty {
                    Section {
                        ForEach(found) { message in
                            Button { navigator.chat.append(message.threadId.map { .thread($0) } ?? .found(message.id)) } label: {
                                row(message.bot ? "bubble" : "person", (message.bot ? "Blob-1" : "You") + (message.threadId == nil ? "" : " · \(message.threadTitle ?? "Thread")"), message.date, message.text)
                            }
                        }
                        if hasMore { ProgressView().frame(maxWidth: .infinity).task(id: found.last?.id) { await older() } }
                    } header: { title("Messages") }
                }
            }
            .listRowSeparator(.hidden).listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .overlay {
            if !problem.isEmpty { Waiting(problem: problem) } else if !words.isEmpty, answered == words, found.isEmpty, notices.isEmpty { ContentUnavailableView.search(text: words) }
        }
        .background(Color.page)
        .toolbarVisibility(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .bottom, spacing: 0) { SearchField(text: $query) { navigator.chat = [] }.veiled() }
        .onAppear {
            let kept = server.kept("chat", as: ChatPage.self)?.messages ?? []
            recent = Array(kept.filter { $0.replyCount > 0 }.sorted { ($0.lastReplyAt ?? 0) > ($1.lastReplyAt ?? 0) }.prefix(12))
        }
        .task(id: words) {
            if words == answered { return }
            problem = ""
            if words.isEmpty { return (found, notices, hasMore, answered) = ([], [], false, "") }
            try? await Task.sleep(for: .milliseconds(250))
            if Task.isCancelled { return }
            do {
                let page = try await server.call("chat.search", SearchRequest(query: words), as: SearchPage.self)
                // Threads are found by their messages.
                let inbox = try await server.call("inbox.list", InboxRequest(limit: 20, status: "all", query: words), as: InboxPage.self).items.filter { !$0.isThread }
                if !Task.isCancelled { (found, notices, hasMore, answered) = (page.messages, inbox, page.hasMore, words) }
            } catch { if !Task.isCancelled { (found, notices, hasMore, problem) = ([], [], false, error.localizedDescription) } }
        }
    }

    private func older() async {
        let asked = words
        guard let last = found.last, let page = try? await server.call("chat.search", SearchRequest(query: asked, before: last.id), as: SearchPage.self) else { return }
        guard asked == words, found.last?.id == last.id else { return }
        found += page.messages
        hasMore = page.hasMore
    }

    private func title(_ text: String) -> some View { Text(text).font(.headline).foregroundStyle(Color.primary) }

    private func row(_ symbol: String, _ name: String, _ date: Date?, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol).font(.title3).foregroundStyle(Color.primary).iconTile()
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(name).lineLimit(1).foregroundStyle(Color.primary)
                    Spacer()
                    if let date { Text(date, format: .dateTime.day().month()).font(.footnote).foregroundStyle(Color.secondary) }
                }
                Text(excerpt(text)).font(.subheadline).lineLimit(words.isEmpty ? 1 : 2).foregroundStyle(Color.secondary)
            }
        }
    }

    /// The words around the first match, with the matches standing out.
    private func excerpt(_ text: String) -> AttributedString {
        let flat = text.replacing("**", with: "").replacing("`", with: "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        var shown = flat
        if let match = flat.range(of: words, options: .caseInsensitive), flat.distance(from: flat.startIndex, to: match.lowerBound) > 60 {
            let from = flat.index(match.lowerBound, offsetBy: -40)
            shown = "…" + flat[(flat[from...].firstIndex(of: " ") ?? from)...].dropFirst()
        }
        var out = AttributedString(shown.prefix(240))
        var rest = out.startIndex..<out.endIndex
        while let match = out[rest].range(of: words, options: .caseInsensitive) {
            out[match].font = .subheadline.bold()
            out[match].foregroundColor = .primary
            out[match].backgroundColor = .brand.opacity(0.18)
            rest = match.upperBound..<out.endIndex
        }
        return out
    }
}

/// The part of the chat around a found message, which can be read on in both directions.
struct FoundPage: View {
    let id: Int
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var chat = Conversation()
    @State private var messages: [Message] = []
    @State private var hasEarlier = false
    @State private var hasLater = false
    @State private var isBusy = false
    @State private var problem = ""

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if hasEarlier { more("Load Earlier Messages") { await earlier(scroll) } }
                    ForEach(messages) { message in
                        MessageRow(message: message, chat: chat, canQuote: false)
                            .padding(message.id == id ? 8 : 0)
                            .background(.brand.opacity(message.id == id ? 0.14 : 0), in: .rect(cornerRadius: 26))
                            .padding(message.id == id ? -8 : 0)
                            .id(message.id)
                    }
                    if hasLater { more("Load Later Messages") { await later() } }
                }
                .padding(16)
            }
            .overlay { if messages.isEmpty { Waiting(problem: problem, look: .chat) } }
            .task {
                await open()
                await show(id, .center, scroll)
            }
        }
        .navigationTitle(messages.first { $0.id == id }?.date.formatted(.dateTime.day().month().year()) ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Newest messages", systemImage: "arrow.down.to.line") { navigator.chat = [] }.tint(Color.primary) } }
    }

    private func more(_ label: String, _ load: @escaping () async -> Void) -> some View {
        Button(label) {
            isBusy = true
            Task {
                await load()
                isBusy = false
            }
        }
        .buttonStyle(.glass).disabled(isBusy).frame(maxWidth: .infinity)
    }

    private func page(before: Int? = nil, after: Int? = nil) async throws -> ChatPage {
        try await server.call("chat.history", PageRequest(before: before, after: after, limit: 40))
    }

    private func open() async {
        guard messages.isEmpty else { return }
        do {
            let (before, after) = (try await page(before: id + 1), try await page(after: id))
            (messages, hasEarlier, hasLater) = (before.messages + after.messages, before.hasMore, after.hasMore)
        } catch { problem = error.localizedDescription }
    }

    private func earlier(_ scroll: ScrollViewProxy) async {
        guard let first = messages.first?.id, let page = try? await page(before: first) else { return }
        (messages, hasEarlier) = (page.messages + messages, page.hasMore)
        await show(first, .top, scroll)
    }

    /// Goes to a message once what was just loaded has been laid out.
    private func show(_ id: Int, _ anchor: UnitPoint, _ scroll: ScrollViewProxy) async {
        try? await Task.sleep(for: .milliseconds(50))
        scroll.scrollTo(id, anchor: anchor)
    }

    private func later() async {
        guard let last = messages.last?.id, let page = try? await page(after: last) else { return }
        (messages, hasLater) = (messages + page.messages, page.hasMore)
    }
}
