import SwiftUI

struct Backups: Decodable {
    struct Config: Decodable {
        let enabled: Bool
        let endpoint: String
        let region: String
        let bucket: String
        let prefix: String
        let accessKeyId: String
        let hasSecretAccessKey: Bool
        let pathStyle: Bool
        let every: Int
        let keep: Int
    }

    struct Status: Decodable {
        var lastBackupAt: Double?
        var lastBackupSize: Int?
        var lastError: String?
    }

    var config: Config?
    let status: Status
}

private struct Copying: Decodable { let enabled: Bool }

struct Snapshots: Decodable {
    struct Item: Decodable, Identifiable {
        let key: String
        let size: Int

        var id: String { key }
    }

    let objects: [Item]
}

struct BackupSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Backups>("backups.get")
    /// Whether files are copied to the storage as well.
    @State private var copying = Loaded<Copying>("backups.copying")
    @State private var snapshots: [Snapshots.Item]?
    @State private var isEditing = false
    @State private var secured: Secured?

    private enum Secured: String, Identifiable {
        case password, key
        var id: String { rawValue }
    }

    var body: some View {
        SettingsForm(title: "Backups & Security", data: data) { backups in
            Section("Backups") {
                if let at = backups.status.lastBackupAt {
                    LabeledContent("Last backup", value: Date(timeIntervalSince1970: at).formatted(.relative(presentation: .named)))
                    if let size = backups.status.lastBackupSize { LabeledContent("Size", value: size.formatted(.byteCount(style: .file))) }
                }
                if let error = backups.status.lastError { Text(error).font(.footnote).foregroundStyle(.red) }
                if let config = backups.config {
                    LabeledContent("Bucket", value: config.bucket)
                    LabeledContent("Schedule", value: config.enabled ? BackupForm.name(config.every) : "Off")
                    if let isOn = copying.value?.enabled {
                        Toggle("Back Up Files", isOn: .init { isOn } set: { on in Task { await copying.run(server, "backups.setCopying", ["enabled": .flag(on)]) } }).disabled(copying.isBusy)
                    }
                    Button("Back Up Now") {
                        Task {
                            await data.run(server, "backups.run", within: 300)
                            await list()
                        }
                    }
                }
                Button(backups.config == nil ? "Set Up Backups" : "Edit") { isEditing = true }
                if backups.config != nil {
                    ConfirmButton(label: "Remove Setup", question: "Stop backing up and forget the storage keys? Backups already made stay.") { await data.run(server, "backups.disable") }
                }
            }
            if let snapshots, !snapshots.isEmpty {
                Section("Remote snapshots") {
                    ForEach(snapshots) { item in
                        LabeledContent { Text(item.size.formatted(.byteCount(style: .file))) } label: { Text(item.key.split(separator: "/").last.map(String.init) ?? item.key).font(.footnote.monospaced()) }
                    }
                }
            }
            Section("Security") {
                Button("Change Password") { secured = .password }
                Button("Change Encryption Key") { secured = .key }
            }
            .sheet(isPresented: $isEditing) {
                BackupForm(config: backups.config) {
                    await data.refresh(server)
                    await list()
                }
            }
        }
        .task { await list() }
        .task(id: server.revision("backups")) { await copying.refresh(server) }
        .sheet(item: $secured) { SecurityForm(isKey: $0 == .key) }
    }

    private func list() async {
        snapshots = try? await server.call("backups.list", as: Snapshots.self, within: 60).objects
    }
}

private struct BackupForm: View {
    let config: Backups.Config?
    let saved: () async -> Void
    @Environment(Server.self) private var server
    @State private var isOn: Bool
    @State private var endpoint: String
    @State private var region: String
    @State private var bucket: String
    @State private var prefix: String
    @State private var accessKey: String
    @State private var secret = ""
    @State private var every: Int
    @State private var keep: String
    @State private var pathStyle: Bool

    private static let schedules = [21600: "Every 6 hours", 43200: "Every 12 hours", 86400: "Daily", 604800: "Weekly"]

