import SwiftUI

struct SkillList: Decodable {
    struct Skill: Decodable, Identifiable {
        let name: String
        let description: String
        let source: String
        let mode: String
        let always: Bool

        var id: String { name }
        var inChat: Bool { mode == "both" || mode == "chat" }
        var inTasks: Bool { mode == "both" || mode == "task" }
    }

    let skills: [Skill]
}

struct SkillDetail: Decodable {
    let content: String
    let files: [String]
}

struct SkillPreview: Decodable {
    struct Skill: Decodable, Identifiable {
        let folder: String
        let name: String
        let description: String
        var conflict: String?

        var id: String { folder }
    }

    let repo: String
    let commit: String
    let skills: [Skill]
}

struct SkillSettings: View {
    @Environment(Server.self) private var server
    @State private var data = Loaded<SkillList>("skills.list")
    @State private var query = ""
    @State private var isImporting = false

    var body: some View {
        SettingsForm(title: "Skills", data: data, search: $query) { list in
            if list.skills.isEmpty { EmptySection(title: "No Skills Yet", icon: "skills") { Button("Import") { isImporting = true } } }
            ForEach(list.skills.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.description.localizedCaseInsensitiveContains(query) }) { skill in
                NavigationLink { SkillPage(name: skill.name, data: data) } label: {
                    LabeledContent { Text(skill.always && skill.mode != "off" ? "Always" : ["both": "On", "chat": "Chat", "task": "Tasks"][skill.mode] ?? "Off") } label: {
                        Text(skill.name)
                        Text(skill.description).lineLimit(2)
                    }
                }
            }
        }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Import", systemImage: "plus") { isImporting = true }.tint(Color.primary) } }
        .sheet(isPresented: $isImporting) { ImportSkills { await data.refresh(server) } }
    }
}

private struct SkillPage: View {
    let name: String
    let data: Loaded<SkillList>
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var detail: SkillDetail?

    var body: some View {
        SettingsForm(title: name, data: data) { list in
            if let skill = list.skills.first(where: { $0.name == name }) {
                Section {
                    Toggle("Chat", isOn: .init { skill.inChat } set: { set(chat: $0, tasks: skill.inTasks) })
                    Toggle("Tasks", isOn: .init { skill.inTasks } set: { set(chat: skill.inChat, tasks: $0) })
                    if skill.mode != "off" {
                        Toggle("Always apply", isOn: .init { skill.always } set: { on in
                            Task { await data.run(server, "skills.setAlways", ["name": .text(name), "enabled": .flag(on)]) }
                        })
                    }
                }
                Section {
                    if skill.source == "detected" {
                        Button("Adopt into Managed Skills", systemImage: "square.and.arrow.down") { Task { await data.run(server, "skills.adopt", ["name": .text(name)]) } }
                    } else {
                        ConfirmButton(label: "Remove Skill", question: "Remove \(name)?", symbol: "trash") { if await data.run(server, "skills.remove", ["name": .text(name)]) { dismiss() } }
                    }
                }
            }
            if let detail {
                if !detail.files.isEmpty { Section("Bundled files") { ForEach(detail.files, id: \.self) { Text($0).font(.footnote.monospaced()) } } }
                Section { Markdown(detail.content) }
            }
        }
        .task { detail = try? await server.call("skills.read", JSON.object(["name": .text(name)])) }
    }

    private func set(chat: Bool, tasks: Bool) {
        Task { await data.run(server, "skills.setMode", ["name": .text(name), "mode": .text(chat && tasks ? "both" : chat ? "chat" : tasks ? "task" : "off")]) }
    }
}

private struct ImportSkills: View {
    let added: () async -> Void
    @Environment(Server.self) private var server
    @State private var url = ""
    @State private var path = ""
    @State private var preview: SkillPreview?
    @State private var chosen: Set<String> = []
    @State private var problem = ""
    @State private var isLooking = false

    var body: some View {
        AddSheet(title: "Import Skills", button: "Import", canAdd: !chosen.isEmpty) {
            guard let preview else { return }
            let _: Ignored = try await server.call(
                "skills.githubImport", JSON.object(["repo": .text(preview.repo), "commit": .text(preview.commit), "folders": .list(chosen.sorted())]), within: 130)
            await added()
        } content: {
            Section {
                PlainField("GitHub URL", text: $url).keyboardType(.URL)
                PlainField("Path", text: $path)
                Button(isLooking ? "Looking…" : "Find Skills") { look() }.disabled(url.trimmed.isEmpty || isLooking)
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            }
            if let preview {
                Section("Skills") {
                    if preview.skills.isEmpty { Text("No skills found").foregroundStyle(.secondary) }
                    ForEach(preview.skills) { skill in
                        Toggle(isOn: .init { chosen.contains(skill.folder) } set: { if $0 { chosen.insert(skill.folder) } else { chosen.remove(skill.folder) } }) {
                            Text(skill.name)
                            Text(skill.conflict == nil ? skill.description : "Replaces the one you have. \(skill.description)").lineLimit(3)
                        }
                    }
                }
            }
        }
        .onChange(of: url) { forget() }
        .onChange(of: path) { forget() }
    }

    private func forget() { (preview, chosen, problem) = (nil, [], "") }

    private func look() {
        isLooking = true
        problem = ""
        let (asked, at) = (url.trimmed, path.trimmed)
        Task {
            do {
                let got: SkillPreview = try await server.call("skills.githubPreview", JSON.object(["url": .text(asked), "path": .text(at)]), within: 130)
                if asked == url.trimmed, at == path.trimmed { (preview, chosen) = (got, Set(got.skills.filter { $0.conflict == nil }.map(\.folder))) }
            } catch { problem = error.localizedDescription }
            isLooking = false
        }
    }
}
