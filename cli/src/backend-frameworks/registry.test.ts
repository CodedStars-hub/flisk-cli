// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { getCustomAgentIndexTemplate } from "../agent-runtimes/custom-index-template.js";
import { resolveAgentRuntime } from "../agent-runtimes/registry.js";
import {
  getBackendIndexTemplate,
  getDrizzleBackendIndexTemplate,
} from "../backend-languages/bun.js";
import {
  BACKEND_BIOME_CONFIG,
  DRIZZLE_CONFIG_TEMPLATE,
  DRIZZLE_DB_TEMPLATE,
  DRIZZLE_SCHEMA_TEMPLATE,
  RESOURCE_BIOME_CONFIG,
} from "../commands/resource.js";
import { getBackendTestTemplate } from "../generator/resource-templates.js";
import { FliskError } from "../utils/errors.js";
import { elysiaBackendProvider } from "./elysia.js";
import { expressBackendProvider } from "./express.js";
import { fastifyBackendProvider } from "./fastify.js";
import { h3BackendProvider } from "./h3.js";
import { koaBackendProvider } from "./koa.js";
import { mcpBackendProvider } from "./mcp.js";
import { nestBackendProvider } from "./nestjs.js";
import {
  BACKEND_FRAMEWORKS,
  DEFAULT_BACKEND_FRAMEWORK,
  getBackendFramework,
  honoBackendProvider,
  listBackendFrameworks,
  resolveBackendFramework,
} from "./registry.js";

describe("backend framework registry constants", () => {
  it("defines hono as the default backend framework", () => {
    expect(DEFAULT_BACKEND_FRAMEWORK).toBe("hono");
  });

  it("describes the default Bun + Hono backend provider", () => {
    expect(honoBackendProvider.id).toBe("hono");
    expect(honoBackendProvider.label).toBe("Bun + Hono");
    expect(honoBackendProvider.dependencies).toEqual({ hono: "^4.0.0" });
    expect(honoBackendProvider.devDependencies).toEqual({});
    expect(honoBackendProvider.createIndex).toBe(getBackendIndexTemplate);
  });

  it("registers all supported backend framework providers", () => {
    expect(BACKEND_FRAMEWORKS).toEqual({
      hono: honoBackendProvider,
      express: expressBackendProvider,
      elysia: elysiaBackendProvider,
      fastify: fastifyBackendProvider,
      h3: h3BackendProvider,
      koa: koaBackendProvider,
      nestjs: nestBackendProvider,
    });
  });
});

