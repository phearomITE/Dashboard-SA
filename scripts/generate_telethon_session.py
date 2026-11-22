"""One-time helper to generate TELETHON_STRING_SESSION for Render & local .env.

Run:
    python scripts/generate_telethon_session.py
"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path

from telethon import TelegramClient
from telethon.sessions import StringSession

ROOT = Path(__file__).resolve().parents[1]


def _read_env(env_path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.is_file():
        return values
    for raw in env_path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        values[k.strip()] = v.strip().strip('"').strip("'")
    return values


def _upsert_env_value(env_path: Path, key: str, value: str) -> None:
    lines = env_path.read_text(encoding="utf-8-sig").splitlines() if env_path.is_file() else []
    updated = False
    out = []
    for line in lines:
        if line.strip().startswith(f"{key}="):
            out.append(f"{key}={value}")
            updated = True
        else:
            out.append(line)
    if not updated:
        out.append(f"{key}={value}")
    env_path.write_text("\n".join(out) + "\n", encoding="utf-8")


async def main() -> None:
    env_path = ROOT / ".env"
    env_vals = _read_env(env_path)
    api_id = (
        os.environ.get("TELETHON_API_ID")
        or os.environ.get("TELEGRAM_API_ID")
        or env_vals.get("TELETHON_API_ID")
        or env_vals.get("TELEGRAM_API_ID")
        or ""
    ).strip()
    api_hash = (
        os.environ.get("TELETHON_API_HASH")
        or os.environ.get("TELEGRAM_API_HASH")
        or env_vals.get("TELETHON_API_HASH")
        or env_vals.get("TELEGRAM_API_HASH")
        or ""
    ).strip()
    if not api_id or not api_hash:
        raise SystemExit(
            "Set TELETHON_API_ID (or TELEGRAM_API_ID) and TELETHON_API_HASH (or TELEGRAM_API_HASH) in .env first."
        )

    print(f"Using API ID: {api_id}")
    print("Enter your Telegram phone number (e.g. +855...) and the login code sent by Telegram.")
    async with TelegramClient(StringSession(), int(api_id), api_hash) as client:
        session_str = client.session.save()

    _upsert_env_value(env_path, "TELETHON_API_ID", str(api_id))
    _upsert_env_value(env_path, "TELETHON_API_HASH", api_hash)
    _upsert_env_value(env_path, "TELETHON_STRING_SESSION", session_str)

    print("\nSaved to local .env! Now add these 3 Environment Variables in Render:")
    print(f"TELETHON_API_ID={api_id}")
    print(f"TELETHON_API_HASH={api_hash}")
    print(f"TELETHON_STRING_SESSION={session_str}")


if __name__ == "__main__":
    asyncio.run(main())
