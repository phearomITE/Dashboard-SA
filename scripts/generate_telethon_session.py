"""One-time helper to generate TELETHON_STRING_SESSION for Render & local .env.

Run:
    python scripts/generate_telethon_session.py
"""
from __future__ import annotations

import asyncio
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from telethon import TelegramClient
from telethon.sessions import StringSession

from app.core.config import get_settings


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
    cfg = get_settings()
    api_id = cfg.effective_telethon_api_id
    api_hash = cfg.effective_telethon_api_hash
    if not api_id or not api_hash:
        raise SystemExit(
            "Set TELETHON_API_ID (or TELEGRAM_API_ID) and TELETHON_API_HASH (or TELEGRAM_API_HASH) in .env first."
        )

    print(f"Using API ID: {api_id}")
    print("Enter your Telegram phone number (e.g. +855...) and the login code sent by Telegram.")
    async with TelegramClient(StringSession(), int(api_id), api_hash) as client:
        session_str = client.session.save()

    env_path = ROOT / ".env"
    _upsert_env_value(env_path, "TELETHON_API_ID", str(api_id))
    _upsert_env_value(env_path, "TELETHON_API_HASH", api_hash)
    _upsert_env_value(env_path, "TELETHON_STRING_SESSION", session_str)

    print("\nSaved to local .env! Now add these 3 Environment Variables in Render:")
    print(f"TELETHON_API_ID={api_id}")
    print(f"TELETHON_API_HASH={api_hash}")
    print(f"TELETHON_STRING_SESSION={session_str}")


if __name__ == "__main__":
    asyncio.run(main())
