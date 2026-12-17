import SwiftUI
import AVFoundation

let canvas = Color(red: 0.075, green: 0.079, blue: 0.094)
let accent = Color(red: 0.49, green: 0.76, blue: 1)
let surface = Color.white.opacity(0.065)

private struct OrbitMark: View {
    var body: some View {
        Canvas { context, size in
            let unit = size.width / 44
            context.translateBy(x: size.width / 2, y: size.height / 2)
            context.scaleBy(x: unit, y: unit)
            context.rotate(by: .degrees(-18))
            for (radius, angle, color) in [(21.0, 2.1, Color.pink), (16, 4.1, Color.purple), (11, 0.38, accent)] {
                let height = radius * 0.4
                let ring = CGRect(x: -radius, y: -height, width: radius * 2, height: height * 2)
                context.stroke(Path(ellipseIn: ring), with: .color(.white.opacity(0.52)), lineWidth: 0.9)
                let dot = CGRect(x: radius * cos(angle) - 2.5, y: height * sin(angle) - 2.5, width: 5, height: 5)
                context.fill(Path(ellipseIn: dot), with: .color(color))
            }
            context.fill(Path(ellipseIn: CGRect(x: -5, y: -5, width: 10, height: 10)), with: .color(.white))
        }.aspectRatio(1, contentMode: .fit).accessibilityHidden(true)
    }
}

private struct PrimaryAction: ButtonStyle {
    @Environment(\.isEnabled) var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).foregroundStyle(canvas)
            .padding(.horizontal, 18).padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(accent, in: RoundedRectangle(cornerRadius: 17))
            .opacity(!enabled ? 0.4 : configuration.isPressed ? 0.75 : 1)
    }
}

struct HomeBrowsing {
    var search = ""
    var position: Data?
    var collapsed: Set<String> = []
}

struct MobileRoot: View {
    let device: Device
    @State private var confirmingForget = false
    @Binding var browsing: HomeBrowsing

