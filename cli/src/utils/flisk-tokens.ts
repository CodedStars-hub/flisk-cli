// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * Where `flisk login` keeps what connectors.flisk.si gave it: the system keychain, or without one a file that only this
 * user can read (connectors ADR 0131). Never the project folder, a log or an error message.
 *
 * The keychain is reached through the program the system already has, `security` on macOS and `secret-tool` on Linux.
 * The secret goes in through stdin, because other users can read a program's arguments. Windows has no such program, so
 * there the file in the user's profile is used.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface FliskTokens {
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since 1970 after which the access token no longer works. */
  expiresAt: number;
  clientId: string;
  /** The person's GitHub name, when the server sent it. */
  login?: string;
}

/** Runs a program with this stdin. Resolves with its stdout, or null when it is missing, failed or took too long. */
export type RunProgram = (
  command: string,
  args: string[],
  input?: string,
) => Promise<string | null>;

export interface TokenStoreOptions {
  platform?: NodeJS.Platform;
  home?: string;
  run?: RunProgram;
}

export interface TokenStore {
  /** Saves the tokens and says where they went. */
  save: (tokens: FliskTokens) => Promise<"keychain" | "file">;
  load: () => Promise<FliskTokens | null>;
  clear: () => Promise<void>;
}

const SERVICE = "flisk-cli";
const ACCOUNT = "connectors.flisk.si";
/** Long enough for the person to unlock the keychain when the system asks. */
const KEYCHAIN_TIMEOUT_MS = 60_000;

const runProgram: RunProgram = (command, args, input = "") =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
    // Not spawn's own `timeout`: Node keeps that timer running when the program is missing, and the command would hang.
    const timer = setTimeout(() => child.kill(), KEYCHAIN_TIMEOUT_MS);
    const finish = (output: string | null): void => {
      clearTimeout(timer);
      resolve(output);
    };
    let output = "";
    child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("error", () => finish(null));
    child.once("close", (exitCode) => finish(exitCode === 0 ? output : null));
    // The program may exit before it reads its input.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

interface Keychain {
  write: (secret: string) => Promise<boolean>;
  read: () => Promise<string | null>;
  remove: () => Promise<void>;
}

function keychainFor(platform: NodeJS.Platform, run: RunProgram): Keychain | null {
  if (platform === "darwin") {
    const item = ["-s", SERVICE, "-a", ACCOUNT];
    return {
      // `security -i` reads its commands from stdin. The secret is base64url, so it needs no quoting.
      write: async (secret) =>
        (await run(
          "security",
          ["-i"],
          `add-generic-password -U ${item.join(" ")} -w ${secret}\n`,
        )) !== null,
      read: () => run("security", ["find-generic-password", ...item, "-w"]),
      remove: async () => {
        await run("security", ["delete-generic-password", ...item]);
      },
    };
  }
  if (platform === "linux") {
    const item = ["service", SERVICE, "account", ACCOUNT];
    return {
      write: async (secret) =>
        (await run("secret-tool", ["store", "--label=Flisk CLI", ...item], secret)) !== null,
      read: () => run("secret-tool", ["lookup", ...item]),
      remove: async () => {
        await run("secret-tool", ["clear", ...item]);
      },
    };
  }
  return null;
}

const encode = (tokens: FliskTokens): string =>
  Buffer.from(JSON.stringify(tokens)).toString("base64url");

function decode(text: string | null): FliskTokens | null {
  if (!text) return null;
  try {
    const tokens = JSON.parse(Buffer.from(text.trim(), "base64url").toString("utf-8"));
    return typeof tokens?.accessToken === "string" && typeof tokens?.refreshToken === "string"
      ? (tokens as FliskTokens)
      : null;
  } catch {
    return null;
  }
}

export function createTokenStore(options: TokenStoreOptions = {}): TokenStore {
  const { platform = process.platform, home = homedir(), run = runProgram } = options;
  const keychain = keychainFor(platform, run);
  const file = join(home, ".flisk", "credentials");

  const writeFileForUser = async (secret: string): Promise<void> => {
    await mkdir(dirname(file), { recursive: true });
    // A new file, then a rename: an older file with wider rights never holds the tokens.
    const draft = `${file}.${randomUUID()}`;
    try {
      await writeFile(draft, secret, { mode: 0o600, flag: "wx" });
      await chmod(draft, 0o600);
      await rename(draft, file);
    } catch (error) {
      await rm(draft, { force: true });
      throw error;
    }
  };

  return {
    save: async (tokens) => {
      const secret = encode(tokens);
      // Read back: `security -i` exits 0 even when the command inside it failed.
      if (
        keychain &&
        (await keychain.write(secret)) &&
        (await keychain.read())?.trim() === secret
      ) {
        await rm(file, { force: true });
        return "keychain";
      }
      await writeFileForUser(secret);
      return "file";
    },
    // The file is only there when the keychain did not take the newest tokens, so it goes first.
    load: async () =>
      decode(await readFile(file, "utf-8").catch(() => null)) ??
      decode((await keychain?.read()) ?? null),
    clear: async () => {
      await rm(file, { force: true });
      await keychain?.remove();
    },
  };
}
