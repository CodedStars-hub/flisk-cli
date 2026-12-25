// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMAND_SPECS } from "../../commands/command-specs.generated.js";
import { createSpecProgram } from "../../commands/command-specs.js";
import { listedCommandNames } from "../../commands/help.js";
import { enabledBetaSpecs } from "../beta.js";
import { buildProgram } from "../program.js";

const commandNames = () => buildProgram().commands.map((command) => command.name());

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("beta commands", () => {
  it.each([undefined, "", "0", "true"])("are off when the variable is %j", (value) => {
    expect(enabledBetaSpecs({ FLISK_BETA_SHIP: value })).toEqual([]);
    vi.stubEnv("FLISK_BETA_SHIP", value);
    for (const name of ["login", "logout", "ship"]) expect(commandNames()).not.toContain(name);
  });

  it("are on when the variable is 1", () => {
    vi.stubEnv("FLISK_BETA_SHIP", "1");
    expect(commandNames()).toEqual(expect.arrayContaining(["login", "logout", "ship"]));
  });

  it.each([["--no-open"], ["--json"], ["--help"]])("hand %s to the real command", async (flag) => {
    const ran: string[][] = [];
    const program = createSpecProgram(enabledBetaSpecs({ FLISK_BETA_SHIP: "1" }), async (spec) => {
      ran.push(spec.path);
    });
    await program.exitOverride().parseAsync(["ship", flag], { from: "user" });
    expect(ran).toEqual([["ship"]]);
  });

  it("are hidden from help even when they are on", () => {
    vi.stubEnv("FLISK_BETA_SHIP", "1");
    expect(buildProgram().helpInformation()).not.toMatch(/\b(?:login|logout|ship)\b/);
  });

  it("are not in the public command table or the help table", () => {
    expect(COMMAND_SPECS.map((spec) => spec.name)).not.toContain("ship");
    expect(listedCommandNames()).not.toContain("ship");
  });
});
