#!/usr/bin/env bash
set -euo pipefail

# Securely configures all 6 macOS Developer ID & Apple Notarization GitHub Actions secrets
# without writing unencrypted secrets to disk or echoing credentials to logs.

REPO="${1:-superskiller/skillpass-space}"
IDENTITY="Developer ID Application: SuperSkiller.com Zartkoruen Mukodo Reszvenytarsasag (NQG7CKDZK9)"
TEAM_ID="NQG7CKDZK9"
KEYCHAIN_DB="$HOME/Library/Keychains/login.keychain-db"

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI ('gh') is required." >&2
  exit 1
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: GitHub CLI is not authenticated. Run 'gh auth login' first." >&2
  exit 1
fi
if ! security find-identity -v -p codesigning "$KEYCHAIN_DB" | grep -Fq "$IDENTITY"; then
  echo "ERROR: Signing identity not found in login keychain:" >&2
  echo "  $IDENTITY" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
TMP_P12="$TMP_DIR/skillpass-devid.p12"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

P12_PASS="$(openssl rand -base64 24 | tr -d '\n')"

echo "1/4 Exportálom a Developer ID tanúsítványt + privát kulcsot a Keychainből..."
echo "    (A macOS felugrik egy jelszó-/engedélykéréssel a Kulcskarikához.)"
security export \
  -k "$KEYCHAIN_DB" \
  -t identities \
  -f pkcs12 \
  -P "$P12_PASS" \
  -o "$TMP_P12"

if [ ! -s "$TMP_P12" ]; then
  echo "ERROR: Empty .p12 exported; ensure both the Developer ID certificate and private key are exportable." >&2
  exit 1
fi

echo ""
echo "2/4 Add meg az Apple Developer fiókodat és az App-Specific Passwordot"
echo "    (Létrehozás: https://account.apple.com -> Sign-In and Security -> App-Specific Passwords)"
printf "    Apple ID email: "
read -r APPLE_ID_INPUT
APPLE_ID_INPUT="$(printf '%s' "$APPLE_ID_INPUT" | xargs)"
if [ -z "$APPLE_ID_INPUT" ]; then
  echo "ERROR: Apple ID cannot be empty." >&2
  exit 1
fi

printf "    App-Specific Password (rejtett bevitel): "
read -rs APPLE_APP_PASS
echo ""
APPLE_APP_PASS="$(printf '%s' "$APPLE_APP_PASS" | xargs)"
if [ -z "$APPLE_APP_PASS" ]; then
  echo "ERROR: App-Specific Password cannot be empty." >&2
  exit 1
fi
if ! printf '%s' "$APPLE_APP_PASS" | grep -Eq '^[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4}$'; then
  echo "WARNING: A megadott jelszó NEM xxxx-xxxx-xxxx-xxxx formátumú (19 karakter kötőjelekkel)." >&2
  echo "         A normál Apple ID jelszó NEM működik notarytool-lal; a https://account.apple.com" >&2
  echo "         oldalon (Sign-In and Security -> App-Specific Passwords) kell újat generálni." >&2
fi

echo ""
echo "3/4 Ellenőrzöm a notarizációs hozzáférést az Apple szerverén (xcrun notarytool)..."
if ! NOTARY_OUT="$(xcrun notarytool history \
  --apple-id "$APPLE_ID_INPUT" \
  --password "$APPLE_APP_PASS" \
  --team-id "$TEAM_ID" 2>&1)"; then
  echo "ERROR: Apple notarization credential check failed for team $TEAM_ID." >&2
  echo "--- Apple notarytool válasza ---" >&2
  printf '%s\n' "$NOTARY_OUT" >&2
  echo "--------------------------------" >&2
  echo "Tippek:" >&2
  echo "  1) Győződj meg róla, hogy App-Specific Passwordot (xxxx-xxxx-xxxx-xxxx) adtál meg, nem normál jelszót." >&2
  echo "  2) Ha új szerződés/licenc van a https://developer.apple.com/account oldalon, fogadd el." >&2
  exit 1
fi
echo "    Apple Notary Service hitelesítés SIKERES!"

echo ""
echo "4/4 Feltöltöm a 6 secretet ide: $REPO ..."
base64 -i "$TMP_P12" | tr -d '\n' | gh secret set APPLE_CERTIFICATE -R "$REPO"
printf '%s' "$P12_PASS" | gh secret set APPLE_CERTIFICATE_PASSWORD -R "$REPO"
printf '%s' "$IDENTITY" | gh secret set APPLE_SIGNING_IDENTITY -R "$REPO"
printf '%s' "$TEAM_ID" | gh secret set APPLE_TEAM_ID -R "$REPO"
printf '%s' "$APPLE_ID_INPUT" | gh secret set APPLE_ID -R "$REPO"
printf '%s' "$APPLE_APP_PASS" | gh secret set APPLE_PASSWORD -R "$REPO"

echo ""
echo "KÉSZ! Jelenlegi secretek ($REPO):"
gh secret list -R "$REPO"
echo ""
echo "Következő lépés a notarizált kiadáshoz:"
echo "  git -C SkillPass push superskiller main"
echo "  git -C SkillPass tag v2.10.0 && git -C SkillPass push superskiller v2.10.0"
