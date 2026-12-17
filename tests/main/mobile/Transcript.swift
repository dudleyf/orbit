import SwiftUI

extension ResultPage {
    func detail(at index: Int) -> MessageDetail? {
        guard let details, details.indices.contains(index) else { return nil }
        return details[index]
    }
}

struct TranscriptContent: View {
    let message: String
    let detail: MessageDetail?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let blocks = detail?.markdown, !blocks.isEmpty {
                MarkdownBlocks(blocks: blocks)
            } else if !message.isEmpty {
                Text(verbatim: message).lineSpacing(4)
            }
            if let images = detail?.images, images > 0 {
                Label(images == 1 ? "Attached image" : "\(images) attached images", systemImage: "photo")
                    .font(.footnote)
            }
            if let files = detail?.files {
                ForEach(Array(files.enumerated()), id: \.offset) { _, file in
                    Label(file, systemImage: "doc").font(.footnote)
                }
            }
        }
        .font(.body)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct MarkdownBlocks: View {
    let blocks: [MarkdownBlock]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                MarkdownBlockView(block: block)
            }
        }
    }
}

private struct MarkdownBlockView: View {
    let block: MarkdownBlock
    @State private var expanded = false

    var body: some View {
        switch block.t {
        case "h":
            Text(inline(block.c))
                .font(block.level == 1 ? .title2.bold() : .headline)
                .accessibilityAddTraits(.isHeader)
        case "code":
            VStack(alignment: .leading, spacing: 6) {
                if let language = block.lang, !language.isEmpty {
                    Text(verbatim: language).font(.caption).foregroundStyle(.secondary)
                }
                ScrollView(.horizontal) {
                    Text(verbatim: block.v ?? "")
                        .font(.system(.callout, design: .monospaced))
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Code block")
        case "list":
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array((block.items ?? []).enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .top, spacing: 8) {
                        Text(block.ordered == true ? "\((block.start ?? 1) + index)." : "•")
                            .monospacedDigit().foregroundStyle(.secondary)
                        MarkdownBlocks(blocks: item)
                    }
                }
            }
        case "quote":
            MarkdownBlocks(blocks: block.c ?? [])
                .foregroundStyle(.secondary)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(.tertiary).frame(width: 3) }
        case "hr":
            Divider()
        case "table":
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 1) {
                    tableRow(block.head ?? [], header: true)
                    ForEach(Array((block.rows ?? []).enumerated()), id: \.offset) { _, row in
                        tableRow(row, header: false)
                    }
                }
            }
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Table")
        case "details":
            DisclosureGroup(isExpanded: $expanded) {
                MarkdownBlocks(blocks: block.c ?? []).padding(.top, 8)
            } label: {
                if let summary = block.summary, !summary.isEmpty { Text(inline(summary)) }
                else { Text("Details") }
            }
            .onAppear { expanded = block.open == true }
        default:
            Text(inline(block.c)).lineSpacing(4)
        }
    }

    private func tableRow(_ cells: [[MarkdownBlock]], header: Bool) -> some View {
        GridRow {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                let align = block.align.flatMap { $0.indices.contains(index) ? $0[index] : nil }
                Text(inline(cell))
                    .font(header ? .subheadline.bold() : .subheadline)
                    .multilineTextAlignment(align == "right" ? .trailing : (align == "center" ? .center : .leading))
                    .frame(minWidth: 56, idealWidth: 132, maxWidth: 180, alignment: align == "right" ? .trailing :
                            (align == "center" ? .center : .leading))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(8)
                    .background(header ? Color.primary.opacity(0.08) : .clear)
            }
        }
    }
}

private func inline(_ nodes: [MarkdownBlock]?, intent: InlinePresentationIntent = []) -> AttributedString {
    var result = AttributedString()
    for node in nodes ?? [] {
        var run = AttributedString(node.v ?? "")
        switch node.t {
        case "br": run = AttributedString("\n")
        case "strong": run = inline(node.c, intent: intent.union(.stronglyEmphasized))
        case "em": run = inline(node.c, intent: intent.union(.emphasized))
        case "del":
            run = inline(node.c, intent: intent)
            run.strikethroughStyle = .single
        case "code":
            run.font = .system(.body, design: .monospaced)
            run.inlinePresentationIntent = intent
        case "link":
            run = inline(node.c, intent: intent)
            if let href = node.href, let url = webLink(href) { run.link = url }
        case "image":
            run = AttributedString(node.alt.flatMap { $0.isEmpty ? nil : $0 } ?? "Image")
            run.inlinePresentationIntent = intent
        default: run.inlinePresentationIntent = intent
        }
        result += run
    }
    return result
}

private func webLink(_ value: String) -> URL? {
    guard !value.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
          let url = URL(string: value), let scheme = url.scheme?.lowercased(),
          ["https", "http"].contains(scheme), url.host?.isEmpty == false,
          url.user == nil, url.password == nil else { return nil }
    return url
}
