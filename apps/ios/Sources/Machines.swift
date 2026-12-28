import SwiftUI

/// Another computer the agent may work on.
struct Machine: Decodable, Identifiable {
    let name: String
    let system: String
    let online: Bool
    let seenAt: Double
    var id: String { name }

    /// `Darwin arm64` as people call it.
    var kind: String { system.replacingOccurrences(of: "Darwin", with: "macOS") }
}

/// The agent's offer to connect one.
struct MachineAsk: Decodable, Identifiable {
    let id: String
    let reason: String
}

struct MachinePage: Decodable {
    var machines: [Machine] = []
    var asks: [MachineAsk] = []
}

/// The computers the agent may work on besides its server.
struct MachinesPlace: View {
    @Environment(Server.self) private var server
    @State private var machines: [Machine]?
    @State private var problem = ""
    @State private var isConnecting = false
    @State private var removing: Machine?

    var body: some View {
        NavigationStack {
            Group {
                if let machines, !machines.isEmpty {
                    List(machines) { machine in
                        row(machine).swipeActions { Button("Remove", systemImage: "trash") { removing = machine }.tint(.red) }
                    }
                } else if machines != nil {
                    ContentUnavailableView {
                        Label("No Machines Yet", systemImage: "laptopcomputer")
                    } actions: {
                        Button("Connect a Machine") { isConnecting = true }.buttonStyle(.borderedProminent)
                    }
                } else {
                    Waiting(problem: problem, look: .list)
                }
            }
            .navigationTitle("Machines")
            .navigationSubtitle(server.isOffline ? "Offline" : "")
            .toolbar {
                MenuButton()
                ToolbarItem(placement: .primaryAction) { Button("Connect a Machine", systemImage: "plus") { isConnecting = true } }
            }
        }
        .task(id: server.revision) { await load() }
        .sheet(isPresented: $isConnecting) { ConnectSheet(ask: nil, done: load) }
        .confirmationDialog("Remove \(removing?.name ?? "")?", isPresented: .init { removing != nil } set: { if !$0 { removing = nil } }, titleVisibility: .visible, presenting: removing) { machine in
            Button("Remove", role: .destructive) { remove(machine) }
        } message: { _ in Text("The agent can no longer work on it. What runs there now ends.") }
        .alert("Couldn't Remove It", isPresented: .init { machines != nil && !problem.isEmpty } set: { if !$0 { problem = "" } }) { Button("OK") {} } message: { Text(problem) }
    }

    private func row(_ machine: Machine) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "laptopcomputer").foregroundStyle(.secondary).frame(width: 26)
            VStack(alignment: .leading, spacing: 3) {
                Text(machine.name).fontWeight(.medium)
                HStack(spacing: 6) {
                    Circle().fill(machine.online ? .green : Color(.tertiaryLabel)).frame(width: 7, height: 7)
                    Text(machine.online ? "Online" : "Offline since \(seen(machine.seenAt))")
                    if !machine.kind.isEmpty { Text("· \(machine.kind)") }
                }
                .font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func seen(_ at: Double) -> String {
        let date = Date(timeIntervalSince1970: at)
        return Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.month().day())
    }

    private func load() async {
        do { machines = try await server.call("machines.list", as: MachinePage.self).machines } catch { if machines == nil { problem = error.localizedDescription } }
    }

    private func remove(_ machine: Machine) {
        Task {
            do { try await server.run("machines.remove", JSON.object(["name": .text(machine.name)])) } catch { problem = error.localizedDescription }
            await load()
        }
    }
}

/// The command that connects a computer, until one has joined. `ask` is the agent's offer it answers.
struct ConnectSheet: View {
    private struct Made: Decodable {
        let command: String
        let expiresAt: Double
    }

    let ask: MachineAsk?
    let done: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var close
    @State private var made: Made?
    @State private var isOld = false
    /// The machines there were before.
    @State private var known: Set<String>?
    @State private var joined: String?
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Form {
                if let joined {
                    Section { Label("\(joined) is connected", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                } else {
                    if let ask, !ask.reason.isEmpty { Section { Text(ask.reason).foregroundStyle(.secondary) } }
                    Section {
                        if let made {
                            Text(made.command).font(.footnote.monospaced()).foregroundStyle(isOld ? .secondary : .primary).textSelection(.enabled)
                            if isOld {
                                Button("New Command", systemImage: "arrow.clockwise") { Task { await start() } }
                            } else {
                                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = made.command }
                                ShareLink(item: made.command)
                            }
                        } else if problem.isEmpty {
                            Bar(width: 260)
                        } else {
                            Button("Try Again", systemImage: "arrow.clockwise") { Task { await start() } }
                        }
                    } footer: {
                        Text(!problem.isEmpty ? problem : isOld ? "This command is too old." : "Run it on the other computer within 10 minutes. The agent can then do there whatever you can.")
                    }
                    if let ask { Section { Button("Dismiss", role: .destructive) { dismiss(ask) } } }
                }
            }
            .navigationTitle("Connect a Machine").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { close() } } }
        }
        .presentationDetents([.medium, .large])
        .task { await start() }
        .task(id: server.revision) { await look() }
        .task(id: made?.expiresAt) {
            guard let made else { return }
            try? await Task.sleep(for: .seconds(max(0, made.expiresAt - Date.now.timeIntervalSince1970)))
            if !Task.isCancelled { isOld = true }
        }
    }

    private func start() async {
        problem = ""
        isOld = false
        made = nil
        var request: [String: JSON] = ["url": .text(server.address)]
        if let ask { request["ask"] = .text(ask.id) }
        do { made = try await server.call("machines.startCode", JSON.object(request), as: Made.self) } catch { problem = error.localizedDescription }
    }

    /// Sees whether a machine has joined.
    private func look() async {
        guard let names = try? await server.call("machines.list", as: MachinePage.self).machines.map(\.name) else { return }
        guard let known else { return known = Set(names) }
        guard let name = names.first(where: { !known.contains($0) }) else { return }
        joined = name
        await done()
    }

    private func dismiss(_ ask: MachineAsk) {
        Task {
            do {
                try await server.run("machines.dismiss", JSON.object(["id": .text(ask.id)]))
                await done()
                close()
            } catch { problem = error.localizedDescription }
        }
    }
}
