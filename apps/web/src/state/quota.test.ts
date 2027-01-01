import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

import { groupUsageAccounts } from "./quota";

const makeProvider = (driver: string, overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-26T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const limits: NonNullable<ServerProvider["usageLimits"]> = {
  checkedAt: "2026-09-26T00:00:00.000Z",
  windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 10 }],
};

describe("groupUsageAccounts", () => {
  it("collapses instances that share a signed-in address into one account", () => {
    const accounts = groupUsageAccounts([
      makeProvider("claudeAgent", {
        instanceId: ProviderInstanceId.make("a"),
        auth: { status: "authenticated", email: "Me@Example.com" },
        usageLimits: limits,
      }),
      makeProvider("claudeAgent", {
        instanceId: ProviderInstanceId.make("b"),
        auth: { status: "authenticated", email: "me@example.com" },
        usageLimits: { ...limits, checkedAt: "2026-09-26T01:00:00.000Z" },
      }),
    ]);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.instanceIds).toEqual(["a", "b"]);
    expect(accounts[0]?.limits.checkedAt).toBe("2026-09-26T01:00:00.000Z");
  });
});
