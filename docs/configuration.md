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
| `agent.name`         | non-empty text  | The Agent's name. The Thread store keys the Agent by it.                  |
| `agent.instructions` | non-empty text  | The Agent's instructions. Each Run sends them as the system prompt.       |
| `agent.model`        | model selection | The model that the Agent's Runs call, and how the Odin server reaches it. |
| `store`              | object          | Optional. Where the Thread store keeps its data.                          |
| `store.file`         | non-empty text  | The Thread store's SQLite database file. Defaults to `odin.db`.           |

A relative `store.file` resolves against the server's working directory, like `ODIN_CONFIG`. The server creates the file when it does not exist. SQLite also keeps `-wal` and `-shm` files beside it. Git ignores `odin.db` and those files. See [thread-store.md](thread-store.md) for what the store holds.

Renaming the Agent in the file makes a new Agent in the Thread store. Changing its instructions or model updates the stored Agent.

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

The server reads the file when it opens the Thread store for [recovery at boot](thread-store.md#recovery-at-boot), as its server entry loads, or else the first time a request needs it. Under the development server and under `vp preview`, the entry loads at the first request of any kind. The server keeps that configuration until it restarts. A file that cannot be read when the entry loads is logged, and the server keeps running. When the first requests overlap, the first successful read is the one kept. A change to the file takes effect at the next restart, so a bad edit never stops a running Agent. The server reads the key variable when each Run starts.

A request that cannot read the configuration fails, and its error says what to fix; a Run does not start. Until the server has read the file successfully, each request reads it again, so fixing one of these takes effect at the next request:

- **No file at the path.** The error names the path, `ODIN_CONFIG`, and the example file.
- **The file is not valid JSON, or a field is missing, misspelled, or of the wrong type.** The error names the path and each field at fault.

A Run also does not start when the key variable is not set or is empty, and the error names the variable. The file has already been read successfully by then, so fixing this one takes a restart: set the variable in the server's environment, or change `apiKeyEnv` in the file, then restart the server.
