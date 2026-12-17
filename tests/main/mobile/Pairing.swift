import SwiftUI
import CoreImage.CIFilterBuiltins

@main struct Pairing: App {
    @NSApplicationDelegateAdaptor(Delegate.self) var delegate
    class Delegate: NSObject, NSApplicationDelegate {
        // Node launches a bare executable. Its default policy prohibits key windows.
        func applicationWillFinishLaunching(_ notification: Notification) {
            NSApp.setActivationPolicy(.regular)
        }

        func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    }
    var body: some Scene {
        Window("Orbit Mobile", id: "pairing") { PairingWindow() }
            .windowResizability(.contentSize).defaultPosition(UnitPoint(x: 0.23, y: 0.5))
    }
}

struct PairingWindow: View {
    @State private var qr: CGImage?
    @State private var code = ""
    @State private var stage = "scan"
    @FocusState private var focused: Bool
    private let local = ProcessInfo.processInfo.environment["PILOT_LOCAL"] != nil

    func emit(_ value: String) {
        FileHandle.standardOutput.write(Data((value + "\n").utf8))
    }

    var body: some View {
        VStack(spacing: 18) {
            switch stage {
            case "scan":
                Text(local ? "Connecting the test phone" : "Scan with Orbit Mobile").font(.title2.bold())
                if let qr {
                    Image(decorative: qr, scale: 1).resizable().interpolation(.none)
                        .frame(width: 300, height: 300).padding(14).background(.white, in: RoundedRectangle(cornerRadius: 14))
                } else { ProgressView() }
                Text("This invitation expires in two minutes.")
            case "code", "retry":
                Text("Confirm your phone").font(.title2.bold())
                Text("Enter the six digits shown in Orbit Mobile.")
                HStack {
                    TextField("000000", text: $code).focused($focused)
                        .font(.title.monospacedDigit()).multilineTextAlignment(.center)
                        .textFieldStyle(.roundedBorder).frame(width: 170).onSubmit(confirm)
                        .onChange(of: code) { _, value in
                            code = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                        }
                        .onAppear {
                            NSApp.activate(ignoringOtherApps: true)
                            NSApp.windows.first(where: { $0.canBecomeKey && $0.isVisible })?.makeKeyAndOrderFront(nil)
                            focused = true
                        }
                        .id(stage)
                    Button("Delete digit", systemImage: "delete.left") {
                        if !code.isEmpty { code.removeLast() }
                        focused = true
                    }.labelStyle(.iconOnly).buttonStyle(.plain).disabled(code.isEmpty)
                }
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(46)), count: 5)) {
                    ForEach(Array("1234567890"), id: \.self) { digit in
                        Button {
                            if code.count < 6 { code.append(digit) }
                            focused = true
                        } label: {
                            Text(String(digit)).font(.body.monospacedDigit()).frame(width: 46, height: 30)
                                .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }.disabled(code.count == 6)
                if stage == "retry" { Text("Check the code and try again.").foregroundStyle(.orange) }
                Button("Allow access", action: confirm).buttonStyle(.borderedProminent)
                    .controlSize(.large).disabled(code.count != 6)
            case "connecting", "submitting":
                ProgressView("Connecting…")
            case "connected":
                Image(systemName: "iphone.gen3").font(.largeTitle).foregroundStyle(.mint)
                Text("Phone connected").font(.title2.bold())
                Text("Closing this window ends access.")
            default:
                Text("Invitation closed").font(.title2.bold())
                Text("Restart the pilot to get a new code.")
            }
            Text("Test session only · Simulated agent").foregroundStyle(.secondary)
            Button(stage == "connected" ? "Revoke access" : "Close") {
                emit("revoke")
                NSApp.terminate(nil)
            }
        }.padding(32).frame(width: 420).preferredColorScheme(.dark)
        .task {
            NSApp.activate(ignoringOtherApps: true)
            guard let payload = await Task.detached(operation: { readLine() }).value else { return }
            let filter = CIFilter.qrCodeGenerator()
            filter.message = Data(payload.utf8)
            filter.correctionLevel = "M"
            let context = CIContext()
            guard let image = filter.outputImage?.transformed(by: .init(scaleX: 6, y: 6)),
                  let bitmap = context.createCGImage(image, from: image.extent) else { exit(1) }
            qr = bitmap
            if local {
                let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: context)
                let white = CIImage(color: .white).cropped(to: image.extent.insetBy(dx: -32, dy: -32))
                guard let feature = detector?.features(in: image.composited(over: white)).first as? CIQRCodeFeature,
                      let decoded = feature.messageString, decoded == payload else { exit(1) }
                emit(decoded)
            }
            var retryCode: String?
            while let line = await Task.detached(operation: { readLine() }).value {
                qr = nil
                if local, line.hasPrefix("verify "), stage == "code" {
                    let digits = String(line.dropFirst(7))
                    retryCode = digits
                    await verifyEntry(digits == "012345" ? "012346" : "012345")
                    continue
                }
                if retryCode != nil && line != "retry" { exit(1) }
                stage = line
                if let digits = retryCode {
                    retryCode = nil
                    await verifyEntry(digits)
                }
            }
            NSApp.terminate(nil)
        }
    }

    // Only the local rehearsal supplies a synthetic PIN. Exercise the field
    // editor on both attempts so a visible but inactive window fails the test.
    func verifyEntry(_ digits: String) async {
        let deadline = ContinuousClock.now.advanced(by: .seconds(5))
        while !Task.isCancelled && ContinuousClock.now < deadline {
            if focused, NSApp.isActive, let editor = NSApp.keyWindow?.firstResponder as? NSTextView,
               editor.isFieldEditor, editor.string.isEmpty {
                for digit in digits {
                    editor.insertText(String(digit), replacementRange: editor.selectedRange())
                }
                guard code == digits else {
                    FileHandle.standardError.write(Data("PIN field did not receive the test digits.\n".utf8))
                    exit(1)
                }
                confirm()
                return
            }
            try? await Task.sleep(for: .milliseconds(20))
        }
        FileHandle.standardError.write(Data("PIN field did not gain keyboard focus during \(stage).\n".utf8))
        exit(1)
    }

    func confirm() {
        guard code.count == 6, code.allSatisfy({ $0.isASCII && $0.isNumber }) else { return }
        focused = false
        stage = "submitting"
        emit(code)
        code = ""
    }
}
