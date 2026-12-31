# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running.

## Filter the thread list

On web and desktop, open **Projects** beside Search. If you have multiple environments, expand **All environments** and uncheck the ones you want to hide. This also hides their drafts and search results. Check **All environments** to show everything again. An environment marked **offline** isn't connected, so its threads stay off the list until it reconnects.

The app remembers your choices on this device. New environments appear by default. If you hide the last environment that contains your selected project, the filter switches to **All projects**. If you uncheck every environment, the app remembers the project and restores it when you select an environment that contains it.

## Start a thread

- **Web and desktop**: **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.t3/scratch/<date>-<slug>-<id>`.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to make the folder a project in place. To start a repository, choose **Initialize Git** in [Git actions](./source-control.md#show-git-actions).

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
- If hidden projects leave the list empty, it says how many threads they hide and offers to show them all.

### Filter by label

Label projects (**Settings → project → Labels**) or threads (the **Organize** section of thread details); a thread's own labels replace its project's. A project checked out on several machines saves its labels to each one that is online and supports labels, and names any machine whose labels differ; set the labels again once that machine is back. Agents can label them too. Once anything has a label, label buttons appear above the thread list: click one to show only its threads, and **All** to stop. You can also search the command palette for **Focus on** a label, or bind **Sidebar: Focus on Last Label** in [Keybindings](./keybindings.md).

- **High** priority threads without the label still show (**Settings → General → Focus: high priority shows through**).
- **Low** priority threads stay hidden while you focus.
- When nothing in the focused label needs you, other threads show too and the row reads **clear** (**Settings → General → Focus: show other threads when clear**).

To leave a label out instead, `Alt`-click its button (`Option` on macOS), press `Alt+Enter` on it, or search the command palette for **Hide** and the label. You can hide several, and combine them with a focused label. Hidden labels stay in the row, struck through; click one to bring its threads back, or **All** to clear everything. A thread with a hidden label stays out whatever its priority or other labels.

The open thread always stays in the list. Threads these filters hide make no sound, toast, or notification. Both are remembered per browser or device.

### See only what needs you

Click **Your turn** in the same row to list only unread threads that are waiting on you: finished, failed, or back from a snooze and not opened since, plus any that still need your answer or approval. It ignores the label buttons, so it also shows threads with hidden labels. Working, scheduled, blocked, snoozed, and settled threads stay out, and so do drafts. A finished thread leaves the list once you open it and move on.

Click **Your turn** again to go back to the list you had, or pick **All** or a label. You can also search the command palette for **Show only your turn**, or bind **Sidebar: Show Only Your Turn** in [Keybindings](./keybindings.md). Search still finds every thread. **Your turn** doesn't change which threads notify you.

### Working section (beta)

Enabled by default (**Settings → General → Working section**, per device, including iOS and Android). Unpinned threads that are actively running—or waiting on subagents, watched PRs, Claude monitors and `sleep` timers, or background commands the agent says it waits on—collapse into a **Working** section below Active. A dev server an agent leaves running doesn't count. Threads return to Active when they finish, fail, or need input; Working lists the thread you last sent work to first. Threads in a group (beta) stay with their group in Active or Pinned.

While enabled, Active is sorted by priority, then by when each thread last came back to you. By default the thread that has waited longest tops each priority group, and a thread waking from a snooze joins the bottom of its group. Change **Inbox order** per group in **Settings → General**. On web and desktop, drag a thread in **Active** to change its position; it keeps that place until it next comes back to you.

### Scheduled and Held sections

An idle thread with an unsent send-later message moves into one of two collapsed sections below Working, even after a failed or usage-limited run. **Scheduled** lists threads whose message has a set time. **Held** lists threads whose message waits for usage or for another thread, including a timed message that came due and is now waiting for [usage pace](#set-thread-priority). A thread with both is in Held. A thread leaves when its message sends, or returns to Active if you cancel it or the thread needs input; a still-working thread stays in Working, its row reading **Scheduled** or **Held**. Turn off **Scheduled and Held sections** (under the Working section setting) to keep these threads in Active. On mobile they stay in Working, controlled by **Send-later messages count as working**. A queued message is not running work, so it never holds off a restart or update that waits for idle agents.

- **What it keeps**: A send-later message keeps the composer's text, images, files, and attached context, however long it waits. **Send now** dispatches it immediately, bypassing both its trigger and usage pace gating; a message with a set time asks first. **Cancel** or **Edit message** puts it all back in the composer, with the same model, after anything you had started typing; queue it again and the picker opens on the same trigger. A failed message offers **Edit message** too; its **X** dismisses it and removes its attachments.
- **Cancelled by an agent**: The message stays above the composer for 7 days, marked cancelled, with **Restore** and **X**. A message you cancel on another device goes to that device's composer.
- **Delete or archive**: Deleting a thread cancels its waiting messages. Archiving keeps them, but one that comes due while archived doesn't send; reopen the thread to find it failed, with **Edit message**.
- **Modes and commands**: Queueing applies the composer's plan and access modes, and the message uses the thread's modes when it sends. Commands the composer runs itself, such as `/plan` or `/usage-limits`, can't be queued; provider commands such as `/compact` can. A message sent to a cold large Claude thread [compacts first](./providers-claude.md#compact-long-conversations).
- **When the window resets**: The window's next reset after you queue. An idle window may have no reset coming; its clock starts with your next message on that provider. An early reset, including a redeemed one, sends it then.
- **Late messages**: A message queued for a time can still wait for [usage pace](#set-thread-priority). If more come due in that thread meanwhile, they arrive as one turn, oldest first, each marked with its planned time and how late it is. Yours and an agent's, or messages for different models, stay separate. A provider command such as `/compact` always sends on its own.
- **New threads**: The first message of a new thread can be queued too. The thread appears in **Scheduled** or **Held** at once and starts when the message sends, with the project, model, and worktree or branch you chose; a new worktree is created then, from the base branch as it is at that moment. **Cancel** or **Edit message** returns you to the draft. Multi-model sends can't be queued.
- **From a phone**: The send-later button is web and desktop only. On mobile, ask the agent, such as "send 'run the release check' here at 3 AM" or "send this when my 5-hour limit resets"; it can also list or cancel them. That takes a turn, so once a provider is out of usage use **Resume at reset** instead.

### Block a thread on another thread

When a thread can't go on until another is done, choose **Blocked on a thread…** from its menu, pick the other thread, and choose whether to wait until it finishes or settles. Agents can do the same. The thread moves to **Blocked** until the other thread is done, fails, or is archived. Its agent then gets a message saying how the wait ended and telling it to continue. Turn off **Then tell the agent to continue** to only have the thread return to your inbox, unread. It also just returns when it is waiting on your answer or stopped at a usage limit. To send your own words instead, queue a message with **When another thread is done**. **Stop waiting** ends a block early without telling the agent anything. The thread details **Organize** section shows what a thread waits on and what waits on it. The other thread can be on a [linked machine](remote-access.md#link-another-environment); the picker lists those threads with their machine's name. While that machine can't be reached the thread stays blocked and reads **Can't reach …**, and it continues once the machine answers and the other thread is done. On mobile, blocked threads appear in **Snoozed**, and waking one ends the block.

### Set thread priority

Choose **Priority → High**, **Normal**, or **Low** from a thread's menu. On web and desktop, you can also search the command palette for **Set priority to high** (or normal, low), bind **Thread: Priority: Raise** and **Thread: Priority: Lower** in [Keybindings](./keybindings.md), or use the switch in thread details **Organize**. A new thread's **Organize** section sets its priority and labels before you send the first message. High and low threads show an up or down arrow and, with the Working section on, sort above or below normal ones. Priority is saved on the server, so every device shows the same order, and agents can set it too.

Priority also controls **usage pace gating** (**Settings → Threads → Usage limits**): by default, **High** runs immediately, **Normal** queues when 5-hour or weekly/monthly usage has spent more than 15% of what even pace still has left (so the allowed lead shrinks as a reset nears), and **Low** queues whenever usage is ahead of pace. When a weekly or monthly limit runs ahead, pace starts again from current usage every 6 hours, so queued threads wait hours rather than days (**Even out usage every**). In the last 2 hours before a weekly or monthly reset, queued threads may spend whatever is left, so it isn't lost (**Spend leftover usage before reset**). Press `Ctrl+Enter` (`Cmd+Enter` on macOS) to send immediately, or click **Send now** on a queued message—including from upstream web (`app.t3.codes`) and mobile clients, where the server holds over-pace messages in the thread's native queue until pace recovers. Pace-gated starts on the same provider account wait 5 minutes (or until active runs finish) and require a fresh usage reading before releasing the next thread.

### Thread groups (beta)

Enable **Settings → Labs → Thread groups** for each machine. The setting belongs to the machine, so web, desktop, and mobile all follow it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and on different machines.

**Add to group** and **Move to group** hide a group once all its threads are settled. Reopen a thread to list the group again. Typing a listed group's name joins it. Typing a settled group's name creates a separate group.

- **Add threads** (web/desktop): Open a thread's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a thread out.
- **Add threads** (mobile): Long press a thread and open **More** (iOS) or **More → Organize** (Android). **Add to group** lists the groups to join and **New group…**, which asks for a name. When there is no group to join, **Add to group…** asks for a name right away. For a thread already in a group, **More → Group** (iOS) lists the other groups, **New group…**, and **Remove from group**; on Android, **Move to group** and **Remove from group** show.
- **Add several threads** (web/desktop): Select the threads and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the thread, or any selected thread, is already in a group.
- **Start a thread in a group** (web/desktop): Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or on more than one machine, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped threads.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started on a linked machine when both machines have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, on this machine and on linked machines. Ask one to organize your threads, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: On web and desktop, grouped rows follow your sidebar row settings and show the provider icon without the model name. On mobile, rows show only the details that differ between the group's threads.
- **Collapse a group**: Click or tap its heading. Groups in **Snoozed** and **Settled** start collapsed. On web and desktop, a collapsed group shows its most urgent thread status in place of the count. Mobile shows a status dot. Working and waiting threads take priority over unread results. The thread you have open stays visible. Each device remembers which groups you opened or closed.
- **Act on the group**: Right-click the group's heading or open its **⋯** menu (web/desktop), or long press the heading or tap its **⋯** (mobile). It ungroups the group's threads, or opens **Edit group** to change its name and icon. Pin, settle, reopen, snooze, and wake act on the threads under that heading. **Unpin group** in **Pinned** unpins every pinned thread in the group, also threads in other projects and snoozed threads. Snoozed threads stay snoozed. A group with threads in more than one section has a heading in each. Each thread still has its own menu and hover controls. **Settled** lists a large group one page at a time: a count such as **10+** means more of the group's settled threads are below **Show more**.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.
- **Snoozed groups**: A thread you add to a group whose open threads on that machine are all snoozed is snoozed with them, until the latest wake time set when it joins. Settled and archived threads do not count, and a thread that waits on you stays awake.

While the setting is off for a machine, its threads list as normal threads on every device, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads on several machines shows only the threads from machines that have it on.

Mobile cannot start a thread in a group, drag threads, or add several selected threads to a group; use web or desktop for those. Threads on a machine with an older server cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this device has not loaded.

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** on web, desktop, or mobile (per device) to group active threads into collapsible project folders. Pinned threads stay above; Blocked, Snoozed, and Settled stay below. Within a folder, high priority threads come first and low priority last. In this mode, the Working section and active thread reordering are disabled (dragging a thread onto the composer on web/desktop still works), so a thread with a send-later message stays in its folder with its row reading **Scheduled**. On web and desktop, drop a thread on another project's folder to open **Move to project…** with that project chosen.

On web and desktop, set **Settings → General → Project order** to **Manual**, then drag a project heading onto another heading to move the folder and its threads. Pinned projects stay above unpinned projects.

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

### Settlement rules and hooks

- **Automatic settlement** runs even while your apps are closed. By default, the server settles a thread after 7 days of inactivity or when [its PR](#link-a-pull-request) merges or closes. Active work, pending questions or approvals, background work the agent is waiting for, and messages waiting to send later block automatic settlement. Configure rules in **Settings → Threads** (per environment or **All environments**), including **Keep threads with a PR**.
- **Per-thread override**: Click the thread's title above the chat → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early. When the thread's provider reports its usage resets, **After 5-hour reset** and **After weekly reset** wake it when that allowance returns; a multi-thread snooze offers them only when every selected thread shares the same reset.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it.

Merging or closing a PR can settle the thread if you opened it there, checked it out there, or linked it yourself. This also applies to other PRs in the same stack. While any linked PR is open, merging or closing another PR cannot settle the thread.

An agent can also designate a PR for review when it launches a dedicated thread. That PR can settle the review thread even in a separate worktree. A fork keeps the PR link but loses the review designation. Asking for a review in an existing thread or having the agent link a PR for context doesn’t give it that designation.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected environments by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a thread link that pastes into any composer as a thread chip. Use **Copy link** in the thread menu (or **Copy thread** on mobile) to force a thread link, or **Copy other → Thread ID** for scripts and the `t3` CLI.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**). If the provider refuses a scheduled resume without giving a new reset time, T3 Code retries after 2, 5, and 15 minutes. Choose **Cancel auto-resume** or stop the thread to cancel the next retry. If the limit lifts early, such as after a redeemed reset credit, scheduled continuations and snoozes end then; T3 Code checks the provider's usage meters at least every 15 minutes while a thread waits, so this needs a provider that reports usage.
- **Subagents**: Follow delegated work in the conversation or tap the agent count beside the collapsed work duration on mobile. On web and desktop, you can also use **Lineage** or the right panel's **Subagents** tab. With proactive panels enabled, the tab opens automatically when a new subagent starts. After you dismiss it, it stays closed until another subagent starts or you reopen it. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only. Message the parent thread instead.
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show or hide rows. [Git actions](./source-control.md#show-git-actions) is hidden by default on web and desktop.

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Pop a thread out into its own window (beta)

In the desktop app, enable **Settings → Labs → Thread pop-out windows**. Then choose **Pop out into window** from the thread's title menu, its right-click menu in the sidebar, or the command palette. You can also bind a key to `thread.popout`. The thread opens in its own window, so you can keep it on another screen while you work in the main window.

- A pop-out shows one thread with its thread details, terminal, and right panel. Files, diffs, pull requests, and commands you open or run there stay in that window. It has no thread list.
- To bring a thread back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the thread, and leaves the main window where it is. A running turn and open terminals continue.
- When you follow a link to another thread from a pop-out, its own window comes forward if it has one. Otherwise, the thread opens in the main window. A quote takes you to the quoted text in the window that shows it.
- New threads, Settings, and the command palette open in the main window. The pop-out stays open.
- A browser tab that the desktop app hosts stays in the main window. Its tab in the pop-out offers **Return to main window to view browser**. Side chats and other threads opened as right-panel tabs show again when the thread returns.
- Pop-outs close with the main window.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Ask about a passage** (web/desktop): Select text in an assistant message and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent thread's draft stays as it is. The action shows once the thread's worktree is set up, and needs a server that supports side chats.
- Side chats stay in their original project. To continue in another project, choose **Fork from this response** under a reply, then move the new thread. On web and desktop, **Context from** links back to the thread that supplied the side chat's context.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
