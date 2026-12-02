# apps

## Overview

Runnable applications in the npm workspace (`apps/*` in the root `package.json` `workspaces`). Today there is one: the Kip server and its launcher scripts.

## Subdirectories & Boundaries

- kip: [`./kip/EGM.md`](./kip/EGM.md) - Package `@quietrobot/kip` (bin `kip`). Its scripts start the server (`main.ts`), the sample-business demo (`demo.ts`) and the setup wizard (`setup.ts`). All logic comes from `@quietrobot/kip-core`.
