# Move everything from one model to another

Status: **approved 2026-12-23 ("yes yes yes. sounds good. do it"). Built; being checked. Not merged.**

## Goal

Cameron, verbatim: "it needs a feature for mass migration of threads/agents. especially when a
new model comes out."

One action moves everything on model A to model B, on every machine, with a preview first and an
undo after. The case that prompted it (Opus 5.5 to 5.6 on four machines) took about 90
single-thread calls, hand edits of `settings.json`, SSH, and direct SQLite writes.

## Decisions already made

- A dialog, no new page, opened from Settings → Providers, the command palette, and the new-model
  line in the model picker.
- A new model only prompts. Nothing moves by itself.
- The two mobile apps are skipped; Cameron waived the parity rule for this.
- Never test against the live `~/.t3/userdata`.
- "Everything" means everything, paused tasks included. Show whatever is left out.

## Findings (read from the code, not run)

### Does it exist already?

No. Nothing in the fork, or in `upstream/main` as of 2026-12-22, changes the model of more than
one thread at once. Reusable parts:

- `normalizeSelectionOptions` in `packages/shared/src/model.ts` drops options a model doesn't
  offer. It doesn't say what it dropped.
- `setModelFavorites` in `ServerSettingsPatch` edits favorites without replacing the list.
- `NULLABLE_MODEL_SELECTION_KEYS` and `PROJECT_MODEL_SELECTION_KEYS` in
  `apps/server/src/serverSettings.ts` already list most of the model settings.
- `PeerForwarding.call` runs an MCP tool on a linked machine.

### Every place a model is stored

The original list had six. These are all of them; **bold** ones were missing from it.

| Place                                                                                                                                | Notes                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `defaultModelSelection`, `textGenerationModelSelection`                                                                              | Machine settings                                                            |
| **`fallbackModelSelection`, `sourceControlWriterModelSelection`, `reviewGuideModelSelection`, `speechPostProcessingModelSelection`** | Machine settings, null unless set                                           |
| `favorites`                                                                                                                          | Pairs of provider instance and model                                        |
| `projectSettingsOverrides[project]`                                                                                                  | Default model, **text generation, source control writer, and review guide** |
| Thread `modelSelection`                                                                                                              | Includes settled, snoozed, and archived threads                             |
| **Queued runs in a thread**                                                                                                          | Each run keeps the model it was queued with                                 |
| **Send-later messages**                                                                                                              | `send_context_json` on the queued message row                               |
| Scheduled task `model_selection_json`                                                                                                | Includes paused tasks                                                       |
| **Unsent drafts and the last-picked model**                                                                                          | Stored on each device, not on the server                                    |

Hidden models and model order are preferences about the picker, so they stay as they are.

### Traps

- **Queued work moves a thread back.** When a queued run starts with a different model from its
  thread, `startNextQueuedRun` sets the thread to the run's model. Send-later messages pass their
  stored model the same way. So a thread moved to 5.6 with a 5.5 message waiting returns to 5.5 when
  that message sends. Threads and their queued work have to move together.
- A scheduled task bound to a thread runs on the thread's model, not its own. The stored one only
  seeds new threads. Both have to move.
- Omitting `options` clears an explicit effort. Opus 5.5 and 5.6 both default to `medium`, so
  `high` became `medium`.
- The default effort can change between versions: Sonnet 5.5 defaults to `high`, Sonnet 5.6 to
  `medium`. A thread with no explicit effort would drop a level without any option being "lost".
- Opus 5.6 has no `fastMode`. Opus 5.5 does.
- A Claude or Codex thread can change model while running; it applies from the next turn. A provider
  that needs a session restart refuses with `OrchestratorProviderSelectionBusyError`.
- The set command refuses only deleted threads, so settled and archived ones can be changed without
  reopening them. It does bump `updatedAt`. Thread sorting uses that only for a thread with no
  messages or runs.
- The model manifest comes from upstream's `main`, so a fork-only "replaces" field would vanish on
  the first refresh. The new-model badge isn't usable either: it needs `releasedAt`, which
  `claude-opus-5-6` doesn't have.
- `schedule_task` can't set a model: `updateScheduledTask` always passes the existing one through.
- An MCP call to a linked machine is held to that link's access, so an `auto` link can't change
  full-access threads. The web app connects to each machine directly, so it doesn't go through links.

### Found while building

- `queued-run.edit` refuses guest and automatic messages, so moving a queued run has its own internal
  command.
- A link below full access gets mostly `denied`, item by item. The tool still works for such callers.
- A project's default model resolves only from `projectSettingsOverrides`.
- The MCP tool takes `action: list | preview | apply | undo` instead of `apply: true`.
- Retrying makes a second record, so the dialog's Undo goes back through all of them.

