import SwiftUI

/// Words for the wait, the same as in the web app.
private let thinkingWords = [
    "Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming", "Befuddling", "Billowing", "Blanching", "Bloviating",
    "Boogieing", "Boondoggling", "Booping", "Bootstrapping", "Brewing", "Bunning", "Burrowing", "Calculating", "Cascading", "Catapulting",
    "Cerebrating", "Channeling", "Choreographing", "Churning", "Cogitating", "Combobulating", "Composing", "Concocting", "Considering",
    "Contemplating", "Cooking", "Crafting", "Crunching", "Crystallizing", "Cultivating", "Deciphering", "Deliberating", "Determining",
    "Dilly-dallying", "Discombobulating", "Doodling", "Drizzling", "Ebbing", "Effecting", "Elucidating", "Embellishing", "Enchanting",
    "Envisioning", "Fermenting", "Fiddle-faddling", "Finagling", "Flambéing", "Flibbertigibbeting", "Flummoxing", "Fluttering", "Forging",
    "Forming", "Frolicking", "Frosting", "Gallivanting", "Galloping", "Garnishing", "Germinating", "Gesticulating", "Gitifying", "Grooving",
    "Gusting", "Harmonizing", "Hatching", "Herding", "Honking", "Hullaballooing", "Hyperspacing", "Ideating", "Imagining", "Improvising",
    "Incubating", "Inferring", "Infusing", "Ionizing", "Jitterbugging", "Julienning", "Kerfuffling", "Kneading", "Leavening", "Levitating",
    "Manifesting", "Marinating", "Meandering", "Metamorphosing", "Misting", "Moonwalking", "Moseying", "Mulling", "Mustering", "Nebulizing",
    "Newspapering", "Noodling", "Nucleating", "Orbiting", "Orchestrating", "Osmosing", "Perambulating", "Percolating", "Perusing",
    "Philosophizing", "Photosynthesizing", "Polishing", "Pollinating", "Pondering", "Pontificating", "Pouncing", "Precipitating",
    "Prestidigitating", "Proofing", "Puttering", "Puzzling", "Quantumizing", "Razzle-dazzling", "Razzmatazzing", "Recombobulating",
    "Reticulating", "Roosting", "Ruminating", "Sautéing", "Schlepping", "Scurrying", "Seasoning", "Shenaniganing", "Shimmying", "Simmering",
    "Skedaddling", "Sketching", "Slithering", "Smooshing", "Sock-hopping", "Spelunking", "Spinning", "Sprouting", "Stewing", "Sublimating",
    "Swirling", "Swooping", "Symbioting", "Synthesizing", "Tempering", "Thundering", "Tinkering", "Tomfoolering", "Topsy-turvying",
    "Transfiguring", "Transmuting", "Twisting", "Undulating", "Unfurling", "Unraveling", "Vibing", "Waddling", "Wandering", "Warping",
    "Whatchamacalliting", "Whirlpooling", "Whirring", "Wibbling", "Wrangling", "Zesting", "Zigzagging",
]

/// The word for now. It changes every three seconds, to one far down the list.
func thinkingWord(_ now: Date) -> String {
    thinkingWords[Int(now.timeIntervalSince1970 / 3) * 37 % thinkingWords.count] + "…"
}

/// Under the face in the chat's header: the model that answers, or in a thread its title. A tap opens the choice of the model.
struct ModelPill: View {
    var title: String?
    @Environment(Server.self) private var server
    @State private var data = Loaded<Models>("models.get", keep: "models")
    @State private var isChoosing = false

    var body: some View {
        Button { isChoosing = true } label: { pill }
            .buttonStyle(.plain)
            .glassEffect(.regular.interactive(), in: .capsule)
        .task(id: server.revision("models")) { await data.refresh(server) }
        .sheet(isPresented: $isChoosing) { ModelSheet(data: data) }
    }

