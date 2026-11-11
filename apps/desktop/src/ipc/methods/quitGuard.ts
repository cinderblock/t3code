import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopQuitGuard from "../../app/DesktopQuitGuard.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { RESOLVE_QUIT_CONFIRM_CHANNEL, SET_ACTIVE_WORK_CHANNEL } from "../channels.ts";

const ActiveWorkThreads = Schema.Array(
  Schema.Struct({
    environmentId: Schema.String.check(Schema.isMaxLength(512)),
    threadId: Schema.String.check(Schema.isMaxLength(512)),
    title: Schema.String.check(Schema.isMaxLength(4_096)),
    kind: Schema.Literals(["run", "background"]),
  }),
).check(Schema.isMaxLength(10_000));

export const installQuitGuard = Effect.fn("desktop.ipc.installQuitGuard")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const guard = yield* DesktopQuitGuard.DesktopQuitGuard;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const watchedSenders = new Set<number>();

  // A window that closes or crashes takes its report with it.
  const watchSender = (senderId: number) => {
    if (watchedSenders.has(senderId)) return;
    const contents = Electron.webContents.fromId(senderId);
    if (contents === undefined) return;
    watchedSenders.add(senderId);
    contents.once("destroyed", () => {
      watchedSenders.delete(senderId);
      runFork(guard.forgetSender(senderId));
    });
  };

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: SET_ACTIVE_WORK_CHANNEL,
      payload: ActiveWorkThreads,
      result: Schema.Void,
      handler: (threads, event) =>
        Effect.suspend(() => {
          if (event === undefined) return Effect.void;
          watchSender(event.sender.id);
          return guard.setActiveWork(event.sender.id, threads);
        }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: RESOLVE_QUIT_CONFIRM_CHANNEL,
      payload: Schema.Literals(["keep", "quit"]),
      result: Schema.Void,
      handler: (decision) => guard.resolve(decision),
    }),
  );
});
