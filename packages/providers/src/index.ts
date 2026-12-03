export type {
  AnthropicCompletionOpts,
  AnthropicOpts,
} from "./anthropic/index.js";
export {
  ANTHROPIC_VERSION,
  AnthropicCompletionProvider,
  AnthropicProvider,
  anthropicCompletionProvider,
  anthropicProvider,
} from "./anthropic/index.js";
export type {
  AnthropicEffort,
  AnthropicProviderOpts,
} from "./anthropic/provider.js";
// Provider-specific adapters used by the model catalog for 板砖. Their names
// are distinct from the fork's existing general-purpose adapters.
export {
  AnthropicProvider as CatalogAnthropicProvider,
  anthropicProvider as catalogAnthropicProvider,
} from "./anthropic/provider.js";
export type { ResolveOpts } from "./config/resolve-deepseek-key.js";
export {
  resolveDeepSeekKey,
  resolveDeepSeekKeyOrNull,
} from "./config/resolve-deepseek-key.js";
export type {
  KeyValidation,
  ValidateKeyOpts,
} from "./config/validate-deepseek-key.js";
export { validateDeepSeekKey } from "./config/validate-deepseek-key.js";
export type { KeyedProvider } from "./config/validate-provider-key.js";
export { validateProviderKey } from "./config/validate-provider-key.js";
export type { DeepseekCompletionProviderOpts } from "./deepseek/completion-factory.js";
export { deepseekCompletionProvider } from "./deepseek/completion-factory.js";
export type { DeepseekProviderOpts } from "./deepseek/factory.js";
export { deepseekProvider } from "./deepseek/factory.js";
export type { DeepseekVisionOpts } from "./deepseek/vision-factory.js";
export { deepseekVisionCaptioner } from "./deepseek/vision-factory.js";
export type { DeepseekWebClientOpts } from "./deepseek/web-client.js";
export {
  deepseekWebClient,
  unescapeFetchedMarkdown,
} from "./deepseek/web-client.js";
export type { ProviderErrorCode, ProviderErrorInit } from "./errors.js";
export { ProviderError } from "./errors.js";
export type {
  GeminiProviderOpts,
  GeminiThinkingLevel,
} from "./gemini/provider.js";
export {
  GeminiProvider as CatalogGeminiProvider,
  geminiProvider as catalogGeminiProvider,
} from "./gemini/provider.js";
export type { OpenAIEffort, OpenAIProviderOpts } from "./openai/provider.js";
export {
  OpenAIProvider as CatalogOpenAIProvider,
  openaiProvider as catalogOpenAIProvider,
} from "./openai/provider.js";
export type { ApiKey } from "./openai-compat/api-key.js";
export { resolveApiKey } from "./openai-compat/api-key.js";
export type { OpenAICompatibleCompletionProviderOpts } from "./openai-compat/completion-provider.js";
export {
  OpenAICompatibleChatCompletionProvider,
  OpenAICompatibleCompletionProvider,
} from "./openai-compat/completion-provider.js";
export type { OpenAICompatibleProviderOpts } from "./openai-compat/provider.js";
export { OpenAICompatibleProvider } from "./openai-compat/provider.js";
export type {
  VisionCaptioner,
  VisionCaptionerOpts,
  VisionCaptionRequest,
} from "./openai-compat/vision-caption.js";
export {
  DEFAULT_CAPTION_MAX_TOKENS,
  visionCaptioner,
} from "./openai-compat/vision-caption.js";
export type {
  OpenAIResponsesCompletionOpts,
  OpenAIResponsesOpts,
} from "./openai-responses/index.js";
export {
  OpenAIResponsesCompletionProvider,
  OpenAIResponsesProvider,
  openaiResponsesCompletionProvider,
  openaiResponsesProvider,
} from "./openai-responses/index.js";
export {
  isTlsOrProxyFailure,
  providerFetch,
  setProviderFetch,
} from "./transport.js";
export type {
  ProviderCallFailure,
  ProviderFailureSink,
  ProviderUsage,
  ProviderUsageSink,
} from "./usage.js";
export {
  parseUsageChunk,
  reportProviderFailure,
  reportProviderUsage,
  setProviderFailureSink,
  setProviderUsageSink,
} from "./usage.js";
