import { ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  markThreadUnread,
  markThreadVisited,
  parsePersistedState,
  PERSISTED_STATE_KEY,
  type PersistedUiState,
  persistState,
  reorderProjects,
  setSidebarEnvironmentHidden,
  setSidebarProjectHidden,
  setSidebarProjectScopeKeys,
  showAllSidebarEnvironments,
  showAllSidebarProjects,
  soloSidebarEnvironment,
  type UiState,
} from "./uiStateStore";

function makeUiState(overrides: Partial<UiState> = {}): UiState {
  return {
    projectExpandedById: {},
    projectOrder: [],
    sidebarProjectScopeKeys: [],
    sidebarHiddenProjectScopeKeys: [],
    sidebarHiddenEnvironmentIds: [],
    threadLastVisitedAtById: {},
    defaultAdvertisedEndpointKey: null,
    pullRequestMergeMethod: "merge",
    ...overrides,
  };
}

describe("uiStateStore pure functions", () => {
  it("stores server timestamps without moving visit state backwards", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState();
    const visited = markThreadVisited(initialState, threadId, "2026-02-25T12:30:00.700Z");

    expect(visited.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:30:00.700Z");
    expect(markThreadVisited(visited, threadId, "2026-02-25T12:30:00.000Z")).toBe(visited);
    expect(markThreadVisited(visited, threadId, "not-a-date")).toBe(visited);
  });

  it("marks a completed thread unread using the server completion timestamp", () => {
    const threadId = ThreadId.make("thread-1");
    const initialState = makeUiState({
      threadLastVisitedAtById: {
        [threadId]: "2026-02-25T12:35:00.000Z",
      },
    });

    const next = markThreadUnread(initialState, threadId, "2026-02-25T12:30:00.000Z");

    expect(next.threadLastVisitedAtById[threadId]).toBe("2026-02-25T12:29:59.999Z");
    expect(markThreadUnread(next, threadId, null)).toBe(next);
  });

  it("moves grouped project members together", () => {
    const group = (workspaceRoot: string, ...environments: string[]) => ({
      memberProjects: environments.map((env) => ({
        physicalProjectKey: `${env}:${workspaceRoot}`,
        workspaceRoot,
      })),
    });
    const groups = [group("a", "local", "remote"), group("b", "local"), group("c", "local")];

    const next = reorderProjects(makeUiState(), groups, 0, 2);

    expect(next.projectOrder).toEqual(["local:b", "local:c", "local:a", "remote:a"]);
  });

  it("hides and shows sidebar environments without duplicating ids", () => {
    const hidden = setSidebarEnvironmentHidden(makeUiState(), "env-b", true);

    expect(hidden.sidebarHiddenEnvironmentIds).toEqual(["env-b"]);
    expect(setSidebarEnvironmentHidden(hidden, "env-b", true)).toBe(hidden);
    expect(setSidebarEnvironmentHidden(hidden, "", true)).toBe(hidden);
    expect(setSidebarEnvironmentHidden(hidden, "env-a", false)).toBe(hidden);
    expect(setSidebarEnvironmentHidden(hidden, "env-a", true).sidebarHiddenEnvironmentIds).toEqual([
      "env-b",
      "env-a",
    ]);
    expect(setSidebarEnvironmentHidden(hidden, "env-b", false).sidebarHiddenEnvironmentIds).toEqual(
      [],
    );
  });

  it("shows all sidebar environments in one step", () => {
    const hidden = setSidebarEnvironmentHidden(
      setSidebarEnvironmentHidden(makeUiState(), "env-a", true),
      "env-b",
      true,
    );

    const visible = makeUiState();

    expect(showAllSidebarEnvironments(hidden).sidebarHiddenEnvironmentIds).toEqual([]);
    expect(showAllSidebarEnvironments(visible)).toBe(visible);
  });

  it("solos an environment by hiding every other catalog host, and un-solos on repeat", () => {
    const catalog = ["env-a", "env-b", "env-c"];
    const state = setSidebarEnvironmentHidden(makeUiState(), "env-stale", true);

    const solo = soloSidebarEnvironment(state, "env-b", catalog);
    expect(solo.sidebarHiddenEnvironmentIds).toEqual(["env-a", "env-c"]);

    const switched = soloSidebarEnvironment(solo, "env-c", catalog);
    expect(switched.sidebarHiddenEnvironmentIds).toEqual(["env-a", "env-b"]);

    expect(soloSidebarEnvironment(switched, "env-c", catalog).sidebarHiddenEnvironmentIds).toEqual(
      [],
    );
    expect(soloSidebarEnvironment(state, "env-missing", catalog)).toBe(state);
    expect(soloSidebarEnvironment(state, "", catalog)).toBe(state);
  });

  it("never lets a project be both chosen and hidden", () => {
    const chosen = setSidebarProjectScopeKeys(makeUiState(), ["a", "b"]);

    const hidden = setSidebarProjectHidden(chosen, "b", true);
    expect(hidden.sidebarProjectScopeKeys).toEqual(["a"]);
    expect(hidden.sidebarHiddenProjectScopeKeys).toEqual(["b"]);
    expect(setSidebarProjectHidden(hidden, "b", true)).toBe(hidden);
    expect(setSidebarProjectHidden(hidden, "", true)).toBe(hidden);

    const rechosen = setSidebarProjectScopeKeys(hidden, ["b"]);
    expect(rechosen.sidebarProjectScopeKeys).toEqual(["b"]);
    expect(rechosen.sidebarHiddenProjectScopeKeys).toEqual([]);

    expect(setSidebarProjectHidden(hidden, "b", false).sidebarHiddenProjectScopeKeys).toEqual([]);
  });

  it("shows all projects by clearing both the choice and the hidden list", () => {
    const state = setSidebarProjectHidden(
      setSidebarProjectScopeKeys(makeUiState(), ["a"]),
      "c",
      true,
    );
    const all = showAllSidebarProjects(state);

    expect(all.sidebarProjectScopeKeys).toEqual([]);
    expect(all.sidebarHiddenProjectScopeKeys).toEqual([]);
    expect(showAllSidebarProjects(all)).toBe(all);
  });
});

