import SwiftUI

/// What the browser needs from the owner: a yes to install it, or a hand on a page.
struct BrowserAsk: Decodable, Identifiable {
    let id: String
    let kind: String
    let title: String
    let host: String
}

struct BrowserInstall: Decodable {
    let stage: String
    let done: Double
    let total: Double
    let error: String

    var progress: String? {
        switch stage {
        case "unpacking": "Installing browser"
        case "downloading": total > 0 ? "Downloading browser \((done / total).formatted(.percent.precision(.fractionLength(0))))" : "Downloading browser"
        default: nil
        }
    }
}

struct BrowserAsks: Decodable {
    let asks: [BrowserAsk]
    let install: BrowserInstall
    let size: String

    var isEmpty: Bool { asks.isEmpty && install.progress == nil }
}

/// The browser's pills over the composer of the main chat.
struct BrowserPills: View {
    let data: BrowserAsks
    let open: (BrowserAsk) -> Void
    let answer: (BrowserAsk, Bool) -> Void

    var body: some View {
        ForEach(data.asks) { ask in
            if ask.kind == "handoff" {
                Button { open(ask) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "globe").foregroundStyle(.brand)
                        Text(ask.title).lineLimit(1)
                    }
                    .padding(.horizontal, 12).frame(minHeight: 34)
                }
                .glassEffect(.regular.interactive(), in: .capsule)
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "globe").foregroundStyle(.brand)
                    Text(ask.title).lineLimit(1)
                    Text(data.size).foregroundStyle(.secondary)
                    HStack(spacing: 0) {
                        Button("Install", systemImage: "checkmark") { answer(ask, true) }.foregroundStyle(.brand).frame(width: 34, height: 34).contentShape(.rect)
                        Button("Do Not Install", systemImage: "xmark") { answer(ask, false) }.foregroundStyle(.secondary).frame(width: 34, height: 34).contentShape(.rect)
                    }
                    .labelStyle(.iconOnly)
                }
                .padding(.leading, 12)
                .glassEffect(.regular, in: .capsule)
            }
        }
        if let progress = data.install.progress {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down.circle").foregroundStyle(.brand)
                Text(progress).monospacedDigit().foregroundStyle(.secondary)
            }
            .padding(.horizontal, 12).frame(minHeight: 34)
            .glassEffect(.regular, in: .capsule)
        }
    }
}

