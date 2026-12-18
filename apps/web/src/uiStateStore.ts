import { Debouncer } from "@tanstack/react-pacer";
import { PullRequestMergeMethod } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";

export const PERSISTED_STATE_KEY = "t3code:ui-state:v1";
const LEGACY_PERSISTED_STATE_KEYS = [
  "t3code:renderer-state:v8",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

export interface PersistedUiState {
  projectExpandedById?: Record<string, boolean>;
  projectOrder?: string[];
  threadLastVisitedAtById?: Record<string, string>;
  collapsedProjectCwds?: string[];
  expandedProjectCwds?: string[];
  projectOrderCwds?: string[];
  defaultAdvertisedEndpointKey?: string | null;
  sidebarProjectScopeKey?: string | null;
  sidebarHiddenEnvironmentIds?: string[];
  sidebarProjectScopeKeys?: string[];
  sidebarHiddenProjectScopeKeys?: string[];
  pullRequestMergeMethod?: string;
}

export interface UiProjectState {
  projectExpandedById: Record<string, boolean>;
  projectOrder: string[];
  sidebarProjectScopeKeys: string[];
  // Project scope keys the sidebar hides. Never overlaps sidebarProjectScopeKeys:
  // choosing a project unhides it, and hiding one drops it from the choice.
  sidebarHiddenProjectScopeKeys: string[];
  // Environments whose threads the sidebar list hides. A hide-list rather
  // than a show-list so a newly connected host is visible by default and
  // "All" is a plain reset. Ids that leave the catalog are ignored, not
  // pruned, so a host that reconnects later comes back with its preference.
  sidebarHiddenEnvironmentIds: string[];
}

export interface UiThreadState {
  threadLastVisitedAtById: Record<string, string>;
}

export interface UiEndpointState {
  defaultAdvertisedEndpointKey: string | null;
}

export interface UiPullRequestState {
  pullRequestMergeMethod: PullRequestMergeMethod;
}

export interface UiState
  extends UiProjectState, UiThreadState, UiEndpointState, UiPullRequestState {}

const initialState: UiState = {
  projectExpandedById: {},
  projectOrder: [],
  sidebarProjectScopeKeys: [],
  sidebarHiddenProjectScopeKeys: [],
  sidebarHiddenEnvironmentIds: [],
  threadLastVisitedAtById: {},
  defaultAdvertisedEndpointKey: null,
  pullRequestMergeMethod: "merge",
};

const LEGACY_PROJECT_CWD_PREFERENCE_PREFIX = "legacy-project-cwd:";
const LEGACY_PROJECT_EXPANSION_DEFAULT_KEY = "legacy-project-expansion-default";
let legacyKeysCleanedUp = false;

export function legacyProjectCwdPreferenceKey(cwd: string): string {
  return `${LEGACY_PROJECT_CWD_PREFERENCE_PREFIX}${normalizeProjectPathForComparison(cwd)}`;
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
    ),
  ];
}

function sanitizeBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => entry[0].length > 0 && typeof entry[1] === "boolean",
    ),
  );
}

function sanitizeOptionalKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const isPullRequestMergeMethod = Schema.is(PullRequestMergeMethod);

function sanitizeTimestampRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 &&
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        Number.isFinite(Date.parse(entry[1])),
    ),
  );
}

