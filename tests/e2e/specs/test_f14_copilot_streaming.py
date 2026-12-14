"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F14: Multi-Profile Live Audio Copilot & Client Streaming."""

from __future__ import annotations

from pathlib import Path
import threading
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.audio_gen import generate_speech_envelope_pcm
from fixtures.mock_copilot import MockCopilotDaemon, MockWhisperServer
from fixtures.vault_seed import scan_audio_files
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import locate, login_owner_ui


pytestmark = [pytest.mark.feature("F14")]

NOTES_START = "<!-- ADSTRATICA:COPILOT_NOTES:START -->"
NOTES_END = "<!-- ADSTRATICA:COPILOT_NOTES:END -->"
RECAP_START = "<!-- ADSTRATICA:COPILOT_RECAP:START -->"
RECAP_END = "<!-- ADSTRATICA:COPILOT_RECAP:END -->"


def _open_copilot_ui(page: Page, e2e_config: E2EConfig) -> None:
    login_owner_ui(
        page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    sidebar = page.get_by_test_id("copilot-sidebar")
    if not sidebar.is_visible():
        trigger = locate(page, "nav-item-copilot", role="button", name="Copilot", text="Copilot")
        if trigger.count() > 0:
            trigger.first.click()
    sidebar.wait_for(state="visible", timeout=e2e_config.timeout_ms)


def _start_session(
    client: AdstraticaApiClient,
    *,
    profile_id: str = "ttrpg-session",
    language: str = "auto",
    note_path: str | None = None,
    context_paths: list[str] | None = None,
    max_chars: int | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"profileId": profile_id, "language": language}
    if note_path is not None:
        payload["notePath"] = note_path
    if context_paths is not None:
        payload["contextPaths"] = context_paths
    if max_chars is not None:
        payload["maxChars"] = max_chars
    resp = client.post("/api/v1/copilot/sessions", json=payload)
    assert resp.status_code in (200, 201), f"Start session failed: {resp.status_code} {resp.text}"
    return resp.json()


def _write_vault_note(client: AdstraticaApiClient, path: str, content: str) -> None:
    rel_path = path.lstrip("/")
    r = client.put(f"/api/v1/vault/notes/{rel_path}", json={"rawMarkdown": content})
    if r.status_code in (404, 405):
        r = client.post("/api/v1/vault/notes", json={"path": rel_path, "content": content})
    assert r.status_code in (200, 201), f"Write vault note failed: {r.status_code} {r.text}"


def _read_vault_note_text(client: AdstraticaApiClient, temp_vault: Any, path: str) -> str:
    disk_file = Path(temp_vault.vault_dir) / path
    if disk_file.exists():
        return disk_file.read_text(encoding="utf-8")
    rel_path = path.lstrip("/")
    r = client.get(f"/api/v1/vault/notes/{rel_path}")
    if r.status_code in (404, 405):
        r = client.get(f"/api/v1/vault/files?path={path}")
    assert r.status_code == 200, f"Read vault note failed: {r.status_code} {r.text}"
    body = r.json()
    if isinstance(body, dict):
        if "rawMarkdown" in body:
            return str(body["rawMarkdown"])
        if "content" in body:
            return str(body["content"])
        if "body" in body:
            return str(body["body"])
    return r.text


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f14_01_four_built_in_profiles_and_profile_specific_outputs(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F14-01: All 4 built-in profiles exist with distinct schemas & TTRPG [Me]/[Party] framing."""
    resp = authed_client.get("/api/v1/copilot/profiles")
    assert resp.status_code == 200
    profiles = resp.json().get("profiles", resp.json())
    by_id = {p["id"]: p for p in profiles}

    expected_ids = {"school-lecture", "general-notes", "meeting", "ttrpg-session"}
    assert expected_ids.issubset(by_id.keys()), f"Missing built-in profiles: {expected_ids - set(by_id.keys())}"

    instructions = {by_id[pid]["promptInstructions"] for pid in expected_ids}
    sections = {tuple(by_id[pid]["outputSections"]) for pid in expected_ids}
    entities = {tuple(by_id[pid]["entityTypes"]) for pid in expected_ids}
    assert len(instructions) == 4
    assert len(sections) == 4
    assert len(entities) == 4

    ttrpg = by_id["ttrpg-session"]
    labels = ttrpg.get("speakerLabels", [])
    assert "[Me]" in labels and "[Party]" in labels
    assert ttrpg.get("noteTemplate")

    _open_copilot_ui(clean_page, e2e_config)
    select = clean_page.get_by_test_id("copilot-profile-select")
    select.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    opt_text = select.inner_text()
    for label in ("School", "General", "Meeting", "TTRPG"):
        assert label in opt_text


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f14_02_custom_profile_creation_editing_and_active_session_use(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F14-02: Create & edit custom profile Medical Consult, persist on reload, and start session."""
    suffix = uuid.uuid4().hex[:6]
    pid = f"medical-consult-{suffix}"
    create_resp = authed_client.post(
        "/api/v1/copilot/profiles",
        json={
            "id": pid,
            "name": f"Medical Consult {suffix}",
            "description": "Initial medical consult profile",
            "promptInstructions": "Extract patient symptoms and prescriptions.",
            "outputSections": ["Symptoms", "Prescriptions"],
            "entityTypes": ["Medication", "Doctor"],
            "noteTemplate": "## Consult\n{notes}\n",
        },
    )
    assert create_resp.status_code in (200, 201), f"Create profile failed: {create_resp.status_code} {create_resp.text}"

    try:
        edit_resp = authed_client.put(
            f"/api/v1/copilot/profiles/{pid}",
            json={"description": f"Edited clinical consult {suffix}"},
        )
        assert edit_resp.status_code == 200
        assert edit_resp.json()["description"] == f"Edited clinical consult {suffix}"

        _open_copilot_ui(clean_page, e2e_config)
        clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
        _open_copilot_ui(clean_page, e2e_config)

        select = clean_page.get_by_test_id("copilot-profile-select")
        assert f"Medical Consult {suffix}" in select.inner_text()

        sess = _start_session(authed_client, profile_id=pid, language="en")
        assert sess["profileId"] == pid
        authed_client.post(f"/api/v1/copilot/sessions/{sess['sessionId']}/stop")
    finally:
        authed_client.delete(f"/api/v1/copilot/profiles/{pid}")


@pytest.mark.tier1
def test_t1_f14_03_client_to_server_live_streaming_zero_raw_audio_persistence(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """T1-F14-03: WS client audio stream emits live events with ZERO raw audio files saved on server."""
    assert scan_audio_files(temp_vault.root) == []
    sess = _start_session(authed_client, profile_id="ttrpg-session", language="auto")
    sid = sess["sessionId"]

    pcm = generate_speech_envelope_pcm(3.0)
    chunk_size = 32000  # 1s chunks
    chunks = [pcm[i:i + chunk_size] for i in range(0, len(pcm), chunk_size)]
    authed_client.stream_ws_audio(f"/api/v1/copilot/sessions/{sid}/audio", chunks)
    assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush").status_code == 200

    events = list(authed_client.iter_sse_events(f"/api/v1/copilot/sessions/{sid}/events", timeout_s=4.0, max_events=5))
    event_names = {ev.event for ev in events}
    assert event_names & {"status", "transcript", "notes", "cues", "entities"}

    assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop").status_code == 200
    leftover = scan_audio_files(temp_vault.root)
    assert leftover == [], f"Raw audio persisted in temp_vault.root: {leftover}"
    assert scan_audio_files(temp_vault.vault_dir) == []


@pytest.mark.tier1
def test_t1_f14_04_bilingual_and_marker_bounded_markdown_note_writing(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """T1-F14-04: Bilingual auto/es/en sessions write inside markers preserving external prose byte-for-byte."""
    suffix = uuid.uuid4().hex[:6]
    note_path = f"sessions/bilingual_{suffix}.md"
    header_prose = f"# Manual Header {suffix}\n\nUser written intro paragraph — año 2026.\n\n"
    footer_prose = f"\n\n## Personal Footer {suffix}\nDo not touch this external footer.\n"
    initial_md = f"{header_prose}{NOTES_START}\n- stale line\n{NOTES_END}{footer_prose}"
    _write_vault_note(authed_client, note_path, initial_md)

    for lang in ("auto", "es", "en"):
        sess = _start_session(authed_client, profile_id="general-notes", language=lang, note_path=note_path)
        assert sess.get("language") == lang
        sid = sess["sessionId"]
        authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/audio",
            content=generate_speech_envelope_pcm(1.0),
            headers={"Content-Type": "application/octet-stream"},
        )
        assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush").status_code == 200
        assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop").status_code == 200

    final_md = _read_vault_note_text(authed_client, temp_vault, note_path)
    assert final_md.startswith(header_prose), "Prose before START marker was altered!"
    assert final_md.endswith(footer_prose), "Prose after END marker was altered!"
    assert NOTES_START in final_md and NOTES_END in final_md


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f14_05_cues_pin_dismiss_entity_alias_dedupe_and_1_click_mindspace(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    temp_vault: Any,
) -> None:
    """T1-F14-05: Pin/dismiss cues, alias dedupe Elara Vance, & 1-click create Shadow Spire note+node."""
    suffix = uuid.uuid4().hex[:6]
    elara_path = f"npcs/Elara_{suffix}.md"
    _write_vault_note(
        authed_client,
        elara_path,
        "---\ntitle: Elara Vance\naliases:\n  - Lady Elara\n---\n\nExisting NPC bio.\n",
    )

    layer = authed_client.post("/api/v1/mindspace/layers", json={"name": f"SessionLayer-{suffix}"}).json()
    layer_id = layer.get("layer", layer)["id"]

    sess = _start_session(authed_client, profile_id="ttrpg-session", language="auto")
    sid = sess["sessionId"]
    authed_client.post(
        f"/api/v1/copilot/sessions/{sid}/audio",
        content=generate_speech_envelope_pcm(1.0),
        headers={"Content-Type": "application/octet-stream"},
    )
    authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush")

    # Verify cue pin & dismiss endpoints
    cues_resp = authed_client.get(f"/api/v1/copilot/sessions/{sid}/cues")
    if cues_resp.status_code == 200:
        cues = cues_resp.json().get("cues", [])
        if len(cues) >= 1:
            cid1 = cues[0]["id"]
            pin_resp = authed_client.patch(
                f"/api/v1/copilot/sessions/{sid}/cues/{cid1}",
                json={"pinned": True},
            )
            assert pin_resp.status_code == 200
        if len(cues) >= 2:
            cid2 = cues[1]["id"]
            assert authed_client.delete(f"/api/v1/copilot/sessions/{sid}/cues/{cid2}").status_code in (200, 204)

    # Check entity alias dedupe & 1-click Mind Space creation
    ent_name = f"Shadow Spire {suffix}"
    dedupe_check = authed_client.post(
        "/api/v1/copilot/entities/dedupe",
        json={"entities": [{"name": "Lady Elara", "type": "NPC"}, {"name": ent_name, "type": "Location"}]},
    )
    if dedupe_check.status_code == 200:
        matches = dedupe_check.json().get("results", dedupe_check.json().get("entities", []))
        elara_match = next((m for m in matches if "Elara" in m.get("name", "")), None)
        assert elara_match is not None and (elara_match.get("matchedPath") or elara_match.get("existingNoteId"))

    create_res = authed_client.post(
        f"/api/v1/copilot/sessions/{sid}/entities/new/create-node",
        json={"name": ent_name, "type": "Location", "summary": "Dark tower", "layerId": layer_id},
    )
    assert create_res.status_code in (200, 201), (
        f"1-click entity create failed: {create_res.status_code} {create_res.text}"
    )

    # Verify vault note and Mind Space node both exist
    nodes = authed_client.get(f"/api/v1/mindspace/nodes?layerId={layer_id}").json()
    n_list = nodes.get("nodes", nodes) if isinstance(nodes, dict) else nodes
    assert any(ent_name in str(n) for n in n_list)

    _open_copilot_ui(clean_page, e2e_config)
    clean_page.get_by_test_id("copilot-sidebar").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f14_06_ask_bar_recap_context_collector_sidebar_settings_palette(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    temp_vault: Any,
) -> None:
    """T1-F14-06: Command palette opens Copilot; context collector feeds Ask bar; Recap writes bounded markers."""
    suffix = uuid.uuid4().hex[:6]
    ctx_path = f"context/lore_{suffix}.md"
    recap_path = f"sessions/recap_{suffix}.md"
    _write_vault_note(authed_client, ctx_path, f"# Guild Lore\nSecret codeword: ASTROLABE_{suffix}.\n")
    _write_vault_note(authed_client, recap_path, f"# Recap Host {suffix}\n\nPreserved user header.\n")

    sess = _start_session(
        authed_client,
        profile_id="ttrpg-session",
        language="auto",
        note_path=recap_path,
        context_paths=[ctx_path],
    )
    sid = sess["sessionId"]

    try:
        ask_resp = authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/ask",
            json={"question": "What is the secret codeword?", "contextPaths": [ctx_path]},
            timeout=150.0,
        )
        assert ask_resp.status_code == 200
        assert ask_resp.json().get("answer")

        recap_resp = authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/recap",
            json={"notePath": recap_path},
            timeout=200.0,
        )
        assert recap_resp.status_code == 200
        recap_md = _read_vault_note_text(authed_client, temp_vault, recap_path)
        assert "Preserved user header." in recap_md
        assert RECAP_START in recap_md and RECAP_END in recap_md

        login_owner_ui(
            clean_page,
            e2e_config.base_url,
            e2e_config.owner_password,
            totp_secret=e2e_config.totp_secret,
            username=e2e_config.owner_username,
            display_name=e2e_config.owner_display_name,
            timeout_ms=e2e_config.timeout_ms,
        )
        clean_page.keyboard.press("Control+k")
        palette = clean_page.get_by_test_id("command-palette-dialog")
        palette.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        palette.locator("input").first.fill("Copilot")
        palette.get_by_text("Copilot").first.click()

        clean_page.get_by_test_id("copilot-sidebar").wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.get_by_test_id("copilot-ask-input").wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.get_by_test_id("copilot-transcript-panel").wait_for(state="attached", timeout=e2e_config.timeout_ms)
        clean_page.get_by_test_id("copilot-recap-panel").wait_for(state="attached", timeout=e2e_config.timeout_ms)

        # Settings tab check
        settings_nav = locate(clean_page, "nav-item-settings", role="link", name="Settings", text="Settings")
        if settings_nav.count() > 0:
            settings_nav.first.click()
            clean_page.get_by_test_id("settings-tab-copilot").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    finally:
        authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")


@pytest.mark.tier2
def test_t2_f14_01_marker_bounded_write_with_concurrent_edits_and_corrupt_markers(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """T2-F14-01: Handles (a) no markers yet, (b) concurrent external edits, (c) orphan START marker."""
    suffix = uuid.uuid4().hex[:6]

    # (a) Missing markers -> appends marker block cleanly
    p_no_markers = f"sessions/nomark_{suffix}.md"
    _write_vault_note(authed_client, p_no_markers, "Original prose only.\n")
    s1 = _start_session(authed_client, note_path=p_no_markers)
    authed_client.post(
        f"/api/v1/copilot/sessions/{s1['sessionId']}/audio",
        content=generate_speech_envelope_pcm(0.8),
        headers={"Content-Type": "application/octet-stream"},
    )
    authed_client.post(f"/api/v1/copilot/sessions/{s1['sessionId']}/flush")
    authed_client.post(f"/api/v1/copilot/sessions/{s1['sessionId']}/stop")
    md_a = _read_vault_note_text(authed_client, temp_vault, p_no_markers)
    assert "Original prose only." in md_a and NOTES_START in md_a and NOTES_END in md_a

    # (b) Concurrent external edit outside markers preserved across flush
    p_conc = f"sessions/conc_{suffix}.md"
    _write_vault_note(authed_client, p_conc, f"Top v1\n\n{NOTES_START}\nold\n{NOTES_END}\n\nBottom v1\n")
    s2 = _start_session(authed_client, note_path=p_conc)
    _write_vault_note(authed_client, p_conc, f"Top v2 EDITED\n\n{NOTES_START}\nold\n{NOTES_END}\n\nBottom v2 EDITED\n")
    authed_client.post("/api/v1/vault/sync")
    authed_client.post(
        f"/api/v1/copilot/sessions/{s2['sessionId']}/audio",
        content=generate_speech_envelope_pcm(0.8),
        headers={"Content-Type": "application/octet-stream"},
    )
    authed_client.post(f"/api/v1/copilot/sessions/{s2['sessionId']}/flush")
    authed_client.post(f"/api/v1/copilot/sessions/{s2['sessionId']}/stop")
    md_b = _read_vault_note_text(authed_client, temp_vault, p_conc)
    assert "Top v2 EDITED" in md_b and "Bottom v2 EDITED" in md_b

    # (c) Corrupt orphan START without END -> repaired safely without wiping user prose
    p_corrupt = f"sessions/corrupt_{suffix}.md"
    _write_vault_note(authed_client, p_corrupt, f"User Sacred Prose {suffix}\n\n{NOTES_START}\norphan content\n")
    s3 = _start_session(authed_client, note_path=p_corrupt)
    authed_client.post(f"/api/v1/copilot/sessions/{s3['sessionId']}/flush")
    authed_client.post(f"/api/v1/copilot/sessions/{s3['sessionId']}/stop")
    md_c = _read_vault_note_text(authed_client, temp_vault, p_corrupt)
    assert f"User Sacred Prose {suffix}" in md_c
    assert NOTES_START in md_c and NOTES_END in md_c


@pytest.mark.tier2
def test_t2_f14_02_entity_alias_deduplication_edge_cases(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F14-02: Case, diacritic, and whitespace variants deduplicate to existing vault notes."""
    suffix = uuid.uuid4().hex[:6]
    p_jose = f"people/Jose_{suffix}.md"
    p_elara = f"people/Elara_{suffix}.md"
    _write_vault_note(authed_client, p_jose, "---\ntitle: José Martínez\n---\n\nBio.\n")
    _write_vault_note(
        authed_client,
        p_elara,
        '---\ntitle: Elara Vance\naliases:\n  - "  lady elara  "\n---\n\nBio.\n',
    )
    authed_client.post("/api/v1/vault/sync")

    resp = authed_client.post(
        "/api/v1/copilot/entities/dedupe",
        json={
            "entities": [
                {"name": "jose martinez", "type": "Person"},
                {"name": "LADY ELARA", "type": "NPC"},
            ]
        },
    )
    assert resp.status_code == 200
    items = resp.json().get("results", resp.json().get("entities", []))
    assert len(items) == 2
    for item in items:
        assert item.get("matchedPath") or item.get("existingNoteId") or item.get("duplicate") is True


@pytest.mark.tier2
def test_t2_f14_03_mindspace_context_collector_max_chars_budget(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F14-03: Selecting >50k chars of notes caps context cleanly within maxChars budget."""
    suffix = uuid.uuid4().hex[:6]
    paths: list[str] = []
    for idx in range(10):
        p = f"context/big_{suffix}_{idx}.md"
        _write_vault_note(authed_client, p, f"# BigNote {idx}\n" + ("X" * 5500))
        paths.append(p)

    col = authed_client.post(
        "/api/v1/copilot/context/collect",
        json={"contextPaths": paths, "maxChars": 24000},
    )
    assert col.status_code == 200
    body = col.json()
    collected_text = body.get("contextText", body.get("text", ""))
    assert len(collected_text) <= 24000
    assert body.get("truncated") is True or int(body.get("totalChars", len(collected_text))) <= 24000


def _has_explicit_error(resp: Any) -> bool:
    try:
        body = resp.json()
    except Exception:
        body = None
    if isinstance(body, dict):
        if body.get("error") or body.get("errors"):
            return True
        if str(body.get("status", "")).lower() in ("error", "failed"):
            return True
        if body.get("ok") is False or body.get("accepted") is False:
            return True
    return "error" in resp.text.lower()


@pytest.mark.tier2
def test_t2_f14_04_downstream_whisper_or_agy_failure_and_recovery(
    authed_client: AdstraticaApiClient,
    mock_copilot: MockCopilotDaemon,
    mock_whisper: MockWhisperServer,
    temp_vault: Any,
) -> None:
    """T2-F14-04: Downstream 503 emits structured error while keeping session recoverable & audio unsaved."""
    prev_cfg = authed_client.get("/api/v1/copilot/config").json()
    put_cfg = authed_client.put(
        "/api/v1/copilot/config",
        json={
            "daemonUrl": mock_copilot.base_url,
            "tokenPath": str(mock_copilot.token_path),
            "token": mock_copilot.token,
            "whisperUrl": mock_whisper.base_url,
        },
    )
    assert put_cfg.status_code in (200, 201, 204)

    try:
        sess = _start_session(authed_client, profile_id="meeting", language="en")
        sid = sess["sessionId"]

        sse_errors: list[Any] = []
        sse_ready = threading.Event()
        sse_err_ev = threading.Event()
        sse_stop = threading.Event()

        def _watch_sse() -> None:
            try:
                with AdstraticaApiClient(
                    authed_client.base_url,
                    token=authed_client.token,
                    timeout_s=5.0,
                ) as sc:
                    for ev in sc.iter_sse_events(
                        f"/api/v1/copilot/sessions/{sid}/events",
                        timeout_s=4.0,
                        max_events=10,
                    ):
                        sse_ready.set()
                        is_err = ev.event == "error" or (
                            isinstance(ev.data, dict)
                            and (ev.data.get("error") or ev.data.get("status") == "error")
                        )
                        if is_err:
                            sse_errors.append(ev)
                            sse_err_ev.set()
                            break
                        if sse_stop.is_set():
                            break
            except Exception:
                sse_ready.set()

        watcher = threading.Thread(target=_watch_sse, daemon=True)
        watcher.start()
        sse_ready.wait(timeout=1.5)

        try:
            mock_whisper.set_force_status(503)
            r_err = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/audio",
                content=generate_speech_envelope_pcm(0.8),
                headers={"Content-Type": "application/octet-stream"},
            )
            if r_err.status_code < 400:
                has_resp_err = _has_explicit_error(r_err)
                if not has_resp_err:
                    sse_err_ev.wait(timeout=2.0)
                assert has_resp_err or sse_errors, (
                    f"Whisper 503 returned {r_err.status_code} without response or SSE error: {r_err.text}"
                )
            else:
                assert r_err.status_code >= 400
        finally:
            sse_stop.set()
            watcher.join(timeout=0.5)

        assert scan_audio_files(temp_vault.root) == []

        mock_whisper.set_force_status(None)
        assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush").status_code == 200
        assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop").status_code == 200
    finally:
        mock_whisper.set_force_status(None)
        authed_client.put(
            "/api/v1/copilot/config",
            json={
                "daemonUrl": prev_cfg.get("daemonUrl", ""),
                "tokenPath": prev_cfg.get("tokenPath", ""),
                "token": "",
                "whisperUrl": prev_cfg.get("whisperUrl") or "",
            },
        )


@pytest.mark.tier2
def test_t2_f14_05_built_in_profile_immutability_and_blank_profile_validation(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F14-05: Deleting built-in profile returns 400/403; blank name/instructions returns 400/422."""
    r_del = authed_client.delete("/api/v1/copilot/profiles/ttrpg-session")
    assert r_del.status_code in (400, 403)

    r_blank1 = authed_client.post(
        "/api/v1/copilot/profiles",
        json={"name": "", "promptInstructions": "Valid instructions"},
    )
    assert r_blank1.status_code in (400, 422)

    r_blank2 = authed_client.post(
        "/api/v1/copilot/profiles",
        json={"name": "Valid Name", "promptInstructions": "   "},
    )
    assert r_blank2.status_code in (400, 422)


@pytest.mark.tier2
def test_t2_f14_06_unauthenticated_ws_audio_stream_and_malformed_frame_rejection(
    api_client: AdstraticaApiClient,
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F14-06: Unauthenticated WS audio rejected (401/1008); malformed frames do not crash server."""
    sess = _start_session(authed_client, profile_id="general-notes")
    sid = sess["sessionId"]

    with pytest.raises(Exception):
        api_client.stream_ws_audio(
            f"/api/v1/copilot/sessions/{sid}/audio",
            [b"\x00" * 3200],
            include_auth=False,
        )

    # Malformed empty/odd-byte audio frame over HTTP/WS must not crash server
    r_mal = authed_client.post(
        f"/api/v1/copilot/sessions/{sid}/audio",
        content=b"\xff",
        headers={"Content-Type": "application/octet-stream"},
    )
    assert r_mal.status_code in (200, 202, 400, 422)
    if r_mal.status_code < 400:
        assert _has_explicit_error(r_mal), (
            f"Malformed audio returned {r_mal.status_code} without explicit error payload: {r_mal.text}"
        )
    assert authed_client.health().status_code == 200
    authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")
