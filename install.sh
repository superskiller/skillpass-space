#!/usr/bin/env sh
set -eu

REPO="superskiller/skillpass-space"
BASE_URL="https://github.com/${REPO}/releases/latest/download"
UNINSTALL_URL="https://raw.githubusercontent.com/${REPO}/main/uninstall.sh"

TMP_DIR="$(mktemp -d)"
MOUNT_DIR=""

cleanup() {
  if [ -n "${MOUNT_DIR}" ] && [ -d "${MOUNT_DIR}" ]; then
    hdiutil detach "${MOUNT_DIR}" -force >/dev/null 2>&1 || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT INT TERM

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

sha256_file() {
  target="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${target}" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${target}" | awk '{print $1}'
  else
    echo ""
  fi
}

verify_sha256() {
  file_path="$1"
  asset_name="$2"
  checksum_file="${TMP_DIR}/checksums.txt"

  if ! curl -fsSL "${BASE_URL}/checksums.txt" -o "${checksum_file}" 2>/dev/null; then
    echo ">>> Warning: checksums.txt unavailable, skipping SHA-256 check."
    return 0
  fi

  expected="$(awk -v name="${asset_name}" '{f=$2; sub(/^.*\//, "", f); if (f == name) {print $1; exit}}' "${checksum_file}")"
  if [ -z "${expected}" ]; then
    echo ">>> Warning: ${asset_name} not listed in checksums.txt, skipping check."
    return 0
  fi

  actual="$(sha256_file "${file_path}")"
  if [ -z "${actual}" ]; then
    echo ">>> Warning: no SHA-256 tool found (shasum/sha256sum), skipping check."
    return 0
  fi

  if [ "${expected}" != "${actual}" ]; then
    echo "ERROR: SHA-256 mismatch for ${asset_name}!" >&2
    echo "  Expected: ${expected}" >&2
    echo "  Actual  : ${actual}" >&2
    exit 1
  fi
  echo ">>> SHA-256 verified (${asset_name})."
}

need_cmd curl

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}" in
  Darwin)
    need_cmd hdiutil
    need_cmd ditto
    case "${ARCH}" in
      arm64|aarch64)
        ASSET="SkillPass-Space-macOS-AppleSilicon.dmg"
        ;;
      x86_64|amd64)
        ASSET="SkillPass-Space-macOS-Intel.dmg"
        ;;
      *)
        echo "Unsupported macOS architecture: ${ARCH}" >&2
        exit 1
        ;;
    esac

    DMG_PATH="${TMP_DIR}/${ASSET}"
    MOUNT_DIR="${TMP_DIR}/mnt"
    mkdir -p "${MOUNT_DIR}"

    echo ">>> Downloading SkillPass Space (${ASSET})..."
    curl -fL --progress-bar "${BASE_URL}/${ASSET}" -o "${DMG_PATH}"
    verify_sha256 "${DMG_PATH}" "${ASSET}"

    echo ">>> Mounting disk image..."
    hdiutil attach "${DMG_PATH}" -nobrowse -readonly -quiet -mountpoint "${MOUNT_DIR}"

    SRC_APP="${MOUNT_DIR}/SkillPass Space.app"
    if [ ! -d "${SRC_APP}" ]; then
      echo "ERROR: SkillPass Space.app not found inside DMG." >&2
      exit 1
    fi

    if [ -w "/Applications" ]; then
      TARGET_DIR="/Applications"
    else
      TARGET_DIR="${HOME}/Applications"
      mkdir -p "${TARGET_DIR}"
    fi
    TARGET_APP="${TARGET_DIR}/SkillPass Space.app"

    pkill -f "SkillPass Space.app" >/dev/null 2>&1 || true
    sleep 1
    rm -rf "${TARGET_APP}"

    echo ">>> Installing to ${TARGET_APP}..."
    ditto "${SRC_APP}" "${TARGET_APP}"
    if command -v xattr >/dev/null 2>&1; then
      xattr -cr "${TARGET_APP}" >/dev/null 2>&1 || true
    fi

    hdiutil detach "${MOUNT_DIR}" -force >/dev/null 2>&1 || true
    MOUNT_DIR=""

    echo ">>> Launching SkillPass Space..."
    open -a "${TARGET_APP}" || true

    echo ""
    echo "=========================================================="
    echo " SkillPass Space installed: ${TARGET_APP}"
    echo " Uninstall later with:"
    echo "   curl -fsSL ${UNINSTALL_URL} | sh"
    echo "=========================================================="
    ;;

  Linux)
    BIN_DIR="${HOME}/.local/bin"
    APP_DIR="${HOME}/.local/share/applications"
    mkdir -p "${BIN_DIR}" "${APP_DIR}"

    case "${ARCH}" in
      x86_64|amd64)
        ASSET="SkillPass-Space-Linux-x64.AppImage"
        PKG_PATH="${TMP_DIR}/${ASSET}"
        DEST_APPIMAGE="${BIN_DIR}/skillpass-space.AppImage"
        DEST_BIN="${BIN_DIR}/skillpass-space"

        echo ">>> Downloading SkillPass Space (${ASSET})..."
        curl -fL --progress-bar "${BASE_URL}/${ASSET}" -o "${PKG_PATH}"
        verify_sha256 "${PKG_PATH}" "${ASSET}"

        pkill -f "skillpass-space" >/dev/null 2>&1 || true
        install -m 755 "${PKG_PATH}" "${DEST_APPIMAGE}"
        ln -sf "${DEST_APPIMAGE}" "${DEST_BIN}"

        cat > "${APP_DIR}/skillpass-space.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=SkillPass Space
