import chalk from "chalk";

const REMOVAL_VERSION = "3.0.0";

export interface SyncDeprecationNotice {
  command: string;
  dashboardPath: string;
}

export function printSyncDeprecationNotice({
  command,
  dashboardPath,
}: SyncDeprecationNotice): void {
  console.log(
    "\n" +
      chalk.yellow.bold(`\`${command}\` is deprecated and will be removed in ${REMOVAL_VERSION}.`),
  );
  console.log(
    chalk.dim(
      `Add the credential under ${dashboardPath} in the Revenium dashboard instead. Revenium then syncs it automatically, with no process left running.`,
    ),
  );
  console.log(chalk.dim("`backfill`, `status` and `test` are unaffected.\n"));
}

export interface RetiredCommandNotice {
  command: string;
  supportedCommands: string[];
}

export function printRetiredCommandNotice({
  command,
  supportedCommands,
}: RetiredCommandNotice): void {
  console.error(
    "\n" +
      chalk.yellow.bold(
        `\`${command}\` is no longer supported: Revenium retired Cursor metering and nothing was sent.`,
      ),
  );
  console.error(chalk.dim(`This command will be removed in ${REMOVAL_VERSION}.`));
  console.error(chalk.dim(`Supported commands: ${supportedCommands.join(", ")}\n`));
}
