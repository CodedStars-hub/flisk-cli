// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../utils/which.js";

const CLI_BIN = resolve(import.meta.dirname, "../../../bin/flisk.js");

function makeTestEnv(dirs: string[]): NodeJS.ProcessEnv {
  if (findOnPath("bun")) return process.env;
  const binDir = mkdtempSync(join(tmpdir(), "flisk-ci-bun-shim-"));
  dirs.push(binDir);
  const bunShim = join(binDir, process.platform === "win32" ? "bun.cmd" : "bun");
  writeFileSync(
    bunShim,
    process.platform === "win32" ? "@echo 1.2.21\r\n" : "#!/bin/sh\necho 1.2.21\n",
  );
  if (process.platform !== "win32") chmodSync(bunShim, 0o755);
  return { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` };
}

function runFlisk(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
      cwd,
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    const execErr = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: execErr.status ?? 1,
      stdout: execErr.stdout ?? "",
      stderr: execErr.stderr ?? "",
    };
  }
}

function runWorkflowSteps(
  repoDir: string,
  env: NodeJS.ProcessEnv,
): { status: number; stdout: string; stderr: string } {
  if (!existsSync(join(repoDir, ".flisk", ".flisk-out"))) {
    const regen = runFlisk(["config", "regenerate"], repoDir, env);
    if (regen.status !== 0) return regen;
  }
  return runFlisk(["config", "verify", "--json"], repoDir, env);
}

function commitAndClone(sourceDir: string, cloneDir: string): void {
  execFileSync("git", ["init"], { cwd: sourceDir, stdio: "pipe" });
  execFileSync("git", ["config", "user.email", "ci-test@example.com"], {
    cwd: sourceDir,
    stdio: "pipe",
  });
  execFileSync("git", ["config", "user.name", "CI Test"], { cwd: sourceDir, stdio: "pipe" });
  execFileSync("git", ["add", "-A"], { cwd: sourceDir, stdio: "pipe" });
  execFileSync("git", ["commit", "-m", "base"], { cwd: sourceDir, stdio: "pipe" });
  execFileSync("git", ["clone", sourceDir, cloneDir], { stdio: "pipe" });
}

describe("CI workflow on fresh checkout (#1001)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makePair(prefix: string): { source: string; clone: string } {
    const base = mkdtempSync(join(tmpdir(), `flisk-ci-${prefix}-`));
    dirs.push(base);
    const source = join(base, "src");
    const clone = join(base, "clone");
    mkdirSync(source, { recursive: true });
    return { source, clone };
  }

  it("passes on a fresh clone of a bare project and lists .github/workflows/flisk.yml in project output", () => {
    const env = makeTestEnv(dirs);
    const { source, clone } = makePair("bare");
    const init = runFlisk(["project", "--yes"], source, env);
    expect(init.status).toBe(0);
    expect(init.stdout).toContain(".github/workflows/flisk.yml");

    commitAndClone(source, clone);
    expect(existsSync(join(clone, ".flisk", ".flisk-out"))).toBe(false);

    const verify = runWorkflowSteps(clone, env);
    expect(verify.status).toBe(0);
    expect(JSON.parse(verify.stdout).data.valid).toBe(true);
  }, 30_000);

  it("passes on a fresh clone of a Docker project with a backend resource", () => {
    const env = makeTestEnv(dirs);
    const { source, clone } = makePair("docker");
    expect(runFlisk(["project", "--yes"], source, env).status).toBe(0);
    expect(runFlisk(["resource", "api", "--type", "backend", "--yes"], source, env).status).toBe(0);

    commitAndClone(source, clone);
    expect(existsSync(join(clone, ".flisk", ".flisk-out"))).toBe(false);

    const verify = runWorkflowSteps(clone, env);
    expect(verify.status).toBe(0);
    expect(JSON.parse(verify.stdout).data.valid).toBe(true);
  }, 30_000);

  it("passes on a fresh clone of a local-process project", () => {
    const env = makeTestEnv(dirs);
    const { source, clone } = makePair("local");
    expect(runFlisk(["project", "--yes"], source, env).status).toBe(0);
    const svcDir = join(source, "services", "main", "api");
    mkdirSync(svcDir, { recursive: true });
    writeFileSync(
      join(svcDir, "service.json"),
      JSON.stringify({
        schemaVersion: 1,
        appName: "api",
        appType: "backend",
        stack: "main",
        command: "node server.js",
        port: 4000,
      }),
    );

    commitAndClone(source, clone);
    const verify = runWorkflowSteps(clone, env);
    expect(verify.status).toBe(0);
    expect(JSON.parse(verify.stdout).data.valid).toBe(true);
  }, 30_000);

  it("still fails on real drift when generated files are committed", () => {
    const env = makeTestEnv(dirs);
    const { source } = makePair("drift");
    expect(runFlisk(["project", "--yes"], source, env).status).toBe(0);
    const tiltfile = join(source, ".flisk", ".flisk-out", "Tiltfile");
    writeFileSync(tiltfile, `${readFileSync(tiltfile, "utf-8")}\n# hand-edited drift\n`);

    const verify = runWorkflowSteps(source, env);
    expect(verify.status).toBe(1);
    expect(JSON.parse(verify.stdout).data.valid).toBe(false);
  }, 30_000);
});
