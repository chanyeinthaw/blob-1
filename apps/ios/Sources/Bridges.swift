import SwiftUI

/// The accounts that a paired browser reads for Blob-1.
struct Bridges: Decodable {
    struct Channel: Decodable, Identifiable {
        let id: String
        let name: String
    }

    struct Account: Decodable, Identifiable {
        let id: String
        let service: String
        let name: String
        let me: String
        let on: Bool
        let status: String
        let level: String
        var directLevel: String?
        let channelLevels: [WatchLevel]
        let channels: [Channel]

        var isBroken: Bool { on && status != "live" }

        var statusText: String {
            if !on { return "Off" }
            return switch status {
            case "live": "Live"
            case "signed-out": "Signed out"
            case "no-tab": "No open tab"
            case "silent": "Hears nothing"
            default: "Browser offline"
            }
        }
    }

    struct Browser: Decodable, Identifiable {
        let id: String
        let name: String
        let online: Bool
    }

    let accounts: [Account]
    let browsers: [Browser]

    static func serviceName(_ id: String) -> String { id == "slack" ? "Slack" : id }
}

struct BridgeSettings: View {
    @State private var data = Loaded<Bridges>("bridges.status")

    var body: some View {
        SettingsForm(title: "Bridges", data: data) { bridges in
            if bridges.accounts.isEmpty {
                EmptySection(title: bridges.browsers.isEmpty ? "Pair a Browser on Your Computer" : "No Accounts Yet", icon: "puzzlepiece.extension")
            } else {
                Section("Accounts") {
                    ForEach(bridges.accounts) { account in
                        NavigationLink { BridgeAccountSettings(id: account.id, data: data) } label: {
                            LabeledContent {
                                Text(WatchLevel.label(account.level))
                            } label: {
                                Text(account.name)
                                Text("\(Bridges.serviceName(account.service)) · \(account.statusText)").foregroundStyle(account.isBroken ? Color.red : Color.secondary)
                            }
                        }
                    }
                }
            }
            if !bridges.browsers.isEmpty {
                Section("Browsers") {
                    ForEach(bridges.browsers) { LabeledContent($0.name, value: $0.online ? "Connected" : "Offline") }
                }
            }
        }
    }
}

private struct BridgeAccountSettings: View {
    /// The setting for direct messages, among those of channels.
    private static let direct = "direct"

    let id: String
    let data: Loaded<Bridges>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SettingsForm(title: data.value?.accounts.first { $0.id == id }?.name ?? "Bridges", data: data) { bridges in
            if let account = bridges.accounts.first(where: { $0.id == id }) { sections(account) }
        }
    }

    @ViewBuilder private func sections(_ account: Bridges.Account) -> some View {
        Section {
            Toggle("Read messages", isOn: .init { account.on } set: { on in Task { await data.run(server, "bridges.switch", ["id": .text(id), "on": .flag(on)]) } })
            LabeledContent("Status", value: account.statusText)
            LabeledContent("You", value: account.me)
        }
        Section("Channels") {
            Picker("Messages", selection: .init { account.level } set: { setLevel(nil, $0) }) { WatchLevel.choices }
            level("Direct messages", Self.direct, account.directLevel, account)
            ForEach(account.channels) { channel in
                level(channel.name, channel.id, account.channelLevels.first { $0.id == channel.id }?.level, account)
            }
        }
        Section {
            ConfirmButton(label: "Remove Account", question: "Remove \(account.name)? What Blob-1 stored of it stays in Catch Up.") {
                if await data.run(server, "bridges.remove", ["id": .text(id)]) { dismiss() }
            }
        }
    }

    private func level(_ title: String, _ channel: String, _ own: String?, _ account: Bridges.Account) -> some View {
        Picker(title, selection: .init { own ?? "" } set: { setLevel(channel, $0) }) {
            Text("Default (\(WatchLevel.label(account.level)))").tag("")
            WatchLevel.choices
        }
    }

    private func setLevel(_ channel: String?, _ level: String) {
        Task { await data.run(server, "bridges.setLevel", ["id": .text(id), "channelId": channel.map { .text($0) } ?? .null, "level": level.isEmpty ? .null : .text(level)]) }
    }
}
