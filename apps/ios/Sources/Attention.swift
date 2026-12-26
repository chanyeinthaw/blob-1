import SwiftUI

/// How a server, a workspace or a channel is watched.
struct WatchLevel: Decodable {
    let id: String
    let level: String

    static let all = [("wake", "Wake & store"), ("store", "Store only"), ("ignore", "Ignore")]
    static func label(_ level: String) -> String { all.first { $0.0 == level }?.1 ?? level }
    static var choices: some View { ForEach(all, id: \.0) { Text($0.1).tag($0.0) } }
}

/// How a messenger's bot answers. `change` takes what to send.
struct ReplyChoices: View {
    let answer: String
    let reply: String
    let change: (JSON) async -> Bool

    var body: some View {
        Section("Replies") {
            Picker("Answer without a mention", selection: choice("answer", answer)) {
                Text("When it fits").tag("auto")
                Text("Never").tag("mention")
            }
            Picker("Where to reply", selection: choice("reply", reply)) {
                Text("Automatic").tag("auto")
                Text("Always a thread").tag("thread")
                Text("Always the channel").tag("inline")
            }
        }
    }

    private func choice(_ name: String, _ current: String) -> Binding<String> {
        .init { current } set: { value in Task { _ = await change(.object([name: .text(value)])) } }
    }
}

/// What holds for every messenger's channels. Times are in seconds.
struct Attention: Decodable {
    let watch: Bool
    let wakeMentions: Bool
    let wakeImportant: Bool
    let important: String
    let mentionPause: Int
    let pause: Int
    let longestWait: Int
    let cooldown: Int
    let messages: Int
}

struct AttentionSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<Attention>("attention.get")

    var body: some View {
        SettingsForm(title: "Attention", data: data) { now in
            Section("What wakes Blob-1") {
                Toggle("Watch channels for me", isOn: flag("watch", now.watch))
                if now.watch {
                    Toggle("When someone mentions me, my roles or teams, or replies to me", isOn: flag("wakeMentions", now.wakeMentions))
                    Toggle("When something important happens", isOn: flag("wakeImportant", now.wakeImportant))
                }
                NavigationLink("What is important to me") { ImportantEditor(data: data, text: now.important) }
            }
            if now.watch {
                Section("Timing") {
                    timing("Quiet time after a mention", "mentionPause", now.mentionPause, [5, 15, 30, 60])
                    timing("Quiet time after other messages", "pause", now.pause, [30, 60, 120, 300])
                    timing("Longest wait in a busy channel", "longestWait", now.longestWait, [60, 120, 300, 600])
                    timing("Wait between wakes", "cooldown", now.cooldown, [0, 120, 300, 600])
                    timing("Don’t wait after", "messages", now.messages, [10, 25, 50, 100])
                }
            }
        }
    }

    private func flag(_ name: String, _ on: Bool) -> Binding<Bool> {
        .init { on } set: { value in Task { await data.run(server, "attention.set", .object([name: .flag(value)])) } }
    }

    private func timing(_ label: String, _ name: String, _ current: Int, _ choices: [Int]) -> some View {
        Picker(label, selection: .init { current } set: { value in Task { await data.run(server, "attention.set", .object([name: .number(value)])) } }) {
            ForEach(choices, id: \.self) { Text(name == "messages" ? "\($0) messages" : Self.length($0)).tag($0) }
        }
    }

    private static func length(_ seconds: Int) -> String {
        if seconds == 0 { return "Off" }
        if seconds < 60 { return "\(seconds) seconds" }
        return seconds == 60 ? "1 minute" : "\(seconds / 60) minutes"
    }
}

private struct ImportantEditor: View {
    let data: Loaded<Attention>
    @State var text: String
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            TextField("Releases and outages. Questions nobody has answered.", text: $text, axis: .vertical).lineLimit(6...)
        }
        .navigationTitle("What Is Important")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save", systemImage: "checkmark") { Task { if await data.run(server, "attention.set", ["important": .text(text)]) { dismiss() } } }
                    .disabled(data.isBusy || text == data.value?.important)
            }
        }
    }
}