    var body: some View {
        VStack(spacing: 0) {
            if !device.online {
                pairing
            } else if let draft = device.composer {
                StartComposer(device: device, draft: draft)
            } else if device.mode == .home, device.threadID == nil, let home = device.home {
                Board(device: device, page: home, search: $browsing.search, position: $browsing.position,
                      connection: connection, collapsed: $browsing.collapsed)
            } else {
                HStack {
                    if device.mode == .home {
                        Button {
                            device.backToHome()
                        } label: {
                            Label("Home", systemImage: "chevron.left").frame(minHeight: 44)
                        }.disabled(device.session.busy)
                    } else {
                        Text("Orbit").font(.headline)
                    }
                    Spacer()
                    connection
                }.padding(.horizontal)
                if device.session.page == nil {
                    ProgressView("Opening session…").frame(maxHeight: .infinity)
                } else {
                    Conversation(session: device.session, mode: device.mode, checking: device.checking) { action, target in
                        Task { await device.submit(action, shown: target) }
                    }.id(device.threadID.map { Data($0.utf8) })
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(canvas.ignoresSafeArea())
        .tint(accent)
        .confirmationDialog("Forget this Mac?", isPresented: $confirmingForget, titleVisibility: .visible) {
            Button("Forget Mac", role: .destructive) {
                device.forget()
                browsing = HomeBrowsing()
            }
        } message: {
            Text("This removes the connection and drafts from your iPhone. To revoke access, use Orbit on your Mac.")
        }
    }

    private var connection: some View {
        Menu {
            Text("Connected to Mac · " + device.session.route)
            Button("Forget Mac", systemImage: "trash", role: .destructive) { confirmingForget = true }
        } label: {
            Image(systemName: "laptopcomputer").font(.title3)
                .overlay(alignment: .topTrailing) {
                    Circle().fill(.mint).frame(width: 8, height: 8).padding(2).background(canvas, in: Circle()).offset(x: 4, y: -3)
                }.frame(width: 44, height: 44)
        }.accessibilityLabel("Mac connection").accessibilityValue(device.session.route)
            .disabled(device.session.busy)
    }

    private var pairing: some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing: 20) {
                    Spacer(minLength: 30)
                    OrbitMark().frame(width: 102)
                    if !device.code.isEmpty {
                        Text("Confirm on your Mac").font(.title.bold())
                        Text(verbatim: device.code).font(.system(size: 42, weight: .semibold, design: .monospaced))
                            .tracking(5).minimumScaleFactor(0.65).lineLimit(1).padding(18)
                            .background(surface, in: RoundedRectangle(cornerRadius: 18))
                        Text("Enter these six digits in Orbit on your Mac, then choose Allow access.").foregroundStyle(.secondary)
                    } else if device.connecting {
                        ProgressView("Connecting to Mac…")
                    } else {
                        connectionOptions
                    }
                    Spacer(minLength: 50)
                }.multilineTextAlignment(.center)
                    .padding(.horizontal, 28)
                    .frame(maxWidth: .infinity, minHeight: bounds.size.height)
            }
        }
    }

    @ViewBuilder private var connectionOptions: some View {
        let test = device.credential?.mode == .pilot
        let pending = device.pendingPairing != nil
        if device.loadingFailed {
            Text("Can’t open saved connection").font(.title.bold())
        } else if pending {
            Text("Finish pairing").font(.title.bold())
            Text("If Orbit on your Mac shows **iPhone paired**, try the connection again. Otherwise, scan a new code.")
                .foregroundStyle(.secondary)
        } else if device.mode.isLive {
            Text("Connect to your Mac").font(.title.bold())
        } else {
            Text(test ? "Pair with Orbit Home" : "Pair with your Mac").font(.title.bold())
            if test {
                Text("Your iPhone is paired with a test session. Scan a new code to switch to your Orbit cards.")
                    .foregroundStyle(.secondary)
            }
            Text("On your Mac, open Orbit and go to **Settings** → **Mobile**. Choose **Pair iPhone**, then **Show QR code**.")
                .foregroundStyle(.secondary)
        }
        if !device.error.isEmpty { Text(verbatim: device.error).foregroundStyle(.orange) }
        if device.composer != nil && !device.startNotice.isEmpty {
            Text(verbatim: device.startNotice).foregroundStyle(.orange)
        }
        if device.loadingFailed {
            Button("Try again") { device.loadConnection() }.buttonStyle(PrimaryAction())
        } else if device.mode.isLive {
            Button("Reconnect") { Task { await device.reconnect() } }
                .buttonStyle(PrimaryAction()).disabled(device.navigating)
        } else {
            let scan = Button { Task { await device.scan() } } label: {
                Label("Scan QR code", systemImage: "qrcode.viewfinder")
            }.disabled(device.navigating)
            if pending {
                Button("Finish pairing") { Task { await device.resumePairing() } }
                    .buttonStyle(PrimaryAction()).disabled(device.navigating)
                scan.frame(minHeight: 44)
            } else {
                scan.buttonStyle(PrimaryAction())
            }
            if AVCaptureDevice.authorizationStatus(for: .video) == .denied,
               let url = URL(string: UIApplication.openSettingsURLString) {
                Link("Open Settings", destination: url)
            }
        }
        if test && !pending {
            Menu("Test session") {
                Button("Reconnect to test session") { Task { await device.reconnect() } }
                Button("Forget test pairing", role: .destructive) { confirmingForget = true }
            }.disabled(device.navigating).frame(minHeight: 44)
        } else if device.credential != nil || pending {
            Button("Forget Mac", role: .destructive) { confirmingForget = true }
                .disabled(device.navigating).frame(minHeight: 44)
        }
    }
}

private struct Lane {
    let title: String
    var cards: [HomeCard]
    var style: (symbol: String, tint: Color) {
        switch title {
        case "Needs you": ("exclamationmark.triangle", .yellow)
        case "Working": ("circle.dotted", accent)
        case "Recent · Idle": ("dot.circle", .mint)
        default: ("clock", .secondary)
        }
    }
}

private struct Board<Connection: View>: View {
    let device: Device
    let page: HomePage
    @Binding var search: String
    @Binding var position: Data?
    let connection: Connection
    @Binding var collapsed: Set<String>
    @FocusState private var searching: Bool

    private var paged: Bool { page.more || device.homeOffsets.count > 1 }

