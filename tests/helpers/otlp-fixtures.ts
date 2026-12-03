import type { OTLPLogsPayload } from "../../src/_core/types/index.js";
import { createTestPayload, generateTestSessionId } from "../../src/_core/api/health-check.js";

export const REQUIRED_LOG_ATTRIBUTE_KEYS = [
  "session.id",
  "model",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_creation_tokens",
  "cost_usd",
  "duration_ms",
] as const;

export const PROVIDER_SERVICE_NAMES = {
  "claude-code": "claude-code",
  "gemini-cli": "gemini-cli",
} as const;

export const PROVIDER_BODY_PATTERNS = {
  "claude-code": "claude-code.api_request",
  "gemini-cli": "gemini_cli.api_response",
} as const;

export type ProviderName = keyof typeof PROVIDER_SERVICE_NAMES;

const PROVIDER_SCOPE_OVERRIDES: Partial<Record<ProviderName, string>> = {
  "gemini-cli": "gemini_cli",
};

const PROVIDER_BODY_OVERRIDES: Partial<Record<ProviderName, string>> = {
  "gemini-cli": "gemini_cli.api_response",
};

export function createProviderTestPayload(provider: ProviderName): OTLPLogsPayload {
  const sessionId = generateTestSessionId();
  return createTestPayload(sessionId, PROVIDER_SERVICE_NAMES[provider], {
    scopeName: PROVIDER_SCOPE_OVERRIDES[provider],
    bodyValue: PROVIDER_BODY_OVERRIDES[provider],
  });
}
