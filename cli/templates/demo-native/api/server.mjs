// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// The menu and orders API of the Flisk demo without Docker. Flisk starts it with PORT set from service.json.
// The menu is read from ../data/menu.json on every request, so an edit to that file shows on the page at once.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const menuFile =
  process.env.MENU_FILE ?? fileURLToPath(new URL("../data/menu.json", import.meta.url));
const folder = dirname(dirname(menuFile));
// The page shows the folder with the home directory as ~, so a screenshot of it does not carry the user's name.
const home = homedir();
const shownFolder = folder.startsWith(home + sep) ? `~${folder.slice(home.length)}` : folder;
const MAX_ORDERS = 50;
const MAX_BODY = 1024;

/** @type {{ id: number, dish: string, status: "new" | "cooking" | "ready", placedAt: number, readyAt?: number }[]} */
const orders = [];
let nextId = 1;
/** The kitchen worker's pid and when it last asked for work, or null before it first calls. */
let kitchen = null;

function readMenu() {
  const parsed = JSON.parse(readFileSync(menuFile, "utf-8"));
  if (!Array.isArray(parsed?.menu)) throw new Error('the file needs a "menu" list');
  return parsed.menu;
}

function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) request.destroy();
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve(null);
      }
    });
    request.on("error", () => resolve(null));
  });
}

const notFound = {
  error: "not found",
  code: "not_found",
  hint: "This API answers GET /health, GET /api/menu, GET and POST /api/orders, POST /api/kitchen/next and POST /api/orders/<id>/ready.",
};

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://api.invalid");
  const method = request.method ?? "GET";

  if (pathname === "/health") {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
    return;
  }

  if (pathname === "/api/menu" && method === "GET") {
    const file = relative(folder, menuFile);
    try {
      send(response, 200, {
        menu: readMenu(),
        servedBy: "api",
        pid: process.pid,
        folder: shownFolder,
        file,
      });
    } catch (error) {
      send(response, 500, {
        error: `${file} could not be read`,
        code: "menu_invalid",
        hint: `${error instanceof Error ? error.message : String(error)}. Fix ${file} and the page reloads the menu by itself.`,
        folder: shownFolder,
        file,
      });
    }
    return;
  }

  if (pathname === "/api/orders" && method === "GET") {
    send(response, 200, { orders, kitchen });
    return;
  }

  if (pathname === "/api/orders" && method === "POST") {
    const body = await readBody(request);
    let menu;
    try {
      menu = readMenu();
    } catch {
      send(response, 500, { error: "the menu file could not be read", code: "menu_invalid" });
      return;
    }
    const dish = menu.find((item) => item?.name === body?.dish);
    if (!dish) {
      send(response, 400, {
        error: "no such dish",
        code: "unknown_dish",
        hint: 'Send {"dish": "<a name from /api/menu>"}.',
      });
      return;
    }
    if (dish.status === "soldout") {
      send(response, 409, { error: `${dish.name} is sold out`, code: "sold_out" });
      return;
    }
    const order = { id: nextId++, dish: dish.name, status: "new", placedAt: Date.now() };
    orders.unshift(order);
    orders.length = Math.min(orders.length, MAX_ORDERS);
    send(response, 201, order);
    return;
  }

  // The kitchen worker calls this about once a second: it records that the kitchen is alive and hands it the oldest new order.
  if (pathname === "/api/kitchen/next" && method === "POST") {
    const body = await readBody(request);
    kitchen = { pid: Number.isInteger(body?.pid) ? body.pid : null, lastSeen: Date.now() };
    const order = orders.findLast((item) => item.status === "new") ?? null;
    if (order) order.status = "cooking";
    send(response, 200, { order });
    return;
  }

  const ready = /^\/api\/orders\/(\d+)\/ready$/.exec(pathname);
  if (ready && method === "POST") {
    const order = orders.find((item) => item.id === Number(ready[1]));
    if (!order) {
      send(response, 404, { error: "no such order", code: "unknown_order" });
      return;
    }
    order.status = "ready";
    order.readyAt = Date.now();
    send(response, 200, order);
    return;
  }

  send(response, 404, notFound);
});

server.listen(Number(process.env.PORT), () => {
  console.log(`menu API listening on http://localhost:${process.env.PORT}`);
});
