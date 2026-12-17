import SwiftUI
#if os(iOS)
import UIKit
import UniformTypeIdentifiers
#endif

struct WriteTarget: Equatable {
    let session: String?
    let title: String?
    let folder: String?
    let command: String?
    let generation: String?

    init(_ page: ResultPage) {
        session = page.session
        title = page.title
        folder = page.folder
        command = page.command
        generation = page.generation
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        // Swift String equality can equate different Unicode spellings of a command or path.
        let fields = [(lhs.session, rhs.session), (lhs.title, rhs.title), (lhs.folder, rhs.folder),
                      (lhs.command, rhs.command), (lhs.generation, rhs.generation)]
        return fields.allSatisfy { left, right in
            guard let left, let right else { return left == nil && right == nil }
            return left.utf8.elementsEqual(right.utf8)
        }
    }
}

struct PendingWrite {
    let request: Request
    let target: WriteTarget

    var isDecision: Bool { request.action == "allow" || request.action == "deny" }

    var retryLabel: String {
        switch request.action {
        case "allow": "Retry Allow once"
        case "deny": "Retry Deny"
        default: "Retry same message"
        }
    }

    func matches(_ page: ResultPage, mode: SessionMode) -> Bool {
        guard pins(page) else { return false }
        if isDecision { return page.command != nil && (mode == .pilot || page.generation != nil) }
        return page.command == nil && (mode == .pilot || page.blocked == nil) &&
            (request.images == nil || page.attachments == true)
    }

    func pins(_ page: ResultPage) -> Bool {
        if isDecision { return target == WriteTarget(page) }
        guard let session = target.session, let current = page.session else { return false }
        return session.utf8.elementsEqual(current.utf8)
    }
}

@MainActor @Observable final class Session {
    @MainActor struct ThreadState {
        var composer = MobileDraft()
        var notice = ""
        var pending: PendingWrite?
        var replyOutcomeUnknown = false
        var decided: WriteTarget?
        var refreshNeeded = false
    }

    var page: ResultPage?
    var thread = ThreadState()
    var draft: String {
        get { composer.text }
        set { composer.text = newValue }
    }
    var composer: MobileDraft { thread.composer }
    func clearDraft() { thread.composer = MobileDraft() }

    var notice: String {
        get { thread.notice }
        set { thread.notice = newValue }
    }
    var pending: PendingWrite? {
        get { thread.pending }
        set { thread.pending = newValue }
    }
    var decided: WriteTarget? {
        get { thread.decided }
        set { thread.decided = newValue }
    }
    var refreshNeeded: Bool {
        get { thread.refreshNeeded }
        set { thread.refreshNeeded = newValue }
    }
    var busy = false
    var route = ""
    var phone: Phone?

    func applyReceipt(_ status: String, mode: SessionMode) {
        guard let pending else { return }
        switch status {
        case "missing" where !pending.isDecision && !thread.replyOutcomeUnknown:
            self.pending = nil
            notice = "The Mac has no receipt for this message. Your draft is ready to edit."
        case "unknown" where !pending.isDecision:
            thread.replyOutcomeUnknown = true
            notice = "Check the previous request on the Mac before trying again."
        case "accepted", "answered", "stale", "unknown":
            self.pending = nil
            thread.replyOutcomeUnknown = false
            let confirmed = status == "accepted" || status == "answered"
            if !pending.isDecision && status == "accepted" { clearDraft() }
            if mode == .home && pending.isDecision && confirmed { decided = pending.target }
            notice = confirmed ? "" : "Check the previous request on the Mac before trying again."
        default:
            break
        }
    }

    func refresh(using phone: Phone, mode: SessionMode,
                 permitted: (@MainActor @Sendable () -> Bool)?) async throws {
        let result = try await phone.send(Request(action: "read"), permitted: permitted)
        guard self.phone === phone, permitted?() != false else { throw PilotError.inactive }
        try apply(result, mode: mode)
    }

