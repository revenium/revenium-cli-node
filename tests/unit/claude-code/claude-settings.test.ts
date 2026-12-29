import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const renameState = vi.hoisted(() => ({ failing: false }));
const managedState = vi.hoisted(() => ({
  content: null as string | null,
  dropInDir: null as string | null,
  dropInError: null as NodeJS.ErrnoException | null,
}));
const osMocks = vi.hoisted(() => ({
  platform: vi.fn<() => NodeJS.Platform | undefined>(),
  username: vi.fn<() => string>(),
}));
const childProcessMocks = vi.hoisted(() => ({ execFile: vi.fn() }));
const managedPreferencesState = vi.hoisted(() => ({
  present: new Set<string>(),
  denied: new Set<string>(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    default: actual,
    platform: () => osMocks.platform() ?? "linux",
    userInfo: () => ({ username: osMocks.username() }),
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, default: actual, execFile: childProcessMocks.execFile };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const notFound = () => Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  return {
    ...actual,
    default: actual,
    rename: (...args: Parameters<typeof actual.rename>) =>
      renameState.failing ? Promise.reject(new Error("rename failed")) : actual.rename(...args),
    readdir: (...args: Parameters<typeof actual.readdir>) => {
      if (!String(args[0]).endsWith("managed-settings.d")) return actual.readdir(...args);
      if (managedState.dropInError) return Promise.reject(managedState.dropInError);
      if (managedState.dropInDir === null) return Promise.reject(notFound());
      return actual.readdir(managedState.dropInDir, args[1]).then((entries) => entries.reverse());
    },
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const dropIn = /managed-settings\.d[\\/]([^\\/]+)$/.exec(String(args[0]));
      if (dropIn && managedState.dropInDir !== null) {
        return actual.readFile(`${managedState.dropInDir}/${dropIn[1]}`, args[1]);
      }
      if (!String(args[0]).endsWith("managed-settings.json")) return actual.readFile(...args);
      if (managedState.content !== null) return Promise.resolve(managedState.content);
      return Promise.reject(notFound());
    },
    access: (...args: Parameters<typeof actual.access>) => {
      const path = String(args[0]);
      if (!path.startsWith("/Library/Managed Preferences/")) return actual.access(...args);
      if (managedPreferencesState.denied.has(path)) {
        return Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" }));
      }
      if (managedPreferencesState.present.has(path)) return Promise.resolve();
      return Promise.reject(notFound());
    },
  };
});
import {
  applyTelemetryEnv,
  readTelemetryEnv,
  readTelemetryEnvSources,
  resolveSkillNames,
  resolveSkillNamesFrom,
  getClaudeSettingsPath,
  getManagedSettingsPath,
} from "../../../src/claude-code/config/claude-settings.js";
import type { ClaudeCodeConfig } from "../../../src/claude-code/config/loader.js";

const config: ClaudeCodeConfig = {
  apiKey: "hak_testkey123",
  endpoint: "https://api.revenium.ai",
  email: "user@example.com",
  teamId: "teamHash123",
};

let configDir = "";

type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;

function settingsPath(): string {
  return getClaudeSettingsPath();
}

async function readSettingsFile(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(settingsPath(), "utf-8"));
}

async function dropInFixtureDir(): Promise<string> {
  managedState.dropInDir ??= await mkdtemp(join(tmpdir(), "managed-settings-d-"));
  return managedState.dropInDir;
}

async function writeDropIn(name: string, content: string): Promise<void> {
  await writeFile(join(await dropInFixtureDir(), name), content);
}

function settingsWithEnv(env: Record<string, string>): string {
  return JSON.stringify({ env });
}

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), "claude-settings-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
});

afterEach(async () => {
  renameState.failing = false;
  managedState.content = null;
  if (managedState.dropInDir !== null) {
    await rm(managedState.dropInDir, { recursive: true, force: true });
  }
  managedState.dropInDir = null;
  managedState.dropInError = null;
  managedPreferencesState.present.clear();
  managedPreferencesState.denied.clear();
  vi.unstubAllEnvs();
  await rm(configDir, { recursive: true, force: true });
});

