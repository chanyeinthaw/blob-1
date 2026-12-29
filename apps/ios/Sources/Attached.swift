import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A file of the message being written. It starts uploading when it is made; one the server has
/// already is there from the start.
@MainActor @Observable
final class Attached: Identifiable {
    let id = UUID()
    private(set) var name: String
    private(set) var size = 0
    private(set) var sent = 0
    /// The id on the server, once all of it is there.
    private(set) var stored: String?
    private(set) var picture: UIImage?
    @ObservationIgnored private var upload: Task<String, Error>?

    init(stored file: StoredFile) {
        (name, size, sent, stored) = (file.name, file.size, file.size, file.id)
    }

    init(file: URL, _ server: Server) {
        name = file.lastPathComponent
        upload = Task {
            let copy = try await copied(file)
            defer { try? FileManager.default.removeItem(at: copy.deletingLastPathComponent()) }
            let handle = try FileHandle(forReadingFrom: copy)
            defer { try? handle.close() }
            size = Int(try handle.seekToEnd())
            return try await send(server) { at, count in
                try handle.seek(toOffset: UInt64(at))
                return try handle.read(upToCount: count) ?? Data()
            }
        }
    }

    convenience init(photo: PhotosPickerItem, isSmall: Bool, _ server: Server) {
        let format = photo.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg"
        self.init(picture: "Photo", format, isSmall: isSmall, server) { try await photo.loadTransferable(type: Data.self) }
    }

    /// A picture from the clipboard.
    convenience init(pasted: Data, _ server: Server) {
        self.init(picture: "Image", "jpg", isSmall: true, server) { pasted }
    }

    /// `isSmall` makes it at most 2048 pixels a side, which is all that models look at.
    private init(picture kind: String, _ format: String, isSmall: Bool, _ server: Server, load: @escaping () async throws -> Data?) {
        name = "\(kind) \(Date.now.formatted(.iso8601.year().month().day())).\(isSmall ? "jpg" : format)"
        upload = Task {
            guard let whole = try await load(), let data = isSmall ? await shrunk(whole) : whole else {
                throw ServerError(message: "That picture could not be read")
            }
            picture = await UIImage(data: data)?.byPreparingThumbnail(ofSize: CGSize(width: 192, height: 192))
            size = data.count
            return try await send(server) { at, count in data.subdata(in: at..<min(at + count, data.count)) }
        }
    }

    /// Waits until the server has it, and answers its id there.
    func uploaded() async throws -> String {
        if let stored { return stored }
        guard let upload else { throw ServerError(message: "Could not upload \(name)") }
        return try await upload.value
    }

    func cancel() { upload?.cancel() }

    private func send(_ server: Server, piece: (Int, Int) throws -> Data) async throws -> String {
        let file = try await server.upload(name, size: size, piece: piece) { self.sent = $0 }
        stored = file.id
        return file.id
    }
}

