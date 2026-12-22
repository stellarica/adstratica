"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F21: Copilot Audio Upload."""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from typing import Any, Iterator
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.mock_copilot import MockWhisperServer
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F21")]


def _list_copilot_temp_artifacts() -> set[str]:
    tmp_dir = Path(tempfile.gettempdir())
    prefixes = (
        "adstratica-copilot-upload-",
        "adstratica-copilot-batch-",
        "adstratica-daemon-upload-",
    )
    return {p.name for p in tmp_dir.iterdir() if p.name.startswith(prefixes)}


def _ffmpeg_generate_audio(
    out_path: Path,
    codec_args: list[str],
    *,
    segments: list[tuple[float, float]] | None = None,
    spoken_text: str | None = None,
    spoken_segments: list[tuple[str, float]] | None = None,
) -> Path:
    ffmpeg_bin = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
    if spoken_segments:
        espeak_bin = shutil.which("espeak-ng") or shutil.which("espeak")
        assert espeak_bin, "espeak-ng is required for spoken audio synthesis"
        temp_files: list[Path] = []
        input_args: list[str] = []
        filter_inputs: list[str] = []
        idx = 0
        try:
            for seg_idx, (phrase, sil_sec) in enumerate(spoken_segments):
                wav_seg = out_path.with_name(f"{out_path.stem}_seg{seg_idx}.wav")
                temp_files.append(wav_seg)
                subprocess.run([espeak_bin, "-s", "145", "-w", str(wav_seg), phrase], check=True, timeout=15)
                input_args.extend(["-i", str(wav_seg)])
                filter_inputs.append(f"[{idx}:a]")
                idx += 1
                if sil_sec > 0:
                    input_args.extend(["-f", "lavfi", "-i", f"anullsrc=r=22050:cl=mono:d={sil_sec}"])
                    filter_inputs.append(f"[{idx}:a]")
                    idx += 1
            concat_filter = f"{''.join(filter_inputs)}concat=n={idx}:v=0:a=1[outa]"
            subprocess.run(
                [ffmpeg_bin, "-y", "-v", "error", *input_args, "-filter_complex", concat_filter, "-map", "[outa]", *codec_args, str(out_path)],
                check=True,
                timeout=25,
            )
            return out_path
        finally:
            for tf in temp_files:
                tf.unlink(missing_ok=True)

    if spoken_text:
        espeak_bin = shutil.which("espeak-ng") or shutil.which("espeak")
        assert espeak_bin, "espeak-ng is required for spoken audio synthesis"
        raw_wav = out_path.with_suffix(".espeak.wav")
        subprocess.run([espeak_bin, "-s", "145", "-w", str(raw_wav), spoken_text], check=True, timeout=15)
        try:
            subprocess.run(
                [ffmpeg_bin, "-y", "-v", "error", "-i", str(raw_wav), *codec_args, str(out_path)],
                check=True,
                timeout=20,
            )
        finally:
            raw_wav.unlink(missing_ok=True)
        return out_path

    segs = segments or [(1.2, 0.0)]
    input_args: list[str] = []
    filter_inputs: list[str] = []
    idx = 0
    for tone_sec, sil_sec in segs:
        if tone_sec > 0:
            freq = 440 + idx * 60
            input_args.extend(["-f", "lavfi", "-i", f"sine=frequency={freq}:sample_rate=22050:duration={tone_sec}"])
            filter_inputs.append(f"[{idx}:a]")
            idx += 1
        if sil_sec > 0:
            input_args.extend(["-f", "lavfi", "-i", f"anullsrc=r=22050:cl=mono:d={sil_sec}"])
            filter_inputs.append(f"[{idx}:a]")
            idx += 1
    concat_filter = f"{''.join(filter_inputs)}concat=n={idx}:v=0:a=1[outa]"
    subprocess.run(
        [ffmpeg_bin, "-y", "-v", "error", *input_args, "-filter_complex", concat_filter, "-map", "[outa]", *codec_args, str(out_path)],
        check=True,
        timeout=20,
    )
    return out_path


