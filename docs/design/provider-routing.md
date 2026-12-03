# Provider routing after the December 2026 upstream merge

The fork retains `ProviderSettings`, `activeProvider`, `providers.json`, arbitrary
model IDs and base URLs, and `openai-compat`. Upstream's model catalog adds an
optional route for the coding backend; it does not select Herta's active provider.

## Configuration and credentials

- `models.backendRouting: "active"` uses the active provider's backend model,
  credential, endpoint and effort. A gateway model named `gpt-*` or `claude-*`
  stays on that gateway.
- `"catalog"` explicitly selects the coding backend's provider from the catalog.
  It uses that provider's own stored key and saved endpoint. DeepSeek's credential
  is held separately from the active provider's credential.
- Existing non-DeepSeek configurations stay on the active route. A default
  DeepSeek installation without custom model/endpoint options keeps its previous
  model choices and can use the catalog. `effectiveModels` resolves both boot and
  live settings; switching back to the active route restores the provider options.
- Herta, router and supervisor retain the fork's active-provider configuration.
  The model pane disables its actor selector when a provider-specific model or
  environment override owns that model.
- Saving a key alone preserves `providers.json`. Catalog keys have separate IPC
  commands from the fork's full provider configuration commands. Neither returns
  plaintext keys to the renderer.
- GUI keys come from the secure store in both installed and development runs.
  The CLI retains its explicit environment-key support.

Provider and endpoint changes still require a restart. The running service keeps
an identity of the non-secret provider options captured at boot. While persisted
options differ, model/effort live writes are refused and replacement keys are
stored without handing them to old endpoints. The model pane displays the
restart requirement. Clearing a key still removes it from the running host.

The Windows fork keeps its existing synchronous safeStorage API and on-disk key
formats rather than introducing a second secret cache during this merge. The new
Gemini secret uses the same store. A later async-store migration must preserve
these provider options and the endpoint/key consistency rule above.

## Request compatibility

The backend uses the new reasoning-payload-aware translators for OpenAI and
Anthropic. Every new translator also includes `scopedRepoInstructions` (and the
actor-frame `repoInstructions` slot), so fork project rules survive delegation.

Active OpenAI/compatible models retain their previous API token-limit defaults.
An active OpenAI model with thinking off receives no reasoning parameters; active
Anthropic keeps its existing 8192-token default and separate output effort.
Catalog models use the upstream catalog's reasoning and token defaults.

## Windows voice verification

The package stages exact `sherpa-onnx-node` / `sherpa-onnx-win-x64` versions as real
sibling directories. The gate requires the addon and all dependent Windows x64
DLLs, rejects foreign platforms, symlinks and embedded model files, and checks the
actual `win-unpacked/resources` tree after packaging.

Windows CI additionally downloads the code-pinned `herta-best-e72` archive into a
temporary directory, verifies its size and SHA-256, and synthesizes Chinese speech
with the worker inside `app.asar` under Electron's utility process. The temporary
model is removed; the installer still requires the user's in-app model download.
Missing legacy prerecorded clips and the MiniMax reference remain warning-only.
