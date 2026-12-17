import CoreGraphics
import SwiftUI

@MainActor @Observable final class MobileDraft {
    struct Item: Identifiable {
        let id = UUID()
        let file: MobileAttachment
        let preview: CGImage?
    }

    var text: String
    private(set) var items: [Item]
    private(set) var loading = false
    var problem: String?

    init(text: String = "", items: [Item] = []) {
        self.text = text
        self.items = items
    }

    var hasContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !items.isEmpty
    }

    var textWarning: String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.utf16.count > 1000 { return "Shorten your message to 1,000 characters." }
        if trimmed.hasPrefix("/") || trimmed.hasPrefix("!") { return "Use your Mac for commands starting with / or !." }
        if text.contains("\0") { return "Remove unsupported characters from your message." }
        return nil
    }

    var canSend: Bool { hasContent && !loading && textWarning == nil }
    var images: [MobileAttachment]? { items.isEmpty ? nil : items.map(\.file) }

    func remove(_ id: UUID) {
        items.removeAll { $0.id == id }
        problem = nil
    }

    #if os(iOS)
    func add(_ sources: [AttachmentSource]) async {
        guard !loading, !sources.isEmpty else { return }
        loading = true
        problem = nil
        defer { loading = false }

        for source in sources {
            guard items.count < MobileAttachment.countLimit else {
                problem = "At most 10 files per message."
                break
            }
            do {
                let remaining = MobileAttachment.totalLimit - items.reduce(0) { $0 + $1.file.data.count }
                let file = try await source.read(remaining)
                let preview = file.isInlineImage ? thumbnail(file.data) : nil
                guard !file.isInlineImage || preview != nil else { throw AttachmentReadError.unreadable }
                items.append(Item(file: file, preview: preview))
            } catch AttachmentReadError.oversized {
                problem = "Check the 5 MB image and 10 MB total limits."
            } catch is CancellationError {
                return
            } catch {
                problem = "An attached file could not be read."
            }
        }
    }
    #endif
}

#if os(iOS)
import CoreTransferable
import ImageIO
import PhotosUI
import UniformTypeIdentifiers
import UIKit

private enum AttachmentReadError: Error { case unreadable, oversized }

struct AttachmentSource {
    let read: (Int) async throws -> MobileAttachment

    // Copy only the selected bytes, within the system-granted file URL's lifetime.
    nonisolated fileprivate static func file(_ url: URL, type: UTType?, name: String?, limit: Int) throws -> MobileAttachment {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .contentTypeKey])
        guard values.isRegularFile == true else { throw AttachmentReadError.unreadable }
        let type = type ?? values.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mediaType = type?.preferredMIMEType ?? "application/octet-stream"
        let input = try FileHandle(forReadingFrom: url)
        defer { try? input.close() }
        let metadata = MobileAttachment(mediaType: mediaType, name: name ?? url.lastPathComponent, data: Data())
        let maxBytes = min(limit, metadata.sizeLimit)
        var data = Data()
        while let chunk = try input.read(upToCount: maxBytes + 1 - data.count), !chunk.isEmpty {
            data.append(chunk)
            guard data.count <= maxBytes else { throw AttachmentReadError.oversized }
        }
        if mediaType == "application/pdf" && !data.starts(with: Data("%PDF-".utf8)) {
            throw AttachmentReadError.unreadable
        }
        return MobileAttachment(mediaType: mediaType, name: metadata.name, data: data)
    }

    static func pickedFile(_ url: URL) -> Self {
        Self { limit in
            try await Task.detached { try file(url, type: nil, name: nil, limit: limit) }.value
        }
    }

    static func photo(_ item: PhotosPickerItem) -> Self {
        Self { limit in
            guard let photo = try await item.loadTransferable(type: PickedPhoto.self) else {
                throw AttachmentReadError.unreadable
            }
            guard photo.file.data.count <= limit else { throw AttachmentReadError.oversized }
            return photo.file
        }
    }

    static func pasted(_ item: NSItemProvider) -> Self {
        Self { limit in
            if let type = item.registeredContentTypes.first(where: { $0.conforms(to: .image) }) {
                let name = item.suggestedName ?? "Pasted image"
                return try await withCheckedThrowingContinuation { continuation in
                    _ = item.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                        continuation.resume(with: Result {
                            guard let url else { throw error ?? AttachmentReadError.unreadable }
                            return try file(url, type: type, name: name, limit: limit)
                        })
                    }
                }
            }
            return try await withCheckedThrowingContinuation { continuation in
                item.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { value, error in
                    continuation.resume(with: Result {
                        let url = value as? URL ?? (value as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
                        guard let url, url.isFileURL else { throw error ?? AttachmentReadError.unreadable }
                        return try file(url, type: nil, name: nil, limit: limit)
                    })
                }
            }
        }
    }
}

private struct PickedPhoto: Transferable {
    let file: MobileAttachment

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            let url = received.file
            let type = UTType(filenameExtension: url.pathExtension)
            let mediaType = type?.preferredMIMEType ?? "application/octet-stream"
            let photo = MobileAttachment(mediaType: mediaType, name: "Photo", data: Data())
            if photo.isInlineImage,
               let original = try? AttachmentSource.file(url, type: type, name: "Photo", limit: photo.sizeLimit) {
                return PickedPhoto(file: original)
            }
            // HEIC and large photos become a bounded JPEG. ImageIO downsamples before making a bitmap.
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let image = thumbnail(from: source, maxPixels: 2400) else { throw AttachmentReadError.unreadable }
            let jpeg = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil) else {
                throw AttachmentReadError.unreadable
            }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            guard CGImageDestinationFinalize(destination), jpeg.length <= MobileAttachment.imageLimit else {
                throw AttachmentReadError.oversized
            }
            return PickedPhoto(file: MobileAttachment(mediaType: "image/jpeg", name: "Photo", data: jpeg as Data))
        }
    }
}

