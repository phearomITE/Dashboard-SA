"""Hermes Layer-1/Layer-2 Security Guard: detects & auto-blocks brute-force and exploit probes."""
from __future__ import annotations

from collections import deque
from datetime import datetime
import time

from app.core.config import get_settings
from app.core.logger import get_logger
from app.ops.notifier import sanitize_text

logger = get_logger(__name__)

# High-confidence attack/scanner probe signatures (never match legitimate dashboard routes)
ATTACK_SIGNATURES = (
    "<script",
    "%3cscript",
    "javascript:",
    "union select",
    "union%20select",
    "../",
    "..%2f",
    "/.env",
    "/.git/",
    "/wp-admin",
    "/wp-login.php",
    "/phpmyadmin",
    "/xmlrpc.php",
    "etc/passwd",
)

EXEMPT_IPS = {"127.0.0.1", "::1", "localhost", ""}
EXEMPT_PATHS = {"/healthz", "/", "/favicon.ico"}


class HermesSecurityGuard:
    """In-memory IP rate/probe blocker with TTL, bounded memory, and Telegram Detect Error alerting."""

    MAX_TRACKED_IPS = 5000

    def __init__(self) -> None:
        self._blocked_until: dict[str, tuple[float, str]] = {}
        self._suspicious_hits: dict[str, deque[float]] = {}
        self._total_blocked_requests: int = 0
        self._recent_events: deque[dict] = deque(maxlen=25)

    def _prune_expired(self, now: float) -> None:
        expired = [ip for ip, (until, _) in self._blocked_until.items() if until <= now]
        for ip in expired:
            self._blocked_until.pop(ip, None)

    def _prune_suspicious_buckets(self, now: float) -> None:
        """Evict stale (>60s) IP buckets and enforce MAX_TRACKED_IPS so scans cannot bloat 512MB RAM."""
        stale = [ip for ip, b in self._suspicious_hits.items() if not b or (now - b[-1]) > 60.0]
        for ip in stale:
            self._suspicious_hits.pop(ip, None)
        while len(self._suspicious_hits) >= self.MAX_TRACKED_IPS:
            oldest_ip = next(iter(self._suspicious_hits))
            self._suspicious_hits.pop(oldest_ip, None)

    def is_blocked(self, ip: str) -> tuple[bool, str]:
        if not ip or ip in EXEMPT_IPS:
            return False, ""
        now = time.time()
        self._prune_expired(now)
        entry = self._blocked_until.get(ip)
        if entry is None:
            return False, ""
        until, reason = entry
        if until > now:
            self._total_blocked_requests += 1
            return True, reason
        self._blocked_until.pop(ip, None)
        return False, ""

    def inspect_request(self, ip: str, path: str, query: str = "") -> tuple[bool, str]:
        """Return (newly_blocked, reason) if request matches a known exploit/scanner signature."""
        if not ip or ip in EXEMPT_IPS or path in EXEMPT_PATHS:
            return False, ""
        combined = f"{path}?{query}".lower() if query else path.lower()
        for sig in ATTACK_SIGNATURES:
            if sig in combined:
                return self.block_ip(ip, f"Exploit/scanner probe matched `{sig}` on `{sanitize_text(path, 80)}`"), f"Exploit probe `{sig}`"
        return False, ""

    def record_auth_or_404_failure(self, ip: str, path: str, status_code: int) -> tuple[bool, str]:
        """Track brute-force 401/403 bursts (never normal avatar/photo 404s) and auto-block if threshold exceeded."""
        if not ip or ip in EXEMPT_IPS or path in EXEMPT_PATHS:
            return False, ""
        # Never count legitimate dashboard avatar/photo/asset 404 misses as an attack
        if status_code == 404 and (
            path.startswith("/api/photos/")
            or path.startswith("/api/avatars/")
            or path.startswith("/assets/")
        ):
            return False, ""
        if status_code not in (401, 403):
            return False, ""
        cfg = get_settings()
        limit = max(8, int(cfg.SECURITY_BRUTE_FORCE_LIMIT or 20))
        now = time.time()
        if ip not in self._suspicious_hits and len(self._suspicious_hits) >= self.MAX_TRACKED_IPS:
            self._prune_suspicious_buckets(now)
        bucket = self._suspicious_hits.setdefault(ip, deque())
        bucket.append(now)
        while bucket and (now - bucket[0]) > 60.0:
            bucket.popleft()
        if len(bucket) >= limit:
            reason = f"Brute-force burst ({len(bucket)}× HTTP {status_code} in 60s on `{sanitize_text(path, 60)}`)"
            newly = self.block_ip(ip, reason)
            bucket.clear()
            return newly, reason
        return False, ""

    def block_ip(self, ip: str, reason: str) -> bool:
        """Block an IP for SECURITY_BLOCK_MINUTES. Returns True if newly blocked."""
        if not ip or ip in EXEMPT_IPS:
            return False
        cfg = get_settings()
        ttl = max(60, int(cfg.SECURITY_BLOCK_MINUTES or 30) * 60)
        now = time.time()
        already = ip in self._blocked_until and self._blocked_until[ip][0] > now
        self._blocked_until[ip] = (now + ttl, reason)
        self._total_blocked_requests += 1
        if not already:
            self._recent_events.appendleft({
                "ip": ip,
                "reason": reason,
                "blocked_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC"),
            })
            logger.warning("HermesSecurityGuard blocked IP %s for %ss: %s", ip, ttl, reason)
            return True
        return False

    def summary(self) -> dict:
        now = time.time()
        self._prune_expired(now)
        active = [
            {"ip": ip, "reason": reason, "remaining_min": max(1, int((until - now) / 60))}
            for ip, (until, reason) in self._blocked_until.items()
        ]
        return {
            "active_blocks": active,
            "active_block_count": len(active),
            "total_blocked_requests": self._total_blocked_requests,
            "recent_events": list(self._recent_events)[:5],
        }


security_guard = HermesSecurityGuard()