    func apply(_ result: ResultPage, mode: SessionMode, requestedSession: String? = nil) throws {
        guard result.status == "ok" else { throw PilotError.missingResponse }
        if mode.isLive {
            guard let id = result.session, !id.isEmpty, result.title != nil, result.folder != nil,
                  let messages = result.messages, let roles = result.roles, messages.count == roles.count,
                  roles.allSatisfy({ $0 == "user" || $0 == "assistant" }),
                  result.command == nil || result.generation?.isEmpty == false else {
                throw PilotError.missingResponse
            }
            if let requestedSession {
                guard id.utf8.elementsEqual(requestedSession.utf8) else { throw PilotError.missingResponse }
            } else if let previous = page?.session, !previous.utf8.elementsEqual(id.utf8) {
                clearDraft()
            }
        }
        if let pending, !pending.pins(result) {
            self.pending = nil
            thread.replyOutcomeUnknown = false
            notice = "The session changed. The previous request’s outcome is unknown."
        }
        if decided != WriteTarget(result) { decided = nil }
        refreshNeeded = false
        page = result
    }
}

struct Conversation: View {
    private enum ScrollPoint: Hashable {
        case approval
        case latest
    }

    private enum ScrollFocus: Equatable {
        case approval(WriteTarget)
        #if os(iOS)
        case transcript(count: Int, last: Data?)
        #else
        case latest(session: String?, messageCount: Int, last: String?)
        #endif
    }

    @Bindable var session: Session
    let mode: SessionMode
    let checking: Bool
    let submit: @MainActor (String, WriteTarget?) -> Void

    #if os(iOS)
    @FocusState private var composing: Bool
    @State private var nearLatest = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private enum TranscriptSpace: Hashable { case scroll }

    private struct LatestEdge: PreferenceKey {
        static let defaultValue: CGFloat? = nil

        static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) {
            value = nextValue() ?? value
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let page = session.page {
                let target = WriteTarget(page)
                header(page)
                Divider()
                transcript(page, target: target)
                    .id([page.session, page.folder].map { $0.map { Data($0.utf8) } })
                dock(page, target: target)
                    .layoutPriority(1)
            } else {
                ProgressView("Opening session…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { canvas.ignoresSafeArea(.container, edges: .bottom) }
        .tint(accent)
        .preferredColorScheme(.dark)
    }

    private func header(_ page: ResultPage) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: page.title ?? "Session")
                .font(.headline)
                .lineLimit(composing && dynamicTypeSize.isAccessibilitySize ? 1 : 2)
                .accessibilityAddTraits(.isHeader)
            if mode == .pilot {
                Text("Pilot · Simulated agent · No commands run")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if let folder = page.folder, !folder.isEmpty {
                Text(verbatim: folder)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.vertical, 10)
    }

    private func transcript(_ page: ResultPage, target: WriteTarget) -> some View {
        let messages = page.messages ?? []
        let focus: ScrollFocus = page.command == nil
            ? .transcript(count: messages.count, last: (page.lastMessage ?? messages.last).map { Data($0.utf8) })
            : .approval(target)

        return GeometryReader { viewport in
            ScrollViewReader { scroll in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        if let command = page.command {
                            approval(command, page: page, target: target)
                                .padding(16)
                                .background(surface, in: RoundedRectangle(cornerRadius: 16))
                                .padding(.bottom, 20)
                                .id(ScrollPoint.approval)
                            if !messages.isEmpty {
                                Text("Conversation history")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .accessibilityAddTraits(.isHeader)
                                    .padding(.bottom, 16)
                            }
                        } else if messages.isEmpty {
                            emptyTranscript
                                .frame(minHeight: max(0, viewport.size.height - 32))
                        }
                        LazyVStack(alignment: .leading, spacing: 22) {
                            ForEach(Array(messages.enumerated()), id: \.offset) { index, message in
                                let isUser = mode.isLive
                                    ? page.roles?[index] == "user" : index.isMultiple(of: 2)
                                messageRow(message, detail: page.detail(at: index), isUser: isUser)
                            }
                        }
                        Color.clear.frame(height: 1)
                            .padding(.top, messages.isEmpty ? 0 : 16)
                            .id(ScrollPoint.latest)
                            .background {
                                GeometryReader { edge in
                                    Color.clear.preference(
                                        key: LatestEdge.self,
                                        value: edge.frame(in: .named(TranscriptSpace.scroll)).maxY
                                    )
                                }
                            }
                            .accessibilityHidden(true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.top, 16)
                }
                .coordinateSpace(name: TranscriptSpace.scroll)
                .scrollDismissesKeyboard(.interactively)
                .onPreferenceChange(LatestEdge.self) { edge in
                    guard let edge else { return }
                    nearLatest = edge <= viewport.size.height + 56
                }
                .onAppear {
                    nearLatest = true
                    reveal(focus, with: scroll)
                }
                .onChange(of: focus) { previous, current in
                    switch (previous, current) {
                    case (_, .approval), (.approval, .transcript):
                        reveal(current, with: scroll)
                    case (.transcript, .transcript):
                        if nearLatest { reveal(current, with: scroll) }
                    }
                }
                .onChange(of: viewport.size.height) { _, _ in
                    if nearLatest, page.command == nil {
                        scroll.scrollTo(ScrollPoint.latest, anchor: .bottom)
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if page.command == nil, !nearLatest, !messages.isEmpty {
                        Button {
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                                scroll.scrollTo(ScrollPoint.latest, anchor: .bottom)
                            }
                        } label: {
                            Label("Latest", systemImage: "arrow.down")
                                .font(.footnote.weight(.semibold))
                                .padding(.horizontal, 14)
                                .frame(minHeight: 44)
                                .background { Capsule().fill(canvas).overlay { Capsule().fill(surface) } }
                                .overlay { Capsule().strokeBorder(.white.opacity(0.14)) }
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(accent)
                        .accessibilityLabel("Jump to latest message")
                        .padding([.trailing, .bottom], 12)
                    }
                }
            }
        }
    }

    private func reveal(_ focus: ScrollFocus, with scroll: ScrollViewProxy) {
        switch focus {
        case .approval:
            scroll.scrollTo(ScrollPoint.approval, anchor: .top)
        case .transcript:
            scroll.scrollTo(ScrollPoint.latest, anchor: .bottom)
        }
    }

    private var emptyTranscript: some View {
        VStack(spacing: 6) {
            Text("No messages yet")
                .font(.headline)
            if !session.busy, !session.refreshNeeded, session.pending == nil,
               !(mode.isLive && session.page?.blocked != nil) {
                Text("Send a message to start the conversation.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func messageRow(_ message: String, detail: MessageDetail?, isUser: Bool) -> some View {
        if isUser {
            HStack(alignment: .top, spacing: 0) {
                Spacer(minLength: 36)
                TranscriptContent(message: message, detail: detail)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 17))
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("You")
            }
        } else {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("Assistant")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    CopyMessageButton(message: message)
                        .id(Data(message.utf8))
                }
                TranscriptContent(message: message, detail: detail)
                    .id(Data(message.utf8))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private struct CopyMessageButton: View {
        let message: String
        @State private var copyEvent: UUID?

        var body: some View {
            Button {
                UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: message]], options: [.localOnly: true])
                copyEvent = UUID()
                AccessibilityNotification.Announcement("Message copied").post()
            } label: {
                Image(systemName: copyEvent == nil ? "doc.on.doc" : "checkmark")
                    .font(.subheadline.weight(copyEvent == nil ? .regular : .semibold))
                    .foregroundStyle(copyEvent == nil ? .secondary : accent)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copyEvent == nil ? "Copy assistant message" : "Assistant message copied")
            .task(id: copyEvent) {
                guard copyEvent != nil else { return }
                do { try await Task.sleep(for: .seconds(2)) }
                catch { return }
                copyEvent = nil
            }
        }
    }

