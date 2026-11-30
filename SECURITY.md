# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for security vulnerabilities. Instead, report them privately via [GitHub Security Advisories](https://github.com/nttcom-ic/slophouse/security/advisories/new).

We will acknowledge reports as soon as possible and keep you informed of progress.

## Scope notes

- **API keys**: Slophouse reads `ANTHROPIC_API_KEY` from the environment (or uses the locally logged-in `claude` CLI) for Method B and `fix`. Keys are never written to reports, logs, or output files. If you find a path where key material could leak, that is in scope.
- **Audited content**: `analyze` renders untrusted web pages in a Playwright-controlled Chromium instance, and Method B sends screenshot crops of the audited page to the Anthropic API. Sandbox-escape or data-exfiltration issues in this pipeline are in scope.
- The Chrome extension runs entirely locally and sends no data anywhere.
