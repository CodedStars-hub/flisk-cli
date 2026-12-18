// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHealthRoutes } from "../../doctor-runtime.js";
import { checkFrontendBackendUrls, checkMigrationsInApi } from "../../doctor-wiring.js";
import {
  createDoctorSourceScan,
  HEALTH_SOURCE_EXTENSIONS,
  SOURCE_EXTENSIONS,
} from "../source-scan.js";

let root: string;

function service(
  name: string,
  config: Record<string, unknown>,
  files: Record<string, string> = {},
): string {
  const dir = join(root, "services", "shop", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "service.json"),
    JSON.stringify({ appName: name, stack: "shop", port: 4000, ...config }),
  );
  writeFileSync(join(dir, "package.json"), "{}");
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return dir;
}

/** A scan whose reads are counted per resolved path but otherwise read for real. */
function countingScan(): {
  scan: ReturnType<typeof createDoctorSourceScan>;
  readsOf: (path: string) => number;
} {
  const counts = new Map<string, number>();
  const scan = createDoctorSourceScan({
    readFile: (path) => {
      const key = resolve(path);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return readFileSync(path, "utf-8");
    },
  });
  return { scan, readsOf: (path) => counts.get(resolve(path)) ?? 0 };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flisk-source-scan-"));
  mkdirSync(join(root, ".flisk"), { recursive: true });
  writeFileSync(
    join(root, ".flisk", "project.json"),
    JSON.stringify({ project: { name: "shop" } }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("createDoctorSourceScan", () => {
  it("reads each file at most once per scan, including failures", () => {
    const dir = service("orders-api", { appType: "backend" }, { "src/index.ts": "export {};" });
    const file = join(dir, "src", "index.ts");
    const missing = join(dir, "src", "gone.ts");
    const { scan, readsOf } = countingScan();

    expect(scan.readText(file)).toBe("export {};");
    expect(scan.readText(file)).toBe("export {};");
    expect(scan.readText(missing)).toBeUndefined();
    expect(scan.readText(missing)).toBeUndefined();
    expect(readsOf(file)).toBe(1);
    expect(readsOf(missing)).toBe(1);
  });

  it("does not share reads across scans (no global persistent cache)", () => {
    const dir = service("orders-api", { appType: "backend" }, { "src/index.ts": "export {};" });
    const file = join(dir, "src", "index.ts");
    // Both scans delegate to one counting reader: a shared/global cache would
    // make the second scan free, a per-scan cache makes it read again.
    const counts = new Map<string, number>();
    const countingReadFile = (path: string): string => {
      const key = resolve(path);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return readFileSync(path, "utf-8");
    };
    const first = createDoctorSourceScan({ readFile: countingReadFile });
    const second = createDoctorSourceScan({ readFile: countingReadFile });

    expect(first.readText(file)).toBe("export {};");
    expect(second.readText(file)).toBe("export {};");
    expect(counts.get(resolve(file))).toBe(2);
    // A new scan also sees the current disk contents, while the old one keeps
    // its run snapshot.
    writeFileSync(file, "changed");
    expect(createDoctorSourceScan().readText(file)).toBe("changed");
    expect(first.readText(file)).toBe("export {};");
  });

  it("lists a directory once per scan and filters extensions per caller", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      { "src/index.ts": "export {};", "src/page.vue": "<template/>", "src/readme.md": "hi" },
    );
    const src = join(dir, "src");
    const scan = createDoctorSourceScan();

    expect(scan.listSourceFiles(src).sort()).toEqual([
      join(src, "index.ts"),
      join(src, "page.vue"),
    ]);
    expect(scan.listSourceFiles(src, HEALTH_SOURCE_EXTENSIONS)).toEqual([join(src, "index.ts")]);
    expect(scan.listSourceFiles(src, SOURCE_EXTENSIONS).length).toBe(2);

    // The listing is cached for this scan: a later file is invisible to it…
    writeFileSync(join(src, "late.ts"), "export {};");
    expect(scan.listSourceFiles(src).length).toBe(2);
    // …but a fresh scan (the next doctor run) sees it.
    expect(createDoctorSourceScan().listSourceFiles(src).length).toBe(3);
  });

  it("applies one skip policy: unconditional skips and hidden dirs are not walked, build/coverage app source is", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "export {};",
        "src/build/app.ts": "export {};",
        "src/coverage/app.ts": "export {};",
        "src/.next/cache.ts": "export {};",
        "src/.hidden/secret.ts": "export {};",
        "src/node_modules/dep/index.ts": "export {};",
        "src/dist/out.ts": "export {};",
        "src/.autogenerated/env.ts": "export {};",
        "src/index.test.ts": "export {};",
      },
    );
    expect(createDoctorSourceScan().listSourceFiles(join(dir, "src")).sort()).toEqual([
      join(dir, "src", "build", "app.ts"),
      join(dir, "src", "coverage", "app.ts"),
      join(dir, "src", "index.ts"),
    ]);
  });

  it("excludes recognisable generated output under build/ and coverage/", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "export {};",
        // tsc-style output: compiled JS + sourcemap, TS counterpart outside build/.
        "src/build/index.js": "export {};",
        "src/build/index.js.map": "{}",
        // Counterpart-only output: compiled JS whose .ts source lives outside build/.
        "src/build/only.js": "export {};",
        "src/only.ts": "export {};",
        // Coverage-tool output: report marker plus an instrumented JS copy.
        "src/coverage/lcov.info": "TN:",
        "src/coverage/index.js": "export {};",
      },
    );
    expect(createDoctorSourceScan().listSourceFiles(join(dir, "src")).sort()).toEqual([
      join(dir, "src", "index.ts"),
      join(dir, "src", "only.ts"),
    ]);
  });

  it("retains handwritten JS in build/ when only an unrelated same-stem TS exists elsewhere", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/build/index.js": "app.get('/health', h);",
        "src/other/index.ts": "export {};",
      },
    );
    const src = join(dir, "src");
    const scan = createDoctorSourceScan();
    // AK-Lmn reproduction: no sourcemap, and other/index.ts is not the
    // source of build/index.js — the handwritten JS must not be excluded,
    // or its health route disappears from Doctor.
    expect(scan.listSourceFiles(src).sort()).toEqual([
      join(src, "build", "index.js"),
      join(src, "other", "index.ts"),
    ]);
    expect(checkHealthRoutes(root, scan).didPass).toBe(true);
  });

  it("excludes JS in build/ only when its corresponding TS source is at the mirrored relative path", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        // Genuine tsc layout: build/nested/tool.js is compiled from
        // nested/tool.ts once the generated directory is accounted for.
        "src/build/nested/tool.js": "export {};",
        "src/nested/tool.ts": "export {};",
        // Same stem in an unrelated directory is not a counterpart.
        "src/build/loose.js": "export {};",
        "src/other/loose.ts": "export {};",
      },
    );
    const src = join(dir, "src");
    expect(createDoctorSourceScan().listSourceFiles(src).sort()).toEqual([
      join(src, "build", "loose.js"),
      join(src, "nested", "tool.ts"),
      join(src, "other", "loose.ts"),
    ]);
  });

  it("keeps per-caller test filtering: basename for health, relative segments for wiring", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "export {};",
        "src/index.test.ts": "export {};",
        "src/test/helper.ts": "export {};",
        "src/nested/test/deep.ts": "export {};",
        "src/tests/ignored.ts": "export {};",
      },
    );
    const src = join(dir, "src");
    const scan = createDoctorSourceScan();

    // Wiring (default): test/spec basenames and test/tests/__tests__ segments
    // relative to the scanned root are excluded.
    expect(scan.listSourceFiles(src)).toEqual([join(src, "index.ts")]);
    // Health legacy: only the basename matters, so files under a nested
    // `test/` directory still count (the `tests/` dir itself is never walked).
    expect(scan.listSourceFiles(src, undefined, { testFiles: "basename" }).sort()).toEqual([
      join(src, "index.ts"),
      join(src, "nested", "test", "deep.ts"),
      join(src, "test", "helper.ts"),
    ]);
  });

  it("does not exclude files because an ancestor project segment is named test", () => {
    const ancestorRoot = join(root, "test", "ancestor-project");
    const apiDir = join(ancestorRoot, "services", "shop", "orders-api");
    mkdirSync(join(apiDir, "src"), { recursive: true });
    mkdirSync(join(ancestorRoot, ".flisk"), { recursive: true });
    writeFileSync(
      join(ancestorRoot, ".flisk", "project.json"),
      JSON.stringify({ project: { name: "shop" } }),
    );
    writeFileSync(
      join(apiDir, "service.json"),
      JSON.stringify({ appName: "orders-api", stack: "shop", appType: "backend", port: 4000 }),
    );
    writeFileSync(join(apiDir, "package.json"), "{}");
    writeFileSync(
      join(apiDir, "src", "index.ts"),
      "app.get('/health', (c) => c.json({ status: 'ok' }));",
    );
    writeFileSync(
      join(apiDir, "src", "db.ts"),
      'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
    );

    const scan = createDoctorSourceScan();
    expect(scan.listSourceFiles(join(apiDir, "src")).sort()).toEqual([
      join(apiDir, "src", "db.ts"),
      join(apiDir, "src", "index.ts"),
    ]);
    expect(checkHealthRoutes(ancestorRoot, scan).didPass).toBe(true);
    expect(checkMigrationsInApi(ancestorRoot, scan).message.replace(/\\/g, "/")).toContain(
      "src/db.ts",
    );
  });

  it("surfaces unreadable files and directories only to strict callers", () => {
    const dir = service("orders-api", { appType: "backend" }, { "src/index.ts": "export {};" });
    const file = join(dir, "src", "index.ts");
    const missing = join(dir, "src", "gone.ts");
    const missingDir = join(dir, "src", "nope");
    const { scan, readsOf } = countingScan();

    // Legacy wiring behaviour: guarded reads/listings degrade to undefined/[].
    expect(scan.readText(missing)).toBeUndefined();
    expect(scan.listSourceFiles(missingDir)).toEqual([]);
    // Legacy health/URL behaviour: the same failures surface as errors, and a
    // failed read is never cached as empty content — a later strict read retries.
    expect(() => scan.readTextStrict(missing)).toThrow();
    expect(() => scan.listSourceFiles(missingDir, undefined, { throwOnListError: true })).toThrow();
    writeFileSync(missing, "export {};");
    expect(scan.readTextStrict(missing)).toBe("export {};");
    expect(readsOf(missing)).toBe(3);
    expect(scan.readText(file)).toBe("export {};");
  });

  it("does not let a guarded partial listing hide a nested error from a later strict listing", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "export {};",
        "src/nested/inner.ts": "export {};",
      },
    );
    const src = join(dir, "src");
    const nested = join(src, "nested");
    const listCounts = new Map<string, number>();
    const scan = createDoctorSourceScan({
      readDir: (readDirPath) => {
        const key = resolve(readDirPath);
        listCounts.set(key, (listCounts.get(key) ?? 0) + 1);
        if (key === resolve(nested)) throw new Error("EACCES: nested listing failed");
        return readdirSync(readDirPath, { withFileTypes: true });
      },
    });

    // Guarded (migrations-style) listing: partial results, error swallowed.
    expect(scan.listSourceFiles(src)).toEqual([join(src, "index.ts")]);
    // Strict (health-style) listing of the same ancestor on the same scan:
    // the original nested error surfaces instead of the cached partial list.
    expect(() => scan.listSourceFiles(src, undefined, { throwOnListError: true })).toThrow(
      "EACCES: nested listing failed",
    );
    // Neither directory was listed again — the error came from the cache entry.
    expect(listCounts.get(resolve(src))).toBe(1);
    expect(listCounts.get(resolve(nested))).toBe(1);
    // A later guarded listing still returns the same partial results.
    expect(scan.listSourceFiles(src)).toEqual([join(src, "index.ts")]);
    expect(listCounts.get(resolve(src))).toBe(1);
  });
});

