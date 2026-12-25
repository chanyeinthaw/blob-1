import PhotosUI
import SwiftUI

struct ChatPlace: View {
    let main: Conversation
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator

    var body: some View {
        @Bindable var navigator = navigator
        NavigationStack(path: $navigator.chat) {
            ConversationView(chat: main)
                .navigationTitle("Blob-1")
                .toolbar {
                    MenuButton()
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Search", systemImage: "magnifyingglass") { navigator.chat = [.search] }
                    }
                    ToolbarItem(placement: .principal) {
                        Button { navigator.go(to: .tasks) } label: {
                            VStack(spacing: 1) {
                                Text("Blob-1").font(.headline)
                                if !status.isEmpty { Text(status).font(.caption).foregroundStyle(.secondary) }
                            }
                        }
                        .buttonStyle(.plain)
                        .allowsHitTesting(main.tasks > 0)
                    }
                }
                .navigationDestination(for: Navigator.Page.self) { page in
                    switch page {
                    case .thread(let id): ThreadPage(id: id)
                    case .found(let id): FoundPage(id: id)
                    case .inbox(let id): InboxDetail(id: id)
                    case .search: SearchList()
                    }
                }
                .task(id: main.isLoaded ? server.revision : -1) { if server.isConnected { await main.keepThreads(server) } }
        }
    }

    private var status: String {
        if !server.isConnected { return server.isOffline ? "Offline" : "Connecting…" }
        return main.tasks == 0 ? "" : "\(main.tasks) task\(main.tasks == 1 ? "" : "s") running"
    }
}

struct ThreadPage: View {
    @State private var chat: Conversation

    init(id: Int) { _chat = State(initialValue: Conversation(thread: id)) }

    var body: some View {
        ConversationView(chat: chat)
            .navigationTitle(chat.starter?.threadTitle ?? "Thread")
    }
}

struct ConversationView: View {
    let chat: Conversation
    @Environment(Server.self) private var server
    @Environment(\.scenePhase) private var scene
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isAway = false
    @State private var isShown = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18) {
                if chat.hasMore {
                    ProgressView().frame(maxWidth: .infinity).task(id: chat.messages.first?.id) { await chat.loadOlder(server) }
                }
                if let starter = chat.starter {
                    MessageRow(message: starter, chat: chat)
                    Divider()
                }
                ForEach(chat.messages) { MessageRow(message: $0, chat: chat) }
                if let said = chat.sending { Bubble(text: said).opacity(0.6) }
                TimelineView(.periodic(from: .now, by: 1)) { now in
                    if chat.typingUntil > now.date {
                        Text("Thinking…").foregroundStyle(.secondary)
                            .padding(.horizontal, 15).padding(.vertical, 10)
                            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 21))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .defaultScrollAnchor(.bottom)
        .scrollPosition($position)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.visibleRect.maxY > 300 } action: { _, away in isAway = away }
        .onScrollPhaseChange { _, _ in server.stillHere() }
        .overlay { if !chat.isLoaded { Waiting(problem: chat.loadProblem) } }
        .overlay(alignment: .bottomTrailing) {
            if isAway {
                Button("Newest message", systemImage: "arrow.down") { withAnimation { position.scrollTo(edge: .bottom) } }
                    .labelStyle(.iconOnly).font(.headline).frame(width: 44, height: 44).glassEffect(.regular.interactive(), in: .circle)
                    .padding(.trailing, 16).padding(.bottom, 8)
            }
        }
        .safeAreaBar(edge: .bottom) { Composer(chat: chat) { position.scrollTo(edge: .bottom) } }
        .navigationBarTitleDisplayMode(.inline)
        .task(id: server.revision) {
            await chat.refresh(server)
            await seen()
        }
        .onAppear {
            isShown = true
            Task { await seen() }
        }
        .onDisappear { isShown = false }
        .onChange(of: scene) { Task { await seen() } }
        .alert("Something went wrong", isPresented: .init { !chat.problem.isEmpty } set: { if !$0 { chat.problem = "" } }) {
            Button("OK") {}
        } message: {
            Text(chat.problem)
        }
    }

    /// Nothing is read while the app is in the background.
    private func seen() async {
        if isShown, scene == .active { await chat.markRead(server) }
    }
}

struct Bubble: View {
    let text: String

    var body: some View {
        Text(inline(text))
            .tint(.white)
            .foregroundStyle(.white)
            .padding(.horizontal, 15).padding(.vertical, 10)
            .background(.brand, in: .rect(cornerRadius: 21))
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.leading, 48)
    }
}

struct MessageRow: View {
    let message: Message
    let chat: Conversation
    /// Whether the page has a composer to quote in.
    var canQuote = true
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator

