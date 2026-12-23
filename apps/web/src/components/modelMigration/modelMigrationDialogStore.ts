import type { ModelMigrationModel, ProviderInstanceId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface ModelMigrationRequest {
  readonly from?: ModelMigrationModel;
  readonly to?: ModelMigrationModel;
  /** Suggests a model of this provider when `from` is not given. */
  readonly instanceId?: ProviderInstanceId;
}

export const modelMigrationRequestAtom = Atom.make<ModelMigrationRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("model-migration:request"),
);

export function openModelMigration(request: ModelMigrationRequest = {}): void {
  appAtomRegistry.set(modelMigrationRequestAtom, request);
}

export function closeModelMigration(): void {
  appAtomRegistry.set(modelMigrationRequestAtom, null);
}
