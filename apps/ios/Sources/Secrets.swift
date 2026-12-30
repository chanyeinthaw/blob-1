import SwiftUI

/// Values the agent asks for, answered together.
struct SecretAsk: Decodable, Identifiable {
    struct Field: Decodable, Identifiable {
        let name: String
        let label: String
        let placeholder: String
        let hidden: Bool
        let optional: Bool
        var id: String { name }
    }

    let id: String
    let title: String
    let reason: String
    let url: String
    let fields: [Field]
}

/// A secret the agent handed over, which opens once.
struct SecretShare: Decodable, Identifiable {
    let id: String
    let title: String
    let expiresAt: Double
}

func minutesLeft(_ end: Double) -> String {
    let minutes = max(1, Int(((end - Date.now.timeIntervalSince1970) / 60).rounded(.up)))
    return minutes == 1 ? "1 minute left" : "\(minutes) minutes left"
}

/// What waits for the owner, over the composer of the main chat and of threads.
struct OwnerPills: View {
    private struct Cards: Decodable {
        var asks: [SecretAsk] = []
        var shares: [SecretShare] = []
    }

    @Environment(Server.self) private var server
    @State private var cards = Cards()
    @State private var ask: SecretAsk?
    @State private var share: SecretShare?
    @State private var browser: BrowserAsks?
    @State private var page: BrowserAsk?
    @State private var machines: [MachineAsk] = []
    @State private var machine: MachineAsk?
    /// What was typed, by request and name, so that a form put aside keeps it.
    @State private var typed: [String: [String: String]] = [:]

    var body: some View {
        // Always there, because a view without content would not load anything.
        VStack(spacing: 0) {
            if !cards.asks.isEmpty || !cards.shares.isEmpty || browser?.isEmpty == false || !machines.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(cards.asks) { item in
                            Button { ask = item } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "key").foregroundStyle(.brand)
                                    Text(item.title).lineLimit(1)
                                    Text(item.fields.count, format: .number).fontWeight(.semibold).foregroundStyle(.brand)
                                }
                                .padding(.horizontal, 12).frame(minHeight: 34)
                            }
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }
                        ForEach(cards.shares) { item in
                            HStack(spacing: 0) {
                                Button { share = item } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "eye").foregroundStyle(.brand)
                                        Text(item.title).lineLimit(1)
                                    }
                                    .padding(.leading, 12).frame(minHeight: 34)
                                }
                                Button("Dismiss \(item.title)", systemImage: "xmark") { Task { await dismiss(item) } }
                                    .labelStyle(.iconOnly).font(.caption).foregroundStyle(.secondary).frame(width: 34, height: 34).contentShape(.rect)
                            }
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }
                        ForEach(machines) { item in
                            Button { machine = item } label: {
                                HStack(spacing: 6) {
                                    Icon(name: "devices", style: .line, side: 18).foregroundStyle(.brand)
                                    Text("Connect a Device").lineLimit(1)
                                }
                                .padding(.horizontal, 12).frame(minHeight: 34)
                            }
                            .glassEffect(.regular.interactive(), in: .capsule)
                        }
                        if let browser { BrowserPills(data: browser) { page = $0 } answer: { ask, yes in Task { await answer(ask, yes) } } }
                    }
                    .font(.footnote).buttonStyle(.plain)
                    .padding(.horizontal, 12).padding(.bottom, 8)
                }
                .scrollIndicators(.hidden).scrollClipDisabled()
            }
        }
        .task(id: server.revision("secrets")) { await loadCards() }
        .task(id: server.revision("browser")) { await loadBrowser() }
        .task(id: server.revision("machines")) { await loadMachines() }
        .sheet(item: $ask) { item in
            AskSheet(ask: item, values: .init { typed[item.id] ?? [:] } set: { typed[item.id] = $0 }) {
                typed[item.id] = nil
                await loadCards()
            }
        }
        .sheet(item: $share) { ShareSheet(share: $0, done: loadCards) }
        .sheet(item: $machine) { ConnectSheet(ask: $0, done: loadMachines) }
        .fullScreenCover(item: $page) { BrowserScreen(ask: $0, done: loadBrowser) }
    }

    // A server from before one of these calls has none to show.
    private func loadCards() async { if let fresh = try? await server.call("secrets.cards", as: Cards.self) { cards = fresh } }
    private func loadBrowser() async { if let fresh = try? await server.call("browser.asks", as: BrowserAsks.self) { browser = fresh } }
    private func loadMachines() async { if let fresh = try? await server.call("machines.list", as: MachinePage.self) { machines = fresh.asks } }

    private func answer(_ ask: BrowserAsk, _ yes: Bool) async {
        try? await server.run("browser.answer", JSON.object(["id": .text(ask.id), "yes": .flag(yes)]))
        await loadBrowser()
    }

    private func dismiss(_ item: SecretShare) async {
        try? await server.run("secrets.dismiss", JSON.object(["id": .text(item.id)]))
        await loadCards()
    }
}

