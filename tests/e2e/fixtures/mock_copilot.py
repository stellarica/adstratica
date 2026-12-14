"""Faithful local ThreadingHTTPServer doubles for Copilot daemon (127.0.0.1:8765) and whisper-server."""

from __future__ import annotations

import base64
import copy
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import io
import json
import os
from pathlib import Path
import queue
import re
import secrets
import socket
import tempfile
import threading
import time
from typing import Any
from urllib.parse import unquote, urlparse
import wave

import httpx

from .audio_gen import DEFAULT_VAD_THRESHOLD, pcm_to_wav_bytes, rms_s16le

HALLUCINATION_EXACT: frozenset[str] = frozenset(
    {
        "",
        "you",
        "you.",
        "thank you.",
        "thanks for watching.",
        "thanks for watching!",
        "bye.",
        "bye!",
        "...",
        ".",
    }
)
HALLUCINATION_RE = re.compile(r"^\s*(\[.*?\]|\(.*?\)|♪+|\.+|[?!.,\-\s]+)\s*$", re.IGNORECASE)


def is_hallucination(text: str) -> bool:
    """Exact replica of ttrpg_copilot.py hallucination filter."""
    cleaned = text.strip()
    if cleaned.lower() in HALLUCINATION_EXACT:
        return True
    return bool(HALLUCINATION_RE.match(cleaned))


BUILTIN_PROFILES: tuple[dict[str, Any], ...] = (
    {
        "id": "school-lecture",
        "name": "School Class / Lecture",
        "builtIn": True,
        "description": "Structured lecture notes, theorems, formulas, deadlines, and study cues.",
        "promptInstructions": "Extract definitions, theorems/formulas, assignments/deadlines, and study cues.",
        "outputSections": ["Definitions", "Formulas", "Deadlines", "Study Cues"],
        "entityTypes": ["Concept", "Formula", "Theorem", "Assignment"],
        "noteTemplate": "## Lecture Notes\n{notes}\n",
        "speakerLabels": ["[Lecturer]", "[Student]"],
        "defaultModel": "gemini-4-hydrogen-medium",
        "recapModel": "gemini-4-neon-medium",
    },
    {
        "id": "general-notes",
        "name": "General Note-Taking",
        "builtIn": True,
        "description": "Key takeaways, action items, topics/entities, and follow-up cues.",
        "promptInstructions": "Summarize key takeaways, action items, and relevant entities.",
        "outputSections": ["Key Takeaways", "Action Items", "Follow-Up Cues"],
        "entityTypes": ["Topic", "Person", "Task", "Concept"],
        "noteTemplate": "## Notes\n{notes}\n",
        "speakerLabels": ["[Me]", "[Other]"],
        "defaultModel": "gemini-4-hydrogen-medium",
        "recapModel": "gemini-4-neon-medium",
    },
    {
        "id": "meeting",
        "name": "Meeting",
        "builtIn": True,
        "description": "Decisions, action items with owners/dates, open questions, and blockers.",
        "promptInstructions": "Capture decisions, action items with owners, blockers, and open questions.",
        "outputSections": ["Decisions", "Action Items", "Blockers", "Open Questions"],
        "entityTypes": ["Person", "Project", "Decision", "Blocker"],
        "noteTemplate": "## Meeting Notes\n{notes}\n",
        "speakerLabels": ["[Me]", "[Participant]"],
        "defaultModel": "gemini-4-hydrogen-medium",
        "recapModel": "gemini-4-neon-medium",
    },
    {
        "id": "ttrpg-session",
        "name": "TTRPG Session",
        "builtIn": True,
        "description": "First-class TTRPG copilot with [Me]/[Party] framing, NPCs, quests, lore & tactical cues.",
        "promptInstructions": "Track plot developments, NPCs, locations, clues, loot, quests, and tactical cues.",
        "outputSections": ["Session Notes", "Quests & Clues", "Tactical & Lore Cues"],
        "entityTypes": ["NPC", "Location", "Quest", "Item", "Faction"],
        "noteTemplate": "## TTRPG Session Notes\n{notes}\n",
        "speakerLabels": ["[Me]", "[Party]"],
        "defaultModel": "gemini-4-hydrogen-medium",
        "recapModel": "gemini-4-neon-medium",
    },
)


