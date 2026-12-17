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
    var expandedFamilies: Set<Data> = []
}

struct MobileRoot: View {
    let device: Device
    @State private var confirmingForget = false
    @State private var confirmingDiscard = false
    @Binding var browsing: HomeBrowsing

    var body: some View {
        VStack(spacing: 0) {
            if !device.online {
                pairing
            } else if device.mode == .home, device.threadID == nil, let home = device.home {
                Board(device: device, page: home, search: $browsing.search, position: $browsing.position,
                      connection: connection, collapsed: $browsing.collapsed, expandedFamilies: $browsing.expandedFamilies)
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
            if device.pendingStart != nil {
                Text("This removes the connection, drafts and pending delivery check from your iPhone. Check your Mac before starting the session again. To revoke access, use Orbit on your Mac.")
            } else {
                Text("This removes the connection and drafts from your iPhone. To revoke access, use Orbit on your Mac.")
            }
        }
        .confirmationDialog("Discard this draft?", isPresented: $confirmingDiscard, titleVisibility: .visible) {
            Button("Discard draft", role: .destructive) {
                if let draft = device.startDraft { device.discardDraft(draft) }
            }
        }
    }

    private var connection: some View {
        Menu {
            Text("Connected to Mac · " + device.session.route)
            if device.mode == .home, device.threadID == nil, device.pendingStart == nil,
               device.startDraft?.message.hasContent == true {
                Button("Discard draft", systemImage: "trash", role: .destructive) { confirmingDiscard = true }
            }
            Button("Forget Mac", systemImage: "trash", role: .destructive) { confirmingForget = true }
        } label: {
            Image(systemName: "ellipsis").font(.title3)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel("More options").accessibilityValue("Mac connection, \(device.session.route)")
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
        if !device.startNotice.isEmpty {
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
    var stacks: [HomeStack]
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
    @Binding var expandedFamilies: Set<Data>
    @FocusState private var searching: Bool
    @State private var searchOpen = false

    private var paged: Bool { page.more || device.homeOffsets.count > 1 }

    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var lanes: [Lane] {
        let stacks = page.stacks(query: query, draftStatus: device.draftStatus(for:))
        var lanes: [Lane] = []
        for stack in stacks {
            if lanes.last?.title != stack.section { lanes.append(Lane(title: stack.section, stacks: [])) }
            lanes[lanes.count - 1].stacks.append(stack)
        }
        return lanes
    }

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            cards
            if !searching, let draft = device.startDraft {
                StartComposer(device: device, draft: draft)
                    .id(ObjectIdentifier(draft))
                    .layoutPriority(1)
            }
        }
    }

    private var cards: some View {
        ScrollView {
            VStack(spacing: 9) {
                if !device.homeNotice.isEmpty { Text(verbatim: device.homeNotice).foregroundStyle(.orange) }
                let groups = lanes
                if groups.isEmpty {
                    ContentUnavailableView {
                        Label(query.isEmpty ? "No open sessions" : "No matches", systemImage: query.isEmpty ? "rectangle.stack" : "magnifyingglass")
                    } description: {
                        Text(query.isEmpty ? "Start a session here or open a single-folder Auto session on your Mac." :
                                paged ? "Try another page or change your search." : "Try another name or project.")
                    }
                }
                ForEach(groups, id: \.title) { lane in
                    let hidden = query.isEmpty && collapsed.contains(lane.title)
                    let header = HStack(spacing: 8) {
                        Image(systemName: lane.style.symbol).foregroundStyle(lane.style.tint)
                        Text(verbatim: lane.title).font(.headline)
                        Text(String(lane.stacks.count)).foregroundStyle(.secondary).monospacedDigit()
                        Spacer()
                        if query.isEmpty {
                            Image(systemName: hidden ? "chevron.right" : "chevron.down").font(.caption.bold()).foregroundStyle(.secondary)
                        }
                    }.frame(minHeight: 44).contentShape(Rectangle()).accessibilityAddTraits(.isHeader)
                    if query.isEmpty {
                        Button {
                            if hidden { collapsed.remove(lane.title) } else { collapsed.insert(lane.title) }
                        } label: { header }
                        .buttonStyle(.plain).accessibilityValue(hidden ? "Collapsed" : "Expanded")
                    } else {
                        header
                    }
                    if !hidden {
                        ForEach(lane.stacks) { stack in
                            familyCard(stack, lane: lane).id(stack.id)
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
                    }.frame(minHeight: 44).disabled(device.session.busy || device.pendingStart != nil)
                }
            }.scrollTargetLayout().padding(.horizontal, 18).padding(.bottom, 14)
        }
        .scrollPosition(id: $position)
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await device.update() }
        .clipped()
    }

    private func familyCard(_ stack: HomeStack, lane: Lane) -> some View {
        let expanded = stack.primary == nil || !query.isEmpty || expandedFamilies.contains(stack.id)
        return VStack(spacing: 0) {
            if let primary = stack.primary {
                openSession(primary) {
                    if primary.sideSession == true {
                        ChildRow(card: primary, status: device.draftStatus(for: primary),
                                 parentFolder: nil, showSideSessionLabel: true)
                    } else {
                        CardRow(card: primary, status: device.draftStatus(for: primary), lane: lane)
                    }
                }
                if !stack.children.isEmpty && query.isEmpty {
                    Divider().padding(.horizontal, 14)
                    familyToggle(stack, expanded: expanded)
                }
            } else {
                offPageHeader(stack)
            }
            if expanded {
                ForEach(stack.children) { child in
                    Divider().padding(.leading, 22).padding(.trailing, 14)
                    openSession(child) {
                        ChildRow(card: child, status: device.draftStatus(for: child),
                                 parentFolder: stack.primary?.folder, showSideSessionLabel: false)
                    }
                }
            }
        }
        .background(Color.white.opacity(0.032))
        .clipShape(RoundedRectangle(cornerRadius: 15))
        .overlay(RoundedRectangle(cornerRadius: 15).stroke(.white.opacity(0.1)).allowsHitTesting(false))
    }

    private func offPageHeader(_ stack: HomeStack) -> some View {
        let child = stack.children.first
        let title = child?.parentTitle ?? ""
        return Label {
            VStack(alignment: .leading, spacing: 3) {
                Text(stack.children.count == 1 ? "Side session" : "Side sessions").fontWeight(.semibold)
                if !title.isEmpty { Text(verbatim: title) }
                // Older phones use the first 80 UTF-16 units of the parent title as the group.
                if let group = child?.group, !group.isEmpty, group != title,
                   !(group.utf16.count >= 79 && title.utf16.starts(with: group.utf16)) {
                    Text(verbatim: group)
                }
            }
        } icon: { Image(systemName: "square.stack") }
        .font(.caption).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14).padding(.top, 9).padding(.bottom, 3)
        .accessibilityAddTraits(.isHeader)
    }

    private func familyToggle(_ stack: HomeStack, expanded: Bool) -> some View {
        Button {
            if expanded { expandedFamilies.remove(stack.id) } else { expandedFamilies.insert(stack.id) }
        } label: {
            HStack(spacing: 9) {
                Image(systemName: "square.stack").accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(stack.children.count == 1 ? "1 side session" : "\(stack.children.count) side sessions")
                    if let needsYou = stack.needsYouSummary { Text(verbatim: needsYou).font(.caption).foregroundStyle(.yellow) }
                    let working = stack.children.count { $0.section == "Working" }
                    if working > 0 { Text("\(working) working").font(.caption).foregroundStyle(accent) }
                    if !expanded {
                        let statuses = stack.childDraftStatuses(device.draftStatus(for:))
                        if !statuses.isEmpty {
                            Text(verbatim: statuses.map(\.rawValue).joined(separator: " · "))
                                .font(.caption).foregroundStyle(accent)
                        }
                    }
                }
                Spacer()
                Image(systemName: expanded ? "chevron.down" : "chevron.right").accessibilityHidden(true)
            }.font(.subheadline).padding(.horizontal, 14).padding(.vertical, 6)
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
    }

    private func openSession<Label: View>(_ card: HomeCard, @ViewBuilder label: () -> Label) -> some View {
        Button {
            Task {
                await device.poll?.value
                await device.openThread(card.session)
            }
        } label: {
            label().contentShape(Rectangle()).accessibilityElement(children: .combine)
        }.buttonStyle(.plain).disabled(device.session.busy || device.pendingStart != nil)
    }

    private var toolbar: some View {
        HStack(spacing: 2) {
            if searchOpen || !search.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField(paged ? "Search this page" : "Search sessions", text: $search)
                        .focused($searching).autocorrectionDisabled().textInputAutocapitalization(.never)
                        .submitLabel(.search).onSubmit { searching = false }
                        .onAppear { if searchOpen { searching = true } }
                    Button {
                        searching = false
                        search = ""
                        searchOpen = false
                    } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }.accessibilityLabel("Close search")
                }.padding(.leading, 12).frame(minHeight: 44)
                    .background(surface, in: RoundedRectangle(cornerRadius: 14))
            } else {
                Spacer()
                Button { searchOpen = true } label: {
                    Image(systemName: "magnifyingglass").font(.title3)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Search sessions")
            }
            connection
        }.buttonStyle(.plain).padding(.horizontal, 14)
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
    let status: HomeDraftStatus?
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
                if card.section != lane.title { Text(verbatim: card.section).foregroundStyle(.secondary) }
                if let group = card.group, !group.isEmpty {
                    Label(group, systemImage: "square.stack").foregroundStyle(.secondary)
                }
            }.font(.subheadline).padding(.horizontal, 14).padding(.vertical, 9)
        }
    }

    @ViewBuilder private var metadata: some View {
        if let status { Text(verbatim: status.rawValue).foregroundStyle(accent) }
        if !card.detail.isEmpty { Text(verbatim: card.detail).foregroundStyle(.orange) }
        if !card.folder.isEmpty { Label(card.folder, systemImage: "folder").foregroundStyle(.secondary) }
    }
}

