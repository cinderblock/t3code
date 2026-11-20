/**
 * Pure pieces of `scripts/pack-server-tarball.ts`: the tarball's manifest and its install root's
 * overrides. Mirrors `apps/server/scripts/cli.ts publish` minus the pnpm-only parts.
 */
import { resolveCatalogDependencies } from "./resolve-catalog.ts";

export interface ServerPackageJson {
  readonly name: string;
  readonly version: string;
  readonly repository?: unknown;
  readonly bin?: unknown;
  readonly type?: string;
  readonly engines?: Record<string, string>;
  readonly files?: ReadonlyArray<string>;
  readonly dependencies?: Record<string, string>;
}

/**
 * Runtime dependencies only, with `catalog:` specs resolved: `workspace:*` devDependencies cannot
 * resolve outside the monorepo, and npm refuses to pack pnpm's `a>b` override selectors.
 */
export function buildTarballManifest(
  serverPackage: ServerPackageJson,
  catalog: Record<string, string>,
): Record<string, unknown> {
  return {
    name: serverPackage.name,
    version: serverPackage.version,
    ...(serverPackage.repository !== undefined ? { repository: serverPackage.repository } : {}),
    ...(serverPackage.bin !== undefined ? { bin: serverPackage.bin } : {}),
    ...(serverPackage.type !== undefined ? { type: serverPackage.type } : {}),
    ...(serverPackage.engines !== undefined ? { engines: serverPackage.engines } : {}),
    ...(serverPackage.files !== undefined ? { files: serverPackage.files } : {}),
    dependencies: resolveCatalogDependencies(
      serverPackage.dependencies ?? {},
      catalog,
      "apps/server",
    ),
  };
}

/**
 * Overrides for the install root, the only place npm honours them. Without the pins, Effect's
 * floating transitive packages make npm loop resolving `effect`. pnpm-only forms are dropped.
 */
export function npmRootOverrides(
  workspaceOverrides: Record<string, string>,
  catalog: Record<string, string>,
): Record<string, string> {
  const plain = Object.fromEntries(
    Object.entries(workspaceOverrides).filter(
      ([name, spec]) =>
        !name.includes(">") && typeof spec === "string" && spec !== "-" && !spec.startsWith("npm:"),
    ),
  );
  return resolveCatalogDependencies(plain, catalog, "pnpm-workspace overrides");
}
