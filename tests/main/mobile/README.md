# Orbit Mobile connectivity experiment

A Swift client sends a message and answers a tool request in an isolated Orbit session. Nothing here is loaded by the desktop app. Run on Apple Silicon with Xcode, iOS SDK, Node 24, installed repo dependencies and Go 1.27. The native test is opt-in. The small host contract test runs with the normal suite.

From the repository root, use a fresh, private build directory. Keep it until you have finished testing.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export MOBILE_BUILD="$(mktemp -d)"
bash tests/main/mobile/build.sh "$MOBILE_BUILD"
node --run test -- --config tests/main/mobile/config.ts
node tests/main/mobile/bundle.mjs
node "$MOBILE_BUILD/demo.mjs" --verify
node "$MOBILE_BUILD/demo.mjs"
```

The verification run exercises an oversized paste and a lost receipt, and captures the synthetic window in a fresh temporary folder. In the interactive run, type a plain message in the Mac window, send, and allow or deny the simulated check. The response is scripted. Close the window to end the test. The iOS executable validates compilation and linking only. It has no device provisioning or camera enrollment and expects the same test pipes. Never point the harness at real data or an external relay.

## What the experiment covers

- The Go test gateway uses [Tailcat v0.8.0](https://github.com/tailscale/tailcat/tree/v0.8.0) with its ephemeral WireGuard keys and a local DERP/STUN test fixture. Swift uses the matching TailcatKit source and C archive. No third-party relay account, global device directory, SSH service or system VPN is configured. NAT port mapping is compiled out. Direct transport uses UDP sockets. A loopback relay does not imply that every socket is loopback-only.
- The launcher simulates scanning and Mac consent over separate local pipes. The temporary transport address is a secret. Only the launcher passes it to Swift. The test compares the WireGuard peer seen by the gateway with the Swift device's independently supplied public key. Until an invite is consumed and the owner confirms the candidate, no session content is served. A second device given the same transport address is refused application access.
- The Electron test uses a temporary SQLite database, Orbit’s board rows and event log, reply routing and RunSupervisor. The fake provider records calls and emits a single known approval. No actual model or shell runs. The UI reads fresh state after actions. This is a request-response test, with no continuous subscription.
- Each call uses a new TCP stream. The test drops a receipt after dispatch and repeats the same operation ID, checks one send, rejects conflicting input, reissues a decision under the same provider ID, rejects the obsolete tap and verifies revocation. Receipts and grants are intentionally in memory for one serialized run. The route reported by the Swift client is sampled after the interaction. The second pass forces DERP using the transport’s test flag.

## Before a device pilot

1. Build a signed iOS target and decide relay ownership. [Rex documents its Tailcat arrangement](https://www.superlogical.com/rex/docs/security/privacy). Check relay-use terms independently and pin compatible protocol versions. Test a private reachable relay, a physical phone on cellular, blocked UDP, handoff, background resume and sleep.
2. Replace test pipes with expiring QR bootstrap and explicit matching-code approval. A Tailcat address carries a secret. Use a disposable pairing endpoint and issue independent reconnect credentials after approval. Store keys in Keychain. Apply admission limits, per-device rights, host-side transport disconnect and durable revocation. Test losing one phone without disrupting another.
3. Start with a disposable project and an interactive reply, including an unsolicited response while the phone is open. Keep provider credentials on the Mac. Persist operation receipts through restart, recheck grants at final dispatch and validate provider-specific decision generations on both clients. Only enable fully represented, one-time actions. Require fresh state on reconnect. Treat uncertain delivery as unknown until reconciled.
