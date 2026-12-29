import { describe, it, expect } from "vitest";
import { createOtlpPayload, parseJsonlLine } from "../../../src/claude-code/commands/backfill.js";

function makeJsonlLine(
  usage: Record<string, unknown>,
  entry: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    type: "assistant",
    requestId: "req_123",
    sessionId: "session-abc",
    timestamp: "2024-06-01T12:00:00.000Z",
    ...entry,
    message: {
      id: "msg_123",
      model: "claude-3-5-sonnet-20241022",
      stop_reason: "end_turn",
      usage,
    },
  });
}

describe("parseJsonlLine", () => {
  it("extracts the cache-write TTL split and speed from a session line", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 1000,
      cache_creation: {
        ephemeral_1h_input_tokens: 200,
        ephemeral_5m_input_tokens: 800,
      },
      speed: "Fast",
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.cacheCreationTokens).toBe(1000);
    expect(record?.cacheCreation1hTokens).toBe(200);
    expect(record?.cacheCreation5mTokens).toBe(800);
    expect(record?.speed).toBe("fast");
  });

  it("extracts the inference region, the web-search count and the call's cost", () => {
    const line = makeJsonlLine(
      {
        input_tokens: 100,
        output_tokens: 50,
        inference_geo: "US",
        server_tool_use: { web_search_requests: 3, web_fetch_requests: 1 },
      },
      { costUSD: 0.1234567 },
    );

    const { record } = parseJsonlLine(line, null);

    expect(record?.inferenceGeo).toBe("us");
    expect(record?.webSearchRequests).toBe(3);
    expect(record?.costUsd).toBe(0.1234567);
  });

  it("treats a malformed region, search count or cost as absent", () => {
    const line = makeJsonlLine(
      {
        input_tokens: 100,
        output_tokens: 50,
        inference_geo: 7,
        server_tool_use: { web_search_requests: -1 },
      },
      { costUSD: "0.5" },
    );

    const { record } = parseJsonlLine(line, null);

    expect(record?.inferenceGeo).toBeUndefined();
    expect(record?.webSearchRequests).toBeUndefined();
    expect(record?.costUsd).toBeUndefined();
  });

  it("leaves a zero cost out so the price is derived from the tokens", () => {
    const line = makeJsonlLine({ input_tokens: 100, output_tokens: 50 }, { costUSD: 0 });

    const { record } = parseJsonlLine(line, null);

    expect(record?.costUsd).toBeUndefined();
  });

  it("leaves the split and speed undefined when the session line omits them", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 1000,
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.cacheCreationTokens).toBe(1000);
    expect(record?.cacheCreation1hTokens).toBeUndefined();
    expect(record?.cacheCreation5mTokens).toBeUndefined();
    expect(record?.speed).toBeUndefined();
    expect(record?.inferenceGeo).toBeUndefined();
    expect(record?.webSearchRequests).toBeUndefined();
    expect(record?.costUsd).toBeUndefined();
  });

  it("treats a malformed cache_creation value as absent", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 1000,
      cache_creation: "ephemeral",
      speed: "   ",
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.cacheCreation1hTokens).toBeUndefined();
    expect(record?.cacheCreation5mTokens).toBeUndefined();
    expect(record?.speed).toBeUndefined();
  });

  it("drops a bucket that is not a whole token count", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 1000,
      cache_creation: {
        ephemeral_1h_input_tokens: 1.5,
        ephemeral_5m_input_tokens: -1,
      },
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.cacheCreation1hTokens).toBeUndefined();
    expect(record?.cacheCreation5mTokens).toBeUndefined();
  });

  it("drops a speed longer than the value Revenium stores instead of truncating it", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 1000,
      speed: "a".repeat(17),
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.speed).toBeUndefined();
  });

  it("keeps a zero bucket distinct from an absent one", () => {
    const line = makeJsonlLine({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 1000,
      cache_creation: {
        ephemeral_1h_input_tokens: 0,
        ephemeral_5m_input_tokens: 1000,
      },
    });

    const { record } = parseJsonlLine(line, null);

    expect(record?.cacheCreation1hTokens).toBe(0);
    expect(record?.cacheCreation5mTokens).toBe(1000);
  });
});

