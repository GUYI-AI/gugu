!include "${BUILD_RESOURCES_DIR}\nsis\zip-transaction.nsh"

!macro customInit
  # Older clients invoke the new installer with --stage before the user confirms installation.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--stage" $R1
  ${IfNot} ${Errors}
    SetErrorLevel 1
    Quit
  ${EndIf}
  ClearErrors
  ${If} ${isUpdated}
    SetSilent normal # older clients also pass /S when the user confirms the update
  ${EndIf}
  # #2482: v0.1.0's uninstaller exits with code 2 when electron-builder copies it to
  # $PLUGINSDIR and appends /KEEP_APP_DATA, --updated, and _?=<install dir>. Running
  # that legacy uninstaller in place with its supported arguments succeeds. Remove
  # only this known-bad version here; after success the normal upgrade path sees no
  # old uninstall registry entry. Any failure is left for electron-builder's normal
  # retry/error handling instead of being hidden.
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ${If} $R0 == "0.1.0"
    ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    ${If} $R0 != ""
      ExecWait '$R0 /S' $R1
    ${EndIf}
  ${EndIf}
!macroend

# The per-user distributor wrapper leaves exactly one <display name>.ico outside
# the installation tree. Resolve it before taking the shortcut snapshots and
# before the first registry write. Upgrades run this same stock installer.
!macro customInstallAppearance
  Var /GLOBAL guguLinkName
  Var /GLOBAL guguDisplayName
  Var /GLOBAL guguDisplayIcon
  Var /GLOBAL guguLinkIcon
  StrCpy $guguLinkName "${SHORTCUT_NAME}"
  StrCpy $guguDisplayName "${UNINSTALL_DISPLAY_NAME}"
  StrCpy $guguLinkIcon "$appExe"
  !ifdef UNINSTALLER_ICON
    StrCpy $guguDisplayIcon "$INSTDIR\uninstallerIcon.ico"
  !else
    StrCpy $guguDisplayIcon "$appExe,0"
  !endif
  ${If} $installMode != "all"
    FindFirst $R0 $R1 "$LOCALAPPDATA\gugu-partner\*.ico"
    ${If} $R1 != ""
      FindNext $R0 $R2
      FindClose $R0
      ${If} $R2 != ""
        Abort "Multiple distributor icons in $LOCALAPPDATA\gugu-partner"
      ${EndIf}
      StrCpy $guguLinkName $R1 -4
      StrCpy $guguDisplayName $guguLinkName
      StrCpy $guguLinkIcon "$LOCALAPPDATA\gugu-partner\$R1"
      StrCpy $guguDisplayIcon $guguLinkIcon
    ${EndIf}
    ClearErrors
  ${EndIf}
  !define /redef SHORTCUT_NAME "$guguLinkName"
  !define /redef UNINSTALL_DISPLAY_NAME "$guguDisplayName"
  !define INSTALL_DISPLAY_ICON "$guguDisplayIcon"
  !define INSTALL_LINK_ICON "$guguLinkIcon"
!macroend

# The stock uninstaller removes both shortcuts by their registered name.
# Remove an unconsumed server hint even if this installation had no custom icon. Keep both on an update.
!macro customUnInstall
  ${IfNot} ${isUpdated}
  ${AndIf} $installMode != "all"
    Delete "$LOCALAPPDATA\gugu-partner\server.txt"
    FindFirst $R0 $R1 "$LOCALAPPDATA\gugu-partner\*.ico"
    ${If} $R1 != ""
      FindClose $R0
      ${If} $R1 == "$oldShortcutName.ico"
        Delete "$LOCALAPPDATA\gugu-partner\$R1"
      ${EndIf}
    ${EndIf}
    RMDir "$LOCALAPPDATA\gugu-partner"
    ClearErrors
  ${EndIf}
!macroend
