# Orbit Managed schedules in conversations

In a started Orbit conversation, **+ → Schedule an agent** adds a draft request to the reply without sending it. A saved plan appears above the composer in its source thread and in threads in the configured project. The compact row shows the agent, status, cadence and next run, with actions to edit or run now. Schedule settings show the project, model, instructions, revision and latest run. Users can enable or pause a schedule, open its session, or choose to start a new one.

Native configuration opens a separate review showing the exact instructions, revision, canonical project path, model, permissions and schedule. Approval rechecks the reviewed folder identity against the selected path. While settings are open, a reordered agent list keeps the same agent selected, and removing that agent closes the editor.

Orbit's local session MCP exposes `list_managed_agents`, `read_managed_agent`, `verify_managed_agent` and `request_managed_agent_action`. MCP can see plans bound to the caller's exact project directory and unconfigured plans drafted in that session. A request proposes configuration, approval, enabling, pausing or a run. The request shows the precise operation, revision and settings in the originating thread. An Orbit click applies it once. Orbit keeps one pending request per conversation. After 30 minutes without an answer, the request disappears from the composer. Restarting Orbit also clears it. A chat request can propose the caller's current project only. The native folder picker is available for other projects.

## Acceptance criteria

- A plan saved in chat is discoverable in its composer, with the controls and status listed above.
- Tools report saved state and recorded handoff and session status. A proposed action leaves the binding and run state intact until the user accepts it. A dismissed, replayed or stale request cannot act.
- Native acceptance rechecks project identity, draft revision and binding version, and uses existing model, permission and run guards. Cross-project requests and arbitrary folder arguments are rejected.
- Existing schedules without a cadence stay daily. Weekday schedules use Monday to Friday in the Mac's timezone and preserve same-day catch-up and one claim per local date.
