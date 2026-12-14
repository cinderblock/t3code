// `vp run` (and pnpm under it) prepends every node_modules/.bin on the way to the script and sets
// lifecycle variables. The app would hand all of that to agents and terminals, where a dev
// dependency's bin shadows the user's own tool: on Windows the Linux Cursor SDK's `rg` shim
// made every agent `rg` open the "how do you want to open this file" dialog.
const RUNNER_VARIABLES = new Set([
  "INIT_CWD",
  "PNPM_SCRIPT_SRC_DIR",
  "VP_CLI_BIN",
  "VP_PATH_INJECTED_TOOLS",
  "VP_RAW_SUBCOMMAND",
  "VP_RUN",
  "VP_USER_AGENT",
  "npm_command",
  "npm_config_user_agent",
  "npm_execpath",
  "npm_node_execpath",
]);
const RUNNER_VARIABLE_PREFIXES = ["npm_lifecycle_", "npm_package_"];

function isRunnerVariable(name) {
  return (
    RUNNER_VARIABLES.has(name) || RUNNER_VARIABLE_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

function normalizeDirectory(entry, windows) {
  const slashed = entry.replaceAll("\\", "/").replace(/\/+$/, "");
  return windows ? slashed.toLowerCase() : slashed;
}

/** The environment the app would have had if started outside a package script. */
export function withoutPackageRunnerEnvironment(env, platform) {
  const windows = platform === "win32";
  const runnerBinDirectory =
    env.npm_execpath === undefined
      ? undefined
      : normalizeDirectory(env.npm_execpath.replace(/[\\/][^\\/]*$/, ""), windows);
  const isRunnerPathEntry = (entry) => {
    const directory = normalizeDirectory(entry, windows);
    return directory.endsWith("/node_modules/.bin") || directory === runnerBinDirectory;
  };

  const result = {};
  for (const [name, value] of Object.entries(env)) {
    if (isRunnerVariable(name)) continue;
    // Windows keeps one PATH whatever its case; spreading process.env keeps the original key.
    if (value !== undefined && (windows ? name.toUpperCase() === "PATH" : name === "PATH")) {
      const delimiter = windows ? ";" : ":";
      result[name] = value
        .split(delimiter)
        .filter((entry) => !isRunnerPathEntry(entry))
        .join(delimiter);
      continue;
    }
    result[name] = value;
  }
  return result;
}