describe("session line to OTLP payload", () => {
  function attributesFor(line: string) {
    const { record } = parseJsonlLine(line, null);
    expect(record).toBeDefined();
    return createOtlpPayload([record!], {}).resourceLogs[0].scopeLogs[0].logRecords[0].attributes;
  }

  it("carries fast mode, region and search count off a fast-mode Opus line", () => {
    const attrs = attributesFor(
      makeJsonlLine({
        input_tokens: 1000,
        output_tokens: 500,
        speed: "fast",
        inference_geo: "us",
        server_tool_use: { web_search_requests: 3 },
      }),
    );

    expect(attrs.find((a) => a.key === "speed")?.value.stringValue).toBe("fast");
    expect(attrs.find((a) => a.key === "inference_geo")?.value.stringValue).toBe("us");
    expect(attrs.find((a) => a.key === "web_search_requests")?.value.stringValue).toBe("3");
  });

  it("carries the TTL split off a line shaped like a real transcript", () => {
    const attrs = attributesFor(
      makeJsonlLine({
        input_tokens: 2,
        output_tokens: 272,
        cache_read_input_tokens: 15637,
        cache_creation_input_tokens: 16222,
        cache_creation: { ephemeral_1h_input_tokens: 16222, ephemeral_5m_input_tokens: 0 },
        server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
        service_tier: "standard",
        inference_geo: "not_available",
        speed: "standard",
      }),
    );

    expect(attrs.find((a) => a.key === "cache_creation_tokens")?.value.stringValue).toBe("16222");
    expect(attrs.find((a) => a.key === "cache_creation_1h_tokens")?.value.stringValue).toBe(
      "16222",
    );
    expect(attrs.find((a) => a.key === "cache_creation_5m_tokens")?.value.stringValue).toBe("0");
    expect(attrs.find((a) => a.key === "speed")?.value.stringValue).toBe("standard");
    expect(attrs.some((a) => a.key === "web_search_requests")).toBe(false);
    expect(attrs.some((a) => a.key === "cost_usd")).toBe(false);
  });
});

describe("skill origin of an imported session", () => {
  function makeSkillCallLine(skill: string, caller?: Record<string, unknown>): string {
    return JSON.stringify({
      type: "assistant",
      requestId: "req_123",
      sessionId: "session-abc",
      timestamp: "2024-06-01T12:00:00.000Z",
      message: {
        id: "msg_123",
        model: "claude-3-5-sonnet-20241022",
        usage: { input_tokens: 100, output_tokens: 50 },
        content: [{ type: "tool_use", name: "Skill", input: { skill }, caller }],
      },
    });
  }

  function activationAttributesFor(line: string) {
    const { record } = parseJsonlLine(line, null);
    const activation = createOtlpPayload([record!], {
      skillNamesAllowed: true,
    }).resourceLogs[0].scopeLogs[0].logRecords.find(
      (r) => r.body.stringValue === "claude_code.skill_activated",
    );
    return activation?.attributes;
  }

  it("marks a model-started plugin skill as proactive and sends no origin", () => {
    const attrs = activationAttributesFor(
      makeSkillCallLine("revenium:rev-ticket-authoring", { type: "direct" }),
    );

    expect(attrs?.find((a) => a.key === "invocation_trigger")?.value.stringValue).toBe(
      "claude-proactive",
    );
    expect(attrs?.some((a) => a.key === "skill.source")).toBe(false);
  });

  it("omits the trigger when the caller is absent", () => {
    const attrs = activationAttributesFor(makeSkillCallLine("review"));

    expect(attrs?.some((a) => a.key === "invocation_trigger")).toBe(false);
    expect(attrs?.find((a) => a.key === "skill.name")?.value.stringValue).toBe("review");
  });

  it("omits the trigger for a caller type it cannot map", () => {
    const attrs = activationAttributesFor(makeSkillCallLine("review", { type: "future-caller" }));

    expect(attrs?.some((a) => a.key === "invocation_trigger")).toBe(false);
  });

  it("omits the trigger for a caller type that names an inherited object key", () => {
    const attrs = activationAttributesFor(makeSkillCallLine("review", { type: "toString" }));

    expect(attrs?.some((a) => a.key === "invocation_trigger")).toBe(false);
  });
});

