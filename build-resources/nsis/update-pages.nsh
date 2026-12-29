# @@@update-without-clicks - "Restart and update" already is the user's confirmation. The visible installer is kept
# for its progress page; the two assisted-installer pages that wait for a click are skipped when --updated is passed.
# Without --updated (first install, or running the installer by hand) every page is shown as before.

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${If} ${isUpdated}
      # Which installation to update: the one the app says it runs from. Released apps do not say, so then only a
      # single installation is unambiguous; with both "only me" and "all users" present the user picks.
      ReadEnvStr $R0 "GUGU_UPDATE_FROM"
      StrCpy $R1 ""
      ${If} $R0 != ""
      ${AndIf} $R0 == $perMachineInstallationFolder
        StrCpy $installMode "all"
        StrCpy $R1 "next"
      ${ElseIf} $R0 != ""
      ${AndIf} $R0 == $perUserInstallationFolder
        StrCpy $installMode "CurrentUser"
        StrCpy $R1 "next"
      ${ElseIf} $hasPerUserInstallation != "1"
      ${OrIf} $hasPerMachineInstallation != "1"
        StrCpy $R1 "next"
      ${EndIf}
      # Press the page's own Next once it is up, so elevation for "all users" and what it reports when that fails
      # stay the page's own. Posted, not sent: its controls do not exist yet. If the post fails, the page waits.
      ${If} $R1 == "next"
        System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 1, p 0)'
      ${EndIf}
    ${EndIf}
  !endif
!macroend

# The template only relaunches silent assisted installs; a visible one relaunches from the finish page's button.
!macro customFinishPage
  Function guguStartApp
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  # The finish page is skipped only when the app did start. Otherwise it stays, with its "Run" box to start it.
  Function guguFinishPagePre
    ${If} ${isUpdated}
    ${AndIf} ${isForceRun}
      Call guguStartApp
      ${If} $0 == "ok"
      ${OrIf} $0 == "fallback"
        Abort
      ${EndIf}
    ${EndIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION guguStartApp
  !define MUI_PAGE_CUSTOMFUNCTION_PRE guguFinishPagePre
  !insertmacro MUI_PAGE_FINISH
!macroend
