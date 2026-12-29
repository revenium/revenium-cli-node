import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeCodeConfig } from "../../../src/claude-code/config/loader.js";

const mocks = vi.hoisted(() => ({
  applyTelemetryEnv: vi.fn(),
  readTelemetryEnvSources: vi.fn(),
  platform: vi.fn<() => NodeJS.Platform | undefined>(),
  execFile: vi.fn(),
  managedPreferences: new Set<string>(),
  linuxManagedRoot: null as string | null,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    default: actual,
    platform: () => mocks.platform() ?? actual.platform(),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const missing = () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  const linuxManagedPrefix = "/etc/claude-code/";
  const macManagedPrefix = "/Library/Application Support/ClaudeCode/";
  const isMacManaged = (path: unknown): boolean =>
    typeof path === "string" && path.startsWith(macManagedPrefix);
  const redirect = <T>(path: T): T | string =>
    mocks.linuxManagedRoot !== null &&
    typeof path === "string" &&
    path.startsWith(linuxManagedPrefix)
      ? `${mocks.linuxManagedRoot}/${path.slice(linuxManagedPrefix.length)}`
      : path;
  return {
    ...actual,
    default: actual,
    readFile: (...[path, options]: Parameters<typeof actual.readFile>) =>
      isMacManaged(path) ? missing() : actual.readFile(redirect(path), options),
    readdir: (...[path, options]: Parameters<typeof actual.readdir>) =>
      isMacManaged(path) ? missing() : actual.readdir(redirect(path), options),
    access: (...args: Parameters<typeof actual.access>) => {
      const path = String(args[0]);
      if (!path.startsWith("/Library/Managed Preferences/")) return actual.access(...args);
      return mocks.managedPreferences.has(path) ? Promise.resolve() : missing();
    },
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, default: actual, execFile: mocks.execFile };
});

vi.mock("../../../src/claude-code/config/loader.js", () => ({
  configExists: () => true,
  getConfigPath: () => "/home/testuser/.claude/revenium.env",
  loadConfig: vi.fn(),
}));

vi.mock("../../../src/claude-code/config/claude-settings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/claude-code/config/claude-settings.js")>()),
  applyTelemetryEnv: mocks.applyTelemetryEnv,
  readTelemetryEnvSources: mocks.readTelemetryEnvSources,
}));

vi.mock("../../../src/_core/api/health-check.js", () => ({
  checkEndpointHealth: vi.fn().mockResolvedValue({ healthy: true, message: "ok", latencyMs: 1 }),
}));

import { statusCommand } from "../../../src/claude-code/commands/status.js";
import { loadConfig } from "../../../src/claude-code/config/loader.js";
import { maskApiKey } from "../../../src/_core/utils/masking.js";
import { checkEndpointHealth } from "../../../src/_core/api/health-check.js";

const CONFIG: ClaudeCodeConfig = {
  apiKey: "hak_tenant_abc123xyz",
  endpoint: "https://api.revenium.ai",
  email: "dev@revenium.io",
  organizationName: "Revenium",
  productName: "Revenium CLI",
};

const SETTINGS_FILE = "/home/testuser/.claude/settings.json";
const MANAGED_FILE = "C:\\Program Files\\ClaudeCode\\managed-settings.json";
const REGISTRY_POLICY = "HKLM\\SOFTWARE\\Policies\\ClaudeCode\\Settings";
const DEVICE_PROFILE = "/Library/Managed Preferences/com.anthropic.claudecode.plist";
const ENABLED_ENV = {
  CLAUDE_CODE_ENABLE_TELEMETRY: "1",
  OTEL_EXPORTER_OTLP_ENDPOINT: "https://api.revenium.ai/v1/traces",
  OTEL_LOG_TOOL_DETAILS: "1",
};

let output = "";

