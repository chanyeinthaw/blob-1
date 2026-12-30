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
    var name: String
    var context: Int?
    var limit: Int?
    let images: Bool
    let enabled: Bool
}

struct ModelProvider: Decodable, Identifiable, Hashable {
    let id: String
    /// Older servers send neither of these.
    var name: String
    /// Who is signed in, for ChatGPT.
    var account: String?
    let api: String
    let models: [ModelInfo]

    var title: String { name }
    var hasLogo: Bool { account != nil || api == "opencode-go" }
}

/// The letters for a provider without a logo of its own: the first of its name, or two when `others` start with the same.
/// Has to match `providerMark` on the web and `provider_mark` in the Mac app.
func providerMark(_ name: String, among others: [String]) -> String {
    let letters = { (name: String) in name.uppercased().filter { $0.isLetter || $0.isNumber } }
    let own = letters(name)
    let same = others.filter { $0 != name }.map(letters).filter { $0.prefix(1) == own.prefix(1) }
    if same.isEmpty { return String(own.prefix(1)) }
    return same.contains { $0.prefix(2) == own.prefix(2) } ? "\(own.prefix(1))\(own.suffix(1))" : String(own.prefix(2))
}

/// The logo of ChatGPT or OpenCode, or the letters of any other provider. Another ChatGPT account has its number.
struct ProviderIcon: View {
    let id: String
    let api: String
    let isAccount: Bool
    /// See `providerMark`.
    let mark: String

    var body: some View {
        if isAccount || api == "opencode-go" {
            Image(isAccount ? "ChatGPT" : "OpenCode").resizable().scaledToFit()
                .overlay(alignment: .bottomTrailing) {
                    if isAccount, id.hasPrefix("chatgpt-") {
                        Text(id.dropFirst(8)).font(.caption2.weight(.bold)).padding(.horizontal, 2)
                            .background(Color(.systemBackground), in: .rect(cornerRadius: 3)).offset(x: 5, y: 5)
                    }
                }
                .accessibilityHidden(true)
        } else {
            GeometryReader { space in
                let side = min(space.size.width, space.size.height)
                RoundedRectangle(cornerRadius: side * 0.3).fill(.foreground)
                    // Cut out, so that they are right on any background.
                    .overlay { Text(mark).font(.system(size: side * (mark.count > 1 ? 0.46 : 0.62), weight: .bold, design: .rounded)).blendMode(.destinationOut) }
                    .compositingGroup()
            }
            .aspectRatio(1, contentMode: .fit)
            .accessibilityHidden(true)
        }
    }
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

    func icon(_ p: ModelProvider) -> ProviderIcon {
        ProviderIcon(id: p.id, api: p.api, isAccount: p.account != nil, mark: providerMark(p.name, among: providers.filter { !$0.hasLogo }.map(\.name)))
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
        var name: String
        let api: String
        let baseUrl: String
        let apiKey: String
        let modelCount: Int
        /// Who is signed in, for ChatGPT.
        var account: String?

        var title: String { name }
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
let efforts = [("off", "Off"), ("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high"), ("max", "Max")]

struct ModelSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Models>("models.get")
    @State private var providers = Loaded<ProviderList>("providers.list")
    @State private var isAdding = false
    @State private var choosing: ModelRole?

    var body: some View {
        SettingsForm(title: "Models", data: data) { models in
            Section("Roles") {
                ForEach(ModelRole.all.filter { !$0.isDecision || models.decision != nil || !models.choices(isDecision: true).isEmpty }) { role in
                    Button { choosing = role } label: { row(role, models) }
                }
            }
            Section("Providers") {
                ForEach(providers.value?.providers ?? []) { item in
                    NavigationLink { ProviderPage(id: item.id, models: data, providers: providers) } label: {
                        HStack(spacing: 14) {
                            ProviderIcon(id: item.id, api: item.api, isAccount: item.account != nil, mark: providerMark(item.name, among: lettered)).frame(width: 24, height: 24).foregroundStyle(Color.primary).iconTile()
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.title).foregroundStyle(Color.primary)
                                Text("\(item.connection) · \(item.status)").font(.footnote).foregroundStyle(Color.secondary).lineLimit(1).truncationMode(.middle)
                            }
                            Spacer(minLength: 4)
                            Text(item.modelCount, format: .number).foregroundStyle(Color.secondary)
                        }
                    }
                }
                Button("Add Provider", systemImage: "plus") { isAdding = true }
            }
        }
        .task(id: server.revision("models")) { await providers.refresh(server) }
        .sheet(item: $choosing) { ModelSheet(data: data, role: $0, isTitled: true) }
        .sheet(isPresented: $isAdding) {
            NewProvider {
                await data.refresh(server)
                await providers.refresh(server)
            }
        }
    }

    /// The names of the providers without a logo.
    private var lettered: [String] { (providers.value?.providers ?? []).filter { $0.account == nil && $0.api != "opencode-go" }.map(\.name) }

    private func row(_ role: ModelRole, _ models: Models) -> some View {
        let slot = models[keyPath: role.slot]
        return HStack(spacing: 8) {
            Text(role.name).foregroundStyle(Color.primary).layoutPriority(1)
            Spacer(minLength: 12)
            Text(slot.map(models.name) ?? role.none(models) ?? "Not set").foregroundStyle(Color.secondary).truncationMode(.middle)
            if role.effort != nil, let effort = slot?.reasoning, effort != "off" {
                Text(label(effort, in: efforts)).foregroundStyle(Color(.tertiaryLabel)).layoutPriority(1)
            }
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel))
        }
        .lineLimit(1)
        .contentShape(.rect)
    }
}

/// What a model can be chosen for.
struct ModelRole: Identifiable {
    let name: String
    let method: String
    let slot: KeyPath<Models, ModelSlot?>
    var isDecision = false
    /// What it is called to have no model for it, where that is possible.
    var none: (Models) -> String? = { _ in nil }
    /// How hard a newly chosen model thinks, or nil where that does not apply.
    var effort: String?

    var id: String { name }

    static let main = ModelRole(name: "Main", method: "models.setMain", slot: \.main, effort: "medium")
    static let all = [
        main,
        ModelRole(name: "Compaction", method: "models.setCompaction", slot: \.compaction, none: { _ in "Same as main" }, effort: "medium"),
        ModelRole(name: "Utility", method: "models.setUtility", slot: \.utility, none: { _ in "None" }, effort: "off"),
        ModelRole(name: "Decision", method: "models.setDecision", slot: \.decision, isDecision: true, none: { $0.utility == nil ? "None" : "Same as utility" }),
    ]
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
        SettingsForm(title: models.value?.providers.first { $0.id == id }?.title ?? id, data: models, search: $query) { all in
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
                let shown = (all.providers.first { $0.id == id }?.models ?? []).filter { query.isEmpty || "\($0.id) \($0.name)".localizedCaseInsensitiveContains(query) }
                ForEach(shown) { model in
                    NavigationLink { ModelPage(provider: id, id: model.id, models: models) } label: {
                        LabeledContent(model.name, value: model.enabled ? "On" : "Off")
                    }
                    .swipeActions {
                        Button(model.enabled ? "Turn Off" : "Turn On") { change("models.setEnabled", ["provider": .text(id), "model": .text(model.id), "enabled": .flag(!model.enabled)]) }.tint(.brand)
                    }
                }
            }
        }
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
