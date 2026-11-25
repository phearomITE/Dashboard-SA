# Contributing to Dashboard-SA

Thank you for contributing to **Dashboard-SA**. Please follow these standards so production remains reliable and zero-regression.

## Development Workflow
1. Never commit `.env`, credentials, `.session` files, or private SA roster exports.
2. Read `AGENTS.md` before modifying any Hermes AI Ops behavior (`app/ops/`).
3. Keep database mutations and self-healing logic inside typed playbooks in `app/ops/playbooks.py`.

## Required Pre-Push Checks
Run these checks locally before pushing to `main`:
```bash
python -m compileall -q app scripts/hermes_autonomous_pipeline.py
python scripts/validate_hermes_agent.py
python scripts/validate_project.py
```

## Commit Message Convention
Use clear, imperative commit subjects:
- `feat: ...` — New dashboard or bot capability
- `fix: ...` — Bug fix
- `fix(hermes): ...` — Autonomous or Hermes AI ops fix
- `docs: ...` — Documentation updates
- `chore: ...` — Maintenance or repository organization
