# Orbit Mobile preview

## Connect to Orbit Home

Build the iPhone project below and sign it with your development team. In a source checkout run `pnpm build:mobile` before launching Orbit. Choose **Settings → Mobile → Pair iPhone** on the Mac, or **Orbit Mobile → Pair iPhone with Orbit Home** in the menu bar. Read the access summary, then show the code. Scan it with Orbit Mobile, enter the phone’s six digits on your Mac and unlock on the phone. Keep both codes private.

Home shows active and recent single-folder Auto sessions started in Orbit with Claude, Codex and Gemini. It includes future sessions too. Tap a card to read recent messages and reply while idle. Side sessions appear in an expandable list on their parent’s card when both are on the current page. The collapsed list shows working sessions, sessions that need you, drafts and replies that need a delivery check. Tap a side session to open its own conversation. When the parent is unavailable or on a different page, side sessions stay visible as compact rows. Siblings on the same page share a list when Orbit can identify their parent. Named group membership is shown separately. To start a session, tap the bar at the bottom of the board. The project, model, effort and Auto permissions appear above it. Swipe sideways on the options row to see the full labels when space is tight. You can choose Scratch or an eligible recent project. Orbit uses your Mac’s default model when available. Tap the up arrow to start, or close the options with the down chevron when the draft is empty. Agents can act automatically under Auto permissions. Only supported one-time Claude Bash requests can be answered from the phone. Review other requests on the Mac.

Tap the magnifying glass to search the current Home page by title, project, group or status. Matching side sessions appear with the list open. Searching for an eligible parent’s title also finds its side sessions on the current page. Tap **Close search** to clear it and return to the board. Tap a section heading to collapse it. Pull down to refresh. From a conversation, tap **Latest** to catch up after scrolling back. Board drafts stay in the bar across refreshes and when you return from a conversation. The **More options** menu on Home has the Mac connection, **Discard draft** and **Forget Mac**.

In a reply or new session, tap **+** to choose Photos (including screenshots), Files or Paste. The iOS paste control accepts images and file URLs. Use the remove button on a preview to take it out of the draft. You can send attachments on their own. A message can carry up to 10 attachments and 10 MB total, with up to 5 MB per inline image. Both the iPhone app and Mac gateway need the attachment-capable build.

If a start is unconfirmed, tap **Check delivery**. Orbit opens the new conversation when the Mac confirms it. **Retry same request** appears when the Mac has no receipt and the original options are still valid. If the Mac cannot determine the outcome, check Home on the Mac before choosing **I checked the Mac. Edit draft**. Pending request IDs and drafts on the phone last while the app remains open. The Mac keeps receipts across restarts. The phone authenticates after backgrounding and before a decision.

A saved test pairing offers **Scan QR code** on launch. Scan a live code from Orbit and confirm on the Mac to replace the test connection. Canceling the scan or entering an invalid code keeps the test pairing. If the first read is interrupted after approval, **Finish pairing** retries the saved candidate after unlocking. The **Test session** menu lets you reconnect to a running trial or forget it.

Existing single-session pairings stay limited to that Claude session. To switch access, choose **Revoke access** in **Settings → Mobile**, **Forget Mac** on the phone, then pair again. You can still select just one eligible Claude session instead of Home.

The Mac saves the device grant encrypted with Electron safeStorage. The phone holds its credential in the device Keychain. Orbit starts the helper again when it reopens. If disconnected, choose Reconnect on the phone. In **Settings → Mobile** use **Revoke access** to stop both reads and writes, including after restart. **Forget Mac** deletes only the local phone credential.

