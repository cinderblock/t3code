# Issues

Known problems found while working on something else. Each entry is a seed for a separate fix.

## WebSocket upgrade accepts cookie sessions from any Origin

**Fixed upstream** by #18509 (`48595c787c`), arrived in merge `fe5c72318c`: every cookie-authenticated
request, the upgrade included, must now be same-origin by `Sec-Fetch-Site`, match `Host` /
`X-Forwarded-Host`, or come from a trusted app origin. Kept below for the record.

`authenticateWebSocketUpgrade` (`apps/server/src/auth/EnvironmentAuth.ts`, used by
`apps/server/src/ws.ts` and `apps/server/src/device/DeviceHubProxy.ts`) authenticates a browser
cookie without checking the `Origin` header. CORS does not apply to WebSockets, and the session
cookie is `SameSite=Lax`, which still attaches it on _same-site_ requests. So once an environment
is served on a public domain (e.g. `t3.example.com` behind a tunnel), a page on any sibling
subdomain (`*.example.com`) that is compromised or hosts untrusted content can open the RPC socket
with the user's session and drive agents (`orchestration:operate`). Reproduce: from a page on
another subdomain of the same registrable domain, `new WebSocket("wss://t3.example.com/ws")` while
signed in.

Why it matters: the session grants shell-level control of the host. A fix probably checks
`Origin` for cookie-authenticated upgrades against the request's own origin, configured public
origins, and the desktop renderer origins. Careful: cloudflared rewrites `Host` to the local
service by default, so comparing `Origin` to `Host` alone would break proxied access.

## Web browser tests can't start on Windows when the hashed port is reserved

`apps/web/vite.config.ts` hashes the checkout path into a browser-test API port in 61000–64999
(`browserTestApiPort`), with `strictPort: false`. Windows (Hyper-V / WinNAT) reserves blocks of
ports; on this machine `netsh int ipv4 show excludedportrange protocol=tcp` lists 60690–62189. A
checkout that hashes into a reserved block fails before any test runs, and `strictPort: false`
doesn't help because the error is `EACCES`, not `EADDRINUSE`:

    Error: listen EACCES: permission denied ::1:62018

Seen 2026-10-23 in `C:\Users\camer\.t3\worktrees\t3code\mobile-attach-pr`, running
`vp test run --project browser <file>`. `--browser.api.port` on the command line doesn't
override it, because the port is set per project. About 30% of the hash range is reserved
here, so roughly a third of worktrees can't run browser tests on this machine. Upstream has the
same code.

## React Compiler skips GitGraphPanel and PublicAccessSettings

`vp test run src/reactCompilerCoverage.test.ts` (in `apps/web`) fails on two committed files, as of
2026-10-24 10:33 PM PDT (2026-10-25 05:33Z) on `master` at `4f581b52c7`:

