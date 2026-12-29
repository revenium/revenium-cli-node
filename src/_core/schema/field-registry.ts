export type OtlpFieldType = "stringValue" | "intValue" | "doubleValue" | "boolValue";

export type Platform = "claude-code" | "gemini" | "copilot";

export interface FieldDefinition {
  key: string;
  type: OtlpFieldType;
  scope: "log" | "resource";
  platforms: Platform[];
  required: boolean;
}

export const LOG_FIELDS: FieldDefinition[] = [
  {
    key: "model",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "input_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "output_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "cache_read_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "cache_creation_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "cache_creation_1h_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "cache_creation_5m_tokens",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "speed",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "inference_geo",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "web_search_requests",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "request_id",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "message.id",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "stop_reason",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "request_status",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "skill.name",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "tool_count",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "skill.source",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "invocation_trigger",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "event.sequence",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "cost_usd",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini"],
    required: false,
  },
  {
    key: "duration_ms",
    type: "stringValue",
    scope: "log",
    platforms: ["gemini"],
    required: false,
  },
  {
    key: "session.id",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "gemini"],
    required: false,
  },
  {
    key: "transaction_id",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code", "copilot"],
    required: false,
  },
  {
    key: "query_source",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "app.entrypoint",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "user.email",
    type: "stringValue",
    scope: "log",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "revenium.subscriber.id",
    type: "stringValue",
    scope: "log",
    platforms: ["copilot"],
    required: false,
  },
];

export const RESOURCE_FIELDS: FieldDefinition[] = [
  {
    key: "service.name",
    type: "stringValue",
    scope: "resource",
    platforms: ["claude-code", "gemini", "copilot"],
    required: true,
  },
  {
    key: "organization.name",
    type: "stringValue",
    scope: "resource",
    platforms: ["claude-code", "gemini", "copilot"],
    required: false,
  },
  {
    key: "product.name",
    type: "stringValue",
    scope: "resource",
    platforms: ["claude-code", "gemini", "copilot"],
    required: false,
  },
  {
    key: "revenium.middleware.source",
    type: "stringValue",
    scope: "resource",
    platforms: ["claude-code"],
    required: false,
  },
  {
    key: "user.account_uuid",
    type: "stringValue",
    scope: "resource",
    platforms: ["claude-code"],
    required: false,
  },
];

export const ALL_FIELDS: FieldDefinition[] = [...LOG_FIELDS, ...RESOURCE_FIELDS];

export function getFieldsForPlatform(
  platform: Platform,
  scope?: "log" | "resource",
): FieldDefinition[] {
  const fields = scope ? ALL_FIELDS.filter((f) => f.scope === scope) : ALL_FIELDS;
  return fields.filter((f) => f.platforms.includes(platform));
}

export function getRequiredFieldsForPlatform(
  platform: Platform,
  scope?: "log" | "resource",
): FieldDefinition[] {
  return getFieldsForPlatform(platform, scope).filter((f) => f.required);
}

export const SERVICE_NAMES: Record<Platform, string> = {
  "claude-code": "claude-code",
  gemini: "gemini-cli",
  copilot: "github-copilot-cli",
};

export const SCOPE_NAMES: Record<Platform, string> = {
  "claude-code": "claude-code",
  gemini: "gemini_cli",
  copilot: "github_copilot.log_only",
};

export const LOG_BODY_VALUES: Record<Platform, string> = {
  "claude-code": "claude_code.api_request",
  gemini: "gemini_cli.api_response",
  copilot: "chat",
};
