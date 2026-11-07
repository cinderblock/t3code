import { describe, expect, it } from "vite-plus/test";

import { focusPlacement, labelChoices, resolveThreadFocus } from "./threadFocus.ts";

const projects = [
  { environmentId: "local", id: "work-app", labels: ["work"] },
  { environmentId: "local", id: "garden", labels: ["personal", "home"] },
  { environmentId: "linked", id: "work-app", labels: [] },
];
const thread = (
  projectId: string,
  priority: number | null = null,
  environmentId = "local",
  tags?: ReadonlyArray<string>,
) => ({
  environmentId,
  projectId,
  priority,
  ...(tags === undefined ? {} : { tags }),
});
type Thread = ReturnType<typeof thread>;
const none: Thread[] = [];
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
      threads: none,
      waiting: [thread("work-app"), thread("garden")],
    });
    expect(resolved?.bleeding).toBe(false);
    expect(resolved?.isVisible(thread("work-app"))).toBe(true);
    expect(resolved?.isVisible(thread("garden"))).toBe(false);
    expect(resolved?.isVisible(thread("garden", 1))).toBe(true);
  });

  it("lets other threads through once nothing in focus waits", () => {
    const resolved = resolveThreadFocus({
      focus,
      projects,
      threads: none,
      waiting: [thread("garden")],
    });
    expect(resolved?.bleeding).toBe(true);
    expect(resolved?.isVisible(thread("garden"))).toBe(true);
    expect(resolved?.isVisible(thread("garden", -1))).toBe(false);
  });

  it("matches labels per environment", () => {
    const resolved = resolveThreadFocus({
      focus: { ...focus, bleedThrough: false },
      projects,
      threads: none,
      waiting: none,
    });
    expect(resolved?.isVisible(thread("work-app", null, "local"))).toBe(true);
    expect(resolved?.isVisible(thread("work-app", null, "linked"))).toBe(false);
  });

  it("uses a thread's own labels instead of its project's", () => {
    const resolved = resolveThreadFocus({
      focus: { ...focus, bleedThrough: false },
      projects,
      threads: none,
      waiting: none,
    });
    expect(resolved?.isVisible(thread("work-app", null, "local", ["personal"]))).toBe(false);
    expect(resolved?.isVisible(thread("garden", null, "local", ["work"]))).toBe(true);
    expect(resolved?.isVisible(thread("work-app", null, "local", []))).toBe(true);
  });

  it("a waiting thread labelled away from focus lets others through", () => {
    const resolved = resolveThreadFocus({
      focus,
      projects,
      threads: none,
      waiting: [thread("work-app", null, "local", ["personal"])],
    });
    expect(resolved?.bleeding).toBe(true);
  });

  it("turns off for a label nothing carries", () => {
    const gone = { ...focus, label: "gone" };
    expect(resolveThreadFocus({ focus: gone, projects, threads: none, waiting: none })).toBeNull();
    expect(
      resolveThreadFocus({
        focus: gone,
        projects,
        threads: [thread("garden", null, "local", ["gone"])],
        waiting: none,
      }),
    ).not.toBeNull();
  });
});

describe("labelChoices", () => {
  it("lists each project and thread label once, sorted", () => {
    expect(labelChoices(projects, [{ tags: ["errands", "work"] }, {}])).toEqual([
      "errands",
      "home",
      "personal",
      "work",
    ]);
  });
});
