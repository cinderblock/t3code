# Peer links over plain http on private networks

## Goal

Let a server-to-server peer link (Linked environments beta) use plain `http://` to
addresses the user trusts, so the dev machine can link to the second desktop at `http://192.0.2.20:3773`.
Before this change `peerOrigin()` in `apps/server/src/peer/PeerLinks.ts` accepted `http:`
only for loopback and Tailscale hosts, and refused with "…is plain http, which would send
the link's credentials unencrypted…". Root cause and options: `C:\Users\camer\git\Personal
Projects\ops\plans\t3-linked-env-<second desktop>.md` (option A2, extended with a trusted list).

## Environment / context

- Worktree: `C:\Users\camer\.t3\worktrees\t3code\peer-links-private-http`, branch
  `peer-links-private-http` (fork `cinderblock/t3code`). Main checkout:
  `C:\Users\camer\git\t3code` (branch `master`).
- Toolchain is the repo's own `vp` (vite-plus over pnpm), not bun: the repo's conventions
  win over the global bun default. Deps installed with `CI=true vp i`.
- Heavy checks (`vp run check:changed`, which typechecks every dependent of `contracts`)
  run on the build host through `rbuild`. Focused tests run locally.
- Files touched:
  - `packages/shared/src/hostClassification.ts` (+ test): `parseTrustedHostEntry`,
    `hostMatchesTrustedEntry`, `trustedHostEntryCoversPublicAddresses`.
  - `packages/contracts/src/settings.ts`: two settings, patch keys, `validate-setting`
    error operation with a `detail` message.
  - `apps/server/src/serverSettings.ts` (+ test): rejects unparseable list entries on save.
  - `apps/server/src/peer/PeerLinks.ts` (+ test, testkit): plain-http policy.
  - `apps/web/src/components/settings/LabsSettingsPanel.tsx`, `settingsSearch.ts`.
  - `docs/internals/remote.md`: peer-links bullet.

## Decisions already made (don't re-ask)

- Two server settings, both off/empty by default:
  - `linkedEnvironmentsPrivateNetworkHttp`: "Allow plain-http links on all private
    networks". Covers `isPrivateNetworkHost`.
  - `linkedEnvironmentsTrustedHttpHosts`: "Trusted plain-http addresses". IPv4/IPv6 CIDRs,
    single IPs, or exact hostnames (case-insensitive, trailing dot ignored). Applies even
    with the toggle off, so Cameron can trust only `10.20.0.0/16`.
- The list matches the literal URL host only. No DNS resolution: hostname entries match
  that name, CIDRs match IP-literal hosts only. The help text says so.
- Any valid entry is allowed, public ones included (user's explicit choice). The UI warns
  when an entry covers public address space. Invalid entries are rejected on save, both
  inline in the UI and by the server.
- Public http is refused unless listed. Loopback and tailnet stay allowed as before.
- Existing protections stay: `redirect: "manual"`, and tokens only go to stored origins
  that prove the right environmentId.
- Reverse state: `resolve` re-checks stored addresses against the current settings, so
  turning the settings off stops the token going over plain http on existing links.
- Mobile: per-machine rows in Settings → Labs (added after the first install, at Cameron's ask).
- Short IPv4 entries (`10.20.0`) are valid and mean what a URL reads them as: one address
  (`10.20.0.0`), not a range. The UI says what each one is read as.

## Plan / steps

1. [x] Shared matcher with unit tests.
2. [x] Contracts: two settings + patch keys; `validate-setting` error operation.
3. [x] Server: validate the list on save (real + test settings service); `peerOrigin`
       takes a plain-http policy; link, describe and resolve read it.
4. [x] PeerLinks tests per the scope list.
5. [x] Web: two rows in Settings → Labs, search entries, inline validation + public warning.
6. [x] Docs: `docs/internals/remote.md`. No user guide covers linked environments.
7. [x] Checks on the build host: full `vp run typecheck` (40/40), server peer + settings tests
       (138), shared tests (13). Format and lint clean on the changed files.
8. [x] Commit; report for review. Approved by Cameron 2026-11-06.
9. [x] Install: merged to `master` (`635ec77c40`), idle restart watcher started (pid 35380).
10. [x] Confirmed: the watcher saw idle at 2:59 AM PST (10:59Z), rebuilt from `master` @
        `ea5011ec9c` (includes the merge), and the backend answered at 3:02 AM PST (11:02Z),
        run `C:\temp\t3runs\20261106-025927`. The watcher then exited.
11. [x] End to end: Cameron added `10.20.0.0/16` to the dev machine's trusted list and linked the second desktop
        at `http://192.0.2.20:3773` (2026-11-06 ~1:33 PM PST (21:33Z)), approval-required
        access. `t3_environment_links` reports it reachable, link expires 2026-12-06.
12. [x] Accept short and legacy IPv4 entries (`10.20.0`, `10.20`, `0x0a.20.0.0`) the way a
        URL reads them (`new URL` canonicalises, so entry and link host agree). Web and mobile
        show "`10.20.0` is read as 10.20.0.0." under the list. Asked by Cameron.
13. [x] Mobile: Settings → Labs gets a "Plain-http links from <machine>" section per machine
        with the switch and the trusted list (shared `reviewTrustedHostEntries` checks it, same
        as web). Asked by Cameron 2026-11-06.
14. [x] Checks on the build host: typecheck 39/40 (only the logged `UsageLimitRecoveryWorker.test.ts`
        `new Date()`), server peer + settings tests 81, shared 14. Approved by Cameron.
15. [x] Merged to `master` (`147137b7be`). Second idle watcher: pid **42840**, started
        2026-11-06 4:17:19 PM PST (2026-11-07 00:17:19Z) through WMI; none was running before.
