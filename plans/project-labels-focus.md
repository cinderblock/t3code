# Project labels, focus mode, and thread details priority and blocking

## Goal

Requested 2026-11-06. Four asks in one message:

1. **Labels on projects**, settable by the user and by agents (MCP), to categorize projects,
   such as `work` and `personal`.
2. **Focus mode**: show only threads from projects with one label (say `work`), so the user
   finishes that work first. When nothing in focus needs the user (every focus thread is
   working, parked or settled), other threads may bleed through. High-priority threads can
   punch through focus. Distracting threads stay hidden.
3. **Priority controls in the Thread details card.**
4. **Related threads in Thread details**: show what this thread waits on and what waits on it,
   with one button to add a block.

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\t3code\feature-labels-focus`, branch
  `feature/labels-focus`, from `master` at `521921b6c0`.
- Use this worktree's own `node_modules/.bin/vp`.
- Existing building blocks:
  - Thread priority (`plans/thread-priority.md`): -100..100, UI levels high 1, normal null,
    low -1. The Active section groups by priority while the Working shelf is on.
  - Blocked threads (`plans/thread-blocked-state.md`): `blockedOn` on the thread,
    `BlockThreadDialog.tsx` picker, `useThreadActions().blockThread / unblockThread`.
  - Upstream thread tags (`threadTags.ts`, #29053): per-thread tags, no UI and no MCP; only
    used to hide threads while recording. Not used by this work.
  - Sidebar host filter: the analogous sidebar filter, in `partitionSidebarThreads`.
- Projects are stored in `projection_projects` (`ProjectStore.ts`), updated through
  `project.update` → `ProjectCommands` → `project.meta-updated` application event.

## Decisions already made (don't re-ask)

1. **Labels live on projects**, server-side, so every client and agent sees them. A thread's
   labels are its project's labels. Per-thread labels (upstream tags) are a possible follow-up.
2. Label rules match thread tags: trimmed, one line, at most 64 characters, exact-match. A
   project holds at most 32. Order is the user's; duplicates drop.
3. `project.update` takes `labels` and replaces the whole set. Agents reach it through
   `t3_project_update`; `t3_project_list` and `t3_project_read` return labels.
4. A fork migration adds `labels_json` to `projection_projects` (fork migrations, not
   upstream numbering, so upstream merges don't collide).
5. **Focus is a client setting** (per device): `sidebarFocusLabel` (remembered label),
   `sidebarFocusEnabled`, `sidebarFocusPunchThrough` (default on),
   `sidebarFocusBleedThrough` (default on).
6. **Focus rules**, one pure function in client-runtime:
   - In-focus threads (project carries the label) always show.
   - Out-of-focus **high** priority threads show while punch-through is on.
   - Out-of-focus **low** priority threads never show while focusing: low priority is how
     the user marks a thread distracting.
   - Other out-of-focus threads show only while bleed-through is on **and** no in-focus thread
     waits in the Active section (in the inbox and not working).
   - The open thread's row always shows.
7. Priority ordering is unchanged: the Active section already sorts high first.
8. (2026-11-07) **No mobile work.** The user does not use the mobile app.
9. (2026-11-07) **Focus silences notifications** (sounds, toasts, desktop) from threads focus
   hides, and closes ones already showing when focus starts hiding them.
10. (2026-11-07) **Per-thread labels, now.** They are upstream's thread tags (`thread.tag.set`,
    one add or remove per command), so there is one label system per thread. A thread with any
    labels of its own uses those **instead of** its project's labels, so a `personal` thread in a
    `work` project leaves `work` focus. Agents add and remove them through `t3_thread_organize`.
11. (2026-12-26) **Labels can be hidden**, several at once (`sidebarHiddenLabels`, per device).
    Alt-click or Alt+Enter on a chip, or **Hide <label>** in the palette. A hidden label wins over
    focus, punch-through and bleed-through. Hiding the focused label ends focus, focusing on a
    hidden one shows it again, and **All** clears both. Notifications follow the same rule.
12. (2026-12-31) **Your turn chip, replacing the Done chip.** The user wanted "a quicker way to see just
    the threads that are waiting for my turn and that I haven't seen/read yet". The Done chip of
    2026-12-28 (`c78925b4b82`) added threads to the filtered list instead of narrowing it, and on the
    user's real list it added nothing visible: no unread threads under the hidden labels, and the
    newest matching settled thread was 168th. It is removed.
    - **Your turn** (`sidebarYourTurnOnly`, per device) lists only unread threads waiting on the
      user, by the rule the Now page and `thread.nextWaiting` use (`resolveThreadWaitTier`), minus
      threads still working. An unanswered question or approval stays listed after it is opened.
    - It ignores focus and hidden labels. Picking **All** or a label ends it; turning it off returns
      to the label filter as it was.
    - Notifications still follow the label filter only.
    - Also in the palette and as the unbound `sidebar.yourTurn` keybinding.

## Plan / steps

All steps done on `feature/labels-focus`:

1. [x] Contracts and server: `47fa3a8966`
2. [x] Client runtime focus rule: `20484b8300`
3. [x] Web labels editor (Settings → project, Thread details) and Organize section: `fd65ba6f30`
4. [x] Web focus bar, palette entries, `sidebar.focus` keybinding, settings rows, docs: `1c81635a83`

### Follow-ups (branch `feature/focus-followups`, from `master` `9d96289b10`)

5. [x] Thread labels: `6901c92474`
6. [x] Notifications: `f3a0cd3a9d`
7. [x] Tests, typecheck, browser pass (2026-11-07 ~12:55 AM PST); merge and relaunch below

## Findings / gotchas

- The pre-commit hook runs knip over the whole working tree, so an untracked file that is not yet
  imported fails a commit of unrelated staged files.
- Naming the keybinding `sidebar.focus.toggle` made settings search for "toggle sidebar" find it
  before `sidebar.toggle` (labels sort alphabetically and tie). Renamed to `sidebar.focus`, label
  "Sidebar: Focus on Last Label".
- A focus label no project carries any more would hide everything and leave no button to undo it;
  `resolveThreadFocus` returns null then, so focus turns itself off.
- The dev seed was skipped (live DB over 500 MiB), so the browser pass used two projects and four
  Replay threads made with the CLI.
- Settings browser tests (`SecretSourceInput`, `TelemetryExportSettings`, `AddEnvironmentDialog`)
  fail when run as a folder; already in `ISSUES.md`, unrelated.

## Progress log

- [x] Contracts, server, migration, tests (store, commands, fork migrations, MCP server)
- [x] Client runtime rule and tests (13 cases)
- [x] Web labels editor, Organize section, focus bar, palette, keybinding, settings rows
- [x] Docs (`docs/user/thread-sidebar.md`)
- [x] Typecheck: contracts, client-runtime, server, web, mobile, desktop (re-run on the merged tree;
      only the known `UsageLimitRecoveryWorker.test.ts` `new Date()` error from `ISSUES.md` remains)
- [x] Browser pass (2026-11-06 ~2:25 PM PST): labels added from Thread details; focusing on `work`
      hid 2 threads and kept the open one; settling both work threads switched it to "clear" and
      the rest came back; Blocked on a thread… set a block, both threads show the link; a cycle
      shows "Failed to block thread".
- [x] Label evals (2026-11-09 ~10:11 AM PST): 3 cases in `evals/mcp-tool-use/cases/labels.ndjson`
      (`bc959fcd66`) passed 6 of 6 samples on claude-sonnet-5-5, $0.43. Key: the Claude API
      provider's `ANTHROPIC_API_KEY` in `~/.t3/userdata/secrets/provider-env-*.bin` (plain text),
      passed to the one command, never copied.
- [x] Browser pass (2026-11-09 ~11:30 AM PST): Settings → project Labels row adds and removes a
      label (`garden`), and the focus bar follows; palette "Focus on personal" and "Focus on work"
      switch focus, and "Stop focusing" is listed. Settings copy said "project label" and "other
      projects"; fixed in `a227c5f933`.
- [x] Merged into `master` as `88f5282771` (2026-11-07 ~12:10 AM PST). Upstream's 11-06 merge added three
      project fixtures without `labels`; fixed in the merge commit. The running idle-restart watcher
      (pid 14976, `C:	emp	3runs
  estart-when-idle.log`) rebuilds and relaunches from `master`.
- [x] Your turn chip (2026-12-31 ~1:50 PM PST). Checked against the live thread list first: 25 of 73
      inbox threads match, one of them under a hidden label. Headless browser pass: narrows the
      list with and without a hidden label, survives a reload, drops a finished thread once opened
      and left, keeps an open question, search still finds read threads, palette and **All** work.
- [x] Mobile: dropped by the user (2026-11-07)

## Open questions for the user

None.

- Focus "waiting" is now global (every listed thread, ignoring the sidebar's project and host
  filters), so the sidebar and notifications agree. Before, it was the sidebar's Active section.
- Browser pass for the follow-ups: a `work` thread label on a waiting thread in an unlabelled
  project ended bleed-through ("2 hidden"); a hidden `garden` Replay turn finished with no toast
  while a `work` one toasted "Thread completed" (in-app toasts are off by default in the dev
  profile; turned on for the test, then back off); a `personal` thread label on a `work-api`
  thread took it out of `work` focus.
- The "Enter does nothing in the labels field" quirk is the test tool, not the app: in a hidden
  Browser-panel tab, `preview_act press` delivers no keydown at all (Enter, Comma and Tab all left a
  capture-phase document listener empty), while `type` still inserts text. A dispatched Enter
  keydown adds the label.
- (2026-12-28) One checkout on an offline machine, or one whose server lacks `projectLabels`, no
  longer blocks the group. Before, it hid the Project **and** Thread label rows for every thread in
  the group (seen on a project checked out on two machines, one of them offline). Now the thread's
  own machine decides whether the rows show, an edit goes to every checkout that is connected and
  supports labels, and the editor names the ones left out whose labels differ
  (`resolveProjectLabels`). A left-out checkout keeps its old labels until they are set again.
- The dev server restarted about 40 times in its first five minutes on "Change detected" for files
  whose mtimes were a day old (watch noise on a fresh start), so wait for the log to go quiet
  before testing.

## Things not to do

- Don't touch the main checkout at `C:\Users\camer\git\t3code`; other threads work there.
- Don't run repo-wide checks (`vp check`, `vp run -r test`).
- Don't start a server against `~/.t3/userdata`.
