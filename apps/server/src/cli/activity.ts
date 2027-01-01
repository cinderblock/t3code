import { ActivityReadResult } from "@t3tools/contracts/activity";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { projectLocationFlags } from "./config.ts";
import {
  environmentFlag,
  jsonFlag,
  printJson,
  reportThreadErrors,
  withThreadTools,
} from "./thread.ts";

export const activityCommand = Command.make("activity", {
  ...projectLocationFlags,
  environment: environmentFlag,
  since: Flag.String("since").pipe(Flag.withDescription("Start, inclusive, as an ISO time.")),
  until: Flag.String("until").pipe(
    Flag.withDescription("End, exclusive, as an ISO time. At most 31 days after --since."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List when you typed into threads, for time tracking: time, thread and folder, without the text.",
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      { ...flags, clientLabel: "t3 activity cli" },
      Effect.fn("cli.activity")(function* (tools) {
        const result = yield* tools.call(
          "t3_activity_read",
          { since: flags.since, until: flags.until },
          ActivityReadResult,
        );
        if (flags.json) return yield* printJson(result);
        for (const message of result.typed) {
          yield* Console.log(`${message.typedAt}  ${message.threadId}  ${message.cwd ?? "-"}`);
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);