16. [x] Confirmed: idle at 4:22 PM PST, launcher at 4:24 PM, backend answered 4:26 PM PST
        (2026-11-07 00:26Z), built from `master` @ `4826fef2f7`, run
        `C:\temp\t3runs\20261106-162404`. The watcher then exited.

## Install plan (after Cameron's approval, not before)

1. Land the branch on `master` in `C:\Users\camer\git\t3code` the usual way for this repo
   (fast-forward or merge, per its plans). Don't push to origin unless Cameron says so.
2. Check `Win32_Process` that no `restart-t3-when-idle.ps1` watcher is already running.
3. Start `scripts/restart-t3-when-idle.ps1` through WMI, as its header describes. It builds
   from that checkout, so the fix must be on `master` first.
4. Record the watcher's pid and start time here (local first, UTC alongside).
5. Don't change T3 settings on the dev machine or the second desktop. Cameron turns the new settings on himself.

Watcher record: pid **35380**, started 2026-11-06 2:16:30 AM PST (10:16:30Z) through WMI
(`Win32_Process.Create`, hidden pwsh). `Win32_Process` showed no other watcher just before.
Its log (`C:\temp\t3runs\restart-when-idle.log`) shows it watching for idle (quiet 120s,
poll 20s, no time limit).

Landing: the other thread committed its `settings.ts` / `settingsSearch.ts` work at
2:12 AM PST (10:12Z) (`e09c852ed9`, `b060c0b620`), so `master` had moved. Merged as
`635ec77c40` ("Merge peer-links-private-http: …", the repo's usual `--no-ff` style), no
conflicts. Backup ref `backup/master-before-peer-links` (local only) points at `b060c0b620`.
Checks on the merged tree (the build host): peer + settings tests 138/138, shared 13/13,
typecheck 39/40. The one failure is the other thread's `new Date()` in
`UsageLimitRecoveryWorker.test.ts`, logged in `ISSUES.md` (`c70c884620`).

## Findings / gotchas

- `vp run check:changed` here diffs against upstream, so on this fork it "runs everything"
  (the fork's `pnpm-lock.yaml` and `plans/` differ) and reports dozens of fork-wide lint
  errors in files this change never touched. Run format/lint on the changed files and
  `vp run typecheck` on the build host instead.
- The repo's Effect diagnostics reject a function returning `Effect.fail`/`Effect.succeed`
  branches (`effectFnOpportunity`: use `Effect.fn`) and any global `fetch` call, even in
  test kits (`globalFetch`: wrap `FetchHttpClient.Fetch`).

- **Test runs reached the real second desktop (2026-11-06 ~1:28–1:33 AM PST (09:28–09:33Z)).**
  The first version of the test router used `HttpClient.mapRequest`, which runs _before_
  `HttpApiClient` prepends its base URL, so it saw relative paths, matched nothing, and
  let requests through to the real network. The test's LAN address was the second desktop's own
  `192.0.2.20:3773`, and this machine can reach it. In about five test runs, each
  run's first LAN link did `GET /.well-known/t3/environment`, `POST /oauth/mcp/register`
  (client name "T3 Code · Laptop"), and `POST /oauth/mcp/decision` with a test pairing code,
  which the second desktop refused ("That pairing code is unknown, expired, or already used."). No
  session or token was issued. The second desktop may now hold a few unused OAuth client registrations
  named "T3 Code · Laptop". Fixed: the router now swaps `FetchHttpClient.Fetch` per request
  and rejects any non-`127.0.0.1` origin, so tests cannot leave loopback.
- The test peer derives its OAuth `resource` from the request's Host header. Node's fetch
  will not set Host, so the router sends `x-t3-test-routed-host` and the test peer
  (`servePeer`) restores Host from it.
- `isPrivateNetworkHost` also counts single-label names (`devbox`), `.local`, `home.arpa`,
  `.ts.net`, and 100.64.0.0/10 (CGNAT) as private. The toggle inherits that.
- A hostname entry like `10.100` would never match: the URL parser rewrites
  `http://10.100/` to `10.0.0.100`. Entries whose last label is numeric are rejected.
- `contracts` cannot import `shared` (shared depends on contracts), so entry validation
  runs in the server's settings service, not in the patch schema.
- `deepMerge` replaces arrays (Effect's `Predicate.isObject([])` is false), so saving the
  list replaces it whole.

## Progress log

- [x] Plan written; scope updated to A2 + trusted list (2026-11-06).
- [x] Shared matcher tests pass (13); PeerLinks and peer suite pass (72); settings
      validation test passes.
- [x] Checks on the build host pass (see step 7).
- [x] Committed on `peer-links-private-http`.
- [ ] Live UI pass of the two Labs rows in a real client (not done; see open questions).

## Open questions for the user

1. ~~Mobile UI~~: answered, Cameron asked for it (step 13).
2. A live pass of the new Labs rows in a dev client (`test-t3-app` for web, `test-t3-mobile`
   for mobile) hasn't been done. Recommendation: yes, it's cheap and catches layout issues.
3. ~~Second desktop cleanup~~: answered, nothing to clean. The second desktop's Authorized clients list
   (screenshot, 2026-11-06) shows only T3 Code Desktop, the dev machine, and the "T3 Code · <dev machine>"
   link bot. The test registrations never got a session, so they are not listed.

## Things not to do

- Don't push, open PRs, build/install a release, or touch T3 settings on the dev machine or the second desktop.
- Don't resolve DNS to decide trust.
- Don't use a test HTTP client that can reach the real network. Use real LAN addresses in
  tests only behind `layerHttpClientRoutedTo`, which refuses non-loopback origins.
