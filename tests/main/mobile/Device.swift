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

@MainActor @Observable final class Device {
    let session = Session()
    var credential: Credential?
    var scanning = false
    var connecting = false
    var code = ""
    var error = ""
    var online = false
    var checking = false

    var mode: SessionMode { credential?.mode ?? .pilot }
    var unavailable: String {
        mode == .live ? "Mac unavailable. Reconnect to open the session." :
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
        if mode == .live {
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
        reconnectOnActive = credential?.mode == .live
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
        try await session.refresh(using: phone, mode: mode) { [weak self] in
            self?.permits(phone) == true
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
        if mode == .live {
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
            // A reply may already be running. Look up its receipt before
            // comparing the now-busy screen with the previous idle one.
            if mode == .live, let pending = session.pending {
                let request = Request(action: "receipt", id: pending.request.id, session: pending.request.session)
                let receipt = try await phone.send(request) { [weak self] in self?.permits(phone) == true }
                guard permits(phone) else { throw PilotError.inactive }
                if receipt.status != "missing" {
                    session.pending = nil
                    if !pending.isDecision { session.draft = "" }
                    session.notice = ["accepted", "answered"].contains(receipt.status)
                        ? "" : "Check the previous request on the Mac before trying again."
                }
            }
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
        guard online, !checking, !session.busy, session.pending == nil, !session.refreshNeeded,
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

    func submit(_ action: String, shown: WriteTarget?) async {
        guard online, !checking, !session.busy, let page = session.page,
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
        if mode == .live && write.isDecision {
            let reason = write.request.action == "allow" ? "Confirm Allow once for this command." :
                "Confirm Deny for this command."
            guard await authenticate(reason), permits(phone) else {
                if previous == nil { session.notice = "Authenticate to decide on this command." }
                return
            }
        }
        #endif

        if mode == .live && (write.isDecision || previous != nil) {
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
            if mode == .live && permits(phone) {
                disconnect()
                self.error = "Connection lost. Reconnect to check the session."
            }
            return
        }

        let notice: String
        switch receipt.status {
        case "accepted", "answered":
            if write.request.action == "reply" { session.draft = "" }
            if mode == .live && write.isDecision { session.decided = write.target }
            notice = ""
        case "unknown", "conflict":
            if !write.isDecision { session.draft = "" }
            notice = "Delivery is uncertain. Check the session on your Mac before sending again."
        case "invalid": notice = "The Mac rejected this request."
        case "stale":
            if mode == .live && write.isDecision { session.decided = write.target }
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
            if mode == .live {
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
        session.draft = ""
        session.notice = ""
        session.pending = nil
        session.decided = nil
        session.refreshNeeded = false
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
                #if os(iOS)
                scanButton
                #endif
            }
            #if os(iOS)
            if device.credential != nil && !device.connecting {
                Button("Forget Mac", role: .destructive) { device.forget() }
                    .disabled(device.checking || device.session.busy)
            }
            #endif
        }
        .padding(.vertical)
    }

    #if os(iOS)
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
