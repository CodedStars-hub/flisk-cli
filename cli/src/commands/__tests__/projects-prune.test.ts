// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDir, parseEnvelope, runCommandInProcess } from "../../test-support/index.js";

const mocks = vi.hoisted(() => ({
  findStaleProjects: vi.fn(),
  pruneStaleProjects: vi.fn(),
  promptConfirm: vi.fn(),
}));

vi.mock("../../utils/stale-projects.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/stale-projects.js")>()),
  findStaleProjects: mocks.findStaleProjects,
  pruneStaleProjects: mocks.pruneStaleProjects,
}));

vi.mock("../../utils/prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/prompt.js")>()),
  promptConfirm: mocks.promptConfirm,
}));

function stale(name: string, recorded: boolean, volumeCount = 1, running = false) {
  return {
    name,
    recordedPath: `/gone/${name}`,
    containers: running ? [`${name}-web-1`] : [],
    volumes: volumeCount > 0 ? [`${name}_data`] : [],
    networks: [],
    images: [],
    recorded,
    running,
    containerCount: running ? 1 : 0,
    volumeCount,
    networkCount: 0,
    imageCount: 0,
    estimatedSizeBytes: 0,
    estimatedSize: "0 B",
    cleanupCommand: recorded && !running ? "flisk projects --stale --prune" : "",
  };
}

async function runProjects(args: string[], tty: boolean) {
  Object.defineProperty(process.stdin, "isTTY", { value: tty, configurable: true });
  vi.resetModules();
  const command: Command = (await import("../projects.js")).projectsCommand;
  return runCommandInProcess(command, args, createTempDir("flisk-prune-confirm-"));
}

function mockStaleReport(staleProjects: ReturnType<typeof stale>[], totalSize = "0 B") {
  mocks.findStaleProjects.mockReturnValue({
    staleProjects,
    totalContainers: staleProjects.reduce((n, p) => n + p.containerCount, 0),
    totalVolumes: staleProjects.reduce((n, p) => n + p.volumeCount, 0),
    totalNetworks: staleProjects.reduce((n, p) => n + p.networkCount, 0),
    totalImages: staleProjects.reduce((n, p) => n + p.imageCount, 0),
    totalProjects: staleProjects.length,
    totalSize,
    totalSizeBytes: staleProjects.reduce((sum, project) => sum + project.estimatedSizeBytes, 0),
  });
}

