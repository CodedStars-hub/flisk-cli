import { Command } from "commander";
import { withTrailingSlash } from "../utils/service-urls.js";
export { withTrailingSlash };
/** One warning a status check produced. `kind` tells the summaries below which check failed. */
export interface ServiceStatusWarning {
    kind: "http" | "port" | "docker";
    /** The warning text without the leading ⚠️, so it can also ride in the `--json` warnings array. */
    message: string;
}
export declare function determineDefaultDomain(dockerUp?: boolean, report?: (message: string) => void, projectRoot?: string | null, runningLabels?: readonly string[]): string;
export declare function checkServiceStatus(serviceName: string, _port?: number, url?: string, report?: (warning: ServiceStatusWarning) => void, runningContainers?: readonly string[]): Promise<"running" | "stopped" | "unknown">;
/**
 * The names of the running containers, read with one `docker ps` per `networks` run. Null when the daemon does not answer:
 * every per-service Docker lookup would fail the same way, so the run skips them behind a single warning.
 */
export interface RunningContainer {
    name: string;
    labels: string;
}
export declare function listRunningContainers(): Promise<RunningContainer[] | null>;
export declare const networksCommand: Command;