class _MockWhisperState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.queued_texts: list[str] = []
        self.default_text: str = "[Me] We approach the Obsidian Gate with Lady Elara."
        self.delay_s: float = 0.0
        self.force_status: int | None = None
        self.calls: list[dict[str, Any]] = []


class _WhisperHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, addr: tuple[str, int], state: _MockWhisperState) -> None:
        self.state = state
        self._sockets_lock = threading.Lock()
        self._active_sockets: set[socket.socket] = set()
        super().__init__(addr, _WhisperHandler)

    def get_request(self) -> tuple[Any, Any]:
        sock, addr = super().get_request()
        with self._sockets_lock:
            self._active_sockets.add(sock)
        return sock, addr

    def close_request(self, request: Any) -> None:
        with self._sockets_lock:
            self._active_sockets.discard(request)
        super().close_request(request)

    def close_active_sockets(self) -> None:
        with self._sockets_lock:
            sockets = list(self._active_sockets)
            self._active_sockets.clear()
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass


class _WhisperHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _send_json(self, code: int, payload: Any) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/") or "/"
        if path == "/":
            self._send_json(200, {"status": "ok", "service": "mock-whisper-server"})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        state: _MockWhisperState = self.server.state  # type: ignore[attr-defined]
        path = urlparse(self.path).path.rstrip("/") or "/"
        cl = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(cl) if cl > 0 else b""
        if path != "/inference":
            self._send_json(404, {"error": "not found"})
            return

        with state.lock:
            delay = state.delay_s
            forced = state.force_status
        if delay > 0:
            time.sleep(delay)
        if forced is not None:
            self._send_json(forced, {"error": f"forced status {forced}"})
            return

        with state.lock:
            text = state.queued_texts.pop(0) if state.queued_texts else state.default_text
            state.calls.append({"bytes": len(raw), "returnedText": text, "timestamp": time.time()})
        self._send_json(200, {"text": text})


class MockWhisperServer:
    """Lightweight HTTP double for whisper-server (/ and /inference)."""

    def __init__(self, port: int = 0) -> None:
        self.state = _MockWhisperState()
        self._server = _WhisperHTTPServer(("127.0.0.1", port), self.state)
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def set_next_texts(self, texts: list[str]) -> None:
        with self.state.lock:
            self.state.queued_texts = list(texts)

    def set_delay_s(self, delay_s: float) -> None:
        with self.state.lock:
            self.state.delay_s = float(delay_s)

    def set_force_status(self, status_code: int | None) -> None:
        with self.state.lock:
            self.state.force_status = status_code

    @property
    def calls(self) -> list[dict[str, Any]]:
        with self.state.lock:
            return list(self.state.calls)

    def start(self) -> "MockWhisperServer":
        if self._thread is None:
            self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
            self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._server.close_active_sockets()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> "MockWhisperServer":
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()


@dataclass
class _CopilotSession:
    session_id: str
    profile_id: str
    language: str = "auto"
    status: str = "active"
    vad_threshold: float = DEFAULT_VAD_THRESHOLD
    transcripts: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    cues: list[dict[str, Any]] = field(default_factory=list)
    entities: list[dict[str, Any]] = field(default_factory=list)
    audio_chunks_received: int = 0
    vad_skipped_chunks: int = 0
    hallucinations_dropped: int = 0
    subscribers: list[queue.Queue[dict[str, Any] | None]] = field(default_factory=list)


class _CopilotDaemonState:
    def __init__(self, token: str, token_path: Path, whisper_url: str | None = None) -> None:
        self.lock = threading.RLock()
        self.token = token
        self.token_path = token_path
        self.whisper_url = whisper_url
        self.profiles: dict[str, dict[str, Any]] = {
            p["id"]: copy.deepcopy(p) for p in BUILTIN_PROFILES
        }
        self.sessions: dict[str, _CopilotSession] = {}
        self.audio_files_written: int = 0  # Strictly kept 0 in daemon mode!
        self.request_log: list[dict[str, Any]] = []

    def emit(self, sess: _CopilotSession, event_name: str, data: Any) -> None:
        payload = {"event": event_name, "data": data}
        dead: list[queue.Queue[dict[str, Any] | None]] = []
        for q in sess.subscribers:
            try:
                q.put_nowait(payload)
            except queue.Full:
                dead.append(q)
        for q in dead:
            if q in sess.subscribers:
                sess.subscribers.remove(q)


