// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { parseEnvelope, runFlisk } from "../../test-support/index.js";

type UsageError = { code: string; message: string; suggestions?: string[] };
const helpHint = "Run flisk --help to see available commands.";

/** Runs flisk and returns the single USAGE error of its stdout envelope. */
function usageError(args: string[]): { status: number; stderr: string; error: UsageError } {
  const result = runFlisk(args, { cwd: process.cwd() });
  const envelope = parseEnvelope(result.stdout);
  expect(envelope.schemaVersion).toBe(1);
  expect(envelope.data).toBeNull();
  expect(envelope.errors).toHaveLength(1);
  return { status: result.status, stderr: result.stderr, error: envelope.errors[0] as UsageError };
}

describe("usage errors with --json return the envelope on stdout (#4246, #468)", () => {
  it("an unknown command prints one envelope and exits 2", () => {
    const result = runFlisk(["nosuch", "--json"], { cwd: process.cwd() });
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe("Unknown command 'nosuch'");
    expect(result.stdout).toBe(
      `${JSON.stringify({
        schemaVersion: 1,
        data: null,
        errors: [{ code: "USAGE", message: "Unknown command 'nosuch'", suggestions: [helpHint] }],
      })}\n`,
    );
    parseEnvelope(result.stdout);
  });

  it("an unknown command carries the did-you-mean hint as a suggestion", () => {
    const { status, stderr, error } = usageError(["nope", "--json"]);
    expect(status).toBe(2);
    expect(stderr.trim()).toBe("Unknown command 'nope'");
    expect(error.code).toBe("USAGE");
    expect(error.message).toBe("Unknown command 'nope'");
    expect(error.suggestions).toEqual(["Did you mean open?", helpHint]);
  });

  it("an unknown subcommand of a command group does the same", () => {
    const { status, error } = usageError(["config", "verifyx", "--json"]);
    expect(status).toBe(2);
    expect(error.code).toBe("USAGE");
    expect(error.message).toBe("Unknown command 'verifyx'");
    expect(error.suggestions).toEqual(["Did you mean verify?", helpHint]);
  });

  it("a missing required argument", () => {
    const { status, stderr, error } = usageError(["config", "explain", "--json"]);
    expect(status).toBe(2);
    expect(stderr.trim()).toBe("Missing required argument 'file'");
    expect(error.code).toBe("USAGE");
    expect(error.message).toBe("Missing required argument 'file'");
    expect(error.suggestions).toEqual([helpHint]);
  });

  it("an unknown option on a command without its own JSON routing", () => {
    const { status, error } = usageError(["doctor", "--json", "--bogus"]);
    expect(status).toBe(2);
    expect(error.message).toBe("Unknown option '--bogus'");
  });

  it("an unknown option exits 2 on the commands that report value errors with 2 (#4523)", () => {
    for (const args of [
      ["logs", "--bogus", "--json"],
      ["down", "--bogus", "--json"],
      ["status", "--bogus", "--json"],
    ]) {
      const { status, error } = usageError(args);
      expect(status, args.join(" ")).toBe(2);
      expect(error.code).toBe("USAGE");
      expect(error.message).toBe("Unknown option '--bogus'");
    }
  });

  it("an unknown help target fails before parsing still uses the envelope", () => {
    const { status, stderr, error } = usageError(["help", "nope", "--json"]);
    expect(status).toBe(2);
    expect(stderr.trim()).toBe("Unknown command 'nope'");
    expect(error.code).toBe("USAGE");
    expect(error.message).toBe("Unknown command 'nope'");
  });

  it("an option whose value is missing", () => {
    const { status, error } = usageError(["up", "--json", "--only"]);
    expect(status).toBe(2);
    expect(error.message).toContain("argument missing");
  });

  it.each([["frobnicate"], ["config", "frob"], ["status", "--bogus"]].map((args) => ({ args })))(
    "uses exit 2 in both modes for $args",
    ({ args }) => {
      expect(runFlisk(args, { cwd: process.cwd() }).status).toBe(2);
      const json = usageError([...args, "--json"]);
      expect(json.status).toBe(2);
      expect(json.error.code).toBe("USAGE");
      expect(json.error.suggestions).toContain(helpHint);
    },
  );
});

describe("usage errors without --json (#4246, #469)", () => {
  it("an unknown command still prints the message and hint on stderr", () => {
    const result = runFlisk(["nope"], { cwd: process.cwd() });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown command 'nope'");
    expect(result.stderr).toContain("Did you mean `flisk open`?");
  });

  it("--json after -- belongs to the forwarded command, not to flisk", () => {
    const result = runFlisk(["nope", "--", "--json"], { cwd: process.cwd() });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Unknown command 'nope'");
  });

  it.each([
    [["frobnicate"], "Unknown command 'frobnicate'", "flisk --help"],
    [["statsu"], "Did you mean `flisk status`?", "flisk --help"],
    [["config", "verifyx"], "Did you mean `flisk config verify`?", "flisk config --help"],
    [["status", "--verbos"], "Did you mean --verbose?", "flisk status --help"],
  ])("provides contextual help for %j", (args, message, help) => {
    const result = runFlisk(args, { cwd: process.cwd() });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain(help);
    expect(result.stderr).not.toContain("error: unknown");
  });

  it.each([["version"], ["doctor"]])(
    "an extra positional argument on %s is styled like an unknown command (#468)",
    (command) => {
      const result = runFlisk([command, "extra"], { cwd: process.cwd() });
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        `❌ Too many arguments for '${command}'. Expected 0 arguments but got 1: extra.`,
      );
      expect(result.stderr).toContain(`In flisk ${command}`);
      expect(result.stderr).toContain("💡 Suggestions:");
      expect(result.stderr).toContain(`Run \`flisk ${command} --help\`.`);
      expect(result.stderr).not.toContain("error: too many arguments");
    },
  );

  it("an extra positional argument on status keeps its hint exactly once (#468)", () => {
    const result = runFlisk(["status", "extra"], { cwd: process.cwd() });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("❌ Too many arguments for 'status'");
    expect(result.stderr).toContain("💡 Suggestions:");
    expect(result.stderr).not.toContain("error: too many arguments");
    expect(result.stderr.split("status shows the whole project")).toHaveLength(2);
  });

  it("an extra positional argument with --json keeps the USAGE envelope (#468)", () => {
    const { status, stderr, error } = usageError(["version", "extra", "--json"]);
    expect(status).toBe(2);
    expect(stderr.trim()).toBe(
      "Too many arguments for 'version'. Expected 0 arguments but got 1: extra.",
    );
    expect(error.code).toBe("USAGE");
    expect(error.message).toBe(
      "Too many arguments for 'version'. Expected 0 arguments but got 1: extra.",
    );
    expect(error.suggestions).toEqual([helpHint]);
  });

  it("a normal invocation is unchanged", () => {
    const result = runFlisk(["version"], { cwd: process.cwd() });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(result.stderr).toBe("");
  });

  it("--help with --json still prints help and exits 0", () => {
    const result = runFlisk(["config", "--help", "--json"], { cwd: process.cwd() });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: flisk config");
    expect(result.stdout).not.toContain('"schemaVersion"');
  });
});
