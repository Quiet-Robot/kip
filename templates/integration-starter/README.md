# Kip integration starter

A small, working Kip integration to copy: an MCP server with two actions and
the manifest (`kip-integration.json`) that tells Kip what each action does.
The full guide is [docs/BUILDING.md](../../docs/BUILDING.md).

```
npm install
npm run build        # bundles everything into dist/server.mjs
```

Then, from your Kip folder:

```
npm run check:integration -- /path/to/this/folder
```

and add it to `kip.config.json`:

```json
{ "name": "supplier", "sandbox": { "dir": "/path/to/this/folder" } }
```

## What to change

1. `src/server.ts`: your actions. One small action per thing a person would
   approve on its own ("hold these parts", not "do the whole job").
2. `kip-integration.json`: list every action, its risk level and in plain
   words what it reads, writes and sends. List every website it contacts
   under `network`, and every password or setting it needs under `secrets`
   and `settings`.
3. Rebuild, run the check again, and fix anything it flags.

Kip loads only the actions the manifest lists and passes only the settings it
names. If `network` lists any website, Kip treats every action as at least
`outside` (checked against the owner's words, and always asking in scheduled
work), because data could leave through it. With no internet, the Sandbox
keeps everything in, so the levels you declare are used.
