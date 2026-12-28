import QuickLook
import SwiftUI

/// One of the owner's files: what they sent, or what the agent made for them.
struct StoredFile: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let size: Int
    let source: String
    let createdAt: Double
    /// What the agent says is in it.
    let about: String
    let isPublic: Bool
    let isCopied: Bool

    var date: Date { Date(timeIntervalSince1970: createdAt) }
    var from: String { source == "agent" ? "Agent" : "You" }
    var amount: String { size.formatted(.byteCount(style: .file)) }
}

struct FileList: Decodable {
    let files: [StoredFile]
    let hasMore: Bool
}

private struct FileDetail: Decodable {
    /// Where the file came up.
    struct Use: Decodable, Identifiable {
        let kind: String
        let ref: String
        let title: String
        let at: Double
        var threadId: Int?
        var id: String { "\(kind)-\(ref)" }
    }

    let file: StoredFile
    /// Pairs of a name and a value.
    let facts: [[String]]
    let uses: [Use]
    /// The public link, while there is one.
    var url: String?
}

/// `Today`, `Yesterday` or the date.
private func dayName(_ date: Date) -> String {
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return "Today" }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    let isThisYear = calendar.isDate(date, equalTo: .now, toGranularity: .year)
    return date.formatted(isThisYear ? .dateTime.month().day() : .dateTime.month().day().year())
}

private struct FileIcon: View {
    let file: StoredFile
    let side: CGFloat

    var body: some View {
        Group {
            if isImage(file.id) { Picture(id: file.id) } else {
                Image(systemName: fileSymbol(file.name)).font(.system(size: side * 0.45)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color(.secondarySystemFill))
            }
        }
        .frame(width: side, height: side)
        .clipShape(.rect(cornerRadius: side * 0.24))
    }
}

/// Everything the owner sent and the agent made, newest first.
struct FilesPlace: View {
    private enum Filter: String, CaseIterable { case all = "All", you = "You", agent = "Agent", shared = "Public" }

    private struct Wanted: Hashable {
        let revision: Int
        let words: String
        let filter: Filter
        let limit: Int
    }

    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var files: [StoredFile] = []
    @State private var hasMore = false
    @State private var isLoaded = false
    @State private var query = ""
    @State private var filter = Filter.all
    @State private var limit = 60
    @State private var uploads: [Attached] = []
    @State private var problem = ""

    private var words: String { query.trimmed }
    private var days: [(name: String, files: [StoredFile])] {
        files.reduce(into: []) { days, file in
            let name = dayName(file.date)
            if days.last?.name == name { days[days.count - 1].files.append(file) } else { days.append((name, [file])) }
        }
    }

