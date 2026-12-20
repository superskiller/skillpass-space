!macro NSIS_HOOK_PREINSTALL
  ; OS compatibility gate: require Windows 10 (1809+) or Windows 11 (CurrentMajorVersionNumber >= 10)
  ClearErrors
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentMajorVersionNumber"
  IfErrors _sp_pre_legacy_os
  IntCmp $0 10 _sp_pre_os_ok _sp_pre_legacy_os _sp_pre_os_ok
  _sp_pre_legacy_os:
    IfSilent +2
      MessageBox MB_ICONSTOP|MB_OK "SkillPass Space requires Windows 10 (1809+) or Windows 11.$\r$\nFor Windows 7 / 8.1 PCs, open the SkillPass Web/LAN Client in Chrome/Firefox (https://skillpass.space)."
    SetErrorLevel 2
    Abort
  _sp_pre_os_ok:
  ; Interactive-only WebView2 Evergreen Runtime check (keeps webviewInstallMode=skip for silent Microsoft Store validation)
  IfSilent _sp_pre_wv2_done
    ClearErrors
    ReadRegStr $1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $1 "" 0 _sp_pre_wv2_done
    ReadRegStr $1 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $1 "" 0 _sp_pre_wv2_done
    ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $1 "" 0 _sp_pre_wv2_done
    MessageBox MB_ICONINFORMATION|MB_OK "Microsoft Edge WebView2 Runtime is required to run SkillPass Space on Windows 10.$\r$\nPlease install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 after setup completes."
  _sp_pre_wv2_done:
  ; Stop running SkillPass Space instances before replacing binaries (prevents os error 32 & multi-user lockouts)
  nsExec::ExecToStack 'taskkill /IM "${MAINBINARYNAME}.exe" /F'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill /IM "skillpass-space.exe" /F'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill /IM "filepass-commander-tauri.exe" /F'
  Pop $0
  Pop $1
  Sleep 800
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\filepass-commander-tauri.exe"
  ; Remove any stale per-user (HKCU) uninstall registration from legacy builds so Apps & Features shows only the updated HKLM version
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\SkillPass Space"
  ; Machine-wide URL protocol & CopyPass Explorer context menu registrations (HKLM for perMachine / Microsoft Store validation)
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop" "" "URL:SkillPass Space Protocol"
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass" "" "Send to CopyPass (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass "%1"'
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass" "" "Send to CopyPass (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass "%1"'
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass" "" "Set CopyPass destination folder (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass-dest "%V"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Stop SkillPass Space across all user sessions (requires elevated perMachine uninstaller)
  ; Prevents Tauri's CheckIfAppIsRunning "Insufficient permissions to close" when Fast User Switching is active.
  nsExec::ExecToStack 'taskkill /IM "${MAINBINARYNAME}.exe" /F'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill /IM "skillpass-space.exe" /F'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill /IM "filepass-commander-tauri.exe" /F'
  Pop $0
  Pop $1
  Sleep 800
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\filepass-commander-tauri.exe"
  ; Clean machine-wide (HKLM) registrations
  DeleteRegKey HKLM "Software\Classes\space.skillpass.desktop"
  DeleteRegKey HKLM "Software\Classes\*\shell\SkillPassCopyPass"
  DeleteRegKey HKLM "Software\Classes\Directory\shell\SkillPassCopyPass"
  DeleteRegKey HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass"
  ; Clean any legacy per-user (HKCU) registrations from v2.9.x currentUser installs
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SkillPass Space"
  DeleteRegKey HKCU "Software\Classes\space.skillpass.desktop"
  DeleteRegKey HKCU "Software\Classes\*\shell\SkillPassCopyPass"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\SkillPassCopyPass"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\SkillPassCopyPass"
!macroend
