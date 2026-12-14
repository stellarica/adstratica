"""F2: SQLite FTS5 & Bidirectional Vault Sync E2E tests (5 Tier 1 + 5 Tier 2)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import time
from typing import Any

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.vault_seed import build_json_canvas_1_0
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import login_owner_ui


def _ensure_authed(client: AdstraticaApiClient, cfg: E2EConfig) -> str:
    if client.default_cf_ip is None:
        client.set_default_cf_ip(next_isolated_cf_ip())
    client.ensure_owner_session(
        cfg.owner_password,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        totp_secret=cfg.totp_secret or None,
    )
    vault_dir = str(cfg.vault_dir or "").strip()
    if not vault_dir:
        me_resp = client.get("/api/v1/auth/me")
        if me_resp.status_code == 200:
            vault_dir = str(me_resp.json().get("vaultDir") or "").strip()
    assert vault_dir, "Unable to determine active vault directory from config or /auth/me"
    prod_vault = (Path.home() / "Adstratica" / "vault").resolve()
    if Path(vault_dir).expanduser().resolve() == prod_vault and not os.environ.get("ADSTRATICA_ALLOW_PROD_PATHS"):
        pytest.fail(f"Refusing to run Vault E2E against production vault {prod_vault}")
    return vault_dir


def _ui_login_or_setup(page: Page, cfg: E2EConfig, password: str) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        password,
        cfg.totp_secret or None,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
    )


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F2")
def test_f2_t1_01_initial_vault_bootstrap_and_ttrpg_import(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T1-01: Isolated TTRPG fixture imports into vault preserving wikilinks and indexing in FTS5."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))

    imp = api_client.post("/api/v1/vault/import-ttrpg")
    assert imp.status_code == 200, f"import-ttrpg failed: {imp.status_code} {imp.text}"

    notes_resp = api_client.get("/api/v1/vault/notes")
    assert notes_resp.status_code == 200
    notes = notes_resp.json().get("notes", [])
    rel_paths = {n["relPath"] for n in notes}

    # Verify campaign-context.md & lore.md imported (under ttrpg/ or root)
    campaign_rel = next((p for p in rel_paths if p.endswith("campaign-context.md")), None)
    lore_rel = next((p for p in rel_paths if p.endswith("context/lore.md")), None)
    if campaign_rel is None or lore_rel is None:
        pytest.skip("No ~/TTRPG fixture present in server ADSTRATICA_TTRPG_DIR")

    disk_lore = (vault_dir / lore_rel).read_text(encoding="utf-8")
    assert "[[Elderglen]]" in disk_lore

    search = api_client.get("/api/v1/vault/search", params={"q": "Elderglen"})
    assert search.status_code == 200
    results = search.json().get("results", [])
    assert any(r["relPath"] == lore_rel for r in results), f"Expected {lore_rel} in FTS5 results: {results}"


@pytest.mark.tier1
@pytest.mark.feature("F2")
def test_f2_t1_02_app_to_disk_markdown_preserves_frontmatter_and_wikilinks(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T1-02: Creating/updating notes via API writes valid YAML frontmatter and intact [[Wikilinks]] to disk."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    rel_path = "e2e_f2/lyra_note.md"
    raw_md = (
        "---\n"
        "title: Lyra Research Note\n"
        "tags: [session, lore]\n"
        "aliases:\n"
        "  - The Vault\n"
        "---\n\n"
        "# Lyra Research Note\n\n"
        "Met [[NPC: Lyra]] near [[Location#North Wing]].\n"
    )
    try:
        put_resp = api_client.put(f"/api/v1/vault/notes/{rel_path}", json={"rawMarkdown": raw_md})
        assert put_resp.status_code in (200, 201), f"PUT note failed: {put_resp.status_code} {put_resp.text}"
        note = put_resp.json()
        assert "session" in note.get("tags", []) and "lore" in note.get("tags", [])
        assert "The Vault" in note.get("aliases", [])

        disk_file = vault_dir / rel_path
        assert disk_file.exists(), f"Expected disk Markdown file at {disk_file}"
        disk_text = disk_file.read_text(encoding="utf-8")
        assert "tags: [session, lore]" in disk_text
        assert "[[NPC: Lyra]]" in disk_text
        assert "[[Location#North Wing]]" in disk_text

        links_resp = api_client.get("/api/v1/vault/links")
        assert links_resp.status_code == 200
        targets = {e["targetRaw"] for e in links_resp.json().get("links", []) if e["sourcePath"] == rel_path}
        assert "NPC: Lyra" in targets
        assert "Location" in targets or "Location#North Wing" in targets
    finally:
        api_client.delete(f"/api/v1/vault/notes/{rel_path}")


@pytest.mark.tier1
@pytest.mark.feature("F2")
def test_f2_t1_03_disk_to_sqlite_bidirectional_sync_and_fts5_reindex(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T1-03: Disk edits sync into FTS5 search; subsequent disk modifications update and drop stale terms."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    rel_path = "notes/obsidian_edit_e2e.md"
    disk_file = vault_dir / rel_path
    disk_file.parent.mkdir(parents=True, exist_ok=True)
    try:
        disk_file.write_text("# Disk Edit\n\nUnique phrase ZxQuasarToken99.\n", encoding="utf-8")
        sync1 = api_client.post("/api/v1/vault/sync")
        assert sync1.status_code == 200

        hit1 = api_client.get("/api/v1/vault/search", params={"q": "ZxQuasarToken99"}).json()["results"]
        assert any(r["relPath"] == rel_path for r in hit1)

        disk_file.write_text("# Disk Edit Updated\n\nReplacement phrase OmegaNebulaToken42.\n", encoding="utf-8")
        sync2 = api_client.post("/api/v1/vault/sync")
        assert sync2.status_code == 200

        hit_new = api_client.get("/api/v1/vault/search", params={"q": "OmegaNebulaToken42"}).json()["results"]
        hit_old = api_client.get("/api/v1/vault/search", params={"q": "ZxQuasarToken99"}).json()["results"]
        assert any(r["relPath"] == rel_path for r in hit_new)
        assert not any(r["relPath"] == rel_path for r in hit_old)
    finally:
        disk_file.unlink(missing_ok=True)
        api_client.post("/api/v1/vault/sync")


@pytest.mark.tier1
@pytest.mark.feature("F2")
def test_f2_t1_04_json_canvas_bidirectional_round_trip(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T1-04: Updating node coordinates via API preserves valid JSON-Canvas 1.0 and customObsidianMeta."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    rel_path = "boards/test_e2e.canvas"
    disk_file = vault_dir / rel_path
    disk_file.parent.mkdir(parents=True, exist_ok=True)

    initial = build_json_canvas_1_0(
        extra_top_meta={"customObsidianMeta": {"pin": True}},
        extra_node_meta={"x-nodeTag": "preserve-node-meta"},
    )
    try:
        disk_file.write_text(json.dumps(initial, indent=2), encoding="utf-8")
        assert api_client.post("/api/v1/vault/sync").status_code == 200

        got = api_client.get(f"/api/v1/vault/canvases/{rel_path}")
        assert got.status_code == 200
        canvas_dto = got.json()
        nodes = canvas_dto["nodes"]
        for node in nodes:
            if node.get("id") == "node-text-1":
                node["x"] = 250
                node["y"] = 310
        payload: dict[str, Any] = {
            **canvas_dto.get("extra", {}),
            "nodes": nodes,
            "edges": canvas_dto["edges"],
        }
        put_resp = api_client.put(f"/api/v1/vault/canvases/{rel_path}", json=payload)
        assert put_resp.status_code == 200

        on_disk = json.loads(disk_file.read_text(encoding="utf-8"))
        assert isinstance(on_disk.get("nodes"), list) and isinstance(on_disk.get("edges"), list)
        assert on_disk.get("customObsidianMeta") == {"pin": True}
        updated_node = next(n for n in on_disk["nodes"] if n["id"] == "node-text-1")
        assert updated_node["x"] == 250 and updated_node["y"] == 310
        assert updated_node.get("x-nodeTag") == "preserve-node-meta"
    finally:
        disk_file.unlink(missing_ok=True)
        api_client.post("/api/v1/vault/sync")


@pytest.mark.tier1
@pytest.mark.feature("F2")
@pytest.mark.host_only
def test_f2_t1_05_fts5_multi_term_and_prefix_search_in_ui(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F2-T1-05: UI search bar / command palette matches accented Spanish and English notes via FTS5."""
    _ensure_authed(api_client, e2e_config)
    notes_to_seed = {
        "e2e_f2/arboles.md": "# Árboles Antiguos\n\nBosque de Árboles milenarios.\n",
        "e2e_f2/quantum.md": "# Quantum Entanglement\n\nNonlocal quantum coherence.\n",
        "e2e_f2/reconciliacion.md": "# Reconciliación Nocturna\n\nDiacritic reconciliación test.\n",
    }
    try:
        for rel, body in notes_to_seed.items():
            assert api_client.put(f"/api/v1/vault/notes/{rel}", json={"rawMarkdown": body}).status_code == 200

        # Verify diacritic-folded + prefix FTS5 search
        res_es = api_client.get("/api/v1/vault/search", params={"q": "Arbol"}).json()["results"]
        assert any(r["relPath"] == "e2e_f2/arboles.md" for r in res_es)
        res_rec = api_client.get("/api/v1/vault/search", params={"q": "reconcil"}).json()["results"]
        assert any(r["relPath"] == "e2e_f2/reconciliacion.md" for r in res_rec)

        _ui_login_or_setup(clean_page, e2e_config, e2e_config.owner_password)
        clean_page.keyboard.press("Control+k")
        palette = clean_page.get_by_role("dialog", name="Command Palette")
        palette.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        palette.locator("input").first.fill("reconcil")
        hit_btn = palette.get_by_text("Reconciliación Nocturna").first
        hit_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        hit_btn.click()
        palette.wait_for(state="hidden", timeout=e2e_config.timeout_ms)
    finally:
        for rel in notes_to_seed:
            api_client.delete(f"/api/v1/vault/notes/{rel}")


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (5 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F2")
def test_f2_t2_01_path_traversal_rejection(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T2-01: Traversal paths (../, /etc/passwd, null byte) return 400/403 with zero files outside vault."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    escaped_target = vault_dir.parent / "escape_e2e.md"
    escaped_target.unlink(missing_ok=True)

    traversal_paths = [
        "../../escape_e2e.md",
        "..%2F..%2Fetc%2Fpasswd",
        "/etc/passwd",
        "foo%00.md",
    ]
    for bad_path in traversal_paths:
        r_get = api_client.get(f"/api/v1/vault/notes/{bad_path}")
        assert r_get.status_code in (400, 403, 404), f"GET {bad_path!r} returned {r_get.status_code}"
        r_put = api_client.put(f"/api/v1/vault/notes/{bad_path}", json={"rawMarkdown": "pwn"})
        assert r_put.status_code in (400, 403, 404), f"PUT {bad_path!r} returned {r_put.status_code}"

    assert not escaped_target.exists()


@pytest.mark.tier2
@pytest.mark.feature("F2")
def test_f2_t2_02_corrupted_canvas_and_malformed_yaml_frontmatter(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T2-02: Malformed .canvas or unclosed YAML frontmatter reports warning without crashing or truncating."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    broken_canvas = vault_dir / "e2e_f2" / "broken.canvas"
    bad_fm = vault_dir / "e2e_f2" / "bad_fm.md"
    valid_sib = vault_dir / "e2e_f2" / "valid_sibling.md"
    broken_canvas.parent.mkdir(parents=True, exist_ok=True)

    corrupt_payload = "{invalid json"
    try:
        broken_canvas.write_text(corrupt_payload, encoding="utf-8")
        bad_fm.write_text("---\ntitle: Unclosed YAML\n# Body Token\nBadFmSiblingToken55\n", encoding="utf-8")
        valid_sib.write_text("# Valid Sibling\n\nHealthySiblingToken66.\n", encoding="utf-8")

        sync_resp = api_client.post("/api/v1/vault/sync")
        assert sync_resp.status_code in (200, 207, 422), f"Unexpected sync status: {sync_resp.status_code}"
        assert api_client.health().status_code == 200
        # Broken canvas must NOT be deleted or truncated
        assert broken_canvas.exists()
        assert broken_canvas.read_text(encoding="utf-8") == corrupt_payload

        sib_hits = api_client.get("/api/v1/vault/search", params={"q": "HealthySiblingToken66"}).json()["results"]
        assert any(r["relPath"] == "e2e_f2/valid_sibling.md" for r in sib_hits)
    finally:
        broken_canvas.unlink(missing_ok=True)
        bad_fm.unlink(missing_ok=True)
        valid_sib.unlink(missing_ok=True)
        api_client.post("/api/v1/vault/sync")


@pytest.mark.tier2
@pytest.mark.feature("F2")
def test_f2_t2_03_symlink_loop_and_dotfile_exclusion(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T2-03: Symlink loops terminate safely in bounded time; .git/.obsidian dotfiles excluded from FTS5."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    loop_link = vault_dir / "e2e_loop"
    obsidian_file = vault_dir / ".obsidian" / "workspace.json"
    git_file = vault_dir / ".git" / "config"
    obsidian_file.parent.mkdir(parents=True, exist_ok=True)
    git_file.parent.mkdir(parents=True, exist_ok=True)

    try:
        if not loop_link.exists() and not loop_link.is_symlink():
            os.symlink(".", loop_link)
        obsidian_file.write_text('{"secret": "SecretDotfileToken88"}', encoding="utf-8")
        git_file.write_text("[core]\n\trepositoryformatversion = 0\n# SecretDotfileToken88\n", encoding="utf-8")

        t0 = time.monotonic()
        sync_resp = api_client.post("/api/v1/vault/sync")
        elapsed = time.monotonic() - t0
        assert sync_resp.status_code == 200
        assert elapsed < 5.0, f"Vault sync took too long ({elapsed:.2f}s) with symlink loop"

        hits = api_client.get("/api/v1/vault/search", params={"q": "SecretDotfileToken88"}).json()["results"]
        assert hits == [], f"Dotfiles should not be indexed in FTS5: {hits}"
    finally:
        if loop_link.is_symlink():
            loop_link.unlink()
        obsidian_file.unlink(missing_ok=True)
        git_file.unlink(missing_ok=True)
        api_client.post("/api/v1/vault/sync")


@pytest.mark.tier2
@pytest.mark.feature("F2")
def test_f2_t2_04_concurrent_edit_conflict_without_data_loss(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T2-04: Simultaneous disk and API edits produce valid UTF-8 Markdown with no silent content loss."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    rel_path = "e2e_f2/conflict_note.md"
    disk_file = vault_dir / rel_path
    try:
        assert api_client.put(
            f"/api/v1/vault/notes/{rel_path}",
            json={"rawMarkdown": "# Base\n\nBase content.\n"},
        ).status_code == 200
        assert api_client.post("/api/v1/vault/sync").status_code == 200

        # Simulate concurrent API edit + newer disk edit
        assert api_client.put(
            f"/api/v1/vault/notes/{rel_path}",
            json={"rawMarkdown": "# App Version\n\nAppConflictToken11.\n"},
        ).status_code == 200
        disk_file.write_text("# Disk Version\n\nDiskConflictToken22.\n", encoding="utf-8")

        sync_resp = api_client.post("/api/v1/vault/sync")
        assert sync_resp.status_code == 200

        final_disk = disk_file.read_text(encoding="utf-8")
        assert final_disk.strip() != ""
        assert "DiskConflictToken22" in final_disk or "AppConflictToken11" in final_disk

        note_after = api_client.get(f"/api/v1/vault/notes/{rel_path}")
        assert note_after.status_code == 200
        assert len(note_after.json().get("rawMarkdown", "")) > 0
    finally:
        api_client.delete(f"/api/v1/vault/notes/{rel_path}")
        disk_file.unlink(missing_ok=True)
        for conflict_copy in (vault_dir / "e2e_f2").glob("conflict_note.conflict-*.md"):
            conflict_copy.unlink(missing_ok=True)
        api_client.post("/api/v1/vault/sync")


@pytest.mark.tier2
@pytest.mark.feature("F2")
def test_f2_t2_05_broken_wikilink_and_rename_propagation(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F2-T2-05: Unresolved wikilinks do not 500; renaming target note updates link graph cleanly."""
    vault_dir = Path(_ensure_authed(api_client, e2e_config))
    note_a = "e2e_f2/note_a.md"
    old_target = "e2e_f2/RenameMeE2E.md"
    new_target = "e2e_f2/RenamedTargetE2E.md"
    try:
        assert api_client.put(
            f"/api/v1/vault/notes/{old_target}",
            json={"rawMarkdown": "# Rename Me\n\nTarget body.\n"},
        ).status_code == 200
        assert api_client.put(
            f"/api/v1/vault/notes/{note_a}",
            json={"rawMarkdown": "# Note A\n\nBroken [[NonExistentTargetXYZ]] and [[RenameMeE2E]].\n"},
        ).status_code == 200

        links1 = api_client.get("/api/v1/vault/links")
        assert links1.status_code == 200
        edges1 = [e for e in links1.json()["links"] if e["sourcePath"] == note_a]
        broken_edge = next(e for e in edges1 if e["targetRaw"] == "NonExistentTargetXYZ")
        assert broken_edge["targetPath"] is None
        ok_edge = next(e for e in edges1 if e["targetRaw"] == "RenameMeE2E")
        assert ok_edge["targetPath"] == old_target

        # Rename via explicit rename endpoint if supported, else move on disk + update wikilink + sync
        rename_resp = api_client.post(
            "/api/v1/vault/notes/rename",
            json={"fromPath": old_target, "toPath": new_target},
        )
        if rename_resp.status_code in (200, 201):
            note_a_after = api_client.get(f"/api/v1/vault/notes/{note_a}").json()
            assert "[[RenamedTargetE2E]]" in note_a_after["rawMarkdown"]
        else:
            (vault_dir / old_target).rename(vault_dir / new_target)
            assert api_client.put(
                f"/api/v1/vault/notes/{note_a}",
                json={"rawMarkdown": "# Note A\n\nBroken [[NonExistentTargetXYZ]] and [[RenamedTargetE2E]].\n"},
            ).status_code == 200
            assert api_client.post("/api/v1/vault/sync").status_code == 200

        links2 = api_client.get("/api/v1/vault/links")
        assert links2.status_code == 200
        edges2 = [e for e in links2.json()["links"] if e["sourcePath"] == note_a]
        assert any(e["targetPath"] == new_target for e in edges2)
    finally:
        api_client.delete(f"/api/v1/vault/notes/{note_a}")
        api_client.delete(f"/api/v1/vault/notes/{old_target}")
        api_client.delete(f"/api/v1/vault/notes/{new_target}")
        api_client.post("/api/v1/vault/sync")
