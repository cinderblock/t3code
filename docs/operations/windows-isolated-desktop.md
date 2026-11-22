# Testing a desktop build off-screen on Windows (fork)

How to run a real T3 Code desktop (Electron) instance for an end-to-end test on the
developer's Windows machine without touching the live app, its data, or the screen.

## Build in a throwaway worktree

The live desktop app runs straight out of the main checkout (`vp run start:desktop` loads
`apps/desktop/dist-electron/main.cjs` and `apps/server/dist/bin.mjs`). Don't build a test
build there. Build in a throwaway worktree instead:

```sh
git worktree add --detach ../t3code-<name>
cd ../t3code-<name>
CI=true vp i && vp run build:desktop
```

The worktree install may skip the Electron binary. Reuse the main checkout's
`node_modules/.pnpm/electron@<ver>*/node_modules/electron/dist/electron.exe` (read-only).
Remove the worktree when done.

## Isolate its state

Isolation needs all three of these pointed at scratch directories:

- `T3CODE_HOME`
- `--user-data-dir`
- `APPDATA`

The app derives its userData path from `APPDATA` and ignores `--user-data-dir`. Without
`APPDATA`, the instance hits the live app's single-instance lock and exits. Don't use
`apps/desktop/scripts/start-electron.mjs` for this: it pins the real `%APPDATA%\t3code`.

## Keep it off the screen

Launch it on a hidden desktop: `CreateDesktop`, then `CreateProcess` with
`STARTUPINFO.lpDesktop = "WinSta0\<name>"` (PowerShell `Add-Type`). Wrap the command in
`cmd /c ... > log 2>&1` and keep the launcher alive until the child exits.

## Drive it

- `--inspect=<port>` for the main process (`process.mainModule.require('electron')`).
- `--remote-debugging-port=<port>` for the renderer. `Runtime.evaluate` works, and
  `Page.captureScreenshot` works on the hidden desktop.

Desktop builds have no `Replay (dev)` provider. For a fake agent, register an
`acpRegistry` local instance that points at a wrapper which sets `T3_ACP_PROMPT_DELAY_MS`
and imports `apps/server/scripts/acp-mock-agent.ts`. That delay ignores Stop.
