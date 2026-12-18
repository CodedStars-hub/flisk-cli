import type { BackendFrameworkProvider } from "./types.js";
/** Hono is the historical default; omitting --framework keeps the exact historical output. */
export declare const DEFAULT_BACKEND_FRAMEWORK = "hono";
export declare const honoBackendProvider: BackendFrameworkProvider;
export declare const BACKEND_FRAMEWORKS: Record<string, BackendFrameworkProvider>;
/**
 * Framework names that are a language backend under its framework name, mapped to that language.
 * The Python provider scaffolds FastAPI (its label, dependencies and `src/main.py`), so `fastapi`
 * is an alias for `--language python` in `flisk create --backend` and `flisk resource --framework`
 * (#548). Only names the scaffold actually is belong here: `flask`, `gin` and `actix` are hints in
 * a language's `serverFrameworks`, and aliasing them would silently scaffold a different framework.
 */
export declare const BACKEND_FRAMEWORK_LANGUAGE_ALIASES: Record<string, string>;
/** The language a framework alias names, or undefined when the id is not an alias. */
export declare function backendFrameworkAliasLanguage(frameworkId?: string): string | undefined;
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
 * Lists the registered backend frameworks with the language (and runtime) they are scaffolded with, so
 * `flisk resource --type backend --frameworks` is the whole backend discovery surface.
 *
 * `languageId` is the language the listing is judged against; the default Bun language is used when it
 * is omitted. A language that was asked for is named in the printed command, so copying a row never
 * scaffolds a different language than the one the listing was about.
 */
export declare function listBackendFrameworks(languageId?: string): BackendFrameworkInventoryEntry[];
/**
 * The alias rows of the backend inventory: a framework name the flag accepts because it is a
 * language backend, listed beside the registered providers so `--frameworks` is the whole
 * discovery surface (#548). Kept out of `listBackendFrameworks`, which the generator catalogues
 * read as framework providers; an alias has no provider of its own.
 *
 * With no language named the row is compatible as printed, because the alias command scaffolds
 * its own language. A named language is compatible only when it is that language.
 */
export declare function listBackendFrameworkAliases(languageId?: string): BackendFrameworkInventoryEntry[];
export declare function getBackendFramework(frameworkId?: string): BackendFrameworkProvider;
/**
 * Returns the provider for an explicit `--framework` on a backend, or undefined when none was given
 * (the historical Hono scaffold). Python owns its runtime, so a framework cannot be combined with it.
 */
export declare function resolveBackendFramework(resourceType: string, frameworkId?: string, language?: {
    id: string;
    createFiles?: unknown;
}): BackendFrameworkProvider | undefined;
