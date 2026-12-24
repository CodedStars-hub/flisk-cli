// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import chalk from "chalk";
import { Command, Option } from "commander";
import {
  DATABASE_RESOURCE_TYPE,
  type DiscoveredResource,
  INFERENCE_RESOURCE_TYPE,
  isResourceCreateType,
  RESOURCE_FILTER_TYPE_VALUES,
} from "../types/index.js";
import { attachNoPositionalHint } from "../utils/command-helpers.js";
import { BRING_YOUR_OWN_TYPE } from "../utils/constants.js";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { errorFactories, FliskError, requireProjectRoot, runCommand } from "../utils/errors.js";
import {
  formatCount,
  showAllSatisfyCondition,
  showDetail,
  showEmptyState,
  showStep,
} from "../utils/formatting.js";
import { INFRA_PRESETS, isInfraFramework, isPresetResourceType } from "../utils/infra-presets.js";
import {
  createMachineEnvelope,
  type MachineEnvelope,
  writeMachineError,
} from "../utils/machine-output.js";
import { isNativeService } from "../utils/native-service.js";
import { findProjectRoot } from "../utils/paths.js";
import { readProjectJson } from "../utils/project-reader.js";
import { addProjectOption } from "../utils/project-resolution.js";
import {
  relativeResourceFolder,
  relativeResourceManifest,
} from "../utils/resource-relative-path.js";
import {
  formatFilterableResourceTypes,
  formatResourceTypeAliases,
} from "../utils/resource-type-list.js";
import { applyServiceLocalOverrides } from "../utils/service-local-overrides.js";
import {
  discoverResourcesWithProblems,
  discoverStackNames,
  skippedServiceFiles,
  stackExists,
} from "../utils/services.js";
import { includes } from "../utils/validation.js";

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

function matchesResourceType(resource: DiscoveredResource, filter: string): boolean {
  const storedType = resource.config?.appType ?? resource.type;
  if (storedType === filter) return true;
  if (storedType !== BRING_YOUR_OWN_TYPE) return false;
  if (filter === "byo") return true;

  if (filter === INFERENCE_RESOURCE_TYPE) {
    // The inference preset provides this URL even when its image, port, or health path is customized.
    return Object.hasOwn(resource.config?.provides ?? {}, "OPENAI_BASE_URL");
  }

  if (filter === DATABASE_RESOURCE_TYPE || isPresetResourceType(filter)) {
    const framework = resource.config?.framework;
    return isInfraFramework(framework) && INFRA_PRESETS[framework].type === filter;
  }

  return false;
}

/**
 * The `flisk resources --json` envelope. The command and the MCP `resource_list` tool both call it, so the tool
 * answers in-process with exactly the bytes the CLI prints (#887).
 */
export function resourcesEnvelope(
  projectRoot: string,
  options: ListResourcesOptions = {},
): MachineEnvelope<Record<string, unknown>> {
  if (options.type !== undefined && !includes(RESOURCE_FILTER_TYPE_VALUES, options.type)) {
    throw Object.assign(
      new FliskError(
        `Invalid resource type "${options.type}"`,
        [
          `Valid types: ${formatFilterableResourceTypes()}`,
          `Also accepted: ${formatResourceTypeAliases()}`,
        ],
        2,
      ),
      { code: "USAGE" as const },
    );
  }

  readProjectJson(projectRoot, { rejectInvalid: true });
  const { resources: discovered, problems } = discoverResourcesWithProblems(projectRoot);
  const stackName = typeof options.stack === "string" ? options.stack : undefined;
  if (stackName !== undefined && (stackName === "" || !stackExists(stackName, discovered))) {
    throw errorFactories.stackNotFound(stackName, discoverStackNames(projectRoot, discovered));
  }
  const withoutStackFilter = options.noStack === true || options.stack === false;

  let resources = discovered;
  if (stackName !== undefined) {
    resources = resources.filter((resource) => resource.stack === stackName);
  }
  if (withoutStackFilter) {
    resources = resources.filter((resource) => !resource.stack);
  }
  if (options.type !== undefined) {
    const filter = options.type;
    resources = resources.filter((resource) => matchesResourceType(resource, filter));
  }

  const data = resources.map((resource) => ({
    name: resource.name,
    stack: resource.stack ?? null,
    type: resource.config?.appType ?? resource.type ?? "unknown",
    port: resource.port ?? null,
    path: relativeResourceFolder(projectRoot, resource.configPath),
    manifest: relativeResourceManifest(projectRoot, resource.configPath),
    ...(resource.config?.enabled === false ? { enabled: false, status: "disabled" } : {}),
  }));
  return createMachineEnvelope({
    resources: data,
    ...skippedServiceFiles(problems, projectRoot),
    overrides: applyServiceLocalOverrides(
      discovered.filter((resource) => isNativeService(resource)),
    ).overrides,
  });
}

