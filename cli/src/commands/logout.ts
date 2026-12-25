// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * `flisk logout`: ends the connection `flisk login` made and deletes its tokens from this computer.
 *
 * Beta: the command exists only while FLISK_BETA_SHIP=1 (boot/beta.ts).
 */
import chalk from "chalk";
import { Command } from "commander";
import { runCommand } from "../utils/errors.js";
import { endSignIn } from "../utils/flisk-sign-in.js";
import { createTokenStore, type TokenStore } from "../utils/flisk-tokens.js";
import { runJsonCommand } from "../utils/json-command.js";

export interface LogoutDependencies {
  endSignIn: typeof endSignIn;
  store: TokenStore;
}

interface LogoutResult {
  wasSignedIn: boolean;
  /** False when the server did not confirm it: the connection is then still listed on account.flisk.si. */
  isConnectionEnded: boolean;
}

const defaultDependencies: LogoutDependencies = { endSignIn, store: createTokenStore() };

async function logout({ endSignIn: end, store }: LogoutDependencies): Promise<LogoutResult> {
  const tokens = await store.load();
  if (!tokens) return { wasSignedIn: false, isConnectionEnded: false };
  const isConnectionEnded = await end(tokens);
  // Deleted either way: after `flisk logout` nothing on this computer may use the sign-in.
  await store.clear();
  return { wasSignedIn: true, isConnectionEnded };
}

export function createLogoutCommand(
  dependencies: LogoutDependencies = defaultDependencies,
): Command {
  return new Command("logout")
    .description("Sign out of Flisk on this computer (beta)")
    .option("--json", "Print one JSON envelope on stdout", false)
    .action(async (options: { json: boolean }) => {
      if (options.json) {
        await runJsonCommand("SIGN_OUT_FAILED", "flisk logout", async () => ({
          data: await logout(dependencies),
        }));
        return;
      }
      await runCommand(async () => {
        const { wasSignedIn, isConnectionEnded } = await logout(dependencies);
        if (!wasSignedIn) {
          console.log("You are not signed in.");
          return;
        }
        console.log("Signed out on this computer.");
        if (!isConnectionEnded) {
          console.log(
            chalk.yellow(
              "Flisk could not be told to end the connection. End it yourself at https://account.flisk.si",
            ),
          );
        }
      });
    });
}

export const logoutCommand = createLogoutCommand();
