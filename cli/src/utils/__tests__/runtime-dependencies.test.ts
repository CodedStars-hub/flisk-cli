// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import type { DiscoveredResource } from "../../types/index.js";
import { runtimeDependencies } from "../platform-services.js";
import { deriveServiceStates } from "../service-runtime-state.js";

const resource = (name: string, config: Record<string, unknown>) =>
  ({ name, config: { appType: "backend", ...config } }) as unknown as DiscoveredResource;

const item = (name: string, runtimeStatus: string) => ({
  metadata: { name },
  status: { updateStatus: "ok", runtimeStatus, disableStatus: { state: "Enabled" } },
});

// What `flisk create dock2 --runtime docker --frontend react --backend hono --extras queue:nats` writes: the API uses the
// shared Postgres and names it nowhere.
const project = [
  resource("api", { dependsOn: [] }),
  resource("web", { appType: "frontend", dependsOn: ["api"], backendName: "api" }),
  resource("queue-nats", { appType: "bring-your-own", image: "nats:2" }),
];

describe("runtimeDependencies (#980)", () => {
  it("adds the shared Postgres for a backend that does not name it, never for a queue or a frontend", () => {
    expect(runtimeDependencies(project)).toEqual({
      api: ["postgres"],
      web: ["api"],
      "queue-nats": [],
    });
  });

  it("names it once when service.json already does", () => {
    expect(runtimeDependencies([resource("api", { dependsOn: ["postgres"] })])).toEqual({
      api: ["postgres"],
    });
  });

  it("with Postgres stopped, the API and its website fail and the queue stays ready", () => {
    const text = JSON.stringify({
      items: [item("postgres", "error"), ...project.map(({ name }) => item(name, "ok"))],
    });
    const states = deriveServiceStates(text, runtimeDependencies(project));
    expect(states.api?.status).toBe("error");
    expect(states.web?.status).toBe("error");
    expect(states["queue-nats"]).toEqual({ status: "ready" });
  });
});
