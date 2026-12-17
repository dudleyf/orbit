import SwiftUI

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
        guard target == WriteTarget(page) else { return false }
        if isDecision { return page.command != nil && (mode == .pilot || page.generation != nil) }
        return page.command == nil && (mode == .pilot || page.blocked == nil)
    }
}

@MainActor @Observable final class Session {
    struct ThreadState {
        var draft = ""
        var notice = ""
        var pending: PendingWrite?
        var decided: WriteTarget?
        var refreshNeeded = false
    }

    var page: ResultPage?
    var thread = ThreadState()
    var draft: String {
        get { thread.draft }
        set { thread.draft = newValue }
    }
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
            } else if page?.session != id || page?.folder != result.folder {
                draft = ""
            }
        }
        if let pending, !pending.matches(result, mode: mode) {
            self.pending = nil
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
        case latest(session: String?, messageCount: Int, last: String?)
    }

    @Bindable var session: Session
    let mode: SessionMode
    let checking: Bool
    let submit: @MainActor (String, WriteTarget?) -> Void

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
                    ? .latest(session: page.session, messageCount: page.messages?.count ?? 0, last: page.messages?.last)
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
                        Button(pending.retryLabel) { submit("retry", pending.target) }.disabled(controlsDisabled)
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

    private var controlsDisabled: Bool { session.busy || checking }

    private func messages(_ page: ResultPage) -> some View {
        ForEach(Array((page.messages ?? []).enumerated()), id: \.offset) { index, message in
            let user = mode.isLive ? page.roles?[index] == "user" : index.isMultiple(of: 2)
            Text(verbatim: message).padding(12)
                .background(user ? Color(red: 0.09, green: 0.23, blue: 0.34) : Color(white: 0.16),
                            in: RoundedRectangle(cornerRadius: 14))
                .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
                .accessibilityLabel(Text(user ? "User" : "Assistant") + Text(". ") + Text(verbatim: message))
        }
    }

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
                        Button(pending.retryLabel) { submit("retry", target) }.disabled(controlsDisabled)
                    }
                } else {
                    HStack {
                        Button("Deny") { submit("deny", target) }.buttonStyle(.bordered)
                        Spacer()
                        Button("Allow once") { submit("allow", target) }.buttonStyle(.borderedProminent)
                    }.controlSize(.large).disabled(controlsDisabled)
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func exactText(_ value: String) -> some View {
        Text(verbatim: value).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}
