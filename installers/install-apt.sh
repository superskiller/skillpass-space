#!/usr/bin/env sh
set -eu

APT_URL="https://superskiller.github.io/skillpass-space/apt"
LIST_FILE="/etc/apt/sources.list.d/skillpass.list"
ARCH="$(dpkg --print-architecture 2>/dev/null || uname -m)"

case "${ARCH}" in
  amd64|arm64) ;;
  *)
    echo ">>> Figyelem: ez az APT repó amd64 és arm64 (Raspberry Pi 64-bit) architektúrákat támogat (észlelt: ${ARCH})." >&2
    exit 1
    ;;
esac

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
else
  SUDO="sudo"
fi

echo ">>> SkillPass APT forrás felvétele (${ARCH}) · ${APT_URL}"
# NOTE: Uses trusted=yes while APT repository GPG signing key is unsigned by default.
printf "deb [trusted=yes] %s stable main\n" "${APT_URL}" | ${SUDO} tee "${LIST_FILE}" >/dev/null

echo ">>> Csomaglista frissítése és SkillPass telepítése..."
${SUDO} apt-get update
${SUDO} apt-get install -y skillpass

echo ""
echo ">>> SkillPass telepítve!"
echo ">>> Háttérszolgáltatás indítása : systemctl --user enable --now skillpass"
echo ">>> Kézi indítás               : skillpass daemon"
echo ">>> P2P kulcs megtekintése     : skillpass key"
