# Orbit Mobile pilot

The iPhone target and two Mac windows live entirely under tests. The desktop app never loads the pilot. The windows use a temporary Orbit database and simulated provider. Use only test text. Closing either local window or revoking on the Mac ends the trial. On iPhone, forgetting the Mac deletes the local credential. Use **Revoke access** on the Mac to end access at the host.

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

- Normal tests check expiry, revocation, candidate binding, retries, session scope and stale approvals. The opt-in transport suite uses a temporary loopback relay and runs automatic and forced relay routes. The native windows additionally exercise QR decoding, code entry, the new gateway and reconnect. Verification mode automates consent only in a local rehearsal.
- The live test pre-enrolls the local Swift driver and authorizes one fixed follow-up in a temporary Claude session. The only permitted approval is Bash running `touch orbit-mobile.txt`. The test verifies the file appears after approval and checks revocation. Neither UI connects to a live provider.
- The phone polls while active and shows up to four recent turns. Receipts and grants live in memory. This pilot has one session, one device, one command and no push delivery. Before wider use, test camera, Keychain, locked Mac, cellular and handoff, relay failure, background resume and revocation on hardware. Add durable operation reconciliation and local authentication before enabling live actions on phones.
