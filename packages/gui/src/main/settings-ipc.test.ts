import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceSettingsState } from "./settings-ipc.js";

/**
 * The Settings rows' IPC door, driven with a fake registrar (ADR 0042 §7c:
 * the 实时语音 toggle). `electron` is mocked to what the handlers reach at
 * this depth — `app.getPath("userData")`, into a temp dir, and a
 * `safeStorage` with no encryption, so a stored key lands in its plaintext
 * file there.
 */
const userData = vi.hoisted(() => ({ dir: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => userData.dir, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    getSelectedStorageBackend: () => "basic_text",
  },
}));

const { CMD } = await import("../preload/channels.js");
const { registerSettingsHandlers, settingRows } = await import(
  "./settings-ipc.js"
);
const { SETTING_KEYS } = await import("../shared/setting-keys.js");
const { setProviderKey, getProviderStatus, readProviderConfig } = await import(
  "./key-store.js"
);
const { writeAppSettings, readAppSettingsSync } = await import(
  "./app-settings.js"
);
const { buildConfig } = await import("./session-service.js");
const { storedProviderKeys, providerSettingsFingerprint } = await import(
  "./provider-keys.js"
);

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

/** A setting through the keyed pair, as the renderer calls it (owner
 *  2026-11-23: one `settings:get` / `settings:set` for every row). */
function settingOf(
  handlers: Map<string, Handler>,
  key: string,
): { get: () => Promise<unknown>; set: (value: unknown) => Promise<unknown> } {
  const call = (channel: string, ...args: unknown[]): Promise<unknown> => {
    const fn = handlers.get(channel);
    if (fn === undefined) throw new Error(`no handler for ${channel}`);
    return fn(null, ...args);
  };
  return {
    get: () => call(CMD.getSetting, key),
    set: (value) => call(CMD.setSetting, key, value),
  };
}

afterEach(() => {
  if (userData.dir.length > 0) {
    rmSync(userData.dir, { recursive: true, force: true });
    userData.dir = "";
  }
});

describe("settings IPC — 实时语音 off mid-reply (ADR 0042 §7c)", () => {
  it("turning the voice OFF stops the speech in flight; turning it on stops nothing", async () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    const stopSpeech = vi.fn();
    const voice: VoiceSettingsState = {
      synthesizer: null,
      voiceModel: null,
      minimaxVoice: null,
      engine: "local",
      realtimeEnabled: true,
      minimaxFetch: (async () => new Response("")) as never,
      anyMiniMaxKey: () => false,
      minimaxRefusal: () => null,
      stopSpeech,
    };
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: {},
      host: () => null,
      workspaceRoot: () => userData.dir,
      voice,
    });
    expect(handlers.has(CMD.setSetting)).toBe(true);
    const { set } = settingOf(handlers, "realtimeVoice");
    await set(false);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(voice.realtimeEnabled).toBe(false);
    await set(true);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(voice.realtimeEnabled).toBe(true);
  });
});

describe("settings IPC — Dream says what the running app has (dream review 2026-09-22, finding 20)", () => {
  it("answers the saved flag AND the running one; before bootstrap it says only the saved one", async () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    let running: boolean | undefined;
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: {},
      host: () => null,
      workspaceRoot: () => userData.dir,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
      dreamRunning: () => running,
    });
    const { get, set } = settingOf(handlers, "dream");
    expect(await get()).toEqual({ enabled: false });
    running = false; // the host bootstrapped with Dream off
    await set({ enabled: true });
    expect(await get()).toEqual({ enabled: true, running: false });
  });
});

describe("settings IPC — PDF picture transcription (2026-10-01)", () => {
  it("defaults on; a write persists, reaches the running host at once, and ignores anything but a boolean", async () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    const setPdfPictureTranscription = vi.fn();
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: {},
      host: () => ({ setPdfPictureTranscription }) as never,
      workspaceRoot: () => userData.dir,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    });
    const { get, set } = settingOf(handlers, "pdfPictureTranscripts");
    expect(await get()).toBe(true);

    await set(false);
    expect(await get()).toBe(false);
    expect(setPdfPictureTranscription).toHaveBeenLastCalledWith(false);

    await set("yes");
    expect(setPdfPictureTranscription).toHaveBeenCalledTimes(1);
    expect(await get()).toBe(false);
  });
});

