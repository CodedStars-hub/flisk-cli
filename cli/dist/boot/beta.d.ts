/**
 * Beta commands: each one exists only while its environment variable is "1".
 *
 * They stay out of `commands/registry.ts` on purpose. Help, shell completions and the generated command table all come
 * from that list, so without the variable the CLI answers "unknown command" and mentions the beta nowhere. To release
 * one, move it into the registry and delete its entry here.
 */
import type { CommandSpec } from "../commands/command-specs.js";
/** The specs of the beta commands this environment turned on. */
export declare function enabledBetaSpecs(env?: NodeJS.ProcessEnv): CommandSpec[];
