"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F19: Discord Ingestion & DSL Security."""

from __future__ import annotations

import base64
from contextlib import contextmanager
import io
import json
from pathlib import Path
import sqlite3
import time
from typing import Any, Iterator
import uuid
import zipfile

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F19")]


def _build_mock_agy(tmp_dir: Path, *, member_id: str | None = None) -> Path:
    script = tmp_dir / f"mock-discord-agy-{uuid.uuid4().hex[:6]}.mjs"
    target_member_json = json.dumps(member_id)
    code = f"""#!/usr/bin/env node
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
const prompt = pIdx >= 0 ? (args[pIdx + 1] ?? '') : '';

if (prompt.includes('Person Profile Editing Copilot')) {{
  console.log(JSON.stringify({{
    structured_output: {{
      summary: 'Extracted profile diff.',
      proposals: [{{
        targetEntityId: null,
        targetEntityName: 'Lyra',
        targetMemberId: {target_member_json},
        discordUserId: '100000000000000099',
        discordUsername: 'lyra_discord',
        confidence: 0.94,
        rationale: 'Shared pronouns and Portland move in DM.',
        sourceMessageIds: ['m_prof_1'],
        diff: {{
          pronouns: 'she/they',
          description: 'Plural system co-fronter',
          notesAppend: 'Moved to Portland in Dec 2026.',
          facts: ['Lives in Portland'],
          aliases: ['LyraD'],
          groupLinks: ['Discord Circle'],
          relationshipHints: [{{ targetName: 'Bob', relationshipType: 'friend', notes: 'Campaign friend' }}]
        }}
      }}]
    }}
  }}));
}} else if (prompt.includes('mode: knowledge_saving')) {{
  console.log(JSON.stringify({{
    structured_output: {{
      notes: '### Knowledge Notes\\n- Synthesized [[Ironhold]].',
      summary: 'Knowledge saved.',
      cues: [],
      entities: [
        {{ name: 'Ironhold Citadel', type: 'Location', aliases: ['Ironhold'], summary: 'Ancient fortress.' }},
        {{ name: 'Discord AST Spec', type: 'Concept', aliases: ['DSL Spec'], summary: 'Safe filter AST.' }}
      ]
    }}
  }}));
}} else {{
  console.log(JSON.stringify({{
    structured_output: {{
      notes: '### Discord Capture\\n- Captured session link and dragon map note.',
      summary: 'Discord note captured.',
      cues: [{{ category: 'action', title: 'Review Link', text: 'Inspect map.' }}],
      entities: []
    }}
  }}));
}}
"""
    script.write_text(code, encoding="utf-8")
    script.chmod(0o755)
    return script


@contextmanager
def _with_agy_bin(client: AdstraticaApiClient, agy_bin: str) -> Iterator[None]:
    prev = client.get("/api/v1/copilot/config").json()
    res = client.put("/api/v1/copilot/config", json={"agyBin": agy_bin})
    assert res.status_code in (200, 201), res.text
    try:
        yield
    finally:
        client.put("/api/v1/copilot/config", json={"agyBin": prev.get("agyBin") or ""})


