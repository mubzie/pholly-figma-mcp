# Config and secret DX plan

Status: implemented in 0.4.0.
Scope: bridge/CLI configuration for the OpenAI-compatible provider used by the in-plugin assistant.
Out of scope: the Figma plugin UI, model choice per prompt, provider APIs that are not OpenAI-compatible, and any secret storage inside Figma.

## 1. Problem

Today the provider is configured once at bridge startup:

- `PHOLLY_LLM_BASE_URL`, `PHOLLY_LLM_MODEL`, `PHOLLY_LLM_API_KEY`, `PHOLLY_LLM_MAX_ITERATIONS` in the environment, or
- `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json` (fallback `~/.config/pholly-figma-mcp/config.json`) with a single `llm` object.

`loadLlmConfig()` runs once in `apps/server/src/index.ts:82`. Changing the model or key requires editing JSON or exporting variables and restarting whichever process owns the bridge. Multi-client setups make this worse: the leader's config wins, followers silently use it, and there is no way to see which config is actually live.

The developer experience target:

> Swap model or key in one command; the running bridge picks it up before the next prompt; current run finishes on the old config; `doctor` explains any failure without printing the secret.

## 2. Goals and non-goals

### Goals

1. One CLI for reading and writing config, with no hand-edited JSON required.
2. Hot reload of provider config, so normal swaps do not need a restart.
3. A safe key path (OS keychain or secret reference) that is as easy as pasting a key.
4. Visible effective config: source of each value, active profile, masked key.
5. Actionable diagnostics: `config test` and `doctor`.
6. Backward compatibility with existing env vars and the current `llm` file shape.
7. No secret in logs, errors, CLI output, process arguments, or `/config`.

### Non-goals

- Changing the plugin UI or protocol. The existing `agent-info` message can carry the model name; no plugin work is required.
- Switching models mid-run. A swap applies to the next prompt.
- Supporting non-OpenAI-compatible providers natively. Presets may exist, but the wire format stays `/chat/completions` plus tools.
- Managing MCP client credentials. The MCP client's own model/key is still the client's concern.
- Command-based secret refs in the first release (deferred; see risks).

## 3. Design principles

1. **The bridge is the secret custodian.** The key never reaches the plugin or the Figma document.
2. **One source of truth, many writers.** Env can override, but `config.json` is the durable store.
3. **Read-only introspection is safe.** `show`, `test`, `doctor`, and `GET /config` never return the key.
4. **Fail specific, not silent.** Replace “assistant disabled” with the exact field, file, and profile.
5. **Backward compatible first.** Existing users keep working through a migration window.
6. **Atomic writes.** A crash must not leave a half-written config.
7. **No prompts in MCP-spawned processes.** Interactive setup is a separate command the human runs.

## 4. Target CLI surface

```text
pholly-figma-mcp config init                    # guided setup, writes config.json
pholly-figma-mcp config path                    # absolute config path
pholly-figma-mcp config show                    # effective config, masked key
pholly-figma-mcp config show --json             # machine-readable, still masked
pholly-figma-mcp config show --remote           # ask the running leader
pholly-figma-mcp config set --profile openai \
  --base-url https://api.openai.com/v1 \
  --model gpt-4.1-mini
pholly-figma-mcp config set-key --profile openai
pholly-figma-mcp config set-key --profile openai --stdin
pholly-figma-mcp config use ollama
pholly-figma-mcp config unset-key --profile openai
pholly-figma-mcp config test [--profile openai]
pholly-figma-mcp config models [--profile openai]
pholly-figma-mcp doctor [--json]
```

Global flags: `--config <path>` (testing/CI), `--quiet`, `--no-color`.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | config or validation error |
| 2 | usage error |
| 3 | network/provider test failure |

`config set-key` reads from a hidden prompt by default, or stdin with `--stdin`. It must never accept the key as a positional argument or an `--api-key` flag, because argv is visible in `ps` and shell history.

## 5. Config schema v1

```json
{
  "version": 1,
  "llm": {
    "active": "openai",
    "maxIterations": 24,
    "profiles": {
      "openai": {
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4.1-mini",
        "apiKeyRef": "keychain:openai"
      },
      "ollama": {
        "baseUrl": "http://127.0.0.1:11434/v1",
        "model": "llama3.2"
      }
    }
  }
}
```

### Compatibility rules