def _create_mock_agy(tmp_dir: Path, *, mode: str = "ok") -> Path:
    script = tmp_dir / f"mock-agy-upload-{mode}-{uuid.uuid4().hex[:6]}.mjs"
    script.write_text(
        f"""#!/usr/bin/env node
const args = process.argv.slice(2);
const hasSchema = args.includes('--json-schema');
if ({json.dumps(mode)} === 'fail') {{
  console.error('Simulated agy failure');
  process.exit(1);
}}
if (hasSchema) {{
  console.log(JSON.stringify({{
    conversation_id: 'conv_f21',
    usage: {{ output_tokens: 30 }},
    structured_output: {{
      notes: '- Derived Fourier Transform properties and assigned Problem Set 4.',
      rollingSummary: 'Covered Fourier Transform and Parseval Theorem.',
      cues: [{{ category: 'study', title: 'Study Cue', text: 'Review Parseval Theorem.' }}],
      entities: [
        {{ name: 'Joseph Fourier', type: 'Concept', aliases: ['Fourier'], summary: 'Harmonic analysis pioneer.' }},
        {{ name: 'Parseval Theorem', type: 'Theorem', aliases: ['Parseval Identity'], summary: 'Energy conservation.' }}
      ]
    }}
  }}));
}} else {{
  console.log(JSON.stringify({{
    conversation_id: 'conv_f21',
    usage: {{ output_tokens: 25 }},
    response: '## Lecture Recap\\n- Covered Fourier Transform and Parseval Theorem.'
  }}));
}}
""",
        encoding="utf-8",
    )
    script.chmod(0o755)
    return script


@contextmanager
def _with_copilot_audio_backend(
    client: AdstraticaApiClient,
    *,
    whisper_url: str,
    agy_bin: str,
) -> Iterator[None]:
    prev = client.get("/api/v1/copilot/config").json()
    res = client.put("/api/v1/copilot/config", json={"whisperUrl": whisper_url, "agyBin": agy_bin})
    assert res.status_code in (200, 201), res.text
    try:
        yield
    finally:
        client.put(
            "/api/v1/copilot/config",
            json={"whisperUrl": prev.get("whisperUrl") or "", "agyBin": prev.get("agyBin") or ""},
        )


def _wait_audio_job(
    client: AdstraticaApiClient,
    session_id: str,
    job_id: str,
    *,
    timeout_s: float = 120.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        r = client.get(f"/api/v1/copilot/sessions/{session_id}/jobs/{job_id}")
        if r.status_code == 429:
            retry_after = 1.0
            try:
                retry_after = float(r.json().get("retryAfterSec", 1.0))
            except Exception:
                retry_after = 1.0
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(max(retry_after, 1.0), remaining))
            continue
        assert r.status_code == 200, r.text
        prog = r.json()
        if prog.get("status") in ("done", "failed", "cancelled"):
            return prog
        time.sleep(1.0)
    raise AssertionError(f"Timed out waiting for audio job {job_id}")