    private var pill: some View {
        HStack(spacing: 6) {
            if !server.isConnected {
                Text(server.isOffline ? "Offline" : "Connecting…").foregroundStyle(Color.secondary)
            } else if let title {
                Text(title).truncationMode(.tail)
                Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(Color.secondary)
            } else {
                Text(data.value.flatMap { models in models.main.map(models.name) } ?? "Choose a model").truncationMode(.middle)
                if let effort = data.value?.main?.reasoning, effort != "off" {
                    Text(efforts.first { $0.0 == effort }?.1 ?? effort).foregroundStyle(Color.secondary).layoutPriority(1)
                }
                Image(systemName: "chevron.down").font(.caption2.weight(.bold)).foregroundStyle(Color.secondary)
            }
        }
        .font(.subheadline.weight(.semibold))
        .lineLimit(1)
        .foregroundStyle(Color.primary)
        .padding(.horizontal, 13)
        .frame(height: 32)
        .contentShape(.capsule)
    }
}

/// Chooses the model for a role: favourites and providers at the left, their models beside them, and
/// how hard the model thinks below.
struct ModelSheet: View {
    let data: Loaded<Models>
    var role = ModelRole.main
    /// Not in the chat, where there is only one model to choose.
    var isTitled = false
    @Environment(Server.self) private var server
    /// The provider listed, or nil for the favourites.
    @State private var provider: String?
    @State private var query = ""
    @AppStorage("favourite models") private var starred = ""

    private var chosen: ModelSlot? { data.value?[keyPath: role.slot] }
    private var favourites: Set<String> { Set(starred.split(separator: "\n").map(String.init)) }
    private var providers: [ModelProvider] { (data.value?.providers ?? []).filter { p in (p.api == "decision") == role.isDecision && p.models.contains(where: \.enabled) } }

    private var listed: [ModelSlot] {
        let all = data.value?.choices(isDecision: role.isDecision) ?? []
        if !query.trimmed.isEmpty { return all.filter { "\($0.key) \(name($0))".localizedCaseInsensitiveContains(query.trimmed) } }
        return all.filter { provider == nil ? favourites.contains($0.key) : $0.provider == provider }
    }

