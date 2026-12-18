// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { streamDownloadToFile } from "../../upgrade.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flisk-stream-"));
  dirs.push(dir);
  return dir;
}

/** A response whose body yields the given chunks, then stays open until `finish` when `hold` is set. */
function slowResponse(chunks: string[], hold = false) {
  let finish: () => void = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      if (hold) await new Promise<void>((resolve) => (finish = resolve));
      controller.close();
    },
  });
  return { response: new Response(body), finish: () => finish() };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("streamDownloadToFile (#881)", () => {
  it("writes the body to disk and returns its sha256", async () => {
    const file = path.join(tempDir(), "asset");
    const { response } = slowResponse(["hello ", "world"]);
    const digest = await streamDownloadToFile(response, file);
    expect(fs.readFileSync(file, "utf8")).toBe("hello world");
    expect(digest).toBe(createHash("sha256").update("hello world").digest("hex"));
  });

  it("rejects, instead of raising an unhandled error, when the destination cannot be opened while the response is slow", async () => {
    const file = path.join(tempDir(), "missing-dir", "asset");
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on("uncaughtException", onUnhandled);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { response, finish } = slowResponse(["partial"], true);
      const outcome = streamDownloadToFile(response, file);
      await expect(outcome).rejects.toMatchObject({ code: "ENOENT" });
      finish();
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off("uncaughtException", onUnhandled);
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});
