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
    static var pendingQuery: [String: Any] {
        var item = query
        item[kSecAttrAccount as String] = "pendingMac"
        return item
    }

    func stage() throws {
        guard mode.isLive else { throw PilotError.invalidAddress }
        let data = try JSONEncoder().encode(self)
        let status = SecItemUpdate(Self.pendingQuery as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound { try Self.insert(data, into: Self.pendingQuery) }
        else if status != errSecSuccess { throw PilotError.invalidAddress }
    }

    func save(replacingTest previous: Credential?) throws {
        let data = try JSONEncoder().encode(self)
        if let previous {
            // Leave the old pairing usable through scanning and Mac confirmation.
            // An unreadable or changed credential must never be overwritten.
            guard previous.mode == .pilot, mode.isLive, let stored = try Self.load(),
                  stored.mode == .pilot, stored.identity == previous.identity, stored.address == previous.address,
                  SecItemUpdate(Self.query as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecSuccess
            else { throw PilotError.invalidAddress }
            return
        }
        try Self.insert(data, into: Self.query)
    }

    private static func insert(_ data: Data, into query: [String: Any]) throws {
        var item = query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = data
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw PilotError.invalidAddress }
    }
    static func load(pending: Bool = false) throws -> Self? {
        var item = pending ? pendingQuery : query
        item[kSecReturnData as String] = true
        var data: CFTypeRef?
        let result = SecItemCopyMatching(item as CFDictionary, &data)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let value = data as? Data else { throw PilotError.invalidAddress }
        return try JSONDecoder().decode(Self.self, from: value)
    }
    #endif
}

struct StartSubmission {
    let request: Request
    let project: String
    let model: String
    let effort: String
    let permissions: String
}

@MainActor @Observable final class StartDraft {
    private(set) var choices: HomePage.StartOptions
    let message: MobileDraft
    private var customized = false
    private(set) var project: String?
    private(set) var model: String?
    private(set) var effort: String?

    init(_ choices: HomePage.StartOptions, message: MobileDraft = MobileDraft()) {
        self.choices = choices
        self.message = message
        useDefaults()
    }

    private func useDefaults() {
        project = choices.projects.first?.id
        model = choices.models.first?.id
        effort = choices.models.first?.effort
    }

    var selectedProject: HomeProject? { choices.projects.first { $0.id == project } }
    var selectedModel: HomeModel? { choices.models.first { $0.id == model } }
    var hasApprovedSelection: Bool { selection != nil }

    private var selection: (project: HomeProject, model: HomeModel, effort: String)? {
        guard let project = selectedProject, let model = selectedModel, let effort,
              effort == model.effort || model.efforts.contains(effort) else { return nil }
        return (project, model, effort)
    }

    func selectProject(_ id: String) {
        customized = true
        project = id
    }

    func selectEffort(_ value: String?) {
        customized = true
        effort = value
    }

    func selectModel(_ id: String?) {
        customized = true
        model = id
        effort = selectedModel?.effort
    }

    func updateChoices(_ choices: HomePage.StartOptions) {
        guard self.choices != choices else { return }
        self.choices = choices
        // The board can stay open across changes to the Mac defaults.
        if !customized && !message.hasContent && !message.loading {
            useDefaults()
            return
        }
        if selectedProject == nil { project = nil }
        if let selectedModel {
            if let effort, effort != selectedModel.effort && !selectedModel.efforts.contains(effort) {
                self.effort = nil
            }
        } else {
            model = nil
            effort = nil
        }
    }

    func submission(revision: String) -> StartSubmission? {
        guard let selection, choices.revision == revision,
              message.canSend, choices.attachments || message.items.isEmpty else { return nil }
        let request = Request(action: "start", id: UUID().uuidString, text: message.text,
                              project: selection.project.id, model: selection.model.id,
                              effort: selection.effort, revision: revision, images: message.images)
        return StartSubmission(request: request, project: selection.project.label, model: selection.model.label,
                               effort: selection.effort, permissions: choices.permissions)
    }

    func matches(_ request: Request) -> Bool {
        hasApprovedSelection && request.revision == choices.revision &&
            request.project == project && request.model == model && request.effort == effort &&
            (choices.attachments || request.images == nil)
    }
}

@MainActor @Observable final class Device {
    enum StartDelivery { case unconfirmed, missing, unknown }