private func thumbnail(_ bytes: Data) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
    return thumbnail(from: source, maxPixels: 144)
}

private func thumbnail(from source: CGImageSource, maxPixels: Int) -> CGImage? {
    CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixels,
    ] as CFDictionary)
}

struct MessageComposer: View {
    private enum Picker { case photos, files }

    let draft: MobileDraft
    let prompt: String
    let sendLabel: String
    let editing: FocusState<Bool>.Binding
    let locked: Bool
    let supportsAttachments: Bool
    let sendAllowed: Bool
    let send: () -> Void
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.verticalSizeClass) private var height
    @State private var showingOptions = false
    @State private var nextPicker: Picker?
    @State private var pickingFiles = false
    @State private var pickingPhotos = false
    @State private var photos: [PhotosPickerItem] = []

    private var canAdd: Bool {
        !locked && !draft.loading && draft.items.count < MobileAttachment.countLimit
    }

    private var canSend: Bool {
        sendAllowed && !locked && draft.canSend && (supportsAttachments || draft.items.isEmpty)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !draft.items.isEmpty { previews }
            HStack(alignment: .bottom, spacing: 2) {
                if supportsAttachments {
                    Button {
                        editing.wrappedValue = false
                        showingOptions = true
                    } label: {
                        circle("plus", foreground: canAdd ? .primary : .secondary, background: surface)
                    }
                    .accessibilityLabel("Add attachment")
                    .disabled(!canAdd)
                }
                TextField(type.isAccessibilitySize ? "Message" : prompt,
                          text: Binding(get: { draft.text }, set: { draft.text = $0 }), axis: .vertical)
                    .lineLimit(1...(type.isAccessibilitySize || height == .compact ? 2 : 4))
                    .textFieldStyle(.plain)
                    .focused(editing)
                    .disabled(locked)
                    .padding(.leading, supportsAttachments ? 0 : 10)
                    .padding(.vertical, 10)
                    .frame(minHeight: 44)
                    .accessibilityLabel("Message")
                Button {
                    editing.wrappedValue = false
                    send()
                } label: {
                    circle("arrow.up", foreground: canSend ? canvas : .secondary, background: canSend ? accent : surface)
                }
                .accessibilityLabel(sendLabel)
                .disabled(!canSend)
            }
            .padding(3)
            .background(surface, in: RoundedRectangle(cornerRadius: 24))
            .overlay {
                RoundedRectangle(cornerRadius: 24)
                    .strokeBorder(editing.wrappedValue ? accent.opacity(0.55) : .white.opacity(0.18))
                    .allowsHitTesting(false)
            }
            if draft.loading { ProgressView("Reading attachments…").font(.footnote) }
            if let problem = draft.problem {
                Text(verbatim: problem).font(.footnote).foregroundStyle(.orange)
            }
            if let warning = !supportsAttachments && !draft.items.isEmpty
                ? "Update Orbit on your Mac to send attachments." : draft.textWarning {
                Text(verbatim: warning).font(.footnote).foregroundStyle(.orange)
            }
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $showingOptions, onDismiss: openPicker) { options }
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): Task { await draft.add(urls.map(AttachmentSource.pickedFile)) }
            case .failure: draft.problem = "An attached file could not be read."
            }
        }
        .photosPicker(isPresented: $pickingPhotos, selection: $photos,
                      maxSelectionCount: max(1, MobileAttachment.countLimit - draft.items.count),
                      matching: .images, preferredItemEncoding: .compatible)
        .onChange(of: photos) { _, selection in
            guard !selection.isEmpty else { return }
            photos = []
            Task { await draft.add(selection.map(AttachmentSource.photo)) }
        }
    }

    private func circle(_ symbol: String, foreground: Color, background: Color) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(foreground)
            .frame(width: 34, height: 34)
            .background(background, in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private var previews: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(draft.items) { item in
                    HStack(spacing: 6) {
                        if let image = item.preview {
                            Image(uiImage: UIImage(cgImage: image))
                                .resizable().scaledToFill().frame(width: 36, height: 36)
                                .clipped().cornerRadius(6)
                                .accessibilityLabel(Text(verbatim: item.file.name))
                        } else {
                            Label(item.file.name, systemImage: "doc")
                                .lineLimit(1).frame(maxWidth: 150)
                        }
                        Button { draft.remove(item.id) } label: {
                            Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Remove \(item.file.name)")
                        .disabled(locked)
                    }
                    .padding(.leading, 6).background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private var options: some View {
        NavigationStack {
            List {
                Button("Photos", systemImage: "photo.on.rectangle") { choose(.photos) }
                Button("Files", systemImage: "folder") { choose(.files) }
                PasteButton(supportedContentTypes: [.image, .fileURL]) { items in
                    let sources = items.map(AttachmentSource.pasted)
                    showingOptions = false
                    Task { await draft.add(sources) }
                }
            }
            .buttonStyle(.automatic)
            .disabled(!supportsAttachments || !canAdd)
            .navigationTitle("Add attachment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Cancel") { showingOptions = false } }
        }
        .presentationDetents([.medium, .large])
    }

    private func choose(_ picker: Picker) {
        nextPicker = picker
        showingOptions = false
    }

    private func openPicker() {
        defer { nextPicker = nil }
        guard supportsAttachments, canAdd else { return }
        switch nextPicker {
        case .photos: pickingPhotos = true
        case .files: pickingFiles = true
        case nil: break
        }
    }
}
#endif
