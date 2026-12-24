import { Command } from "commander";
/**
 * Streams a download response body to `filePath` in one write pass, hashing
 * each chunk as it arrives, and returns the sha256 hex digest. Peak memory
 * is one chunk, not the whole asset, and the file is never read back to
 * hash it (#881).
 */
export declare function streamDownloadToFile(response: Response, filePath: string): Promise<string>;
/** Resolve the npm prefix for a detected npm installation path, or null if unknown. A project's own node_modules/.bin has none. */
export declare function npmPrefixForInstallPath(installPath?: string): string | null;
/** Resolve the BUN_INSTALL directory for a detected bun installation path, or null if unknown. */
export declare function bunInstallDirForPath(installPath: string): string | null;
export declare const upgradeCommand: Command;