/// The form of one request. Swiping it down only puts it aside.
private struct AskSheet: View {
    let ask: SecretAsk
    @Binding var values: [String: String]
    let done: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var close
    @State private var isBusy = false
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Form {
                if !ask.reason.isEmpty { Section { Text(ask.reason).foregroundStyle(.secondary) } }
                ForEach(ask.fields) { field in
                    Section {
                        PlainField(field.placeholder, text: .init { values[field.name] ?? "" } set: { values[field.name] = $0 }, isSecret: field.hidden)
                    } header: {
                        Text((field.label.isEmpty ? field.name : field.label) + (field.optional ? " (optional)" : ""))
                    }
                }
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
                if let url = URL(string: ask.url), let host = url.host() { Section { Link(destination: url) { Label("Open \(host)", systemImage: "arrow.up.right") } } }
                Section { Button("Dismiss", role: .destructive) { send("secrets.dismiss", ["id": .text(ask.id)]) } }
            }
            .navigationTitle(ask.title).navigationBarTitleDisplayMode(.inline)
            .disabled(isBusy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Minimize", systemImage: "chevron.down") { close() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { send("secrets.answer", ["id": .text(ask.id), "values": .object(values.mapValues { .text($0) })]) }
                        .disabled(isBusy || !ask.fields.allSatisfy { $0.optional || !(values[$0.name] ?? "").isEmpty })
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func send(_ method: String, _ payload: [String: JSON]) {
        isBusy = true
        Task {
            defer { isBusy = false }
            do {
                try await server.run(method, JSON.object(payload))
                await done()
                close()
            } catch { problem = error.localizedDescription }
        }
    }
}

private struct ShareSheet: View {
    private struct Shown: Decodable { let value: String }

    let share: SecretShare
    let done: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var close
    @State private var value: String?
    @State private var isBusy = false
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Form {
                if let value {
                    Section { CopyRow(text: value) }
                } else {
                    Section {
                        Button("Show", systemImage: "eye") { act { value = try await take() } }
                        Button("Copy", systemImage: "doc.on.doc") {
                            act {
                                UIPasteboard.general.string = try await take()
                                close()
                            }
                        }
                    } footer: {
                        Text(problem.isEmpty ? "Opens once. \(minutesLeft(share.expiresAt))." : problem)
                    }
                    Section {
                        Button("Dismiss", role: .destructive) {
                            act {
                                try await server.run("secrets.dismiss", JSON.object(["id": .text(share.id)]))
                                close()
                            }
                        }
                    }
                }
            }
            .disabled(isBusy)
            .navigationTitle(share.title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: value == nil ? "chevron.down" : "xmark") { close() } } }
        }
        .presentationDetents([.medium])
    }

    private func take() async throws -> String {
        try await server.call("secrets.show", JSON.object(["id": .text(share.id)]), as: Shown.self).value
    }

    private func act(_ change: @escaping () async throws -> Void) {
        isBusy = true
        Task {
            defer { isBusy = false }
            do { try await change() } catch { problem = error.localizedDescription }
            await done()
        }
    }
}
