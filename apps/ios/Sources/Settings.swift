import SwiftUI

/// A value for a call's payload, for the many settings calls that take one or two.
nonisolated enum JSON: Encodable, ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByNilLiteral, ExpressibleByDictionaryLiteral {
    case text(String), flag(Bool), number(Int), list([String]), object([String: JSON]), null

    init(stringLiteral value: String) { self = .text(value) }
    init(booleanLiteral value: Bool) { self = .flag(value) }
    init(nilLiteral: ()) { self = .null }
    init(dictionaryLiteral elements: (String, JSON)...) { self = .object(Dictionary(uniqueKeysWithValues: elements)) }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .text(let v): try c.encode(v)
        case .flag(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .list(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        case .null: try c.encodeNil()
        }
    }
}

/// What a settings page shows: a call's reply, fetched again after each change.
@MainActor @Observable
final class Loaded<Value: Decodable> {
    let method: String
    var payload: JSON
    private(set) var value: Value?
    private(set) var loadProblem = ""
    private(set) var isBusy = false
    var problem = ""

    /// What the server calls what this shows when that changes.
    var topics: [String] {
        let part = String(method.prefix { $0 != "." })
        return switch part {
        case "providers": ["models"]
        case "general": ["models", "schedule"]
        case "discord": ["discord", "secrets"]
        case "schedules": ["schedule"]
        default: [part]
        }
    }

    /// The name its reply is kept under, for reading offline.
    private let keep: String?

    init(_ method: String, _ payload: JSON = [:], keep: String? = nil) {
        self.method = method
        self.payload = payload
        self.keep = keep
    }

    func refresh(_ server: Server) async {
        if value == nil, let keep { value = server.kept(keep) }
        do {
            value = try await server.call(method, payload, as: Value.self, keep: keep)
            loadProblem = ""
        } catch { loadProblem = error.localizedDescription }
    }

    /// Makes a change and fetches again. False when it was refused, which an alert then explains.
    @discardableResult
    func run(_ server: Server, _ method: String, _ payload: JSON = [:], within seconds: Double = 20) async -> Bool {
        await run(server) { let _: Ignored = try await server.call(method, payload, within: seconds) }
    }

    @discardableResult
    func run(_ server: Server, _ change: () async throws -> Void) async -> Bool {
        isBusy = true
        defer { isBusy = false }
        do { try await change() } catch {
            problem = error.localizedDescription
            await refresh(server)
            return false
        }
        await refresh(server)
        return true
    }
}

/// A settings page's form, with loading, refreshing and errors.
struct SettingsForm<Value: Decodable, Content: View>: View {
    let title: String
    let data: Loaded<Value>
    var search: Binding<String>?
    @ViewBuilder let content: (Value) -> Content
    @Environment(Server.self) private var server

    var body: some View {
        Form { Group { if let value = data.value { content(value) } else if data.loadProblem.isEmpty { SkeletonSections() } }.cardRows() }
            .onPage()
            .disabled(data.isBusy)
            .overlay { if data.value == nil, !data.loadProblem.isEmpty { Waiting(problem: data.loadProblem) } }
            .modifier(FormEnd(search: search))
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { if data.isBusy { ToolbarItem(placement: .topBarTrailing) { ProgressView() } } }
            .refreshable { await data.refresh(server) }
            .task(id: server.revision(data.topics)) { if !data.isBusy { await data.refresh(server) } }
            .alert("Something went wrong", isPresented: .init { !data.problem.isEmpty } set: { if !$0 { data.problem = "" } }) {
                Button("OK") {}
            } message: {
                Text(data.problem)
            }
    }
}

private struct FormEnd: ViewModifier {
    let search: Binding<String>?

    func body(content: Content) -> some View { if let search { content.searchField(search) } else { content.aboveTabs() } }
}

/// A sheet that adds something: a form, and a button that closes it once the server agreed.
struct AddSheet<Content: View>: View {
    let title: String
    var button = "Add"
    let canAdd: Bool
    let add: () async throws -> Void
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss
    @State private var problem = ""
    @State private var isBusy = false

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    content
                    if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
                }
                .cardRows()
            }
            .onPage()
            .disabled(isBusy)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() }.tint(Color.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    if isBusy { ProgressView() } else { Button(button, systemImage: "checkmark") { submit() }.disabled(!canAdd) }
                }
            }
        }
    }

    private func submit() {
        isBusy = true
        problem = ""
        Task {
            do {
                try await add()
                dismiss()
            } catch { problem = error.localizedDescription }
            isBusy = false
        }
    }
}

