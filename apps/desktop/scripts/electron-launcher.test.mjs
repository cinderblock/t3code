import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeOS from "node:os";

import { assert, it } from "vite-plus/test";

import { devAppPattern } from "./dev-app-cleanup.ts";
import { withoutPackageRunnerEnvironment } from "./package-runner-environment.mjs";
import { makeDevelopmentEnvironmentScript } from "./electron-launcher.mjs";

it
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native pgrep is unavailable on Windows.
  .skipIf(NodeOS.platform() === "win32")
  .each([
    "/tmp/t3-feature.one/apps/desktop",
    "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
  ])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  const pattern = devAppPattern(desktopDir);
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  const children = [];
  try {
    for (const args of argvCases) {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "process.send('ready'); setInterval(() => {}, 1000)", "--", ...args],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      children.push(child);
      await Promise.race([
        NodeEvents.once(child, "message"),
        NodeEvents.once(child, "exit").then(() => {
          throw new Error("Fixture exited before readiness");
        }),
      ]);
    }
    // Use the native ERE engine, but never execute the launcher's signal-producing command.
    const result = NodeChildProcess.spawnSync(
      "pgrep",
      ["-P", String(process.pid), "-f", "--", pattern],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const matches = result.stdout.trim().split(/\s+/).map(Number);
    assert.sameMembers(
      matches,
      children.slice(0, 2).map((child) => child.pid),
    );
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = NodeEvents.once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  }
});

it("launches the app without the package runner's bins and lifecycle variables", () => {
  const env = withoutPackageRunnerEnvironment(
    {
      Path: [
        "C:\\repo\\apps\\desktop\\node_modules\\.bin",
        "C:\\Repo\\Node_Modules\\.bin\\",
        "C:\\vp\\pnpm\\bin",
        "C:\\Program Files\\WinGet\\Links",
      ].join(";"),
      npm_execpath: "C:\\vp\\pnpm\\bin\\pnpm.exe",
      npm_config_user_agent: "pnpm",
      npm_config_registry: "https://registry.example/",
      npm_package_name: "@t3tools/desktop",
      VP_RUN: "1",
      VP_HOME: "C:\\vp",
    },
    "win32",
  );
  assert.deepEqual(env, {
    Path: "C:\\Program Files\\WinGet\\Links",
    npm_config_registry: "https://registry.example/",
    VP_HOME: "C:\\vp",
  });
});

it("dev environment script carries the desktop user data override into link cold starts", () => {
  const script = makeDevelopmentEnvironmentScript({
    VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
    T3CODE_DESKTOP_USER_DATA_DIR: "/tmp/side-by-side-profile",
  });
  assert.include(
    script,
    `if [ -z "\${T3CODE_DESKTOP_USER_DATA_DIR:-}" ]; then export T3CODE_DESKTOP_USER_DATA_DIR='/tmp/side-by-side-profile'; fi`,
  );
});