describe("applyTelemetryEnv", () => {
  it("creates settings.json with every telemetry variable scoped to Claude Code", async () => {
    const result = await applyTelemetryEnv(config);

    expect(result.applied).toBe(true);
    const env = (await readSettingsFile()).env as Record<string, string>;
    expect(env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe("1");
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("https://api.revenium.ai/meter/v2/otlp");
    expect(env.OTEL_EXPORTER_OTLP_HEADERS).toBe("x-api-key=hak_testkey123");
    expect(env.OTEL_EXPORTER_OTLP_PROTOCOL).toBe("http/json");
    expect(env.OTEL_LOGS_EXPORTER).toBe("otlp");
    expect(env.OTEL_LOG_TOOL_DETAILS).toBe("1");
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toContain("user.email=user@example.com");
  });

  it("preserves unrelated settings and unrelated env entries", async () => {
    await writeFile(
      settingsPath(),
      JSON.stringify({
        model: "opus",
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
        env: { MY_OWN_VAR: "keep-me" },
      }),
    );

    await applyTelemetryEnv(config);

    const settings = await readSettingsFile();
    expect(settings.model).toBe("opus");
    expect(settings.hooks).toEqual({
      SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }],
    });
    expect((settings.env as Record<string, string>).MY_OWN_VAR).toBe("keep-me");
  });

  it("drops a telemetry variable that is no longer configured", async () => {
    await applyTelemetryEnv({ ...config, teamId: "teamHash123" });
    expect((await readSettingsFile()).env).toHaveProperty("REVENIUM_TEAM_ID");

    await applyTelemetryEnv({ ...config, teamId: undefined });
    expect((await readSettingsFile()).env).not.toHaveProperty("REVENIUM_TEAM_ID");
  });

  it("drops a stale tool names opt-in when a legacy opt-out config is re-applied", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_NAMES: "1" } }));

    await applyTelemetryEnv({ ...config, logToolDetails: false });

    const env = (await readSettingsFile()).env as Record<string, string>;
    expect(env).not.toHaveProperty("OTEL_LOG_TOOL_NAMES");
    expect(env.OTEL_LOG_TOOL_DETAILS).toBe("0");
  });

  it("backs up the previous settings before overwriting them", async () => {
    await writeFile(settingsPath(), JSON.stringify({ model: "opus" }));

    await applyTelemetryEnv(config);

    const backups = (await readdir(configDir)).filter((name) =>
      name.startsWith("settings.json.revenium-backup-"),
    );
    expect(backups).toHaveLength(1);
  });

  it("keeps the API key out of a world-readable file", async () => {
    await applyTelemetryEnv(config);

    const mode = (await stat(settingsPath())).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("creates a missing configuration directory private to the owner", async () => {
    const createdDir = join(configDir, "created");
    vi.stubEnv("CLAUDE_CONFIG_DIR", createdDir);

    await applyTelemetryEnv(config);

    const mode = (await stat(createdDir)).mode & 0o777;
    expect(mode).toBe(0o700);
  });

  it("restricts the permissions of a backup taken from a world-readable file", async () => {
    await writeFile(settingsPath(), JSON.stringify({ model: "opus" }));
    await chmod(settingsPath(), 0o644);

    await applyTelemetryEnv(config);

    const backup = (await readdir(configDir)).find((name) =>
      name.startsWith("settings.json.revenium-backup-"),
    );
    const mode = (await stat(join(configDir, backup as string))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("reports an unparseable settings file and leaves it untouched", async () => {
    await writeFile(settingsPath(), "{ not json");

    const result = await applyTelemetryEnv(config);

    expect(result.applied).toBe(false);
    expect(result.error).toContain("Invalid JSON");
    expect(await readFile(settingsPath(), "utf-8")).toBe("{ not json");
  });

  it("leaves the original file intact when the write fails", async () => {
    const original = JSON.stringify({ model: "opus" });
    await writeFile(settingsPath(), original);
    renameState.failing = true;

    const result = await applyTelemetryEnv(config);

    expect(result.applied).toBe(false);
    expect(await readFile(settingsPath(), "utf-8")).toBe(original);
    expect((await readdir(configDir)).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("keeps only the most recent backups", async () => {
    await writeFile(settingsPath(), JSON.stringify({ model: "opus" }));
    for (let i = 1; i <= 7; i++) {
      await writeFile(
        join(configDir, `settings.json.revenium-backup-2026-01-0${i}T00-00-00-000Z`),
        "{}",
      );
    }

    await applyTelemetryEnv(config);

    const backups = (await readdir(configDir)).filter((name) =>
      name.startsWith("settings.json.revenium-backup-"),
    );
    expect(backups).toHaveLength(5);
  });
});

describe("readTelemetryEnv", () => {
  it("returns only the telemetry variables this CLI owns", async () => {
    await writeFile(
      settingsPath(),
      JSON.stringify({ env: { MY_OWN_VAR: "keep-me", OTEL_LOG_TOOL_DETAILS: "0" } }),
    );

    const report = await readTelemetryEnv(settingsPath());

    expect(report.env).toEqual({ OTEL_LOG_TOOL_DETAILS: "0" });
  });

  it("reads a missing file as no telemetry rather than an error", async () => {
    const report = await readTelemetryEnv(settingsPath());

    expect(report.env).toEqual({});
    expect(report.error).toBeUndefined();
  });

  it("reports an unparseable settings file", async () => {
    await writeFile(settingsPath(), "{ not json");

    const report = await readTelemetryEnv(settingsPath());

    expect(report.error).toContain("Invalid JSON");
  });
});

describe("resolveSkillNames", () => {
  it("honours an opt-out written straight into Claude Code's settings", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }));

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("honours an opt-in written straight into Claude Code's settings", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }));

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("honours the organization's managed opt-out over the developer's own opt-in", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }));
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } });

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("falls back to the Revenium configuration when Claude Code's settings say nothing", async () => {
    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
    expect(await resolveSkillNames({ ...config, logToolDetails: undefined })).toEqual({
      value: undefined,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("withholds skill names when the developer's settings cannot be parsed", async () => {
    await writeFile(settingsPath(), "{ not json");

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
      unreadablePath: settingsPath(),
    });
  });

  it("withholds skill names when the managed settings cannot be parsed", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }));
    managedState.content = "{ not json";

    const resolved = await resolveSkillNames({ ...config, logToolDetails: true });

    expect(resolved.value).toBe(false);
    expect(resolved.unreadablePath).toContain("managed-settings.json");
  });

  it("releases skill names when the tool details opt-out keeps tool names on", async () => {
    await writeFile(
      settingsPath(),
      JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: "1" } }),
    );

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_NAMES",
    });
  });

  it.each(["", "true", "0"])(
    "keeps withholding skill names when the opt-out carries OTEL_LOG_TOOL_NAMES=%j",
    async (names) => {
      await writeFile(
        settingsPath(),
        JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0", OTEL_LOG_TOOL_NAMES: names } }),
      );

      expect(await resolveSkillNames({ ...config, logToolNames: true })).toEqual({
        value: false,
        decidingKey: "OTEL_LOG_TOOL_DETAILS",
      });
    },
  );

  it("releases skill names when the developer keeps tool names on under a managed opt-out", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_NAMES: "1" } }));
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } });

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_NAMES",
    });
  });

  it("withholds skill names when a source is unreadable even if another keeps tool names on", async () => {
    await writeFile(settingsPath(), "{ not json");
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_NAMES: "1" } });

    expect(await resolveSkillNames({ ...config, logToolNames: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_NAMES",
      unreadablePath: settingsPath(),
    });
  });

  it("falls back to the configured tool names opt-in when Claude Code's settings say nothing", async () => {
    expect(
      await resolveSkillNames({ ...config, logToolDetails: false, logToolNames: true }),
    ).toEqual({ value: true, decidingKey: "OTEL_LOG_TOOL_NAMES" });
  });

  it("honours tool names turned off in Claude Code's settings over the configured opt-in", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_NAMES: "0" } }));

    expect(
      await resolveSkillNames({ ...config, logToolDetails: false, logToolNames: true }),
    ).toEqual({ value: false, decidingKey: "OTEL_LOG_TOOL_DETAILS" });
  });

  it("honours an organization's tool names opt-out on a configuration that predates both flags", async () => {
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_NAMES: "0" } });

    expect(await resolveSkillNames(config)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_NAMES",
    });
  });
});

