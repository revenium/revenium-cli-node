import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../../src/gemini-cli/config/loader.js", () => ({
  loadConfig: vi.fn(),
  configExists: vi.fn().mockReturnValue(true),
  getConfigPath: vi.fn().mockReturnValue("/tmp/.gemini/revenium.env"),
}));

vi.mock("../../../src/_core/shell/profile-updater.js", () => ({
  isProfileConfigured: vi.fn(),
}));

vi.mock("../../../src/_core/api/health-check.js", () => ({
  checkEndpointHealth: vi.fn().mockResolvedValue({ healthy: true, message: "ok", latencyMs: 1 }),
}));

import { statusCommand } from "../../../src/gemini-cli/commands/status.js";
import { loadConfig } from "../../../src/gemini-cli/config/loader.js";
import { isProfileConfigured } from "../../../src/_core/shell/profile-updater.js";
import { SHELL_PROFILE_MARKER } from "../../../src/gemini-cli/constants.js";
import { maskApiKey } from "../../../src/_core/utils/masking.js";
import { checkEndpointHealth } from "../../../src/_core/api/health-check.js";

const baseConfig = {
  apiKey: "hak_testkey123",
  endpoint: "https://api.revenium.ai",
  legacy: false,
};

let logged: string[];

describe("statusCommand", () => {
  beforeEach(() => {
    logged = [];
    process.exitCode = 0;
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logged.push(args.join(" "));
    });
    vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    vi.mocked(isProfileConfigured).mockResolvedValue(true);
    vi.mocked(loadConfig).mockResolvedValue(baseConfig);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    process.exitCode = 0;
  });

  it("warns that a pre-change configuration carries the key as a resource attribute", async () => {
    vi.mocked(loadConfig).mockResolvedValue({ ...baseConfig, legacy: true });

    await statusCommand();

    expect(logged.join("\n")).toContain("Configuration is outdated");
  });

  it("stays silent about outdated configuration once the key is a header", async () => {
    await statusCommand();

    expect(logged.join("\n")).not.toContain("Configuration is outdated");
  });

  it("never prints the full API key", async () => {
    await statusCommand();

    const output = logged.join("\n");
    expect(output).not.toContain(baseConfig.apiKey);
    expect(output).toContain(maskApiKey(baseConfig.apiKey));
  });

  it("checks the profile for the wrapper launcher rather than the loaded environment", async () => {
    await statusCommand();

    expect(isProfileConfigured).toHaveBeenCalledWith(
      SHELL_PROFILE_MARKER,
      "revenium-gemini run --",
    );
  });

  it("tells the user to run setup when the wrapper is missing from the profile", async () => {
    vi.mocked(isProfileConfigured).mockResolvedValue(false);

    await statusCommand();

    const output = logged.join("\n");
    expect(output).toContain("Gemini wrapper is not installed in the shell profile");
    expect(output).not.toContain("source ");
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
});
