# Session Shortcut for Orbit

Install Node 24, pnpm 9.15.4 and the `zip` command. From this directory, run `pnpm install --frozen-lockfile` and then `pnpm build`. The archives appear at `dist/1.0.0/orbit-plugin.zip` and `dist/1.1.0/orbit-plugin.zip`. Run `pnpm build 1.1.0` to build an individual version.

Use `orbit-plugin-v1.d.ts` with TypeScript. Orbit exposes `window.orbitPlugin.views.onOpen` when the guest view loads. It delivers the theme and entry kind. A Home action adds an opaque reference. Use the trusted Orbit control to return to the conversation.

## Home labels

The build also checks [a document label example](./reference-example.ts) against the v1 declarations. Session Shortcut requests no connector permissions, so the example stays out of its archives.

For an approved connector, use the family root from `projects.call('connect')` or a later snapshot. An action can label only its selected family. Check for `extensions` and the connection’s `home.sessionReferences` capability. Use plain `{ ref, text }` labels when the host supports labels alone. Calling `extensions.setLabels([])` clears the current contribution.

For a clickable label, use the key, HTTPS URL and optional status from a single approved read in this activation. Orbit displays the verified key and keeps the plain text as a fallback. Orbit verifies the destination again on click. Setting `collapseLeadingKey` to true lets Home hide a single matching prefix when the rest of the name is meaningful. Rename and search still use the full session name.

Labels expire after five minutes. They are scoped to the installation, account and session. Returning to Home uses the last verified labels without reading the connector.
