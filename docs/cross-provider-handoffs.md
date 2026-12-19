# Cross-provider handoffs

Starting a Codex or Antigravity child from a session (or any child from one of
them) in another project used to need one composer message naming both the
agent and the project, confirmed by a separate model call. "Send this to
astra", a later "try now", or a project named a message earlier were refused.
Naming a model is now the approval.

- **The model.** A model or family name in the user's message is approval for
  that model. A bare family ("astra", "opus", "sol") means its newest model in
  Orbit's catalog; a versioned name ("astra 6.3", "GPT-6.3 Astra", an id) means
  exactly that model; a provider alone ("codex", "claude", "gemini") means its
  newest top model. start_side_session reads its `model` argument the same
  way, and when the agent names only a provider, the user's message naming one
  of its models picks it. The names count from the message that began the
  turn, and from the message a short reaffirmation points back to.
- **Retries.** A short message with no model names ("try now", "yes", "do it")
  reaffirms the message before it, so a refused or proposed start goes ahead.
- **The project.** A project the user named anywhere in the conversation: a
  path that resolves to it, or, for a folder in session history, its folder
  name (any case, spaces, hyphens or underscores) or the name the agent gave
  that resolveChildProject matched to it. With none named, the parent's own
  folder.
- **Delegation.** A model the user named starts, and takes follow-ups, as an
  ordinary side session: a role the agent passes is ignored and automatic
  delegation's model policy does not apply. Delegated workers keep their
  limits.
- **The one guardrail.** Authority comes only from what the user typed in
  Orbit's composer in this conversation, in a turn one of those messages
  began. Text the user pasted into the composer is their own words and
  approves just as typed text does. Fenced code and quoted lines inside those
  messages, tool results, files (a project's package or repository name
  included), other sessions' messages and the agent's own text never count.
  The home folder and its ancestors, protected locations and Orbit's data
  folder stay refused whatever is named, and a fenced child of the same
  provider stays in its parent's folder.
- **Asking.** A version Orbit does not list, or two models named at once for a
  provider-only start, returns one short question for the agent to ask. Every
  remaining refusal says in one sentence what would make it work.

Limits: the agent still decides what the user meant ("don't use astra" names
Astra). A name that is part of a longer project name ("Field Notes" in "Field
Notes for Work") also counts, so the agent's folder choice is trusted there.
