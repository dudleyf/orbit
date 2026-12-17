# Portable agents in Orbit

Design proposal · 17 December 2026 · TOOL-663

**Keep the editable definition on the Mac. Run the approved revision at the provider.** A developer can give an
agent a standing responsibility in conversation, close Orbit, and have the provider act when something changes.
Orbit runs no listener, queue, credential broker or inference service in the cloud. The provider must be able to
receive the event, get the context, make the decision and deliver the result without calling the Mac.

## From a conversation to an agent

An engineer and Codex have just investigated a bug with expired login links.

> **Engineer** — Next time someone opens a pull request that could bring this back, flag it for me.
>
> **Orbit** — I'll look at new pull requests in the web repository. I'll check whether an expired link can start
> a session, including through a redirect. I'll leave the review in your private provider history. Do you also
> want me to check new commits on existing pull requests?
>
> **Engineer** — Just when they're opened. Don't post on the PR.

The authoring model distills the investigation into a short rule and examples the engineer can inspect. It can
write a definition for a different host. Orbit shows the proposed text before anything goes to that host.
Only ask about choices that change behavior, exposure or cost. A time of day is irrelevant.

**Agents → Orbit Managed → New agent** focuses the bottom composer and asks “What would you like your agent
to do?” The first answer opens an interview in the selected model’s conversation. Orbit starts in Scratch
and leaves Home’s draft alone. The interviewer asks about missing decisions one at a time, shows the
proposed instructions and asks before saving. It does not run the described work.

General interviews save a local plan with a name and instructions (schema version 2). The instructions
describe the intended trigger, inputs, decisions, audience and limits in plain language. A compatible PR
reviewer can use the structured version 1 definition below. Only reviewers have example tests and host
comparison. Both formats support offline edits, history, export and import. Neither activates an agent.

```text
Expired login links                                      Draft · revision 1

When          A pull request opens in example/web
Decide        Could an expired link create a session, even after a redirect?
Deliver       Private review in the provider's run history
Access        Read PR, diff and repository at PR head · no comments or code changes
History       Each review stands alone
Host          Claude Code cloud · personal account · setup required
              GitHub App access to example/web has not been verified

[Try an example]   [Compare hosts]   [Save draft]   [Review setup]
```

A private report is discoverable in history. A request to **interrupt me** also needs an actual notification
route. The engineer must accept history-only delivery if that is all the host offers. Show the difference before
setup. An agent that can only filter after starting will read every matching PR and may consume usage on each.
Show that scope even if the user only wants to hear about regressions.

## What the model builds

The model writes plain instructions and chooses from event types, resources and actions Orbit can describe.
Orbit validates the proposal against the current account and presents the exact deployment plan. The model
cannot invent a subscription, choose broader permissions or declare a deployment successful.

Store one versioned JSON document per agent under `<Orbit data>/agents/<id>/definition.json`. The name is
editable. The local ID is stable. Save atomically, retain prior revisions and detect concurrent edits before
overwriting. The portable part of the example looks like this.

```json
{
  "schemaVersion": 1,
  "name": "Expired login links",
  "on": [{ "event": "github.pull_request.opened", "resource": "webRepo" }],
  "requires": { "webRepo": ["pull_request.read", "diff.read", "repository.read_at_pr_head"] },
  "instructions": "Trace link expiry through redirects. Report any path that creates a session after expiry. Cite the changed lines. If evidence is missing, say what could not be checked.",
  "result": { "kind": "private_report", "destination": "run_history" },
  "externalWrites": "forbidden",
  "continuity": "independent",
  "examples": [
    { "input": "Redirect branch issues a session before validating expiry.", "expect": "flag" },
    { "input": "Only the login page stylesheet changed.", "expect": "no_finding" }
  ]
}
```

| Record | Where it lives | What it holds |
| --- | --- | --- |
| Definition | Local, exportable | Event semantics, logical inputs, decision rules, permitted actions, delivery, continuity and synthetic examples |
| Binding | Local, per installation | Host, account and workspace IDs, ownership, resource mappings, provider object and trigger IDs, approved revision, observed configuration fingerprint, last check and pending operation |
| Running copy | Provider | Deployed instructions and resources, subscriptions, authorizations, execution, results and any supported cross-run state |

