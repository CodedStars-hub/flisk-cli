// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import {
  chmodSync,
  closeSync,
  createWriteStream,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  type WriteStream,
} from "node:fs";

/**
 * Size at which a local process's log is rotated to `<service>.log.1` (one old file is kept), so a noisy dev server
 * cannot fill the disk (#3720). Maintainers may tune this number.
 */
export const NATIVE_LOG_MAX_BYTES = 10 * 1024 * 1024;

/** How many run start markers are copied into a fresh log on rotation, so the last runs stay addressable (#4693). */
export const NATIVE_LOG_KEEP_RUNS = 5;

/** Bytes read per step when `flisk logs` reads a log from the end. */
const TAIL_BLOCK_BYTES = 64 * 1024;

/** A log line is `<timestamp> [#<seq> ]<text>`; the sequence number is absent in logs written by an older Flisk. */
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (?:#(\d+) )?/;
const RUN_MARKER = /^\[flisk\] run (\d+) (started \(pid (\d+)\)|exited \(code (-?\d+|null)\))$/;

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
export function parseNativeRunMarker(text: string): NativeRunMarker | null {
  const match = RUN_MARKER.exec(text);
  if (!match) return null;
  return {
    runId: match[1] as string,
    event: (match[2] as string).startsWith("started") ? "started" : "exited",
    detail: match[2] as string,
  };
}

/** True for the three forms `--run` accepts: the two relative selectors or a numeric run id. */
export function isValidNativeRun(value: string): boolean {
  return value === "current" || value === "previous" || /^\d+$/.test(value);
}

function splitBody(raw: string): { time: string | null; seq?: number; text: string } {
  const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  const match = TIMESTAMP.exec(line);
  if (!match) return { time: null, text: line };
  const seq = match[2] === undefined ? undefined : Number(match[2]);
  return {
    ...(seq === undefined ? {} : { seq }),
    time: match[1] ?? null,
    text: line.slice(match[0].length),
  };
}

/** Sequence numbers are written as `<timestamp> #<seq> <text>`, so the counter survives a supervisor restart. */
const WRITTEN_SEQ = /(?:^|\n)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z #(\d+) /g;

/** Highest sequence number already present in these logs (current and rotated); 0 when none is numbered yet. */
export function maxNativeLogSeq(paths: readonly string[]): number {
  let max = 0;
  for (const path of paths) {
    let text: string;
    try {
      text = readFileSync(path, "utf-8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(WRITTEN_SEQ)) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > max) max = value;
    }
  }
  return max;
}

/**
 * The last `tail` non-empty lines of a log, oldest first, read from the end of the file in blocks so memory follows the
 * size of the answer, not of the file. With `cutoffMs`, reading stops at the first line whose timestamp is older; lines
 * with no timestamp are skipped, as before. A trailing `\r` is dropped. A `tail` of 0 or less reads every line.
 */
export function readLogTail(path: string, tail: number, cutoffMs: number | null = null): string[] {
  const limit = tail > 0 ? tail : Number.POSITIVE_INFINITY;
  const found: string[] = [];
  const fd = openSync(path, "r");
  try {
    let position = statSync(path).size;
    // Bytes of a line whose start lies in a block not read yet.
    let carry: Buffer = Buffer.alloc(0);
    while (found.length < limit) {
      const atStart = position === 0;
      let pieces: Buffer[];
      if (atStart) {
        pieces = [carry];
        carry = Buffer.alloc(0);
      } else {
        const size = Math.min(TAIL_BLOCK_BYTES, position);
        position -= size;
        const block = Buffer.alloc(size);
        readSync(fd, block, 0, size, position);
        const joined = carry.length > 0 ? Buffer.concat([block, carry]) : block;
        pieces = splitLines(joined);
        // The first piece may continue in the previous block; keep it until that block is read.
        carry = pieces.shift() ?? Buffer.alloc(0);
      }
      for (let index = pieces.length - 1; index >= 0 && found.length < limit; index -= 1) {
        let line = pieces[index]?.toString("utf-8") ?? "";
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) continue;
        if (cutoffMs !== null) {
          const time = TIMESTAMP.exec(line)?.[1];
          if (!time) continue;
          if (Date.parse(time) < cutoffMs) return found.reverse();
        }
        found.push(line);
      }
      if (atStart) break;
    }
  } finally {
    closeSync(fd);
  }
  return found.reverse();
}

/** Splits on `\n` bytes, so a multi-byte character is never cut. */
function splitLines(buffer: Buffer): Buffer[] {
  const pieces: Buffer[] = [];
  let start = 0;
  for (let index = buffer.indexOf(0x0a); index !== -1; index = buffer.indexOf(0x0a, start)) {
    pieces.push(buffer.subarray(start, index));
    start = index + 1;
  }
  pieces.push(buffer.subarray(start));
  return pieces;
}

/** The rotated file first, then the current one, so output stays in the order it was written. */
function logTexts(path: string, includeRotated: boolean): string[] {
  const texts: string[] = [];
  if (includeRotated) texts.push(readText(`${path}.1`));
  texts.push(readText(path));
  return texts.filter((text) => text.length > 0);
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

/** Turns raw log text into output lines with their run id, dropping marker lines. */
function entriesFromText(text: string): NativeLogEntry[] {
  const entries: NativeLogEntry[] = [];
  let activeRun: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw) continue;
    const body = splitBody(raw);
    const marker = parseNativeRunMarker(body.text);
    if (marker) {
      if (marker.event === "started") {
        // A rotation copies the surviving start markers into the fresh file. Seeing an older one again is not a new run.
        if (activeRun !== null && Number(marker.runId) < Number(activeRun)) continue;
        activeRun = marker.runId;
      }
      continue;
    }
    entries.push({
      ...(body.seq === undefined ? {} : { seq: body.seq }),
      time: body.time,
      text: body.text,
      run: activeRun,
    });
  }
  return entries;
}

