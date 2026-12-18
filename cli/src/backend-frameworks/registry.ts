// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { resolveAgentRuntime } from "../agent-runtimes/registry.js";
import { getBackendIndexTemplate } from "../backend-languages/bun.js";
import { BACKEND_LANGUAGES, getBackendLanguage } from "../backend-languages/registry.js";
import { getBackendTestTemplate } from "../generator/resource-templates.js";
import { FliskError } from "../utils/errors.js";
import { suggestClosest } from "../utils/suggestions.js";
import { elysiaBackendProvider } from "./elysia.js";
import { expressBackendProvider } from "./express.js";
import { fastifyBackendProvider } from "./fastify.js";
import { h3BackendProvider } from "./h3.js";
import { koaBackendProvider } from "./koa.js";
import { mcpBackendProvider } from "./mcp.js";
import { nestBackendProvider } from "./nestjs.js";
import type { BackendFrameworkProvider } from "./types.js";

/** Hono is the historical default; omitting --framework keeps the exact historical output. */
export const DEFAULT_BACKEND_FRAMEWORK = "hono";

export const honoBackendProvider: BackendFrameworkProvider = {
  id: "hono",
  label: "Bun + Hono",
  dependencies: { hono: "^4.0.0" },
  devDependencies: {},
  createIndex: getBackendIndexTemplate,
  createTest: getBackendTestTemplate,
};

export const BACKEND_FRAMEWORKS: Record<string, BackendFrameworkProvider> = {
  hono: honoBackendProvider,
  express: expressBackendProvider,
  elysia: elysiaBackendProvider,
  fastify: fastifyBackendProvider,
  h3: h3BackendProvider,
  koa: koaBackendProvider,
  nestjs: nestBackendProvider,
};

/**
 * Framework names that are a language backend under its framework name, mapped to that language.
 * The Python provider scaffolds FastAPI (its label, dependencies and `src/main.py`), so `fastapi`
 * is an alias for `--language python` in `flisk create --backend` and `flisk resource --framework`
 * (#548). Only names the scaffold actually is belong here: `flask`, `gin` and `actix` are hints in
 * a language's `serverFrameworks`, and aliasing them would silently scaffold a different framework.
 */
export const BACKEND_FRAMEWORK_LANGUAGE_ALIASES: Record<string, string> = {
  fastapi: "python",
};

/** The language a framework alias names, or undefined when the id is not an alias. */
export function backendFrameworkAliasLanguage(frameworkId?: string): string | undefined {
  if (frameworkId === undefined) return undefined;
  const id = frameworkId.trim().toLowerCase();
  return Object.hasOwn(BACKEND_FRAMEWORK_LANGUAGE_ALIASES, id)
    ? BACKEND_FRAMEWORK_LANGUAGE_ALIASES[id]
    : undefined;
}

export interface BackendFrameworkInventoryEntry {
  id: string;
  label: string;
  /**
   * The backend language ids this framework can be combined with, derived from the language registry.
   * The language id is also the runtime the service is scaffolded on (`bun` for every JS framework).
   */
  languages: string[];
  /** False when the framework cannot be combined with the requested `--language`. */
  compatible: boolean;
  /** The copy-pasteable `flisk resource` invocation. */
  command: string;
}

/**
 * The languages a framework can be combined with, decided by the same validation the resource command
 * uses: a language that owns its runtime (python, go, rust, node) cannot be combined with a framework.
 */
function compatibleLanguages(frameworkId: string): string[] {
  return Object.keys(BACKEND_LANGUAGES).filter((languageId) => {
    try {
      resolveBackendFramework("backend", frameworkId, BACKEND_LANGUAGES[languageId]);
      return true;
    } catch (error) {
      // Only the "a language that owns its runtime cannot be combined with a framework" rule is
      // expected here. Any other error is a bug and must surface instead of silently shrinking
      // the language column.
      if (error instanceof FliskError) return false;
      throw error;
    }
  });
}

/**
 * Lists the registered backend frameworks with the language (and runtime) they are scaffolded with, so
 * `flisk resource --type backend --frameworks` is the whole backend discovery surface.
 *
 * `languageId` is the language the listing is judged against; the default Bun language is used when it
 * is omitted. A language that was asked for is named in the printed command, so copying a row never
 * scaffolds a different language than the one the listing was about.
 */
export function listBackendFrameworks(languageId?: string): BackendFrameworkInventoryEntry[] {
  const requested = getBackendLanguage(languageId);
  const namesLanguage = languageId !== undefined;
  return Object.entries(BACKEND_FRAMEWORKS).map(([id, provider]) => {
    const languages = compatibleLanguages(id);
    const compatible = languages.includes(requested.id);
    const languageFlag = namesLanguage ? ` --language ${requested.id}` : "";
    // A language that owns its runtime cannot be combined with a framework, so the row carries the
    // command that creates the resource in that language, without a framework.
    const command = compatible
      ? `flisk resource <name> --type backend --framework ${id}${languageFlag}`
      : `flisk resource <name> --type backend${languageFlag}`;
    return {
      id,
      label: provider.label,
      languages,
      compatible,
      command,
    };
  });
}

