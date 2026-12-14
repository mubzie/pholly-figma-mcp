# Pholly Figma MCP Configuration and Secrets Guide

Pholly Figma MCP includes a CLI for managing configuration, profiles, secrets, plugin setup, and diagnostics for the in-plugin assistant and local bridge.

---

## Command Reference

### `pholly-figma-mcp config init`
Guided interactive wizard to configure a provider, set model and API key, and test connectivity:
```bash
pholly-figma-mcp config init
# Non-interactive / CI (using environment variable reference):
pholly-figma-mcp config init --non-interactive --preset deepseek --key-ref env:DEEPSEEK_API_KEY
# Or via stdin:
echo "$DEEPSEEK_API_KEY" | pholly-figma-mcp config init --non-interactive --preset deepseek --key-stdin
```

Options:
- `--non-interactive`: Skip prompts; requires `--preset` or `--base-url` (and `--model` when `--base-url` is used without a preset).
- `--preset <id>`: One of `openai`, `openrouter`, `deepseek`, `groq`, `together`, `fireworks`, `ollama`, `lmstudio`, `vllm`.
- `--profile <name>`: Profile name to create/update (defaults to the preset ID, or `default`).
- `--base-url <url>`: Override the preset base URL.
- `--model <model>`: Override the preset default model.
- `--key-ref <ref>`: Store a secret reference (`env:NAME`, `file:/path`, or `keychain:<account>`).
- `--key-stdin`: Read the API key from stdin and store it via keychain or restricted fallback file.

### `pholly-figma-mcp config path`
Print the absolute path to the active `config.json` file:
```bash
pholly-figma-mcp config path
```

### `pholly-figma-mcp config show`
Display the effective configuration, active profile, resolution sources, and masked API key:
```bash
pholly-figma-mcp config show [--profile openai]
pholly-figma-mcp config show --json
pholly-figma-mcp config show --remote # Inspect what the running leader loaded
```

### `pholly-figma-mcp config use <profile>`
Switch the active profile:
```bash
pholly-figma-mcp config use ollama
```

### `pholly-figma-mcp config set`
Create or update profile settings (`--max-iterations` defaults to `24` and is clamped to `1–40`):
```bash
pholly-figma-mcp config set --profile openai \
  --base-url https://api.openai.com/v1 \
  --model gpt-4.1-mini \
  --max-iterations 24
```

### `pholly-figma-mcp config set-key`
Securely store an API key for a profile. Keys are stored in the OS keychain by default, or in a restricted `0600` file under `$XDG_CONFIG_HOME/pholly-figma-mcp/secrets/<profile>.key` when no keychain is available. Keys must never be passed via command line flags or argv:
```bash
pholly-figma-mcp config set-key --profile openai
# Or via standard input:
echo "$OPENAI_API_KEY" | pholly-figma-mcp config set-key --profile openai --stdin
```

### `pholly-figma-mcp config unset-key`
Delete the stored secret key (from OS keychain or fallback file) and clear `apiKeyRef` / `apiKey` for a profile:
```bash
pholly-figma-mcp config unset-key --profile openai
```

### `pholly-figma-mcp config migrate-key`
Move an existing plaintext `apiKey` from `config.json` into the OS keychain (or restricted fallback file):
```bash
pholly-figma-mcp config migrate-key --profile openai
```

### `pholly-figma-mcp config unset`
Remove specific fields (`--base-url`, `--model`, `--max-iterations`) or an entire profile:
```bash
pholly-figma-mcp config unset --profile openai --model
pholly-figma-mcp config unset --profile openai
```

### `pholly-figma-mcp config test`
Test provider reachability, authentication (`GET /models`, 5s timeout), and URL validation:
```bash
pholly-figma-mcp config test [--profile openai]
# Optional one-token completion probe (POST /chat/completions, 10s timeout):
pholly-figma-mcp config test --completion
```

### `pholly-figma-mcp config models`
Query the provider's `GET /models` endpoint (8s timeout) and optionally switch the profile's active model:
```bash
pholly-figma-mcp config models [--profile openai]
pholly-figma-mcp config models --profile openai --set gpt-4.1
```

### `pholly-figma-mcp doctor`
Run full system and environment diagnostics (config JSON syntax, `0600` config/token permissions, provider reachability, leader bridge status, leader vs disk mismatch):
```bash
pholly-figma-mcp doctor
pholly-figma-mcp doctor --json
```