describe("parsePersistedState", () => {
  it("hydrates raw UI-owned state without server entities", () => {
    const parsed = parsePersistedState({
      projectExpandedById: {
        logical: false,
        invalid: "no" as unknown as boolean,
      },
      projectOrder: ["physical-b", "", "physical-a", "physical-b"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
        invalid: "not-a-date",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    expect(parsed).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarHiddenProjectScopeKeys: [],
      sidebarHiddenEnvironmentIds: [],
      pullRequestMergeMethod: "merge",
    });
  });
});

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("uiStateStore persistence", () => {
  let localStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createLocalStorageStub();
    vi.stubGlobal("window", { localStorage: localStorageStub });
    vi.stubGlobal("localStorage", localStorageStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps another tab's preferences and visits when flushing local changes", async () => {
    const tab = Object.assign(new EventTarget(), { localStorage: localStorageStub });
    vi.stubGlobal("window", tab);
    vi.resetModules();
    const { useUiStateStore } = await import("./uiStateStore");
    const local = useUiStateStore.getState();
    const earlier = "2026-02-25T12:30:00.000Z";
    const later = "2026-02-25T12:35:00.000Z";
    local.setProjectExpanded("local", false);
    local.markThreadVisited("local", earlier);
    local.markThreadVisited("shared", earlier);
    local.markThreadUnread("unread", earlier);

    persistState(
      makeUiState({
        pullRequestMergeMethod: "squash",
        projectExpandedById: { other: false },
        threadLastVisitedAtById: { other: later, shared: later, unread: later },
      }),
    );
    tab.dispatchEvent(new Event("beforeunload"));

    expect(JSON.parse(localStorageStub.getItem(PERSISTED_STATE_KEY)!)).toMatchObject({
      pullRequestMergeMethod: "squash",
      projectExpandedById: { local: false, other: false },
      threadLastVisitedAtById: {
        local: earlier,
        other: later,
        shared: later,
        unread: "2026-02-25T12:29:59.999Z",
      },
    });
  });

  it("persists raw UI preferences including thread visit markers", () => {
    const state = makeUiState({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
    });

    persistState(state);

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;
    expect(persisted).toEqual({
      projectExpandedById: {
        logical: false,
      },
      projectOrder: ["physical-b", "physical-a"],
      threadLastVisitedAtById: {
        "environment:thread-1": "2026-02-25T12:35:00.000Z",
      },
      defaultAdvertisedEndpointKey: "desktop-core:lan:http",
      sidebarProjectScopeKeys: [],
      sidebarProjectScopeKey: null,
      sidebarHiddenProjectScopeKeys: [],
      sidebarHiddenEnvironmentIds: [],
      pullRequestMergeMethod: "merge",
    });
    expect(parsePersistedState(persisted)).toEqual({
      ...state,
    });
  });

  it("restores hidden sidebar environments across reloads and drops junk entries", () => {
    persistState(makeUiState({ sidebarHiddenEnvironmentIds: ["env-b", "env-c"] }));

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;

    expect(parsePersistedState(persisted).sidebarHiddenEnvironmentIds).toEqual(["env-b", "env-c"]);
    expect(
      parsePersistedState({
        sidebarHiddenEnvironmentIds: ["env-b", "", "env-b", 7 as unknown as string],
      }).sidebarHiddenEnvironmentIds,
    ).toEqual(["env-b"]);
    expect(parsePersistedState({}).sidebarHiddenEnvironmentIds).toEqual([]);
  });

  it("restores hidden sidebar projects across reloads", () => {
    persistState(makeUiState({ sidebarHiddenProjectScopeKeys: ["a", "b"] }));

    const persisted = JSON.parse(
      localStorageStub.getItem(PERSISTED_STATE_KEY) ?? "{}",
    ) as PersistedUiState;

    expect(parsePersistedState(persisted).sidebarHiddenProjectScopeKeys).toEqual(["a", "b"]);
  });
});
