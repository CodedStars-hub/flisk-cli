import { Command, Option } from "commander";
import { type MachineEnvelope } from "../utils/machine-output.js";
export interface ListResourcesOptions {
    verbose?: boolean;
    stack?: string | boolean;
    type?: string;
    noStack?: boolean;
    ports?: boolean;
    json?: boolean;
    /** Set by `flisk agent list`: agent wording in the text view. The JSON envelope is unchanged. */
    agentList?: boolean;
}
/**
 * The `flisk resources --json` envelope. The command and the MCP `resource_list` tool both call it, so the tool
 * answers in-process with exactly the bytes the CLI prints (#887).
 */
export declare function resourcesEnvelope(projectRoot: string, options?: ListResourcesOptions): MachineEnvelope<Record<string, unknown>>;
export declare function runResourcesList(options: ListResourcesOptions): Promise<void>;
export declare function createNoStackOption(description: string): Option;
export declare const resourcesCommand: Command;
