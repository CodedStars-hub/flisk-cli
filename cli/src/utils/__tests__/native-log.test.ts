// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTempDir } from "../../test-support/index.js";
import {
  latestNativeRunId,
  maxNativeLogSeq,
  NATIVE_LOG_KEEP_RUNS,
  NATIVE_LOG_MAX_BYTES,
  NativeLogWriter,
  readLogTail,
  readNativeRunLog,
} from "../native-log.js";

import { nativeLogPath, readNativeLogLines } from "../native-runtime.js";

/** Counts the file calls the log writer makes, so a test can prove lines no longer open or chmod per line (#867). */
const fsCalls = vi.hoisted(() => ({ appendFileSync: 0, chmodSync: 0, createWriteStream: 0 }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    appendFileSync: ((...args: Parameters<typeof actual.appendFileSync>) => {
      fsCalls.appendFileSync += 1;
      return actual.appendFileSync(...args);
    }) as typeof actual.appendFileSync,
    chmodSync: ((...args: Parameters<typeof actual.chmodSync>) => {
      fsCalls.chmodSync += 1;
      return actual.chmodSync(...args);
    }) as typeof actual.chmodSync,
    createWriteStream: ((...args: Parameters<typeof actual.createWriteStream>) => {
      fsCalls.createWriteStream += 1;
      return actual.createWriteStream(...args);
    }) as typeof actual.createWriteStream,
  };
});

const stamp = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, index)).toISOString();

/** A log of `count` timestamped lines, `line <i>`, the format the supervisor writes. */
function writeLog(path: string, count: number, eol = "\n", trailing = true): void {
  const lines = Array.from({ length: count }, (_, i) => `${stamp(i)} line ${i}`);
  writeFileSync(path, lines.join(eol) + (trailing ? eol : ""));
}

describe("readLogTail (#3720)", () => {
  it("returns the last N lines of a multi-megabyte log, oldest first", () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeLog(path, 200_000); // about 7 MB, many 64 KB blocks
    expect(statSync(path).size).toBeGreaterThan(5_000_000);

    expect(readLogTail(path, 3)).toEqual([
      `${stamp(199_997)} line 199997`,
      `${stamp(199_998)} line 199998`,
      `${stamp(199_999)} line 199999`,
    ]);
  });

  it("returns every line when the file has fewer than N", () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeLog(path, 4);
    expect(readLogTail(path, 10)).toHaveLength(4);
  });

  it("reads a last line with no trailing newline, and strips CRLF", () => {
    const dir = createTempDir("flisk-log-");
    const bare = join(dir, "bare.log");
    writeLog(bare, 5, "\n", false);
    expect(readLogTail(bare, 2)).toEqual([`${stamp(3)} line 3`, `${stamp(4)} line 4`]);

    const crlf = join(dir, "crlf.log");
    writeLog(crlf, 5, "\r\n");
    expect(readLogTail(crlf, 2)).toEqual([`${stamp(3)} line 3`, `${stamp(4)} line 4`]);
  });

  it("keeps a multi-byte character that straddles a block boundary intact", () => {
    const path = join(createTempDir("flisk-log-"), "utf8.log");
    const text = "é".repeat(70_000); // 140 KB of two-byte characters on one line
    writeFileSync(path, `${stamp(0)} ${text}\n${stamp(1)} after\n`);
    expect(readLogTail(path, 2)).toEqual([`${stamp(0)} ${text}`, `${stamp(1)} after`]);
  });

  it("stops at the first line older than the cutoff", () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeLog(path, 100);
    const lines = readLogTail(path, 1000, Date.parse(stamp(95)));
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe(`${stamp(95)} line 95`);
  });

  it("returns nothing for an empty file", () => {
    const path = join(createTempDir("flisk-log-"), "empty.log");
    writeFileSync(path, "");
    expect(readLogTail(path, 5)).toEqual([]);
  });
});

