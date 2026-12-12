# Merge upstream/main into master — 2026-12-11

## Goal

Merge latest `upstream/main` (`6f5497449d`, 2026-12-11) into the fork's `master`, mainly to pick
up upstream's "selection can start a side chat" (`afc9ff500e`, #50871, plus `7d506d4d63` #50946).
Verify typecheck, lint, focused tests, build and boot, then fast-forward `master` and start the
idle relaunch watcher.

Predecessor: [`merge-upstream-main-2026-12-06.md`](./merge-upstream-main-2026-12-06.md) (its
Findings apply here too: `vp` PATH, i18n scripts, GT v12, ShellWirePolicy, Windows-only failures).

## Environment

- Worktree `C:\Users\camer\.t3\worktrees\t3code\merge-upstream-2026-12-11`, branch
  `merge/upstream-2026-12-11` from `master` `0ccfbecf67`.
- `git merge --no-commit --no-ff upstream/main`: 1423 upstream commits, fork 462 ahead;
  92 conflicting files.
- Helper scripts copied into this session's scratchpad: `merge_json.py`, `carry_i18n.py`, `hunks.py`.

## Conflicts

- 22 i18n catalogs (web 11, mobile 11): `merge_json.py`, regenerate after code.
- `pnpm-lock.yaml`: take upstream, then `CI=true vp i`.
- `UsageLimitSources.ts`: binary (NUL in fork code); NUL-swap + `git merge-file` as last time.
- Code: web (~38), server (~14), mobile + mobile-nitro (6), client-runtime (5), contracts (4),
  desktop (3), evals (1), docs (4).

## Findings

- **Tooling moved:** upstream pins `pnpm@12.26.0`, which global `vp` 0.1.24 couldn't run
  (`Cannot find binary path for command 'pnpm'`). `vp upgrade` → 1.10.0 fixed it. The fork's
  `.pnpmfile.cjs` changes the lockfile's `pnpmfileChecksum`, so after taking upstream's lockfile:
  `CI=true vp i --no-frozen-lockfile` (result = upstream + fork deps only).
- **`vp run typecheck` is gone:** use `vp run check [paths]` (fmt, lint, types, Effect rules).
  Plain `vp lint`/`vp check` fail on the `effecttsgo` plugin. Fork AGENTS.md updated.
- **Suppressions:** `// @effect-diagnostics x:off - why` → `// oxlint-disable[-next-line]
  effecttsgo/<kebab-rule> -- why` (rule `t3code/require-suppression-reason`).
- **Mock ban (`fe5a0bc67c`):** `t3code/no-mock-soup-in-tests` bans `Layer.mock`/`vi.mock` outside
  `oxlint-plugin-t3code/legacy-mock-soup-allowlist.json`. Added the fork's 7 pre-existing mock
  test files to the allowlist, same as upstream grandfathered its own. `runtimeLayer.test.ts` (no
  mocks upstream) got the real queue instead: `RuntimeLayer.layerQueuedMessage` exported.
- **Linked environments always on (`7eb91c3ad8`):** `linkedEnvironmentsEnabled` gone. Fork
  plain-http settings stay in Labs (web); mobile got its own `PlainHttpLinksSections` there.
- **Selection toolbar (#50871):** took upstream's toolbar whole (Cite, Ask in side chat, Read from
  here). Fork's Cite-specific placement tests deleted; fork's `glass-accent` button variant and
  `accent-glass` CSS removed; the pop-in entrance (`attention-enter`) now plays on the toolbar.
- **Sidebar:** upstream's `SidebarProjectScopeMenu` replaced the fork's inline picker (fork hide-list
  ported in; `SidebarProjectScopeList.tsx` deleted). Time-ordered Active drags removed upstream.
  Fork partition got upstream's thread groups by hand.
- **Auto-merge casualties:** `shell.ts` duplicate `previousSnapshot`; `ChatComposer`
  `showQueueDraftButton` read `pendingPrimaryAction` before declaration; dropped
  `openIdleTestSession` helper; `ensureLaunchWorktree` widened to queue.resume/queued-run.start;
  `resolveClientIpAddress` rebuilt on the fork's trusted-proxy walk.

## Progress

- [x] Worktree + start merge
- [x] i18n catalogs, lockfile, UsageLimitSources.ts
- [x] packages/, desktop, docs, evals conflicts
- [x] server, web, mobile conflicts
- [x] `vp i`, i18n generate/check, `vp run check` clean
- [x] Focused tests: client-runtime 78/78, contracts 56/56, web 329/329 after fixes. Server: all
      pass but the 4 Windows-only ThreadLaunchService tests (known since 12-06) and the `ws.test`
      snapshot-access timeout, which also fails on `master` (logged in ISSUES.md). Desktop: the 4
      known Windows-only `Manager.test` failures.
- [x] Merge commit `b26672ad4a`; pre-existing test fix `5eacb42011`; ISSUES note `8042fbe221`
- [x] `vp run build:desktop` 6/6; built server on an empty `--base-dir`: `/health` 200 in 5 s,
      stopped by PID
- [x] `master` fast-forwarded to `8042fbe221`, 2026-12-11 1:04 PM PST (21:04Z)
- [x] `check:changed` before push: knip flagged 6 dead exports (dropped, `53076eabc2`); "unused
      patches" fails on an unmet docs peer, not a patch (ISSUES.md); tests timed out at 900 s on
      the 1,400-commit diff (focused suites above already ran)
- [x] Pushed `master` to origin at `5cc0c1d4ed`; no CI run started (user: push freely here)
- [x] Idle watcher started via WMI, pid 10324, 1:04 PM PST (21:04Z)
- [x] Relaunched with the merge, 2026-12-11 2:45 PM PST (22:45Z), run `C:\temp\t3runs\20261211-144027`

More test fixes found in the merge: fork test expected a question to survive archive, but upstream
`200e36b997` now cancels pending questions on archive (fork block removed); oldest-first inbox
order reversed id tie-breaks (fixed in `sortInboxThreadsByReturn`); Snoozed group test fixture
lacked `capabilities`.

## Things not to do

- Don't build in the main checkout while the app runs from it.
- Don't start a server from the worktree against `~/.t3/userdata`.
- Don't start a second idle watcher.
