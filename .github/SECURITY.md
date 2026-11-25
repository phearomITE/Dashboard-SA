# Security Policy

## Production Security Controls
`Dashboard-SA` enforces defense-in-depth across the bot, dashboard API, database, and Hermes AI agent:

1. **Zero Secrets in Git:** `.env`, `.env.server`, Telethon `.session` files, private SA rosters, and API keys are strictly excluded via `.gitignore`.
2. **Automatic Secret Redaction:** `app/ops/notifier.py` redacts Neon (`npg_...`), Render (`rnd_...`, `?key=...`), Gemini (`AIza...`), Aiven (`AVNS_...`), PostgreSQL URLs, Telethon sessions, and Telegram bot tokens before any log or Telegram notification.
3. **Runtime Defense (`HermesSecurityGuard`):** FastAPI middleware (`app/ops/security_guard.py`) automatically blocks IPs for 30 minutes on SQLi/XSS/path-traversal/scanner probes or brute-force bursts, with bounded memory (`MAX_TRACKED_IPS = 5000`).
4. **Two-Layer AI Governance:** Defined in `AGENTS.md` — autonomous playbooks never execute destructive SQL (`DROP`, `TRUNCATE`, or core table deletes) and never alter environment secrets.

## Reporting a Vulnerability
If you discover a security issue or accidentally exposed credential:
1. **Rotate the affected credential immediately** in Neon, Render, or Telegram BotFather.
2. Contact the repository maintainer privately rather than opening a public issue with sensitive details.
