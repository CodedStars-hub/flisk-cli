// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: tests assert literal ${VAR} placeholder strings
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectJsonFixture, runCommandInProcess } from "../../../test-support/index.js";
import { clearDiscoveryCache } from "../../../utils/discovery-context.js";
import { enforceServiceConfigGate } from "../../../utils/service-config-checks/gate.js";
import { checkUnresolvedPlaceholders } from "../../../utils/service-config-checks/placeholders.js";
import { configCommand } from "../../config.js";
import {
  interpolateComposeVars,
  loadImportEnv,
  parseDotEnv,
  resolveManifestPlaceholders,
  skippedSecretPlaceholderFindings,
  syncImportedEnvPlaceholders,
  unresolvedEnvPlaceholderFindings,
} from "../env-interpolation.js";

describe("import env interpolation (#589)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "flisk-import-env-"));
    dirs.push(dir);
    return dir;
  }

  it("parses .env files with comments, quotes, and export prefix", () => {
    expect(
      parseDotEnv(
        [
          "# comment",
          "TAG=1.27",
          'DB_HOST="db" # inline comment',
          "SINGLE='val with # hash'",
          "export PORT=8080",
        ].join("\n"),
      ),
    ).toEqual({
      TAG: "1.27",
      DB_HOST: "db",
      SINGLE: "val with # hash",
      PORT: "8080",
    });
  });

  it("loads .env only and ignores host process.env", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, ".env"), "TAG=1.27\nDB_HOST=db\n", "utf-8");
    const savedTag = process.env.TAG;
    const savedHostOnly = process.env.FLISK_IMPORT_TEST_SHELL_ONLY;
    process.env.TAG = "from-shell";
    process.env.FLISK_IMPORT_TEST_SHELL_ONLY = "leaked-shell-value";
    try {
      expect(loadImportEnv(dir)).toEqual({
        TAG: "1.27",
        DB_HOST: "db",
      });
    } finally {
      if (savedTag === undefined) delete process.env.TAG;
      else process.env.TAG = savedTag;
      if (savedHostOnly === undefined) delete process.env.FLISK_IMPORT_TEST_SHELL_ONLY;
      else process.env.FLISK_IMPORT_TEST_SHELL_ONLY = savedHostOnly;
    }
  });

  it("interpolates ${VAR}, ${VAR:-default}, preserves $$ escapes, and records missing variables", () => {
    const env = { TAG: "1.27", EMPTY: "", API_TOKEN: "secret-token-value" };
    expect(interpolateComposeVars("nginx:${TAG:-latest}", env)).toEqual({
      value: "nginx:1.27",
      unresolved: [],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("nginx:${MISSING_TAG:-latest}", env)).toEqual({
      value: "nginx:latest",
      unresolved: [],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("nginx:${EMPTY:-latest}", env)).toEqual({
      value: "nginx:latest",
      unresolved: [],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("${DB_HOST}", env)).toEqual({
      value: "${DB_HOST}",
      unresolved: ["DB_HOST"],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("echo $${HOME}", env)).toEqual({
      value: "echo $${HOME}",
      unresolved: [],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("$$literal-${DB_HOST}", env)).toEqual({
      value: "$$literal-${DB_HOST}",
      unresolved: ["DB_HOST"],
      skippedSecrets: [],
    });
    expect(interpolateComposeVars("node server.js --token ${API_TOKEN}", env)).toEqual({
      value: "node server.js --token ${API_TOKEN}",
      unresolved: [],
      skippedSecrets: ["API_TOKEN"],
    });
  });

  it("keeps .env secrets and host process.env values out of written service.json", () => {
    const dir = makeTempDir();
    const apiDir = join(dir, "services", "src", "api");
    mkdirSync(apiDir, { recursive: true });

    writeFileSync(
      join(dir, ".env"),
      [
        "TAG=1.27",
        "DB_HOST=db",
        "DB_PASSWORD=super-secret-db-pass",
        "API_TOKEN=super-secret-api-token",
        "PG_PASS=super-secret-pg-pass",
      ].join("\n"),
      "utf-8",
    );

    const apiManifest = join(apiDir, "service.json");
    writeFileSync(
      apiManifest,
      JSON.stringify(
        {
          appName: "api",
          appType: "bring-your-own",
          image: "nginx:${TAG:-latest}",
          env: {
            DB: "${DB_HOST}",
            POSTGRES_PASSWORD: "${PG_PASS}",
            HOST_PATH: "${SHELL_ONLY_PATH}",
          },
          container: {
            command: ["node", "server.js", "--token", "${API_TOKEN}", "--home", "$${HOME}"],
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const savedShellOnly = process.env.SHELL_ONLY_PATH;
    process.env.SHELL_ONLY_PATH = "/Users/dev/secret-shell-path";
    try {
      const result = syncImportedEnvPlaceholders(
        [{ name: "api", write: { path: apiManifest, action: "create" } }],
        dir,
      );

      const writtenRaw = readFileSync(apiManifest, "utf-8");
      expect(writtenRaw).not.toContain("super-secret-db-pass");
      expect(writtenRaw).not.toContain("super-secret-api-token");
      expect(writtenRaw).not.toContain("super-secret-pg-pass");
      expect(writtenRaw).not.toContain("/Users/dev/secret-shell-path");

      expect(JSON.parse(writtenRaw)).toEqual({
        appName: "api",
        appType: "bring-your-own",
        image: "nginx:1.27",
        env: {
          DB: "db",
          POSTGRES_PASSWORD: "${PG_PASS}",
          HOST_PATH: "${SHELL_ONLY_PATH}",
        },
        container: {
          command: ["node", "server.js", "--token", "${API_TOKEN}", "--home", "$${HOME}"],
        },
      });

      expect(result.repaired).toEqual([apiManifest]);
      expect(result.unresolved).toEqual([
        { service: "api", path: apiManifest, variables: ["SHELL_ONLY_PATH"] },
      ]);
      expect(result.skippedSecrets).toEqual([
        { service: "api", path: apiManifest, variables: ["PG_PASS", "API_TOKEN"] },
      ]);
      expect(skippedSecretPlaceholderFindings(result.skippedSecrets)).toEqual([
        {
          label:
            "api: secret placeholder(s) ${PG_PASS}, ${API_TOKEN} kept as .env reference(s) (not written to service.json)",
          anchor: "cov-env-interpolation",
        },
      ]);
    } finally {
      if (savedShellOnly === undefined) delete process.env.SHELL_ONLY_PATH;
      else process.env.SHELL_ONLY_PATH = savedShellOnly;
    }
  });

  it("resolves placeholders in written service.json from .env and reports unresolved ones", () => {
    const dir = makeTempDir();
    const apiDir = join(dir, "services", "src", "api");
    const workerDir = join(dir, "services", "src", "worker");
    mkdirSync(apiDir, { recursive: true });
    mkdirSync(workerDir, { recursive: true });

    writeFileSync(join(dir, ".env"), "TAG=1.27\nDB_HOST=db\n", "utf-8");

    const apiManifest = join(apiDir, "service.json");
    writeFileSync(
      apiManifest,
      JSON.stringify(
        {
          name: "api",
          image: "nginx:${TAG:-latest}",
          env: { DB: "${DB_HOST}", FALLBACK: "${OPT:-yes}" },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const workerManifest = join(workerDir, "service.json");
    writeFileSync(
      workerManifest,
      JSON.stringify(
        {
          name: "worker",
          image: "busybox:${MISSING_IMAGE_TAG}",
          env: { STATIC: "plain" },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const result = syncImportedEnvPlaceholders(
      [
        { name: "api", write: { path: apiManifest, action: "create" } },
        { name: "worker", write: { path: workerManifest, action: "create" } },
      ],
      dir,
    );

    expect(result.repaired).toEqual([apiManifest]);
    expect(JSON.parse(readFileSync(apiManifest, "utf-8"))).toEqual({
      name: "api",
      image: "nginx:1.27",
      env: { DB: "db", FALLBACK: "yes" },
    });

    expect(result.unresolved).toEqual([
      { service: "worker", path: workerManifest, variables: ["MISSING_IMAGE_TAG"] },
    ]);
    expect(unresolvedEnvPlaceholderFindings(result.unresolved)).toEqual([
      {
        label: "worker: unresolved placeholder(s) ${MISSING_IMAGE_TAG} (not set in .env)",
        anchor: "cov-env-interpolation",
      },
    ]);
  });

  it("leaves manifests without placeholders, $$ escapes only, and exists-kept files unchanged", () => {
    const dir = makeTempDir();
    const apiDir = join(dir, "services", "src", "api");
    mkdirSync(apiDir, { recursive: true });
    const manifestPath = join(apiDir, "service.json");
    const original = `${JSON.stringify({ name: "api", image: "nginx:1.27", command: "echo $${HOME}" }, null, 2)}\n`;
    writeFileSync(manifestPath, original, "utf-8");

    const result = syncImportedEnvPlaceholders(
      [{ name: "api", write: { path: manifestPath, action: "create" } }],
      dir,
    );

    expect(result.repaired).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.skippedSecrets).toEqual([]);
    expect(readFileSync(manifestPath, "utf-8")).toBe(original);
  });

  it("import-through-verify regression: preserves $${HOME} escape while flagging an actually missing variable", async () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".flisk"), { recursive: true });
    writeFileSync(
      join(dir, ".flisk", "project.json"),
      `${JSON.stringify(projectJsonFixture("esc-repro"), null, 2)}\n`,
      "utf-8",
    );
    writeFileSync(join(dir, ".env"), "TAG=1.27\nAPI_TOKEN=tok-secret\n", "utf-8");

    const safeDir = join(dir, "services", "src", "safe");
    const brokenDir = join(dir, "services", "src", "broken");
    mkdirSync(safeDir, { recursive: true });
    mkdirSync(brokenDir, { recursive: true });

    const safeManifest = join(safeDir, "service.json");
    writeFileSync(
      safeManifest,
      JSON.stringify(
        {
          $schema: "https://flisk.sh/schema.service.json",
          schemaVersion: 1,
          appName: "safe",
          appType: "bring-your-own",
          stack: "src",
          port: 3000,
          image: "nginx:${TAG:-latest}",
          container: {
            command: ["sh", "-c", "echo $${HOME} --token ${API_TOKEN}"],
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const brokenManifest = join(brokenDir, "service.json");
    writeFileSync(
      brokenManifest,
      JSON.stringify(
        {
          $schema: "https://flisk.sh/schema.service.json",
          schemaVersion: 1,
          appName: "broken",
          appType: "bring-your-own",
          stack: "src",
          port: 3001,
          image: "nginx:1.27",
          container: {
            command: ["sh", "-c", "echo $${HOME} ${ACTUALLY_MISSING}"],
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const envSync = syncImportedEnvPlaceholders(
      [
        { name: "safe", write: { path: safeManifest, action: "create" } },
        { name: "broken", write: { path: brokenManifest, action: "create" } },
      ],
      dir,
    );

    expect(JSON.parse(readFileSync(safeManifest, "utf-8")).container.command).toEqual([
      "sh",
      "-c",
      "echo $${HOME} --token ${API_TOKEN}",
    ]);
    expect(readFileSync(safeManifest, "utf-8")).not.toContain("tok-secret");
    expect(envSync.unresolved).toEqual([
      { service: "broken", path: brokenManifest, variables: ["ACTUALLY_MISSING"] },
    ]);

    const placeholderCheck = checkUnresolvedPlaceholders(dir);
    expect(placeholderCheck.didPass).toBe(false);
    expect(placeholderCheck.message).toContain("${ACTUALLY_MISSING}");
    expect(placeholderCheck.message).not.toContain("${HOME}");
    expect(placeholderCheck.message).not.toContain("${API_TOKEN}");

    const gateErrors: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      enforceServiceConfigGate(dir, { onInvalid: (msg) => gateErrors.push(msg) }, ((
        code: number,
      ) => {
        throw new Error(`exit ${code}`);
      }) as never),
    ).toThrow("exit 1");
    expect(gateErrors.join("\n")).toContain("${ACTUALLY_MISSING}");
    expect(gateErrors.join("\n")).not.toContain("${HOME}");

    // Removing the missing var leaves only $${HOME} and the .env-backed secret: verify + gate pass.
    rmSync(brokenDir, { recursive: true, force: true });
    clearDiscoveryCache();
    for (const sub of configCommand.commands) {
      for (const option of sub.options) sub.setOptionValue(option.attributeName(), undefined);
    }
    await runCommandInProcess(configCommand, ["regenerate"], dir);
    const verifyRes = await runCommandInProcess(configCommand, ["verify", "--json"], dir);
    expect(verifyRes.status).toBeUndefined();
    const envelope = JSON.parse(verifyRes.stdout) as { data: { valid: boolean; errors: string[] } };
    expect(envelope.data.valid).toBe(true);
    expect(envelope.data.errors).toEqual([]);
  });

  it("handles resolveManifestPlaceholders on non-objects safely", () => {
    expect(resolveManifestPlaceholders(null, {})).toEqual({
      resolved: null,
      unresolved: [],
      skippedSecrets: [],
      changed: false,
    });
  });
});