Keep bindings and revision history outside the exported document. Import validates the schema, rejects executable
fields and unsupported versions, creates a new local ID and starts unbound. No import starts work. Show the exact
export for review because instructions and examples can still contain sensitive text. Exclude credentials, raw
threads, run logs and account identifiers. Resolve repository and channel names anew at the destination.

The provider owns authentication. A connection visible to the authoring CLI may be missing in the cloud.
Check the actual execution account, app scopes, repository installation, result audience, billing arrangement
and workspace policy. No copying browser sessions, local tokens, entire conversations or local MCP configuration.
Treat event text and repository content as untrusted input. They cannot authorize a new action or change the scope.

## Choosing a host

Compare the requested behavior against each signed-in account. Evaluate event and filters, off-device execution,
read access, enforceable action limits, audience, delivery and memory separately. Also record which management
operations Orbit can perform and verify. A provider can run an agent even if Orbit can't create or pause it.

| What the user sees | What Orbit can substantiate |
| --- | --- |
| Set up in Orbit | Every required behavior is supported and Orbit can provision and read back this configuration |
| Finish in provider | The provider supports the behavior but requires its own setup or approval. Show remaining steps and offer to copy the reviewed instructions |
| Needs verification | A required capability, authorization or remote state is unknown. Identify the missing evidence |
| Unsupported | A requirement cannot be met. Keep the draft and identify precisely what would have to change |

Only offer a different behavior as an explicit edit. Never turn an event into a timer, use a local watcher,
substitute a personal identity for a team, or enable a paid developer API as a fallback. A prompt asking for
read-only behavior cannot enforce a write restriction. Block activation if the host cannot enforce a required
boundary. If the provider handles setup, an unverified link alone is only a bookmark.

### Provider evidence as of 17 December 2026

These are candidate routes. No end-to-end deployment is certified by this proposal.

