import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as DesktopQuitGuard from "./DesktopQuitGuard.ts";

const working = [
  { environmentId: "local", threadId: "thread-1", title: "Refactor", kind: "run" as const },
];

it.effect(
  "waits until no window reports work, and quits without asking once the session ends",
  () =>
    Effect.gen(function* () {
      const guard = yield* DesktopQuitGuard.make;
      yield* guard.setActiveWork(1, working);
      yield* guard.setActiveWork(2, working);

      const pending = yield* guard.beginConfirm;
      yield* guard.setActiveWork(1, []);
      assert.isFalse(yield* Deferred.isDone(pending));
      yield* guard.forgetSender(2);
      assert.strictEqual(yield* Deferred.await(pending), "quit");

      yield* guard.setActiveWork(1, working);
      yield* guard.endSession;
      const afterSessionEnd = yield* guard.beginConfirm;
      assert.strictEqual(yield* Deferred.await(afterSessionEnd), "quit");
    }),
);
