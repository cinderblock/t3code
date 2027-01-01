# Working with threads

## Start a thread

Choose **New thread** and a project. On web or desktop, Shift-click to use the current project. Mobile reuses the last project unless you turn off **Settings → General → Use last project**.

Threads in one checkout share files and a branch. Choose **New worktree** for isolation, or **New thread in this worktree** in the branch toolbar to share one. On web and desktop, Shift-click several models in a new Git thread to give each the same prompt in its own worktree.

Press `Cmd/Ctrl+Enter` to send and open another draft or, from an idle thread, advance to the next thread. Add Shift if that's already your send shortcut.

### Start without a project

Pick **No project** (`mod+alt+n` on web or desktop). **Turn into project** keeps the scratch folder in place. Use [Git actions](./source-control.md#show-git-actions) → **Initialize Git** for version control. Deleting the thread leaves its folder under `~/.t3/scratch`. Scratch threads aren't available inside a Git-managed T3 data directory.

## Move or repair a thread

Choose **Move to project…** on an idle thread. The conversation, its side chats and [subagents](./subagents.md), and its link follow you. Files stay behind. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move. [Moving between machines](./remote-access.md#continue-a-thread-on-another-machine) can transfer files too.

For a missing workspace, restore it and choose **Check again**, **Choose folder** for a worktree, or **Continue without project** for an empty folder. **Change project folder** affects every thread using that project folder.

## Find and organize work

- Search by title, branch, PR, project or message with `Cmd/Ctrl+K` or mobile thread search. Quote an exact phrase. Missing results? On web or desktop check **Projects → All environments** beside Search. An environment marked **offline** isn't connected, so its threads stay off the list until it reconnects. Drag the left window edge to restore a hidden sidebar.
- **Copy reference** prefers the PR. Use **Copy link** (**Copy thread** on mobile) for the conversation or **Copy other → Thread ID** for scripts.
- Pin or drag threads to reorder them. On mobile use **Arrange threads**. **Settings → General → Working section** moves busy threads out of Active until they finish or need you. **Boring sidebar (group by project)** disables this and manual thread ordering. Blocked, Snoozed, Shelved and Settled stay below its project folders. Within a folder, high priority threads come first and low priority last, and a thread with a send-later message stays put with its row reading **Scheduled**.
- Enable **Settings → Labs → Thread groups** on each machine. From the thread menu choose **Add to group**, **Move to group** or **Remove from group** (long-press → **More** on mobile). Use the group menu to start a thread, edit or ungroup. Reopen a settled member to find a fully settled group. Joining an entirely snoozed group can snooze the new member too.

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

Click **Your turn** in the same row to list only unread threads that are waiting on you: finished, failed, or back from a snooze and not opened since, plus any that still need your answer or approval. It ignores the label buttons, so it also shows threads with hidden labels. Working, scheduled, blocked, snoozed, shelved, and settled threads stay out, and so do drafts. A finished thread leaves the list once you open it and move on.

Click **Your turn** again to go back to the list you had, or pick **All** or a label. You can also search the command palette for **Show only your turn**, or bind **Sidebar: Show Only Your Turn** in [Keybindings](./keybindings.md). Search still finds every thread. **Your turn** doesn't change which threads notify you.

### Working section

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

## Settle, shelve, snooze, and archive

Use the thread menu. On web and desktop, `mod+z` undoes a change while the notice is visible.

- **Snooze** until a preset time, **Custom…** or **Indefinitely**. Work continues. Input requests, errors and messages can wake it early. Expand **Snoozed** in the sidebar and choose **Wake thread**. Edit presets in **Settings → Threads → Snooze options**. When the thread's provider reports its usage resets, **After 5-hour reset** and **After weekly reset** wake it when that allowance returns. A multi-thread snooze offers them only when every selected thread shares the same reset.
- **Settle** keeps the thread searchable. Reopen from **Settled** or send a message. Idle terminals close and [settle actions](./t3-json.md) can run. Check [worktree cleanup](./project-settings.md#storage-cleanup) before leaving uncommitted work.
- **Shelve**: use it instead of **Settle** for a thread you expect to come back to. It stays under **Shelved**, above **Settled**, indefinitely, and search ranks it ahead of equally good matches. Settle actions don't run, worktree cleanup on settle skips it, and a thread waiting for it to settle keeps waiting. Choose **Un-shelve** or send a message to bring it back, or choose **Settle** once it's done. You can also bind **Thread: Shelve** in [Keybindings](./keybindings.md). **Shelve** appears once the thread's machine supports it; older apps list shelved threads under **Settled**.
- **Archive** removes it from search and blocks messages, including scheduled tasks. Restore in **Settings → Archive**.

On web and desktop, drag from **Settle**, **Un-settle** or **Wake** across several rows. Press `Esc` to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

## Link a pull request

Open PRs matching the branch link automatically. Right-click a PR link on web or desktop to link or unlink it. By default, seven idle days or a merged or closed PR can settle a thread. Other open linked PRs prevent PR-based settlement. Active work, pending input and messages waiting to send later block automatic settlement.

Change the rules in **Settings → Threads** or choose the thread title → **Auto-settle behavior → Never**. See [PR watching](./source-control.md#linked-pull-requests-and-watching).

## Resume after a usage limit

Choose **Resume** in an empty composer after reset. If the provider gives a reset time, choose **Resume at reset** or **Snooze until reset**. Set defaults in **Settings → Threads**. Choose **Cancel auto-resume** to stop retries. If the limit lifts early, such as after a redeemed reset credit, scheduled continuations and snoozes end then. T3 Code checks the provider's usage meters at least every 15 minutes while a thread waits, so this needs a provider that reports usage.

- **Delegated work** can wait up to five minutes for a known quota reset. For longer waits, the parent receives the limit and reset time. Settling or archiving the parent prevents automatic retries of its local subagents. A **Resume at reset** choice on the child still applies. Cancel a task you’ve replaced so it stays stopped.
- **Workflow steps** follow the workflow’s retry policy. You can still choose **Resume at reset** on a specific step.

## Side chats

On web or desktop send `/side <question>` or `/btw <question>`, or select reply text and choose **Ask in side chat**. The side chat shares the parent's folder, permissions and starting context. Find it under **Side chats** in thread details or above the mobile composer. Choose **Add to chat** to bring back results. Deleting or archiving the parent also affects its side chats.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

Side chats and [subagents](./subagents.md) open beside the thread. Cmd/Ctrl-click to open in the main view. Change the default in **Settings → Chat**. For a separate desktop window enable **Settings → Labs → Thread pop-out windows** and choose **Pop out into window** from the thread menu.
