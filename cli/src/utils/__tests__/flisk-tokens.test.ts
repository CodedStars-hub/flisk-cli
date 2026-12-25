// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTokenStore, type FliskTokens, type RunProgram } from "../flisk-tokens.js";

const TOKENS: FliskTokens = {
  accessToken: "fat_secret",
  refreshToken: "frt_secret",
  expiresAt: 5,
  clientId: "client-1",
  login: "octo",
};

let home: string;
const file = () => join(home, ".config", "flisk", "credentials");

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "flisk-tokens-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });

/** A keychain that keeps one secret, answering like `security` or `secret-tool`. */
function keychain(platform: "darwin" | "linux") {
  const world = { secret: null as string | null, isLocked: false, canDelete: true };
  const args: string[] = [];
  const absent = { exitCode: platform === "darwin" ? 44 : 1, stdout: "", stderr: "" };
  const run: RunProgram = async (command, programArgs, input = "") => {
    args.push(command, ...programArgs);
    const action = programArgs[0];
    if (world.isLocked) {
      // `security -i` exits 0 even when the command inside it failed.
      return action === "-i" ? ok() : { exitCode: 36, stdout: "", stderr: "locked" };
    }
    if (action === "store" || action === "-i") {
      world.secret = input.trim().split(" ").at(-1) ?? null;
      return ok();
    }
    if (action === "lookup" || action === "find-generic-password") {
      return world.secret ? ok(`${world.secret}\n`) : absent;
    }
    if (world.canDelete) world.secret = null;
    return ok();
  };
  return { run, args, world };
}

const PLATFORMS = ["darwin", "linux"] as const;

describe("createTokenStore", () => {
  it.each(PLATFORMS)("uses the keychain on %s", async (platform) => {
    const { run, args } = keychain(platform);
    const store = createTokenStore({ platform, home, run });
    expect(await store.load()).toBeNull();
    expect(await store.save(TOKENS)).toBe("keychain");
    expect(await store.load()).toEqual(TOKENS);
    expect(existsSync(file())).toBe(false);
    // Other users can read a program's arguments.
    const encoded = Buffer.from(JSON.stringify(TOKENS)).toString("base64url");
    expect(args.join(" ")).not.toContain(encoded);
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it.each(["missing", "locked"])(
    "uses a file for this user only when the keychain is %s",
    async (why) => {
      const { run, world } = keychain("darwin");
      world.isLocked = true;
      const store = createTokenStore({
        platform: "darwin",
        home,
        run: why === "locked" ? run : async () => null,
      });
      expect(await store.save(TOKENS)).toBe("file");
      expect(await store.load()).toEqual(TOKENS);
      if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
      expect(readdirSync(dirname(file()))).toEqual(["credentials"]);
      await store.clear();
      expect(existsSync(file())).toBe(false);
    },
  );

  it.each(PLATFORMS)("does not take a locked keychain on %s for an empty one", async (platform) => {
    const { run, world } = keychain(platform);
    const store = createTokenStore({ platform, home, run });
    await store.save(TOKENS);
    world.isLocked = true;
    await expect(store.load()).rejects.toThrow("Could not read your keychain");
    await expect(store.clear()).rejects.toThrow("Could not delete");
  });

  it("says so when the keychain keeps the tokens after a delete", async () => {
    const { run, world } = keychain("darwin");
    const store = createTokenStore({ platform: "darwin", home, run });
    await store.save(TOKENS);
    world.canDelete = false;
    await expect(store.clear()).rejects.toThrow("Could not delete");
  });

  it("leaves no timer behind when the keychain program is missing, so the command can exit", async () => {
    vi.stubEnv("PATH", home);
    const timers = () =>
      process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
    const before = timers();
    await createTokenStore({ platform: "linux", home }).load();
    expect(timers()).toBeLessThanOrEqual(before);
    vi.unstubAllEnvs();
  });

  it("starts no program on Windows", async () => {
    const run: RunProgram = () => Promise.reject(new Error("no program expected"));
    const store = createTokenStore({ platform: "win32", home, run });
    expect(await store.save(TOKENS)).toBe("file");
    await store.clear();
    expect(await store.load()).toBeNull();
  });
});
