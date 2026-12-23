// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The API and the kitchen worker of the demo without Docker are plain Node scripts, started here for real.
const template = (name: string) =>
  fileURLToPath(new URL(`../../../templates/demo-native/${name}`, import.meta.url));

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

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

function start(script: string, env: Record<string, string>, ready: string): Promise<void> {
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes(ready)) resolve();
    });
  });
}

/** A demo folder copy of the menu, so the test can edit it like a user would. */
function menuCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "flisk-demo-menu-"));
  mkdirSync(join(dir, "data"));
  const file = join(dir, "data", "menu.json");
  copyFileSync(template("data/menu.json"), file);
  return file;
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out");
}

describe("demo orders", () => {
  it("cooks an order placed through the API with the kitchen worker", async () => {
    const port = await freePort();
    const api = `http://127.0.0.1:${port}`;
    await start(
      template("api/server.mjs"),
      { PORT: String(port), MENU_FILE: menuCopy() },
      "listening",
    );
    await start(template("kitchen/worker.mjs"), { API_URL: api, COOK_MS: "50" }, "taking orders");

    const placed = await fetch(`${api}/api/orders`, {
      method: "POST",
      body: JSON.stringify({ dish: "Margherita" }),
    });
    expect(placed.status).toBe(201);
    const { id } = (await placed.json()) as { id: number };

    const state = await waitFor(
      async () =>
        (await (await fetch(`${api}/api/orders`)).json()) as {
          orders: { id: number; status: string }[];
          kitchen: { pid: number } | null;
        },
      (value) => value.orders.find((order) => order.id === id)?.status === "ready",
    );
    expect(state.kitchen?.pid).toBeGreaterThan(0);
  });

  it("refuses sold-out and unknown dishes", async () => {
    const port = await freePort();
    const api = `http://127.0.0.1:${port}`;
    await start(
      template("api/server.mjs"),
      { PORT: String(port), MENU_FILE: menuCopy() },
      "listening",
    );
    const order = (dish: string) =>
      fetch(`${api}/api/orders`, { method: "POST", body: JSON.stringify({ dish }) });
    expect((await order("Osso buco")).status).toBe(409);
    expect((await order("Not a dish")).status).toBe(400);
  });

  it("serves an edited menu at once and explains a broken one", async () => {
    const port = await freePort();
    const api = `http://127.0.0.1:${port}`;
    const file = menuCopy();
    // The folder is shown with the home directory as ~.
    const home = mkdtempSync(join(tmpdir(), "flisk-demo-home-"));
    mkdirSync(join(home, "home-demo", "data"), { recursive: true });
    const moved = join(home, "home-demo", "data", "menu.json");
    copyFileSync(file, moved);
    await start(
      template("api/server.mjs"),
      { PORT: String(port), MENU_FILE: moved, HOME: home, USERPROFILE: home },
      "listening",
    );

    writeFileSync(
      moved,
      '{"menu":[{"name":"My dish","course":"Mains","price":3,"status":"chef"}]}',
    );
    const edited = (await (await fetch(`${api}/api/menu`)).json()) as {
      menu: { name: string }[];
      file: string;
      folder: string;
    };
    expect(edited.menu.map((dish) => dish.name)).toEqual(["My dish"]);
    expect(edited.file).toBe(join("data", "menu.json"));
    expect(edited.folder).toBe(join("~", "home-demo"));

    writeFileSync(moved, "{ not json");
    const broken = await fetch(`${api}/api/menu`);
    expect(broken.status).toBe(500);
    expect(await broken.json()).toMatchObject({ code: "menu_invalid" });
  });
});
