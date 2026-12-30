import SwiftUI

/// What a page shows before it has loaded: grey bars where its content will be.
struct Skeleton: View {
    enum Look { case list, chat }

    let look: Look

    var body: some View {
        AfterMoment {
            switch look {
            case .list: list
            case .chat: chat
            }
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 26) {
            ForEach(0..<7, id: \.self) { row in
                VStack(alignment: .leading, spacing: 10) {
                    Bar(width: Bar.word(row))
                    Bar(width: row.isMultiple(of: 2) ? 290 : 230, height: 10)
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var chat: some View {
        VStack(alignment: .leading, spacing: 24) {
            ForEach(0..<2, id: \.self) { turn in
                RoundedRectangle(cornerRadius: 21).fill(Color(.secondarySystemFill))
                    .frame(width: turn == 0 ? 140 : 200, height: 42)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                VStack(alignment: .leading, spacing: 11) {
                    Bar(width: 290)
                    Bar(width: 310)
                    Bar(width: 180)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }
}

/// The rows of a settings page before it has loaded.
struct SkeletonSections: View {
    @State private var isSlow = false

    var body: some View {
        ForEach(0..<3, id: \.self) { section in
            Section {
                ForEach(0..<(section == 1 ? 4 : 3), id: \.self) { row in
                    HStack {
                        Bar(width: Bar.word(section + row))
                        Spacer()
                        Bar(width: 60)
                    }
                    .frame(minHeight: 28)
                }
            }
        }
        .opacity(isSlow ? 1 : 0)
        .task {
            try? await Task.sleep(for: .milliseconds(150))
            isSlow = true
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading")
    }
}

/// Lines of text, for what opens inside a row.
struct SkeletonLines: View {
    var body: some View {
        AfterMoment {
            VStack(alignment: .leading, spacing: 10) {
                Bar(width: 260, height: 10)
                Bar(width: 290, height: 10)
                Bar(width: 160, height: 10)
            }
            .padding(.vertical, 4)
        }
    }
}

struct Bar: View {
    let width: CGFloat
    var height: CGFloat = 13

    /// A different width for each row, so they look like words.
    static func word(_ row: Int) -> CGFloat { [150, 104, 176, 128, 92][row % 5] }

    var body: some View { Capsule().fill(Color(.secondarySystemFill)).frame(maxWidth: width).frame(height: height) }
}

/// Holds its content back for a moment, so what loads quickly never flashes a placeholder.
private struct AfterMoment<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var isSlow = false

    var body: some View {
        content
            .opacity(isSlow ? 1 : 0)
            .task {
                try? await Task.sleep(for: .milliseconds(150))
                isSlow = true
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loading")
    }
}

/// What a settings page shows when it has nothing, in place of its rows.
struct EmptySection<Action: View>: View {
    let title: String
    /// One of the shared icons.
    let icon: String
    @ViewBuilder let action: Action

    var body: some View {
        Section {
            ContentUnavailableView { Label { Text(title) } icon: { Icon(name: icon, isLine: true, side: 48) } } actions: { action.buttonStyle(.borderedProminent) }
                .listRowBackground(Color.clear)
        }
    }
}

extension EmptySection where Action == EmptyView {
    init(title: String, icon: String) { self.init(title: title, icon: icon) {} }
}
