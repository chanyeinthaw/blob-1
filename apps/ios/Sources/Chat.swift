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
                    searchButton
                    ToolbarItem(placement: .principal) { ChatFace(chat: main) }
                }
                .navigationDestination(for: Navigator.Page.self) { page in
                    // Another page in the same place starts anew.
                    switch page {
                    case .thread(let id): ThreadPage(id: id).id(id).toolbar { searchButton }
                    case .found(let id): FoundPage(id: id)
                    case .inbox(let id): InboxDetail(id: id).id(id)
                    case .search: SearchList()
                    }
                }
                .task(id: main.isLoaded ? server.revision("chat") : -1) { if server.isConnected { await main.keepThreads(server) } }
        }
    }

    private var searchButton: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button { navigator.chat.append(.search) } label: { Label { Text("Search") } icon: { Icon(name: "search", style: .line, side: 25) } }.tint(Color.primary)
        }
    }
}

/// A thread, which looks like the main chat with its own title.
struct ThreadPage: View {
    @State private var chat: Conversation

    init(id: Int) { _chat = State(initialValue: Conversation(thread: id)) }

    var body: some View {
        ConversationView(chat: chat)
            .navigationTitle(chat.title ?? "Thread")
            .toolbar { ToolbarItem(placement: .principal) { ChatFace(chat: chat) } }
    }
}

struct ConversationView: View {
    let chat: Conversation
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @Environment(\.scenePhase) private var scene
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var isAway = false
    @State private var isShown = false

