// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The menu API of the demo without Docker is a plain Node script, started here for real on a free port.
const serverPath = fileURLToPath(
  new URL("../../../templates/demo-native/api/server.mjs", import.meta.url),
);

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

describe("demo menu API errors", () => {
  let child: ChildProcess | undefined;
  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  it("answers an unknown path with a code and a hint", async () => {
    const port = await freePort();
    const server = spawn(process.execPath, [serverPath], {
      env: { ...process.env, PORT: String(port) },
      stdio: ["ignore", "pipe", "ignore"],
    });
    child = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("listening")) resolve();
      });
    });
    const reply = await fetch(`http://127.0.0.1:${port}/api/nope`);
    expect(reply.status).toBe(404);
    expect(await reply.json()).toEqual({
      error: "not found",
      code: "not_found",
      hint: "This API answers GET /health, GET /api/menu, GET and POST /api/orders, POST /api/kitchen/next and POST /api/orders/<id>/ready.",
    });
  });
});