- Scale: the live database has about 2,000 threads on Opus 5.5. Counting uses there takes about
  90 ms. Moving 2,000 test threads took 3.2 s on sentinel, and undoing them 3.6 s. Item lists are
  virtual for that reason.
- `vp run check:changed` needs history that a sentinel snapshot lacks. Fetch the base commit there
  and give the snapshot that parent first (`git commit-tree HEAD^{tree} -p <base>`).

## Design

### Server: one service, `ModelMigrationService`

- `preview({ from, to })` returns every match on that machine, grouped as in the table above, with
  each item's old and new selection and what happens to its options. It writes nothing.
- `apply({ from, to, exclude, clientRequestId })` finds the matches again, applies them, and returns
  a result per item: `moved`, `busy`, `denied`, or `failed` with the reason. One failure doesn't stop
  the rest.
- `undo({ migrationId })` restores each item's old selection, but only where the item still has the
  value the migration gave it. Later changes by hand are kept and listed.
- One new table records each migration's items with before and after values. Undo works from it.

`from` and `to` name both a provider instance and a model, so the same model under another provider
is never touched by accident. The preview lists it as "no match here" (for example Antigravity's
Opus 5.5, which has no 5.6).

All writes go through the existing services (thread command, settings patch, scheduled task save).
Two new operations are needed: change the model of a queued run, and of a send-later message.

### Rules

- **Included by default:** all of it. That covers running, settled, snoozed, and archived threads,
  and paused tasks. Excluding is a choice made in the preview.
- **Always left out, and shown:** provider-native subagent threads (read-only history) and deleted
  threads. Past runs keep the model they really used.
- **Effort and options:** keep each explicit option the new model offers. Drop the rest and show it
  ("fast mode dropped on 12 threads"). Where effort was never set and the default differs, write the
  old default explicitly, so nothing changes level silently.
- **Running threads:** change now, takes effect next turn. If the provider refuses, report `busy`.
- **Retry is running it again.** Only what is still on the old model matches, so a second run picks
  up busy threads and machines that were asleep.

### Several machines

- **App:** previews every connected machine and shows one section each. A machine that is offline is
  listed as not done, with its own retry. There is no hidden queue that fires later.
- **Agent:** the tool takes one machine, several, or all linked ones, and returns results for each.
  Threads above the link's access come back as `denied` with the reason. That limit stays.
- **Device-only state:** drafts and the last-picked model move on the device that runs the migration.
  Other devices keep theirs, and the result says so.

### UI

A dialog, not a new page: pick from and to, see grouped counts, untick groups or single items, apply,
then see results with Undo and Retry. It opens from:

1. A "Move items to another model…" button in the existing Settings → Providers model list.
2. The command palette.
3. The new-model prompt.

### New-model prompt

When something on a machine still uses a model and the same provider offers a newer one in the same
family (Opus to Opus, never Opus to Fable), the model picker shows one line: "Opus 5.6 is available.
43 items still use Opus 5.5. Review". It opens the dialog filled in, and can be dismissed for that
pair of models. It never moves anything by itself. The family and version come from the model's slug;
a slug that doesn't parse gets no prompt.

### MCP

- `t3_model_migrate`: preview by default, `apply: true` to write, `undo` with a migration id.
  Each item is held to what the caller could change by hand.
- `schedule_task` gains `modelSelection`, and `list_scheduled_tasks` returns it.
- `t3_environment_preferences_update` gains the default model.
- These change model-facing text, so the evals named in `evals/README.md` have to run.

## Plan

1. [x] Investigate and write the design
2. [x] Cameron approves the design
3. [x] Contracts, the shared option carry-over function, and the service (`99157c9ec2e`)
4. [x] Changing the model of queued runs and send-later messages (same commit)
5. [x] MCP tool and the two gaps (`9beb26bc58a`)
6. [x] Dialog, its entry points, and the new-model prompt
7. [x] Translations, user docs, Gemini copy review, and a run in the real app against isolated data
8. [ ] `vp run check:changed`, merge to `master`, restart when idle
9. [ ] Evals (see the open question)

sentinel is reserved for benchmarks 2026-12-23 3:40 AM PST until the "Orchestrate threads on
sentinel" thread says so (noon at the latest), and again after 9:30 PM PST. Run no checks there then.

## Open questions

1. **Run the evals for the new tool text?** They call paid models. Recommended: yes, only the
   `mcp-tool-use` cases for the new tool.

## Things not to do

- Don't write to SQLite or `settings.json` directly.
- Don't raise a link's access to get past `denied`.
- Don't open or comment on anything in `pingdotgg/t3code`.
