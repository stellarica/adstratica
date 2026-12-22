#!/usr/bin/env bash
set -euo pipefail

# Exit codes:
#   0  - Update applied & health checks passed
#   22 - Cryptographic signature / SHA-256 / path safety verification rejected BEFORE execution
#   75 - Post-apply restart or health check failed; automatic rollback completed

ARCHIVE_PATH=""
SIGNATURE_ARG=""
SHA256_ARG=""
PUBLIC_KEY_ARG="${ADSTRATICA_UPDATE_PUBLIC_KEY:-}"
INSTALL_DIR="${ADSTRATICA_INSTALL_DIR:-$HOME/Adstratica/deployments}"
COPILOT_SYNC_DIR="${ADSTRATICA_COPILOT_SYNC_DIR:-}"
DATA_DIR="${ADSTRATICA_DATA_DIR:-$HOME/Adstratica/data}"
DB_PATH="${ADSTRATICA_DB_PATH:-}"
BACKUP_PATH=""
TARGET_VERSION=""
SERVER_UNIT="${ADSTRATICA_SERVER_UNIT:-adstratica-server.service}"
COPILOT_UNIT="${ADSTRATICA_COPILOT_UNIT:-adstratica-copilot.service}"
SYSTEMCTL_BIN="${ADSTRATICA_SYSTEMCTL_BIN:-systemctl}"
SERVER_HEALTH_URL="${ADSTRATICA_SERVER_HEALTH_URL:-http://127.0.0.1:${PORT:-3000}/api/v1/health}"
COPILOT_HEALTH_URL="${ADSTRATICA_COPILOT_HEALTH_URL:-${ADSTRATICA_COPILOT_URL:-http://127.0.0.1:8765}/health}"
COPILOT_TOKEN_PATH="${ADSTRATICA_COPILOT_TOKEN_PATH:-$HOME/.config/ttrpg-copilot/token}"
REQUIRE_COPILOT_HEALTH="${ADSTRATICA_REQUIRE_COPILOT_HEALTH:-0}"
HEALTH_RETRIES="${ADSTRATICA_HEALTH_RETRIES:-15}"
HEALTH_DELAY_SEC="${ADSTRATICA_HEALTH_DELAY_SEC:-1}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --archive)
      ARCHIVE_PATH="$2"
      shift 2
      ;;
    --signature)
      SIGNATURE_ARG="$2"
      shift 2
      ;;
    --sha256)
      SHA256_ARG="$2"
      shift 2
      ;;
    --public-key)
      PUBLIC_KEY_ARG="$2"
      shift 2
      ;;
    --install-dir)
      INSTALL_DIR="$2"
      shift 2
      ;;
    --copilot-sync-dir)
      COPILOT_SYNC_DIR="$2"
      shift 2
      ;;
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --db-path)
      DB_PATH="$2"
      shift 2
      ;;
    --backup-path)
      BACKUP_PATH="$2"
      shift 2
      ;;
    --version)
      TARGET_VERSION="$2"
      shift 2
      ;;
    --server-unit)
      SERVER_UNIT="$2"
      shift 2
      ;;
    --copilot-unit)
      COPILOT_UNIT="$2"
      shift 2
      ;;
    --systemctl-bin)
      SYSTEMCTL_BIN="$2"
      shift 2
      ;;
    --server-health-url)
      SERVER_HEALTH_URL="$2"
      shift 2
      ;;
    --copilot-health-url)
      COPILOT_HEALTH_URL="$2"
      shift 2
      ;;
    --copilot-token-path)
      COPILOT_TOKEN_PATH="$2"
      shift 2
      ;;
    --require-copilot-health)
      REQUIRE_COPILOT_HEALTH=1
      shift
      ;;
    --health-retries)
      HEALTH_RETRIES="$2"
      shift 2
      ;;
    --health-delay-sec)
      HEALTH_DELAY_SEC="$2"
      shift 2
      ;;
    *)
      echo "[ERROR] Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${DB_PATH}" ]]; then
  DB_PATH="${DATA_DIR}/adstratica.db"
fi

if [[ -z "${ARCHIVE_PATH}" || ! -f "${ARCHIVE_PATH}" ]]; then
  echo "[ERROR] --archive is required and must exist (${ARCHIVE_PATH:-<empty>})" >&2
  exit 22
fi

if [[ -z "${SIGNATURE_ARG}" && -f "${ARCHIVE_PATH}.sig" ]]; then
  SIGNATURE_ARG="${ARCHIVE_PATH}.sig"
fi

if [[ -z "${SHA256_ARG}" && -f "${ARCHIVE_PATH}.sha256" ]]; then
  SHA256_ARG="${ARCHIVE_PATH}.sha256"
fi

