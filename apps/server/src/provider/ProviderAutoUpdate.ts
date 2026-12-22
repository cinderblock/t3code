import type { ProviderDriverKind, ServerProvider } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as KeepAwake from "../background/KeepAwake.ts";
import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import { workLease } from "./providerMaintenanceCommandCoordinator.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const DAY_MS = 86_400_000;

/** Per installation: its latest release, when it may next be installed, and attempts so far. */
export type SeenReleases = Map<string, { version: string; installAt: number; attempts: number }>;

const SeenReleasesFile = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({ version: Schema.String, installAt: Schema.Number, attempts: Schema.Number }),
  ),
);
const decodeSeenReleases = Schema.decodeUnknownEffect(SeenReleasesFile);
const encodeSeenReleases = Schema.encodeEffect(SeenReleasesFile);

/** Kept on disk, or a server restarted daily would start every release's day again and install none. */
export const openSeenReleases = Effect.fn("ProviderAutoUpdate.openSeenReleases")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stored = yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeSeenReleases),
    Effect.catchIf(
      (error) => error._tag === "PlatformError" && error.reason._tag === "NotFound",
      () => Effect.succeed({}),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read provider auto-update state", { filePath, cause }).pipe(
        Effect.as({}),
      ),
    ),
  );
  const seen: SeenReleases = new Map(Object.entries(stored));
  let saved = yield* encodeSeenReleases(Object.fromEntries(seen));
  const save = Effect.gen(function* () {
    const contents = yield* encodeSeenReleases(Object.fromEntries(seen));
    if (contents === saved) return;
    yield* writeFileStringAtomically({ filePath, contents });
    saved = contents;
  });
  return { seen, save };
});

/**
 * Installs each due release whose provider has no agent working, whatever other providers are
 * doing. `providers` is what to look at: a refresh finds new releases, the published list is cheap.
 */
export const sweep = Effect.fn("ProviderAutoUpdate.sweep")(function* (
  providers: Effect.Effect<ReadonlyArray<ServerProvider>>,
  seen: SeenReleases,
) {
  const settings = yield* Settings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const isEnabled = settings.getSettings.pipe(
    Effect.map((current) => current.autoUpdateProviders && current.enableProviderUpdateChecks),
    Effect.orElseSucceed(() => false),
  );
  // Instances of one driver can share a CLI, so work on any of them counts.
  const isEligible = Effect.fnUntraced(
    function* (driver: ProviderDriverKind) {
      if (!(yield* isEnabled)) return false;
      const instances = (yield* registry.getProviders).filter((p) => p.driver === driver);
      return !(yield* KeepAwake.instancesHaveWork(instances.map((p) => p.instanceId)));
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orElseSucceed(() => false),
  );
  if (!(yield* isEnabled)) return;
  const runner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const now = yield* Clock.currentTimeMillis;
  const skippedInstallations = new Set<string>();
  for (const { instanceId } of yield* providers) {
    // Re-read: an update's result lands on every instance sharing its installation.
    const next = (yield* registry.getProviders).find((p) => p.instanceId === instanceId);
    const latest = next?.versionAdvisory?.latestVersion;
    const compatibility = next?.compatibilityAdvisory?.latestVersionStatus;
    if (
      !next?.enabled ||
      next.versionAdvisory?.status !== "behind_latest" ||
      !next.versionAdvisory.canUpdate ||
      !latest
    )
      continue;
    // Accounts sharing one CLI share its record; separate CLIs of one provider each have their own.
    const installation =
      ProviderMaintenanceRunner.installationTargetKey(
        next.driver,
        yield* registry.getProviderMaintenanceCapabilitiesForInstance(instanceId, next.driver),
      ) ?? instanceId;
    if (compatibility === "broken" || compatibility === "unsupported") {
      seen.delete(installation);
      continue;
    }
    if (skippedInstallations.has(installation)) continue;
    // Compatibility ranges are open-ended, so a release must stay the latest for a day before it
    // is installed: one pulled or marked broken in that time never is. Whenever the latest release
    // changes, or comes back, its day starts again. A failed install is retried once, a day later.
    let release = seen.get(installation);
    // A wait longer than a day was saved before the clock was set back.
    if (release?.version !== latest || release.installAt > now + DAY_MS) {
      release = { version: latest, installAt: now + DAY_MS, attempts: 0 };
      seen.set(installation, release);
    }
    if (now < release.installAt || release.attempts >= 2) continue;
    if (!(yield* isEligible(next.driver))) continue;
    const finishedAt = next.updateState?.finishedAt;
    yield* runner
      .updateProvider({
        provider: next.driver,
        instanceId,
        dropIfBusy: true,
        // Only the release that waited out its day. An installer that names no version before
        // installing is trusted with the one checked here.
        canStart: (version) =>
          version === null || version.replace(/^v/, "") === latest.replace(/^v/, "")
            ? isEligible(next.driver)
            : Effect.succeed(false),
      })
      .pipe(Effect.ignore);
    // A dropped update puts back the state it replaced, so only a finished attempt counts.
    const after = (yield* registry.getProviders).find((p) => p.instanceId === instanceId);
    if (after?.updateState?.finishedAt !== finishedAt) {
      release.attempts += 1;
      release.installAt = now + DAY_MS;
    } else {
      skippedInstallations.add(installation);
    }
  }
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    // Every server publishes its work, whether or not its own automatic updates are on.
    yield* KeepAwake.holdWhileWanted(
      yield* KeepAwake.activeWork(KeepAwake.hasProviderWork),
      // A lost lease is taken again at once; a lock directory that cannot be used is retried slowly.
      Effect.scoped(Effect.flatMap(workLease(), ({ lost }) => lost)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not hold provider work lease", { cause }).pipe(
            Effect.andThen(Effect.sleep("1 minute")),
          ),
        ),
        Effect.forever,
      ),
    ).pipe(forkParked);
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const { seen, save } = yield* openSeenReleases(
      path.join(stateDir, "provider-auto-update.json"),
    );
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const pass = (providers: Effect.Effect<ReadonlyArray<ServerProvider>>) =>
      sweep(providers, seen).pipe(
        Effect.ensuring(
          save.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not save provider auto-update state", { cause }),
            ),
          ),
        ),
        Effect.catchCause((cause) => Effect.logWarning("Provider auto-update failed", { cause })),
      );
    // The first pass waits out startup's provider probes. New releases are looked for every 30
    // minutes; one already due is tried every minute, since a busy provider is rarely idle for long.
    yield* Effect.sleep("5 minutes").pipe(
      Effect.andThen(
        pass(registry.refresh()).pipe(
          Effect.andThen(
            pass(registry.getProviders).pipe(
              Effect.delay("1 minute"),
              Effect.repeat({ times: 29 }),
            ),
          ),
          Effect.forever,
        ),
      ),
      forkParked,
    );
  }),
);
