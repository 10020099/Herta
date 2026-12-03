import { useEffect, useRef, useState } from "react";
import { useHertaBridge } from "../../context/HertaBridgeContext.js";
import type { MessageKey } from "../../i18n/keys.js";
import { useT } from "../../i18n/LocaleProvider.js";
import type {
  ModelCatalog,
  ModelConfig,
  ModelOption,
  ProviderId,
} from "../../ipc/bridge-types.js";
import { Select } from "./Select.js";
import { SettingRow } from "./SettingRow.js";
import { useRememberedSetting } from "./settings-snapshot.js";

/** What a bridge from before ADR 0088 offers: the two DeepSeek models, for
 *  both roles. Main's catalog replaces it on the first read. */
const DEEPSEEK_ONLY: ModelCatalog = {
  herta: [
    {
      id: "deepseek-v4-pro",
      provider: "deepseek",
      label: "DeepSeek Pro",
      preferred: true,
    },
    {
      id: "deepseek-flash",
      provider: "deepseek",
      label: "DeepSeek Flash",
      preferred: false,
    },
  ],
  banzhuan: [
    {
      id: "deepseek-v4-pro",
      provider: "deepseek",
      label: "DeepSeek Pro",
      preferred: false,
    },
    {
      id: "deepseek-flash",
      provider: "deepseek",
      label: "DeepSeek Flash",
      preferred: true,
    },
  ],
  keyed: ["deepseek"],
};

/** The real handler's defaults (actor Pro, owner 2026-08-17; 板砖 the
 *  flash, ADR 0048 §5a/§5b), so the rows never flash a wrong pick while the
 *  read is in flight. Keep in lockstep with main's `DEFAULT_*_MODEL`. */
const DEFAULT_MODELS: ModelConfig = {
  actor: "deepseek-v4-pro",
  backend: "deepseek-flash",
};

type BackendProvider = ProviderId | "active";

const PROVIDER_ORDER: readonly ProviderId[] = [
  "deepseek",
  "anthropic",
  "openai",
  "gemini",
];

const PROVIDER_NAME: Record<ProviderId, MessageKey> = {
  deepseek: "keys.provider.deepseek",
  anthropic: "keys.provider.anthropic",
  openai: "keys.provider.openai",
  gemini: "keys.provider.gemini",
};

function providerOfModel(
  options: readonly ModelOption[],
  id: string,
): ProviderId {
  return options.find((o) => o.id === id)?.provider ?? "deepseek";
}

/**
 * Settings → 模型 (ADR 0081, ADR 0088 §21): one group of rows per role.
 * 大黑塔 picks her model — DeepSeek's two until the ADR's step 3; 板砖
 * picks a provider, then one of its models. A provider without a key is
 * listed and not pickable, with a word saying it needs one (Settings → API
 * 密钥). The effort stays on the 差分协处理器 pane. Live: main hands a pick
 * to the running host — Herta's next turn, 板砖's next delegation — and
 * refuses one it cannot run; the row then snaps back. The prediction's
 * section is the ADR's step 4.
 */
