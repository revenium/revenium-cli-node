import chalk from "chalk";
import ora from "ora";
import { loadConfig, configExists, getConfigPath } from "../config/loader.js";
import {
  applyTelemetryEnv,
  readTelemetryEnvSources,
  resolveSkillNamesFrom,
} from "../config/claude-settings.js";
import type {
  SkillNamesResolution,
  TelemetryEnvReport,
  TelemetryEnvSources,
} from "../config/claude-settings.js";
import type { ClaudeCodeConfig } from "../config/loader.js";
import { checkEndpointHealth } from "../../_core/api/health-check.js";
import { maskApiKey, maskEmail } from "../../_core/utils/masking.js";
import { ENV_VARS, TOOL_NAMES_MIN_CLAUDE_CODE_VERSION } from "../constants.js";

export interface StatusOptions {
  fix?: boolean;
}

async function applyTelemetryFix(config: ClaudeCodeConfig): Promise<void> {
  const result = await applyTelemetryEnv(config);

  if (result.applied) {
    console.log(chalk.green(`  Re-applied the telemetry settings to ${result.path}`));
    console.log(chalk.dim("  Start a new Claude Code session to pick them up."));
    return;
  }

  console.log(chalk.yellow(`  Could not update ${result.path}: ${result.error}`));
}

const MANAGED_BY_ORGANIZATION = "(managed by your organization; this CLI never rewrites it)";

function managedOrigin(sources: TelemetryEnvSources, key: string): string | undefined {
  const origin = sources.origin[key];
  return origin === sources.effective.path ? undefined : origin;
}

function reportUnreadable(report: TelemetryEnvReport): void {
  console.log(chalk.red(`  Could not read ${report.path}: ${report.error}`));
}

function reportTelemetry(sources: TelemetryEnvSources): void {
  const { effective } = sources;
  if (effective.error) {
    reportUnreadable(effective);
    return;
  }

  const telemetryOn = effective.env[ENV_VARS.TELEMETRY_ENABLED] === "1";
  const endpoint = effective.env[ENV_VARS.OTLP_ENDPOINT];
  const enabled = telemetryOn && !!endpoint;
  const decidingKey =
    telemetryOn && !endpoint ? ENV_VARS.OTLP_ENDPOINT : ENV_VARS.TELEMETRY_ENABLED;
  const managedBy = managedOrigin(sources, decidingKey);
  const source = managedBy ?? effective.path;

  if (enabled) {
    console.log(chalk.green(`  Telemetry is enabled for Claude Code in ${source}`));
    return;
  }

  console.log(chalk.yellow(`  Telemetry is not enabled for Claude Code in ${source}`));
  console.log(
    chalk.dim(managedBy ? `  ${MANAGED_BY_ORGANIZATION}` : "  Run: revenium-metering setup"),
  );
}

function describeResolutionSource(
  key: string,
  envValue: string | undefined,
  resolved: SkillNamesResolution,
  managedBy: string | undefined,
): string {
  if (resolved.unreadablePath) return `could not read ${resolved.unreadablePath}`;
  if (envValue === undefined) return `${key} unset`;
  return managedBy ? `${key}=${envValue} in ${managedBy}` : `${key}=${envValue}`;
}

function describeLiveTelemetry(key: string, envValue: string | undefined): string {
  if (envValue !== "1") return "redacted in live telemetry";
  return key === ENV_VARS.LOG_TOOL_NAMES
    ? `reported in live telemetry from Claude Code ${TOOL_NAMES_MIN_CLAUDE_CODE_VERSION}`
    : "reported in live telemetry";
}