- `version` is optional; missing means legacy.
- If `llm.profiles` is absent, the `llm` object is treated as one profile named `default`.
- If `llm.active` is absent and exactly one profile exists, use it. If several exist and no active profile is set, return a specific error listing profiles.
- Legacy `llm.baseUrl`, `llm.model`, `llm.apiKey`, `llm.maxIterations` remain valid and map to profile `default`.
- Env vars keep overriding. `PHOLLY_LLM_PROFILE` selects a profile for one process.
- Unknown fields are preserved on write (future compatibility), but ignored by the resolver.

### Resolution order

Highest wins:

1. `PHOLLY_LLM_*` environment variables.
2. Active profile fields in `config.json`.
3. Legacy top-level `llm` fields.
4. Defaults: `maxIterations = 24`.

Within a profile, `apiKeyRef` wins over inline `apiKey`. Inline `apiKey` remains supported but is reported as `plaintext` by `config show` and `doctor`.

## 6. Secret references

| Ref | Meaning | Phase |
|---|---|---|
| `env:NAME` | read `process.env.NAME` | 4 |
| `file:/path` | read a file; trim trailing newline; check permissions where possible | 4 |
| `keychain:<service>/<account>` | OS keychain entry | 4 |
| `command:<cmd>` | run a command and read stdout | deferred |

Rules:

- A missing ref is a hard error with the ref name and source (`env:OPENAI_API_KEY is not set`).
- Keychain access is lazy: only resolved when a provider call is made, so `config show` works on a machine without the keychain.
- `config set-key` writes to the keychain and writes only the ref into `config.json`.
- If keychain support is unavailable (native module failure, headless Linux), fall back to `file:` or plaintext with an explicit warning. Never fail silently.
- Fingerprint format: `…abcd` from the last four characters, plus a SHA-256 prefix in `--json` if needed for comparing keys without revealing them.

## 7. Hot reload

Replace the startup constant with a holder:

```ts
type ConfigState = {
  current: ResolvedLlmConfig | null;
  source: ConfigSource;
  loadedAt: number;
  error?: ConfigError;
};
```

- Watch the config directory and file with `fs.watch`, debounce 150 ms, and also poll `mtime` every 2 s as a fallback for filesystems where `fs.watch` is unreliable.
- On change: parse, validate, resolve; on success swap `current` and log `provider config reloaded: model A -> B, profile openai`; on failure keep the old state and log the exact error.
- Capture the resolved config at the start of each agent run. An in-flight run finishes on the old config; the next prompt uses the new one.
- Update the cached `llmConfig` used for `agent-info` and retry/disabled decisions.
- Do not restart, abort, or clear history on reload.
- `SIGHUP` triggers a manual reload as a fallback.

Explicitly out of scope: reloading the bridge token, port, or plugin stamp. Those still require setup/restart.

## 8. Leader introspection endpoint

Add one authenticated, local-only, read-only endpoint:

```http
GET /config
Authorization: Bearer <bridge token>
```

Response (no secret):

```json
{
  "version": "0.4.0",
  "source": {
    "file": "/home/you/.config/pholly-figma-mcp/config.json",
    "profile": "openai",
    "envOverrides": ["PHOLLY_LLM_MODEL"]
  },
  "llm": {
    "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-4.1-mini",
    "maxIterations": 24,
    "apiKey": {
      "configured": true,
      "source": "keychain:openai",
      "fingerprint": "…abcd",
      "plaintext": false
    }
  }
}
```

Use it from `config show --remote` and `doctor` so users can see what the **leader** loaded, not what their shell would load. Followers query the leader; a rejected/untrusted port returns a clear error.

Security: bearer auth, local Host check, no mutation, no key material. Add tests that assert the response never contains the key.

## 9. Diagnostics

### `config test`

1. Resolve the effective config exactly as the bridge does.
2. Validate URL scheme, key requirement, and iteration bounds.
3. Warn on `http://` when the host is not loopback.
4. `GET {baseUrl}/models` with auth, 5 s timeout, report status only.
5. Optionally send a one-token completion with `--completion` (off by default, because it spends money and some providers do not support a cheap probe).
6. Print model, base URL, key source/fingerprint, and pass/fail per check.

### `doctor`

