import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ClaudeCodeConfig } from "../../../src/claude-code/config/loader.js";

const mocks = vi.hoisted(() => ({
  applyTelemetryEnv: vi.fn(),
  readTelemetryEnvSources: vi.fn(),
  resolveLogToolDetails: vi.fn(),
}));

vi.mock("../../../src/claude-code/config/loader.js", () => ({
  configExists: () => true,
  getConfigPath: () => "/home/testuser/.claude/revenium.env",
  loadConfig: vi.fn(),
}));

vi.mock("../../../src/claude-code/config/claude-settings.js", () => ({
  applyTelemetryEnv: mocks.applyTelemetryEnv,
  readTelemetryEnvSources: mocks.readTelemetryEnvSources,
  resolveLogToolDetails: mocks.resolveLogToolDetails,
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
      managed: { path: "/managed-settings.json", env: {} },
      effective: {
        path: "/home/testuser/.claude/settings.json",
        env: {
          CLAUDE_CODE_ENABLE_TELEMETRY: "1",
          OTEL_EXPORTER_OTLP_ENDPOINT: "https://api.revenium.ai/v1/traces",
          OTEL_LOG_TOOL_DETAILS: "1",
        },
      },
    });
    mocks.resolveLogToolDetails.mockResolvedValue({ value: true });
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
});
