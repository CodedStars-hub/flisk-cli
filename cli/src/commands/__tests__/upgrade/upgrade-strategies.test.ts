// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";

import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LEGACY_PACKAGE } from "../../../utils/cli-command.js";

import {
  createGitHubReleaseFetch,
  gitRebuildExecHandler,
  loadUpgrade,
  m,
  stubBinaryOnPath,
} from "./test-support.js";

vi.doMock("node:child_process", () => m.childProcessMock);
vi.doMock("sigstore", () => m.sigstoreMock);
vi.doMock("../../../utils/tar.js", () => m.tarMock);
vi.doMock("../../../utils/which.js", () => m.whichMock);
vi.doMock("../../../utils/platform.js", (importOriginal) =>
  m.platformModuleMockFactory(importOriginal),
);

const upgrade = await loadUpgrade();

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const SIGNER =
  "https://github.com/flisk-sh/flisk-cli/.github/workflows/release-binaries.yml@refs/heads/main";

describe("package-manager upgrade failures", () => {
  it("does not switch to the GitHub default branch when npm install fails", async () => {
    m.execSyncMock.mockReset();
    const npmStderr = "npm error code EACCES: permission denied\n";
    m.execSyncMock.mockImplementationOnce(() => {
      const error = new Error("Command failed: npm install -g @flisk-sh/flisk@latest");
      Object.assign(error, { stderr: Buffer.from(npmStderr) });
      throw error;
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    try {
      const ok = await upgrade.upgradeViaNpm();
      expect(ok).toBe(false);
      // No legacy package under the global prefix, so no uninstall spawn (#883).
      expect(m.execSyncMock).toHaveBeenCalledTimes(1);
      expect(String(m.execSyncMock.mock.calls[0]?.[0])).toBe(
        "npm install -g @flisk-sh/flisk@latest",
      );
      expect(m.execSyncMock.mock.calls[0]?.[1]).toMatchObject({
        stdio: ["inherit", "inherit", "pipe"],
      });
      expect(stderr).toHaveBeenCalledWith(npmStderr);
      const output = log.mock.calls.flat().map(String).join("\n");
      expect(output).toContain("npm install -g @flisk-sh/flisk@latest");
      expect(output).toContain("docs.npmjs.com");
      expect(output).not.toContain("github:");
      expect(output).not.toContain("Upgraded successfully");
    } finally {
      stderr.mockRestore();
      log.mockRestore();
    }
  });

  it("does not switch to the GitHub default branch when Bun install fails", async () => {
    m.execSyncMock.mockReset();
    m.execFileSyncMock.mockReset();
    m.execFileSyncMock.mockImplementationOnce(() => {
      throw new Error("registry unavailable");
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const ok = await upgrade.upgradeViaBun();
      expect(ok).toBe(false);
      // No legacy package under the Bun global root, so no remove spawn (#883).
      expect(m.execSyncMock).not.toHaveBeenCalled();
      expect(m.execFileSyncMock).toHaveBeenCalledTimes(1);
      expect(m.execFileSyncMock.mock.calls[0]?.[1]).toEqual([
        "install",
        "-g",
        "@flisk-sh/flisk@latest",
      ]);
      const output = log.mock.calls.flat().map(String).join("\n");
      expect(output).toContain("bun install -g @flisk-sh/flisk@latest");
      expect(output).not.toContain("github:");
      expect(output).not.toContain("Upgraded successfully");
    } finally {
      log.mockRestore();
    }
  });
  it("removes the legacy package first when it is installed under the npm prefix (#883)", async () => {
    const prefix = mkdtempSync(join(tmpdir(), "flisk-npm-prefix-"));
    mkdirSync(join(prefix, "lib", "node_modules", ...LEGACY_PACKAGE.split("/")), {
      recursive: true,
    });
    const previous = process.env.npm_config_prefix;
    process.env.npm_config_prefix = prefix;
    m.execSyncMock.mockReset();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await upgrade.upgradeViaNpm()).toBe(true);
      expect(String(m.execSyncMock.mock.calls[0]?.[0])).toBe(`npm uninstall -g ${LEGACY_PACKAGE}`);
      expect(String(m.execSyncMock.mock.calls[1]?.[0])).toBe(
        "npm install -g @flisk-sh/flisk@latest",
      );
    } finally {
      log.mockRestore();
      if (previous === undefined) delete process.env.npm_config_prefix;
      else process.env.npm_config_prefix = previous;
      rmSync(prefix, { recursive: true, force: true });
    }
  });

  it("removes the legacy package first when it is installed under the Bun root (#883)", async () => {
    const bunInstall = mkdtempSync(join(tmpdir(), "flisk-bun-root-"));
    mkdirSync(join(bunInstall, "install", "global", "node_modules", ...LEGACY_PACKAGE.split("/")), {
      recursive: true,
    });
    const previous = process.env.BUN_INSTALL;
    process.env.BUN_INSTALL = bunInstall;
    m.execSyncMock.mockReset();
    m.execFileSyncMock.mockReset();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await upgrade.upgradeViaBun()).toBe(true);
      expect(String(m.execSyncMock.mock.calls[0]?.[0])).toBe(`bun remove -g ${LEGACY_PACKAGE}`);
      expect(m.execFileSyncMock.mock.calls[0]?.[1]).toEqual([
        "install",
        "-g",
        "@flisk-sh/flisk@latest",
      ]);
    } finally {
      log.mockRestore();
      if (previous === undefined) delete process.env.BUN_INSTALL;
      else process.env.BUN_INSTALL = previous;
      rmSync(bunInstall, { recursive: true, force: true });
    }
  });

  it("derives custom npm global prefixes on Unix and Windows layouts (#1111)", () => {
    expect(
      upgrade.npmPrefixForInstallPath(
        "/tmp/flisk-old-npm/lib/node_modules/@flisk-sh/flisk/bin/flisk.js",
      ),
    ).toBe("/tmp/flisk-old-npm");
    expect(
      upgrade.npmPrefixForInstallPath(
        "C:\\Users\\dev\\.npm-global\\node_modules\\@flisk-sh\\flisk\\bin\\flisk.js",
      ),
    ).toBe("C:\\Users\\dev\\.npm-global");
    expect(upgrade.npmPrefixForInstallPath("/repo/node_modules/.bin/flisk")).toBeNull();
    expect(upgrade.npmPrefixForInstallPath(undefined)).toBeNull();
  });

  it("passes --prefix to npm install and legacy uninstall for custom-prefix installs (#1111)", async () => {
    m.execSyncMock.mockReset();
    m.execFileSyncMock.mockReset();
    m.findOnPathMock.mockReturnValue(null);

    const prefix = mkdtempSync(join(tmpdir(), "flisk-old-npm-"));
    mkdirSync(join(prefix, "lib", "node_modules", ...LEGACY_PACKAGE.split("/")), {
      recursive: true,
    });
    const ok = await upgrade.upgradeViaNpm(prefix);
    rmSync(prefix, { recursive: true, force: true });
    expect(ok).toBe(true);
    expect(m.execSyncMock).not.toHaveBeenCalled();
    expect(m.execFileSyncMock).toHaveBeenNthCalledWith(
      1,
      "npm",
      ["uninstall", "-g", "--prefix", prefix, LEGACY_PACKAGE],
      expect.objectContaining({ timeout: 60000 }),
    );
    expect(m.execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      "npm",
      ["install", "-g", "--prefix", prefix, "@flisk-sh/flisk@latest"],
      expect.objectContaining({ stdio: ["inherit", "inherit", "pipe"], timeout: 120000 }),
    );
  });

  it("prints a --prefix retry hint when a custom-prefix npm upgrade fails (#1111)", async () => {
    m.execFileSyncMock.mockReset();
    m.findOnPathMock.mockReturnValue(null);
    m.execFileSyncMock.mockImplementationOnce(() => {
      throw new Error("EACCES: permission denied");
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const ok = await upgrade.upgradeViaNpm("/tmp/my npm prefix");
      expect(ok).toBe(false);
      const output = log.mock.calls.flat().map(String).join("\n");
      expect(output).toContain(
        "npm install -g --prefix '/tmp/my npm prefix' @flisk-sh/flisk@latest",
      );
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    [false, '/tmp/a \\ "b" $c', `'/tmp/a \\ "b" $c'`],
    [false, "/tmp/a\\b", "'/tmp/a\\b'"],
    [true, "C:\\Users\\John Doe\\npm", '"C:\\Users\\John Doe\\npm"'],
  ])(
    "quotes the retry hint's prefix for the shell (Windows: %s)",
    async (windows, prefix, quoted) => {
      m.execSyncMock.mockReset();
      m.execFileSyncMock.mockReset();
      m.findOnPathMock.mockReturnValue(null);
      const previous = m.platformMock.isWindows.getMockImplementation();
      m.platformMock.isWindows.mockReturnValue(windows);
      const fail = () => {
        throw new Error("EACCES: permission denied");
      };
      m.execSyncMock.mockImplementationOnce(fail);
      m.execFileSyncMock.mockImplementationOnce(fail);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      try {
        expect(await upgrade.upgradeViaNpm(prefix)).toBe(false);
        const output = log.mock.calls.flat().map(String).join("\n");
        expect(output).toContain(`npm install -g --prefix ${quoted} @flisk-sh/flisk@latest`);
      } finally {
        log.mockRestore();
        if (previous) m.platformMock.isWindows.mockImplementation(previous);
      }
    },
  );
});

describe("parseChecksums", () => {
  it("reads both text-mode and binary-mode (*name) shasum lines and ignores junk", () => {
    const a = "a".repeat(64);
    const b = "B".repeat(64);
    const sums = upgrade.parseChecksums(
      `${a}  flisk-linux-amd64\n${b} *flisk-cli-engine.tar.gz\n\nnot a checksum line\n`,
    );

    expect(sums.get("flisk-linux-amd64")).toBe(a);
    expect(sums.get("flisk-cli-engine.tar.gz")).toBe("b".repeat(64));
    expect(sums.size).toBe(2);
  });

  it("skips lines missing checksum hash or file name", () => {
    const validHash = "c".repeat(64);
    const sums = upgrade.parseChecksums(
      `\n   \nshort-hash  file.tar.gz\n${validHash}\n${validHash}   \n${validHash}  valid-file.tar.gz\n`,
    );

    expect(sums.get("valid-file.tar.gz")).toBe(validHash);
    expect(sums.size).toBe(1);
  });
});

describe("Windows upgrade installation routing", () => {
  it("recognizes a compiled Windows CLI executable", () => {
    expect(upgrade.classifyRunningInstall("C:\\Users\\dev\\flisk.exe", "", "win32")).toEqual({
      method: "binary",
      path: "C:\\Users\\dev\\flisk.exe",
    });
  });

  it("recognizes an npm-installed Node entry point", () => {
    expect(
      upgrade.classifyRunningInstall(
        "C:\\Program Files\\nodejs\\node.exe",
        "C:\\Users\\dev\\node_modules\\@flisk-sh\\flisk\\bin\\flisk.js",
        "win32",
      ),
    ).toEqual({
      method: "npm",
      path: "C:\\Users\\dev\\node_modules\\@flisk-sh\\flisk\\bin\\flisk.js",
    });
  });

  it("prints the npm update command instead of replacing npm files with an exe", () => {
    expect(upgrade.windowsNpmUpgradeMessage("win32", { method: "npm" })).toBe(
      "use npm install -g @flisk-sh/flisk@latest",
    );
    expect(
      upgrade.windowsNpmUpgradeMessage("win32", {
        method: "npm",
        path: "C:\\Users\\dev\\.npm-global\\node_modules\\@flisk-sh\\flisk\\bin\\flisk.js",
      }),
    ).toBe("use npm install -g --prefix C:\\Users\\dev\\.npm-global @flisk-sh/flisk@latest");
  });
});

describe("upgradeViaGit", () => {
  let gitRepoDir: string;

  beforeEach(() => {
    gitRepoDir = mkdtempSync(join(tmpdir(), "flisk-git-test-"));
    mkdirSync(join(gitRepoDir, ".git"), { recursive: true });
    mkdirSync(join(gitRepoDir, "cli"), { recursive: true });
    writeFileSync(join(gitRepoDir, "cli", "package.json"), "{}");
    m.execFileSyncMock.mockReset();
  });

  afterEach(() => {
    rmSync(gitRepoDir, { recursive: true, force: true });
  });

  it("fails and warns when checkout is dirty", async () => {
    m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return ".git";
      if (args[0] === "fetch") return "";
      if (args[0] === "status" && args[1] === "--porcelain") return " M cli/src/foo.ts\n";
      return "";
    });

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(false);
  });

  it("fast-forwards, rebuilds and relinks when on default branch", async () => {
    m.execFileSyncMock.mockImplementation(gitRebuildExecHandler({ mode: "pull" }));

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(true);
    expect(m.execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["pull", "--ff-only", "origin", "main"],
      expect.any(Object),
    );
  });

  it("rebases feature branch onto default branch and rebuilds", async () => {
    m.execFileSyncMock.mockImplementation(
      gitRebuildExecHandler({ mode: "rebase", branch: "feature/test\n" }),
    );

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(true);
    expect(m.execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["rebase", "origin/main"],
      expect.any(Object),
    );
  });

  it("aborts rebase when rebase encounters a conflict", async () => {
    m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return ".git";
      if (args[0] === "fetch") return "";
      if (args[0] === "status" && args[1] === "--porcelain") return "";
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return "feature/conflict\n";
      if (args[0] === "symbolic-ref") return "origin/main\n";
      if (args[0] === "rebase" && args[1] === "origin/main") {
        throw new Error("rebase conflict");
      }
      return "";
    });

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(false);
    expect(m.execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["rebase", "--abort"],
      expect.any(Object),
    );
  });

  it("falls back to candidate branches when symbolic-ref fails", async () => {
    m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return ".git";
      if (args[0] === "fetch") return "";
      if (args[0] === "status" && args[1] === "--porcelain") return "";
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return "main\n";
      if (args[0] === "symbolic-ref") throw new Error("not symbolic ref");
      if (args[0] === "rev-parse" && args[1] === "--verify" && args[2] === "origin/main")
        return "hash";
      if (args[0] === "pull") return "";
      return "";
    });

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(true);
  });

  it("fails when no default branch can be determined", async () => {
    m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return ".git";
      if (args[0] === "fetch") return "";
      if (args[0] === "status" && args[1] === "--porcelain") return "";
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return "main\n";
      if (args[0] === "symbolic-ref") throw new Error("not symbolic ref");
      if (args[0] === "rev-parse" && args[1] === "--verify") throw new Error("not found");
      return "";
    });

    const ok = await upgrade.upgradeViaGit(gitRepoDir);
    expect(ok).toBe(false);
  });
});

