import SwiftUI
#if os(iOS)
import VisionKit
import AVFoundation
import LocalAuthentication
import Security
#elseif os(macOS)
import AppKit
#endif

enum SessionMode: Int, Codable {
    case pilot = 1
    case live = 2
    case home = 3

    var isLive: Bool { self != .pilot }
}

struct Invitation: Decodable {
    let orbit: Int
    let token: String
    let address: String
}

struct Credential: Codable {
    let identity: Identity
    let address: String
    let mode: SessionMode

    init(identity: Identity, address: String, mode: SessionMode) {
        self.identity = identity
        self.address = address
        self.mode = mode
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        identity = try values.decode(Identity.self, forKey: .identity)
        address = try values.decode(String.self, forKey: .address)
        mode = try values.decodeIfPresent(SessionMode.self, forKey: .mode) ?? .pilot
    }

    #if os(iOS)
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "OrbitMobilePilot",
         kSecAttrAccount as String: "pairedMac"]
    }
    func save() throws {
        var item = Self.query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = try JSONEncoder().encode(self)
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw PilotError.invalidAddress }
    }
    static func load() throws -> Self? {
        var item = query
        item[kSecReturnData as String] = true
        var data: CFTypeRef?
        let result = SecItemCopyMatching(item as CFDictionary, &data)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let value = data as? Data else { throw PilotError.invalidAddress }
        return try JSONDecoder().decode(Self.self, from: value)
    }
    #endif
}

@MainActor @Observable final class StartDraft {
    private(set) var choices: HomePage
    var text = ""
    var project: String?
    private(set) var model: String?
    var effort: String?

    init(_ choices: HomePage) {
        self.choices = choices
        project = choices.projects.first?.id
        model = choices.models.first?.id
        effort = choices.models.first?.effort
    }

    var selectedProject: HomeProject? { choices.projects.first { $0.id == project } }
    var selectedModel: HomeModel? { choices.models.first { $0.id == model } }
    var hasApprovedSelection: Bool {
        guard selectedProject != nil, let selectedModel, let effort else { return false }
        return effort == selectedModel.effort || selectedModel.efforts.contains(effort)
    }

    func selectModel(_ id: String?) {
        model = id
        effort = selectedModel?.effort
    }

    func updateChoices(_ choices: HomePage) {
        self.choices = choices
        if selectedProject == nil { project = nil }
        if let selectedModel {
            if let effort, effort != selectedModel.effort && !selectedModel.efforts.contains(effort) {
                self.effort = nil
            }
        } else {
            selectModel(nil)
        }
    }
}

@MainActor @Observable final class Device {
    enum StartDelivery { case unconfirmed, missing, unknown }

    let session = Session()
    var credential: Credential?
    var scanning = false
    var connecting = false
    var code = ""
    var error = ""
    var online = false
    var checking = false

    private(set) var home: HomePage?
    private(set) var homeOffsets = [0]
    private(set) var threadID: String?
    private(set) var homeNotice = ""
    private var startDraft: StartDraft?
    private var showingComposer = false
    private(set) var startNotice = ""
    private(set) var pendingStart: Request?
    private(set) var startDelivery: StartDelivery = .unconfirmed
    private var threadStates: [Data: Session.ThreadState] = [:]

    var mode: SessionMode { credential?.mode ?? .pilot }
    var navigating: Bool { connecting || checking || session.busy }
    var composer: StartDraft? { showingComposer ? startDraft : nil }
    var canLeaveComposer: Bool { pendingStart == nil || startDelivery == .missing }
    var canRetryStart: Bool {
        guard startDelivery == .missing, let pendingStart, let home, let startDraft,
              let revision = pendingStart.revision, revision.utf8.elementsEqual(home.revision.utf8),
              startDraft.hasApprovedSelection else { return false }
        return pendingStart.project == startDraft.project && pendingStart.model == startDraft.model &&
            pendingStart.effort == startDraft.effort
    }
    var unavailable: String {
        mode.isLive ? "Mac unavailable. Reconnect to open the session." :
            "Mac unavailable. Check that the pilot is still open."
    }

    #if os(iOS)
    private var started = false
    private var phase: ScenePhase = .inactive
    private var foreground = UUID()
    private var unlocked = false
    private var reconnectOnActive = false
    private var authentication: LAContext?

    func sceneChanged(_ phase: ScenePhase) {
        self.phase = phase
        guard phase == .background else { return }
        foreground = UUID()
        authentication?.invalidate()
        if mode.isLive {
            unlocked = false
            reconnectOnActive = true
            disconnect()
        }
    }

