import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDoctorReport, getDoctorExitCode } from "../doctor-report.js";

let projectRoot = "";

vi.mock("../paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../paths.js")>();
  return { ...actual, findProjectRoot: () => projectRoot };
});

const { checkEnvironmentVariables } = await import("../doctor-machine.js");

function makeProject(envContent?: string): void {
  mkdirSync(join(projectRoot, ".flisk"), { recursive: true });
  writeFileSync(join(projectRoot, ".flisk", "project.json"), "{}");
  if (envContent !== undefined) writeFileSync(join(projectRoot, ".env"), envContent);
}

describe("doctor environment check before the first flisk up", () => {
  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), "flisk-doctor-env-"));
  });

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true });
  });

  it("passes when .env is absent because flisk up creates it", () => {
    makeProject();

    const result = checkEnvironmentVariables();

    expect(result.didPass).toBe(true);
    expect(result.message).toMatch(/not created yet; a container flisk up writes it/);
    expect(result.message).not.toMatch(/TILT_ENV|DB_PASSWORD/);
  });

  it("exits 0 when a missing .env is the only finding", () => {
    makeProject();

    const report = createDoctorReport([checkEnvironmentVariables()], true);

    expect(getDoctorExitCode(report)).toBe(0);
  });

  it("still fails when .env exists but a required variable is empty", () => {
    makeProject("TILT_ENV=dev\nDB_PASSWORD=\nJWT_SECRET=abc\n");

    const result = checkEnvironmentVariables();

    expect(result.didPass).toBe(false);
    expect(result.message).toMatch(/Invalid env variables: DB_PASSWORD is set but empty/);
  });

  it("reports an unterminated quoted value instead of throwing", () => {
    makeProject('TILT_ENV=dev\nNOTE="first line\nsecond line\nDB_PASSWORD=secret\n');

    const result = checkEnvironmentVariables();

    expect(result.didPass).toBe(false);
    expect(result.message).toMatch(/Unterminated quoted value for NOTE/);
    expect(result.message).toMatch(/at line 2/);
    expect(result.fix).toMatch(/Close the " quote on the NOTE value/);
  });
});