/// A button that asks before it does something that cannot be undone.
struct ConfirmButton: View {
    let label: String
    let question: String
    var symbol: String?
    let action: () async -> Void
    @State private var isAsking = false

    var body: some View {
        Button(role: .destructive) { isAsking = true } label: {
            if let symbol { Label { Text(label) } icon: { Image(systemName: symbol).foregroundStyle(.red) } } else { Text(label) }
        }
        .confirmationDialog(question, isPresented: $isAsking, titleVisibility: .visible) {
            Button(label, role: .destructive) { Task { await action() } }
        }
    }
}

/// A text field for names, addresses and keys, which must not be corrected.
struct PlainField: View {
    let label: String
    @Binding var text: String
    var isSecret = false

    init(_ label: String, text: Binding<String>, isSecret: Bool = false) {
        self.label = label
        _text = text
        self.isSecret = isSecret
    }

    var body: some View {
        Group { if isSecret { SecureField(label, text: $text) } else { TextField(label, text: $text) } }
            .textInputAutocapitalization(.never).autocorrectionDisabled()
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct SettingsPage: View {
    @Environment(Server.self) private var server

    var body: some View {
        Form {
            Group {
                Section {
                    row("General") { GeneralSettings() }
                    row("Models") { ModelSettings() }
                    row("Attention") { AttentionSettings() }
                }
                Section {
                    row("Discord") { DiscordSettings() }
                    row("Slack") { SlackSettings() }
                    row("Webhooks") { WebhookSettings() }
                    row("MCP") { McpSettings() }
                }
                Section {
                    row("Secrets") { SecretSettings() }
                    row("Backups & Security", icon: "backups") { BackupSettings() }
                }
                Section {
                    LabeledContent("Server", value: server.host)
                    LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "BlobVersion") as? String ?? "")
                    Button("Change Server") { server.changeServer() }
                    Button("Sign Out", role: .destructive) { Task { await server.signOut() } }
                }
            }
            .cardRows()
        }
        .environment(\.defaultMinListRowHeight, 56)
        .onPage()
        .aboveTabs()
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ name: String, icon: String? = nil, @ViewBuilder _ page: () -> some View) -> some View {
        NavigationLink(destination: page) {
            HStack(spacing: 16) {
                Icon(name: icon ?? name.lowercased(), side: 28)
                Text(name).foregroundStyle(Color.primary)
            }
        }
    }
}

// MARK: General

struct General: Decodable {
    struct Instructions: Decodable {
        let text: String
        let isDefault: Bool
    }

    let instructions: Instructions
    let timezone: String
    let codeMode: Bool
}

struct FileReading: Decodable { let enabled: Bool }

/// Whether the server sends the daily usage report.
struct UsageSharing: Decodable { let enabled: Bool }

struct PushStatus: Decodable { let inactiveTimeoutSeconds: Int }

struct Usage: Decodable {
    struct Totals: Decodable {
        let calls: Int
        let inputTokens: Int
        let cachedTokens: Int
        let outputTokens: Int
    }

    struct Kind: Decodable {
        let kind: String
        let calls: Int
        let inputTokens: Int
        let outputTokens: Int
    }

    struct Model: Decodable {
        let provider: String
        let model: String
        let calls: Int
        let inputTokens: Int
        let outputTokens: Int
    }

    let totals: Totals
    let byKind: [Kind]
    let byModel: [Model]
}

