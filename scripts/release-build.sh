#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

VERSION=""
CHANNEL="${ADSTRATICA_RELEASE_CHANNEL:-stable}"
OUT_DIR=""
BASE_URL="${ADSTRATICA_PUBLIC_URL:-https://adstratica.stellarica.local}"
SIGNING_KEY="${ADSTRATICA_SIGNING_PRIVATE_KEY:-}"
ARTIFACT_BASE_URL="${ADSTRATICA_ARTIFACT_BASE_URL:-}"
EPHEMERAL_KEY=0
RELEASE_NOTES=""
ANDROID_VERSION_CODE=""
MIN_ANDROID_VERSION_CODE="1"
SKIP_DESKTOP=0
SKIP_ANDROID=0
SKIP_FIREFOX=0
BUNDLE_DESKTOP=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      VERSION="$2"
      shift 2
      ;;
    --channel)
      CHANNEL="$2"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="$2"
      shift 2
      ;;
    --base-url)
      BASE_URL="$2"
      shift 2
      ;;
    --signing-key)
      SIGNING_KEY="$2"
      shift 2
      ;;
    --artifact-base-url)
      ARTIFACT_BASE_URL="$2"
      shift 2
      ;;
    --ephemeral-key)
      EPHEMERAL_KEY=1
      shift
      ;;
    --release-notes)
      RELEASE_NOTES="$2"
      shift 2
      ;;
    --android-version-code)
      ANDROID_VERSION_CODE="$2"
      shift 2
      ;;
    --min-android-version-code)
      MIN_ANDROID_VERSION_CODE="$2"
      shift 2
      ;;
    --skip-desktop)
      SKIP_DESKTOP=1
      shift
      ;;
    --skip-android)
      SKIP_ANDROID=1
      shift
      ;;
    --skip-firefox)
      SKIP_FIREFOX=1
      shift
      ;;
    --bundle-desktop)
      BUNDLE_DESKTOP=1
      shift
      ;;
    *)
      echo "[ERROR] Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

cd "${REPO_ROOT}"

if [[ -z "${VERSION}" ]]; then
  VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).version")"
fi

if [[ "${CHANNEL}" != "stable" && "${CHANNEL}" != "beta" ]]; then
  echo "[ERROR] --channel must be 'stable' or 'beta' (got '${CHANNEL}')" >&2
  exit 1
fi

if [[ -z "${OUT_DIR}" ]]; then
  OUT_DIR="${REPO_ROOT}/releases/${CHANNEL}"
fi

if [[ -z "${ANDROID_VERSION_CODE}" ]]; then
  ANDROID_VERSION_CODE="$(node -e "
    const fs = require('node:fs');
    const txt = fs.readFileSync('apps/mobile/android/app/build.gradle', 'utf8');
    const m = /\bversionCode\s+(\d+)/.exec(txt);
    process.stdout.write(m ? m[1] : '1');
  ")"
fi

if [[ -z "${RELEASE_NOTES}" ]]; then
  RELEASE_NOTES="Adstratica v${VERSION} (${CHANNEL}) signed OTA release."
fi

echo "==> [1/6] Building shared, server, and web packages (v${VERSION}, channel=${CHANNEL})..."
pnpm build

if [[ -z "${SIGNING_KEY}" ]]; then
  if [[ "${EPHEMERAL_KEY}" -eq 1 ]]; then
    KEY_DIR="${OUT_DIR}/.ephemeral-keys"
    mkdir -p "${KEY_DIR}"
    node apps/server/dist/modules/updates/releaseSignerCli.js keygen --out-dir "${KEY_DIR}" >/dev/null
    SIGNING_KEY="${KEY_DIR}/ed25519.key"
    echo "==> Generated ephemeral Ed25519 signing keypair in ${KEY_DIR} (pub: $(cat "${KEY_DIR}/ed25519.pub"))"
  else
    echo "[ERROR] Refusing to produce unsigned release artifacts." >&2
    echo "        Provide --signing-key <key-file-or-base64> or ADSTRATICA_SIGNING_PRIVATE_KEY (or --ephemeral-key for testing)." >&2
    exit 22
  fi