describe("upgradeAllInstallations", () => {
  let tempDir: string;
  const origArgv1 = process.argv[1];

  beforeEach(() => {
    process.argv[1] = "";
    tempDir = mkdtempSync(join(tmpdir(), "flisk-all-test-"));
  });

  afterEach(() => {
    process.argv[1] = origArgv1;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("returns false when no installations are detected", async () => {
    m.findAllOnPathMock.mockReturnValue([]);
    m.findOnPathMock.mockReturnValue(null);

    const logErr = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(false);
    } finally {
      logErr.mockRestore();
    }
  });

  it("returns true on dry-run without performing upgrades", async () => {
    const binPath = join(tempDir, "flisk");
    writeFileSync(binPath, "\x7fELF");
    m.findAllOnPathMock.mockReturnValue([binPath]);
    m.findOnPathMock.mockReturnValue(null);
    m.execFileSyncMock.mockReturnValue("Mach-O 64-bit arm64");

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(true);
      expect(ok).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("skips updating binary when already current, and updates npm and bun", async () => {
    const binPath = join(tempDir, "flisk");
    writeFileSync(binPath, "\x7fELF");
    const npmPath = join(tempDir, "node_modules", ".bin", "flisk");
    mkdirSync(dirname(npmPath), { recursive: true });
    writeFileSync(npmPath, "#!/bin/sh");
    m.findAllOnPathMock.mockReturnValue([binPath, npmPath]);
    m.findOnPathMock.mockReturnValue(null);
    m.execFileSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "file") return "ELF 64-bit executable";
      if (args?.[0] === "version") return "1.4.0\n";
      return "";
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tag_name: "v1.4.0" }),
      }),
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(true);
      const text = logSpy.mock.calls.flat().join(" ");
      expect(text).toContain("is already current");
      expect(text).toContain("All Flisk installations on PATH are up to date.");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("upgrades each distinct npm prefix on PATH instead of skipping after the first (#1116)", async () => {
    const prefixA = join(tempDir, "old-npm");
    const prefixB = join(tempDir, "clean-npm");
    const binA = join(prefixA, "bin", "flisk");
    const binB = join(prefixB, "bin", "flisk");
    const targetA = join(prefixA, "lib", "node_modules", "@flisk-sh", "flisk", "dist", "cli.js");
    const targetB = join(prefixB, "lib", "node_modules", "@flisk-sh", "flisk", "dist", "cli.js");
    mkdirSync(dirname(targetA), { recursive: true });
    mkdirSync(dirname(targetB), { recursive: true });
    writeFileSync(targetA, "#!/usr/bin/env node\n");
    writeFileSync(targetB, "#!/usr/bin/env node\n");
    mkdirSync(dirname(binA), { recursive: true });
    mkdirSync(dirname(binB), { recursive: true });
    writeFileSync(binA, "#!/usr/bin/env node\n");
    writeFileSync(binB, "#!/usr/bin/env node\n");
    // Symlink binA and binB to their node_modules targets just like `npm install -g --prefix`
    rmSync(binA);
    rmSync(binB);
    const { symlinkSync } = await import("node:fs");
    symlinkSync(targetA, binA);
    symlinkSync(targetB, binB);

    m.findAllOnPathMock.mockReturnValue([binA, binB]);
    m.findOnPathMock.mockImplementation((name: string) => (name === "npm" ? "/usr/bin/npm" : null));
    const npmCalls: string[][] = [];
    m.execFileSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === "/usr/bin/npm") npmCalls.push(args);
      return "";
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(true);
      const installs = npmCalls.filter((a) => a[0] === "install");
      expect(installs).toHaveLength(2);
      expect(installs[0]).toEqual([
        "install",
        "-g",
        "--prefix",
        realpathSync(prefixA),
        "@flisk-sh/flisk@latest",
      ]);
      expect(installs[1]).toEqual([
        "install",
        "-g",
        "--prefix",
        realpathSync(prefixB),
        "@flisk-sh/flisk@latest",
      ]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("upgrades each distinct bun global directory on PATH (#1116)", async () => {
    const bunA = join(tempDir, "a", ".bun", "bin", "flisk");
    const bunB = join(tempDir, "b", ".bun", "bin", "flisk");
    mkdirSync(dirname(bunA), { recursive: true });
    mkdirSync(dirname(bunB), { recursive: true });
    writeFileSync(bunA, "#!/bin/sh\n");
    writeFileSync(bunB, "#!/bin/sh\n");

    m.findAllOnPathMock.mockReturnValue([bunA, bunB]);
    m.findOnPathMock.mockImplementation((name: string) => (name === "bun" ? "/usr/bin/bun" : null));
    const bunEnvs: Array<string | undefined> = [];
    m.execFileSyncMock.mockImplementation(
      (cmd: string, args: string[], opts?: { env?: Record<string, string> }) => {
        if (cmd === "/usr/bin/bun" && args[0] === "install") {
          bunEnvs.push(opts?.env?.BUN_INSTALL);
        }
        return "";
      },
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(true);
      expect(bunEnvs).toEqual([
        realpathSync(join(tempDir, "a", ".bun")),
        realpathSync(join(tempDir, "b", ".bun")),
      ]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("puts the npm prefix in the environment on Windows, where npm runs through a shell (#1116)", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    m.execSyncMock.mockReset();
    m.execFileSyncMock.mockReset();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await upgrade.upgradeViaNpm("C:\\R&D\\npm")).toBe(true);
      expect(m.execFileSyncMock).not.toHaveBeenCalled();
      expect(m.execSyncMock).toHaveBeenLastCalledWith(
        "npm install -g @flisk-sh/flisk@latest",
        expect.objectContaining({
          env: expect.objectContaining({ npm_config_prefix: "C:\\R&D\\npm" }),
        }),
      );
    } finally {
      log.mockRestore();
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("returns false when a second npm prefix fails to upgrade (#1116)", async () => {
    const prefixA = join(tempDir, "old-npm");
    const prefixB = join(tempDir, "bad-npm");
    const binA = join(prefixA, "bin", "flisk");
    const binB = join(prefixB, "bin", "flisk");
    mkdirSync(join(prefixA, "lib", "node_modules"), { recursive: true });
    mkdirSync(join(prefixB, "lib", "node_modules"), { recursive: true });
    mkdirSync(dirname(binA), { recursive: true });
    mkdirSync(dirname(binB), { recursive: true });
    writeFileSync(binA, "#!/bin/sh\n");
    writeFileSync(binB, "#!/bin/sh\n");
    // Ensure packageManagerForPath detects both as npm via realpath or path:
    const realA = join(prefixA, "lib", "node_modules", "@flisk-sh", "flisk", "dist", "cli.js");
    const realB = join(prefixB, "lib", "node_modules", "@flisk-sh", "flisk", "dist", "cli.js");
    mkdirSync(dirname(realA), { recursive: true });
    mkdirSync(dirname(realB), { recursive: true });
    writeFileSync(realA, "");
    writeFileSync(realB, "");
    rmSync(binA);
    rmSync(binB);
    const { symlinkSync } = await import("node:fs");
    symlinkSync(realA, binA);
    symlinkSync(realB, binB);

    m.findAllOnPathMock.mockReturnValue([binA, binB]);
    m.findOnPathMock.mockImplementation((name: string) => (name === "npm" ? "/usr/bin/npm" : null));
    m.execFileSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "install" && args.includes(realpathSync(prefixB))) {
        throw new Error("EACCES");
      }
      return "";
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(false);
      const out = logSpy.mock.calls.flat().join(" ");
      expect(out).not.toContain("All Flisk installations on PATH are up to date.");
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("does not replace a binary that is newer than the latest release (#275)", async () => {
    stubBinaryOnPath(tempDir, "1.4.78");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tag_name: "v1.4.75" }) }),
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(true);
      const text = logSpy.mock.calls.flat().join(" ");
      expect(text).toContain("is newer than the latest release (1.4.75)");
      expect(text).not.toContain("Updating");
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("replaces a binary that is newer than the latest release when forced (#275)", async () => {
    stubBinaryOnPath(tempDir, "1.4.78");
    m.sigstoreVerifyMock.mockReset();
    m.sigstoreVerifyMock.mockResolvedValue({ identity: { subjectAlternativeName: SIGNER } });
    const sumsText = `${sha256("fake-bin")}  flisk-darwin-arm64\n${sha256("fake-engine")}  flisk-cli-engine.tar.gz`;
    vi.stubGlobal(
      "fetch",
      createGitHubReleaseFetch({
        tag: "v1.4.75",
        sumsText,
        includeChecksumsArrayBuffer: true,
        includeSigstoreMetadata: true,
      }),
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false, true);
      expect(ok).toBe(true);
      const text = logSpy.mock.calls.flat().join(" ");
      expect(text).not.toContain("is newer than the latest release");
      expect(text).toContain("Updating");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("updates binary when installed version is older than latest release tag", async () => {
    const fakeBin = stubBinaryOnPath(tempDir, "1.3.0");
    m.sigstoreVerifyMock.mockReset();
    m.sigstoreVerifyMock.mockResolvedValue({ identity: { subjectAlternativeName: SIGNER } });
    const binarySha = sha256("fake-bin");
    const engineSha = sha256("fake-engine");
    const sumsText = `${binarySha}  flisk-darwin-arm64\n${engineSha}  flisk-cli-engine.tar.gz`;

    vi.stubGlobal(
      "fetch",
      createGitHubReleaseFetch({
        sumsText,
        includeChecksumsArrayBuffer: true,
        includeSigstoreMetadata: true,
      }),
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const ok = await upgrade.upgradeAllInstallations(false);
      expect(ok).toBe(true);
      const text = logSpy.mock.calls.flat().join(" ");
      expect(text).toContain(`Updating ${realpathSync(fakeBin)} (1.3.0 → 1.4.0)`);
      expect(text).toContain("All Flisk installations on PATH are up to date.");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("strictly matches legitimate GitHub release URLs and rejects lookalike or malicious URLs", async () => {
    const binarySha = sha256("fake-bin");
    const engineSha = sha256("fake-engine");
    const sumsText = `${binarySha}  flisk-darwin-arm64\n${engineSha}  flisk-cli-engine.tar.gz`;

    const mockFetch = createGitHubReleaseFetch({ sumsText });

    // Valid GitHub API and asset URLs must match
    const apiRes = await mockFetch("https://api.github.com/repos/flisk-sh/flisk/releases/latest");
    expect(apiRes.status).toBe(200);
    expect(await apiRes.json()).toEqual({ tag_name: "v1.4.0" });

    const sumsRes = await mockFetch(
      "https://github.com/flisk-sh/flisk/releases/download/v1.4.0/checksums.txt",
    );
    expect(sumsRes.status).toBe(200);
    expect(await sumsRes.text()).toBe(sumsText);

    // Lookalike hostnames, insecure protocols, and attacker-controlled domains must be rejected
    await expect(
      mockFetch("https://attacker-api.github.com/repos/flisk-sh/flisk/releases/latest"),
    ).rejects.toThrow("Unexpected fetch URL");
    await expect(mockFetch("https://evil.com/api.github.com/releases/latest")).rejects.toThrow(
      "Unexpected fetch URL",
    );
    await expect(
      mockFetch("http://api.github.com/repos/flisk-sh/flisk/releases/latest"),
    ).rejects.toThrow("Unexpected fetch URL");
    await expect(
      mockFetch("https://not-github.com/releases/download/v1.4.0/checksums.txt"),
    ).rejects.toThrow("Unexpected fetch URL");
  });
});
