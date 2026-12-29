import { execFile, type ExecFileException } from "node:child_process";
import { platform, userInfo } from "node:os";
import type { Dirent } from "node:fs";
import { join, dirname, posix, win32 } from "node:path";
import {
  readFile,
  readdir,
  writeFile,
  mkdir,
  unlink,
  chmod,
  rename,
  realpath,
  access,
  constants,
} from "node:fs/promises";
import { ENV_VARS } from "../constants.js";
import { getClaudeConfigDir } from "./claude-config-dir.js";
import { CONFIG_DIR_MODE, CONFIG_FILE_MODE } from "../../_core/constants.js";
import { backupConfigFile } from "../../_core/config/backup.js";
import { buildClaudeCodeEnv, TELEMETRY_ENV_KEYS } from "./env.js";
import type { ClaudeCodeConfig } from "./loader.js";

export interface HookDefinition {
  type: "command";
  command: string;
}

export interface HookEntry {
  hooks: HookDefinition[];
}

export interface ClaudeSettings {
  env?: Record<string, string>;
  hooks?: {
    [key: string]: HookEntry[] | undefined;
  };
  [key: string]: unknown;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function getClaudeSettingsPath(): string {
  return join(getClaudeConfigDir(), "settings.json");
}

// Claude Code's machine-wide settings file, written by MDM rather than by this CLI. It is read to
// tell whether a fleet still registers a hook or overrides a telemetry variable; it is never
// rewritten here.
export function getManagedSettingsPath(): string {
  return managedSettingsEntry("managed-settings.json");
}

function getManagedSettingsDir(): string {
  switch (platform()) {
    case "darwin":
      return "/Library/Application Support/ClaudeCode";
    case "win32":
      return "C:\\Program Files\\ClaudeCode";
    default:
      return "/etc/claude-code";
  }
}

function joinPlatformPath(dir: string, name: string): string {
  const path = platform() === "win32" ? win32 : posix;
  return path.join(dir, name);
}

function managedSettingsEntry(name: string): string {
  return joinPlatformPath(getManagedSettingsDir(), name);
}

export async function readSettings(path: string): Promise<ClaudeSettings> {
  try {
    return await readRequiredSettings(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function readRequiredSettings(path: string): Promise<ClaudeSettings> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const wrapped = new Error(
      `Unable to read existing settings at ${path}: ${errorMessage(err)}. Refusing to overwrite it.`,
      { cause: err },
    ) as NodeJS.ErrnoException;
    wrapped.code = code;
    throw wrapped;
  }

  try {
    return JSON.parse(raw) as ClaudeSettings;
  } catch (err) {
    throw new Error(
      `Invalid JSON in existing settings at ${path}: ${errorMessage(err)}. Refusing to overwrite it.`,
      { cause: err },
    );
  }
}

async function atomicWriteFile(path: string, content: string): Promise<void> {
  const tempPath = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tempPath, content, { encoding: "utf-8", mode: CONFIG_FILE_MODE });
    await chmod(tempPath, CONFIG_FILE_MODE);
    await rename(tempPath, path);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

// A settings file linked into a dotfiles repository must keep receiving the writes: renaming over
// the link would replace it with a regular file and silently detach the developer's shared config.
async function resolveWriteTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

export async function writeSettings(
  path: string,
  settings: Record<string, unknown>,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: CONFIG_DIR_MODE });
  const target = await resolveWriteTarget(path);

  await backupConfigFile(target, CONFIG_FILE_MODE);
  await atomicWriteFile(target, JSON.stringify(settings, null, 2) + "\n");
}

export interface TelemetryEnvResult {
  path: string;
  applied: boolean;
  error?: string;
}

