import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { CopilotConfig } from "../../../src/copilot/types.js";

const mocks = vi.hoisted(() => ({
  checkCopilotAccess: vi.fn(),
}));

vi.mock("../../../src/copilot/config/loader.js", () => ({
  configExists: () => true,
  getConfigPath: () => "/tmp/.revenium/copilot.json",
  loadConfig: vi.fn(),
  findUnknownConfigKeys: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../../src/copilot/core/github-client.js", () => ({
  checkCopilotAccess: mocks.checkCopilotAccess,
}));

vi.mock("../../../src/copilot/core/sync/state-manager.js", () => ({
  loadState: async () => ({
    lastSyncTimestamp: 0,
    lastSyncEventCount: 0,
    totalEventsSynced: 0,
    sentRecords: {},
  }),
}));

vi.mock("../../../src/_core/api/health-check.js", () => ({
  checkEndpointHealth: vi.fn().mockResolvedValue({ healthy: true, message: "ok", latencyMs: 1 }),
}));

import { statusCommand } from "../../../src/copilot/commands/status.js";
import { loadConfig } from "../../../src/copilot/config/loader.js";
import { maskApiKey } from "../../../src/_core/utils/masking.js";
import { checkEndpointHealth } from "../../../src/_core/api/health-check.js";

const GITHUB_TOKEN = "ghp_0123456789abcdef0123";

const CONFIG: CopilotConfig = {
  githubToken: GITHUB_TOKEN,
  githubOrg: "acme",
  reveniumApiKey: "hak_tenant_abc123xyz",
  reveniumEndpoint: "https://api.revenium.ai",
  syncIntervalMs: 300000,
};

let output = "";

describe("copilot statusCommand connectivity", () => {
  beforeEach(() => {
    output = "";
    process.exitCode = 0;
    vi.mocked(loadConfig).mockResolvedValue(CONFIG);
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      output += args.join(" ") + "\n";
    });
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => {
      output += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    process.exitCode = 0;
  });

  it("never prints the full Revenium key or GitHub token", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "connected" });

    await statusCommand();

    for (const secret of [CONFIG.reveniumApiKey, GITHUB_TOKEN]) {
      expect(output).not.toContain(secret);
      expect(output).toContain(maskApiKey(secret));
    }
  });

  it("reports connected when the organization and its metrics both answer", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "connected" });

    await statusCommand();

    expect(output).toContain("GitHub Copilot API connected");
  });

  it("names the organization when it cannot be reached", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "organization-unreachable" });

    await statusCommand();

    expect(output).toContain('GitHub organization "acme" could not be reached with this token');
    expect(output).not.toContain("GitHub Copilot API connected");
  });

  it("flags a credential that reaches the organization but cannot read the metrics", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "metrics-unreadable" });

    await statusCommand();

    expect(output).toContain("GitHub Copilot usage metrics could not be read");
    expect(output).toContain("Copilot usage metrics policy is enabled");
    expect(output).not.toContain("GitHub Copilot API connected");
  });

  it("prints the underlying error when the probe fails for another reason", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({
      status: "failed",
      message: "GitHub API error: 503 Service Unavailable",
    });

    await statusCommand();

    expect(output).toContain("GitHub Copilot API error: GitHub API error: 503 Service Unavailable");
    expect(output).not.toContain("could not be reached with this token");
  });

  it("exits 0 when GitHub and Revenium both answer", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "connected" });

    await statusCommand();

    expect(process.exitCode).toBe(0);
  });

  it.each([
    { status: "organization-unreachable" },
    { status: "metrics-unreadable" },
    { status: "failed", message: "GitHub API error: 503 Service Unavailable" },
  ])("exits 1 when the GitHub check reports $status while Revenium is healthy", async (access) => {
    mocks.checkCopilotAccess.mockResolvedValue(access);

    await statusCommand();

    expect(output).toContain("Revenium API healthy");
    expect(process.exitCode).toBe(1);
  });

  it("exits 1 when the Revenium API is unhealthy", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "connected" });
    vi.mocked(checkEndpointHealth).mockResolvedValueOnce({
      healthy: false,
      message: "fetch failed",
      latencyMs: 1,
    });

    await statusCommand();

    expect(output).toContain("Revenium API unhealthy: fetch failed");
    expect(process.exitCode).toBe(1);
  });

  it("exits 1 when the Revenium connection check throws", async () => {
    mocks.checkCopilotAccess.mockResolvedValue({ status: "connected" });
    vi.mocked(checkEndpointHealth).mockRejectedValueOnce(new Error("fetch failed"));

    await statusCommand();

    expect(output).toContain("Revenium API error: fetch failed");
    expect(process.exitCode).toBe(1);
  });
});
