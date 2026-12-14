"""Authenticated httpx + WebSocket + SSE + pyotp opaque-box API client."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
import threading
import time
from typing import Any, Iterator, Mapping, Sequence
from urllib.parse import urlencode, urlparse, urlunparse

import httpx
import pyotp
from websockets.sync.client import connect as ws_connect


_SESSION_TOKEN_LOCK = threading.Lock()
_SESSION_TOKEN_CACHE: dict[tuple[str, str], str] = {}
_IP_ALLOC_LOCK = threading.Lock()
_TOTAL_ISOLATED_IPS = 254 * 256 * 254  # 10.1.0.1 .. 10.254.255.254 (16,516,096 addresses)
_IP_BLOCK_SIZE = 512
_IP_TIME_SLOTS = _TOTAL_ISOLATED_IPS // _IP_BLOCK_SIZE  # 32,258 slots (~53.76 min at 100ms/slot)
_IP_BASE_INDEX = (
    (int(time.time() * 10) % _IP_TIME_SLOTS) * _IP_BLOCK_SIZE
    + (os.getpid() % 8) * 64
) % _TOTAL_ISOLATED_IPS
_IP_SEQ = 0


def next_isolated_cf_ip() -> str:
    """Return a unique isolated IPv4 address per call (non-colliding across processes)."""
    global _IP_SEQ
    with _IP_ALLOC_LOCK:
        idx = (_IP_BASE_INDEX + _IP_SEQ) % _TOTAL_ISOLATED_IPS
        _IP_SEQ += 1
    octet4 = (idx % 254) + 1
    rem = idx // 254
    octet3 = rem % 256
    octet2 = (rem // 256) + 1
    return f"10.{octet2}.{octet3}.{octet4}"


@dataclass(frozen=True)
class SSEEvent:
    event: str
    data: Any
    raw_data: str
    event_id: str | None = None


class AdstraticaApiClient:
    """Thin opaque-box client for HTTP REST, SSE, and WebSocket endpoints."""

    def __init__(
        self,
        base_url: str,
        *,
        timeout_s: float = 15.0,
        token: str | None = None,
        username: str = "owner",
        display_name: str = "Adstratica Owner",
        default_cf_ip: str | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s
        self.token = token
        self.username = username
        self.display_name = display_name
        self.default_cf_ip = default_cf_ip
        self._client = httpx.Client(base_url=self.base_url, timeout=timeout_s, follow_redirects=False)

    def set_default_cf_ip(self, cf_ip: str | None) -> None:
        self.default_cf_ip = cf_ip

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "AdstraticaApiClient":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def set_token(self, token: str | None) -> None:
        self.token = token

    def clear_token(self) -> None:
        self.token = None

    def headers(
        self,
        extra: Mapping[str, str] | None = None,
        *,
        cf_ip: str | None = None,
        xff: str | None = None,
        include_auth: bool = True,
    ) -> dict[str, str]:
        hdrs: dict[str, str] = {}
        if include_auth and self.token:
            hdrs["Authorization"] = f"Bearer {self.token}"
        effective_cf_ip = cf_ip if cf_ip is not None else (None if xff is not None else self.default_cf_ip)
        if effective_cf_ip is not None:
            hdrs["CF-Connecting-IP"] = effective_cf_ip
        if xff is not None:
            hdrs["X-Forwarded-For"] = xff
        if extra:
            hdrs.update(extra)
        return hdrs

    def request(
        self,
        method: str,
        path: str,
        *,
        cf_ip: str | None = None,
        xff: str | None = None,
        include_auth: bool = True,
        headers: Mapping[str, str] | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        merged = self.headers(headers, cf_ip=cf_ip, xff=xff, include_auth=include_auth)
        return self._client.request(method, path, headers=merged, **kwargs)

    def get(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.request("GET", path, **kwargs)

    def post(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.request("POST", path, **kwargs)

    def put(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.request("PUT", path, **kwargs)

    def patch(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.request("PATCH", path, **kwargs)

    def delete(self, path: str, **kwargs: Any) -> httpx.Response:
        return self.request("DELETE", path, **kwargs)

    def health(self) -> httpx.Response:
        return self.get("/api/v1/health", include_auth=False)

    @staticmethod
    def totp_now(secret: str) -> str:
        return pyotp.TOTP(secret).now()

    def login(
        self,
        password: str,
        *,
        username: str | None = None,
        totp_code: str | None = None,
        backup_code: str | None = None,
        cf_ip: str | None = None,
        xff: str | None = None,
        extra_headers: Mapping[str, str] | None = None,
    ) -> httpx.Response:
        payload: dict[str, Any] = {
            "username": username or self.username,
            "password": password,
        }
        if totp_code is not None:
            payload["totpCode"] = totp_code
        if backup_code is not None:
            payload["backupCode"] = backup_code
        resp = self.post(
            "/api/v1/auth/login",
            json=payload,
            include_auth=False,
            cf_ip=cf_ip,
            xff=xff,
            headers=extra_headers,
        )
        if resp.status_code == 200:
            try:
                body = resp.json()
                tok = body.get("token") or body.get("apiToken") or body.get("accessToken")
                if tok:
                    self.token = str(tok)
            except Exception:
                pass
        return resp

    @staticmethod
    def clear_cached_owner_session(
        base_url: str | None = None,
        username: str | None = None,
    ) -> None:
        """Clear cached owner Bearer token(s) for a base_url/username or all entries."""
        with _SESSION_TOKEN_LOCK:
            if base_url is None and username is None:
                _SESSION_TOKEN_CACHE.clear()
                return
            norm_base = base_url.rstrip("/") if base_url is not None else None
            norm_user = username.lower() if username is not None else None
            to_delete = [
                k
                for k in _SESSION_TOKEN_CACHE
                if (norm_base is None or k[0] == norm_base) and (norm_user is None or k[1] == norm_user)
            ]
            for k in to_delete:
                _SESSION_TOKEN_CACHE.pop(k, None)

    def ensure_owner_session(
        self,
        password: str,
        *,
        username: str | None = None,
        display_name: str | None = None,
        totp_secret: str | None = None,
        use_cache: bool = True,
    ) -> str:
        """Authenticate as owner, reusing a validated session token or running /auth/setup if needed."""
        effective_username = username or self.username
        effective_display_name = display_name or self.display_name
        cache_key = (self.base_url, effective_username.lower())

        if use_cache:
            with _SESSION_TOKEN_LOCK:
                cached_tok = _SESSION_TOKEN_CACHE.get(cache_key)
            if cached_tok:
                me_resp = self.get(
                    "/api/v1/auth/me",
                    include_auth=False,
                    headers={"Authorization": f"Bearer {cached_tok}"},
                )
                if me_resp.status_code == 200:
                    try:
                        me_body = me_resp.json()
                    except Exception:
                        me_body = {}
                    me_user = str(me_body.get("username", "")).lower()
                    totp_mismatch = bool(me_body.get("totpEnabled")) and not totp_secret
                    if not totp_mismatch and (not me_user or me_user == effective_username.lower()):
                        self.token = cached_tok
                        return self.token
                with _SESSION_TOKEN_LOCK:
                    if _SESSION_TOKEN_CACHE.get(cache_key) == cached_tok:
                        _SESSION_TOKEN_CACHE.pop(cache_key, None)

        status_resp = self.get("/api/v1/auth/status", include_auth=False)
        if status_resp.status_code == 200:
            try:
                st = status_resp.json()
            except Exception:
                st = {}
            if st.get("needsSetup") or st.get("initialized") is False:
                self.clear_cached_owner_session(self.base_url, effective_username)
                try:
                    setup_resp = self.post(
                        "/api/v1/auth/setup",
                        json={
                            "username": effective_username,
                            "displayName": effective_display_name,
                            "password": password,
                        },
                        include_auth=False,
                    )
                    if setup_resp.status_code in (200, 201):
                        data = setup_resp.json()
                        tok = data.get("token") or data.get("apiToken") or data.get("accessToken")
                        if tok:
                            self.token = str(tok)
                            if use_cache:
                                with _SESSION_TOKEN_LOCK:
                                    _SESSION_TOKEN_CACHE[cache_key] = self.token
                            return self.token
                except Exception:
                    pass

        code = self.totp_now(totp_secret) if totp_secret else None
        resp = self.login(password, username=effective_username, totp_code=code)
        if resp.status_code != 200 or not self.token:
            raise AssertionError(f"Failed to obtain owner Bearer session: {resp.status_code} {resp.text}")
        if use_cache:
            with _SESSION_TOKEN_LOCK:
                _SESSION_TOKEN_CACHE[cache_key] = self.token
        return self.token

    def iter_sse_events(
        self,
        path: str,
        *,
        timeout_s: float = 5.0,
        max_events: int | None = None,
        include_auth: bool = True,
    ) -> Iterator[SSEEvent]:
        """Stream and parse Server-Sent Events from an endpoint."""
        hdrs = self.headers({"Accept": "text/event-stream"}, include_auth=include_auth)
        deadline = time.monotonic() + timeout_s
        yielded = 0
        event_name = "message"
        data_lines: list[str] = []
        event_id: str | None = None

        with self._client.stream("GET", path, headers=hdrs, timeout=timeout_s) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if time.monotonic() > deadline:
                    break
                if line == "":
                    if data_lines:
                        raw = "\n".join(data_lines)
                        try:
                            parsed: Any = json.loads(raw)
                        except Exception:
                            parsed = raw
                        yield SSEEvent(event=event_name, data=parsed, raw_data=raw, event_id=event_id)
                        yielded += 1
                        if max_events is not None and yielded >= max_events:
                            break
                    event_name = "message"
                    data_lines = []
                    event_id = None
                    continue
                if line.startswith(":"):
                    continue
                if line.startswith("event:"):
                    event_name = line[6:].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[5:].lstrip())
                elif line.startswith("id:"):
                    event_id = line[3:].strip()

    def ws_url(self, path: str, *, query_token: bool = False) -> str:
        parsed = urlparse(self.base_url)
        scheme = "wss" if parsed.scheme == "https" else "ws"
        rel = urlparse(path)
        query = rel.query
        if query_token and self.token:
            extra_q = urlencode({"token": self.token})
            query = f"{query}&{extra_q}" if query else extra_q
        return urlunparse((scheme, parsed.netloc, rel.path, "", query, ""))

    def stream_ws_audio(
        self,
        path: str,
        pcm_chunks: Sequence[bytes],
        *,
        include_auth: bool = True,
        query_token: bool = False,
        extra_headers: Mapping[str, str] | None = None,
        recv_timeout_s: float = 1.0,
    ) -> list[str | bytes]:
        """Send binary audio chunks over WebSocket and collect any immediate responses."""
        url = self.ws_url(path, query_token=query_token)
        hdrs: dict[str, str] = {}
        if include_auth and self.token and not query_token:
            hdrs["Authorization"] = f"Bearer {self.token}"
        if extra_headers:
            hdrs.update(extra_headers)
        messages: list[str | bytes] = []
        with ws_connect(url, additional_headers=hdrs, open_timeout=self.timeout_s) as ws:
            for chunk in pcm_chunks:
                ws.send(chunk)
            while True:
                try:
                    msg = ws.recv(timeout=recv_timeout_s)
                    messages.append(msg)
                except TimeoutError:
                    break
        return messages