// Scopes the telemetry variables to Claude Code's own process: every key this CLI owns is written
// under `env`, every key it no longer configures is dropped, and everything else in the file —
// including `env` entries the developer added — is preserved.
export async function applyTelemetryEnv(config: ClaudeCodeConfig): Promise<TelemetryEnvResult> {
  const path = getClaudeSettingsPath();

  try {
    const settings = await readSettings(path);
    const telemetry = buildClaudeCodeEnv(config);
    const env = { ...settings.env };

    for (const key of TELEMETRY_ENV_KEYS) {
      const value = telemetry[key];
      if (value === undefined) {
        delete env[key];
      } else {
        env[key] = value;
      }
    }

    await writeSettings(path, { ...settings, env });
    return { path, applied: true };
  } catch (error) {
    return { path, applied: false, error: errorMessage(error) };
  }
}

export interface TelemetryEnvReport {
  path: string;
  env: Record<string, string>;
  error?: string;
}

const REGISTRY_POLICIES_KEY = "HKLM\\SOFTWARE\\Policies";
const REGISTRY_POLICY_SUBKEY = "ClaudeCode";
const REGISTRY_POLICY_KEY = `${REGISTRY_POLICIES_KEY}\\${REGISTRY_POLICY_SUBKEY}`;
const REGISTRY_POLICY_VALUE = "Settings";
const REGISTRY_POLICY_LABEL = `${REGISTRY_POLICY_KEY}\\${REGISTRY_POLICY_VALUE}`;
const POLICY_QUERY_TIMEOUT_MS = 5000;
const POLICY_QUERY_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const REGISTRY_MISSING_OR_DENIED_EXIT_CODE = 1;
const REGISTRY_STRING_VALUE_PATTERN = new RegExp(
  `[ \\t]${REGISTRY_POLICY_VALUE}[ \\t]+REG_(?:EXPAND_)?SZ[ \\t]+([\\s\\S]*?)\\s*$`,
  "i",
);
const REGISTRY_POLICY_SUBKEY_PATTERN = new RegExp(
  `\\\\${REGISTRY_POLICY_SUBKEY}[ \\t]*\\r?$`,
  "im",
);
const MANAGED_PREFERENCES_DIR = "/Library/Managed Preferences";
const MANAGED_PREFERENCES_FILE = "com.anthropic.claudecode.plist";
const PLUTIL_PATH = "/usr/bin/plutil";
const TELEMETRY_UNIT_KEY_PATTERN = /^(?:OTEL_EXPORTER_OTLP_|OTEL_LOG_|OTEL_LOGS_EXPORTER$)/;
const MANAGED_DROP_IN_DIR = "managed-settings.d";

interface TelemetryLayerReport extends TelemetryEnvReport {
  setsTelemetryUnit: boolean;
}

interface PolicyToolResult {
  stdout: string;
  error: ExecFileException | null;
}

function toEnvString(value: unknown): string {
  if (typeof value === "boolean") return value ? "1" : "0";
  return String(value);
}

function pickTelemetryEnv(settings: ClaudeSettings): Record<string, string> {
  const env: Record<string, unknown> = settings.env ?? {};
  const telemetry: Record<string, string> = {};

  for (const key of TELEMETRY_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) {
      telemetry[key] = toEnvString(value);
    }
  }

  return telemetry;
}

function isTelemetryUnitKey(key: string): boolean {
  return TELEMETRY_UNIT_KEY_PATTERN.test(key);
}

function unreadableLayer(path: string, error: unknown): TelemetryLayerReport {
  return { path, env: {}, setsTelemetryUnit: false, error: errorMessage(error) };
}

async function toTelemetryReport(
  path: string,
  load: () => Promise<ClaudeSettings>,
): Promise<TelemetryLayerReport> {
  try {
    const settings = await load();
    return {
      path,
      env: pickTelemetryEnv(settings),
      setsTelemetryUnit: Object.keys(settings.env ?? {}).some(isTelemetryUnitKey),
    };
  } catch (error) {
    return unreadableLayer(path, error);
  }
}

export function readTelemetryEnv(path: string): Promise<TelemetryLayerReport> {
  return toTelemetryReport(path, () => readSettings(path));
}

function runPolicyTool(file: string, args: string[]): Promise<PolicyToolResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: POLICY_QUERY_TIMEOUT_MS,
        maxBuffer: POLICY_QUERY_MAX_BUFFER_BYTES,
        encoding: "utf8",
      },
      (error, stdout) => resolve({ stdout, error }),
    );
  });
}

