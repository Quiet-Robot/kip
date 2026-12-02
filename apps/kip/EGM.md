# kip (`@quietrobot/kip`)

## Overview

The Kip server package. Its bin `kip` points to `./src/main.ts`. The root scripts `setup`, `start`, `demo` and `dev` run the scripts in `src/` through tsx. Its only declared dependency is `@quietrobot/kip-core`, which holds all the logic.

## Subdirectories & Boundaries

- src: [`./src/EGM.md`](./src/EGM.md) - The launcher scripts:
  - `main.ts` reads `.env` and the config, loads plugins, serves on `HOST:PORT` and runs `tick` every 60 s.
  - `demo.ts` serves a temporary sample business, using a live or scripted model.
  - `setup.ts` is the interactive wizard that writes `.env` and `kip.config.json`.
  - `cli.ts` holds the `cmd` and `openBrowser` helpers.
