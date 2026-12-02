# Integration examples

## Overview

Runnable custom integrations built with the kit in `../src`. Each one is a stand-alone MCP server a business could list in `kip.config.json`.

## Subdirectories & Boundaries

- crm: [./crm/EGM.md](./crm/EGM.md) - job-ticket server over stdio with `list_tickets` (read-only) and `create_ticket`, stored in the JSON file named by `TICKETS_FILE`
