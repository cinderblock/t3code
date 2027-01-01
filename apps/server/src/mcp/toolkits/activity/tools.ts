import { ActivityReadInput, ActivityReadResult } from "@t3tools/contracts/activity";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ActivityLog from "../../../activity/ActivityLog.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ActivityReadTool = Tool.make("t3_activity_read", {
  description:
    "When the user worked here, for time tracking: each message they typed into a thread between `since` and `until` (UTC ISO), with its thread, folder and time, without its text, plus the intervals a client recorded a thread in front of the user when Record active time is on. Agent, scheduled and delegated prompts are left out.",
  parameters: ActivityReadInput,
  success: ActivityReadResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ActivityLog.ActivityLog],
})
  .annotate(Tool.Title, "Activity")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  // Scripts reach it through `t3 activity`; no agent in a thread needs it in its context.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const ActivityToolkit = Toolkit.make(ActivityReadTool);