describe("doctor checks sharing one source scan (#879)", () => {
  it("reads each backend src file once across the health-route and migration checks", () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/health', (c) => c.json({ status: 'ok' }));",
        "src/db.ts": 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
      },
    );
    const { scan, readsOf } = countingScan();

    const health = checkHealthRoutes(root, scan);
    const migrations = checkMigrationsInApi(root, scan);

    // Diagnostics unchanged…
    expect(health.didPass).toBe(true);
    expect(migrations.didPass).toBe(false);
    expect(migrations.message.replace(/\\/g, "/")).toContain("src/db.ts");
    // …and each src file was read once in total, not once per check.
    expect(readsOf(join(dir, "src", "index.ts"))).toBe(1);
    expect(readsOf(join(dir, "src", "db.ts"))).toBe(1);
  });

  it("keeps the migration check's broad extensions and the health check's narrow ones", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/orders', h);",
        // A migration command in a .vue file is flagged (broad set)…
        "src/page.vue": "prisma migrate deploy",
        // …but a health route only in a .jsx file does not satisfy the health check (narrow set).
        "src/widget.jsx": "app.get('/health', h);",
      },
    );
    const scan = createDoctorSourceScan();
    expect(checkMigrationsInApi(root, scan).message.replace(/\\/g, "/")).toContain("src/page.vue");
    expect(checkHealthRoutes(root, scan).didPass).toBe(false);
  });

  it("keeps the frontend URL check's broad extensions through the shared scan", () => {
    service("orders-api", { appType: "backend", port: 4100 });
    service(
      "web",
      { appType: "frontend", port: 3300 },
      { "src/page.vue": "fetch('http://localhost:4100')" },
    );
    const result = checkFrontendBackendUrls(root, createDoctorSourceScan());
    expect(result.didPass).toBe(false);
    expect(result.message.replace(/\\/g, "/")).toContain(
      "src/page.vue:1 calls localhost:4100 (orders-api)",
    );
  });

  it("does not count a health route that only exists in generated build output", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/orders', h);",
        "src/build/compiled.js": "app.get('/health', h);",
        "src/build/compiled.js.map": "{}",
      },
    );
    expect(checkHealthRoutes(root, createDoctorSourceScan()).didPass).toBe(false);
  });

  it("counts application source under src/build/ and src/coverage/", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/build/api.ts": "app.get('/health', h);",
        "src/coverage/db.ts": 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
      },
    );
    const scan = createDoctorSourceScan();
    expect(checkHealthRoutes(root, scan).didPass).toBe(true);
    expect(checkMigrationsInApi(root, scan).message.replace(/\\/g, "/")).toContain(
      "src/coverage/db.ts",
    );
  });

  it("keeps application source in mixed build/coverage directories next to generated artifacts", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        // Mixed build/: a real health route in TS next to generated output.
        "src/build/api.ts": "app.get('/health', h);",
        "src/build/compiled.js": "app.get('/orders', h);",
        "src/build/compiled.js.map": "{}",
        // Mixed coverage/: a real migration command in TS next to a report.
        "src/coverage/db.ts": 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
        "src/coverage/lcov.info": "TN:",
      },
    );
    const src = join(root, "services", "shop", "orders-api", "src");
    const scan = createDoctorSourceScan();
    // The TS application files survive; only the generated JS (sourcemap
    // sibling) is filtered out.
    expect(scan.listSourceFiles(src).sort()).toEqual([
      join(src, "build", "api.ts"),
      join(src, "coverage", "db.ts"),
    ]);
    expect(checkHealthRoutes(root, scan).didPass).toBe(true);
    expect(checkMigrationsInApi(root, scan).message.replace(/\\/g, "/")).toContain(
      "src/coverage/db.ts",
    );
  });

  it("still excludes recognisable generated coverage output from the migration check", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/health', h);",
        "src/coverage/index.js": 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
        "src/coverage/lcov.info": "TN:",
      },
    );
    expect(checkMigrationsInApi(root, createDoctorSourceScan()).didPass).toBe(true);
  });

  it("stays correct when checks run concurrently (--all) on one scan", async () => {
    const dir = service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/health', (c) => c.json({ status: 'ok' }));",
        "src/db.ts": 'execFileSync("bunx", ["prisma", "migrate", "deploy"]);',
      },
    );
    const { scan, readsOf } = countingScan();

    const [health, migrations] = await Promise.all([
      Promise.resolve().then(() => checkHealthRoutes(root, scan)),
      Promise.resolve().then(() => checkMigrationsInApi(root, scan)),
    ]);

    expect(health.didPass).toBe(true);
    expect(migrations.message.replace(/\\/g, "/")).toContain("src/db.ts");
    expect(readsOf(join(dir, "src", "index.ts"))).toBe(1);
    expect(readsOf(join(dir, "src", "db.ts"))).toBe(1);
  });

  it("counts a health route under a nested test/ directory (legacy health semantics)", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/orders', h);",
        "src/test/health.ts": "app.get('/health', h);",
      },
    );
    expect(checkHealthRoutes(root, createDoctorSourceScan()).didPass).toBe(true);
  });

  it("does not count a health route that only exists in a .test. basename", () => {
    service(
      "orders-api",
      { appType: "backend" },
      {
        "src/index.ts": "app.get('/orders', h);",
        "src/index.test.ts": "app.get('/health', h);",
      },
    );
    expect(checkHealthRoutes(root, createDoctorSourceScan()).didPass).toBe(false);
  });

  it("excludes nested test/ directories from the migration and URL checks (legacy wiring semantics)", () => {
    service("orders-api", { appType: "backend", port: 4100 });
    service(
      "web",
      {
        appType: "frontend",
        port: 3300,
      },
      {
        "src/test/helper.ts": "fetch('http://localhost:4100')",
        "src/test/migrate.ts": "prisma migrate deploy",
      },
    );
    const scan = createDoctorSourceScan();
    expect(checkFrontendBackendUrls(root, scan).didPass).toBe(true);
    // The backend fixture has no src of its own; give the migration check a
    // backend src file under test/ and confirm it stays unflagged.
    service(
      "orders-api",
      { appType: "backend", port: 4100 },
      { "src/test/migrate.ts": "prisma migrate deploy" },
    );
    expect(checkMigrationsInApi(root, createDoctorSourceScan()).didPass).toBe(true);
  });

  it("preserves per-caller unreadable-file behaviour", () => {
    service(
      "orders-api",
      { appType: "backend", port: 4100 },
      {
        "src/index.ts": "app.get('/health', h);",
        "src/db.ts": "prisma migrate deploy",
      },
    );
    service(
      "web",
      { appType: "frontend", port: 3300 },
      { "src/page.ts": "fetch('http://localhost:4100')" },
    );
    const throwingScan = createDoctorSourceScan({
      readFile: () => {
        throw new Error("EACCES: simulated unreadable file");
      },
    });
    // Health and URL checks surfaced read errors before the shared scan.
    expect(() => checkHealthRoutes(root, throwingScan)).toThrow("EACCES");
    expect(() => checkFrontendBackendUrls(root, throwingScan)).toThrow("EACCES");
    // The migrations check always used the guarded read: unreadable looks absent.
    expect(checkMigrationsInApi(root, throwingScan).didPass).toBe(true);
  });
});
