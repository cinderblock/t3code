import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelMigrationModel } from "@t3tools/contracts/modelMigration";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { useComposerDraftStore } from "~/composerDraftStore";

type DraftStoreState = ReturnType<typeof useComposerDraftStore.getState>;
type SelectionByProvider = Partial<Record<ProviderInstanceId, ModelSelection>>;

interface DeviceMove {
  readonly from: ModelMigrationModel;
  readonly to: ModelMigrationModel;
  /** Drafts for other machines keep their model: those machines may not offer the new one. */
  readonly environmentIds: ReadonlySet<EnvironmentId>;
}

/** Between two providers only the pick in effect moves; one for a provider not in use stays. */
const usesModel = (
  selections: SelectionByProvider,
  active: ProviderInstanceId | null,
  { from, to }: DeviceMove,
) =>
  selections[from.instanceId]?.model === from.model &&
  (from.instanceId === to.instanceId || active === from.instanceId);

const isDraftOn = (
  state: DraftStoreState,
  key: string,
  environmentIds: ReadonlySet<EnvironmentId>,
) => {
  const environmentId =
    state.draftThreadsByThreadKey[key]?.environmentId ?? parseScopedThreadKey(key)?.environmentId;
  return environmentId !== undefined && environmentIds.has(environmentId);
};

/** Every model picked in this browser, once per place, so equal lists are equal as JSON. */
export const listDeviceModels = (
  state: DraftStoreState,
  environmentIds: ReadonlySet<EnvironmentId>,
): ReadonlyArray<ModelMigrationModel> =>
  [
    state.stickyModelSelectionByProvider,
    ...Object.entries(state.draftsByThreadKey).flatMap(([key, draft]) =>
      isDraftOn(state, key, environmentIds) ? [draft.modelSelectionByProvider] : [],
    ),
  ].flatMap((selections) =>
    Object.values(selections).flatMap((selection) =>
      selection === undefined ? [] : [{ instanceId: selection.instanceId, model: selection.model }],
    ),
  );

const draftKeysOnModel = (state: DraftStoreState, move: DeviceMove) =>
  Object.entries(state.draftsByThreadKey).flatMap(([key, draft]) => {
    return isDraftOn(state, key, move.environmentIds) &&
      usesModel(draft.modelSelectionByProvider, draft.activeProvider, move)
      ? [key]
      : [];
  });

const stickyUsesModel = (state: DraftStoreState, move: DeviceMove) =>
  usesModel(state.stickyModelSelectionByProvider, state.stickyActiveProvider, move);

/** How many drafts in this browser, plus its last-picked model, are on `from`. */
export const countDeviceModelUses = (state: DraftStoreState, move: DeviceMove) =>
  draftKeysOnModel(state, move).length + (stickyUsesModel(state, move) ? 1 : 0);

/** Moves them. `undo` puts back the ones not picked again since. */
export function moveDeviceModel(
  move: DeviceMove,
  carry: (selection: ModelSelection) => ModelSelection,
): { readonly count: number; readonly undo: () => void } {
  const { from, to } = move;
  const moveSelections = (selections: SelectionByProvider): SelectionByProvider => {
    const { [from.instanceId]: selection, ...rest } = selections;
    return selection === undefined ? selections : { ...rest, [to.instanceId]: carry(selection) };
  };
  const moveActive = (active: ProviderInstanceId | null) =>
    active === from.instanceId ? to.instanceId : active;

  const before = useComposerDraftStore.getState();
  const keys = draftKeysOnModel(before, move);
  const drafts = { ...before.draftsByThreadKey };
  for (const key of keys) {
    const draft = drafts[key]!;
    drafts[key] = {
      ...draft,
      modelSelectionByProvider: moveSelections(draft.modelSelectionByProvider),
      activeProvider: moveActive(draft.activeProvider),
    };
  }
  const sticky = stickyUsesModel(before, move)
    ? {
        stickyModelSelectionByProvider: moveSelections(before.stickyModelSelectionByProvider),
        stickyActiveProvider: moveActive(before.stickyActiveProvider),
      }
    : null;
  useComposerDraftStore.setState({ draftsByThreadKey: drafts, ...sticky });

  return {
    count: keys.length + (sticky === null ? 0 : 1),
    undo: () =>
      useComposerDraftStore.setState((state) => {
        const restored = { ...state.draftsByThreadKey };
        for (const key of keys) {
          const now = restored[key];
          if (now?.modelSelectionByProvider !== drafts[key]!.modelSelectionByProvider) continue;
          const { modelSelectionByProvider, activeProvider } = before.draftsByThreadKey[key]!;
          restored[key] = { ...now, modelSelectionByProvider, activeProvider };
        }
        return {
          draftsByThreadKey: restored,
          ...(sticky !== null &&
          state.stickyModelSelectionByProvider === sticky.stickyModelSelectionByProvider
            ? {
                stickyModelSelectionByProvider: before.stickyModelSelectionByProvider,
                stickyActiveProvider: before.stickyActiveProvider,
              }
            : {}),
        };
      }),
  };
}