    private var lanes: [Lane] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        var lanes: [Lane] = []
        for card in page.cards {
            let fields = [card.title, card.folder, card.group ?? "", card.detail, card.section,
                          device.draftStatus(for: card) ?? "", card.pinned ? "Pinned" : ""]
            guard query.isEmpty || fields.contains(where: { $0.localizedStandardContains(query) }) else { continue }
            if lanes.last?.title != card.section { lanes.append(Lane(title: card.section, cards: [])) }
            lanes[lanes.count - 1].cards.append(card)
        }
        return lanes
    }

    var body: some View {
        HStack(spacing: 9) {
            OrbitMark().frame(width: 40)
            Text("Home").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
            Spacer()
            connection
        }.padding(.horizontal, 18).padding(.vertical, 6)
        ScrollView {
            VStack(spacing: 9) {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField(paged ? "Search this page" : "Search sessions", text: $search)
                        .focused($searching).autocorrectionDisabled().textInputAutocapitalization(.never)
                        .submitLabel(.search).onSubmit { searching = false }
                    if !search.isEmpty {
                        Button { search = "" } label: {
                            Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                        }.accessibilityLabel("Clear search")
                    }
                }.padding(.leading, 14).padding(.trailing, search.isEmpty ? 12 : 0).frame(minHeight: 44)
                    .background(surface, in: RoundedRectangle(cornerRadius: 14))
                if !device.homeNotice.isEmpty { Text(verbatim: device.homeNotice).foregroundStyle(.orange) }
                let groups = lanes
                if groups.isEmpty {
                    ContentUnavailableView {
                        Label(search.isEmpty ? "No open sessions" : "No matches", systemImage: search.isEmpty ? "rectangle.stack" : "magnifyingglass")
                    } description: {
                        Text(search.isEmpty ? "Start a session here or open a single-folder Auto session on your Mac." :
                                paged ? "Try another page or change your search." : "Try another name or project.")
                    }
                }
                ForEach(groups, id: \.title) { lane in
                    let hidden = search.isEmpty && collapsed.contains(lane.title)
                    let header = HStack(spacing: 8) {
                        Image(systemName: lane.style.symbol).foregroundStyle(lane.style.tint)
                        Text(verbatim: lane.title).font(.headline)
                        Text(String(lane.cards.count)).foregroundStyle(.secondary).monospacedDigit()
                        Spacer()
                        if search.isEmpty {
                            Image(systemName: hidden ? "chevron.right" : "chevron.down").font(.caption.bold()).foregroundStyle(.secondary)
                        }
                    }.frame(minHeight: 44).contentShape(Rectangle()).accessibilityAddTraits(.isHeader)
                    if search.isEmpty {
                        Button {
                            if hidden { collapsed.remove(lane.title) } else { collapsed.insert(lane.title) }
                        } label: { header }
                        .buttonStyle(.plain).accessibilityValue(hidden ? "Collapsed" : "Expanded")
                    } else {
                        header
                    }
                    if !hidden {
                        ForEach(lane.cards) { card in
                            Button {
                                Task {
                                    await device.poll?.value
                                    await device.openThread(card.session)
                                }
                            } label: {
                                CardRow(card: card, status: device.draftStatus(for: card), lane: lane)
                            }.buttonStyle(.plain).disabled(device.session.busy).id(card.id)
                        }
                    }
                }
                if paged {
                    HStack {
                        Button("Previous", systemImage: "chevron.left") { changePage(false) }
                            .disabled(device.homeOffsets.count == 1)
                        Spacer()
                        Text("Page \(device.homeOffsets.count)").font(.subheadline).foregroundStyle(.secondary)
                        Spacer()
                        Button("Next", systemImage: "chevron.right") { changePage(true) }
                            .disabled(!page.more)
                    }.frame(minHeight: 44).disabled(device.session.busy)
                }
            }.scrollTargetLayout().padding(.horizontal, 18).padding(.bottom, 14)
        }
        .scrollPosition(id: $position)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await device.update() }
        .safeAreaInset(edge: .bottom) {
            if !searching {
                if !device.canCompose {
                    Text("No projects or models available. Check Orbit on your Mac.")
                        .font(.footnote).foregroundStyle(.secondary).padding(.horizontal)
                } else {
                    composeButton
                }
            }
        }
    }

    private var composeButton: some View {
        Button {
            Task {
                await device.poll?.value
                device.compose()
            }
        } label: {
            Label(device.hasStartDraft ? "Resume draft" : "New session", systemImage: "square.and.pencil")
        }.buttonStyle(PrimaryAction()).disabled(device.session.busy)
            .padding(.horizontal, 18).padding(.vertical, 10).background(.ultraThinMaterial)
    }

    private func changePage(_ next: Bool) {
        Task {
            await device.poll?.value
            await device.changeHomePage(next: next)
            position = nil
            collapsed.removeAll()
        }
    }
}

