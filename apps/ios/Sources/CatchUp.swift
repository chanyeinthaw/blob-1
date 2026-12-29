import SwiftUI

/// Messages of one channel that nobody sent to Blob-1, summarized.
struct CatchUpItem: Decodable, Identifiable, Hashable {
    let id: Int
    let server: String
    let channel: String
    let url: String
    let count: Int
    let lastDate: String
    /// Empty while it is being written.
    let summary: String
    let woke: Bool
    /// The notification that told the owner.
    var toldId: Int?
    let read: Bool
}

struct CatchUpPage: Decodable {
    let items: [CatchUpItem]
    let hasMore: Bool
}

struct CatchUpOverview: Decodable {
    struct Place: Decodable, Identifiable {
        let server: String
        let channelId: String
        let channel: String
        let unread: Int

        var id: String { channelId }
    }

    let places: [Place]
    let unread: Int
    let messages: Int
    let channels: Int
    let woke: Int
    let told: Int
    var since: Double?
}

private struct CatchUpMessages: Decodable {
    struct Line: Decodable {
        let author: String
        let date: String
        let text: String
    }

    let messages: [Line]
}

private struct Brief: Decodable, Identifiable {
    let text: String
    let upToId: Int

    var id: Int { upToId }
}

private func counted(_ n: Int, _ one: String) -> String { "\(n) \(one)\(n == 1 ? "" : "s")" }

private func short(_ iso: String) -> String {
    // Discord writes six digits of a second, which the parser does not take.
    guard let date = try? Date(iso.replacing(/\.\d+/, with: ""), strategy: .iso8601) else { return "" }
    return short(date)
}

private func short(_ date: Date) -> String {
    Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.day().month().hour().minute())
}

/// The Inbox's last tab.
struct CatchUpList: View {
    let overview: CatchUpOverview?
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var items: [CatchUpItem] = []
    @State private var hasMore = false
    @State private var isLoaded = false
    /// The channel shown, or "" for every one.
    @State private var channel = ""
    @State private var opened: Set<Int> = []
    @State private var brief: Brief?
    @State private var isWriting = false
    @State private var asked: CatchUpItem?
    @State private var question = ""
    @State private var problem = ""

    private struct Wanted: Hashable {
        let revision: Int
        let channel: String
    }

    var body: some View {
        List {
            if let overview, overview.unread > 0, let newest = items.first { summary(overview, newest.id) }
            ForEach(items) { item in
                CatchUpRow(item: item, isOpen: opened.contains(item.id)) { toggle(item) } ask: {
                    question = ""
                    asked = item
                }
            }
            if hasMore { ProgressView().frame(maxWidth: .infinity).task(id: items.last?.id) { await older() } }
        }
        .listStyle(.plain)
        .overlay {
            if !isLoaded {
                Waiting(problem: problem)
            } else if items.isEmpty {
                ContentUnavailableView("Nothing Here Yet", systemImage: "tray")
            }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { channels } }
        .refreshable { await refresh() }
        .onChange(of: channel) {
            items = []
            opened = []
            isLoaded = false
        }
        .task(id: Wanted(revision: server.revision("catchup"), channel: channel)) { await refresh() }
        .sheet(item: $brief) { brief in BriefSheet(brief: brief, told: overview?.told ?? 0) { markRead(upTo: brief.upToId) } }
        .alert("Ask about \(asked?.channel ?? "")", isPresented: .init { asked != nil } set: { if !$0 { asked = nil } }, presenting: asked) { item in
            TextField("Question", text: $question)
            Button("Cancel", role: .cancel) {}
            Button("Ask") { ask(item) }
        }
        .alert("Something went wrong", isPresented: .init { isLoaded && !problem.isEmpty } set: { if !$0 { problem = "" } }) {
            Button("OK") {}
        } message: {
            Text(problem)
        }
    }

