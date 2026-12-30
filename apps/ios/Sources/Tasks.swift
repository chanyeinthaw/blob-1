import SwiftUI

struct TasksPlace: View {
    @Environment(Server.self) private var server
    @State private var tasks: [RunningTask]?
    @State private var loadedAt = Date.now
    @State private var problem = ""

    var body: some View {
        List { TaskSections(tasks: tasks ?? [], loadedAt: loadedAt, refresh: refresh).cardRows() }
            .onPage()
            .refreshable { await refresh() }
            .overlay {
                if let tasks {
                    if tasks.isEmpty { ContentUnavailableView { Label { Text("No Tasks Yet") } icon: { Icon(name: "tasks", isLine: true, side: 48) } } }
                } else if !problem.isEmpty {
                    ContentUnavailableView(problem, systemImage: "wifi.slash")
                } else {
                    Skeleton(look: .list)
                }
            }
        .aboveTabs()
        .navigationTitle("Tasks")
        .navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(server.isOffline ? "Offline" : "")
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
            tasks = try await server.call("chat.tasks", as: TaskList.self).tasks
            loadedAt = .now
        } catch { problem = error.localizedDescription }
    }
}

/// Tasks as sections of a list: those that run, which can be stopped, and those that ended.
struct TaskSections: View {
    let tasks: [RunningTask]
    let loadedAt: Date
    let refresh: () async -> Void
    @Environment(Server.self) private var server
    @State private var stopping: Set<String> = []

    var body: some View {
        let running = tasks.filter(\.isRunning)
        let ended = tasks.filter { !$0.isRunning }
        if !running.isEmpty { Section("Running") { ForEach(running, content: live) } }
        if !ended.isEmpty { Section("Earlier") { ForEach(ended, content: past) } }
    }

    private func live(_ task: RunningTask) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Circle().fill(.orange).frame(width: 8, height: 8).padding(.top, 7)
            VStack(alignment: .leading, spacing: 3) {
                Text(name(task)).fontWeight(.medium)
                Text("\(task.model) · \(task.reasoning)").font(.footnote).foregroundStyle(.secondary)
                TimelineView(.periodic(from: .now, by: 1)) { now in
                    let age = task.seconds + max(0, Int(now.date.timeIntervalSince(loadedAt)))
                    Text("\(spent(task.tokens)) · \(length(age)) · \(task.step)").font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            Button("Stop", role: .destructive) {
                stopping.insert(task.id)
                Task {
                    try? await server.run("chat.stopTask", NameRequest(id: task.id))
                    await refresh()
                    stopping.remove(task.id)
                }
            }
            .buttonStyle(.glass).controlSize(.small).disabled(stopping.contains(task.id))
        }
    }

    private func past(_ task: RunningTask) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Group {
                switch task.status {
                case "done": Image(systemName: "checkmark").foregroundStyle(.green)
                case "failed": Image(systemName: "xmark").foregroundStyle(.red)
                default: Image(systemName: "minus").foregroundStyle(.secondary)
                }
            }
            .font(.footnote.bold()).frame(width: 14).padding(.top, 4)
            VStack(alignment: .leading, spacing: 3) {
                Text(name(task))
                Text("\(outcome(task.status)) · \(spent(task.tokens)) · \(length(task.seconds)) · \(ago(task.ago))").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private func name(_ task: RunningTask) -> String { task.title.isEmpty ? "Task \(task.id)" : task.title }

    private func outcome(_ status: String) -> String {
        ["done": "Done", "failed": "Failed", "stopped": "Stopped"][status] ?? "Ended"
    }

    private func spent(_ tokens: Int) -> String { "\(tokens.formatted(.number.notation(.compactName))) tokens" }

    private func length(_ seconds: Int) -> String {
        seconds < 60 ? "\(seconds)s" : seconds < 3600 ? "\(seconds / 60)m \(seconds % 60)s" : "\(seconds / 3600)h \(seconds % 3600 / 60)m"
    }

    private func ago(_ seconds: Int) -> String {
        seconds < 60 ? "just now" : seconds < 3600 ? "\(seconds / 60)m ago" : seconds < 86400 ? "\(seconds / 3600)h ago" : "\(seconds / 86400)d ago"
    }
}
