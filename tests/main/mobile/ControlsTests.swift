import Foundation

@main struct ControlsTests {
    @MainActor static func main() throws {
        let session = Session()
        var page = ResultPage(status: "ok", session: "opaque-card", title: "Fixture", folder: "/tmp",
                              messages: [], roles: [])
        page.controls = TurnControls(generation: "turn-a", queue: true, steer: false, stop: true, queued: false)
        try session.apply(page, mode: .home)
        let queue = PendingWrite(request: Request(action: "queue", id: "queue", session: page.session, text: "Follow up",
                                                  generation: page.controls?.generation), target: WriteTarget(page))
        let stop = PendingWrite(request: Request(action: "stop", id: "stop", session: page.session,
                                                 generation: page.controls?.generation, confirmed: true), target: WriteTarget(page))
        precondition(queue.matches(page, mode: .home) && !queue.matches(page, mode: .live))
        precondition(stop.matches(page, mode: .home))
        session.draft = "Follow up"
        session.pending = queue
        session.applyReceipt("unknown", mode: .home)
        precondition(session.pending?.request.id == "queue" && session.thread.replyOutcomeUnknown)
        session.applyReceipt("sending", mode: .home)
        precondition(session.pending == nil && session.thread.queued?.request.id == "queue")
        session.applyQueueReceipt("dropped")
        session.pending = queue
        session.applyReceipt("queued", mode: .home)
        precondition(session.pending == nil && session.thread.queued?.request.id == "queue" && session.draft.isEmpty)
        session.applyQueueReceipt("sending")
        precondition(session.thread.queued?.request.id == "queue")
        session.applyQueueReceipt("dropped")
        precondition(session.thread.queued == nil && session.draft == "Follow up")

        page.controls = TurnControls(generation: "turn-b", queue: true, steer: false, stop: true, queued: false)
        precondition(!stop.matches(page, mode: .home))
        session.pending = stop
        try session.apply(page, mode: .home)
        precondition(session.pending?.request.id == "stop", "The older turn still needs a receipt")
        session.applyReceipt("missing", mode: .home)
        precondition(session.pending?.request.id == "stop" && session.thread.replyOutcomeUnknown)
        session.applyReceipt("stopRequested", mode: .home)
        precondition(session.pending == nil && session.draft == "Follow up")

        page.prompt = MobilePrompt(generation: "q-a", kind: "question",
                                   questions: [.init(text: "Pick one", header: "", options: [
                                    .init(label: "A", description: "")], freeText: false, multiSelect: false)])
        let answer = PendingWrite(request: Request(action: "answer", id: "answer", session: page.session,
                                                   generation: page.prompt?.generation, answers: [.init(choices: [0])]),
                                  target: WriteTarget(page))
        precondition(answer.matches(page, mode: .home))
        precondition(answer.target == WriteTarget(page, answers: [.init(choices: [0])]))
        page.prompt = MobilePrompt(generation: "q-b", kind: "question", questions: page.prompt?.questions)
        precondition(!answer.matches(page, mode: .home))
    }
}
