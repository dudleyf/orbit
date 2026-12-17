# Using Orbit

See the [README](../README.md#install) for installation and the [feature table](https://jinkxed.github.io/orbit/features.html#supported) for provider support.

## Start and find work

- First-run setup can install Claude Code, Codex via the ChatGPT app, and Google's Antigravity CLI for Gemini. Choose which installed agents to use and the default for new sessions. Review navigation, sessions, housekeeping and Tasks, then pick a theme. You can change these later in Settings.
- Start from Home with the model and project folder you want. Choose **Scratch** for work without a project folder. To change the starting model and effort, open **Settings › Providers › Default model**.
- To give a session access to more than one project folder, use **+ › Add folder** or type `@` followed by the folder path. Use `@` to find files across the session's folders. Added folders appear as chips in the prompt box and can be removed from there.
- To attach a copied image, click **Paste image** when the clipboard contains one. Use **+ › Paste last screenshot** to attach the latest macOS screenshot saved to your Desktop.
- Press **⌘K** or use Search in the top bar to find sessions, tasks, sites and agents. Use the provider filter above the board to narrow the cards. Pins stay out of Previous work, and a pinned side session opens its own thread from Home.
- In **Settings › General**, choose text or icons independently for the top and left navigation. Drag the right edge of the left sidebar to resize it, or collapse it to icons.

Use **←** and **→** beside the pins to go back and forward across pages and sessions, including side sessions. The shortcuts are **⌥⌘[** and **⌥⌘]**.

## Connect an iPhone

With Orbit Mobile installed on your iPhone, open **Settings → Mobile → Pair iPhone** on your Mac. Review what the phone can do and choose **Show QR code**. In Orbit Mobile, tap **Scan QR code**. Enter the phone’s six digits on your Mac and choose **Allow access**. Unlock the phone to open Orbit Home.

Keep Orbit open and the Mac awake. Go back to **Settings → Mobile** to reconnect or revoke access. To share just one eligible Claude session, use **Orbit Mobile** in the Mac menu bar instead.

## Share a Codex session with a terminal

Open a running terminal session in Orbit. When the composer says **Shared with your Codex terminal**, you can reply there immediately. **Answer in Codex** opens the same terminal question inside Orbit. If Codex is already working, the composer tells you when your reply will steer that turn.

For a live session started in Orbit, click **Connect in Terminal** at the top of the thread to copy the command. Paste it into your terminal and run it. Keep Orbit open while using that connection. Copy a fresh command after restarting Orbit.

If Orbit cannot verify a shared connection, continue in the original window. Sessions running without the shared Codex server still use the usual handoff after the turn ends and the session has been quiet for two minutes.

## Watch a check or open a local preview

Type a command starting with `!` in a session, then choose **Watch**. You can also choose **Watch** on a runnable shell snippet. The command runs in the session folder. Home shows running checks and failures. Passing output folds up. Expand a result to read it or choose **Dismiss** to remove it. A newer result for the same command replaces the previous one on Home.

Enter still runs an ordinary `!` command and includes the output with your next message. Watched results stay local until you choose what to share. **Draft a fix** adds the failed command and the end of its output to your draft. **Copy handoff** lets you paste that request into another session. Review it before sending. Quitting Orbit ends checks and clears their results.

Programs that report activity using OSC 7501 in an Orbit terminal or command can show progress and questions on Home and in the thread. Open the session to respond in the originating program. Reports cannot grant approval.

**Preview** opens a local listening port in your browser. Option-click for HTTPS. Orbit checks the processes behind a session’s commands, terminals and dedicated Claude process. A port can belong to a service without a web page. A detached process or a provider server shared by several sessions may have no preview.

## Approve requests and see alerts

Use **Approve?** on a card in **Needs you** to approve a pending request. Open the thread to review the full request, deny it or answer a question. See the [provider table](https://jinkxed.github.io/orbit/features.html#supported) for approvals in sessions started outside Orbit.

The bell lists session alerts, available updates and release notes newest first. The menu bar icon opens waiting sessions and recent alerts while the Orbit window is closed. Orbit posts desktop notifications when a session needs you or an update is ready, subject to your macOS notification settings. Opening a session or marking it done clears its existing alerts.

## Delegate and finish a session

Use **Settings › Delegation** to choose a default and allow individual models to lead, execute or review. The prompt box's **Delegation** menu lets you override the mode for an eligible session.

| Mode | What the lead is asked to do |
| --- | --- |
| Off | Do the work directly unless you ask it to delegate. |
| Conservative | Keep most work and hand off isolated steps. |
| Balanced | Plan larger tasks and give a lower-cost worker the implementation, tests and fixes. Ask a separate reviewer to check the changes, then verify the result. |
| Economy | Give most of the work, including fixes, to a lower-cost worker and verify the result. |

The lead decides when to delegate. Sharing context and checking results uses tokens, so even Economy can cost more for a small task. Workers inherit the lead's permissions. If cross-provider delegation is enabled, workers on other providers can receive task prompts and project data.

For a standalone site, document or analysis, the agent can start a **Scratch** side session on any provider. Orbit copies selected files from the starting folder into a fresh workspace and returns a copy of the files in `output/` when the agent collects the reply. Revisions can use the same workspace. Earlier copies stay available. Once a collected session has been marked done and inactive for 90 days, Orbit can remove its working folder. Project work still defaults to the starting folder.

Side sessions stay under their parent card and have their own done checks. Use the parent's check and choose **Mark all done** to finish the parent and its side sessions together. If the parent is already done, click its check again to finish any remaining side sessions. Marking a session done leaves a running turn working.

## Organize tasks and run a shift

Your own to-dos appear in the main Tasks list. Work an agent can take waits in **Agent backlog**, and follow-up checks appear in **Checks**, grouped by session. Use a task's play button to draft its prompt without leaving Tasks. Drag one task onto another to group related work, then screen and send the ready tasks to start sessions for them.

Use **Add to a shift** from a prompt box to queue project work for Night shift. Pick a folder for the work. In **Shifts**, queue individual tasks, organize them into groups and start a group by hand. Set Night shift's days and time in **Settings › Shifts & schedule**. The Mac must be awake and Orbit must be running. Its window can be closed.

Night shift uses your default model unless you choose one for the shift or the individual task. Each task gets its own conversation. Shifts use **Settings › Delegation** when work starts. An explicit delegation choice in the prompt box or source session travels with the queued task. The selected model needs the **Lead** role to delegate.

If a check fails, Orbit gives the lead one repair turn. The lead asks the original **Execute** worker to fix its work if it’s still eligible and has a follow-up left. Otherwise the lead handles the fix. **Review** workers check the result. The original worker limits still apply.

- **ChatGPT** tasks, including those using Astra, automatically share one local connection to Codex.
- **Claude Code** keeps a separate process running for each active task. After 10 minutes of inactivity, Orbit can stop the process and resume the conversation on your next message.

If your folder is in a Git repository and the current checkout has a commit, each task runs in a separate worktree on its own local branch. Otherwise, tasks work directly in the folder you chose.

Open the shift's morning brief to see requests that need you, failed checks and completed work. Starting a week after the shift finishes, Orbit can remove idle worktrees and check logs. Before removing a worktree, Orbit commits changes to tracked files and adds new files that Git doesn't ignore. It keeps the branch while it holds the only copy of the work.

## Read the agent hours ratio

The ratio next to provider usage divides active agent hours over the last seven days by a fixed 40-hour workweek. For example, 80 active hours gives you 2.00×. The window moves throughout the day and includes nights and weekends. Your shift schedule has no effect on it.

Hover over the ratio or open **Settings › Shifts & schedule** to compare the last 168 hours with the 168 hours immediately before them. An asterisk marks incomplete records. Orbit shows the percentage change when both periods have complete records and the previous period has activity.

After an upgrade from eight-day history, the previous period may be marked incomplete for six days, or longer if a session spans the old cutoff. Orbit rereads available session records, but older waits may be missing.

Each session counts once during its active time, including background work that keeps the session working. Parallel sessions count separately. For example, two sessions working at the same time for one hour count as two agent hours.

Session costs at API prices are estimates. To run Codex on OpenRouter's Auto or Auto Code, add a key in **Settings › Providers** and choose the model in the prompt box. Codex still needs your ChatGPT sign-in. The OpenRouter section shows actual spend for that key.