    var body: some View {
        VStack(spacing: 0) {
            if isTitled { Text(role.name).font(.headline).padding(.bottom, 12) }
            if let none = data.value.flatMap(role.none) { noModel(none) }
            HStack(spacing: 0) {
                rail
                Divider()
                VStack(alignment: .leading, spacing: 0) {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            Text(!query.trimmed.isEmpty ? "Results" : provider.map { data.value?.provider($0) ?? $0 } ?? "Favourites")
                                .font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.bottom, 6)
                            ForEach(listed, id: \.key, content: row)
                            if listed.isEmpty {
                                Text(!query.trimmed.isEmpty ? "No models found" : provider == nil ? "No favourites yet" : "No models").foregroundStyle(.secondary).padding(12)
                            }
                        }
                        .padding(.vertical, 8)
                    }
                    if role.effort != nil, let slot = chosen {
                        Text("Options").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.vertical, 8)
                        HStack {
                            Text("Reasoning")
                            Spacer()
                            Picker("Reasoning", selection: .init { slot.reasoning ?? "off" } set: { choose(slot, $0) }) {
                                ForEach(efforts, id: \.0) { Text($0.1).tag($0.0) }
                            }
                            .labelsHidden()
                        }
                        .padding(.leading, 14).padding(.trailing, 4).padding(.vertical, 6)
                        .background(Color(.secondarySystemFill), in: .rect(cornerRadius: 16))
                    }
                    if !data.problem.isEmpty { Text(data.problem).font(.footnote).foregroundStyle(.red).padding(12) }
                }
                .padding(.horizontal, 10)
            }
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                PlainField("Find a model", text: $query).submitLabel(.done)
                if !query.isEmpty { Button("Clear", systemImage: "xmark.circle.fill") { query = "" }.labelStyle(.iconOnly).foregroundStyle(Color.secondary) }
            }
            .padding(.horizontal, 18).frame(height: 50)
            .glassEffect(.regular.interactive(), in: .capsule)
            .padding(.horizontal, 24).padding(.top, 12).padding(.bottom, 8)
        }
        .padding(.top, 22)
        .overlay { if data.value == nil { Waiting(problem: data.loadProblem) } }
        .presentationDetents([.fraction(0.72), .large])
        .presentationDragIndicator(.visible)
        .sensoryFeedback(.selection, trigger: chosen)
        .onAppear {
            data.problem = ""
            // Starts where the model in use is.
            if let slot = chosen, !favourites.contains(slot.key) { provider = slot.provider } else if favourites.isEmpty { provider = providers.first?.id }
        }
    }

    private var rail: some View {
        ScrollView {
            VStack(spacing: 8) {
                tile(nil, "Favourites") { Image(systemName: "star.fill").font(.title3) }
                ForEach(providers) { item in
                    tile(item.id, data.value?.provider(item.id) ?? item.title) { data.value?.icon(item).frame(width: 24, height: 24) }
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
        .frame(width: 64)
    }

    private func tile(_ id: String?, _ name: String, @ViewBuilder _ mark: () -> some View) -> some View {
        let isOn = query.trimmed.isEmpty && provider == id
        return Button { (provider, query) = (id, "") } label: {
            mark().foregroundStyle(isOn ? Color.brand : .secondary).frame(width: 48, height: 48)
                .background(isOn ? Color.brand.opacity(0.14) : .clear, in: .rect(cornerRadius: 14)).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    private func row(_ slot: ModelSlot) -> some View {
        let isUsed = slot.key == chosen?.key
        let isStarred = favourites.contains(slot.key)
        return HStack(spacing: 4) {
            Button { choose(slot, chosen?.reasoning ?? role.effort) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name(slot)).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                        // Under its own provider the name is enough.
                        if provider == nil || !query.trimmed.isEmpty { Text(data.value?.provider(slot.provider) ?? slot.provider).font(.caption).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 4)
                    if isUsed { Image(systemName: "checkmark").fontWeight(.semibold) }
                }
                .padding(.leading, 12).frame(minHeight: 48).contentShape(.rect)
            }
            .accessibilityAddTraits(isUsed ? .isSelected : [])
            Button {
                starred = favourites.symmetricDifference([slot.key]).sorted().joined(separator: "\n")
            } label: {
                Image(systemName: isStarred ? "star.fill" : "star").foregroundStyle(.brand).frame(width: 44, height: 48).contentShape(.rect)
            }
            .accessibilityLabel(isStarred ? "Remove from favourites" : "Add to favourites")
        }
        .buttonStyle(.plain)
        .background(isUsed ? Color.brand.opacity(0.14) : .clear, in: .rect(cornerRadius: 14))
    }

    private func name(_ slot: ModelSlot) -> String { data.value?.name(slot) ?? slot.model }

    private func noModel(_ label: String) -> some View {
        Button { Task { await data.run(server, role.method) } } label: {
            HStack {
                Text(label).fontWeight(.medium)
                Spacer()
                if chosen == nil { Image(systemName: "checkmark").fontWeight(.semibold) }
            }
            .padding(.horizontal, 16).frame(height: 48)
            .background(chosen == nil ? Color.brand.opacity(0.14) : Color(.secondarySystemFill), in: .rect(cornerRadius: 16))
            .contentShape(.rect)
        }
        .buttonStyle(.plain).padding(.horizontal, 16).padding(.bottom, 12)
    }

    private func choose(_ slot: ModelSlot, _ effort: String?) {
        var payload: [String: JSON] = ["provider": .text(slot.provider), "model": .text(slot.model)]
        if let effort { payload["reasoning"] = .text(effort) }
        Task { await data.run(server, role.method, .object(payload)) }
    }
}