/// A page the agent handed over, on the whole screen.
struct BrowserScreen: View {
    let ask: BrowserAsk
    let done: () async -> Void
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var close
    @State private var link = PageLink()
    @State private var isBusy = false
    @State private var problem = ""

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .bottom) {
                PageStageView(link: link).ignoresSafeArea(.container, edges: .bottom)
                if link.isTaken { taken }
                if !link.isTyping { floating }
            }
            if link.isTyping { keys }
        }
        .background(Color(.systemBackground))
        .task { link.open(server, ask.id) }
        .onDisappear { link.close() }
        .onChange(of: link.isOver) { _, isOver in if isOver { close() } }
        .sheet(isPresented: .init { link.list != nil } set: { if !$0 { link.list = nil } }) { if let list = link.list { choices(list) } }
        .alert(link.question?.message ?? "", isPresented: .init { link.question != nil } set: { _ in }) {
            if link.question?.kind == "prompt" { TextField("", text: $link.answer) }
            Button("OK") { link.reply(true) }
            if link.question?.kind != "alert" { Button("Cancel", role: .cancel) { link.reply(false) } }
        }
        .alert("Something went wrong", isPresented: .init { !problem.isEmpty } set: { if !$0 { problem = "" } }) { Button("OK") {} } message: { Text(problem) }
    }

    /// What floats over the page: a bar, which grows into a trackpad and shrinks while one reads on.
    private var floating: some View {
        let isPad = link.mode == .pad && !link.isTaken
        return Group {
            if link.isShrunk {
                Button { link.isShrunk = false } label: { address.padding(.horizontal, 14).frame(minHeight: 30) }
                    .foregroundStyle(.secondary)
                    .glassEffect(.regular.interactive(), in: .capsule)
            } else {
                VStack(spacing: 8) {
                    if isPad { TrackpadView(link: link).frame(height: 190).background(.quaternary, in: .rect(cornerRadius: 24)) }
                    bar(isPad ? .identity : .regular.interactive())
                }
                .padding(isPad ? 8 : 0)
                .glassEffect(isPad ? .regular : .identity, in: .rect(cornerRadius: 32))
            }
        }
        .disabled(isBusy)
        .padding(.horizontal, 12)
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { link.stage.coverTop = $0 - 8 }
        .onDisappear { link.stage.coverTop = nil }
        .animation(.snappy, value: link.mode)
        .animation(.snappy, value: link.isShrunk)
    }

    private var address: some View {
        Label(link.host.isEmpty ? ask.host : link.host, systemImage: "lock.fill").labelStyle(.titleAndIcon).labelIconToTitleSpacing(3).font(.caption).lineLimit(1)
    }

    private func bar(_ glass: Glass) -> some View {
        HStack(spacing: 8) {
            Button("Minimize", systemImage: "chevron.down") { close() }.frame(width: 48, height: 48).contentShape(.circle).glassEffect(glass, in: .circle)
            Menu {
                Button("Back", systemImage: "chevron.left") { link.send("go", ["to": "back"]) }
                Button("Reload", systemImage: "arrow.clockwise") { link.send("go", ["to": "reload"]) }
                Picker("Page Size", systemImage: "rectangle.on.rectangle", selection: $link.isWide) {
                    Text("Phone").tag(false)
                    Text("Desktop").tag(true)
                }
                .pickerStyle(.menu)
                Button("Keyboard", systemImage: "keyboard") { link.stage.openKeyboard() }
                Button("Dismiss", systemImage: "xmark", role: .destructive) { send(false) }
            } label: {
                VStack(spacing: 0) {
                    Text(ask.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                    address.foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 48).contentShape(.capsule)
            }
            .glassEffect(glass, in: .capsule)
            Button("Trackpad", systemImage: "rectangle.and.hand.point.up.left") { link.mode = link.mode == .pad ? .touch : .pad }
                .foregroundStyle(link.mode == .pad ? AnyShapeStyle(.brand) : AnyShapeStyle(.primary))
                .frame(width: 48, height: 48).contentShape(.circle).glassEffect(glass, in: .circle)
                .accessibilityAddTraits(link.mode == .pad ? .isSelected : [])
            Button("Done", systemImage: "checkmark") { send(true) }
                .foregroundStyle(.white).frame(width: 48, height: 48).background(.brand, in: .circle).contentShape(.circle)
        }
        .labelStyle(.iconOnly).font(.headline).foregroundStyle(Color.primary).buttonStyle(.plain)
    }

    private var keys: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                Button("Paste") { link.paste() }
                key("Tab", "Tab")
                key("Esc", "Escape")
                Button("⌘") { link.isCommand.toggle() }.tint(link.isCommand ? .brand : nil).accessibilityLabel("Command").accessibilityAddTraits(link.isCommand ? .isSelected : [])
                key("←", "ArrowLeft")
                key("→", "ArrowRight")
                key("↑", "ArrowUp")
                key("↓", "ArrowDown")
            }
            .buttonStyle(.bordered).font(.footnote.weight(.medium))
            .padding(.horizontal, 10).padding(.vertical, 7)
        }
        .scrollIndicators(.hidden)
        .overlay(alignment: .trailing) {
            Button("Hide Keyboard", systemImage: "keyboard.chevron.compact.down") { link.stage.resignFirstResponder() }
                .labelStyle(.iconOnly).frame(width: 44, height: 44).background(Color(.systemBackground))
        }
    }

    private func key(_ label: String, _ name: String) -> some View {
        Button(label) { link.send("press", ["key": name]) }.accessibilityLabel(name)
    }

    private var taken: some View {
        ContentUnavailableView {
            Label("Open on Another Device", systemImage: "macbook.and.iphone")
        } actions: {
            Button("Take Over Here") { link.open(server, ask.id) }.buttonStyle(.borderedProminent)
        }
        .background(Color(.systemBackground))
    }

    private func choices(_ list: PageLink.List) -> some View {
        NavigationStack {
            SwiftUI.List {
                ForEach(list.options.indices, id: \.self) { i in
                    Button {
                        link.send("pick", ["at": i])
                        link.list = nil
                    } label: {
                        HStack {
                            Text(list.options[i].label)
                            Spacer()
                            if i == list.at { Image(systemName: "checkmark").foregroundStyle(.brand) }
                        }
                    }
                    .foregroundStyle(Color.primary)
                    .disabled(list.options[i].off)
                }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { link.list = nil } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func send(_ yes: Bool) {
        isBusy = true
        Task {
            defer { isBusy = false }
            do {
                try await server.run("browser.answer", JSON.object(["id": .text(ask.id), "yes": .flag(yes)]))
                await done()
                close()
            } catch { problem = error.localizedDescription }
        }
    }
}

// MARK: Settings

struct BrowserStatus: Decodable {
    struct Profile: Decodable, Identifiable {
        let name: String
        let isRunning: Bool
        var id: String { name }
        var title: String { name == "default" ? "Default" : name }
    }

    let version: String
    let size: String
    let install: BrowserInstall
    let profiles: [Profile]
}

struct BrowserSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<BrowserStatus>("browser.status")
    @State private var isAdding = false
    @State private var name = ""

    var body: some View {
        SettingsForm(title: "Browser", data: data) { status in
            if status.version.isEmpty {
                EmptySection(title: "No Browser Yet", icon: "globe") {
                    Button(status.install.progress ?? "Install, \(status.size)") { Task { await data.run(server, "browser.install") } }
                        .disabled(status.install.progress != nil)
                }
                if status.install.stage == "failed" { Text(status.install.error).foregroundStyle(.red) }
            } else {
                Section("Profiles") {
                    ForEach(status.profiles) { profile in
                        DisclosureGroup {
                            ConfirmButton(label: "Clear", question: "Sign out of everything in \(profile.title)?") { await data.run(server, "browser.clearProfile", ["name": .text(profile.name)]) }
                            if profile.name != "default" {
                                ConfirmButton(label: "Remove", question: "Remove \(profile.title) and its sign-ins?") { await data.run(server, "browser.removeProfile", ["name": .text(profile.name)]) }
                            }
                        } label: {
                            LabeledContent(profile.title, value: profile.isRunning ? "In use" : "")
                        }
                    }
                }
                Section {
                    LabeledContent("Chrome", value: status.version)
                    ConfirmButton(label: "Remove Browser", question: "Remove the browser? Profiles stay.") { await data.run(server, "browser.uninstall") }
                }
            }
        }
        .toolbar {
            if data.value?.version.isEmpty == false { ToolbarItem(placement: .topBarTrailing) { Button("Add", systemImage: "plus") { (name, isAdding) = ("", true) } } }
        }
        .sheet(isPresented: $isAdding) {
            AddSheet(title: "Profile", canAdd: !name.trimmed.isEmpty) {
                try await server.run("browser.addProfile", JSON.object(["name": .text(name.trimmed)]))
                await data.refresh(server)
            } content: {
                TextField("Name", text: $name)
            }
        }
    }
}
