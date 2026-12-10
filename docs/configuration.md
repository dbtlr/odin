# Configuration

The Odin server reads its Agent from a JSON configuration file. The file holds no secrets: it names the environment variable that holds each secret.

## Where the file is

The server reads the file at the path in the `ODIN_CONFIG` environment variable. A relative path resolves against the server's working directory. When `ODIN_CONFIG` is not set, the server reads `odin.config.json` in its working directory. Under `pnpm dev`, the working directory is `apps/odin`.

`apps/odin/odin.config.example.json` is a starting point. Copy it to `apps/odin/odin.config.json`, which Git ignores, and edit the copy.

## The file

```json
{
  "agent": {
    "name": "Odin",
    "instructions": "You are Odin, a chief of staff. Answer briefly and plainly.",
    "model": {
      "provider": "openai-compatible",
      "baseURL": "https://api.anthropic.com/v1",
      "model": "claude-sonnet-5-5",
      "apiKeyEnv": "ODIN_MODEL_API_KEY"
    }
  }
}
```

The file defines one Agent, under `agent`. A later change that hosts several Agents changes this shape.

| Field                | Type            | Meaning                                                                   |
| -------------------- | --------------- | ------------------------------------------------------------------------- |
| `agent.name`         | non-empty text  | The Agent's name.                                                         |
| `agent.instructions` | non-empty text  | The Agent's instructions. Each Run sends them as the system prompt.       |
| `agent.model`        | model selection | The model that the Agent's Runs call, and how the Odin server reaches it. |

The Odin server rejects a field that is not in this reference, so a misspelled field fails instead of being ignored.

## Model selection

`provider` selects the kind of model access. Its only value is `openai-compatible`.

### `openai-compatible`

An endpoint that serves the OpenAI Chat Completions API (`{baseURL}/chat/completions`). One kind covers both a gateway and a direct provider key:

- **A gateway** such as CLIProxyAPI: `baseURL` is the gateway's address up to and including its API version path, such as `http://gateway.example:8317/v1`. The key is a client key that the gateway issued, and the gateway's model access profile for that key must grant the model named in `model`.
- **A direct provider key**: `baseURL` is the provider's OpenAI-compatible endpoint, such as `https://api.openai.com/v1` or `https://api.anthropic.com/v1`.

| Field       | Type                  | Meaning                                                                     |
| ----------- | --------------------- | --------------------------------------------------------------------------- |
| `provider`  | `"openai-compatible"` | Selects this kind.                                                          |
| `baseURL`   | http or https URL     | The endpoint's base address, up to and including the API version path.      |
| `model`     | non-empty text        | The model identifier the endpoint expects.                                  |
| `apiKeyEnv` | variable name         | The name of the environment variable that holds the API key. Never the key. |

A variable name is letters, digits, and underscores, and does not start with a digit. A value with any other character, such as a pasted key, fails validation, and the error does not repeat it.

The variable named by `apiKeyEnv` must be set, and not empty, in the server's environment.

## Errors

The server reads the file the first time a Run needs it, and keeps that configuration until the server restarts. A change to the file takes effect at the next restart, so a bad edit never stops a running Agent. The server reads the key variable when each Run starts.

A Run that cannot read its configuration does not start, and its error says what to fix. The next Run reads the file again:

- **No file at the path.** The error names the path, `ODIN_CONFIG`, and the example file.
- **The file is not valid JSON, or a field is missing, misspelled, or of the wrong type.** The error names the path and each field at fault.
- **The key variable is not set or is empty.** The error names the variable.
