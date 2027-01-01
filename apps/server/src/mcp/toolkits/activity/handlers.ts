import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ActivityLog from "../../../activity/ActivityLog.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ActivityToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ActivityToolkit, {
  t3_activity_read: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const activity = yield* ActivityLog.ActivityLog;
      return yield* activity.read(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: error._tag === "ActivityRangeError" ? "invalid_request" : "orchestration_error",
              message: error.message,
            }),
        ),
      );
    }),
  ),
});
