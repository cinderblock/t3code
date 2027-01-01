import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isModelMigrationItemExcluded,
  type ModelMigrationExclusions,
  newerModelInFamily,
  newerModelPrompts,
} from "@t3tools/client-runtime/state/model-migration";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ModelMigrationId,
  ModelMigrationItemResult,
  ModelMigrationModel,
  ModelMigrationResult,
} from "@t3tools/contracts/modelMigration";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { carryModelSelection } from "@t3tools/shared/model";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useClientSettings } from "~/hooks/useSettings";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { CatalogCombobox } from "../settings/CatalogCombobox";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { countDeviceModelUses, moveDeviceModel } from "./deviceModelMigration";
import { modelMigrationItemTitle } from "./modelMigrationCopy";
import { closeModelMigration, type ModelMigrationRequest } from "./modelMigrationDialogStore";
import { ModelMigrationItemList, ModelMigrationMachinePlan } from "./ModelMigrationMachinePlan";
import {
  type ModelMigrationMachine,
  modelMigrationModelId,
  modelMigrationUsage,
  nameModel,
  type NamedModel,
  offeredModels,
  useModelMigrationMachines,
} from "./useModelMigrationMachines";

const NOTHING_EXCLUDED: ModelMigrationExclusions = new Set();

interface MachineRun {
  readonly phase: "moving" | "moved" | "undoing" | "undone";
  /** How many the phase's moves, or its undo, changed. */
  readonly count: number;
  readonly remaining: ReadonlyArray<ModelMigrationItemResult>;
  readonly error: string | null;
  /** Retrying makes another record, so undoing goes back through all of them. */
  readonly migrationIds: ReadonlyArray<ModelMigrationId>;
}

const EMPTY_RUN: MachineRun = {
  phase: "moving",
  count: 0,
  remaining: [],
  error: null,
  migrationIds: [],
};

const movedCount = ({ results }: ModelMigrationResult) =>
  results.filter(({ outcome }) => outcome === "moved").length;

const notMoved = ({ results }: ModelMigrationResult) =>
  results.filter(({ outcome }) => outcome !== "moved");

/** The newest version of `from` that any machine offers. */
function newestInFamily(
  machines: ReadonlyArray<ModelMigrationMachine>,
  from: ModelMigrationModel,
): ModelMigrationModel | null {
  const newest = newerModelInFamily(
    from.model,
    machines.flatMap(({ providers }) =>
      providers.flatMap(({ enabled, instanceId, models }) =>
        enabled && instanceId === from.instanceId ? models : [],
      ),
    ),
  );
  return newest === null ? null : { instanceId: from.instanceId, model: newest.slug };
}

/** Carries options over as the server does for its own items. */
function carryOnDevice(
  machines: ReadonlyArray<ModelMigrationMachine>,
  { from, to }: { readonly from: ModelMigrationModel; readonly to: ModelMigrationModel },
  selection: ModelSelection,
): ModelSelection {
  const find = ({ instanceId, model }: ModelMigrationModel) => {
    const provider = machines
      .flatMap(({ providers }) => providers)
      .find(
        (candidate) =>
          candidate.instanceId === instanceId &&
          candidate.models.some(({ slug }) => slug === model),
      );
    return {
      driver: provider?.driver,
      capabilities: provider?.models.find(({ slug }) => slug === model)?.capabilities,
    };
  };
  const target = find(to);
  return carryModelSelection({
    selection,
    to,
    driver: target.driver,
    fromCapabilities: find(from).capabilities,
    toCapabilities: target.capabilities,
  }).selection;
}

const machineLabels = (machines: ReadonlyArray<{ readonly label: string }>) =>
  machines.map(({ label }) => label).join(", ");

