import SwiftUI

struct ModelSlot: Decodable, Hashable {
    let provider: String
    let model: String
    var reasoning: String?

    var key: String { "\(provider)/\(model)" }
}

struct ModelInfo: Decodable, Identifiable, Hashable {
    let id: String
    /// What the provider calls it, or a readable form of its id. Older servers send none.
    var name: String?
    var context: Int?
    var limit: Int?
    let images: Bool
    let enabled: Bool
}

struct ModelProvider: Decodable, Identifiable, Hashable {
    let id: String
    /// Older servers send neither of these.
    var name: String?
    /// Who is signed in, for ChatGPT.
    var account: String?
    let api: String
    let models: [ModelInfo]

    var title: String { name ?? id }
    var icon: ProviderIcon { ProviderIcon(id: id, api: api, isAccount: account != nil) }
}

/// The logo of ChatGPT or OpenCode, or a plug for any other API. Another ChatGPT account has its number.
struct ProviderIcon: View {
    let id: String
    let api: String
    let isAccount: Bool

    var body: some View {
        mark.resizable().scaledToFit()
            .overlay(alignment: .bottomTrailing) {
                if isAccount, id.hasPrefix("chatgpt-") {
                    Text(id.dropFirst(8)).font(.caption2.weight(.bold)).padding(.horizontal, 2)
                        .background(Color(.systemBackground), in: .rect(cornerRadius: 3)).offset(x: 5, y: 5)
                }
            }
            .accessibilityHidden(true)
    }

    private var mark: Image { isAccount ? Image("ChatGPT") : api == "opencode-go" ? Image("OpenCode") : Image(systemName: "powerplug") }
}

struct Models: Decodable {
    var main: ModelSlot?
    var compaction: ModelSlot?
    var utility: ModelSlot?
    var decision: ModelSlot?
    let providers: [ModelProvider]

    /// The provider's name for a model, or its id.
    func name(_ slot: ModelSlot) -> String {
        providers.first { $0.id == slot.provider }?.models.first { $0.id == slot.model }?.name ?? slot.model
    }

    /// What to call a provider, with whose account it is.
    func provider(_ id: String) -> String {
        guard let found = providers.first(where: { $0.id == id }) else { return id }
        return found.account.map { "\(found.title) · \($0)" } ?? found.title
    }

    /// The enabled models a role can use. Only decision providers serve the decision role.
    func choices(isDecision: Bool) -> [ModelSlot] {
        providers.filter { ($0.api == "decision") == isDecision }
            .flatMap { p in p.models.filter(\.enabled).map { ModelSlot(provider: p.id, model: $0.id) } }
    }
}

struct ProviderList: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        var name: String?
        let api: String
        let baseUrl: String
        let apiKey: String
        let modelCount: Int
        /// Who is signed in, for ChatGPT.
        var account: String?

        var title: String { name ?? id }
        var status: String {
            if account != nil { return apiKey == "set" ? "Signed in" : "Signed out" }
            return apiKey == "set" ? "Key saved" : "No key"
        }
        /// Whose account it is, or the address.
        var connection: String { account ?? URL(string: baseUrl)?.host() ?? baseUrl }
    }

    let providers: [Item]
}

private let apis = [("responses", "Responses"), ("completions", "Chat Completions"), ("opencode-go", "OpenCode Go"), ("decision", "Decision")]
private let roleNotes = [
    "Main": "Talks to you and does the work.",
    "Utility": "Quick jobs, such as summaries.",
    "Compaction": "Shortens long tasks.",
]
let efforts = [("off", "Off"), ("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high"), ("max", "Max")]