    private func authenticate(_ reason: String) async -> Bool {
        guard phase == .active else { return false }
        let context = LAContext()
        let attempt = foreground
        authentication = context
        defer {
            context.invalidate()
            authentication = nil
        }
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else {
                return false
            }
            // The system prompt may briefly leave the scene inactive after it returns.
            while phase == .inactive && foreground == attempt {
                try await Task.sleep(for: .milliseconds(50))
            }
            return phase == .active && foreground == attempt && !Task.isCancelled
        } catch {
            return false
        }
    }
    #endif

    func start() async {
        #if os(macOS)
        NSApp.activate()
        guard let line = readLine() else { exit(1) }
        await pair(line)
        #else
        guard !started else { return }
        started = true
        do { credential = try Credential.load() }
        catch { self.error = "Could not open the saved connection." }
        reconnectOnActive = credential?.mode.isLive == true
        if credential?.mode == .pilot {
            error = "A test Mac is saved. Forget it to scan a new code."
        }
        #endif
    }

    func pair(_ payload: String) async {
        guard !connecting, credential == nil else { return }
        scanning = false
        connecting = true
        error = ""
        do {
            guard payload.utf8.count < 3000 else { throw PilotError.oversized }
            let invite = try JSONDecoder().decode(Invitation.self, from: Data(payload.utf8))
            guard let mode = SessionMode(rawValue: invite.orbit),
                  UUID(uuidString: invite.token) != nil else { throw PilotError.invalidAddress }
            #if os(macOS)
            guard mode == .pilot else { throw PilotError.invalidAddress }
            #endif
            let value = try await claim(invite, mode: mode)
            #if os(iOS)
            try value.save()
            #endif
            credential = value
        } catch {
            self.error = "Couldn’t pair. Get a new code from the Mac."
            #if os(macOS)
            if verifying { exit(1) }
            #endif
        }
        connecting = false
        code = ""
        guard credential != nil else { return }
        #if os(iOS)
        if phase != .active {
            reconnectOnActive = true
            return
        }
        #endif
        await reconnect()
    }

    private func claim(_ invite: Invitation, mode: SessionMode) async throws -> Credential {
        let identity = try Identity.generate()
        let bootstrap = try Phone(address: invite.address, identity: identity)
        #if os(iOS)
        let attempt = foreground
        let permitted: @MainActor @Sendable () -> Bool = { [weak self] in
            guard let self else { return false }
            return self.phase == .active && self.foreground == attempt
        }
        #else
        let permitted: (@MainActor @Sendable () -> Bool)? = nil
        #endif
        do {
            let response = try await bootstrap.send(Request(action: "pair", orbit: mode.rawValue, text: invite.token), permitted: permitted)
            guard response.status == "confirm", let digits = response.code, digits.utf8.count == 6,
                  digits.utf8.allSatisfy({ (48...57).contains($0) }) else { throw PilotError.invalidAddress }
            code = digits
            #if os(macOS)
            if verifying { FileHandle.standardOutput.write(Data((digits + "\n").utf8)) }
            #endif
            let end = ContinuousClock.now.advanced(by: .seconds(120))
            while true {
                try await Task.sleep(for: .milliseconds(750))
                let grant = try await bootstrap.send(Request(action: "claim"), permitted: permitted)
                if grant.status == "paired", let address = grant.address, address != invite.address {
                    await bootstrap.client.close()
                    return Credential(identity: identity, address: address, mode: mode)
                }
                guard grant.status == "waiting", ContinuousClock.now < end else { throw PilotError.invalidAddress }
            }
        } catch {
            await bootstrap.client.close()
            throw error
        }
    }

    private func disconnect() {
        online = false
        if let phone = session.phone {
            session.phone = nil
            Task { await phone.client.close() }
        }
    }

    private func permits(_ phone: Phone) -> Bool {
        guard session.phone === phone else { return false }
        #if os(iOS)
        return phase == .active && (mode == .pilot || unlocked)
        #else
        return true
        #endif
    }

    private func refresh(_ phone: Phone) async throws {
        guard mode == .home else {
            try await session.refresh(using: phone, mode: mode) { [weak self] in
                self?.permits(phone) == true
            }
            return
        }
        if let threadID {
            let result = try await send(Request(action: "read", session: threadID), via: phone)
            if result.status != "unavailable" {
                try session.apply(result, mode: mode, requestedSession: threadID)
                return
            }
            selectThread(nil)
            homeNotice = "This session is unavailable."
        }
        try await readHome(via: phone, offsets: homeOffsets)
    }

    private func send(_ request: Request, via phone: Phone) async throws -> ResultPage {
        let result = try await phone.send(request) { [weak self] in self?.permits(phone) == true }
        guard permits(phone) else { throw PilotError.inactive }
        return result
    }

    private func readHome(via phone: Phone, offsets: [Int]) async throws {
        let offset = offsets.last ?? 0
        let result = try await send(Request(action: "read", offset: offset == 0 ? nil : offset), via: phone)
        let page = try HomePage(result)
        home = page
        homeOffsets = offsets
        startDraft?.updateChoices(page)
    }

    private func selectThread(_ id: String?) {
        if let threadID { threadStates[Data(threadID.utf8)] = session.thread }
        threadID = id
        session.thread = id.flatMap { threadStates.removeValue(forKey: Data($0.utf8)) } ?? .init()
        session.page = nil
    }

    private func checkThreadReceipt(via phone: Phone) async throws {
        // Check the receipt first. An accepted reply can already have made the thread busy.
        guard mode.isLive, let pending = session.pending else { return }
        let request = Request(action: "receipt", id: pending.request.id, session: pending.request.session)
        let receipt = try await send(request, via: phone)
        if ["accepted", "answered", "stale", "unknown"].contains(receipt.status) {
            session.pending = nil
            if !pending.isDecision && receipt.status == "accepted" { session.draft = "" }
            if mode == .home && pending.isDecision && ["accepted", "answered"].contains(receipt.status) {
                session.decided = pending.target
            }
            session.notice = ["accepted", "answered"].contains(receipt.status)
                ? "" : "Check the previous request on the Mac before trying again."
        }
    }

    func reconnect() async {
        guard let credential, !connecting, !checking, !session.busy else { return }
        #if os(iOS)
        guard phase == .active else { return }
        reconnectOnActive = false
        #endif
        connecting = true
        error = ""
        disconnect()
        defer { connecting = false }

        #if os(iOS)
        if mode.isLive {
            unlocked = false
            guard await authenticate("Unlock your Mac session.") else {
                error = "Unlock your Mac session to connect."
                return
            }
            unlocked = true
        }
        #endif
        do {
            let phone = try Phone(address: credential.address, identity: credential.identity)
            session.phone = phone
            if pendingStart != nil { try await checkStartReceipt(via: phone) }
            try await checkThreadReceipt(via: phone)
            try await refresh(phone)
            let direct = try await phone.client.path().isDirect
            guard permits(phone) else { throw PilotError.inactive }
            session.route = direct ? "Direct" : "Relay"
            online = true
        } catch {
            disconnect()
            self.error = unavailable
        }
    }

    func update() async {
        #if os(iOS)
        if reconnectOnActive && phase == .active && !connecting && !checking && !session.busy {
            // Authentication can change the scene phase and cancel the polling task.
            Task { await reconnect() }
            return
        }
        #endif
        guard online, !navigating, composer == nil, session.pending == nil, !session.refreshNeeded,
              let phone = session.phone, permits(phone) else { return }
        checking = true
        defer { checking = false }
        do {
            try await refresh(phone)
        } catch {
            guard !Task.isCancelled, permits(phone) else { return }
            disconnect()
            self.error = "Connection lost. Reconnect to refresh the session."
        }
    }

    func openThread(_ id: String) async {
        guard mode == .home, online, !navigating, threadID == nil, composer == nil,
              home?.cards.contains(where: { $0.session.utf8.elementsEqual(id.utf8) }) == true,
              let phone = session.phone, permits(phone) else { return }
        session.busy = true
        defer { session.busy = false }
        homeNotice = ""
        selectThread(id)
        do {
            try await checkThreadReceipt(via: phone)
            try await refresh(phone)
        } catch {
            connectionLost(phone)
        }
    }

    func backToHome() {
        guard mode == .home, online, !navigating, canLeaveComposer,
              let phone = session.phone, permits(phone) else { return }
        if threadID != nil { selectThread(nil) }
        if showingComposer {
            if startDelivery == .missing { resumeStartEditing() }
            showingComposer = false
        }
        homeNotice = ""
    }

    func changeHomePage(next: Bool) async {
        guard mode == .home, online, !navigating, threadID == nil, composer == nil,
              let home, let phone = session.phone, permits(phone) else { return }
        let offsets: [Int]
        if next {
            guard home.more, !home.cards.isEmpty, let offset = homeOffsets.last else { return }
            offsets = homeOffsets + [offset + home.cards.count]
        } else {
            guard homeOffsets.count > 1 else { return }
            offsets = Array(homeOffsets.dropLast())
        }
        session.busy = true
        defer { session.busy = false }
        do {
            try await readHome(via: phone, offsets: offsets)
            homeNotice = ""
        } catch {
            connectionLost(phone)
        }
    }

    func compose() {
        guard mode == .home, online, !navigating, threadID == nil, composer == nil,
              let home, canCompose,
              let phone = session.phone, permits(phone) else { return }
        if startDraft == nil { startDraft = StartDraft(home) }
        showingComposer = true
        homeNotice = ""
    }

    var canCompose: Bool {
        startDraft != nil || (home?.projects.isEmpty == false && home?.models.isEmpty == false)
    }

    func startSession(_ draft: StartDraft, revision: String, retryID: String?) async {
        guard mode == .home, online, !navigating, threadID == nil, composer === draft,
              let phone = session.phone, permits(phone) else { return }
        let previous = pendingStart
        let previousDelivery = startDelivery
        let previousNotice = startNotice
        let request: Request
        if let retryID {
            guard let previous, previous.id == retryID, canRetryStart else { return }
            request = previous
        } else {
            guard previous == nil, let home, home.revision.utf8.elementsEqual(revision.utf8),
                  draft.hasApprovedSelection, let project = draft.selectedProject, let model = draft.selectedModel,
                  let effort = draft.effort,
                  !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            request = Request(action: "start", id: UUID().uuidString, text: draft.text,
                              project: project.id, model: model.id, effort: effort, revision: revision)
        }
        session.busy = true
        defer { session.busy = false }
        startNotice = ""
        pendingStart = request
        startDelivery = .unconfirmed

        let result: ResultPage
        do {
            // Inactive from Phone.send means the write was never attempted.
            result = try await phone.send(request) { [weak self] in self?.permits(phone) == true }
        } catch PilotError.inactive {
            pendingStart = previous
            startDelivery = previousDelivery
            startNotice = previousNotice
            return
        } catch PilotError.oversized {
            pendingStart = previous
            startDelivery = previousDelivery
            startNotice = "This request is too large to send."
            return
        } catch {
            startNotice = "No receipt. Check delivery before starting again."
            connectionLost(phone)
            return
        }
        guard permits(phone) else {
            startNotice = "Check delivery before starting again."
            return
        }

        if acceptStart(result) {
            await refreshAfterStart(via: phone)
            return
        }
        switch result.status {
        case "invalid": startNotice = "Enter up to 1,000 characters of plain text. Commands require the Mac."
        case "failed": startNotice = "The Mac couldn’t start the session."
        case "stale": startNotice = "The Mac’s options changed. Review them before starting again."
        case "denied": startNotice = "The Mac denied this request."
        default:
            startNotice = "No confirmation. Check delivery before starting again."
            return
        }
        pendingStart = nil
        if result.status == "stale" || result.status == "failed" { await refreshAfterStart(via: phone) }
    }

    func checkStartDelivery() async {
        guard mode == .home, online, !navigating, pendingStart != nil,
              let phone = session.phone, permits(phone) else { return }
        session.busy = true
        defer { session.busy = false }
        do {
            try await checkStartReceipt(via: phone)
            try await refresh(phone)
        } catch {
            connectionLost(phone)
        }
    }

    private func checkStartReceipt(via phone: Phone) async throws {
        guard let pendingStart else { return }
        if startDelivery != .unknown { startDelivery = .unconfirmed }
        let receipt = try await send(Request(action: "receipt", id: pendingStart.id), via: phone)
        if acceptStart(receipt) { return }
        switch receipt.status {
        case "missing":
            if startDelivery != .unknown {
                startDelivery = .missing
                startNotice = "The Mac has no receipt for this request."
            }
        case "unknown":
            startDelivery = .unknown
            startNotice = "The Mac couldn’t confirm delivery. Check Home on your Mac before editing or starting again."
        case "failed":
            self.pendingStart = nil
            startDelivery = .unconfirmed
            startNotice = "The Mac couldn’t start the session."
        default:
            if startDelivery != .unknown {
                startNotice = "No confirmation. Check delivery before starting again."
            }
        }
    }

    func resumeStartEditing() {
        guard online, !navigating, composer != nil, pendingStart != nil,
              startDelivery == .missing || startDelivery == .unknown,
              let phone = session.phone, permits(phone) else { return }
        pendingStart = nil
        startNotice = startDelivery == .unknown ? "The previous start remains unconfirmed." : ""
        startDelivery = .unconfirmed
    }

    private func acceptStart(_ result: ResultPage) -> Bool {
        guard result.status == "accepted", let id = result.session, !id.isEmpty else { return false }
        pendingStart = nil
        startDelivery = .unconfirmed
        startDraft = nil
        showingComposer = false
        startNotice = ""
        homeNotice = ""
        selectThread(id)
        return true
    }

    private func refreshAfterStart(via phone: Phone) async {
        do { try await refresh(phone) }
        catch { connectionLost(phone) }
    }

    private func connectionLost(_ phone: Phone) {
        guard session.phone === phone else { return }
        disconnect()
        error = "Connection lost. Reconnect to check the Mac."
    }

    func submit(_ action: String, shown: WriteTarget?) async {
        guard online, !navigating, let page = session.page,
              let phone = session.phone, permits(phone) else { return }
        session.busy = true
        defer { session.busy = false }

        if action == "refresh" && session.refreshNeeded {
            await refreshAfterReceipt(phone, notice: session.notice)
            return
        }

        let previous = session.pending
        let write: PendingWrite
        if action == "retry" {
            guard let previous, previous.target == shown else { return }
            write = previous
        } else {
            guard previous == nil, !session.refreshNeeded,
                  ["reply", "allow", "deny"].contains(action), WriteTarget(page) == shown else { return }
            let text = action == "reply" ? session.draft : nil
            if let text {
                guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                guard text.utf16.count <= 1000 else {
                    session.notice = "Please shorten this reply to 1,000 characters."
                    return
                }
            }
            write = PendingWrite(request: Request(action: action, id: UUID().uuidString,
                                                  session: page.session, text: text, generation: page.generation),
                                 target: WriteTarget(page))
        }
        guard write.matches(page, mode: mode),
              !write.isDecision || session.decided != write.target else { return }

        #if os(iOS)
        if mode.isLive && write.isDecision {
            let reason = write.request.action == "allow" ? "Confirm Allow once for this command." :
                "Confirm Deny for this command."
            guard await authenticate(reason), permits(phone) else {
                if previous == nil { session.notice = "Authenticate to decide on this command." }
                return
            }
        }
        #endif

        if mode.isLive && (write.isDecision || previous != nil) {
            do {
                try await refresh(phone)
            } catch {
                if permits(phone) {
                    disconnect()
                    self.error = unavailable
                }
                return
            }
            guard let latest = session.page, write.matches(latest, mode: mode) else {
                if previous == nil { session.notice = "The approval changed. Review the current session." }
                return
            }
        }
        guard online, permits(phone) else { return }

        session.pending = write
        let receipt: ResultPage
        do {
            receipt = try await phone.send(write.request) { [weak self] in
                self?.online == true && self?.permits(phone) == true
            }
        } catch PilotError.inactive {
            session.pending = previous
            return
        } catch PilotError.oversized {
            session.pending = previous
            session.notice = "This request is too large to send."
            return
        } catch {
            session.notice = "No receipt. The request’s outcome is unknown."
            if mode.isLive && permits(phone) {
                disconnect()
                self.error = "Connection lost. Reconnect to check the session."
            }
            return
        }

        if mode == .home && !permits(phone) { return }
        let notice: String
        switch receipt.status {
        case "accepted", "answered":
            if write.request.action == "reply" { session.draft = "" }
            if mode.isLive && write.isDecision { session.decided = write.target }
            notice = ""
        case "unknown", "conflict":
            if !write.isDecision { session.draft = "" }
            notice = "Delivery is uncertain. Check the session on your Mac before sending again."
        case "invalid": notice = "The Mac rejected this request."
        case "stale":
            if mode.isLive && write.isDecision { session.decided = write.target }
            notice = "The request changed. Review the current session."
        case "busy": notice = "The Mac is busy. Check the session before trying again."
        case "blocked": notice = receipt.blocked ?? "The Mac is blocking new messages."
        default:
            session.notice = "No confirmation. The request’s outcome is unknown."
            return
        }
        session.pending = nil
        session.refreshNeeded = true
        await refreshAfterReceipt(phone, notice: notice)
    }

    private func refreshAfterReceipt(_ phone: Phone, notice: String) async {
        session.notice = notice
        guard permits(phone) else { return }
        do {
            try await refresh(phone)
        } catch {
            guard permits(phone) else { return }
            if mode.isLive {
                disconnect()
                self.error = "Reconnect to refresh the session."
            }
        }
    }

    #if os(iOS)
    func forget() {
        let result = SecItemDelete(Credential.query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else {
            disconnect()
            error = "Unlock your phone to forget this Mac."
            return
        }
        disconnect()
        credential = nil
        unlocked = false
        reconnectOnActive = false
        session.page = nil
        session.thread = .init()
        threadStates.removeAll()
        threadID = nil
        home = nil
        homeOffsets = [0]
        homeNotice = ""
        startDraft = nil
        showingComposer = false
        startNotice = ""
        pendingStart = nil
        startDelivery = .unconfirmed
        error = ""
    }
    #endif

    #if os(macOS)
    var verifying: Bool { ProcessInfo.processInfo.environment["PILOT_CAPTURE"] == "verify" }
    func verify() async {
        guard verifying else { return }
        guard online else { exit(1) }
        await reconnect()
        guard online else { exit(1) }
        session.draft = "Rerun just the two failing checks."
        await submit("reply", shown: session.page.map(WriteTarget.init))
        guard session.page?.command == "npm test" else { exit(1) }
        try? await Task.sleep(for: .milliseconds(400))
        await submit("allow", shown: session.page.map(WriteTarget.init))
        guard session.page?.messages?.last == "Simulated rerun complete." else { exit(1) }
        NSApp.terminate(nil)
    }
    #endif
}

