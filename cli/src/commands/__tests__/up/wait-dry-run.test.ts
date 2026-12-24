// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { rmSync } from "node:fs";
import {
  afterEach,
  beforeEach,
  describe,
  discoverResourcesStrict,
  envFileFixture,
  expect,
  findProjectRoot,
  it,
  join,
  makeResource,
  requireProjectRoot,
  stripVTControlCharacters,
  stubGeneratedProject,
  upAndWait,
  upCommand,
  verifyMasterConfigs,
  vi,
  writeFileSync,
} from "../../test-support/up.js";

describe("flisk up --wait --dry-run (#3696)", () => {
  beforeEach(() => {
    stubGeneratedProject();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("prints the dry-run plan, never a healthy stack, and never spawns the wait child", async () => {
    vi.mocked(discoverResourcesStrict).mockReturnValueOnce([
      makeResource("api", "backend", { schemaVersion: 1, port: 8080 }),
    ]);
    vi.mocked(upAndWait).mockClear();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await upCommand.parseAsync(["--wait", "--dry-run"], { from: "user" });
    } catch {
      // Later dry-run steps need a real project; reaching them still proves the wait path was skipped.
    } finally {
      // Commander keeps option values between parses; leave no flags behind for the next test.
      upCommand.setOptionValue("wait", false);
      upCommand.setOptionValue("dryRun", false);
    }

    const output = stripVTControlCharacters(log.mock.calls.flat().join("\n"));
    expect(upAndWait).not.toHaveBeenCalled();
    expect(output).toContain("Would start 1 service");
    expect(output).not.toContain("Stack is healthy");
    log.mockRestore();
    error.mockRestore();
  });
});

describe("flisk up --dry-run missing DB_PASSWORD (#1261)", () => {
  const fixture = envFileFixture();

  it("warns when DB_PASSWORD is missing from .env in a database-enabled project", async () => {
    writeFileSync(join(fixture.projectDir, ".env"), "TILT_ENV=dev\nJWT_SECRET=secret\n");
    vi.mocked(discoverResourcesStrict).mockReturnValueOnce([
      makeResource("api", "backend", { schemaVersion: 1, port: 8080 }),
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await upCommand.parseAsync(["--dry-run"], { from: "user" });
    } catch {
      // Later dry-run steps may not have generated Tiltfiles in this minimal fixture.
    } finally {
      upCommand.setOptionValue("dryRun", false);
    }

    const warnings = stripVTControlCharacters(warn.mock.calls.flat().join("\n"));
    expect(warnings).toContain("Missing required env variables in .env: DB_PASSWORD");
    warn.mockRestore();
    log.mockRestore();
    error.mockRestore();
  });

  it("says nothing when there is no .env yet, since a real run writes it", async () => {
    rmSync(join(fixture.projectDir, ".env"), { force: true });
    vi.mocked(discoverResourcesStrict).mockReturnValueOnce([
      makeResource("api", "backend", { schemaVersion: 1, port: 8080 }),
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await upCommand.parseAsync(["--dry-run"], { from: "user" });
    } catch {
      // As above.
    } finally {
      upCommand.setOptionValue("dryRun", false);
    }

    expect(warn.mock.calls.flat().join("\n")).not.toContain("Missing required env variables");
    warn.mockRestore();
    log.mockRestore();
    error.mockRestore();
  });
});