    var body: some View {
        @Bindable var navigator = navigator
        NavigationStack {
            List {
                ForEach(uploads) { item in
                    HStack(spacing: 12) {
                        Text(item.name).lineLimit(1)
                        Spacer(minLength: 0)
                        ProgressView(value: Double(item.sent), total: Double(max(item.size, 1))).frame(width: 90)
                    }
                }
                ForEach(days, id: \.name) { day in
                    Section(day.name) {
                        ForEach(day.files) { file in Button { navigator.file = .init(id: file.id) } label: { row(file) } }
                    }
                }
                if hasMore { ProgressView().frame(maxWidth: .infinity).task(id: files.count) { limit = files.count + 60 } }
            }
            .listStyle(.plain)
            .overlay { if uploads.isEmpty { state } }
            .searchable(text: $query)
            .refreshable { await load() }
            .navigationTitle("Files")
            // As in the inbox, a large title and the bar under it would keep moving each other.
            .navigationBarTitleDisplayMode(.inline)
            .navigationSubtitle(server.isOffline ? "Offline" : "")
            .safeAreaBar(edge: .top) {
                Picker("Show", selection: $filter) { ForEach(Filter.allCases, id: \.self) { Text($0.rawValue) } }
                    .pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 8)
            }
            .toolbar {
                MenuButton()
                ToolbarItem(placement: .primaryAction) { AttachMenu(isSmall: false, add: upload) { Label("Upload", systemImage: "plus") } }
            }
        }
        .task(id: Wanted(revision: server.revision, words: words, filter: filter, limit: limit)) {
            if !words.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { await load() }
        }
        .sheet(item: $navigator.file) { FileSheet(id: $0.id) }
        .alert("Something went wrong", isPresented: .init { isLoaded && !problem.isEmpty } set: { if !$0 { problem = "" } }) {
            Button("OK") {}
        } message: {
            Text(problem)
        }
    }

    @ViewBuilder private var state: some View {
        if !isLoaded {
            Waiting(problem: problem)
        } else if files.isEmpty {
            if !words.isEmpty { ContentUnavailableView.search(text: words) } else if filter == .shared { ContentUnavailableView("No Public Files", systemImage: "globe") } else {
                ContentUnavailableView {
                    Label("No Files Yet", systemImage: "folder")
                } actions: {
                    AttachMenu(isSmall: false, add: upload) { Text("Upload") }
                }
            }
        }
    }

    private func row(_ file: StoredFile) -> some View {
        HStack(spacing: 12) {
            FileIcon(file: file, side: 38)
            VStack(alignment: .leading, spacing: 3) {
                Text(file.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                Text("\(file.from) · \(file.amount)").font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if file.isPublic { Image(systemName: "globe").font(.footnote).foregroundStyle(.secondary).accessibilityLabel("Public") }
        }
        .foregroundStyle(Color.primary)
        .contentShape(.rect)
    }

    private func load() async {
        let isWhole = words.isEmpty && filter == .all
        if !isLoaded, isWhole, let kept = server.kept("files", as: FileList.self) { show(kept) }
        var request: [String: JSON] = ["words": .text(words), "limit": .number(limit), "isPublic": .flag(filter == .shared)]
        if filter == .you || filter == .agent { request["source"] = .text(filter == .you ? "you" : "agent") }
        do {
            let list = try await server.call("files.list", JSON.object(request), as: FileList.self, keep: isWhole && limit == 60 ? "files" : nil)
            if !Task.isCancelled { show(list) }
        } catch { if !isLoaded, !Task.isCancelled { problem = error.localizedDescription } }
    }

    private func show(_ list: FileList) {
        (files, hasMore, isLoaded, problem) = (list.files, list.hasMore, true, "")
    }

    private func upload(_ picked: [Attached]) {
        uploads += picked
        Task {
            for item in picked {
                do { _ = try await item.uploaded() } catch { problem = error.localizedDescription }
                uploads.removeAll { $0.id == item.id }
            }
            await load()
        }
    }
}

/// What the agent knows about a file, and what can be done with it.
private struct FileSheet: View {
    private struct Sharing: Identifiable {
        let url: URL
        var id: URL { url }
    }

    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(\.dismiss) private var close
    @State private var data: Loaded<FileDetail>
    @State private var question = ""
    @State private var opened: URL?
    @State private var sharing: Sharing?
    @State private var isFetching = false
    @State private var isPublishing = false
    @State private var isBusy = false
    private let id: String

    init(id: String) {
        self.id = id
        _data = State(initialValue: Loaded("files.get", ["id": .text(id)]))
    }

    var body: some View {
        NavigationStack {
            List { if let detail = data.value { content(detail) } else if data.loadProblem.isEmpty { SkeletonSections() } }
                .overlay { if data.value == nil, !data.loadProblem.isEmpty { Waiting(problem: data.loadProblem) } }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { close() } } }
                .safeAreaBar(edge: .bottom) { if data.value != nil { ask } }
        }
        .presentationDetents([.medium, .large])
        .task(id: server.revision) { await data.refresh(server) }
        .quickLookPreview($opened)
        .sheet(item: $sharing) { ShareSheet(url: $0.url).presentationDetents([.medium, .large]) }
        .alert("Something went wrong", isPresented: .init { !data.problem.isEmpty } set: { if !$0 { data.problem = "" } }) {
            Button("OK") {}
        } message: {
            Text(data.problem)
        }
    }

    @ViewBuilder private func content(_ detail: FileDetail) -> some View {
        let file = detail.file
        Section {
            HStack(spacing: 14) {
                FileIcon(file: file, side: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text(file.name).fontWeight(.semibold)
                    Text(([file.amount, file.from, dayName(file.date)] + (file.isCopied ? ["Backed up"] : [])).joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .listRowSeparator(.hidden)
            HStack {
                Button("Open") { fetch(file) { opened = $0 } }
                Button("Share") { fetch(file) { sharing = Sharing(url: $0) } }
                if isFetching { ProgressView().padding(.leading, 6) }
            }
            .buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(isFetching)
        }
        if !file.about.isEmpty || !detail.facts.isEmpty {
            Section {
                if !file.about.isEmpty { Text(file.about).textSelection(.enabled) }
                ForEach(Array(detail.facts.enumerated()), id: \.offset) { _, fact in LabeledContent(fact.first ?? "", value: fact.dropFirst().first ?? "") }
            }
        }
        Section {
            if let url = detail.url {
                CopyRow(text: url)
                Button("Remove Public Link", role: .destructive) { Task { await data.run(server, "files.unpublish", ["id": .text(id)]) } }
            } else {
                Button("Make Public Link", systemImage: "globe") { isPublishing = true }
                    .confirmationDialog("Make a public link to \(file.name)?", isPresented: $isPublishing, titleVisibility: .visible) {
                        Button("Make Link") { Task { await data.run(server, "files.publish", ["id": .text(id)]) } }
                    } message: { Text("Anyone who has the link can open the file.") }
            }
        }
        .disabled(data.isBusy)
        if !detail.uses.isEmpty { Section("Used in") { ForEach(detail.uses, content: use) } }
        Section {
            ConfirmButton(label: "Delete", question: "Delete \(file.name)? It is also deleted from the chats it is in and from the backup storage.") { await delete() }
        }
    }

    private func use(_ use: FileDetail.Use) -> some View {
        Button { show(use) } label: {
            HStack(spacing: 12) {
                Image(systemName: use.kind == "inbox" ? "tray" : use.kind == "task" ? "checklist" : "bubble.left").foregroundStyle(.secondary).frame(width: 24)
                Text(use.title.trimmed.isEmpty ? use.kind == "task" ? "Task" : "Chat" : use.title.trimmed).lineLimit(1)
                Spacer(minLength: 6)
                Text(dayName(Date(timeIntervalSince1970: use.at))).font(.footnote).foregroundStyle(.secondary)
            }
            .foregroundStyle(Color.primary)
        }
        .disabled(use.kind == "task")
    }

    private var ask: some View {
        HStack(spacing: 8) {
            TextField("Ask about this file", text: $question, axis: .vertical).lineLimit(1...4).padding(.leading, 9)
            Button("Ask", systemImage: "arrow.up") { send() }
                .labelStyle(.iconOnly).font(.headline).foregroundStyle(.white).frame(width: 34, height: 34)
                .background(question.trimmed.isEmpty ? AnyShapeStyle(.quaternary) : AnyShapeStyle(.brand), in: .circle)
                .disabled(question.trimmed.isEmpty || isBusy)
        }
        .padding(7)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 25))
        .padding(.horizontal, 12).padding(.bottom, 8)
    }

    private func show(_ use: FileDetail.Use) {
        guard let ref = Int(use.ref) else { return }
        close()
        if use.kind == "inbox" { navigator.go(to: .inbox, inbox: [ref]) } else { navigator.go(to: .chat, chat: [use.threadId.map { .thread($0) } ?? .found(ref)]) }
    }

    private func fetch(_ file: StoredFile, then: @escaping (URL) -> Void) {
        isFetching = true
        Task {
            do { then(try await server.download(file.id, as: file.name)) } catch { data.problem = error.localizedDescription }
            isFetching = false
        }
    }

    private func send() {
        isBusy = true
        Task {
            do {
                try await server.run("chat.send", SendRequest(text: question.trimmed, files: [id], quoteId: nil, threadId: nil))
                close()
                navigator.go(to: .chat)
            } catch { data.problem = error.localizedDescription }
            isBusy = false
        }
    }

    private func delete() async {
        do {
            try await server.run("files.delete", NameRequest(id: id))
            close()
        } catch { data.problem = error.localizedDescription }
    }
}

private struct ShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [url], applicationActivities: nil) }
    func updateUIViewController(_: UIActivityViewController, context: Context) {}
}
