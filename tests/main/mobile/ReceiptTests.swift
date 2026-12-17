import Foundation

@main struct ReceiptTests {
    @MainActor static func main() throws {
        let session = Session()
        let page = ResultPage(status: "ok", session: "session", title: "Test", folder: "/tmp",
                              messages: [], roles: [], attachments: true)
        var approval = page
        approval.command = "npm test"
        approval.generation = "generation"
        let file = MobileAttachment(mediaType: "text/plain", name: "fixture.txt", data: Data("contents".utf8))
        let draft = MobileDraft(text: "Check this", items: [.init(file: file, preview: nil)])
        session.thread.composer = draft
        let reply = PendingWrite(request: Request(action: "reply", id: "reply", session: page.session,
                                                  text: draft.text, images: draft.images),
                                 target: WriteTarget(page))
        try session.apply(page, mode: .home)
        session.pending = reply

        session.applyReceipt("missing", mode: .home)
        try session.apply(approval, mode: .home)
        precondition(session.pending == nil, "A missing reply must release the approval controls")
        precondition(session.composer === draft && session.composer.canSend)
        precondition(session.draft == "Check this" && session.composer.images?.first?.data == file.data)

        let decision = PendingWrite(request: Request(action: "allow", id: "decision", session: approval.session,
                                                     generation: approval.generation), target: WriteTarget(approval))
        session.pending = decision
        session.applyReceipt("missing", mode: .home)
        try session.apply(approval, mode: .home)
        precondition(session.pending?.request.id == decision.request.id && decision.matches(approval, mode: .home),
                     "A missing decision must still be retryable")

        session.pending = reply
        session.applyReceipt("unknown", mode: .home)
        session.applyReceipt("missing", mode: .home)
        precondition(session.pending?.request.id == reply.request.id && session.thread.replyOutcomeUnknown,
                     "An earlier unknown receipt must stay unconfirmed")
        precondition(session.composer === draft)
        try checkStartDraft(file)
        print("Mobile receipt and start draft checks passed")
    }

    @MainActor private static func checkStartDraft(_ file: MobileAttachment) throws {
        let device = Device()
        let scratch = HomeProject(id: "scratch", label: "Scratch")
        let project = HomeProject(id: "orbit", label: "~/Projects/Orbit")
        let model = HomeModel(id: "model", label: "Sonnet", efforts: ["low", "high"], effort: "low")
        var board = ResultPage(status: "ok", attachments: true, cards: [], projects: [scratch, project],
                               models: [model], permissions: "Auto", revision: "v1")
        let original = try HomePage(board).startOptions
        let idle = StartDraft(original)
        let customized = StartDraft(original)
        customized.selectProject(project.id)
        let typing = StartDraft(original)
        typing.message.text = "Stay here"
        let other = HomeModel(id: "other", label: "Opus", efforts: ["high"], effort: "high")
        var updated = board
        updated.projects = [project, scratch]
        updated.models = [other, model]
        updated.revision = "new"
        let defaults = try HomePage(updated).startOptions
        for draft in [idle, customized, typing] { draft.updateChoices(defaults) }
        precondition(idle.selectedProject == project && idle.selectedModel == other && idle.effort == "high")
        precondition(typing.selectedProject == scratch && typing.selectedModel == model)
        customized.updateChoices(original)
        precondition(customized.selectedProject == project && customized.selectedModel == model)

        device.applyHome(try HomePage(board))
        let draft = device.startDraft!
        precondition(draft.selectedProject == scratch && draft.selectedModel == model && draft.effort == "low")
        draft.selectProject(project.id)
        draft.selectEffort("high")
        draft.message.text = "Review the mobile composer"

        board.more = true
        board.cards = [
            HomeCard(session: "a", title: "A session", folder: "Orbit", section: "Working",
                     detail: "", pinned: false, group: nil),
        ]
        device.applyHome(try HomePage(board))
        precondition(device.startDraft === draft, "A board refresh must preserve the inline draft")
        let submission = draft.submission(revision: "v1")!
        let request = submission.request
        precondition(request.project == project.id && request.model == model.id && request.effort == "high")
        precondition(request.text == "Review the mobile composer" && draft.matches(request))

        // The project list can change independently of the model revision.
        board.projects = [scratch]
        device.applyHome(try HomePage(board))
        precondition(draft.project == nil && !draft.matches(request))
        precondition(draft.message.text == request.text && draft.submission(revision: "v1") == nil,
                     "An invalid destination must keep the draft without silently switching to Scratch")
        draft.selectProject(scratch.id)

        board.revision = "v2"
        board.models = [HomeModel(id: model.id, label: "Renamed model", efforts: ["low"], effort: "low")]
        board.permissions = "Updated Auto notice"
        device.applyHome(try HomePage(board))
        precondition(draft.effort == nil && draft.submission(revision: "v2") == nil)
        precondition(submission.project == project.label && submission.model == model.label &&
                     submission.effort == "high" && submission.permissions == "Auto",
                     "Recovery must display the target and permissions of the request that was sent")
        draft.selectEffort("low")
        precondition(draft.submission(revision: "v1") == nil && draft.submission(revision: "v2") != nil,
                     "A stale send tap must not use the replacement options")

        let attachmentOnly = StartDraft(try HomePage(board).startOptions,
                                        message: MobileDraft(items: [.init(file: file, preview: nil)]))
        let upload = attachmentOnly.submission(revision: "v2")!.request
        precondition(upload.text == "" && upload.images?.first?.data == file.data)
        board.attachments = false
        attachmentOnly.updateChoices(try HomePage(board).startOptions)
        precondition(!attachmentOnly.matches(upload) && attachmentOnly.submission(revision: "v2") == nil)
        precondition(attachmentOnly.message.items.count == 1, "Capability changes must preserve attached files")
    }
}
