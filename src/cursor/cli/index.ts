#!/usr/bin/env node

import { Command } from "commander";
import { printRetiredCommandNotice } from "../../_core/ui/deprecation.js";
import pkg from "../../../package.json";

const RETIRED_SUBCOMMANDS = ["setup", "status", "test", "sync", "reset", "backfill"];

const SUPPORTED_COMMANDS = [
  "revenium-metering",
  "revenium-gemini",
  "revenium-codex",
  "revenium-copilot",
];

export const program = new Command();

program
  .name("revenium-cursor")
  .description("Cursor metering is no longer supported by Revenium")
  .version(pkg.version);

for (const subcommand of RETIRED_SUBCOMMANDS) {
  program
    .command(subcommand)
    .description("Retired: prints a notice and exits 1")
    .allowUnknownOption()
    .allowExcessArguments()
    .action(() => {
      printRetiredCommandNotice({
        command: `revenium-cursor ${subcommand}`,
        supportedCommands: SUPPORTED_COMMANDS,
      });
      process.exit(1);
    });
}

if (process.env.NODE_ENV !== "test") {
  program.parse();
}
