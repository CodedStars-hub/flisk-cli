// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BACKEND_FRAMEWORKS } from "../../backend-frameworks/registry.js";
import { FRONTEND_FRAMEWORKS, listFrontendFrameworks } from "../../frontend-frameworks/registry.js";
import { runFlisk } from "../../test-support/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * The inventory is a CLI contract, so the test runs the real binary through the shared `runFlisk`
 * helper (no color, a real exit status). A spawned process also keeps commander's option state per
 * run: an in-process parse keeps the previous run's `--type` source.
 */
function flisk(args: readonly string[]) {
  return runFlisk(args, { cwd: repoRoot, env: { FLISK_EXTENSION_SOURCE: repoRoot } });
}

/** The listing is tab separated, one framework per row. */
function rows(output: string): string[][] {
  return output
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split("\t"));
}

describe("flisk resource --frameworks", () => {
  it("lists backend by default and names the type on stderr", () => {
    const result = flisk(["resource", "--frameworks"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("Listing backend frameworks");
    expect(rows(result.stdout).map((row) => row[0])).toEqual([
      ...Object.keys(BACKEND_FRAMEWORKS),
      "fastapi",
    ]);
  });

  it("still lists frontend frameworks when requested explicitly", () => {
    const result = flisk(["resource", "--type", "frontend", "--frameworks"]);
    expect(result.status, result.stderr).toBe(0);
    expect(rows(result.stdout).map((row) => row[0])).toEqual(Object.keys(FRONTEND_FRAMEWORKS));
  });

  it("lists every registered backend framework with its language and command", () => {
    const result = flisk(["resource", "--type", "backend", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    const listed = rows(result.stdout);
    expect(listed.map((row) => row[0])).toEqual([...Object.keys(BACKEND_FRAMEWORKS), "fastapi"]);
    for (const row of listed.slice(0, -1)) {
      const provider = BACKEND_FRAMEWORKS[row[0]];
      expect(row).toHaveLength(5);
      // The display name, the language (and runtime) it is scaffolded with, and its compatibility.
      expect(row[1]).toBe(provider.label);
      expect(row[2]).toBe("bun");
      expect(row[3]).toBe("compatible with bun");
      expect(row[4]).toBe(`flisk resource <name> --type backend --framework ${row[0]}`);
    }
    // FastAPI is the Python backend under its framework name (#548), so the row names python
    // and its command is the alias form the resource command accepts.
    expect(listed.at(-1)).toEqual([
      "fastapi",
      "Python 3.12 + FastAPI",
      "python",
      "compatible with python",
      "flisk resource <name> --type backend --framework fastapi",
    ]);
  });

  it("lists only the frameworks the named language can scaffold", () => {
    const result = flisk(["resource", "--type", "backend", "--language", "python", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    // Python owns its runtime, so no Bun framework can be combined with it: the rest would carry a
    // command that builds a Bun service instead (#269, #274). FastAPI is the Python scaffold
    // itself, so it is the one row Python can scaffold (#548).
    expect(rows(result.stdout)).toEqual([
      [
        "fastapi",
        "Python 3.12 + FastAPI",
        "python",
        "compatible with python",
        "flisk resource <name> --type backend --framework fastapi --language python",
      ],
    ]);
  });

  it("keeps a language that can be combined with a framework compatible", () => {
    const result = flisk(["resource", "--type", "backend", "--language", "bun", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    for (const row of rows(result.stdout)) {
      expect(row[3]).toBe("compatible with bun");
      // The requested language is named, so a copied row scaffolds the language that was asked about.
      expect(row[4]).toBe(
        `flisk resource <name> --type backend --framework ${row[0]} --language bun`,
      );
    }
  });

  it("fails for resource types without frameworks using the typed name and suggesting omitting --type for backend (#271)", () => {
    for (const typedType of ["worker", "mcp", "agent", "inference", "byo", "sdk"] as const) {
      const result = flisk(["resource", "--type", typedType, "--frameworks"]);

      expect(result.status, typedType).not.toBe(0);
      const output = `${result.stdout}${result.stderr}`;
      expect(output, typedType).toContain(`No frameworks are registered for --type ${typedType}.`);
      expect(output, typedType).toContain("Omit --type to list the backend frameworks");
      expect(output, typedType).not.toContain("Omit --type to list the frontend frameworks");

      const jsonResult = flisk(["resource", "--type", typedType, "--frameworks", "--json"]);
      expect(jsonResult.status, `${typedType} --json`).not.toBe(0);
      const envelope = JSON.parse(jsonResult.stdout) as {
        errors: Array<{ code: string; message: string; suggestions: string[] }>;
      };
      expect(envelope.errors[0]?.message, `${typedType} --json`).toBe(
        `No frameworks are registered for --type ${typedType}.`,
      );
      expect(envelope.errors[0]?.suggestions, `${typedType} --json`).toContain(
        "Omit --type to list the backend frameworks",
      );
    }
  });

  it("fails for an unknown type or language", () => {
    const unknownType = flisk(["resource", "--type", "not-a-type", "--frameworks"]);
    expect(unknownType.status).not.toBe(0);
    expect(`${unknownType.stdout}${unknownType.stderr}`).toMatch(/Unknown resource type/);

    const unknownLanguage = flisk([
      "resource",
      "--type",
      "backend",
      "--language",
      "cobol",
      "--frameworks",
    ]);
    expect(unknownLanguage.status).not.toBe(0);
    expect(`${unknownLanguage.stdout}${unknownLanguage.stderr}`).toMatch(
      /Unknown backend language "cobol"/,
    );
  });

  it("rejects a language on a type that does not own one", () => {
    const result = flisk([
      "resource",
      "--type",
      "frontend",
      "--language",
      "python",
      "--frameworks",
    ]);

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(
      /--language can only be used with --type backend/,
    );
  });

  it("documents the backend listing in the help text", () => {
    const result = flisk(["resource", "--help"]);

    expect(result.status, result.stderr).toBe(0);
    const help = result.stdout.replace(/\s+/g, " ");
    expect(help).toContain(
      "List registered frameworks for the resource type and exit (--type frontend, --type backend, --type database, --type queue, --type storage, --type mail, --type payment)",
    );
  });

  it("matches --framework option help lists to --frameworks inventory for database and storage (#271)", () => {
    const helpResult = flisk(["resource", "--help"]);
    expect(helpResult.status, helpResult.stderr).toBe(0);
    const normalizedHelp = helpResult.stdout.replace(/\s+/g, " ");
    const frameworkHelpMatch = normalizedHelp.match(/--framework <id> (.*?) --frameworks List\b/);
    expect(frameworkHelpMatch).not.toBeNull();
    const frameworkHelp = frameworkHelpMatch?.[1] ?? "";

    const extractIds = (section: string): string[] => {
      const cleaned = section.replace(/\([^)]*\)/g, "");
      return cleaned
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    };

    const databaseSection = frameworkHelp.match(/\bdatabase\s+([^;]+)/i)?.[1] ?? "";
    const queueSection = frameworkHelp.match(/\bqueue\s+([^;]+)/i)?.[1] ?? "";
    const storageSection = frameworkHelp.match(/\bstorage\s+([^;]+)/i)?.[1] ?? "";
    const mailSection = frameworkHelp.match(/\bmail\s+([^;]+)/i)?.[1] ?? "";
    const paymentSection = frameworkHelp.match(/\bpayment\s+([^;]+)/i)?.[1] ?? "";

    const idsFor = (type: string): string[] =>
      JSON.parse(
        flisk(["resource", "--type", type, "--frameworks", "--json"]).stdout,
      ).data.frameworks.map((f: { id: string }) => f.id);

    expect(extractIds(databaseSection)).toEqual(idsFor("database"));
    expect(extractIds(queueSection)).toEqual(idsFor("queue"));
    expect(extractIds(storageSection)).toEqual(idsFor("storage"));
    expect(extractIds(mailSection)).toEqual(idsFor("mail"));
    expect(extractIds(paymentSection)).toEqual(idsFor("payment"));
  });

  it("lists the database frameworks: the shared Postgres first, then Redis, Qdrant and MLflow", () => {
    const result = flisk(["resource", "--type", "database", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    const listed = rows(result.stdout);
    expect(listed.map((row) => row[0])).toEqual([
      "postgres",
      "redis",
      "qdrant",
      "mlflow",
      "mysql",
      "mongodb",
      "clickhouse",
    ]);
    // id, label, image, default, command: the Postgres has no image of its own and is the default.
    expect(listed[0]).toEqual([
      "postgres",
      "Shared Flisk Postgres, one database per stack",
      "-",
      "default",
      "flisk resource <name> --type database --framework postgres",
    ]);
    for (const row of listed.slice(1)) {
      expect(row).toHaveLength(5);
      expect(row[3]).toBe("-");
      expect(row[4]).toBe(`flisk resource <name> --type database --framework ${row[0]}`);
    }
  });

  it("lists the queue frameworks with NATS as the default", () => {
    const result = flisk(["resource", "--type", "queue", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    const listed = rows(result.stdout);
    expect(listed.map((row) => [row[0], row[3]])).toEqual([
      ["nats", "default"],
      ["rabbitmq", "-"],
    ]);
  });

  it("lists the storage frameworks with MinIO as the default", () => {
    const result = flisk(["resource", "--type", "storage", "--frameworks"]);

    expect(result.status, result.stderr).toBe(0);
    expect(rows(result.stdout)).toEqual([
      [
        "minio",
        "MinIO S3-compatible object storage",
        "pgsty/minio:RELEASE.2026-08-04T00-00-00Z",
        "default",
        "flisk resource <name> --type storage --framework minio",
      ],
    ]);
  });

  it("reports the frameworks of every infrastructure type in --json", () => {
    for (const [type, ids] of [
      ["database", ["postgres", "redis", "qdrant", "mlflow", "mysql", "mongodb", "clickhouse"]],
      ["queue", ["nats", "rabbitmq"]],
      ["storage", ["minio"]],
      ["mail", ["mailpit"]],
      ["payment", ["stripe-mock"]],
    ] as const) {
      const result = flisk(["resource", "--type", type, "--frameworks", "--json"]);

      expect(result.status, result.stderr).toBe(0);
      const envelope = JSON.parse(result.stdout);
      expect(envelope.data.type).toBe(type);
      expect(envelope.data.frameworks.map((f: { id: string }) => f.id)).toEqual(ids);
    }
  });
});
