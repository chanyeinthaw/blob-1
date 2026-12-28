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
    @State private var opened: Navigator.OpenFile?

    var body: some View {
        ScrollView(.horizontal) {
            HStack {
                ForEach(ids, id: \.self) { id in
                    Button {
                        opened = .init(id: id)
                    } label: {
                        Picture(id: id).frame(width: ids.count == 1 ? 240 : 150, height: ids.count == 1 ? 180 : 150).clipShape(.rect(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .scrollIndicators(.hidden)
        .fixedSize(horizontal: ids.count == 1, vertical: true)
        .fullScreenCover(item: $opened) { FileScreen(id: $0.id) }
    }
}

/// Where a file called `name` can be put, in a folder of its own.
nonisolated func temporaryPlace(_ name: String) throws -> URL {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appending(path: name.replacing("/", with: "_"))
}
