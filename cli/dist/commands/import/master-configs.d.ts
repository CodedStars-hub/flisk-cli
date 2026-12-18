export interface ImportMasterConfigsOptions {
    /** True during `--dry-run`; leaves the directory untouched. */
    dryRun?: boolean;
    /** Suppresses stdout confirmation messages (used for `--json` envelopes). */
    quiet?: boolean;
}
/**
 * Generates `.flisk/.flisk-out/` master configs and runtime template assets after a
 * non-dry-run Compose import so `flisk project --check`, `flisk config verify`, and
 * `flisk doctor` pass immediately without requiring a separate `flisk project` run (#537).
 */
export declare function generateImportedMasterConfigs(dir: string, options?: ImportMasterConfigsOptions): Promise<boolean>;
