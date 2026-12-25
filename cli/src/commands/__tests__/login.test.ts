// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FliskTokens, TokenStore } from "../../utils/flisk-tokens.js";
import { createLoginCommand, type LoginDependencies } from "../login.js";
import { createLogoutCommand } from "../logout.js";

const tokens = (name: string): FliskTokens => ({
  accessToken: `fat_${name}`,
  refreshToken: `frt_${name}`,
  expiresAt: 0,
  clientId: "c",
  login: name,
});
const PROMPT = { code: "WDJB-MJHT", url: "https://connectors.flisk.si/agent/authorize?x=1" };

function memoryStore(kept: FliskTokens | null = null): TokenStore {
  return {
    save: async (next) => {
      kept = next;
      return "file";
    },
    load: async () => kept,
    clear: async () => {
      kept = null;
    },
  };
}

function fakes(over: Partial<LoginDependencies> = {}) {
  return {
    signIn: vi.fn<LoginDependencies["signIn"]>(async ({ prompt }) => {
      await prompt(PROMPT, new AbortController().signal);
      return tokens("octo");
    }),
    endSignIn: vi.fn(async () => true),
    store: memoryStore(),
    open: vi.fn(async () => true),
    isInteractive: () => true,
    waitForEnter: vi.fn(async () => {}),
    ...over,
  };
}

async function run(command: Command, args: string[] = []): Promise<string> {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    printed.push(parts.join(" "));
  });
  const program = new Command().exitOverride().addCommand(command);
  await program.parseAsync([command.name(), ...args], { from: "user" });
  return printed.join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** The one line on stdout of a --json run. What a person would read goes to stderr. */
async function runJson(command: Command): Promise<{ data: unknown }> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await new Command().addCommand(command).parseAsync([command.name(), "--json"], { from: "user" });
  expect(write).toHaveBeenCalledTimes(1);
  return JSON.parse(String(write.mock.calls[0]?.[0]));
}

describe("--json", () => {
  it("login prints the name, opens nothing and never prints a token", async () => {
    const dependencies = fakes();
    const envelope = await runJson(createLoginCommand(dependencies));
    expect(envelope.data).toEqual({ login: "octo", isPreviousEnded: true });
    expect(JSON.stringify(envelope)).not.toMatch(/fat_|frt_/);
    expect(dependencies.open).not.toHaveBeenCalled();
  });

  it("logout says whether the connection ended", async () => {
    const store = memoryStore(tokens("octo"));
    const envelope = await runJson(createLogoutCommand({ endSignIn: async () => false, store }));
    expect(envelope.data).toEqual({ wasSignedIn: true, isConnectionEnded: false });
  });
});

describe("flisk login", () => {
  it("shows the code, opens the browser after Enter, and keeps the tokens", async () => {
    const dependencies = fakes();
    const output = await run(createLoginCommand(dependencies));
    expect(output).toContain("Your code: WDJB-MJHT");
    expect(output).toContain("Press Enter to open connectors.flisk.si");
    expect(output).toContain("Signed in as octo.");
    expect(output).not.toMatch(/fat_|frt_/);
    expect(dependencies.open).toHaveBeenCalledWith(PROMPT.url);
    expect(vi.mocked(dependencies.waitForEnter)).toHaveBeenCalledBefore(
      vi.mocked(dependencies.open),
    );
    expect(await dependencies.store.load()).toEqual(tokens("octo"));
  });

  it.each([
    ["without a terminal", { isInteractive: () => false }, []],
    ["with --no-open", {}, ["--no-open"]],
  ])("only prints the address %s", async (_when, over, args) => {
    const dependencies = fakes(over);
    const output = await run(createLoginCommand(dependencies), args);
    expect(output).toContain(PROMPT.url);
    expect(dependencies.waitForEnter).not.toHaveBeenCalled();
    expect(dependencies.open).not.toHaveBeenCalled();
  });

  it("opens nothing when the answer came before Enter", async () => {
    const dependencies = fakes({
      signIn: async ({ prompt }) => {
        await prompt(PROMPT, AbortSignal.abort());
        return tokens("octo");
      },
    });
    await run(createLoginCommand(dependencies));
    expect(dependencies.open).not.toHaveBeenCalled();
  });

  it("ends the sign-in it replaces", async () => {
    const dependencies = fakes({ store: memoryStore(tokens("old")) });
    await run(createLoginCommand(dependencies));
    expect(dependencies.endSignIn).toHaveBeenCalledWith(tokens("old"));
  });

  it("says where to end the earlier sign-in when the server cannot", async () => {
    const store = memoryStore(tokens("old"));
    const output = await run(createLoginCommand(fakes({ store, endSignIn: async () => false })));
    expect(output).toContain("Signed in as octo.");
    expect(output).toContain("https://account.flisk.si");
  });

  it("signs in although the keychain cannot be read", async () => {
    const store = { ...memoryStore(), load: () => Promise.reject(new Error("locked")) };
    expect(await run(createLoginCommand(fakes({ store })))).toContain("Signed in as octo.");
  });

  it("ends the new connection when its tokens cannot be saved", async () => {
    const store = { ...memoryStore(), save: () => Promise.reject(new Error("disk full")) };
    const dependencies = fakes({ store });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    await expect(run(createLoginCommand(dependencies))).rejects.toThrow("exit");
    expect(dependencies.endSignIn).toHaveBeenCalledWith(tokens("octo"));
  });
});

describe("flisk logout", () => {
  it("ends the connection and deletes the tokens", async () => {
    const store = memoryStore(tokens("octo"));
    const endSignIn = vi.fn(async () => true);
    const output = await run(createLogoutCommand({ endSignIn, store }));
    expect(endSignIn).toHaveBeenCalledWith(tokens("octo"));
    expect(output).toBe("Signed out on this computer.");
    expect(await store.load()).toBeNull();
  });

  it("deletes the tokens and says where to end the connection when the server cannot", async () => {
    const store = memoryStore(tokens("octo"));
    const output = await run(createLogoutCommand({ endSignIn: async () => false, store }));
    expect(output).toContain("https://account.flisk.si");
    expect(await store.load()).toBeNull();
  });

  it("does not say that you are signed out when the tokens may still be there", async () => {
    const store = { ...memoryStore(), clear: () => Promise.reject(new Error("still there")) };
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const command = createLogoutCommand({ endSignIn: async () => true, store });
    await expect(run(command)).rejects.toThrow("exit");
    expect(vi.mocked(console.log)).not.toHaveBeenCalled();
  });

  it("says so when nobody is signed in", async () => {
    const endSignIn = vi.fn(async () => true);
    expect(await run(createLogoutCommand({ endSignIn, store: memoryStore() }))).toBe(
      "You are not signed in.",
    );
    expect(endSignIn).not.toHaveBeenCalled();
  });
});
