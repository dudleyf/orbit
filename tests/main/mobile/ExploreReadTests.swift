#if EXPLORE_TESTS
import Foundation

@main @MainActor
struct ExploreReadTests {
    private struct Value: Decodable { let text: String }

    static func main() async {
        let loader = ExploreRead<Value>()
        let request = SuspendedRead()
        let old = Task {
            await loader.load(current: { true }) { await request.wait() }
        }
        await request.started()
        await loader.load(current: { true }) { page("new") }
        request.finish(page("old"))
        await old.value
        assertValue(loader, "new")

        let changing = SuspendedRead()
        var current = true
        let thread = Task {
            await loader.load(current: { current }) { await changing.wait() }
        }
        await changing.started()
        current = false
        loader.invalidate()
        changing.finish(page("old thread"))
        await thread.value
        guard case .loading = loader.state else { fatalError("Thread change accepted a stale result") }

        let cancellable = SuspendedRead()
        let cancelled = Task {
            await loader.load(current: { true }) { await cancellable.wait() }
        }
        await cancellable.started()
        cancelled.cancel()
        cancellable.finish(page("cancelled"))
        await cancelled.value
        guard case .loading = loader.state else { fatalError("Cancelled request published a result") }

        await loader.load(current: { true }) { ResultPage(status: "locked") }
        guard case .locked = loader.state else { fatalError("Locked access must clear the payload") }
        await loader.load(current: { true }) { ResultPage(status: "denied") }
        guard case .legacy = loader.state else { fatalError("Older Macs must fall back to Home search") }
        print("Explore read checks passed")
    }

    private static func page(_ text: String) -> ResultPage {
        ResultPage(explore: #"{"text":"\#(text)"}"#, status: "ok")
    }

    private static func assertValue(_ loader: ExploreRead<Value>, _ text: String) {
        guard case .ready(let value) = loader.state, value.text == text else {
            fatalError("A delayed read replaced the newer result")
        }
    }

    @MainActor private final class SuspendedRead {
        private var response: CheckedContinuation<ResultPage, Never>?
        private var ready: CheckedContinuation<Void, Never>?

        func wait() async -> ResultPage {
            await withCheckedContinuation {
                response = $0
                ready?.resume()
                ready = nil
            }
        }

        func started() async {
            guard response == nil else { return }
            await withCheckedContinuation { ready = $0 }
        }

        func finish(_ page: ResultPage) {
            response?.resume(returning: page)
            response = nil
        }
    }
}
#endif