Keep Orbit open and the Mac awake. [Tailcat](https://github.com/tailscale/tailcat) picks a public relay for discovery and fallback over the internet, including cellular. These relays are rate limited and best effort. Session traffic is end-to-end encrypted. Expect the relay to see endpoint addresses and timing. No public port or account is needed. There is no push delivery. The synthetic test relay described below is never used for real sessions.

## Simulated trial

The two standalone Mac windows and the version 1 test QR use a separate pilot. The windows use a temporary Orbit database and simulated provider. Use only test text. Closing either local window or revoking on the Mac ends the trial. On iPhone, forgetting the Mac deletes the local credential. Use **Revoke access** on the Mac to end access at the host.

## Build and run

On Apple Silicon use the full Xcode installation with its iPhone SDK, Node 24, installed repo dependencies and Go 1.27. The script builds [Tailcat v0.8.0](https://github.com/tailscale/tailcat/tree/v0.8.0) and copies an independent iPhone project under the private build directory. Rebuilding overwrites that copy.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export MOBILE_BUILD="$(mktemp -d)"
bash tests/main/mobile/build.sh "$MOBILE_BUILD"
node tests/main/mobile/bundle.mjs
node "$MOBILE_BUILD/demo.mjs" --device
```

On one Mac, Core Image decodes the generated QR. A private pipe carries those bytes to the phone window. Enter the six digits from that window on the Mac. Send a plain message and choose Allow once or Deny. No real commands run. The original one-window demonstration remains available by omitting `--device`.

## Physical iPhone trial

Open `$MOBILE_BUILD/iPhone/OrbitMobile.xcodeproj`, select your development team and an available bundle ID, and run on an iOS 17+ iPhone with camera scanning support. The build script checks the unsigned app. Installing it requires Apple development signing. Pairing requires no user account.

For an isolated, trusted Wi-Fi test, set `ORBIT_PILOT_RELAY` to the Mac’s private IPv4 address for this invocation only. This explicitly starts a temporary DERP test fixture on that interface. Its test TLS certificate is unverified and the STUN helper binds wildcard UDP. Keep it off shared or public networks. Tailcat still encrypts the session. For cellular use the DNS name of an operator-controlled DERP node with a valid TLS certificate on TCP 443 and separate relay access controls. No public node, relay entitlement or deployment is supplied. The hostname mode disables STUN. Verify the actual route separately.

```sh
ORBIT_PILOT_RELAY="<private IPv4 or controlled DERP hostname>" node "$MOBILE_BUILD/demo.mjs" --device
```

Open Orbit Mobile, grant camera and local network access when requested, and scan only the QR shown by your own Mac. Never share, log or save the QR. It contains an ephemeral Tailcat pre-shared secret. A single candidate has two minutes and three code attempts. The Mac binds consent to the authenticated WireGuard key. A separate gateway only admits this key. Its address is delivered over the pairing tunnel. The iPhone keeps the address and identity in a device-only Keychain item available while unlocked. Closing the pilot destroys the host keys. Forget the previous Mac before a fresh trial.

## Checks

```sh
node --run test -- --config tests/main/mobile/config.ts
node "$MOBILE_BUILD/demo.mjs" --verify
node "$MOBILE_BUILD/demo.mjs" --device --verify
# Optional. Uses the installed Claude CLI and consumes two real turns.
ORBIT_MOBILE_LIVE=1 node --run test -- --config tests/main/mobile/config.ts
```

- Normal tests check expiry, revocation, candidate binding, retries, session scope and stale approvals. The native receipt checks cover side-session grouping, search and off-page fallback. They also verify that a board refresh preserves a draft and that a changed destination or attachment capability blocks the original request. The opt-in transport suite uses a temporary loopback relay and runs automatic and forced relay routes. The native windows additionally exercise QR decoding, code entry, the new gateway and reconnect. Verification mode automates consent only in a local rehearsal.
- The live test pre-enrolls the local Swift driver and authorizes one fixed follow-up in a temporary Claude session. The only permitted approval is Bash running `touch orbit-mobile.txt`. The test verifies the file appears after approval and checks revocation. The standalone test launchers never connect to a live provider.
- The simulated trial keeps its grants and receipts in memory. The real session tests also check restart, revocation in flight and the actual Claude writer. Test cellular handoff and device authentication on hardware.
