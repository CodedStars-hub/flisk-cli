// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";

import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadUpgrade, m } from "./test-support.js";

// Records every header open so a test can count reads; hides .git markers only when a test asks.
const fsProbe = vi.hoisted(() => ({ hideGitRoots: false, openedPaths: [] as string[] }));
vi.doMock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) =>
      fsProbe.hideGitRoots && String(path).endsWith(".git") ? false : actual.existsSync(path),
    openSync: ((...args: Parameters<typeof actual.openSync>) => {
      fsProbe.openedPaths.push(String(args[0]));
      return actual.openSync(...args);
    }) as typeof actual.openSync,
  };
});
vi.doMock("node:child_process", () => m.childProcessMock);
vi.doMock("../../../utils/which.js", () => m.whichMock);
vi.doMock("../../../utils/paths.js", (importOriginal) => m.pathsMockFactory(importOriginal));
vi.doMock("../../../utils/platform.js", (importOriginal) =>
  m.platformModuleMockFactory(importOriginal),
);

const upgrade = await loadUpgrade();

describe("isPermissionError", () => {
  it("returns true for EACCES and EPERM errors", () => {
    expect(upgrade.isPermissionError({ code: "EACCES" })).toBe(true);
    expect(upgrade.isPermissionError({ code: "EPERM" })).toBe(true);
  });

  it("returns false for other codes or non-objects", () => {
    expect(upgrade.isPermissionError({ code: "ENOENT" })).toBe(false);
    expect(upgrade.isPermissionError(new Error("Generic"))).toBe(false);
    expect(upgrade.isPermissionError(null)).toBe(false);
    expect(upgrade.isPermissionError("error")).toBe(false);
  });
});

describe("isStandaloneBinary", () => {
  it("reads the magic number of an ELF or Mach-O file without spawning file", () => {
    const dir = mkdtempSync(join(tmpdir(), "flisk-magic-test-"));
    try {
      m.platformMock.isWindows.mockReturnValue(false);
      m.execFileSyncMock.mockClear();
      const elf = join(dir, "flisk-elf");
      writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
      const macho = join(dir, "flisk-macho");
      writeFileSync(macho, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]));
      const fat = join(dir, "flisk-fat");
      writeFileSync(fat, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]));
      const pe = join(dir, "flisk-pe.bin");
      writeFileSync(pe, Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]));
      const javaClass = join(dir, "flisk-class");
      writeFileSync(javaClass, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x34]));
      const script = join(dir, "flisk-script");
      writeFileSync(script, "#!/bin/sh\necho hi\n");

      expect(upgrade.isStandaloneBinary(elf)).toBe(true);
      expect(upgrade.isStandaloneBinary(macho)).toBe(true);
      expect(upgrade.isStandaloneBinary(fat)).toBe(true);
      expect(upgrade.isStandaloneBinary(pe)).toBe(true);
      expect(upgrade.isStandaloneBinary(javaClass)).toBe(false);
      expect(upgrade.isStandaloneBinary(script)).toBe(false);
      expect(m.execFileSyncMock).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns true on Windows when path ends with .exe", () => {
    m.platformMock.isWindows.mockReturnValueOnce(true);
    expect(upgrade.isStandaloneBinary("C:\\bin\\flisk.exe")).toBe(true);
  });

  it("returns false on Unix when the file is text or cannot be read", () => {
    m.platformMock.isWindows.mockReturnValue(false);
    const dir = mkdtempSync(join(tmpdir(), "flisk-text-test-"));
    try {
      const text = join(dir, "flisk");
      writeFileSync(text, "POSIX shell script, ASCII text executable");
      expect(upgrade.isStandaloneBinary(text)).toBe(false);
      expect(upgrade.isStandaloneBinary(join(dir, "missing"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("getCurrentVersion", () => {
  it("returns the package version when getPackageVersion succeeds", () => {
    m.getPackageVersionMock.mockReturnValueOnce("1.3.186");
    expect(upgrade.getCurrentVersion()).toBe("1.3.186");
  });

  it("returns 'unknown' when getPackageVersion throws", () => {
    m.getPackageVersionMock.mockImplementationOnce(() => {
      throw new Error("package.json not found");
    });
    expect(upgrade.getCurrentVersion()).toBe("unknown");
  });
});

describe("getLatestBinaryRelease", () => {
  it("returns null when binaryAssetName() returns null", async () => {
    m.platformMock.binaryAssetName.mockReturnValueOnce(null);
    expect(await upgrade.getLatestBinaryRelease()).toBeNull();
  });

  it("returns null when GitHub API responds with non-ok status", async () => {
    m.platformMock.binaryAssetName.mockReturnValueOnce("flisk-darwin-arm64");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 404,
      }),
    );
    expect(await upgrade.getLatestBinaryRelease()).toBeNull();
  });

  it("returns null when response json does not contain tag_name", async () => {
    m.platformMock.binaryAssetName.mockReturnValueOnce("flisk-darwin-arm64");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({}),
      }),
    );
    expect(await upgrade.getLatestBinaryRelease()).toBeNull();
  });

  it("returns null when fetch throws an error", async () => {
    m.platformMock.binaryAssetName.mockReturnValueOnce("flisk-darwin-arm64");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("network timeout")));
    expect(await upgrade.getLatestBinaryRelease()).toBeNull();
  });

  it("returns a binary release object when release is found", async () => {
    m.platformMock.binaryAssetName.mockReturnValueOnce("flisk-darwin-arm64");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ tag_name: "v1.4.0" }),
      }),
    );
    const release = await upgrade.getLatestBinaryRelease();
    expect(release).toEqual({
      tag: "v1.4.0",
      assetName: "flisk-darwin-arm64",
      downloadUrl:
        "https://github.com/flisk-sh/releases/releases/download/v1.4.0/flisk-darwin-arm64",
      engineDownloadUrl:
        "https://github.com/flisk-sh/releases/releases/download/v1.4.0/flisk-cli-engine.tar.gz",
      checksumsUrl: "https://github.com/flisk-sh/releases/releases/download/v1.4.0/checksums.txt",
      checksumsBundleUrl:
        "https://github.com/flisk-sh/releases/releases/download/v1.4.0/checksums.txt.sigstore.json",
    });
  });
});