| Check | Failure example |
|---|---|
| config file exists and parses | `CONFIG_INVALID_JSON: line 7` |
| active profile exists | `CONFIG_PROFILE_NOT_FOUND: active "openai", available: ollama` |
| required fields | `CONFIG_MISSING_FIELD: llm.profiles.openai.model` |
| URL scheme | `CONFIG_BAD_URL: ftp://…` |
| remote HTTP warning | `CONFIG_INSECURE_HTTP: non-loopback provider uses http://` |
| key present | `CONFIG_KEY_MISSING: keychain:openai not found` |
| provider reachable | `PROVIDER_UNREACHABLE: connect ETIMEDOUT` |
| provider auth | `PROVIDER_AUTH: HTTP 401` |
| bridge state | `leader pid 1234, config …, model …` |
| leader config matches disk | `MISMATCH: leader model X, disk model Y` |
| token/config permissions | `TOKEN_MODE: 0644, expected 0600` |

`doctor --json` gives stable fields for scripts. Do not include key material anywhere.

## 10. Implementation phases

Estimates assume one engineer familiar with the codebase. They exclude review latency and provider-specific surprises.

### Phase 0 — Foundations and command routing (1–2 days)

**Goal:** make the package a real CLI without changing server behavior.

Tasks:

1. Extract path helpers into `apps/server/src/paths.ts`:
   - `configDir()`, `configFilePath()`, `tokenFilePath()`, `pluginTargetDefault()`.
   - Remove the duplicated `configDir` in `token.ts` and `config.ts`.
2. Add `apps/server/src/cli.ts`:
   - dispatch `setup`, `config …`, `doctor`, and no-arg/serve.
   - `config` commands exit before importing/starting the bridge.
   - keep the existing `setup` behavior and output.
3. Add a typed error module (`errors.ts`) with codes and exit-code mapping.
4. Add a redaction helper (`redact.ts`) used by every output path.
5. Add test scaffolding for temp `XDG_CONFIG_HOME`, fake fetch, and fake keychain.

Deliverables:

- `pholly-figma-mcp config path` prints the path and exits 0.
- No-arg invocation still starts the MCP server exactly as today.
- `setup` output unchanged.

Acceptance:

- `npm run build`, `npm run typecheck`, `npm test` green.
- Existing `config.test.ts` still passes without edits (loader behavior unchanged).

### Phase 1 — Schema v1, resolution, atomic store, first CLI commands (3 days)

**Goal:** model/profile can be swapped by command; restart still required until Phase 2.

Tasks:

1. `config/schema.ts`: types for v1 and legacy; validator with precise errors.
2. `config/resolve.ts`:
   - implement precedence (env > active profile > legacy > defaults);
   - `resolveLlmConfig(env, file, options)`;
   - keep `loadLlmConfig(env)` as a thin wrapper for `agent.ts`.
3. `config/store.ts`:
   - read with size limit and permission check;
   - atomic write: same-directory temp, `0600`, fsync, rename, backup `.bak`;
   - `restrictToOwner` on write;
   - preserve unknown fields.
4. CLI commands: `path`, `show`, `show --json`, `set`, `use`, `unset`.
   - `set` validates URL/model/iterations before writing.
   - `show` prints source per value and masks the key.
5. Migration: legacy file is read as-is; first `set` writes `version: 1` but keeps a backup.
6. Docs section stub for the new commands.

Deliverables:

- `config use ollama` switches the active profile and prints `openai -> ollama`.
- `config set --profile openai --model …` updates only that profile.
- `config show` shows effective model, source, profile, and `apiKey: …abcd (plaintext)` without printing the key.
- A failed write leaves the old file intact.

Acceptance tests:

- resolution matrix (env/profile/legacy/default) × key inline/ref;
- invalid JSON, missing fields, invalid URL, unknown active profile;
- atomic write simulation (temp dir, injected rename failure) leaves valid config;
- backup file exists after write;
- no secret in `show` output or errors.

### Phase 2 — Hot reload and leader introspection (2–3 days)

**Goal:** swap model/key without restarting the bridge; see what the leader loaded.

Tasks:

1. Replace `const llmConfig` with a `ConfigState` holder in `index.ts`.
2. `config/watch.ts`:
   - `fs.watch` on the directory + file, debounce 150 ms;
   - mtime polling fallback every 2 s;
   - validate before swap, keep old on failure, log one line;
   - `SIGHUP` reload.