describe("claude-code statusCommand on a Claude Code configuration", () => {
  beforeEach(() => {
    output = "";
    process.exitCode = 0;
    vi.mocked(loadConfig).mockResolvedValue(CONFIG);
    mocks.applyTelemetryEnv.mockResolvedValue({
      applied: true,
      path: "/home/testuser/.claude/settings.json",
    });
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: {} }],
      effective: { path: SETTINGS_FILE, env: ENABLED_ENV },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
      },
    });
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      output += args.join(" ") + "\n";
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    process.exitCode = 0;
  });

  it("still reports telemetry and skill attribution", async () => {
    await statusCommand();

    expect(output).toContain("Telemetry is enabled for Claude Code");
    expect(output).toContain("Skill attribution:");
  });

  it("never prints the full API key", async () => {
    await statusCommand();

    expect(output).not.toContain(CONFIG.apiKey);
    expect(output).toContain(maskApiKey(CONFIG.apiKey));
  });

  it("still repairs the telemetry settings with --fix", async () => {
    await statusCommand({ fix: true });

    expect(mocks.applyTelemetryEnv).toHaveBeenCalledWith(CONFIG);
    expect(output).toContain("Re-applied the telemetry settings");
  });

  it("exits 0 when the endpoint is healthy", async () => {
    await statusCommand();

    expect(process.exitCode).toBe(0);
  });

  it("exits 1 when the endpoint is unhealthy", async () => {
    vi.mocked(checkEndpointHealth).mockResolvedValueOnce({
      healthy: false,
      message: "fetch failed",
      latencyMs: 1,
    });

    await statusCommand();

    expect(process.exitCode).toBe(1);
  });

  it("exits 1 when the connection check throws", async () => {
    vi.mocked(checkEndpointHealth).mockRejectedValueOnce(new Error("fetch failed"));

    await statusCommand();

    expect(process.exitCode).toBe(1);
  });

  it("exits 1 after repairing the telemetry settings when the endpoint is unhealthy", async () => {
    vi.mocked(checkEndpointHealth).mockResolvedValueOnce({
      healthy: false,
      message: "fetch failed",
      latencyMs: 1,
    });

    await statusCommand({ fix: true });

    expect(mocks.applyTelemetryEnv).toHaveBeenCalledWith(CONFIG);
    expect(output).toContain("Re-applied the telemetry settings");
    expect(process.exitCode).toBe(1);
  });

  it("names the registry policy as the layer that overrides a variable", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [
        { path: MANAGED_FILE, env: { OTEL_LOG_TOOL_DETAILS: "1" } },
        { path: REGISTRY_POLICY, env: { OTEL_LOG_TOOL_DETAILS: "0" } },
      ],
      effective: { path: SETTINGS_FILE, env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0" } },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: REGISTRY_POLICY,
      },
    });

    await statusCommand();

    expect(output).toContain(`${REGISTRY_POLICY} overrides: OTEL_LOG_TOOL_DETAILS`);
    expect(output).not.toContain("managed-settings.json overrides");
    expect(output).not.toContain("Run: revenium-metering setup --no-log-tool-details");
    expect(output).toContain(
      `redacted in live telemetry, withheld from backfill (OTEL_LOG_TOOL_DETAILS=0 in ${REGISTRY_POLICY})`,
    );
  });

  it("reports an unreadable registry policy", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [
        { path: MANAGED_FILE, env: {} },
        { path: REGISTRY_POLICY, env: {}, error: `Invalid JSON in ${REGISTRY_POLICY}` },
      ],
      effective: { path: SETTINGS_FILE, env: ENABLED_ENV },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
      },
    });
    await statusCommand();

    expect(output).toContain(`Could not read ${REGISTRY_POLICY}:`);
    expect(output).toContain(`withheld from backfill (could not read ${REGISTRY_POLICY})`);
  });

  it("does not suggest setup when the organization's policy disables telemetry", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [
        { path: MANAGED_FILE, env: {} },
        { path: REGISTRY_POLICY, env: { CLAUDE_CODE_ENABLE_TELEMETRY: "0" } },
      ],
      effective: {
        path: SETTINGS_FILE,
        env: { ...ENABLED_ENV, CLAUDE_CODE_ENABLE_TELEMETRY: "0" },
      },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: REGISTRY_POLICY,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(`Telemetry is not enabled for Claude Code in ${REGISTRY_POLICY}`);
    expect(output).not.toContain("Run: revenium-metering setup");
  });

  it("suggests setup when the endpoint is what keeps a policy-enabled telemetry off", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [
        { path: MANAGED_FILE, env: {} },
        { path: REGISTRY_POLICY, env: { CLAUDE_CODE_ENABLE_TELEMETRY: "1" } },
      ],
      effective: { path: SETTINGS_FILE, env: { CLAUDE_CODE_ENABLE_TELEMETRY: "1" } },
      origin: { CLAUDE_CODE_ENABLE_TELEMETRY: REGISTRY_POLICY },
    });

    await statusCommand();

    expect(output).toContain(`Telemetry is not enabled for Claude Code in ${SETTINGS_FILE}`);
    expect(output).toContain("Run: revenium-metering setup");
    expect(output).not.toContain(`in ${REGISTRY_POLICY}`);
  });

  it("names managed-settings.json as the layer that overrides a variable", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: { OTEL_LOG_TOOL_DETAILS: "0" } }],
      effective: { path: SETTINGS_FILE, env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0" } },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: MANAGED_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(`${MANAGED_FILE} overrides: OTEL_LOG_TOOL_DETAILS`);
    expect(output).toContain(`(OTEL_LOG_TOOL_DETAILS=0 in ${MANAGED_FILE})`);
  });

  it("reports skill names as kept when the opt-out keeps tool names on", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: {} }],
      effective: {
        path: SETTINGS_FILE,
        env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: "1" },
      },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
        OTEL_LOG_TOOL_NAMES: SETTINGS_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(
      "Skill names: reported in live telemetry from Claude Code 2.1.352, imported by backfill " +
        "(OTEL_LOG_TOOL_NAMES=1)",
    );
    expect(output).not.toContain("redacted");
  });

  it("names managed-settings.json as the source of a tool names opt-in", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: { OTEL_LOG_TOOL_NAMES: "1" } }],
      effective: {
        path: SETTINGS_FILE,
        env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: "1" },
      },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
        OTEL_LOG_TOOL_NAMES: MANAGED_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(
      "Skill names: reported in live telemetry from Claude Code 2.1.352, imported by backfill " +
        `(OTEL_LOG_TOOL_NAMES=1 in ${MANAGED_FILE})`,
    );
  });

  it("does not suggest setup when the organization's policy turns tool names off", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: { OTEL_LOG_TOOL_NAMES: "0" } }],
      effective: {
        path: SETTINGS_FILE,
        env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: "0" },
      },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
        OTEL_LOG_TOOL_NAMES: MANAGED_FILE,
      },
    });

    await statusCommand();

    const lines = output.split("\n");
    const skillNamesLine = lines.findIndex((line) => line.includes("Skill names:"));

    expect(lines[skillNamesLine]).toContain("withheld from backfill (OTEL_LOG_TOOL_DETAILS=0)");
    expect(lines[skillNamesLine + 1]).toContain(
      "(managed by your organization; this CLI never rewrites it)",
    );
    expect(output).not.toContain("Run: revenium-metering setup --no-log-tool-details");
  });

  it("points a legacy opt-out at setup to keep skill names", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: {} }],
      effective: { path: SETTINGS_FILE, env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0" } },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(
      "redacted in live telemetry, withheld from backfill (OTEL_LOG_TOOL_DETAILS=0)",
    );
    expect(output).toContain(
      "Run: revenium-metering setup --no-log-tool-details to keep skill names without tool inputs",
    );
  });

  it("reports an unreadable managed-settings.json and withholds skill names", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: {}, error: "Invalid JSON" }],
      effective: { path: SETTINGS_FILE, env: ENABLED_ENV },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(`Could not read ${MANAGED_FILE}: Invalid JSON`);
    expect(output).toContain(`withheld from backfill (could not read ${MANAGED_FILE})`);
  });

  it("does not point at setup when an unreadable source withholds skill names the developer keeps on", async () => {
    mocks.readTelemetryEnvSources.mockResolvedValue({
      managed: [{ path: MANAGED_FILE, env: {}, error: "Invalid JSON" }],
      effective: {
        path: SETTINGS_FILE,
        env: { ...ENABLED_ENV, OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: "1" },
      },
      origin: {
        CLAUDE_CODE_ENABLE_TELEMETRY: SETTINGS_FILE,
        OTEL_EXPORTER_OTLP_ENDPOINT: SETTINGS_FILE,
        OTEL_LOG_TOOL_DETAILS: SETTINGS_FILE,
        OTEL_LOG_TOOL_NAMES: SETTINGS_FILE,
      },
    });

    await statusCommand();

    expect(output).toContain(
      "Skill names: reported in live telemetry from Claude Code 2.1.352, withheld from backfill " +
        `(could not read ${MANAGED_FILE})`,
    );
    expect(output).not.toContain("Run: revenium-metering setup --no-log-tool-details");
    expect(output).not.toContain("Run: revenium-metering status --fix");
  });

  describe("reading the real settings layers on Linux", () => {
    let configDir = "";
    let managedRoot = "";

    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../src/claude-code/config/claude-settings.js")
      >("../../../src/claude-code/config/claude-settings.js");
      mocks.readTelemetryEnvSources.mockImplementation(actual.readTelemetryEnvSources);
      mocks.platform.mockReturnValue("linux");
      configDir = await mkdtemp(join(tmpdir(), "status-command-"));
      managedRoot = await mkdtemp(join(tmpdir(), "status-command-managed-"));
      mocks.linuxManagedRoot = managedRoot;
      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
    });

    afterEach(async () => {
      mocks.platform.mockReset();
      mocks.linuxManagedRoot = null;
      vi.unstubAllEnvs();
      await rm(configDir, { recursive: true, force: true });
      await rm(managedRoot, { recursive: true, force: true });
    });

    it("names the managed-settings.d drop-in that withholds skill names", async () => {
      const dropIn = "/etc/claude-code/managed-settings.d/10-privacy.json";
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ env: ENABLED_ENV }));
      await mkdir(join(managedRoot, "managed-settings.d"));
      await writeFile(
        join(managedRoot, "managed-settings.d", "10-privacy.json"),
        JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }),
      );

      await statusCommand();

      expect(output).toContain(
        "Skill names: redacted in live telemetry, withheld from backfill " +
          `(OTEL_LOG_TOOL_DETAILS=0 in ${dropIn})`,
      );
      expect(output).toContain(`${dropIn} overrides: OTEL_LOG_TOOL_DETAILS`);
      expect(output).toContain("(managed by your organization; this CLI never rewrites it)");
      expect(output).not.toContain("imported by backfill");
    });
  });

  describe("reading the real settings layers on Windows", () => {
    let configDir = "";

    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../src/claude-code/config/claude-settings.js")
      >("../../../src/claude-code/config/claude-settings.js");
      mocks.readTelemetryEnvSources.mockImplementation(actual.readTelemetryEnvSources);
      mocks.platform.mockReturnValue("win32");
      configDir = await mkdtemp(join(tmpdir(), "status-command-"));
      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
      vi.stubEnv("SystemRoot", "C:\\Windows");
    });

    afterEach(async () => {
      mocks.platform.mockReset();
      mocks.execFile.mockReset();
      vi.unstubAllEnvs();
      await rm(configDir, { recursive: true, force: true });
    });

    it("names the registry policy that overrides the developer's settings", async () => {
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ env: ENABLED_ENV }));
      const policy = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } });
      mocks.execFile.mockImplementation(
        (
          _file: string,
          _args: string[],
          _options: object,
          callback: (error: Error | null, stdout: string, stderr: string) => void,
        ) =>
          callback(
            null,
            `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\ClaudeCode\r\n    Settings    REG_SZ    ${policy}\r\n`,
            "",
          ),
      );

      await statusCommand();

      expect(output).toContain(
        `Telemetry is enabled for Claude Code in ${join(configDir, "settings.json")}`,
      );
      expect(output).toContain(`${REGISTRY_POLICY} overrides: OTEL_LOG_TOOL_DETAILS`);
      expect(output).toContain(
        `redacted in live telemetry, withheld from backfill (OTEL_LOG_TOOL_DETAILS=0 in ${REGISTRY_POLICY})`,
      );
    });
  });

  describe("reading the real settings layers on macOS", () => {
    let configDir = "";

    function answerPlutil(error: Error | null, stdout: string): void {
      mocks.execFile.mockImplementation(
        (
          _file: string,
          _args: string[],
          _options: object,
          callback: (error: Error | null, stdout: string, stderr: string) => void,
        ) => callback(error, stdout, ""),
      );
    }

    beforeEach(async () => {
      const actual = await vi.importActual<
        typeof import("../../../src/claude-code/config/claude-settings.js")
      >("../../../src/claude-code/config/claude-settings.js");
      mocks.readTelemetryEnvSources.mockImplementation(actual.readTelemetryEnvSources);
      mocks.platform.mockReturnValue("darwin");
      mocks.managedPreferences.add(DEVICE_PROFILE);
      configDir = await mkdtemp(join(tmpdir(), "status-command-"));
      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ env: ENABLED_ENV }));
    });

    afterEach(async () => {
      mocks.platform.mockReset();
      mocks.execFile.mockReset();
      mocks.managedPreferences.clear();
      vi.unstubAllEnvs();
      await rm(configDir, { recursive: true, force: true });
    });

    it("names the configuration profile that overrides the developer's settings", async () => {
      answerPlutil(null, JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }));

      await statusCommand();

      expect(output).toContain(`${DEVICE_PROFILE} overrides: OTEL_LOG_TOOL_DETAILS`);
      expect(output).toContain(
        `redacted in live telemetry, withheld from backfill (OTEL_LOG_TOOL_DETAILS=0 in ${DEVICE_PROFILE})`,
      );
    });

    it("reports a configuration profile it cannot read and withholds skill names", async () => {
      answerPlutil(new Error("Command failed: /usr/bin/plutil"), "");

      await statusCommand();

      expect(output).toContain(
        `Skill names: reported in live telemetry, withheld from backfill (could not read ${DEVICE_PROFILE})`,
      );
    });
  });
});