    var body: some View {
        VStack(alignment: message.bot ? .leading : .trailing, spacing: 8) {
            if let quote = message.quote {
                Label("\(quote.who): \(quote.line)", systemImage: "arrowshape.turn.up.left").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            if let images = message.images, !images.isEmpty { Pictures(ids: images) }
            if let failure = message.failed {
                Failure(kind: failure, text: message.text, retry: isLatest ? { Task { await chat.retry(server) } } : nil)
            } else if !message.text.isEmpty {
                if message.bot {
                    Markdown(message.text, panel: Color(.systemBackground))
                        .padding(.horizontal, 15).padding(.vertical, 11)
                        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 21))
                        .padding(.trailing, 24)
                } else {
                    Bubble(text: message.text)
                }
            }
            if let form = message.ui, form.component == "SecretRequest" { SecretCard(form: form) }
            if let replies = message.replyCount, replies > 0, chat.thread == nil {
                Button { navigator.openThread(message.id) } label: {
                    HStack(spacing: 6) {
                        Text("\(replies) repl\(replies == 1 ? "y" : "ies")").fontWeight(.semibold)
                        if let last = message.lastReplyAt { Text(Date(timeIntervalSince1970: last), format: .relative(presentation: .named)).foregroundStyle(Color.secondary) }
                        if message.unreadCount ?? 0 > 0 { Circle().fill(.brand).frame(width: 8, height: 8) }
                    }
                    .font(.footnote)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: message.bot ? .leading : .trailing)
        .contentShape(.rect)
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
            if canQuote { Button("Quote", systemImage: "arrowshape.turn.up.left") { chat.quoted = message } }
            if chat.thread == nil { Button("Reply in Thread", systemImage: "bubble.left.and.text.bubble.right") { navigator.openThread(message.id) } }
            Section { Text(message.date, format: .dateTime.weekday().day().month().hour().minute()) }
        }
    }

    private var isLatest: Bool { chat.messages.last?.id == message.id }
}

/// Why a reply failed, in a few words, with the whole error a tap away.
struct Failure: View {
    let kind: String
    let text: String
    var retry: (() -> Void)?
    @State private var isOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Button { isOpen.toggle() } label: {
                    Label(reason, systemImage: "exclamationmark.triangle").lineLimit(isOpen ? nil : 1)
                }
                .foregroundStyle(.secondary)
                if let retry { Button("Retry", action: retry).buttonStyle(.glass) }
            }
            if isOpen { Text(text).foregroundStyle(.secondary).textSelection(.enabled) }
        }
        .font(.footnote)
    }

    private var reason: String {
        switch kind {
        case "overloaded": "Model provider is overloaded"
        case "unreachable": "Can't reach the model provider"
        case "rate_limit": "Rate limit reached"
        case "quota": "Out of credit"
        case "denied": "The provider refused the API key"
        default: text.replacing("Error: ", with: "", maxReplacements: 1)
        }
    }
}

/// A form for a secret the agent asked for. The value never enters the chat.
struct SecretCard: View {
    let form: SecretForm
    @Environment(Server.self) private var server
    @State private var value = ""
    @State private var isSaved = false
    @State private var problem = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(form.label.isEmpty ? form.name : form.label, systemImage: "key").font(.subheadline.weight(.semibold))
            if isSaved {
                Label("Saved", systemImage: "checkmark").foregroundStyle(.green).font(.subheadline)
            } else {
                HStack {
                    SecureField(form.name, text: $value).textContentType(.oneTimeCode)
                    Button("Save") {
                        Task {
                            do {
                                try await server.answerSecret(form.request, value: value)
                                (value, isSaved, problem) = ("", true, "")
                            } catch { problem = error.localizedDescription }
                        }
                    }
                    .buttonStyle(.glassProminent).disabled(value.isEmpty)
                }
                if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(.red) }
            }
        }
        .padding(14)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 18))
    }
}

struct Composer: View {
    @Bindable var chat: Conversation
    let sent: () -> Void
    @Environment(Server.self) private var server
    @State private var picked: [PhotosPickerItem] = []
    /// The height of one line, and of the buttons beside it.
    @ScaledMetric private var side = 34

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let quoted = chat.quoted {
                HStack {
                    Label(quoted.text, systemImage: "arrowshape.turn.up.left").lineLimit(1)
                    Spacer()
                    Button("Remove quote", systemImage: "xmark") { chat.quoted = nil }.labelStyle(.iconOnly)
                }
                .font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 6).padding(.top, 4)
            }
            if !chat.images.isEmpty || chat.uploading > 0 {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(chat.images, id: \.self) { id in
                            Picture(id: id).frame(width: 64, height: 64).clipShape(.rect(cornerRadius: 12))
                                .overlay(alignment: .topTrailing) {
                                    Button("Remove photo", systemImage: "xmark.circle.fill") { chat.images.removeAll { $0 == id } }
                                        .labelStyle(.iconOnly).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)).padding(3)
                                }
                        }
                        if chat.uploading > 0 { ProgressView().frame(width: 64, height: 64) }
                    }
                }
                .scrollIndicators(.hidden)
            }
            HStack(alignment: .bottom, spacing: 10) {
                PhotosPicker(selection: $picked, maxSelectionCount: 20, matching: .images) {
                    Label("Add photos", systemImage: "plus").labelStyle(.iconOnly).font(.title3).frame(width: side, height: side)
                }
                TextField("Message", text: $chat.draft, axis: .vertical).lineLimit(1...8).padding(.vertical, 2).frame(minHeight: side)
                Button("Send", systemImage: "arrow.up") {
                    sent()
                    server.stillHere()
                    Task { await chat.send(server) }
                }
                .labelStyle(.iconOnly).font(.headline).foregroundStyle(.white).frame(width: side, height: side)
                .background(chat.canSend ? AnyShapeStyle(.brand) : AnyShapeStyle(.quaternary), in: .circle)
                .disabled(!chat.canSend)
            }
        }
        .padding(7)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 25))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .background {
            // Messages fade out under the box instead of showing below it.
            LinearGradient(stops: [.init(color: Color(.systemBackground).opacity(0), location: 0), .init(color: Color(.systemBackground), location: 0.55)], startPoint: .top, endPoint: .bottom)
                .padding(.top, -14)
                .ignoresSafeArea()
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            Task { await chat.attach(items, server) }
        }
        .onChange(of: chat.draft) { server.stillHere() }
    }
}
