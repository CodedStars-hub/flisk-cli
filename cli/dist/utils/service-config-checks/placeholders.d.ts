import type { CheckResult, DiscoveredResource } from "../../types/index.js";
/**
 * Flags literal `${VAR}` / `${VAR:-default}` placeholders left in `service.json` or `job.json`
 * (`image`, `command`, `args`, `container.command`, `container.entrypoint`) when the referenced
 * variable is not set in `.env` or `secrets.generate` (#589). Escaped `$$` literals and `env`
 * references (handled by `unsetEnvReferences`) are preserved.
 */
export declare function checkUnresolvedPlaceholders(projectRoot?: string, resources?: DiscoveredResource[], env?: NodeJS.ProcessEnv): CheckResult;
