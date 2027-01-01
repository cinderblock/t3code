/**
 * Decides whether a preview-panel navigation should leave for the system browser. Pure and free of
 * Electron imports so it is testable; the renderer pushes down the resolved preference.
 */
import type { PreviewExternalLinkBehavior } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";

import { parseSafeExternalUrl } from "../electron/ElectronShell.ts";

export interface ExternalNavigationInput {
  readonly behavior: PreviewExternalLinkBehavior;
  /** The URL the tab is currently showing. May be "" or "about:blank". */
  readonly currentUrl: string;
  /** The URL the page wants to navigate to. */
  readonly navigationUrl: string;
}

/**
 * `Some(href)` to hand the navigation to the system browser. Stays in-panel when the behavior is
 * `in-app`, the target isn't http(s) (no arbitrary schemes to `shell.openExternal`), the tab has no
 * http(s) page yet (else a fresh tab's first load leaves the panel empty), or the origin is unchanged.
 */
// `parseSafeExternalUrl` also admits editor schemes such as `vscode:`; a guest page must not reach them.
const isHttpUrl = (url: string) => /^https?:/i.test(url);

export function externalNavigationTarget(input: ExternalNavigationInput): Option.Option<string> {
  if (input.behavior !== "system-browser") return Option.none();

  const target = parseSafeExternalUrl(input.navigationUrl).pipe(Option.filter(isHttpUrl));
  if (Option.isNone(target)) return Option.none();

  const current = parseSafeExternalUrl(input.currentUrl).pipe(Option.filter(isHttpUrl));
  if (Option.isNone(current)) return Option.none();

  return new URL(current.value).origin === new URL(target.value).origin ? Option.none() : target;
}
