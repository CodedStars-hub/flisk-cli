import { Command } from "commander";
import type { DiscoveryContext } from "../types/index.js";
import { type MachineEnvelope } from "../utils/machine-output.js";
export interface StacksEnvelopeOptions {
    stack?: string;
    verbose?: boolean;
    services?: boolean;
}
/**
 * The `flisk stacks --json` envelope. The command and the MCP `stack_list` tool both call it, so the tool answers
 * in-process with exactly the bytes the CLI prints (#887).
 */
export declare function stacksEnvelope(projectRoot: string, options?: StacksEnvelopeOptions, context?: DiscoveryContext): MachineEnvelope<Record<string, unknown>>;
export declare const stacksCommand: Command;