if [[ -z "${SIGNATURE_ARG}" || -z "${SHA256_ARG}" || -z "${PUBLIC_KEY_ARG}" ]]; then
  echo "[ERROR] Refusing unsigned or unverified update: signature, sha256, and public-key are mandatory." >&2
  exit 22
fi

echo "==> [1/5] Verifying Ed25519 signature and SHA-256 digest of release archive..."
node - "${ARCHIVE_PATH}" "${SIGNATURE_ARG}" "${SHA256_ARG}" "${PUBLIC_KEY_ARG}" <<'NODE'
const crypto = require("node:crypto");
const fs = require("node:fs");

const [archivePath, sigInput, shaInput, pubInput] = process.argv.slice(2);
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function readOrLiteral(val) {
  const t = String(val || "").trim();
  if (fs.existsSync(t) && fs.statSync(t).isFile()) {
    return fs.readFileSync(t, "utf8").trim();
  }
  return t;
}

function parsePubKey(raw) {
  const trimmed = readOrLiteral(raw);
  if (!trimmed) throw new Error("Empty public key");
  if (trimmed.includes("-----BEGIN PUBLIC KEY-----")) {
    return crypto.createPublicKey(trimmed);
  }
  let raw32 = null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    raw32 = Buffer.from(trimmed, "hex");
  } else {
    const b = Buffer.from(trimmed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) raw32 = b;
    else if (b.length === 44 && b.subarray(0, 12).equals(SPKI_PREFIX)) raw32 = b.subarray(12);
    else if (b.length === 42 && b[0] === 0x45 && b[1] === 0x64) raw32 = b.subarray(10, 42);
    else {
      const txt = b.toString("utf8");
      for (const ln of txt.split(/\r?\n/).map((l) => l.trim())) {
        if (!ln || ln.toLowerCase().startsWith("untrusted comment:")) continue;
        const mb = Buffer.from(ln, "base64");
        if (mb.length === 42 && mb[0] === 0x45 && mb[1] === 0x64) {
          raw32 = mb.subarray(10, 42);
          break;
        }
      }
    }
  }
  if (!raw32 || raw32.length !== 32) {
    throw new Error("Unsupported Ed25519 public key format");
  }
  return crypto.createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw32]),
    format: "der",
    type: "spki",
  });
}

const data = fs.readFileSync(archivePath);
const expectedSha = readOrLiteral(shaInput).split(/\s+/)[0].toLowerCase();
if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
  console.error("[VERIFY_ERROR] Invalid SHA-256 format");
  process.exit(22);
}
const actualSha = crypto.createHash("sha256").update(data).digest("hex");
if (!crypto.timingSafeEqual(Buffer.from(actualSha, "hex"), Buffer.from(expectedSha, "hex"))) {
  console.error(`[VERIFY_ERROR] SHA-256 mismatch (expected ${expectedSha}, got ${actualSha})`);
  process.exit(22);
}

const sigStr = readOrLiteral(sigInput);
if (!sigStr) {
  console.error("[VERIFY_ERROR] Missing Ed25519 signature");
  process.exit(22);
}
const sigBuf = Buffer.from(sigStr.replace(/-/g, "+").replace(/_/g, "/"), "base64");
if (sigBuf.length !== 64) {
  console.error("[VERIFY_ERROR] Invalid Ed25519 signature length");
  process.exit(22);
}
let pubKey;
try {
  pubKey = parsePubKey(pubInput);
} catch (err) {
  console.error(`[VERIFY_ERROR] ${err.message}`);
  process.exit(22);
}
if (!crypto.verify(null, data, pubKey, sigBuf)) {
  console.error("[VERIFY_ERROR] Ed25519 signature verification failed");
  process.exit(22);
}
NODE

# Validate tar archive contains no unsafe paths before extracting
python3 - "${ARCHIVE_PATH}" <<'PY'
import os
import sys
import tarfile

archive = sys.argv[1]
with tarfile.open(archive, "r:gz") as tf:
    for member in tf.getmembers():
        norm = os.path.normpath(member.name)
        if member.name.startswith("/") or norm.startswith("..") or "/../" in f"/{member.name}/":
            sys.stderr.write(f"[VERIFY_ERROR] Unsafe tar entry path blocked: {member.name}\n")
            sys.exit(22)
        if member.issym() or member.islnk():
            target = member.linkname or ""
            if target.startswith("/") or ".." in target.split("/"):
                sys.stderr.write(f"[VERIFY_ERROR] Unsafe tar symlink target blocked: {target}\n")
                sys.exit(22)
PY

echo "==> [2/5] Backing up SQLite database via VACUUM INTO..."
mkdir -p "${DATA_DIR}/backups"
chmod 700 "${DATA_DIR}/backups" 2>/dev/null || true