def _make_discord_zip_bytes(entries: dict[str, str]) -> bytes:
    bio = io.BytesIO()
    with zipfile.ZipFile(bio, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return bio.getvalue()


@pytest.mark.tier1
def test_f19_t1_01_encrypted_config_pairing_token_catalog_and_rules_crud(
    authed_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F19-T1-01: Config encrypts secrets (enc:v1:), pairing token authenticates, catalog & rules CRUD work."""
    secret_tok = f"FAKE_DISCORD_BOT_TOKEN_{uuid.uuid4().hex}"
    cfg = authed_client.put(
        "/api/v1/discord/config",
        json={
            "botToken": secret_tok,
            "applicationId": "987654321098765432",
            "guildBotEnabled": True,
            "userInstallEnabled": True,
            "defaultMode": "ttrpg_mode",
        },
    )
    assert cfg.status_code == 200, cfg.text
    assert secret_tok not in cfg.text
    assert cfg.json()["hasBotToken"] is True

    if e2e_config.db_path:
        conn = sqlite3.connect(f"file:{e2e_config.db_path}?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT bot_token_enc FROM discord_config WHERE id = 1").fetchone()
            assert row is not None and str(row[0]).startswith("enc:v1:")
            assert secret_tok not in str(row[0])
        finally:
            conn.close()

    pair = authed_client.post("/api/v1/discord/pairing-token", json={"label": "E2E Ext", "ttlDays": 7})
    assert pair.status_code == 201
    pair_tok = pair.json()["token"]
    assert pair_tok.startswith("ads_")

    with AdstraticaApiClient(e2e_config.base_url, token=pair_tok) as pair_client:
        assert pair_client.get("/api/v1/discord/health").status_code == 200

    sync = authed_client.post(
        "/api/v1/discord/catalog/sync",
        json={
            "items": [
                {"kind": "guild", "externalId": "g1", "name": "Campaign Hub"},
                {"kind": "channel", "externalId": "c1", "name": "lore-notes", "parentId": "g1"},
            ]
        },
    )
    assert sync.status_code == 200

    ac = authed_client.post("/api/v1/discord/dsl/autocomplete", json={"query": "FROM ", "cursor": 5})
    assert ac.status_code == 200
    assert any(i["label"] == "guild:Campaign Hub" for i in ac.json()["items"])

    rule = authed_client.post(
        "/api/v1/discord/rules",
        json={
            "name": "Pinned Links",
            "queryDsl": "FROM * WHERE has = 'link' ORDER BY timestamp DESC LIMIT 20",
            "mode": "note_taking",
            "targetNotePath": "discord/pinned.md",
        },
    )
    assert rule.status_code == 201
    rid = rule.json()["id"]
    assert authed_client.delete(f"/api/v1/discord/rules/{rid}").status_code == 200


@pytest.mark.tier1
def test_f19_t1_02_note_taking_and_knowledge_saving_mindspace_integration(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F19-T1-02: note_taking writes markers & creates Mind Space node; knowledge_saving dedupes aliases."""
    suffix = uuid.uuid4().hex[:6]
    layer_res = authed_client.post("/api/v1/mindspace/layers", json={"name": f"DiscordNotes-{suffix}"}).json()
    layer_id = (layer_res.get("layer") or layer_res)["id"]

    note_path = f"discord/notes_{suffix}.md"
    authed_client.put(
        f"/api/v1/vault/notes/{note_path}",
        json={"rawMarkdown": f"# Discord Header {suffix}\n\nUSER_PROSE_INTACT_{suffix}\n"},
    )
    authed_client.put(
        f"/api/v1/vault/notes/lore/ironhold_{suffix}.md",
        json={"rawMarkdown": "---\ntitle: Ironhold\naliases:\n  - Ironhold\n---\n\nExisting.\n"},
    )

    mock_agy = _build_mock_agy(tmp_path)
    agy_bin = "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy)

    with _with_agy_bin(authed_client, agy_bin):
        now_ms = int(time.time() * 1000)
        ing1 = authed_client.post(
            "/api/v1/discord/ingest",
            json={
                "source": "firefox_extension",
                "mode": "note_taking",
                "queryDsl": "FROM * WHERE NOT is = 'bot'",
                "targetNotePath": note_path,
                "targetLayerId": layer_id,
                "messages": [
                    {
                        "messageId": f"m_nt_1_{suffix}",
                        "channelId": "c1",
                        "channelName": "general",
                        "authorId": "u1",
                        "authorUsername": "alice",
                        "authorIsBot": False,
                        "content": "Alice shared the dragon map link for Ironhold.",
                        "timestampMs": now_ms,
                    }
                ],
            },
            timeout=120.0,
        )
        assert ing1.status_code == 201, ing1.text
        summary = ing1.json()["job"]["summary"]
        assert note_path in summary.get("notesWritten", [])
        assert len(summary.get("noteNodeIds", [])) >= 1, f"Expected Mind Space node created: {summary}"

        # Verify marker preservation + Mind Space node exists on targetLayerId
        md_text = (Path(temp_vault.vault_dir) / note_path).read_text(encoding="utf-8")
        assert f"USER_PROSE_INTACT_{suffix}" in md_text
        assert "ADSTRATICA:DISCORD_NOTES:START" in md_text

        bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
        assert any(n.get("file") == note_path for n in bundle.get("nodes", []))

        # knowledge_saving with mock agy for deterministic alias dedupe verification
        with _with_agy_bin(authed_client, str(mock_agy)):
            ing2 = authed_client.post(
                "/api/v1/discord/ingest",
                json={
                    "source": "manual",
                    "mode": "knowledge_saving",
                    "targetLayerId": layer_id,
                    "messages": [
                        {
                            "messageId": f"m_ks_1_{suffix}",
                            "channelId": "c2",
                            "channelName": "lore",
                            "authorId": "u2",
                            "authorUsername": "bob",
                            "content": "Ironhold Citadel uses the Discord AST Spec.",
                            "timestampMs": now_ms + 1000,
                        }
                    ],
                },
            )
            assert ing2.status_code == 201, ing2.text
            linked = ing2.json()["job"]["summary"].get("entitiesLinked", [])
            ironhold = next(e for e in linked if "Ironhold" in e["name"])
            assert ironhold["created"] is False


@pytest.mark.tier1
def test_f19_t1_03_person_profile_editing_updates_entity_and_target_member_id(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F19-T1-03: Review queue approve/apply updates RelSystemMember (targetMemberId) & edge sourceMemberId."""
    suffix = uuid.uuid4().hex[:6]
    sys_ent = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "system", "name": f"AuroraSys-{suffix}", "affinityLevel": 1},
    ).json()
    member = authed_client.post(
        "/api/v1/relationships/members",
        json={
            "systemEntityId": sys_ent["id"],
            "name": "Lyra",
            "notes": "Initial member bio.",
            "metadata": {"discordUserId": "100000000000000099"},
        },
    ).json()
    authed_client.post("/api/v1/relationships/entities", json={"kind": "person", "name": "Bob"})

    mock_agy = _build_mock_agy(tmp_path, member_id=member["id"])
    with _with_agy_bin(authed_client, str(mock_agy)):
        ing = authed_client.post(
            "/api/v1/discord/ingest",
            json={
                "source": "firefox_extension",
                "mode": "person_profile_editing",
                "autoApplyProfileDiffs": False,
                "messages": [
                    {
                        "messageId": f"m_prof_{suffix}",
                        "channelId": "dm1",
                        "isDm": True,
                        "authorId": "100000000000000099",
                        "authorUsername": "lyra_discord",
                        "content": "My pronouns are she/they and I moved to Portland.",
                        "timestampMs": int(time.time() * 1000),
                    }
                ],
            },
        )
        assert ing.status_code == 201, ing.text
        proposals = ing.json()["proposals"]
        assert len(proposals) == 1
        prop = proposals[0]
        assert prop["targetMemberId"] == member["id"]

        approve = authed_client.post(f"/api/v1/discord/proposals/{prop['id']}/approve", json={})
        assert approve.status_code == 200, approve.text
        app_body = approve.json()
        assert app_body["entityId"] == sys_ent["id"]
        assert app_body["memberId"] == member["id"]
        assert app_body["proposal"]["status"] == "applied"

        updated_member = authed_client.get(f"/api/v1/relationships/members/{member['id']}").json()
        assert updated_member["pronouns"] == "she/they"
        assert "Initial member bio." in (updated_member.get("notes") or "")
        assert "Moved to Portland in Dec 2026." in (updated_member.get("notes") or "")

        edges = authed_client.get("/api/v1/relationships/edges").json()["edges"]
        assert any(e.get("sourceMemberId") == member["id"] for e in edges)


@pytest.mark.tier1
def test_f19_t1_04_offline_discord_data_package_zip_upload_and_custom_profile(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
    tmp_path: Path,
) -> None:
    """F19-T1-04: POST /discord/ingest/zip parses export ZIP, filters via DSL, and writes custom markers."""
    suffix = uuid.uuid4().hex[:6]
    zip_bytes = _make_discord_zip_bytes(
        {
            "account/user.json": json.dumps({"id": "9001", "username": "stellar"}),
            "servers/index.json": json.dumps({"g99": "Archive Guild"}),
            "messages/index.json": json.dumps({"555": "research-links"}),
            "messages/c555/channel.json": json.dumps(
                {"id": "555", "type": 0, "name": "research-links", "guild": {"id": "g99", "name": "Archive Guild"}}
            ),
            "messages/c555/messages.json": json.dumps(
                [
                    {
                        "ID": f"zip_{suffix}_1",
                        "Timestamp": "2026-03-08 14:00:00",
                        "Contents": "Important research paper https://arxiv.org/abs/2601.00001",
                    },
                    {
                        "ID": f"zip_{suffix}_2",
                        "Timestamp": "2026-03-08 14:05:00",
                        "Contents": "No link here",
                    },
                ]
            ),
        }
    )

    mock_agy = _build_mock_agy(tmp_path)
    target_note = f"discord/zip_{suffix}.md"
    with _with_agy_bin(authed_client, str(mock_agy)):
        res = authed_client.post(
            "/api/v1/discord/ingest/zip",
            json={
                "zipBase64": base64.b64encode(zip_bytes).decode("ascii"),
                "mode": "custom",
                "profileId": "school-lecture",
                "queryDsl": "FROM * WHERE has = 'link'",
                "targetNotePath": target_note,
            },
        )
        assert res.status_code == 201, res.text
        job = res.json()["job"]
        assert job["source"] == "data_package_zip"
        assert job["totalReceived"] == 2
        assert job["totalMatched"] == 1
        assert "ADSTRATICA:DISCORD_CUSTOM_NOTES:START" in (
            Path(temp_vault.vault_dir) / target_note
        ).read_text(encoding="utf-8")


@pytest.mark.tier1
@pytest.mark.host_only
def test_f19_t1_05_playwright_discord_workspace_query_builder_and_autocomplete(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F19-T1-05: DiscordWorkspace renders QueryFilterBuilder and shows live DSL autocomplete."""
    authed_client.post(
        "/api/v1/discord/catalog/sync",
        json={"items": [{"kind": "guild", "externalId": "g_ui", "name": "UiGuild"}]},
    )
    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.get_by_test_id("nav-item-discord").click()
    editor = clean_page.get_by_test_id("discord-query-editor")
    editor.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    editor.click()
    editor.fill("FROM ")
    clean_page.get_by_test_id("discord-query-autocomplete").wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


# =============================================================================
# Tier 2 — Discord DSL Injection Probes, ReDoS, Zip-Slip & Auth
# =============================================================================


@pytest.mark.tier2
def test_f19_t2_01_discord_dsl_sql_injection_probes(
    authed_client: AdstraticaApiClient,
) -> None:
    """F19-T2-01: Rejects SQL injection vectors (DROP TABLE, --, /* */, UNION SELECT, PRAGMA) with 400."""
    sqli_payloads = [
        "FROM * WHERE author = 'a'; DROP TABLE users;",
        "DROP TABLE discord_scan_rules",
        "WHERE author = 'a' -- bypass",
        "WHERE author = 'a' /* comment */",
        "WHERE author = 'a' UNION SELECT password_hash FROM users",
        "PRAGMA table_info(users)",
    ]
    for query in sqli_payloads:
        val_res = authed_client.post("/api/v1/discord/dsl/validate", json={"query": query})
        assert val_res.status_code == 400, f"Expected 400 on SQLi {query!r}, got {val_res.status_code}"
        assert val_res.json().get("code") == "INJECTION_BLOCKED"

        rule_res = authed_client.post(
            "/api/v1/discord/rules",
            json={"name": "SQLi Rule", "queryDsl": query, "mode": "note_taking"},
        )
        assert rule_res.status_code == 400


@pytest.mark.tier2
def test_f19_t2_02_discord_dsl_redos_catastrophic_regex_probe(
    authed_client: AdstraticaApiClient,
) -> None:
    """F19-T2-02: Catastrophic backtracking regexes like (a+)+$, (a|aa)+, ((a+))+, a+a+... return 400 UNSAFE_REGEX."""
    for bad_regex in (
        "(a+)+$",
        "(a|aa)+",
        "((a+))+",
        "(.*)*x",
        "([a-z]+)+",
        ".*.*.*.*.*!",
        "a+a+a+a+a+a+a+a+a+a+b",
    ):
        res = authed_client.post(
            "/api/v1/discord/dsl/validate",
            json={"query": f"WHERE content MATCHES '{bad_regex}'"},
        )
        assert res.status_code == 400, f"Expected 400 for {bad_regex}, got {res.status_code}"
        assert res.json().get("code") == "UNSAFE_REGEX"


@pytest.mark.tier2
def test_f19_t2_03_discord_dsl_excessive_nesting_unterminated_and_bad_dates(
    authed_client: AdstraticaApiClient,
) -> None:
    """F19-T2-03: Rejects >32 parens nesting, unclosed strings, LIMIT 0/999999, and invalid dates."""
    deep = "WHERE " + ("(" * 40) + "author = 'alice'" + (")" * 40)
    for bad_q in (
        deep,
        "WHERE content = 'unclosed",
        "FROM * LIMIT 0",
        "FROM * LIMIT 999999",
        "WHERE date >= '2026-02-31'",
        "WHERE password = '123'",
    ):
        res = authed_client.post("/api/v1/discord/dsl/validate", json={"query": bad_q})
        assert res.status_code == 400, f"Expected 400 for {bad_q!r}, got {res.status_code}"


@pytest.mark.tier2
def test_f19_t2_04_discord_zip_slip_traversal_and_corrupt_archive_rejection(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """F19-T2-04: ZIP entries with ../ traversal or non-ZIP payloads return 400 without disk writes."""
    slip_zip = _make_discord_zip_bytes({"../../evil.json": '{"pwned": true}'})
    r_slip = authed_client.post(
        "/api/v1/discord/ingest/zip",
        json={"zipBase64": base64.b64encode(slip_zip).decode("ascii"), "mode": "note_taking"},
    )
    assert r_slip.status_code in (400, 422)
    assert not (Path(temp_vault.root) / "evil.json").exists()

    r_corrupt = authed_client.post(
        "/api/v1/discord/ingest/zip",
        json={"zipBase64": base64.b64encode(b"NOT_A_ZIP_ARCHIVE").decode("ascii"), "mode": "note_taking"},
    )
    assert r_corrupt.status_code == 400


@pytest.mark.tier2
def test_f19_t2_05_message_id_idempotent_dedupe_and_unauth_401(
    api_client: AdstraticaApiClient,
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F19-T2-05: Duplicate message_id batches dedupe 100%; unauthenticated /discord/* returns 401."""
    for path in ("/api/v1/discord/config", "/api/v1/discord/rules", "/api/v1/discord/jobs", "/api/v1/discord/proposals"):
        assert api_client.get(path, include_auth=False).status_code == 401

    suffix = uuid.uuid4().hex[:6]
    mock_agy = _build_mock_agy(tmp_path)
    msg = {
        "messageId": f"dedupe_{suffix}",
        "channelId": "c1",
        "authorId": "u1",
        "authorUsername": "alice",
        "content": "Idempotent check",
        "timestampMs": int(time.time() * 1000),
    }
    with _with_agy_bin(authed_client, str(mock_agy)):
        r1 = authed_client.post(
            "/api/v1/discord/ingest",
            json={"source": "manual", "mode": "note_taking", "targetNotePath": f"discord/dd_{suffix}.md", "messages": [msg]},
        )
        assert r1.status_code == 201 and r1.json()["job"]["totalIngested"] == 1

        r2 = authed_client.post(
            "/api/v1/discord/ingest",
            json={"source": "manual", "mode": "note_taking", "targetNotePath": f"discord/dd_{suffix}.md", "messages": [msg]},
        )
        assert r2.status_code == 201
        assert r2.json()["job"]["totalIngested"] == 0
        assert r2.json()["job"]["totalDeduped"] == 1
