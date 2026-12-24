// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { mkdirSync, realpathSync, writeFileSync } from "node:fs";

import { dirname, join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  expectUpgradeJsonEnvelope,
  gitUpgradeExecHandler,
  loadUpgradeWithMocks,
  m,
  setupUpgradeCommandTests,
  stubFetchBinaryAndNpm,
  stubFetchLatestRelease,
} from "./test-support.js";

const upgrade = await loadUpgradeWithMocks();

describe("upgradeCommand action handler", () => {
  const { getTmp, runUpgrade } = setupUpgradeCommandTests(upgrade);

  describe("git upgrade flow", () => {
    let gitDir: string;
    let fakeBin: string;

    beforeEach(() => {
      gitDir = join(getTmp(), "my repo");
      const binDir = join(gitDir, "cli", "bin");
      mkdirSync(join(gitDir, ".git"), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      fakeBin = join(binDir, "flisk");
      writeFileSync(fakeBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(fakeBin);
    });

    it("exits with 0 when local commit matches remote and --force is not passed", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "abcdef1234567\n";
        if (args[0] === "symbolic-ref") return "origin/main\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") return "abcdef1234567\n";
        return "";
      });

      const res = await runUpgrade([]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Already up to date with origin/main!");
    });

    it("shows force upgrade requested when local commit matches remote and --force is passed with --dry-run", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "abcdef1234567\n";
        if (args[0] === "symbolic-ref") return "origin/main\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") return "abcdef1234567\n";
        return "";
      });

      const res = await runUpgrade(["--force", "--dry-run"]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Force upgrade requested");
      expect(res.stdout).toContain("Dry run mode - would perform:");
    });

    it("shows updates available and performs dry run", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "aaaaaaa111111\n";
        if (args[0] === "symbolic-ref") return "origin/main\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") return "bbbbbbb222222\n";
        return "";
      });

      const res = await runUpgrade(["--dry-run"]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Release channel: git (origin)");
      expect(res.stdout).toContain("Updates available:");
      expect(res.stdout).toContain("Action: fetch origin, update from origin/main");
    });

    it("compares against origin/master in preflight when the default branch is master", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "symbolic-ref") return "origin/master\n";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "abcdef1234567\n";
        if (args[0] === "rev-parse" && args[1] === "origin/master") return "abcdef1234567\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") {
          throw new Error("fatal: ambiguous argument 'origin/main'");
        }
        return "";
      });

      const res = await runUpgrade([]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Already up to date with origin/master!");
    });

    it("names origin/master in the dry run plan when the default branch is master", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "symbolic-ref") return "origin/master\n";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "aaaaaaa111111\n";
        if (args[0] === "rev-parse" && args[1] === "origin/master") return "bbbbbbb222222\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") {
          throw new Error("fatal: ambiguous argument 'origin/main'");
        }
        return "";
      });

      const res = await runUpgrade(["--dry-run"]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Updates available:");
      expect(res.stdout).toContain("Action: fetch origin, update from origin/master");
      expect(res.stderr).not.toContain("Could not check git remote");
    });

    it("warns and continues when git remote check fails", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") throw new Error("remote offline");
        return "";
      });

      const res = await runUpgrade(["--dry-run"]);
      expect(res.status).toBe(0);
      expect(res.stderr).toContain("Could not check git remote, will attempt upgrade anyway");
      expect(res.stdout).toContain("Action: fetch origin, update from origin/HEAD");
    });

    it("exits with 1 and shows git status instructions when git upgrade fails", async () => {
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") return "";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "aaaaaaa111111\n";
        if (args[0] === "symbolic-ref") return "origin/main\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") return "bbbbbbb222222\n";
        if (args[0] === "status" && args[1] === "--porcelain") return " M cli/src/foo.ts";
        return "";
      });

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("Upgrade failed");
      expect(res.stdout).toContain(
        `Check local changes with: git -C '${realpathSync(gitDir)}' status --short`,
      );
    });

    it("successfully upgrades git install and displays git clone details in verification", async () => {
      m.execFileSyncMock.mockImplementation(gitUpgradeExecHandler());

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stdout).toContain("Method:   git clone + bun link");
      expect(res.stdout).toContain("Upgrade complete!");
    });

    it("does not call a git upgrade failed when the new commit has the same version (#1111)", async () => {
      m.getPackageVersionMock.mockReturnValue("1.4.0");
      m.execFileSyncMock.mockImplementation(gitUpgradeExecHandler({ version: "1.4.0\n" }));

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stdout).toContain("Upgrade complete!");
    });

    it("displays git-specific verify hint when verification fails after git upgrade", async () => {
      m.execFileSyncMock.mockImplementation(
        gitUpgradeExecHandler({ versionError: new Error("corrupt executable") }),
      );

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stderr).toContain("Verification error");
      expect(res.stdout).toContain(`Compare with: git -C '${realpathSync(gitDir)}' rev-parse HEAD`);
    });
  });

  describe("package manager (npm/bun) flow", () => {
    let npmBin: string;

    beforeEach(() => {
      npmBin = join(getTmp(), "npm folder", "node_modules", ".bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
    });

    it("prints manual install hints and exits with 1 when the registry request fails", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
      m.npmViewMock.mockImplementation(() => {
        throw new Error("npm error: registry unavailable");
      });

      const res = await runUpgrade(["--dry-run"]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("Could not determine latest version");
      expect(res.stdout).toContain("Install the latest published release manually");
      expect(res.stdout).toContain("bun install -g @flisk-sh/flisk@latest");
      expect(res.stderr).not.toContain("command not found");
      expect(m.execSyncMock).not.toHaveBeenCalled();
    });

    it("exits with 0 when already on the latest version and --force is not passed", async () => {
      m.getPackageVersionMock.mockReturnValue("1.4.0");
      const res = await runUpgrade([]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("You are already on the latest version!");
    });

    it("exits with 0 when user declines confirmation prompt", async () => {
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.promptConfirmMock.mockResolvedValueOnce(false);

      const res = await runUpgrade([]);
      expect(res.status).toBe(0);
    });

    it("shows force upgrade requested when already on latest and --force is passed with --dry-run", async () => {
      m.getPackageVersionMock.mockReturnValue("1.4.0");
      const res = await runUpgrade(["--force", "--dry-run"]);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Force upgrade requested (currently 1.4.0)");
      expect(res.stdout).toContain("Dry run mode - would perform:");
      expect(res.stdout).toContain("Action: Upgrade to 1.4.0");
    });

    it("successfully upgrades and verifies new version", async () => {
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockReturnValue("1.4.0\n");

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stdout).toContain("Upgrade complete!");
      expect(res.stdout).toContain("Version: 1.3.0 → 1.4.0");
      expect(res.stdout).toContain("flisk --help");
    });

    it("does not report Upgrade complete and exits 1 when version is unchanged without --force (#1111)", async () => {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockReturnValue("1.3.0\n");

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBe(1);
      expect(res.stdout).not.toContain("Upgrade complete!");
      expect(res.stdout).toContain("Upgrade did not change the active Flisk version.");
      expect(res.stdout).toContain("Tip: Version appears unchanged.");
    });

    it("still reports Upgrade complete when version is unchanged with --force (#1111)", async () => {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      m.getPackageVersionMock.mockReturnValue("1.4.0");
      m.execFileSyncMock.mockReturnValue("1.4.0\n");

      const res = await runUpgrade(["--yes", "--force"]);
      expect(res.status).toBeUndefined();
      expect(res.stdout).toContain("Upgrade complete!");
    });

    it("passes --prefix derived from custom npm installation path during flisk upgrade (#1111)", async () => {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      const customPrefix = join(getTmp(), "custom-npm");
      const entryScript = join(
        customPrefix,
        "lib",
        "node_modules",
        "@flisk-sh",
        "flisk",
        "bin",
        "flisk.js",
      );
      mkdirSync(dirname(entryScript), { recursive: true });
      writeFileSync(entryScript, "#!/usr/bin/env node\n");
      const resolvedPrefix = realpathSync(customPrefix);

      process.argv[1] = entryScript;
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args?.[0] === "version") return "1.4.0\n";
        return "";
      });

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(m.execFileSyncMock).toHaveBeenCalledWith(
        expect.any(String), // npm as found on PATH
        ["install", "-g", "--prefix", resolvedPrefix, "@flisk-sh/flisk@latest"],
        expect.objectContaining({ stdio: ["inherit", "inherit", "pipe"] }),
      );
      expect(res.stdout).toContain("Upgrade complete!");
      expect(res.stdout).toContain("Version: 1.3.0 → 1.4.0");
    });

    it("handles verification failure with permission error", async () => {
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args?.[0] === "version") {
          const err = new Error("Permission denied");
          Object.assign(err, { code: "EACCES" });
          throw err;
        }
        return "";
      });

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stderr).toContain("Verification error");
      expect(res.stdout).toContain(`chmod +x '${npmBin}'`);
    });

    it("handles verification failure with generic error", async () => {
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args?.[0] === "version") {
          throw new Error("spawn error");
        }
        return "";
      });

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stderr).toContain("Verification error");
      expect(res.stdout).toContain("Verify manually:");
    });

    it("successfully upgrades bun installation", async () => {
      const bunPath = join(getTmp(), ".bun", "bin", "flisk");
      mkdirSync(dirname(bunPath), { recursive: true });
      writeFileSync(bunPath, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(bunPath);
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.execFileSyncMock.mockReturnValue("1.4.0\n");

      const res = await runUpgrade(["--yes"]);
      expect(res.status).toBeUndefined();
      expect(res.stdout).toContain("Upgrade complete!");
    });
  });

  describe("configured npm registry lookup", () => {
    beforeEach(() => {
      vi.stubEnv("npm_config_registry", "https://npm.example.invalid/");
      const bin = join(getTmp(), "node_modules", ".bin", "flisk");
      mkdirSync(dirname(bin), { recursive: true });
      writeFileSync(bin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(bin);
    });

    it("uses the version returned by npm with the scoped registry config", async () => {
      m.npmViewMock.mockReturnValue("1.5.2\n");

      const res = await runUpgrade(["--dry-run", "--json"]);

      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expect(JSON.parse(res.stdout).data.latestVersion).toBe("1.5.2");
      expect(m.npmViewMock).toHaveBeenCalledWith(
        ["view", "@flisk-sh/flisk", "version"],
        expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 }),
      );
      expect(fetch).not.toHaveBeenCalled();
    });

    it("reports an npm lookup failure without retrying the public registry", async () => {
      vi.stubEnv("FLISK_VERBOSE", "1");
      m.npmViewMock.mockImplementation(() => {
        throw Object.assign(new Error("Command failed\nnpm error E401"), { status: 1 });
      });

      const res = await runUpgrade(["--dry-run", "--json"]);

      expect(res.status).toBe(1);
      expect(JSON.parse(res.stdout).errors[0].message).toBe("Could not determine latest version");
      expect(res.stderr).not.toContain("npm error E401");
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe("Bun-only registry lookup", () => {
    let bunBin: string;

    beforeEach(() => {
      bunBin = join(getTmp(), ".bun", "bin", "flisk");
      mkdirSync(dirname(bunBin), { recursive: true });
      writeFileSync(bunBin, "#!/bin/sh");
      vi.stubEnv("PATH", dirname(bunBin));
      m.findOnPathMock.mockImplementation((command) => (command === "flisk" ? bunBin : null));
      m.npmViewMock.mockImplementation(() => {
        throw Object.assign(new Error("spawnSync npm ENOENT"), { code: "ENOENT" });
      });
    });

    it("resolves the latest version on --dry-run without npm on PATH", async () => {
      const res = await runUpgrade(["--dry-run"]);

      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Release channel: npm (@flisk-sh/flisk)");
      expect(res.stdout).toContain("Upgrade available: 1.3.186 → 1.4.0");
      expect(res.stderr).toBe("");
      expect(fetch).toHaveBeenCalledWith(
        "https://registry.npmjs.org/@flisk-sh%2fflisk/latest",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(m.npmViewMock).not.toHaveBeenCalled();
      expect(m.execSyncMock).not.toHaveBeenCalled();
    });

    it("reports aheadOfChannel instead of an upgrade when the running version is newer (#275)", async () => {
      m.getPackageVersionMock.mockReturnValue("1.5.0");

      const res = await runUpgrade(["--dry-run", "--json"]);

      expect(res.status).toBe(0);
      const { data } = JSON.parse(res.stdout);
      expect(data).toMatchObject({
        currentVersion: "1.5.0",
        latestVersion: "1.4.0",
        upgradeAvailable: false,
        aheadOfChannel: true,
        method: "bun",
        path: bunBin,
      });
    });

    it("says there is nothing to do when the running version is newer than npm latest (#275)", async () => {
      m.getPackageVersionMock.mockReturnValue("1.5.0");

      const res = await runUpgrade(["--dry-run"]);

      expect(res.status).toBe(0);
      expect(res.stdout).not.toContain("Upgrade available");
      expect(res.stdout).toContain(
        "You are on 1.5.0; the npm channel's latest is 1.4.0 (older). Nothing to do.",
      );
    });

    it("returns a successful JSON envelope without npm on PATH", async () => {
      const res = await runUpgrade(["--dry-run", "--json"]);

      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expect(JSON.parse(res.stdout)).toEqual({
        schemaVersion: 1,
        data: {
          dryRun: true,
          currentVersion: "1.3.186",
          latestVersion: "1.4.0",
          upgradeAvailable: true,
          channel: "npm",
          method: "bun",
          path: bunBin,
          installations: [{ method: "bun", path: bunBin }],
        },
        errors: [],
      });
      expect(m.execSyncMock).not.toHaveBeenCalled();
    });

    it("reports a failed registry request in the JSON envelope with a Bun install hint", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
      const res = await runUpgrade(["--dry-run", "--json"]);

      expect(res.status).toBe(1);
      expect(res.stderr).toBe("Could not determine latest version\n");
      expect(JSON.parse(res.stdout)).toEqual({
        schemaVersion: 1,
        data: null,
        errors: [
          expect.objectContaining({
            code: "COMMAND_FAILED",
            message: "Could not determine latest version",
            suggestions: expect.arrayContaining([
              expect.stringContaining("npm registry access"),
              expect.stringContaining("bun install -g @flisk-sh/flisk@latest"),
            ]),
          }),
        ],
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(m.execSyncMock).not.toHaveBeenCalled();
    });
  });

  describe("--json flag (#4262)", () => {
    it("exits 0 and emits a versioned JSON envelope with current and latest versions on --dry-run --json", async () => {
      const npmBin = join(getTmp(), "node_modules", ".bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expectUpgradeJsonEnvelope(JSON.parse(res.stdout), {
        currentVersion: "1.3.0",
        latestVersion: "1.4.0",
        upgradeAvailable: true,
        channel: "npm",
        method: "npm",
        path: npmBin,
        installations: [{ method: "npm", path: npmBin }],
      });
    });

    it("emits upgradeAvailable: false when already on the latest version with --dry-run --json", async () => {
      const npmBin = join(getTmp(), "node_modules", ".bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
      m.getPackageVersionMock.mockReturnValue("1.4.0");
      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(0);
      expectUpgradeJsonEnvelope(JSON.parse(res.stdout), {
        currentVersion: "1.4.0",
        latestVersion: "1.4.0",
        upgradeAvailable: false,
        channel: "npm",
        method: "npm",
        path: npmBin,
        installations: [{ method: "npm", path: npmBin }],
      });
    });

    function setupBinaryInstall(currentVersion: string): string {
      const binaryPath = join(realpathSync(getTmp()), "flisk");
      writeFileSync(binaryPath, "\x7fELF");
      m.findOnPathMock.mockReturnValue(binaryPath);
      Object.defineProperty(process, "execPath", { value: binaryPath, configurable: true });
      m.execFileSyncMock.mockReturnValue("ELF 64-bit executable");
      m.getPackageVersionMock.mockReturnValue(currentVersion);
      return binaryPath;
    }

    it("reports binary release versions in --dry-run --json", async () => {
      const binaryPath = setupBinaryInstall("1.3.0");
      stubFetchLatestRelease("v1.4.0");

      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(0);
      expectUpgradeJsonEnvelope(JSON.parse(res.stdout), {
        currentVersion: "1.3.0",
        latestVersion: "1.4.0",
        upgradeAvailable: true,
        channel: "binary",
        latestBinaryVersion: "1.4.0",
        latestNpmVersion: null,
        method: "binary",
        path: binaryPath,
        installations: [{ method: "binary", path: binaryPath }],
      });
    });

    it.each([
      {
        label: "binary upgrade available while npm is further ahead",
        currentVersion: "1.4.73",
        npmVersion: "1.4.78",
        npmStatus: 200,
        expectedUpgradeAvailable: true,
        expectedLatestNpm: "1.4.78",
      },
      {
        label: "already on latest binary while npm is ahead",
        currentVersion: "1.4.75",
        npmVersion: "1.4.78",
        npmStatus: 200,
        expectedUpgradeAvailable: false,
        expectedLatestNpm: "1.4.78",
      },
      {
        label: "npm registry unreachable during binary dry-run",
        currentVersion: "1.4.73",
        npmVersion: undefined,
        npmStatus: 503,
        expectedUpgradeAvailable: true,
        expectedLatestNpm: null,
      },
    ])(
      "exposes channel, latestBinaryVersion, and latestNpmVersion in --dry-run --json ($label) (#211)",
      async ({
        currentVersion,
        npmVersion,
        npmStatus,
        expectedUpgradeAvailable,
        expectedLatestNpm,
      }) => {
        const binaryPath = setupBinaryInstall(currentVersion);
        stubFetchBinaryAndNpm({ tag: "v1.4.75", npmVersion, npmStatus });

        const res = await runUpgrade(["--dry-run", "--json"]);
        expect(res.status).toBe(0);
        expect(res.stderr).toBe("");
        expectUpgradeJsonEnvelope(JSON.parse(res.stdout), {
          currentVersion,
          latestVersion: "1.4.75",
          upgradeAvailable: expectedUpgradeAvailable,
          channel: "binary",
          latestBinaryVersion: "1.4.75",
          latestNpmVersion: expectedLatestNpm,
          method: "binary",
          path: binaryPath,
          installations: [{ method: "binary", path: binaryPath }],
        });
      },
    );

    it.each([
      {
        label: "older binary with newer npm release",
        currentVersion: "1.4.73",
        args: ["--dry-run"],
        mustContain: [
          "Release channel: binary (flisk-sh/releases)",
          "Upgrade available: 1.4.73 → 1.4.75",
          "1.4.78 is published on npm (@flisk-sh/flisk), but has no binary in flisk-sh/releases yet",
          "Latest binary (flisk-sh/releases): 1.4.75; latest npm (@flisk-sh/flisk): 1.4.78",
          "Channel: binary (flisk-sh/releases)",
        ],
        mustNotContain: ["You are already on the latest version!"],
      },
      {
        label: "already on latest binary while npm is ahead",
        currentVersion: "1.4.75",
        args: [],
        mustContain: [
          "Release channel: binary (flisk-sh/releases)",
          "You are on the latest binary release (1.4.75), but 1.4.78 has no binary yet",
          "Latest binary (flisk-sh/releases): 1.4.75; latest npm (@flisk-sh/flisk): 1.4.78",
          "npm install -g @flisk-sh/flisk@latest",
        ],
        mustNotContain: ["You are already on the latest version!"],
      },
    ])(
      "names the binary channel and warns when source/npm is ahead in text output ($label) (#211)",
      async ({ currentVersion, args, mustContain, mustNotContain }) => {
        setupBinaryInstall(currentVersion);
        stubFetchBinaryAndNpm({ tag: "v1.4.75", npmVersion: "1.4.78" });

        const res = await runUpgrade(args);
        expect(res.status).toBe(0);
        for (const snippet of mustContain) {
          expect(res.stdout).toContain(snippet);
        }
        for (const snippet of mustNotContain) {
          expect(res.stdout).not.toContain(snippet);
        }
      },
    );

    it("lists every installation found on PATH when --dry-run --json --all is passed", async () => {
      const npmBin = join(getTmp(), "node_modules", ".bin", "flisk");
      const bunBin = join(getTmp(), ".bun", "bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      mkdirSync(dirname(bunBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      writeFileSync(bunBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
      m.findAllOnPathMock.mockReturnValue([npmBin, bunBin]);
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      const res = await runUpgrade(["--dry-run", "--json", "--all"]);
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expectUpgradeJsonEnvelope(JSON.parse(res.stdout), {
        currentVersion: "1.3.0",
        latestVersion: "1.4.0",
        upgradeAvailable: true,
        channel: "npm",
        method: "npm",
        path: npmBin,
        installations: [
          { method: "npm", path: npmBin },
          { method: "bun", path: bunBin },
        ],
      });
    });

    it("reports a failed version lookup in the JSON envelope with --dry-run --json --all (#1109)", async () => {
      const npmBin = join(getTmp(), "node_modules", ".bin", "flisk");
      const bunBin = join(getTmp(), ".bun", "bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      mkdirSync(dirname(bunBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      writeFileSync(bunBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
      m.findAllOnPathMock.mockReturnValue([npmBin, bunBin]);
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      m.npmViewMock.mockImplementation(() => {
        throw Object.assign(new Error("spawnSync npm ENOENT"), { code: "ENOENT" });
      });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

      const res = await runUpgrade(["--dry-run", "--json", "--all"]);

      expect(res.status).toBe(1);
      expect(res.stderr).toBe("Could not determine latest version\n");
      expect(JSON.parse(res.stdout)).toEqual({
        schemaVersion: 1,
        data: null,
        errors: [
          expect.objectContaining({
            code: "COMMAND_FAILED",
            message: "Could not determine latest version",
            suggestions: expect.arrayContaining([expect.stringContaining("npm registry access")]),
          }),
        ],
      });
    });

    function setupGitCheckout(): string {
      const gitDir = join(getTmp(), "json-repo");
      const binDir = join(gitDir, "flisk-cli", "bin");
      mkdirSync(join(gitDir, ".git"), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      const bin = join(binDir, "flisk");
      writeFileSync(bin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(bin);
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      return bin;
    }

    it("reports a release lookup failure, not an unsupported OS, on a supported platform", async () => {
      const binaryPath = join(realpathSync(getTmp()), "flisk");
      writeFileSync(binaryPath, "\x7fELF");
      m.findOnPathMock.mockReturnValue(binaryPath);
      Object.defineProperty(process, "execPath", { value: binaryPath, configurable: true });
      m.execFileSyncMock.mockReturnValue("ELF 64-bit executable");
      m.getPackageVersionMock.mockReturnValue("1.3.0");
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));

      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(1);
      const envelope = JSON.parse(res.stdout);
      expect(envelope.data).toBeNull();
      expect(envelope.errors[0].message).toContain(
        "Could not look up the latest Flisk binary release",
      );
      expect(envelope.errors[0].message).not.toContain("Unsupported OS");
      expect(envelope.errors[0].suggestions.join(" ")).toContain("retry");
    });

    it("compares against origin/master when origin/main does not exist in --dry-run --json", async () => {
      setupGitCheckout();
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "symbolic-ref") return "origin/master\n";
        if (args[0] === "rev-parse" && args[1] === "HEAD") return "aaaaaaa1111111\n";
        if (args[0] === "rev-parse" && args[1] === "origin/master") return "bbbbbbb2222222\n";
        if (args[0] === "rev-parse" && args[1] === "origin/main") {
          throw new Error("fatal: ambiguous argument 'origin/main'");
        }
        return "";
      });

      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(0);
      const envelope = JSON.parse(res.stdout);
      expect(envelope.data).toMatchObject({
        method: "git",
        channel: "git",
        latestVersion: "bbbbbbb",
        upgradeAvailable: true,
      });
    });

    it("exits 1 with an error envelope when git fetch fails in --dry-run --json", async () => {
      setupGitCheckout();
      m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
        if (args[0] === "fetch") throw new Error("fatal: unable to access remote");
        return "";
      });

      const res = await runUpgrade(["--dry-run", "--json"]);
      expect(res.status).toBe(1);
      const envelope = JSON.parse(res.stdout);
      expect(envelope.data).toBeNull();
      expect(envelope.errors[0].message).toContain("Could not check the git installation");
    });

    it("refuses --json without --dry-run using an error envelope that names --dry-run", async () => {
      const npmBin = join(getTmp(), "node_modules", ".bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValue(npmBin);
      m.getPackageVersionMock.mockReturnValue("1.3.0");

      const res = await runUpgrade(["--json", "--yes"]);
      expect(res.status).toBe(1);
      expect(m.execSyncMock).not.toHaveBeenCalled();
      expect(m.npmViewMock).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      const envelope = JSON.parse(res.stdout);
      expect(envelope).toEqual({
        schemaVersion: 1,
        data: null,
        errors: [
          expect.objectContaining({
            code: "COMMAND_FAILED",
            message: expect.stringContaining("--dry-run"),
            suggestions: expect.arrayContaining([expect.stringContaining("--dry-run")]),
          }),
        ],
      });
    });
  });
});
