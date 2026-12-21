// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// The kitchen worker of the Flisk demo without Docker. It has no port: it asks the API at API_URL for the next order,
// cooks it for a few seconds and marks it ready. Flisk keeps it running and restarts it if it stops.
const api = new URL(process.env.API_URL ?? "http://localhost:4000");
const COOK_MS = Number(process.env.COOK_MS ?? 4000);
const POLL_MS = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(path, body) {
  const response = await fetch(new URL(path, api), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return response.json();
}

console.log(`kitchen worker ${process.pid} taking orders from ${api.origin}`);
let apiDown = false;
for (;;) {
  try {
    const { order } = await post("/api/kitchen/next", { pid: process.pid });
    if (apiDown) console.log("the API answers again");
    apiDown = false;
    if (order) {
      console.log(`cooking order ${order.id}: ${order.dish}`);
      await sleep(COOK_MS);
      await post(`/api/orders/${order.id}/ready`);
      console.log(`order ${order.id} is ready`);
      continue;
    }
  } catch {
    if (!apiDown) console.log("the API is not answering yet, trying again");
    apiDown = true;
  }
  await sleep(POLL_MS);
}
