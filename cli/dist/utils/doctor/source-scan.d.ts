/**
 * The one source-tree scan every doctor check shares (#879).
 *
 * A scan is created explicitly for one doctor run and dropped when the run
 * ends: directory listings and file contents are memoised only inside it, so
 * a backend `src/` file is listed and read at most once even though the
 * health-route, migration and frontend-URL checks all look at it. There is
 * no module-level cache, so a later run (or a test) always re-reads the disk.
 *
 * The scan methods are synchronous, so sharing one scan is safe both for the
 * sequential run and for `--all`, whose checks are started together but still
 * execute on the one JS thread between awaits.
 */
/** Extensions the wiring checks (migrations, frontend URLs) have always scanned. */
export declare const SOURCE_EXTENSIONS: RegExp;
/** Extensions the health-route check has always scanned — deliberately narrower than {@link SOURCE_EXTENSIONS}. */
export declare const HEALTH_SOURCE_EXTENSIONS: RegExp;
/**
 * Directory names no doctor source walker ever descends into. `build` and
 * `coverage` are deliberately absent: application source can legitimately
 * live under `src/build/` or `src/coverage/`, so files under those names
 * are only excluded when individually recognisable as generated output
 * (see `generatedOutputFiles` below) — never by directory name alone.
 */
export declare const SKIPPED_DIRS: ReadonlySet<string>;
/** A test-file infix in a basename: `.test.` or `.spec.`. */
export declare const TEST_FILE: RegExp;
/**
 * Directory segments (relative to the scanned root) whose files the wiring
 * checks have always excluded. `tests`/`__tests__` are already never descended
 * into (see {@link SKIPPED_DIRS}); `test` is excluded here per caller instead,
 * because the health-route walker historically counted files under `test/`.
 */
export declare const TEST_DIRECTORY_SEGMENTS: ReadonlySet<string>;
/**
 * How a caller excludes test files from a listing: `"basename"` is the legacy
 * health-route semantics (only a `.test.`/`.spec.` infix in the basename
 * excludes a file), while `"relative-path"` is the legacy wiring semantics
 * (basename infix, or a `test`/`tests`/`__tests__` segment relative to the
 * scanned root).
 */
export type DoctorTestFileFilter = "basename" | "relative-path";
export interface DoctorSourceScanListOptions {
    /** Test-file exclusion rule for this call; defaults to `"relative-path"`. */
    testFiles?: DoctorTestFileFilter;
    /**
     * Rethrow directory-read errors instead of returning an empty listing. The
     * health-route walker has always surfaced them; the wiring walkers have
     * always returned `[]`. Defaults to `false`.
     */
    throwOnListError?: boolean;
}
/** Whether a directory name is skipped by every doctor source walker, hidden directories included. */
export declare function isSkippedDir(name: string): boolean;
/** One directory entry, as produced by `readdirSync(dir, { withFileTypes: true })`. */
export interface DoctorSourceDirEntry {
    name: string;
    isDirectory(): boolean;
}
export interface DoctorSourceScanOptions {
    /** Reads one file's text; defaults to a UTF-8 `readFileSync`. Tests inject a counting reader. */
    readFile?: (path: string) => string;
    /** Lists one directory; defaults to `readdirSync` with file types. Tests inject a failing reader. */
    readDir?: (dir: string) => readonly DoctorSourceDirEntry[];
}
export interface DoctorSourceScan {
    /**
     * The source files under `dir` whose names match `extensions`
     * (default {@link SOURCE_EXTENSIONS}), minus the caller's test files (see
     * {@link DoctorSourceScanListOptions}). The directory is walked at most once
     * per scan; the extension and test-file filters are applied per call.
     */
    listSourceFiles(dir: string, extensions?: RegExp, options?: DoctorSourceScanListOptions): string[];
    /**
     * One file's text, read at most once per scan; `undefined` when it cannot be
     * read. A failed read is memoised as a failure, never as empty content.
     */
    readText(path: string): string | undefined;
    /**
     * Like {@link readText} but rethrows read errors, preserving the legacy
     * health-route and frontend-URL behaviour of surfacing unreadable files.
     * Successful reads are shared with {@link readText}; failures are not cached
     * as content.
     */
    readTextStrict(path: string): string;
}
export declare function createDoctorSourceScan(options?: DoctorSourceScanOptions): DoctorSourceScan;
