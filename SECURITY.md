# Security Policy

## Reporting a Vulnerability

Please do **not** open public GitHub issues for security vulnerabilities.
Report security issues privately via GitHub Security Advisories at `https://github.com/chellamuthukumar001/Zorvex-CLI/security/advisories/new` with reproduction steps and affected versions.

## Security Model in Zorvex

- **Project Root Confinement**: File tools resolve paths through `resolveSafePath`, blocking directory traversal (`../`) and symlink escapes outside the active project root.
- **Credential & Secret Protection**: `.env`, `.env.*` (except `.env.example`/`.sample`/`.template`), `*.pem`, `*.key`, `id_rsa`, `id_ed25519`, and `~/.ssh` are blocked by default unless explicitly enabled with `--allow-sensitive`.
- **Key Storage**: API keys are stored via OS keychain (`keytar`, optional) or a `0600`-mode credentials file under the user config directory, and are masked in CLI/UI output.
- **Command Safety**: Destructive patterns (`rm -rf /`, force-push to `main`/`master`, `curl | sh`, `irm | iex`, etc.) require explicit user confirmation even when `--auto` mode is enabled.
- **Local Settings Isolation**: `.zorvex/settings.local.json` is automatically added to `.gitignore` and never intended to be committed.