/// A copy of a file chosen in another app, which may first have to come from iCloud.
private nonisolated func copied(_ file: URL) async throws -> URL {
    let isOpen = file.startAccessingSecurityScopedResource()
    defer { if isOpen { file.stopAccessingSecurityScopedResource() } }
    let copy = try temporaryPlace(file.lastPathComponent)
    var refused: NSError?
    var failed: Error?
    NSFileCoordinator().coordinate(readingItemAt: file, options: .withoutChanges, error: &refused) { url in
        do { try FileManager.default.copyItem(at: url, to: copy) } catch { failed = error }
    }
    if let problem = refused ?? failed { throw problem }
    return copy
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

/// A picture on the clipboard, in whatever format it was copied.
nonisolated struct PastedPicture: Transferable {
    let data: Data
    static var transferRepresentation: some TransferRepresentation { DataRepresentation(importedContentType: .image) { PastedPicture(data: $0) } }
}

extension View {
    /// Takes pictures pasted into a text field, which iOS 26 has no way to do.
    @ViewBuilder func onPastedPictures(_ take: @escaping ([PastedPicture]) -> Void) -> some View {
        if #available(iOS 27, *) { pasteDestination(for: PastedPicture.self, action: take) } else { self }
    }
}

/// A button that attaches photos or files.
struct AttachMenu<Name: View>: View {
    var isSmall = true
    let add: ([Attached]) -> Void
    @ViewBuilder let label: Name
    @Environment(Server.self) private var server
    @State private var picksPhotos = false
    @State private var picksFiles = false
    @State private var photos: [PhotosPickerItem] = []

    var body: some View {
        Menu {
            Button("Photos", systemImage: "photo.on.rectangle") { picksPhotos = true }
            Button("Files", systemImage: "folder") { picksFiles = true }
        } label: { label }
            .photosPicker(isPresented: $picksPhotos, selection: $photos, maxSelectionCount: 20, matching: .images, preferredItemEncoding: .compatible)
            .fileImporter(isPresented: $picksFiles, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
                if let files = try? result.get() { add(files.map { Attached(file: $0, server) }) }
            }
            .onChange(of: photos) { _, picked in
                guard !picked.isEmpty else { return }
                photos = []
                add(picked.map { Attached(photo: $0, isSmall: isSmall, server) })
            }
    }
}

/// An attached file in the composer: photos as pictures, the rest with their names.
struct AttachedChip: View {
    let item: Attached
    let remove: () -> Void

    var body: some View {
        content
            .overlay(alignment: .bottom) {
                if item.stored == nil { ProgressView(value: Double(item.sent), total: Double(max(item.size, 1))).padding(.horizontal, 8).padding(.bottom, 5) }
            }
            .clipShape(.rect(cornerRadius: 12))
            .overlay(alignment: .topTrailing) {
                Button("Remove \(item.name)", systemImage: "xmark.circle.fill", action: remove)
                    .labelStyle(.iconOnly).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)).padding(3)
            }
    }

    @ViewBuilder private var content: some View {
        if let picture = item.picture {
            Image(uiImage: picture).resizable().scaledToFill().frame(width: 64, height: 64)
        } else if let id = item.stored, isImage(id) {
            Picture(id: id).frame(width: 64, height: 64)
        } else {
            HStack(spacing: 8) {
                FileSymbol(name: item.name)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name).font(.footnote.weight(.medium)).lineLimit(1).truncationMode(.middle)
                    Text(item.size.formatted(.byteCount(style: .file))).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.leading, 12).padding(.trailing, 26)
            .frame(maxWidth: 210, minHeight: 64, alignment: .leading)
            .background(Color(.secondarySystemFill))
        }
    }
}

/// A file of a message that is on its way.
struct SendingFile: View {
    let item: Attached

    var body: some View {
        HStack(spacing: 10) {
            FileSymbol(name: item.name).frame(width: 22)
            Text(item.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            if item.stored == nil { Text(Double(item.sent) / Double(max(item.size, 1)), format: .percent.precision(.fractionLength(0))).font(.caption).monospacedDigit().foregroundStyle(.secondary) }
        }
        .padding(.horizontal, 13).padding(.vertical, 12)
        .frame(maxWidth: 290)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
    }
}

/// A file in a message. A tap shows it, and the arrow downloads it.
struct FileCard: View {
    let file: Attachment
    @Environment(Server.self) private var server
    @State private var opened: Navigator.OpenFile?
    @State private var saving = Saving()

    private var isDeleted: Bool { file.deleted == true }
    private var isKnown: Bool { file.known == true }

    var body: some View {
        HStack(spacing: 0) {
            Button { opened = .init(id: file.id) } label: {
                HStack(spacing: 10) {
                    FileSymbol(name: file.name).frame(width: 22).saturation(isDeleted ? 0 : 1)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(file.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle).foregroundStyle(isDeleted ? .secondary : .primary)
                        Text(isDeleted ? isKnown ? "File removed" : "Deleted" : saving.problem.isEmpty ? file.size.formatted(.byteCount(style: .file)) : saving.problem).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                }
                .padding(.leading, 13).padding(.vertical, 10)
                .contentShape(.rect)
            }
            if !isDeleted {
                Button { saving.start(file.id, file.name, server) } label: {
                    Group { if saving.isLoading { ProgressView() } else { Image(systemName: "arrow.down.circle").foregroundStyle(.secondary) } }
                        .frame(width: 46).frame(maxHeight: .infinity).contentShape(.rect)
                }
                .accessibilityLabel("Download \(file.name)").disabled(saving.isLoading)
            }
        }
        .buttonStyle(.plain)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: 290)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))
        .disabled(isDeleted && !isKnown)
        .fullScreenCover(item: $opened) { FileScreen(id: $0.id) }
        .sheet(item: Bindable(saving).ready) { SaveSheet(url: $0.url).presentationDetents([.medium, .large]) }
    }
}

/// Whether a file's id says that it is a picture the app can show.
func isImage(_ id: String) -> Bool { !id.hasSuffix(".bin") }
