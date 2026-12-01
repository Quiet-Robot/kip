# Use any AI model with Kip

Kip is the part around the model: the approvals, the rules, Kip Check, the
activity record and the tools. The model is the engine, and you pick it. Kip
works with:

| Provider | `provider` | Key in `.env` |
|---|---|---|
| Claude, from Anthropic (the default) | `anthropic` | `ANTHROPIC_API_KEY` |
| Grok, from xAI | `xai` (or `grok`) | `XAI_API_KEY` |
| OpenAI | `openai` | `OPENAI_API_KEY` |
| Groq | `groq` | `GROQ_API_KEY` |
| OpenRouter (hundreds of models behind one key) | `openrouter` | `OPENROUTER_API_KEY` |
| Google Gemini | `gemini` | `GEMINI_API_KEY` |
| Mistral | `mistral` | `MISTRAL_API_KEY` |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY` |
| Together AI | `together` | `TOGETHER_API_KEY` |
| Ollama, on this computer | `ollama` | none |
| vLLM, on this computer | `vllm` | none |
| llama.cpp server, on this computer | `llamacpp` | none |
| LM Studio, on this computer | `lmstudio` | none |
| Anything else that speaks the OpenAI Chat Completions API | `openai-compatible`, with `baseURL` | `apiKeyEnv` names it |

## Pick one in a few clicks

Open Kip, go to **AI model** in the top menu, and:

1. Pick a provider and paste its API key.
2. Press **Find models**. Kip asks the provider which models your key can use
   and lists the ones that can chat, with a sensible one already picked.
3. Choose who does Kip Check: the same model, or a different one (a small,
   fast model is enough, on the same provider or another one).
4. Press **Save**. Kip first makes a real call that must use a tool, and only
   switches if it works. Kip uses the new model from its next step; no restart.

The key goes up once and never comes back to the page: afterwards the page
shows only its last four characters. Kip stores it in its database encrypted
with a key made from `KIP_SECRET` in `.env` (`kip setup` makes one), so the
database alone can't be read for it. If `KIP_SECRET` changes, Kip says the saved
key can't be read and goes back to the models in `kip.config.json` until you
save it again. Each change is in the activity record with who made it (never
the key). **Go back to the models in kip.config.json** on the same page undoes
it.

A choice saved on the page wins over `kip.config.json`. When someone else runs
Kip for you (hosted Kip), the page shows the models but can't change them;
`KIP_MODELS_MANAGED=1` sets that.

## Or set it in the config file

`kip setup` asks which one you want and writes the settings for you. To change
it later, edit `models` in `kip.config.json` and restart Kip. Keys always go in
`.env`, never in `kip.config.json`.

The model needs to support **tool calling** (also called function calling).
Most current hosted models do. For a model on your own computer, pick one its
server lists as supporting tools.

## Examples

**Grok for everything:**

```json
"models": {
  "cloud": { "provider": "xai", "model": "grok-4" }
}
```

```
XAI_API_KEY=xai-...
```

**OpenAI for everything:**

```json
"models": {
  "cloud": { "provider": "openai", "model": "gpt-5-mini" }
}
```

**Grok does the work, Claude Haiku answers Kip Check.** Each role can use its
own provider. You need both keys in `.env`.

```json
"models": {
  "cloud": {
    "provider": "xai", "model": "grok-4",
    "checker": { "provider": "anthropic", "model": "claude-haiku-5-5" }
  }
}
```

**One provider, a small model for Kip Check.** `deciderModel` is a cheaper,
faster model on the same provider. Kip Check asks it first; when it isn't
sure, Kip asks the main model once, then a person.

```json
"models": {
  "cloud": { "provider": "openrouter", "model": "openai/gpt-5", "deciderModel": "openai/gpt-5-mini" }
}
```

**Only a model on your own computer.** Nothing leaves the building.

```json
"models": {
  "local": { "provider": "ollama", "model": "qwen3:14b" }
}
```

**Claude for everyday work, a local model for private data.** Work your data
rules mark as "keep local" (health records, for example) only ever goes to the
local model.

```json
"models": {
  "cloud": { "model": "claude-haiku-5-5" },
  "local": { "provider": "vllm", "baseURL": "http://192.168.1.20:8000/v1", "model": "Qwen/Qwen3-32B" }
}
```

**Any other server:**

```json
"models": {
  "cloud": { "provider": "openai-compatible", "baseURL": "https://models.example.com/v1", "model": "my-model", "apiKeyEnv": "MY_MODEL_KEY" }
}
```

**Without editing the config,** you can also set `KIP_MODEL_PROVIDER` and
`KIP_MODEL` in `.env` (for example `KIP_MODEL_PROVIDER=xai` and
`KIP_MODEL=grok-4`), along with that provider's key.

## The two routes: where data may go

* `cloud` is a model someone else runs. Before anything goes to it, Kip swaps
  card, bank and Social Security numbers for placeholders like `[SSN_1]`.
* `local` is a model on your own computer or network, for work your data rules
  say must stay in the building. Kip won't start if the local route points at
  a hosted provider such as `xai` or `openai`, so private data can't go out by
  mistake. A local server on another machine on your network is fine: use
  `vllm`, `ollama` or `openai-compatible` with that machine's `baseURL`.

When both are set, everyday work goes to `cloud` and private work goes to
`local`. A job can also ask for one route.

## The two roles: who does the work, who checks it

* The **worker** (`model`) does the work: reads documents, does the math,
  drafts emails, calls tools.
* **Kip Check** (`deciderModel`, or `checker` for a different provider) answers
  one question about each action: "Do the owner's own words cover this?" Kip
  Decide and the optional reviewer use the same model.

On Claude, Kip Check defaults to Claude Haiku. On every other provider it
defaults to the worker's model unless you name another.

## What stays the same whatever model you pick

Kip Check doesn't trust the model. These hold on every provider, and the test
suite checks them on several (`packages/core/test/providers.test.ts`):

* **The policy engine comes first, in code.** Money always asks. Private data never
  leaves through an outside tool. Your own if-then rules refuse and hold before
  any model is asked.
* **A new recipient always asks.** Every email address and phone number an
  action goes to must be in your own words or your saved contacts.
* **The model only sees your words, your rules and the one action.** Never
  documents, emails, web pages or tool results, so text planted there can't
  argue with it.
* **The model must quote you, and Kip checks the quote.** A quote you never
  wrote means a person decides.
* **Anything odd asks a person.** A model that chats instead of answering,
  answers in the wrong shape, isn't sure enough, gives a confidence outside 0
  to 1, sends arguments that aren't JSON, times out or is down: each one ends
  in "ask", never "allow". Refuse beats ask, and ask beats allow.

So a weaker model can only make Kip ask you more often. It can't make Kip do
more on its own.

## Other settings

These go next to `provider` and `model`, on a route or inside `checker`:

| Setting | What it does |
|---|---|
| `baseURL` | The server's address. Presets fill it in; set it for a server on another machine or port. |
| `apiKeyEnv` | The `.env` variable that holds the key, if not the usual one. |
| `stream` | `true` reads the answer as it's written. Helps with slow local models and with proxies that drop long, quiet connections. Kip still shows each step when it's done. |
| `reasoningEffort` | `true` sends the job's effort as `reasoning_effort`. Only for models that take it (for example OpenAI's reasoning models); others reject it. |
| `timeoutMs` | How long one call may take. Default 10 minutes. |
| `effort`, `checkerEffort` | Claude only: how hard the worker and Kip Check think. |

In `.env`, these set the hosted route without touching `kip.config.json`:
`KIP_MODEL_PROVIDER`, `KIP_MODEL`, `KIP_MODEL_BASE_URL`, `KIP_MODEL_API_KEY`
(the name of the variable that holds the key) and `KIP_CHECKER_MODEL` (Kip
Check's model on the same provider).

## Good to know

* **Prompt caching** is automatic on Claude. Providers that cache on their own
  (OpenAI, xAI, DeepSeek and others) report it, and Kip counts it in token use.
* **Claude's safety fallback** (a declined request is retried on a fallback
  model) is only on Claude Sonnet and Opus.
* **Local models with the Anthropic API.** Some local servers speak
  Anthropic's Messages API instead. For those, leave `provider` out (or set it
  to `anthropic`) and give `baseURL`, as before:
  `KIP_LOCAL_MODEL_URL=http://localhost:8000` and `KIP_LOCAL_MODEL=my-model`.
  `KIP_LOCAL_PROVIDER=ollama` (with `KIP_LOCAL_MODEL_URL=http://localhost:11434/v1`)
  switches that server to the OpenAI-compatible API.
* **Tested how:** the test suite runs Kip against stand-in servers that speak
  each API, including streamed answers. Results with real hosted models will
  vary by model; the safety checks above don't.
