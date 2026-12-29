import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import {
  parseEnvContent,
  parseOtelResourceAttributes,
  extractBaseEndpoint,
  getFullOtlpEndpoint,
  getManagementEndpoint,
} from "../../_core/config/loader.js";
import { ENV_VARS } from "../constants.js";
import { REVENIUM_ENV_FILE, DEFAULT_REVENIUM_URL } from "../../_core/constants.js";
import { getFixedClaudeHomeDir } from "./claude-config-dir.js";

export interface ClaudeCodeConfig {
  apiKey: string;
  endpoint: string;
  email?: string;
  extraUsageEnabled?: boolean;
  organizationName?: string;
  productName?: string;

  teamId?: string;

  // Undefined means the config file predates the flag; false is a deliberate opt-out.
  logToolDetails?: boolean;

  logToolNames?: boolean;

  // Explicit override for the management-plane API base (session attribution, etc.).
  // Undefined means "use the default" — resolved at call time via getManagementEndpoint().
  managementEndpoint?: string;
}

export function getConfigPath(): string {
  const override = process.env.REVENIUM_CONFIG_PATH;
  if (override && override.trim()) {
    return override.trim();
  }
  return join(getFixedClaudeHomeDir(), REVENIUM_ENV_FILE);
}

export function configExists(): boolean {
  return existsSync(getConfigPath());
}

function extractApiKeyFromHeaders(headers: string): string | undefined {
  const match = headers.match(/x-api-key=\s*((?:hak_|rev_)[^\s"]+)/);
  return match?.[1];
}

function resolveApiKey(env: Record<string, string>): string | undefined {
  return extractApiKeyFromHeaders(env[ENV_VARS.OTLP_HEADERS] || "");
}

function resolveEndpoint(env: Record<string, string>): string {
  return extractBaseEndpoint(env[ENV_VARS.OTLP_ENDPOINT] || DEFAULT_REVENIUM_URL);
}

function parseBinaryFlag(raw: string | undefined): boolean | undefined {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return undefined;
}

// Process env wins over the config file: the constant is documented as a shell-level
// override (PRODUCT-2674 bug 2).
export function resolveManagementEndpoint(configured: string | undefined): string | undefined {
  return process.env[ENV_VARS.MGMT_ENDPOINT]?.trim() || configured || undefined;
}

export async function loadConfig(): Promise<ClaudeCodeConfig | null> {
  const configPath = getConfigPath();

  if (!existsSync(configPath)) {
    return null;
  }

  try {
    const content = await readFile(configPath, "utf-8");
    const env = parseEnvContent(content);

    const apiKey = resolveApiKey(env);

    if (!apiKey) {
      return null;
    }

    const resourceAttrsStr = env[ENV_VARS.RESOURCE_ATTRIBUTES] || "";
    const resourceAttrs = parseOtelResourceAttributes(resourceAttrsStr);

    const organizationName =
      resourceAttrs["organization.name"] ||
      resourceAttrs["organization.id"] ||
      env[ENV_VARS.ORGANIZATION_ID];

    const productName =
      resourceAttrs["product.name"] || resourceAttrs["product.id"] || env[ENV_VARS.PRODUCT_ID];

    return {
      apiKey,
      endpoint: resolveEndpoint(env),
      email: env[ENV_VARS.SUBSCRIBER_EMAIL],
      extraUsageEnabled: parseBinaryFlag(env[ENV_VARS.EXTRA_USAGE_ENABLED]),
      organizationName,
      productName,
      teamId: env[ENV_VARS.TEAM_ID] || undefined,
      logToolDetails: parseBinaryFlag(env[ENV_VARS.LOG_TOOL_DETAILS]),
      logToolNames: parseBinaryFlag(env[ENV_VARS.LOG_TOOL_NAMES]),
      managementEndpoint: resolveManagementEndpoint(env[ENV_VARS.MGMT_ENDPOINT]),
    };
  } catch {
    return null;
  }
}

export { getFullOtlpEndpoint, getManagementEndpoint };
