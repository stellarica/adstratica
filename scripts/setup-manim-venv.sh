#!/usr/bin/env bash
set -euo pipefail

# Repeatable setup script for Adstratica's isolated Manim Community Edition venv.
# Installs Manim CE into ${ADSTRATICA_MANIM_VENV:-$HOME/.local/share/adstratica/manim-venv}
# without modifying or polluting global system Python packages.

VENV_DIR="${ADSTRATICA_MANIM_VENV:-$HOME/.local/share/adstratica/manim-venv}"
PYTHON_BIN="${ADSTRATICA_MANIM_PYTHON:-python3}"
MANIM_SPEC="${ADSTRATICA_MANIM_SPEC:-manim}"
CHECK_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --check-only)
      CHECK_ONLY=1
      ;;
    -h|--help)
      cat <<EOF
Usage: $0 [--check-only]

Environment variables:
  ADSTRATICA_MANIM_VENV    Target venv directory (default: \$HOME/.local/share/adstratica/manim-venv)
  ADSTRATICA_MANIM_PYTHON  Python interpreter to create the venv (default: python3)
  ADSTRATICA_MANIM_SPEC    Pip package specifier for Manim CE (default: manim)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

echo "[adstratica-manim] Target venv: $VENV_DIR"

MISSING_REQUIRED=()
MISSING_OPTIONAL=()

check_cmd() {
  local cmd="$1"
  local label="$2"
  local required="${3:-1}"
  if command -v "$cmd" >/dev/null 2>&1; then
    echo "  [ok] $label ($(command -v "$cmd"))"
  else
    echo "  [missing] $label ($cmd)"
    if [[ "$required" == "1" ]]; then
      MISSING_REQUIRED+=("$label")
    else
      MISSING_OPTIONAL+=("$label")
    fi
  fi
}

check_pkg_lib() {
  local pkg="$1"
  local so_pattern="$2"
  local label="$3"
  if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists "$pkg" 2>/dev/null; then
    echo "  [ok] $label ($(pkg-config --modversion "$pkg"))"
    return 0
  fi
  if command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -qE "$so_pattern"; then
    echo "  [ok] $label (shared library found via ldconfig)"
    return 0
  fi
  echo "  [missing] $label ($pkg)"
  MISSING_REQUIRED+=("$label")
}

echo "[adstratica-manim] Checking system dependencies..."
check_cmd "$PYTHON_BIN" "python3" 1
check_cmd bwrap "bubblewrap (bwrap)" 1
check_cmd ffmpeg "ffmpeg" 1
check_cmd pdflatex "pdflatex (TeX Live)" 1
check_cmd dvisvgm "dvisvgm (TeX Live SVG)" 0
check_pkg_lib cairo "libcairo\\.so" "cairo"
check_pkg_lib pangocairo "libpangocairo-1\\.0\\.so" "pango/pangocairo"

if ! "$PYTHON_BIN" -c 'import venv' >/dev/null 2>&1; then
  echo "  [missing] python3 venv module"
  MISSING_REQUIRED+=("python3-venv")
fi

if [[ ${#MISSING_OPTIONAL[@]} -gt 0 ]]; then
  echo "[adstratica-manim] Warning: optional TeX helper missing: ${MISSING_OPTIONAL[*]} (Tex/MathTex may need dvisvgm)"
fi

if [[ ${#MISSING_REQUIRED[@]} -gt 0 ]]; then
  echo "" >&2
  echo "[adstratica-manim] Missing required system dependencies: ${MISSING_REQUIRED[*]}" >&2
  echo "Install hints:" >&2
  echo "  Arch Linux:    sudo pacman -S python ffmpeg bubblewrap texlive-basic texlive-latexrecommended texlive-binextra cairo pango pkgconf" >&2
  echo "  Debian/Ubuntu: sudo apt-get install -y python3-venv ffmpeg bubblewrap texlive-latex-base texlive-latex-extra dvisvgm libcairo2-dev libpango1.0-dev pkg-config" >&2
  echo "  Fedora:        sudo dnf install -y python3 ffmpeg bubblewrap texlive-scheme-medium cairo-devel pango-devel pkgconf-pkg-config" >&2
  exit 1
fi

if [[ "$CHECK_ONLY" == "1" ]]; then
  echo "[adstratica-manim] All required system dependencies are present."
  exit 0
fi

mkdir -p "$(dirname "$VENV_DIR")"

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  echo "[adstratica-manim] Creating isolated virtual environment at $VENV_DIR..."
  "$PYTHON_BIN" -m venv "$VENV_DIR"
else
  echo "[adstratica-manim] Reusing existing virtual environment at $VENV_DIR..."
fi

# Strictly prevent pip from touching user/global site-packages
export PIP_REQUIRE_VIRTUALENV=true
export PIP_DISABLE_PIP_VERSION_CHECK=1
export PYTHONNOUSERSITE=1

echo "[adstratica-manim] Upgrading pip/wheel inside isolated venv..."
"$VENV_DIR/bin/python" -m pip install --upgrade pip setuptools wheel

echo "[adstratica-manim] Installing $MANIM_SPEC inside isolated venv..."
"$VENV_DIR/bin/python" -m pip install --upgrade "$MANIM_SPEC"

echo "[adstratica-manim] Verifying Manim installation..."
VERSION="$("$VENV_DIR/bin/python" -s -E -m manim --version)"
echo "[adstratica-manim] Installed successfully: $VERSION"
echo "[adstratica-manim] Venv ready at: $VENV_DIR"
