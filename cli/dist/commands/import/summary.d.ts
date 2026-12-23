/** One line of the import coverage summary: a Compose feature that did not translate exactly. */
export interface CoverageFinding {
    /** The feature and what the importer did with it. */
    label: string;
    /** The anchor on docs/project/ADOPTER-COVERAGE.md naming the coverage row. */
    anchor: string;
}
/** The summary of what an import dropped, approximated or skipped by design. */
export interface ImportCoverage {
    dropped: CoverageFinding[];
    approximated: CoverageFinding[];
    byDesign: CoverageFinding[];
}
/**
 * Reads the importer's printed plan into the summary: the per-service `note:` lines and the
 * "Skipped / not fully imported:" lines, bucketed as dropped, approximated or by design. Scan
 * notes and purely informational lines (port publication, env hints) are left out.
 */
export declare function importCoverage(importerStdout: string): ImportCoverage;
/** The files the importer says it read, from the plan's "Read only: a, b." line. */
export declare function importedFiles(importerStdout: string): string[];
/**
 * The custom networks a Compose file declares: children of the top-level `networks:` map and
 * the names a service `networks:` entry gives. `default` is Compose's own, so it never counts.
 * The importer collapses these to the one Flisk network without a note, so the summary reads
 * the file itself (#3108).
 */
export declare function customNetworkNames(composeText: string): string[];
/** The `networks` approximation the importer leaves unreported, read from the Compose file. */
export declare function networksFinding(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding | null;
/**
 * The full summary: the plan's findings plus the `networks` approximation the importer does
 * not name. `dir` is the directory argument given to `flisk import`; without it (or when the
 * Compose files cannot be read) the summary reports the plan alone.
 */
export declare function importCoverageSummary(importerStdout: string, options?: {
    dir?: string;
    readFile?: (path: string) => string | null;
}): ImportCoverage;
/**
 * The Compose port ranges (#156) a file declares, each as a dropped finding: the importer
 * rewrites the range to a single 127.0.0.1 port with no skip line, so the summary names it with
 * the skip text the importer would have printed. Read from the Compose file like the networks
 * finding, because the plan never mentions the range.
 */
export declare function portRangeFindings(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding[];
/**
 * Reports Compose container/runtime keys (`extra_hosts`, `init`, `shm_size`, `stop_grace_period`, `read_only`, `tmpfs`, `security_opt`)
 * when `flisk-import` neither translated nor listed them in `keys not translated:` (#629, #637).
 */
export declare function untranslatedContainerKeyFindings(dir: string, files: string[], importerStdout: string, readFile?: (path: string) => string | null): CoverageFinding[];
/**
 * Reports a Compose `network_mode` the importer neither translated nor named (#595). The
 * imported service runs on the default Flisk network, so `service:<name>` no longer shares
 * that service's network namespace (localhost stops reaching it) and `host`/`none` lose
 * their meaning, all silently without this finding. Report only: translating
 * `service:<name>` to `sidecarOf` is left to the importer. A service whose `network_mode` or
 * `sidecarOf` the plan already names is left out; the others are still reported. The default
 * `bridge` mode matches the Flisk network closely enough to stay unreported.
 */
export declare function networkModeFindings(dir: string, files: string[], importerStdout: string, readFile?: (path: string) => string | null): CoverageFinding[];
/** Reports `depends_on` conditions like `service_completed_successfully` that Flisk downgrades (#606). */
export declare function dependsOnConditionFindings(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding[];
/** Extracts top-level `include:` file paths from a Compose file. */
export declare function composeIncludeTargets(composeText: string): string[];
/** Returns any `include:` targets in the root Compose file that do not exist on disk. */
export declare function missingComposeIncludeTargets(dir: string, exists?: (path: string) => boolean, readFile?: (path: string) => string | null): string[];
/** Reports dropped top-level `name`, `include`, and per-service `profiles` (#641). */
export declare function composeStructureFindings(dir: string, files: string[], importerStdout: string, readFile?: (path: string) => string | null): CoverageFinding[];
interface BuildSpec {
    service: string;
    context: string;
    dockerfile: string;
    target?: string;
    args: string[];
}
/** Extracts per-service `build.target` and `build.args` from a Compose file (#612). */
export declare function parseComposeBuildSpecs(composeText: string): BuildSpec[];
/** Returns error messages for any `build.target` stage that does not exist in its Dockerfile. */
export declare function missingBuildTargetErrors(dir: string, readFile?: (path: string) => string | null): string[];
/** Coverage findings for `build.target` (dropped) and `build.args` (translated) (#612). */
export declare function buildTargetAndArgsFindings(dir: string, files: string[], readFile?: (path: string) => string | null): {
    dropped: CoverageFinding[];
    byDesign: CoverageFinding[];
};
/**
 * Finds Compose interpolation the importer does not resolve. Inside `environment:` a
 * `${VAR:-default}` fallback is dropped and a bare `$VAR` read is approximated (#640),
 * while a plain `${VAR}` becomes a `.env` reference. Outside `environment:` (for example
 * `image: nginx:${TAG:-latest}`) the placeholder is written into the imported project as
 * written and never read from `.env`, so each one is a dropped finding naming the service
 * and field (#589). A service or field written as an inline flow mapping
 * (`web: {image: nginx:$TAG}`) is scanned like the block form. Fields that preserve
 * placeholders for runtime resolution are skipped.
 */
export declare function envInterpolationFindings(dir: string, files: string[], readFile?: (path: string) => string | null): {
    dropped: CoverageFinding[];
    approximated: CoverageFinding[];
};
/** Services in a Compose file that declare `build.cache_from`, which the importer drops. */
export declare function composeBuildCacheFromServices(composeText: string): string[];
/** Dropped findings for `build.cache_from` keys that `flisk-import` omits without a note. */
export declare function buildCacheFromFindings(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding[];
/**
 * The `env_file` entries a Compose text declares, per service: a scalar, a block list of scalars
 * or `{path, required}` maps, or a flow list. `required` is false only where Compose says so.
 */
export declare function composeEnvFiles(composeText: string): {
    service: string;
    path: string;
    required: boolean;
}[];
/**
 * The required `env_file` references a Compose file declares that do not exist (#593): the
 * importer carries the paths into `envFile` without checking them, so a missing file (which
 * Compose would reject) would otherwise import silently. Read from the Compose file like the
 * port-range finding, because the plan never mentions `env_file`.
 */
export declare function envFileFindings(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding[];
/**
 * The entries a service's `secrets:` or `configs:` list references, per service, read from the
 * Compose file. Handles `- name`, `- source: name` and the inline `[a, b]` form; the top-level
 * `secrets:` and `configs:` declarations are not service references and are left out.
 */
export declare function composeServiceReferences(composeText: string, field: "secrets" | "configs"): {
    service: string;
    names: string[];
}[];
/**
 * The service-level `secrets:` and `configs:` a Compose file references (#590). The importer does
 * not translate them, so each is a dropped finding naming the service and entries, with the Flisk
 * mechanism to use instead.
 */
export declare function serviceSecretsConfigsFindings(dir: string, files: string[], readFile?: (path: string) => string | null): CoverageFinding[];
/**
 * The one block `flisk import` prints after the plan (#3108): each finding with the anchor of
 * its row in docs/project/ADOPTER-COVERAGE.md. Empty when nothing was dropped, approximated or
 * skipped by design.
 */
export declare function formatCoverageBlock(coverage: ImportCoverage): string;
export {};
