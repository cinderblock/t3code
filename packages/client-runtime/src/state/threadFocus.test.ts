import { describe, expect, it } from "vite-plus/test";

import { focusPlacement, projectLabelChoices, resolveThreadFocus } from "./threadFocus.ts";

const projects = [
  { environmentId: "local", id: "work-app", labels: ["work"] },
  { environmentId: "local", id: "garden", labels: ["personal", "home"] },
  { environmentId: "linked", id: "work-app", labels: [] },
];
const thread = (projectId: string, priority: number | null = null, environmentId = "local") => ({
  environmentId,
  projectId,
  priority,
});
const focus = { label: "work", punchThrough: true, bleedThrough: true };

describe("focusPlacement", () => {
  it.each([
    ["in focus, low priority", true, -1, focus, false, "focus"],
    ["outside, high, punch-through on", false, 1, focus, false, "punch-through"],
    [
      "outside, high, punch-through off",
      false,
      1,
      { ...focus, punchThrough: false },
      false,
      "hidden",
    ],
    [
      "outside, high, punch-through off, bleeding",
      false,
      1,
      { ...focus, punchThrough: false },
      true,
      "bleed-through",
    ],
    ["outside, normal, not bleeding", false, null, focus, false, "hidden"],
    ["outside, normal, bleeding", false, null, focus, true, "bleed-through"],
    [
      "outside, normal, bleeding but bleed-through off",
      false,
      null,
      { ...focus, bleedThrough: false },
      true,
      "hidden",
    ],
    ["outside, low, bleeding", false, -1, focus, true, "hidden"],
  ] as const)("%s", (_name, inFocus, priority, settings, bleeding, expected) => {
    expect(focusPlacement(thread("x", priority), inFocus, settings, bleeding)).toBe(expected);
  });
});

describe("resolveThreadFocus", () => {
  it("hides other threads while a focus thread waits", () => {
    const resolved = resolveThreadFocus({
      focus,
      projects,
      waiting: [thread("work-app"), thread("garden")],
    });
    expect(resolved?.bleeding).toBe(false);
    expect(resolved?.isVisible(thread("work-app"))).toBe(true);
    expect(resolved?.isVisible(thread("garden"))).toBe(false);
    expect(resolved?.isVisible(thread("garden", 1))).toBe(true);
  });

  it("lets other threads through once nothing in focus waits", () => {
    const resolved = resolveThreadFocus({ focus, projects, waiting: [thread("garden")] });
    expect(resolved?.bleeding).toBe(true);
    expect(resolved?.isVisible(thread("garden"))).toBe(true);
    expect(resolved?.isVisible(thread("garden", -1))).toBe(false);
  });

  it("matches labels per environment", () => {
    const resolved = resolveThreadFocus({
      focus: { ...focus, bleedThrough: false },
      projects,
      waiting: [] as Array<ReturnType<typeof thread>>,
    });
    expect(resolved?.isVisible(thread("work-app", null, "local"))).toBe(true);
    expect(resolved?.isVisible(thread("work-app", null, "linked"))).toBe(false);
  });

  it("turns off for a label no project carries", () => {
    expect(
      resolveThreadFocus({ focus: { ...focus, label: "gone" }, projects, waiting: [] }),
    ).toBeNull();
  });
});

describe("projectLabelChoices", () => {
  it("lists each label once, sorted", () => {
    expect(projectLabelChoices(projects)).toEqual(["home", "personal", "work"]);
  });
});
