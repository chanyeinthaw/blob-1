import Foundation
import Observation
import Security

struct ServerError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// The signed-in token, kept in the keychain so that it outlives the app being signed again.
enum Keychain {
    private static func query(_ server: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "blob-1", kSecAttrAccount: server]
    }

    static func token(_ server: String) -> String? {
        var q = query(server)
        q[kSecReturnData] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String?, server: String) {
        SecItemDelete(query(server) as CFDictionary)
        guard let token else { return }
        var q = query(server)
        q[kSecValueData] = Data(token.utf8)
        q[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(q as CFDictionary, nil)
    }
}

/// Says when a WebSocket has opened.
private nonisolated final class Opened: NSObject, URLSessionWebSocketDelegate {
    let done: @Sendable () -> Void

    init(done: @escaping @Sendable () -> Void) { self.done = done }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol name: String?) { done() }
}

/// The connection to one Blob-1 server: HTTP for signing in and files, and the dashboard's WebSocket
/// for everything else.
@MainActor @Observable
final class Server {
    /// What this app speaks. Keep it equal to `PROTOCOL` in `apps/server/src/replies.blood`.
    private static let speaks = 9
    /// What the server spoke when it was last asked, or 0 for one from before there was a number.
    private var serverSpeaks = 0
    var isOlderThanServer: Bool { Self.speaks < serverSpeaks }

    enum Phase { case connecting, noServer, signedOut, elsewhere, outdated, signedIn }

    private(set) var phase: Phase = .connecting
    private(set) var isConnected = false
    /// Whether the last try to connect failed, so what is shown is what was kept.
    private(set) var isOffline = false
    /// How often the connection was opened, after which anything may have changed.
    private var connections = 0
    /// How often the server said that a topic changed.
    private var changes: [String: Int] = [:]
    private(set) var address = UserDefaults.standard.string(forKey: "server") ?? ""

    @ObservationIgnored private var token: String?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var waiting: [String: CheckedContinuation<Data, Error>] = [:]
    @ObservationIgnored private var opening: [CheckedContinuation<Void, Error>] = []
    @ObservationIgnored private var lastId = 0
    @ObservationIgnored private var attempts = 0
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var isActive = true
    @ObservationIgnored private var activeSentAt = Date.distantPast

    private var offline: Offline { Offline(server: address) }

    var host: String { URL(string: address)?.host() ?? address }

    // MARK: Signing in

    private struct Session: Decodable { let state: String; let `protocol`: Int? }
    private struct Login: Decodable { let token: String }
    private struct Problem: Decodable { let error: String }

    func start() async {
        guard !address.isEmpty else { return phase = .noServer }
        token = Keychain.token(address)
        // What was kept can be read while the server is asked.
        if token != nil { phase = .signedIn }
        let kept = offline
        Task.detached { kept.prune() }
        await check()
    }

    /// Asks the server whether the token still works. An unreachable server keeps a signed-in app open.
    func check() async {
        do {
            let session = try JSONDecoder().decode(Session.self, from: try await http("GET", "/api/session"))
            switch session.state {
            case "authenticated":
                serverSpeaks = session.protocol ?? 0
                guard serverSpeaks == Self.speaks else {
                    drop()
                    return phase = .outdated
                }
                phase = .signedIn
                connect()
            case "unauthenticated":
                drop()
                phase = .signedOut
            default:
                drop()
                phase = .elsewhere
            }
        } catch {
            // It may be starting again after its update.
            if phase == .outdated { return }
            if token != nil {
                phase = .signedIn
                isOffline = true
                connect()
            } else {
                phase = .noServer
            }
        }
    }

    func use(_ typed: String) async throws {
        var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        if !text.contains("://") { text = "https://" + text }
        guard let url = URL(string: text), url.host() != nil else { throw ServerError(message: "That is not a server address") }
        drop()
        let before = address
        address = text
        token = Keychain.token(text)
        do {
            _ = try JSONDecoder().decode(Session.self, from: try await http("GET", "/api/session"))
        } catch {
            address = before
            throw ServerError(message: "No Blob-1 server answered there")
        }
        UserDefaults.standard.set(text, forKey: "server")
        await check()
    }

    func signIn(_ password: String) async throws {
        let body = try JSONEncoder().encode(["password": password])
        let got = try JSONDecoder().decode(Login.self, from: try await http("POST", "/api/login", body: body, type: "application/json"))
        token = got.token
        Keychain.save(got.token, server: address)
        phase = .signedIn
        connect()
    }

    func signOut() async {
        _ = try? await http("POST", "/api/logout", body: Data("{}".utf8), type: "application/json")
        Keychain.save(nil, server: address)
        offline.forget()
        token = nil
        drop()
        phase = .signedOut
    }

    func changeServer() {
        drop()
        phase = .noServer
    }

    // MARK: HTTP