function policyToolError(tool: string, action: string, error: ExecFileException): Error {
  const reason = error.killed
    ? `${tool} timed out after ${POLICY_QUERY_TIMEOUT_MS} ms`
    : error.message;
  return new Error(`${tool} ${action} failed: ${reason}`, { cause: error });
}

function registryQueryError(error: ExecFileException): Error {
  return policyToolError("reg.exe", "query", error);
}

function parsePolicySettings(json: string): ClaudeSettings {
  try {
    return JSON.parse(json) as ClaudeSettings;
  } catch (err) {
    throw new Error(`Invalid JSON: ${errorMessage(err)}`, { cause: err });
  }
}

function queryRegistry(...args: string[]): Promise<PolicyToolResult> {
  const regExe = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  return runPolicyTool(regExe, ["query", ...args]);
}

async function confirmRegistryPolicyAbsent(): Promise<void> {
  const policies = await queryRegistry(REGISTRY_POLICIES_KEY);
  if (policies.error) throw registryQueryError(policies.error);
  if (!REGISTRY_POLICY_SUBKEY_PATTERN.test(policies.stdout)) return;

  const policyKey = await queryRegistry(REGISTRY_POLICY_KEY);
  if (policyKey.error) throw registryQueryError(policyKey.error);
}

async function readRegistryPolicySettings(): Promise<ClaudeSettings> {
  const { stdout, error } = await queryRegistry(REGISTRY_POLICY_KEY, "/v", REGISTRY_POLICY_VALUE);
  if (error?.code === REGISTRY_MISSING_OR_DENIED_EXIT_CODE) {
    await confirmRegistryPolicyAbsent();
    return {};
  }
  if (error) throw registryQueryError(error);

  const match = REGISTRY_STRING_VALUE_PATTERN.exec(stdout);
  if (!match) throw new Error("not a REG_SZ or REG_EXPAND_SZ value");

  return parsePolicySettings(match[1]);
}

function currentUsername(): string {
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

function managedPreferencesCandidates(): string[] {
  const devicePlist = posix.join(MANAGED_PREFERENCES_DIR, MANAGED_PREFERENCES_FILE);
  const username = currentUsername();
  return username
    ? [posix.join(MANAGED_PREFERENCES_DIR, username, MANAGED_PREFERENCES_FILE), devicePlist]
    : [devicePlist];
}

function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isPresent(path: string): Promise<boolean> {
  return access(path, constants.R_OK).then(
    () => true,
    (error: unknown) => !isMissingPath(error),
  );
}

async function readManagedPreferencesSettings(path: string): Promise<ClaudeSettings> {
  const { stdout, error } = await runPolicyTool(PLUTIL_PATH, [
    "-convert",
    "json",
    "-o",
    "-",
    "--",
    path,
  ]);
  if (error) throw policyToolError("plutil", "-convert json", error);

  return parsePolicySettings(stdout);
}

async function readManagedPreferencesLayer(): Promise<TelemetryLayerReport | undefined> {
  for (const path of managedPreferencesCandidates()) {
    if (await isPresent(path)) {
      return toTelemetryReport(path, () => readManagedPreferencesSettings(path));
    }
  }
  return undefined;
}

async function readManagedPolicyLayer(): Promise<TelemetryLayerReport | undefined> {
  switch (platform()) {
    case "win32":
      return toTelemetryReport(REGISTRY_POLICY_LABEL, readRegistryPolicySettings);
    case "darwin":
      return readManagedPreferencesLayer();
    default:
      return undefined;
  }
}

function isDropInFile(entry: Dirent): boolean {
  return (
    (entry.isFile() || entry.isSymbolicLink()) &&
    entry.name.endsWith(".json") &&
    !entry.name.startsWith(".")
  );
}

async function readDropInTelemetryEnv(): Promise<TelemetryLayerReport[]> {
  const dir = managedSettingsEntry(MANAGED_DROP_IN_DIR);
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissingPath(error)) return [];
    return [unreadableLayer(dir, error)];
  }

  const names = entries
    .filter(isDropInFile)
    .map((entry) => entry.name)
    .sort();
  return Promise.all(
    names.map((name) => {
      const path = joinPlatformPath(dir, name);
      return toTelemetryReport(path, () => readRequiredSettings(path));
    }),
  );
}