struct ModelSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Models>("models.get")
    @State private var providers = Loaded<ProviderList>("providers.list")
    @State private var isAdding = false

    var body: some View {
        SettingsForm(title: "Models", data: data) { models in
            Section("Roles") {
                role("Main", "models.setMain", models.main, models.choices(isDecision: false), none: nil, effort: "medium")
                role("Compaction", "models.setCompaction", models.compaction, models.choices(isDecision: false), none: "Same as main", effort: "medium")
                role("Utility", "models.setUtility", models.utility, models.choices(isDecision: false), none: "None", effort: "off")
                let deciders = models.choices(isDecision: true)
                if !deciders.isEmpty || models.decision != nil {
                    role("Decision", "models.setDecision", models.decision, deciders, none: models.utility == nil ? "None" : "Same as utility", effort: nil)
                }
            }
            Section("Providers") {
                ForEach(providers.value?.providers ?? []) { item in
                    NavigationLink { ProviderPage(id: item.id, models: data, providers: providers) } label: {
                        LabeledContent { Text("\(item.modelCount)") } label: {
                            HStack(spacing: 10) {
                                ProviderIcon(id: item.id, api: item.api, isAccount: item.account != nil).frame(width: 18, height: 18)
                                Text(item.title)
                            }
                            Text("\(item.connection) · \(item.status)").lineLimit(1)
                        }
                    }
                }
                Button("Add Provider", systemImage: "plus") { isAdding = true }
            }
        }
        .task(id: server.revision) { await providers.refresh(server) }
        .sheet(isPresented: $isAdding) {
            NewProvider {
                await data.refresh(server)
                await providers.refresh(server)
            }
        }
    }

    /// A role's model, and how hard it thinks when that applies.
    @ViewBuilder private func role(_ name: String, _ method: String, _ slot: ModelSlot?, _ choices: [ModelSlot], none: String?, effort: String?) -> some View {
        let current = slot?.key ?? ""
        Picker(selection: .init { current } set: { key in
            let next = choices.first { $0.key == key }
            if next == nil, none == nil { return }
            Task { await data.run(server, method, next.map { payload($0, slot?.reasoning ?? effort) } ?? [:]) }
        }) {
            if slot == nil || none != nil { Text(none ?? "Not set").tag("") }
            // The one in use may have been turned off since.
            if let slot, !choices.contains(where: { $0.key == slot.key }) { Text(data.value?.name(slot) ?? slot.model).tag(slot.key) }
            ForEach(choices, id: \.key) { Text("\(data.value?.name($0) ?? $0.model)  \(Text(data.value?.provider($0.provider) ?? $0.provider).foregroundStyle(.secondary))").tag($0.key) }
        } label: {
            Text(name)
            if let note = roleNotes[name] { Text(note) }
        }
        .pickerStyle(.navigationLink)
        if effort != nil, let slot {
            Picker("\(name) effort", selection: .init { slot.reasoning ?? "off" } set: { level in Task { await data.run(server, method, payload(slot, level)) } }) {
                ForEach(efforts, id: \.0) { Text($0.1).tag($0.0) }
            }
        }
    }

    private func payload(_ slot: ModelSlot, _ effort: String?) -> JSON {
        var out: [String: JSON] = ["provider": .text(slot.provider), "model": .text(slot.model)]
        if let effort { out["reasoning"] = .text(effort) }
        return .object(out)
    }
}

private func label(_ value: String, in names: [(String, String)]) -> String { names.first { $0.0 == value }?.1 ?? value }

private struct ProviderPage: View {
    let id: String
    let models: Loaded<Models>
    let providers: Loaded<ProviderList>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var query = ""