describe("flisk projects --stale --prune confirmation", () => {
  const originalTty = process.stdin.isTTY;

  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.findStaleProjects.mockReturnValue({ staleProjects: [stale("old-shop", true)] });
    mocks.pruneStaleProjects.mockReturnValue({ projects: [], skipped: [] });
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: originalTty, configurable: true });
  });

  it.each([false, true].flatMap((json) => [false, true].map((prune) => ({ json, prune }))))(
    "refuses an incomplete Docker inventory (JSON: $json, prune: $prune)",
    async ({ json, prune }) => {
      mocks.findStaleProjects.mockResolvedValue({
        staleProjects: [],
        totalProjects: 0,
        dockerQueryFailed: true,
      });
      const result = await runProjects(
        ["--stale", ...(prune ? ["--prune", "--yes"] : []), ...(json ? ["--json"] : [])],
        false,
      );
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toContain("Docker could not be queried");
      expect(result.stdout + result.stderr).not.toContain("No stale projects found");
      if (json) {
        expect(parseEnvelope(result.stdout)).toMatchObject({
          data: null,
          errors: [{ code: "DOCKER_NOT_RESPONDING" }],
        });
      }
      expect(mocks.pruneStaleProjects).not.toHaveBeenCalled();
      expect(mocks.promptConfirm).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["no terminal", ["--stale", "--prune"], false],
    ["--json", ["--stale", "--prune", "--json"], true],
  ])("refuses to delete without --yes when it cannot ask (%s)", async (_label, args, tty) => {
    const result = await runProjects(args as string[], tty as boolean);

    expect(mocks.pruneStaleProjects).not.toHaveBeenCalled();
    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain("needs confirmation");
    expect(`${result.stdout}${result.stderr}`).toContain("old-shop_data");
  });

  it("deletes without asking with --yes", async () => {
    await runProjects(["--stale", "--prune", "--yes"], false);

    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(mocks.pruneStaleProjects).toHaveBeenCalledTimes(1);
  });

  it("asks in a terminal, defaulting to no, and deletes on yes", async () => {
    mocks.promptConfirm.mockResolvedValue(true);

    const result = await runProjects(["--stale", "--prune"], true);

    expect(mocks.promptConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        initial: false,
        message: expect.stringContaining("database data included"),
      }),
    );
    expect(result.stdout).toContain("old-shop");
    expect(result.stdout).toContain("old-shop_data");
    expect(mocks.pruneStaleProjects).toHaveBeenCalledTimes(1);
  });

  it("shows running: true/false in --stale text & JSON output and omits --prune for running projects (#198)", async () => {
    const stoppedProj = {
      ...stale("stopped-proj", true, 1, false),
      estimatedSizeBytes: 10 * 1024 * 1024,
      estimatedSize: "10.0 MB",
    };
    const runningProj = {
      ...stale("running-proj", true, 2, true),
      volumes: ["running_pg1", "running_pg2"],
      estimatedSizeBytes: 200 * 1024 * 1024,
      estimatedSize: "200.0 MB",
    };
    mockStaleReport([stoppedProj, runningProj], "210.0 MB");

    const textResult = await runProjects(["--stale"], false);
    expect(textResult.stdout).toContain("running: false");
    expect(textResult.stdout).toContain("running: true");
    expect(textResult.stdout).toContain("Found 2 stale projects (210.0 MB total space used):");
    expect(textResult.stdout).toContain("Stopped (1 project, 10.0 MB):");
    expect(textResult.stdout).toContain(
      "Directory missing, containers still running (1 project, 200.0 MB):",
    );

    const jsonResult = await runProjects(["--stale", "--json"], false);
    const envelope = parseEnvelope(jsonResult.stdout);
    expect(envelope.data).toMatchObject({
      totalProjects: 2,
      totalSize: "210.0 MB",
      totalSizeBytes: 210 * 1024 * 1024,
    });
    const listed = (envelope.data as { staleProjects: Array<{ name: string; running: boolean }> })
      .staleProjects;
    expect(listed.find((p) => p.name === "stopped-proj")?.running).toBe(false);
    expect(listed.find((p) => p.name === "running-proj")?.running).toBe(true);
  });

  it("excludes running projects from --prune --yes by default unless --force is passed (#198)", async () => {
    const runningProj = stale("running-proj", true, 1, true);
    mockStaleReport([runningProj]);
    mocks.pruneStaleProjects.mockReturnValue({
      projects: [],
      skipped: [],
      skippedRunning: ["running-proj"],
    });

    const excluded = await runProjects(["--stale", "--prune", "--yes"], false);
    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(mocks.pruneStaleProjects).toHaveBeenCalledWith([runningProj], { force: false });
    expect(excluded.stdout).toContain("running-proj");
    expect(excluded.stdout).toContain("--force");

    await runProjects(["--stale", "--prune", "--yes", "--force"], false);
    expect(mocks.pruneStaleProjects).toHaveBeenCalledWith([runningProj], { force: true });
  });

  it("deletes nothing when the answer is no or the prompt is cancelled", async () => {
    mocks.promptConfirm.mockResolvedValueOnce(false);
    expect((await runProjects(["--stale", "--prune"], true)).stdout).toContain("Nothing deleted.");

    mocks.promptConfirm.mockRejectedValueOnce(new Error("cancelled"));
    expect((await runProjects(["--stale", "--prune"], true)).stdout).toContain("Nothing deleted.");

    expect(mocks.pruneStaleProjects).not.toHaveBeenCalled();
  });

  it("does not ask when nothing it could delete is listed", async () => {
    mocks.findStaleProjects.mockReturnValue({ staleProjects: [stale("not-flisk", false)] });

    await runProjects(["--stale", "--prune"], false);

    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(mocks.pruneStaleProjects).toHaveBeenCalledTimes(1);
  });

  it("prunes registry-only stale records without prompting even without --yes or TTY", async () => {
    const registryOnly = stale("cmd-only", true, 0);
    mocks.findStaleProjects.mockReturnValue({
      staleProjects: [registryOnly],
      totalContainers: 0,
      totalVolumes: 0,
      totalNetworks: 0,
      totalImages: 0,
      totalProjects: 1,
      totalSize: "0 B",
    });
    mocks.pruneStaleProjects.mockReturnValue({
      projects: [
        {
          name: "cmd-only",
          removed: { containers: [], volumes: [], networks: [], images: [] },
          kept: [],
        },
      ],
      skipped: [],
    });

    const staleView = await runProjects(["--stale"], false);
    expect(staleView.stdout).toContain("Docker objects: none (registry record only)");

    const pruneResult = await runProjects(["--stale", "--prune"], false);
    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(mocks.pruneStaleProjects).toHaveBeenCalledTimes(1);
    expect(pruneResult.status).toBeUndefined();
    expect(pruneResult.stdout).toContain("Removed registry record (no Docker leftovers)");

    const jsonResult = await runProjects(["--stale", "--prune", "--json"], true);
    expect(mocks.promptConfirm).not.toHaveBeenCalled();
    expect(mocks.pruneStaleProjects).toHaveBeenCalledTimes(2);
    expect(jsonResult.status).toBeUndefined();
    const envelope = parseEnvelope(jsonResult.stdout);
    expect(envelope.errors).toEqual([]);
  });
});