/**
 * The alias rows of the backend inventory: a framework name the flag accepts because it is a
 * language backend, listed beside the registered providers so `--frameworks` is the whole
 * discovery surface (#548). Kept out of `listBackendFrameworks`, which the generator catalogues
 * read as framework providers; an alias has no provider of its own.
 *
 * With no language named the row is compatible as printed, because the alias command scaffolds
 * its own language. A named language is compatible only when it is that language.
 */
export function listBackendFrameworkAliases(languageId?: string): BackendFrameworkInventoryEntry[] {
  const requested = languageId === undefined ? undefined : getBackendLanguage(languageId);
  return Object.entries(BACKEND_FRAMEWORK_LANGUAGE_ALIASES).map(([id, language]) => {
    const compatible = requested === undefined || requested.id === language;
    const languageFlag = requested ? ` --language ${requested.id}` : "";
    const command = compatible
      ? `flisk resource <name> --type backend --framework ${id}${languageFlag}`
      : `flisk resource <name> --type backend${languageFlag}`;
    return {
      id,
      label: BACKEND_LANGUAGES[language]?.label ?? language,
      languages: [language],
      compatible,
      command,
    };
  });
}

export function getBackendFramework(frameworkId?: string): BackendFrameworkProvider {
  const id = (frameworkId ?? DEFAULT_BACKEND_FRAMEWORK).trim().toLowerCase();
  const provider = Object.hasOwn(BACKEND_FRAMEWORKS, id) ? BACKEND_FRAMEWORKS[id] : undefined;

  if (!provider) {
    // An alias has no provider to return; `resolveBackendFramework` is where it is accepted.
    const aliasLanguage = backendFrameworkAliasLanguage(id);
    if (aliasLanguage) {
      throw new FliskError(`"${id}" is the ${aliasLanguage} backend, not a framework provider.`, [
        `Use --language ${aliasLanguage}, or --framework ${id} on a backend resource`,
      ]);
    }
    // The supported list is what `--framework` accepts, aliases included (#548).
    const supportedIds = [
      ...Object.keys(BACKEND_FRAMEWORKS),
      ...Object.keys(BACKEND_FRAMEWORK_LANGUAGE_ALIASES),
    ].join(", ");
    const closest = suggestClosest(id, [
      ...Object.keys(BACKEND_FRAMEWORKS),
      ...Object.keys(BACKEND_FRAMEWORK_LANGUAGE_ALIASES),
    ]);
    throw new FliskError(
      `Unknown backend framework "${frameworkId}". Supported frameworks: ${supportedIds}.`,
      [
        ...(closest ? [`Did you mean "${closest}"?`] : []),
        `Use one of: ${supportedIds}`,
        `Omit --framework to use ${DEFAULT_BACKEND_FRAMEWORK}`,
      ],
    );
  }

  return provider;
}

/**
 * Returns the provider for an explicit `--framework` on a backend, or undefined when none was given
 * (the historical Hono scaffold). Python owns its runtime, so a framework cannot be combined with it.
 */
export function resolveBackendFramework(
  resourceType: string,
  frameworkId?: string,
  language?: { id: string; createFiles?: unknown },
): BackendFrameworkProvider | undefined {
  // `mcp` is a resource type with one fixed scaffold, so a framework choice does not apply to it.
  if (resourceType === "mcp") {
    if (frameworkId !== undefined) {
      throw new FliskError("--framework cannot be combined with --type mcp.", [
        "An mcp resource always scaffolds a Model Context Protocol server",
        "Drop --framework, or use --type backend --framework <id>",
      ]);
    }
    if (language?.createFiles) {
      throw new FliskError(`--language ${language.id} cannot be combined with --type mcp.`, [
        "An mcp resource is a Bun service; drop --language",
      ]);
    }
    return mcpBackendProvider;
  }

  // `agent` is scaffolded by an agent runtime (src/agent-runtimes/), not a framework. Only the default runtime is reachable here:
  // `flisk resource` validates --runtime before it scaffolds, so the package.json and tsconfig always match the chosen runtime.
  if (resourceType === "agent") {
    if (frameworkId !== undefined && frameworkId !== "custom") {
      throw new FliskError("--framework cannot be combined with --type agent.", [
        "An agent resource is scaffolded by an agent runtime; use --runtime <id> instead",
      ]);
    }
    if (language?.createFiles) {
      throw new FliskError(`--language ${language.id} cannot be combined with --type agent.`, [
        "An agent resource is a Bun service; drop --language",
      ]);
    }
    return resolveAgentRuntime();
  }

  if (resourceType !== "backend" || frameworkId === undefined) return undefined;

  // An alias names its language backend, so there is no framework provider to return: the caller
  // scaffolds that language, exactly as `--language <id>` does (#548).
  const aliasLanguage = backendFrameworkAliasLanguage(frameworkId);
  if (aliasLanguage) {
    if (language && language.id !== aliasLanguage) {
      throw new FliskError(
        `--framework ${frameworkId.trim().toLowerCase()} runs on ${aliasLanguage}, not ${language.id}.`,
        [`Use --language ${aliasLanguage}, or leave --language out.`],
      );
    }
    return undefined;
  }

  if (language?.createFiles) {
    throw new FliskError(`--framework cannot be combined with --language ${language.id}.`, [
      `The ${language.id} provider owns its runtime and framework`,
      "Drop --framework, or use --language bun",
    ]);
  }

  return getBackendFramework(frameworkId);
}
