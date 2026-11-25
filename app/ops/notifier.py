"""Structured Telegram incident notifications to SA_Controll -> Detect Error topic."""
from __future__ import annotations

from datetime import datetime
from html import escape
import re

from app.core.config import get_settings
from app.core.logger import get_logger

logger = get_logger(__name__)

_SECRET_RE = re.compile(
    r"(postgres(?:ql)?://[^:\s]+:)([^@\s]+)(@)|"
    r"(AVNS_[A-Za-z0-9_-]+)|"
    r"(npg_[A-Za-z0-9_-]+)|"
    r"(rnd_[A-Za-z0-9_-]+)|"
    r"(AIza[A-Za-z0-9_-]{20,})|"
    r"([?&]key=)([A-Za-z0-9_-]{6,})|"
    r"(1BVts[A-Za-z0-9_=-]{20,})|"
    r"(\b\d{8,12}:[A-Za-z0-9_-]{30,}\b)",
    re.IGNORECASE,
)


def sanitize_text(raw: str | None, max_len: int = 420) -> str:
    """Remove credentials/tokens and clamp length before logging or Telegram delivery."""
    text = (raw or "").strip()
    if not text:
        return ""
    def _mask(m: re.Match) -> str:
        if m.group(1):
            return f"{m.group(1)}***{m.group(3)}"
        if m.group(8):
            return f"{m.group(8)}***REDACTED***"
        return "***REDACTED***"

    text = _SECRET_RE.sub(_mask, text)
    text = " ".join(text.split())
    if len(text) > max_len:
        return text[: max_len - 1] + "…"
    return text


def format_detected_message(
    *,
    component: str,
    detected_at: datetime,
    symptoms: str,
    investigation: str,
    cause: str,
    next_action: str,
    memory_note: str,
    severity: str = "error",
) -> str:
    icon = "🔴" if severity in ("error", "critical") else "🟠"
    stamp = detected_at.strftime("%H:%M ICT · %d/%m/%Y")
    return "\n".join([
        f"{icon} <b>ប្រព័ន្ធរកឃើញបញ្ហា · Hermes AI — {escape(component)}</b>",
        "",
        f"<b>ម៉ោងរកឃើញ (Detected):</b> {escape(stamp)}",
        f"<b>រោគសញ្ញា (Symptoms):</b> {escape(sanitize_text(symptoms, 260))}",
        f"<b>ការស៊ើបអង្កេត (Investigation):</b> {escape(sanitize_text(investigation, 260))}",
        f"<b>មូលហេតុ (Cause):</b> {escape(sanitize_text(cause, 240))}",
        f"<b>ប្រព័ន្ធចងចាំ (Second Brain):</b> {escape(sanitize_text(memory_note, 200))}",
        f"<b>ជំហានបន្ទាប់ (Next action):</b> {escape(sanitize_text(next_action, 220))}",
    ])


def format_restored_message(
    *,
    component: str,
    recovered_at: datetime,
    recovery_seconds: float,
    resolution: str,
    verification: str,
    follow_up: str,
    occurrence_count: int,
) -> str:
    stamp = recovered_at.strftime("%H:%M ICT · %d/%m/%Y")
    return "\n".join([
        f"🟢 <b>ប្រព័ន្ធបានជួសជុលរួចរាល់ · Hermes AI — {escape(component)}</b>",
        "",
        f"<b>ម៉ោងដំណើរការឡើងវិញ (Recovered):</b> {escape(stamp)} ({recovery_seconds:.1f}s)",
        f"<b>ការដោះស្រាយ (Resolution):</b> {escape(sanitize_text(resolution, 280))}",
        f"<b>ការផ្ទៀងផ្ទាត់ (Verification):</b> {escape(sanitize_text(verification, 240))}",
        f"<b>ការតាមដានបន្ត (Follow-up):</b> {escape(sanitize_text(follow_up, 240))}",
        f"<b>កំណត់ត្រាចងចាំ (Memory):</b> បានរក្សាទុកក្នុងប្រព័ន្ធចងចាំ (កើតឡើង {occurrence_count} ដង)",
    ])


async def send_detect_error_alert(
    bot,
    text: str,
    *,
    chat_id: int | None = None,
    topic_id: int | None = None,
) -> bool:
    """Deliver a formatted Hermes alert to SA_Controll -> Detect Error topic."""
    if bot is None:
        return False
    cfg = get_settings()
    target_chat = chat_id or -1004464440125
    target_topic = topic_id if topic_id is not None else cfg.HERMES_ERROR_TOPIC_ID

    kwargs: dict = {
        "chat_id": int(target_chat),
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if target_topic is not None and int(target_topic) > 0:
        kwargs["message_thread_id"] = int(target_topic)

    try:
        await bot.send_message(**kwargs)
        return True
    except Exception as exc:
        if "message_thread_id" in kwargs and "message thread not found" in str(exc).lower():
            logger.warning(
                "Hermes Detect Error topic_id=%s not found in chat_id=%s; retrying without thread_id",
                target_topic,
                target_chat,
            )
            kwargs.pop("message_thread_id", None)
            try:
                await bot.send_message(**kwargs)
                return True
            except Exception:
                logger.exception("Hermes fallback alert delivery failed")
                return False
        logger.warning("Hermes Telegram alert delivery failed: %s", exc)
        return False
