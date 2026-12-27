import SwiftUI

// MARK: Discord

struct Discord: Decodable {
    struct Person: Decodable, Identifiable {
        let id: String
        let name: String
        let username: String
        let bot: Bool
    }

    struct Guild: Decodable, Identifiable {
        let id: String
        let name: String
    }

    struct Channel: Decodable, Identifiable {
        let id: String
        let name: String
        let guildId: String
    }

    var ownerUserId: String?
    var copyTo: String?
    let allowedUserIds: [String]
    let connection: String
    var botName: String?
    var error: String?
    let hasToken: Bool
    let answer: String
    let reply: String
    let serverLevels: [WatchLevel]
    let channelLevels: [WatchLevel]
    /// Servers where the bot does not answer.
    let silentServers: [String]
    var inviteUrl: String?
    let guilds: [Guild]
    let channels: [Channel]
    let people: [Person]

    var status: String {
        switch connection {
        case "online": "Connected"
        case "connecting": "Connecting…"
        case "error": error ?? "Connection error"
        default: "Offline"
        }
    }

    /// A server that is not listed is stored only.
    func level(server id: String) -> String { serverLevels.first { $0.id == id }?.level ?? "store" }
    /// "" follows the server.
    func level(channel id: String) -> String { channelLevels.first { $0.id == id }?.level ?? "" }

    /// How many channels a server has, and how many differ from it.
    func count(_ server: String) -> String {
        let all = channels.filter { $0.guildId == server }
        let own = all.count { !level(channel: $0.id).isEmpty }
        return "\(all.count) channel\(all.count == 1 ? "" : "s")" + (own == 0 ? "" : " · \(own) different")
    }

    func name(_ id: String) -> String { people.first { $0.id == id }?.name ?? id }
}

struct DiscordSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Discord>("discord.status")
    @State private var token = ""

    var body: some View {
        SettingsForm(title: "Discord", data: data) { discord in
            Section("Bot") {
                LabeledContent(discord.hasToken ? discord.botName ?? "Bot" : "No bot yet", value: discord.hasToken ? discord.status : "")
                HStack {
                    PlainField(discord.hasToken ? "Replace token" : "Bot token", text: $token, isSecret: true)
                    if !token.trimmed.isEmpty {
                        Button("Save") { Task { if await data.run(server, "discord.setToken", ["token": .text(token.trimmed)]) { token = "" } } }
                    }
                }
                if discord.hasToken {
                    NavigationLink { PersonList(title: "You", people: discord.people.filter { !$0.bot }) { id in await data.run(server, "discord.setOwner", ["userId": .text(id)]) } } label: {
                        LabeledContent("You", value: discord.ownerUserId.map(discord.name) ?? "Not set")
                    }
                    Picker("Copy notifications to", selection: .init { discord.copyTo ?? "" } set: { place in Task { await data.run(server, "discord.setCopyTo", ["copyTo": place.isEmpty ? nil : .text(place)]) } }) {
                        Text("Off").tag("")
                        if discord.ownerUserId != nil { Text("Direct message to you").tag("dm") }
                        if let place = discord.copyTo, place != "dm", !discord.channels.contains(where: { $0.id == place }) { Text("Unavailable channel · \(place)").tag(place) }
                        ForEach(discord.guilds) { guild in
                            Section(guild.name) {
                                ForEach(discord.channels.filter { $0.guildId == guild.id }.sorted { $0.name < $1.name }) { Text("#\($0.name)").tag($0.id) }
                            }
                        }
                    }
                    .pickerStyle(.navigationLink)
                    ConfirmButton(label: "Remove Bot", question: "Remove the bot? Your settings stay for the next one.") { await data.run(server, "discord.setToken", ["token": nil]) }
                }
            }
            if discord.hasToken {
                Section("Allowed people") {
                    ForEach(discord.allowedUserIds, id: \.self) { id in
                        Text(discord.name(id)).swipeActions { Button("Remove", role: .destructive) { allow(discord.allowedUserIds.filter { $0 != id }) } }
                    }
                    NavigationLink("Add Person") {
                        PersonList(title: "Add Person", people: discord.people.filter { !discord.allowedUserIds.contains($0.id) }) { id in
                            await data.run(server, "discord.setAllowlist", ["userIds": .list(discord.allowedUserIds + [id])])
                        }
                    }
                }
                if discord.connection == "online" {
                    Section("Servers") {
                        ForEach(discord.guilds) { guild in
                            NavigationLink { ServerLevels(guild: guild, data: data) } label: {
                                LabeledContent {
                                    Text(WatchLevel.label(discord.level(server: guild.id)))
                                } label: {
                                    Text(guild.name)
                                    Text(discord.count(guild.id))
                                }
                            }
                        }
                        if let invite = discord.inviteUrl.flatMap(URL.init) { Link(destination: invite) { Label("Add to Server", systemImage: "plus") } }
                    }
                }
                ReplyChoices(answer: discord.answer, reply: discord.reply) { patch in await data.run(server, "discord.set", patch) }
                Section { Button("Refresh Servers and People", systemImage: "arrow.clockwise") { Task { await data.run(server, "discord.status", ["refresh": true]) } } }
            }
        }
    }

    private func allow(_ ids: [String]) { Task { await data.run(server, "discord.setAllowlist", ["userIds": .list(ids)]) } }
}

