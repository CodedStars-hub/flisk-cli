// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const file = () => join(home, ".flisk", "credentials");

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "flisk-tokens-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** A keychain that keeps one secret. `didIgnoreWrite` is `security -i`, which exits 0 when the command inside failed. */
function keychain({ didIgnoreWrite = false } = {}) {
  let secret: string | null = null;
  const args: string[] = [];
  const run: RunProgram = async (command, programArgs, input = "") => {
    args.push(command, ...programArgs);
    if (programArgs[0] === "store" || programArgs[0] === "-i") {
      if (!didIgnoreWrite) secret = input.trim().split(" ").at(-1) ?? null;
      return "";
    }
    if (programArgs[0] === "lookup" || programArgs[0] === "find-generic-password") {
      return secret && `${secret}\n`;
    }
    secret = null;
    return "";
  };
  return { run, args };
}

describe("createTokenStore", () => {
  it.each(["darwin", "linux"] as const)("uses the keychain on %s", async (platform) => {
    const { run, args } = keychain();
    const store = createTokenStore({ platform, home, run });
    expect(await store.save(TOKENS)).toBe("keychain");
    expect(await store.load()).toEqual(TOKENS);
    expect(existsSync(file())).toBe(false);
    // Other users can read a program's arguments.
    const encoded = Buffer.from(JSON.stringify(TOKENS)).toString("base64url");
    expect(args.join(" ")).not.toContain(encoded);
    await store.clear();
    expect(await store.load()).toBeNull();
  });

  it.each([
    ["there is no keychain program", async () => null],
    ["the keychain did not take it", keychain({ didIgnoreWrite: true }).run],
  ])("uses a file for this user only when %s", async (_reason, run) => {
    const store = createTokenStore({ platform: "darwin", home, run });
    expect(await store.save(TOKENS)).toBe("file");
    expect(await store.load()).toEqual(TOKENS);
    if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(home, ".flisk"))).toEqual(["credentials"]);
    await store.clear();
    expect(await store.load()).toBeNull();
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
