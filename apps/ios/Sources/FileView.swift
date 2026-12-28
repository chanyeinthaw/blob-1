import QuickLook
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// The icon of a kind of file and its colours in light and dark. `file_look` in the Mac app and
/// `fileLook.ts` on the web have the same.
func fileLook(_ name: String) -> (symbol: String, ink: Color) {
    func ink(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
        })
    }
    switch (name as NSString).pathExtension.lowercased() {
    case "jpg", "jpeg", "png", "webp", "gif", "heic", "svg", "avif", "bmp", "tiff": return ("photo", ink(0x0d9488, 0x2dd4bf))
    case "pdf": return ("doc.richtext", ink(0xdc2626, 0xf87171))
    case "doc", "docx", "odt", "rtf", "pages": return ("doc.text", ink(0x2563eb, 0x60a5fa))
    case "xls", "xlsx", "csv", "tsv", "ods", "numbers": return ("tablecells", ink(0x16a34a, 0x4ade80))
    case "ppt", "pptx", "odp", "key": return ("play.rectangle", ink(0xea580c, 0xfb923c))
    case "html", "htm": return ("macwindow", ink(0xea580c, 0xfb923c))
    case "md", "markdown": return ("doc.text", ink(0x4f46e5, 0x818cf8))
    case "json", "jsonl", "yaml", "yml", "toml", "xml", "ini", "conf", "sql": return ("curlybraces", ink(0xca8a04, 0xfacc15))
    case "ts", "tsx", "js", "jsx", "mjs", "css", "scss", "sh", "py", "rb", "rs", "go", "c", "h", "cpp", "java", "kt", "swift", "blood", "diff", "patch":
        return ("chevron.left.forwardslash.chevron.right", ink(0x7c3aed, 0xa78bfa))
    case "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar": return ("archivebox", ink(0x92400e, 0xf59e0b))
    case "mp3", "m4a", "wav", "ogg", "flac", "aac": return ("waveform", ink(0xdb2777, 0xf472b6))
    case "mp4", "mov", "webm", "mkv", "avi": return ("film", ink(0x9333ea, 0xc084fc))
    case "txt", "log": return ("doc.text", .secondary)
    default: return ("doc", .secondary)
    }
}

/// The icon of a kind of file, in its colour.
struct FileSymbol: View {
    let name: String

    var body: some View {
        let look = fileLook(name)
        Image(systemName: look.symbol).foregroundStyle(look.ink)
    }
}

/// What a file shows as.
private enum ShownAs {
    case image, markdown, text, page, quickLook, none

    init(_ file: StoredFile) {
        let kind = (file.name as NSString).pathExtension.lowercased()
        let type = UTType(filenameExtension: kind)
        func conforms(_ types: [UTType]) -> Bool { types.contains { type?.conforms(to: $0) == true } }
        if isImage(file.id) { self = .image }
        else if file.size > 64 << 20 { self = .none }
        else if ["html", "htm"].contains(kind) { self = .page }
        else if ["md", "markdown"].contains(kind), file.size <= 256 << 10 { self = .markdown }
        else if file.size <= 2 << 20, Self.texts.contains(kind) { self = .text }
        else if ["doc", "docx", "xls", "xlsx", "ppt", "pptx"].contains(kind) || conforms([.pdf, .image, .audio, .movie, .rtf, .presentation, .spreadsheet]) { self = .quickLook }
        else { self = .none }
    }

    private static let texts: Set = [
        "md", "markdown", "txt", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "conf", "xml", "sql", "sh", "py", "rb", "rs", "go", "c", "h", "cpp",
        "java", "kt", "swift", "blood", "ts", "tsx", "js", "jsx", "mjs", "css", "scss", "diff", "patch", "srt", "vtt", "ics",
    ]
}

/// A file, shown as what it is.
struct FilePreview: View {
    private enum Content { case image(UIImage), markdown(String), page(Data, runsScripts: Bool), quickLook(URL) }

    let file: StoredFile
    @Environment(Server.self) private var server
    @State private var content: Content?
    @State private var problem = ""

