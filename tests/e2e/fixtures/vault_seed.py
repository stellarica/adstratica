"""Isolated vault, ~/TTRPG fixture, JSON-Canvas 1.0, and Simply Plural JSON builders."""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import tempfile
from typing import Any


AUDIO_EXTENSIONS: tuple[str, ...] = (".wav", ".mp3", ".ogg", ".opus", ".webm", ".pcm", ".m4a", ".flac")


def create_ttrpg_fixture(target_dir: Path) -> Path:
    """Create an isolated ~/TTRPG-compatible campaign context fixture (never touches ~/TTRPG)."""
    target_dir.mkdir(parents=True, exist_ok=True)
    ctx_dir = target_dir / "context"
    ctx_dir.mkdir(parents=True, exist_ok=True)
    sessions_dir = target_dir / "sessions"
    sessions_dir.mkdir(parents=True, exist_ok=True)

    campaign_ctx = (
        "# Campaign Context\n\n"
        "## System & Setting\n"
        "D&D 5e — Frontier of [[Elderglen]] and the Obsidian Reach.\n\n"
        "## My Character (`[Me]`)\n"
        "Kaelen Vance — Level 6 Chronurgy Wizard carrying the Brass Astrolabe.\n\n"
        "## Party Members (`[Party]`)\n"
        "- Lyra Thorne (Ranger)\n"
        "- Garrick Stonehelm (Paladin)\n\n"
        "## Active Quests & Important NPCs\n"
        "- Investigate the [[Obsidian Gate]] beneath [[Elderglen]].\n"
        "- Meet [[Elara Vance]] (Archivist of the Silver Spire).\n"
    )
    (target_dir / "campaign-context.md").write_text(campaign_ctx, encoding="utf-8")

    lore_md = (
        "---\n"
        "title: Elderglen & Silver Spire Lore\n"
        "aliases:\n"
        "  - Glen\n"
        "  - Lady Elara\n"
        "tags: [lore, campaign]\n"
        "---\n\n"
        "# Elderglen Lore\n\n"
        "[[Elderglen]] sits above ancient ley lines linked to [[NPC: Elara Vance]].\n"
        "The [[Obsidian Gate]] only opens under eclipse light.\n"
    )
    (ctx_dir / "lore.md").write_text(lore_md, encoding="utf-8")

    npcs_md = (
        "---\n"
        "title: Key NPCs\n"
        "aliases: [Archivist Elara, Captain Thorne]\n"
        "tags: [npc]\n"
        "---\n\n"
        "# Key NPCs\n\n"
        "- **Elara Vance**: Keeper of the [[Silver Spire]] archives.\n"
    )
    (ctx_dir / "npcs.md").write_text(npcs_md, encoding="utf-8")
    return target_dir


