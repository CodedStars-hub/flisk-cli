// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DoctorRunContext } from "../../../commands/doctor/context.js";
import { doctorProjectChecks } from "../../../commands/doctor/table.js";
import type { DoctorProbeEnvironment } from "../../doctor-probe-cache.js";
import { doctorCheckName } from "../../doctor-runner.js";
import { createHostCommandCache } from "../../host-command-cache.js";

/**
 * Both-eras regression test for #879: it imports only APIs that exist on the
 * original HEAD (the expanded doctor table), so the same file runs against
 * the pre-fix code and fails because each backend `src/` file is read twice
 * (once by the health-route walker, once by the migrations walker). The
 * counting passthrough below instruments the real `node:fs` operations the
 * walkers use; no new-module API is needed to observe the duplicate reads.
 */
const observed = vi.hoisted(() => ({
  watchedReads: new Set<string>(),
  watchedListings: new Set<string>(),
  readCounts: new Map<string, number>(),
  listCounts: new Map<string, number>(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const bump = (counts: Map<string, number>, watched: Set<string>, target: unknown): void => {
    if (typeof target !== "string") return;
    const key = resolve(target);
    if (watched.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  return {
    ...actual,
    readFileSync: (...args: unknown[]) => {
      bump(observed.readCounts, observed.watchedReads, args[0]);
      return (actual.readFileSync as (...a: unknown[]) => unknown)(...args);
    },
    readdirSync: (...args: unknown[]) => {
      bump(observed.listCounts, observed.watchedListings, args[0]);
      return (actual.readdirSync as (...a: unknown[]) => unknown)(...args);
    },
  };
});

let root: string;
let originalCwd: string;

beforeEach(() => {
  // Resolved: chdir makes cwd the real path, and macOS's temp folder is a symlink.
  root = realpathSync(mkdtempSync(join(tmpdir(), "flisk-source-scan-regression-")));
  originalCwd = process.cwd();
  observed.watchedReads.clear();
  observed.watchedListings.clear();
  observed.readCounts.clear();
  observed.listCounts.clear();
});

afterEach(() => {
  process.chdir(originalCwd);
  rmSync(root, { recursive: true, force: true });
});

function stubContext(): DoctorRunContext {
  return {
    options: {},
    host: { kind: "local", canUp: true },
    projectRoot: null,
    checkDir: root,
    nativeResources: null,
    includeWslChecks: false,
    gatewayEnabled: false,
    dbEnabled: false,
    portCaps: { gateway: false, database: false },
    hostPortPlan: undefined,
    portPlanError: undefined,
    hostCommandCache: createHostCommandCache(),
    cachedExec: async () => "",
    manifestTypoNotes: () => [],
    probeEnv: async (): Promise<DoctorProbeEnvironment> => ({
      daemon: "",
      version: "",
      enabled: false,
      home: root,
      now: Date.now,
    }),
    dockerProbeTimeout: 15_000,
    diskRuntime: "container",
    execSync: (() => "") as unknown as typeof execSync,
    pingTimeout: 3000,
    pingPort: undefined,
  };
}

describe("doctor source reads per run (#879)", () => {
  it("lists and reads each backend src file at most once across the health-route and migration checks", async () => {
    process.chdir(root);
    mkdirSync(join(root, ".flisk"), { recursive: true });
    writeFileSync(
      join(root, ".flisk", "project.json"),
      JSON.stringify({ project: { name: "shop" } }),
    );
    const apiDir = join(root, "services", "shop", "orders-api");
    const srcDir = join(apiDir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(apiDir, "service.json"),
      JSON.stringify({ appName: "orders-api", stack: "shop", appType: "backend", port: 4000 }),
    );
    writeFileSync(join(apiDir, "package.json"), "{}");
    const indexFile = join(srcDir, "index.ts");
    const dbFile = join(srcDir, "db.ts");
    writeFileSync(indexFile, "app.get('/health', (c) => c.json({ status: 'ok' }));");
    writeFileSync(dbFile, 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);');

    // Count only this fixture's src tree, from here on.
    observed.watchedReads.add(resolve(indexFile));
    observed.watchedReads.add(resolve(dbFile));
    observed.watchedListings.add(resolve(srcDir));

    const checks = doctorProjectChecks(stubContext());
    const byName = new Map(checks.map((check) => [doctorCheckName(check), check]));
    const health = byName.get("Health Routes");
    const migrations = byName.get("Migrations outside the API");
    expect(health).toBeDefined();
    expect(migrations).toBeDefined();

    expect((await health?.())?.didPass).toBe(true);
    const migrationResult = await migrations?.();
    expect(migrationResult?.message?.replace(/\\/g, "/")).toContain("src/db.ts");

    expect(observed.readCounts.get(resolve(indexFile)) ?? 0).toBe(1);
    expect(observed.readCounts.get(resolve(dbFile)) ?? 0).toBe(1);
    expect(observed.listCounts.get(resolve(srcDir)) ?? 0).toBe(1);
  });
});
