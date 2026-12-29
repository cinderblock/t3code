import { describe, expect, it } from "vite-plus/test";

import {
  focusPlacement,
  labelChoices,
  resolveProjectLabels,
  resolveThreadFocus,
} from "./threadFocus.ts";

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
      hiddenLabels: [],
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
      hiddenLabels: [],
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
      hiddenLabels: [],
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
      hiddenLabels: [],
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
      hiddenLabels: [],
      focus,
      projects,
      threads: none,
      waiting: [thread("work-app", null, "local", ["personal"])],
    });
    expect(resolved?.bleeding).toBe(true);
  });

  it("turns off for a label nothing carries", () => {
    const gone = { ...focus, label: "gone" };
    expect(
      resolveThreadFocus({
        focus: gone,
        hiddenLabels: [],
        projects,
        threads: none,
        waiting: none,
      }),
    ).toBeNull();
    expect(
      resolveThreadFocus({
        focus: gone,
        hiddenLabels: [],
        projects,
        threads: [thread("garden", null, "local", ["gone"])],
        waiting: none,
      }),
    ).not.toBeNull();
  });
});

describe("hidden labels", () => {
  const resolve = (
    hiddenLabels: ReadonlyArray<string>,
    withFocus: typeof focus | null = null,
    waiting: Thread[] = none,
  ) => resolveThreadFocus({ focus: withFocus, hiddenLabels, projects, threads: none, waiting });

  it("hides every thread with one of the labels, whatever its priority", () => {
    const resolved = resolve(["home", "errands"]);
    expect(resolved?.label).toBeNull();
    expect(resolved?.isVisible(thread("garden", 1))).toBe(false);
    expect(resolved?.isVisible(thread("work-app", null, "local", ["errands", "work"]))).toBe(false);
    expect(resolved?.isVisible(thread("garden", null, "local", ["work"]))).toBe(true);
    expect(resolved?.isVisible(thread("work-app", -1, "linked"))).toBe(true);
  });

  it("wins over focus, and a hidden waiting thread does not hold others back", () => {
    const both = thread("work-app", null, "local", ["work", "home"]);
    const resolved = resolve(["home"], focus, [both]);
    expect(resolved?.isVisible(both)).toBe(false);
    expect(resolved?.bleeding).toBe(true);
    expect(resolved?.isVisible(thread("garden", 1))).toBe(false);
  });

  it("shows exempt threads despite a hidden label or focus, without counting them in focus", () => {
    const done = thread("garden", -1);
    const input = { projects, threads: none, waiting: [thread("work-app")] };
    const isExempt = (candidate: Thread) => candidate === done;
    const hidden = resolveThreadFocus({ ...input, focus: null, hiddenLabels: ["home"], isExempt });
    expect(hidden?.isVisible(done)).toBe(true);
    expect(hidden?.isVisible(thread("garden"))).toBe(false);
    const focused = resolveThreadFocus({ ...input, focus, hiddenLabels: ["home"], isExempt });
    expect(focused?.isVisible(done)).toBe(true);
    expect(focused?.isVisible(thread("garden"))).toBe(false);
    expect(focused?.bleeding).toBe(false);
  });

  it("is off with nothing hidden and no focus", () => {
    expect(resolve([])).toBeNull();
  });
});

describe("resolveProjectLabels", () => {
  const here = { environmentId: "here", id: "app", labels: ["work"] };
  const offline = { environmentId: "offline", id: "app", labels: ["stale"] };
  const old = { environmentId: "old", id: "app" };
  const machines = {
    supportsLabels: (id: string) => id !== "old",
    isConnected: (id: string) => id !== "offline",
  };

  it("edits the reachable checkouts and names the ones left out", () => {
    expect(resolveProjectLabels([here, offline, old], machines)).toEqual({
      labels: ["work"],
      writable: [here],
      differing: [offline, old],
    });
  });

  it("does not name a left-out checkout that already matches", () => {
    const unlabelled = { ...here, labels: [] };
    expect(resolveProjectLabels([unlabelled, old], machines).differing).toEqual([]);
  });

  it("keeps showing known labels while every machine is offline", () => {
    expect(resolveProjectLabels([offline], machines)).toEqual({
      labels: ["stale"],
      writable: [],
      differing: [],
    });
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