fi

mkdir -p \
  "${OUT_DIR}/artifacts/server" \
  "${OUT_DIR}/artifacts/desktop" \
  "${OUT_DIR}/artifacts/android" \
  "${OUT_DIR}/artifacts/firefox"

echo "==> [2/6] Packaging Android Live Web Bundle (web-dist.zip) and Server + Copilot archive..."
python3 - "${REPO_ROOT}/apps/web/dist" "${OUT_DIR}/artifacts/android/web-dist.zip" <<'PY'
import os
import sys
import zipfile

src_dir, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        for fname in files:
            abs_path = os.path.join(root, fname)
            rel_path = os.path.relpath(abs_path, src_dir).replace(os.sep, "/")
            zf.write(abs_path, rel_path)
PY

STAGE_SERVER="$(mktemp -d)"
trap 'rm -rf "${STAGE_SERVER}"' EXIT

mkdir -p \
  "${STAGE_SERVER}/packages/shared" \
  "${STAGE_SERVER}/apps/server" \
  "${STAGE_SERVER}/apps/web" \
  "${STAGE_SERVER}/services" \
  "${STAGE_SERVER}/scripts"

cp -a "${REPO_ROOT}/package.json" "${STAGE_SERVER}/package.json"
cp -a "${REPO_ROOT}/packages/shared/package.json" "${STAGE_SERVER}/packages/shared/package.json"
cp -a "${REPO_ROOT}/packages/shared/dist" "${STAGE_SERVER}/packages/shared/dist"
cp -a "${REPO_ROOT}/apps/server/package.json" "${STAGE_SERVER}/apps/server/package.json"
cp -a "${REPO_ROOT}/apps/server/dist" "${STAGE_SERVER}/apps/server/dist"
cp -a "${REPO_ROOT}/apps/web/dist" "${STAGE_SERVER}/apps/web/dist"
cp -a "${REPO_ROOT}/services/copilot" "${STAGE_SERVER}/services/copilot"
find "${STAGE_SERVER}/services/copilot" -name "__pycache__" -type d -prune -exec rm -rf {} +
cp -a "${REPO_ROOT}/scripts/ota-apply.sh" "${STAGE_SERVER}/scripts/ota-apply.sh" 2>/dev/null || true
printf '%s\n' "${VERSION}" > "${STAGE_SERVER}/RELEASE_VERSION"

tar -czf "${OUT_DIR}/artifacts/server/adstratica-server-${VERSION}.tar.gz" -C "${STAGE_SERVER}" .

if [[ "${SKIP_FIREFOX}" -eq 0 ]]; then
  echo "==> [3/6] Building Firefox Extension & packaging .xpi..."
  ADSTRATICA_RELEASE_VERSION="${VERSION}" \
  ADSTRATICA_EXTENSION_UPDATE_URL="${BASE_URL%/}/api/v1/updates/feeds/firefox/updates.json" \
    pnpm --filter @adstratica/firefox-extension build

  python3 - "${REPO_ROOT}/apps/firefox-extension/dist" "${OUT_DIR}/artifacts/firefox/adstratica-discord-bridge-${VERSION}.xpi" <<'PY'
import os
import sys
import zipfile

src_dir, out_xpi = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_xpi, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        for fname in files:
            abs_path = os.path.join(root, fname)
            rel_path = os.path.relpath(abs_path, src_dir).replace(os.sep, "/")
            zf.write(abs_path, rel_path)
PY
else
  echo "==> [3/6] Skipping Firefox Extension (--skip-firefox)"
fi

