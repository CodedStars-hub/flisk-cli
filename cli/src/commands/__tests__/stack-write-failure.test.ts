import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

it.skipIf(process.getuid?.() === 0)(
  "changes no resource when one service.json is read-only (#801)",
  () => {
    const root = createTempProject();
    const foo = addResource(root, "foo");
    const bar = addResource(root, "bar");
    const before = readFileSync(foo, "utf8");
    chmodSync(bar, 0o444);
    try {
      const result = runFlisk(["stack", "team", "--resources", "foo", "bar", "--yes", "--json"], {
        cwd: root,
      });
      expect(result.status).toBe(1);
      const error = parseEnvelope(result.stdout).errors[0];
      expect(error?.code).not.toBe("INTERNAL");
      expect(error?.message).toContain("bar");
      expect(readFileSync(foo, "utf8")).toBe(before);
    } finally {
      chmodSync(bar, 0o644);
    }
  },
);
