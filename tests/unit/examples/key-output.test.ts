import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { format } from "node:util";
import { runsOfFourFound } from "../../helpers/key-leaks.js";

vi.mock("dotenv/config", () => ({}));

const KEY_PREFIX = ["rev", "mk", ""].join("_");
const FAKE_KEY = KEY_PREFIX + ["q7Zj2Xw9", "v4Nk8Rt3"].join("");
const BADLY_PASTED_KEY = `${KEY_PREFIX}q7Zj2Xw9\nv4Nk8Rt3\n`;
const WAIT_LIMIT = { timeout: 5000 };

const EXAMPLES = [
  {
    name: "claude-code/getting_started",
    run: () => import("../../../examples/claude-code/getting_started.js"),
    lastLine: "Setup verified! Claude Code metering is ready.",
    lastLineWithoutKey: "API key is required",
    lastLineWithRejectedHeader: "Setup verification failed. Check your configuration.",
  },
  {
    name: "gemini-cli/getting_started",
    run: () => import("../../../examples/gemini-cli/getting_started.js"),
    lastLine: "Setup verified! Gemini CLI metering is ready.",
    lastLineWithoutKey: "API key is required",
    lastLineWithRejectedHeader: "Setup verification failed. Check your configuration.",
  },
  {
    name: "programmatic/verify_key",
    run: () => import("../../../examples/programmatic/verify_key.js"),
    lastLine: "Valid: true",
    lastLineWithoutKey: "Valid: true",
    lastLineWithRejectedHeader: "invalid header value",
  },
];

let printed: string[];

function capture(...args: unknown[]): void {
  printed.push(...format(...args).split("\n"));
}

function acceptedResponse(): Response {
  return Response.json({
    id: "evt",
    resourceType: "event",
    processedEvents: 1,
    created: new Date().toISOString(),
  });
}

function runsOfFourPrinted(key: string): string[] {
  return runsOfFourFound(key, printed.join("\n"));
}

async function waitForOutput(text: string): Promise<void> {
  await vi.waitFor(() => expect(printed.join("\n")).toContain(text), WAIT_LIMIT);
}

beforeEach(() => {
  vi.resetModules();
  printed = [];
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("process.exit");
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => acceptedResponse()),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(EXAMPLES)("example $name", (example) => {
  const { run, lastLine, lastLineWithoutKey, lastLineWithRejectedHeader } = example;

  it("prints no part of a key that fetch rejects as a header value", async () => {
    vi.unstubAllGlobals();
    vi.stubEnv("REVENIUM_API_KEY", BADLY_PASTED_KEY);
    vi.stubEnv("REVENIUM_ENDPOINT", "http://127.0.0.1:9");

    await run();
    await waitForOutput(lastLineWithRejectedHeader);

    expect(printed.join("\n")).toContain("invalid header value");
    expect(runsOfFourPrinted(BADLY_PASTED_KEY)).toEqual([]);
  });

  it("says a key is set and prints no part of it", async () => {
    vi.stubEnv("REVENIUM_API_KEY", FAKE_KEY);

    await run();
    await waitForOutput(lastLine);

    expect(runsOfFourPrinted(FAKE_KEY)).toEqual([]);
    expect(printed).toContain("API Key: set");
  });

  it("says when no key is set", async () => {
    vi.stubEnv("REVENIUM_API_KEY", undefined);

    await run();
    await waitForOutput(lastLineWithoutKey);

    expect(printed).toContain("API Key: not set");
  });
});