- `apps/web/src/components/gitGraph/GitGraphPanel.tsx`: five components or hooks skipped (one near
  line 43's pill class list).
- `apps/web/src/components/settings/PublicAccessSettings.tsx`: one skip,
  `react-compiler(Todo): (BuildHIR::lowerStatement) Handle TryStatement with` a `finally`.

Neither file is touched by uncommitted work. CI would fail this test, and a skipped component loses
all memoization. The last commits to touch them are the upstream merge `0f33eeeaee` and `8212f66f55`.

## Fork code fails upstream's newer lint rules

The 2026-11-04 upstream merge fixed every violation in files it touched (the pre-commit hook lints
staged files), but 45 errors remain in 31 fork-only files: 30 `t3code(no-low-value-comments)`
(fork migrations, `quota/*`, `scripts/*`, `ExternalLinkPolicy.ts`, `webauthn.ts`, contracts
`queuedMessage`/`quota`), 6 `t3code(no-unreasoned-state-sync)` (`BlockThreadDialog`,
`PasskeyEnrollmentOffer`, `useUsageAutoRefresh`, `useEnvironmentsSettled`, `UsageStatusBar`),
7 `t3code(require-disposable-render)` in `AssistantSelectionToolbar.browser.test.tsx`, and 1
`t3code(namespace-node-imports)`. Reproduce: `vp lint` on any of them. Matters because CI lint is
red on fork code, and the next commit touching one of these files fails its pre-commit hook.

**in progress — merge-upstream-2026-11-20 thread.** The 2026-11-20 merge (`9c4fff180e`) brought
upstream's `t3code(no-untranslated-copy)` rule (#37893): about 305 untranslated fork UI strings in
web and mobile, on top of the counts above. The merge was committed with `--no-verify` (approved).
Fix: wrap fork copy in `<T>`/`gt()`/`m(msg())`, then `vp run i18n:generate` and translate.

## Four test suites fail on Windows regardless of the change under test

Seen 2026-10-26 on `feature/thread-priority` (base `fa45619aa5`); none of these touch the code
being changed there.

- `apps/server/src/environment/ServerEnvironment.test.ts` › "publishes proven install ownership
  only for manually updated servers": `expected undefined to deeply equal { kind: 'npm-global', … }`.
  The test creates a `fs.symlink` and fakes `HostProcess.Platform` as `"linux"` on a Windows host.
- `apps/server/src/mcp/OrchestratorMcpToolkit.integration.test.ts` › "reports running and queued
  child follow-ups from a Codex replay transcript": `ENOENT … open 'C:\C:\Users\…\codex_transcript.ndjson'`
  — the fixture path is built from a URL pathname, doubling the drive letter.
- `apps/mobile/src/features/threads/checkout-new-task-branch.test.ts` (2 tests):
  `expected 'feature\r\n' to be 'feature\n'` — git output compared without normalizing CRLF.
- `apps/desktop/src/settings/DesktopClientSettings.test.ts` › "saves through a symlinked client
  settings file without replacing the link": resolved temp paths differ (symlink/realpath on Windows).

Why it matters: every Windows run shows red in suites unrelated to the change, which hides real
regressions and costs each agent time re-proving they are pre-existing.

## 26 server tests in 8 files fail on Windows regardless of the change under test

Seen 2026-10-30 running `vp test run src/orchestration-v2 src/queue src/mcp src/scheduledTasks
src/guest src/ws.test.ts` in `apps/server`: 26 failed, 2240 passed. The same 26 fail with entry K's
refusal disabled. Files: `ClaudeAdapterV2.test.ts` (13, mostly "preserves ... with native PDFs,
images, and paths"), `ProviderTurnStartService.test.ts` (4), `OpenCode2AdapterV2.test.ts` (2),
`ClaudeReplayFixtures.integration.test.ts` (2, "must stream its output"),
`OrchestratorMcpToolkit.integration.test.ts` (2), `AntigravityAdapterV2.test.ts` (1),
`AcpRegistryReplayFixtures.integration.test.ts` (1), `ThreadMessageIntake.test.ts` (1, "claims
question uploads"). Not confirmed on a clean `master`, and not diagnosed. Matters for the same
reason as the entry above: a red run hides real regressions.

## More upstream tests fail on Windows (paths and line endings)

Seen 2026-11-04 after the upstream merge, in files the fork does not change: desktop
`DesktopClientSettings.test.ts` "saves through a symlinked client settings file" (expects
`dir/client-settings.json`, gets `dir\client-settings.json`); mobile
`checkout-new-task-branch.test.ts` (8, git output ends in CRLF, test expects LF); server
`ServerEnvironment.test.ts` "publishes proven install ownership" (mixed separators) and
`GuestShareService.test.ts` "serves an image on the host only when..." (`${dir}/x.png` paths).
Matters because red Windows runs hide real regressions.

Seen 2026-11-15 after the next upstream merge (`eb84ed2ec5`), new upstream tests: server
`externalLauncher.test.ts` "keeps the PowerShell reveal for a replacement file manager" and
"... when the registry lookup fails" (assume no `powershell.exe` on the host, so a second spawn
appears); `RepositoryIdentityResolver.test.ts` "nested workspace in \"repo \"" returns null
(Windows strips the trailing space from the folder name).

Seen 2026-11-20 after merge `9c4fff180e`: `ThreadLaunchService.test.ts` "launches from stable /
upstream/release with the fetched commit and remote PR base" (expects `.../worktree`, gets
`...\worktree`); `ProviderRegistry.test.ts` "persists Pi inventory removals across failed refreshes
and registry restarts" (custom model ordered first and a removed model retained). The Pi one is not
proven Windows-only; the fork doesn't touch that model-merge code.

Seen 2026-11-24 in `vp run check:changed`: `ClaudeAdapterV2.test.ts` "forks a session from its
original directory after the workspace root changes" (expects `C:\workspace`, gets `/workspace`).
Also `ProviderRegistry.test.ts` "persists removals across failed refreshes and registry restarts"
(Codex) fails when run alone with `-t`, but passes in a full-file run.

Seen 2026-12-07 on `feature/draft-thread-organize` (base `e9e8770d40`): `ThreadLaunchService.test.ts`
"a thread started through a link below full access gets no worktree from a project's layout
command" and "an agent's launch runs a project's approved layout command only when the thread that
asked is in Full access" (`expected 'failed' to equal 'starting'`; the layout command is a shell
script).

## `userInputAttachments.test.ts` fails three path tests on Windows

`question answer paths`: the "extracts notebook cells", "preserves corrupt documents" and "keeps
selected values intact" tests fail on Windows. They expect a raw path and the answer holds it with
doubled backslashes. Matters because a focused run of this file is red on the maintainer's machine.

## Stray typed text lands in a hidden preview tab's composer

Seen 2026-10-30 12:52 to 1:06 PM PDT (19:52 to 20:06Z), driving a hidden preview tab (`preview_open` with `open` unset,
reported `visible: false`) of a dev server through `preview_act`. Text nobody asked for appeared in the tab's focused
composer: "l", "do thi", ".", "com", " ", "get", " so ". It came both before and after text sent with `preview_act type`,
and once with no typing at all, just after a pointer click focused the editor. It looks like live keyboard typing reaching
that tab. Not diagnosed. If it is the user's typing in the app, those keys go missing for them and land in a composer they
can't see. Setting text from the page and blurring the editor stopped it. Also seen in the same session: `preview_act`
clicks timing out on some controls, and "No preview automation host" for about a minute afterwards.

Seen again 2026-11-05 2:35 AM PST (10:35Z): in a tab opened with `open: false` on a dev server,
`preview_snapshot` timed out every time (with and without an image), and a right-click via
`preview_act` timed out with no menu opening. `preview_evaluate` worked. A hidden tab apparently
neither paints nor takes input, which rules out hidden-tab visual checks entirely.

## mcp-tool-use eval's toolkit list is kept by hand

`t3SourceTools` in `evals/mcp-tool-use/run.ts` repeats `McpHttpServer.layerTools` by hand. A new toolkit
that is missed there is silently absent from the model's tool list, and `--dry-run` and `--context`
still look fine. `SendLaterToolkit` was missed this way until `7c2d4c8d7e`, so its eval cases could not
have passed. Why it matters: a guard fails for a reason unrelated to the text, and a control passes
without testing anything, at the cost of a paid run. Nothing checks that a tool named in a case's
`expect` exists.

## `vp run check:changed` crashes on this fork with ENAMETOOLONG

`scripts/check-changed.ts:277` throws `spawn ENAMETOOLONG` on Windows. The script diffs against
`main`, this fork is far enough ahead that the file list overflows the command line. The pre-push
check cannot run at all here, so its format, lint, knip and test steps have to be run by hand.

## `vp run typecheck` fails on a stale TypeScript shim

`vp run --filter ./packages/contracts typecheck` fails with `Cannot find module
node_modules\.pnpm	ypescript@7.0.2
ode_modules	ypescriptin	sc`. Only `typescript@6.0.3` and
`@tsc-rs/typescript@0.8.0` are installed, so a package `.bin` shim outlived a lockfile change.
Running `node_modules/.pnpm/@tsc-rs+typescript@0.8.0/node_modules/@tsc-rs/typescript/bin/tsc
--noEmit` from the package directory works. Typecheck is silently unavailable until this is fixed.

## Settings browser tests flake when run as a folder

`vp test run apps/web/src/components/settings` failed `SecretInput.browser.test.tsx` and
`TelemetryExportSettings.browser.test.tsx` with a different count on each run (`expected
'reeppllaacceemmeenntt' to be 'replacement'`, `Test timed out in 15000ms`). Both files pass alone,
twice in a row. Doubled keystrokes suggest something timing-dependent under load, which can fail
CI or hide a real regression.

## Source-launched desktop reports Electron's version as the app version

`scripts/start-t3.ps1` starts the app through `apps/desktop/scripts/start-electron.mjs`, which passes
`dist-electron/main.cjs` to Electron. Started that way, `app.getVersion()` returns Electron's version:
running the built app with `--version` printed `44.4.5`, not `0.1.0`.

Why it matters: `apps/desktop/src/main.ts:118` uses that value as the SSH runner version, so adding an
SSH environment fails with `curl: (22) The requested URL returned error: 404` while fetching
`v44.4.5/SHA256SUMS`. Other `appVersion` consumers, such as the update channel and default settings,
see the wrong value too. Correcting it to `0.1.0` alone would install upstream's server on the remote,
not this fork's.

## Server typecheck fails on `new Date()` in `UsageLimitRecoveryWorker.test.ts`

`vp run typecheck` on `master` at `635ec77c40` (2026-11-06 ~2:20 AM PST (10:20Z)) fails in
`apps/server` with `effect(globalDate)` (TS377068, "This code constructs new Date()") at
`src/orchestration-v2/UsageLimitRecoveryWorker.test.ts:133:16`, on
`checkedAt: new Date(failedAtMs + minutesAfterFailure * 60_000).toISOString()`.
It arrived with `e09c852ed9` (resume usage-limited threads early), probably that thread's work
in progress. It doesn't block the desktop build, but every typecheck reports it until it's fixed.

## Two device-manager tests in the MCP tool-use eval fail on `master`

`vp test run evals/mcp-tool-use/run.test.ts` fails 2 of 472 on `master` (`053c81fdfd`, Windows):

- "fleet case worlds survive decoding and reach the product-backed runner":
  `expected '' to include 'SESSION_NOT_FOUND'` (`run.test.ts:3824`)
- "R12 OWN-01 protects occupied panel sessions from selected and wildcard shutdowns":
  `the given combination of arguments (undefined and string) is invalid` (`run.test.ts:3965`)

Found while adding the label cases; they fail the same without them. CI runs these grader tests,
so it either fails there too or this is Windows-only.

## `AgentContextBudget.test.ts` fails on `master`: MCP tool list over budget

`apps/server/src/provider/AgentContextBudget.test.ts` ("agent context matches the committed
budget") fails on `master` at `a02385b17a` (2026-11-10 ~4:15 PM PST (00:15Z)):
`mcpToolListJsonBytes` measures 50315 against 49917 in `agentContextBudget.json`. Some recent MCP
tool description or schema change (likely the labels work) grew the list without updating the
budget. Per the test message, run the evals that cover the changed text before either trimming it
or raising the budget.

The 2026-11-20 merge (`9c4fff180e`) set the budget to the measured 59517 so the test passes; the
evals were not rerun.

It drifted again to 66364 on `master` at `6eb256f3d3`. The cross-host block merge (2026-12-14) added
about 210 bytes (`blockerEnvironmentId`, `afterEnvironmentId`) and set the budget to the measured
66573; the evals were not rerun.

## macOS: quitting with every window closed skips the active-threads warning

Not planned on this fork (we don't ship macOS); noted for anyone who picks it up.

On macOS, closing the last window leaves T3 running in the Dock with its backend up, so threads
keep working (including ones started from mobile or another client). Cmd-Q from the Dock or menu
bar then quits without the "threads are still working" warning added in `f905056df2`, because the
active-work list comes from the main window's renderer and is dropped when that window closes
(`apps/desktop/src/ipc/methods/quitGuard.ts` → `DesktopQuitGuard.forgetSender`).

Suggested fix: when no window is open, show a dedicated small pop-up window for the warning
instead of reopening the main window, so the app doesn't reload every thread just to ask. The
main process needs the active list without a renderer for that, e.g. by calling the server's
`orchestration.listActiveWork` itself. Design notes: `plans/quit-warning-active-threads.md`.

## GitVcsDriver checkpoint tests fail on Windows

`apps/server/src/vcs/GitVcsDriver.test.ts`: the three "checkpoint bulk staging cleans
operation-owned packs after interrupt/timeout/success and can retry" tests fail with
`PlatformError: NotFound: FileSystem.readDirectory (...\.git\objects\tmp_objdir-t3-checkpoint-*\pack)`,
and "restores empty checkpoints without changing paths outside the workspace" fails too. Seen on
`master` (`6af92f3fdb`) and after the 2026-11-17 upstream merge, so not a merge regression.

Why it matters: checkpoint cleanup may misbehave on Windows, and the failures hide new ones.

## `vp run i18n:check` fails on Windows before checking anything

`scripts/i18n-check.ts` prints `apps/web: gt generate failed` and `apps/mobile: gt generate failed`,
each followed by `undefinedundefined`, then exits non-zero. Reproduce on Windows: `vp run i18n:check`
from the repo root, even on a clean tree. `vp run i18n:generate` inside `apps/web` works.

Why it matters: the catalog-drift gate can't be run locally on Windows, so drift is only caught in CI.

## Agent shells inherit a PATH too long for cmd, so the pre-commit hook can't find `vp`

**Fixed 2026-12-04.** The entries were in the user PATH in the registry after all (80 of them).
takkel's dotnet tests gave dotnet a fresh `DOTNET_CLI_HOME` each run, and dotnet's first run adds
`<home>\.dotnet\tools` to the user PATH. takkel `53484d0` sets `DOTNET_ADD_GLOBAL_TOOLS_TO_PATH=0`,
and the 82 temp entries were removed from `HKCU\Environment\Path`. The running app keeps its old
PATH until it restarts.

On 2026-12-04, agent shells under the running desktop app had an 8,341-character PATH holding ~70
`%TEMP%\takkel-dotnet-home-*\.dotnet\tools` entries. Neither the user nor the machine PATH in the
registry has them, so they come from the app's own environment. `git commit` then fails in the
pre-commit hook with `'vp' is not recognized as an internal or external command` (cmd drops the
over-long PATH). Reproduce: from an agent shell, `pwsh -c '$env:PATH.Length'` and
`git commit` on a staged file. Filtering those entries out of PATH lets the commit through.

Why it matters: every agent committing in this repo hits a hook failure that looks like a missing
install, and the PATH keeps growing with each takkel run.

## A dev server on a copy of live state resumes the live app's pending turns

Seen 2026-12-05 testing the usage breakdown: `vp run dev --home-dir <dir> --no-seed` with a full
read-only copy of `~/.t3/userdata/statev2.sqlite` (8.9 GB, too big for the auto seed) started real
Claude turns on its own within two minutes of boot. The log shows
`orchestration-v2.claude-query-stream-failed` for four pending runs on MCP-launched threads
(`thread:mcp:launch:…`, `thread:mcp:70ef212b-…`) and `claude-wake-turn-detected` on the live
thread doing the test. All four failed with "Claude Code process exited with code 1", so nothing
ran this time, and the dev server then exited with code 1 with no further error.

Reproduce: copy `statev2.sqlite` while the live app has queued or running turns, start a dev
server on the copy, and watch its log.

Why it matters: AGENTS.md says to copy the live DB in for test data. A copy that resumes those
runs would spend real tokens and repeat real side effects (emails, pushes, deploys) from a dev
server, alongside the live app doing the same work.

## noook's desktop app stopped syncing BlackHole on 2026-12-04

The renderer's IndexedDB shell cache for BlackHole (`t3code:connection-runtime` → `shell`) was
last written from a snapshot taken 2026-12-04 10:14 AM PST (18:14Z), with origin `serverVersion`
0.1.13 and `databaseMigration` 119. It still held that copy on 2026-12-08 through reloads and
full restarts, so the desktop hasn't loaded BlackHole's shell since. BlackHole answers
`/.well-known/t3/environment` at `http://10.255.7.187:3773/` from noook (0.1.14, migration 130),
and the noook server's own peer link to BlackHole works. The sidebar used to show the stale copy
as live; it now marks the host offline (`plans/sidebar-offline-hosts.md`).

Reproduce: open the desktop app on noook and look at BlackHole in Settings → Connections.

Why it matters: BlackHole's threads can't be seen or driven from noook's desktop app.

## A message sent while a remote environment reconnects is dropped

On Quasar's fork run, 2026-12-10 1:53:06 AM PST (09:53:06Z), noook's socket failed its health
check and the supervisor started reconnecting. A message sent to a noook thread in that moment
failed with "Noook is not connected." and was not kept or resent; the connection was back 36 s
later. Data: `P:\tmp\quasar-noook-routes\timeline.txt`.

Reproduce: with a remote environment connected, make its host stop answering for ~20 s (pause
its backend or the network path), send a message to one of its threads, then let it recover.

Why it matters: the user loses what they typed and has to notice it, so a short blip looks like
a broken connection (it sent Quasar back to upstream).

## `ws.test.ts` "access changes made while the snapshot loads reach the client after it" times out

Seen 2026-12-11 on `master` `0ccfbecf67` and on the upstream merge built from it: the test hangs
until vitest's 120 s timeout (`TestTimeoutError`), logging `InterruptError: All fibers interrupted
without error`. Reproduce: in `apps/server`,
`vp test run src/ws.test.ts -t "access changes made while the snapshot loads"`.

Why it matters: it costs two minutes of every `ws.test.ts` run and shows red on every run, which
hides real regressions in the socket layer.

## `check:changed` "unused patches" fails on an unmet docs peer dependency

Seen 2026-12-11 after the upstream merge: the step resolves fresh, without the lockfile, and
`vp install --lockfile-only --ignore-scripts` stops with `ERR_PNPM_PEER_DEP_ISSUES`:
`apps/docs ✕ unmet peer @astrojs/markdown-satteri — Installed: 0.4.10, Wanted: ^0.5.0`. No
patch is reported unused. `apps/docs/package.json` and `pnpm-workspace.yaml` match upstream.
Reproduce: `vp run check:changed` with any `package.json` change in the diff.

Why it matters: the step shows FAIL on every manifest change, so a real unused patch would
look like the same old noise.

## Local images don't load on a remote client: `html_render` frames and Markdown `![](C:/…)`

**Fixed 2026-12-12** (the `html_render` half). The remote client reached noook through the
Cloudflare tunnel, whose zone-wide response-header rule sets `X-Frame-Options: SAMEORIGIN`, so the
desktop renderer (`t3code://app`) was refused the cross-origin asset frame and showed a blank page.
Inline asset responses now carry `frame-ancestors * t3code://app t3code-dev://app`, which browsers
honor over `X-Frame-Options` (`*` alone does not match the desktop's custom scheme). The Markdown half
has a different cause and its own entry below. Kept below for the record.

Seen 2026-12-12 1:01 AM PST (09:01Z) on a noook thread viewed from a remote fork client. An
`html_render` of a page whose `<img src>` were absolute local paths (inlined by `html_preview`,
~600 KB total, height 959) showed as a blank white frame remotely, while the same message on noook's
own client rendered fine. Earlier in the same thread, Markdown image embeds with absolute local paths
(`![x](T:/Clients/…/foo.jpg)`, paths containing spaces) also didn't load on the remote client.
Attachment id of the render: `c4cfa7b2-61cf-4f5c-b062-8349bba9e616-0a61cb52-1119-47e7-b679-dfc35034d6df-html`.
Screenshots: `C:\Users\camer\.t3\userdata\attachments\c4cfa7b2-61cf-4f5c-b062-8349bba9e616-48bfa5e0-c245-482e-a907-c3f5b212baba.png`
(remote, blank) and `…-ae186578-1ba0-4f84-871a-8861baed288d.png` (noook, working).

Reproduce: from a thread on noook, `html_render` a page with a few local JPG/PNG `<img>` paths, and
send a Markdown reply embedding a local image path; open the thread from a remote client.

Why it matters: visuals the agent shows (charts, photos, renders) are invisible to the user whenever
they're not at the host machine, with no error, so the agent believes it showed them.

## Markdown images whose drive path contains a space render as literal text

Seen 2026-12-12 1:00 AM PST (09:00Z): an agent reply embedded photos as
`![label](T:/…/Some Folder/docs/x.jpg)`, a bare destination with a space in it. The chat shows the
whole `![label](…)` source as plain text on every client, the host's own included; with the path in
angle brackets (`![label](<T:/…/Some Folder/docs/x.jpg>)`) the image renders. Agents are told to embed
images "using Markdown image syntax with absolute file paths", and Windows paths often hold spaces.

Reproduce: send an assistant message containing `![x](C:/Users/me/My Pictures/x.png)` for a real
file; it renders as text. Run the chat remark pipeline (`CHAT_MARKDOWN_REMARK_PLUGINS`) over it to
see a single text node.

Why it matters: the agent believes it showed the pictures, and the user sees raw Markdown instead.

## Compaction before a message on a stale session doesn't happen in `QueuedMessageFirstSend.test.ts`

On `master` at `3d746431bc3`, both "a message firing on a stale session" tests fail every run: the
expected `/compact` is missing and only the message itself is sent. Reproduce from `apps/server` with
`vp test run src/queue/QueuedMessageFirstSend.test.ts`. If it isn't only the test, a message sent to a
stale session replays the whole old context uncached, which costs usage.

## Over-pace messages sent from a phone don't put the thread in Held

Found 2026-12-28 by reading the code; no thread was in this state at the time. A message sent over the
usage pace cap by an unmodified upstream client is held as a queued run (`queueHoldReason:
"usage_pace"`), not as a send-later message. Thread shells leave held runs out (`presentedShellRunId`
in `ProjectionStore.ts`), so clients can't tell, and the thread sits in Active looking idle.

Reproduce: with an account over its pace cap, send to an idle thread from the official mobile app, then
look at that thread in the desktop sidebar.

Why it matters: the Held section is meant to show everything waiting on usage, and these are missing.

## Server, desktop, and mobile tests that fail on the fork but pass upstream

Seen 2026-12-21 on Linux (sentinel), on `master` `0fe052f778b` and on the upstream merge after it;
plain upstream `11a46f02b56` passes them all. Reproduce with `vp test run <file>` in the package.

- `apps/server`: `cloud/relayTracing.test.ts` ("reports the server's relay tracing policy"),
  `feedback/FeedbackReport.test.ts` ("keeps every listed t3 command", on `t3 activity`),
  `mcp/toolkits/sendLater/sendLater.test.ts` (two window-reset tests hang until the 120 s timeout),
  `project/ManagedProjectFolders.test.ts` ("waits out timed-out Git checks", and since 2027-01-01
  "keeps the same Scratch project and thread folders after the data folder moves"),
  `project/ProjectService.deletion.test.ts` (10 cleanup rows, expects 8).
- `apps/desktop`: `ipc/methods/window.test.ts` (two `installRelayTelemetryEnabled` tests),
  `preview/Manager.test.ts` ("preserves postBody").
- `apps/mobile`: `SettingsScheduledTasksRouteScreen.test.tsx` (`__DEV__ is not defined`).

Why it matters: they hide real merge damage, and the send-later pair may be a real bug in messages
queued for a usage window's reset.