describe("managed-settings.d drop-ins", () => {
  const dropInDir = "/etc/claude-code/managed-settings.d";

  it("withholds skill names when a managed-settings.d drop-in sets OTEL_LOG_TOOL_DETAILS=0", async () => {
    await writeDropIn("10-privacy.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "0" }));

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("applies drop-ins in name order over managed-settings.json and ignores hidden and non-json entries", async () => {
    managedState.content = settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" });
    await writeDropIn("20-b.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "0" }));
    await writeDropIn("10-a.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" }));
    await writeDropIn("linked.txt", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" }));
    await symlink("linked.txt", join(await dropInFixtureDir(), "15-link.json"));
    await writeDropIn(".30-hidden.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" }));
    await writeDropIn("40-notes.txt", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" }));
    await mkdir(join(await dropInFixtureDir(), "50-folder.json"));

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env.OTEL_LOG_TOOL_DETAILS).toBe("0");
    expect(sources.origin.OTEL_LOG_TOOL_DETAILS).toBe(`${dropInDir}/20-b.json`);
    expect(sources.managed.map((report) => report.path)).toEqual([
      "/etc/claude-code/managed-settings.json",
      `${dropInDir}/10-a.json`,
      `${dropInDir}/15-link.json`,
      `${dropInDir}/20-b.json`,
    ]);
  });

  it("merges the telemetry unit across managed-settings.json and its drop-ins", async () => {
    await writeFile(settingsPath(), settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "1" }));
    managedState.content = settingsWithEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector" });
    await writeDropIn("10-privacy.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "0" }));

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env).toEqual({
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector",
      OTEL_LOG_TOOL_DETAILS: "0",
    });
  });

  it("withholds skill names when a drop-in is not valid JSON", async () => {
    await writeDropIn("10-bad.json", "{ not json");

    const resolved = await resolveSkillNames({ ...config, logToolDetails: true });

    expect(resolved.value).toBe(false);
    expect(resolved.unreadablePath).toBe(`${dropInDir}/10-bad.json`);
  });

  it("withholds skill names when a drop-in symlink points to a missing file", async () => {
    await symlink("missing-policy.json", join(await dropInFixtureDir(), "10-privacy.json"));

    const resolved = await resolveSkillNames({ ...config, logToolDetails: true });

    expect(resolved.value).toBe(false);
    expect(resolved.unreadablePath).toBe(`${dropInDir}/10-privacy.json`);
  });

  it("withholds skill names when managed-settings.d cannot be listed", async () => {
    managedState.dropInError = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });

    const resolved = await resolveSkillNames({ ...config, logToolDetails: true });

    expect(resolved.value).toBe(false);
    expect(resolved.unreadablePath).toBe(dropInDir);
  });
});