    let session = Session()
    var credential: Credential?
    var scanID: UUID?
    var loadingFailed = false
    private(set) var pendingPairing: Credential?
    var connecting = false
    var code = ""
    var error = ""
    var online = false
    private(set) var poll: Task<Void, Never>?
    var checking: Bool { poll != nil }

    private(set) var home: HomePage?
    private(set) var homeOffsets = [0]
    private(set) var threadID: String?
    private(set) var homeNotice = ""
    private(set) var startDraft: StartDraft?
    private(set) var startNotice = ""
    private(set) var pendingStart: StartSubmission?
    private(set) var startDelivery: StartDelivery = .unconfirmed
    private var threadStates: [Data: Session.ThreadState] = [:]

    var mode: SessionMode { credential?.mode ?? .pilot }
    var navigating: Bool { connecting || checking || session.busy }
    var canRetryStart: Bool {
        guard startDelivery == .missing, let pendingStart else { return false }
        return startDraft?.matches(pendingStart.request) == true
    }
    var unavailable: String {
        mode.isLive ? "Mac unavailable. Reconnect to open the session." :
            "The test session is unavailable. Scan a new code to connect to Orbit."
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
        if phase != .active { scanID = nil }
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
        loadConnection()
        #endif
    }

    #if os(iOS)
    func loadConnection() {
        guard !navigating, credential == nil else { return }
        do {
            let saved = try Credential.load()
            pendingPairing = saved?.mode.isLive == true ? nil : try Credential.load(pending: true)
            credential = saved
            loadingFailed = false
            error = ""
            reconnectOnActive = credential?.mode.isLive == true
        } catch {
            loadingFailed = true
            self.error = "Unlock your iPhone and try again."
        }
    }