def build_json_canvas_1_0(
    *,
    extra_top_meta: dict[str, Any] | None = None,
    extra_node_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a valid JSON-Canvas 1.0 document covering all 4 node types, edges, and optional custom metadata."""
    text_node: dict[str, Any] = {
        "id": "node-text-1",
        "type": "text",
        "x": 0,
        "y": 0,
        "width": 320,
        "height": 180,
        "color": "5",
        "text": "# Research Root\n\nSee [[Elderglen]] and $E = mc^2$.",
    }
    if extra_node_meta:
        text_node.update(extra_node_meta)

    file_node: dict[str, Any] = {
        "id": "node-file-2",
        "type": "file",
        "x": 420,
        "y": 0,
        "width": 300,
        "height": 200,
        "color": "#38BDF8",
        "file": "context/lore.md",
        "subpath": "#Elderglen Lore",
    }
    link_node: dict[str, Any] = {
        "id": "node-link-3",
        "type": "link",
        "x": 420,
        "y": 260,
        "width": 280,
        "height": 120,
        "url": "https://jsoncanvas.org/spec/1.0/",
    }
    group_node: dict[str, Any] = {
        "id": "node-group-4",
        "type": "group",
        "x": -40,
        "y": -40,
        "width": 820,
        "height": 460,
        "color": "6",
        "label": "Campaign Overview",
        "backgroundStyle": "ratio",
    }

    canvas: dict[str, Any] = {
        "nodes": [group_node, text_node, file_node, link_node],
        "edges": [
            {
                "id": "edge-1-2",
                "fromNode": "node-text-1",
                "fromSide": "right",
                "fromEnd": "none",
                "toNode": "node-file-2",
                "toSide": "left",
                "toEnd": "arrow",
                "color": "4",
                "label": "references",
            }
        ],
    }
    if extra_top_meta:
        canvas.update(extra_top_meta)
    return canvas


def build_simply_plural_array_bundle() -> dict[str, Any]:
    """Build a Simply Plural JSON export bundle using modern array `members` and `frontHistory`."""
    return {
        "members": [
            {
                "id": "sp_m_luna",
                "name": "Luna",
                "displayName": "Luna (Host)",
                "pronouns": "she/they",
                "color": "#8B5CF6",
                "birthday": "1998-04-12",
                "desc": "Primary organizer and note-taker.",
                "customFields": {"sp_cf_role": "Host", "sp_cf_subsystem": "Core"},
                "buckets": ["sp_grp_core"],
            },
            {
                "id": "sp_m_sol",
                "name": "Sol",
                "displayName": "Sol",
                "pronouns": "he/him",
                "color": "#F59E0B",
                "birthday": "1999-08-21",
                "desc": "Protector and logistics lead.",
                "customFields": {"sp_cf_role": "Protector"},
                "buckets": ["sp_grp_core"],
            },
            {
                "id": "sp_m_atlas",
                "name": "Atlas",
                "displayName": "Atlas",
                "pronouns": "they/them",
                "color": "#10B981",
                "desc": "Archivist and researcher.",
                "customFields": {"sp_cf_role": "Gatekeeper"},
                "buckets": ["sp_grp_archive"],
            },
            {
                "id": "sp_m_nova",
                "name": "Nova",
                "displayName": "Nova",
                "pronouns": "it/its",
                "color": "#38BDF8",
                "desc": "Creative co-fronter.",
                "customFields": {},
                "buckets": ["sp_grp_archive"],
            },
        ],
        "customFields": [
            {"id": "sp_cf_role", "name": "System Role", "type": 0, "order": 1},
            {"id": "sp_cf_subsystem", "name": "Subsystem", "type": 0, "order": 2},
        ],
        "groups": [
            {
                "id": "sp_grp_core",
                "name": "Core Fronters",
                "desc": "Daily fronting subsystem",
                "color": "#8B5CF6",
                "members": ["sp_m_luna", "sp_m_sol"],
            },
            {
                "id": "sp_grp_archive",
                "name": "Archive Wing",
                "desc": "Research & memory keepers",
                "color": "#10B981",
                "members": ["sp_m_atlas", "sp_m_nova"],
            },
        ],
        "customFronts": [
            {
                "id": "sp_cf_blurry",
                "name": "Blurry",
                "color": "#94A3B8",
                "desc": "Co-conscious / blended state",
            }
        ],
        "frontHistory": [
            {
                "id": "sp_fh_1",
                "member": "sp_m_luna",
                "custom": False,
                "live": False,
                "startTime": 1764374400000,
                "endTime": 1764381600000,
                "customStatus": "Focused",
            },
            {
                "id": "sp_fh_2",
                "member": "sp_m_sol",
                "custom": False,
                "live": False,
                "startTime": 1764381600000,
                "endTime": 1764385200000,
                "customStatus": "Errands",
            },
        ],
        "notes": [
            {
                "id": "sp_note_1",
                "member": "sp_m_luna",
                "title": "Morning Check-in",
                "note": "Feeling grounded after tea.",
                "date": 1764375000000,
            }
        ],
        "polls": [
            {
                "id": "sp_poll_1",
                "name": "Study Music?",
                "desc": "Choose background audio",
                "options": ["Lo-fi", "Ambient"],
                "votes": [{"uid": "sp_m_luna", "vote": "Lo-fi"}],
            }
        ],
    }


def build_simply_plural_legacy_map_bundle() -> dict[str, Any]:
    """Build a Simply Plural JSON variant using ID-keyed `members` map, ISO strings, and `switches`."""
    return {
        "members": {
            "sp_legacy_1": {
                "uid": "sp_legacy_1",
                "name": "Iris",
                "pronouns": "she/her",
                "color": "#EC4899",
                "description": "Legacy map member 1",
                "groups": ["sp_legacy_grp"],
            },
            "sp_legacy_2": {
                "uid": "sp_legacy_2",
                "name": "Orion",
                "pronouns": "he/they",
                "color": "#6366F1",
                "description": "Legacy map member 2",
                "groups": ["sp_legacy_grp"],
            },
        },
        "customFields": [
            {"id": "cf_1", "fieldName": "Comfort Item", "fieldTypeCode": 0, "order": 0}
        ],
        "buckets": [
            {
                "id": "sp_legacy_grp",
                "name": "Legacy Subsystem",
                "description": "Mapped from buckets key",
                "color": "#EC4899",
                "members": ["sp_legacy_1", "sp_legacy_2"],
            }
        ],
        "customFronts": [
            {"id": "cf_dissoc", "name": "Co-con", "color": "#64748B", "desc": "Co-conscious"}
        ],
        "switches": [
            {
                "id": "sw_legacy_1",
                "memberIds": ["sp_legacy_1", "sp_legacy_2"],
                "startTime": "2026-11-28T10:00:00Z",
                "endTime": "2026-11-28T12:30:00Z",
                "customStatus": "Co-fronting",
            }
        ],
    }


def scan_audio_files(root_dir: Path) -> list[Path]:
    """Recursively scan root_dir for any persisted raw audio files."""
    if not root_dir.exists():
        return []
    found: list[Path] = []
    for path in root_dir.rglob("*"):
        if path.is_file() and path.suffix.lower() in AUDIO_EXTENSIONS:
            found.append(path)
    return sorted(found)


@dataclass
class SeededVault:
    """Isolated temporary workspace containing vault/, ttrpg/, and sqlite DB path."""

    root: Path
    vault_dir: Path
    ttrpg_dir: Path
    db_path: Path
    copilot_token_path: Path
    _tmpdir: tempfile.TemporaryDirectory[str] | None = None

    @classmethod
    def create(
        cls,
        *,
        vault_dir: Path | None = None,
        ttrpg_dir: Path | None = None,
        db_path: Path | None = None,
        copilot_token_path: Path | None = None,
        seed_ttrpg: bool = True,
        seed_vault_starter: bool = True,
    ) -> "SeededVault":
        tmpdir = tempfile.TemporaryDirectory(prefix="adstratica_e2e_vault_")
        root = Path(tmpdir.name)
        v_dir = vault_dir or (root / "vault")
        t_dir = ttrpg_dir or (root / "ttrpg_fixture")
        d_path = db_path or (root / "adstratica.sqlite")
        tok_path = copilot_token_path or (root / "copilot_token")

        v_dir.mkdir(parents=True, exist_ok=True)
        d_path.parent.mkdir(parents=True, exist_ok=True)

        if seed_ttrpg:
            create_ttrpg_fixture(t_dir)
        else:
            t_dir.mkdir(parents=True, exist_ok=True)

        if seed_vault_starter:
            boards_dir = v_dir / "boards"
            boards_dir.mkdir(parents=True, exist_ok=True)
            canvas_data = build_json_canvas_1_0(
                extra_top_meta={"customObsidianMeta": {"pin": True}}
            )
            (boards_dir / "starter.canvas").write_text(
                json.dumps(canvas_data, indent=2), encoding="utf-8"
            )
            (v_dir / "Welcome.md").write_text(
                "---\ntitle: Welcome\ntags: [starter]\n---\n\n# Adstratica E2E Vault\n\nLinked to [[Elderglen]].\n",
                encoding="utf-8",
            )

        return cls(
            root=root,
            vault_dir=v_dir,
            ttrpg_dir=t_dir,
            db_path=d_path,
            copilot_token_path=tok_path,
            _tmpdir=tmpdir,
        )

    def cleanup(self) -> None:
        if self._tmpdir is not None:
            self._tmpdir.cleanup()
            self._tmpdir = None

    def __enter__(self) -> "SeededVault":
        return self

    def __exit__(self, *_: Any) -> None:
        self.cleanup()
