// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * Beta commands: each one exists only while its environment variable is "1".
 *
 * They stay out of `commands/registry.ts` on purpose. Help, shell completions and the generated command table all come
 * from that list, so without the variable the CLI answers "unknown command" and mentions the beta nowhere. To release
 * one, move it into the registry and delete its entry here.
 */
import type { CommandSpec } from "../commands/command-specs.js";

const BETA_COMMANDS: Readonly<Record<string, string>> = {
  login: "FLISK_BETA_SHIP",
  logout: "FLISK_BETA_SHIP",
  ship: "FLISK_BETA_SHIP",
};

/** A spec that hands every argument, `--help` included, to the real command module. */
function forwardingSpec(name: string): CommandSpec {
  return {
    name,
    path: [name],
    description: "",
    aliases: [],
    hidden: true,
    hasAction: true,
    helpOptionDisabled: true,
    allowUnknown: true,
    passThrough: false,
    positionalOptions: false,
    allowExcessArguments: true,
    options: [],
    arguments: [{ name: "args", description: "", required: false, variadic: true }],
    helpTexts: {},
    subcommands: [],
  };
}

/** The specs of the beta commands this environment turned on. */
export function enabledBetaSpecs(env: NodeJS.ProcessEnv = process.env): CommandSpec[] {
  return Object.entries(BETA_COMMANDS)
    .filter(([, variable]) => env[variable] === "1")
    .map(([name]) => forwardingSpec(name));
}
