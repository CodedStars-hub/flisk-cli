// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Helpers shared by CLI tests. This folder is excluded from the build and the npm package.

export {
  expectBackendScaffold,
  expectServiceGitignore,
} from "./backend-language-scaffold.js";
export {
  BUILD_CONTEXT_COMPOSE,
  BUILD_CONTEXT_SERVICE_MANIFESTS,
  buildContextPlan,
  writeBuildContextServiceManifests,
} from "./build-context-compose.js";
export { cleanEnv } from "./clean-env.js";
export { runCompletionCommand } from "./completion.js";
export {
  type ComposeParityReport,
  compareConfigModels,
  composeConfigAvailable,
  composeConfigModel,
  composeConfigParity,
  MISSING_COMPOSE_MESSAGE,
  type ParityFinding,
} from "./compose-config.js";
export { captureExit, type ExitCapture, makeResource } from "./doubles.js";
export { installFakeContainerTools } from "./fake-container-tools.js";
export { installFakePrograms } from "./fake-programs.js";
export { freePort } from "./free-port.js";
export { git, singleCommitRepo } from "./git-repo.js";
export {
  expectGeneratedFile,
  expectPinnedHash,
  type GoldenFileExpectation,
  type GoldenHashCheck,
  goldenUpdate,
} from "./golden.js";
export { captureJsonCommand, type JsonCommandCapture } from "./json-command.js";
export { npxArgs } from "./npx-args.js";
export { type Envelope, parseEnvelope } from "./parse-envelope.js";
export {
  projectConfig,
  projectJsonPath,
  readProjectConfig,
  writeProjectConfig,
} from "./project-config.js";
export {
  RANGED_COMPOSE,
  RANGED_SERVICE_MANIFESTS,
  rangedPlan,
  writeRangedServiceManifests,
} from "./ranged-compose.js";
export { type FliskRunOptions, type FliskRunResult, fliskBin, runFlisk } from "./run-flisk.js";
export { type InProcessRun, runCommandInProcess } from "./run-in-process.js";
export { fakeSpawn, type SpawnOutcome } from "./spawn-double.js";
export {
  engineFile,
  evaluateStarlark,
  resolveTiltAvailability,
  type StarlarkOptions,
  type StarlarkRun,
  tiltAvailable,
} from "./starlark.js";
export {
  createTempDir,
  createTempProject,
  projectJsonFixture,
  type ServiceSpec,
  type TempProjectSpec,
  validProjectJson,
} from "./temp-project.js";
export { ttyStreams } from "./tty-streams.js";