struct DeviceView: View {
    @State private var device = Device()
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            #if os(iOS)
            if phase == .active { content }
            else { Color.black.ignoresSafeArea().accessibilityHidden(true) }
            #else
            content
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .preferredColorScheme(.dark)
        #if os(iOS)
        .onChange(of: phase, initial: true) { _, phase in device.sceneChanged(phase) }
        .sheet(isPresented: $device.scanning) {
            if phase == .active {
                Scanner { payload in
                    guard device.scanning else { return }
                    device.scanning = false
                    Task { await device.pair(payload) }
                }
            } else {
                Color.black.ignoresSafeArea()
            }
        }
        .privacySensitive()
        #endif
        .task {
            await device.start()
            #if os(macOS)
            await device.verify()
            #endif
        }
        .task(id: phase) {
            #if os(macOS)
            if device.verifying { return }
            #endif
            guard phase == .active else { return }
            while !Task.isCancelled {
                await device.update()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    private var content: some View {
        VStack(spacing: 18) {
            if device.online {
                #if os(iOS)
                if device.mode == .home {
                    homeContent
                } else {
                    conversation
                }
                #else
                conversation
                #endif
            } else if !device.code.isEmpty {
                Text("Confirm on your Mac").font(.title2.bold())
                Text(verbatim: device.code).font(.system(size: 42, weight: .semibold, design: .monospaced)).tracking(4)
                Text("Enter this code in the pairing window.")
            } else if device.connecting {
                ProgressView("Connecting…")
            } else {
                Image(systemName: "laptopcomputer").font(.largeTitle).foregroundStyle(.mint)
                Text("Orbit Mobile").font(.title.bold())
                if !device.error.isEmpty { Text(verbatim: device.error).foregroundStyle(.orange) }
                if device.mode == .home && device.composer != nil && !device.startNotice.isEmpty {
                    Text(verbatim: device.startNotice).foregroundStyle(.orange)
                        .multilineTextAlignment(.center).padding(.horizontal)
                }
                if device.credential != nil {
                    Button("Reconnect") { Task { await device.reconnect() } }
                        .buttonStyle(.borderedProminent).disabled(device.checking || device.session.busy)
                }
                #if os(iOS)
                scanButton
                #endif
            }
            #if os(iOS)
            if device.credential != nil && !device.connecting && !(device.online && device.mode == .home) {
                Button("Forget Mac", role: .destructive) { device.forget() }
                    .disabled(device.checking || device.session.busy)
            }
            #endif
        }
        .padding(.vertical)
    }

    private var conversation: some View {
        Conversation(session: device.session, mode: device.mode, checking: device.checking) { action, target in
            Task { await device.submit(action, shown: target) }
        }.disabled(phase != .active)
    }

    #if os(iOS)
    @ViewBuilder private var homeContent: some View {
        if let draft = device.composer {
            StartComposer(device: device, draft: draft)
        } else if let threadID = device.threadID {
            VStack(spacing: 0) {
                Button("Home", systemImage: "chevron.left") { device.backToHome() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 22)
                    .disabled(device.navigating)
                if device.session.page == nil {
                    Spacer()
                    ProgressView("Opening session…")
                    Spacer()
                } else {
                    conversation.id(Data(threadID.utf8))
                }
            }
        } else if let home = device.home {
            HomeList(device: device, page: home)
        }
    }

    @ViewBuilder var scanButton: some View {
        if device.credential == nil {
            Button("Scan Mac QR code") {
                Task {
                    guard await AVCaptureDevice.requestAccess(for: .video),
                          DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
                        device.error = "Camera unavailable. Check camera access in Settings."
                        return
                    }
                    device.scanning = true
                }
            }.buttonStyle(.borderedProminent).controlSize(.large)
        }
    }
    #endif
}

#if os(iOS)
private struct HomeList: View {
    let device: Device
    let page: HomePage