/** All output lines of a service, from the rotated and current logs, with markers hidden and a `run` on each line. */
export function readNativeRunLog(path: string): NativeLogEntry[] {
  return entriesFromText(logTexts(path, true).join("\n"));
}

/** All output lines of the current file only; used when no `--run` selector was given. */
export function readNativeLogEntries(path: string): NativeLogEntry[] {
  return entriesFromText(logTexts(path, false).join("\n"));
}

function startIdsIn(text: string): string[] {
  const ids: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const body = splitBody(raw);
    const marker = parseNativeRunMarker(body.text);
    if (marker?.event === "started" && !ids.includes(marker.runId)) ids.push(marker.runId);
  }
  return ids;
}

/** Every run id in a service's logs, numeric order oldest first (a run can have written no output). */
export function nativeRunIds(path: string): string[] {
  return [...new Set(logTexts(path, true).flatMap(startIdsIn))].sort(
    (a, b) => Number(a) - Number(b),
  );
}

/** The highest run id already in a service's logs, or null when it has never been supervised. */
export function latestNativeRunId(path: string): string | null {
  const ids = nativeRunIds(path);
  return ids.length > 0 ? (ids[ids.length - 1] ?? null) : null;
}

/** The original start-marker lines to carry into a fresh log after rotation, oldest first. */
function startMarkersToPreserve(path: string): string {
  const byId = new Map<number, string>();
  for (const text of logTexts(path, true)) {
    for (const raw of text.split(/\r?\n/)) {
      const body = splitBody(raw);
      const marker = parseNativeRunMarker(body.text);
      if (marker?.event === "started") {
        const id = Number(marker.runId);
        if (Number.isFinite(id)) byId.set(id, raw.endsWith("\r") ? raw.slice(0, -1) : raw);
      }
    }
  }
  const lines = [...byId.entries()]
    .sort(([a], [b]) => a - b)
    .slice(-NATIVE_LOG_KEEP_RUNS)
    .map(([, line]) => line);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function markerLine(runId: string, detail: string): string {
  return `${new Date().toISOString()} [flisk] run ${runId} ${detail}\n`;
}

/**
 * Moves the log to `<path>.1`, replacing an older one, and returns the start-marker lines to copy into the fresh
 * file so a rotation can never orphan the run being read (#4693). Null when the rename failed (for example while
 * another program holds the old file open on Windows): the caller keeps appending to the current file.
 */
function rotateLogFile(path: string): string | null {
  const preserved = startMarkersToPreserve(path);
  try {
    renameSync(path, `${path}.1`);
  } catch {
    return null;
  }
  return preserved;
}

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
export class NativeLogWriter {
  private stream: WriteStream | null = null;
  /** Known size of the current log, queued lines included; null until the first open stats the file. */
  private size: number | null = null;
  /** True while a rotation or close is finishing: writes queue in `pending` instead of touching the old stream. */
  private isBusy = false;
  private readonly pending: string[] = [];
  /** Stream writes whose callback has not fired yet, so `flush()` knows when the file is complete. */
  private inFlight = 0;
  /** True until the current stream has opened, so `flush()` does not resolve before the file exists. */
  private isOpening = false;
  private waiters: Array<() => void> = [];

  /** True while the held-open stream exists, so callers and tests can prove a crash closed it (#867). */
  get isOpen(): boolean {
    return this.stream !== null;
  }

  constructor(
    private readonly path: string,
    private readonly maxBytes: number = NATIVE_LOG_MAX_BYTES,
  ) {}

  /**
   * Queues one already formatted line. Returns false when the stream buffer is full (or a rotation is running),
   * so the caller can pause the service output until `flush()` resolves instead of buffering without bound.
   */
  write(text: string): boolean {
    if (this.isBusy) {
      this.pending.push(text);
      return false;
    }
    return this.writeNow(text);
  }

  /** Records the start of one spawn or respawn of the service. */
  writeRunStart(runId: string, pid: number | undefined): void {
    this.write(markerLine(runId, `started (pid ${pid ?? 0})`));
  }

  /** Records the exit of one spawn or respawn of the service. */
  writeRunExit(runId: string, code: number | null): void {
    this.write(markerLine(runId, `exited (code ${code ?? "null"})`));
  }

  /** Resolves once every line queued so far has reached the file, rotations included. */
  async flush(): Promise<void> {
    while (this.isBusy || this.isOpening || this.pending.length > 0 || this.inFlight > 0) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  /** Flushes and closes the stream. Safe to call when nothing was ever written, and more than once. */
  async close(): Promise<void> {
    await this.flush();
    const stream = this.stream;
    if (!stream) return;
    this.isBusy = true;
    this.stream = null;
    await endStream(stream);
    this.isBusy = false;
    this.drainPending();
    this.notify();
  }

  private writeNow(text: string): boolean {
    this.ensureOpen();
    const canContinue = this.writeRaw(text);
    if ((this.size ?? 0) >= this.maxBytes) this.startRotation();
    return canContinue;
  }

  /** Hands one line to the open stream and counts it, without the rotation check (preserved markers use this). */
  private writeRaw(text: string): boolean {
    const stream = this.stream as WriteStream;
    this.inFlight += 1;
    const canContinue = stream.write(text, () => {
      this.inFlight -= 1;
      this.notify();
    });
    this.size = (this.size ?? 0) + Buffer.byteLength(text);
    return canContinue;
  }

  private ensureOpen(): void {
    if (this.stream) return;
    if (this.size === null) {
      try {
        this.size = statSync(this.path).size;
      } catch {
        this.size = 0;
      }
      if (this.size >= this.maxBytes) {
        const preserved = rotateLogFile(this.path);
        if (preserved !== null) {
          this.size = 0;
          this.openStream();
          if (preserved) this.writeRaw(preserved);
          return;
        }
        // The rename failed: keep appending to the oversized file, as before.
      }
    }
    this.openStream();
  }

  private openStream(): void {
    // Fix permissions on a file an earlier run left readable, once per open; a new file is created 0600.
    try {
      chmodSync(this.path, 0o600);
    } catch {
      // No file yet: the stream creates it with the mode below.
    }
    const stream = createWriteStream(this.path, { flags: "a", mode: 0o600 });
    this.isOpening = true;
    stream.once("open", () => {
      this.isOpening = false;
      this.notify();
    });
    // A full disk must not stop the service: drop the stream and let the next line retry the open. The size
    // keeps counting queued lines, so a later rotation only happens sooner, never later.
    stream.on("error", () => {
      if (this.stream === stream) this.stream = null;
      this.isOpening = false;
      this.notify();
    });
    this.stream = stream;
  }

  private startRotation(): void {
    const stream = this.stream;
    if (!stream || this.isBusy) return;
    this.isBusy = true;
    this.stream = null;
    // Flush and close before the rename, so no queued line is lost and Windows lets the file move.
    void endStream(stream).then(() => {
      const preserved = rotateLogFile(this.path);
      if (preserved === null) {
        try {
          this.size = statSync(this.path).size;
        } catch {
          this.size = 0;
        }
        this.openStream();
      } else {
        this.size = 0;
        this.openStream();
        if (preserved) this.writeRaw(preserved);
      }
      this.isBusy = false;
      this.drainPending();
      this.notify();
    });
  }

  private drainPending(): void {
    while (!this.isBusy && this.pending.length > 0) {
      this.writeNow(this.pending.shift() as string);
    }
  }

  private notify(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}

/** Ends a stream and resolves once it is fully closed; an already closed stream resolves at once. */
function endStream(stream: WriteStream): Promise<void> {
  if (stream.closed) return Promise.resolve();
  return new Promise((resolve) => {
    stream.once("close", () => resolve());
    stream.end();
  });
}
