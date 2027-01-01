import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ModelMigrationModel,
  ModelMigrationOverviewResult,
} from "@t3tools/contracts/modelMigration";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useComposerDraftStore } from "~/composerDraftStore";

import { deriveProviderInstanceEntries } from "~/providerInstances";
import { useEnvironmentProvidersIgnoringCheckedAt, useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { listDeviceModels } from "./deviceModelMigration";

export const modelMigrationModelId = ({ instanceId, model }: ModelMigrationModel) =>
  JSON.stringify([instanceId, model]);

export interface ModelMigrationMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** Null until it answers. */
  readonly overview: ModelMigrationOverviewResult | null;
}

/** The connected machines whose models this app may change, and the ones it has to leave. */
export function useModelMigrationMachines() {
  const { environments } = useEnvironments();
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
  const settings = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const operate = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const connected = environments.filter(({ connection }) => connection.phase === "connected");
  const writable = connected.filter(
    ({ environmentId }) => settings.has(environmentId) && operate.has(environmentId),
  );
  const overviews = useAtomValue(
    serverEnvironment.modelMigrationOverviewEverywhere({
      environmentIds: writable.map(({ environmentId }) => environmentId),
    }),
  );
  // A string, so typing in a draft renders nothing here.
  const deviceModels = useComposerDraftStore((state) =>
    JSON.stringify(
      listDeviceModels(state, new Set(writable.map(({ environmentId }) => environmentId))),
    ),
  );
  return {
    /** Drafts and last-used models in this browser, once per use. */
    deviceModels: JSON.parse(deviceModels) as ReadonlyArray<ModelMigrationModel>,
    machines: writable.map(({ environmentId, label }, index): ModelMigrationMachine => ({
      environmentId,
      label,
      providers: providers.get(environmentId) ?? [],
      overview: AsyncResult.getOrElse(overviews[index]!.result, () => null),
    })),
    disconnected: environments.filter((environment) => !connected.includes(environment)),
    readOnly: connected.filter((environment) => !writable.includes(environment)),
  };
}

/** What `newerModelPrompts` reads: each machine's own uses, and this browser's. */
export const modelMigrationUsage = ({
  deviceModels,
  machines,
}: Pick<ReturnType<typeof useModelMigrationMachines>, "deviceModels" | "machines">) => [
  ...machines.map(({ overview, providers }) => ({ usage: overview?.usage ?? [], providers })),
  {
    usage: deviceModels.map((model) => ({ ...model, count: 1 })),
    providers: machines.flatMap(({ providers }) => providers),
  },
];

export interface NamedModel {
  readonly model: ModelMigrationModel;
  readonly name: string;
  readonly provider: string;
}

/** Every model the machines' enabled providers offer, by `modelMigrationModelId`. */
export function offeredModels(machines: ReadonlyArray<ModelMigrationMachine>) {
  const offered = new Map<string, NamedModel>();
  for (const { enabled, instanceId, displayName, models } of machines.flatMap(({ providers }) =>
    deriveProviderInstanceEntries(providers),
  )) {
    if (!enabled) continue;
    for (const { slug, name } of models) {
      const model = { instanceId, model: slug };
      const id = modelMigrationModelId(model);
      if (!offered.has(id)) offered.set(id, { model, name, provider: displayName });
    }
  }
  return offered;
}

/** A model no provider lists any more goes by its id. */
export const nameModel = (
  offered: ReadonlyMap<string, NamedModel>,
  model: ModelMigrationModel,
): NamedModel =>
  offered.get(modelMigrationModelId(model)) ?? {
    model,
    name: model.model,
    provider: model.instanceId,
  };
