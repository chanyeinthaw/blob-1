import SwiftUI

/// Another computer the agent may work on.
struct Machine: Decodable, Identifiable {
    let name: String
    let system: String
    let version: String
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

/// One place the agent works at. The server's `name` is empty.
private struct WorkPlace: Identifiable, Equatable {
    let name: String
    let label: String
    let about: String
    let isOnline: Bool
    let state: String
    var id: String { name }

    init(_ machine: Machine) {
        name = machine.name
        label = machine.name
        about = [machine.kind, machine.version].filter { !$0.isEmpty }.joined(separator: " · ")
        isOnline = machine.online
        state = machine.online ? "Online" : "Offline since \(Self.seen(machine.seenAt))"
    }

    init(server address: String) {
        name = ""
        label = URL(string: address)?.host() ?? "Server"
        about = "Server"
        isOnline = true
        state = "Online"
    }

    private static func seen(_ at: Double) -> String {
        let date = Date(timeIntervalSince1970: at)
        return Calendar.current.isDateInToday(date) ? date.formatted(date: .omitted, time: .shortened) : date.formatted(.dateTime.month().day())
    }
}

private struct StateLabel: View {
    let place: WorkPlace

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(place.isOnline ? .green : Color(.tertiaryLabel)).frame(width: 7, height: 7)
            Text(place.state)
        }
        .foregroundStyle(Color.secondary)
    }
}

/// Where the agent can work: its server and the computers connected to it.
struct MachinesPlace: View {
    @Environment(Server.self) private var server
    @State private var machines: [Machine]?
    @State private var problem = ""
    @State private var isConnecting = false
    @State private var open: WorkPlace?

    var body: some View {
        List(machines.map { [WorkPlace(server: server.address)] + $0.map { WorkPlace($0) } } ?? []) { place in
            Button { open = place } label: { row(place) }.foregroundStyle(Color.primary).cardRows()
        }
        .onPage()
        .refreshable { await load() }
        .overlay { if machines == nil { Waiting(problem: problem, look: .list) } }
        .aboveTabs()
        .navigationTitle("Devices")
        .navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(server.isOffline ? "Offline" : "")
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button("Connect a Device", systemImage: "plus") { isConnecting = true }.tint(Color.primary) }
        }
        .task(id: server.revision("machines")) { await load() }
        .sheet(isPresented: $isConnecting) { ConnectSheet(ask: nil, done: load) }
        .sheet(item: $open) { MachineSheet(place: $0, done: load) }
    }

    private func row(_ place: WorkPlace) -> some View {
        HStack(spacing: 12) {
            Icon(name: place.name.isEmpty ? "server" : "laptop", side: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(place.label).foregroundStyle(place.isOnline ? Color.primary : Color.secondary)
                StateLabel(place: place).font(.footnote)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel))
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
    }

    private func load() async {
        do { machines = try await server.call("machines.list", as: MachinePage.self).machines } catch { problem = error.localizedDescription }
    }
}

/// One machine: how it is, and what the agent does and did there.
private struct MachineSheet: View {
    let place: WorkPlace
    let done: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var close
    @State private var tasks: [RunningTask]?
    @State private var loadedAt = Date.now
    @State private var problem = ""
    @State private var isRemoving = false
    @State private var opened: RunningTask?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("Status") { StateLabel(place: place) }
                    if !place.about.isEmpty { LabeledContent("System", value: place.about) }
                }
                if let tasks, !tasks.isEmpty {
                    TaskSections(tasks: tasks, loadedAt: loadedAt, refresh: refresh, opened: $opened)
                } else if tasks != nil {
                    Section { Label("No Tasks Here Yet", systemImage: "checklist").foregroundStyle(.secondary) }
                } else if problem.isEmpty {
                    Section { Bar(width: 220) }
                }
                if !problem.isEmpty { Section { Text(problem).foregroundStyle(.red) } }
                if !place.name.isEmpty { Section { Button("Remove", role: .destructive) { isRemoving = true } } }
            }
            .sheet(item: $opened) { JobSheet(job: $0) }
            .navigationTitle(place.label).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { close() } } }
            .confirmationDialog("Remove \(place.label)?", isPresented: $isRemoving, titleVisibility: .visible) {
                Button("Remove", role: .destructive) { remove() }
            } message: { Text("The agent can no longer work on it. What runs there now ends.") }
        }
        .presentationDetents([.medium, .large])
        .task {
            // Steps and tokens move without the server saying so.
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func refresh() async {
        do {
            tasks = try await server.call("machines.tasks", JSON.object(["name": .text(place.name)]), as: TaskList.self).tasks
            loadedAt = .now
            problem = ""
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }

    private func remove() {
        Task {
            do {
                try await server.run("machines.remove", JSON.object(["name": .text(place.name)]))
                await done()
                close()
            } catch { problem = error.localizedDescription }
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
                    } header: {
                        Text("Run this in its terminal")
                    } footer: {
                        if !problem.isEmpty {
                            Text(problem)
                        } else if isOld {
                            Text("This command is too old")
                        } else if let made {
                            Text("Waiting for it · \(Text(timerInterval: Date.now...max(Date.now, Date(timeIntervalSince1970: made.expiresAt))))").monospacedDigit()
                        }
                    }
                    if let ask { Section { Button("Dismiss", role: .destructive) { dismiss(ask) } } }
                }
            }
            .navigationTitle("Connect a Device").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { close() } } }
        }
        .presentationDetents([.medium, .large])
        .task { await start() }
        .task(id: server.revision("machines")) { await look() }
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