private struct ChildRow: View {
    let card: HomeCard
    let status: HomeDraftStatus?
    let parentFolder: String?
    let showSideSessionLabel: Bool
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        HStack(spacing: 9) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: card.title).font(.subheadline.weight(.medium))
                    .lineLimit(type.isAccessibilitySize ? nil : 2)
                let labels = [showSideSessionLabel ? "Side session" : "", card.section, card.detail, status?.rawValue ?? ""]
                    .filter { !$0.isEmpty }
                Text(verbatim: labels.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(card.section == "Needs you" ? .yellow : card.section == "Working" ? accent : .secondary)
                if let folder = card.folderLabel(relativeTo: parentFolder) {
                    Label(folder, systemImage: "folder").font(.caption).foregroundStyle(.secondary)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if card.pinned { Image(systemName: "pin.fill").accessibilityLabel("Pinned") }
            Image(systemName: "chevron.right").foregroundStyle(.secondary).accessibilityHidden(true)
        }.font(.caption).padding(.leading, 22).padding(.trailing, 14).padding(.vertical, 6).frame(minHeight: 44)
    }
}

private struct StartComposer: View {
    let device: Device
    let draft: StartDraft
    @FocusState private var editing: Bool
    @State private var contentHeight: CGFloat?
    @State private var reviewingTarget = false
    @State private var projectsOpen = false
    @State private var projectSearch = ""

