// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { expect, it } from "vitest";
import { createTempDir, runFlisk } from "../../test-support/index.js";
import { logsCommand } from "../logs.js";

it("shows examples in logs help", () => {
  let help = "";
  logsCommand.configureOutput({ writeOut: (text) => (help += text) });
  logsCommand.outputHelp();
  expect(help).toContain("Examples:");
  expect(help).toContain("flisk logs --tail 50");
  expect(help).not.toContain("--follow");
});

it("describes service names and the Docker-only Tilt port", () => {
  let help = "";
  logsCommand.configureOutput({ writeOut: (text) => (help += text) });
  logsCommand.outputHelp();
  expect(help).toContain("names as in flisk resources");
  expect(help).toContain("Tilt UI port for Docker runtime");
  expect(help.replace(/\s+/g, " ")).toContain("saved port");
});

it("documents --source", () => {
  let help = "";
  logsCommand.configureOutput({ writeOut: (text) => (help += text) });
  logsCommand.outputHelp();
  expect(help).toContain("--source <source>");
  expect(help).toContain("flisk logs --service orders-api --source runtime --json");
});

it("documents --run for reading one run of a local service", () => {
  let help = "";
  logsCommand.configureOutput({ writeOut: (text) => (help += text) });
  logsCommand.outputHelp();
  expect(help).toContain("--run <run>");
  expect(help).toContain("flisk logs --service orders-api --run previous");
  expect(help).toContain("automatic restarts in the last 60 seconds or an active crash loop");
  expect(help).toContain("data.restarts");
});

it("documents the accepted --after cursor range", () => {
  let help = "";
  logsCommand.configureOutput({ writeOut: (text) => (help += text) });
  logsCommand.outputHelp();
  expect(help).toContain("--after <cursor>");
  expect(help).toContain("9007199254740991");
});

it.each(["-f", "--follow"])("rejects the unsupported %s option", (flag) => {
  const cwd = createTempDir("logs-options");
  const result = runFlisk(["logs", flag], { cwd });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain(`Unknown option '${flag}'`);

  const json = runFlisk(["logs", flag, "--json"], { cwd });
  expect(json.status).toBe(2);
  expect(JSON.parse(json.stdout)).toMatchObject({
    data: null,
    errors: [{ code: "USAGE", message: expect.stringContaining(`Unknown option '${flag}'`) }],
  });
});

it("reserves the positional hint for names", () => {
  const cwd = createTempDir("logs-options");
  const run = (...args: string[]) => runFlisk(["logs", ...args], { cwd });
  const unknown = run("--unknown");
  expect(unknown.stdout + unknown.stderr).not.toContain("Service names are not positional");
  const positional = run("api");
  expect(positional.stdout + positional.stderr).toContain("Service names are not positional");
});