### `pholly-figma-mcp setup [target]`
Copy the bundled Figma plugin into `target` (default: `./pholly-figma-plugin`) with the machine's bridge token, unique plugin ID suffix, and port (`PHOLLY_PORT`, default `1995`) stamped in.

### `pholly-figma-mcp serve`
Start the MCP stdio and local WebSocket/HTTP bridge server (this is the default when no command is given).

---

## Global Options

- `--config <path>`: Custom configuration file path (useful for testing or CI; also accepted as `--config=<path>`).
- `--quiet`: Suppress informational output.
- `--no-color`: Disable colored terminal formatting.
- `--help, -h`: Show command help.
- `--version, -v`: Print package version.

## Exit Codes

- `0`: Success.
- `1`: Configuration, file, secret resolution, or `doctor` check failure.
- `2`: Invalid CLI usage or arguments.
- `3`: Provider reachability, authentication, or completion probe failure.

---

## Secret References

Instead of keeping plaintext API keys in `config.json`, Pholly supports secure secret references:

| Reference Format | Behavior |
|---|---|
| `keychain:<account>` (or `keychain:<service>/<account>`) | Retrieved from the OS Keychain / Credential Manager via `@napi-rs/keyring` or `keytar` (default service: `pholly-figma-mcp`). When storing via `config set-key` / `init` / `migrate-key`, Pholly automatically falls back to a `file:` secret if no keychain is available. |
| `env:VARIABLE_NAME` | Read from environment variable. |
| `file:/path/to/key` | Read from an owner-only restricted regular file (`0600` on Unix) inside `$XDG_CONFIG_HOME/pholly-figma-mcp/secrets/` after `realpath` resolution (trailing newlines trimmed). |

---

## Environment Variables & Precedence

Resolution order for each LLM field (highest to lowest):
1. CLI flags (`--profile`, `--config`)
2. Environment variables:
   - `PHOLLY_LLM_PROFILE`: Overrides the active profile name
   - `PHOLLY_LLM_BASE_URL`: Overrides `baseUrl`
   - `PHOLLY_LLM_MODEL`: Overrides `model`
   - `PHOLLY_LLM_API_KEY`: Overrides `apiKey` / `apiKeyRef`
   - `PHOLLY_LLM_MAX_ITERATIONS`: Overrides `maxIterations` (`1–40`, default `24`)
3. Active profile under `llm.profiles.<name>` in `config.json`
4. Legacy top-level `llm.{baseUrl,model,apiKey,maxIterations}` fields in `config.json`

Other server/bridge environment variables:
- `PHOLLY_PORT`: Bridge HTTP/WebSocket port (default `1995`). Re-run `setup` and re-import the plugin if changed.
- `PHOLLY_TOKEN`: Override the machine bridge bearer token (otherwise stored at `$XDG_CONFIG_HOME/pholly-figma-mcp/token`).
- `PHOLLY_TIMEOUT`: Bridge RPC call timeout in milliseconds (default `30000`).
- `PHOLLY_WS_PING_MS`: WebSocket liveness ping interval in milliseconds (default `15000`).
- `PHOLLY_ALLOW_PRIVATE_IMAGE_HOSTS=1`: Allow `create_image` to fetch from loopback/private/link-local hosts.
- `PHOLLY_STDIO=1`: Force MCP stdio loop even when stdin is a TTY.

---

## Configuration Schema (v1)

Stored at `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json` (fallback `~/.config/pholly-figma-mcp/config.json`), written with owner-only `0600` permissions on Unix and `.bak` backups on updates:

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

Legacy single-object configs (`{ "llm": { "baseUrl", "apiKey", "model", "maxIterations" } }`) continue to work automatically.

---

## Hot Reload

When you edit `config.json` or run `pholly-figma-mcp config use` / `set` / `set-key` / `unset` / `unset-key` / `migrate-key` / `models --set`, the running bridge detects the change (`150 ms` watcher debounce plus a `2,000 ms` polling fallback, or immediately on `SIGHUP`), reloads configuration, and broadcasts `agent-info` to connected plugins without restarting.

- In-flight prompts finish with the configuration captured at prompt start; subsequent prompts use the reloaded configuration.
- Corrupt JSON or I/O errors preserve the last valid configuration.
- Valid files that remove required configuration or keys disable the assistant until fixed.