if [[ "${SKIP_DESKTOP}" -eq 0 ]]; then
  echo "==> [4/6] Building Linux Tauri v2 Desktop target..."
  if [[ "${BUNDLE_DESKTOP}" -eq 1 ]]; then
    pnpm --filter @adstratica/desktop build:bundle
  else
    pnpm --filter @adstratica/desktop build
  fi

  APPIMAGE_CANDIDATE="$(find "${REPO_ROOT}/apps/desktop/src-tauri/target/release/bundle" -maxdepth 3 -type f -name "*.AppImage" 2>/dev/null | head -n 1 || true)"
  DEB_CANDIDATE="$(find "${REPO_ROOT}/apps/desktop/src-tauri/target/release/bundle" -maxdepth 3 -type f -name "*.deb" 2>/dev/null | head -n 1 || true)"
  BIN_CANDIDATE="${REPO_ROOT}/apps/desktop/src-tauri/target/release/adstratica-desktop"
  if [[ ! -f "${BIN_CANDIDATE}" && -f "${REPO_ROOT}/apps/desktop/src-tauri/target/release/adstratica" ]]; then
    BIN_CANDIDATE="${REPO_ROOT}/apps/desktop/src-tauri/target/release/adstratica"
  fi

  if [[ -n "${APPIMAGE_CANDIDATE}" && -f "${APPIMAGE_CANDIDATE}" ]]; then
    cp -f "${APPIMAGE_CANDIDATE}" "${OUT_DIR}/artifacts/desktop/adstratica_${VERSION}_amd64.AppImage"
  elif [[ -n "${DEB_CANDIDATE}" && -f "${DEB_CANDIDATE}" ]]; then
    cp -f "${DEB_CANDIDATE}" "${OUT_DIR}/artifacts/desktop/adstratica_${VERSION}_amd64.deb"
  elif [[ -f "${BIN_CANDIDATE}" ]]; then
    tar -czf "${OUT_DIR}/artifacts/desktop/adstratica-desktop-${VERSION}-linux-x86_64.tar.gz" \
      -C "$(dirname "${BIN_CANDIDATE}")" "$(basename "${BIN_CANDIDATE}")"
  else
    echo "[ERROR] Tauri desktop build completed without producing an expected binary" >&2
    exit 1
  fi
else
  echo "==> [4/6] Skipping Linux Desktop (--skip-desktop)"
fi

if [[ "${SKIP_ANDROID}" -eq 0 ]]; then
  echo "==> [5/6] Syncing & building Android Capacitor APK..."
  pnpm android:sync
  pnpm --filter @adstratica/mobile android:build:release

  APK_REL="${REPO_ROOT}/apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
  if [[ -f "${APK_REL}" ]]; then
    cp -f "${APK_REL}" "${OUT_DIR}/artifacts/android/adstratica-${VERSION}.apk"
  else
    echo "[ERROR] Android release build did not produce a signed app-release.apk." >&2
    echo "        Check ADSTRATICA_KEYSTORE_* in ~/.gradle/gradle.properties (debug APKs are never shipped)." >&2
    exit 1
  fi
else
  echo "==> [5/6] Skipping Android APK (--skip-android)"
fi

echo "==> [6/6] Computing SHA-256 checksums & signing Ed25519 OTA manifests..."
node apps/server/dist/modules/updates/releaseSignerCli.js manifest \
  --out-dir "${OUT_DIR}" \
  --version "${VERSION}" \
  --channel "${CHANNEL}" \
  --signing-key "${SIGNING_KEY}" \
  --base-url "${BASE_URL}" \
  ${ARTIFACT_BASE_URL:+--artifact-base-url "${ARTIFACT_BASE_URL}"} \
  --release-notes "${RELEASE_NOTES}" \
  --android-version-code "${ANDROID_VERSION_CODE}" \
  --min-android-version-code "${MIN_ANDROID_VERSION_CODE}"

echo "==> Release v${VERSION} (${CHANNEL}) signed and staged in ${OUT_DIR}"
