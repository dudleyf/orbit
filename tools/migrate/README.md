# Move Linear links on an offline copy

Run this tool from a separately reviewed checkout on macOS with Node 24. Keep it out of the host and plugin packages. It never signs into Linear, infers links, or enables the plugin.

1. Quit both Orbit builds and any process using either database. Take a consistent, checkpointed backup of the whole old profile. Preserve that backup separately and record the hash of its `orbit.db`. Never delete SQLite sidecars to force a check to pass.
2. Make an independent staged copy. Use a separate profile for the new host, disable discovery and leave inference off. On this copy only, let the compatible host upgrade the schema and install the approved Linear for Orbit release through Settings. Confirm the publisher, version and grants. Disable it before opening Projects, then quit. Do not run both browsers against one profile. The converter requires the approved installation's working archive and its original digest.
3. Use absolute, physical directory paths for `BACKUP` and `STAGED`. Each contains `orbit.db`. Keep the stage owner-only (mode 0700). In the stage alone create `.orbit-migration.json` with the independently reviewed GitHub identities and any known accessible legacy projects, scoped by workspace and user. Example IDs below are synthetic.

```json
{
  "source": { "repositoryId": "11", "ownerId": "22", "pluginId": "linear-for-orbit" },
  "accessibleProjects": {
    "linear.aaaaaaaa-bbbb-cccc-dddd-000000000001.aaaaaaaa-bbbb-cccc-dddd-000000000002": [
      "aaaaaaaa-bbbb-cccc-dddd-000000000004"
    ]
  }
}
```

Only an absent stack can inherit a legacy selection, and only from the supplied accessible set for that account. If access cannot be verified, omit the account to start without an inherited pin. An explicit empty stack stays empty. The guest recomputes automatic sections from current activity. A saved anchor keeps the hashed session reference, issue, project and scroll position. The guest tries these in order and clamps scrolling to its visible range. The default folder stays in the host’s `linear.folder` setting.

```sh
node --experimental-transform-types --import ./scripts/ts-resolve.mjs tools/migrate/cli.ts --dry-run "$BACKUP" "$STAGED"
node --experimental-transform-types --import ./scripts/ts-resolve.mjs tools/migrate/cli.ts --apply "$BACKUP" "$STAGED"
node --experimental-transform-types --import ./scripts/ts-resolve.mjs tools/migrate/cli.ts --dry-run "$BACKUP" "$STAGED"
```

Review each account's counts and destination fingerprint before applying. Keep reports private. The dry run must show zero conflicts and zero inserts. Apply builds a fresh plan, then checks it again inside an exclusive transaction. It writes one record per account plus one reference per immutable launch receipt. Original run IDs, requests, aliases and native ticket tables stay in place. The final dry run must show matching fingerprints and counts, only exact matches, the original backup hash, and zero writes. An empty backup has no accounts.

## Verification and recovery

With the old browser closed, use the staged copy alone. Verify each account separately. Enable the plugin, check ordered pins, filters, collapsed sections, links, unlinks, return navigation and the default launch folder. Compare native conversations, drafts and tickets. Disable before switching accounts for the next check. Keep the backup until all accounts are verified.

On an interrupted apply, close all clients and verify the backup hash. If SQLite reports a pending journal, keep the failed stage for diagnosis and prepare a fresh stage from the backup. Otherwise use another dry run to distinguish a complete commit from a rollback. A newer edit, removed account, erased installation or mismatched destination stops conversion. Preserve later sessions and reconcile them separately. Never overwrite a newer profile with the older backup or clear an erasure marker to force a retry. For rollback, close the new browser and return to the untouched old profile with its original build.
