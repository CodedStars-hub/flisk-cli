// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { errorFactories, requireProjectRoot } from "../utils/errors.js";
import { isTiltAvailable } from "../utils/tilt.js";

export const uiCommand = new Command("ui")
  .description("Terminal dashboard to watch and manage your stacks and services")
  .alias("interactive")
  .option("-v, --verbose", "Enable verbose output", false)
  .option("--no-animations", "Disable animations")
  .option("--high-contrast", "Enable high contrast mode")
  .addHelpText(
    "after",
    "\nExamples:\n  flisk ui\n  flisk ui --high-contrast\n  flisk ui --no-animations",
  )
  .action(async (options: { animations: boolean; highContrast: boolean }) => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      errorFactories.interactiveTerminalRequired("flisk ui").exit();
    }

    const tiltAvailable = await isTiltAvailable();
    if (!tiltAvailable) {
      errorFactories.tiltNotInstalled().exit();
    }

    requireProjectRoot();
    const { renderUi } = await import("./ui.js");
    renderUi(options);
  });
