/** Filesystem and source-scan helpers shared by the doctor check modules. */
export declare const EXEC_TIMEOUT_MS = 10000;
export { HEALTH_SOURCE_EXTENSIONS, SKIPPED_DIRS, SOURCE_EXTENSIONS, TEST_DIRECTORY_SEGMENTS, TEST_FILE, } from "../source-scan.js";
export declare const COMMENT_LINE: RegExp;
export declare function projectName(projectRoot: string): string | undefined;
/** Reads one file with a throwaway scan; checks that run together should share a scan instead (see `source-scan.ts`). */
export declare function readText(path: string): string | undefined;
/** Lists source files with a throwaway scan; checks that run together should share a scan instead. */
export declare function listSourceFiles(dir: string): string[];