    private var sections: [[HomeCard]] {
        var sections: [[HomeCard]] = []
        for card in page.cards {
            if sections.last?.first?.section.utf8.elementsEqual(card.section.utf8) == true {
                sections[sections.count - 1].append(card)
            } else {
                sections.append([card])
            }
        }
        return sections
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Orbit Home").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                Menu("Mac", systemImage: "ellipsis.circle") {
                    Button("Forget Mac", role: .destructive) { device.forget() }
                }
                .labelStyle(.iconOnly)
                .disabled(device.navigating)
            }.padding(.horizontal)
            if !device.homeNotice.isEmpty {
                Text(verbatim: device.homeNotice).foregroundStyle(.orange).padding(.horizontal)
            }
            let groups = sections
            List {
                if groups.isEmpty {
                    Text("No sessions").foregroundStyle(.secondary)
                }
                ForEach(groups.indices, id: \.self) { index in
                    let cards = groups[index]
                    Section {
                        ForEach(cards) { card in
                            Button { Task { await device.openThread(card.session) } } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(verbatim: card.title).font(.headline)
                                        if !card.folder.isEmpty {
                                            Text(verbatim: card.folder).font(.subheadline).foregroundStyle(.secondary)
                                        }
                                        if !card.detail.isEmpty {
                                            Text(verbatim: card.detail).font(.subheadline)
                                        }
                                        if let group = card.group, !group.isEmpty {
                                            Label(group, systemImage: "rectangle.3.group").font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer()
                                    if card.pinned {
                                        Image(systemName: "pin.fill").accessibilityLabel("Pinned")
                                    }
                                    Image(systemName: "chevron.right").foregroundStyle(.secondary)
                                        .accessibilityHidden(true)
                                }.contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(device.navigating)
                        }
                    } header: {
                        if let section = cards.first?.section, !section.isEmpty {
                            Text(verbatim: section).textCase(nil)
                        }
                    }
                }
            }
            .id(device.homeOffsets.last ?? 0)

