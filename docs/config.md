# Pholly Figma MCP Configuration and Secrets Guide

Pholly Figma MCP includes a CLI for managing configuration, profiles, and secrets for the in-plugin assistant.

---

## Command Reference

### `pholly-figma-mcp config init`
Guided interactive wizard to configure a provider, set model and API key, and test connectivity.
```bash
pholly-figma-mcp config init
# Non-interactive / CI (using environment variable reference):
pholly-figma-mcp config init --non-interactive --preset deepseek --key-ref env:DEEPSEEK_API_KEY
# Or via stdin:
echo "$DEEPSEEK_API_KEY" | pholly-figma-mcp config init --non-interactive --preset deepseek --key-stdin
```

### `pholly-figma-mcp config path`
Print the absolute path to the active `config.json` file:
```bash
pholly-figma-mcp config path
```

### `pholly-figma-mcp config show`
Display the effective configuration, active profile, resolution sources, and masked API key:
```bash
pholly-figma-mcp config show
pholly-figma-mcp config show --json
pholly-figma-mcp config show --remote # Inspect what the running leader loaded
```

### `pholly-figma-mcp config use <profile>`
Switch the active profile:
```bash
pholly-figma-mcp config use ollama
```

### `pholly-figma-mcp config set`
Create or update profile settings:
```bash
pholly-figma-mcp config set --profile openai \
  --base-url https://api.openai.com/v1 \
  --model gpt-4.1-mini \
  --max-iterations 24
```

### `pholly-figma-mcp config set-key`
Securely store an API key for a profile. Keys are stored in the OS keychain by default, or in a restricted `0600` file on systems without a keychain. Keys must never be passed via command line flags or argv:
```bash
pholly-figma-mcp config set-key --profile openai
# Or via standard input:
echo "$OPENAI_API_KEY" | pholly-figma-mcp config set-key --profile openai --stdin
```

### `pholly-figma-mcp config unset-key`
Delete the stored secret key for a profile:
```bash
pholly-figma-mcp config unset-key --profile openai
```

### `pholly-figma-mcp config migrate-key`
Move an existing plaintext `apiKey` from `config.json` into the OS keychain:
```bash
pholly-figma-mcp config migrate-key --profile openai
```

### `pholly-figma-mcp config unset`
Remove fields or entire profiles:
```bash
pholly-figma-mcp config unset --profile openai --model
pholly-figma-mcp config unset --profile openai
```

### `pholly-figma-mcp config test`
Test provider reachability, authentication, and URL validation:
```bash
pholly-figma-mcp config test [--profile openai]
# Optional one-token completion probe:
pholly-figma-mcp config test --completion
```

### `pholly-figma-mcp config models`
Query the provider's `GET /models` endpoint and optionally switch the profile's active model:
```bash
pholly-figma-mcp config models [--profile openai]
pholly-figma-mcp config models --profile openai --set gpt-4.1
```

### `pholly-figma-mcp doctor`
Run full system and environment diagnostics (JSON syntax, permissions, provider reachability, leader bridge status, leader vs disk mismatch):
```bash
pholly-figma-mcp doctor
pholly-figma-mcp doctor --json
```

---

## Global Options

- `--config <path>`: Custom configuration file path (useful for testing or CI).
- `--quiet`: Suppress informational output.
- `--no-color`: Disable colored terminal formatting.
- `--help, -h`: Show command help.
- `--version, -v`: Print package version.

---

## Secret References

Instead of keeping plaintext API keys in `config.json`, Pholly supports secure secret references:

| Reference Format | Behavior |
|---|---|
| `keychain:<account>` | Retrieved securely from the OS Keychain / Credential Manager (via `@napi-rs/keyring`; falls back to restricted `0600` file if unavailable) |
| `env:VARIABLE_NAME` | Read from environment variable |
| `file:/path/to/key` | Read from an owner-only restricted file (`0600` on Unix) inside the Pholly secrets directory (`$XDG_CONFIG_HOME/pholly-figma-mcp/secrets/`, trimmed trailing newlines) |

---

## Configuration Schema (v1)

Stored at `$XDG_CONFIG_HOME/pholly-figma-mcp/config.json` (fallback `~/.config/pholly-figma-mcp/config.json`):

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

---

## Hot Reload

When you edit configuration or run `pholly-figma-mcp config use` / `set` / `set-key`, the running bridge picks up the changes immediately without restarting. In-flight prompts finish with the configuration captured at prompt start, and subsequent prompts use the reloaded configuration.