3. Capture config per agent run; in-flight runs keep the old config.
4. Recompute `agent-info` after reload (model/configured). No plugin code change.
5. `GET /config` with bearer auth and redacted response.
6. `config show --remote` and `config/doctor` plumbing to query the leader; handle rejected/follower modes.
7. Log line on startup: config path, profile, model, key source, and any env overrides.

Deliverables:

- Edit model in config while the bridge runs; next prompt uses the new model; current run finishes.
- Invalid edit logs the exact error and keeps the old model.
- `config show --remote` matches the leader; a follower does not pretend its shell config is live.

Acceptance tests:

- watcher integration: write valid config → state swaps; write invalid → old state retained;
- `/config` requires bearer, rejects non-local Host, never contains the key;
- leader/follower behavior with two processes;
- in-flight run captures old config (unit test with injected config).

### Phase 3 — `config test` and `doctor` (3 days)

**Goal:** turn every common failure into one readable diagnosis.

Tasks:

1. `config test`:
   - resolve, validate, warn on remote HTTP;
   - `GET {baseUrl}/models` with 5 s timeout and auth;
   - optional `--completion` one-token probe;
   - redacted output; exit code 3 on provider failure.
2. `doctor`:
   - checks from section 9;
   - reads `/config` when a bridge is listening;
   - detects disk/leader mismatch and prints both models;
   - checks token/config permissions;
   - `--json` output with stable keys.
3. Error catalog and messages.
4. Tests with a stub HTTP server for 200/401/timeout/HTML responses.

Deliverables:

- `doctor` identifies a missing key, bad profile, bad URL, 401, remote HTTP, and leader mismatch.
- `config test` succeeds against Ollama and a mock OpenAI-compatible server.
- No output contains the key.

### Phase 4 — Secret references and keychain (3–4 days)

**Goal:** make the convenient key path the safe one.

Tasks:

1. `config/secrets.ts`:
   - `env:`, `file:`, `keychain:` refs;
   - lazy resolution at provider-call time;
   - typed errors;
   - injection point for tests.
2. Keychain adapter:
   - prefer a maintained cross-platform native module (for example `@napi-rs/keyring`);
   - lazy import, optional dependency, clear fallback if unavailable;
   - service name `pholly-figma-mcp`, account = profile name.
3. CLI:
   - `config set-key` hidden prompt and `--stdin`;
   - `config unset-key`;
   - `config migrate-key` to move a plaintext key into the keychain.
4. Loader:
   - `apiKeyRef` precedence over `apiKey`;
   - plaintext warning in `show`/`doctor`;
   - require key for non-loopback as today.
5. Tests with a fake keychain; manual matrix for macOS Keychain, Windows Credential Manager, Linux libsecret/headless.

Deliverables:

- `config set-key --profile openai` stores the key in the OS keychain; `config.json` contains only `keychain:openai`.
- `config show` never prints the key.
- Without a keychain, `set-key` falls back to a restricted file with a warning, or refuses with a clear message.

### Phase 5 — Presets, init, model discovery, docs and release (3 days)

**Goal:** a new user goes from zero to a working model in under two minutes.

Tasks:

1. `config init` interactive wizard:
   - preset provider list, base URL default, model prompt, hidden key prompt, write config, run `config test`.
   - `--non-interactive` flags for CI.
2. Provider presets:
   - OpenAI, OpenRouter, Groq, DeepSeek, Together, Fireworks, Ollama, LM Studio, vLLM.
   - presets supply base URL only; the model stays user-supplied.
3. `config models`: query `GET /models`, print ids, optionally set the active model.
4. Docs:
   - `../config.md` with every command, schema, precedence, keychain, doctor output;
   - README update: quick start, swap model/key, migration from env vars;
   - `../config.example.json`;
   - CHANGELOG entry.
5. Release:
   - bump to `0.4.0` (minor; no breaking tool/plugin changes);
   - publish via the release workflow;
   - post-publish smoke on a clean machine.

Deliverables:

- Fresh install → `config init` → `config test` passes → bridge uses the model.
- Docs cover env, file, profiles, keychain, hot reload, doctor.
- No plugin re-import required.

## 11. File map

Planned additions and changes:

