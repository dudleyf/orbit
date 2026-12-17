import SwiftUI
import CoreImage.CIFilterBuiltins

@main struct Pairing: App {
    @NSApplicationDelegateAdaptor(Delegate.self) var delegate
    class Delegate: NSObject, NSApplicationDelegate {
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
                TextField("000000", text: $code).focused($focused)
                    .font(.title.monospacedDigit()).multilineTextAlignment(.center)
                    .textFieldStyle(.roundedBorder).frame(width: 170).onSubmit(confirm)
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
            NSApp.activate()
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
            while let line = await Task.detached(operation: { readLine() }).value {
                qr = nil
                if local, line.hasPrefix("verify "), stage == "code" {
                    code = String(line.dropFirst(7))
                    confirm()
                    continue
                }
                stage = line
                if line == "code" || line == "retry" { focused = true }
            }
            NSApp.terminate(nil)
        }
    }

    func confirm() {
        guard code.count == 6, code.allSatisfy(\.isNumber) else { return }
        stage = "submitting"
        emit(code)
        code = ""
    }
}
