import SwiftUI
#if os(macOS)
import AppKit
#endif

@MainActor
@Observable
final class Session {
    var page: ResultPage?
    var draft = ""
    var notice = "Connecting to the local pilot…"
    var busy = false
    var route = ""
    var pending: Request?
    var refreshNeeded = false
    var phone: Phone?

    func refresh() async throws {
        guard let phone else { return }
        let result = try await phone.send(Request(action: "read"))
        guard result.status == "ok" else { throw PilotError.missingResponse }
        refreshNeeded = false
        page = result
        notice = ""
    }

    func submit(_ action: String) async {
        guard !busy, let current = page, let phone else { return }
        busy = true
        defer { busy = false }
        let text = action == "reply" ? draft : nil
        do {
            if refreshNeeded { try await refresh(); return }
            let request = pending ?? Request(action: action, id: UUID().uuidString,
                session: current.session, text: text, generation: current.generation)
            if let text, text.utf16.count > 1000 {
                notice = "Please shorten this reply to 1,000 characters."
                return
            }
            pending = request
            let result = try await phone.send(request)
            pending = nil
            refreshNeeded = true
            if result.status == "accepted" { draft = "" }
            try await refresh()
            if result.status == "invalid" { notice = "Use a plain message up to 1,000 characters." }
            else if result.status == "stale" { notice = "Request changed. Review the new one." }
            else if !["accepted", "answered"].contains(result.status) { notice = result.status }
        } catch {
            notice = refreshNeeded ? "Could not refresh the session." : "No receipt. Check the same request again."
        }
    }
}

struct Conversation: View {
    @Bindable var session: Session
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Label("Orbit Mobile", systemImage: "laptopcomputer")
                Spacer()
                Text(session.route).foregroundStyle(.mint)
            }.font(.callout)
            Text(session.page?.title ?? "Session").font(.title2.bold())
            Text("Pilot · Simulated agent · No commands run").foregroundStyle(.secondary)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(Array((session.page?.messages ?? []).enumerated()), id: \.offset) { index, message in
                        let user = index.isMultiple(of: 2)
                        Text(message).padding(12)
                            .background(user ? Color(red: 0.09, green: 0.23, blue: 0.34) : Color(white: 0.16), in: RoundedRectangle(cornerRadius: 14))
                            .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
                    }
                }.frame(maxWidth: .infinity)
            }.defaultScrollAnchor(.bottom)
            if !session.notice.isEmpty { Text(session.notice).foregroundStyle(.orange) }
            if session.refreshNeeded || session.pending != nil {
                Button(session.refreshNeeded ? "Refresh session" : "Retry same request") {
                    Task { await session.submit("retry") }
                }.disabled(session.busy)
            } else if let command = session.page?.command {
                Label("Approval required", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                Text(command).monospaced()
                HStack {
                    Button("Deny") { Task { await session.submit("deny") } }.buttonStyle(.bordered)
                    Spacer()
                    Button("Allow once") { Task { await session.submit("allow") } }.buttonStyle(.borderedProminent)
                }.controlSize(.large).disabled(session.busy)
            } else {
                HStack {
                    TextField("Message the test agent", text: $session.draft, axis: .vertical)
                        .lineLimit(1...4).textFieldStyle(.roundedBorder)
                    Button { Task { await session.submit("reply") } } label: {
                        Image(systemName: "arrow.up.circle.fill").font(.title)
                    }.buttonStyle(.plain).foregroundStyle(.cyan)
                     .disabled(session.page == nil || session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.disabled(session.busy)
            }
        }
        .padding(22)
        .background(Color(white: 0.07))
        .preferredColorScheme(.dark)
    }
}