/// How one server is watched, and the channels that differ from it.
private struct ServerLevels: View {
    let guild: Discord.Guild
    let data: Loaded<Discord>
    @Environment(Server.self) private var server

    var body: some View {
        SettingsForm(title: guild.name, data: data) { discord in
            let level = discord.level(server: guild.id)
            Section {
                Picker("Server", selection: .init { level } set: { set(["serverId": .text(guild.id), "channelId": nil, "level": .text($0)]) }) { WatchLevel.choices }
                Toggle("Bot replies", isOn: .init { !discord.silentServers.contains(guild.id) } set: { on in
                    Task { await data.run(server, "discord.setReplies", ["serverId": .text(guild.id), "replies": .flag(on)]) }
                })
            }
            Section("Channels") {
                ForEach(discord.channels.filter { $0.guildId == guild.id }.sorted { $0.name < $1.name }) { channel in
                    Picker("#\(channel.name)", selection: .init { discord.level(channel: channel.id) } set: {
                        set(["serverId": nil, "channelId": .text(channel.id), "level": $0.isEmpty ? nil : .text($0)])
                    }) {
                        Text("Default (\(WatchLevel.label(level)))").tag("")
                        WatchLevel.choices
                    }
                }
            }
        }
    }

    private func set(_ level: JSON) { Task { await data.run(server, "discord.setLevel", level) } }
}

struct PersonList: View {
    let title: String
    let people: [Discord.Person]
    let choose: (String) async -> Bool
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        List {
            // Someone who shares no server with the bot can still be named by id.
            if query.trimmed.count > 15, query.trimmed.allSatisfy(\.isNumber) { row(query.trimmed, query.trimmed, "User ID") }
            ForEach(people.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.username.localizedCaseInsensitiveContains(query) }) {
                row($0.id, $0.bot ? "\($0.name) · Bot" : $0.name, "@\($0.username)")
            }
        }
        .searchable(text: $query, prompt: "Name or user ID")
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ id: String, _ name: String, _ note: String) -> some View {
        Button { Task { if await choose(id) { dismiss() } } } label: {
            VStack(alignment: .leading) {
                Text(name).foregroundStyle(Color.primary)
                Text(note).font(.footnote).foregroundStyle(Color.secondary)
            }
        }
    }
}

// MARK: Webhooks

struct WebhookList: Decodable {
    struct Hook: Decodable, Identifiable {
        let id: String
        let name: String
        let enabled: Bool
        var expires: Double?
        var remaining: Int?
        let url: String
    }

    let webhooks: [Hook]
}

