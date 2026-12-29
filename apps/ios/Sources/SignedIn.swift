import SwiftUI

/// The Slack workspaces that Blob-1 reads signed in as the owner.
struct SignedIn: Decodable {
    struct Channel: Decodable, Identifiable {
        let id: String
        let name: String
    }

    struct Account: Decodable, Identifiable {
        let id: String
        let name: String
        let me: String
        /// The owner's browser that reads it, or none for the server's.
        var browser: String?
        let status: String
        let level: String
        var directLevel: String?
        let channelLevels: [WatchLevel]
        let channels: [Channel]

        var isOut: Bool { status == "signed-out" }
        var statusText: String {
            switch status {
            case "live": browser.map { "\($0) · \(me)" } ?? "Signed in as \(me)"
            case "closed": "Slack is closed in \(browser ?? "your browser")"
            case "signed-out": browser.map { "Signed out in \($0)" } ?? "Signed out"
            default: "Reconnecting…"
            }
        }
    }

    /// One that is signed in and not added.
    struct Found: Decodable, Identifiable {
        let id: String
        let name: String
        /// Whether it is in the owner's browser, which is added on a computer.
        let own: Bool
    }

    let accounts: [Account]
    let found: [Found]
    let hasBrowser: Bool
}

/// A page that the server keeps open.
private struct KeptPage: Identifiable, Decodable {
    let page: String
    var id: String { page }
    func ask(_ title: String) -> BrowserAsk { BrowserAsk(id: page, kind: "page", title: title, host: "slack.com") }
}

/// Adds a workspace: how to connect, signing in, and which of those signed in.
struct ConnectWorkspace: View {
    let data: Loaded<SignedIn>
    let chooseApp: () -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var browser = Loaded<BrowserAsks>("browser.asks")
    @State private var page: KeptPage?
    @State private var isPicking = false
    @State private var isBusy = false
    @State private var off: Set<String> = []
    @State private var problem = ""

    private var found: [SignedIn.Found] { data.value?.found.filter { !$0.own } ?? [] }

    var body: some View {
        NavigationStack {
            Form {
                if isPicking { picking } else { ways }
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            }
            .disabled(isBusy)
            .navigationTitle(isPicking ? "Choose Workspaces" : "Add Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                if isPicking {
                    ToolbarItem(placement: .confirmationAction) { Button("Add") { add() }.disabled(isBusy || found.allSatisfy { off.contains($0.id) }) }
                } else if isBusy {
                    ToolbarItem(placement: .topBarTrailing) { ProgressView() }
                }
            }
        }
        .task(id: server.revision(browser.topics)) {
            await browser.refresh(server)
            await data.refresh(server)
        }
        .fullScreenCover(item: $page, onDismiss: { Task { await ended() } }) { opened in
            BrowserScreen(ask: opened.ask("Sign in to Slack"), isKept: true) {}
        }
    }

    @ViewBuilder private var ways: some View {
        Section {
            if data.value?.hasBrowser == false {
                Button { act { try await server.run("browser.install", JSON.object([:])) } } label: {
                    way("Sign in on the server", browser.value?.install.progress ?? "Installs a browser first, \(browser.value?.size ?? "")")
                }
                .disabled(browser.value?.install.progress != nil)
            } else {
                Button { if found.isEmpty { signIn() } else { isPicking = true } } label: { way("Sign in on the server", "Reads all the time. Cannot reply.") }
            }
            Button { chooseApp() } label: { way("Install a Slack app", "Reads channels. Replies as a bot.") }
        }
    }

    private func way(_ title: String, _ note: String) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(title).foregroundStyle(Color.primary)
                Text(note).font(.subheadline).monospacedDigit().foregroundStyle(Color.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel))
        }
    }

    private var picking: some View {
        Section {
            ForEach(found) { workspace in
                Toggle(workspace.name, isOn: .init { !off.contains(workspace.id) } set: { on in if on { off.remove(workspace.id) } else { off.insert(workspace.id) } })
            }
            Button("Sign In to Another", systemImage: "plus") { signIn() }
        }
    }

    /// The page is gone, because the owner is signed in or closed it.
    private func ended() async {
        await data.refresh(server)
        isPicking = !found.isEmpty
    }

    private func signIn() { act { page = try await server.call("bridges.signIn", JSON.object(["service": "slack"])) } }

    private func add() {
        let ids = found.map(\.id).filter { !off.contains($0) }
        act {
            try await server.run("bridges.add", JSON.object(["ids": .list(ids)]))
            await data.refresh(server)
            dismiss()
        }
    }

    private func act(_ body: @escaping () async throws -> Void) {
        isBusy = true
        problem = ""
        Task {
            defer { isBusy = false }
            do { try await body() } catch { problem = error.localizedDescription }
        }
    }
}

struct SignedInSettings: View {
    /// The setting for direct messages, among those of channels.
    private static let direct = "direct"

    let id: String
    let data: Loaded<SignedIn>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var page: KeptPage?
    @State private var problem = ""

    var body: some View {
        SettingsForm(title: data.value?.accounts.first { $0.id == id }?.name ?? "Slack", data: data) { slack in
            if let account = slack.accounts.first(where: { $0.id == id }) { sections(account) }
        }
        .fullScreenCover(item: $page, onDismiss: { Task { await data.refresh(server) } }) { opened in
            BrowserScreen(ask: opened.ask(data.value?.accounts.first { $0.id == id }?.name ?? "Slack"), isKept: true) {}
        }
        .alert("Something went wrong", isPresented: .init { !problem.isEmpty } set: { if !$0 { problem = "" } }) { Button("OK") {} } message: { Text(problem) }
    }

    @ViewBuilder private func sections(_ account: SignedIn.Account) -> some View {
        Section {
            LabeledContent("Status", value: account.statusText)
            if account.browser != nil {
                // It is the owner's own browser.
            } else if account.isOut {
                Button("Sign In") { show("bridges.signIn", ["service": "slack"]) }
            } else {
                Button("Open") { show("bridges.open", ["id": .text(id)]) }
                Button("Reload") { Task { await data.run(server, "bridges.reload", ["id": .text(id)]) } }
            }
        }
        Section("Channels") {
            Picker("Workspace", selection: .init { account.level } set: { setLevel(nil, $0) }) { WatchLevel.choices }
            level("Direct messages", Self.direct, account.directLevel, account)
            ForEach(account.channels) { channel in
                level(channel.name, channel.id, account.channelLevels.first { $0.id == channel.id }?.level, account)
            }
        }
        Section {
            ConfirmButton(label: "Remove Workspace", question: "Remove \(account.name)? What Blob-1 stored stays in Catch Up.") {
                if await data.run(server, "bridges.remove", ["id": .text(id)]) { dismiss() }
            }
        }
    }

    private func level(_ title: String, _ channel: String, _ own: String?, _ account: SignedIn.Account) -> some View {
        Picker(title, selection: .init { own ?? "" } set: { setLevel(channel, $0) }) {
            Text("Default (\(WatchLevel.label(account.level)))").tag("")
            WatchLevel.choices
        }
    }

    private func setLevel(_ channel: String?, _ level: String) {
        Task { await data.run(server, "bridges.setLevel", ["id": .text(id), "channelId": channel.map { .text($0) } ?? .null, "level": level.isEmpty ? .null : .text(level)]) }
    }

    private func show(_ call: String, _ with: [String: JSON]) {
        Task { do { page = try await server.call(call, JSON.object(with)) } catch { problem = error.localizedDescription } }
    }
}
