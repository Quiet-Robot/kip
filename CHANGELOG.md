# Changelog

All notable changes to Kip are listed here. Kip follows
[semantic versioning](https://semver.org).

## Unreleased

### Changed
- The README starts with the one-command installers.
- The installers say when they're installing from a local copy (`KIP_SOURCE`).

## 0.1.0 (2026-11-29)

First public release.

- **Kip Check** stops before anything important: sending, changing records,
  anything you didn't clearly ask for, and anything involving money. Approvals
  are tied to the exact action shown and can only be used once.
- **Change it:** edit an email before approving it. Edits are checked again
  and recorded.
- **Private data rules** recognize Social Security, card and bank numbers,
  passwords and health record numbers. They are hidden from cloud AI, kept on
  your own machine, or refused, and never sent outside.
- **Document search** across PDF, Word (.docx), text, Markdown, CSV and HTML files.
- **Built-in calculator** for exact arithmetic, plus optional Quiet Robot
  Sandboxes for running code in an isolated machine.
- **Activity log** with a hash chain that shows if it was tampered with.
- **Integrations** as MCP servers, with every action going through Kip Check.
- **Add-on jobs** loaded from modules listed under `plugins`.
- **One-command installers** for Mac, Linux and Windows that bring their own
  Node.js, and a no-API-key demo.
- Sign-in with an office password, slowed down after repeated wrong guesses,
  and strict security headers.
