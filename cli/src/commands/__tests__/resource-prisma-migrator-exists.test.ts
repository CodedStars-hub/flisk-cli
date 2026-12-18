import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createTempProject, parseEnvelope, runFlisk } from "../../test-support/index.js";

it("refuses --feature prisma when <name>-migrator already exists (#799)", () => {
  const root = createTempProject();
  const first = runFlisk(["resource", "foo-migrator", "--type", "backend", "--yes", "--json"], {
    cwd: root,
  });
  expect(first.status).toBe(0);
  const manifest = join(root, "services", "main", "foo-migrator", "service.json");
  const before = readFileSync(manifest, "utf8");

  const result = runFlisk(["resource", "foo", "--feature", "prisma", "--yes", "--json"], {
    cwd: root,
  });
  expect(result.status).toBe(1);
  expect(parseEnvelope(result.stdout).errors[0]?.message).toContain("foo-migrator");
  expect(readFileSync(manifest, "utf8")).toBe(before);
  expect(existsSync(join(root, "services", "main", "foo"))).toBe(false);
});

it("still scaffolds the migrator for a new resource (#799)", () => {
  const root = createTempProject();
  const result = runFlisk(["resource", "bar", "--feature", "prisma", "--yes", "--json"], {
    cwd: root,
  });
  expect(result.status).toBe(0);
  const migrator = JSON.parse(
    readFileSync(join(root, "services", "main", "bar-migrator", "service.json"), "utf8"),
  );
  expect(migrator.appType).toBe("migrator");
});
