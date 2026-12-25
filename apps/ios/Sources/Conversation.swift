import PhotosUI
import SwiftUI

/// One conversation: the main chat, or a thread.
@MainActor @Observable
final class Conversation {
    let thread: Int?
    private(set) var starter: Message?
    private(set) var messages: [Message] = []
    private(set) var hasMore = false
    private(set) var isLoaded = false
    private(set) var loadProblem = ""
    private(set) var tasks = 0
    private(set) var typingUntil = Date.distantPast
    private(set) var sending: String?
    private(set) var uploading = 0
    var draft = ""
    var images: [String] = []
    var quoted: Message?
    var problem = ""

    private var isLoadingOlder = false
    private var readTo = 0

    init(thread: Int? = nil) { self.thread = thread }

    /// Loads the threads in view that changed since they were last kept, so they can be read offline.
    func keepThreads(_ server: Server) async {
        for message in messages.suffix(60).filter({ ($0.replyCount ?? 0) > 0 }).suffix(10) {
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
        tasks = page.workingTasks ?? 0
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
        messages.filter { ($0.replyCount ?? 0) > 0 }.sorted { ($0.lastReplyAt ?? 0) > ($1.lastReplyAt ?? 0) }
    }

    var canSend: Bool {
        sending == nil && uploading == 0 && (!images.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    func send(_ server: Server) async {
        guard canSend else { return }
        let (text, pictures, quote) = (draft.trimmingCharacters(in: .whitespacesAndNewlines), images, quoted)
        (draft, images, quoted) = ("", [], nil)
        if await !post(server, text: text, images: pictures, quote: quote?.id) {
            // The words go back in the box.
            if draft.isEmpty { (draft, images, quoted) = (text, pictures, quote) }
        }
    }

    /// Says the last thing again, after a failed reply.
    func retry(_ server: Server) async {
        guard sending == nil, let last = messages.last(where: { !$0.bot }) else { return }
        _ = await post(server, text: last.text, images: last.images ?? [], quote: nil)
    }

    private func post(_ server: Server, text: String, images: [String], quote: Int?) async -> Bool {
        sending = text
        defer { sending = nil }
        do {
            try await server.run("chat.send", SendRequest(text: text, images: images.isEmpty ? nil : images, quoteId: quote, threadId: thread))
            await refresh(server)
            return true
        } catch {
            problem = error.localizedDescription
            return false
        }
    }

    func attach(_ picked: [PhotosPickerItem], _ server: Server) async {
        for item in picked.prefix(20 - images.count) {
            uploading += 1
            defer { uploading -= 1 }
            do {
                guard let data = try await item.loadTransferable(type: Data.self), let jpeg = await shrunk(data) else {
                    throw ServerError(message: "That photo could not be read")
                }
                images.append(try await server.upload(jpeg, type: "image/jpeg"))
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

/// `data` as a JPEG of at most 2048 pixels a side.
private nonisolated func shrunk(_ data: Data) async -> Data? {
    guard let image = UIImage(data: data) else { return nil }
    let scale = min(1, 2048 / max(image.size.width * image.scale, image.size.height * image.scale))
    let size = CGSize(width: image.size.width * image.scale * scale, height: image.size.height * image.scale * scale)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in
        image.draw(in: CGRect(origin: .zero, size: size))
    }
}
