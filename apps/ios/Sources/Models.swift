import Foundation

// The server's replies, as `packages/contracts/src` describes them.

nonisolated struct Empty: Codable {}
/// A reply that only matters for having come.
struct Ignored: Decodable { init(from _: Decoder) {} }

struct Quote: Decodable, Hashable {
    let id: Int
    let bot: Bool
    let home: Bool
    var title: String?
    let text: String

    var who: String { home ? "Inbox" : bot ? "Blob-1" : "You" }
    var line: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? text }
}

struct Message: Decodable, Identifiable, Hashable {
    let id: Int
    let bot: Bool
    var images: [String] = []
    var files: [Attachment]?
    var failure: String?
    let text: String
    var threadId: Int?
    var threadTitle: String?
    var replyCount: Int = 0
    var unreadCount: Int = 0
    var lastReplyAt: Double?
    var quote: Quote?
    let createdAt: Double

    var date: Date { Date(timeIntervalSince1970: createdAt) }

    /// What a list calls the thread under it.
    var heading: String {
        if let threadTitle, !threadTitle.isEmpty { return threadTitle }
        let plain = String(inline(String(text.prefix(200))).characters).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return plain.isEmpty ? "Thread" : plain
    }

    /// Why the turn failed. Failures stored before the server marked them carry its model client's
    /// name, and only their words say what went wrong.
    var failed: String? {
        if let failure { return failure }
        guard bot, text.hasPrefix("Error: OpenAiClient.") || text.hasPrefix("Error: OpenAiLanguageModel.") else { return nil }
        let said = text.lowercased()
        return said.contains("overloaded") ? "overloaded" : said.contains("transporterror") ? "unreachable" : "other"
    }
}

struct ChatPage: Decodable {
    var starter: Message?
    let messages: [Message]
    let hasMore: Bool
    var lastReadId: Int
    var workingTasks: Int
    var runningJobs: Int
    var typingUntil: Double?
    var typingThreadId: Int?
}

struct Attachment: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let size: Int
    let mime: String
    var deleted: Bool?
    /// Only the file was removed, and what is known of it can still be read.
    var known: Bool?
}

struct InboxItem: Decodable, Identifiable, Hashable {
    let id: Int
    let kind: String
    let bot: Bool
    var title: String?
    var images: [String]
    var files: [Attachment]?
    var failure: String?
    let text: String
    let createdAt: Double
    var readAt: Double?
    let replyCount: Int
    var unreadCount: Int?
    var archived: Bool

    var date: Date { Date(timeIntervalSince1970: createdAt) }
    var isThread: Bool { kind == "thread" }
    var isUnread: Bool { isThread ? (unreadCount ?? 0) > 0 : readAt == nil }
    var heading: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? (isThread ? "Thread" : "Blob-1") }
}

struct InboxPage: Decodable {
    let items: [InboxItem]
    let hasMore: Bool
    let unreadCount: Int
}

struct InboxReply: Decodable { let item: InboxItem? }
struct FollowUps: Decodable { let messages: [Message] }

struct Unread: Decodable {
    let mainUnread: Int
    let inboxUnread: Int
}

/// A task, or a background command, whose `step` is the last line it said.
struct RunningTask: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let isJob: Bool
    /// The device it runs on, or "" for the server.
    let machine: String
    let model: String
    let reasoning: String
    let step: String
    let tokens: Int
    let seconds: Int
    let status: String
    let ago: Int

    var isRunning: Bool { status == "running" }
}

struct TaskList: Decodable { let tasks: [RunningTask] }

struct JobDetail: Decodable {
    let command: String
    let output: String
}

struct ScheduleItem: Decodable, Identifiable, Hashable {
    let id: String
    let text: String
    let kind: String
    let when: String
    let timezone: String
    let nextDue: Double
    /// Where the answer goes, when that is not this chat.
    var target: String?
}

struct WatchItem: Decodable, Identifiable, Hashable {
    let id: String
    let text: String
    var until: Double?
    var target: String?
}

struct Checkin: Codable, Hashable {
    /// In seconds.
    var every = 1800
    var days = ["mon", "tue", "wed", "thu", "fri"]
    var startHour = 9
    var endHour = 22
}

struct ScheduleState: Decodable {
    let timezone: String
    let schedules: [ScheduleItem]
    let watches: [WatchItem]
    var checkin: Checkin?
    var nextCheckin: Double?
}

// What the app sends.

struct SearchRequest: Encodable {
    let query: String
    var before: Int?
    var limit = 50
}

struct SearchPage: Decodable {
    let messages: [Message]
    let hasMore: Bool
}

struct PageRequest: Encodable {
    var threadId: Int?
    var before: Int?
    var after: Int?
    var limit = 60
}

struct SendRequest: Encodable {
    let text: String
    /// Ids of files the server has, pictures among them.
    let files: [String]
    let quoteId: Int?
    let threadId: Int?
}

struct InboxRequest: Encodable {
    var before: Int?
    var limit = 50
    var status: String?
    var query: String?
}

struct IdRequest: Encodable { let id: Int }
struct NameRequest: Encodable { let id: String }

/// `threadId` has to be there even when it is null.
struct ReadRequest: Encodable {
    let threadId: Int?
    let upToId: Int

    enum Key: CodingKey { case threadId, upToId }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encode(threadId, forKey: .threadId)
        try c.encode(upToId, forKey: .upToId)
    }
}
