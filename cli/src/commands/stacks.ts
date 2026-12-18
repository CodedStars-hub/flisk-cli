// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import chalk from "chalk";
import { Command } from "commander";
import type { DiscoveryContext } from "../types/index.js";
import { routeUsageErrorsToJson } from "../utils/command-helpers.js";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { errorFactories, FliskError, runCommand } from "../utils/errors.js";
import { formatCount, showDetail, showEmptyState, showStep } from "../utils/formatting.js";
import {
  createMachineEnvelope,
  type MachineEnvelope,
  writeMachineError,
} from "../utils/machine-output.js";
import { findProjectRoot } from "../utils/paths.js";
import { readProjectJson } from "../utils/project-reader.js";
import { addProjectOption } from "../utils/project-resolution.js";
import {
  discoverResourcesWithProblems,
  discoverStackNames,
  discoverStacks,
  skippedServiceFiles,
  stackExists,
} from "../utils/services.js";

export interface StacksEnvelopeOptions {
  stack?: string;
  verbose?: boolean;
  services?: boolean;
}

/**
 * The `flisk stacks --json` envelope. The command and the MCP `stack_list` tool both call it, so the tool answers
 * in-process with exactly the bytes the CLI prints (#887).
 */
export function stacksEnvelope(
  projectRoot: string,
  options: StacksEnvelopeOptions = {},
  context?: DiscoveryContext,
): MachineEnvelope<Record<string, unknown>> {
  readProjectJson(projectRoot, { rejectInvalid: true });
  // The command passes the discovery it already made; the MCP tool has none.
  const { resources, problems } = context ?? discoverResourcesWithProblems(projectRoot);
  const stackName = options.stack;
  if (stackName !== undefined && (stackName === "" || !stackExists(stackName, resources))) {
    throw errorFactories.stackNotFound(stackName, discoverStackNames(projectRoot, resources));
  }
  const discovered = context?.stacks ?? discoverStacks(resources);
  const visibleStacks =
    stackName !== undefined ? discovered.filter((stack) => stack.name === stackName) : discovered;
  return createMachineEnvelope({
    stacks: visibleStacks.map((stack) => ({
      name: stack.name,
      resourceCount: stack.resourceCount,
      ...(options.verbose === true ? { description: stack.description } : {}),
      ...(options.services === true
        ? { services: stack.resources.map((service) => service.name) }
        : {}),
    })),
    ...skippedServiceFiles(problems, projectRoot),
  });
}

export const stacksCommand = addProjectOption(
  routeUsageErrorsToJson(new Command("stacks")),
  "stacks",
)
  .description("List all stacks and their resources")
  .alias("ls") // Keep 'flisk ls' as shorthand
  .argument("[stack]", "Only show this stack (default: all stacks)")
  .option("-v, --verbose", "Show detailed information about each stack", false)
  .option("--services", "Include the list of resources in each stack", false)
  .option("-s, --stack <stack>", "Only show this stack")
  .option("--json", "Output a versioned JSON stack report", false)
  .addHelpText(
    "after",
    "\nExamples:\n  flisk stacks\n  flisk stacks app\n  flisk stacks --stack app\n  flisk stacks app --json\n  flisk stacks --services\n  flisk stacks --json\n\nTo list the resources of one stack, run: flisk resources --stack <name>",
  )
  .action(async (stackArg: string | undefined, options) => {
    const action = async (): Promise<void> => {
      const projectRoot = findProjectRoot();
      if (options.json && !projectRoot) {
        writeMachineError(errorFactories.notInProject());
      }

      readProjectJson(projectRoot, { rejectInvalid: true });
      const discovery = createDiscoveryContext();
      const verbose = options.verbose || stacksCommand.parent?.opts().verbose === true;
      if (typeof stackArg === "string" && typeof options.stack === "string") {
        throw new FliskError(
          "Choose one of [stack] and --stack <name>",
          ["Pass the stack as a positional argument or with --stack, not both"],
          2,
        );
      }
      const stackName =
        typeof stackArg === "string"
          ? stackArg
          : typeof options.stack === "string"
            ? options.stack
            : undefined;
      // An empty selector is never a stack: a service.json with `"stack": ""` would otherwise pass the existence check.
      if (
        stackName !== undefined &&
        (stackName === "" || !stackExists(stackName, discovery.resources))
      ) {
        throw errorFactories.stackNotFound(stackName, discovery.stackNames);
      }
      const visibleStacks =
        stackName !== undefined
          ? discovery.stacks.filter((stack) => stack.name === stackName)
          : discovery.stacks;
      const visibleNames = visibleStacks.map((stack) => stack.name);

      if (options.json) {
        if (!projectRoot) writeMachineError(errorFactories.notInProject());
        console.log(
          JSON.stringify(
            stacksEnvelope(
              projectRoot,
              { stack: stackName, verbose, services: options.services === true },
              discovery,
            ),
          ),
        );
        return;
      }

      if (visibleNames.length === 0) {
        showEmptyState("stacks");
        return;
      }

      if (verbose || options.services) {
        showStep(`Found ${formatCount(visibleStacks.length, "stack")}:\n`);

        for (const stack of visibleStacks) {
          console.log(chalk.bold(`${stack.name}`));
          const count = formatCount(stack.resourceCount, "resource");
          if (stack.description && stack.description !== count) showDetail(stack.description);
          showDetail(count);

          if (verbose) {
            for (const service of stack.resources) {
              const type = service.config?.appType ?? service.type ?? "unknown";
              const port = service.port ? `  :${service.port}` : "";
              showDetail(`${service.name}  ${type}${port}`, 4);
            }
          } else if (options.services) {
            showDetail("Resources:");
            for (const service of stack.resources) {
              showDetail(`${service.name}`, 4);
            }
          }

          console.log();
        }
      } else {
        showStep(`Found ${formatCount(visibleNames.length, "stack")}:\n`);

        for (const name of visibleNames) {
          const resourceCount = discovery.resourcesByStack.get(name)?.length || 0;
          console.log(chalk.bold(`  ${name}`));
          showDetail(formatCount(resourceCount, "resource"), 4);
        }

        showDetail(
          stackName !== undefined
            ? `\nRun with --verbose for more details, --services to list its resources, or "flisk resources --stack ${stackName}" to list its resources.`
            : "\nRun with --verbose for more details, or --services to see all resources in each stack.",
          0,
        );
      }
    };

    if (options.json) {
      try {
        await action();
      } catch (error) {
        writeMachineError(error);
      }
      return;
    }

    await runCommand(action);
  });
