#!/usr/bin/env sh
set -eu

PURGE=0
for arg in "$@"; do
  case "${arg}" in
    --purge)
      PURGE=1
      ;;
  esac
done

OS="$(uname -s)"

case "${OS}" in
  Darwin)
    echo ">>> Stopping SkillPass Space..."
    pkill -f "SkillPass Space.app" >/dev/null 2>&1 || true
    sleep 1

    PLIST_PATH="${HOME}/Library/LaunchAgents/space.skillpass.desktop.plist"
    if [ -f "${PLIST_PATH}" ]; then
      echo ">>> Removing LaunchAgent..."
      launchctl bootout "gui/$(id -u)" "${PLIST_PATH}" >/dev/null 2>&1 || true
      rm -f "${PLIST_PATH}"
    fi

    for APP_PATH in "/Applications/SkillPass Space.app" "${HOME}/Applications/SkillPass Space.app"; do
      if [ -d "${APP_PATH}" ]; then
        echo ">>> Removing ${APP_PATH}..."
        rm -rf "${APP_PATH}"
      fi
    done

    if [ "${PURGE}" -eq 1 ]; then
      echo ">>> Purging application support & cache directories..."
      rm -rf \
        "${HOME}/Library/Application Support/space.skillpass.desktop" \
        "${HOME}/Library/Caches/space.skillpass.desktop" \
        "${HOME}/Library/Preferences/space.skillpass.desktop.plist" \
        "${HOME}/Library/WebKit/space.skillpass.desktop"
    fi

    echo ""
    echo "=========================================================="
    echo " SkillPass Space uninstalled."
    if [ "${PURGE}" -eq 0 ]; then
      echo " Synced files & config were preserved."
      echo " To also wipe app caches/settings, run with --purge:"
      echo "   curl -fsSL https://raw.githubusercontent.com/superskiller/skillpass-space/main/uninstall.sh | sh -s -- --purge"
    fi
    echo "=========================================================="
    ;;

  Linux)
    echo ">>> Stopping SkillPass Space..."
    pkill -f "skillpass-space" >/dev/null 2>&1 || true
    sleep 1

    rm -f \
      "${HOME}/.local/bin/skillpass-space.AppImage" \
      "${HOME}/.local/bin/skillpass-space" \
      "${HOME}/.local/share/applications/skillpass-space.desktop" \
      "${HOME}/.config/autostart/skillpass-space.desktop"

    if [ "${PURGE}" -eq 1 ]; then
      echo ">>> Purging config & data directories..."
      rm -rf \
        "${HOME}/.config/space.skillpass.desktop" \
        "${HOME}/.local/share/space.skillpass.desktop" \
        "${HOME}/.cache/space.skillpass.desktop"
    fi

    echo ""
    echo "=========================================================="
    echo " SkillPass Space uninstalled."
    if [ "${PURGE}" -eq 0 ]; then
      echo " Synced files & config were preserved (use --purge to remove app config)."
    fi
    echo "=========================================================="
    ;;

  MINGW*|MSYS*|CYGWIN*)
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/superskiller/skillpass-space/main/uninstall.ps1 | iex"
    ;;

  *)
    echo "Unsupported OS: ${OS}" >&2
    exit 1
    ;;
esac