describe("readNativeLogLines (#3720)", () => {
  it("returns the last N lines of a large log and never reads the rotated file", () => {
    const root = createTempDir("flisk-native-");
    const logPath = nativeLogPath(root, "api");
    mkdirSync(join(root, ".flisk", "native", "logs"), { recursive: true });
    writeLog(logPath, 100_000);
    writeFileSync(`${logPath}.1`, `${stamp(500_000)} from the rotated file\n`);

    const lines = readNativeLogLines(root, ["api"], { tail: 2 });

    expect(lines.map((line) => line.text)).toEqual(["line 99998", "line 99999"]);
  });

  it("reads the sequence number the supervisor wrote into each line", () => {
    const root = createTempDir("flisk-native-");
    const logPath = nativeLogPath(root, "api");
    mkdirSync(join(root, ".flisk", "native", "logs"), { recursive: true });
    writeFileSync(
      logPath,
      `${stamp(0)} #11 first\n${stamp(1)} #12 second\n${stamp(2)} old format\n`,
    );

    const lines = readNativeLogLines(root, ["api"], { tail: 10 });

    expect(lines.map((line) => line.seq)).toEqual([11, 12, undefined]);
    expect(lines.map((line) => line.text)).toEqual(["first", "second", "old format"]);
  });
});

describe("maxNativeLogSeq", () => {
  it("finds the highest number in current and rotated logs, including after a restart", () => {
    const dir = createTempDir("flisk-log-");
    const current = join(dir, "api.log");
    const rotated = join(dir, "web.log.1");
    writeFileSync(current, `${stamp(0)} #3 hello\n${stamp(1)} #8 world\n${stamp(2)} #2 x\n`);
    writeFileSync(rotated, `${stamp(3)} #12 older\n`);

    expect(maxNativeLogSeq([current, rotated])).toBe(12);
  });

  it("does not mistake a number in the message for a sequence number", () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeFileSync(path, `${stamp(0)} look at #999 in the message\n`);
    expect(maxNativeLogSeq([path])).toBe(0);
  });

  it("returns zero for missing logs", () => {
    expect(maxNativeLogSeq([join(createTempDir("flisk-log-"), "missing.log")])).toBe(0);
  });
});

describe("NativeLogWriter rotation (#3720)", () => {
  it("defaults the cap to 10 MB per service", () => {
    expect(NATIVE_LOG_MAX_BYTES).toBe(10 * 1024 * 1024);
  });

  it("rotates to <service>.log.1 once the log reaches the cap, keeping one old file", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    const writer = new NativeLogWriter(path, 30);
    for (let i = 0; i < 10; i += 1) writer.write(`line ${i}\n`);
    await writer.flush();

    // Each line is 7 bytes, so every 5 lines (35 bytes) pass the 30-byte cap and rotate. The second rotation replaces
    // the first .1, so only the newest old file is kept.
    expect(readFileSync(`${path}.1`, "utf-8")).toBe("line 5\nline 6\nline 7\nline 8\nline 9\n");
    expect(existsSync(`${path}.2`)).toBe(false);
    // The fresh log is already open again, empty until the next line.
    expect(readFileSync(path, "utf-8")).toBe("");
    writer.write("next\n");
    await writer.close();
    expect(readFileSync(path, "utf-8")).toBe("next\n");
  });

  it("does not rotate below the cap", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    const writer = new NativeLogWriter(path, 1000);
    for (let i = 0; i < 3; i += 1) writer.write(`line ${i}\n`);
    await writer.close();
    expect(readFileSync(path, "utf-8")).toBe("line 0\nline 1\nline 2\n");
    expect(existsSync(`${path}.1`)).toBe(false);
  });

  it("rotates a log a previous run left above the cap before the first new line", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeFileSync(path, "x".repeat(100));
    const writer = new NativeLogWriter(path, 50);
    writer.write("fresh\n");
    await writer.close();
    expect(readFileSync(path, "utf-8")).toBe("fresh\n");
    expect(readFileSync(`${path}.1`, "utf-8")).toBe("x".repeat(100));
  });
});