    /// What waits for the owner shows only here.
    private var isMain: Bool { chat.thread == nil }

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
                if let said = chat.onItsWay {
                    VStack(alignment: .trailing, spacing: 8) {
                        ForEach(chat.sendingFiles) { SendingFile(item: $0) }
                        if !said.isEmpty { Bubble(text: said) }
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing).opacity(0.6)
                }
                TimelineView(.periodic(from: .now, by: 1)) { now in
                    if chat.typingUntil > now.date {
                        Text(thinkingWord(now.date)).foregroundStyle(.secondary)
                            .padding(.horizontal, 15).padding(.vertical, 10)
                            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 21))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .background(Color.page)
        .defaultScrollAnchor(.bottom)
        .scrollPosition($position)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.visibleRect.maxY > 300 } action: { _, away in isAway = away }
        .overlay { if !chat.isLoaded { Waiting(problem: chat.loadProblem, look: .chat) } else if chat.messages.isEmpty, chat.starter == nil, chat.sending == nil { ContentUnavailableView("Say Hello to Blob-1", systemImage: "bubble") } }
        .overlay(alignment: .bottomTrailing) {
            if isAway {
                Button("Newest message", systemImage: "arrow.down") { withAnimation { position.scrollTo(edge: .bottom) } }
                    .labelStyle(.iconOnly).font(.subheadline.weight(.semibold)).buttonStyle(.plain).frame(width: 36, height: 36).contentShape(.circle).glassEffect(.regular.interactive(), in: .circle)
                    .padding(.trailing, 16).padding(.bottom, 10)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { ModelPill(title: isMain ? nil : chat.title ?? "Thread").padding(.horizontal, 76).padding(.top, -5).frame(maxWidth: .infinity) }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                OwnerPills()
                if isMain, !navigator.isTyping { WaitingCards(running: chat.tasks + chat.jobs) }
                VStack(spacing: 0) {
                    Composer(chat: chat, prompt: isMain ? "Message Blob-1" : "Reply") { position.scrollTo(edge: .bottom) }
                    TabSpace()
                }
                .veiled()
            }
            .animation(.snappy(duration: 0.25), value: navigator.isTyping)
        }
        .navigationBarTitleDisplayMode(.inline)
        // The keyboard comes and the tabs go, and whoever was at the end stays there.
        .onChange(of: navigator.isTyping) {
            guard !isAway else { return }
            Task {
                try? await Task.sleep(for: .milliseconds(60))
                withAnimation(.snappy(duration: 0.25)) { position.scrollTo(edge: .bottom) }
                try? await Task.sleep(for: .milliseconds(350))
                if !isAway { withAnimation(.snappy(duration: 0.15)) { position.scrollTo(edge: .bottom) } }
            }
        }
        .task(id: server.revision("chat")) {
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
            if !message.images.isEmpty { Pictures(ids: message.images) }
            ForEach(message.files ?? []) { FileCard(file: $0) }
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
            if message.replyCount > 0, chat.thread == nil {
                Button { navigator.openThread(message.id) } label: {
                    HStack(spacing: 6) {
                        Text("\(message.replyCount) repl\(message.replyCount == 1 ? "y" : "ies")").fontWeight(.semibold)
                        if let last = message.lastReplyAt { Text(Date(timeIntervalSince1970: last), format: .relative(presentation: .named)).foregroundStyle(Color.secondary) }
                        if message.unreadCount > 0 { Circle().fill(.brand).frame(width: 8, height: 8) }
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
        case "quota": "Limit reached"
        case "denied": "The provider refused the API key"
        default: text.replacing("Error: ", with: "", maxReplacements: 1)
        }
    }
}

/// The box for writing. It floats over what is behind it, so attach it with `safeAreaInset`: `safeAreaBar` blurs that and draws a line.
struct Composer: View {
    @Bindable var chat: Conversation
    var prompt = "Message"
    @FocusState private var isFocused: Bool
    let sent: () -> Void
    @Environment(Server.self) private var server
    /// The files that the `@words` being typed may mean.
    @State private var found: [StoredFile] = []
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
            if !found.isEmpty {
                VStack(spacing: 0) {
                    ForEach(found) { file in
                        Button { chat.mention(file) } label: {
                            HStack(spacing: 10) {
                                FileSymbol(name: file.name).frame(width: 22)
                                Text(file.name).lineLimit(1).truncationMode(.middle)
                                Spacer(minLength: 6)
                                Text(file.amount).font(.footnote).foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 8).frame(minHeight: 42)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            if !chat.attached.isEmpty {
                ScrollView(.horizontal) { HStack { ForEach(chat.attached) { item in AttachedChip(item: item) { chat.detach(item) } } } }
                    .scrollIndicators(.hidden)
            }
            HStack(alignment: .bottom, spacing: 10) {
                AttachMenu(add: chat.attach) {
                    Label("Attach", systemImage: "plus").labelStyle(.iconOnly).font(.title3).foregroundStyle(Color.primary).frame(width: side, height: side)
                }
                TextField(prompt, text: $chat.draft, prompt: Text(isFocused ? prompt : ""), axis: .vertical).lineLimit(1...8).padding(.vertical, 2).frame(minHeight: side)
                    .focused($isFocused)
                    .overlay { if !isFocused, chat.draft.isEmpty { Text(prompt).foregroundStyle(Color.secondary).allowsHitTesting(false).accessibilityHidden(true) } }
                    .onPastedPictures { chat.attach($0.map { Attached(pasted: $0.data, server) }) }
                Button("Send", systemImage: "arrow.up") {
                    sent()
                    Task { await chat.send(server) }
                }
                .labelStyle(.iconOnly).font(.headline).foregroundStyle(.white).frame(width: side, height: side)
                .background(chat.canSend ? AnyShapeStyle(.brand) : AnyShapeStyle(.quaternary), in: .circle)
                .disabled(!chat.canSend)
            }
        }
        .padding(7)
        // Behind the box: around it, the glass keeps taps from a menu that lies over it.
        .background { Color.clear.glassEffect(.regular, in: .rect(cornerRadius: 26)) }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .task(id: chat.mentioned) {
            guard let words = chat.mentioned else { return found = [] }
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled, let list = try? await server.call("files.list", JSON.object(["words": .text(words), "limit": .number(4)]), as: FileList.self), !Task.isCancelled else { return }
            found = list.files
        }
    }
}
