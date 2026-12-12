!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\filepass-commander-tauri.exe"
  ; Machine-wide URL protocol & CopyPass Explorer context menu registrations (HKLM for perMachine / Microsoft Store validation)
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop" "" "URL:SkillPass Space Protocol"
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\space.skillpass.desktop\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass" "" "Küldés CopyPass-be (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\*\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass "%1"'
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass" "" "Küldés CopyPass-be (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\Directory\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass "%1"'
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass" "" "CopyPass célmappa beállítása (SkillPass Space)"
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKLM "Software\Classes\Directory\Background\shell\SkillPassCopyPass\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --copypass-dest "%V"'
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
