# Shelved threads

## Goal

Requested 2027-01-01: a new sidebar category "similar to settled", called **Shelved**. It works basically the same, but a shelved thread is one the user is probably coming back to, so it ranks higher in search, especially when looking for a job to continue or one worked on recently.

## Decisions (don't re-ask)

None of these were put to the user beforehand; the final report lists the ones that matter.

- **Shelving is settling with one marker.** `thread.settle` takes an optional `shelved`, and the thread gets `shelvedAt` beside its usual settled state. The marker counts only while the thread is settled (`isShelvedThread` in `packages/contracts/src/orchestrationV2.ts`), so `thread.unsettle`, a new message, and everything else that reopens a settled thread also takes it off the shelf.
- **Moving between Settled and Shelved is a new settlement.** It sorts first in its new section, and the settle script runs when the thread really settles.
- **Shelved is not done.** Settle scripts don't run, settlement-based worktree cleanup skips the thread and its subagents, and a block waiting `until: "settled"` keeps waiting. Terminals still close as they do on settle.
- **Shelved threads never age out of the list.** They are left out of the older-settled count and paging. That needs `shelvedAt` in the two thread list indexes: fork migration 14.
- **Search:** `SHELVED_BOOST` in `packages/shared/src/paletteSearch.ts` puts a shelved thread ahead of a pinned, active, or settled one that matches equally well and was used as recently. It never beats a clearly better match.
- **Older versions:** a server without the `threadShelving` capability ignores `shelved`, so clients offer Shelve only where it is advertised. Older clients list shelved threads under Settled.
- **Section order:** Working, Held, Scheduled, Blocked, Snoozed, Shelved, Settled. Shelved shows only when it holds something and starts expanded.
- **`thread.shelve` has no default key.** It toggles.
- **Dragging:** on the web, a drop on the Shelved section shelves. In the mobile arrange sheet, threads can be dragged out of Shelved but not into it.

## Steps

- [x] Contracts, server, search, CLI, and MCP
- [x] client-runtime, web and desktop, mobile, and mobile-nitro
- [x] User docs
- [x] Tests and full check pass
- [x] Translations
- [x] `thread-search` eval
- [x] Walk through the web UI
- [x] Merge into `master` and push (the idle restart watcher from the last merge picks it up)

## Findings

- The mobile native fingerprint does not change: mobile-nitro reuses the bundled `book` symbol, and apps/mobile uses an SF Symbol on iOS and a Tabler icon from JS on Android.
- No new GitHub requests.
- Fork migration 14 took 153 ms on a copy of an install with 4,460 threads.
- The new MCP tool text adds 128 bytes, so `agentContextBudget.json` went from 69476 to 69604. The `mcp-tool-use` eval covers that text but calls paid models, so it has not been run: it needs the user's yes.
- The mobile clients were type-checked and unit-tested, not run on a device.
- `SettingsScheduledTasksRouteScreen.test.tsx` fails with `__DEV__ is not defined`. It is a known failure on `master`, listed in `ISSUES.md`.

## Not doing

- Changing what treats any settled thread as parked: `BlockThreadDialog`, `desktopTabLifetime`, the Now summary, and opening a project from the command palette. A shelved thread is parked too.
- Shelving automatically. Only a person or an agent shelves a thread.