export async function runResourcesList(options: ListResourcesOptions): Promise<void> {
  const action = async (): Promise<void> => {
    const projectRoot = options.json ? findProjectRoot() : requireProjectRoot();
    if (!projectRoot) {
      writeMachineError(errorFactories.notInProject());
    }

    if (options.type !== undefined && !includes(RESOURCE_FILTER_TYPE_VALUES, options.type)) {
      throw Object.assign(
        new FliskError(
          `Invalid resource type "${options.type}"`,
          [
            `Valid types: ${formatFilterableResourceTypes()}`,
            `Also accepted: ${formatResourceTypeAliases()}`,
          ],
          2,
        ),
        { code: "USAGE" as const },
      );
    }

    readProjectJson(projectRoot, { rejectInvalid: true });
    const discovery = createDiscoveryContext();
    if (discovery.problems.length > 0) process.exitCode = 1;
    if (typeof options.stack === "string" && !stackExists(options.stack, discovery.resources)) {
      const error = errorFactories.stackNotFound(options.stack, discovery.stackNames);
      if (options.json) writeMachineError(error);
      error.exit();
    }
    const withoutStackFilter = options.noStack || options.stack === false;
    const stackName = typeof options.stack === "string" ? options.stack : undefined;

    let resources = discovery.resources;

    if (stackName) {
      resources = discovery.resourcesByStack.get(stackName) || [];
      if (resources.length === 0 && !options.json && options.type === undefined) {
        showEmptyState("stack-services", ` in stack "${stackName}"`);
        return;
      }
    }

    if (withoutStackFilter) {
      resources = discovery.unassignedResources;
      if (resources.length === 0 && !options.json && options.type === undefined) {
        showAllSatisfyCondition("resources", "assigned to a stack");
        return;
      }
    }

    const filter = options.type;
    if (filter !== undefined) {
      resources = resources.filter((resource) => matchesResourceType(resource, filter));
    }

    if (options.json) {
      console.log(JSON.stringify(resourcesEnvelope(projectRoot, options)));
      return;
    }

    if (resources.length === 0 && options.agentList) {
      const scope =
        (stackName ? ` in stack "${stackName}"` : "") +
        (withoutStackFilter && !stackName ? " without a stack" : "");
      console.log(chalk.yellow(`No agents found${scope}.`));
      console.log(chalk.gray("\nTo create an agent:"));
      console.log(chalk.gray("  flisk resource <name> --type agent"));
      return;
    }

    if (resources.length === 0) {
      const stackContext = stackName ? ` in stack "${stackName}"` : "";
      const noStackContext = withoutStackFilter && !stackName ? " without a stack" : "";
      const typeContext = options.type !== undefined ? ` with type "${options.type}"` : "";
      const creatable = options.type !== undefined && isResourceCreateType(options.type);
      showEmptyState(
        stackName ? "stack-services" : "resources",
        stackContext + noStackContext + typeContext,
        creatable ? options.type : undefined,
      );
      return;
    }

    showStep(
      `Found ${formatCount(resources.length, options.agentList ? "agent resource" : "resource")}:\n`,
    );

    if (options.verbose || options.ports) {
      for (const resource of resources) {
        console.log(chalk.bold(`${resource.name}`));

        if (resource.stack) {
          console.log(chalk.gray(`  Stack: ${resource.stack}`));
        } else {
          console.log(chalk.yellow(`  Stack: (not assigned)`));
        }

        if (options.verbose) {
          console.log(chalk.gray(`  Type: ${resource.type || "unknown"}`));
          if (resource.port) console.log(chalk.gray(`  Port: ${resource.port}`));
          console.log(
            chalk.gray(`  Path: ${relativeResourceFolder(projectRoot, resource.configPath)}`),
          );
          console.log(
            chalk.gray(`  Manifest: ${relativeResourceManifest(projectRoot, resource.configPath)}`),
          );
        } else if (options.ports && resource.port) {
          console.log(chalk.gray(`  Port: ${resource.port}`));
        }

        console.log();
      }
    } else {
      for (const resource of resources) {
        const stackInfo = resource.stack
          ? chalk.gray(` [${resource.stack}]`)
          : chalk.yellow(" [no stack]");
        const disabledTag = resource.config?.enabled === false ? chalk.dim(" [disabled]") : "";
        console.log(`  ${resource.name}${stackInfo}${disabledTag}`);
      }

      showDetail(
        options.agentList
          ? '\nRun with --verbose for more details or "flisk agent sessions <resource>" to list an agent\'s sessions.'
          : "\nRun with --verbose for more details or --ports to see port assignments.",
        0,
      );
    }

    const withoutStackCount =
      stackName || options.type !== undefined
        ? resources.filter((r: { stack?: string }) => !r.stack).length
        : discovery.unassignedResources.length;

    if (withoutStackCount > 0 && !withoutStackFilter && !stackName) {
      console.log(
        chalk.yellow(`\n${formatCount(withoutStackCount, "resource")} not assigned to any stack.`),
      );
      showDetail('Run "flisk resources --no-stack" to see them, or "flisk stack" to assign them.');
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
}

// Commander marks every `--no-` option as negated, which would make it share the `stack` key with
// `--stack <stack>` and conflict with itself. `Option.negate` is a public, typed field (commander
// typings, ^14), so it is cleared here to give `--no-stack` its own `noStack` key and let
// `.conflicts("stack")` work. `resources-options.test.ts` pins this coupling: a Commander change
// that breaks it fails the tests instead of silently dropping the conflict check.
export function createNoStackOption(description: string): Option {
  const option = new Option("--no-stack", description).conflicts("stack");
  option.negate = false;
  return option;
}

const noStackOption = createNoStackOption("Show only resources without a stack");

export const resourcesCommand = addProjectOption(
  attachNoPositionalHint(new Command("resources")),
  "resources",
)
  .description("List all resources (services) in the project")
  .option(
    "-v, --verbose",
    "Show resource details including the port in text view (JSON output is unchanged)",
    false,
  )
  .option("-s, --stack <stack>", "Filter resources by stack name")
  .option(
    "-t, --type <type>",
    `Filter resources by type: ${formatFilterableResourceTypes()}; ${formatResourceTypeAliases()}`,
  )
  .addOption(noStackOption)
  .option(
    "--ports",
    "Short text view with each resource's port (--verbose also includes ports)",
    false,
  )
  .option("--json", "Output a versioned JSON resource report", false)
  .addHelpText(
    "after",
    "\nExamples:\n  flisk resources\n  flisk resources --type database\n  flisk resources --ports",
  )
  .action(async (options) => {
    await runResourcesList(options);
  });
