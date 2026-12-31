import SwiftUI

/// One conversation: the main chat, or a thread.
@MainActor @Observable
final class Conversation {
    let thread: Int?
    private(set) var starter: Message?
    /// What a thread is called, once it has a name.
    var title: String? { starter?.threadTitle.flatMap { $0.trimmed.isEmpty ? nil : $0 } }
    private(set) var messages: [Message] = []
    private(set) var hasMore = false
    private(set) var isLoaded = false
    private(set) var loadProblem = ""
    private(set) var tasks = 0
    /// Background commands that run, while Blob-1 itself may rest.
    private(set) var jobs = 0
    private(set) var typingUntil = Date.distantPast
    private(set) var sending: String?
    /// The newest message when that was sent.
    private var sentAfter = 0
    /// The message being sent, until its saved copy is here, which can be before the server has answered.
    var onItsWay: String? { messages.contains { !$0.bot && $0.id > sentAfter } ? nil : sending }
    /// The files of the message being sent.
    private(set) var sendingFiles: [Attached] = []
    var draft = ""
    private(set) var attached: [Attached] = []
    var quoted: Message?
    var problem = ""

    private var isLoadingOlder = false
    private var readTo = 0

    /// The id of a file that goes with every message.
    private let about: String?

    init(thread: Int? = nil, about: String? = nil) { (self.thread, self.about) = (thread, about) }

    /// Loads the threads in view that changed since they were last kept, so they can be read offline.
    func keepThreads(_ server: Server) async {
        for message in messages.suffix(60).filter({ $0.replyCount > 0 }).suffix(10) {
            let name = Self.keptName(thread: message.id)
            if let kept = server.kept(name, as: ChatPage.self), (kept.messages.last?.createdAt ?? 0) >= (message.lastReplyAt ?? 0) { continue }
            guard (try? await server.call("chat.thread", PageRequest(threadId: message.id), as: ChatPage.self, keep: name)) != nil else { return }
        }
    }

    func refresh(_ server: Server) async {
        if !isLoaded, let kept = server.kept(name, as: ChatPage.self) { take(kept) }
        do { take(try await server.call(method, PageRequest(threadId: thread), as: ChatPage.self, keep: name)) } catch { loadProblem = error.localizedDescription }
    }

    private var method: String { thread == nil ? "chat.history" : "chat.thread" }
    private var name: String { thread.map(Self.keptName) ?? "chat" }

    static func keptName(thread: Int) -> String { "thread-\(thread)" }

    private func take(_ page: ChatPage) {
        starter = page.starter
        // Keep what was loaded from further back than this page reaches.
        let first = page.messages.first?.id ?? 0
        // Unless messages in between are missing, after a long time away.
        let isJoined = !page.hasMore || (messages.last?.id ?? 0) >= first
        let kept = isJoined ? messages.filter { $0.id < first } : []
        if kept.isEmpty { hasMore = page.hasMore }
        messages = kept + page.messages
        tasks = page.workingTasks
        jobs = page.runningJobs
        typingUntil = page.typingThreadId == thread ? page.typingUntil.map(Date.init(timeIntervalSince1970:)) ?? .distantPast : .distantPast
        isLoaded = true
    }

    func loadOlder(_ server: Server) async {
        guard hasMore, !isLoadingOlder, let first = messages.first else { return }
        isLoadingOlder = true
        defer { isLoadingOlder = false }
        guard let page = try? await server.call(method, PageRequest(threadId: thread, before: first.id), as: ChatPage.self) else { return }
        messages = page.messages.filter { $0.id < first.id } + messages
        hasMore = page.hasMore
    }

    func markRead(_ server: Server) async {
        guard let last = messages.last?.id, last > readTo else { return }
        let before = readTo
        readTo = last
        do { try await server.run("chat.markRead", ReadRequest(threadId: thread, upToId: last)) } catch { readTo = before }
    }

    /// The threads among the messages loaded, latest reply first.
    var threads: [Message] {
        messages.filter { $0.replyCount > 0 }.sorted { ($0.lastReplyAt ?? 0) > ($1.lastReplyAt ?? 0) }
    }

    var canSend: Bool {
        sending == nil && (!attached.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    func send(_ server: Server) async {
        guard canSend else { return }
        let (text, files, quote) = (draft.trimmingCharacters(in: .whitespacesAndNewlines), attached, quoted)
        (draft, attached, quoted, sending, sendingFiles, sentAfter) = ("", [], nil, text, files, messages.last?.id ?? 0)
        defer { (sending, sendingFiles) = (nil, []) }
        var unsent: [UUID] = []
        var ids = about.map { [$0] } ?? []
        for file in files {
            do {
                let id = try await file.uploaded()
                if !ids.contains(id) { ids.append(id) }
            } catch {
                problem = error.localizedDescription
                unsent.append(file.id)
            }
        }
        if unsent.isEmpty, await post(server, text: text, files: ids, quote: quote?.id) { return }
        // The words go back in the box, with the files that can still be sent.
        if draft.isEmpty { (draft, quoted) = (text, quote) }
        attached = files.filter { !unsent.contains($0.id) } + attached
    }

    /// Says the last thing again, after a failed reply.
    func retry(_ server: Server) async {
        guard sending == nil, let last = messages.last(where: { !$0.bot }) else { return }
        (sending, sentAfter) = (last.text, messages.last?.id ?? 0)
        defer { sending = nil }
        _ = await post(server, text: last.text, files: last.images + (last.files ?? []).filter { $0.deleted != true }.map(\.id), quote: nil)
    }

    private func post(_ server: Server, text: String, files: [String], quote: Int?) async -> Bool {
        do {
            try await server.run("chat.send", SendRequest(text: text, files: files, quoteId: quote, threadId: thread))
            await refresh(server)
            return true
        } catch {
            problem = error.localizedDescription
            return false
        }
    }

    func attach(_ picked: [Attached]) {
        let new = picked.filter { item in item.stored == nil || !attached.contains { $0.stored == item.stored } }
        let most = Self.mostFiles - (about == nil ? 0 : 1)
        if attached.count + new.count > most { problem = "At most \(most) files" }
        let room = most - attached.count
        new.dropFirst(room).forEach { $0.cancel() }
        attached += new.prefix(room)
    }

    func detach(_ item: Attached) {
        item.cancel()
        attached.removeAll { $0.id == item.id }
    }

    private static let mostFiles = 20

    /// What is typed after an `@` at the end of the draft, which names a file.
    var mentioned: String? {
        let start = draft.lastIndex(where: \.isWhitespace).map(draft.index(after:)) ?? draft.startIndex
        return draft[start...].hasPrefix("@") ? String(draft[start...].dropFirst()) : nil
    }

    /// Puts the file's name in the text and the file in the message.
    func mention(_ file: StoredFile) {
        guard let mentioned else { return }
        draft = draft.dropLast(mentioned.count) + file.name + " "
        attach([Attached(stored: file)])
    }
}
