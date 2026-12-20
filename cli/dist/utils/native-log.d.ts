/**
 * Size at which a local process's log is rotated to `<service>.log.1` (one old file is kept), so a noisy dev server
 * cannot fill the disk (#3720). Maintainers may tune this number.
 */
export declare const NATIVE_LOG_MAX_BYTES: number;
/** How many run start markers are copied into a fresh log on rotation, so the last runs stay addressable (#4693). */
export declare const NATIVE_LOG_KEEP_RUNS = 5;
/** A supervisor boundary written into a local-process service log, never shown as service output. */
export interface NativeRunMarker {
    runId: string;
    event: "started" | "exited";
    detail: string;
}
/** One service output line with the run it belongs to; `run` is null for a line written by an older Flisk. */
export interface NativeLogEntry {
    /** The sequence number the supervisor wrote into the line; absent in logs written by an older Flisk. */
    seq?: number;
    time: string | null;
    text: string;
    run: string | null;
}
/** Parses the `[flisk] run <id> started (pid <pid>)` / `exited (code <n>)` marker written by the supervisor. */
export declare function parseNativeRunMarker(text: string): NativeRunMarker | null;
/** True for the three forms `--run` accepts: the two relative selectors or a numeric run id. */
export declare function isValidNativeRun(value: string): boolean;
/** Highest sequence number already present in these logs (current and rotated); 0 when none is numbered yet. */
export declare function maxNativeLogSeq(paths: readonly string[]): number;
/**
 * The last `tail` non-empty lines of a log, oldest first, read from the end of the file in blocks so memory follows the
 * size of the answer, not of the file. With `cutoffMs`, reading stops at the first line whose timestamp is older; lines
 * with no timestamp are skipped, as before. A trailing `\r` is dropped. A `tail` of 0 or less reads every line.
 */
export declare function readLogTail(path: string, tail: number, cutoffMs?: number | null): string[];
/** All output lines of a service, from the rotated and current logs, with markers hidden and a `run` on each line. */
export declare function readNativeRunLog(path: string): NativeLogEntry[];
/** All output lines of the current file only; used when no `--run` selector was given. */
export declare function readNativeLogEntries(path: string): NativeLogEntry[];
/** Every run id in a service's logs, numeric order oldest first (a run can have written no output). */
export declare function nativeRunIds(path: string): string[];
/** The highest run id already in a service's logs, or null when it has never been supervised. */
export declare function latestNativeRunId(path: string): string | null;
/**
 * One local-process service's log writer: a single write stream held open for the service (#867), shared by its
 * stdout, stderr and run markers so lines stay in the order they were emitted. A line is a memory append to the
 * stream, not a synchronous open, append, close and chmod per line; the file mode is set once, when the stream
 * opens. When the log reaches `maxBytes` it is rotated to `<path>.1` (one old file kept, so a noisy dev server
 * cannot fill the disk, #3720): the stream is flushed and closed first, the start markers of the last
 * `NATIVE_LOG_KEEP_RUNS` runs are copied into the fresh file, and lines written during the rotation queue behind
 * it in order. A log a previous run left above the cap is rotated before the first new line.
 *
 * Writes are handed to the stream at once, never held on a timer, so `flisk logs` sees a line as soon as the
 * operating system takes it; only writes still in flight can be lost if the supervisor is killed outright.
 * `flush()` waits for every queued line to reach the file, `close()` flushes and closes the stream. A write
 * after `close()` reopens the log, so a late exit marker still lands after the lines it closes.
 */
export declare class NativeLogWriter {
    private readonly path;
    private readonly maxBytes;
    private stream;
    /** Known size of the current log, queued lines included; null until the first open stats the file. */
    private size;
    /** True while a rotation or close is finishing: writes queue in `pending` instead of touching the old stream. */
    private isBusy;
    private readonly pending;
    /** Stream writes whose callback has not fired yet, so `flush()` knows when the file is complete. */
    private inFlight;
    /** True until the current stream has opened, so `flush()` does not resolve before the file exists. */
    private isOpening;
    private waiters;
    /** True while the held-open stream exists, so callers and tests can prove a crash closed it (#867). */
    get isOpen(): boolean;
    constructor(path: string, maxBytes?: number);
    /**
     * Queues one already formatted line. Returns false when the stream buffer is full (or a rotation is running),
     * so the caller can pause the service output until `flush()` resolves instead of buffering without bound.
     */
    write(text: string): boolean;
    /** Records the start of one spawn or respawn of the service. */
    writeRunStart(runId: string, pid: number | undefined): void;
    /** Records the exit of one spawn or respawn of the service. */
    writeRunExit(runId: string, code: number | null): void;
    /** Resolves once every line queued so far has reached the file, rotations included. */
    flush(): Promise<void>;
    /** Flushes and closes the stream. Safe to call when nothing was ever written, and more than once. */
    close(): Promise<void>;
    private writeNow;
    /** Hands one line to the open stream and counts it, without the rotation check (preserved markers use this). */
    private writeRaw;
    private ensureOpen;
    private openStream;
    private startRotation;
    private drainPending;
    private notify;
}