Exec=${DEST_APPIMAGE}
Terminal=false
Categories=Utility;Network;FileManager;
StartupWMClass=SkillPass Space
DESKTOP

        echo ""
        echo "=========================================================="
        echo " SkillPass Space installed: ${DEST_APPIMAGE}"
        echo " Run: ${DEST_BIN}"
        echo " Uninstall later with:"
        echo "   curl -fsSL ${UNINSTALL_URL} | sh"
        echo "=========================================================="
        ;;

      aarch64|arm64)
        ASSET="skillpass-aarch64-unknown-linux-gnu.tar.gz"
        ARCHIVE_PATH="${TMP_DIR}/${ASSET}"
        need_cmd tar

        echo ">>> Downloading SkillPass CLI/Daemon (${ASSET})..."
        curl -fL --progress-bar "${BASE_URL}/${ASSET}" -o "${ARCHIVE_PATH}"
        verify_sha256 "${ARCHIVE_PATH}" "${ASSET}"

        tar -xzf "${ARCHIVE_PATH}" -C "${TMP_DIR}"
        install -m 755 "${TMP_DIR}/skillpass" "${BIN_DIR}/skillpass"

        echo ""
        echo "=========================================================="
        echo " SkillPass CLI/Daemon installed: ${BIN_DIR}/skillpass"
        echo " For full Debian/Raspberry Pi APT service + updates run:"
        echo "   curl -fsSL https://superskiller.github.io/skillpass-space/apt/install-apt.sh | sh"
        echo "   systemctl --user enable --now skillpass"
        echo "=========================================================="
        ;;

      *)
        echo "Unsupported Linux architecture: ${ARCH}" >&2
        exit 1
        ;;
    esac
    ;;

  MINGW*|MSYS*|CYGWIN*)
    need_cmd powershell.exe
    ASSET="SkillPass-Space-Windows-x64-Setup.exe"
    EXE_PATH="${TMP_DIR}/${ASSET}"

    echo ">>> Downloading SkillPass Space (${ASSET})..."
    curl -fL --progress-bar "${BASE_URL}/${ASSET}" -o "${EXE_PATH}"
    verify_sha256 "${EXE_PATH}" "${ASSET}"

    WIN_EXE_PATH="${EXE_PATH}"
    if command -v cygpath >/dev/null 2>&1; then
      WIN_EXE_PATH="$(cygpath -w "${EXE_PATH}")"
    fi

    echo ">>> Unblocking & running silent installer..."
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Unblock-File -Path '${WIN_EXE_PATH}' -ErrorAction SilentlyContinue; Start-Process -FilePath '${WIN_EXE_PATH}' -ArgumentList '/S' -Wait"
    echo "SkillPass Space installed successfully."
    ;;

  *)
    echo "Unsupported OS: ${OS}" >&2
    exit 1
    ;;
esac