    var body: some View {
        Group {
            switch content {
            case .image(let image): ZoomingImage(image: image)
            case .markdown(let text): ScrollView { Markdown(text).frame(maxWidth: .infinity, alignment: .leading).padding(20) }
            case .page(let data, let runsScripts): WebPage(data: data, runsScripts: runsScripts).ignoresSafeArea(edges: .bottom)
            case .quickLook(let url): QuickLookPage(url: url)
            case nil:
                if ShownAs(file) == .none || !problem.isEmpty {
                    ContentUnavailableView { Label { Text("No Preview") } icon: { FileSymbol(name: file.name) } } description: { Text(problem) }
                } else {
                    RoundedRectangle(cornerRadius: 16).fill(Color(.secondarySystemBackground)).padding(20)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: file.id) { await load() }
    }

    private func load() async {
        guard content == nil else { return }
        do {
            switch ShownAs(file) {
            case .image:
                guard let image = await Picture.load(file.id, server) else { throw ServerError(message: "The picture could not be loaded") }
                content = .image(image)
            case .markdown: content = .markdown(String(decoding: try await bytes(), as: UTF8.self))
            case .text: content = .page(numbered(String(decoding: try await bytes(), as: UTF8.self)), runsScripts: false)
            case .page: content = .page(try await bytes(), runsScripts: true)
            case .quickLook: content = .quickLook(try await server.download(file.id, as: file.name))
            case .none: break
            }
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }

    private func bytes() async throws -> Data { try await server.http("GET", "/api/files/\(file.id)?download=1") }
}

/// Plain text with numbered lines, as a page.
private func numbered(_ text: String) -> Data {
    var out = """
        <!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><style>:root{color-scheme:light dark}\
        body{margin:0;padding:12px 0;font:12px/19px ui-monospace,Menlo,monospace;-webkit-text-size-adjust:none}\
        div{position:relative;min-height:19px;padding:0 16px 0 50px;white-space:pre-wrap;overflow-wrap:anywhere;counter-increment:n}\
        div::before{content:counter(n);position:absolute;left:0;width:38px;text-align:right;color:#8e8e93}</style>
        """
    text.enumerateLines { line, _ in out += "<div>\(line.replacing("&", with: "&amp;").replacing("<", with: "&lt;"))</div>" }
    return Data(out.utf8)
}

/// A page from a file. It has no address and keeps nothing, and its links open in the browser.
private struct WebPage: UIViewRepresentable {
    let data: Data
    let runsScripts: Bool

    final class Guard: NSObject, WKNavigationDelegate, WKUIDelegate {
        func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated, let url = action.request.url, url.scheme != "about" {
                show(url)
                return .cancel
            }
            // The page itself, places in it and frames. It cannot send itself elsewhere.
            return action.targetFrame?.isMainFrame == false || action.request.url?.scheme == "about" ? .allow : .cancel
        }

        func webView(_: WKWebView, createWebViewWith _: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures _: WKWindowFeatures) -> WKWebView? {
            if action.navigationType == .linkActivated, let url = action.request.url { show(url) }
            return nil
        }

        private func show(_ url: URL) {
            if ["http", "https", "mailto"].contains(url.scheme) { UIApplication.shared.open(url) }
        }
    }

    func makeCoordinator() -> Guard { Guard() }

    func makeUIView(context: Context) -> WKWebView {
        let setup = WKWebViewConfiguration()
        setup.websiteDataStore = .nonPersistent()
        setup.defaultWebpagePreferences.allowsContentJavaScript = runsScripts
        // A page that says nothing about phones would show as wide as on a computer, and tiny.
        setup.userContentController.addUserScript(WKUserScript(source: """
            if (!document.querySelector('meta[name=viewport]')) {
              const meta = document.createElement('meta')
              meta.name = 'viewport'
              meta.content = 'width=device-width'
              document.head.append(meta)
            }
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: setup)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.scrollView.keyboardDismissMode = .interactive
        view.load(data, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: URL(string: "about:blank")!)
        return view
    }

    func updateUIView(_: WKWebView, context: Context) {}
}

/// Quick Look inside another screen, for PDFs, Office files, sound and video.
private struct QuickLookPage: UIViewControllerRepresentable {
    let url: URL

    final class Source: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in _: QLPreviewController) -> Int { 1 }
        func previewController(_: QLPreviewController, previewItemAt _: Int) -> QLPreviewItem { url as NSURL }
    }

    func makeCoordinator() -> Source { Source(url: url) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let page = QLPreviewController()
        page.dataSource = context.coordinator
        return page
    }

    func updateUIViewController(_: QLPreviewController, context: Context) {}
}

/// A picture that fits its space, and grows with a pinch or two taps.
private struct ZoomingImage: UIViewRepresentable {
    let image: UIImage

    final class Scroller: UIScrollView, UIScrollViewDelegate {
        private let picture: UIImageView
        private var fitted = CGSize.zero

        init(_ image: UIImage) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            delegate = self
            maximumZoomScale = 6
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            let twice = UITapGestureRecognizer(target: self, action: #selector(tapped))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.size != fitted else { return }
            fitted = bounds.size
            zoomScale = 1
            picture.frame = CGRect(origin: .zero, size: fitted)
            contentSize = fitted
        }

        func viewForZooming(in _: UIScrollView) -> UIView? { picture }

        @objc private func tapped(_ tap: UITapGestureRecognizer) {
            guard zoomScale == 1 else { return setZoomScale(1, animated: true) }
            let at = tap.location(in: picture)
            let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
            zoom(to: CGRect(origin: CGPoint(x: at.x - size.width / 2, y: at.y - size.height / 2), size: size), animated: true)
        }
    }

    func makeUIView(context: Context) -> Scroller { Scroller(image) }
    func updateUIView(_: Scroller, context: Context) {}
}

/// Downloads a file and offers where to put it.
@MainActor @Observable
final class Saving {
    struct Ready: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var ready: Ready?
    var problem = ""
    private(set) var isLoading = false

    func start(_ id: String, _ name: String, _ server: Server) {
        (isLoading, problem) = (true, "")
        Task {
            do { ready = Ready(url: try await server.download(id, as: name)) } catch { problem = error.localizedDescription }
            isLoading = false
        }
    }
}

struct SaveSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [url], applicationActivities: nil) }
    func updateUIViewController(_: UIActivityViewController, context: Context) {}
}
