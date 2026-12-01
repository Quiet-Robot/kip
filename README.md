# Kip

**Kip by Quiet Robot is a private AI helper for small businesses.** It looks
things up in your own documents and contacts, works out numbers, drafts emails
and updates your records. It runs on your own computer, and it stops and asks
before anything important happens.

![Kip asking for an OK before sending an email](docs/screenshots/run-desktop.png)

## Try it in two minutes

You don't need anything installed first, and no API key for the demo.

**Mac or Linux:** open Terminal and run

```bash
curl -fsSL https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.sh | sh
```

**Windows** (new: it passes our automated checks on Windows, but hasn't been
tried on a real PC yet, so please [tell us](https://github.com/Quiet-Robot/kip/issues)
how it goes): open PowerShell and run

```powershell
irm https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.ps1 | iex
```

The installer brings its own copy of Node.js, puts Kip in a folder of its own
(`~/.kip`, or `%LOCALAPPDATA%\Kip` on Windows), adds a `kip` command, and asks
whether to start the demo. No administrator password is needed. Read
[install.sh](install.sh) or [install.ps1](install.ps1) first if you like; they're
short. Afterwards, `kip demo` starts the demo again, and `kip update` updates Kip.

**Developers** with Node.js 22.13+ and git can run it from a checkout instead:

```bash
git clone https://github.com/Quiet-Robot/kip.git
cd kip
npm install
npm run demo
```

Open http://localhost:8484, sign in with any name and the password `kip-demo`,
pick **Ask Kip** and paste:

> Work out a quote for sara@example.com: two service calls, one after hours. Draft the email.

Kip looks up the prices, does the math, drafts the email, and then waits for you
to approve or decline sending it. You can also ask about the sample business's
prices, hours, service area and policies.

Without an API key, a simple script plays the part of the AI, so the demo only
knows greetings, the sample documents and quotes, and nothing leaves your
computer. **To try it with Claude,** put `ANTHROPIC_API_KEY=your-key` in the
`.env` file in your Kip folder (`kip setup` does this for you) and run
`kip demo` again. The demo then uses Claude Haiku, which is fast and
inexpensive; set `KIP_DEMO_MODEL` to try another model. Either way, everything
else is the real Kip, and emails only go to the Outbox.

## Set it up for your business

```bash
kip setup     # asks for your business name, an office password and which AI model to use
kip start     # then open http://localhost:8484
```

(From a checkout, use `npm run setup` and `npm start`.) On Windows you can also
use **Kip** in the Start menu. Setup takes a minute. It asks for:

1. **Your business name.**
2. **An office password.** Everyone who uses Kip signs in with their own name
   and this password. Leave it blank and Kip makes one for you.
3. **Which AI model to use, and its API key.** Claude is the default: get a
   key at [console.anthropic.com](https://console.anthropic.com) (Settings >
   API keys). You can also pick Grok, OpenAI, Groq, OpenRouter, Gemini and
   others, or a model running on your own computer (see
   [docs/MODELS.md](docs/MODELS.md)). You can skip the key and add it to
   `.env` later.
4. **Your documents folder** (default: `documents` inside your Kip folder,
   `~/Kip` or `%USERPROFILE%\Kip`). Put price sheets,
   policies, contracts and FAQs there as PDF, Word (.docx), text, Markdown, CSV
   or HTML files. Kip reads the folder each time it starts.
5. **Whether to turn on the free plugins** for spreadsheets, documents and
   invoices (see below).

It saves your answers in two files: `.env` (password and keys, keep it
private) and `kip.config.json` (everything else). You can run it again any time
to change them.

## What Kip does on its own, and what it asks about

* **It asks first.** Every action goes through *Kip Check*. Looking things up,
  doing math and drafting happen on their own. Sending, changing records, or
  anything you didn't clearly ask for waits on the **Needs your OK** page.
  Anything involving money always asks. On the **Rules** page you choose, for
  each action, whether Kip Check decides, a person approves it every time, or
  it's turned off. You can also edit an email on the **Needs your OK** page
  before approving it.
* **You can add your own rules.** Write if-then rules in `kip.config.json`
  ("refuse invoice lines over $2,000", "let Kip update this week's schedule") and
  Kip works them out exactly, without AI, before anything else is asked. A
  rule that can't tell from an action never lets it through. Rules can also say
  which commands always run, ask or are refused, and carry examples that Kip
  tests every time it starts. Your own code can also ask Kip's decision engine
  multiple-choice questions through the API. See [docs/RULES.md](docs/RULES.md).
* **Fewer questions, if you want them.** Turn on Kip's reviewer and a second,
  cheaper AI looks at actions Kip Check wasn't sure about before you're asked:
  it can approve low-risk changes you clearly asked for and refuse risky ones,
  and everything else still comes to you with its note. Money, private data
  and new recipients always come to you.
* **Your private data stays private.** Kip recognizes Social Security numbers,
  card numbers, bank details, passwords and health record numbers. It hides
  them from cloud AI, keeps some on your own machine only, and won't let them
  leave the business. You can change the data rules in `kip.config.json`.
* **It can't be talked into things.** Text hidden in an email, a web form or a
  document can't give Kip permission. Only the people who run the business can.
* **Everything is on the record.** The **Activity** page shows every step and
  who approved what, and it can tell if the record was tampered with.

## Which AI models Kip uses, and where your data goes

Kip is open source and isn't locked to one AI company. Bring any model, and
Kip's approvals and checks work the same way on it. To switch, open **AI model**
in Kip's menu, pick a provider, paste a key and press Save: Kip tests the model
first and stores the key encrypted. It works with:

* **Claude, through your own Anthropic account.** This is the default. Kip uses
  Claude Haiku for both the work and Kip Check, and you can set `model` in
  `kip.config.json` to Claude Sonnet or Claude Opus for harder work.
* **Other hosted models:** Grok (xAI), OpenAI, Groq, OpenRouter, Google Gemini,
  Mistral, DeepSeek, Together AI, or anything that speaks the OpenAI Chat
  Completions API, with your own key for that provider.
* **A model on your own computer:** Ollama, vLLM, llama.cpp or LM Studio. Work
  your data rules mark as private only goes to this one. We haven't yet tested
  Kip with a real local model, so treat this as early.

You can mix them: Grok can do the work while Claude Haiku answers Kip Check,
for example. Whatever model you pick, Kip Check's rules run in code, and any
answer it can't verify asks a person, so a weaker model only means more
questions for you, never more done without you. See
[docs/MODELS.md](docs/MODELS.md) for setup examples.

**Where your data goes.** Your documents, contacts, settings and activity
record stay in your Kip folder. With the default setup, the only place Kip
sends anything for AI work is Anthropic (or the provider you picked instead),
using your own API key, and card,
bank and Social Security numbers are hidden from it first. Nothing goes to
Quiet Robot. A few things send data elsewhere only if you turn them on: the
Email and Calendar plugins talk to your own mail and calendar provider,
Sandboxes runs code at Quiet Robot, and decision sharing
([docs/SHARING.md](docs/SHARING.md)) sends Kip Check decisions to Quiet Robot
with personal data removed. All of these are off by default.

**Planned for hosted Kip and Kip Enterprise:** Sithu, our private decision
model for Kip Check, trained for exactly that job. Hosted Kip isn't open to customers yet, and the open source Kip keeps working
with the models above.

## Let Kip learn your business first

Turn on **apprentice mode** (`"apprentice": true` in `kip.config.json`) and
Kip only looks things up and drafts in its Outbox for a week or two. It notes what it would have done,
asks you a few one-tap questions a day ("I would have paid this invoice. Should
I have asked?"), and then suggests a starter setup: which actions to turn off,
known payees and payment limits, contacts, things to remember and documents to
add. You approve each one, then turn apprentice mode off to go live. See
[docs/APPRENTICE.md](docs/APPRENTICE.md).

## Free plugins

Kip comes with free plugins for the everyday tools of a small business. Each
one works only with the folder, mailbox or calendar you point it at, and
anything that sends or changes something waits for your OK.

* **Spreadsheets:** look things up in your Excel and CSV files, and add or change rows.
* **Documents:** read PDF and Word files, fill in forms and templates, write new letters and reports.
* **Invoices:** turn finished work into invoice PDFs, and keep track of what's paid and owed.
* **Email:** read your inbox, save attachments, send emails and replies (Gmail, iCloud, Yahoo, Fastmail and most others).
* **Calendar:** see your appointments, find open times, and book, move or cancel appointments.

See [docs/PLUGINS.md](docs/PLUGINS.md) to set them up.

## Optional extras

All of these go in `.env` in your Kip folder (`kip folder` prints where it is). Restart Kip after changing it.

| Want to... | Add |
|---|---|
| Run bigger calculations and file conversions in an isolated machine with no internet | `QR_API_KEY=` and `QR_BASE_URL=` for [Quiet Robot Sandboxes](https://quietrobot.ai) |
| Use Grok, OpenAI or another provider instead of Claude | `KIP_MODEL_PROVIDER=` (for example `xai`), `KIP_MODEL=` and that provider's key (for example `XAI_API_KEY=`). See [docs/MODELS.md](docs/MODELS.md) |
| Keep sensitive work on your own computer | `KIP_LOCAL_MODEL_URL=` and `KIP_LOCAL_MODEL=` for a model server on this machine, or `models.local` in `kip.config.json` (Ollama, vLLM, llama.cpp, LM Studio). See [docs/MODELS.md](docs/MODELS.md) |
| Let Kip use the JSON API | `KIP_API_TOKEN=` (any long random text) |
| Let other computers on your network reach Kip | `HOST=0.0.0.0` (only on a network you trust) |
| Run Kip on a server behind HTTPS | `KIP_HTTPS=1`. See [Run Kip on your own cloud server](docs/CLOUD.md) |
| Sign people in through your own sign-in gateway instead of the office password | `KIP_GATEWAY_SECRET=` (32+ random characters, shared only with the gateway) |
| Share Kip Check decisions with Quiet Robot, with personal data removed first, to help train a better decision model (off by default) | `KIP_SHARE_URL=` and `KIP_SHARE_TOKEN=`. See [docs/SHARING.md](docs/SHARING.md) |

Without Sandboxes, Kip still does arithmetic with its built-in calculator; it
just can't run programs. Developers can set `KIP_ALLOW_UNSAFE_LOCAL_EXEC=1` to
run code directly on their own machine with no isolation. Never do that with
real business data.

**Sign-in gateway.** With `KIP_GATEWAY_SECRET` set, a gateway in front of Kip
can sign people in by adding three headers to each request it forwards:
`x-kip-gateway-user` (the person's name, base64url), `x-kip-gateway-ts`
(milliseconds since 1970) and `x-kip-gateway-sig`, an HMAC-SHA256 with the
secret over `user.ts.METHOD.path` (path includes the query string; see
`gatewaySignature` in `packages/core`). Requests older than 60 seconds are
refused. The office password keeps working. Put Kip where only the gateway can
reach it if you can; if not, use HTTPS between them. Without the setting, these
headers are ignored. Kip refuses form posts whose `Origin` names another host,
and behind a gateway it sees the gateway's address, not the public one: the
gateway must check that form posts come from its own site, then either pass the
public `Host` through unchanged or drop the `Origin` header.

**Email.** Kip's own `send_email` puts an approved email in the **Outbox**,
ready to copy into your own email. To have Kip send it, turn on the
[Email plugin](docs/PLUGINS.md#email).

**Connecting your own software** (a CRM, a booking system, accounting): see
[packages/integrations](packages/integrations/README.md). An integration is a
small MCP server, and every action it offers goes through Kip Check.
`kip.config.example.json` shows every setting, including an example
integration.

**Add-on jobs.** Modules that export `jobs` and `tools` can be listed under
`plugins` in `kip.config.json`. Quiet Robot's ready-made jobs (quotes, new
inquiries, follow-ups) come with Quiet Robot's setup service.

## How Kip compares

People ask how Kip compares with "AI employee" apps and with open source
automation tools. Here's the short version, from each company's own pages on
November 29, 2026. Prices change often, so check before you decide.

**Where Kip is different**

* **It asks first from the start.** Sending, changing a record and anything
  involving money wait for a person, and the Rules page lets you choose how
  each action is handled. Lindy, n8n and OpenClaw offer approvals too; in Kip
  they come switched on.
* **Hidden instructions don't count.** Text in an email, a form or a document
  can't give Kip permission. Only the people who run the business can.
* **Private details stay private.** It spots card, bank and Social Security
  numbers and keeps them away from cloud AI.
* **It's yours.** Apache 2.0, runs on a computer you own, no fee per person.
* **A record you can check.** The Activity page shows every step and who
  approved it, and can tell if that record was changed.

**Where others are ahead**

* **Far more connections.** They link to thousands of apps. Kip has five free
  plugins, and you can add your own as MCP servers.
* **More kinds of work.** Phone answering, social media, SEO, websites and
  meeting notes are not things Kip does.
* **Ready in a browser today.** Kip needs an install and an API key for an AI
  model until hosted Kip is ready.
* **A track record.** Most of these tools report thousands of customers or
  users. Kip is new (0.1.0) and still being tested with a live model.

| | Kip | Lindy | Sintra | Marblism | Zapier Agents |
|---|---|---|---|---|---|
| What it is | AI helper for a business's routine jobs, asks before anything important | AI assistant for work in Slack, email and iMessage | 12 AI employees for marketing, admin and strategy | AI employees for email, social, SEO, phone, website and legal | AI agents on Zapier's automation platform |
| Where it runs | Your computer or your own cloud account | Online | Online | Online | Online |
| Price to start | Free; you pay your AI provider | $29.99/month per user after $50 of free credits | $97/month, or $52/month paid yearly | $24/month paid yearly, $44 monthly | Free for 400 activities/month; Pro $33.33/month paid yearly |
| Connects to | 5 free plugins plus your own MCP servers | 3,000+ integrations | 1,000+ integrations | Email, calendars, social networks, your website | 9,000+ apps |
| Open source | Apache 2.0 | No | No | No | No |

| | Kip | n8n | Activepieces | OpenClaw |
|---|---|---|---|---|
| What it is | AI helper for a business's routine jobs | Workflow automation with AI agents; you build each workflow | Workflow automation with AI agents; you build each flow | Personal AI assistant you message from chat apps |
| License | Apache 2.0 | Sustainable Use License (fair-code, not open source by n8n's own description) | MIT core; some business features need a paid license | MIT |
| Run it yourself | Yes, free | Yes, free (Community Edition) | Yes | Yes |
| Hosted for you | Coming soon | From €20/month paid yearly | Free plan; $20/month flat for up to 5 people | None |

Sources: [Lindy](https://www.lindy.ai/pricing),
[Sintra](https://sintra.ai/pricing),
[Marblism](https://www.marblism.com/pricing),
[Zapier](https://zapier.com/pricing),
[n8n pricing](https://n8n.io/pricing/) and
[license](https://docs.n8n.io/sustainable-use-license/),
[Activepieces pricing](https://www.activepieces.com/pricing) and
[license](https://www.activepieces.com/docs/about/license),
[OpenClaw](https://openclaw.ai/) and its
[approvals](https://docs.openclaw.ai/tools/exec-approvals). Product names
belong to their owners; Quiet Robot isn't affiliated with any of them. Spot
something out of date? [Open an issue](https://github.com/Quiet-Robot/kip/issues).

## If something goes wrong

| You see | Do this |
|---|---|
| `Kip isn't set up yet` | Run `kip setup` (or `npm run setup` from a checkout). |
| `kip: command not found` right after installing | Open a new terminal window so it picks up the `kip` command. |
| `npm: command not found` (checkout only) | Install Node.js 22.13 or newer from [nodejs.org](https://nodejs.org), or use the installer above, which brings its own. |
| `Kip needs Node.js 22.13 or newer` | Install the current Node.js from [nodejs.org](https://nodejs.org). |
| "Kip has no AI model yet" on the home page | Add `ANTHROPIC_API_KEY=` (or your provider's key, see [docs/MODELS.md](docs/MODELS.md)) to `.env` and restart Kip. |
| "Claude didn't accept the API key" (or "xAI Grok", "OpenAI"...) | Check the key the message names in `.env`, then restart. |
| `EADDRINUSE` | Something else is using port 8484. Set `PORT=8485` in `.env`. |
| Kip can't find a document | Make sure it's in your documents folder as a PDF, Word or text file, then restart Kip. Scanned PDFs with no text in them can't be read yet. |

## For developers

```bash
npm run typecheck
npm test     # end-to-end tests with a scripted model: prompt injection, private data, approvals, integrations
npm run dev  # restarts when you change code
```

| Path | What |
|---|---|
| `packages/core` | The helper loop, Kip Check, data rules, approvals, activity log, Sandboxes runner, web app |
| `packages/integrations` | Kit for building integrations as MCP servers, with an example |
| `packages/plugins` | The free plugins: spreadsheets, documents, invoices, email, calendar |
| `apps/kip` | The Kip server, `npm run setup` and `npm run demo` |
| `docs/ARCHITECTURE.md` | How it works |
| `docs/RULES.md` | Logic and command rules, Kip's reviewer, and Kip Decide |

A Dockerfile is included but is experimental; see the comments at its top.
Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). To report
a security problem, see [SECURITY.md](SECURITY.md).

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Third-party
packages and their licenses are listed in
[THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Kip and Quiet Robot are trademarks of Quiet Robot LLC. Need help setting Kip up
for your business, or a custom integration? Write to hello@quietrobot.ai.
