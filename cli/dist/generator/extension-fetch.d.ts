/**
 * Cache directory for a license key: `~/.flisk/cache/premium-<hash>`.
 *
 * Cache is per-key (not shared across different keys on the same machine)
 * so switching license keys doesn't serve a stale bundle fetched under a
 * different plan. The directory name is the first 12 hex characters of the
 * key's SHA-256, never any part of the key itself: the key is a credential,
 * and the old `premium-<key>` name leaked it into `ls`, backups, screen
 * shares and shell history (#979).
 */
export declare function premiumCacheDir(key: string): string;
export interface OverlayLogOptions {
    /** Suppress informational status lines (for example `--quiet` or `--json` commands). */
    quiet?: boolean;
}
/**
 * Fetches (with a local, time-limited cache) the premium bundle for the
 * configured license key and overlays its files onto the already-vendored
 * free engine at destDir. Best-effort: returns false (never throws) if
 * there's no key configured, the key doesn't grant anything, or the fetch
 * fails - the caller should keep going with the free engine either way.
 *
 * Returns true only when the overlay actually changes at least one file. A
 * file whose premium content is identical to what is already staged is
 * left alone, and a run that changes nothing prints nothing about
 * unlocking: the overlaid files live in the git-ignored engine output, so
 * a file count here can never match the tracked files the project changed
 * (#148) and is not printed at all.
 */
export declare function applyPremiumOverlay(projectRoot: string, destDir: string, options?: OverlayLogOptions): Promise<boolean>;
/** Checks whether the configured license key grants the "verdaccio" resource. */
export declare function hasVerdaccioLicense(projectRoot: string, options?: OverlayLogOptions): Promise<boolean>;
/**
 * Checks whether the configured license key grants the "ddd" resource
 * (domain-driven-design folder structure + path aliases for backend
 * resources - see generate_backend_path_aliases() in
 * engine/topologies/tilt/generators/vite/helpers.star).
 */
export declare function hasDddLicense(projectRoot: string, options?: {
    cachedOnly?: boolean;
    quiet?: boolean;
}): Promise<boolean>;
/**
 * Checks whether the configured license key grants the "sablier" resource
 * (on-demand start/stop for idle resources via a `sablier: {enable: true}`
 * manifest block - see sablier_container_cycle.star in
 * engine/topologies/platform/docker/networking/).
 */
export declare function hasSablierLicense(projectRoot: string, options?: OverlayLogOptions): Promise<boolean>;
