"""Environment-driven opaque-box configuration for the Adstratica E2E test suite."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
from typing import Mapping


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None:
        return default
    norm = raw.strip().lower()
    if norm in {"1", "true", "yes", "on"}:
        return True
    if norm in {"0", "false", "no", "off"}:
        return False
    return default


def _parse_int(raw: str | None, default: int) -> int:
    if raw is None or not raw.strip():
        return default
    return int(raw.strip())


@dataclass(frozen=True)
class E2EConfig:
    """Configuration parsed from ``ADSTRATICA_*`` environment variables."""

    base_url: str = "http://127.0.0.1:3000"
    vault_dir: str = ""
    db_path: str = ""
    ttrpg_dir: str = ""
    mihogar_url: str = ""
    copilot_url: str = ""
    copilot_token_path: str = ""
    owner_username: str = "owner"
    owner_display_name: str = "Adstratica Owner"
    owner_password: str = "AdstraticaTest!2026"
    totp_secret: str = ""
    chromium_path: str = "/usr/bin/chromium"
    headless: bool = True
    timeout_ms: int = 15000
    run_host_sandbox: bool = False
    run_live_llm: bool = False
    require_server: bool = True
    desktop_bin: str = ""
    android_apk: str = ""

    @property
    def timeout_s(self) -> float:
        return max(1.0, self.timeout_ms / 1000.0)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "E2EConfig":
        source = os.environ if env is None else env
        return cls(
            base_url=source.get("ADSTRATICA_BASE_URL", "http://127.0.0.1:3000").rstrip("/"),
            vault_dir=source.get("ADSTRATICA_VAULT_DIR", "").strip(),
            db_path=source.get("ADSTRATICA_DB_PATH", "").strip(),
            ttrpg_dir=source.get("ADSTRATICA_TTRPG_DIR", "").strip(),
            mihogar_url=source.get("ADSTRATICA_MIHOGAR_URL", "").strip().rstrip("/"),
            copilot_url=source.get("ADSTRATICA_COPILOT_URL", "").strip().rstrip("/"),
            copilot_token_path=source.get("ADSTRATICA_COPILOT_TOKEN_PATH", "").strip(),
            owner_username=source.get("ADSTRATICA_OWNER_USERNAME", "owner").strip() or "owner",
            owner_display_name=(
                source.get("ADSTRATICA_OWNER_DISPLAY_NAME", "Adstratica Owner").strip()
                or "Adstratica Owner"
            ),
            owner_password=source.get("ADSTRATICA_OWNER_PASSWORD", "AdstraticaTest!2026"),
            totp_secret=source.get("ADSTRATICA_TOTP_SECRET", "").strip(),
            chromium_path=source.get("ADSTRATICA_CHROMIUM_PATH", "/usr/bin/chromium").strip()
            or "/usr/bin/chromium",
            headless=_parse_bool(source.get("ADSTRATICA_HEADLESS"), True),
            timeout_ms=_parse_int(source.get("ADSTRATICA_TIMEOUT_MS"), 15000),
            run_host_sandbox=_parse_bool(source.get("ADSTRATICA_RUN_HOST_SANDBOX"), False),
            run_live_llm=_parse_bool(source.get("ADSTRATICA_RUN_LIVE_LLM"), False),
            require_server=_parse_bool(source.get("ADSTRATICA_REQUIRE_SERVER"), True),
            desktop_bin=source.get("ADSTRATICA_DESKTOP_BIN", "").strip(),
            android_apk=source.get("ADSTRATICA_ANDROID_APK", "").strip(),
        )

    def assert_isolated_defaults(self) -> None:
        """Ensure default unset paths never point at live user production directories."""
        home = Path.home().resolve()
        prod_vault = (home / "Adstratica" / "vault").resolve()
        prod_ttrpg = (home / "TTRPG").resolve()
        if self.vault_dir:
            if Path(self.vault_dir).expanduser().resolve() == prod_vault and not _parse_bool(
                os.environ.get("ADSTRATICA_ALLOW_PROD_PATHS"), False
            ):
                raise RuntimeError(
                    f"Refusing to run E2E against live vault {prod_vault} without ADSTRATICA_ALLOW_PROD_PATHS=1"
                )
        if self.ttrpg_dir:
            if Path(self.ttrpg_dir).expanduser().resolve() == prod_ttrpg and not _parse_bool(
                os.environ.get("ADSTRATICA_ALLOW_PROD_PATHS"), False
            ):
                raise RuntimeError(
                    f"Refusing to run E2E against live TTRPG dir {prod_ttrpg} without ADSTRATICA_ALLOW_PROD_PATHS=1"
                )