describe("settings IPC — attention (ADR 0072 §1)", () => {
  it("both default on; a write carries either one, ignores anything but a boolean, and tells main both values", async () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    const changed = vi.fn();
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: { onAttentionChanged: changed },
      host: () => null,
      workspaceRoot: () => userData.dir,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    });
    const { get, set } = settingOf(handlers, "attention");
    expect(await get()).toEqual({ notifications: true, keepAwake: true });

    await set({ keepAwake: false });
    expect(await get()).toEqual({
      notifications: true,
      keepAwake: false,
    });
    expect(changed).toHaveBeenLastCalledWith({
      notifications: true,
      keepAwake: false,
    });

    await set({ notifications: "no", keepAwake: 1 });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await get()).toEqual({
      notifications: true,
      keepAwake: false,
    });
  });
});

describe("settings IPC — provider boundary validation", () => {
  function setup(
    host: import("./settings-ipc.js").SettingsIpcDeps["host"] = () => null,
    providerRestartRequired: () => boolean = () => false,
  ) {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-provider-settings-"));
    const handlers = new Map<string, Handler>();
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) =>
        handlers.set(channel, fn)) as never,
      hooks: {},
      host,
      providerRestartRequired,
      validateKey: async () => "valid",
      workspaceRoot: () => userData.dir,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    });
    return handlers;
  }

  it("keeps new keys and models off old endpoints until provider settings are restarted", async () => {
    const live = {
      setModels: vi.fn(),
      setProviderKey: vi.fn(),
      setDeepSeekKey: vi.fn(),
    };
    let boot = "";
    const handlers = setup(
      () => live as never,
      () =>
        providerSettingsFingerprint(readAppSettingsSync(userData.dir)) !== boot,
    );
    setProviderKey("openai", "old-key", {
      baseUrl: "https://old.invalid/v1",
      actorModel: "old-actor",
    });
    await writeAppSettings(userData.dir, { activeProvider: "openai" });
    boot = providerSettingsFingerprint(readAppSettingsSync(userData.dir));
    await handlers.get(CMD.setCatalogProviderKey)?.(
      null,
      "openai",
      "rotated-key",
    );
    expect(live.setProviderKey).toHaveBeenLastCalledWith(
      "openai",
      "rotated-key",
    );
    live.setModels.mockClear();
    live.setProviderKey.mockClear();
    await handlers.get(CMD.setProviderKey)?.(
      null,
      "openai",
      "new-endpoint-key",
      { baseUrl: "https://new.invalid/v1", actorModel: "new-actor" },
    );
    await handlers.get(CMD.setCatalogProviderKey)?.(
      null,
      "openai",
      "another-new-key",
    );
    expect(readProviderConfig("openai")?.apiKey).toBe("another-new-key");
    expect(live.setProviderKey).not.toHaveBeenCalled();
    const models = settingOf(handlers, "model");
    expect(await models.get()).toMatchObject({ restartRequired: true });
    await expect(
      models.set({
        actor: "new-actor",
        backend: "gpt-6.2-sol",
        backendRouting: "catalog",
      }),
    ).rejects.toThrow(/Restart Herta/);
    await expect(
      settingOf(handlers, "backend").set({ thinking: "max" }),
    ).rejects.toThrow(/Restart Herta/);
    expect(live.setModels).not.toHaveBeenCalled();
    await handlers.get(CMD.clearCatalogProviderKey)?.(null, "openai");
    expect(live.setProviderKey).toHaveBeenLastCalledWith("openai", "");
    boot = providerSettingsFingerprint(readAppSettingsSync(userData.dir));
    expect(await models.get()).toMatchObject({ restartRequired: false });
    await handlers.get(CMD.setActiveProvider)?.(null, "deepseek");
    expect(await models.get()).toMatchObject({ restartRequired: true });
  });

  it("rejects malformed provider ids instead of persisting arbitrary settings values", async () => {
    const handlers = setup();
    await expect(
      handlers.get(CMD.setActiveProvider)?.(null, "../../other"),
    ).rejects.toThrow("Unsupported provider type");
    expect(await handlers.get(CMD.getActiveProvider)?.(null)).toBe("deepseek");
  });

  it("retains the fork's DeepSeek key-save API and preserves options when no options are sent", async () => {
    const handlers = setup();
    await handlers.get(CMD.setProviderKey)?.(null, "deepseek", "fake-ds-old", {
      baseUrl: "https://gateway.invalid",
      actorModel: "custom-actor",
      backendModel: "custom-backend",
      thinking: "max",
    });
    await handlers.get(CMD.setProviderKey)?.(null, "deepseek", "fake-ds-new");
    expect(getProviderStatus("deepseek")).toMatchObject({
      set: true,
      hint: "-new",
      baseUrl: "https://gateway.invalid",
      actorModel: "custom-actor",
      backendModel: "custom-backend",
      thinking: "max",
    });
  });

  it("rejects invalid effort, unknown config keys, and non-HTTP provider URLs at IPC", async () => {
    const handlers = setup();
    await expect(
      handlers.get(CMD.setProviderKey)?.(null, "openai", "test-key", {
        thinking: "execute" as never,
      }),
    ).rejects.toThrow("Invalid provider configuration");
    await expect(
      handlers.get(CMD.setProviderKey)?.(null, "openai", "test-key", {
        baseUrl: "file:///etc/passwd",
      }),
    ).rejects.toThrow("Invalid provider configuration");
    await expect(
      handlers.get(CMD.updateProviderConfig)?.(null, "openai", {
        apiKey: "smuggled",
      }),
    ).rejects.toThrow("Invalid provider configuration");
  });
});

