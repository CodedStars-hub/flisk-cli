import type { CheckResult } from "../types/index.js";
import { parsePublishedPortHolders } from "./doctor-runtime.js";
export declare function loopbackAddresses(addresses: string[]): boolean;
export declare function parseExcludedPortRanges(output: string): Array<[number, number]>;
export declare function findExternallyOccupiedPorts(occupied: number[], dockerHolders: ReturnType<typeof parsePublishedPortHolders>, projectName: string): number[];
export declare function checkWindowsRuntimeTools(): CheckResult;
/** The Docker container-mode finding for one `docker info --format {{.OSType}}` answer. */
export declare function dockerModeResult(osType: string): CheckResult;
/**
 * Read the Docker container mode without blocking the event loop. The caller starts this together
 * with the host probes, so a hung daemon costs one timeout for the whole run (#863).
 */
export declare function checkWindowsDockerMode(): Promise<CheckResult>;
export declare function checkWindowsHostConfiguration(): Promise<CheckResult>;