struct WebhookSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<WebhookList>("webhooks.list")
    @State private var isAdding = false
    @State private var name = ""

    var body: some View {
        SettingsForm(title: "Webhooks", data: data) { list in
            if list.webhooks.isEmpty { EmptySection(title: "No Webhooks Yet", icon: "paperplane") { Button("Add Webhook") { (name, isAdding) = ("", true) } } }
            ForEach(list.webhooks) { hook in
                Section(hook.name) {
                    Toggle("On", isOn: .init { hook.enabled } set: { on in Task { await data.run(server, "webhooks.setEnabled", ["id": .text(hook.id), "enabled": .flag(on)]) } })
                    CopyRow(text: hook.url)
                    if let expires = hook.expires { LabeledContent("Expires", value: Date(timeIntervalSince1970: expires).formatted(date: .abbreviated, time: .shortened)) }
                    if let remaining = hook.remaining { LabeledContent("Uses left", value: "\(remaining)") }
                    ConfirmButton(label: "Remove", question: "Remove \(hook.name)? Its address stops working.") { await data.run(server, "webhooks.remove", ["id": .text(hook.id)]) }
                }
            }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Add", systemImage: "plus") { (name, isAdding) = ("", true) } } }
        .sheet(isPresented: $isAdding) {
            AddSheet(title: "Add Webhook", button: "Create", canAdd: !name.trimmed.isEmpty) {
                try await server.run("webhooks.create", JSON.object(["name": .text(name.trimmed)]))
                await data.refresh(server)
            } content: { TextField("Name", text: $name) }
        }
    }
}

/// An address to copy or share.
struct CopyRow: View {
    let text: String
    @State private var isCopied = false

    var body: some View {
        HStack {
            Text(text).font(.footnote.monospaced()).lineLimit(1).truncationMode(.middle)
            Spacer()
            Button("Copy", systemImage: isCopied ? "checkmark" : "doc.on.doc") {
                UIPasteboard.general.string = text
                isCopied = true
            }
            .labelStyle(.iconOnly).buttonStyle(.borderless)
            if let url = URL(string: text) { ShareLink(item: url).labelStyle(.iconOnly).buttonStyle(.borderless) }
        }
    }
}

// MARK: Sharing

struct SharedList: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let name: String
        let url: String
        let size: Int
        let updatedAt: Double
    }

    let items: [Item]
}

struct SharingSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<SharedList>("share.list")

    var body: some View {
        SettingsForm(title: "Sharing", data: data) { list in
            if list.items.isEmpty { EmptySection(title: "Nothing Is Shared", icon: "link") }
            ForEach(list.items) { item in
                Section(item.name) {
                    CopyRow(text: item.url)
                    LabeledContent(Date(timeIntervalSince1970: item.updatedAt).formatted(date: .abbreviated, time: .shortened), value: item.size.formatted(.byteCount(style: .file)))
                    ConfirmButton(label: "Stop Sharing", question: "Stop sharing \(item.name)? Its link stops working.") { await data.run(server, "share.remove", ["id": .text(item.id)]) }
                }
            }
        }
    }
}

// MARK: MCP

struct McpList: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let transport: String
        var command: String?
        var args: [String]?
        var url: String?
        let enabled: Bool
        let auth: String
        let status: String
        var error: String?
        var toolCount: Int?
        var inCodeMode: Bool?

        var target: String { url ?? ([command ?? ""] + (args ?? [])).joined(separator: " ") }
        var needsLogin: Bool { enabled && transport == "http" && (status == "needs-login" || (auth == "oauth" && status != "connected")) }

        var state: String {
            if !enabled || status == "disconnected" { return "Disabled" }
            switch status {
            case "connected": return toolCount.map { "\($0) tool\($0 == 1 ? "" : "s")" } ?? "Connected"
            case "connecting": return "Connecting…"
            case "idle": return "Standby"
            case "needs-login": return "Needs sign-in"
            default: return "Error"
            }
        }
    }

    let servers: [Item]
}

struct McpSettings: View {
    @Environment(Server.self) private var server
    @Environment(\.openURL) private var openURL
    @State private var data = Loaded<McpList>("mcp.list")
    @State private var isAdding = false