    static func name(_ seconds: Int) -> String { schedules[seconds] ?? "Every \(max(1, seconds / 3600))h" }

    init(config: Backups.Config?, saved: @escaping () async -> Void) {
        self.config = config
        self.saved = saved
        _isOn = State(initialValue: config?.enabled ?? true)
        _endpoint = State(initialValue: config?.endpoint ?? "")
        _region = State(initialValue: config?.region ?? "auto")
        _bucket = State(initialValue: config?.bucket ?? "")
        _prefix = State(initialValue: config?.prefix ?? "")
        _accessKey = State(initialValue: config?.accessKeyId ?? "")
        _every = State(initialValue: config?.every ?? 86400)
        _keep = State(initialValue: "\(config?.keep ?? 14)")
        _pathStyle = State(initialValue: config?.pathStyle ?? false)
    }

    private var canSave: Bool {
        !endpoint.trimmed.isEmpty && !bucket.trimmed.isEmpty && !accessKey.trimmed.isEmpty && (!secret.isEmpty || config?.hasSecretAccessKey == true) && (Int(keep) ?? 0) > 0
    }

    var body: some View {
        AddSheet(title: "Backups", button: "Save", canAdd: canSave) {
            var payload: [String: JSON] = [
                "enabled": .flag(isOn), "endpoint": .text(endpoint.trimmed), "region": .text(region.trimmed.isEmpty ? "auto" : region.trimmed),
                "bucket": .text(bucket.trimmed), "prefix": .text(prefix.trimmed), "accessKeyId": .text(accessKey.trimmed),
                "pathStyle": .flag(pathStyle), "every": .number(every), "keep": .number(Int(keep) ?? 14),
            ]
            if !secret.isEmpty { payload["secretAccessKey"] = .text(secret.trimmed) }
            try await server.run("backups.set", JSON.object(payload))
            await saved()
        } content: {
            Section {
                Toggle("Enabled", isOn: $isOn)
                Picker("Schedule", selection: $every) {
                    ForEach(Set(Self.schedules.keys).union([every]).sorted(), id: \.self) { Text(Self.name($0)) }
                }
                LabeledContent("Keep snapshots") { TextField("14", text: $keep).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
            }
            Section("Storage") {
                PlainField("Endpoint", text: $endpoint).keyboardType(.URL)
                PlainField("Region", text: $region)
                PlainField("Bucket", text: $bucket)
                PlainField("Prefix", text: $prefix)
                PlainField("Access key ID", text: $accessKey)
                PlainField(config?.hasSecretAccessKey == true ? "Secret access key (saved)" : "Secret access key", text: $secret, isSecret: true)
                Toggle("Path-style URLs", isOn: $pathStyle)
            }
        }
    }
}

/// Changes the password, or the key that everything secret on the server is encrypted with.
private struct SecurityForm: View {
    let isKey: Bool
    @Environment(Server.self) private var server
    @State private var current = ""
    @State private var next = ""
    @State private var again = ""

    var body: some View {
        AddSheet(title: isKey ? "Encryption Key" : "Password", button: "Change", canAdd: !current.isEmpty && !next.isEmpty && next == again) {
            if isKey {
                let _: Ignored = try await server.call("security.rekey", JSON.object(["currentKey": .text(current), "newKey": .text(next)]), within: 120)
            } else {
                try await server.run("security.setPassword", JSON.object(["currentPassword": .text(current), "newPassword": .text(next)]))
            }
        } content: {
            Section { PlainField(isKey ? "Current key" : "Current password", text: $current, isSecret: true) }
            Section {
                PlainField(isKey ? "New key" : "New password", text: $next, isSecret: true)
                PlainField("Repeat it", text: $again, isSecret: true)
                if !again.isEmpty, next != again { Text("These are not the same").font(.footnote).foregroundStyle(.red) }
            }
            if isKey { Text("Keep the new key somewhere safe. Without it, the server cannot be unlocked after a restart.").font(.footnote).foregroundStyle(.secondary) }
        }
    }
}
