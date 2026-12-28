import QuickLook
import SwiftUI

/// An image stored on the server, which only answers when signed in.
struct Picture: View {
    let id: String
    @Environment(Server.self) private var server
    @State private var image: UIImage?

    private static let cache = NSCache<NSString, UIImage>()

    var body: some View {
        ZStack {
            Color(.secondarySystemBackground)
            if let image { Image(uiImage: image).resizable().scaledToFill() }
        }
        .task(id: id) { image = await Self.load(id, server) }
    }

    static func load(_ id: String, _ server: Server) async -> UIImage? {
        if let kept = cache.object(forKey: id as NSString) { return kept }
        guard let data = try? await server.picture(id), let image = UIImage(data: data) else { return nil }
        cache.setObject(image, forKey: id as NSString)
        return image
    }
}

struct Pictures: View {
    let ids: [String]
    @Environment(Server.self) private var server
    @State private var opened: URL?

    var body: some View {
        ScrollView(.horizontal) {
            HStack {
                ForEach(ids, id: \.self) { id in
                    Button {
                        Task { opened = await saved(id) }
                    } label: {
                        Picture(id: id).frame(width: ids.count == 1 ? 240 : 150, height: ids.count == 1 ? 180 : 150).clipShape(.rect(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .scrollIndicators(.hidden)
        .fixedSize(horizontal: ids.count == 1, vertical: true)
        .quickLookPreview($opened)
    }

    private func saved(_ id: String) async -> URL? {
        guard let data = try? await server.picture(id) else { return nil }
        return save(data, as: id)
    }
}

/// Puts a download where Quick Look can show it.
func save(_ data: Data, as name: String) -> URL? {
    guard let file = try? temporaryPlace(name), (try? data.write(to: file)) != nil else { return nil }
    return file
}

/// Where a file called `name` can be put, in a folder of its own.
nonisolated func temporaryPlace(_ name: String) throws -> URL {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appending(path: name.replacing("/", with: "_"))
}