    var body: some View {
        SettingsForm(title: "MCP", data: data) { list in
            if list.servers.isEmpty { EmptySection(title: "No MCP Servers Yet", icon: "powerplug") { Button("Add Server") { isAdding = true } } }
            ForEach(list.servers) { item in
                Section(item.id) {
                    Toggle(isOn: .init { item.enabled } set: { change("mcp.setEnabled", item, ["enabled": .flag($0)]) }) {
                        Text(item.state)
                        Text(item.target).font(.footnote.monospaced()).lineLimit(2)
                    }
                    if let error = item.error, !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
                    if let inCodeMode = item.inCodeMode { Toggle("Code mode", isOn: .init { inCodeMode } set: { change("mcp.setCodeMode", item, ["enabled": .flag($0)]) }) }
                    // Signing in happens in the browser, which must be signed in to the web app.
                    if item.needsLogin, let url = login(item.id) { Button("Sign In", systemImage: "person.badge.key") { openURL(url) } }
                    if item.auth == "oauth", item.status == "connected" { Button("Sign Out") { change("mcp.logout", item) } }
                    if item.enabled { Button("Reconnect") { change("mcp.reconnect", item) } }
                    ConfirmButton(label: "Remove", question: "Remove \(item.id)?") { await data.run(server, "mcp.remove", ["id": .text(item.id)]) }
                }
            }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Add", systemImage: "plus") { isAdding = true } } }
        .sheet(isPresented: $isAdding) { NewMcpServer { await data.refresh(server) } }
    }

    private func login(_ id: String) -> URL? {
        URL(string: server.address + "/api/mcp/login")?.appending(queryItems: [.init(name: "server", value: id)])
    }

    private func change(_ method: String, _ item: McpList.Item, _ more: [String: JSON] = [:]) {
        Task { await data.run(server, method, .object(more.merging(["id": .text(item.id)]) { a, _ in a })) }
    }
}

private struct NewMcpServer: View {
    let added: () async -> Void
    @Environment(Server.self) private var server
    @State private var id = ""
    @State private var isLocal = false
    @State private var url = ""
    @State private var headers = ""
    @State private var command = ""
    @State private var args = ""
    @State private var env = ""

    var body: some View {
        AddSheet(title: "Add MCP Server", canAdd: !id.trimmed.isEmpty && !(isLocal ? command : url).trimmed.isEmpty) {
            var payload: [String: JSON] = ["id": .text(id.trimmed), "enabled": true, "transport": isLocal ? "stdio" : "http"]
            if isLocal {
                payload["command"] = .text(command.trimmed)
                let words = args.split(whereSeparator: \.isWhitespace).map(String.init)
                if !words.isEmpty { payload["args"] = .list(words) }
                if let pairs = try pairs(env, "=", "Env vars must be one \"KEY=VALUE\" per line.") { payload["env"] = pairs }
            } else {
                payload["url"] = .text(url.trimmed)
                if let pairs = try pairs(headers, ":", "Headers must be one \"Name: Value\" per line.") { payload["headers"] = pairs }
            }
            try await server.run("mcp.add", JSON.object(payload))
            await added()
        } content: {
            Section {
                PlainField("ID", text: $id)
                Picker("Transport", selection: $isLocal) {
                    Text("HTTP").tag(false)
                    Text("Command").tag(true)
                }
                .pickerStyle(.segmented)
            }
            if isLocal {
                PlainField("Command", text: $command)
                PlainField("Args", text: $args)
                Section("Env") { lines($env) }
            } else {
                PlainField("URL", text: $url).keyboardType(.URL)
                Section("Headers") { lines($headers) }
            }
        }
    }

    private func lines(_ text: Binding<String>) -> some View {
        TextEditor(text: text).font(.footnote.monospaced()).frame(minHeight: 70).textInputAutocapitalization(.never).autocorrectionDisabled()
    }