export function parsePersistedState(parsed: PersistedUiState): UiState {
  const projectExpandedById =
    parsed.projectExpandedById === undefined
      ? (() => {
          const migrated: Record<string, boolean> = {};
          const collapsedProjectCwds = sanitizeStringArray(parsed.collapsedProjectCwds);
          const expandedProjectCwds = sanitizeStringArray(parsed.expandedProjectCwds);
          for (const cwd of collapsedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = false;
          }
          for (const cwd of expandedProjectCwds) {
            migrated[legacyProjectCwdPreferenceKey(cwd)] = true;
          }
          if (!Array.isArray(parsed.collapsedProjectCwds) && expandedProjectCwds.length > 0) {
            migrated[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] = false;
          }
          return migrated;
        })()
      : sanitizeBooleanRecord(parsed.projectExpandedById);
  const projectOrder =
    parsed.projectOrder === undefined
      ? sanitizeStringArray(parsed.projectOrderCwds).map(legacyProjectCwdPreferenceKey)
      : sanitizeStringArray(parsed.projectOrder);

  return {
    projectExpandedById,
    projectOrder,
    threadLastVisitedAtById: sanitizeTimestampRecord(parsed.threadLastVisitedAtById),
    defaultAdvertisedEndpointKey: sanitizeOptionalKey(parsed.defaultAdvertisedEndpointKey),
    sidebarProjectScopeKeys: sanitizeStringArray(
      parsed.sidebarProjectScopeKeys ?? [parsed.sidebarProjectScopeKey],
    ),
    sidebarHiddenProjectScopeKeys: sanitizeStringArray(parsed.sidebarHiddenProjectScopeKeys),
    sidebarHiddenEnvironmentIds: sanitizeStringArray(parsed.sidebarHiddenEnvironmentIds),
    pullRequestMergeMethod: isPullRequestMergeMethod(parsed.pullRequestMergeMethod)
      ? parsed.pullRequestMergeMethod
      : initialState.pullRequestMergeMethod,
  };
}

function decodePersistedState(raw: string): UiState {
  try {
    return parsePersistedState(JSON.parse(raw) as PersistedUiState);
  } catch {
    return initialState;
  }
}

function readPersistedState(): UiState | null {
  if (typeof window === "undefined") {
    return initialState;
  }
  try {
    const raw = window.localStorage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey);
        if (!legacyRaw) {
          continue;
        }
        return decodePersistedState(legacyRaw);
      }
      return initialState;
    }
    return decodePersistedState(raw);
  } catch {
    return null;
  }
}

export function persistState(state: UiState): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    window.localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        projectExpandedById: state.projectExpandedById,
        projectOrder: state.projectOrder,
        threadLastVisitedAtById: state.threadLastVisitedAtById,
        defaultAdvertisedEndpointKey: state.defaultAdvertisedEndpointKey,
        sidebarProjectScopeKeys: state.sidebarProjectScopeKeys,
        // Older clients read only this field.
        sidebarProjectScopeKey:
          state.sidebarProjectScopeKeys.length === 1
            ? (state.sidebarProjectScopeKeys[0] ?? null)
            : null,
        sidebarHiddenProjectScopeKeys: state.sidebarHiddenProjectScopeKeys,
        sidebarHiddenEnvironmentIds: state.sidebarHiddenEnvironmentIds,
        pullRequestMergeMethod: state.pullRequestMergeMethod,
      } satisfies PersistedUiState),
    );
  } catch {
    return false;
  }
  if (!legacyKeysCleanedUp) {
    try {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    } catch {}
  }
  return true;
}

function advancesVisit(previous: string | undefined, visitedAt: string): boolean {
  const visitedAtMs = Date.parse(visitedAt);
  const previousMs = previous ? Date.parse(previous) : NaN;
  return Number.isFinite(visitedAtMs) && (!Number.isFinite(previousMs) || visitedAtMs > previousMs);
}

export function markThreadVisited(state: UiState, threadId: string, visitedAt: string): UiState {
  if (!advancesVisit(state.threadLastVisitedAtById[threadId], visitedAt)) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: visitedAt,
    },
  };
}

export function markThreadUnread(
  state: UiState,
  threadId: string,
  latestTurnCompletedAt: string | null | undefined,
): UiState {
  if (!latestTurnCompletedAt) {
    return state;
  }
  const latestTurnCompletedAtMs = Date.parse(latestTurnCompletedAt);
  if (Number.isNaN(latestTurnCompletedAtMs)) {
    return state;
  }
  const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
  if (state.threadLastVisitedAtById[threadId] === unreadVisitedAt) {
    return state;
  }
  return {
    ...state,
    threadLastVisitedAtById: {
      ...state.threadLastVisitedAtById,
      [threadId]: unreadVisitedAt,
    },
  };
}