struct GeneralSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<General>("general.get")
    @State private var push = Loaded<PushStatus>("push.status")
    @State private var reading = Loaded<FileReading>("files.reading")
    @State private var sharing = Loaded<UsageSharing>("telemetry.get")
    @State private var usage = Loaded<Usage>("usage.get", ["days": .number(7)])
    @State private var days = 7

    var body: some View {
        SettingsForm(title: "General", data: data) { general in
            Section {
                NavigationLink("Instructions") { InstructionsEditor(data: data) }
                NavigationLink { TimezoneList(data: data) } label: { LabeledContent("Timezone", value: general.timezone) }
                if let reading = reading.value {
                    Toggle("Read my files", isOn: .init { reading.enabled } set: { on in
                        Task { await self.reading.run(server, "files.setReading", ["enabled": .flag(on)]) }
                    })
                }
                if let sharing = sharing.value {
                    Toggle("Share anonymous usage data", isOn: .init { sharing.enabled } set: { on in
                        Task { await self.sharing.run(server, "telemetry.set", ["enabled": .flag(on)]) }
                    })
                }
                if let push = push.value {
                    Picker("Push inactive timeout", selection: .init { push.inactiveTimeoutSeconds } set: { seconds in
                        Task { await self.push.run(server, "push.setInactiveTimeout", ["seconds": .number(seconds)]) }
                    }) {
                        ForEach([60, 120, 300, 600], id: \.self) { Text($0 == 60 ? "1 minute" : "\($0 / 60) minutes") }
                    }
                }
            }
            Section("Experimental") {
                Toggle("Code mode for tasks", isOn: .init { general.codeMode } set: { on in
                    Task { await data.run(server, "general.setCodeMode", ["enabled": .flag(on)]) }
                })
            }
            Section("Usage") {
                Picker("Range", selection: $days) { ForEach([1, 7, 30], id: \.self) { Text($0 == 1 ? "Today" : "\($0) days") } }.pickerStyle(.segmented)
                if let usage = usage.value { totals(usage) }
            }
        }
        .task { await push.refresh(server) }
        .task { await reading.refresh(server) }
        .task { await sharing.refresh(server) }
        .task(id: days) {
            usage.payload = ["days": .number(days)]
            await usage.refresh(server)
        }
    }

    @ViewBuilder private func totals(_ usage: Usage) -> some View {
        LabeledContent("Calls", value: usage.totals.calls.formatted())
        LabeledContent("Input", value: short(usage.totals.inputTokens))
        LabeledContent("Cached", value: short(usage.totals.cachedTokens))
        LabeledContent("Output", value: short(usage.totals.outputTokens))
        ForEach(usage.byKind, id: \.kind) { LabeledContent($0.kind.capitalized, value: short($0.inputTokens + $0.outputTokens)) }
        ForEach(Array(usage.byModel.enumerated()), id: \.offset) { _, row in
            LabeledContent { Text(short(row.inputTokens + row.outputTokens)) } label: {
                Text(row.model)
                Text(row.provider)
            }
        }
    }

    private func short(_ n: Int) -> String { n.formatted(.number.notation(.compactName)) }
}

private struct InstructionsEditor: View {
    let data: Loaded<General>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""

    var body: some View {
        TextEditor(text: $draft)
            .font(.system(.footnote, design: .monospaced))
            .padding(.horizontal, 12)
            .navigationTitle("Instructions")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if data.value?.instructions.isDefault == false {
                    ToolbarItem(placement: .topBarTrailing) {
                        ConfirmButton(label: "Reset", question: "Replace your custom instructions with the built-in default?", symbol: "arrow.uturn.backward") {
                            if await data.run(server, "general.resetInstructions") { draft = data.value?.instructions.text ?? "" }
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", systemImage: "checkmark") {
                        Task { if await data.run(server, "general.setInstructions", ["text": .text(draft)]) { dismiss() } }
                    }
                    .disabled(draft == data.value?.instructions.text || data.isBusy)
                }
            }
            .onAppear { draft = data.value?.instructions.text ?? "" }
    }
}

private struct TimezoneList: View {
    let data: Loaded<General>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private static let zones = ["UTC"] + TimeZone.knownTimeZoneIdentifiers.filter { $0 != "UTC" }

    var body: some View {
        List(Self.zones.filter { query.isEmpty || $0.replacing("_", with: " ").localizedCaseInsensitiveContains(query) }, id: \.self) { zone in
            Button {
                Task { if await data.run(server, "general.setTimezone", ["timezone": .text(zone)]) { dismiss() } }
            } label: {
                HStack {
                    Text(zone.replacing("_", with: " ")).foregroundStyle(Color.primary)
                    Spacer()
                    if zone == data.value?.timezone { Image(systemName: "checkmark") }
                }
            }
            .cardRows()
        }
        .onPage()
        .disabled(data.isBusy)
        .searchField($query)
        .navigationTitle("Timezone")
        .navigationBarTitleDisplayMode(.inline)
    }
}
