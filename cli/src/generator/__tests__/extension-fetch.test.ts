// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Bun's homedir() ignores a changed HOME, so under a Bun `node` shim these tests would use the real ~/.flisk.
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, homedir: () => process.env.HOME ?? os.homedir() };
});

let projectRoot: string;
let destDir: string;
let fakeHome: string;
let fixtureTarball: Buffer;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;

// Synthetic test credentials only. The network boundary (fetch) is mocked, so
// no real license key is ever needed here - and none may be committed: a real
// key in a public repository is an exposed credential.
const LICENSE_KEY_GRANTED = "flisk-test-key-0001";
const LICENSE_KEY_DENIED = "flisk-test-key-0002";

// The cache directory for a key is named from a hash of the key, never from
// the key itself (#979). Computed here independently of the implementation.
function premiumDirFor(key: string): string {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 12);
  return join(fakeHome, ".flisk", "cache", `premium-${digest}`);
}

function legacyPremiumDirFor(key: string): string {
  return join(fakeHome, ".flisk", "cache", `premium-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
}

function cacheEntries(): string[] {
  const cacheDir = join(fakeHome, ".flisk", "cache");
  return existsSync(cacheDir) ? readdirSync(cacheDir) : [];
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

// Minimal USTAR writer: the fixture archive is assembled in memory with Node
// built-ins only, so the test never shells out to an external `tar` binary
// (not guaranteed to exist on PATH on every platform, e.g. Windows).
const TAR_BLOCK_SIZE = 512;
const TAR_FIXTURE_MTIME = 1_700_000_000;

interface TarEntry {
  /** Path inside the archive; a directory entry has no `content`. */
  path: string;
  content?: string;
}

function tarHeader(entryPath: string, size: number, isDirectory: boolean): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE);
  header.write(entryPath, 0, 100, "utf-8");
  const mode = isDirectory ? 0o755 : 0o644;
  header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write(`${TAR_FIXTURE_MTIME.toString(8).padStart(11, "0")}\0`, 136, 12, "ascii");
  header.write("        ", 148, 8, "ascii");
  header.write(isDirectory ? "5" : "0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "utf-8");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function buildTarGz(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const isDirectory = entry.content === undefined;
    const content = Buffer.from(entry.content ?? "", "utf-8");
    blocks.push(tarHeader(entry.path, isDirectory ? 0 : content.byteLength, isDirectory));
    if (isDirectory) continue;
    blocks.push(content);
    const padding = (TAR_BLOCK_SIZE - (content.byteLength % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
    if (padding > 0) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2));
  return gzipSync(Buffer.concat(blocks));
}

// Mirrors how the real premium.tar.gz is laid out (every entry carries the
// "./" prefix), because extractTarball() strips that leading component.
// Built in memory: no temp directory and no archive file are left behind.
function buildFixtureTarball(): Buffer {
  return buildTarGz([
    { path: "./" },
    { path: "./typescript/" },
    {
      path: "./typescript/playwright_config.star",
      content: "# REAL premium playwright config\ndef generate_playwright_config(): pass\n",
    },
    { path: "./c4_diagram.star", content: "# REAL premium c4 diagram generator\n" },
  ]);
}

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), "flisk-project-"));
  destDir = mkdtempSync(join(tmpdir(), "flisk-dest-"));
  fakeHome = mkdtempSync(join(tmpdir(), "flisk-home-"));

  mkdirSync(join(destDir, "engine/topologies/tilt/generators/typescript"), { recursive: true });
  writeFileSync(
    join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
    "# unlicensed stub\n",
  );

  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;
  delete process.env.FLISK_LICENSE_KEY;
  delete process.env.FLISK_PREMIUM_ENDPOINT;
  delete process.env.FLISK_PREMIUM_DIAGNOSTICS;
  vi.restoreAllMocks();
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(destDir, { recursive: true, force: true });
  rmSync(fakeHome, { recursive: true, force: true });
  if (originalHome !== undefined) process.env.HOME = originalHome;
  else delete process.env.HOME;
  if (originalUserProfile !== undefined) process.env.USERPROFILE = originalUserProfile;
  else delete process.env.USERPROFILE;
  vi.unstubAllGlobals();
});

describe("applyPremiumOverlay", () => {
  it("scenario 1: no license key -> returns false, never calls fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(
      readFileSync(
        join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
        "utf-8",
      ),
    ).toBe("# unlicensed stub\n");
  });

  it("returns false without fetching when license key is empty or whitespace", async () => {
    process.env.FLISK_LICENSE_KEY = "    ";
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("scenario 2: invalid/ungranted key -> tries every known resource, then falls back to free tier", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;

    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      expect(url).toContain(
        "https://tdk-extension-dist.oranguman.workers.dev/v1/premium/bundle.tar.gz",
      );
      return Promise.resolve(new Response("denied", { status: 403 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    const resources = fetchSpy.mock.calls.map((call) => {
      const match = (call[0] as string).match(/resource=([^&]+)/);
      return match ? decodeURIComponent(match[1]) : null;
    });
    expect(resources).toEqual([
      "playwright",
      "c4-diagram",
      "logging",
      "agents-md",
      "sablier",
      "verdaccio",
    ]);

    expect(
      readFileSync(
        join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
        "utf-8",
      ),
    ).toBe("# unlicensed stub\n");
  });

  it("scenario 3: valid key granting the first resource -> real files overlay the stubs", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();

    const fetchSpy = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      expect(init?.headers).toEqual({ Authorization: `Bearer ${LICENSE_KEY_GRANTED}` });
      return Promise.resolve(new Response(new Uint8Array(fixtureTarball), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    expect(
      readFileSync(
        join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
        "utf-8",
      ),
    ).toContain("REAL premium playwright config");

    expect(
      readFileSync(join(destDir, "engine/topologies/tilt/generators/c4_diagram.star"), "utf-8"),
    ).toContain("REAL premium c4 diagram generator");
  });

  it("prints the unlocked line without a file count (#148)", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Response(new Uint8Array(fixtureTarball))),
    );
    const stderrLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    try {
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
      const lines = stderrLog.mock.calls.flat().join("\n").split("\n");
      expect(lines).toContain("✓ Premium resources unlocked");
      expect(stderrLog.mock.calls.flat().join("\n")).not.toMatch(
        /Premium resources unlocked \(\d+ files?\)/,
      );
    } finally {
      stderrLog.mockRestore();
    }
  });

  it("stays silent and returns false when the bundle changes nothing (#148)", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Response(new Uint8Array(fixtureTarball))),
    );
    // The destination already holds exactly what the bundle would write.
    writeFileSync(
      join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
      "# REAL premium playwright config\ndef generate_playwright_config(): pass\n",
    );
    writeFileSync(
      join(destDir, "engine/topologies/tilt/generators/c4_diagram.star"),
      "# REAL premium c4 diagram generator\n",
    );
    const stderrLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const stdoutLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    try {
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
      expect(stderrLog.mock.calls.flat().join("\n")).not.toContain("Premium resources unlocked");
      expect(stdoutLog).not.toHaveBeenCalled();
    } finally {
      stderrLog.mockRestore();
      stdoutLog.mockRestore();
    }
  });

  it("prints routine bundle diagnostics only when enabled and routes non-TTY output to stderr", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    const tarball = fixtureTarball;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Response(new Uint8Array(tarball))),
    );
    const stdoutLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutInfo = vi.spyOn(console, "info").mockImplementation(() => {});
    const stderrLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    try {
      vi.stubEnv("FLISK_PREMIUM_DIAGNOSTICS", "0");
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
      expect(stdoutLog).not.toHaveBeenCalled();
      expect(stdoutInfo).not.toHaveBeenCalled();
      expect(stderrLog.mock.calls.flat().join("\n")).not.toMatch(/Premium bundle (cache|contents)/);
      expect(stderrLog.mock.calls.flat().join("\n")).toContain(
        "Premium bundle missing mapped files",
      );
      expect(stderrLog.mock.calls.flat().join("\n")).toContain("✓ Premium resources unlocked");
      // The line carries no file count: the overlaid files live in the git-ignored engine
      // output, so a count can never match the tracked files the project changed (#148).
      expect(stderrLog.mock.calls.flat().join("\n")).not.toMatch(
        /Premium resources unlocked \(\d+ files?\)/,
      );

      stdoutLog.mockClear();
      stdoutInfo.mockClear();
      stderrLog.mockClear();
      vi.stubEnv("FLISK_PREMIUM_DIAGNOSTICS", "1");
      // A second run over the already-overlaid files changes nothing, so it unlocks
      // nothing new: it returns false and prints no unlocked line (#148).
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
      expect(stderrLog.mock.calls.flat().join("\n")).toContain("Premium bundle cache: hit");
      expect(stderrLog.mock.calls.flat().join("\n")).toContain("Premium bundle contents:");
      expect(stderrLog.mock.calls.flat().join("\n")).not.toContain("✓ Premium resources unlocked");
    } finally {
      stdoutLog.mockRestore();
      stdoutInfo.mockRestore();
      stderrLog.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("suppresses the unlocked line on quiet/--json and writes to stdout only on an interactive TTY", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    const tarball = fixtureTarball;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => new Response(new Uint8Array(tarball))),
    );
    const originalTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const originalArgv = process.argv;
    const stdoutLog = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutInfo = vi.spyOn(console, "info").mockImplementation(() => {});
    const stderrLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { applyPremiumOverlay, hasDddLicense } = await import("../extension-fetch.js");
    // Puts the stub contents back so the next overlay run has files to change again.
    const restub = () => {
      writeFileSync(
        join(destDir, "engine/topologies/tilt/generators/typescript/playwright_config.star"),
        "# unlicensed stub\n",
      );
      writeFileSync(join(destDir, "engine/topologies/tilt/generators/c4_diagram.star"), "# stub\n");
    };
    try {
      Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
      vi.stubEnv("FLISK_PREMIUM_DIAGNOSTICS", "1");

      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
      expect(stdoutLog.mock.calls.flat().join("\n")).toContain("✓ Premium resources unlocked");
      expect(stdoutLog.mock.calls.flat().join("\n")).not.toMatch(
        /Premium resources unlocked \(\d+ files?\)/,
      );
      expect(stdoutInfo.mock.calls.flat().join("\n")).toContain("Premium bundle contents:");
      expect(stdoutInfo.mock.calls.flat().join("\n")).toContain(
        "🔎 Premium resources changed: engine/topologies/tilt/generators/typescript/playwright_config.star, engine/topologies/tilt/generators/c4_diagram.star",
      );
      expect(stderrLog).not.toHaveBeenCalled();

      stdoutLog.mockClear();
      stdoutInfo.mockClear();
      stderrLog.mockClear();
      restub();
      expect(await applyPremiumOverlay(projectRoot, destDir, { quiet: true })).toBe(true);
      expect(await hasDddLicense(projectRoot, { quiet: true })).toBe(true);
      expect(stdoutLog).not.toHaveBeenCalled();
      expect(stdoutInfo).not.toHaveBeenCalled();
      expect(stderrLog.mock.calls.flat().join("\n")).not.toContain("✓ Premium resources unlocked");
      expect(stderrLog.mock.calls.flat().join("\n")).toContain("Premium bundle contents:");

      stdoutLog.mockClear();
      stdoutInfo.mockClear();
      stderrLog.mockClear();
      restub();
      process.argv = ["node", "flisk", "resource", "q1", "--json"];
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
      expect(stdoutLog).not.toHaveBeenCalled();
      expect(stdoutInfo).not.toHaveBeenCalled();
      expect(stderrLog.mock.calls.flat().join("\n")).not.toContain("✓ Premium resources unlocked");
    } finally {
      process.argv = originalArgv;
      if (originalTTY) Object.defineProperty(process.stdout, "isTTY", originalTTY);
      else Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
      stdoutLog.mockRestore();
      stdoutInfo.mockRestore();
      stderrLog.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("uses custom FLISK_PREMIUM_ENDPOINT when specified in environment", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    process.env.FLISK_PREMIUM_ENDPOINT = "https://custom-dist.internal/v1/bundle.tar.gz";
    fixtureTarball ??= buildFixtureTarball();

    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      expect(url).toContain("https://custom-dist.internal/v1/bundle.tar.gz");
      return Promise.resolve(new Response(new Uint8Array(fixtureTarball), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);
    expect(applied).toBe(true);
  });

  it("stops probing and falls back when server returns an unexpected error code like 500", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(new Response("Internal Server Error", { status: 500 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("sends the per-project id and reuses it across calls instead of generating a new one each time", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;

    const seenProjectIds: string[] = [];
    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      const match = (url as string).match(/projectId=([^&]+)/);
      if (match) seenProjectIds.push(decodeURIComponent(match[1]));
      return Promise.resolve(new Response("denied", { status: 403 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);
    await applyPremiumOverlay(projectRoot, destDir);

    const idFile = join(projectRoot, ".flisk", ".project-id");
    expect(existsSync(idFile)).toBe(true);
    const persisted = JSON.parse(readFileSync(idFile, "utf-8")) as { id: string; path: string };

    expect(persisted.id).toMatch(/^[0-9a-f]{8}$/);
    expect(new Set(seenProjectIds).size).toBe(1);
    expect(seenProjectIds[0]).toBe(persisted.id);
  });

  it("caches a successful fetch and does not re-fetch within the TTL", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();

    const fetchSpy = vi
      .fn()
      .mockResolvedValue(new Response(new Uint8Array(fixtureTarball), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);
    await applyPremiumOverlay(projectRoot, destDir);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("re-fetches once the cached bundle is older than the TTL", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();

    const fetchSpy = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response(new Uint8Array(fixtureTarball), { status: 200 })),
      );
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);

    const cachedPath = join(premiumDirFor(LICENSE_KEY_GRANTED), "premium.tar.gz");
    expect(existsSync(cachedPath)).toBe(true);
    const longAgo = new Date(Date.now() - 13 * 60 * 60 * 1000);
    utimesSync(cachedPath, longAgo, longAgo);

    await applyPremiumOverlay(projectRoot, destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("switching keys uses a separate cache instead of serving the other key's bundle", async () => {
    fixtureTarball ??= buildFixtureTarball();

    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new Uint8Array(fixtureTarball), { status: 200 })),
    );
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);

    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const secondFetch = vi.fn().mockResolvedValue(new Response("not granted", { status: 403 }));
    vi.stubGlobal("fetch", secondFetch);
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(false);
    expect(secondFetch).toHaveBeenCalled();
  });

  it("a network error is caught, never throws, and falls back to the free tier", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unreachable")));

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await expect(applyPremiumOverlay(projectRoot, destDir)).resolves.toBe(false);
  });

  it("catches extraction failures gracefully when bundle is corrupt", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const corruptBuffer = Buffer.from("not a valid gzipped tarball content");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new Uint8Array(corruptBuffer), { status: 200 })),
    );

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);
    expect(applied).toBe(false);
  });

  it("exercises sablier diagnostics branch when FLISK_PREMIUM_DIAGNOSTICS is enabled", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    process.env.FLISK_PREMIUM_DIAGNOSTICS = "1";
    fixtureTarball ??= buildFixtureTarball();

    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      if (url.includes("resource=sablier")) {
        return Promise.resolve(new Response("denied", { status: 403 }));
      }
      return Promise.resolve(new Response(new Uint8Array(fixtureTarball), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);
    expect(applied).toBe(true);
    expect(
      fetchSpy.mock.calls.some(
        ([url]) => typeof url === "string" && url.includes("resource=sablier"),
      ),
    ).toBe(true);
  });
});

describe("license key transport", () => {
  it("refuses an uncached preview without creating a project id, cache, or network request", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { hasDddLicense } = await import("../extension-fetch.js");
    await expect(hasDddLicense(projectRoot, { cachedOnly: true })).rejects.toThrow(
      "fresh local cache",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(existsSync(join(projectRoot, ".flisk"))).toBe(false);
    expect(existsSync(join(fakeHome, ".flisk"))).toBe(false);
  });

  it.each([true, false])(
    "uses a cached DDD grant of %s without updating it during a preview",
    async (granted) => {
      process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
      const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
      mkdirSync(cacheDir, { recursive: true });
      const cachePath = join(cacheDir, "ddd-access.json");
      const content = JSON.stringify({ granted, checked: "unchanged" });
      writeFileSync(cachePath, content);
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      const { hasDddLicense } = await import("../extension-fetch.js");
      expect(await hasDddLicense(projectRoot, { cachedOnly: true })).toBe(granted);
      expect(readFileSync(cachePath, "utf8")).toBe(content);
      expect(existsSync(join(projectRoot, ".flisk"))).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("retries once with ?key= when a worker that predates the header answers 401", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    const fetchSpy = vi
      .fn()
      .mockImplementation((url: string) =>
        Promise.resolve(
          url.includes(`key=${LICENSE_KEY_GRANTED}`)
            ? new Response(new Uint8Array(fixtureTarball), { status: 200 })
            : new Response("missing key", { status: 401 }),
        ),
      );
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const applied = await applyPremiumOverlay(projectRoot, destDir);

    expect(applied).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const [first, second] = fetchSpy.mock.calls as [string, RequestInit | undefined][];
    expect(first[0]).not.toContain("key=");
    expect(first[1]?.headers).toEqual({ Authorization: `Bearer ${LICENSE_KEY_GRANTED}` });
    expect(second[0]).toContain(`key=${LICENSE_KEY_GRANTED}`);
  });

  it("license checks (hasDddLicense) send the key in the header too", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const fetchSpy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");

    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("resource=ddd");
    expect(url).not.toContain("key=");
    expect(init.headers).toEqual({ Authorization: `Bearer ${LICENSE_KEY_GRANTED}` });
  });

  it("returns false from license checks when no key is configured", async () => {
    delete process.env.FLISK_LICENSE_KEY;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense, hasSablierLicense, hasVerdaccioLicense } = await import(
      "../extension-fetch.js"
    );

    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(await hasSablierLicense(projectRoot)).toBe(false);
    expect(await hasVerdaccioLicense(projectRoot)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("checks verdaccio and sablier licenses directly with caching", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      if (url.includes("resource=verdaccio")) {
        return Promise.resolve(new Response("granted", { status: 200 }));
      }
      return Promise.resolve(new Response("denied", { status: 403 }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { hasSablierLicense, hasVerdaccioLicense } = await import("../extension-fetch.js");

    expect(await hasVerdaccioLicense(projectRoot)).toBe(true);
    expect(await hasSablierLicense(projectRoot)).toBe(false);

    // Call again: the grant is a cache hit. The denial is not cached (#979:
    // a denied key leaves no cache directory behind), so it probes again.
    expect(await hasVerdaccioLicense(projectRoot)).toBe(true);
    expect(await hasSablierLicense(projectRoot)).toBe(false);

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
    expect(existsSync(join(cacheDir, "verdaccio-access.json"))).toBe(true);
    expect(existsSync(join(cacheDir, "sablier-access.json"))).toBe(false);
    expect(cacheEntries()).not.toContain(`premium-${LICENSE_KEY_GRANTED}`);
  });

  it("handles corrupt cache files in live resource checks and falls back to live fetch", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "ddd-access.json"), "{ invalid-json ");

    const fetchSpy = vi.fn().mockResolvedValue(new Response("granted", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("handles network failure during live resource license check without throwing", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection reset")));

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(false);
  });
});

describe("premium cache privacy (#979)", () => {
  it("names the cache directory from a hash, with no part of the key in the path", async () => {
    const { premiumCacheDir } = await import("../extension-fetch.js");
    const fakeKey = "fake-license-key-for-tests-0001";
    const dir = premiumCacheDir(fakeKey);

    expect(dir).toBe(premiumDirFor(fakeKey));
    expect(dir).not.toContain(fakeKey);
    expect(dir).not.toContain("fake-license");
    expect(basename(dir)).toMatch(/^premium-[0-9a-f]{12}$/);
    // Stable for the same key, separate for a different key, and safe for
    // keys with path characters in them.
    expect(premiumCacheDir(fakeKey)).toBe(dir);
    expect(premiumCacheDir("fake-license-key-for-tests-0002")).not.toBe(dir);
    const weird = premiumCacheDir("fake key/with spaces ../etc");
    expect(basename(weird)).toMatch(/^premium-[0-9a-f]{12}$/);
    expect(weird).not.toContain("fake");
  });

  it("creates the cache tree 0700 and cache files 0600 on a granted overlay", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    // Pre-existing world-readable parents must be tightened, not just new dirs.
    mkdirSync(join(fakeHome, ".flisk", "cache"), { recursive: true });
    chmodSync(join(fakeHome, ".flisk"), 0o755);
    chmodSync(join(fakeHome, ".flisk", "cache"), 0o755);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new Uint8Array(fixtureTarball), { status: 200 })),
    );

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);

    const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
    expect(cacheEntries()).toEqual([basename(cacheDir)]);
    expect(cacheEntries().join(" ")).not.toContain(LICENSE_KEY_GRANTED);
    if (process.platform !== "win32") {
      expect(modeOf(join(fakeHome, ".flisk"))).toBe(0o700);
      expect(modeOf(join(fakeHome, ".flisk", "cache"))).toBe(0o700);
      expect(modeOf(cacheDir)).toBe(0o700);
      expect(modeOf(join(cacheDir, "premium.tar.gz"))).toBe(0o600);
      expect(modeOf(join(cacheDir, "extracted"))).toBe(0o700);
      expect(modeOf(join(cacheDir, "extracted", "typescript"))).toBe(0o700);
      expect(modeOf(join(cacheDir, "extracted", "c4_diagram.star"))).toBe(0o600);
      expect(modeOf(join(cacheDir, "extracted", "typescript", "playwright_config.star"))).toBe(
        0o600,
      );
    }
  });

  it("leaves no premium cache directory for a denied overlay key", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("denied", { status: 403 })));

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("removes a stale bundle and its directory when the key is now denied", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const cacheDir = premiumDirFor(LICENSE_KEY_DENIED);
    mkdirSync(join(cacheDir, "extracted"), { recursive: true });
    const tarball = join(cacheDir, "premium.tar.gz");
    writeFileSync(tarball, "stale fake bundle");
    writeFileSync(join(cacheDir, "extracted", "c4_diagram.star"), "# stale\n");
    const longAgo = new Date(Date.now() - 13 * 60 * 60 * 1000);
    utimesSync(tarball, longAgo, longAgo);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("denied", { status: 403 })));

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("leaves no premium cache directory for a denied live license check", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = vi.fn().mockResolvedValue(new Response("denied", { status: 403 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
    // Denials are not cached, so a second check probes again.
    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("removes a stale grant and its directory when the key is now denied", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const cacheDir = premiumDirFor(LICENSE_KEY_DENIED);
    mkdirSync(cacheDir, { recursive: true });
    const accessPath = join(cacheDir, "ddd-access.json");
    writeFileSync(accessPath, JSON.stringify({ granted: true, checked: "stale" }));
    const longAgo = new Date(Date.now() - 13 * 60 * 60 * 1000);
    utimesSync(accessPath, longAgo, longAgo);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("denied", { status: 403 })));

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("prunes an expired DDD grant and its directory when the bundle is denied", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const cacheDir = premiumDirFor(LICENSE_KEY_DENIED);
    mkdirSync(cacheDir, { recursive: true });
    const accessPath = join(cacheDir, "ddd-access.json");
    writeFileSync(
      accessPath,
      JSON.stringify({
        granted: true,
        checked: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
      }),
    );
    const longAgo = new Date(Date.now() - 13 * 60 * 60 * 1000);
    utimesSync(accessPath, longAgo, longAgo);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("denied", { status: 403 })));

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("keeps a fresh DDD grant when the bundle is denied", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const cacheDir = premiumDirFor(LICENSE_KEY_DENIED);
    mkdirSync(cacheDir, { recursive: true });
    const accessPath = join(cacheDir, "ddd-access.json");
    const content = JSON.stringify({ granted: true, checked: new Date().toISOString() });
    writeFileSync(accessPath, content);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("denied", { status: 403 })));

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(readFileSync(accessPath, "utf-8")).toBe(content);
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([
      basename(cacheDir),
    ]);
  });

  it("caches a granted live license check privately and reuses it", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const fetchSpy = vi.fn().mockResolvedValue(new Response("granted", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
    expect(cacheEntries().join(" ")).not.toContain(LICENSE_KEY_GRANTED);
    if (process.platform !== "win32") {
      expect(modeOf(join(fakeHome, ".flisk"))).toBe(0o700);
      expect(modeOf(join(fakeHome, ".flisk", "cache"))).toBe(0o700);
      expect(modeOf(cacheDir)).toBe(0o700);
      expect(modeOf(join(cacheDir, "ddd-access.json"))).toBe(0o600);
    }
  });

  it("migrates a legacy premium-<key> bundle without re-downloading", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    fixtureTarball ??= buildFixtureTarball();
    const legacyDir = legacyPremiumDirFor(LICENSE_KEY_GRANTED);
    mkdirSync(legacyDir, { recursive: true });
    chmodSync(join(fakeHome, ".flisk"), 0o755);
    chmodSync(join(fakeHome, ".flisk", "cache"), 0o755);
    chmodSync(legacyDir, 0o755);
    writeFileSync(join(legacyDir, "premium.tar.gz"), fixtureTarball);
    chmodSync(join(legacyDir, "premium.tar.gz"), 0o644);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(existsSync(legacyDir)).toBe(false);
    const cacheDir = premiumDirFor(LICENSE_KEY_GRANTED);
    expect(existsSync(join(cacheDir, "premium.tar.gz"))).toBe(true);
    expect(cacheEntries().join(" ")).not.toContain(LICENSE_KEY_GRANTED);
    if (process.platform !== "win32") {
      expect(modeOf(cacheDir)).toBe(0o700);
      expect(modeOf(join(cacheDir, "premium.tar.gz"))).toBe(0o600);
    }
  });

  it("migrates a legacy granted access cache without probing again", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const legacyDir = legacyPremiumDirFor(LICENSE_KEY_GRANTED);
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, "ddd-access.json"),
      JSON.stringify({ granted: true, checked: new Date().toISOString() }),
    );
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(existsSync(legacyDir)).toBe(false);
    expect(existsSync(join(premiumDirFor(LICENSE_KEY_GRANTED), "ddd-access.json"))).toBe(true);
  });

  it("cleans up a legacy denied access cache and leaves no directory", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const legacyDir = legacyPremiumDirFor(LICENSE_KEY_DENIED);
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, "ddd-access.json"),
      JSON.stringify({ granted: false, checked: new Date().toISOString() }),
    );
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(cacheEntries().filter((entry) => entry.startsWith("premium-"))).toEqual([]);
  });

  it("reads a legacy granted cache in a cached-only preview without writing", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    const legacyDir = legacyPremiumDirFor(LICENSE_KEY_GRANTED);
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, "ddd-access.json"),
      JSON.stringify({ granted: true, checked: new Date().toISOString() }),
    );
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { hasDddLicense } = await import("../extension-fetch.js");
    expect(await hasDddLicense(projectRoot, { cachedOnly: true })).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    // A preview writes nothing: migration waits for the next normal run.
    expect(existsSync(legacyDir)).toBe(true);
    expect(existsSync(premiumDirFor(LICENSE_KEY_GRANTED))).toBe(false);
  });
});

// The reasons are the worker's own response bodies: checkPremiumAccess() in
// flisk-extension-dist/src/index.ts and evaluateProjectLimit() in its project-limit.ts.
describe("remembered denials", () => {
  const LIMIT_REACHED = "project limit reached (100/100)";
  const MINUTE_MS = 60 * 1000;
  const extraRoots: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const root of extraRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function deniedFileFor(key: string): string {
    const digest = createHash("sha256").update(key).digest("hex").slice(0, 12);
    return join(fakeHome, ".flisk", "cache", `denied-${digest}.json`);
  }

  function stubDenial(reason: string) {
    const fetchSpy = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(reason, { status: 403 })));
    vi.stubGlobal("fetch", fetchSpy);
    return fetchSpy;
  }

  function stubGrant() {
    fixtureTarball ??= buildFixtureTarball();
    const fetchSpy = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response(new Uint8Array(fixtureTarball))));
    vi.stubGlobal("fetch", fetchSpy);
    return fetchSpy;
  }

  /** Moves only the clock: timers stay real, so awaiting the overlay still works. */
  function advanceMinutes(minutes: number): void {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + minutes * MINUTE_MS });
  }

  function newProject(): string {
    const root = mkdtempSync(join(tmpdir(), "flisk-project-"));
    extraRoots.push(root);
    return root;
  }

  it("asks once when the project limit is reached, and not at all on the next run", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial(LIMIT_REACHED);
    const { applyPremiumOverlay } = await import("../extension-fetch.js");

    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    "key deleted",
    "key not found",
    "key expired (expired 2026-12-01)",
    "key not yet active (activates 2027-01-01)",
  ])("asks once when the whole key is refused: %s", async (reason) => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial(reason);
    const { applyPremiumOverlay } = await import("../extension-fetch.js");

    await applyPremiumOverlay(projectRoot, destDir);
    await applyPremiumOverlay(newProject(), destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("still tries every resource when only that resource is not granted, then remembers", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial('key does not grant resource "playwright" (granted: ddd)');
    const { applyPremiumOverlay, hasDddLicense } = await import("../extension-fetch.js");

    await applyPremiumOverlay(projectRoot, destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(6);
    await applyPremiumOverlay(projectRoot, destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    // No bundle resource is granted, but ddd is not one of them: it is still asked for.
    const granted = stubGrant();
    expect(await hasDddLicense(projectRoot)).toBe(true);
    expect(granted).toHaveBeenCalledTimes(1);
  });

  it("answers live license checks from a remembered project-limit denial", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial(LIMIT_REACHED);
    const { applyPremiumOverlay, hasDddLicense, hasSablierLicense, hasVerdaccioLicense } =
      await import("../extension-fetch.js");

    expect(await hasSablierLicense(projectRoot)).toBe(false);
    expect(await hasVerdaccioLicense(projectRoot)).toBe(false);
    expect(await hasDddLicense(projectRoot)).toBe(false);
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does not ask for projects created after the limit was reached", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial(LIMIT_REACHED);
    const { applyPremiumOverlay } = await import("../extension-fetch.js");

    // Denied a minute ago: file birth times can lag the clock by some milliseconds.
    advanceMinutes(-1);
    await applyPremiumOverlay(projectRoot, destDir);
    vi.useRealTimers();
    for (let i = 0; i < 5; i++) await applyPremiumOverlay(newProject(), destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("still asks for an older project, which may be one of the registered ones", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const { getCheckoutId } = await import("../../utils/checkout-id.js");
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    const registered = newProject();
    getCheckoutId(registered);
    advanceMinutes(1);

    stubDenial(LIMIT_REACHED);
    await applyPremiumOverlay(projectRoot, destDir);

    const granted = stubGrant();
    expect(await applyPremiumOverlay(registered, destDir)).toBe(true);
    expect(granted).toHaveBeenCalledTimes(1);
  });

  it("asks again after ten minutes, so a renewed key works, and forgets the denial", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    stubDenial(LIMIT_REACHED);
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);
    expect(existsSync(deniedFileFor(LICENSE_KEY_DENIED))).toBe(true);

    const granted = stubGrant();
    advanceMinutes(9);
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(false);
    expect(granted).not.toHaveBeenCalled();

    advanceMinutes(2);
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
    expect(granted).toHaveBeenCalledTimes(1);
    expect(existsSync(deniedFileFor(LICENSE_KEY_DENIED))).toBe(false);
  });

  it("asks at once for a different key or a different endpoint", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const fetchSpy = stubDenial("key expired (expired 2026-12-01)");
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);

    process.env.FLISK_PREMIUM_ENDPOINT = "https://custom-premium.test/bundle";
    await applyPremiumOverlay(projectRoot, destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_GRANTED;
    await applyPremiumOverlay(projectRoot, destDir);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("keeps the key out of the file and its name, 0600, and leaves no premium directory (#979)", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    stubDenial(LIMIT_REACHED);
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    await applyPremiumOverlay(projectRoot, destDir);

    const file = deniedFileFor(LICENSE_KEY_DENIED);
    expect(cacheEntries()).toEqual([basename(file)]);
    expect(readFileSync(file, "utf-8")).not.toContain(LICENSE_KEY_DENIED);
    if (process.platform !== "win32") expect(modeOf(file)).toBe(0o600);
  });

  it.each(["{ invalid-json", "null", "{}", '{"checkedAt":"soon"}'])(
    "asks again when the remembered denial is unreadable: %s",
    async (content) => {
      process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
      mkdirSync(join(fakeHome, ".flisk", "cache"), { recursive: true });
      writeFileSync(deniedFileFor(LICENSE_KEY_DENIED), content);
      const granted = stubGrant();
      const { applyPremiumOverlay } = await import("../extension-fetch.js");
      expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
      expect(granted).toHaveBeenCalledTimes(1);
    },
  );

  it("does not remember a network error or a server error", async () => {
    process.env.FLISK_LICENSE_KEY = LICENSE_KEY_DENIED;
    const { applyPremiumOverlay } = await import("../extension-fetch.js");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await applyPremiumOverlay(projectRoot, destDir);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 502 })));
    await applyPremiumOverlay(projectRoot, destDir);

    const granted = stubGrant();
    expect(await applyPremiumOverlay(projectRoot, destDir)).toBe(true);
    expect(granted).toHaveBeenCalledTimes(1);
  });
});