    private func dock(_ page: ResultPage, target: WriteTarget) -> some View {
        let showsComposer = page.command == nil && !session.refreshNeeded && session.pending == nil

        return VStack(alignment: .leading, spacing: 8) {
            if session.busy {
                ProgressView("Working…")
                    .font(.footnote)
            }
            if !session.notice.isEmpty {
                Text(verbatim: session.notice)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .textSelection(.enabled)
            }
            if let blocked = page.blocked, mode.isLive {
                Text(verbatim: blocked.isEmpty ? "The Mac is blocking new messages." : blocked)
                    .font(.footnote)
                    .foregroundStyle(.orange)
                    .textSelection(.enabled)
            }
            if session.refreshNeeded {
                if session.notice.isEmpty && !session.busy {
                    Text("Could not refresh the session.")
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
                dockAction("Refresh session") { submit("refresh", nil) }
            } else if let pending = session.pending, !pending.isDecision {
                if session.notice.isEmpty && !session.busy {
                    Text("Waiting for confirmation from the Mac.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                if mode.isLive {
                    dockAction("Check delivery") { submit("check", nil) }
                }
                if session.thread.replyOutcomeUnknown {
                    dockAction("I checked the Mac. Edit draft") { submit("edit", pending.target) }
                } else if pending.matches(page, mode: mode) {
                    dockAction(pending.retryLabel) { submit("retry", pending.target) }
                } else if pending.request.images != nil && page.attachments != true {
                    dockAction("Edit draft") { submit("edit", pending.target) }
                }
            } else if showsComposer {
                composer(page, target: target)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(alignment: .top) { Divider() }
        .onChange(of: showsComposer) { _, visible in
            if !visible { composing = false }
        }
    }

    private func dockAction(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(controlsDisabled ? .secondary : accent)
        .disabled(controlsDisabled)
    }

    private func composer(_ page: ResultPage, target: WriteTarget) -> some View {
        let blocked = mode.isLive && page.blocked != nil
        let canSend = !controlsDisabled && !blocked && session.composer.canSend &&
            (page.attachments == true || session.composer.items.isEmpty)
        let prompt = dynamicTypeSize.isAccessibilitySize ? "Message" :
            (mode.isLive ? "Message the session" : "Message the test agent")
        let maximumLines = dynamicTypeSize.isAccessibilitySize ? (composing ? 2 : 3) : 5

        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .bottom, spacing: 8) {
                TextField(prompt, text: $session.draft, axis: .vertical)
                    .font(.body)
                    .lineLimit(1...maximumLines)
                    .textFieldStyle(.plain)
                    .focused($composing)
                    .disabled(session.busy)
                    .padding(.leading, 12)
                    .padding(.vertical, 11)
                    .frame(minHeight: 44)
                    .accessibilityLabel("Message")
                Button {
                    composing = false
                    submit("reply", target)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(canSend ? canvas : .secondary)
                        .frame(width: 34, height: 34)
                        .background(canSend ? accent : surface, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
                .accessibilityLabel("Send message")
            }
            if page.attachments == true || !session.composer.items.isEmpty {
                AttachmentComposer(draft: session.composer, disabled: controlsDisabled, canAttach: page.attachments == true)
                    .id(ObjectIdentifier(session.composer))
                    .padding(.horizontal, 12)
            }
            if let warning = page.attachments != true && !session.composer.items.isEmpty
                ? "Update Orbit on your Mac to send attachments." : session.composer.textWarning {
                Text(verbatim: warning).font(.footnote).foregroundStyle(.orange)
                    .padding(.horizontal, 12).padding(.bottom, 6)
            }
        }
        .padding(4)
        .background(surface, in: RoundedRectangle(cornerRadius: 21))
        .overlay {
            RoundedRectangle(cornerRadius: 21)
                .strokeBorder(composing ? accent.opacity(0.55) : .white.opacity(0.10))
                .allowsHitTesting(false)
        }
    }

    private func approvalActions(_ target: WriteTarget) -> some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 10))
            : AnyLayout(HStackLayout(spacing: 10))

        return layout {
            approvalAction("Deny", emphasized: false) { submit("deny", target) }
            approvalAction("Allow once", emphasized: true) { submit("allow", target) }
        }
        .disabled(controlsDisabled)
    }

    private func approvalAction(_ title: String, emphasized: Bool, action: @escaping () -> Void) -> some View {
        let highlighted = emphasized && !controlsDisabled
        return Button(action: action) {
            Text(title)
                .font(.body.weight(.semibold))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(highlighted ? canvas : (controlsDisabled ? .secondary : .primary))
                .background(highlighted ? accent : surface, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    #else
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Label("Orbit Mobile", systemImage: "laptopcomputer")
                Spacer()
                Text(session.route).foregroundStyle(.mint)
            }.font(.callout)
            if let page = session.page {
                let target = WriteTarget(page)
                let focus: ScrollFocus = page.command == nil
                    ? .latest(session: page.session, messageCount: page.messages?.count ?? 0, last: page.lastMessage ?? page.messages?.last)
                    : .approval(target)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: page.title ?? "Session").font(.title2.bold()).lineLimit(2)
                    if mode == .pilot {
                        Text("Pilot · Simulated agent · No commands run").foregroundStyle(.secondary)
                    } else if let folder = page.folder {
                        Text(verbatim: folder).foregroundStyle(.secondary)
                            .lineLimit(2).truncationMode(.middle)
                            .textSelection(.enabled)
                    }
                }
                Divider()
                ScrollViewReader { scroll in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            if let command = page.command {
                                approval(command, page: page, target: target).id(ScrollPoint.approval)
                            }
                            if let blocked = page.blocked, mode.isLive {
                                Text(verbatim: blocked.isEmpty ? "The Mac is blocking new messages." : blocked)
                                    .foregroundStyle(.orange)
                            }
                            if page.command != nil && page.messages?.isEmpty == false {
                                Divider()
                                Text("Conversation history").font(.caption).foregroundStyle(.secondary)
                                    .accessibilityAddTraits(.isHeader)
                            }
                            messages(page)
                            Color.clear.frame(height: 0).id(ScrollPoint.latest).accessibilityHidden(true)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .onChange(of: focus, initial: true) { _, focus in
                        switch focus {
                        case .approval:
                            scroll.scrollTo(ScrollPoint.approval, anchor: .top)
                        case .latest:
                            scroll.scrollTo(ScrollPoint.latest, anchor: .bottom)
                        }
                    }
                }
                if session.busy { ProgressView("Working…") }
                if !session.notice.isEmpty { Text(verbatim: session.notice).foregroundStyle(.orange) }
                if session.refreshNeeded {
                    if session.notice.isEmpty && !session.busy {
                        Text("Could not refresh the session.").foregroundStyle(.orange)
                    }
                    Button("Refresh session") { submit("refresh", nil) }.disabled(controlsDisabled)
                } else if let pending = session.pending {
                    if !pending.isDecision {
                        if mode.isLive {
                            Button("Check delivery") { submit("check", nil) }.disabled(controlsDisabled)
                        }
                        if session.thread.replyOutcomeUnknown {
                            Button("I checked the Mac. Edit draft") { submit("edit", pending.target) }.disabled(controlsDisabled)
                        } else if pending.matches(page, mode: mode) {
                            Button(pending.retryLabel) { submit("retry", pending.target) }.disabled(controlsDisabled)
                        }
                    }
                } else if page.command == nil {
                    HStack {
                        TextField(mode.isLive ? "Message the session" : "Message the test agent",
                                  text: $session.draft, axis: .vertical)
                            .lineLimit(1...4).textFieldStyle(.roundedBorder)
                            .disabled(session.busy)
                        Button { submit("reply", target) } label: {
                            Image(systemName: "arrow.up.circle.fill").font(.title)
                        }.buttonStyle(.plain).foregroundStyle(.cyan)
                            .accessibilityLabel("Send message")
                            .disabled(controlsDisabled || (mode.isLive && page.blocked != nil) ||
                                      session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
        }
        .padding(22)
        .background(Color(white: 0.07))
        .preferredColorScheme(.dark)
    }

    private func messages(_ page: ResultPage) -> some View {
        ForEach(Array((page.messages ?? []).enumerated()), id: \.offset) { index, message in
            let user = mode.isLive ? page.roles?[index] == "user" : index.isMultiple(of: 2)
            TranscriptContent(message: message, detail: page.detail(at: index)).padding(12)
                .background(user ? Color(red: 0.09, green: 0.23, blue: 0.34) : Color(white: 0.16),
                            in: RoundedRectangle(cornerRadius: 14))
                .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
                .accessibilityLabel(Text(user ? "User" : "Assistant") + Text(". ") + Text(verbatim: message))
        }
    }

    #endif

    private var controlsDisabled: Bool { session.busy || checking }

    private func approval(_ command: String, page: ResultPage, target: WriteTarget) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Current approval", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                .accessibilityAddTraits(.isHeader)
            if mode.isLive {
                Text("Target").font(.caption).foregroundStyle(.secondary)
                exactText(page.title ?? "")
                exactText(page.folder ?? "")
                exactText(page.session ?? "").font(.caption)
                Text("Command").font(.caption).foregroundStyle(.secondary)
            }
            exactText(command).monospaced()
            if session.decided == target {
                Text("Waiting for the Mac to update this approval.").foregroundStyle(.secondary)
            } else if !session.refreshNeeded {
                if let pending = session.pending {
                    if pending.isDecision && pending.target == target {
                        #if os(iOS)
                        dockAction(pending.retryLabel) { submit("retry", target) }
                        #else
                        Button(pending.retryLabel) { submit("retry", target) }.disabled(controlsDisabled)
                        #endif
                    }
                } else {
                    #if os(iOS)
                    approvalActions(target)
                    #else
                    HStack {
                        Button("Deny") { submit("deny", target) }.buttonStyle(.bordered)
                        Spacer()
                        Button("Allow once") { submit("allow", target) }.buttonStyle(.borderedProminent)
                    }.controlSize(.large).disabled(controlsDisabled)
                    #endif
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func exactText(_ value: String) -> some View {
        Text(verbatim: value).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}