describe("native run markers (#4693)", () => {
  it("writes a start and exit marker for a spawn and hides both from log entries", async () => {
    const path = join(createTempDir("flisk-run-"), "api.log");
    const writer = new NativeLogWriter(path);
    writer.writeRunStart("7", 4321);
    writer.write(`${stamp(1)} listening\n`);
    writer.writeRunExit("7", 1);
    await writer.close();

    const raw = readFileSync(path, "utf-8");
    expect(raw).toContain(" [flisk] run 7 started (pid 4321)\n");
    expect(raw).toContain(" [flisk] run 7 exited (code 1)\n");
    expect(latestNativeRunId(path)).toBe("7");
    expect(readNativeRunLog(path).map((entry) => ({ text: entry.text, run: entry.run }))).toEqual([
      { text: "listening", run: "7" },
    ]);
  });

  it("keeps the current run's start marker with its lines when rotation happens mid-run", async () => {
    const path = join(createTempDir("flisk-run-"), "api.log");
    const writer = new NativeLogWriter(path, 120);
    writer.writeRunStart("1", 10);
    for (let i = 0; i < 8; i += 1) {
      writer.write(`${stamp(i)} line ${i}\n`);
    }
    await writer.close();

    expect(existsSync(`${path}.1`)).toBe(true);
    // Several rotations may have happened; each fresh file still opens with the current run's marker.
    expect(readFileSync(path, "utf-8")).toContain("[flisk] run 1 started (pid 10)");
    const entries = readNativeRunLog(path);
    expect(entries.map((entry) => entry.text)).toEqual(["line 6", "line 7"]);
    expect(entries.every((entry) => entry.run === "1")).toBe(true);
  });

  it(`keeps the start markers of the last ${NATIVE_LOG_KEEP_RUNS} runs across rotations`, async () => {
    const path = join(createTempDir("flisk-run-"), "api.log");
    const writer = new NativeLogWriter(path, 100);
    for (let run = 1; run <= 7; run += 1) {
      writer.writeRunStart(String(run), run);
      writer.write(`${stamp(run)} output ${run}\n`);
      writer.writeRunExit(String(run), 0);
    }
    await writer.close();

    const current = readFileSync(path, "utf-8");
    for (const run of [3, 4, 5, 6, 7]) {
      expect(current).toContain(`[flisk] run ${run} started (pid ${run})`);
    }
    expect(current).not.toContain("[flisk] run 1 started");
    expect(latestNativeRunId(path)).toBe("7");
  });
});

describe("NativeLogWriter held-open stream (#867)", () => {
  it("writes 1000 lines through one stream, with no per-line append or chmod", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    writeFileSync(path, "earlier run\n");
    chmodSync(path, 0o644);
    fsCalls.appendFileSync = 0;
    fsCalls.chmodSync = 0;
    fsCalls.createWriteStream = 0;

    const writer = new NativeLogWriter(path);
    for (let i = 0; i < 1000; i += 1) writer.write(`line ${i}\n`);
    await writer.close();

    expect(fsCalls.createWriteStream).toBe(1);
    expect(fsCalls.appendFileSync).toBe(0);
    // The mode is set once, when the stream opens, even for a file an earlier run left readable.
    expect(fsCalls.chmodSync).toBe(1);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const lines = readFileSync(path, "utf-8").split("\n");
    expect(lines[0]).toBe("earlier run");
    expect(lines[1]).toBe("line 0");
    expect(lines[1000]).toBe("line 999");
  });

  it("flushes queued lines in order, and a write after close reopens the log", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    const writer = new NativeLogWriter(path);
    writer.writeRunStart("3", 4242);
    for (let i = 0; i < 100; i += 1) writer.write(`${stamp(i)} line ${i}\n`);
    await writer.flush();
    expect(readNativeRunLog(path).map((entry) => entry.text)).toEqual(
      Array.from({ length: 100 }, (_, i) => `line ${i}`),
    );

    await writer.close();
    // A late exit marker after stop() still lands, after the lines it closes.
    writer.writeRunExit("3", 0);
    await writer.close();
    const raw = readFileSync(path, "utf-8");
    expect(raw.indexOf("line 99")).toBeLessThan(raw.indexOf("[flisk] run 3 exited (code 0)"));
  });

  it("rotates through the stream, keeping the current run marker and later lines", async () => {
    const path = join(createTempDir("flisk-log-"), "api.log");
    const writer = new NativeLogWriter(path, 120);
    writer.writeRunStart("1", 10);
    for (let i = 0; i < 8; i += 1) writer.write(`${stamp(i)} line ${i}\n`);
    await writer.close();

    expect(existsSync(`${path}.1`)).toBe(true);
    expect(readFileSync(path, "utf-8")).toContain("[flisk] run 1 started (pid 10)");
    const entries = readNativeRunLog(path);
    expect(entries.map((entry) => entry.text)).toEqual(["line 6", "line 7"]);
    expect(entries.every((entry) => entry.run === "1")).toBe(true);
  });
});