            if device.homeOffsets.count > 1 || (page.more && !page.cards.isEmpty) {
                HStack {
                    if device.homeOffsets.count > 1 {
                        Button("Previous page") { Task { await device.changeHomePage(next: false) } }
                    }
                    Spacer()
                    if page.more && !page.cards.isEmpty {
                        Button("Next page") { Task { await device.changeHomePage(next: true) } }
                    }
                }.disabled(device.navigating)
                    .padding(.horizontal)
            }
            Button { device.compose() } label: {
                Label("New session", systemImage: "square.and.pencil").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.horizontal)
            .disabled(device.navigating || !device.canCompose)
        }
    }
}

private struct StartComposer: View {
    let device: Device
    @Bindable var draft: StartDraft
    @State private var projectsExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button("Home", systemImage: "chevron.left") { device.backToHome() }
                .disabled(device.navigating || !device.canLeaveComposer)
                .padding(.horizontal)
            Text("New session").font(.title.bold()).padding(.horizontal)
                .accessibilityAddTraits(.isHeader)
            Form {
                Section {
                    TextField("Message", text: $draft.text, axis: .vertical).lineLimit(3...8)
                    projectSelection
                    modelAndEffort
                }.disabled(device.navigating || device.pendingStart != nil)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Effective permissions").fontWeight(.semibold)
                Text(verbatim: draft.choices.permissions).textSelection(.enabled)
                if !device.startNotice.isEmpty {
                    Text(verbatim: device.startNotice).foregroundStyle(.orange)
                }
                if device.startDelivery == .missing && !device.canRetryStart {
                    Text("Edit the draft to review the Mac’s current options.").foregroundStyle(.orange)
                } else if device.pendingStart == nil && !draft.hasApprovedSelection {
                    Text("Review the Mac’s current project, model, and effort before starting.")
                        .foregroundStyle(.orange)
                }
            }
            .font(.footnote)
            .padding(.horizontal)
            deliveryActions
        }
    }

    private var projectSelection: some View {
        DisclosureGroup(isExpanded: $projectsExpanded) {
            if draft.choices.projects.isEmpty {
                Text("No approved projects").foregroundStyle(.secondary)
            }
            ForEach(draft.choices.projects, id: \.id) { project in
                Button {
                    draft.project = project.id
                    projectsExpanded = false
                } label: {
                    HStack {
                        Text(verbatim: project.label).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if project.id == draft.project {
                            Image(systemName: "checkmark").accessibilityHidden(true)
                        }
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(project.id == draft.project ? .isSelected : [])
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text("Project")
                if let project = draft.selectedProject {
                    Text(verbatim: project.label).fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled).foregroundStyle(.secondary)
                } else {
                    Text("Select a project").foregroundStyle(.orange)
                }
            }
        }
    }

    private var modelAndEffort: some View {
        DisclosureGroup {
            Picker("Model", selection: Binding(get: { draft.model }, set: { draft.selectModel($0) })) {
                if draft.model == nil { Text("Select a model").tag(nil as String?) }
                ForEach(draft.choices.models, id: \.id) { model in
                    Text(verbatim: model.label).tag(Optional(model.id))
                }
            }
            if let model = draft.selectedModel, !model.efforts.isEmpty || draft.effort == nil {
                let efforts = model.efforts.contains(model.effort) ? model.efforts : [model.effort] + model.efforts
                Picker("Effort", selection: $draft.effort) {
                    if draft.effort == nil { Text("Select an effort").tag(nil as String?) }
                    ForEach(efforts, id: \.self) { effort in
                        effortLabel(effort).tag(Optional(effort))
                    }
                }
            }
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text("Model and effort")
                if let model = draft.selectedModel {
                    Text(verbatim: model.label).foregroundStyle(.secondary)
                    if let effort = draft.effort {
                        effortLabel(effort).foregroundStyle(.secondary)
                    } else {
                        Text("Select an effort").foregroundStyle(.orange)
                    }
                } else {
                    Text("Select a model").foregroundStyle(.orange)
                }
            }
        }
    }

    private func effortLabel(_ effort: String) -> Text {
        effort.isEmpty ? Text("Default effort") : Text(verbatim: effort.capitalized)
    }

    private var deliveryActions: some View {
        VStack(spacing: 8) {
            if device.session.busy { ProgressView("Working…") }
            if let pending = device.pendingStart {
                Button("Check delivery") { Task { await device.checkStartDelivery() } }
                if device.startDelivery == .unknown {
                    Button("I checked the Mac. Edit draft") { device.resumeStartEditing() }
                } else if device.startDelivery == .missing {
                    Button("Edit draft") { device.resumeStartEditing() }
                    if device.canRetryStart, let id = pending.id {
                        startButton("Retry same request", retryID: id)
                    }
                }
            } else {
                startButton("Start session", retryID: nil)
                    .disabled(!draft.hasApprovedSelection ||
                              draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .frame(maxWidth: .infinity)
        .controlSize(.large)
        .disabled(device.navigating)
        .padding(.horizontal)
    }

    private func startButton(_ title: LocalizedStringKey, retryID: String?) -> some View {
        let revision = draft.choices.revision
        return Button(title) {
            Task { await device.startSession(draft, revision: revision, retryID: retryID) }
        }
        .buttonStyle(.borderedProminent)
    }
}

struct Scanner: UIViewControllerRepresentable {
    let found: @MainActor (String) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(found) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let view = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        view.delegate = context.coordinator
        return view
    }
    func updateUIViewController(_ view: DataScannerViewController, context: Context) {
        do { try view.startScanning() } catch { found("") }
    }
    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: @MainActor (String) -> Void
        init(_ found: @escaping @MainActor (String) -> Void) { self.found = found }
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                if let payload = code.payloadStringValue { scanner.stopScanning(); found(payload); break }
            }
        }
    }
}
#endif

#if !COMPANION
@main struct OrbitDevice: App {
    #if os(macOS)
    @NSApplicationDelegateAdaptor(Delegate.self) var delegate
    class Delegate: NSObject, NSApplicationDelegate {
        func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    }
    #endif
    var body: some Scene {
        #if os(macOS)
        Window("Orbit Mobile", id: "mobile") { DeviceView() }.defaultSize(width: 390, height: 680)
            .defaultPosition(UnitPoint(x: 0.77, y: 0.5))
        #else
        WindowGroup { DeviceView() }
        #endif
    }
}
#endif
