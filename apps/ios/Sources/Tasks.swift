import SwiftUI

struct TasksPlace: View {
    @Environment(Server.self) private var server
    @State private var tasks: [RunningTask]?
    @State private var loadedAt = Date.now
    @State private var problem = ""
    @State private var opened: RunningTask?

    var body: some View {
        List { TaskSections(tasks: tasks ?? [], loadedAt: loadedAt, refresh: refresh, opened: $opened).cardRows() }
            .onPage()
            .sheet(item: $opened) { JobSheet(job: $0) }
            .refreshable { await refresh() }
            .overlay {
                if let tasks {
                    if tasks.isEmpty { ContentUnavailableView { Label { Text("No Tasks Yet") } icon: { Icon(name: "tasks", style: .line, side: 48) } } }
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
    /// The command whose sheet is up.
    @Binding var opened: RunningTask?

    var body: some View {
        let running = tasks.filter(\.isRunning)
        let ended = tasks.filter { !$0.isRunning }
        if !running.isEmpty { Section("Running") { ForEach(running) { opening($0, live($0)) } } }
        if !ended.isEmpty { Section("Earlier") { ForEach(ended) { opening($0, past($0)) } } }
    }

    /// A command opens, to show what it runs and says.
    @ViewBuilder private func opening(_ task: RunningTask, _ row: some View) -> some View {
        if task.isJob { row.contentShape(.rect).onTapGesture { opened = task }.accessibilityAddTraits(.isButton) } else { row }
    }

    private func live(_ task: RunningTask) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Group { if task.isJob { Icon(name: "terminal", style: .line, side: 19).foregroundStyle(.orange) } else { Circle().fill(.orange).frame(width: 8, height: 8) } }.frame(width: 19, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                Text(name(task)).fontWeight(.medium)
                if !task.isJob { Text("\(task.model) · \(task.reasoning)").font(.footnote).foregroundStyle(.secondary) }
                TimelineView(.periodic(from: .now, by: 1)) { now in
                    let age = task.seconds + max(0, Int(now.date.timeIntervalSince(loadedAt)))
                    Text(([task.isJob ? task.machine : spent(task.tokens), length(age), task.step].filter { !$0.isEmpty }).joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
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
            .font(.footnote.bold()).frame(width: 19).padding(.top, 4)
            VStack(alignment: .leading, spacing: 3) {
                Text(name(task))
                Text(([outcome(task.status), task.isJob ? task.machine : spent(task.tokens), length(task.seconds), ago(task.ago)].filter { !$0.isEmpty }).joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary)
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

/// A background command: what it runs, and the end of what it said.
struct JobSheet: View {
    let job: RunningTask
    @Environment(Server.self) private var server
    @Environment(\.dismiss) private var dismiss
    @State private var detail: JobDetail?
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Group {
                if let detail {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 22) {
                            block("Command", detail.command)
                            if !detail.output.trimmed.isEmpty { block("Output", detail.output.trimmingCharacters(in: .newlines)) }
                        }
                        .padding(16)
                    }
                    // What it said last is at the end.
                    .defaultScrollAnchor(.bottom)
                    .defaultScrollAnchor(.top, for: .alignment)
                } else { Color.clear }
            }
            .frame(maxWidth: .infinity)
            .background(Color.page)
            .overlay { if detail == nil { Waiting(problem: problem) } }
            .navigationTitle(job.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() }.tint(Color.primary) } }
        }
        .presentationDetents([.medium, .large])
        .task {
            while !Task.isCancelled {
                do { detail = try await server.call("chat.job", NameRequest(id: job.id), as: JobDetail.self) } catch { problem = error.localizedDescription }
                if !job.isRunning { return }
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private func block(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            Text(text).font(.footnote.monospaced()).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(14)
                .background(Color.raised, in: .rect(cornerRadius: 18))
                .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color.edge) }
        }
    }
}
