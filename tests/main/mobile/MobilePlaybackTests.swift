import Foundation

@MainActor private final class TestPlayback: PlaybackSource {
    var replies: [String] = []
    var completions: [@MainActor @Sendable () -> Void] = []
    var actions: [String] = []
    var canStart = true
    var canPause = true
    var canResume = true

    func start(_ text: String, finished: @escaping @MainActor @Sendable () -> Void) -> Bool {
        actions.append("play")
        replies.append(text)
        completions.append(finished)
        return canStart
    }

    func pause() -> Bool {
        actions.append("pause")
        return canPause
    }

    func resume() -> Bool {
        actions.append("resume")
        return canResume
    }

    func stop() { actions.append("stop") }
}

@main @MainActor struct MobilePlaybackTests {
    static func main() throws {
        try readsProseFromWireTree()
        readsProseWithoutWireTree()
        try clippedRepliesRequireWireTree()
        playsOnlyOnRequest()
        replacesOneSnapshotAtATime()
        stopsOnInterruptionWithoutResuming()
        recoversFromSourceFailures()
        print("Mobile playback tests passed.")
    }

    private static func readsProseFromWireTree() throws {
        let json = """
        [
          {"t":"h","c":[{"t":"text","v":"Overview"}]},
          {"t":"p","c":[{"t":"text","v":"Check "},{"t":"strong","c":[{"t":"text","v":"the "},
            {"t":"link","href":"https://example.invalid","c":[{"t":"text","v":"guide"}]}]},
            {"t":"text","v":"."},{"t":"br"},{"t":"code","v":"Read me"}]},
          {"t":"code","lang":"sh","v":"do not speak this"},
          {"t":"list","items":[[{"t":"p","c":[{"t":"text","v":"First item"}]}],
            [{"t":"quote","c":[{"t":"p","c":[{"t":"text","v":"Second item"}]}]}]]},
          {"t":"table","head":[[{"t":"text","v":"Table noise"}]]},
          {"t":"details","summary":[{"t":"text","v":"Hidden summary"}]},
          {"t":"p","c":[{"t":"text","v":"<tool_result>Tool log"}]},
          {"t":"p","c":[{"t":"text","v":"Another log line</tool_result>Done."}]}
        ]
        """
        let blocks = try JSONDecoder().decode([MarkdownBlock].self, from: Data(json.utf8))
        let spoken = PlaybackText.reply("raw fallback", markdown: blocks)
        precondition(spoken == "Overview\nCheck the guide.\nRead me\nFirst item\nSecond item\nDone.", "\(spoken as Any)")
        precondition(PlaybackText.reply("raw fallback", markdown: [blocks[2]]) == nil)
    }

    private static func readsProseWithoutWireTree() {
        let markdown = """
        # Status

        Read **the [guide](https://example.invalid)**.

        - First item
        - Second item

        ~~~sh
        shell output
        ~~~

        <tool_output name="search">
        Internal results
        </tool_output>

        ![Screenshot](https://example.invalid/image)

        ::browser-complete{title="Hidden directive"}

        Visit https://example.invalid if needed.
        <tool_call>
        unfinished tool content
        """
        let spoken = PlaybackText.reply(markdown, markdown: nil)
        precondition(spoken == "Status\nRead the guide.\nFirst item\nSecond item\nVisit if needed.", "\(spoken as Any)")
        precondition(PlaybackText.reply("~~~sh\nshell output\n~~~", markdown: nil) == nil)
        precondition(PlaybackText.reply(" <!-- comment -->\n***", markdown: nil) == nil)
        precondition(PlaybackText.reply("ありがとう。", markdown: nil) == "ありがとう。")
    }

    private static func clippedRepliesRequireWireTree() throws {
        let excerpt = "…\n\ncode left over from the clipped fence\n```\n\nThe report is ready."
        precondition(PlaybackText.reply(excerpt, markdown: nil) == nil)
        precondition(PlaybackText.reply(excerpt, markdown: []) == nil)

        let json = """
        [
          {"t":"p","c":[{"t":"text","v":"…"}]},
          {"t":"code","v":"code left over from the clipped fence"},
          {"t":"p","c":[{"t":"text","v":"The report is ready."}]}
        ]
        """
        let blocks = try JSONDecoder().decode([MarkdownBlock].self, from: Data(json.utf8))
        precondition(PlaybackText.reply(excerpt, markdown: blocks) == "…\nThe report is ready.")
        let toolTail = "…\n\nlog line\n</tool_result>\n\nThe report is ready."
        let raw = #"[{"t":"p","c":[{"t":"text","v":"log line</tool_result>"}]}]"#
        let tree = try JSONDecoder().decode([MarkdownBlock].self, from: Data(raw.utf8))
        precondition(PlaybackText.reply(toolTail, markdown: tree) == nil)
        let partialComment = "…\n\nlog line\n<!-- generated header\n</tool_result>"
        precondition(PlaybackText.reply(partialComment, markdown: tree) == nil)
        precondition(PlaybackText.reply("… Still here.", markdown: nil) == "… Still here.")
    }

    private static func playsOnlyOnRequest() {
        let source = TestPlayback()
        let playback = MobilePlayback(source: source)
        playback.play("Blocked by dictation or VoiceOver", allowed: false)
        playback.togglePause(allowed: true)
        precondition(playback.phase == .idle && source.actions.isEmpty)
        playback.play("One reply.", allowed: true)
        playback.togglePause(allowed: true)
        precondition(playback.phase == .paused)
        playback.togglePause(allowed: true)
        precondition(playback.phase == .playing)
        playback.stop()
        playback.stop()
        precondition(playback.phase == .idle && source.actions == ["play", "pause", "resume", "stop"])
    }

    private static func replacesOneSnapshotAtATime() {
        let source = TestPlayback()
        let playback = MobilePlayback(source: source)
        var reply = "Partial reply."
        playback.play(reply, allowed: true)
        reply += " Stream continued."
        precondition(source.replies == ["Partial reply."])
        playback.togglePause(allowed: true)
        playback.play(reply, allowed: true)
        source.completions[0]()
        precondition(playback.phase == .playing)
        precondition(source.replies == ["Partial reply.", reply])
        precondition(source.actions == ["play", "pause", "stop", "play"])
        source.completions[1]()
        precondition(playback.phase == .idle && source.actions.last == "stop")
    }

    private static func stopsOnInterruptionWithoutResuming() {
        let source = TestPlayback()
        let playback = MobilePlayback(source: source)
        playback.play("Interrupted.", allowed: true)
        playback.togglePause(allowed: true)
        source.completions[0]()
        playback.togglePause(allowed: true)
        precondition(playback.phase == .idle && source.actions == ["play", "pause", "stop"])

        playback.play("Hidden while paused.", allowed: true)
        playback.togglePause(allowed: true)
        playback.togglePause(allowed: false)
        source.completions[1]()
        precondition(playback.phase == .idle && source.actions.suffix(3) == ["play", "pause", "stop"])
    }

    private static func recoversFromSourceFailures() {
        let source = TestPlayback()
        let playback = MobilePlayback(source: source)
        source.canStart = false
        playback.play("Couldn't activate audio.", allowed: true)
        precondition(playback.phase == .idle)
        source.canStart = true
        source.canPause = false
        playback.play("Finished before pause.", allowed: true)
        playback.togglePause(allowed: true)
        precondition(playback.phase == .idle)
        source.canPause = true
        source.canResume = false
        playback.play("Unable to resume.", allowed: true)
        playback.togglePause(allowed: true)
        playback.togglePause(allowed: true)
        precondition(playback.phase == .idle && source.actions.last == "stop")
    }
}
