import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { desktopDir, resolveElectronLaunchCommand } from "./electron-launcher.mjs";
import { withoutPackageRunnerEnvironment } from "./package-runner-environment.mjs";

// Pin Electron's userData dir to the app's runtime location (<appData>/t3code, or t3code-dev).
// Unpackaged Electron otherwise binds the os_crypt/safeStorage key under %APPDATA%\Electron before
// setPath("userData") runs, and then can't decrypt the saved environments the installed app wrote.
function resolveUserDataDir() {
  const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
  const name = isDevelopment ? "t3code-dev" : "t3code";
  const home = NodeOS.homedir();
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher script has no Effect runtime.
  if (process.platform === "win32") {
    return NodePath.join(process.env.APPDATA ?? NodePath.join(home, "AppData", "Roaming"), name);
  }
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher script has no Effect runtime.
  if (process.platform === "darwin") {
    return NodePath.join(home, "Library", "Application Support", name);
  }
  return NodePath.join(process.env.XDG_CONFIG_HOME ?? NodePath.join(home, ".config"), name);
}
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-browser-secret.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-apple-speech.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-mac-modifier-pair.ts")],
  { stdio: "inherit" },
);

// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher script has no Effect runtime.
const childEnv = withoutPackageRunnerEnvironment(process.env, process.platform);
delete childEnv.ELECTRON_RUN_AS_NODE;

const electronCommand = resolveElectronLaunchCommand([
  `--user-data-dir=${resolveUserDataDir()}`,
  ...process.argv.slice(2),
  "dist-electron/main.cjs",
]);
const child = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
  stdio: "inherit",
  cwd: desktopDir,
  env: childEnv,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