def _extract_pcm_from_audio_payload(raw: bytes, content_type: str) -> bytes:
    ct = content_type.lower()
    if "application/json" in ct:
        obj = json.loads(raw.decode("utf-8"))
        b64 = obj.get("pcmBase64") or obj.get("audioBase64") or ""
        decoded = base64.b64decode(b64) if b64 else b""
        raw = decoded
    if len(raw) >= 44 and raw[:4] == b"RIFF" and raw[8:12] == b"WAVE":
        with wave.open(io.BytesIO(raw), "rb") as wf:
            return wf.readframes(wf.getnframes())
    return raw


class _CopilotHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, addr: tuple[str, int], state: _CopilotDaemonState) -> None:
        self.state = state
        self._sockets_lock = threading.Lock()
        self._active_sockets: set[socket.socket] = set()
        super().__init__(addr, _CopilotHandler)

    def get_request(self) -> tuple[Any, Any]:
        sock, addr = super().get_request()
        with self._sockets_lock:
            self._active_sockets.add(sock)
        return sock, addr

    def close_request(self, request: Any) -> None:
        with self._sockets_lock:
            self._active_sockets.discard(request)
        super().close_request(request)

    def close_active_sockets(self) -> None:
        with self._sockets_lock:
            sockets = list(self._active_sockets)
            self._active_sockets.clear()
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass


