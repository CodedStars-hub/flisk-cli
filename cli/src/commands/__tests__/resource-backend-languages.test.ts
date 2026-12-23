// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BACKEND_LANGUAGES, DEFAULT_BACKEND_LANGUAGE } from "../../backend-languages/registry.js";
import { expectBackendScaffold, expectServiceGitignore } from "../../test-support/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const cliBin = join(repoRoot, "cli", "bin", "flisk.js");

function flisk(args: string[], cwd: string, input = "y\n") {
  return spawnSync(
    process.execPath,
    [cliBin, ...args, ...(args[0] === "resource" ? ["--yes"] : [])],
    {
      cwd,
      encoding: "utf-8",
      input,
      env: { ...process.env, FLISK_EXTENSION_SOURCE: repoRoot },
    },
  );
}

function listFiles(root: string, dir = root): string[] {
  return readdirSync(dir)
    .flatMap((entry) => {
      const path = join(dir, entry);
      return statSync(path).isDirectory()
        ? listFiles(root, path)
        : [relative(root, path).split("\\").join("/")];
    })
    .sort();
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

// Captured from the CLI on main before the provider extraction: `flisk resource orders-api
// --type backend --stack shop` with no --language. Any drift here changes historical output.
// The service.json hash was re-captured on purpose, twice, so a fresh scaffold writes the keys the engine reads and trips no warning:
// the unread `healthCheck` became `healthCheckPath` (#402), and the deprecated `dependencies` became `dependsOn`.
// It was re-captured a third time on 2026-10-21 for the GitHub organisation rename: the only byte that
// changed in the scaffolded service.json is the `$schema` URL, which now points at
// https://flisk.sh/schema.service.json.
// It was re-captured a fifth time on 2026-10-21 for the Flisk rebrand: the generated Dockerfile header now names
// the CLI as Flisk, and that header is the only byte that differs.
// It was re-captured a sixth time on 2026-10-22 for the vitest version: the scaffold writes `vitest: "5.1.0"`.
// vitest 5.0.x crashes npm 10's arborist (loadPeerSet, edgesOut null) when a peer edge is missing; 5.1.0 fixed it.
// The CLI itself still runs vitest 5.0.5 under bun, which is unaffected. That is the only file that differs.
// It was re-captured a seventh time for the frontend starter wiring: the Hono `src/index.ts` now allows CORS from the
// *.localhost frontend origins (hono/cors), so the browser can call /health from the starter page. That is the only file that differs.
// The test scaffold now emits a TODO instead of an always-passing assertion; only the test-file hash changes.
// It was re-captured for #1516: the Bun `src/index.ts` now reads PORT with the shared rule (1-65535, otherwise 3000),
// so `PORT=abc` no longer reaches Bun.serve as a string. That is the only file that differs.
// It was re-captured for #3192: the scaffold's `@types/node` moves to ^22 because vitest 5 peers on ^22 and npm enforces
// the range, so `npm install` in the scaffold no longer fails with ERESOLVE. That is the only file that differs.
// It was re-captured for #4228: the Bun `src/index.ts` now falls back to the port in service.json (4000 here) instead of
// 3000 when PORT is unset, so the source, the Dockerfile and `flisk networks` agree. That is the only file that differs.
// It was re-captured for the vitest pin on 2026-11-18: 5.1.0 crashes npm 10.9.9's arborist again (edgesOut null) now that its
// transitive tree moved, so the scaffold writes `vitest: "5.1.1"`. That is the only byte that differs, in package.json.
// It gained `biome.json`: the scaffold's `lint` script is `biome check .`, and without a config Biome's tab and
// double-quote defaults failed the scaffold's own check. The other files are unchanged.
// It was re-captured for #3800: the service now gets a `.gitignore` for its TypeScript build outputs. That is the only
// added file; every historical file is unchanged.
// Re-captured for #5391: package test scripts/dependency and smoke-test import use Bun.
// Re-captured for #5420: the package gains a no-emit typecheck script, tsconfig.json extends the shared strict
// base, and tsconfig.test.json is added. Re-captured for #5480: the service package is scoped to the project name
// (`@shop/orders-api` in this pinned project) instead of the literal `@project/orders-api`.
// Re-captured for #153: the Bun `src/index.ts` uses template literals and `const allReady`, and the
// Re-captured for #1004: tsconfig.test.json now lists "types": ["node", "bun"] so the scaffolded
// bun:test imports typecheck. That is the only file that differs.
// backend `biome.json` drops the `useConst`/`useTemplate` carve-outs, so the scaffold passes its own
// `biome check .` under the recommended rules. Those are the only two files that differ.
const BUN_BASELINE: Record<string, string> = {
  ".gitignore": "28b3d7404a364c3fd521f1ba30bce6fe78e22ec2a03daa817bf7731bbb775a91",
  Dockerfile: "ab9eccc0e49b03ed292bcffeb84e59dcc1a35d7e54170a489242df549fa7d11e",
  "biome.json": "4335f55931fc6b92ce8116f6e3ce43d0d2ceea4c1f0bc57dd778bb56ca0ebb20",
  "package.json": "6d3a7cae60bbe47ef5a1ffe96fba263732f5763a8029ae89b15591884de4312c",
  "service.json": "550245dee287700a34fabbe6b5adc0620d19ec9d6ac767e9b869075cc4900357",
  "src/index.ts": "ec79022700156a478c68f1a497bb16c2dbf44c816b3c41bdbc717cf564cb2879",
  "tests/orders-api.test.ts": "33c79ff360251f3795409dee54ee846dd5badb5eedb3fe92628b6dcf182be862",
  "tsconfig.json": "79a89a4a6fc050ca36cf5c1cc6127dac3de41b19a9072a4f1a349cf724ccd2b6",
  "tsconfig.test.json": "76ad5dc755a13d74de91864b367dd29786edfea063e6768bf68a35698a1c31ca",
};

describe("backend language registry", () => {
  it("keeps Bun the default and registers exactly bun, go, node, python, rattle, rust", () => {
    expect(DEFAULT_BACKEND_LANGUAGE).toBe("bun");
    expect(Object.keys(BACKEND_LANGUAGES).sort()).toEqual([
      "bun",
      "go",
      "node",
      "python",
      "rattle",
      "rust",
    ]);
  });

  it("keeps the service schema open to every registered language", () => {
    const schema = JSON.parse(
      readFileSync(join(repoRoot, "runtime", "engine", "schemas", "service-schema.json"), "utf-8"),
    );
    expect(schema.properties.language.enum).toBeUndefined();
    const idPattern = new RegExp(schema.properties.language.pattern);
    for (const id of Object.keys(BACKEND_LANGUAGES)) expect(id).toMatch(idPattern);
  });

  it("does not add generated-service dependencies to the CLI package", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "cli", "package.json"), "utf-8"));
    const all = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    for (const forbidden of ["fastapi", "uvicorn", "@hono/node-server"]) {
      expect(all).not.toContain(forbidden);
    }
  });
});

