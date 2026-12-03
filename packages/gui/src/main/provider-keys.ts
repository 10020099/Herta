import {
  DEFAULT_BANZHUAN_MODEL,
  type ModelRole,
  modelsFor,
  PROVIDERS,
  type ProviderId,
} from "@herta/providers/catalog";
import type {
  ModelCatalog,
  ModelOption,
} from "../renderer/ipc/bridge-types.js";
import {
  type AppSettings,
  DEFAULT_ACTOR_MODEL,
  type KeyedProviders,
} from "./app-settings.js";
import { readProviderOptions, readSecretPlain } from "./key-store.js";

/**
 * The keys for Claude, GPT and Gemini (ADR 0088 §20), beside DeepSeek's
 * required one. They live in the secure store (`key-store.ts`, Settings →
 * API 密钥). Boot and live changes read the same store, including in dev;
 * environment keys never replace a key associated with a saved gateway.
 */
export type OtherProvider = "anthropic" | "openai" | "gemini";

export const OTHER_PROVIDERS: readonly OtherProvider[] = [
  "anthropic",
  "openai",
  "gemini",
];

export function isOtherProvider(v: unknown): v is OtherProvider {
  return (
    typeof v === "string" && (OTHER_PROVIDERS as readonly string[]).includes(v)
  );
}

/** Their keys; absent = none. */
export interface ProviderKeys {
  readonly anthropic?: string;
  readonly openai?: string;
  readonly gemini?: string;
}

/** A key as the app reads it: trimmed, and absent when blank. */
function present(
  provider: OtherProvider,
  value: string | null | undefined,
): ProviderKeys {
  const v = value?.trim() ?? "";
  return v.length > 0 ? { [provider]: v } : {};
}

/** The env names for those keys (ADR 0088 step 1). Read only in an
 *  unpackaged run. */
export function providerKeysFromEnv(env: NodeJS.ProcessEnv): ProviderKeys {
  return {
    ...present("anthropic", env.HERTA_ANTHROPIC_API_KEY),
    ...present("openai", env.HERTA_OPENAI_API_KEY),
    ...present("gemini", env.HERTA_GEMINI_API_KEY),
  };
}

/** The keys in the synchronous secure store. */
export function storedProviderKeys(): ProviderKeys {
  return {
    ...present("anthropic", readSecretPlain("anthropic")),
    ...present("openai", readSecretPlain("openai")),
    ...present("gemini", readSecretPlain("gemini")),
  };
}

/** GUI credentials always come from the secure store, also in dev. */
export function liveProviderKeys(
  installed: boolean,
  env: NodeJS.ProcessEnv,
): ProviderKeys {
  // The GUI uses the same secure store for active and catalog providers.
  // Env keys could silently replace a gateway credential at its saved URL.
  void installed;
  void env;
  return storedProviderKeys();
}

/** Which providers those keys open. DeepSeek counts always (its key is
 *  required; the app asks for it before anything runs). */
export function keyedBy(keys: ProviderKeys): KeyedProviders {
  return (provider: ProviderId) =>
    provider === "deepseek" || (keys[provider]?.trim() ?? "") !== "";
}

/** The model a role takes when its provider is picked and none of that
 *  provider's was chosen before. */
function preferredFor(role: ModelRole, provider: ProviderId): string {
  if (role === "herta" && provider === "deepseek") return DEFAULT_ACTOR_MODEL;
  return DEFAULT_BANZHUAN_MODEL[provider];
}

function optionsFor(role: ModelRole): readonly ModelOption[] {
  return modelsFor(role).map((m) => ({
    id: m.id,
    provider: m.provider,
    label: m.label,
    preferred: m.id === preferredFor(role, m.provider),
  }));
}

/** What Settings → 模型 may offer (ADR 0088 §21): the catalog's rows per
 *  role, and the providers with a key. The prediction's section is step 4. */
export function modelCatalogFor(keyed: KeyedProviders): ModelCatalog {
  return {
    herta: optionsFor("herta"),
    banzhuan: optionsFor("banzhuan"),
    keyed: PROVIDERS.filter((p) => keyed(p)),
  };
}

/** Non-secret provider settings captured at boot. Live model/key updates must
 * not combine a new provider configuration with adapters still bound to the
 * old endpoints. Model-pane choices and secrets themselves remain live. */
export function providerSettingsFingerprint(settings: AppSettings): string {
  return JSON.stringify([
    settings.activeProvider ?? "deepseek",
    ...(["deepseek", "anthropic", "openai", "openai-compat"] as const).map(
      (provider) =>
        Object.entries(readProviderOptions(provider)).sort(([a], [b]) =>
          a.localeCompare(b),
        ),
    ),
  ]);
}

/** Catalog adapters use root URLs; the fork's OpenAI config uses /v1. */
export function catalogBaseUrls(): Partial<Record<ProviderId, string>> {
  const result: Partial<Record<ProviderId, string>> = {};
  for (const provider of ["deepseek", "anthropic", "openai"] as const) {
    const url = readProviderOptions(provider).baseUrl;
    if (url)
      result[provider] =
        provider === "openai" ? url.replace(/\/v1\/?$/, "") : url;
  }
  return result;
}
