import SwiftUI

struct Slack: Decodable {
    struct Channel: Decodable, Identifiable {
        let id: String
        let name: String
    }

    struct Workspace: Decodable, Identifiable {
        let id: String
        let name: String
        let mode: String
        let connection: String
        var error: String?
        let readsAsOwner: Bool
        var ownerUserId: String?
        let allowedUserIds: [String]
        var copyTo: String?
        let replies: Bool
        let level: String
        let channelLevels: [WatchLevel]
        let channels: [Channel]
        let people: [Discord.Person]

        var status: String {
            switch connection {
            case "online": mode == "webhook" ? "Connected · webhook" : "Connected · socket"
            case "error": error ?? "Connection error"
            default: "Connecting…"
            }
        }

        func person(_ id: String) -> String { people.first { $0.id == id }?.name ?? id }
    }

    let answer: String
    let reply: String
    let workspaces: [Workspace]
}

struct SlackSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Slack>("slack.status")
    @State private var signedIn = Loaded<SignedIn>("bridges.status")
    @State private var isChoosing = false
    @State private var isAdding = false

    var body: some View {
        SettingsForm(title: "Slack", data: data) { slack in
            if slack.workspaces.isEmpty, signedIn.value?.accounts.isEmpty == true {
                EmptySection(title: "No Workspaces Yet", icon: "number") { Button("Add Workspace") { isChoosing = true } }
            } else {
                Section("Workspaces") {
                    ForEach(signedIn.value?.accounts ?? []) { account in
                        NavigationLink { SignedInSettings(id: account.id, data: signedIn) } label: {
                            LabeledContent {
                                Text(WatchLevel.label(account.level))
                            } label: {
                                Text(account.name)
                                Text(account.statusText).foregroundStyle(account.isOut ? Color.red : Color.secondary)
                            }
                        }
                    }
                    ForEach(slack.workspaces) { workspace in
                        NavigationLink { WorkspaceSettings(id: workspace.id, data: data) } label: {
                            LabeledContent {
                                Text(WatchLevel.label(workspace.level))
                            } label: {
                                Text(workspace.name)
                                Text(workspace.status).foregroundStyle(workspace.connection == "error" ? Color.red : Color.secondary)
                            }
                        }
                    }
                    Button("Add Workspace", systemImage: "plus") { isChoosing = true }
                }
            }
            if !slack.workspaces.isEmpty {
                ReplyChoices(answer: slack.answer, reply: slack.reply) { patch in await data.run(server, "slack.set", patch) }
                Section { Button("Refresh Channels and People", systemImage: "arrow.clockwise") { Task { await data.run(server, "slack.status", ["refresh": true], within: 60) } } }
            }
        }
        .task(id: server.revision(signedIn.topics)) { await signedIn.refresh(server) }
        .sheet(isPresented: $isChoosing) {
            ConnectWorkspace(data: signedIn) {
                isChoosing = false
                isAdding = true
            }
        }
        .sheet(isPresented: $isAdding) { AddWorkspace(data: data) }
    }
}

