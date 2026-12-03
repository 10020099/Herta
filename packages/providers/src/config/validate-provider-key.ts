import { ANTHROPIC_API_BASE } from "../anthropic/provider.js";
import { GEMINI_API_BASE } from "../gemini/provider.js";
import { OPENAI_API_BASE } from "../openai/provider.js";
import { providerFetch } from "../transport.js";
import {
  type KeyValidation,
  type ValidateKeyOpts,
  validateDeepSeekKey,
} from "./validate-deepseek-key.js";

export type KeyedProvider = "deepseek" | "anthropic" | "openai" | "gemini";

export async function validateProviderKey(
  provider: KeyedProvider,
  key: string,
  opts: ValidateKeyOpts = {},
): Promise<KeyValidation> {
  if (provider === "deepseek") return validateDeepSeekKey(key, opts);
  const trimmed = key.trim();
  if (trimmed === "") return "rejected";
  const request = modelsRequest(provider, trimmed, opts.baseUrl);
  const fetchImpl = opts.fetchImpl ?? providerFetch();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000);
  try {
    const response = await fetchImpl(request.url, {
      method: "GET",
      headers: request.headers,
      signal: controller.signal,
    });
    if (response.ok) return "valid";
    if (response.status === 401 || response.status === 403) return "rejected";
    if (provider === "gemini" && response.status === 400) return "rejected";
    return "unreachable";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

function modelsRequest(
  provider: Exclude<KeyedProvider, "deepseek">,
  key: string,
  baseUrl: string | undefined,
): { url: string; headers: Record<string, string> } {
  const base = baseUrl
    ?.trim()
    .replace(/\/+$/, "")
    .replace(provider === "gemini" ? /\/v1beta$/ : /\/v1$/, "");
  switch (provider) {
    case "anthropic":
      return {
        url: `${base || ANTHROPIC_API_BASE}/v1/models?limit=1`,
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      };
    case "openai":
      return {
        url: `${base || OPENAI_API_BASE}/v1/models`,
        headers: { authorization: `Bearer ${key}` },
      };
    case "gemini":
      return {
        url: `${base || GEMINI_API_BASE}/v1beta/models?pageSize=1`,
        headers: { "x-goog-api-key": key },
      };
  }
}