// The backfill half of this message comes from the same resolution backfill itself uses, so the two
// commands cannot disagree about whether an import carries skill names.
function reportSkillNames(sources: TelemetryEnvSources, resolved: SkillNamesResolution): void {
  const key = resolved.decidingKey;
  const envValue = sources.effective.env[key];
  const managedBy = managedOrigin(sources, key);
  const live = describeLiveTelemetry(key, envValue);
  const backfill = resolved.value === false ? "withheld from backfill" : "imported by backfill";
  const source = describeResolutionSource(key, envValue, resolved, managedBy);
  const line = `  Skill names: ${live}, ${backfill} (${source})`;

  if (envValue === "1" && resolved.value === true) {
    console.log(chalk.green(line));
    return;
  }

  console.log(chalk.yellow(line));

  if (resolved.unreadablePath) return;

  if (envValue === "0") {
    const organizationManaged = managedBy ?? managedOrigin(sources, ENV_VARS.LOG_TOOL_NAMES);
    console.log(
      chalk.dim(
        organizationManaged
          ? `  ${MANAGED_BY_ORGANIZATION}`
          : "  Run: revenium-metering setup --no-log-tool-details to keep skill names without " +
              "tool inputs",
      ),
    );
    return;
  }

  console.log(chalk.dim("  Run: revenium-metering status --fix"));
}

function reportManagedSource(source: TelemetryEnvReport, origin: Record<string, string>): void {
  if (source.error) {
    reportUnreadable(source);
    return;
  }

  const overridden = Object.keys(source.env).filter((key) => origin[key] === source.path);
  if (overridden.length === 0) return;

  console.log(
    chalk.yellow(`  ${source.path} overrides: ${overridden.sort().join(", ")}`) +
      chalk.dim(` ${MANAGED_BY_ORGANIZATION}`),
  );
}

function reportManagedOverrides({ managed, origin }: TelemetryEnvSources): void {
  for (const source of managed) {
    reportManagedSource(source, origin);
  }
}

export async function statusCommand(options: StatusOptions = {}): Promise<void> {
  console.log(chalk.bold("\nRevenium Claude Code Metering Status\n"));

  const configPath = getConfigPath();
  if (!configExists()) {
    console.log(chalk.red("Configuration not found"));
    console.log(chalk.dim(`Expected at: ${configPath}`));
    console.log(chalk.yellow("\nRun `revenium-metering setup` to configure Claude Code metering."));
    process.exit(1);
  }

  console.log(chalk.green("Configuration file found"));
  console.log(chalk.dim(`  ${configPath}`));

  const config = await loadConfig();
  if (!config) {
    console.log(chalk.red("\nCould not parse configuration file"));
    console.log(chalk.yellow("Run `revenium-metering setup` to reconfigure."));
    process.exit(1);
  }

  console.log("\n" + chalk.bold("Configuration:"));
  console.log(`  API Key:    ${maskApiKey(config.apiKey)}`);
  console.log(`  Endpoint:   ${config.endpoint}`);
  if (config.email) {
    console.log(`  Email:      ${maskEmail(config.email)}`);
  }
  const organizationValue = config.organizationName;
  if (organizationValue) {
    console.log(`  Organization: ${organizationValue}`);
  }
  const productValue = config.productName;
  if (productValue) {
    console.log(`  Product:    ${productValue}`);
  }

  if (options.fix) {
    console.log("\n" + chalk.bold("Repair:"));
    await applyTelemetryFix(config);
  }

  const sources = await readTelemetryEnvSources();

  console.log("\n" + chalk.bold("Claude Code settings:"));
  reportTelemetry(sources);
  reportManagedOverrides(sources);

  console.log("\n" + chalk.bold("Skill attribution:"));
  reportSkillNames(sources, resolveSkillNamesFrom(config, sources));

  console.log("\n" + chalk.bold("Endpoint Health:"));
  const spinner = ora("  Testing connectivity...").start();

  try {
    const healthResult = await checkEndpointHealth(config.endpoint, config.apiKey, "claude-code", {
      organizationName: config.organizationName,
      productName: config.productName,
    });

    if (healthResult.healthy) {
      spinner.succeed(`  Endpoint healthy (${healthResult.latencyMs}ms)`);
    } else {
      spinner.fail(`  Endpoint unhealthy: ${healthResult.message}`);
      process.exitCode = 1;
    }
  } catch (error) {
    spinner.fail(
      `  Connection failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
    process.exitCode = 1;
  }

  console.log("");
}