private struct CardRow: View {
    let card: HomeCard
    let status: String?
    let lane: Lane
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                Text(verbatim: card.title).font(.body.weight(.semibold))
                    .lineLimit(type.isAccessibilitySize ? nil : 3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if card.pinned { Image(systemName: "pin.fill").font(.caption).accessibilityLabel("Pinned") }
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.secondary).accessibilityHidden(true)
            }.padding(.horizontal, 14).padding(.vertical, 11)
                .background(lane.style.tint.opacity(0.14))
            VStack(alignment: .leading, spacing: 5) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { metadata }.fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 5) { metadata }
                }
                if let group = card.group, !group.isEmpty {
                    Label(group, systemImage: "square.stack").foregroundStyle(.secondary)
                }
            }.font(.subheadline).padding(.horizontal, 14).padding(.vertical, 9)
        }
        .background(Color.white.opacity(0.032))
        .clipShape(RoundedRectangle(cornerRadius: 15))
        .overlay(RoundedRectangle(cornerRadius: 15).stroke(.white.opacity(0.1)))
        .contentShape(Rectangle()).accessibilityElement(children: .combine)
    }

    @ViewBuilder private var metadata: some View {
        if let status { Text(verbatim: status).foregroundStyle(accent) }
        if !card.detail.isEmpty { Text(verbatim: card.detail).foregroundStyle(.orange) }
        if !card.folder.isEmpty { Label(card.folder, systemImage: "folder").foregroundStyle(.secondary) }
    }
}

private struct StartComposer: View {
    let device: Device
    @Bindable var draft: StartDraft
    @FocusState private var editing: Bool
    @State private var projectsOpen = false
    @State private var discarding = false
    @State private var projectSearch = ""

    private var locked: Bool { device.navigating || device.pendingStart != nil }
    private var warning: String? {
        if let warning = draft.message.textWarning { return warning }
        if !draft.message.items.isEmpty && !draft.choices.attachments { return "Update Orbit on your Mac to send attachments." }
        if !draft.hasApprovedSelection { return "Review the project, model and effort before starting." }
        return nil
    }