describe("flisk resource --language", () => {
  let projectRoot = "";

  beforeAll(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "flisk-backend-language-"));
    execFileSync(process.execPath, [cliBin, "project", "--yes", "--name", "shop"], {
      cwd: projectRoot,
      env: { ...process.env, FLISK_EXTENSION_SOURCE: repoRoot },
    });
  }, 30000);

  afterAll(() => {
    if (projectRoot.startsWith(tmpdir())) rmSync(projectRoot, { recursive: true, force: true });
  });

  const dir = (name: string) => join(projectRoot, "services", "shop", name);
  const service = (name: string) =>
    JSON.parse(readFileSync(join(dir(name), "service.json"), "utf-8"));
  const serviceGitignore = (name: string) => readFileSync(join(dir(name), ".gitignore"), "utf-8");

  const scaffoldBackend = (language: "go" | "rust" | "node", name: string) => {
    const result = flisk(
      ["resource", name, "--type", "backend", "--language", language, "--stack", "shop"],
      projectRoot,
    );
    expect(result.status, result.stderr).toBe(0);
    const root = dir(name);
    expectBackendScaffold(name, service(name), listFiles(root), serviceGitignore(name));
    return root;
  };

  it("keeps the historical Bun output when --language is omitted", () => {
    const result = flisk(
      ["resource", "orders-api", "--type", "backend", "--stack", "shop"],
      projectRoot,
    );
    expect(result.status).toBe(0);

    const root = dir("orders-api");
    expect(listFiles(root)).toEqual(Object.keys(BUN_BASELINE).sort());
    for (const [file, hash] of Object.entries(BUN_BASELINE)) {
      expect(sha(join(root, file)), file).toBe(hash);
    }
    expect(service("orders-api").language).toBeUndefined();

    const base = JSON.parse(readFileSync(join(projectRoot, "tsconfig.base.json"), "utf-8"));
    expect(base.compilerOptions).toMatchObject({
      target: "ES2022",
      module: "ESNext",
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
    });
    const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf-8"));
    expect(tsconfig.extends).toBe("../../../tsconfig.base.json");
    expect(tsconfig.compilerOptions).not.toHaveProperty("target");
    const testTsconfig = JSON.parse(readFileSync(join(root, "tsconfig.test.json"), "utf-8"));
    expect(testTsconfig.extends).toBe("./tsconfig.json");
    expect(testTsconfig.compilerOptions.noEmit).toBe(true);
    expect(testTsconfig.include).toContain("tests/**/*");
    expect(JSON.parse(readFileSync(join(root, "package.json"), "utf-8")).scripts.typecheck).toBe(
      "tsc -p tsconfig.test.json --noEmit",
    );
  });

  it.each(["worker", "mcp", "frontend"] as const)(
    "gives a %s its own TypeScript build-output .gitignore",
    (type) => {
      const name = `ignore-${type}`;
      const result = flisk(["resource", name, "--type", type, "--stack", "shop"], projectRoot);
      expect(result.status, result.stderr).toBe(0);
      expect(listFiles(dir(name))).toContain(".gitignore");
      const sharedIgnores = "dist/\ncoverage/\n*.tsbuildinfo\n";
      const frontendIgnores = type === "frontend" ? "node_modules/\n/.next/\n" : "";
      expect(serviceGitignore(name)).toBe(sharedIgnores + frontendIgnores);
    },
    15000,
  );

  it("keeps a service's existing .gitignore when only registering the folder again", () => {
    const name = "ignore-keep";
    const first = flisk(["resource", name, "--type", "frontend", "--stack", "shop"], projectRoot);
    expect(first.status, first.stderr).toBe(0);
    writeFileSync(join(dir(name), ".gitignore"), "mine\n");
    const second = flisk(["resource", name, "--type", "frontend", "--stack", "shop"], projectRoot);
    expect(second.status, second.stderr).toBe(0);
    expect(serviceGitignore(name)).toBe("mine\n");
  });

  it("scaffolds Python with FastAPI, a pytest smoke test, and no Dockerfile of its own", () => {
    const result = flisk(
      ["resource", "py-api", "--type", "backend", "--language", "python", "--stack", "shop"],
      projectRoot,
    );
    expect(result.status).toBe(0);

    const root = dir("py-api");
    expectBackendScaffold("py-api", service("py-api"), listFiles(root), serviceGitignore("py-api"));
    const pyproject = readFileSync(join(root, "pyproject.toml"), "utf-8");
    expect(pyproject).toMatch(/fastapi==/);
    expect(pyproject).toMatch(/uvicorn\[standard\]==/);
    // The image is generated by the engine, so the scaffold ships no Dockerfile and no build block.
    expect(existsSync(join(root, "Dockerfile"))).toBe(false);
    expect(service("py-api")).not.toHaveProperty("build");
    const healthTest = readFileSync(join(root, "tests/test_health.py"), "utf-8");
    expect(healthTest).toContain('"/health"');
    expect(healthTest).toContain("def test_root()");
    expect(healthTest).toContain('client.get("/")');
  });

  it("scaffolds Go with net/http, a go test smoke test, and no Dockerfile of its own", () => {
    const root = scaffoldBackend("go", "go-api");
    const goTest = readFileSync(join(root, "main_test.go"), "utf-8");
    expect(goTest).toContain("func TestRoot(");
    expect(goTest).toContain('httptest.NewRequest(http.MethodGet, "/", nil)');
    expect(readFileSync(join(root, "go.mod"), "utf-8")).toContain("module go-api");
    const main = readFileSync(join(root, "main.go"), "utf-8");
    expect(main).toContain('os.Getenv("PORT")');
    expect(main).toContain('"GET /health"');
    expect(main).toContain("if err := json.NewEncoder(w).Encode(body); err != nil {");
    expect(main).toContain('log.Printf("failed to encode JSON response: %v", err)');
    // Listening on ":" + port binds every interface, which Traefik needs inside the container network.
    expect(main).toContain('http.ListenAndServe(":"+port');
    // No dependency manifest of Bun's, no Prisma, and the image is generated by the engine.
    expect(existsSync(join(root, "package.json"))).toBe(false);
    expect(existsSync(join(root, "Dockerfile"))).toBe(false);
    expect(service("go-api")).not.toHaveProperty("build");
    // Go keeps its files at the root, so the empty src/ and tests/ folders are not created (Python still gets both).
    expect(existsSync(join(root, "src"))).toBe(false);
    expect(existsSync(join(root, "tests"))).toBe(false);
    expect(service("go-api").featuresEnabled).not.toContain("prisma");
  }, 15000);

  it("scaffolds Rust with axum, a cargo test smoke test, and no Dockerfile of its own", () => {
    const root = scaffoldBackend("rust", "rust-api");
    const cargo = readFileSync(join(root, "Cargo.toml"), "utf-8");
    expect(cargo).toContain('name = "rust-api"');
    // The image copies the release binary by this fixed name, whatever the resource is called.
    expect(cargo).toContain('[[bin]]\nname = "app"');
    expect(cargo).toContain("axum");
    const main = readFileSync(join(root, "src/main.rs"), "utf-8");
    expect(main).toContain('std::env::var("PORT")');
    expect(main).toContain('"/health"');
    expect(main).toContain('format!("0.0.0.0:{port}")');
    expect(main).toContain("#[tokio::test]");
    expect(existsSync(join(root, "package.json"))).toBe(false);
    expect(existsSync(join(root, "Dockerfile"))).toBe(false);
    expect(existsSync(join(root, "tests"))).toBe(false);
    expect(service("rust-api")).not.toHaveProperty("build");
    expect(service("rust-api").featuresEnabled).not.toContain("prisma");
  }, 15000);

  it("scaffolds Node with node:http, node:test, and no Dockerfile of its own", () => {
    const root = scaffoldBackend("node", "node-api");
    // The generated Dockerfile copies package*.json into an empty directory and runs `npm ci`, which fails without a
    // lockfile (#1344). Do the same here: the project root above the service is a workspace, so npm must run elsewhere.
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf-8"));
    expect(lock).toMatchObject({ name: "node-api", lockfileVersion: 3 });
    const isolated = mkdtempSync(join(tmpdir(), "node-api-ci-"));
    try {
      for (const file of ["package.json", "package-lock.json"]) {
        writeFileSync(join(isolated, file), readFileSync(join(root, file)));
      }
      // Windows npm is a .cmd shim: without a shell, spawnSync fails with ENOENT.
      // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true -- fixed argv; the shell is only for the Windows npm .cmd shim
      const ci = spawnSync("npm", ["ci", "--omit=dev"], {
        cwd: isolated,
        encoding: "utf-8",
        shell: process.platform === "win32",
      });
      expect(ci.status, ci.stderr).toBe(0);
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
    expect(pkg.name).toBe("node-api");
    expect(pkg.type).toBe("module");
    expect(pkg.scripts.dev).toBe("node --watch src/index.js");
    // Doctor's Startup Scripts check requires dev, build and start from a backend (#4968);
    // the plain-JS scaffold's build is a syntax check of the entrypoint.
    expect(pkg.scripts.build).toBe("node scripts/tasks.js check");
    expect(pkg.scripts.test).toBe("node scripts/tasks.js test");
    expect(pkg.scripts.lint).toBe("node scripts/tasks.js check");

    const index = readFileSync(join(root, "src/index.js"), "utf-8");
    expect(index).toContain('import http from "node:http"');
    expect(index).toContain('"/health"');
    expect(index).toContain('"0.0.0.0"');

    expect(existsSync(join(root, "Dockerfile"))).toBe(false);
    expect(existsSync(join(root, "tsconfig.json"))).toBe(false);
    expect(service("node-api")).not.toHaveProperty("build");
    expect(service("node-api").featuresEnabled).not.toContain("prisma");
  }, 15000);

  it("rejects a framework for Go like it does for Python", () => {
    const result = flisk(
      [
        "resource",
        "go-fw",
        "--type",
        "backend",
        "--language",
        "go",
        "--framework",
        "express",
        "--stack",
        "shop",
      ],
      projectRoot,
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(/cannot be combined with --language go/);
    expect(existsSync(dir("go-fw"))).toBe(false);
  }, 15000);

  it("persists an explicit bun selection", () => {
    const result = flisk(
      ["resource", "bun-api", "--type", "backend", "--language", "bun", "--stack", "shop"],
      projectRoot,
    );
    expect(result.status).toBe(0);
    expect(service("bun-api").language).toBe("bun");
    expect(listFiles(dir("bun-api"))).toEqual(
      Object.keys(BUN_BASELINE)
        .map((f) => f.replace("orders-api", "bun-api"))
        .sort(),
    );
    expectServiceGitignore("bun-api", serviceGitignore("bun-api"));
  });

  it("writes a biome.json so the scaffold passes its own `biome check .`", () => {
    const result = flisk(
      ["resource", "lint-api", "--type", "backend", "--stack", "shop"],
      projectRoot,
    );
    expect(result.status).toBe(0);
    const biome = JSON.parse(readFileSync(join(dir("lint-api"), "biome.json"), "utf-8"));
    expect(biome.root).toBe(true);
    expect(biome.formatter.enabled).toBe(false);
    // Backends are linted under the recommended rules with no carve-outs, and the tsc
    // output is excluded, so `bun run lint` passes before and after `bun run build` (#153).
    expect(biome.linter.rules).toEqual({ preset: "recommended" });
    expect(biome.files.includes).toContain("!**/dist");
    const pkg = JSON.parse(readFileSync(join(dir("lint-api"), "package.json"), "utf-8"));
    expect(pkg.scripts.lint).toBe("biome check .");
  });

  it("rejects an unknown language before creating the directory", () => {
    const result = flisk(
      ["resource", "ruby-api", "--type", "backend", "--language", "ruby", "--stack", "shop"],
      projectRoot,
    );
    expect(result.status).not.toBe(0);
    const output = `${result.stdout}${result.stderr}`;
    for (const id of ["bun", "python", "go", "rust", "node"]) expect(output).toContain(id);
    expect(existsSync(dir("ruby-api"))).toBe(false);
  });

  it.each(["frontend", "worker", "bring-your-own", "sdk"])(
    "rejects --language on a %s resource",
    (type) => {
      const name = `lang-${type}`;
      const result = flisk(
        ["resource", name, "--type", type, "--language", "python", "--stack", "shop"],
        projectRoot,
      );
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain(
        "--language can only be used with --type backend",
      );
      expect(existsSync(dir(name))).toBe(false);
    },
  );
});