describe("call label of an imported line", () => {
  const usage = { input_tokens: 10, output_tokens: 5 };

  function labelsFor(entry: Record<string, unknown>) {
    const { record } = parseJsonlLine(makeJsonlLine(usage, entry), null);
    expect(record).toBeDefined();
    const attrs = createOtlpPayload([record!], {}).resourceLogs[0].scopeLogs[0].logRecords[0]
      .attributes;
    return {
      querySource: attrs.find((a) => a.key === "query_source")?.value.stringValue,
      entrypoint: attrs.find((a) => a.key === "app.entrypoint")?.value.stringValue,
    };
  }

  it("labels a main-conversation line repl_main_thread and sends its entrypoint", () => {
    expect(labelsFor({ isSidechain: false, entrypoint: "cli" })).toEqual({
      querySource: "repl_main_thread",
      entrypoint: "cli",
    });
  });

  it("labels a helper-agent line agent:custom", () => {
    expect(labelsFor({ isSidechain: true, agentId: "a1b2c3d4e5f60718" }).querySource).toBe(
      "agent:custom",
    );
  });

  it("labels a compaction line compact", () => {
    expect(labelsFor({ isSidechain: true, agentId: "acompact-0a1b2c3d4e5f6071" }).querySource).toBe(
      "compact",
    );
  });

  it("labels a prompt-suggestion line prompt_suggestion", () => {
    expect(
      labelsFor({ isSidechain: true, agentId: "aprompt_suggestion-0a1b2c3d4e5f6071" }).querySource,
    ).toBe("prompt_suggestion");
  });

  it("labels a side-question line side_question", () => {
    expect(
      labelsFor({ isSidechain: true, agentId: "aside_question-0a1b2c3d4e5f6071" }).querySource,
    ).toBe("side_question");
  });

  it("labels a user-named helper agent agent:custom", () => {
    expect(
      labelsFor({ isSidechain: true, agentId: "ared-team-0a1b2c3d4e5f6071" }).querySource,
    ).toBe("agent:custom");
  });

  it("guard: a helper agent whose name starts with compact is not a compaction", () => {
    expect(
      labelsFor({ isSidechain: true, agentId: "acompact-reviewer-0a1b2c3d4e5f6071" }).querySource,
    ).toBe("agent:custom");
  });

  it("keeps a headless main-conversation line repl_main_thread and sends sdk-cli", () => {
    expect(labelsFor({ isSidechain: false, entrypoint: "sdk-cli" })).toEqual({
      querySource: "repl_main_thread",
      entrypoint: "sdk-cli",
    });
  });

  it("guard: a line without isSidechain gets no label but still sends its entrypoint", () => {
    expect(labelsFor({ entrypoint: "cli" })).toEqual({
      querySource: undefined,
      entrypoint: "cli",
    });
  });

  it("guard: a line with a non-boolean isSidechain gets no label", () => {
    expect(labelsFor({ isSidechain: "true" }).querySource).toBeUndefined();
  });

  it("a side-call agentId wins whether isSidechain is false or missing", () => {
    const agentId = "acompact-0a1b2c3d4e5f6071";
    expect(labelsFor({ isSidechain: false, agentId }).querySource).toBe("compact");
    expect(labelsFor({ agentId }).querySource).toBe("compact");
  });

  it("guard: a line without an entrypoint sends no app.entrypoint", () => {
    expect(
      labelsFor({ isSidechain: true, agentId: "acompact-0a1b2c3d4e5f6071" }).entrypoint,
    ).toBeUndefined();
  });

  it("guard: an entrypoint is sent as written, with no lowercasing or length cap", () => {
    expect(labelsFor({ isSidechain: false, entrypoint: "Claude-In-Slack-Extra" }).entrypoint).toBe(
      "Claude-In-Slack-Extra",
    );
  });

  it("guard: an empty or non-string entrypoint is not sent", () => {
    expect(labelsFor({ isSidechain: false, entrypoint: "" }).entrypoint).toBeUndefined();
    expect(labelsFor({ isSidechain: false, entrypoint: 7 }).entrypoint).toBeUndefined();
    expect(labelsFor({ isSidechain: false, entrypoint: "  " }).entrypoint).toBeUndefined();
  });
});