if [[ -z "${BACKUP_PATH}" ]]; then
  TS="$(date +%Y%m%d%H%M%S)"
  BACKUP_PATH="${DATA_DIR}/backups/adstratica-pre-ota-${TS}-$$.db"
fi

if [[ "${DB_PATH}" != ":memory:" && -f "${DB_PATH}" ]]; then
  node --input-type=module - "${DB_PATH}" "${BACKUP_PATH}" <<'NODE'
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const [dbPath, backupPath] = process.argv.slice(2);
if (!fs.existsSync(backupPath)) {
  const src = new DatabaseSync(dbPath);
  try {
    src.exec("PRAGMA busy_timeout = 5000;");
    const escaped = backupPath.replace(/'/g, "''");
    src.exec(`VACUUM INTO '${escaped}';`);
  } finally {
    src.close();
  }
  try {
    fs.chmodSync(backupPath, 0o600);
  } catch {}
}

const checkDb = new DatabaseSync(backupPath, { readOnly: true });
try {
  const res = checkDb.prepare("PRAGMA integrity_check;").get();
  if (!res || res.integrity_check !== "ok") {
    throw new Error(`Backup integrity_check failed: ${JSON.stringify(res)}`);
  }
} finally {
  checkDb.close();
}
NODE
  echo "    Verified SQLite backup at ${BACKUP_PATH}"
fi

echo "==> [3/5] Staging new release & syncing services/copilot..."
mkdir -p "${INSTALL_DIR}/releases"
STAGE_TS="$(date +%Y%m%d%H%M%S)-$$"
STAGE_DIR="${INSTALL_DIR}/releases/release-${TARGET_VERSION:-ota}-${STAGE_TS}"
mkdir -p "${STAGE_DIR}"
tar -xzf "${ARCHIVE_PATH}" -C "${STAGE_DIR}"

if [[ -z "${TARGET_VERSION}" && -f "${STAGE_DIR}/RELEASE_VERSION" ]]; then
  TARGET_VERSION="$(tr -d '[:space:]' < "${STAGE_DIR}/RELEASE_VERSION")"
fi

if [[ ! -d "${STAGE_DIR}/apps/server/dist" || ! -d "${STAGE_DIR}/services/copilot" ]]; then
  rm -rf "${STAGE_DIR}"
  echo "[ERROR] Release archive is missing required apps/server/dist or services/copilot payload" >&2
  exit 22
fi

PREV_CURRENT_TARGET=""
if [[ -L "${INSTALL_DIR}/current" ]]; then
  PREV_CURRENT_TARGET="$(readlink -f "${INSTALL_DIR}/current" || true)"
elif [[ -d "${INSTALL_DIR}/current" ]]; then
  PREV_CURRENT_TARGET="${INSTALL_DIR}/releases/pre-ota-backup-${STAGE_TS}"
  mv "${INSTALL_DIR}/current" "${PREV_CURRENT_TARGET}"
fi

PREV_COPILOT_BACKUP=""
if [[ -n "${COPILOT_SYNC_DIR}" ]]; then
  if [[ -d "${COPILOT_SYNC_DIR}" ]]; then
    PREV_COPILOT_BACKUP="${INSTALL_DIR}/releases/.copilot-backup-${STAGE_TS}"
    cp -a "${COPILOT_SYNC_DIR}" "${PREV_COPILOT_BACKUP}"
  fi
  mkdir -p "${COPILOT_SYNC_DIR}"
  TMP_COPILOT="${COPILOT_SYNC_DIR}.staging-${STAGE_TS}"
  rm -rf "${TMP_COPILOT}"
  cp -a "${STAGE_DIR}/services/copilot" "${TMP_COPILOT}"
  rm -rf "${COPILOT_SYNC_DIR}"
  mv "${TMP_COPILOT}" "${COPILOT_SYNC_DIR}"
fi

ln -sfn "${STAGE_DIR}" "${INSTALL_DIR}/.current.next"
mv -Tf "${INSTALL_DIR}/.current.next" "${INSTALL_DIR}/current"

rollback_release() {
  local reason="$1"
  echo "[ROLLBACK] ${reason}" >&2

  if [[ -n "${PREV_CURRENT_TARGET}" && -d "${PREV_CURRENT_TARGET}" ]]; then
    ln -sfn "${PREV_CURRENT_TARGET}" "${INSTALL_DIR}/.current.rollback"
    mv -Tf "${INSTALL_DIR}/.current.rollback" "${INSTALL_DIR}/current"
  else
    rm -f "${INSTALL_DIR}/current"
  fi

  if [[ -n "${COPILOT_SYNC_DIR}" ]]; then
    rm -rf "${COPILOT_SYNC_DIR}"
    if [[ -n "${PREV_COPILOT_BACKUP}" && -d "${PREV_COPILOT_BACKUP}" ]]; then
      mv "${PREV_COPILOT_BACKUP}" "${COPILOT_SYNC_DIR}"
    fi
  fi

  if [[ "${DB_PATH}" != ":memory:" && -f "${BACKUP_PATH}" ]]; then
    rm -f "${DB_PATH}-wal" "${DB_PATH}-shm"
    cp -f "${BACKUP_PATH}" "${DB_PATH}.rollback-tmp"
    chmod 600 "${DB_PATH}.rollback-tmp" 2>/dev/null || true
    mv -f "${DB_PATH}.rollback-tmp" "${DB_PATH}"
  fi

  rm -rf "${STAGE_DIR}"

  "${SYSTEMCTL_BIN}" --user restart "${SERVER_UNIT}" >/dev/null 2>&1 || true
  if [[ "${COPILOT_UNIT_ACTIVE:-0}" -eq 1 ]]; then
    "${SYSTEMCTL_BIN}" --user restart "${COPILOT_UNIT}" >/dev/null 2>&1 || true
  fi

  echo "[ROLLBACK_COMPLETE] Restored previous release and SQLite snapshot (${BACKUP_PATH})." >&2
  exit 75
}

echo "==> [4/5] Restarting systemd --user units..."
COPILOT_UNIT_ACTIVE=0
if "${SYSTEMCTL_BIN}" --user is-active --quiet "${COPILOT_UNIT}" 2>/dev/null || \
   "${SYSTEMCTL_BIN}" --user is-enabled --quiet "${COPILOT_UNIT}" 2>/dev/null || \
   [[ "${REQUIRE_COPILOT_HEALTH}" == "1" ]]; then
  COPILOT_UNIT_ACTIVE=1
fi

"${SYSTEMCTL_BIN}" --user daemon-reload >/dev/null 2>&1 || true

if ! "${SYSTEMCTL_BIN}" --user restart "${SERVER_UNIT}"; then
  rollback_release "Failed to restart ${SERVER_UNIT}"
fi

if [[ "${COPILOT_UNIT_ACTIVE}" -eq 1 ]]; then
  if ! "${SYSTEMCTL_BIN}" --user restart "${COPILOT_UNIT}"; then
    rollback_release "Failed to restart ${COPILOT_UNIT}"
  fi
fi

echo "==> [5/5] Verifying /api/v1/health and Copilot /health..."
check_server_health() {
  node - "${SERVER_HEALTH_URL}" <<'NODE'
const [url] = process.argv.slice(2);
fetch(url, { signal: AbortSignal.timeout(2500) })
  .then(async (res) => {
    if (!res.ok) process.exit(1);
    const body = await res.json();
    if (!body || body.status !== "ok") process.exit(1);
    process.exit(0);
  })
  .catch(() => process.exit(1));
NODE
}

check_copilot_health() {
  node - "${COPILOT_HEALTH_URL}" "${COPILOT_TOKEN_PATH}" <<'NODE'
const fs = require("node:fs");
const [url, tokenPath] = process.argv.slice(2);
const headers = {};
if (tokenPath && fs.existsSync(tokenPath)) {
  const tok = fs.readFileSync(tokenPath, "utf8").trim();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
}
fetch(url, { headers, signal: AbortSignal.timeout(2500) })
  .then(async (res) => {
    if (!res.ok) process.exit(1);
    const body = await res.json();
    if (!body || String(body.status).toUpperCase() !== "OK") process.exit(1);
    process.exit(0);
  })
  .catch(() => process.exit(1));
NODE
}

SERVER_OK=0
for ((i = 1; i <= HEALTH_RETRIES; i++)); do
  if check_server_health; then
    SERVER_OK=1
    break
  fi
  sleep "${HEALTH_DELAY_SEC}"
done

if [[ "${SERVER_OK}" -ne 1 ]]; then
  rollback_release "Server health endpoint (${SERVER_HEALTH_URL}) failed post-update check"
fi

if [[ "${COPILOT_UNIT_ACTIVE}" -eq 1 || "${REQUIRE_COPILOT_HEALTH}" == "1" ]]; then
  COPILOT_OK=0
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if check_copilot_health; then
      COPILOT_OK=1
      break
    fi
    sleep "${HEALTH_DELAY_SEC}"
  done

  if [[ "${COPILOT_OK}" -ne 1 ]]; then
    rollback_release "Copilot daemon health endpoint (${COPILOT_HEALTH_URL}) failed post-update check"
  fi
fi

rm -rf "${PREV_COPILOT_BACKUP:-}" 2>/dev/null || true
echo "[OTA_APPLY_OK] Successfully deployed v${TARGET_VERSION:-unknown} (backup: ${BACKUP_PATH})"
