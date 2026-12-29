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

/// The middle of the chat's header: what Blob-1 is doing, or else the model that answers. A tap
/// opens the choice of model, or the tasks while some run; holding it always opens the choice.
struct ModelPill: View {
    let main: Conversation
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var data = Loaded<Models>("models.get", keep: "models")
    @State private var isChoosing = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { now in
            let isThinking = main.typingUntil > now.date
            pill(now.date, isThinking)
                .onTapGesture { if main.tasks > 0, !isThinking, server.isConnected { navigator.go(to: .tasks) } else { isChoosing = true } }
                .onLongPressGesture { isChoosing = true }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(named: "Choose model") { isChoosing = true }
        }
        .task(id: server.revision("models")) { await data.refresh(server) }
        .sheet(isPresented: $isChoosing) { ModelSheet(data: data) }
    }

    private func pill(_ now: Date, _ isThinking: Bool) -> some View {
        HStack(spacing: 7) {
            if !server.isConnected {
                Text(server.isOffline ? "Offline" : "Connecting…").foregroundStyle(Color.secondary)
            } else if isThinking {
                Circle().fill(.brand).frame(width: 8, height: 8)
                Text(thinkingWord(now))
            } else if main.tasks > 0 {
                Circle().fill(.orange).frame(width: 8, height: 8)
                Text("\(main.tasks) task\(main.tasks == 1 ? "" : "s") running")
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
        .padding(.horizontal, 15)
        .frame(height: 40)
        .frame(maxWidth: 230)
        .contentShape(.capsule)
        .glassEffect(.regular.interactive(), in: .capsule)
    }
}

/// Chooses the main model: favourites and providers at the left, their models beside them, and
/// how hard the model thinks below.
struct ModelSheet: View {
    let data: Loaded<Models>
    @Environment(Server.self) private var server
    /// The provider listed, or nil for the favourites.
    @State private var provider: String?
    @State private var query = ""
    @AppStorage("favourite models") private var starred = ""

    private var favourites: Set<String> { Set(starred.split(separator: "\n").map(String.init)) }
    private var providers: [ModelProvider] { (data.value?.providers ?? []).filter { p in p.api != "decision" && p.models.contains(where: \.enabled) } }

    private var listed: [ModelSlot] {
        let all = data.value?.choices(isDecision: false) ?? []
        if !query.trimmed.isEmpty { return all.filter { "\($0.key) \(name($0))".localizedCaseInsensitiveContains(query.trimmed) } }
        return all.filter { provider == nil ? favourites.contains($0.key) : $0.provider == provider }
    }

    var body: some View {
        VStack(spacing: 0) {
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
                    if let slot = data.value?.main {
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
        .sensoryFeedback(.selection, trigger: data.value?.main)
        .onAppear {
            data.problem = ""
            // Starts where the model in use is.
            if let slot = data.value?.main, !favourites.contains(slot.key) { provider = slot.provider } else if favourites.isEmpty { provider = providers.first?.id }
        }
    }

    private var rail: some View {
        ScrollView {
            VStack(spacing: 8) {
                tile(nil, "Favourites") { Image(systemName: "star.fill").font(.title3) }
                ForEach(providers) { item in
                    tile(item.id, data.value?.provider(item.id) ?? item.title) { item.icon.frame(width: 24, height: 24) }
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
        let isUsed = slot.key == data.value?.main?.key
        let isStarred = favourites.contains(slot.key)
        return HStack(spacing: 4) {
            Button { choose(slot, data.value?.main?.reasoning ?? "medium") } label: {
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

    private func choose(_ slot: ModelSlot, _ effort: String) {
        Task { await data.run(server, "models.setMain", ["provider": .text(slot.provider), "model": .text(slot.model), "reasoning": .text(effort)]) }
    }
}
