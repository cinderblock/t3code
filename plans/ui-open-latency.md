# UI open latency (project scope menu, Ctrl+N, Ctrl+K)

## Goal

User report 2026-11-23: in the live desktop app, the sidebar project list next to search takes
~3 s to open, Ctrl+N ~2 s, Ctrl+K ~1.5 s. Find the cause by measurement and fix it.

## Environment

- Live app: desktop from main checkout, started 2026-11-20 3:36 PM PST. Over ~3 days the
  renderer (pid 44140) used ~3 h CPU, server (16472) ~5.2 h.
- Live data: 157 projects, 901 threads, 95k messages, statev2.sqlite 8.9 GB.
- Measurement rig: isolated desktop instance (docs/operations/windows-isolated-desktop.md) from
  the main checkout's built dist, T3 home in the session scratchpad (`perf/t3home`) seeded by
  `migrate-dev-db --projects 1000 --threads-per-project 1000`, renderer CDP on a private port,
  hidden desktop. CPU profile via CDP `Profiler` around each open.

- Fix worktree: `C:\Users\camer\git\t3code-ui-latency` (branch `perf/ui-open-latency`). Rig
  scripts: scratchpad `perf/launch.ps1` (`-Repo` picks the checkout), `perf/cdp.mjs`
  (`measure <name> <action> <ready-expr>`, `TRACE=1` for a timeline trace), `perf/analyze.cjs`
  (source-mapped self/inclusive times).

## Progress

- [x] Seed isolated home
- [x] Launch isolated desktop with CDP
- [x] Profile Ctrl+K, Ctrl+N, project scope menu
- [x] Fix 1: palette builds settings search items only when searching
- [x] Fix 2: virtualize the sidebar project scope list (BranchPicker pattern), opening scrolled
      to the selected row, with our own Enter for a highlighted row scrolled out of the window
- [x] Measure again in the rig; functional checks (type+Enter, 40×ArrowDown keeps highlight
      visible, Enter after wheel-scrolling the highlight away, reopen on a far selection,
      settings search in Ctrl+K), screenshot
- [x] `vp run check:changed master` (format, lint, knip, typecheck, react compiler pass; the
      one test failure was pre-existing on master, fixed in `ca1b84a666`). Committed
      `bd2cf16cb8` on master (fast-forward), `vp run build:desktop` in the main checkout,
      `restart-t3-when-idle.ps1` started 2026-11-23 4:50 PM PST (pid 57272).
- [ ] Remove the fix worktree `C:\Users\camer\git\t3code-ui-latency` once the user confirms
      (kept for re-profiling; mind pnpm junctions when deleting)
- [ ] User confirms the live app feels fast; if Ctrl+K/Ctrl+N still feel >0.5 s, profile the
      live renderer (it is 3–4× slower than the rig on those)

## Results (rig, input → painted, no profiler, 5 runs)

- Project menu: 1,290–2,170 ms → 400–450 ms (selection mid-list; ~240 ms when the list opens at
  the top — `initialScrollIndex` costs a second measure pass).
- Ctrl+K: 360–595 ms → 200–330 ms.
- Ctrl+N: 340–590 ms → 215–315 ms.

## Not done (possible follow-ups)

- Per-element style cost is high app-wide: main CSS has 5,723 rules, 106 `@property`, 399
  custom properties on `:root` that every element inherits. With all sheets disabled a full
  recalc of 2k elements drops 119 ms → 9 ms. A CSS diet would speed every open/close, but it is
  broad work; not started.
- Palette thread items format a relative-time label for every thread on open (~50 ms for 901).

## Findings

Baseline in the rig (production build, real data, 1100×780 window), click/key to options painted:

- Project scope menu: 1.4–2.1 s. 147 rows mount ~3,600 elements (2,052 → 5,695 in the DOM).
  ~1 s is forced style recalc inside floating-ui positioning (`getClippingRect`/`autoUpdate`
  reading computed styles): 4 `UpdateLayoutTree` passes of 6k–10.5k elements, 240–295 ms each.
  Per-element style cost is high (~30–40 µs; a root-var full recalc of 2k elements = 85 ms) and is
  spread over ~760 selectors, no single hog: deleting `::highlight`, scrollbar, `*`-descendant,
  `::before/::after` and `:has` rules only brought it to ~65 ms. So the lever is element count.
  Rest: ~1 s React render/commit across 147 Base UI rows (pin/hide/settings buttons, favicons,
  `shortcutLabelForCommand` per row).
- Ctrl+K: ~0.85 s. `OpenCommandPaletteDialog` render 420 ms, of which ~270 ms is
  `settingsSearchItems` (CommandPalette.tsx ~1934): every setting's title, section and search
  terms go through GT ICU `formatMessage` on every render. `filterCommandPaletteGroups` ignores
  them when the query is empty, so the open pays for nothing.
- Ctrl+N: with >1 project it opens the palette's "New thread in" view, so same ~300 ms settings
  cost, plus ~190 ms first layout (LegendList measuring; expected) and ~70 ms building thread
  items with relative-time labels for all 901 threads.
- The live app is slower than the rig (user: 3 s / 2 s / 1.5 s); the live renderer has 3 days of
  heap and more environments. Ratios should carry over.

## Things not to do

- Don't relaunch the live app with a debug port; don't touch `~/.t3/userdata`.
