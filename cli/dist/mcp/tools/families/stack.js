// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { stacksEnvelope } from "../../../commands/stacks.js";
import { argSpec, flag, option, positional } from "../../spec-args.js";
import { inProcessResult, toolProjectRoot } from "../in-process.js";
import { viaCli } from "../run.js";
/**
 * The stack family: stack topology (`stack_list`), the ingress URLs across stacks (`network_list`) and assigning
 * resources between stacks (`stack_assign`). Each tool's arguments are declared once in an argSpec table bound to the
 * command's generated spec.
 */
/** The `stack_list` tool's arguments, bound to the `flisk stacks` spec. */
export const stackListArgs = argSpec(["stacks"], [
    "--json",
    option("--services", { description: "Include the service names in each stack" }),
    option("--verbose", { description: "Include each stack's description" }),
]);
/** `flisk stacks [--services] [--verbose] --json`. */
export function buildStackListArgs(args) {
    return stackListArgs.build(args);
}
/**
 * `stack_list` without a child process: the command's own report runs in the server, so a warm call costs the
 * project's discovery cache and nothing else (#887).
 */
export const stackListRun = () => async (args) => {
    // A bad argument throws (an invalid-params error), as it does for every tool; a bad project or a missing one is
    // the command's error envelope.
    const services = flag(args.services, "services");
    const verbose = flag(args.verbose, "verbose");
    return inProcessResult(() => stacksEnvelope(toolProjectRoot(args.projectPath), { services, verbose }));
};
/** The `network_list` tool's arguments, bound to the `flisk networks` spec. */
export const networkListArgs = argSpec(["networks"], ["--json", option("--stack", { as: "name", description: "Only this stack" })]);
/** `flisk networks [--stack=<stack>] --json`. */
export function buildNetworkListArgs(args) {
    return networkListArgs.build(args);
}
/** The `stack_assign` tool's arguments, bound to the `flisk stack` spec. */
export const stackAssignArgs = argSpec(["stack"], [
    positional("stack-name", {
        arg: "stack",
        required: true,
        suggestions: ["Pass the kebab-case stack to assign them to"],
        description: "Stack name (kebab-case)",
    }),
    option("--move", {
        description: "Move resources that are already in another stack instead of refusing them",
    }),
    option("--resources", {
        required: true,
        requiredMessage: "resources must name at least one resource",
        minItems: 1,
        suggestions: ["resource_list shows each resource's stack; pass the names without one"],
        description: "Names of the resources to assign",
    }),
    "--json",
]);
/** `flisk stack <stack> --resources=<name>... --json`: one `--resources=` per name so a value is never a flag. */
export function buildStackAssignArgs(args) {
    return stackAssignArgs.build(args);
}
const CLI_MOVE_SUGGESTION = /^Pass --move\b/i;
function rewriteStackAssignSuggestions(result) {
    if (!result.isError)
        return result;
    const envelope = result.data;
    if (!envelope || !Array.isArray(envelope.errors))
        return result;
    let changed = false;
    const errors = envelope.errors.map((err) => {
        if (!Array.isArray(err.suggestions))
            return err;
        const suggestions = err.suggestions.map((suggestion) => {
            if (!CLI_MOVE_SUGGESTION.test(suggestion))
                return suggestion;
            changed = true;
            return "Pass move: true to move it out of its current stack.";
        });
        return { ...err, suggestions };
    });
    if (!changed)
        return result;
    return { ...result, data: { ...envelope, errors }, text: undefined };
}
/** The `stack_assign` row's handler: rewrites CLI-only `--move` / `--remove` hints to `move: true`. */
export const stackAssignRun = (deps) => async (args) => {
    const result = await viaCli(buildStackAssignArgs)(deps)(args);
    return rewriteStackAssignSuggestions(result);
};
