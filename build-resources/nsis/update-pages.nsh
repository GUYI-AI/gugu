# @@@update-without-clicks - "Restart and update" already is the user's confirmation. The visible installer is kept
# for its progress page; the two assisted-installer pages that wait for a click are skipped when --updated is passed.
# Without --updated (first install, or running the installer by hand) every page is shown as before.

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    # Keep the mode of the installation being updated. initMultiUser has already read it from the registry.
    ${If} ${isUpdated}
      ${If} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${Else}
        StrCpy $isForceCurrentInstall "1"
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

  Function guguFinishPagePre
    ${If} ${isUpdated}
      ${If} ${isForceRun}
        Call guguStartApp
      ${EndIf}
      Abort
    ${EndIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION guguStartApp
  !define MUI_PAGE_CUSTOMFUNCTION_PRE guguFinishPagePre
  !insertmacro MUI_PAGE_FINISH
!macroend