describe("settings IPC — models and effort apply live (ADR 0081)", () => {
  function setup(
    hooks: { pathReady?: Promise<unknown> } = {},
    keys: { anthropic?: string; openai?: string; gemini?: string } = {},
  ): {
    handlers: Map<string, Handler>;
    applied: unknown[];
  } {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    const applied: unknown[] = [];
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks,
      host: () => ({ setModels: (m: unknown) => applied.push(m) }) as never,
      workspaceRoot: () => userData.dir,
      providerKeys: () => keys,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    });
    return { handlers, applied };
  }

  it("a model pick is saved and reaches the running host at once", async () => {
    const { handlers, applied } = setup();
    await settingOf(handlers, "model").set({
      actor: "deepseek-flash",
      backend: "deepseek-v4-pro",
    });
    expect(await settingOf(handlers, "model").get()).toMatchObject({
      actor: "deepseek-flash",
      backend: "deepseek-v4-pro",
    });
    expect(applied).toEqual([
      {
        actorModel: "deepseek-flash",
        backendModel: "deepseek-v4-pro",
        backendRouting: "catalog",
        thinking: "high",
      },
    ]);
  });

  it("板砖 runs on another provider once its key is there (ADR 0088)", async () => {
    const { handlers, applied } = setup({}, { anthropic: "sk-ant" });
    await settingOf(handlers, "model").set({
      actor: "deepseek-v4-pro",
      backend: "claude-opus-5-5",
    });
    expect(applied).toEqual([
      {
        actorModel: "deepseek-v4-pro",
        backendModel: "claude-opus-5-5",
        backendRouting: "catalog",
        thinking: "high",
      },
    ]);
    const read = (await settingOf(handlers, "model").get()) as {
      backend: string;
      catalog: {
        keyed: string[];
        herta: Array<{ id: string }>;
        banzhuan: Array<{ id: string; provider: string; preferred: boolean }>;
      };
    };
    expect(read.backend).toBe("claude-opus-5-5");
    expect(read.catalog.keyed).toEqual(["deepseek", "anthropic"]);
    // Herta stays on DeepSeek until the ADR's step 3.
    expect(read.catalog.herta.map((m) => m.id)).toEqual([
      "deepseek-v4-pro",
      "deepseek-flash",
    ]);
    expect(
      read.catalog.banzhuan.filter((m) => m.preferred).map((m) => m.id),
    ).toEqual([
      "deepseek-flash",
      "claude-opus-5-5",
      "gpt-6.2-sol",
      "gemini-4-hydrogen",
    ]);
  });

  it("keeps custom active models on get, refuses the DeepSeek actor, and boot agrees with explicit catalog routing", async () => {
    const { handlers, applied } = setup({}, { openai: "fake-openai" });
    setProviderKey("openai-compat", "fake-gateway", {
      baseUrl: "https://gateway.invalid/v1",
      actorModel: "custom-actor",
      backendModel: "gpt-6.2-sol",
      thinking: "off",
    });
    await writeAppSettings(userData.dir, {
      activeProvider: "openai-compat",
      models: { actor: "deepseek-flash", backend: "deepseek-flash" },
    });
    const model = settingOf(handlers, "model");
    expect(await model.get()).toMatchObject({
      actor: "custom-actor",
      backend: "gpt-6.2-sol",
      backendRouting: "active",
      actorEditable: false,
    });
    await expect(
      model.set({
        actor: "deepseek-v4-pro",
        backend: "gpt-6.2-sol",
        backendRouting: "catalog",
      }),
    ).rejects.toThrow(/actor model/);
    await model.set({
      actor: "custom-actor",
      backend: "gpt-6.2-sol",
      backendRouting: "catalog",
    });
    const live = applied.at(-1);
    const boot = await buildConfig(
      userData.dir,
      userData.dir,
      "fake-ds",
      undefined,
      undefined,
      undefined,
      { openai: "fake-openai" },
    );
    expect(live).toEqual({
      actorModel: boot.providers.actorModel,
      backendModel: boot.providers.backendModel,
      backendRouting: boot.providers.backendRouting,
      thinking: boot.thinking,
    });
    expect(live).toMatchObject({
      actorModel: "custom-actor",
      backendModel: "gpt-6.2-sol",
      backendRouting: "catalog",
    });
    await model.set({
      actor: "custom-actor",
      backend: "gpt-6.2-sol",
      backendRouting: "active",
    });
    expect(applied.at(-1)).toMatchObject({
      backendRouting: "active",
      thinking: "off",
    });
  });

  it("a provider without a key is refused, and a retired name is not written", async () => {
    const { handlers, applied } = setup();
    await expect(
      settingOf(handlers, "model").set({
        actor: "deepseek-v4-pro",
        backend: "gpt-6.2-sol",
      }),
    ).rejects.toThrow();
    await expect(
      settingOf(handlers, "model").set({
        actor: "deepseek-v4-pro",
        backend: "deepseek-v4-flash",
      }),
    ).rejects.toThrow();
    expect(applied).toEqual([]);
  });

  it("an effort pick reaches the host; a pick of the retired tool set is ignored (ADR 0086)", async () => {
    const { handlers, applied } = setup();
    await settingOf(handlers, "backend").set({ thinking: "max" });
    expect(applied).toEqual([{ thinking: "max" }]);
    // An older renderer could still send the choice: it is neither applied
    // nor saved, and the config it reads back has no such field.
    await settingOf(handlers, "backend").set({ contract: "standard" });
    expect(applied).toEqual([{ thinking: "max" }]);
    const read = (await settingOf(handlers, "backend").get()) as Record<
      string,
      unknown
    >;
    expect(read.thinking).toBe("max");
    expect("contract" in read).toBe(false);
    expect(typeof read.bashFound).toBe("boolean");
    expect(
      readFileSync(join(userData.dir, ".herta", "settings.json"), "utf-8"),
    ).not.toContain("contract");
  });

  it("the bash check answers once main has recovered PATH (review 2026-11-10)", async () => {
    // The window no longer waits for the PATH probes, so the pane can ask
    // first; `findBash` reads PATH, and an answer read before the probes
    // land would say no bash where a fresh terminal finds one.
    let land = (): void => {};
    const pathReady = new Promise<void>((resolve) => {
      land = resolve;
    });
    const { handlers } = setup({ pathReady });
    let answered = false;
    const read = settingOf(handlers, "backend")
      .get()
      .then((v) => {
        answered = true;
        return v;
      });
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    land();
    expect(await read).toMatchObject({ thinking: "high" });
    expect(answered).toBe(true);
  });

  it("an env override still wins over a live pick, as at a fresh start", async () => {
    const { handlers, applied } = setup();
    vi.stubEnv("HERTA_ACTOR_MODEL", "deepseek-v4-pro");
    try {
      await settingOf(handlers, "model").set({
        actor: "deepseek-flash",
        backend: "deepseek-flash",
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(applied).toEqual([
      {
        actorModel: "deepseek-v4-pro",
        backendModel: "deepseek-flash",
        backendRouting: "catalog",
        thinking: "high",
      },
    ]);
  });

  it("a model pick and an effort pick in flight together are both saved (release review 2026-10-22)", async () => {
    const { handlers } = setup();
    await Promise.all([
      settingOf(handlers, "model").set({
        actor: "deepseek-flash",
        backend: "deepseek-v4-pro",
      }),
      settingOf(handlers, "backend").set({ thinking: "max" }),
      settingOf(handlers, "dream").set({ enabled: false }),
    ]);
    expect(await settingOf(handlers, "model").get()).toMatchObject({
      actor: "deepseek-flash",
      backend: "deepseek-v4-pro",
    });
    expect(await settingOf(handlers, "backend").get()).toMatchObject({
      thinking: "max",
    });
    expect(await settingOf(handlers, "dream").get()).toMatchObject({
      enabled: false,
    });
  });

  it("an off-list model is refused and nothing reaches the host", async () => {
    const { handlers, applied } = setup();
    await expect(
      settingOf(handlers, "model").set({
        actor: "gpt-9",
        backend: "deepseek-flash",
      }),
    ).rejects.toThrow();
    expect(applied).toEqual([]);
  });
});

describe("settings IPC — the other providers' keys (ADR 0088 §20)", () => {
  function setup(verdict: "valid" | "rejected" | "unreachable") {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    const keys: Array<[string, string]> = [];
    const models: unknown[] = [];
    const checked: Array<[string, string]> = [];
    const checkedUrls: Array<string | undefined> = [];
    registerSettingsHandlers({
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: {},
      host: () =>
        ({
          setProviderKey: (p: string, k: string) => keys.push([p, k]),
          setModels: (m: unknown) => models.push(m),
        }) as never,
      workspaceRoot: () => userData.dir,
      // The store's keys only: whatever the test run's env holds must not
      // reach the handlers.
      providerKeys: () => storedProviderKeys(),
      validateKey: async (p, k, opts) => {
        checked.push([p, k]);
        checkedUrls.push(opts?.baseUrl);
        return verdict;
      },
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local",
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    });
    const call = (channel: string, ...args: unknown[]): Promise<unknown> => {
      const fn = handlers.get(channel);
      if (fn === undefined) throw new Error(`no handler for ${channel}`);
      return fn(null, ...args);
    };
    return { call, keys, models, checked, checkedUrls };
  }

  it("a checked key is stored, masked on the way back, and handed to the running app", async () => {
    const { call, keys, models, checked } = setup("valid");
    const r = (await call(
      CMD.setCatalogProviderKey,
      "anthropic",
      "  sk-ant-abcd ",
    )) as {
      ok: boolean;
      status: { set: boolean; hint: string };
      unverified: boolean;
    };
    expect(checked).toEqual([["anthropic", "sk-ant-abcd"]]);
    expect(r).toMatchObject({
      ok: true,
      unverified: false,
      status: { set: true, hint: "abcd" },
    });
    expect(JSON.stringify(r)).not.toContain("sk-ant");
    expect(keys).toEqual([["anthropic", "sk-ant-abcd"]]);
    expect(models).toHaveLength(1);
    expect(await call(CMD.getProviderKeyStatus, "anthropic")).toMatchObject({
      set: true,
      hint: "abcd",
    });
  });

  it("catalog key saves validate at the saved endpoint and retain all provider options even when cleared", async () => {
    const { call, checkedUrls, keys } = setup("valid");
    const options = {
      baseUrl: "https://gateway.invalid/v1",
      actorModel: "custom-actor",
      backendModel: "custom-backend",
      routerModel: "custom-router",
      thinking: "xhigh" as const,
    };
    setProviderKey("openai", "fake-old-key", options);
    const before = readFileSync(join(userData.dir, "providers.json"), "utf-8");
    await call(CMD.setCatalogProviderKey, "openai", "fake-new-key");
    expect(checkedUrls).toEqual(["https://gateway.invalid"]);
    expect(keys).toContainEqual(["openai", "fake-new-key"]);
    expect(readProviderConfig("openai")).toMatchObject({
      ...options,
      apiKey: "fake-new-key",
    });
    expect(readFileSync(join(userData.dir, "providers.json"), "utf-8")).toBe(
      before,
    );
    await call(CMD.clearCatalogProviderKey, "openai");
    expect(getProviderStatus("openai")).toMatchObject({
      baseUrl: options.baseUrl,
      actorModel: options.actorModel,
      backendModel: options.backendModel,
      thinking: options.thinking,
      set: false,
    });
    expect(readFileSync(join(userData.dir, "providers.json"), "utf-8")).toBe(
      before,
    );
  });

  it("malformed catalog keys are refused before validation", async () => {
    const { call, checked } = setup("valid");
    for (const key of [undefined, "", "  ", "bad\nkey", "k".repeat(4097)]) {
      expect(
        await call(CMD.setCatalogProviderKey, "gemini", key),
      ).toMatchObject({ ok: false });
    }
    expect(checked).toEqual([]);
  });

  it("a rejected key is not stored and nothing reaches the app", async () => {
    const { call, keys } = setup("rejected");
    expect(await call(CMD.setCatalogProviderKey, "openai", "sk-wrong")).toEqual(
      {
        ok: false,
        reason: "rejected",
      },
    );
    expect(keys).toEqual([]);
    expect(await call(CMD.getProviderKeyStatus, "openai")).toMatchObject({
      set: false,
    });
  });

  it("an unreachable check stores the key, flagged", async () => {
    const { call } = setup("unreachable");
    expect(
      await call(CMD.setCatalogProviderKey, "gemini", "g-key-9999"),
    ).toMatchObject({ ok: true, unverified: true });
  });

  it("clearing a key takes 板砖 off that provider at once", async () => {
    const { call, keys, models } = setup("valid");
    await call(CMD.setCatalogProviderKey, "anthropic", "sk-ant-abcd");
    const settings = join(userData.dir, ".herta", "settings.json");
    mkdirSync(join(userData.dir, ".herta"), { recursive: true });
    writeFileSync(
      settings,
      JSON.stringify({
        models: { actor: "deepseek-v4-pro", backend: "claude-opus-5-5" },
      }),
    );
    await call(CMD.clearCatalogProviderKey, "anthropic");
    expect(keys.at(-1)).toEqual(["anthropic", ""]);
    expect(models.at(-1)).toEqual({
      actorModel: "deepseek-v4-pro",
      backendModel: "deepseek-flash",
      backendRouting: "catalog",
      thinking: "high",
    });
    // The choice stays in the file for when the key comes back.
    expect(readFileSync(settings, "utf-8")).toContain("claude-opus-5-5");
  });

  it("DeepSeek's key, or a name that is no provider, is refused on these channels", async () => {
    const { call } = setup("valid");
    await expect(
      call(CMD.setCatalogProviderKey, "deepseek", "sk-1"),
    ).rejects.toThrow(/not a provider/);
    await expect(call(CMD.getProviderKeyStatus, "minimax")).rejects.toThrow(
      /not a provider/,
    );
  });
});

describe("settings IPC — one keyed pair (owner 2026-11-23)", () => {
  function deps(handlers: Map<string, Handler>) {
    return {
      handle: ((channel: string, fn: Handler) => {
        handlers.set(channel, fn);
      }) as never,
      hooks: {},
      host: () => null,
      workspaceRoot: () => userData.dir,
      voice: {
        synthesizer: null,
        voiceModel: null,
        minimaxVoice: null,
        engine: "local" as const,
        realtimeEnabled: false,
        minimaxFetch: (async () => new Response("")) as never,
        anyMiniMaxKey: () => false,
        minimaxRefusal: () => null,
        stopSpeech: () => {},
      },
    };
  }

  it("the table has a row for every key and for nothing else", () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const rows = settingRows(deps(new Map()));
    expect(Object.keys(rows).sort()).toEqual([...SETTING_KEYS].sort());
  });

  it("a key that is not a setting is refused, read or write, and nothing is written", async () => {
    userData.dir = mkdtempSync(join(tmpdir(), "herta-settings-"));
    const handlers = new Map<string, Handler>();
    registerSettingsHandlers(deps(handlers));
    await expect(settingOf(handlers, "deepSeekKey").get()).rejects.toThrow(
      /not a setting/,
    );
    await expect(settingOf(handlers, "__proto__").set(true)).rejects.toThrow(
      /not a setting/,
    );
    await expect(
      handlers.get(CMD.getSetting)?.(null, { key: "theme" }),
    ).rejects.toThrow(/not a setting/);
    expect(existsSync(join(userData.dir, "settings.json"))).toBe(false);
  });

  it("a write is a user action; a read is the pane loading (dream review 2026-09-22, finding 12)", () => {
    // The session service counts a channel by its name.
    expect(CMD.setSetting.startsWith("settings:set")).toBe(true);
    expect(CMD.getSetting.startsWith("settings:set")).toBe(false);
  });
});
