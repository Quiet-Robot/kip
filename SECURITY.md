# Security

Kip handles private business data and decides when actions need a person's
OK, so we take security reports seriously.

## Reporting a problem

**Please don't open a public issue, discussion or pull request.** Instead,
email **devinbandara0@gmail.com** with "Security" in the subject, or use GitHub's
private vulnerability reporting on this repository (the **Security** tab, then
**Report a vulnerability**) if it is turned on.

Please include:

* what you found and what someone could do with it,
* the steps to reproduce it, or a proof of concept,
* the version or commit you tested.

We'll reply within a few business days, keep you updated while we work on a
fix, and credit you when the fix is released if you'd like.

## What counts

Anything that gets around Kip's safety model is in scope, for example:

* an action running without the approval it needed,
* text in a document, email or web form that gives Kip permission or changes
  what it does (prompt injection),
* data that the business's rules mark private or "keep local" reaching a cloud
  model, an email or another app,
* code escaping its sandbox,
* editing the activity log without it being detected,
* signing in or reading data without the office password.

Bugs in third-party packages should go to that package's maintainers, but
tell us too if they affect Kip.

## Supported versions

Kip hasn't had a release yet. Fixes go into `main`.
