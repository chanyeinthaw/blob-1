import SwiftUI

/// Above the message box: what waits for the owner in the Inbox, then the tasks that run, as one stack of cards.
struct WaitingCards: View {
    /// How many tasks run, by the chat.
    let running: Int
    @Environment(Server.self) private var server
    @Environment(Navigator.self) private var navigator
    @State private var items: [InboxItem] = []
    @State private var tasks: [RunningTask] = []
    /// Running tasks whose card was swiped away.
    @State private var hidden: Set<String> = []
    @State private var isOpen = false

    private enum Card: Identifiable {
        case item(InboxItem), task(RunningTask)

        var id: String {
            switch self {
            case .item(let item): "item-\(item.id)"
            case .task(let task): "task-\(task.id)"
            }
        }
    }

    private struct Wanted: Hashable {
        let revision: Int
        let running: Int
    }

    private var cards: [Card] { items.map(Card.item) + tasks.filter { !hidden.contains($0.id) }.map(Card.task) }

    var body: some View {
        // Always there, because a view without content would not load anything.
        VStack(spacing: 8) {
            let cards = cards
            if isOpen, cards.count > 1 {
                ForEach(cards.prefix(4)) { card($0) }
                HStack(spacing: 26) {
                    Button("Show Less") { withAnimation(.snappy) { isOpen = false } }
                    if cards.count > 4 { Button("All in Inbox") { navigator.go(to: .inbox) } }
                }
                .font(.footnote.weight(.semibold)).buttonStyle(.plain).foregroundStyle(.secondary).frame(minHeight: 30)
            } else if let first = cards.first {
                card(first, others: cards.count - 1)
                    .background(alignment: .bottom) {
                        // The edge of the card below.
                        if cards.count > 1 {
                            RoundedRectangle(cornerRadius: 24).fill(Color.raised).strokeBorder(Color.edge).padding(.horizontal, 14).offset(y: 7)
                        }
                    }
                    .padding(.bottom, cards.count > 1 ? 7 : 0)
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, cards.isEmpty ? 0 : 10)
        .task(id: server.revision("inbox")) { await loadItems() }
        .task(id: Wanted(revision: server.revision("chat"), running: running)) { await loadTasks() }
    }

    private func card(_ card: Card, others: Int = 0) -> some View {
        HStack(spacing: 12) {
            switch card {
            case .item(let item): face("inbox", .brand, item.heading, String(inline(String(item.text.prefix(200))).characters).replacing("\n", with: " "))
            case .task(let task) where task.isJob: face("terminal", .orange, task.title, task.step.isEmpty ? "Running" : task.step)
            case .task(let task): face("tasks", .orange, task.title.isEmpty ? "Task \(task.id)" : task.title, ["", "model", "starting"].contains(task.step) ? "Working on it" : task.step)
            }
            if others > 0 {
                Button { withAnimation(.snappy) { isOpen = true } } label: {
                    HStack(spacing: 3) {
                        Text(others + 1, format: .number)
                        Image(systemName: "chevron.up").font(.caption2.weight(.bold))
                    }
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary).frame(minWidth: 40, minHeight: 44).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Show all \(others + 1)")
            }
        }
        .padding(.leading, 12).padding(.trailing, others > 0 ? 6 : 14).padding(.vertical, 9)
        .background(Color.raised, in: .rect(cornerRadius: 24))
        .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(Color.edge) }
        .shadow(color: .black.opacity(0.07), radius: 12, y: 4)
        .contentShape(.rect(cornerRadius: 24))
        .onTapGesture { open(card) }
        .modifier(SwipeAway { dismiss(card) })
        .transition(.opacity.combined(with: .scale(scale: 0.96)))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Dismiss") { dismiss(card) }
    }

    @ViewBuilder private func face(_ symbol: String, _ color: Color, _ title: String, _ note: String) -> some View {
        Icon(name: symbol, style: .line, side: 21).foregroundStyle(color).frame(width: 38, height: 38).background(color.opacity(0.13), in: .rect(cornerRadius: 13))
        VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.subheadline.weight(.semibold)).lineLimit(1)
            if !note.isEmpty { Text(note).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
        }
        Spacer(minLength: 0)
    }

    private func open(_ card: Card) {
        switch card {
        case .item(let item): navigator.go(to: .chat, chat: [item.isThread ? .thread(item.id) : .inbox(item.id)])
        case .task: navigator.go(to: .more, more: [.tasks])
        }
    }

    /// Something from the Inbox counts as seen then, and stays there.
    private func dismiss(_ card: Card) {
        withAnimation(.snappy) {
            switch card {
            case .item(let item): items.removeAll { $0.id == item.id }
            case .task(let task): hidden.insert(task.id)
            }
        }
        if case .item(let item) = card { Task { try? await server.run("inbox.seen", IdRequest(id: item.id)) } }
    }

    private func loadItems() async {
        let page = try? await server.call("inbox.list", InboxRequest(status: "open"), as: InboxPage.self, keep: "inbox-open")
        guard let page, !Task.isCancelled else { return }
        withAnimation(.snappy) { items = page.items.filter(\.isUnread) }
    }

    private func loadTasks() async {
        let found = running == 0 ? [] : (try? await server.call("chat.tasks", as: TaskList.self).tasks.filter(\.isRunning)) ?? tasks
        guard !Task.isCancelled else { return }
        withAnimation(.snappy) { tasks = found }
    }
}

/// Lets a card be pushed off to the left. To the right, the same drag opens the menu.
private struct SwipeAway: ViewModifier {
    let gone: () -> Void
    @State private var moved: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .offset(x: moved)
            .opacity(1 - min(abs(moved) / 260, 0.8))
            .gesture(
                DragGesture(minimumDistance: 14)
                    .onChanged { if abs($0.translation.width) > abs($0.translation.height) { moved = min($0.translation.width, 0) } }
                    .onEnded { drag in
                        guard drag.predictedEndTranslation.width < -160 else { return withAnimation(.snappy) { moved = 0 } }
                        withAnimation(.snappy(duration: 0.2)) { moved = -420 } completion: { gone() }
                    }
            )
    }
}