    func scan() async {
        guard canPair else { return }
        let attempt = foreground
        let allowed = await AVCaptureDevice.requestAccess(for: .video)
        guard foreground == attempt, canPair else { return }
        guard allowed, DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
            error = "Camera unavailable. Check camera access in Settings."
            return
        }
        error = ""
        scanID = UUID()
    }
    #endif

    private var canPair: Bool {
        !navigating && !online && !loadingFailed && mode == .pilot && scanID == nil
    }

    func pair(_ payload: String) async {
        guard canPair else { return }
        let previous = credential
        connecting = true
        error = ""
        do {
            defer {
                connecting = false
                code = ""
            }
            guard payload.utf8.count < 3000 else { throw PilotError.oversized }
            let invite = try JSONDecoder().decode(Invitation.self, from: Data(payload.utf8))
            guard let mode = SessionMode(rawValue: invite.orbit),
                  (previous == nil && pendingPairing == nil) || mode.isLive,
                  UUID(uuidString: invite.token) != nil else { throw PilotError.invalidAddress }
            #if os(macOS)
            guard mode == .pilot else { throw PilotError.invalidAddress }
            #endif
            let value = try await claim(invite, mode: mode)
            #if os(iOS)
            if mode.isLive {
                code = ""
                await finishPairing(value, replacingTest: previous)
                return
            }
            try value.save(replacingTest: nil)
            #endif
            credential = value
        } catch {
            self.error = "Couldn’t pair. Get a new code from the Mac."
            #if os(macOS)
            if verifying { exit(1) }
            #endif
            return
        }
        #if os(iOS)
        if phase != .active {
            reconnectOnActive = true
            return
        }
        #endif
        await reconnect()
    }

    #if os(iOS)
    func resumePairing() async {
        guard canPair, let candidate = pendingPairing, candidate.mode.isLive else { return }
        connecting = true
        error = ""
        defer { connecting = false }
        await finishPairing(candidate, replacingTest: credential)
    }

    // The Mac commits the grant on the first successful read, not on PIN entry.
    // Keep the candidate isolated from any test draft or pending request until then.
    private func finishPairing(_ value: Credential, replacingTest previous: Credential?) async {
        let attempt = foreground
        guard await authenticate("Unlock your Mac session.") else {
            error = pendingPairing == nil ? "Pairing canceled. Close the pairing window on your Mac and try again." :
                "Unlock your iPhone to finish pairing."
            return
        }
        do {
            let phone = try Phone(address: value.address, identity: value.identity)
            defer {
                if session.phone !== phone { Task { await phone.client.close() } }
            }
            // The Mac may save the grant even if we lose the reply or lock mid-read.
            try value.stage()
            pendingPairing = value
            let result = try await phone.send(Request(action: "read")) { [weak self] in
                self?.phase == .active && self?.foreground == attempt
            }
            guard result.status == "ok" else { throw PilotError.missingResponse }
            try value.save(replacingTest: previous)
            SecItemDelete(Credential.pendingQuery as CFDictionary)
            clearConnection()
            credential = value
            let direct = try await phone.client.path().isDirect
            guard foreground == attempt, phase == .active else {
                reconnectOnActive = true
                return
            }
            if value.mode == .home {
                applyHome(try HomePage(result))
            } else {
                try session.apply(result, mode: value.mode)
            }
            session.phone = phone
            session.route = direct ? "Direct" : "Relay"
            unlocked = true
            online = true
        } catch {
            self.error = mode.isLive ? unavailable :
                "Couldn’t finish pairing. Check Orbit Mobile on your Mac before scanning a new code."
        }
    }
    #endif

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
            // Home can cancel a background read while its response is in flight.
            try Task.checkCancellation()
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
        try Task.checkCancellation()
        applyHome(try HomePage(result))
        homeOffsets = offsets
    }

    func applyHome(_ page: HomePage) {
        home = page
        if let startDraft {
            startDraft.updateChoices(page.startOptions)
        } else {
            startDraft = StartDraft(page.startOptions)
        }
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
        session.applyReceipt(receipt.status, mode: mode)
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
        guard online, !navigating, pendingStart == nil, session.pending == nil, !session.refreshNeeded,
              let phone = session.phone, permits(phone) else { return }
        // Navigation can wait for the current read without dimming or dropping taps every two seconds.
        let read = Task {
            defer { poll = nil }
            do {
                try await refresh(phone)
            } catch {
                guard !Task.isCancelled, permits(phone) else { return }
                disconnect()
                self.error = "Connection lost. Reconnect to refresh the session."
            }
        }
        poll = read
        await withTaskCancellationHandler { await read.value } onCancel: { read.cancel() }
    }

    func openThread(_ id: String) async {
        guard mode == .home, online, !navigating, threadID == nil, pendingStart == nil,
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
        guard mode == .home, online, !connecting, !session.busy,
              let phone = session.phone, permits(phone) else { return }
        if threadID != nil {
            poll?.cancel()
            selectThread(nil)
        }
        homeNotice = ""
    }

    func changeHomePage(next: Bool) async {
        guard mode == .home, online, !navigating, threadID == nil, pendingStart == nil,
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

    func discardDraft(_ draft: StartDraft) {
        guard mode == .home, online, !session.busy, threadID == nil, startDraft === draft,
              pendingStart == nil, let phone = session.phone, permits(phone) else { return }
        startDraft = StartDraft(draft.choices)
        startNotice = ""
    }

    func draftStatus(for card: HomeCard) -> HomeDraftStatus? {
        guard let state = threadStates[card.id] else { return nil }
        if state.pending != nil { return .checkDelivery }
        return state.composer.hasContent ? .draft : nil
    }

    func startSession(_ draft: StartDraft, revision: String, retryID: String?) async {
        guard mode == .home, online, !connecting, !session.busy, threadID == nil, startDraft === draft,
              let phone = session.phone, permits(phone) else { return }
        let optionsChanged = "The Mac’s options changed. Review them before starting again."
        let previous = pendingStart
        let previousDelivery = startDelivery
        let previousNotice = startNotice
        let submission: StartSubmission
        if let retryID {
            guard let previous, previous.request.id == retryID, canRetryStart else { return }
            submission = previous
        } else {
            guard previous == nil else { return }
            guard let prepared = draft.submission(revision: revision) else {
                startNotice = optionsChanged
                return
            }
            submission = prepared
        }
        let request = submission.request
        session.busy = true
        defer { session.busy = false }
        // Keep the tapped request fixed while a board read finishes. It may invalidate the destination.
        await poll?.value
        guard online, permits(phone) else { return }
        guard draft.matches(request) else {
            startNotice = optionsChanged
            return
        }
        startNotice = ""
        pendingStart = submission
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
        case "invalid": startNotice = "The Mac rejected the message or its attachments."
        case "failed": startNotice = "The Mac couldn’t start the session."
        case "stale": startNotice = optionsChanged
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
        let receipt = try await send(Request(action: "receipt", id: pendingStart.request.id), via: phone)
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
        guard mode == .home, online, !navigating, threadID == nil, pendingStart != nil,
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
        startDraft = home.map { StartDraft($0.startOptions) }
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
        if action == "check", mode.isLive, previous?.isDecision == false {
            do {
                try await checkThreadReceipt(via: phone)
                await refreshAfterReceipt(phone, notice: session.notice)
            } catch {
                connectionLost(phone)
            }
            return
        }
        if action == "edit", let previous, !previous.isDecision, previous.target == shown,
           session.thread.replyOutcomeUnknown || (page.attachments != true && previous.request.images != nil) {
            session.pending = nil
            session.thread.replyOutcomeUnknown = false
            return
        }
        let write: PendingWrite
        if action == "retry" {
            guard let previous, previous.target == shown, !session.thread.replyOutcomeUnknown else { return }
            write = previous
        } else {
            guard previous == nil, !session.refreshNeeded,
                  ["reply", "allow", "deny"].contains(action), WriteTarget(page) == shown else { return }
            let draft = action == "reply" ? session.composer : nil
            if let draft {
                guard draft.canSend, draft.items.isEmpty || page.attachments == true else { return }
            }
            write = PendingWrite(request: Request(action: action, id: UUID().uuidString,
                                                  session: page.session, text: draft?.text, generation: page.generation,
                                                  images: draft?.images),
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
            if write.request.action == "reply" { session.clearDraft() }
            if mode.isLive && write.isDecision { session.decided = write.target }
            notice = ""
        case "unknown", "conflict":
            notice = "Delivery is uncertain. Check the session on your Mac before sending again."
            if !write.isDecision {
                session.thread.replyOutcomeUnknown = true
                session.notice = notice
                return
            }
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
        for query in [Credential.pendingQuery, Credential.query] {
            let result = SecItemDelete(query as CFDictionary)
            guard result == errSecSuccess || result == errSecItemNotFound else {
                disconnect()
                error = "Unlock your phone to forget this Mac."
                return
            }
            pendingPairing = nil
        }
        clearConnection()
    }

    private func clearConnection() {
        disconnect()
        credential = nil
        pendingPairing = nil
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
    #if os(iOS)
    @State private var browsing = HomeBrowsing()
    #endif
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            #if os(iOS)
            if phase == .active { MobileRoot(device: device, browsing: $browsing) }
            else { Color.black.ignoresSafeArea().accessibilityHidden(true) }
            #else
            content
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .preferredColorScheme(.dark)
        #if os(iOS)
        .onChange(of: phase, initial: true) { _, phase in device.sceneChanged(phase) }
        .sheet(isPresented: Binding(get: { device.scanID != nil }, set: { if !$0 { device.scanID = nil } })) {
            if phase == .active, let id = device.scanID {
                Scanner { payload in
                    Task { @MainActor in
                        guard phase == .active, device.scanID == id else { return }
                        device.scanID = nil
                        if let payload { await device.pair(payload) }
                        else { device.error = "Camera unavailable. Try scanning again." }
                    }
                }
                .overlay(alignment: .topTrailing) {
                    Button("Cancel") { device.scanID = nil }
                        .buttonStyle(.borderedProminent).tint(.black.opacity(0.7)).padding()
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

    #if os(macOS)
    private var content: some View {
        VStack(spacing: 18) {
            if device.online {
                Conversation(session: device.session, mode: device.mode, checking: device.checking) { action, target in
                    Task { await device.submit(action, shown: target) }
                }.disabled(phase != .active)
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
                if device.credential != nil {
                    Button("Reconnect") { Task { await device.reconnect() } }
                        .buttonStyle(.borderedProminent).disabled(device.checking || device.session.busy)
                }
            }
        }.padding(.vertical)
    }
    #endif
}

#if os(iOS)
struct Scanner: UIViewControllerRepresentable {
    let found: @MainActor (String?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(found) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let view = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        view.delegate = context.coordinator
        return view
    }
    func updateUIViewController(_ view: DataScannerViewController, context: Context) {
        guard !view.isScanning else { return }
        do { try view.startScanning() } catch { found(nil) }
    }
    static func dismantleUIViewController(_ view: DataScannerViewController, coordinator: Coordinator) {
        view.delegate = nil
        view.stopScanning()
    }
    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: @MainActor (String?) -> Void
        init(_ found: @escaping @MainActor (String?) -> Void) { self.found = found }
        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            found(nil)
        }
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