class _CopilotHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _authorized(self) -> bool:
        state: _CopilotDaemonState = self.server.state  # type: ignore[attr-defined]
        auth = (self.headers.get("Authorization") or "").strip()
        if not auth.lower().startswith("bearer "):
            return False
        token = auth[7:].strip()
        return bool(token) and hmac.compare_digest(token.encode("utf-8"), state.token.encode("utf-8"))

    def _send_json(self, code: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> bytes:
        cl = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(cl) if cl > 0 else b""

    def _read_json(self) -> Any:
        raw = self._read_body()
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def _dispatch(self, method: str) -> None:
        state: _CopilotDaemonState = self.server.state  # type: ignore[attr-defined]
        path = urlparse(self.path).path.rstrip("/") or "/"
        with state.lock:
            state.request_log.append({"method": method, "path": path, "timestamp": time.time()})

        if not self._authorized():
            self._send_json(401, {"error": "Unauthorized"})
            return

        try:
            if path == "/health" and method == "GET":
                self._send_json(
                    200,
                    {
                        "status": "OK",
                        "service": "mock-copilot-daemon",
                        "audioFilesWritten": state.audio_files_written,
                        "activeSessions": len([s for s in state.sessions.values() if s.status == "active"]),
                    },
                )
                return

            if path == "/profiles":
                if method == "GET":
                    with state.lock:
                        self._send_json(200, {"profiles": list(state.profiles.values())})
                    return
                if method == "POST":
                    body = self._read_json()
                    pid = (body.get("id") or "").strip() or f"custom-{secrets.token_hex(4)}"
                    name = (body.get("name") or "").strip()
                    instructions = (body.get("promptInstructions") or "").strip()
                    if not name or not instructions:
                        self._send_json(400, {"error": "name and promptInstructions are required"})
                        return
                    with state.lock:
                        if pid in state.profiles:
                            self._send_json(409, {"error": f"Profile '{pid}' already exists"})
                            return
                        profile = {
                            "id": pid,
                            "name": name,
                            "builtIn": False,
                            "description": body.get("description", ""),
                            "promptInstructions": instructions,
                            "outputSections": body.get("outputSections", ["Notes", "Cues"]),
                            "entityTypes": body.get("entityTypes", ["Concept"]),
                            "noteTemplate": body.get("noteTemplate", "## Notes\n{notes}\n"),
                            "speakerLabels": body.get("speakerLabels", ["[Me]", "[Other]"]),
                            "defaultModel": body.get("defaultModel", "gemini-4-hydrogen-medium"),
                            "recapModel": body.get("recapModel", "gemini-4-neon-medium"),
                        }
                        state.profiles[pid] = profile
                    self._send_json(201, profile)
                    return

            segments = [unquote(s) for s in path.split("/") if s]
            if len(segments) == 2 and segments[0] == "profiles":
                pid = segments[1]
                with state.lock:
                    existing = state.profiles.get(pid)
                if not existing:
                    self._send_json(404, {"error": f"Profile '{pid}' not found"})
                    return
                if method == "PUT":
                    body = self._read_json()
                    with state.lock:
                        updated = copy.deepcopy(existing)
                        for field_name in (
                            "name",
                            "description",
                            "promptInstructions",
                            "outputSections",
                            "entityTypes",
                            "noteTemplate",
                            "speakerLabels",
                            "defaultModel",
                            "recapModel",
                        ):
                            if field_name in body:
                                updated[field_name] = body[field_name]
                        state.profiles[pid] = updated
                    self._send_json(200, updated)
                    return
                if method == "DELETE":
                    if existing.get("builtIn"):
                        self._send_json(403, {"error": f"Built-in profile '{pid}' cannot be deleted"})
                        return
                    with state.lock:
                        state.profiles.pop(pid, None)
                    self._send_json(200, {"status": "deleted", "id": pid})
                    return

            if path == "/sessions" and method == "POST":
                body = self._read_json()
                profile_id = (body.get("profileId") or "ttrpg-session").strip()
                with state.lock:
                    if profile_id not in state.profiles:
                        self._send_json(404, {"error": f"Unknown profile '{profile_id}'"})
                        return
                    sid = f"sess_{secrets.token_hex(6)}"
                    sess = _CopilotSession(
                        session_id=sid,
                        profile_id=profile_id,
                        language=str(body.get("language", "auto")),
                        vad_threshold=float(body.get("vadThreshold", DEFAULT_VAD_THRESHOLD)),
                    )
                    state.sessions[sid] = sess
                    state.emit(sess, "status", {"sessionId": sid, "status": "active", "profileId": profile_id})
                self._send_json(
                    201,
                    {
                        "sessionId": sid,
                        "profileId": profile_id,
                        "language": sess.language,
                        "status": "active",
                    },
                )
                return

            if len(segments) == 3 and segments[0] == "sessions":
                sid = segments[1]
                action = segments[2]
                with state.lock:
                    sess = state.sessions.get(sid)
                if not sess:
                    self._send_json(404, {"error": f"Session '{sid}' not found"})
                    return

                if action == "events" and method == "GET":
                    self._handle_sse(sess)
                    return

                if action == "audio" and method == "POST":
                    raw = self._read_body()
                    pcm = _extract_pcm_from_audio_payload(raw, self.headers.get("Content-Type") or "")
                    if not pcm:
                        self._send_json(400, {"error": "Empty audio payload"})
                        return
                    rms = rms_s16le(pcm)
                    with state.lock:
                        sess.audio_chunks_received += 1
                    if rms < sess.vad_threshold:
                        with state.lock:
                            sess.vad_skipped_chunks += 1
                        self._send_json(
                            202,
                            {
                                "accepted": True,
                                "vadTriggered": False,
                                "rms": round(rms, 2),
                                "audioFilesWritten": state.audio_files_written,
                            },
                        )
                        return

                    # Call Whisper double strictly with in-memory WAV bytes (zero files written!)
                    transcript_text = "[Me] We inspect the Obsidian Gate."
                    if state.whisper_url:
                        wav_bytes = pcm_to_wav_bytes(pcm)
                        try:
                            with httpx.Client(timeout=5.0) as hc:
                                resp = hc.post(
                                    f"{state.whisper_url}/inference",
                                    data={"temperature": "0.0", "response_format": "json", "language": sess.language},
                                    files={"file": ("chunk.wav", wav_bytes, "audio/wav")},
                                )
                            if resp.status_code >= 400:
                                with state.lock:
                                    state.emit(sess, "error", {"message": f"Whisper error {resp.status_code}"})
                                self._send_json(502, {"error": f"Whisper upstream returned {resp.status_code}"})
                                return
                            transcript_text = resp.json().get("text", "")
                        except Exception as exc:
                            with state.lock:
                                state.emit(sess, "error", {"message": str(exc)})
                            self._send_json(502, {"error": str(exc)})
                            return

                    if is_hallucination(transcript_text):
                        with state.lock:
                            sess.hallucinations_dropped += 1
                        self._send_json(
                            202,
                            {
                                "accepted": True,
                                "vadTriggered": True,
                                "hallucinationDropped": True,
                                "rms": round(rms, 2),
                            },
                        )
                        return

                    with state.lock:
                        sess.transcripts.append(transcript_text)
                        state.emit(sess, "transcript", {"text": transcript_text, "rms": round(rms, 2)})
                        note_line = f"- {transcript_text}"
                        sess.notes.append(note_line)
                        cue = {
                            "id": f"cue_{len(sess.cues) + 1}",
                            "text": "Check lore references for mentioned entities.",
                            "pinned": False,
                        }
                        sess.cues.append(cue)
                        entity = {
                            "id": f"ent_{len(sess.entities) + 1}",
                            "name": "Obsidian Gate",
                            "type": "Location",
                            "aliases": ["The Gate"],
                            "summary": "Ancient subterranean gate mentioned in audio.",
                        }
                        sess.entities.append(entity)
                        state.emit(sess, "notes", {"markdown": "\n".join(sess.notes)})
                        state.emit(sess, "cues", {"cues": list(sess.cues)})
                        state.emit(sess, "entities", {"entities": list(sess.entities)})

                    self._send_json(
                        200,
                        {
                            "accepted": True,
                            "vadTriggered": True,
                            "transcript": transcript_text,
                            "rms": round(rms, 2),
                            "audioFilesWritten": state.audio_files_written,
                        },
                    )
                    return

                if action == "flush" and method == "POST":
                    self._read_body()
                    with state.lock:
                        md = "\n".join(sess.notes) or "- (no transcript yet)"
                        state.emit(sess, "notes", {"markdown": md, "flushed": True})
                    self._send_json(200, {"status": "flushed", "notes": md})
                    return

                if action == "ask" and method == "POST":
                    body = self._read_json()
                    question = str(body.get("question", "")).strip()
                    if not question:
                        self._send_json(400, {"error": "question is required"})
                        return
                    answer = (
                        f"Based on session ({sess.profile_id}) & context: "
                        f"{question} -> Refer to [[Obsidian Gate]]."
                    )
                    with state.lock:
                        state.emit(sess, "ask", {"question": question, "answer": answer})
                    self._send_json(200, {"question": question, "answer": answer})
                    return

                if action == "recap" and method == "POST":
                    self._read_body()
                    recap_md = f"### Session Recap ({sess.profile_id})\n" + ("\n".join(sess.notes) or "- Empty session")
                    with state.lock:
                        state.emit(sess, "recap", {"markdown": recap_md})
                    self._send_json(200, {"recap": recap_md})
                    return

                if action == "stop" and method == "POST":
                    self._read_body()
                    with state.lock:
                        sess.status = "stopped"
                        state.emit(sess, "status", {"sessionId": sid, "status": "stopped"})
                        for sub in list(sess.subscribers):
                            sub.put_nowait(None)
                    self._send_json(200, {"sessionId": sid, "status": "stopped"})
                    return

            self._send_json(404, {"error": "Not found"})
        except json.JSONDecodeError as exc:
            self._send_json(400, {"error": f"Invalid JSON: {exc}"})
        except Exception as exc:  # pragma: no cover
            self._send_json(500, {"error": str(exc)})

    def _handle_sse(self, sess: _CopilotSession) -> None:
        state: _CopilotDaemonState = self.server.state  # type: ignore[attr-defined]
        q: queue.Queue[dict[str, Any] | None] = queue.Queue(maxsize=64)
        with state.lock:
            sess.subscribers.append(q)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()

        try:
            init_frame = f"event: status\ndata: {json.dumps({'sessionId': sess.session_id, 'status': sess.status})}\n\n"
            self.wfile.write(init_frame.encode("utf-8"))
            self.wfile.flush()

            deadline = time.monotonic() + 10.0
            while time.monotonic() < deadline:
                try:
                    item = q.get(timeout=0.25)
                except queue.Empty:
                    if sess.status == "stopped":
                        break
                    continue
                if item is None:
                    break
                frame = f"event: {item['event']}\ndata: {json.dumps(item['data'], ensure_ascii=False)}\n\n"
                self.wfile.write(frame.encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with state.lock:
                if q in sess.subscribers:
                    sess.subscribers.remove(q)


class MockCopilotDaemon:
    """Lifecycle wrapper for local 127.0.0.1 Copilot daemon double with 0600 bearer token."""

    def __init__(
        self,
        *,
        token_path: Path | None = None,
        token: str | None = None,
        whisper_url: str | None = None,
        port: int = 0,
    ) -> None:
        self._tmpdir: tempfile.TemporaryDirectory[str] | None = None
        if token_path is None:
            self._tmpdir = tempfile.TemporaryDirectory(prefix="adstratica_copilot_tok_")
            token_path = Path(self._tmpdir.name) / "token"
        token_path.parent.mkdir(parents=True, exist_ok=True)
        tok = token or secrets.token_hex(32)
        token_path.write_text(tok, encoding="utf-8")
        os.chmod(token_path, 0o600)

        self.token_path = token_path
        self.token = tok
        self.state = _CopilotDaemonState(token=tok, token_path=token_path, whisper_url=whisper_url)
        self._server = _CopilotHTTPServer(("127.0.0.1", port), self.state)
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> "MockCopilotDaemon":
        if self._thread is None:
            self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
            self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._server.close_active_sockets()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
        if self._tmpdir is not None:
            self._tmpdir.cleanup()
            self._tmpdir = None

    def __enter__(self) -> "MockCopilotDaemon":
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()


_MOCK_AGY_SCRIPT = '''#!/usr/bin/python3 -B
"""Deterministic executable double for /home/prime/.local/bin/agy CLI."""

import argparse
import json
from pathlib import Path
import sys
import uuid


def main() -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--model", default="gemini-4-hydrogen-medium")
    parser.add_argument("--output-format", default="json")
    parser.add_argument("--disable-slash-commands", action="store_true")
    parser.add_argument("--effort", default=None)
    parser.add_argument("--resume", default=None)
    parser.add_argument("--json-schema", default=None)
    parser.add_argument("-p", "--prompt", default="")
    args, _unknown = parser.parse_known_args()

    log_path = Path(__file__).with_name("calls.jsonl")
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps({
            "model": args.model,
            "output_format": args.output_format,
            "disable_slash_commands": args.disable_slash_commands,
            "resume": args.resume,
            "has_json_schema": bool(args.json_schema),
            "prompt": args.prompt,
        }) + "\\n")

    conv_id = args.resume or f"mock_conv_{uuid.uuid4().hex[:8]}"
    if args.json_schema:
        structured = {
            "notes": "- We inspect the [[Obsidian Gate]] and track [[Lady Elara]].",
            "cues": [
                {
                    "category": "cue",
                    "title": "Lore Check",
                    "text": "Verify ancient inscriptions at the Obsidian Gate.",
                }
            ],
            "entities": [
                {
                    "name": "Obsidian Gate",
                    "type": "Location",
                    "aliases": ["The Gate"],
                    "summary": "Ancient subterranean gate mentioned in audio.",
                }
            ],
        }
        out = {
            "conversation_id": conv_id,
            "usage": {"output_tokens": 42},
            "response": json.dumps(structured),
            "structured_output": structured,
        }
    elif "recap" in args.prompt.lower():
        out = {
            "conversation_id": conv_id,
            "usage": {"output_tokens": 30},
            "response": "## Session Recap\\n- Explored the [[Obsidian Gate]].",
        }
    else:
        out = {
            "conversation_id": conv_id,
            "usage": {"output_tokens": 24},
            "response": "Refer to [[Obsidian Gate]] and [[Lady Elara]].",
        }

    sys.stdout.write(json.dumps(out) + "\\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''


class MockAgy:
    """Lifecycle wrapper creating an executable mock `agy` CLI script for ADSTRATICA_AGY_BIN."""

    def __init__(self) -> None:
        self._tmpdir: tempfile.TemporaryDirectory[str] | None = None
        self.bin_path: Path | None = None
        self._calls_path: Path | None = None

    def start(self) -> "MockAgy":
        if self._tmpdir is None:
            self._tmpdir = tempfile.TemporaryDirectory(prefix="adstratica_mock_agy_")
            tmp_dir = Path(self._tmpdir.name)
            script_path = tmp_dir / "agy"
            script_path.write_text(_MOCK_AGY_SCRIPT, encoding="utf-8")
            os.chmod(script_path, 0o755)
            self.bin_path = script_path
            self._calls_path = tmp_dir / "calls.jsonl"
        return self

    @property
    def calls(self) -> list[dict[str, Any]]:
        if self._calls_path is None or not self._calls_path.exists():
            return []
        lines = self._calls_path.read_text(encoding="utf-8").splitlines()
        return [json.loads(line) for line in lines if line.strip()]

    def stop(self) -> None:
        if self._tmpdir is not None:
            self._tmpdir.cleanup()
            self._tmpdir = None
        self.bin_path = None
        self._calls_path = None

    def __enter__(self) -> "MockAgy":
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()