    var body: some View {
        SettingsForm(title: models.value?.providers.first { $0.id == id }?.title ?? id, data: models) { all in
            if let item = providers.value?.providers.first(where: { $0.id == id }), query.isEmpty {
                Section {
                    if let account = item.account {
                        LabeledContent("Type", value: "Subscription")
                        LabeledContent("Account", value: account)
                        LabeledContent("Status", value: item.apiKey == "set" ? "Signed in" : "Sign in on a computer")
                    } else {
                        LabeledContent("Connection", value: item.baseUrl)
                        Picker("Type", selection: .init { item.api } set: { api in change("providers.setApi", ["id": .text(id), "api": .text(api)]) }) {
                            ForEach(apis, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        HStack {
                            PlainField(item.apiKey == "set" ? "Replace API key" : "API key", text: $key, isSecret: true)
                            if !key.trimmed.isEmpty {
                                Button("Save") {
                                    Task { if await both("providers.setKey", ["id": .text(id), "apiKey": .text(key.trimmed)]) { key = "" } }
                                }
                            }
                        }
                        if item.apiKey == "set" { ConfirmButton(label: "Remove API Key", question: "Remove the API key of \(id)?") { await both("providers.clearKey", ["id": .text(id)]) } }
                    }
                }
                Section {
                    Button("Refresh Models", systemImage: "arrow.clockwise") { change("providers.refresh", ["id": .text(id)], within: 60) }
                    ConfirmButton(label: "Remove Provider", question: item.account == nil ? "Remove \(item.title) and its models?" : "Remove \(item.title)? Blob-1 signs out and stops using this account.", symbol: "trash") {
                        if await both("providers.remove", ["id": .text(id)]) { dismiss() }
                    }
                }
            }
            Section("Models") {
                let shown = (all.providers.first { $0.id == id }?.models ?? []).filter { query.isEmpty || "\($0.id) \($0.name ?? "")".localizedCaseInsensitiveContains(query) }
                ForEach(shown) { model in
                    NavigationLink { ModelPage(provider: id, id: model.id, models: models) } label: {
                        LabeledContent(model.name ?? model.id, value: model.enabled ? "On" : "Off")
                    }
                    .swipeActions {
                        Button(model.enabled ? "Turn Off" : "Turn On") { change("models.setEnabled", ["provider": .text(id), "model": .text(model.id), "enabled": .flag(!model.enabled)]) }.tint(.brand)
                    }
                }
            }
        }
        .searchable(text: $query, prompt: "Models")
    }

    private func change(_ method: String, _ payload: JSON, within seconds: Double = 20) { Task { await both(method, payload, within: seconds) } }

    @discardableResult
    private func both(_ method: String, _ payload: JSON, within seconds: Double = 20) async -> Bool {
        let done = await models.run(server, method, payload, within: seconds)
        await providers.refresh(server)
        return done
    }
}

private struct ModelPage: View {
    let provider: String
    let id: String
    let models: Loaded<Models>
    @Environment(Server.self) private var server
    @State private var limit = ""

    private var model: ModelInfo? { models.value?.providers.first { $0.id == provider }?.models.first { $0.id == id } }

    var body: some View {
        SettingsForm(title: id, data: models) { _ in
            if let model {
                Section {
                    Toggle("Enabled", isOn: .init { model.enabled } set: { change("models.setEnabled", "enabled", .flag($0)) })
                    Toggle("Reads images", isOn: .init { model.images } set: { change("models.setImages", "images", .flag($0)) })
                    if let context = model.context { LabeledContent("Context", value: context.formatted()) }
                    HStack {
                        Text("Context limit")
                        TextField(model.context?.formatted(.number.grouping(.never)) ?? "None", text: $limit).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                        if limit != saved { Button("Save") { change("models.setLimit", "limit", Int(limit).map { .number($0) } ?? .null) }.disabled(!limit.isEmpty && (Int(limit) ?? 0) < 1) }
                    }
                }
            }
        }
        .onAppear { limit = saved }
    }

    private var saved: String { model?.limit.map(String.init) ?? "" }

    private func change(_ method: String, _ key: String, _ value: JSON) {
        Task {
            await models.run(server, method, ["provider": .text(provider), "model": .text(id), key: value])
            limit = saved
        }
    }
}

private struct NewProvider: View {
    let added: () async -> Void
    @Environment(Server.self) private var server
    @State private var id = ""
    @State private var api = "responses"
    @State private var url = ""
    @State private var key = ""
    @State private var names = ""

    var body: some View {
        AddSheet(title: "Add Provider", canAdd: !id.trimmed.isEmpty && !url.trimmed.isEmpty) {
            var payload: [String: JSON] = ["id": .text(id.trimmed), "api": .text(api), "baseUrl": .text(url.trimmed)]
            if !key.trimmed.isEmpty { payload["apiKey"] = .text(key.trimmed) }
            let listed = names.split { $0 == "," || $0.isWhitespace }.map(String.init)
            if !listed.isEmpty { payload["models"] = .list(listed) }
            try await server.run("providers.add", JSON.object(payload))
            // Without a list, the provider is asked for its models. It is added even if that fails.
            if listed.isEmpty, api != "decision" { let _: Ignored? = try? await server.call("providers.refresh", JSON.object(["id": .text(id.trimmed)]), within: 60) }
            await added()
        } content: {
            PlainField("Provider ID", text: $id)
            Picker("API", selection: $api) { ForEach(apis, id: \.0) { Text($0.1).tag($0.0) } }
            PlainField("Base URL", text: $url).keyboardType(.URL)
            PlainField("API key", text: $key, isSecret: true)
            PlainField("Models, separated by commas", text: $names)
        }
    }
}
