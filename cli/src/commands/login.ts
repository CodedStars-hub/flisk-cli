// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * `flisk login`: shows a code, opens the browser, and keeps the sign-in for `flisk ship` (connectors ADR 0153).
 *
 * Beta: the command exists only while FLISK_BETA_SHIP=1 (boot/beta.ts).
 */
import { createInterface } from "node:readline";
import chalk from "chalk";
import { Command } from "commander";
import type { JsonCommandResult } from "../types/index.js";
import { runCommand } from "../utils/errors.js";
import { endSignIn, type SignInOptions, signIn } from "../utils/flisk-sign-in.js";
import { createTokenStore, type TokenStore } from "../utils/flisk-tokens.js";
import { runJsonCommand } from "../utils/json-command.js";
import { openUrl } from "../utils/url-actions.js";

export interface LoginDependencies {
  signIn: typeof signIn;
  endSignIn: typeof endSignIn;
  store: TokenStore;
  open: (url: string) => Promise<boolean>;
  /** True when a person can press Enter here. An agent or a script gets the address instead. */
  isInteractive: () => boolean;
  /** Resolves when the person presses Enter, or when the signal says that it no longer matters. */
  waitForEnter: (signal: AbortSignal) => Promise<void>;
}

function waitForEnter(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    // Not a terminal interface: Ctrl+C keeps ending the command.
    const lines = createInterface({ input: process.stdin, terminal: false });
    lines.once("line", () => lines.close());
    lines.once("close", () => {
      process.stdin.pause();
      resolve();
    });
    if (signal.aborted) lines.close();
    else signal.addEventListener("abort", () => lines.close(), { once: true });
  });
}

export const defaultLoginDependencies: LoginDependencies = {
  signIn,
  endSignIn,
  store: createTokenStore(),
  open: (url) => openUrl(url),
  isInteractive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  waitForEnter,
};

function createPrompt(
  canOpen: boolean,
  { open, waitForEnter: waitForPerson }: LoginDependencies,
): SignInOptions["prompt"] {
  return async ({ code, url }, signal) => {
    console.log(`Your code: ${chalk.bold(code)}`);
    console.log("The page in your browser must show the same code.");
    if (!canOpen) {
      console.log(`Open this address to continue:\n${url}`);
      return;
    }
    console.log(chalk.gray(`If no browser opens, use this address:\n${url}`));
    console.log(`Press Enter to open ${new URL(url).host} in your browser...`);
    await waitForPerson(signal);
    if (signal.aborted) return;
    if (!(await open(url))) {
      console.log(chalk.yellow("Could not open a browser. Open the address above yourself."));
    }
  };
}

interface LoginResult {
  login: string | null;
  /** False when this sign-in replaced another one that the server did not confirm as ended. */
  isPreviousEnded: boolean;
}

/** Signs the person in and saves it. `flisk ship` uses it too, when nobody is signed in yet. */
export async function login(
  canOpen: boolean,
  dependencies: LoginDependencies,
): Promise<LoginResult> {
  const { store } = dependencies;
  // A keychain that cannot be read must not stop a new sign-in: `save` then uses the file.
  const previous = await store.load().catch(() => null);
  const tokens = await dependencies.signIn({ prompt: createPrompt(canOpen, dependencies) });
  try {
    await store.save(tokens);
  } catch (error) {
    // Otherwise a connection stays open whose tokens nobody has.
    await dependencies.endSignIn(tokens);
    throw error;
  }
  // The old connection would stay in the person's list on account.flisk.si, with tokens nobody has.
  const isPreviousEnded = previous ? await dependencies.endSignIn(previous) : true;
  return { login: tokens.login ?? null, isPreviousEnded };
}

export function showSignedIn({ login: name, isPreviousEnded }: LoginResult): void {
  console.log(chalk.green(name ? `Signed in as ${name}.` : "Signed in."));
  if (isPreviousEnded) return;
  console.log(
    chalk.yellow(
      "Your earlier sign-in could not be ended. End it yourself at https://account.flisk.si",
    ),
  );
}

export function createLoginCommand(
  dependencies: LoginDependencies = defaultLoginDependencies,
): Command {
  return new Command("login")
    .description("Sign in to Flisk in your browser (beta)")
    .option("--no-open", "Print the address without opening a browser")
    .option("--json", "Print one JSON envelope on stdout; implies --no-open", false)
    .addHelpText(
      "after",
      "\nShows a code and opens connectors.flisk.si. Check that the page shows the same code, tick Ship and press Allow." +
        "\n\nExamples:\n  flisk login\n  flisk login --no-open",
    )
    .action(async (options: { open: boolean; json: boolean }) => {
      if (options.json) {
        await runJsonCommand(
          "SIGN_IN_FAILED",
          "flisk login",
          async (): Promise<JsonCommandResult> => ({
            data: await login(false, dependencies),
          }),
        );
        return;
      }
      await runCommand(async () => {
        const result = await login(options.open && dependencies.isInteractive(), dependencies);
        showSignedIn(result);
      });
    });
}

export const loginCommand = createLoginCommand();