function setDefaultAdvertisedEndpointKey(state: UiState, key: string | null): UiState {
  const nextKey = key && key.length > 0 ? key : null;
  if (state.defaultAdvertisedEndpointKey === nextKey) {
    return state;
  }
  return {
    ...state,
    defaultAdvertisedEndpointKey: nextKey,
  };
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

export function setSidebarProjectScopeKeys(
  state: UiState,
  projectKeys: readonly string[],
): UiState {
  const nextKeys = sanitizeStringArray(projectKeys);
  const nextHidden = state.sidebarHiddenProjectScopeKeys.filter((key) => !nextKeys.includes(key));
  if (
    sameKeys(nextKeys, state.sidebarProjectScopeKeys) &&
    nextHidden.length === state.sidebarHiddenProjectScopeKeys.length
  ) {
    return state;
  }
  return {
    ...state,
    sidebarProjectScopeKeys: nextKeys,
    sidebarHiddenProjectScopeKeys: nextHidden,
  };
}

export function setSidebarProjectHidden(
  state: UiState,
  projectKey: string,
  hidden: boolean,
): UiState {
  if (projectKey.length === 0) {
    return state;
  }
  if (state.sidebarHiddenProjectScopeKeys.includes(projectKey) === hidden) {
    return state;
  }
  return {
    ...state,
    sidebarProjectScopeKeys: hidden
      ? state.sidebarProjectScopeKeys.filter((key) => key !== projectKey)
      : state.sidebarProjectScopeKeys,
    sidebarHiddenProjectScopeKeys: hidden
      ? [...state.sidebarHiddenProjectScopeKeys, projectKey]
      : state.sidebarHiddenProjectScopeKeys.filter((key) => key !== projectKey),
  };
}

/** "All projects": clears both the chosen projects and the hidden ones. */
export function showAllSidebarProjects(state: UiState): UiState {
  return state.sidebarProjectScopeKeys.length === 0 &&
    state.sidebarHiddenProjectScopeKeys.length === 0
    ? state
    : { ...state, sidebarProjectScopeKeys: [], sidebarHiddenProjectScopeKeys: [] };
}

export function setSidebarEnvironmentHidden(
  state: UiState,
  environmentId: string,
  hidden: boolean,
): UiState {
  if (environmentId.length === 0) {
    return state;
  }
  const currentlyHidden = state.sidebarHiddenEnvironmentIds.includes(environmentId);
  if (currentlyHidden === hidden) {
    return state;
  }
  return {
    ...state,
    sidebarHiddenEnvironmentIds: hidden
      ? [...state.sidebarHiddenEnvironmentIds, environmentId]
      : state.sidebarHiddenEnvironmentIds.filter((id) => id !== environmentId),
  };
}

export function showAllSidebarEnvironments(state: UiState): UiState {
  return state.sidebarHiddenEnvironmentIds.length === 0
    ? state
    : { ...state, sidebarHiddenEnvironmentIds: [] };
}

/**
 * Solo: show only `environmentId` by hiding every other catalog host. Soloing
 * the host that is already the only visible one restores all hosts, so the
 * gesture is its own undo. Ids outside the catalog are dropped from the
 * hide-list as a side effect, which is harmless: they never hid anything.
 */
export function soloSidebarEnvironment(
  state: UiState,
  environmentId: string,
  environmentIds: readonly string[],
): UiState {
  if (environmentId.length === 0 || !environmentIds.includes(environmentId)) {
    return state;
  }
  const others = environmentIds.filter((id) => id !== environmentId);
  const alreadySolo =
    others.length === state.sidebarHiddenEnvironmentIds.length &&
    others.every((id) => state.sidebarHiddenEnvironmentIds.includes(id));
  return { ...state, sidebarHiddenEnvironmentIds: alreadySolo ? [] : others };
}

function setPullRequestMergeMethod(state: UiState, method: PullRequestMergeMethod): UiState {
  return state.pullRequestMergeMethod === method
    ? state
    : { ...state, pullRequestMergeMethod: method };
}

export function resolveProjectExpanded(
  projectExpandedById: Readonly<Record<string, boolean>>,
  preferenceKeys: readonly string[],
): boolean {
  for (const key of preferenceKeys) {
    const expanded = projectExpandedById[key];
    if (expanded !== undefined) {
      return expanded;
    }
  }
  return projectExpandedById[LEGACY_PROJECT_EXPANSION_DEFAULT_KEY] ?? true;
}

function setProjectExpanded(
  state: UiState,
  projectIds: string | readonly string[],
  expanded: boolean,
): UiState {
  const ids = typeof projectIds === "string" ? [projectIds] : projectIds;
  const nextEntries = ids.filter((projectId) => state.projectExpandedById[projectId] !== expanded);
  if (nextEntries.length === 0) {
    return state;
  }
  const projectExpandedById = { ...state.projectExpandedById };
  for (const projectId of nextEntries) {
    projectExpandedById[projectId] = expanded;
  }
  return {
    ...state,
    projectExpandedById,
  };
}

type ProjectOrderGroup = {
  readonly memberProjects: ReadonlyArray<{
    readonly physicalProjectKey: string;
    readonly workspaceRoot: string;
  }>;
};

export function reorderProjects(
  state: UiState,
  groups: readonly ProjectOrderGroup[],
  from: number,
  to: number,
): UiState {
  const dragged = groups[from];
  if (from === to || !dragged || !groups[to]) return state;
  const members = groups
    .toSpliced(from, 1)
    .toSpliced(to, 0, dragged)
    .flatMap((group) => group.memberProjects);
  const ordered = members.map((member) => member.physicalProjectKey);
  // Upgrade only paths we can resolve. Offline projects keep their saved slots.
  const byPath = new Map(
    members.map((member) => [
      legacyProjectCwdPreferenceKey(member.workspaceRoot),
      member.physicalProjectKey,
    ]),
  );
  const saved = new Set(state.projectOrder.map((key) => byPath.get(key) ?? key));
  const loaded = new Set(ordered);
  let index = 0;
  const projectOrder = Array.from(saved, (key) => (loaded.has(key) ? ordered[index++]! : key));
  return { ...state, projectOrder: projectOrder.concat(ordered.slice(index)) };
}

interface UiStateStore extends UiState {
  markThreadVisited: (threadId: string, visitedAt: string) => void;
  markThreadUnread: (threadId: string, latestTurnCompletedAt: string | null | undefined) => void;
  setDefaultAdvertisedEndpointKey: (key: string | null) => void;
  setSidebarProjectScopeKeys: (projectKeys: readonly string[]) => void;
  setSidebarProjectHidden: (projectKey: string, hidden: boolean) => void;
  showAllSidebarProjects: () => void;
  setSidebarEnvironmentHidden: (environmentId: string, hidden: boolean) => void;
  showAllSidebarEnvironments: () => void;
  soloSidebarEnvironment: (environmentId: string, environmentIds: readonly string[]) => void;
  setPullRequestMergeMethod: (method: PullRequestMergeMethod) => void;
  setProjectExpanded: (projectIds: string | readonly string[], expanded: boolean) => void;
  reorderProjects: (groups: readonly ProjectOrderGroup[], from: number, to: number) => void;
}

// Keep only the latest local edit per key until a successful write. Other tabs
// can change the stored snapshot at any point during the debounce.
const pendingVisits = new Map<string, "visit" | "unread">();
let pendingPreferences: Partial<UiState> = {};

const debouncedPersistState = new Debouncer(
  (state: UiState) => {
    const latest = readPersistedState();
    if (!latest) return;
    const threadLastVisitedAtById = { ...latest.threadLastVisitedAtById };
    for (const [threadId, action] of pendingVisits) {
      const visitedAt = state.threadLastVisitedAtById[threadId]!;
      if (action === "unread" || advancesVisit(threadLastVisitedAtById[threadId], visitedAt)) {
        threadLastVisitedAtById[threadId] = visitedAt;
      }
    }
    const merged = {
      ...latest,
      ...pendingPreferences,
      threadLastVisitedAtById,
      projectExpandedById: {
        ...latest.projectExpandedById,
        ...pendingPreferences.projectExpandedById,
      },
    };
    if (persistState(merged)) {
      pendingPreferences = {};
      pendingVisits.clear();
    }
  },
  { wait: 500 },
);

export const useUiStateStore = create<UiStateStore>((set) => ({
  ...(readPersistedState() ?? initialState),
  markThreadVisited: (threadId, visitedAt) =>
    set((state) => {
      const next = markThreadVisited(state, threadId, visitedAt);
      if (next !== state) pendingVisits.set(threadId, "visit");
      return next;
    }),
  markThreadUnread: (threadId, latestTurnCompletedAt) =>
    set((state) => {
      const next = markThreadUnread(state, threadId, latestTurnCompletedAt);
      if (next !== state) pendingVisits.set(threadId, "unread");
      return next;
    }),
  setDefaultAdvertisedEndpointKey: (key) =>
    set((state) => setDefaultAdvertisedEndpointKey(state, key)),
  setSidebarProjectScopeKeys: (projectKeys) =>
    set((state) => setSidebarProjectScopeKeys(state, projectKeys)),
  setSidebarProjectHidden: (projectKey, hidden) =>
    set((state) => setSidebarProjectHidden(state, projectKey, hidden)),
  showAllSidebarProjects: () => set((state) => showAllSidebarProjects(state)),
  setSidebarEnvironmentHidden: (environmentId, hidden) =>
    set((state) => setSidebarEnvironmentHidden(state, environmentId, hidden)),
  showAllSidebarEnvironments: () => set((state) => showAllSidebarEnvironments(state)),
  soloSidebarEnvironment: (environmentId, environmentIds) =>
    set((state) => soloSidebarEnvironment(state, environmentId, environmentIds)),
  setPullRequestMergeMethod: (method) => set((state) => setPullRequestMergeMethod(state, method)),
  setProjectExpanded: (projectIds, expanded) =>
    set((state) => setProjectExpanded(state, projectIds, expanded)),
  reorderProjects: (groups, from, to) => set((state) => reorderProjects(state, groups, from, to)),
}));

useUiStateStore.subscribe((state, previous) => {
  if (state.projectExpandedById !== previous.projectExpandedById) {
    const changes: Record<string, boolean> = (pendingPreferences.projectExpandedById ??= {});
    for (const [id, expanded] of Object.entries(state.projectExpandedById)) {
      if (expanded !== previous.projectExpandedById[id]) changes[id] = expanded;
    }
  }
  if (state.projectOrder !== previous.projectOrder) {
    pendingPreferences.projectOrder = state.projectOrder;
  }
  if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) {
    pendingPreferences.sidebarProjectScopeKeys = state.sidebarProjectScopeKeys;
  }
  if (state.defaultAdvertisedEndpointKey !== previous.defaultAdvertisedEndpointKey) {
    pendingPreferences.defaultAdvertisedEndpointKey = state.defaultAdvertisedEndpointKey;
  }
  if (state.pullRequestMergeMethod !== previous.pullRequestMergeMethod) {
    pendingPreferences.pullRequestMergeMethod = state.pullRequestMergeMethod;
  }
  debouncedPersistState.maybeExecute(state);
});

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => {
    debouncedPersistState.flush();
  });
}
