// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: tests assert literal ${VAR} placeholder strings
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeResource } from "../../../test-support/index.js";
import { checkUnresolvedPlaceholders } from "../placeholders.js";

describe("checkUnresolvedPlaceholders", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "flisk-placeholders-"));
    dirs.push(dir);
    return dir;
  }

  it("passes when manifests contain no ${VAR} placeholders", () => {
    const result = checkUnresolvedPlaceholders("/tmp/project", [
      makeResource("api", "container", { name: "api", image: "nginx:1.27", env: { DB: "db" } }),
    ]);
    expect(result.didPass).toBe(true);
  });

  it("fails when image or command contains unresolved ${VAR} or ${VAR:-default} placeholders", () => {
    const result = checkUnresolvedPlaceholders("/tmp/project", [
      makeResource("api", "container", {
        name: "api",
        image: "nginx:${TAG:-latest}",
        container: { command: ["sh", "-c", "echo ${MISSING_VAR}"] },
      }),
    ]);
    expect(result.didPass).toBe(false);
    expect(result.message).toContain("${TAG:-latest}");
    expect(result.message).toContain("${MISSING_VAR}");
  });

  it("ignores $$ escapes and env references, and accepts variables defined in .env", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, ".env"), "API_TOKEN=secret-token\n", "utf-8");

    const result = checkUnresolvedPlaceholders(dir, [
      makeResource("api", "container", {
        name: "api",
        image: "nginx:1.27",
        env: { DB: "${DB_HOST}", POSTGRES_PASSWORD: "${DB_PASSWORD}" },
        command: "echo $${HOME} --token ${API_TOKEN}",
        container: { command: ["sh", "-c", "echo $${PATH}"] },
      }),
    ]);
    expect(result.didPass).toBe(true);
  });

  it("flags only the actually missing variable when mixed with $${HOME}", () => {
    const result = checkUnresolvedPlaceholders("/tmp/project", [
      makeResource("api", "container", {
        name: "api",
        image: "nginx:1.27",
        command: "echo $${HOME} ${MISSING_VAR}",
      }),
    ]);
    expect(result.didPass).toBe(false);
    expect(result.message).toContain("${MISSING_VAR}");
    expect(result.message).not.toContain("${HOME}");
  });
});
