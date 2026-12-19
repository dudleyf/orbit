# Approving the Projects connector

In **Settings → Plugins**, review a GitHub release before enabling its Linear connector. The review shows the publisher, repository, and access the plugin requests. Orbit supports a local approval on your Mac and an independent review signed with a pinned key.

## Trust on this Mac

Choose **Trust and install** in the release review. For an installed plugin that needs approval, open **Trust on this Mac** and confirm **Trust on this Mac** in the review. The decision binds the GitHub owner ID, repository ID, plugin ID, exact permissions and bundled Orbit connector policy to this Orbit profile. Orbit seals it using macOS Keychain. A copy of the profile requires its own approval.

An update from the same source with the same permissions and connector policy keeps the decision. Review each new archive and choose **Confirm update**. Rollback and disable preserve the decision. **Revoke trust** stops connector access immediately, including in open views and pending drafts. Saved conversations and links remain available when approved access returns.

If Settings shows **Unlock Keychain and try again.**, unlock your macOS Keychain and select **Try again** to restore the saved decision. If Keychain interrupted the first approval, review and confirm it again after unlocking. If the connector policy, permissions, or profile changed, review the installed plugin again. A new source requires reviewing its GitHub release.

## Independent review

A reviewer independent of the publisher signs the host's fixed Linear read policy. The operator pins the reviewer's public key outside the plugin, in the selected Orbit profile.

Use a clean checkout of the exact host revision being packaged. With Node 24, export the payload to a new file.

```sh
node --experimental-transform-types --import ./scripts/ts-resolve.mjs \
  scripts/connector-profile.ts > profile.json
```

Review the permission, provider, connector and each source in the SHA-256 manifest. Check that the file paths and digests correspond to the release source. Inspect the host activation code, the verifier and the build that embeds the reviewed source. The manifest covers the read adapter and its policy dependencies. It does not attest the complete executable or grant a plugin access to a session.

Confirm these behaviors before signing.

- The seven operations are workspace identity, self identity, project list and detail, issue list and detail, and recent comments. Check the exact field sets, limits and argument predicates in `src/main/plugins/linearProfile.ts`. The only free-text project query must come from verified issue detail.
- Only projected fields can reach the guest. Check nested members, blockers, attachments, comments and milestones. A provider cursor stays in Orbit and a guest token is usable once for the same request.
- The account and Codex link remain bound to one activation. Revocation or an identity change drops pending results. Codex uses an ephemeral thread without model turns or access to the user's other MCP servers.
- The release verifies local trust before activation and again around privileged calls. The plugin has no path to write the trust files.

Run the focused tests from that checkout.

```sh
node --run test -- tests/main/plugins/profileTrust.test.ts tests/main/plugins/profiles.test.ts tests/main/plugins/codex.test.ts
```

Sign the **exact UTF-8 bytes of profile.json**, including the final LF, with Ed25519. Use the reviewer's own signing system. Deliver the raw 64-byte detached signature as `profile.sig`. Keep the private key with the reviewer. The corresponding public key must be canonical SPKI PEM with LF line endings and a final LF.

## Install or revoke signed approval

Authenticate the reviewer's public key over a channel independent of the plugin publisher. In the selected Orbit data directory, create `connector-trust` with mode 0700. Install the authenticated public key as `connector-trust/reviewer.pem` and the matching signature as `connector-trust/profile.sig`, each with mode 0600 and owned by the account running Orbit. Use regular files with no links. Orbit reconstructs the payload from its bundled host source. It never reads an external profile.json.

In Settings, review the release and choose **Install with signed approval**. For an installed plugin that needs approval, open **Trust on this Mac** and choose **Use signed approval** in the review.

Use **Revoke trust** to stop a plugin's access from Settings. Remove the signature to revoke the signed policy approval, or remove the pinned key to withdraw trust in the reviewer. Missing, replaced, malformed or mismatched material blocks access on the next verification. A change to any covered source, including formatting, requires a fresh review and signature.

## Disposable test profiles

An acceptance runner can import `writeTestProfileTrust` from `scripts/testProfileTrust.ts` and call it with `join(data, 'connector-trust')` before launching the test build. Use the same checkout that produced the build. The parent must be an existing, user-owned temporary data directory. The helper creates a fresh directory, refuses to overwrite an existing pin, and keeps its generated private key in memory only. These fixtures prove the verification path. They provide no independent approval for a release.

With Node 24, point the fixture runner at the directory containing `v1.0.0/orbit-plugin.zip` and `v1.1.0/orbit-plugin.zip`. Build the app from the same checkout and use that executable for both runs.

```sh
export ORBIT_PLUGIN_ACCEPTANCE_ARCHIVE_DIR=/path/to/fixture/releases
binary="$PWD/dist/mac-arm64/Orbit.app/Contents/MacOS/Orbit"
node --experimental-transform-types --import ./scripts/ts-resolve.mjs \
  scripts/projects-acceptance.ts --binary "$binary" --fixtures --local-trust
node --experimental-transform-types --import ./scripts/ts-resolve.mjs \
  scripts/projects-acceptance.ts --binary "$binary" --fixtures
```

Both runs use disposable Orbit profiles and synthetic providers. The first initializes the real macOS Keychain under the dedicated **Orbit Plugin Acceptance** app name. Chromium starts in the disposable profile. Orbit and its providers start after the bootstrap switches to the disposable home. The runner then creates the local approval through Settings. The second uses the test signature and explicit signed consent in Settings. The runner records separate counts for connector approvals and update confirmations and reports the executable SHA-256 before and after each run.