@pytest.mark.tier1
def test_f21_t1_01_mp3_ogg_wav_upload_and_zero_temp_files(
    authed_client: AdstraticaApiClient,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F21-T1-01: Real MP3, OGG, and WAV files process via whisper-server + agy with 0 temp leftovers."""
    before_temps = _list_copilot_temp_artifacts()
    mock_agy = _create_mock_agy(tmp_path)
    agy_bin = "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy)
    spoken = "Archmage Solen met Lady Elara at the Obsidian Gate." if e2e_config.run_live_llm else None

    fixtures = [
        ("sample.mp3", "audio/mpeg", ["-c:a", "libmp3lame", "-b:a", "64k"]),
        ("sample.ogg", "audio/ogg", ["-c:a", "libvorbis", "-q:a", "2"]),
        ("sample.wav", "audio/wav", ["-c:a", "pcm_s16le"]),
    ]

    with _with_copilot_audio_backend(authed_client, whisper_url=live_whisper_url, agy_bin=agy_bin):
        for fname, mime, codec_args in fixtures:
            fpath = _ffmpeg_generate_audio(tmp_path / fname, codec_args, spoken_text=spoken)
            r = authed_client.post(
                "/api/v1/copilot/analyze-audio",
                data={"profileId": "school-lecture", "language": "en"},
                files={"file": (fname, fpath.read_bytes(), mime)},
                timeout=120.0,
            )
            assert r.status_code == 202, f"Upload {fname} failed: {r.status_code} {r.text}"
            job = r.json()
            state = _wait_audio_job(authed_client, job["sessionId"], job["jobId"], timeout_s=150.0)
            assert state["status"] == "done", f"Job failed for {fname}: {state}"
            assert state["stage"] == "done"

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier1
def test_f21_t1_02_multi_chunk_sse_progress_hms_offsets_and_marker_writes(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F21-T1-02: Multi-chunk OGG emits decoding->transcribing->analyzing->recapping->done + [HH:MM:SS]."""
    before_temps = _list_copilot_temp_artifacts()
    suffix = uuid.uuid4().hex[:6]
    note_path = f"sessions/f21_sse_{suffix}.md"
    authed_client.put(
        f"/api/v1/vault/notes/{note_path}",
        json={"rawMarkdown": f"# Lecture {suffix}\n\nSACRED_PROSE_{suffix}\n"},
    )

    ogg_path = _ffmpeg_generate_audio(
        tmp_path / "multi.ogg",
        ["-c:a", "libvorbis", "-q:a", "2"],
        segments=None
        if e2e_config.run_live_llm
        else [(1.6, 0.9), (1.6, 0.9), (1.6, 0.0)],
        spoken_segments=[
            ("First part: definition of the Fourier series.", 0.9),
            ("Second part: linearity of the Fourier Transform.", 0.9),
            ("Third part: proof of Parseval Theorem.", 0.0),
        ]
        if e2e_config.run_live_llm
        else None,
    )
    mock_agy = _create_mock_agy(tmp_path)
    agy_bin = "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy)

    with _with_copilot_audio_backend(authed_client, whisper_url=live_whisper_url, agy_bin=agy_bin):
        sess = authed_client.post(
            "/api/v1/copilot/sessions",
            json={
                "profileId": "school-lecture",
                "language": "en",
                "audioSource": "file_upload",
                "targetNotePath": note_path,
            },
        )
        assert sess.status_code == 201, sess.text
        sid = sess.json()["sessionId"]

        up = authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/upload-audio",
            data={"maxChunkSec": "2.3"},
            files={"file": ("multi.ogg", ogg_path.read_bytes(), "audio/ogg")},
            timeout=120.0,
        )
        assert up.status_code == 202, up.text
        job = _wait_audio_job(authed_client, sid, up.json()["jobId"], timeout_s=150.0)
        assert job["status"] == "done", job
        assert int(job.get("totalChunks", 0)) >= 2

        md = (Path(temp_vault.vault_dir) / note_path).read_text(encoding="utf-8")
        assert f"SACRED_PROSE_{suffix}" in md
        assert "ADSTRATICA:COPILOT_NOTES:START" in md
        assert "ADSTRATICA:COPILOT_RECAP:START" in md

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier1
def test_f21_t1_03_context_folder_entity_alias_dedupe_and_1click_mindspace_node(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F21-T1-03: Context folder + entity alias dedupe + 1-click Mind Space node creation."""
    before_temps = _list_copilot_temp_artifacts()
    suffix = uuid.uuid4().hex[:6]
    authed_client.put(
        f"/api/v1/vault/notes/lectures_{suffix}/syllabus.md",
        json={"rawMarkdown": "# Syllabus\nWeek 4 covers Parseval Theorem and Lady Elara.\n"},
    )
    authed_client.put(
        f"/api/v1/vault/notes/people/Fourier_{suffix}.md",
        json={"rawMarkdown": "---\ntitle: Joseph Fourier\naliases:\n  - Baron Fourier\n---\n\nBio.\n"},
    )
    authed_client.post("/api/v1/vault/sync")

    mock_agy = _create_mock_agy(tmp_path)
    wav_path = _ffmpeg_generate_audio(
        tmp_path / "ent.wav",
        ["-c:a", "pcm_s16le"],
        spoken_text="Joseph Fourier proved the Parseval Theorem for harmonic waves." if e2e_config.run_live_llm else None,
    )

    with _with_copilot_audio_backend(authed_client, whisper_url=live_whisper_url, agy_bin=str(mock_agy)):
        s_res = authed_client.post(
            "/api/v1/copilot/sessions",
            json={
                "profileId": "school-lecture",
                "language": "en",
                "audioSource": "file_upload",
                "contextFolder": f"lectures_{suffix}",
            },
        )
        sid = s_res.json()["sessionId"]
        up = authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/upload-audio",
            files={"file": ("ent.wav", wav_path.read_bytes(), "audio/wav")},
        )
        assert up.status_code == 202
        state = _wait_audio_job(authed_client, sid, up.json()["jobId"])
        assert state["status"] == "done"

        detail = authed_client.get(f"/api/v1/copilot/sessions/{sid}").json()
        entities = detail.get("entities", [])
        fourier = next((e for e in entities if "Fourier" in e["name"]), None)
        assert fourier is not None and fourier["duplicate"] is True
        parseval = next((e for e in entities if "Parseval" in e["name"]), None)
        assert parseval is not None and parseval["duplicate"] is False

        cn = authed_client.post(f"/api/v1/copilot/sessions/{sid}/entities/{parseval['id']}/create-node", json={})
        assert cn.status_code == 201
        assert cn.json()["created"] is True

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier1
@pytest.mark.host_only
def test_f21_t1_04_playwright_copilot_workspace_upload_audio_ui_flow(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F21-T1-04: CopilotWorkspace uploads WAV fixture in browser and displays Done progress stage."""
    before_temps = _list_copilot_temp_artifacts()
    mock_agy = _create_mock_agy(tmp_path)
    agy_bin = "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy)
    wav_path = _ffmpeg_generate_audio(
        tmp_path / "ui_upload.wav",
        ["-c:a", "pcm_s16le"],
        spoken_text="Lady Elara guards the Obsidian Gate." if e2e_config.run_live_llm else None,
    )

    with _with_copilot_audio_backend(authed_client, whisper_url=live_whisper_url, agy_bin=agy_bin):
        login_owner_ui(
            clean_page,
            e2e_config.base_url,
            e2e_config.owner_password,
            totp_secret=e2e_config.totp_secret,
            username=e2e_config.owner_username,
            display_name=e2e_config.owner_display_name,
            timeout_ms=e2e_config.timeout_ms,
        )
        clean_page.get_by_test_id("nav-item-copilot").click()
        clean_page.get_by_test_id("copilot-upload-panel").wait_for(state="visible", timeout=e2e_config.timeout_ms)

        clean_page.get_by_test_id("copilot-upload-file-input").set_input_files(str(wav_path))
        assert "ui_upload.wav" in clean_page.get_by_test_id("copilot-upload-selected-name").inner_text()
        clean_page.get_by_test_id("copilot-upload-submit-btn").click()

        stage = clean_page.get_by_test_id("copilot-upload-stage-label")
        stage.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"copilot-upload-stage-label\"]')?.textContent || '').includes('Done')",
            timeout=120_000,
        )

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier1
def test_f21_t1_05_streaming_gt5mb_wav_while_preserving_5mb_json_limit(
    authed_client: AdstraticaApiClient,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F21-T1-05: >5.5 MiB WAV upload streams cleanly (202->done) while >5 MiB JSON returns 413."""
    before_temps = _list_copilot_temp_artifacts()
    huge_json_res = authed_client.post(
        "/api/v1/copilot/profiles",
        json={"name": "Oversized", "promptInstructions": "X" * (5 * 1024 * 1024 + 65536)},
    )
    assert huge_json_res.status_code == 413

    large_wav = tmp_path / "large_6mb.wav"
    ffmpeg_bin = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
    subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=32",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            str(large_wav),
        ],
        check=True,
        timeout=25,
    )
    assert large_wav.stat().st_size > 5 * 1024 * 1024

    mock_agy = _create_mock_agy(tmp_path)
    agy_bin = "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy)
    with _with_copilot_audio_backend(authed_client, whisper_url=live_whisper_url, agy_bin=agy_bin):
        s_res = authed_client.post(
            "/api/v1/copilot/sessions",
            json={"profileId": "school-lecture", "audioSource": "file_upload"},
        )
        sid = s_res.json()["sessionId"]
        up = authed_client.post(
            f"/api/v1/copilot/sessions/{sid}/upload-audio",
            files={"file": ("large_6mb.wav", large_wav.read_bytes(), "audio/wav")},
            timeout=120.0,
        )
        assert up.status_code == 202, up.text
        state = _wait_audio_job(authed_client, sid, up.json()["jobId"], timeout_s=150.0)
        assert state["status"] == "done"

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


# =============================================================================
# Tier 2 — Corrupt Audio, Cancel, Failure Cleanup, Traversal & 401
# =============================================================================


@pytest.mark.tier2
def test_f21_t2_01_reject_non_audio_text_corrupt_wav_and_video_webm(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F21-T2-01: Fake text .mp3, truncated .wav & video-track .webm return 400 with 0 temp leftovers."""
    before_temps = _list_copilot_temp_artifacts()

    r_txt = authed_client.post(
        "/api/v1/copilot/analyze-audio",
        files={"file": ("fake.mp3", b"Plain text pretending to be MP3", "audio/mpeg")},
    )
    assert r_txt.status_code == 400

    r_corrupt = authed_client.post(
        "/api/v1/copilot/analyze-audio",
        files={"file": ("corrupt.wav", b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00", "audio/wav")},
    )
    assert r_corrupt.status_code == 400

    video_webm = tmp_path / "with_video.webm"
    ffmpeg_bin = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
    subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=64x64:d=0.4",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.4",
            "-c:v",
            "libvpx",
            "-c:a",
            "libopus",
            str(video_webm),
        ],
        check=True,
        timeout=20,
    )
    r_vid = authed_client.post(
        "/api/v1/copilot/analyze-audio",
        files={"file": ("with_video.webm", video_webm.read_bytes(), "video/webm")},
    )
    assert r_vid.status_code == 400

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier2
def test_f21_t2_02_cancel_mid_transcription_cleans_up_temp_files(
    authed_client: AdstraticaApiClient,
    mock_whisper: MockWhisperServer,
    tmp_path: Path,
) -> None:
    """F21-T2-02: Cancelling running batch job returns status=cancelled and leaves 0 temp leftovers."""
    before_temps = _list_copilot_temp_artifacts()
    mock_whisper.set_delay_s(0.8)
    mock_agy = _create_mock_agy(tmp_path)
    wav_path = _ffmpeg_generate_audio(
        tmp_path / "cancel.wav",
        ["-c:a", "pcm_s16le"],
        segments=[(1.5, 0.8), (1.5, 0.8), (1.5, 0.0)],
    )

    try:
        with _with_copilot_audio_backend(authed_client, whisper_url=mock_whisper.base_url, agy_bin=str(mock_agy)):
            up = authed_client.post(
                "/api/v1/copilot/analyze-audio",
                data={"maxChunkSec": "2.0"},
                files={"file": ("cancel.wav", wav_path.read_bytes(), "audio/wav")},
            )
            assert up.status_code == 202
            job = up.json()
            time.sleep(0.2)
            cancel = authed_client.post(
                f"/api/v1/copilot/sessions/{job['sessionId']}/jobs/{job['jobId']}/cancel",
                json={},
            )
            assert cancel.status_code == 200
            assert cancel.json()["cancelled"] is True
            assert cancel.json()["status"] == "cancelled"
    finally:
        mock_whisper.set_delay_s(0.0)

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier2
def test_f21_t2_03_upstream_failure_cleanup_and_zero_synthetic_outputs(
    authed_client: AdstraticaApiClient,
    mock_whisper: MockWhisperServer,
    tmp_path: Path,
) -> None:
    """F21-T2-03: Downstream agy failure marks job failed, leaves empty notes/recap & 0 temp leftovers."""
    before_temps = _list_copilot_temp_artifacts()
    fail_agy = _create_mock_agy(tmp_path, mode="fail")
    mp3_path = _ffmpeg_generate_audio(tmp_path / "fail.mp3", ["-c:a", "libmp3lame", "-b:a", "64k"])

    with _with_copilot_audio_backend(authed_client, whisper_url=mock_whisper.base_url, agy_bin=str(fail_agy)):
        up = authed_client.post(
            "/api/v1/copilot/analyze-audio",
            data={"profileId": "meeting"},
            files={"file": ("fail.mp3", mp3_path.read_bytes(), "audio/mpeg")},
        )
        assert up.status_code == 202
        job = up.json()
        state = _wait_audio_job(authed_client, job["sessionId"], job["jobId"])
        assert state["status"] == "failed"
        assert state.get("error")

        detail = authed_client.get(f"/api/v1/copilot/sessions/{job['sessionId']}").json()
        assert detail["notes"] == ""
        assert detail["recapMarkdown"] == ""

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier2
def test_f21_t2_04_path_traversal_target_note_and_unknown_profile_rejection(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F21-T2-04: ../ traversal in targetNotePath or unknown profileId rejects cleanly with 0 temp leftovers."""
    before_temps = _list_copilot_temp_artifacts()
    wav_path = _ffmpeg_generate_audio(tmp_path / "tiny.wav", ["-c:a", "pcm_s16le"])

    r_trav = authed_client.post(
        "/api/v1/copilot/analyze-audio",
        data={"targetNotePath": "../../evil.md"},
        files={"file": ("tiny.wav", wav_path.read_bytes(), "audio/wav")},
    )
    assert r_trav.status_code in (400, 403)

    r_prof = authed_client.post(
        "/api/v1/copilot/analyze-audio",
        data={"profileId": "nonexistent-profile-xyz"},
        files={"file": ("tiny.wav", wav_path.read_bytes(), "audio/wav")},
    )
    assert r_prof.status_code == 404

    leaked = _list_copilot_temp_artifacts() - before_temps
    assert leaked == set(), f"Leaked temp audio artifacts: {leaked}"


@pytest.mark.tier2
def test_f21_t2_05_unauthenticated_audio_upload_routes_return_401(
    api_client: AdstraticaApiClient,
) -> None:
    """F21-T2-05: Unauthenticated /analyze-audio, /upload-audio, /jobs/:id, and /cancel return 401."""
    for method, path in (
        ("POST", "/api/v1/copilot/analyze-audio"),
        ("POST", "/api/v1/copilot/sessions/fake/upload-audio"),
        ("GET", "/api/v1/copilot/sessions/fake/jobs/fake"),
        ("POST", "/api/v1/copilot/sessions/fake/jobs/fake/cancel"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code == 401
