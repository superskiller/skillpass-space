#!/usr/bin/env sh
set -eu

REPO="superskiller/skillpass-space"
BIN_DIR="${HOME}/.local/bin"
OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}" in
  Darwin) OS_TARGET="apple-darwin" ;;
  Linux)  OS_TARGET="unknown-linux-gnu" ;;
  *) echo "Unsupported OS: ${OS}" >&2; exit 1 ;;
esac

case "${ARCH}" in
  arm64|aarch64) ARCH_TARGET="aarch64" ;;
  x86_64|amd64)  ARCH_TARGET="x86_64" ;;
  *) echo "Unsupported arch: ${ARCH}" >&2; exit 1 ;;
esac

ARCHIVE="skillpass-${ARCH_TARGET}-${OS_TARGET}.tar.gz"
URL="https://github.com/${REPO}/releases/latest/download/${ARCHIVE}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

echo ">>> SkillPass (FilePass) letöltése (${ARCH_TARGET}-${OS_TARGET}) · https://skillpass.space ..."
curl -fsSL "${URL}" -o "${TMP_DIR}/${ARCHIVE}"
mkdir -p "${BIN_DIR}"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}"
install -m 755 "${TMP_DIR}/skillpass" "${BIN_DIR}/skillpass"
if [ "${OS}" = "Darwin" ] && command -v xattr >/dev/null 2>&1; then
  xattr -d com.apple.quarantine "${BIN_DIR}/skillpass" 2>/dev/null || true
fi

echo ">>> SkillPass sikeresen telepítve: ${BIN_DIR}/skillpass"
echo ">>> Eltávolítás: curl -fsSL https://raw.githubusercontent.com/${REPO}/main/installers/uninstall.sh | sh"