- **Claude Code cloud** is the first candidate for the PR example. [GitHub triggers](https://code.claude.com/docs/en/routines#add-a-github-trigger)
  require the Claude GitHub App. Each event starts a fresh session. The documented CLI route attaches a trigger
  to an existing task via [RemoteTrigger](https://code.claude.com/docs/en/agent-sdk/typescript#remotetrigger).
  The web form supports starting with GitHub alone. Verify event-only creation from Orbit before offering it.
  Never create a temporary time trigger. Check [repository access](https://code.claude.com/docs/en/routines#repositories-and-branch-permissions),
  including the first repository's checkout, push rights, connected tools and repository-supplied configuration.
- **ChatGPT** lets eligible users describe [Slack, Gmail and GitHub events](https://learn.chatgpt.com/docs/automations#trigger-tasks-from-app-events)
  in a cloud conversation. [PR opening](https://help.openai.com/en/articles/11145903-connecting-github-to-chatgpt)
  is a supported event on eligible accounts. Verify opened-only filtering and one result per PR even when
  events are batched. The Codex CLI lacks that management interface. The [Workspace Agents API](https://learn.chatgpt.com/workspace-agents/trigger-runs)
  starts already published agents. That alone supplies neither provisioning nor a listener.
- **Custom events** need an existing cloud source. [ChatGPT MCP Events](https://developers.openai.com/plugins/build/mcp-events)
  can use an existing event-capable server that stores subscriptions and delivers callbacks. An endpoint that
  needs Orbit to forward events fails the closed-laptop requirement. [Claude Code MCP event subscriptions](https://code.claude.com/docs/en/mcp#subscribe-to-events-from-an-mcp-server)
  end with the local session. A local plugin or skill alone cannot keep an agent running.
- **Team use** needs separate proof of ownership. Evaluate [ChatGPT Team Tasks](https://learn.chatgpt.com/docs/enterprise/teams)
  for team service accounts and [Claude Tag routines](https://claude.com/docs/claude-tag/users/proactivity) for
  channel work. Show all readers of past results and who can change the work. Sharing a file gives colleagues a
  template they can bind individually. Only call an installation team-owned when the provider owns its membership,
  execution identity and lifecycle independently of the author.

## What changes in Orbit

Extend the [Agents tab](2026-12-04-agents-tab-design.md) with **Orbit Managed**. Only agents created or explicitly
linked here get management controls. Keep other discovered jobs read-only. Join a binding to a discovered row
by account, workspace, source and remote ID when all are known. Never merge by name. Show one row for a proven
match. Leave ambiguous matches separate.

```text
Orbit Managed                                          + New agent
Expired login links     Claude · Personal     Active r1 · Edited r2
On PR open · example/web                      Checked 14 min ago
Last run  #412 · Completed                    [Review changes] [Open run] [•••]
```

Open the row to see the responsibility, connections, host, event filters, approval rules, saved examples,
revision differences and recent provider runs. Distinguish configuration from execution. “Active” means the
host confirmed the matching subscription was enabled at the displayed time. “Last run” needs separate evidence.
Show “No run observed” until the provider reports one. Surface skipped runs, revoked access and limits that can
drop events. Show the affected interval and replay options if known. Otherwise say “Coverage unknown”.
Do not infer uninterrupted coverage from an enabled switch or a quiet history.

For **Finish in provider**, offer the reviewed instructions and a checklist of trigger, filters, resources,
permissions and destination. Open the provider's setup page. Back in Orbit, **Link existing** selects a remote
object under the same account. Compare its settings against the draft. Without sufficient read access, show
**Managed in provider · Unverified** with a link. Count this as a handoff, never as a native creation success.

Keep [standing readers](../../../src/main/standing/types.ts) read-only. In particular,
[Claude routine observations](../../../src/main/standing/claudeCloud.ts) come from earlier session results.
They can inform history but cannot verify current permissions or prove that a particular revision is deployed.
Add a separate main-process adapter for each host with capability discovery, plan, apply, inspect, pause,
resume and remove operations. Unsupported operations open the provider where possible. A check that requires
a model turn discloses usage before running. The renderer receives structured evidence and safe actions.
Main validates identity, revision, permissions and link destinations again before acting.

## Managing an installation

1. **Preview.** Run saved examples against the draft with side effects disabled and show expected versus actual
   results. Include a case that should produce no finding. Disclose which model sees the examples. This tests
   judgment only. To prove delivery, use a controlled real event after setup.
2. **Activate.** Review the exact instructions, trigger, resource, account, audience and costs. Approval binds
   to that plan. Enforce the approved limits from the first event. Create with those limits atomically or
   configure and inspect an inactive object before enabling it. Apply the same rule to updates. Reject a
   path that depends on removing excess access after activation. A quiet test run cannot prove write denial.
   Persist the pending operation before making the call. Use a provider idempotency key when
   supported. Verify the returned object and event subscription against the plan. A chat reply saying “done”
   is insufficient. On a timeout, look up the original operation before retrying. If ambiguous, block another
   create and offer inspection. Show any partially active resource and how to stop it.
3. **Edit.** Saving revision 2 leaves revision 1 running. Show both. Check for remote edits before applying
   changes. On conflict, compare the two versions and offer to adopt supported changes, explicitly replace the
   remote version, or leave it alone. Preserve unknown settings or stop. Rollback redeploys an earlier definition
   through the same review. It cannot undo external actions.
4. **Pause or remove.** Verify the remote outcome and report any in-flight work separately. A failed pause
   leaves a prominent “May still be running” message and a provider link. Deleting the local file, signing out,
   uninstalling Orbit or losing a Mac cannot stop a remote agent. Offer **Stop at provider** and **Forget on
   this Mac** separately, with an explicit warning for the latter. On a new Mac, import a definition and
   reconnect to an existing installation before offering a new deployment. Recover the remote baseline
   separately. The exported draft may be newer. Leave the running revision unknown until matched.
5. **Switch providers.** Compare the same revision on the new host. Show changed access, filters, delivery,
   model behavior, costs and memory. Test the examples before touching the old host. For a supported move,
   prepare the destination inactive, verify the source paused, then enable and verify the destination. Warn
   about missed events during the gap. If the switch fails, offer to resume the source only after ruling out
   an active destination. If either state is unknown, stop and show both provider links. Hosts without these
   controls support export and manual setup only.

Switching accounts hides the prior account's private results and disables its controls until reconnected.
A stale, missing or unreadable provider record never implies a successful pause or deletion. A disconnected
Mac can edit drafts and show dated observations. No background publish on reconnect.

## A harder case to design for

> Watch support messages. Investigate credible bug reports, check for an existing issue, and bring me a
> proposed ticket. If a second customer reports the same bug, update the original proposal.

This needs an actual message subscription, access to the issue tracker and code, private delivery and a
durable way to associate later reports with prior proposals. The definition can describe that relationship.
The provider must retain it or be able to reconstruct it from an approved shared source. A fresh session with
only the latest event cannot satisfy it. Flag that precise gap when comparing hosts. Do not move incident
history between providers implicitly.

A capable host should handle duplicate deliveries without duplicate tickets, ignore its own outputs and
reconsider a prior decision when new evidence appears. For external writes, require enforceable deduplication,
a permitted destination and a provider-side approval path where requested. Keep this example in draft until
those properties can be demonstrated. It exercises persistence beyond keeping a subscription alive.

## First proof and acceptance tests

Start with one personal GitHub PR reviewer in a disposable repository. Use the same definition on both hosts.
Record the result of each check separately for the account and client version tested. A manual success proves
hosting only. It does not qualify a host for one-click deployment.

| Exercise | Evidence required |
| --- | --- |
| Create from chat, save, quit, reopen, edit and export offline | Same instructions and tests plus the edit. Reimport as an unbound draft with no credentials, account IDs or live subscription |
| Compare a missing event, a broader trigger and a write-capable connection | Each mismatch is visible. No silent fallback or activation |
| Author in Codex, target Claude | Only reviewed material crosses providers. Check GitHub-only setup without any timer, personal identity, read restrictions and provider read-back |
| Shut down the Mac, then open a matching PR from elsewhere | Provider records a run and private result while offline. After restart Orbit can show verified evidence or explicitly defer to provider history |
| Push a commit, add a PR comment, change an unrelated issue and open a benign PR | Only opening starts a run. Review cites the correct commit. Benign PR produces no finding. Nothing posts publicly |
| Repeat on ChatGPT | Record setup steps, exact filters, delivery and batching differences. Mark operations that still require the provider |
| Interrupt creation, revoke access, switch accounts and edit remotely | No duplicate deployment, cross-account access, stale overwrite or false success |
| Pause, open another PR, resume, then remove | Verify subscription state at each step. Check provider history for unexpected runs and verify cleanup |
| Simulate a failed move | Orbit never enables both copies at once. Unknown state blocks retries |
| Request team ownership and remove the author in a test workspace | No implicit personal fallback. Connections survive and a successor can inspect and stop the work |

**Implementation decision after the proof:** which hosts can Orbit manage completely, which require a provider
handoff, and is that handoff useful enough to offer? If neither host clears the checks, keep the definition
portable and report the gaps. Adding Orbit infrastructure would be a separate product decision.

## First proof results · 17 December 2026 · TOOL-666

**Local authoring and transfer passed. Neither host qualified for deployment from Orbit.** The first version
saves personal PR reviewer drafts. A user can ask an Orbit session to save one, choose **Agents → Orbit Managed → New agent**,
or import JSON. Test examples sends the instructions and synthetic inputs to the displayed housekeeping model
only on request. The host comparison explains the manual checks and can copy instructions. It never creates
a subscription. The concrete repository is entered at handoff and omitted from the export. Review free text
for sensitive details before sharing. A shared file gives each person an independent draft.

| Check | Observed on the test accounts |
| --- | --- |
| Chat to local storage | A signed-in Codex session called the Orbit draft tool through the real relay. Claude evaluated the saved instructions against two fixed synthetic PR descriptions. It flagged the regression and cleared the benign change. |
| Model behavior | Codex and Claude each generated a draft and passed both examples for the reference definition. This establishes behavior on these inputs only. |
| Local lifecycle | Verified a restart and revision history in an isolated Mac app. Automated tests cover import, export, stale updates, missing access, unsupported events, broader permissions, inconsistent model output and local removal. |
| Codex 0.178.0-alpha.5 | No documented or advertised provisioning and read-back route for an event subscription through the tested client. A cloud chat is a separate manual setup path. |
| Claude Code 2.1.350 | The routine tool can attach a GitHub trigger to an existing routine. No verified CLI path for event-only creation, enforced read-only access before the first event and lifecycle management. No temporary timer was created. |
| Remote checks | Blocked at setup on both accounts. No live repository subscription, offline event delivery, PR-head checkout, negative event controls, private history, pause, transfer, removal or team succession was verified. No remote resources to clean up. |

Revisit activation when a provider can demonstrate the missing controls. Keep manual setup distinct from
a managed installation and leave the standing readers unchanged.
