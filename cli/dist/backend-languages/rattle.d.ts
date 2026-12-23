import type { BackendLanguageProvider } from "./types.js";
/**
 * Rattle (https://github.com/anthropics/rattle) is compiled into the image, like Rust, and has no reload process.
 * `rattle-build` is the wrapper in the toolchain that `.github/workflows/rattle-toolchain.yml` bootstraps and publishes:
 * it builds `src/main.rt` against the bundled standard library without proofs. Tilt rebuilds the image when a watched
 * file changes (the engine returns no live-update rules).
 */
export declare const RATTLE_DEV_COMMAND = "rattle-build src/main.rt app";
export declare const rattleBackendProvider: BackendLanguageProvider;