```text
apps/server/src/
  cli.ts                     command dispatch
  cli/
    config.ts                config subcommands
    doctor.ts                doctor command
    output.ts                formatting, color, masking
  config/
    schema.ts                v1/legacy types and validation
    resolve.ts               precedence and effective config
    store.ts                 read, atomic write, backup
    secrets.ts               env/file/keychain refs
    watch.ts                 hot reload
    errors.ts                config error codes
  paths.ts                   config/token/plugin paths
  redact.ts                  secret redaction
  index.ts                   holder + watcher + /config
  config.test.ts             split into config/*.test.ts
  cli/*.test.ts              command tests
docs/
  config.md                  user documentation
docs/config.example.json
```

## 12. Testing plan

### Unit

- precedence matrix: env, active profile, legacy, defaults;
- profile selection and `PHOLLY_LLM_PROFILE`;
- key ref resolution: env/file/keychain success, missing, unreadable, empty;
- validation errors and exit-code mapping;
- redaction: known key shapes, short keys, JSON values, error bodies;
- atomic write and backup;
- watcher debounce and invalid-config retention.

### Integration

- spawn `dist/index.js config …` with a temp `XDG_CONFIG_HOME`;
- start a bridge with a mock provider, change config, assert the next request uses the new model;
- `GET /config` auth, Host check, redaction;
- leader/follower: follower does not expose its own config as live;
- `doctor` against a stub server for 200/401/timeout;
- `set-key` with a fake keychain adapter.

### Manual

- macOS Keychain, Windows Credential Manager, Linux with and without libsecret;
- Ollama and one hosted provider;
- config swap while a prompt is running;
- invalid JSON while the bridge is running;
- `doctor` with the leader on a different config file.

### Security tests

- no key in stdout/stderr of any command;
- no key in `/config`;
- no key in error messages from provider failures;
- `set-key` does not accept the key via argv;
- config and backup files are `0600`/owner-only;
- remote `http://` produces a warning.

## 13. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| `fs.watch` unreliable on network filesystems/Windows | missed reload | mtime polling fallback + `SIGHUP` |
| Atomic rename differs on Windows | corrupt write | same-dir temp, retry, keep `.bak` |
| Native keychain module fails to install | broken installs | optional dependency, lazy import, `file:`/plaintext fallback with warning |
| Config schema migration bugs | startup failure | `version`, backup, migration tests, keep legacy reader |
| Multi-client confusion | user edits wrong config | `show --remote`, `doctor`, startup log with path/profile |
| Secret leaked in logs | breach | central redaction, tests, no key in argv, `/config` redaction |
| Remote HTTP provider | key in cleartext | warn in `set`, `test`, `doctor`, startup; consider hard error in a major |
| Provider probe costs money | surprise bill | `/models` by default; completion probe opt-in |
| Model swap mid-run | inconsistent run | capture config per run; apply next prompt |
| Command secret refs execute code | RCE from tampered config | defer; if added, require explicit opt-in and allowlist |

## 14. Backward compatibility and release

- Existing env vars continue to work with the same precedence.
- Existing single-`llm` `config.json` files continue to load.
- `loadLlmConfig(env)` remains for `agent.ts`; new resolver wraps it.
- No changes to tool names, plugin protocol, token, or setup.
- Version `0.4.0` (minor). A future major can make remote `http://` an error and remove plaintext keys.
- Publish only after the manual matrix and the automated suite are green.

## 15. Open questions

1. Is a native keychain dependency acceptable, or should the first release ship `env:`/`file:` refs only and defer keychain?
2. Should `config test` ever send a completion by default, or stay `/models` only?
3. Should the bridge expose `POST /config/reload`, or is file watching plus `SIGHUP` enough?
4. Should `config init` write to the XDG path or a project-local path by default? XDG is safer for MCP clients.
5. Do we need per-profile `maxIterations`, or is one global value enough?
6. Should `config show` include a SHA-256 fingerprint of the key for comparison, or is the last-four suffix enough?

## 16. Definition of done

- [ ] `config path`, `show`, `set`, `use`, `set-key`, `test`, `doctor` implemented and documented.
- [ ] Hot reload applies model/key changes to the next prompt without restart.
- [ ] `GET /config` is authenticated, local-only, read-only, and secret-free.
- [ ] Keychain path works on macOS, Windows, and Linux, with a documented fallback.
- [ ] Existing env/file users see no behavior change.
- [ ] Unit, integration, and security tests pass; manual matrix recorded.
- [ ] `README.md`, `../config.md`, `../config.example.json`, and `CHANGELOG.md` updated.
- [ ] `0.4.0` published and smoke-tested from a clean install.
- [ ] No secret appears in any output, log, or endpoint.
