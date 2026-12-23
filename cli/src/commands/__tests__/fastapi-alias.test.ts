// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installFakePrograms, runFlisk } from "../../test-support/index.js";

/**
 * #548: the tool catalogue offers FastAPI, but `create --backend fastapi` and
 * `resource --framework fastapi` rejected the name. All three commands now scaffold the
 * same Python backend, whose generated app is FastAPI.
 */
describe("fastapi names the Python backend in create, resource and tool add (#548)", () => {
  // Create gates on the programs the local project needs (#1114); a runner need not have
  // uvicorn installed for the Python scaffold to be checked.
  let restorePrograms = () => {};
  beforeAll(() => {
    restorePrograms = installFakePrograms(["uvicorn"]);
  });
  afterAll(() => restorePrograms());
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "flisk-fastapi-alias-"));
  });

  afterEach(() => {
    if (dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true });
  });

  /** Every service.json under `root` that records the Python language. */
  function pythonServices(root: string): string[] {
    return readdirSync(root).flatMap((entry) => {
      const path = join(root, entry);
      if (statSync(path).isDirectory()) return pythonServices(path);
      if (entry !== "service.json") return [];
      const service = JSON.parse(readFileSync(path, "utf-8")) as { language?: string };
      return service.language === "python" ? [path] : [];
    });
  }

  function expectFastApiScaffold(root: string): void {
    const services = pythonServices(root);
    expect(services).toHaveLength(1);
    const serviceDir = join(services[0] as string, "..");
    expect(readFileSync(join(serviceDir, "pyproject.toml"), "utf-8")).toMatch(/fastapi==/);
    expect(readFileSync(join(serviceDir, "src", "main.py"), "utf-8")).toContain("FastAPI(title=");
  }

  it("flisk create --backend fastapi scaffolds the Python backend", () => {
    const result = runFlisk(
      ["create", "api", "--backend", "fastapi", "--language", "python", "--yes"],
      { cwd: dir, timeout: 120_000 },
    );
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expectFastApiScaffold(join(dir, "api"));
  }, 120_000);

  it("flisk resource --framework fastapi scaffolds the Python backend", () => {
    const project = runFlisk(["project", "--yes", "--name", "shop"], { cwd: dir });
    expect(project.status, `${project.stdout}${project.stderr}`).toBe(0);

    const result = runFlisk(
      [
        "resource",
        "api",
        "--type",
        "backend",
        "--framework",
        "fastapi",
        "--language",
        "python",
        "--local",
        "--yes",
      ],
      { cwd: dir, timeout: 120_000 },
    );
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expectFastApiScaffold(dir);
  }, 120_000);

  it("flisk resource --framework fastapi needs no --language, and rejects another one", () => {
    const project = runFlisk(["project", "--yes", "--name", "shop"], { cwd: dir });
    expect(project.status, `${project.stdout}${project.stderr}`).toBe(0);

    const conflict = runFlisk(
      [
        "resource",
        "api",
        "--type",
        "backend",
        "--framework",
        "fastapi",
        "--language",
        "go",
        "--yes",
      ],
      { cwd: dir },
    );
    expect(conflict.status).not.toBe(0);
    expect(`${conflict.stdout}${conflict.stderr}`).toContain(
      "--framework fastapi runs on python, not go",
    );
    expect(pythonServices(dir)).toEqual([]);

    const result = runFlisk(
      ["resource", "api", "--type", "backend", "--framework", "fastapi", "--local", "--yes"],
      { cwd: dir, timeout: 120_000 },
    );
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expectFastApiScaffold(dir);
  }, 120_000);

  it("flisk tool add fastapi scaffolds the same Python backend, and its catalogue command is accepted", () => {
    const project = runFlisk(["project", "--yes", "--name", "shop"], { cwd: dir });
    expect(project.status, `${project.stdout}${project.stderr}`).toBe(0);

    const list = runFlisk(["tool", "list", "--json"], { cwd: dir });
    expect(list.status, `${list.stdout}${list.stderr}`).toBe(0);
    const catalogue = JSON.parse(list.stdout) as {
      data: { tools: Array<{ id: string; command?: string }> };
    };
    const fastapi = catalogue.data.tools.find((tool) => tool.id === "fastapi");
    expect(fastapi?.command).toBe("flisk resource server --type backend --language python --yes");

    const result = runFlisk(["tool", "add", "fastapi", "orders", "--stack", "shop", "--yes"], {
      cwd: dir,
      timeout: 120_000,
    });
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expectFastApiScaffold(dir);
  }, 120_000);
});
