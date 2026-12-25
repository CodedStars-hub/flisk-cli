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
import { runCommand } from "../utils/errors.js";
import { endSignIn, signIn } from "../utils/flisk-sign-in.js";
import { createTokenStore } from "../utils/flisk-tokens.js";
import { runJsonCommand } from "../utils/json-command.js";
import { openUrl } from "../utils/url-actions.js";
function waitForEnter(signal) {
    return new Promise((resolve) => {
        // Not a terminal interface: Ctrl+C keeps ending the command.
        const lines = createInterface({ input: process.stdin, terminal: false });
        lines.once("line", () => lines.close());
        lines.once("close", () => {
            process.stdin.pause();
            resolve();
        });
        if (signal.aborted)
            lines.close();
        else
            signal.addEventListener("abort", () => lines.close(), { once: true });
    });
}
const defaultDependencies = {
    signIn,
    endSignIn,
    store: createTokenStore(),
    open: (url) => openUrl(url),
    isInteractive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
    waitForEnter,
};
function createPrompt(canOpen, { open, waitForEnter: waitForPerson }) {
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
        if (signal.aborted)
            return;
        if (!(await open(url))) {
            console.log(chalk.yellow("Could not open a browser. Open the address above yourself."));
        }
    };
}
async function login(canOpen, dependencies) {
    const { store } = dependencies;
    const previous = await store.load();
    const tokens = await dependencies.signIn({ prompt: createPrompt(canOpen, dependencies) });
    await store.save(tokens);
    // The old connection would stay in the person's list on account.flisk.si, with tokens nobody has.
    if (previous)
        await dependencies.endSignIn(previous);
    return tokens.login ?? null;
}
export function createLoginCommand(dependencies = defaultDependencies) {
    return new Command("login")
        .description("Sign in to Flisk in your browser (beta)")
        .option("--no-open", "Print the address without opening a browser")
        .option("--json", "Print one JSON envelope on stdout; implies --no-open", false)
        .addHelpText("after", "\nShows a code and opens connectors.flisk.si. Check that the page shows the same code, tick Ship and press Allow." +
        "\n\nExamples:\n  flisk login\n  flisk login --no-open")
        .action(async (options) => {
        if (options.json) {
            await runJsonCommand("SIGN_IN_FAILED", "flisk login", async () => ({
                data: { login: await login(false, dependencies) },
            }));
            return;
        }
        await runCommand(async () => {
            const name = await login(options.open && dependencies.isInteractive(), dependencies);
            console.log(chalk.green(name ? `Signed in as ${name}.` : "Signed in."));
        });
    });
}
export const loginCommand = createLoginCommand();