async function readManagedFileTier(): Promise<TelemetryLayerReport[]> {
  const [file, dropIns] = await Promise.all([
    readTelemetryEnv(getManagedSettingsPath()),
    readDropInTelemetryEnv(),
  ]);
  return [file, ...dropIns];
}

async function readManagedTelemetryEnv(): Promise<TelemetryLayerReport[][]> {
  const [file, policy] = await Promise.all([readManagedFileTier(), readManagedPolicyLayer()]);
  return policy ? [file, [policy]] : [file];
}

function withoutTelemetryUnit(report: TelemetryEnvReport): TelemetryEnvReport {
  const env = Object.entries(report.env).filter(([key]) => !isTelemetryUnitKey(key));
  return { ...report, env: Object.fromEntries(env) };
}

function claimTelemetryUnit(tiers: TelemetryLayerReport[][]): TelemetryEnvReport[] {
  const owner = tiers.filter((tier) => tier.some((report) => report.setsTelemetryUnit)).at(-1);
  return tiers.flatMap((tier) => (tier === owner ? tier : tier.map(withoutTelemetryUnit)));
}

export interface TelemetryEnvSources {
  managed: TelemetryEnvReport[];
  effective: TelemetryEnvReport;
  origin: Record<string, string>;
}

export async function readTelemetryEnvSources(): Promise<TelemetryEnvSources> {
  const [settings, tiers] = await Promise.all([
    readTelemetryEnv(getClaudeSettingsPath()),
    readManagedTelemetryEnv(),
  ]);
  const layers = [settings, ...claimTelemetryUnit(tiers)];

  return {
    managed: tiers.flat(),
    effective: {
      path: settings.path,
      env: Object.fromEntries(layers.flatMap((layer) => Object.entries(layer.env))),
      error: settings.error,
    },
    origin: Object.fromEntries(
      layers.flatMap((layer) => Object.keys(layer.env).map((key) => [key, layer.path] as const)),
    ),
  };
}

export interface SkillNamesResolution {
  value: boolean | undefined;
  decidingKey: string;
  unreadablePath?: string;
}

// A settings source that cannot be read may be the one carrying the opt-out, so an unreadable
// source withholds skill names rather than falling back to a value that would send them.
export function resolveSkillNamesFrom(
  config: ClaudeCodeConfig,
  { managed, effective }: TelemetryEnvSources,
): SkillNamesResolution {
  const resolution = resolveSkillNamesFromEnv(config, effective.env);
  const unreadable = [effective, ...managed].find((report) => report.error);
  return unreadable ? { ...resolution, value: false, unreadablePath: unreadable.path } : resolution;
}

function resolveFlag(
  envValue: string | undefined,
  configured: boolean | undefined,
): boolean | undefined {
  return envValue === undefined ? configured : envValue === "1";
}

function resolveSkillNamesFromEnv(
  config: ClaudeCodeConfig,
  env: Record<string, string>,
): SkillNamesResolution {
  const details = resolveFlag(env[ENV_VARS.LOG_TOOL_DETAILS], config.logToolDetails);
  const names = resolveFlag(env[ENV_VARS.LOG_TOOL_NAMES], config.logToolNames);

  if (details) return { value: true, decidingKey: ENV_VARS.LOG_TOOL_DETAILS };
  if (names) return { value: true, decidingKey: ENV_VARS.LOG_TOOL_NAMES };
  if (details === undefined && names === false) {
    return { value: false, decidingKey: ENV_VARS.LOG_TOOL_NAMES };
  }
  return { value: details, decidingKey: ENV_VARS.LOG_TOOL_DETAILS };
}

export async function resolveSkillNames(config: ClaudeCodeConfig): Promise<SkillNamesResolution> {
  return resolveSkillNamesFrom(config, await readTelemetryEnvSources());
}