    private var needsTarget: Bool {
        draft.message.hasContent || draft.message.loading || !draft.hasApprovedSelection ||
            device.pendingStart != nil || !device.startNotice.isEmpty
    }

    var body: some View {
        // Keep the field in reach above a landscape keyboard. Let the board
        // use all remaining space when the composer fits.
        ScrollView {
            composer.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .defaultScrollAnchor(.bottom)
        .scrollBounceBehavior(.basedOnSize, axes: .vertical)
        .frame(maxHeight: contentHeight)
        .background { canvas.ignoresSafeArea(.container, edges: .bottom) }
        .onChange(of: editing) { _, focused in
            // Native menus and sheets can take focus during target review.
            if focused { reviewingTarget = true }
        }
        .sheet(isPresented: $projectsOpen) { projectPicker }
    }

    private var composer: some View {
        let locked = device.session.busy || device.pendingStart != nil
        let revision = draft.choices.revision
        return VStack(alignment: .leading, spacing: 4) {
            if needsTarget || editing || reviewingTarget {
                targetDetails
            }
            if !device.startNotice.isEmpty {
                Text(verbatim: device.startNotice).font(.footnote).foregroundStyle(.orange)
            }
            if device.pendingStart != nil {
                recovery
            } else if !draft.hasApprovedSelection {
                Text(draft.choices.projects.isEmpty || draft.choices.models.isEmpty
                     ? "No projects or models available. Check Orbit on your Mac."
                     : "Review the project, model and effort before starting.")
                    .font(.footnote).foregroundStyle(.orange)
            }
            MessageComposer(draft: draft.message, prompt: "Start a session", sendLabel: "Start session",
                            editing: $editing, locked: locked, supportsAttachments: draft.choices.attachments,
                            sendAllowed: draft.hasApprovedSelection) {
                Task { await device.startSession(draft, revision: revision, retryID: nil) }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }

    private var targetDetails: some View {
        let pending = device.pendingStart
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                ScrollView(.horizontal) {
                    HStack(spacing: 16) {
                        if let pending {
                            targetLabel("Project", symbol: "folder", value: pending.project)
                            targetLabel("Model", symbol: "cpu", value: pending.model)
                            targetLabel("Effort", symbol: "gauge.with.dots.needle.50percent", value: effortName(pending.effort))
                        } else {
                            projectControl
                            modelControl
                            effortControl
                        }
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    .disabled(device.session.busy && pending == nil)
                }
                if editing || (reviewingTarget && !needsTarget) {
                    Button {
                        editing = false
                        reviewingTarget = false
                    } label: {
                        Image(systemName: "chevron.down").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(editing ? "Dismiss keyboard" : "Close start options")
                }
            }
            Label {
                Text(verbatim: pending?.permissions ?? draft.choices.permissions)
            } icon: {
                Image(systemName: "shield.lefthalf.filled")
            }.font(.caption).foregroundStyle(.secondary)
        }
    }

    private func targetLabel(_ name: String, symbol: String, value: String) -> some View {
        Label(value, systemImage: symbol)
            .font(.subheadline).foregroundStyle(.secondary)
            .accessibilityLabel(name).accessibilityValue(value)
    }

    private var projectControl: some View {
        Button {
            reviewingTarget = true
            editing = false
            projectSearch = ""
            projectsOpen = true
        } label: {
            option("Project", symbol: "folder", value: draft.selectedProject?.label, fallback: "Choose project")
        }.disabled(draft.choices.projects.isEmpty)
    }

    private var modelControl: some View {
        Menu {
            Picker("Model", selection: Binding(get: { draft.model }, set: {
                reviewingTarget = true
                draft.selectModel($0)
            })) {
                if draft.model == nil { Text("Select a model").tag(nil as String?) }
                ForEach(draft.choices.models, id: \.id) { model in
                    Text(verbatim: model.label).tag(Optional(model.id))
                }
            }
        } label: {
            option("Model", symbol: "cpu", value: draft.selectedModel?.label, fallback: "Choose model")
        }.disabled(draft.choices.models.isEmpty)
    }

    @ViewBuilder private var effortControl: some View {
        if let model = draft.selectedModel {
            if model.efforts.isEmpty, let effort = draft.effort {
                targetLabel("Effort", symbol: "gauge.with.dots.needle.50percent", value: effortName(effort))
            } else {
                let efforts = model.efforts.contains(model.effort) ? model.efforts : [model.effort] + model.efforts
                Menu {
                    Picker("Effort", selection: Binding(get: { draft.effort }, set: {
                        reviewingTarget = true
                        draft.selectEffort($0)
                    })) {
                        if draft.effort == nil { Text("Select an effort").tag(nil as String?) }
                        ForEach(efforts, id: \.self) { effort in
                            Text(verbatim: effortName(effort)).tag(Optional(effort))
                        }
                    }
                } label: {
                    option("Effort", symbol: "gauge.with.dots.needle.50percent",
                           value: draft.effort.map(effortName), fallback: "Choose effort")
                }
            }
        } else {
            targetLabel("Effort", symbol: "gauge.with.dots.needle.50percent", value: "Effort unavailable")
        }
    }

    private var projectPicker: some View {
        NavigationStack {
            let results = draft.choices.projects.filter {
                projectSearch.isEmpty || $0.label.localizedStandardContains(projectSearch)
            }
            List(results, id: \.id) { project in
                Button {
                    draft.selectProject(project.id)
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

    private func effortName(_ value: String) -> String { value.isEmpty ? "Default" : value.capitalized }

    private func option(_ name: String, symbol: String, value: String?, fallback: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).accessibilityHidden(true)
            Text(verbatim: value ?? fallback)
                .lineLimit(1)
            Image(systemName: "chevron.down").font(.caption2.weight(.semibold)).accessibilityHidden(true)
        }
        .font(.subheadline).foregroundStyle(accent)
        .frame(minHeight: 44).contentShape(Rectangle())
        .accessibilityLabel(name).accessibilityValue(value ?? "Choose")
    }

    @ViewBuilder private var recovery: some View {
        if device.session.busy {
            ProgressView("Contacting Mac…").font(.footnote)
        } else {
            recoveryButton("Check delivery") { Task { await device.checkStartDelivery() } }
            if device.startDelivery == .unknown {
                recoveryButton("I checked the Mac. Edit draft") { device.resumeStartEditing() }
            } else if device.startDelivery == .missing {
                if device.canRetryStart, let id = device.pendingStart?.request.id {
                    let revision = draft.choices.revision
                    recoveryButton("Retry same request") {
                        Task { await device.startSession(draft, revision: revision, retryID: id) }
                    }
                } else {
                    Text("Edit the draft to review the Mac’s current options.").font(.footnote).foregroundStyle(.orange)
                }
                recoveryButton("Edit draft") { device.resumeStartEditing() }
            }
        }
    }

    private func recoveryButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold))
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundStyle(accent)
    }
}