export function ModelMigrationDialog({ request }: { readonly request: ModelMigrationRequest }) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { deviceModels, machines, disconnected, readOnly } = useModelMigrationMachines();
  const usage = modelMigrationUsage({ deviceModels, machines });
  const [pickedFrom, setPickedFrom] = useState<ModelMigrationModel | null>(request.from ?? null);
  const [pickedTo, setPickedTo] = useState<ModelMigrationModel | null>(request.to ?? null);
  const [excludedByMachine, setExcludedByMachine] = useState<
    ReadonlyMap<EnvironmentId, ModelMigrationExclusions>
  >(new Map());
  const [moveDevice, setMoveDevice] = useState(true);
  const [runs, setRuns] = useState<ReadonlyMap<EnvironmentId, MachineRun> | null>(null);
  const [deviceMove, setDeviceMove] = useState<ReturnType<typeof moveDeviceModel> | null>(null);
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const quiet = { reportFailure: false };
  const apply = useAtomCommand(serverEnvironment.applyModelMigration, quiet);
  const undo = useAtomCommand(serverEnvironment.undoModelMigration, quiet);

  const offered = offeredModels(machines);
  const counts = new Map<string, NamedModel & { count: number }>();
  for (const { instanceId, model, count } of usage.flatMap((source) => source.usage)) {
    const id = modelMigrationModelId({ instanceId, model });
    const counted = counts.get(id);
    counts.set(id, {
      ...nameModel(offered, { instanceId, model }),
      count: (counted?.count ?? 0) + count,
    });
  }
  const used = [...counts.values()].sort((left, right) => right.count - left.count);
  const suggestions = [
    ...newerModelPrompts(usage).map((prompt) => prompt.from),
    ...used.map(({ model }) => model),
  ];
  const from =
    pickedFrom ??
    suggestions.find(
      ({ instanceId }) => request.instanceId === undefined || instanceId === request.instanceId,
    ) ??
    null;
  const to = pickedTo ?? (from === null ? null : newestInFamily(machines, from));
  const pair =
    from === null || to === null || modelMigrationModelId(from) === modelMigrationModelId(to)
      ? null
      : { from, to };

  const previews = useAtomValue(
    serverEnvironment.modelMigrationPreviewEverywhere({
      environmentIds: machines.map(({ environmentId }) => environmentId),
      input: pair,
    }),
  );
  const plans = previews.map(({ environmentId, result }) => {
    const preview = AsyncResult.getOrElse(result, () => null);
    const excluded = excludedByMachine.get(environmentId) ?? NOTHING_EXCLUDED;
    return {
      environmentId,
      label: machines.find((machine) => machine.environmentId === environmentId)?.label ?? "",
      excluded,
      preview: result._tag === "Failure" ? null : preview,
      error: result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
      chosen:
        result._tag === "Failure"
          ? 0
          : (preview?.items.filter((item) => !isModelMigrationItemExcluded(excluded, item))
              .length ?? 0),
    };
  });
  const loading = plans.some(({ error, preview }) => error === null && preview === null);
  const listed = plans.filter(
    ({ error, preview }) =>
      error !== null || (preview !== null && preview.items.length + preview.leftOut.length > 0),
  );
  const deviceTargets = new Set(
    plans.flatMap(({ environmentId, preview }) => (preview === null ? [] : [environmentId])),
  );
  const deviceCount = useComposerDraftStore((state) =>
    pair === null || deviceTargets.size === 0
      ? 0
      : countDeviceModelUses(state, { ...pair, environmentIds: deviceTargets }),
  );
  const total = plans.reduce((sum, { chosen }) => sum + chosen, 0) + (moveDevice ? deviceCount : 0);
  const busy = [...(runs?.values() ?? [])].some(
    ({ phase }) => phase === "moving" || phase === "undoing",
  );

  const refresh = (environmentId: EnvironmentId) => {
    registry.refresh(serverEnvironment.modelMigrationOverview({ environmentId, input: {} }));
    if (pair !== null) {
      registry.refresh(serverEnvironment.modelMigrationPreview({ environmentId, input: pair }));
    }
  };
  const refreshCounts = useEffectEvent(() => {
    for (const { environmentId } of machines) {
      registry.refresh(serverEnvironment.modelMigrationOverview({ environmentId, input: {} }));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the cached counts can be minutes old when the dialog opens
  useEffect(() => refreshCounts(), []);
  const updateRun = (environmentId: EnvironmentId, change: (run: MachineRun) => MachineRun) =>
    setRuns((current) => {
      const next = new Map(current);
      next.set(environmentId, change(next.get(environmentId) ?? EMPTY_RUN));
      return next;
    });
  const failureText = (failure: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const error = squashAtomCommandFailure(failure);
    return (
      (error instanceof Error ? errorDisplayMessage(error, m) : null) ??
      gt`The machine didn't respond. Check Recent moves before trying again.`
    );
  };

  const moveOn = async (environmentId: EnvironmentId, input: NonNullable<typeof pair>) => {
    updateRun(environmentId, (run) => ({ ...run, phase: "moving", error: null }));
    const exclude = [...(excludedByMachine.get(environmentId) ?? NOTHING_EXCLUDED)];
    const result = await apply({ environmentId, input: { ...input, exclude } });
    updateRun(environmentId, (run) =>
      result._tag === "Success"
        ? {
            phase: "moved",
            count: run.count + movedCount(result.value),
            remaining: notMoved(result.value),
            error: null,
            migrationIds:
              result.value.migrationId === null
                ? run.migrationIds
                : [...run.migrationIds, result.value.migrationId],
          }
        : { ...run, phase: "moved", error: failureText(result) },
    );
    refresh(environmentId);
    return result._tag === "Success";
  };

  const submit = async () => {
    if (inFlight.current || pair === null || loading || total === 0) return;
    inFlight.current = true;
    // Suggestions change once these have moved, and Retry must mean the same two models.
    setPickedFrom(pair.from);
    setPickedTo(pair.to);
    setRuns(new Map());
    const moved = await Promise.all(
      plans.map(async ({ chosen, environmentId, preview }) =>
        // A machine with nothing chosen still counts for its drafts.
        chosen === 0 ? preview !== null : moveOn(environmentId, pair),
      ),
    );
    if (moveDevice && deviceCount > 0) {
      const done = new Set(
        plans.flatMap(({ environmentId }, index) => (moved[index] ? [environmentId] : [])),
      );
      if (done.size > 0) {
        setDeviceMove(
          moveDeviceModel({ ...pair, environmentIds: done }, (selection) =>
            carryOnDevice(machines, pair, selection),
          ),
        );
      }
    }
    inFlight.current = false;
  };

  const undoOn = async (
    environmentId: EnvironmentId,
    migrationIds: ReadonlyArray<ModelMigrationId>,
  ) => {
    updateRun(environmentId, (run) => ({ ...run, phase: "undoing", error: null }));
    let count = 0;
    let error: string | null = null;
    const remaining: Array<ModelMigrationItemResult> = [];
    const left: Array<ModelMigrationId> = [];
    for (const migrationId of migrationIds.toReversed()) {
      const result = await undo({ environmentId, input: { migrationId } });
      if (result._tag === "Success") {
        count += movedCount(result.value);
        remaining.push(...notMoved(result.value));
        // An item changed since then has nothing left to undo.
        if (notMoved(result.value).some(({ outcome }) => outcome !== "changed")) {
          left.unshift(migrationId);
        }
      } else {
        error = failureText(result);
        left.unshift(migrationId);
      }
    }
    updateRun(environmentId, () => ({
      phase: "undone",
      count,
      remaining,
      error,
      migrationIds: left,
    }));
    refresh(environmentId);
  };

  const pickFrom = (next: string) => {
    const picked = counts.get(next);
    if (picked === undefined) return;
    setPickedFrom(picked.model);
    setPickedTo(null);
    setExcludedByMachine(new Map());
  };

  return (
    <Dialog open onOpenChange={(next) => !next && closeModelMigration()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Move everything to another model</T>
          </DialogTitle>
          {runs !== null ? null : (
            <DialogDescription>
              <T>
                Updates every thread, scheduled task, pending message, setting, and favorite using
                the selected model. Nothing starts running, and you can undo it.
              </T>
            </DialogDescription>
          )}
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {runs !== null ? (
              <div className="space-y-3" role="status">
                {[...runs].map(([environmentId, run]) => (
                  <MachineRunResult
                    key={environmentId}
                    label={
                      machines.find((machine) => machine.environmentId === environmentId)?.label ??
                      ""
                    }
                    run={run}
                    onRetry={pair === null ? undefined : () => void moveOn(environmentId, pair)}
                    onUndo={() => void undoOn(environmentId, run.migrationIds)}
                  />
                ))}
                {deviceMove === null ? null : (
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span>
                      {gt`${plural(
                        { count: deviceMove.count },
                        {
                          one: part`Moved ${{ count: deviceMove.count }} draft or last-used model on this device.`,
                          other: part`Moved ${{ count: deviceMove.count }} drafts and last-used models on this device.`,
                        },
                      )}`}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        deviceMove.undo();
                        setDeviceMove(null);
                      }}
                    >
                      <T>Undo</T>
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium">
                      {gt({ context: "label above the model being replaced" })`From`}
                    </span>
                    <CatalogCombobox
                      items={used.map(({ count, model, name, provider }) => ({
                        id: modelMigrationModelId(model),
                        name: gt`${plural(
                          { count },
                          {
                            one: part`${{ name }} · ${{ provider }} · ${{ count }} item`,
                            other: part`${{ name }} · ${{ provider }} · ${{ count }} items`,
                          },
                        )}`,
                      }))}
                      value={from === null ? "" : modelMigrationModelId(from)}
                      onChange={pickFrom}
                      label={gt`Model to move from`}
                      placeholder={gt`Choose a model`}
                      empty={<T>No models found</T>}
                      showIds={false}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium">
                      {gt({ context: "label above the model that replaces the old one" })`To`}
                    </span>
                    <CatalogCombobox
                      items={[...offered].flatMap(([id, { name, provider }]) =>
                        from !== null && id === modelMigrationModelId(from)
                          ? []
                          : [{ id, name: `${name} · ${provider}` }],
                      )}
                      value={to === null ? "" : modelMigrationModelId(to)}
                      onChange={(next) => setPickedTo(offered.get(next)?.model ?? null)}
                      label={gt`Model to move to`}
                      placeholder={gt`Choose a model`}
                      empty={<T>No models found</T>}
                      showIds={false}
                    />
                  </div>
                </div>
                {pair !== null && loading ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    {gt`Finding items using ${{ model: nameModel(offered, pair.from).name }}…`}
                  </p>
                ) : null}
                {pair !== null && !loading && listed.length === 0 && deviceCount === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {gt`Nothing uses ${{ model: nameModel(offered, pair.from).name }}.`}
                  </p>
                ) : null}
                {listed.map(({ environmentId, error, excluded, label, preview }) => (
                  <section key={environmentId} className="space-y-1.5" aria-label={label}>
                    <h3 dir="auto" className="truncate text-xs font-medium">
                      {label}
                    </h3>
                    {error !== null ? (
                      <p className="text-xs text-destructive wrap-anywhere">{error}</p>
                    ) : preview === null ? null : (
                      <ModelMigrationMachinePlan
                        preview={preview}
                        excluded={excluded}
                        onExcludedChange={(next) =>
                          setExcludedByMachine((current) =>
                            new Map(current).set(environmentId, next),
                          )
                        }
                      />
                    )}
                  </section>
                ))}
                {deviceCount > 0 ? (
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <Checkbox checked={moveDevice} onCheckedChange={setMoveDevice} />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block font-medium">
                        <T>Drafts and last-used models on this device</T>
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        <T>Other devices aren't changed.</T>
                      </span>
                    </span>
                  </label>
                ) : null}
                <RecentMoves machines={machines} offered={offered} onUndo={undoOn} />
              </>
            )}
            {disconnected.length > 0 ? (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {gt`Not connected (unchanged): ${{ machines: machineLabels(disconnected) }}`}
              </p>
            ) : null}
            {readOnly.length > 0 ? (
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {gt`No permission to change models: ${{ machines: machineLabels(readOnly) }}`}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" type="button" />}>
            {runs === null ? gt`Cancel` : gt`Done`}
          </DialogClose>
          {runs === null ? (
            <Button
              type="button"
              disabled={pair === null || loading || total === 0}
              onClick={() => void submit()}
            >
              {gt`${plural(
                { count: total },
                {
                  one: part`Move ${{ count: total }} item`,
                  other: part`Move ${{ count: total }} items`,
                },
              )}`}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setPickedFrom(null);
                setPickedTo(null);
                setExcludedByMachine(new Map());
                setRuns(null);
                setDeviceMove(null);
              }}
            >
              <T>Move from another model</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function MachineRunResult({
  label,
  run,
  onRetry,
  onUndo,
}: {
  readonly label: string;
  readonly run: MachineRun;
  readonly onRetry: (() => void) | undefined;
  readonly onUndo: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { count, error, migrationIds, phase, remaining } = run;
  const busy = phase === "moving" || phase === "undoing";
  return (
    <section className="space-y-1.5" aria-label={label}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0">
          <span dir="auto" className="block truncate font-medium">
            {label}
          </span>
          <span className="block text-xs text-muted-foreground">
            {phase === "moving"
              ? gt`Moving…`
              : phase === "undoing"
                ? gt`Undoing…`
                : phase === "undone"
                  ? gt`${plural(
                      { count },
                      {
                        one: part`Restored ${{ count }} item.`,
                        other: part`Restored ${{ count }} items.`,
                      },
                    )}`
                  : gt`${plural(
                      { count },
                      {
                        one: part`Moved ${{ count }} item.`,
                        other: part`Moved ${{ count }} items.`,
                      },
                    )}`}
          </span>
        </span>
        <span className="flex shrink-0 gap-2">
          {phase === "moved" &&
          onRetry !== undefined &&
          (error !== null || remaining.length > 0) ? (
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              <T>Try again</T>
            </Button>
          ) : null}
          {migrationIds.length > 0 ? (
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onUndo}>
              {phase === "undone" ? gt`Retry undo` : gt`Undo`}
            </Button>
          ) : null}
        </span>
      </div>
      {error === null ? null : <p className="text-xs text-destructive wrap-anywhere">{error}</p>}
      {remaining.length === 0 ? null : (
        <div className="space-y-1">
          <p className="text-xs">
            {gt`${plural(
              { count: remaining.length },
              {
                one: part`${{ count: remaining.length }} item wasn't moved:`,
                other: part`${{ count: remaining.length }} items weren't moved:`,
              },
            )}`}
          </p>
          <div className="overflow-hidden rounded-lg border">
            <ModelMigrationItemList
              items={remaining}
              rowHeight={44}
              renderItem={(item) => (
                <div className="flex h-11 flex-col justify-center px-3 text-xs">
                  <span dir="auto" className="truncate font-medium">
                    {modelMigrationItemTitle(item, m)}
                  </span>
                  <span className="truncate text-muted-foreground">{item.reason}</span>
                </div>
              )}
            />
          </div>
        </div>
      )}
    </section>
  );
}

function RecentMoves({
  machines,
  offered,
  onUndo,
}: {
  readonly machines: ReadonlyArray<ModelMigrationMachine>;
  readonly offered: ReadonlyMap<string, NamedModel>;
  readonly onUndo: (
    environmentId: EnvironmentId,
    migrationIds: ReadonlyArray<ModelMigrationId>,
  ) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const recent = machines
    .flatMap(({ environmentId, label, overview }) =>
      (overview?.recent ?? []).map((record) => ({ environmentId, label, record })),
    )
    .sort((left, right) => right.record.createdAt.localeCompare(left.record.createdAt));
  if (recent.length === 0) return null;
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-medium">
        <T>Recent moves</T>
      </h3>
      <ul className="max-h-40 divide-y overflow-y-auto rounded-lg border">
        {recent.map(({ environmentId, label, record }) => (
          <li
            key={record.migrationId}
            className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
          >
            <span className="min-w-0">
              <span className="block truncate font-medium">
                {gt`${{ from: nameModel(offered, record.from).name }} to ${{ to: nameModel(offered, record.to).name }}`}
              </span>
              <span className="block truncate text-muted-foreground">
                {gt`${plural(
                  { count: record.undoable },
                  {
                    one: part`${{ machine: label }} · ${{ time: formatDayAwareTimestamp(record.createdAt, timestampFormat, undefined, undefined, m) }} · ${{ count: record.undoable }} item`,
                    other: part`${{ machine: label }} · ${{ time: formatDayAwareTimestamp(record.createdAt, timestampFormat, undefined, undefined, m) }} · ${{ count: record.undoable }} items`,
                  },
                )}`}
              </span>
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void onUndo(environmentId, [record.migrationId])}
            >
              <T>Undo</T>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
