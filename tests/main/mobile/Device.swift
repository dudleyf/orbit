import SwiftUI
#if os(iOS)
import VisionKit
import AVFoundation
import Security
#endif

struct Invitation: Decodable {
    let orbit: Int
    let token: String
    let address: String
}

struct Credential: Codable {
    let identity: Identity
    let address: String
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
    var session = Session()
    var credential: Credential?
    var scanning = false
    var connecting = false
    var code = ""
    var error = ""
    var online = false
    var checking = false

    func start() async {
        #if os(macOS)
        NSApp.activate()
        guard let line = readLine() else { exit(1) }
        await pair(line)
        #else
        do { credential = try Credential.load() }
        catch { self.error = "Could not open the saved connection." }
        if credential != nil { await reconnect() }
        #endif
    }

    func pair(_ payload: String) async {
        guard !connecting, credential == nil else { return }
        scanning = false
        connecting = true
        error = ""
        defer { connecting = false; code = "" }
        do {
            guard payload.utf8.count < 3000 else { throw PilotError.oversized }
            let invite = try JSONDecoder().decode(Invitation.self, from: Data(payload.utf8))
            guard invite.orbit == 1, UUID(uuidString: invite.token) != nil else { throw PilotError.invalidAddress }
            let identity = try Identity.generate()
            let bootstrap = try Phone(address: invite.address, identity: identity)
            let value: Credential
            do {
                let response = try await bootstrap.send(Request(action: "pair", text: invite.token))
                guard response.status == "confirm", let digits = response.code, digits.count == 6,
                      digits.allSatisfy(\.isNumber) else { throw PilotError.invalidAddress }
                code = digits
                #if os(macOS)
                if verifying { FileHandle.standardOutput.write(Data((digits + "\n").utf8)) }
                #endif
                let end = ContinuousClock.now.advanced(by: .seconds(120))
                while true {
                    try await Task.sleep(for: .milliseconds(750))
                    let grant = try await bootstrap.send(Request(action: "claim"))
                    if grant.status == "paired", let address = grant.address, address != invite.address {
                        value = Credential(identity: identity, address: address)
                        break
                    }
                    guard grant.status == "waiting", ContinuousClock.now < end else { throw PilotError.invalidAddress }
                }
            } catch {
                await bootstrap.client.close()
                throw error
            }
            code = ""
            await bootstrap.client.close()
            #if os(iOS)
            try value.save()
            #endif
            credential = value
            await reconnect()
        } catch {
            self.error = "Couldn’t pair. Get a new code from the Mac."
            #if os(macOS)
            if verifying { exit(1) }
            #endif
        }
    }

    func reconnect() async {
        guard let credential, !checking, !session.busy else { return }
        connecting = true
        online = false
        error = ""
        defer { connecting = false }
        do {
            await session.phone?.client.close()
            let phone = try Phone(address: credential.address, identity: credential.identity)
            session.phone = phone
            try await session.refresh()
            session.route = try await phone.client.path().isDirect ? "Direct" : "Relay"
            online = true
        } catch {
            self.error = "Mac unavailable. Check that the pilot is still open."
        }
    }

    func update() async {
        guard online, !checking, !session.busy, session.pending == nil, !session.refreshNeeded else { return }
        checking = true
        defer { checking = false }
        do {
            let notice = session.notice
            try await session.refresh()
            session.notice = notice
        } catch {
            if Task.isCancelled { return }
            online = false
            self.error = "Connection lost. Reconnect to refresh the session."
        }
    }

    #if os(macOS)
    var verifying: Bool { ProcessInfo.processInfo.environment["PILOT_CAPTURE"] == "verify" }
    func verify() async {
        guard verifying else { return }
        guard online else { exit(1) }
        await reconnect()
        guard online else { exit(1) }
        session.draft = "Rerun just the two failing checks."
        await session.submit("reply")
        guard session.page?.command == "npm test" else { exit(1) }
        try? await Task.sleep(for: .milliseconds(400))
        await session.submit("allow")
        guard session.page?.messages?.last == "Simulated rerun complete." else { exit(1) }
        NSApp.terminate(nil)
    }
    #endif
}

struct DeviceView: View {
    @State private var device = Device()
    @Environment(\.scenePhase) private var phase
    var body: some View {
        VStack(spacing: 18) {
            if device.online {
                Conversation(session: device.session)
                    .disabled(device.checking || phase != .active)
            } else if !device.code.isEmpty {
                Text("Confirm on your Mac").font(.title2.bold())
                Text(device.code).font(.system(size: 42, weight: .semibold, design: .monospaced)).tracking(4)
                Text("Enter this code in the pairing window.")
            } else if device.connecting {
                ProgressView("Connecting…")
            } else {
                Image(systemName: "laptopcomputer").font(.largeTitle).foregroundStyle(.mint)
                Text("Orbit Mobile").font(.title.bold())
                if !device.error.isEmpty { Text(device.error).foregroundStyle(.orange) }
                if device.credential != nil {
                    Button("Reconnect") { Task { await device.reconnect() } }.buttonStyle(.borderedProminent)
                }
                #if os(iOS)
                scanButton
                #endif
            }
            #if os(iOS)
            if device.credential != nil && !device.connecting {
                Button("Forget Mac", role: .destructive) {
                    Task {
                        let result = SecItemDelete(Credential.query as CFDictionary)
                        guard result == errSecSuccess || result == errSecItemNotFound else {
                            device.error = "Unlock your phone to forget this Mac."
                            device.online = false
                            return
                        }
                        let old = device
                        old.online = false
                        device = Device()
                        await old.session.phone?.client.close()
                    }
                }.disabled(device.checking || device.session.busy)
            }
            #endif
        }
        .padding(.vertical)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .preferredColorScheme(.dark)
        #if os(iOS)
        .sheet(isPresented: $device.scanning) {
            Scanner { payload in
                guard device.scanning else { return }
                device.scanning = false
                Task { await device.pair(payload) }
            }
        }
        .privacySensitive()
        .overlay { if phase != .active { Color.black.ignoresSafeArea() } }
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
