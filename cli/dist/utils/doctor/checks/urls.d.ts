import type { CheckResult } from "../../../types/index.js";
import { type DoctorSourceScan } from "../source-scan.js";
export declare function checkServiceUrlPorts(projectRoot?: string): CheckResult;
export declare function checkFrontendBackendUrls(projectRoot?: string, scan?: DoctorSourceScan): CheckResult;