describe("getBackendFramework", () => {
  it("defaults to hono when frameworkId is undefined", () => {
    expect(getBackendFramework()).toBe(honoBackendProvider);
  });

  it("resolves each registered framework by id", () => {
    expect(getBackendFramework("hono")).toBe(honoBackendProvider);
    expect(getBackendFramework("express")).toBe(expressBackendProvider);
    expect(getBackendFramework("elysia")).toBe(elysiaBackendProvider);
    expect(getBackendFramework("fastify")).toBe(fastifyBackendProvider);
    expect(getBackendFramework("h3")).toBe(h3BackendProvider);
    expect(getBackendFramework("koa")).toBe(koaBackendProvider);
    expect(getBackendFramework("nestjs")).toBe(nestBackendProvider);
  });

  it("normalizes case and surrounding whitespace", () => {
    expect(getBackendFramework("  Express  ")).toBe(expressBackendProvider);
    expect(getBackendFramework("NESTJS")).toBe(nestBackendProvider);
    expect(getBackendFramework(" ELYSIA ")).toBe(elysiaBackendProvider);
  });

  it("rejects unknown frameworks with helpful suggestions", () => {
    let error: unknown;
    try {
      getBackendFramework("django");
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(FliskError);
    const fliskError = error as FliskError;
    expect(fliskError.message).toBe(
      'Unknown backend framework "django". Supported frameworks: hono, express, elysia, fastify, h3, koa, nestjs, fastapi.',
    );
    expect(fliskError.suggestions).toEqual([
      "Use one of: hono, express, elysia, fastify, h3, koa, nestjs, fastapi",
      "Omit --framework to use hono",
    ]);
  });

  it("puts the closest framework first for a near miss", () => {
    try {
      getBackendFramework("expres");
      expect.unreachable();
    } catch (caught) {
      expect((caught as FliskError).suggestions).toEqual([
        'Did you mean "express"?',
        "Use one of: hono, express, elysia, fastify, h3, koa, nestjs, fastapi",
        "Omit --framework to use hono",
      ]);
    }
  });
});

describe("listBackendFrameworks", () => {
  it("lists all registered frameworks with bun compatibility by default", () => {
    const list = listBackendFrameworks();
    expect(list).toHaveLength(7);

    for (const entry of list) {
      expect(entry.languages).toContain("bun");
      expect(entry.compatible).toBe(true);
      expect(entry.command).toBe(`flisk resource <name> --type backend --framework ${entry.id}`);
    }
  });

  it("marks frameworks as incompatible when queried against a runtime-owning language like python", () => {
    const list = listBackendFrameworks("python");
    expect(list).toHaveLength(7);

    for (const entry of list) {
      expect(entry.compatible).toBe(false);
      expect(entry.command).toBe("flisk resource <name> --type backend --language python");
    }
  });

  it("includes language flag in command when explicit bun language is specified", () => {
    const list = listBackendFrameworks("bun");
    expect(list).toHaveLength(7);

    for (const entry of list) {
      expect(entry.compatible).toBe(true);
      expect(entry.command).toBe(
        `flisk resource <name> --type backend --framework ${entry.id} --language bun`,
      );
    }
  });
});

describe("resolveBackendFramework", () => {
  describe("resourceType === 'mcp'", () => {
    it("returns mcpBackendProvider when valid", () => {
      const provider = resolveBackendFramework("mcp");
      expect(provider).toBe(mcpBackendProvider);
    });

    it("rejects --framework when combined with mcp", () => {
      expect(() => resolveBackendFramework("mcp", "express")).toThrow(
        "--framework cannot be combined with --type mcp.",
      );
    });

    it("rejects custom language with createFiles when combined with mcp", () => {
      expect(() =>
        resolveBackendFramework("mcp", undefined, { id: "python", createFiles: () => {} }),
      ).toThrow("--language python cannot be combined with --type mcp.");
    });
  });

  describe("resourceType === 'agent'", () => {
    it("returns agent runtime when framework is omitted", () => {
      expect(resolveBackendFramework("agent")).toEqual(resolveAgentRuntime());
    });

    it("accepts framework === 'custom' for agent", () => {
      expect(resolveBackendFramework("agent", "custom")).toEqual(resolveAgentRuntime());
    });

    it("rejects non-custom framework when combined with agent", () => {
      expect(() => resolveBackendFramework("agent", "express")).toThrow(
        "--framework cannot be combined with --type agent.",
      );
    });

    it("rejects custom language with createFiles when combined with agent", () => {
      expect(() =>
        resolveBackendFramework("agent", undefined, { id: "go", createFiles: () => {} }),
      ).toThrow("--language go cannot be combined with --type agent.");
    });
  });

  describe("other resource types", () => {
    it("returns undefined for non-backend resource types even if framework is specified", () => {
      expect(resolveBackendFramework("frontend", "express")).toBeUndefined();
      expect(resolveBackendFramework("database", "fastify")).toBeUndefined();
    });

    it("returns undefined for backend when frameworkId is omitted", () => {
      expect(resolveBackendFramework("backend")).toBeUndefined();
      expect(resolveBackendFramework("backend", undefined)).toBeUndefined();
    });
  });

  describe("resourceType === 'backend' with frameworkId", () => {
    it("resolves the specified framework when language does not own runtime", () => {
      expect(resolveBackendFramework("backend", "express")).toBe(expressBackendProvider);
      expect(resolveBackendFramework("backend", "fastify", { id: "bun" })).toBe(
        fastifyBackendProvider,
      );
    });

    it("rejects combination with a language that owns its runtime", () => {
      let error: unknown;
      try {
        resolveBackendFramework("backend", "elysia", { id: "rust", createFiles: () => {} });
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(FliskError);
      const fliskError = error as FliskError;
      expect(fliskError.message).toBe("--framework cannot be combined with --language rust.");
      expect(fliskError.suggestions).toEqual([
        "The rust provider owns its runtime and framework",
        "Drop --framework, or use --language bun",
      ]);
    });

    it("throws when unknown framework is specified", () => {
      expect(() => resolveBackendFramework("backend", "sinatra")).toThrow(
        'Unknown backend framework "sinatra".',
      );
      // Flask is a hint for Python, not its scaffold: the Python provider builds FastAPI.
      expect(() => resolveBackendFramework("backend", "flask")).toThrow(
        'Unknown backend framework "flask".',
      );
    });

    it("accepts fastapi as the Python backend, with no framework provider of its own (#548)", () => {
      expect(() => getBackendFramework("fastapi")).toThrow(
        '"fastapi" is the python backend, not a framework provider.',
      );
      expect(resolveBackendFramework("backend", "fastapi")).toBeUndefined();
      expect(
        resolveBackendFramework("backend", "FastAPI", { id: "python", createFiles: () => {} }),
      ).toBeUndefined();
      expect(() =>
        resolveBackendFramework("backend", "fastapi", { id: "go", createFiles: () => {} }),
      ).toThrow("--framework fastapi runs on python, not go.");
    });
  });
});

describe("generated backend scaffold lint", () => {
  it("passes biome check with zero errors and warnings across all frameworks", () => {
    // Resolve via Node module resolution: bun workspaces may hoist @biomejs/biome to the repo root.
    const requireFromHere = createRequire(import.meta.url);
    const biomeBin = join(
      dirname(requireFromHere.resolve("@biomejs/biome/package.json")),
      "bin/biome",
    );
    // A dist/ file that would fail if it were linted: an unused let and a concatenation.
    // It is here to prove the backend biome config excludes dist/ (#153).
    const distViolation = `let unused = 1;
console.log('a' + 'b');
`;
    const scratch = mkdtempSync(join(tmpdir(), "flisk-backend-lint-"));
    try {
      const cases: Array<{
        id: string;
        index: string;
        test?: string;
        biomeConfig?: object;
        extraFiles?: Array<[string, string]>;
      }> = [
        ...Object.entries(BACKEND_FRAMEWORKS).map(([id, provider]) => ({
          id,
          index: provider.createIndex("sample-api"),
        })),
        {
          // mcp and agent resources get the shared resource biome config, not the backend one (#1005).
          id: "mcp",
          index: mcpBackendProvider.createIndex("sample-mcp"),
          test: mcpBackendProvider.createTest?.("sample-mcp"),
          biomeConfig: RESOURCE_BIOME_CONFIG,
        },
        {
          id: "agent-files",
          index: getCustomAgentIndexTemplate("sample-agent", "files"),
          biomeConfig: RESOURCE_BIOME_CONFIG,
        },
        {
          id: "agent-postgres",
          index: getCustomAgentIndexTemplate("sample-agent", "postgres"),
          biomeConfig: RESOURCE_BIOME_CONFIG,
        },
        {
          id: "hono-drizzle",
          index: getDrizzleBackendIndexTemplate("sample-api"),
          extraFiles: [
            ["src/db.ts", DRIZZLE_DB_TEMPLATE],
            ["src/schema.ts", DRIZZLE_SCHEMA_TEMPLATE],
            ["drizzle.config.ts", DRIZZLE_CONFIG_TEMPLATE],
          ] as Array<[string, string]>,
        },
      ];
      for (const { id, index, test, biomeConfig, extraFiles } of cases) {
        const appDir = join(scratch, id);
        mkdirSync(join(appDir, "src"), { recursive: true });
        mkdirSync(join(appDir, "tests"), { recursive: true });
        mkdirSync(join(appDir, "dist"), { recursive: true });
        writeFileSync(
          join(appDir, "biome.json"),
          `${JSON.stringify(biomeConfig ?? BACKEND_BIOME_CONFIG, null, 2)}\n`,
        );
        writeFileSync(join(appDir, "src/index.ts"), index);
        writeFileSync(
          join(appDir, "tests/sample-api.test.ts"),
          test ?? getBackendTestTemplate("sample-api"),
        );
        for (const [filename, content] of extraFiles ?? []) {
          const target = join(appDir, filename);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, content);
        }
        writeFileSync(join(appDir, "dist/index.js"), distViolation);
        // --error-on-warnings ensures the useConst warning fails CI too (#153).
        execFileSync(process.execPath, [biomeBin, "check", "--error-on-warnings", "."], {
          cwd: appDir,
          encoding: "utf-8",
          stdio: "pipe",
        });
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
