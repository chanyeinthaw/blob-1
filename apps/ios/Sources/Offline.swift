import Foundation

/// What was last loaded from a server, kept on the phone so that pages open at once and can be read
/// without a connection. Each reply and picture is a file, in a folder for its server.
nonisolated struct Offline {
    private let folder: URL

    init(server: String) {
        let name = String(server.map { $0.isLetter || $0.isNumber || $0 == "." ? $0 : "_" })
        folder = URL.applicationSupportDirectory.appending(path: "offline").appending(path: name)
    }

    private func file(_ name: String) -> URL { folder.appending(path: name.replacing("/", with: "_")) }

    func data(_ name: String) -> Data? { try? Data(contentsOf: file(name)) }

    /// A failed write only means that the page has to load next time.
    func keep(_ data: Data, _ name: String) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func forget() { try? FileManager.default.removeItem(at: folder) }

    /// Drops what has not been loaded for a month.
    func prune() {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for file in files {
            let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            if let date, date < .now.addingTimeInterval(-30 * 86400) { try? FileManager.default.removeItem(at: file) }
        }
    }
}