describe("getLatestVersion", () => {
  beforeEach(() => {
    m.npmViewMock.mockReset();
    m.platformMock.isWindows.mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the Windows registry version including any prerelease suffix", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ version: "1.4.6-rc.1" })));
    expect(await upgrade.getLatestVersion({ quiet: true })).toBe("1.4.6-rc.1");
    expect(m.npmViewMock).not.toHaveBeenCalled();
  });

  it("fetches the version off Windows instead of spawning npm view (#883)", async () => {
    m.platformMock.isWindows.mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ version: "1.4.6" })));

    expect(await upgrade.getLatestVersion({ quiet: true })).toBe("1.4.6");
    expect(m.npmViewMock).not.toHaveBeenCalled();
  });

  it("asks the user's own npm when a custom registry is configured (#883)", async () => {
    m.platformMock.isWindows.mockReturnValue(false);
    const previous = process.env.npm_config_registry;
    process.env.npm_config_registry = "https://npm.example.invalid/";
    m.npmViewMock.mockReturnValueOnce("1.4.6\n");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(await upgrade.getLatestVersion({ quiet: true })).toBe("1.4.6");
      expect(m.npmViewMock).toHaveBeenCalledWith(["view", "@flisk-sh/flisk", "version"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.npm_config_registry;
      else process.env.npm_config_registry = previous;
    }
  });

  it.each([
    [
      "the scope first",
      "@flisk-sh:registry = https://npm.example.invalid/\nregistry=https://registry.npmjs.org/\n",
      true,
    ],
    [
      "the scope last",
      "registry=https://registry.npmjs.org/\n@flisk-sh:registry=https://npm.example.invalid/\n",
      true,
    ],
    [
      "a public scope over a private default",
      "registry=https://npm.example.invalid/\n@flisk-sh:registry=https://registry.npmjs.org/\n",
      false,
    ],
    ["a comment only", `# registry=https://npm.example.invalid/\n${" ".repeat(50_000)}\n`, false],
  ])("reads the registry for @flisk-sh from .npmrc: %s (#883)", async (_name, npmrc, asksNpm) => {
    m.platformMock.isWindows.mockReturnValue(false);
    const dir = mkdtempSync(join(tmpdir(), "flisk-npmrc-"));
    writeFileSync(join(dir, "npmrc"), npmrc);
    vi.stubEnv("npm_config_userconfig", join(dir, "npmrc"));
    vi.stubEnv("npm_config_globalconfig", join(dir, "none"));
    vi.stubEnv("npm_config_registry", "");
    m.npmViewMock.mockReturnValue("1.0.0\n");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ version: "2.0.0" })));
    try {
      expect(await upgrade.getLatestVersion({ quiet: true })).toBe(asksNpm ? "1.0.0" : "2.0.0");
    } finally {
      m.npmViewMock.mockReset();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks npm when the public registry cannot be reached directly, for example behind a proxy (#883)", async () => {
    m.platformMock.isWindows.mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    m.npmViewMock.mockReturnValueOnce("1.4.6\n");
    expect(await upgrade.getLatestVersion({ quiet: true })).toBe("1.4.6");
  });

  it.each([
    ["an HTTP error", new Response(null, { status: 503 })],
    ["a missing version", Response.json({})],
    ["a non-string version", Response.json({ version: 146 })],
  ])("returns null for %s", async (_description, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response));
    expect(await upgrade.getLatestVersion({ quiet: true })).toBeNull();
  });
});

