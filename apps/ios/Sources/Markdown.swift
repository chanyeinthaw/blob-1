import SwiftUI

/// The blocks a message is made of. Styles inside a line are left to `AttributedString`.
enum Block: Hashable {
    case text(String)
    case heading(Int, String)
    case item(depth: Int, mark: String, String)
    case quote(String)
    case code(String)
    case table([[String]])
    case rule

    static func parse(_ source: String) -> [Block] {
        var out: [Block] = []
        var para: [String] = []
        func flush() {
            if !para.isEmpty { out.append(.text(para.joined(separator: "\n"))) }
            para = []
        }
        let lines = source.components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let bare = line.trimmingCharacters(in: .whitespaces)
            i += 1
            if bare.hasPrefix("```") || bare.hasPrefix("~~~") {
                flush()
                let fence = String(bare.prefix(3))
                var code: [String] = []
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    code.append(lines[i])
                    i += 1
                }
                i += 1
                out.append(.code(code.joined(separator: "\n")))
            } else if bare.isEmpty {
                flush()
            } else if let m = bare.wholeMatch(of: /(#{1,6})\s+(.+?)\s*#*/) {
                flush()
                out.append(.heading(m.1.count, String(m.2)))
            } else if bare.wholeMatch(of: /(\*\s*){3,}|(-\s*){3,}|(_\s*){3,}/) != nil {
                flush()
                out.append(.rule)
            } else if bare.hasPrefix(">") {
                flush()
                var said = [bare]
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    said.append(lines[i].trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                out.append(.quote(said.map { $0.replacing(/^>\s?/, with: "") }.joined(separator: "\n")))
            } else if let m = line.wholeMatch(of: /(\s*)([-*+]|\d+[.)])\s+(.*)/) {
                flush()
                let depth = m.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } / 2
                var said = String(m.3)
                var mark = m.2.first!.isNumber ? String(m.2) : "•"
                if let box = said.wholeMatch(of: /\[([ xX])\]\s+(.*)/) {
                    mark = box.1 == " " ? "☐" : "☑"
                    said = String(box.2)
                }
                // Indented lines below belong to the item.
                while i < lines.count, lines[i].first?.isWhitespace == true,
                      !lines[i].trimmingCharacters(in: .whitespaces).isEmpty,
                      lines[i].wholeMatch(of: /\s*([-*+]|\d+[.)])\s+.*/) == nil,
                      !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    said += "\n" + lines[i].trimmingCharacters(in: .whitespaces)
                    i += 1
                }
                out.append(.item(depth: min(depth, 5), mark: mark, said))
            } else if bare.contains("|"), i < lines.count, lines[i].contains("-"), lines[i].wholeMatch(of: /[\s|:\-]+/) != nil, lines[i].contains("|") {
                flush()
                var rows = [cells(bare)]
                i += 1
                while i < lines.count, lines[i].contains("|") {
                    rows.append(cells(lines[i].trimmingCharacters(in: .whitespaces)))
                    i += 1
                }
                out.append(.table(rows))
            } else {
                para.append(bare)
            }
        }
        flush()
        return out
    }

    private static func cells(_ row: String) -> [String] {
        var row = Substring(row)
        if row.hasPrefix("|") { row = row.dropFirst() }
        if row.hasSuffix("|") { row = row.dropLast() }
        return row.replacing("\\|", with: "\u{1}").split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.replacing("\u{1}", with: "|").trimmingCharacters(in: .whitespaces) }
    }
}

func inline(_ text: String) -> AttributedString {
    var out = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    for run in out.runs where run.inlinePresentationIntent?.contains(.code) == true {
        out[run.range].backgroundColor = Color.secondary.opacity(0.15)
    }
    return out
}

struct Markdown: View {
    private let blocks: [Block]
    /// What code and tables sit on.
    private let panel: Color
    /// Off where a tap on the text does something else.
    private let selects: Bool

    init(_ source: String, panel: Color = Color(.secondarySystemBackground), selects: Bool = true) {
        blocks = Block.parse(source)
        self.panel = panel
        self.selects = selects
    }

    var body: some View {
        if selects { stack.textSelection(.enabled) } else { stack }
    }

    private var stack: some View {
        VStack(alignment: .leading, spacing: 9) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in show(block) }
        }
    }

    @ViewBuilder private func show(_ block: Block) -> some View {
        switch block {
        case .text(let text):
            Text(inline(text)).fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            Text(inline(text)).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline).padding(.top, 4)
        case .item(let depth, let mark, let text):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(mark).foregroundStyle(.secondary).monospacedDigit()
                Text(inline(text)).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, CGFloat(depth) * 16)
        case .quote(let text):
            Text(inline(text)).foregroundStyle(.secondary).padding(.leading, 12)
                .overlay(alignment: .leading) { Capsule().fill(.tertiary).frame(width: 3) }
        case .code(let code):
            ScrollView(.horizontal) {
                Text(code).font(.system(.footnote, design: .monospaced)).padding(12)
            }
            .background(panel, in: .rect(cornerRadius: 10))
            .contextMenu { Button("Copy Code", systemImage: "doc.on.doc") { UIPasteboard.general.string = code } }
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 8) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { n, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(inline(cell)).font(n == 0 ? .subheadline.bold() : .subheadline).frame(maxWidth: 260, alignment: .leading)
                            }
                        }
                        if n == 0 { Divider() }
                    }
                }
                .padding(12)
            }
            .background(panel, in: .rect(cornerRadius: 10))
        case .rule:
            Divider()
        }
    }
}
