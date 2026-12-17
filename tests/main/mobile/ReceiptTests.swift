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
        print("Mobile receipt checks passed")
    }
}
