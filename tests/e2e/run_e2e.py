#!/usr/bin/env python3
"""Opaque-box E2E test runner CLI for Adstratica."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any

import httpx

E2E_DIR = Path(__file__).resolve().parent
if str(E2E_DIR) not in sys.path:
    sys.path.insert(0, str(E2E_DIR))

from config import E2EConfig  # noqa: E402
from fixtures.audio_gen import (  # noqa: E402
    DEFAULT_VAD_THRESHOLD,
    generate_silence_pcm,
    generate_silence_wav,
    generate_speech_envelope_wav,
    generate_tone_pcm,
    generate_tone_wav,
    rms_s16le,
    validate_wav_bytes,
)
from fixtures.mock_copilot import MockCopilotDaemon, MockWhisperServer  # noqa: E402
from fixtures.mock_mihogar import (  # noqa: E402
    MAX_BODY_BYTES,
    MockMihogarServer,
    build_privacy_filtered_response,
    create_default_mihogar_seed,
)
from fixtures.vault_seed import (  # noqa: E402
    SeededVault,
    build_json_canvas_1_0,
    build_simply_plural_array_bundle,
    build_simply_plural_legacy_map_bundle,
    scan_audio_files,
)
from helpers.api_client import AdstraticaApiClient  # noqa: E402
from helpers.pdf_helper import (  # noqa: E402
    assert_pdf_contains,
    assert_pdf_non_blank,
    verify_pdf_bytes,
)
from helpers.playwright_helper import probe_webgl_headless  # noqa: E402
from registry import (  # noqa: E402
    ALL_FEATURES,
    filter_catalog,
    format_catalog_table,
    sync_check_collected_ids,
    verify_catalog_invariants,
)


def _parse_features(raw_features: list[str] | None) -> list[str]:
    if not raw_features:
        return []
    out: list[str] = []
    for item in raw_features:
        for part in item.split(","):
            norm = part.strip().upper()
            if not norm:
                continue
            if norm not in ALL_FEATURES:
                raise SystemExit(f"Invalid feature {norm!r}; expected one of {', '.join(ALL_FEATURES)}")
            if norm not in out:
                out.append(norm)
    return out


def _build_marker_expr(tier: str, features: list[str]) -> str:
    clauses: list[str] = []
    if tier != "all":
        clauses.append(f"tier{tier}")
    if features:
        clauses.append("(" + " or ".join(features) + ")")
    return " and ".join(clauses)


def _write_report_json(path_str: str | None, payload: dict[str, Any]) -> None:
    if not path_str:
        return
    out = Path(path_str)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def _cmd_list(tier: str, features: list[str], report_json: str | None) -> int:
    tier_int = None if tier == "all" else int(tier)
    entries = filter_catalog(tier=tier_int, features=features)
    sys.stdout.write(format_catalog_table(entries))
    _write_report_json(
        report_json,
        {
            "mode": "list",
            "tier": tier,
            "features": features,
            "count": len(entries),
            "test_ids": [e.test_id for e in entries],
        },
    )
    return 0


def _validate_static_fixtures() -> dict[str, Any]:
    """Validate registry invariants, MiHogar seed DTOs, JSON-Canvas, Simply Plural, and WAV fixtures."""
    invariants = verify_catalog_invariants()

    seed = create_default_mihogar_seed()
    assert "depto_principal" in seed["homes"] and "segundo_hogar" in seed["homes"]
    assert len(seed["homes"]["depto_principal"]["sectors3D"]) == 11
    assert len(seed["homes"]["depto_principal"]["locations3D"]) == 40
    filtered = build_privacy_filtered_response(seed["homes"]["depto_principal"], "user_stellarica")
    assert all(obj["visibilityMode"] != "HIDDEN" for obj in filtered["inventoryObjects"])

    canvas = build_json_canvas_1_0(extra_top_meta={"x-externalMeta": {"foo": 1}})
    assert isinstance(canvas.get("nodes"), list) and isinstance(canvas.get("edges"), list)
    assert len(canvas["nodes"]) == 4 and len(canvas["edges"]) == 1

    sp_arr = build_simply_plural_array_bundle()
    sp_map = build_simply_plural_legacy_map_bundle()
    assert isinstance(sp_arr["members"], list) and isinstance(sp_map["members"], dict)

    sil = validate_wav_bytes(generate_silence_wav(0.5))
    tone = validate_wav_bytes(generate_tone_wav(0.5))
    speech = validate_wav_bytes(generate_speech_envelope_wav(0.5))
    assert sil["rms"] == 0.0 and not sil["above_vad"]
    assert tone["above_vad"] and speech["above_vad"]

    return {
        "catalog_invariants": invariants,
        "mihogar_seed_sectors": len(seed["homes"]["depto_principal"]["sectors3D"]),
        "mihogar_seed_locations": len(seed["homes"]["depto_principal"]["locations3D"]),
        "audio_rms": {"silence": sil["rms"], "tone": round(tone["rms"], 2), "speech": round(speech["rms"], 2)},
    }


def _cmd_dry_run(tier: str, features: list[str], report_json: str | None) -> int:
    fixture_summary = _validate_static_fixtures()
    specs_dir = E2E_DIR / "specs"
    spec_files = sorted(specs_dir.glob("test_*.py")) if specs_dir.exists() else []

    collected_ids: list[str] = []
    collection_status = "no_specs_yet"
    sync_summary: dict[str, Any] = {}

    if spec_files:
        cmd = [
            sys.executable,
            "-m",
            "pytest",
            "-c",
            str(E2E_DIR / "pytest.ini"),
            str(specs_dir),
            "--collect-only",
            "-q",
        ]
        marker_expr = _build_marker_expr(tier, features)
        if marker_expr:
            cmd.extend(["-m", marker_expr])
        proc = subprocess.run(cmd, cwd=str(E2E_DIR), capture_output=True, text=True)
        for line in proc.stdout.splitlines():
            stripped = line.strip()
            if stripped and "::" in stripped and not stripped.startswith("<"):
                collected_ids.append(stripped)
        if proc.returncode not in (0, 5):
            sys.stdout.write(proc.stdout)
            sys.stderr.write(proc.stderr)
            return proc.returncode
        collection_status = "ok"
        sync_summary = sync_check_collected_ids(collected_ids)
    else:
        print(f"[dry-run] No spec files in {specs_dir} yet; static catalog & fixture validation passed.")

    summary = {
        "mode": "dry-run",
        "collection_status": collection_status,
        "spec_files_count": len(spec_files),
        "collected_count": len(collected_ids),
        "sync_summary": sync_summary,
        "fixtures": fixture_summary,
    }
    print(json.dumps(summary, indent=2))
    _write_report_json(report_json, summary)
    return 0


def _run_mihogar_self_test() -> dict[str, Any]:
    with MockMihogarServer(initial_state=create_default_mihogar_seed()) as srv:
        with httpx.Client(base_url=srv.base_url, timeout=5.0) as hc:
            # 1. Health + Security headers + OPTIONS 204
            h = hc.get("/api/v1/health")
            assert h.status_code == 200 and h.json()["status"] == "OK"
            assert h.headers.get("X-Content-Type-Options") == "nosniff"
            assert h.headers.get("X-Frame-Options") == "DENY"
            assert h.headers.get("Referrer-Policy") == "no-referrer"
            assert h.headers.get("Cache-Control") == "no-store"
            opt = hc.options("/api/v1/health")
            assert opt.status_code == 204

            # 2. MUST_SET_PIN + /set-pin
            r_new = hc.post("/api/v1/auth/login", json={"username": "new_user"})
            assert r_new.status_code == 200 and r_new.json()["status"] == "MUST_SET_PIN"
            r_bad_pin = hc.post("/api/v1/auth/set-pin", json={"username": "new_user", "newPin": "abcd"})
            assert r_bad_pin.status_code == 400
            r_set = hc.post("/api/v1/auth/set-pin", json={"username": "new_user", "newPin": "9876"})
            assert r_set.status_code == 200 and r_set.json()["apiToken"].startswith("tok_")

            # 3. Login + /me + /logout revocation
            r_login = hc.post("/api/v1/auth/login", json={"username": "admin", "pin": "1234"})
            assert r_login.status_code == 200
            admin_tok = r_login.json()["apiToken"]
            assert len(admin_tok) == 68
            r_me = hc.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {admin_tok}"})
            assert r_me.status_code == 200 and r_me.json()["username"] == "admin"

            r_temp_login = hc.post("/api/v1/auth/login", json={"username": "toty", "pin": "3456"})
            toty_tok = r_temp_login.json()["apiToken"]
            assert hc.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {toty_tok}"}).status_code == 200
            assert hc.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {toty_tok}"}).status_code == 401

            # 4. CF-Connecting-IP 5/user lockout isolation
            for _ in range(5):
                hc.post(
                    "/api/v1/auth/login",
                    json={"username": "toty", "pin": "0000"},
                    headers={"CF-Connecting-IP": "203.0.113.50"},
                )
            r_locked = hc.post(
                "/api/v1/auth/login",
                json={"username": "toty", "pin": "3456"},
                headers={"CF-Connecting-IP": "203.0.113.50"},
            )
            assert r_locked.status_code == 429 and r_locked.json()["status"] == "RATE_LIMITED"
            r_other_user_other_ip = hc.post(
                "/api/v1/auth/login",
                json={"username": "stellarica", "pin": "2345"},
                headers={"CF-Connecting-IP": "203.0.113.51"},
            )
            assert r_other_user_other_ip.status_code == 200
            stellarica_tok = r_other_user_other_ip.json()["apiToken"]

            # 5. READ_ONLY 403 & Privacy filtering (HIDDEN/CAMOUFLAGED + receipt total)
            ro_tok = hc.post(
                "/api/v1/auth/login",
                json={"username": "readonly_user", "pin": "4567"},
            ).json()["apiToken"]
            assert hc.get(
                "/api/v1/homes/depto_principal/model3d",
                headers={"Authorization": f"Bearer {ro_tok}"},
            ).status_code == 200
            assert hc.post(
                "/api/v1/homes/depto_principal/sync",
                json={"clientTimestampMillis": 1},
                headers={"Authorization": f"Bearer {ro_tok}"},
            ).status_code == 403

            st_model = hc.get(
                "/api/v1/homes/depto_principal/model3d",
                headers={"Authorization": f"Bearer {stellarica_tok}"},
            ).json()
            inv_ids = {o["inventoryId"]: o for o in st_model["inventoryObjects"]}
            assert 102 not in inv_ids  # HIDDEN omitted
            assert inv_ids[103]["productName"] == "Caja Genérica"
            assert inv_ids[103]["unitPriceClp"] == 1500
            # Receipt 701: Pan (2*2500=5000) + Hidden omitted + Camouflaged (2000) - 500 globalDiscount = 6500
            assert st_model["pastReceipts"][0]["realTotalClp"] == 6500

            # 6. LWW >= tie-breaker, non-owner HIDDEN delete block & CAMOUFLAGED metadata preservation
            base_ts = inv_ids[103]["updatedAtMillis"]
            sync_attempt = hc.post(
                "/api/v1/homes/depto_principal/sync",
                headers={"Authorization": f"Bearer {stellarica_tok}"},
                json={
                    "clientTimestampMillis": base_ts + 100,
                    "inventoryObjects": [
                        {
                            "inventoryId": 102,
                            "homeId": "depto_principal",
                            "productId": 1002,
                            "productName": "x",
                            "locationId": 6,
                            "ownerUserId": "user_admin",
                            "currentQuantity": 0,
                            "isDeleted": True,
                            "updatedAtMillis": base_ts + 100,
                        },
                        {
                            "inventoryId": 103,
                            "homeId": "depto_principal",
                            "productId": 1003,
                            "productName": "Hacked",
                            "locationId": 4,
                            "ownerUserId": "user_admin",
                            "currentQuantity": 9.0,
                            "unitPriceClp": 1,
                            "visibilityMode": "PUBLIC",
                            "isDeleted": False,
                            "updatedAtMillis": base_ts,
                        },
                    ],
                },
            )
            assert sync_attempt.status_code == 200
            admin_model = hc.get(
                "/api/v1/homes/depto_principal/model3d",
                headers={"Authorization": f"Bearer {admin_tok}"},
            ).json()
            admin_inv = {o["inventoryId"]: o for o in admin_model["inventoryObjects"]}
            assert 102 in admin_inv  # Non-owner could not delete HIDDEN
            assert admin_inv[103]["currentQuantity"] == 9.0  # >= tie-breaker updated qty
            assert admin_inv[103]["productName"] == "Chocolate Importado Premium"  # metadata preserved!
            assert admin_inv[103]["visibilityMode"] == "CAMOUFLAGED"

            # 7. 5 MB 413 payload limit
            oversized = b"{" + b" " * (MAX_BODY_BYTES + 128) + b"}"
            r_big = hc.post(
                "/api/v1/homes/depto_principal/sync",
                content=oversized,
                headers={"Authorization": f"Bearer {admin_tok}", "Content-Type": "application/json"},
            )
            assert r_big.status_code == 413

            assert len(srv.request_log) >= 10
            return {"status": "ok", "logged_requests": len(srv.request_log)}


def _run_copilot_self_test() -> dict[str, Any]:
    with SeededVault.create() as sv:
        with MockWhisperServer() as whisper, MockCopilotDaemon(
            token_path=sv.copilot_token_path,
            whisper_url=whisper.base_url,
        ) as daemon:
            mode = stat.S_IMODE(sv.copilot_token_path.stat().st_mode)
            assert mode == 0o600, f"Expected 0o600 token permissions, got {oct(mode)}"

            with AdstraticaApiClient(daemon.base_url, timeout_s=5.0) as unauth:
                assert unauth.get("/health", include_auth=False).status_code == 401
                assert unauth.get("/profiles", include_auth=False).status_code == 401

            with AdstraticaApiClient(daemon.base_url, timeout_s=5.0, token=daemon.token) as client:
                h = client.get("/health")
                assert h.status_code == 200 and h.json()["audioFilesWritten"] == 0

                profs = client.get("/profiles").json()["profiles"]
                prof_ids = {p["id"] for p in profs}
                assert {"school-lecture", "general-notes", "meeting", "ttrpg-session"}.issubset(prof_ids)
                assert client.delete("/profiles/ttrpg-session").status_code == 403

                sess = client.post("/sessions", json={"profileId": "ttrpg-session", "language": "auto"})
                assert sess.status_code == 201
                sid = sess.json()["sessionId"]

                # Silence should be skipped by VAD
                r_sil = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_silence_pcm(0.5),
                    headers={"Content-Type": "application/octet-stream"},
                )
                assert r_sil.status_code == 202 and r_sil.json()["vadTriggered"] is False

                # Hallucination from Whisper should be dropped
                whisper.set_next_texts(["Thank you.", "[Me] We enter the Obsidian Gate."])
                r_hal = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_tone_wav(0.5),
                    headers={"Content-Type": "audio/wav"},
                )
                assert r_hal.status_code == 202 and r_hal.json()["hallucinationDropped"] is True

                # Real speech triggers SSE events + transcript
                r_sp = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_speech_envelope_wav(0.5),
                    headers={"Content-Type": "audio/wav"},
                )
                assert r_sp.status_code == 200 and "Obsidian Gate" in r_sp.json()["transcript"]

                assert client.post(f"/sessions/{sid}/flush").status_code == 200
                assert client.post(f"/sessions/{sid}/ask", json={"question": "Where are we?"}).status_code == 200
                assert client.post(f"/sessions/{sid}/recap").status_code == 200

                # Verify SSE stream yields status frame and terminates cleanly on stop
                events: list[str] = []
                for ev in client.iter_sse_events(f"/sessions/{sid}/events", timeout_s=2.0, max_events=1):
                    events.append(ev.event)
                assert "status" in events

                assert client.post(f"/sessions/{sid}/stop").status_code == 200
                assert daemon.state.audio_files_written == 0
                assert scan_audio_files(sv.root) == []

            return {"status": "ok", "audio_files_written": daemon.state.audio_files_written}


def _run_audio_and_vault_self_test() -> dict[str, Any]:
    sil_pcm = generate_silence_pcm(1.0)
    tone_pcm = generate_tone_pcm(1.0)
    assert rms_s16le(sil_pcm) == 0.0
    assert rms_s16le(tone_pcm) > DEFAULT_VAD_THRESHOLD

    sil_info = validate_wav_bytes(generate_silence_wav(0.5))
    speech_info = validate_wav_bytes(generate_speech_envelope_wav(1.0))
    assert sil_info["sample_rate"] == 16000 and sil_info["channels"] == 1
    assert speech_info["above_vad"] is True

    with SeededVault.create() as sv:
        assert (sv.ttrpg_dir / "campaign-context.md").exists()
        assert (sv.ttrpg_dir / "context" / "lore.md").exists()
        assert (sv.vault_dir / "boards" / "starter.canvas").exists()
        assert scan_audio_files(sv.root) == []
    assert not sv.root.exists()
    return {"status": "ok", "speech_rms": round(speech_info["rms"], 2)}


def _run_pdf_self_test() -> dict[str, Any]:
    if not shutil.which("pdfinfo") or not shutil.which("pdftotext") or not shutil.which("pdftoppm"):
        return {"status": "skipped", "reason": "Poppler tools missing"}
    # Build a minimal valid PDF or compile via pdflatex if available
    with tempfile.TemporaryDirectory(prefix="adstratica_pdf_selftest_") as tmp:
        out_dir = Path(tmp)
        if shutil.which("pdflatex"):
            tex_file = out_dir / "sample.tex"
            tex_file.write_text(
                "\\documentclass{article}\n"
                "\\begin{document}\n"
                "Adstratica Self-Test PDF Token: OK.\n"
                "\\end{document}\n",
                encoding="utf-8",
            )
            subprocess.run(
                ["pdflatex", "-interaction=nonstopmode", "-no-shell-escape", "sample.tex"],
                cwd=str(out_dir),
                capture_output=True,
                check=True,
            )
            pdf_bytes = (out_dir / "sample.pdf").read_bytes()
            insp = verify_pdf_bytes(pdf_bytes, out_dir, name="checked.pdf")
            assert_pdf_contains(insp, "Adstratica Self-Test PDF Token")
            assert_pdf_non_blank(insp)
            return {"status": "ok", "pages": insp.pages, "non_white_pixels": insp.non_white_pixels}
    return {"status": "ok", "poppler_available": True}


def _cmd_self_test(cfg: E2EConfig, report_json: str | None) -> int:
    results: dict[str, Any] = {"mode": "self-test", "started_at": time.time(), "checks": {}}
    results["checks"]["static_fixtures"] = _validate_static_fixtures()
    results["checks"]["mock_mihogar"] = _run_mihogar_self_test()
    results["checks"]["mock_copilot"] = _run_copilot_self_test()
    results["checks"]["audio_and_vault"] = _run_audio_and_vault_self_test()
    results["checks"]["pdf_helper"] = _run_pdf_self_test()

    if cfg.run_host_sandbox:
        results["checks"]["chromium_webgl"] = probe_webgl_headless(
            chromium_path=cfg.chromium_path,
            timeout_ms=cfg.timeout_ms,
        )
    else:
        results["checks"]["chromium_webgl"] = {
            "status": "skipped",
            "reason": (
                "ADSTRATICA_RUN_HOST_SANDBOX=0 "
                "(set ADSTRATICA_RUN_HOST_SANDBOX=1 on host to probe Chromium/WebGL)"
            ),
        }

    print(json.dumps(results, indent=2))
    _write_report_json(report_json, results)
    return 0


def _cmd_run_pytest(
    tier: str,
    features: list[str],
    junit_xml: str | None,
    report_json: str | None,
    extra_pytest_args: list[str],
) -> int:
    specs_dir = E2E_DIR / "specs"
    if not specs_dir.exists() or not any(specs_dir.glob("test_*.py")):
        msg = f"No spec files found in {specs_dir}. Run --list, --dry-run, or --self-test until specs are added."
        print(msg, file=sys.stderr)
        _write_report_json(report_json, {"mode": "pytest", "status": "no_specs", "message": msg})
        return 2

    cmd = [
        sys.executable,
        "-m",
        "pytest",
        "-c",
        str(E2E_DIR / "pytest.ini"),
        str(specs_dir),
    ]
    marker_expr = _build_marker_expr(tier, features)
    if marker_expr:
        cmd.extend(["-m", marker_expr])
    if junit_xml:
        junit_path = Path(junit_xml)
        junit_path.parent.mkdir(parents=True, exist_ok=True)
        cmd.extend(["--junitxml", str(junit_path)])
    cmd.extend(extra_pytest_args)

    env = os.environ.copy()
    existing_pp = env.get("PYTHONPATH", "")
    pp_parts = [str(E2E_DIR)] + ([existing_pp] if existing_pp else [])
    env["PYTHONPATH"] = os.pathsep.join(pp_parts)

    started = time.time()
    proc = subprocess.run(cmd, cwd=str(E2E_DIR), env=env)
    duration_s = round(time.time() - started, 3)

    _write_report_json(
        report_json,
        {
            "mode": "pytest",
            "tier": tier,
            "features": features,
            "exit_code": proc.returncode,
            "duration_s": duration_s,
            "junit_xml": junit_xml,
        },
    )
    return proc.returncode


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="run_e2e.py",
        description="Adstratica Opaque-Box E2E Test Runner CLI",
    )
    parser.add_argument(
        "--tier",
        choices=("1", "2", "3", "4", "all"),
        default="all",
        help="Select test tier (default: all)",
    )
    parser.add_argument(
        "--feature",
        action="append",
        default=[],
        help="Filter by feature ID F1..F22 (comma-separated or repeatable)",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="Print deterministic catalog of planned test IDs without running server or browser",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate fixture schemas and run pytest --collect-only without live Adstratica server",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="Verify MockMihogarServer, MockCopilotDaemon, audio_gen, vault_seed, and Chromium/WebGL",
    )
    parser.add_argument("--junit-xml", default=None, help="Write JUnit XML report to path")
    parser.add_argument("--report-json", default=None, help="Write JSON summary report to path")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args, extra = parser.parse_known_args(argv)
    features = _parse_features(args.feature)
    cfg = E2EConfig.from_env()

    if args.list:
        return _cmd_list(args.tier, features, args.report_json)
    if args.dry_run:
        return _cmd_dry_run(args.tier, features, args.report_json)
    if args.self_test:
        return _cmd_self_test(cfg, args.report_json)
    return _cmd_run_pytest(args.tier, features, args.junit_xml, args.report_json, extra)


if __name__ == "__main__":
    raise SystemExit(main())
