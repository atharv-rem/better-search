# Security policy

## Supported versions

Only the latest release gets security fixes. Better Search checks for updates once a day and shows a dot on the settings button when there is one: install it from the Update page in settings, or download it from [Releases](https://github.com/atharv-rem/better-search/releases/latest).

## Reporting a vulnerability

Please don't open a public issue for a security problem.

Report it privately instead: on the repository's [Security tab](https://github.com/atharv-rem/better-search/security), choose **Report a vulnerability**. Only you and the maintainer can see the report.

Please include:

- what an attacker could do, and what they would need first (for example, local access or a crafted file)
- the steps to reproduce it, or a proof of concept
- the Better Search version (Settings → About) and your Windows version

You'll get a reply within 7 days. Once the problem is confirmed, I'll fix it, publish a release, and then publish the advisory, crediting you unless you'd rather not be named.

## Scope

These are in scope:

- the app, including the search helper, file watcher and indexer
- the installer and the updater, including how updates are signed and checked
- how Better Search stores your API keys, your ChatGPT sign-in and your clipboard history

Problems in a service the app talks to (a search or AI provider, or ChatGPT) belong to that provider. If Better Search uses one of them in an unsafe way, that's in scope.