    private func summary(_ overview: CatchUpOverview, _ newest: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Since \(overview.since.map { short(Date(timeIntervalSince1970: $0)) } ?? "")").fontWeight(.semibold)
                Text(details(overview)).font(.subheadline).foregroundStyle(.secondary)
            }
            HStack {
                Button { write() } label: { if isWriting { ProgressView() } else { Text("Catch Me Up") } }
                    .buttonStyle(.borderedProminent)
                    .disabled(isWriting)
                Button("Mark All Read") { markRead(upTo: newest) }.buttonStyle(.bordered)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.brand.opacity(0.1), in: .rect(cornerRadius: 18))
        .listRowSeparator(.hidden)
    }

    private func details(_ o: CatchUpOverview) -> String {
        let seen = "\(counted(o.messages, "message")) in \(counted(o.channels, "channel"))"
        return o.woke == 0 ? seen : "\(seen) · woke Blob-1 \(o.woke == 1 ? "once" : "\(o.woke) times")"
    }

    private var channels: some View {
        Menu("Channels", systemImage: "line.3.horizontal.decrease") {
            Picker("Channels", selection: $channel) {
                Text("Everything").tag("")
                ForEach(servers, id: \.self) { name in
                    Section(name) {
                        ForEach((overview?.places ?? []).filter { $0.server == name }) { place in
                            Text(place.unread > 0 ? "\(place.channel) (\(place.unread))" : place.channel).tag(place.channelId)
                        }
                    }
                }
            }
        }
    }

    private var servers: [String] { Array(Set((overview?.places ?? []).map(\.server))).sorted() }

    private func payload(before: Int? = nil) -> JSON {
        var fields: [String: JSON] = ["limit": .number(40), "channelId": channel.isEmpty ? .null : .text(channel)]
        if let before { fields["before"] = .number(before) }
        return .object(fields)
    }

    private func refresh() async {
        let asking = channel
        if !isLoaded, asking.isEmpty, let kept = server.kept("catchup", as: CatchUpPage.self) { show(kept) }
        do {
            let page = try await server.call("catchup.list", payload(), as: CatchUpPage.self, keep: asking.isEmpty ? "catchup" : nil)
            if asking == channel, !Task.isCancelled { show(page) }
        } catch { if !isLoaded { problem = error.localizedDescription } }
    }

    private func show(_ page: CatchUpPage) {
        // Older ones that were loaded stay.
        let older = page.items.last.map { last in items.filter { $0.id < last.id } } ?? []
        if older.isEmpty { hasMore = page.hasMore }
        items = page.items + older
        isLoaded = true
        problem = ""
    }

    private func older() async {
        guard let last = items.last, let page = try? await server.call("catchup.list", payload(before: last.id), as: CatchUpPage.self), !Task.isCancelled else { return }
        let have = Set(items.map(\.id))
        items += page.items.filter { !have.contains($0.id) }
        hasMore = page.hasMore && !page.items.isEmpty
    }

    private func toggle(_ item: CatchUpItem) {
        withAnimation { if opened.remove(item.id) == nil { opened.insert(item.id) } }
        guard !item.read, opened.contains(item.id) else { return }
        Task { try? await server.run("catchup.markRead", IdRequest(id: item.id)) }
    }

    private func markRead(upTo id: Int) {
        Task {
            do { try await server.run("catchup.markRead", ["upToId": .number(id)] as JSON) } catch { problem = error.localizedDescription }
        }
    }

    private func write() {
        isWriting = true
        Task {
            // It may summarize what still waits first.
            do { brief = try await server.call("catchup.brief", as: Brief.self, within: 180) } catch { problem = error.localizedDescription }
            isWriting = false
        }
    }

    private func ask(_ item: CatchUpItem) {
        let words = question.trimmed
        guard !words.isEmpty else { return }
        Task {
            do {
                try await server.run("chat.send", ["text": .text("About the messages i\(item.id) in \(item.channel): \(words)")] as JSON)
                navigator.go(to: .chat)
            } catch { problem = error.localizedDescription }
        }
    }
}

private struct CatchUpRow: View {
    let item: CatchUpItem
    let isOpen: Bool
    let toggle: () -> Void
    let ask: () -> Void
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(\.openURL) private var openURL
    @State private var lines: [CatchUpMessages.Line]?
    @State private var problem = ""

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle().fill(item.read ? .clear : Color.brand).frame(width: 9, height: 9).padding(.top, 6)
                .accessibilityLabel("Unread").accessibilityHidden(item.read)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(item.channel).fontWeight(item.read ? .regular : .semibold).lineLimit(1)
                    Spacer()
                    Text(short(item.lastDate)).font(.footnote).foregroundStyle(.secondary)
                }
                Markdown(item.summary.isEmpty ? "Summarizing…" : item.summary, selects: false).font(.subheadline)
                HStack(spacing: 8) {
                    Text([item.server, isOpen ? "Hide messages" : counted(item.count, "message")].filter { !$0.isEmpty }.joined(separator: " · "))
                        .foregroundStyle(.secondary).lineLimit(1)
                    Spacer()
                    if let told = item.toldId {
                        Button("Told You") { navigator.inbox = [told] }.buttonStyle(.borderless).tint(.brand)
                    } else if item.woke {
                        Text("Woke Blob-1").foregroundStyle(.secondary)
                    }
                }
                .font(.footnote)
                if isOpen { messages }
            }
        }
        .contentShape(.rect)
        .onTapGesture(perform: toggle)
        .accessibilityAction(named: isOpen ? "Hide Messages" : "Show Messages", toggle)
    }

    @ViewBuilder private var messages: some View {
        Divider()
        if let lines {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(line.author).font(.subheadline.weight(.semibold))
                        Text(short(line.date)).font(.caption).foregroundStyle(.secondary)
                    }
                    Text(line.text).font(.subheadline).textSelection(.enabled)
                }
            }
        } else if problem.isEmpty {
            SkeletonLines().task { await load() }
        } else {
            Text(problem).font(.footnote).foregroundStyle(.red)
        }
        HStack {
            if let url = URL(string: item.url), !item.url.isEmpty { Button(url.host()?.hasSuffix("slack.com") == true ? "Open in Slack" : "Open in Discord") { openURL(url) } }
            Button("Ask Blob-1", action: ask)
        }
        .buttonStyle(.bordered).controlSize(.small).padding(.top, 2)
    }

    private func load() async {
        do { lines = try await server.call("catchup.messages", IdRequest(id: item.id), as: CatchUpMessages.self).messages } catch { problem = error.localizedDescription }
    }
}

private struct BriefSheet: View {
    let brief: Brief
    let told: Int
    let markRead: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Markdown(brief.text.isEmpty ? "Nothing new." : brief.text)
                    if told > 0 { Text("Already told you: \(counted(told, "thing"))").font(.footnote).foregroundStyle(.secondary) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }
            .navigationTitle("Catch Up")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                if !brief.text.isEmpty {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Mark All Read") {
                            markRead()
                            dismiss()
                        }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
