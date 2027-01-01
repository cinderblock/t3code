import "./browserPolyfills";
import "./i18n/initializeI18n";
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { trackKeyboardLayout } from "@t3tools/shared/keyboardLayout";
import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./cloud/publicConfig";
import { isElectron } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { preloadConnectOnboardingDialog } from "./components/cloud/ConnectOnboardingDialogHost";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";

const stopTrackingKeyboardLayout = trackKeyboardLayout();
import.meta.hot?.dispose(stopTrackingKeyboardLayout);

// Forward renderer-side errors to a desktop log file (main.ts writes ~/.t3/{dev,userdata}/logs/renderer.log).
// No-op outside Electron, or if the preload didn't expose __t3CrashLog.
declare global {
  interface Window {
    __t3CrashLog?: {
      send: (payload: { level: string; source: string; message: string; stack?: string }) => void;
    };
  }
}
{
  const bridge = window.__t3CrashLog;
  if (bridge) {
    const errorStack = (value: unknown): string | undefined =>
      value instanceof Error && typeof value.stack === "string" ? value.stack : undefined;
    let inSend = false;
    const safeSend = (payload: Parameters<typeof bridge.send>[0]) => {
      if (inSend) return;
      inSend = true;
      try {
        bridge.send(payload);
      } finally {
        inSend = false;
      }
    };
    // Only uncaught failures: console output is not forwarded, since it would carry
    // whatever the app logged verbatim and bypass the log redaction main.ts applies.
    window.addEventListener("error", (event) => {
      const stack = errorStack(event.error);
      safeSend({
        level: "error",
        source: "window.onerror",
        // oxlint-disable-next-line t3code/no-untranslated-copy -- crash-log text, not shown in the UI
        message: event.message ?? "unknown error",
        ...(stack !== undefined ? { stack } : {}),
      });
    });
    window.addEventListener("unhandledrejection", (event) => {
      const reason = event.reason;
      const stack = errorStack(reason);
      safeSend({
        level: "error",
        source: "unhandledrejection",
        message: reason instanceof Error ? reason.message : String(reason),
        ...(stack !== undefined ? { stack } : {}),
      });
    });
  }
}

const router = startAppServices();

const cloudConfig = resolveCloudPublicConfig();
const { clerkPublishableKey } = cloudConfig;

const app = <AppRoot router={router} />;

// Split by runtime to keep Clerk out of local startup and clerk-js out of browser builds.
const managedAuthShellModule = hasCloudPublicConfig(cloudConfig)
  ? isElectron
    ? import("./components/clerk/ElectronManagedAuthShell")
    : import("./components/clerk/BrowserManagedAuthShell")
  : null;

const initialRouteLoad = router.load();
if (isElectron) {
  // Preload the /_chat route chunk while Electron's root auth check waits on the local server.
  const chatRoute = router.routesById["/_chat"];
  const { matchedRoutes } = router.getMatchedRoutes(router.state.location.pathname);
  if (matchedRoutes.includes(chatRoute)) {
    void router.loadRouteChunk(chatRoute)?.catch(() => undefined);
  }
}

export const startup = Promise.all([
  managedAuthShellModule?.then((module) => module.default) ?? null,
  hasCloudPublicConfig(cloudConfig)
    ? preloadConnectOnboardingDialog().catch(() => undefined)
    : null,
  // Chained so settings have usually hydrated; English resolves without a chunk load.
  initialRouteLoad.then(whenLocaleReady),
])
  .then(([ManagedAuthShell]) => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    if (chunkLoadState.reloadScheduled) return;
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        {ManagedAuthShell && clerkPublishableKey ? (
          <ManagedAuthShell publishableKey={clerkPublishableKey}>{app}</ManagedAuthShell>
        ) : (
          app
        )}
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) return;
    throw error;
  });
