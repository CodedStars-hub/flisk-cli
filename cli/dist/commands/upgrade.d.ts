import { Command } from "commander";
/**
 * Streams a download response body to `filePath` in one write pass, hashing
 * each chunk as it arrives, and returns the sha256 hex digest. Peak memory
 * is one chunk, not the whole asset, and the file is never read back to
 * hash it (#881).
 */
export declare function streamDownloadToFile(response: Response, filePath: string): Promise<string>;
export declare const upgradeCommand: Command;
