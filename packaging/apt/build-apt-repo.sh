#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <debs_dir> <out_apt_dir>" >&2
  exit 1
fi

DEBS_DIR="$1"
OUT_APT_DIR="$2"
APT_PAGES_URL="${APT_PAGES_URL:-https://superskiller.github.io/skillpass-space/apt}"
APT_PAGES_URL="${APT_PAGES_URL%/}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

mkdir -p \
  "${OUT_APT_DIR}/pool/main" \
  "${OUT_APT_DIR}/dists/stable/main/binary-amd64" \
  "${OUT_APT_DIR}/dists/stable/main/binary-arm64"

cp "${DEBS_DIR}"/*.deb "${OUT_APT_DIR}/pool/main/"

if [ -f "${ROOT_DIR}/installers/install-apt.sh" ]; then
  install -m 0644 "${ROOT_DIR}/installers/install-apt.sh" "${OUT_APT_DIR}/install-apt.sh"
  python3 - "${OUT_APT_DIR}/install-apt.sh" "${APT_PAGES_URL}" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
url = sys.argv[2]
txt = p.read_text(encoding="utf-8")
txt = re.sub(r'^APT_URL="[^"]+"', f'APT_URL="{url}"', txt, count=1, flags=re.MULTILINE)
p.write_text(txt, encoding="utf-8")
PY
fi

pushd "${OUT_APT_DIR}" >/dev/null

for ARCH in amd64 arm64; do
  PKG_DIR="dists/stable/main/binary-${ARCH}"
  dpkg-scanpackages --arch "${ARCH}" --multiversion pool/main > "${PKG_DIR}/Packages"
  gzip -9c "${PKG_DIR}/Packages" > "${PKG_DIR}/Packages.gz"
done

cat > dists/stable/Release.conf <<'EOF'
APT::FTPArchive::Release::Origin "SkillPass";
APT::FTPArchive::Release::Label "SkillPass";
APT::FTPArchive::Release::Suite "stable";
APT::FTPArchive::Release::Codename "stable";
APT::FTPArchive::Release::Architectures "amd64 arm64";
APT::FTPArchive::Release::Components "main";
APT::FTPArchive::Release::Description "SkillPass & FilePass official APT repository (amd64 / Raspberry Pi arm64)";
EOF

apt-ftparchive -c dists/stable/Release.conf release dists/stable > dists/stable/Release
rm -f dists/stable/Release.conf

cat > index.html <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>SkillPass APT Repository</title>
</head>
<body>
  <h1>SkillPass &amp; FilePass APT Repository (Debian / Ubuntu / Raspberry Pi OS)</h1>
  <pre>curl -fsSL ${APT_PAGES_URL}/install-apt.sh | sh</pre>
  <p>Official portal: <a href="https://skillpass.space">skillpass.space</a> · Vault &amp; Data: <a href="https://skillpass.id">skillpass.id</a></p>
</body>
</html>
EOF

popd >/dev/null
echo "Built APT repository at: ${OUT_APT_DIR}"
