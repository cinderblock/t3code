# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running.

## Start a thread

- **Web and desktop**: **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.t3/scratch/<date>-<slug>-<id>`.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to promote the folder into a real project in place, then **Initialize Git** if needed.

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next** (web/desktop): Press the same shortcut in an existing idle thread to send and open the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them.

If a turn fails because its workspace folder is missing, T3 pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by T3 Code. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and attach them to its composer.
- **Pin and reorder**: Pin a thread from its menu or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). On mobile, use **Arrange threads** or **Move up / Move down** in the thread menu. Custom order syncs across devices (requires an up-to-date server).
- **Undo** (web/desktop): Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Threads → Text generation → Thread title instructions** (global or per-project).

### Filter the list

- **Projects** (web/desktop): The picker above the thread list scopes the sidebar to one project; `Shift`-click to add more. To hide a project and keep the rest, `Alt`-click it (`Option` on macOS), press `Alt+Enter` on it, click its eye button, or right-click one of its threads and choose **Hide**. Hidden projects stay in the picker, struck through, so you can bring them back the same way. **All projects** clears both. The scope is remembered across restarts.
- **Hosts**: With more than one environment connected, host buttons below the project picker show each host's matching thread count. Click a host to hide its threads, or `Alt`-click (or right-click → **Show only**) to see it alone; repeat to restore. **All** shows every host. Host filters are per browser or device; the mobile app has its own environment filter.
- If a filter hides everything, the list says how many threads it hides and offers to show them all.

### Focus on one label

Label projects (**Settings → project → Labels**) or threads (the **Organize** section of thread details); a thread's own labels replace its project's. Agents can label them too. Once anything has a label, label buttons appear above the thread list: click one to show only its threads, and **All** to stop. You can also search the command palette for **Focus on** a label, or bind **Sidebar: Focus on Last Label** in [Keybindings](./keybindings.md).

- **High** priority threads without the label still show (**Settings → General → Focus: high priority shows through**).
- **Low** priority threads stay hidden while you focus.
- When nothing in the focused label needs you, other threads show too and the row reads **clear** (**Settings → General → Focus: show other threads when clear**).

The open thread always stays in the list. Threads focus hides make no sound, toast, or notification. Focus is remembered per browser or device.

### Working section (beta)

Enabled by default (**Settings → General → Working section**, per device, including iOS and Android). Unpinned threads that are actively running—or waiting on subagents, watched PRs, Claude monitors and `sleep` timers, or background commands the agent says it waits on—collapse into a **Working** section below Active. A dev server an agent leaves running doesn't count. Threads return to Active when they finish, fail, or need input; Working lists the thread you last sent work to first.

While enabled, Active is sorted by priority, then by when each thread last came back to you, so manual reordering is paused. By default the thread that has waited longest tops each priority group, and a thread waking from a snooze joins the bottom of its group. Change **Inbox order** per group in **Settings → General**. Your saved order returns when you turn the Working section off.

### Scheduled section and send-later messages

An idle thread with a message queued to send later moves into a collapsed **Scheduled** section below Working, even after a failed or usage-limited run. It leaves when the message sends, or returns to Active if you cancel it or the thread needs input; a still-working thread stays in Working, its row reading **Scheduled**. Turn off **Scheduled section** (under the Working section setting) to keep these threads in Active. On mobile they stay in Working, controlled by **Send-later messages count as working**. A queued message is not running work, so it never holds off a restart or update that waits for idle agents.

- **What it keeps**: A send-later message keeps the composer's text, images, files, and attached context, however long it waits. **Send now** dispatches it immediately, bypassing both its trigger and usage pace gating. **Cancel** or **Edit message** puts it all back in the composer, with the same model, after anything you had started typing; queue it again and the picker opens on the same trigger. A failed message offers **Edit message** too; its **X** dismisses it and removes its attachments.
- **Cancelled by an agent**: The message stays above the composer for 7 days, marked cancelled, with **Restore** and **X**. A message you cancel on another device goes to that device's composer.
- **Delete or archive**: Deleting a thread cancels its waiting messages. Archiving keeps them, but one that comes due while archived doesn't send; reopen the thread to find it failed, with **Edit message**.
- **Modes and commands**: Queueing applies the composer's plan and access modes, and the message uses the thread's modes when it sends. Commands the composer runs itself, such as `/plan` or `/usage-limits`, can't be queued; provider commands such as `/compact` can. A message sent to a cold large Claude thread [compacts first](./providers-claude.md#compact-long-conversations).
- **When the window resets**: The window's next reset after you queue. An idle window may have no reset coming; its clock starts with your next message on that provider. An early reset, including a redeemed one, sends it then.
- **New threads**: The first message of a new thread can be queued too. The thread appears in **Scheduled** at once and starts when the message sends, with the project, model, and worktree or branch you chose; a new worktree is created then, from the base branch as it is at that moment. **Cancel** or **Edit message** returns you to the draft. Multi-model sends can't be queued.
- **From a phone**: The send-later button is web and desktop only. On mobile, ask the agent, such as "send 'run the release check' here at 3 AM" or "send this when my 5-hour limit resets"; it can also list or cancel them. That takes a turn, so once a provider is out of usage use **Resume at reset** instead.

### Block a thread on another thread

When a thread can't go on until another is done, choose **Blocked on a thread…** from its menu, pick the other thread, and choose whether to wait until it finishes or settles. Agents can do the same. The thread moves to **Blocked** and returns to your inbox, unread, when the other thread is done, fails, or is archived. To have it continue by itself, queue a message with **When another thread is done**. **Stop waiting** ends a block early. The thread details **Organize** section shows what a thread waits on and what waits on it. On mobile, blocked threads appear in **Snoozed**, and waking one ends the block.

### Set thread priority

Choose **Priority → High**, **Normal**, or **Low** from a thread's menu. On web and desktop, you can also search the command palette for **Set priority to high** (or normal, low), bind **Thread: Priority: Raise** and **Thread: Priority: Lower** in [Keybindings](./keybindings.md), or use the switch in thread details **Organize**. A new thread's **Organize** section sets its priority and labels before you send the first message. High and low threads show an up or down arrow and, with the Working section on, sort above or below normal ones. Priority is saved on the server, so every device shows the same order, and agents can set it too.

Priority also controls **usage pace gating** (**Settings → Threads → Usage limits**): by default, **High** runs immediately, **Normal** queues when 5-hour or weekly/monthly usage is more than 10% ahead of even pace, and **Low** queues whenever usage is ahead of pace. Press `Ctrl+Enter` (`Cmd+Enter` on macOS) to send immediately, or click **Send now** on a queued message—including from upstream web (`app.t3.codes`) and mobile clients, where the server holds over-pace messages in the thread's native queue until pace recovers. Pace-gated starts on the same provider account wait 5 minutes (or until active runs finish) and require a fresh usage reading before releasing the next thread.

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** on web, desktop, or mobile (per device) to group active threads into collapsible project folders. Pinned threads stay above; Blocked, Snoozed, and Settled stay below. Within a folder, high priority threads come first and low priority last. In this mode, the Working section and active thread reordering are disabled (dragging a thread onto the composer on web/desktop still works), so a thread with a send-later message stays in its folder with its row reading **Scheduled**.

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement**: By default, environments settle threads after 7 days of inactivity or when their linked PR merges/closes (even while your apps are closed). Active work, pending questions/approvals, waited-on background work, and messages waiting to send later block auto-settlement. Configure rules in **Settings → Threads** (per environment or **All environments**), including **Keep threads with a PR**.
- **Per-thread override**: Open a thread's menu → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early. When the thread's provider reports its usage resets, **After 5-hour reset** and **After weekly reset** wake it when that allowance returns; a multi-thread snooze offers them only when every selected thread shares the same reset.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it. Linked PRs participate in auto-settlement.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected environments by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a thread link that pastes into any composer as a thread chip. Use **Copy → Thread** (or **Copy thread** on mobile) to force a thread link, or **Thread ID** for scripts and the `t3` CLI.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**). If the limit lifts early, such as after a redeemed reset credit, scheduled continuations and snoozes end then; T3 Code checks the provider's usage meters at least every 15 minutes while a thread waits, so this needs a provider that reports usage.
- **Subagents**: Follow delegated work from the conversation card or **Agents**. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only; message the parent thread instead.
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show/hide rows.

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