    func http(_ method: String, _ path: String, body: Data? = nil, type: String? = nil) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: try request(method, path, body: body, type: type))
        try check(response, data)
        return data
    }

    private func request(_ method: String, _ path: String, body: Data? = nil, type: String? = nil) throws -> URLRequest {
        guard let url = URL(string: address + path) else { throw ServerError(message: "Bad address") }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.httpMethod = method
        request.httpBody = body
        // The token is sent by hand, so a cookie never signs in after signing out.
        request.httpShouldHandleCookies = false
        if let type { request.setValue(type, forHTTPHeaderField: "content-type") }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        return request
    }

    private func check(_ response: URLResponse, _ data: Data) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw ServerError(message: (try? JSONDecoder().decode(Problem.self, from: data).error) ?? "The server answered \(status)")
        }
    }

    private struct Step: Decodable {
        let upload: String
        let at: Int
        /// There once all of it has arrived.
        var file: Attachment?
    }

    /// Uploads a file in pieces of 4 MB. `piece` reads some of it from a place on, and `moved` hears how much has arrived.
    func upload(_ name: String, size: Int, piece: (Int, Int) throws -> Data, moved: (Int) -> Void) async throws -> Attachment {
        guard size <= 1 << 30 else { throw ServerError(message: "\(name) is larger than 1 GB") }
        let named = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
        var (id, at) = ("", 0)
        while true {
            let data = try piece(at, 4 << 20)
            let step = try JSONDecoder().decode(Step.self, from: try await sendPiece("/api/files?upload=\(id)&name=\(named)&size=\(size)&at=\(at)", data))
            (id, at) = (step.upload, step.at)
            moved(at)
            if let file = step.file { return file }
        }
    }

    /// Tries again when the network fails, which it does more often for a phone on the move.
    private func sendPiece(_ path: String, _ data: Data) async throws -> Data {
        for wait in [1, 3] {
            do { return try await http("POST", path, body: data, type: "application/octet-stream") } catch let error as URLError where error.code != .cancelled {
                try await Task.sleep(for: .seconds(wait))
            }
        }
        return try await http("POST", path, body: data, type: "application/octet-stream")
    }

    /// Downloads one of the files to where Quick Look and the share sheet can take it from.
    func download(_ id: String, as name: String) async throws -> URL {
        let (got, response) = try await URLSession.shared.download(for: try request("GET", "/api/files/\(id)?download=1"))
        try check(response, Data())
        let file = try temporaryPlace(name)
        try FileManager.default.moveItem(at: got, to: file)
        return file
    }

    // MARK: WebSocket

    private struct Frame<Payload: Encodable>: Encodable {
        let id: String
        let type: String
        let payload: Payload
    }

    private struct Head: Decodable {
        var id: String?
        var type: String?
        var topic: String?
        var ok: Bool?
        var error: String?
    }

    private struct Body<Reply: Decodable>: Decodable { let payload: Reply }

    /// Calls a dashboard method and waits for its reply.
    /// With a name in `keep`, the reply can be read again with `kept`, even without a connection.
    func call<Reply: Decodable>(
        _ method: String, _ payload: some Encodable = Empty(), as: Reply.Type = Reply.self, keep: String? = nil, within seconds: Double = 20
    ) async throws -> Reply {
        try await opened()
        guard let socket else { throw ServerError(message: "Not connected") }
        lastId += 1
        let id = String(lastId)
        let text = String(decoding: try JSONEncoder().encode(Frame(id: id, type: method, payload: payload)), as: UTF8.self)
        let limit = Task { [weak self] in
            try await Task.sleep(for: .seconds(seconds))
            self?.settle(id, .failure(ServerError(message: "The server took too long to answer")))
            // The network can go away without the socket noticing.
            self?.lost(socket)
        }
        defer { limit.cancel() }
        let data = try await withCheckedThrowingContinuation { waiter in
            waiting[id] = waiter
            socket.send(.string(text)) { error in
                guard let error else { return }
                Task { @MainActor in self.settle(id, .failure(error)) }
            }
        }
        let reply = try JSONDecoder().decode(Body<Reply>.self, from: data).payload
        if let keep { offline.keep(data, keep) }
        return reply
    }

    /// The reply last kept under `name`.
    func kept<Reply: Decodable>(_ name: String, as: Reply.Type = Reply.self) -> Reply? {
        offline.data(name).flatMap { try? JSONDecoder().decode(Body<Reply>.self, from: $0).payload }
    }

    /// A picture, from the phone when it was loaded before.
    func picture(_ id: String) async throws -> Data {
        if let data = offline.data(id) { return data }
        let data = try await http("GET", "/api/images/\(id)")
        offline.keep(data, id)
        return data
    }

    /// Calls a method whose reply only says that it worked.
    func run(_ method: String, _ payload: some Encodable = Empty()) async throws {
        _ = try await call(method, payload, as: Ignored.self)
    }

    private func settle(_ id: String, _ result: Result<Data, Error>) {
        waiting.removeValue(forKey: id)?.resume(with: result)
    }

    private func opened() async throws {
        if isConnected { return }
        connect()
        try await withCheckedThrowingContinuation { opening.append($0) }
    }

    struct Updates: Decodable { let canInstall: Bool }
    private struct Install: Encodable { let version: String }

    /// Whether the server can update itself, which it says to apps of any version.
    func canUpdate() async throws -> Bool { try JSONDecoder().decode(Body<Updates>.self, from: try await askOnce("updates.get", Empty())).payload.canInstall }

    /// Has the server install the version of this app, and waits until it is back with it.
    func update() async throws {
        let version = Bundle.main.object(forInfoDictionaryKey: "BlobVersion") as? String ?? ""
        _ = try await askOnce("updates.install", Install(version: version))
        for _ in 0..<40 where phase == .outdated {
            try await Task.sleep(for: .seconds(3))
            await check()
        }
        if phase == .outdated { throw ServerError(message: "\(host) did not come back with the new version") }
    }

    /// Asks on a connection of its own, because an outdated app keeps none.
    private func askOnce(_ method: String, _ payload: some Encodable) async throws -> Data {
        guard let link = webSocket("/ws") else { throw ServerError(message: "Not connected") }
        defer { link.cancel(with: .normalClosure, reason: nil) }
        link.resume()
        try await link.send(.string(String(decoding: try JSONEncoder().encode(Frame(id: "1", type: method, payload: payload)), as: UTF8.self)))
        while true {
            guard case .string(let text) = try await link.receive(), let head = try? JSONDecoder().decode(Head.self, from: Data(text.utf8)), head.id == "1" else { continue }
            guard head.ok == true else { throw ServerError(message: head.error ?? "Something went wrong") }
            return Data(text.utf8)
        }
    }

    /// A signed-in WebSocket to `path`, which the caller starts.
    func webSocket(_ path: String) -> URLSessionWebSocketTask? {
        guard let token, let url = URL(string: address.replacing(/^http/, with: "ws") + path) else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpShouldHandleCookies = false
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        let next = URLSession.shared.webSocketTask(with: request)
        next.maximumMessageSize = 64 << 20
        return next
    }

    /// Goes up whenever one of these topics may have changed, so pages know to fetch again.
    func revision(_ topics: String...) -> Int { revision(topics) }
    func revision(_ topics: [String]) -> Int { topics.reduce(connections) { $0 + changes[$1, default: 0] } }

    private func connect() {
        guard socket == nil, isActive, phase == .signedIn, let next = webSocket("/ws?changes=1&app=iphone") else { return failOpening() }
        next.delegate = Opened { [weak self] in Task { @MainActor in self?.didOpen(next) } }
        socket = next
        next.resume()
        Task { await listen(next) }
    }

    private func didOpen(_ current: URLSessionWebSocketTask) {
        guard socket === current else { return }
        isConnected = true
        isOffline = false
        attempts = 0
        activeSentAt = .distantPast
        opening.forEach { $0.resume() }
        opening = []
        connections += 1
        // Someone who has the app open is there, also while they only read or wait.
        Task {
            while socket === current {
                stillHere()
                try? await Task.sleep(for: .seconds(16))
            }
        }
    }

    private func listen(_ current: URLSessionWebSocketTask) async {
        while socket === current {
            guard let message = try? await current.receive() else { return lost(current) }
            guard case .string(let text) = message else { continue }
            let data = Data(text.utf8)
            guard let head = try? JSONDecoder().decode(Head.self, from: data) else { continue }
            if head.type == "changed" {
                changes[head.topic ?? "", default: 0] += 1
            } else if let id = head.id {
                settle(id, head.ok == true ? .success(data) : .failure(ServerError(message: head.error ?? "Something went wrong")))
            }
        }
    }

    private func failOpening() {
        guard socket == nil else { return }
        opening.forEach { $0.resume(throwing: ServerError(message: "Not connected")) }
        opening = []
    }

    private func close() {
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        isConnected = false
        let failed = waiting
        waiting = [:]
        failed.values.forEach { $0.resume(throwing: ServerError(message: "The connection was lost")) }
        failOpening()
    }

    private func drop() {
        retry?.cancel()
        retry = nil
        close()
    }

    private func lost(_ current: URLSessionWebSocketTask) {
        guard socket === current else { return }
        close()
        isOffline = true
        guard isActive, phase == .signedIn else { return }
        let delay = min(pow(2, Double(attempts)), 30)
        attempts = min(attempts + 1, 5)
        retry?.cancel()
        retry = Task {
            try? await Task.sleep(for: .seconds(delay))
            // Also finds out when the session has ended.
            if !Task.isCancelled { await check() }
        }
    }

    // MARK: Presence

    /// The server holds back push to other devices while someone is here, and sends it once they leave.
    func setActive(_ active: Bool) async {
        guard active != isActive else { return }
        isActive = active
        if active {
            attempts = 0
            if phase == .signedIn || phase == .outdated { await check() }
        } else {
            if let socket { try? await socket.send(.string(#"{"type":"presence","state":"idle"}"#)) }
            // iOS cuts the connection in the background anyway.
            if !isActive { drop() }
        }
    }

    private func stillHere() {
        guard isConnected, isActive, Date().timeIntervalSince(activeSentAt) > 15 else { return }
        activeSentAt = Date()
        socket?.send(.string(#"{"type":"presence","state":"active"}"#)) { _ in }
    }
}
