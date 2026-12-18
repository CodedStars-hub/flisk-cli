import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createTempProject, parseEnvelope, runFlisk } from "../../test-support/index.js";

function addResource(root: string, name: string): string {
  const dir = join(root, "services", "main", name);
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, "service.json");
  const config = {
    schemaVersion: 1,
    appName: name,
    appType: "backend",
    runtime: "bun",
    port: 4100,
  };
  writeFileSync(manifest, JSON.stringify(config));
  return manifest;
}

it("rejects --list with a stack name (#802)", () => {
  const root = createTempProject();
  addResource(root, "foo");
  const result = runFlisk(["stack", "shop", "--list", "--json"], { cwd: root });
  expect(result.status).toBe(1);
  expect(parseEnvelope(result.stdout).errors[0]?.message).toContain(
    "--list does not take a stack name",
  );
});

it("rejects --list with --resources (#802)", () => {
  const root = createTempProject();
  addResource(root, "foo");
  const result = runFlisk(["stack", "--list", "--resources", "foo", "--json"], { cwd: root });
  expect(result.status).toBe(1);
  expect(parseEnvelope(result.stdout).errors[0]?.message).toContain(
    "--list does not take --resources",
  );
});