describe("registry policy on Windows", () => {
  const policiesKey = "HKLM\\SOFTWARE\\Policies";
  const policyKey = `${policiesKey}\\ClaudeCode`;
  const registryLabel = `${policyKey}\\Settings`;
  const valueQuery = `${policyKey} /v Settings`;
  const notFound = Object.assign(new Error("Command failed"), { code: 1 });

  type RegistryAnswer = [error: Error | null, stdout: string];

  function registryOutput(type: string, data: string): string {
    return `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\ClaudeCode\r\n    Settings    ${type}    ${data}\r\n\r\n`;
  }

  function policiesListing(...subkeys: string[]): string {
    const lines = subkeys.map((subkey) => `HKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\${subkey}`);
    return `\r\n${lines.join("\r\n")}\r\n`;
  }

  function answerRegistry(answers: Record<string, RegistryAnswer>): void {
    childProcessMocks.execFile.mockImplementation(
      (_file: string, args: string[], _options: object, callback: ExecFileCallback) => {
        const [error, stdout] = answers[args.slice(1).join(" ")];
        callback(error, stdout, "");
      },
    );
  }

  function answerRegistryQuery(error: Error | null, stdout: string): void {
    answerRegistry({ [valueQuery]: [error, stdout] });
  }

  function registryQueries(): string[] {
    return childProcessMocks.execFile.mock.calls.map(([, args]) =>
      (args as string[]).slice(1).join(" "),
    );
  }

  beforeEach(() => {
    osMocks.platform.mockReturnValue("win32");
    vi.stubEnv("SystemRoot", "C:\\Windows");
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } });
  });

  afterEach(() => {
    osMocks.platform.mockReset();
    childProcessMocks.execFile.mockReset();
  });

  it("honours the HKLM registry policy over managed-settings.json", async () => {
    answerRegistryQuery(null, registryOutput("REG_SZ", '{"env":{"OTEL_LOG_TOOL_DETAILS":"0"}}'));

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("queries reg.exe read-only at its absolute path", async () => {
    answerRegistryQuery(null, registryOutput("REG_SZ", "{}"));

    await resolveSkillNames(config);

    expect(childProcessMocks.execFile).toHaveBeenCalledWith(
      "C:\\Windows\\System32\\reg.exe",
      ["query", policyKey, "/v", "Settings"],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    );
  });

  it("falls back to the default Windows directory when SystemRoot is unset", async () => {
    vi.stubEnv("SystemRoot", undefined);
    answerRegistryQuery(null, registryOutput("REG_SZ", "{}"));

    await resolveSkillNames(config);

    expect(childProcessMocks.execFile).toHaveBeenCalledWith(
      "C:\\Windows\\System32\\reg.exe",
      expect.any(Array),
      expect.any(Object),
      expect.any(Function),
    );
  });

  it("treats a policy key that does not exist as no policy", async () => {
    answerRegistry({
      [valueQuery]: [notFound, ""],
      [policiesKey]: [null, policiesListing("Microsoft", "Google")],
    });

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
    expect(registryQueries()).toEqual([valueQuery, policiesKey]);
  });

  it("treats a readable policy key without a Settings value as no policy", async () => {
    answerRegistry({
      [valueQuery]: [notFound, ""],
      [policiesKey]: [null, policiesListing("Microsoft", "ClaudeCode")],
      [policyKey]: [null, "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Policies\\ClaudeCode\r\n"],
    });

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
    expect(registryQueries()).toEqual([valueQuery, policiesKey, policyKey]);
  });

  it.each([
    [
      "the policy key exists but cannot be read",
      { [policiesKey]: [null, policiesListing("ClaudeCode")], [policyKey]: [notFound, ""] },
    ],
    ["the policies key cannot be listed", { [policiesKey]: [notFound, ""] }],
  ] satisfies [string, Record<string, RegistryAnswer>][])(
    "withholds skill names when %s",
    async (_reason, answers) => {
      answerRegistry({ [valueQuery]: [notFound, ""], ...answers });

      expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
        value: false,
        decidingKey: "OTEL_LOG_TOOL_DETAILS",
        unreadablePath: registryLabel,
      });
    },
  );

  it("parses a JSON document spread over several lines", async () => {
    answerRegistryQuery(
      null,
      registryOutput("REG_SZ", '{\r\n  "env": {\r\n    "OTEL_LOG_TOOL_DETAILS": "0"\r\n  }\r\n}'),
    );

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("says a registry query timed out", async () => {
    answerRegistryQuery(Object.assign(new Error("Command failed"), { killed: true }), "");

    const sources = await readTelemetryEnvSources();

    expect(sources.managed[1].error).toBe("reg.exe query failed: reg.exe timed out after 5000 ms");
  });

  it("parses a REG_EXPAND_SZ value", async () => {
    answerRegistryQuery(
      null,
      registryOutput("REG_EXPAND_SZ", '{"env":{"OTEL_LOG_TOOL_DETAILS":"0"}}'),
    );

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it.each([
    ["reg.exe cannot be spawned", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }), ""],
    ["the value is not valid JSON", null, registryOutput("REG_SZ", "{ not json")],
    ["the value is not a string", null, registryOutput("REG_DWORD", "0x0")],
  ])(
    "withholds skill names when the registry policy cannot be read because %s",
    async (_reason, error, stdout) => {
      answerRegistryQuery(error, stdout);

      expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
        value: false,
        decidingKey: "OTEL_LOG_TOOL_DETAILS",
        unreadablePath: registryLabel,
      });
    },
  );

  it("attributes each variable to the source that wins", async () => {
    await writeFile(
      settingsPath(),
      JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOG_TOOL_DETAILS: "1" } }),
    );
    answerRegistryQuery(null, registryOutput("REG_SZ", '{"env":{"OTEL_LOG_TOOL_DETAILS":"0"}}'));

    const sources = await readTelemetryEnvSources();

    expect(sources.origin).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: settingsPath(),
      OTEL_LOG_TOOL_DETAILS: registryLabel,
    });
    expect(sources.effective.env.OTEL_LOG_TOOL_DETAILS).toBe("0");
  });

  it("keeps a variable only managed-settings.json sets when the registry sets another", async () => {
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } });
    answerRegistryQuery(
      null,
      registryOutput("REG_SZ", '{"env":{"CLAUDE_CODE_ENABLE_TELEMETRY":"1"}}'),
    );

    const sources = await readTelemetryEnvSources();

    expect(sources.origin).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: registryLabel,
      OTEL_LOG_TOOL_DETAILS: expect.stringContaining("managed-settings.json"),
    });
    expect(sources.effective.env).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_LOG_TOOL_DETAILS: "0",
    });
  });

  it("takes the OTLP exporter and log toggles as one unit from the highest managed source", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }));
    managedState.content = JSON.stringify({
      env: { OTEL_LOG_TOOL_DETAILS: "1", CLAUDE_CODE_ENABLE_TELEMETRY: "1" },
    });
    answerRegistryQuery(
      null,
      registryOutput("REG_SZ", '{"env":{"OTEL_EXPORTER_OTLP_ENDPOINT":"https://collector"}}'),
    );

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env).toEqual({
      OTEL_LOG_TOOL_DETAILS: "0",
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector",
    });
    expect(sources.origin).toEqual({
      OTEL_LOG_TOOL_DETAILS: settingsPath(),
      CLAUDE_CODE_ENABLE_TELEMETRY: expect.stringContaining("managed-settings.json"),
      OTEL_EXPORTER_OTLP_ENDPOINT: registryLabel,
    });
    expect(resolveSkillNamesFrom({ ...config, logToolDetails: true }, sources)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("lets a registry policy claim the unit through a variable this CLI does not write", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }));
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } });
    answerRegistryQuery(
      null,
      registryOutput("REG_SZ", '{"env":{"OTEL_EXPORTER_OTLP_LOGS_ENDPOINT":"https://collector"}}'),
    );

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env).toEqual({ OTEL_LOG_TOOL_DETAILS: "0" });
    expect(sources.origin).toEqual({ OTEL_LOG_TOOL_DETAILS: settingsPath() });
    expect(resolveSkillNamesFrom({ ...config, logToolDetails: true }, sources)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("ranks drop-ins between managed-settings.json and the registry policy", async () => {
    await writeDropIn("10-privacy.json", settingsWithEnv({ OTEL_LOG_TOOL_DETAILS: "0" }));
    answerRegistryQuery(null, registryOutput("REG_SZ", '{"env":{"OTEL_LOG_TOOL_DETAILS":"1"}}'));

    const sources = await readTelemetryEnvSources();

    expect(sources.managed.map((report) => report.path)).toEqual([
      "C:\\Program Files\\ClaudeCode\\managed-settings.json",
      "C:\\Program Files\\ClaudeCode\\managed-settings.d\\10-privacy.json",
      registryLabel,
    ]);
    expect(sources.origin.OTEL_LOG_TOOL_DETAILS).toBe(registryLabel);
    expect(sources.effective.env.OTEL_LOG_TOOL_DETAILS).toBe("1");
  });

  it("never queries the registry outside Windows", async () => {
    osMocks.platform.mockReturnValue("darwin");

    const sources = await readTelemetryEnvSources();

    expect(childProcessMocks.execFile).not.toHaveBeenCalled();
    expect(sources.managed.map((report) => report.path)).toEqual([
      "/Library/Application Support/ClaudeCode/managed-settings.json",
    ]);
  });
});