private struct WorkspaceSettings: View {
    let id: String
    let data: Loaded<Slack>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SettingsForm(title: data.value?.workspaces.first { $0.id == id }?.name ?? "Slack", data: data) { slack in
            if let workspace = slack.workspaces.first(where: { $0.id == id }) { sections(workspace) }
        }
    }

    @ViewBuilder private func sections(_ workspace: Slack.Workspace) -> some View {
        Section {
            LabeledContent("Status", value: workspace.status)
            if workspace.readsAsOwner {
                LabeledContent("You", value: workspace.ownerUserId.map(workspace.person) ?? "")
            } else {
                NavigationLink { PersonList(title: "You", people: workspace.people.filter { !$0.bot }) { user in await set(["ownerUserId": .text(user)]) } } label: {
                    LabeledContent("You", value: workspace.ownerUserId.map(workspace.person) ?? "Not set")
                }
            }
            Picker("Copy notifications to", selection: .init { workspace.copyTo ?? "" } set: { place in Task { await set(["copyTo": .text(place)]) } }) {
                Text("Off").tag("")
                if workspace.ownerUserId != nil { Text("Direct message to you").tag("dm") }
                if let place = workspace.copyTo, place != "dm", !workspace.channels.contains(where: { $0.id == place }) { Text("Unavailable channel · \(place)").tag(place) }
                ForEach(workspace.channels) { Text("#\($0.name)").tag($0.id) }
            }
            .pickerStyle(.navigationLink)
            Toggle("Bot replies", isOn: .init { workspace.replies } set: { on in Task { await set(["replies": .flag(on)]) } })
        }
        if workspace.replies {
            Section("Allowed people") {
                ForEach(workspace.allowedUserIds, id: \.self) { user in
                    Text(workspace.person(user)).swipeActions { Button("Remove", role: .destructive) { Task { await set(["allowedUserIds": .list(workspace.allowedUserIds.filter { $0 != user })]) } } }
                }
                NavigationLink("Add Person") {
                    PersonList(title: "Add Person", people: workspace.people.filter { !$0.bot && $0.id != workspace.ownerUserId && !workspace.allowedUserIds.contains($0.id) }) { user in
                        await set(["allowedUserIds": .list(workspace.allowedUserIds + [user])])
                    }
                }
            }
        }
        Section("Channels") {
            Picker("Workspace", selection: .init { workspace.level } set: { level in Task { await set(["level": .text(level)]) } }) { WatchLevel.choices }
            ForEach(workspace.channels) { channel in
                Picker("#\(channel.name)", selection: .init { workspace.channelLevels.first { $0.id == channel.id }?.level ?? "" } set: { level in
                    Task { await data.run(server, "slack.setLevel", ["id": .text(id), "channelId": .text(channel.id), "level": level.isEmpty ? nil : .text(level)]) }
                }) {
                    Text("Default (\(WatchLevel.label(workspace.level)))").tag("")
                    WatchLevel.choices
                }
            }
        }
        Section {
            ConfirmButton(label: "Remove Workspace", question: "Remove \(workspace.name)? What Blob-1 stored stays in Catch Up.") {
                if await data.run(server, "slack.remove", ["id": .text(id)]) { dismiss() }
            }
        }
    }

    @discardableResult
    private func set(_ fields: [String: JSON]) async -> Bool {
        await data.run(server, "slack.setWorkspace", .object(fields.merging(["id": .text(id)]) { old, _ in old }))
    }
}

/// An app to create in Slack.
private struct SlackApp: Decodable {
    let url: String
    let mode: String
    let request: String
}

private struct AddWorkspace: View {
    let data: Loaded<Slack>
    @Environment(Server.self) private var server
    @Environment(\.openURL) private var openURL
    @State private var asOwner = true
    @State private var app: SlackApp?
    @State private var problem = ""
    @State private var botToken = ""
    @State private var userToken = ""
    @State private var secret = ""

    private var canAdd: Bool { app != nil && !botToken.trimmed.isEmpty && !secret.trimmed.isEmpty && (!asOwner || !userToken.trimmed.isEmpty) }

    var body: some View {
        AddSheet(title: "Add Workspace", button: "Connect", canAdd: canAdd) {
            guard let app else { return }
            try await server.run("slack.connect", JSON.object([
                "mode": .text(app.mode), "botToken": .text(botToken.trimmed),
                "userToken": asOwner ? .text(userToken.trimmed) : .null, "secret": .text(secret.trimmed),
            ]))
            await data.refresh(server)
        } content: {
            Section {
                Picker("Reads", selection: $asOwner) {
                    Text("The channels I am in").tag(true)
                    Text("Channels it is invited to").tag(false)
                }
                .pickerStyle(.inline).labelsHidden()
            } header: {
                Text("1. What should Blob-1 read?")
            } footer: {
                Text(asOwner ? "It reads as you. Replies come from the bot. Direct messages between people are left out." : "You invite the bot to each channel.")
            }
            Section("2. Create the app, then install it") {
                if let app, let url = URL(string: app.url) {
                    Button("Open Slack", systemImage: "arrow.up.right") { openURL(url) }
                    ShareLink("I Can’t Install Apps Here", item: app.request)
                } else if problem.isEmpty {
                    ProgressView()
                } else {
                    Text(problem).foregroundStyle(.red)
                }
            }
            Section {
                PlainField("Bot User OAuth Token (xoxb-…)", text: $botToken, isSecret: true)
                if asOwner { PlainField("User OAuth Token (xoxp-…)", text: $userToken, isSecret: true) }
                PlainField(app?.mode == "webhook" ? "Signing Secret" : "App-Level Token (xapp-…)", text: $secret, isSecret: true)
            } header: {
                Text("3. Paste what the app’s pages show")
            } footer: {
                Text(app?.mode == "webhook" ? "The tokens are under OAuth & Permissions, the secret under Basic Information." : "The tokens are under OAuth & Permissions. Generate the app-level token under Basic Information, with the scope connections:write.")
            }
        }
        .task(id: asOwner) {
            app = nil
            problem = ""
            do { app = try await server.call("slack.prepare", JSON.object(["asOwner": .flag(asOwner)])) } catch { if !Task.isCancelled { problem = error.localizedDescription } }
        }
    }
}
