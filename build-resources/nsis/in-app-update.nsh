# In-app updates run this installer as `--updated --force-run` without /S (customInit
# also clears /S): the progress window stays visible, but nothing waits for a click.
# Stock assisted installers skip only the license and directory pages on --updated;
# the install-mode page ("Choose Installation Options") and the Finish page still
# wait for the user, and --force-run relaunches the app only from a silent install.
!ifndef BUILD_UNINSTALLER

# Keep the existing installation's mode: initMultiUser already set $installMode from
# it, which is also the page's default choice. The forced modes then read the
# registered InstallLocation exactly as pressing Next would.
!macro customInstallMode
  ${If} ${isUpdated}
    ${If} $installMode == "all"
      StrCpy $isForceMachineInstall "1"
    ${Else}
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  ${EndIf}
!macroend

# The stock Finish page with its "Run" checkbox, except that an update relaunches the
# app and closes instead of showing it.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function guguFinishPagePre
    ${If} ${isUpdated}
      HideWindow
      Call StartApp
      Abort
    ${EndIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE guguFinishPagePre
  !insertmacro MUI_PAGE_FINISH
!macroend

!endif