describe("managed preferences on macOS", () => {
  const devicePlist = "/Library/Managed Preferences/com.anthropic.claudecode.plist";
  const userPlist = "/Library/Managed Preferences/testuser/com.anthropic.claudecode.plist";

  function answerPlutil(error: Error | null, stdout: string): void {
    childProcessMocks.execFile.mockImplementation(
      (_file: string, _args: string[], _options: object, callback: ExecFileCallback) =>
        callback(error, stdout, ""),
    );
  }

  beforeEach(() => {
    osMocks.platform.mockReturnValue("darwin");
    osMocks.username.mockReturnValue("testuser");
  });

  afterEach(() => {
    osMocks.platform.mockReset();
    osMocks.username.mockReset();
    childProcessMocks.execFile.mockReset();
  });

  it("honours the managed preferences opt-out with no managed-settings.json", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"OTEL_LOG_TOOL_DETAILS":"0"}}');

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("converts the plist with /usr/bin/plutil read-only and never queries the registry", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, "{}");

    await resolveSkillNames(config);

    expect(childProcessMocks.execFile.mock.calls.map(([file]) => file)).toEqual([
      "/usr/bin/plutil",
    ]);
    expect(childProcessMocks.execFile).toHaveBeenCalledWith(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", "--", devicePlist],
      expect.any(Object),
      expect.any(Function),
    );
  });

  it("reads plist integers as the strings Claude Code sees", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"CLAUDE_CODE_ENABLE_TELEMETRY":1,"OTEL_LOG_TOOL_DETAILS":0}}');

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env).toEqual({
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_LOG_TOOL_DETAILS: "0",
    });
  });

  it("reads a plist boolean true as the enabled value Claude Code sees", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"OTEL_LOG_TOOL_DETAILS":true}}');

    expect(await resolveSkillNames({ ...config, logToolDetails: false })).toEqual({
      value: true,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("honours the managed preferences over managed-settings.json and attributes the variable to the plist", async () => {
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } });
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"OTEL_LOG_TOOL_DETAILS":"0"}}');

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env.OTEL_LOG_TOOL_DETAILS).toBe("0");
    expect(sources.origin.OTEL_LOG_TOOL_DETAILS).toBe(devicePlist);
  });

  it("reads the per-user managed preferences before the device-level ones", async () => {
    managedPreferencesState.present.add(userPlist);
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, "{}");

    const sources = await readTelemetryEnvSources();

    expect(childProcessMocks.execFile).toHaveBeenCalledTimes(1);
    expect(childProcessMocks.execFile).toHaveBeenCalledWith(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", "--", userPlist],
      expect.any(Object),
      expect.any(Function),
    );
    expect(sources.managed.map((report) => report.path)).toEqual([
      getManagedSettingsPath(),
      userPlist,
    ]);
  });

  it("reads only the device-level managed preferences when the username lookup fails", async () => {
    osMocks.username.mockImplementation(() => {
      throw new Error("ENOENT: no passwd entry");
    });
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, "{}");

    const sources = await readTelemetryEnvSources();

    expect(sources.managed.map((report) => report.path)).toEqual([
      getManagedSettingsPath(),
      devicePlist,
    ]);
  });

  it("withholds skill names when plutil cannot convert the plist", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(new Error("Command failed: /usr/bin/plutil"), "");

    const sources = await readTelemetryEnvSources();

    expect(sources.managed[1].error).toMatch(/^plutil -convert json failed: /);
    expect(resolveSkillNamesFrom({ ...config, logToolDetails: true }, sources)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
      unreadablePath: devicePlist,
    });
  });

  it("says plutil timed out", async () => {
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(Object.assign(new Error("Command failed"), { killed: true }), "");

    const sources = await readTelemetryEnvSources();

    expect(sources.managed[1].error).toBe(
      "plutil -convert json failed: plutil timed out after 5000 ms",
    );
  });

  it("reports a managed preferences plist it cannot access", async () => {
    managedPreferencesState.denied.add(devicePlist);
    answerPlutil(
      new Error(`Command failed: /usr/bin/plutil\n${devicePlist}: Permission denied`),
      "",
    );

    const sources = await readTelemetryEnvSources();

    expect(sources.managed[1].path).toBe(devicePlist);
    expect(sources.managed[1].error).toMatch(/^plutil -convert json failed: .*Permission denied/s);
  });

  it("keeps the managed-settings.json opt-out under a configuration profile, as Claude Code unions managed env per variable", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "1" } }));
    managedState.content = JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } });
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(
      null,
      '{"permissions":{"deny":["WebFetch"]},"env":{"CLAUDE_CODE_ENABLE_TELEMETRY":"1"}}',
    );

    const sources = await readTelemetryEnvSources();

    expect(sources.managed.map((report) => report.path)).toEqual([
      getManagedSettingsPath(),
      devicePlist,
    ]);
    expect(sources.origin.OTEL_LOG_TOOL_DETAILS).toBe(getManagedSettingsPath());
    expect(resolveSkillNamesFrom(config, sources)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });

  it("withholds skill names when managed-settings.json cannot be read under a configuration profile", async () => {
    managedState.content = "{not json";
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"CLAUDE_CODE_ENABLE_TELEMETRY":"1"}}');

    expect(await resolveSkillNames({ ...config, logToolDetails: true })).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
      unreadablePath: getManagedSettingsPath(),
    });
  });

  it("takes the OTLP exporter and log toggles as one unit from the configuration profile", async () => {
    await writeFile(settingsPath(), JSON.stringify({ env: { OTEL_LOG_TOOL_DETAILS: "0" } }));
    managedState.content = JSON.stringify({
      env: { OTEL_LOG_TOOL_DETAILS: "1", CLAUDE_CODE_ENABLE_TELEMETRY: "1" },
    });
    managedPreferencesState.present.add(devicePlist);
    answerPlutil(null, '{"env":{"OTEL_EXPORTER_OTLP_ENDPOINT":"https://collector"}}');

    const sources = await readTelemetryEnvSources();

    expect(sources.effective.env).toEqual({
      OTEL_LOG_TOOL_DETAILS: "0",
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector",
    });
    expect(sources.origin).toEqual({
      OTEL_LOG_TOOL_DETAILS: settingsPath(),
      CLAUDE_CODE_ENABLE_TELEMETRY: getManagedSettingsPath(),
      OTEL_EXPORTER_OTLP_ENDPOINT: devicePlist,
    });
    expect(resolveSkillNamesFrom({ ...config, logToolDetails: true }, sources)).toEqual({
      value: false,
      decidingKey: "OTEL_LOG_TOOL_DETAILS",
    });
  });
});
