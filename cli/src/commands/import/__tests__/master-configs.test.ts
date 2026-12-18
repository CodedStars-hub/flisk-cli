// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

import { verifyMasterConfigs } from "../../../generator/template-engine.js";
import {
  createTempDir,
  parseEnvelope,
  projectJsonFixture,
  runCommandInProcess,
} from "../../../test-support/index.js";
import { MASTER_CONFIG_FILES } from "../../../utils/constants.js";
import { checkMasterConfigs } from "../../../utils/doctor-machine.js";
import { checkGeneratedProjectRuntimeAssets } from "../../../utils/doctor-project/checks/generated-files.js";
import { clearDiscoveryResultCache } from "../../../utils/services.js";
import { projectCommand } from "../../project.js";
import { executeImport } from "../run.js";

const IMPORT_STDOUT = [
  "Plan for ./imp (stack imp):",
  "  web   create  services/imp/web/service.json",
  "  wrote services/imp/web/service.json",
  "",
  "Wrote 1 service.json file(s) and created .flisk/project.json.",
  "",
].join("\n");

function buildImportedProjectConfig(name: string) {
  const config = projectJsonFixture(name) as {
    phases: { pre_alpha: { enabledStacks: string[] } };
  };
  config.phases.pre_alpha.enabledStacks = ["proxy", name];
  return config;
}

/** Simulates flisk-import writing .flisk/project.json + services/imp/web/service.json. */
function writeImportedFiles(dir: string): void {
  fs.mkdirSync(path.join(dir, ".flisk"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".flisk", "project.json"),
    `${JSON.stringify(buildImportedProjectConfig("imp"), null, 2)}\n`,
  );
  const serviceDir = path.join(dir, "services", "imp", "web");
  fs.mkdirSync(serviceDir, { recursive: true });
  fs.writeFileSync(
    path.join(serviceDir, "service.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        appName: "web",
        appType: "bring-your-own",
        stack: "imp",
        port: 80,
        extraPorts: [{ port: 80 }],
      },
      null,
      2,
    )}\n`,
  );
}

function mockImporterSpawn(options: { targetDir?: string; stdout?: string }) {
  mocks.spawn.mockImplementation((() => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    queueMicrotask(() => {
      if (options.targetDir) {
        writeImportedFiles(options.targetDir);
      }
      if (options.stdout) stdout.emit("data", Buffer.from(options.stdout));
      child.emit("close", 0);
    });
    return child;
  }) as never);
}

function runDoctorMasterChecks(dir: string) {
  const prevCwd = process.cwd();
  process.chdir(dir);
  clearDiscoveryResultCache();
  try {
    return {
      masterConfigs: checkMasterConfigs(),
      runtimeAssets: checkGeneratedProjectRuntimeAssets(),
    };
  } finally {
    process.chdir(prevCwd);
  }
}

describe("executeImport master config generation (#537)", () => {
  it("generates master configs on terminal import so project --check, verify and doctor pass", async () => {
    const dir = createTempDir("flisk-import-master-terminal-");
    fs.writeFileSync(
      path.join(dir, "docker-compose.yml"),
      'services:\n  web:\n    image: nginx:alpine\n    ports: ["3000:80"]\n',
    );
    mockImporterSpawn({ targetDir: dir, stdout: IMPORT_STDOUT });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const prevExit = process.exitCode;
    try {
      await executeImport([dir, "--yes"], { yes: true, agentSkills: false });
      expect(process.exitCode).toBe(0);

      for (const file of MASTER_CONFIG_FILES) {
        expect(fs.existsSync(path.join(dir, ".flisk", ".flisk-out", file))).toBe(true);
      }

      clearDiscoveryResultCache();
      const verified = verifyMasterConfigs(dir);
      expect(verified.valid).toBe(true);
      expect(verified.state).toBe("generated");
      expect(verified.errors).toEqual([]);

      const checkRun = await runCommandInProcess(
        projectCommand,
        ["--check", "--json", "--path", dir],
        dir,
      );
      expect(checkRun.status).toBeUndefined();
      const checkEnvelope = parseEnvelope(checkRun.stdout);
      expect(checkEnvelope.errors).toEqual([]);
      expect(checkEnvelope.data.valid).toBe(true);
      expect(checkEnvelope.data.missingFiles).toEqual([]);

      const doctor = runDoctorMasterChecks(dir);
      expect(doctor.masterConfigs.didPass).toBe(true);
      expect(doctor.runtimeAssets.didPass).toBe(true);
    } finally {
      log.mockRestore();
      err.mockRestore();
      mocks.spawn.mockReset();
      process.exitCode = prevExit;
    }
  });

  it("generates master configs cleanly on import --json without polluting stdout or stderr", async () => {
    const dir = createTempDir("flisk-import-master-json-");
    fs.writeFileSync(
      path.join(dir, "docker-compose.yml"),
      'services:\n  web:\n    image: nginx:alpine\n    ports: ["3000:80"]\n',
    );
    mockImporterSpawn({ targetDir: dir, stdout: IMPORT_STDOUT });
    const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await executeImport([dir], { json: true, agentSkills: false });
      expect(err).not.toHaveBeenCalled();

      const envelope = JSON.parse(write.mock.calls.map((c) => String(c[0])).join(""));
      expect(envelope.schemaVersion).toBe(1);
      expect(envelope.errors).toEqual([]);

      clearDiscoveryResultCache();
      expect(verifyMasterConfigs(dir).valid).toBe(true);
      const doctor = runDoctorMasterChecks(dir);
      expect(doctor.masterConfigs.didPass).toBe(true);
      expect(doctor.runtimeAssets.didPass).toBe(true);
    } finally {
      write.mockRestore();
      err.mockRestore();
      mocks.spawn.mockReset();
    }
  });

  it("does not generate master configs on --dry-run", async () => {
    const dir = createTempDir("flisk-import-master-dryrun-");
    writeImportedFiles(dir);
    mockImporterSpawn({ stdout: "Dry run: nothing written.\n" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const prevExit = process.exitCode;
    try {
      await executeImport([dir, "--dry-run"], { dryRun: true, agentSkills: false });
      expect(fs.existsSync(path.join(dir, ".flisk", ".flisk-out"))).toBe(false);
    } finally {
      log.mockRestore();
      mocks.spawn.mockReset();
      process.exitCode = prevExit;
    }
  });

  it("does not generate master configs for tiltfile imports", async () => {
    const dir = createTempDir("flisk-import-master-tiltfile-");
    writeImportedFiles(dir);
    mockImporterSpawn({ stdout: "Wrote .flisk/project.json.\n" });
    const prevExit = process.exitCode;
    try {
      await executeImport(["tiltfile", dir, "--yes"], { yes: true, agentSkills: false });
      expect(fs.existsSync(path.join(dir, ".flisk", ".flisk-out"))).toBe(false);
    } finally {
      mocks.spawn.mockReset();
      process.exitCode = prevExit;
    }
  });
});