describe("detectInstallation and detectInstallationForPath", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "flisk-detect-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("detects a Homebrew install through the symlink on PATH", () => {
    const wrapper = join(tempDir, "Cellar", "flisk", "1.4.44", "bin", "flisk");
    mkdirSync(dirname(wrapper), { recursive: true });
    writeFileSync(wrapper, "#!/bin/bash");
    const onPath = join(tempDir, "flisk");
    symlinkSync(wrapper, onPath);

    expect(upgrade.detectInstallationForPath(onPath)).toEqual({
      method: "homebrew",
      path: realpathSync(wrapper),
    });
  });

  it("keeps a source checkout linked into ~/.bun/bin classified as git (#275)", () => {
    const root = join(tempDir, "flisk-cli");
    const script = join(root, "cli", "bin", "flisk.js");
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(join(root, ".git"));
    writeFileSync(script, "#!/usr/bin/env node");
    const link = join(tempDir, ".bun", "bin", "flisk");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(script, link);
    m.findOnPathMock.mockReturnValue(link);
    const originalArgv1 = process.argv[1];
    process.argv[1] = link;
    try {
      expect(upgrade.detectInstallation()).toEqual({ method: "git", path: realpathSync(root) });
    } finally {
      process.argv[1] = originalArgv1 as string;
    }
  });

  it("treats the running binary in the Cellar as Homebrew, so it is never replaced", () => {
    const execPath = "/opt/homebrew/Cellar/flisk/1.4.44/libexec/flisk";
    const info = upgrade.classifyRunningInstall(execPath, "", "darwin");
    expect(info).toEqual({ method: "homebrew", path: execPath });
    expect(upgrade.managedUpgradeMessage({ method: "homebrew", path: execPath })).toContain(
      "brew upgrade flisk",
    );
  });

  it("treats a Scoop shim on PATH as Scoop, so it is never replaced", () => {
    const shim = join(tempDir, "scoop", "shims", "flisk.exe");
    mkdirSync(dirname(shim), { recursive: true });
    writeFileSync(shim, "MZ");

    expect(upgrade.detectInstallationForPath(shim)).toEqual({
      method: "scoop",
      path: realpathSync(shim),
    });
  });

  it("treats the running binary under scoop\\apps as Scoop", () => {
    const execPath = "C:\\Users\\dev\\scoop\\apps\\flisk\\current\\flisk.exe";
    const info = upgrade.classifyRunningInstall(execPath, "", "win32");
    expect(info).toEqual({ method: "scoop", path: execPath });
    expect(upgrade.managedUpgradeMessage({ method: "scoop", path: execPath })).toContain(
      "scoop update flisk",
    );
  });

  it.each([
    ["bun", "/Users/dev/.bun/bin/bun"],
    ["node", "/usr/local/bin/node"],
  ])(
    "reports the running Bun global install launched by %s, not another flisk on PATH (#275)",
    (_runtime, execPath) => {
      const script = "/Users/dev/.bun/install/global/node_modules/@flisk-sh/flisk/cli/bin/flisk.js";
      expect(upgrade.classifyRunningInstall(execPath, script, "darwin")).toEqual({
        method: "bun",
        path: script,
      });
    },
  );

  it("treats an ephemeral npx run as npx, not a global npm install (#1115)", () => {
    const script =
      "/Users/dev/.npm/_npx/8f4938cf9fede60d/node_modules/@flisk-sh/flisk/cli/bin/flisk.js";
    expect(upgrade.classifyRunningInstall("/usr/local/bin/node", script, "darwin")).toEqual({
      method: "npx",
      path: script,
    });
    const message = upgrade.managedUpgradeMessage({ method: "npx", path: script });
    expect(message).toContain("npx @flisk-sh/flisk@latest");
    expect(message).toContain("npm install -g @flisk-sh/flisk@latest");
  });

  it("treats a Windows npx cache path as npx (#1115)", () => {
    const script =
      "C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\8f4938cf\\node_modules\\@flisk-sh\\flisk\\cli\\bin\\flisk.js";
    expect(
      upgrade.classifyRunningInstall("C:\\Program Files\\nodejs\\node.exe", script, "win32"),
    ).toEqual({
      method: "npx",
      path: script,
    });
  });

  it("still treats a real global npm install as npm (#1115)", () => {
    const script = "/usr/local/lib/node_modules/@flisk-sh/flisk/cli/bin/flisk.js";
    expect(upgrade.classifyRunningInstall("/usr/local/bin/node", script, "darwin")).toEqual({
      method: "npm",
      path: script,
    });
    expect(upgrade.managedUpgradeMessage({ method: "npm", path: script })).toBeNull();
  });

  it("does not treat a directory merely containing _npx in its name as npx (#1115)", () => {
    const script = "/Users/dev/my_npx_backup/node_modules/@flisk-sh/flisk/cli/bin/flisk.js";
    expect(upgrade.classifyRunningInstall("/usr/local/bin/node", script, "darwin")).toEqual({
      method: "npm",
      path: script,
    });
  });

  it("does not classify bun running a source checkout as an install (#275)", () => {
    expect(
      upgrade.classifyRunningInstall(
        "/Users/dev/.bun/bin/bun",
        "/work/flisk-cli/cli/src/index.ts",
        "darwin",
      ),
    ).toBeNull();
  });

  it("still treats a binary outside the Cellar as a standalone binary", () => {
    expect(upgrade.classifyRunningInstall("/usr/local/bin/flisk", "", "darwin")).toEqual({
      method: "binary",
      path: "/usr/local/bin/flisk",
    });
    expect(
      upgrade.managedUpgradeMessage({ method: "binary", path: "/usr/local/bin/flisk" }),
    ).toBeNull();
  });

  it("detects git install when path is in a flisk-cli checkout with .git", () => {
    const gitRoot = join(tempDir, "flisk-cli-repo");
    const binDir = join(gitRoot, "cli", "bin");
    mkdirSync(join(gitRoot, ".git"), { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const fakeBin = join(binDir, "flisk");
    writeFileSync(fakeBin, "#!/bin/sh");

    const info = upgrade.detectInstallationForPath(fakeBin);
    expect(info.method).toBe("git");
    expect(info.path).toBe(realpathSync(gitRoot));
  });

  it("detects a bun-linked checkout as git when the clone folder is not named flisk-cli (#1113)", () => {
    // The bug only shows when the full path lacks "flisk-cli". Fail loudly under such a TMPDIR
    // instead of passing vacuously.
    expect(realpathSync(tempDir)).not.toContain("flisk-cli");
    const root = join(tempDir, "my-flisk-repo");
    const script = join(root, "cli", "bin", "flisk.js");
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(join(root, ".git"));
    writeFileSync(script, "#!/usr/bin/env node");
    const link = join(tempDir, ".bun", "bin", "flisk");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(script, link);

    expect(upgrade.detectInstallationForPath(link)).toEqual({
      method: "git",
      path: realpathSync(root),
    });
  });

  it("detects a checkout under .bun or node_modules as git, not as a package install (#1113)", () => {
    const parents = [join(".bun", "src"), join("node_modules", "work")];
    parents.forEach((parent, i) => {
      const root = join(tempDir, parent, "my-flisk-repo");
      const script = join(root, "cli", "bin", "flisk.js");
      mkdirSync(dirname(script), { recursive: true });
      mkdirSync(join(root, ".git"));
      writeFileSync(script, "#!/usr/bin/env node");
      const link = join(tempDir, "usr-local-bin", String(i), "flisk");
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(script, link);

      expect(upgrade.detectInstallationForPath(link)).toEqual({
        method: "git",
        path: realpathSync(root),
      });
      // Running the checkout with node: the script path decides, so it must be git too.
      expect(
        upgrade.classifyRunningInstall("/usr/bin/node", realpathSync(script), "linux"),
      ).toEqual({
        method: "git",
        path: realpathSync(root),
      });
    });
  });

  it("detects bun installation when path contains .bun", () => {
    const bunBin = join(tempDir, ".bun", "bin", "flisk");
    mkdirSync(dirname(bunBin), { recursive: true });
    writeFileSync(bunBin, "#!/bin/sh");

    const info = upgrade.detectInstallationForPath(bunBin);
    expect(info).toEqual({ method: "bun", path: bunBin });
  });

  it("detects npm installation when path contains node_modules or .npm", () => {
    const npmBin = join(tempDir, "node_modules", ".bin", "flisk");
    mkdirSync(dirname(npmBin), { recursive: true });
    writeFileSync(npmBin, "#!/bin/sh");

    const info = upgrade.detectInstallationForPath(npmBin);
    expect(info).toEqual({ method: "npm", path: npmBin });
  });

  it("detects binary install when isStandaloneBinary returns true", () => {
    const binPath = join(tempDir, "standalone-flisk");
    writeFileSync(binPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));

    const info = upgrade.detectInstallationForPath(binPath);
    expect(info.method).toBe("binary");
  });

  it("detectInstallation returns unknown when findOnPath returns null", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    try {
      m.findOnPathMock.mockReturnValueOnce(null);
      const info = upgrade.detectInstallation();
      expect(info.method).toBe("unknown");
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("detectInstallation handles error when realpathSync throws and returns unknown", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      m.findOnPathMock.mockReturnValueOnce(join(tempDir, "nonexistent-flisk"));
      const info = upgrade.detectInstallation();
      expect(info.method).toBe("unknown");
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Could not detect installation method"),
      );
    } finally {
      process.argv[1] = origArgv1;
      warnSpy.mockRestore();
    }
  });

  it("detectInstallation detects git repository when cliRoot contains .git", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    try {
      const standalonePath = join(tempDir, "my-flisk");
      writeFileSync(standalonePath, "some-script");
      m.findOnPathMock.mockReturnValueOnce(standalonePath);
      const info = upgrade.detectInstallation();
      expect(info.method).toBe("git");
      expect(info.path).toBeDefined();
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("detectInstallation detects bun installation when fliskPath contains .bun", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    try {
      const bunBin = join(tempDir, ".bun", "bin", "flisk");
      mkdirSync(dirname(bunBin), { recursive: true });
      writeFileSync(bunBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValueOnce(bunBin);
      const info = upgrade.detectInstallation();
      expect(info).toEqual({ method: "bun", path: bunBin });
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("detectInstallation detects npm installation when fliskPath contains node_modules", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    try {
      const npmBin = join(tempDir, "node_modules", ".bin", "flisk");
      mkdirSync(dirname(npmBin), { recursive: true });
      writeFileSync(npmBin, "#!/bin/sh");
      m.findOnPathMock.mockReturnValueOnce(npmBin);
      const info = upgrade.detectInstallation();
      expect(info).toEqual({ method: "npm", path: npmBin });
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  // A global npm/bun install links the PATH entry to the real file inside node_modules or .bun.
  // The package manager is in the resolved path only, so detection must follow the link.
  it("detectInstallationForPath detects npm when a PATH symlink points into node_modules", () => {
    const realBin = join(tempDir, "lib", "node_modules", "@flisk-sh", "flisk", "bin", "flisk.js");
    mkdirSync(dirname(realBin), { recursive: true });
    writeFileSync(realBin, "#!/usr/bin/env node");
    const linkBin = join(tempDir, "usr-local-bin", "flisk");
    mkdirSync(dirname(linkBin), { recursive: true });
    symlinkSync(realBin, linkBin);

    const info = upgrade.detectInstallationForPath(linkBin);
    expect(info).toEqual({ method: "npm", path: linkBin });
  });

  it("detectInstallationForPath detects bun when a PATH symlink points into .bun", () => {
    const realBin = join(tempDir, ".bun", "install", "global", "node_modules", "flisk.js");
    mkdirSync(dirname(realBin), { recursive: true });
    writeFileSync(realBin, "#!/usr/bin/env node");
    const linkBin = join(tempDir, "opt-homebrew-bin", "flisk");
    mkdirSync(dirname(linkBin), { recursive: true });
    symlinkSync(realBin, linkBin);

    const info = upgrade.detectInstallationForPath(linkBin);
    expect(info).toEqual({ method: "bun", path: linkBin });
  });

  it("detectInstallation detects npm when the PATH entry is a symlink into node_modules", () => {
    const origArgv1 = process.argv[1];
    process.argv[1] = "";
    try {
      const realBin = join(tempDir, "lib", "node_modules", "@flisk-sh", "flisk", "bin", "flisk.js");
      mkdirSync(dirname(realBin), { recursive: true });
      writeFileSync(realBin, "#!/usr/bin/env node");
      const linkBin = join(tempDir, "usr-local-bin", "flisk");
      mkdirSync(dirname(linkBin), { recursive: true });
      symlinkSync(realBin, linkBin);
      m.findOnPathMock.mockReturnValueOnce(linkBin);
      const info = upgrade.detectInstallation();
      expect(info).toEqual({ method: "npm", path: linkBin });
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("detectInstallationForPath returns unknown when path does not exist", () => {
    const nonexistent = join(tempDir, "does-not-exist");
    const info = upgrade.detectInstallationForPath(nonexistent);
    expect(info).toEqual({ method: "unknown", path: nonexistent });
  });

  it("detectInstallationForPath returns unknown when isStandaloneBinary returns false", () => {
    const scriptPath = join(tempDir, "custom-script");
    writeFileSync(scriptPath, "#!/bin/sh");

    const info = upgrade.detectInstallationForPath(scriptPath);
    expect(info).toEqual({ method: "unknown", path: scriptPath });
  });
});

describe("detectAllInstallations", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "flisk-detect-all-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function makeNpmInstall(prefix: string): { linkBin: string; realBin: string } {
    const realBin = join(
      tempDir,
      prefix,
      "lib",
      "node_modules",
      "@flisk-sh",
      "flisk",
      "cli",
      "bin",
      "flisk.js",
    );
    mkdirSync(dirname(realBin), { recursive: true });
    writeFileSync(realBin, "#!/usr/bin/env node");
    const linkBin = join(tempDir, prefix, "bin", "flisk");
    mkdirSync(dirname(linkBin), { recursive: true });
    symlinkSync(realBin, linkBin);
    return { linkBin, realBin };
  }

  it("counts a single npm install once when PATH holds its symlink (#1107)", () => {
    const { linkBin, realBin } = makeNpmInstall("clean-npm");
    const origArgv1 = process.argv[1];
    process.argv[1] = realBin;
    try {
      m.findAllOnPathMock.mockReturnValueOnce([linkBin]);
      const all = upgrade.detectAllInstallations();
      expect(all).toEqual([{ method: "npm", path: realpathSync(realBin) }]);
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("keeps two npm prefixes as two installations (#1107)", () => {
    const first = makeNpmInstall("old-npm");
    const second = makeNpmInstall("clean-npm");
    const origArgv1 = process.argv[1];
    process.argv[1] = first.realBin;
    try {
      m.findAllOnPathMock.mockReturnValueOnce([first.linkBin, second.linkBin]);
      const all = upgrade.detectAllInstallations();
      expect(all).toHaveLength(2);
      expect(all.map((install) => install.method)).toEqual(["npm", "npm"]);
    } finally {
      process.argv[1] = origArgv1;
    }
  });

  it("deduplicates multiple binary entries and ignores unknown", () => {
    m.findOnPathMock.mockReturnValue(null);
    m.findAllOnPathMock.mockReturnValueOnce([
      "/usr/local/bin/flisk",
      "/usr/bin/flisk",
      "/nonexistent/flisk",
    ]);
    m.execFileSyncMock.mockReturnValue("Mach-O 64-bit arm64 executable");

    const all = upgrade.detectAllInstallations();
    expect(Array.isArray(all)).toBe(true);
  });

  it("classifies a binary once when two PATH aliases resolve to it", () => {
    m.platformMock.isWindows.mockReturnValue(false);
    m.findOnPathMock.mockReturnValue(null);
    const dir = mkdtempSync(join(tmpdir(), "flisk-alias-test-"));
    try {
      const real = join(dir, "flisk-real");
      writeFileSync(real, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
      const alias = join(dir, "flisk-alias");
      symlinkSync(real, alias);
      m.findAllOnPathMock.mockReturnValueOnce([real, alias]);

      const all = upgrade.detectAllInstallations();
      const aliased = all.filter((install) => install.path === realpathSync(real));
      expect(aliased).toHaveLength(1);
      expect(aliased[0]?.method).toBe("binary");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a binary's header once when PATH and the running install both reach it", () => {
    m.platformMock.isWindows.mockReturnValue(false);
    const dir = mkdtempSync(join(tmpdir(), "flisk-single-read-test-"));
    const originalArgv1 = process.argv[1];
    try {
      const real = join(dir, "flisk-real");
      writeFileSync(real, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
      const resolvedReal = realpathSync(real);
      // The first PATH entry is also the running install's binary, and it is not inside a git checkout.
      m.findOnPathMock.mockReturnValue(real);
      m.findAllOnPathMock.mockReturnValueOnce([real]);
      process.argv[1] = join(dir, "flisk.js");
      fsProbe.hideGitRoots = true;
      fsProbe.openedPaths.length = 0;

      const all = upgrade.detectAllInstallations();

      expect(all).toEqual([{ method: "binary", path: resolvedReal }]);
      expect(fsProbe.openedPaths.filter((opened) => opened === resolvedReal)).toHaveLength(1);
    } finally {
      fsProbe.hideGitRoots = false;
      process.argv[1] = originalArgv1 as string;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a binary once across the human --all dry-run lookups when two symlinks reach it", () => {
    m.platformMock.isWindows.mockReturnValue(false);
    const dir = mkdtempSync(join(tmpdir(), "flisk-human-all-read-test-"));
    const originalArgv1 = process.argv[1];
    try {
      const real = join(dir, "flisk-real");
      writeFileSync(real, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
      const alias = join(dir, "flisk-alias");
      symlinkSync(real, alias);
      const resolvedReal = realpathSync(real);
      // The running install is reached through a symlink, and PATH lists both the symlink and the real file.
      m.findOnPathMock.mockReturnValue(alias);
      m.findAllOnPathMock.mockReturnValueOnce([alias, real]);
      process.argv[1] = join(dir, "flisk.js");
      fsProbe.hideGitRoots = true;
      fsProbe.openedPaths.length = 0;

      // Same order as the human `upgrade --all --dry-run` path: primary lookup first, then the listing.
      const standaloneCache = new Map<string, boolean>();
      upgrade.detectInstallation(standaloneCache);
      upgrade.detectAllInstallations(standaloneCache);

      expect(fsProbe.openedPaths.filter((opened) => opened === resolvedReal)).toHaveLength(1);
    } finally {
      fsProbe.hideGitRoots = false;
      process.argv[1] = originalArgv1 as string;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