export function ModelSettings(): JSX.Element {
  const t = useT();
  const { bridge } = useHertaBridge();
  const supported = bridge.settingKeys.includes("model");
  const [models, setModels] = useRememberedSetting(
    bridge,
    "models.config",
    DEFAULT_MODELS,
  );
  const [failed, setFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Once the user picks, the in-flight read must not clobber the pick.
  const touchedRef = useRef(false);
  // Latest-wins: only the newest failed write may snap back.
  const writeSeqRef = useRef(0);

  useEffect(() => {
    if (!bridge.settingKeys.includes("model")) return;
    let alive = true;
    bridge.getSetting("model").then(
      (c) => {
        if (alive && !touchedRef.current) setModels(c);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, setModels]);

  const catalog = models.catalog ?? DEEPSEEK_ONLY;
  const keyed = new Set(catalog.keyed);

  const write = (next: {
    actor: string;
    backend: string;
    backendRouting?: "active" | "catalog";
  }): void => {
    const prev = models;
    writeSeqRef.current += 1;
    const seq = writeSeqRef.current;
    touchedRef.current = true;
    setModels({ ...models, ...next });
    setFailed(false);
    void bridge.setSetting("model", next).catch(() => {
      if (seq !== writeSeqRef.current) return;
      setModels(prev);
      setFailed(true);
    });
  };

  const backendProvider: BackendProvider =
    models.backendRouting === "active"
      ? "active"
      : providerOfModel(catalog.banzhuan, models.backend);
  const actorEditable = models.actorEditable !== false;
  const actorOptions = actorEditable
    ? catalog.herta.map((m) => ({ value: m.id, label: m.label }))
    : [{ value: models.actor, label: models.actor }];
  const providers = PROVIDER_ORDER.filter((p) =>
    catalog.banzhuan.some((m) => m.provider === p),
  );
  const onProvider = (p: BackendProvider): void => {
    if (p === "active") {
      write({
        actor: models.actor,
        backend: models.activeBackendModel ?? models.backend,
        backendRouting: "active",
      });
      return;
    }
    const ofIt = catalog.banzhuan.filter((m) => m.provider === p);
    const pick = ofIt.find((m) => m.preferred) ?? ofIt[0];
    if (pick === undefined) return;
    write({ actor: models.actor, backend: pick.id, backendRouting: "catalog" });
  };

  return (
    <>
      <p className="settings-intro">{t("models.intro")}</p>
      {models.restartRequired && (
        <p className="settings-note">{t("common.restartToApply")}</p>
      )}
      {/* In the pane itself, not a scrolling `.settings-rows` list: the
          list's box cut the provider menu off under its last row (checked
          in the app, 2026-12-02), and three rows fit without one. */}
      {supported && (
        <>
          <p className="settings-rows-label">{t("models.herta")}</p>
          <SettingRow
            title={t("models.actor")}
            description={t(
              actorEditable ? "models.actorDesc" : "models.actorProviderDesc",
            )}
            control={
              <Select<string>
                value={models.actor}
                ariaLabel={t("models.actor")}
                disabled={!actorEditable || models.restartRequired}
                options={actorOptions}
                onChange={(v) =>
                  write({
                    actor: v,
                    backend: models.backend,
                    ...(models.backendRouting
                      ? { backendRouting: models.backendRouting }
                      : {}),
                  })
                }
              />
            }
          />
          <p className="settings-rows-label">{t("models.banzhuan")}</p>
          <SettingRow
            title={t("models.provider")}
            description={t("models.providerDesc")}
            control={
              <Select<BackendProvider>
                value={backendProvider}
                disabled={models.restartRequired}
                ariaLabel={t("models.provider")}
                options={[
                  ...(models.activeProvider
                    ? [
                        {
                          value: "active" as const,
                          label: t("models.activeProvider", {
                            provider: models.activeProvider,
                          }),
                        },
                      ]
                    : []),
                  ...providers.map((p) => ({
                    value: p,
                    label: t(PROVIDER_NAME[p]),
                    ...(keyed.has(p)
                      ? {}
                      : { disabled: true, hint: t("models.needsKey") }),
                  })),
                ]}
                onChange={onProvider}
              />
            }
          />
          <SettingRow
            title={t("models.backend")}
            description={t("models.backendDesc")}
            control={
              <Select<string>
                value={models.backend}
                ariaLabel={t("models.backend")}
                disabled={
                  backendProvider === "active" || models.restartRequired
                }
                options={
                  backendProvider === "active"
                    ? [{ value: models.backend, label: models.backend }]
                    : catalog.banzhuan
                        .filter((m) => m.provider === backendProvider)
                        .map((m) => ({ value: m.id, label: m.label }))
                }
                onChange={(v) =>
                  write({
                    actor: models.actor,
                    backend: v,
                    backendRouting: "catalog",
                  })
                }
              />
            }
          />
        </>
      )}
      {failed && <p className="settings-note">{t("common.couldntSave")}</p>}
      {!failed && loadFailed && (
        <p className="settings-note">{t("settings.loadFailed")}</p>
      )}
    </>
  );
}
