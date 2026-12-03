import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));

export const workspaceRoot = resolve(scriptDirectory, "../../..");
export const buildRoot = resolve(
  process.env.DSH_FORGE_BUILD_ROOT ?? join(workspaceRoot, "code", "dsh-forge-workbench-build"),
);
export const releaseRoot = resolve(
  process.env.DSH_FORGE_RELEASE_ROOT ?? join(buildRoot, "release"),
);
export const cacheRoot = join(buildRoot, "build-cache");
export const toolsRoot = join(buildRoot, "build-tools");
export const evidenceRoot = join(
  workspaceRoot,
  "code",
  "dsh-forge-workbench-design",
  "分析",
  "证据",
);
export const nodeExecutable = join(
  toolsRoot,
  "node-v24.22.3-win-x64",
  "node.exe",
);