    var body: some View {
        HStack {
            Button {
                device.backToHome()
            } label: {
                Label("Home", systemImage: "chevron.left").frame(minHeight: 44)
            }.disabled(device.navigating || !device.canLeaveComposer)
            Spacer()
            if !editing && draft.message.hasContent && !locked {
                Button("Discard draft", systemImage: "trash", role: .destructive) { discarding = true }
                    .labelStyle(.iconOnly).frame(width: 44, height: 44)
                    .confirmationDialog("Discard this draft?", isPresented: $discarding, titleVisibility: .visible) {
                        Button("Discard draft", role: .destructive) { device.discardDraft() }
                    }
            }
            if editing {
                Button("Done") { editing = false }.frame(minHeight: 44)
            }
        }.padding(.horizontal, 18)
        ScrollView {
            VStack(alignment: .leading, spacing: editing ? 12 : 18) {
                Text("New session").font(editing ? .title2.bold() : .largeTitle.bold()).accessibilityAddTraits(.isHeader)
                VStack(spacing: 0) {
                    TextField("What would you like to work on?", text: Binding(get: { draft.message.text }, set: { draft.message.text = $0 }), axis: .vertical)
                        .focused($editing).lineLimit(3...10).padding(16)
                        .accessibilityLabel("Message")
                    if draft.message.text.utf16.count >= 850 {
                        Text("\(draft.message.text.utf16.count) / 1,000").font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .trailing)
                            .padding(.horizontal).padding(.bottom, 8)
                    }
                    if draft.choices.attachments || !draft.message.items.isEmpty {
                        AttachmentComposer(draft: draft.message, disabled: locked, canAttach: draft.choices.attachments)
                            .padding(.horizontal, 16)
                    }
                    Divider()
                    Button {
                        editing = false
                        projectSearch = ""
                        projectsOpen = true
                    } label: {
                        option("Project", "folder", draft.selectedProject?.label, icon: "chevron.right")
                    }
                    Divider().padding(.leading, 46)
                    Menu {
                        Picker("Model", selection: Binding(get: { draft.model }, set: { draft.selectModel($0) })) {
                            if draft.model == nil { Text("Select a model").tag(nil as String?) }
                            ForEach(draft.choices.models, id: \.id) { model in
                                Text(verbatim: model.label).tag(Optional(model.id))
                            }
                        }
                    } label: { option("Model", "cpu", draft.selectedModel?.label) }
                    if let model = draft.selectedModel, !model.efforts.isEmpty || draft.effort == nil {
                        Divider().padding(.leading, 46)
                        let efforts = model.efforts.contains(model.effort) ? model.efforts : [model.effort] + model.efforts
                        Menu {
                            Picker("Effort", selection: $draft.effort) {
                                if draft.effort == nil { Text("Select an effort").tag(nil as String?) }
                                ForEach(efforts, id: \.self) { effort in
                                    Text(verbatim: effortName(effort)).tag(Optional(effort))
                                }
                            }
                        } label: { option("Effort", "gauge.with.dots.needle.50percent", draft.effort.map(effortName)) }
                    }
                }.disabled(locked).background(surface, in: RoundedRectangle(cornerRadius: 20))
                Label {
                    Text(verbatim: draft.choices.permissions)
                } icon: {
                    Image(systemName: "shield.lefthalf.filled")
                }.foregroundStyle(.secondary).font(.footnote).padding(.horizontal, 4)
                if !device.startNotice.isEmpty { Text(verbatim: device.startNotice).foregroundStyle(.orange) }
                if device.startDelivery == .missing && !device.canRetryStart {
                    Text("Edit the draft to review the Mac’s current options.").foregroundStyle(.orange)
                } else if device.pendingStart == nil, let warning {
                    Text(verbatim: warning).foregroundStyle(.orange)
                }
                actions
            }.padding(.horizontal, 18).padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $projectsOpen) {
            NavigationStack {
                let results = draft.choices.projects.filter {
                    projectSearch.isEmpty || $0.label.localizedStandardContains(projectSearch)
                }
                List(results, id: \.id) { project in
                    Button {
                        draft.project = project.id
                        projectsOpen = false
                    } label: {
                        HStack {
                            Text(verbatim: project.label).fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if project.id == draft.project { Image(systemName: "checkmark").foregroundStyle(accent) }
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(project.id == draft.project ? .isSelected : [])
                }
                .overlay { if results.isEmpty { ContentUnavailableView.search(text: projectSearch) } }
                .searchable(text: $projectSearch, prompt: "Search projects")
                .navigationTitle("Project").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Cancel") { projectsOpen = false } }
            }.presentationDetents([.medium, .large])
        }
    }

    private func effortName(_ value: String) -> String { value.isEmpty ? "Default" : value.capitalized }

    private func option(_ name: String, _ symbol: String, _ value: String?, icon: String = "chevron.up.chevron.down") -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).frame(minWidth: 22).foregroundStyle(accent)
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text(name).foregroundStyle(Color.white).fixedSize()
                    Spacer()
                    Text(verbatim: value ?? "Choose").foregroundStyle(accent).fixedSize()
                }.lineLimit(1)
                VStack(alignment: .leading, spacing: 4) {
                    Text(name).font(.caption).foregroundStyle(Color.white.opacity(0.73))
                    Text(verbatim: value ?? "Choose").foregroundStyle(accent)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: icon).font(.caption.bold()).foregroundStyle(Color.white.opacity(0.65))
        }.multilineTextAlignment(.leading).foregroundStyle(.primary)
            .padding(.horizontal, 14).padding(.vertical, 12).frame(minHeight: 54).contentShape(Rectangle())
    }

    @ViewBuilder private var actions: some View {
        if device.session.busy {
            ProgressView("Contacting Mac…").frame(maxWidth: .infinity)
        } else if let pending = device.pendingStart {
            Button("Check delivery") { Task { await device.checkStartDelivery() } }.buttonStyle(PrimaryAction())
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
                .disabled(warning != nil || !draft.message.canSend)
        }
    }

    private func startButton(_ title: LocalizedStringKey, retryID: String?) -> some View {
        let revision = draft.choices.revision
        return Button {
            editing = false
            Task { await device.startSession(draft, revision: revision, retryID: retryID) }
        } label: { Label(title, systemImage: "arrow.up") }
        .buttonStyle(PrimaryAction()).disabled(device.navigating)
    }
}
