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
    /// The name it came with, when it has another one now.
    var original: String?
    /// Only what is known of a deleted file is left.
    var deletedAt: Double?

    var date: Date { Date(timeIntervalSince1970: createdAt) }
    var from: String { source == "agent" ? "Agent" : "You" }
    var isDeleted: Bool { deletedAt != nil }
    /// `File removed today`, or with the date.
    var removed: String? {
        guard let deletedAt else { return nil }
        let day = dayName(Date(timeIntervalSince1970: deletedAt))
        return "File removed \(["Today", "Yesterday"].contains(day) ? day.lowercased() : day)"
    }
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
    var hasText: Bool?

    /// Whether nothing is known of the file, so that there is nothing to keep without it.
    var isUnknown: Bool { file.about.isEmpty && facts.isEmpty && hasText != true }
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
            if isImage(file.id), !file.isDeleted { Picture(id: file.id) } else {
                FileSymbol(name: file.name).font(.system(size: side * 0.45))
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(fileLook(file.name).ink.opacity(0.12))
                    .saturation(file.isDeleted ? 0 : 1)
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
        .task(id: Wanted(revision: server.revision("files"), words: words, filter: filter, limit: limit)) {
            if !words.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { await load() }
        }
        .fullScreenCover(item: $navigator.file) { FileScreen(id: $0.id) }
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
                HStack(spacing: 6) {
                    Text(file.isDeleted ? file.from : "\(file.from) · \(file.amount)")
                    if file.isDeleted { Text("File removed").font(.caption2).padding(.horizontal, 6).padding(.vertical, 1).background(.quaternary, in: .rect(cornerRadius: 5)) }
                }
                .font(.footnote).foregroundStyle(.secondary)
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
        var request: [String: JSON] = ["words": .text(words), "limit": .number(limit), "isPublic": .flag(filter == .shared), "withRemoved": true]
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

/// A file on the whole screen, with a box to ask the agent about it.
struct FileScreen: View {
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(\.dismiss) private var close
    @State private var data: Loaded<FileDetail>
    @State private var chat: Conversation
    @State private var saving = Saving()
    @State private var showsAbout = false
    private let id: String

    init(id: String) {
        self.id = id
        _data = State(initialValue: Loaded("files.get", ["id": .text(id)]))
        _chat = State(initialValue: Conversation(about: id))
    }

    var body: some View {
        @Bindable var saving = saving
        NavigationStack {
            Group {
                if let detail = data.value, detail.file.isDeleted { AboutFile(data: data, detail: detail, id: id) { close() } } else if let file = data.value?.file { FilePreview(file: file) } else { Waiting(problem: data.loadProblem) }
            }
            .navigationTitle(data.value?.file.name ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { close() } }
                if let file = data.value?.file, !file.isDeleted {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button("About", systemImage: "info.circle") { showsAbout = true }
                        Button("Download", systemImage: "arrow.down.circle") { saving.start(file.id, file.name, server) }.disabled(saving.isLoading)
                    }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { if let file = data.value?.file, !file.isDeleted { Composer(chat: chat, prompt: "Ask about this file") {} } }
        }
        .task(id: server.revision("files")) { await data.refresh(server) }
        .onChange(of: chat.sending) { _, now in
            guard now == nil, chat.problem.isEmpty else { return }
            close()
            navigator.go(to: .chat)
        }
        .sheet(isPresented: $showsAbout) {
            NavigationStack {
                Group { if let detail = data.value { AboutFile(data: data, detail: detail, id: id) { close() } } }
                    .navigationTitle("About")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { showsAbout = false } } }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(item: $saving.ready) { SaveSheet(url: $0.url).presentationDetents([.medium, .large]) }
        .alert("Something went wrong", isPresented: .init { !trouble.isEmpty } set: { if !$0 { (chat.problem, saving.problem) = ("", "") } }) {
            Button("OK") {}
        } message: {
            Text(trouble)
        }
    }

    private var trouble: String { chat.problem.isEmpty ? saving.problem : chat.problem }
}

/// What the agent knows about a file, its public link and where it came up.
private struct AboutFile: View {
    let data: Loaded<FileDetail>
    let detail: FileDetail
    let id: String
    /// Closes the file as well.
    let leave: () -> Void
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var isPublishing = false
    @State private var isDescribing = false
    @State private var isDeleting = false
    @State private var isRenaming = false
    @State private var name = ""

    var body: some View {
        List { content }
            .alert("Rename File", isPresented: $isRenaming) {
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") { Task { await data.run(server, "files.rename", ["id": .text(id), "name": .text(name)]) } }.disabled(name.trimmed.isEmpty)
            }
            .alert("Something went wrong", isPresented: .init { !data.problem.isEmpty } set: { if !$0 { data.problem = "" } }) {
                Button("OK") {}
            } message: {
                Text(data.problem)
            }
    }

    @ViewBuilder private var content: some View {
        let file = detail.file
        Section {
            HStack(spacing: 14) {
                FileIcon(file: file, side: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text(file.name).fontWeight(.semibold)
                    Text(([file.amount, file.from, dayName(file.date)] + (file.isCopied ? ["Backed up"] : []) + [file.removed].compactMap(\.self)).joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .listRowSeparator(.hidden)
        }
        Section {
            if !file.about.isEmpty { Text(file.about).textSelection(.enabled) }
            ForEach(Array(detail.facts.enumerated()), id: \.offset) { _, fact in LabeledContent(fact.first ?? "", value: fact.dropFirst().first ?? "") }
            if let original = file.original { Text("Uploaded as \(original)").foregroundStyle(.secondary) }
            if !file.isDeleted { change }
        }
        if !file.isDeleted { link }
        if !detail.uses.isEmpty { Section("Used in") { ForEach(detail.uses, content: use) } }
        Section {
            if file.isDeleted {
                ConfirmButton(label: "Delete Everything", question: "Delete everything about \(file.name)? What the agent knows about it is deleted, too.") { await delete(keepsDetails: false) }
            } else {
                Button("Delete", role: .destructive) { isDeleting = true }
                    .confirmationDialog("Delete \(file.name)?", isPresented: $isDeleting, titleVisibility: .visible) {
                        if !detail.isUnknown { Button("Remove File", role: .destructive) { Task { await delete(keepsDetails: true) } } }
                        Button(detail.isUnknown ? "Delete" : "Delete Everything", role: .destructive) { Task { await delete(keepsDetails: false) } }
                    } message: {
                        Text(detail.isUnknown
                            ? "Its backup copy is deleted, too."
                            : "You can remove only the file and keep what the agent knows about it. Its backup copy goes either way.")
                    }
            }
        }
    }

    @ViewBuilder private var change: some View {
        Button("Rename", systemImage: "pencil") { (name, isRenaming) = (detail.file.name, true) }.disabled(data.isBusy)
        Button(isDescribing ? "Reading…" : detail.file.about.isEmpty ? "Describe" : "Regenerate", systemImage: "arrow.clockwise") {
            isDescribing = true
            Task {
                await data.run(server, "files.describe", ["id": .text(id)], within: 180)
                isDescribing = false
            }
        }
        .disabled(data.isBusy)
    }

    private var link: some View {
        Section {
            if let url = detail.url {
                CopyRow(text: url)
                Button("Remove Public Link", role: .destructive) { Task { await data.run(server, "files.unpublish", ["id": .text(id)]) } }
            } else {
                Button("Make Public Link", systemImage: "globe") { isPublishing = true }
                    .confirmationDialog("Make a public link to \(detail.file.name)?", isPresented: $isPublishing, titleVisibility: .visible) {
                        Button("Make Link") { Task { await data.run(server, "files.publish", ["id": .text(id)]) } }
                    } message: { Text("Anyone who has the link can open the file.") }
            }
        }
        .disabled(data.isBusy)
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

    private func show(_ use: FileDetail.Use) {
        guard let ref = Int(use.ref) else { return }
        leave()
        if use.kind == "inbox" { navigator.go(to: .inbox, inbox: [ref]) } else { navigator.go(to: .chat, chat: [use.threadId.map { .thread($0) } ?? .found(ref)]) }
    }

    private func delete(keepsDetails: Bool) async {
        do {
            try await server.run("files.delete", JSON.object(["id": .text(id), "keepDetails": .flag(keepsDetails)]))
            if keepsDetails { await data.refresh(server) } else { leave() }
        } catch { data.problem = error.localizedDescription }
    }
}
