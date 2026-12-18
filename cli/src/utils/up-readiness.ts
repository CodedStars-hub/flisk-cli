// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

export { findStaleDisabledResources } from "./doctor-runtime.js";
export type { HealthProbeDetail, ReadinessResult } from "./up-readiness/evaluate.js";
export {
  checkExpectedResources,
  evaluateTiltReadiness,
  findBuildingResourceNames,
  findPendingResourceNames,
  getDisabledHealthResourceNames,
  getOptionalHealthResourceNames,
  healthProbeCannotRun,
  healthProbeDetail,
  isAdvisoryResource,
  onlyEnabledResources,
  withHealthProbeDetails,
} from "./up-readiness/evaluate.js";
export {
  formatTail,
  tiltGetSession,
  tiltGetUiResources,
  tiltResourceLogs,
} from "./up-readiness/format.js";
export {
  configuredReadyTimeoutFromEnv,
  DEFAULT_FAILURE_GRACE_MS,
  DEFAULT_READY_TIMEOUT_MS,
  failureGraceFromEnv,
  nativeReadyTimeoutMs,
  readyTimeoutFromEnv,
  trackFailingSince,
  withinFailureGrace,
} from "./up-readiness/grace.js";
export { waitForTiltResourcesReady } from "./up-readiness/wait.js";