    private func pairs(_ text: String, _ separator: Character, _ problem: String) throws -> JSON? {
        var out: [String: JSON] = [:]
        for line in text.split(separator: "\n").map({ String($0).trimmed }) where !line.isEmpty {
            guard let at = line.firstIndex(of: separator), !String(line[..<at]).trimmed.isEmpty else { throw ServerError(message: problem) }
            out[String(line[..<at]).trimmed] = .text(String(line[line.index(after: at)...]).trimmed)
        }
        return out.isEmpty ? nil : .object(out)
    }
}

// MARK: Secrets

struct SecretList: Decodable {
    struct Item: Decodable, Identifiable {
        let name: String
        let updatedAt: Double

        var id: String { name }
    }

    var publicUrl: String?
    let secrets: [Item]
}

struct SecretLink: Decodable {
    let url: String
    let expiresAt: Double
}

/// A one-time link nobody has used yet.
private struct OpenLinks: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let kind: String
        let title: String
        let sentTo: String
        let expiresAt: Double

        var state: String {
            let left = minutesLeft(expiresAt)
            if kind == "request" { return "Waiting for a value · \(left)" }
            if sentTo.isEmpty { return "Not sent yet · \(left)" }
            return "Shared with \(sentTo == "app" ? "you" : sentTo) · \(left)"
        }
    }

    let links: [Item]
}

struct SecretSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<SecretList>("secrets.list")
    @State private var isAdding = false
    @State private var isAsking = false
    @State private var name = ""
    @State private var value = ""
    @State private var link: SecretLink?
    @State private var links: [OpenLinks.Item] = []

    var body: some View {
        SettingsForm(title: "Secrets", data: data) { list in
            if let link {
                Section("One-time link") {
                    CopyRow(text: link.url)
                    LabeledContent("Expires", value: Date(timeIntervalSince1970: link.expiresAt).formatted(date: .omitted, time: .shortened))
                }
            }
            if list.secrets.isEmpty { EmptySection(title: "No Secrets Yet", icon: "key") { Button("Add Secret") { (name, value, isAdding) = ("", "", true) } } }
            Section {
                ForEach(list.secrets) { item in
                    Menu {
                        Button("Replace Value", systemImage: "pencil") { (name, value, isAdding) = (item.name, "", true) }
                        if list.publicUrl != nil {
                            Button("Link for Someone Else", systemImage: "link") {
                                Task { await data.run(server) { link = try await server.call("secrets.requestLink", JSON.object(["name": .text(item.name)])) } }
                            }
                        }
                        Button("Delete", systemImage: "trash", role: .destructive) { (name, isAsking) = (item.name, true) }
                    } label: {
                        LabeledContent { Text(Date(timeIntervalSince1970: item.updatedAt), format: .dateTime.day().month().year()) } label: { Text(item.name).font(.body.monospaced()) }
                    }
                    .foregroundStyle(Color.primary)
                }
            }
            if !links.isEmpty {
                Section("Open Links") {
                    ForEach(links) { item in
                        LabeledContent {
                            Button("Cancel") {
                                Task {
                                    await data.run(server, "secrets.cancelLink", ["id": .text(item.id)])
                                    await loadLinks()
                                }
                            }
                        } label: {
                            Text(item.title)
                            Text(item.state)
                        }
                    }
                }
            }
        }
        .task(id: server.revision) { await loadLinks() }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Add", systemImage: "plus") { (name, value, isAdding) = ("", "", true) } } }
        .confirmationDialog("Delete \(name)?", isPresented: $isAsking, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await data.run(server, "secrets.remove", ["name": .text(name)]) } }
        }
        .sheet(isPresented: $isAdding) {
            AddSheet(title: "Secret", button: "Save", canAdd: !name.trimmed.isEmpty && !value.isEmpty) {
                try await server.run("secrets.set", JSON.object(["name": .text(name.trimmed), "value": .text(value)]))
                value = ""
                await data.refresh(server)
            } content: {
                PlainField("Name", text: $name)
                PlainField("Value", text: $value, isSecret: true)
            }
        }
    }

    private func loadLinks() async {
        // A server from before this call has none to show.
        if let fresh = try? await server.call("secrets.links", as: OpenLinks.self) { links = fresh.links }
    }
}
