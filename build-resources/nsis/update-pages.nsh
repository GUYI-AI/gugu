# @@@update-without-clicks - "Restart and update" already is the user's confirmation. The visible installer is kept
# for its progress page; the two assisted-installer pages that wait for a click are skipped when --updated is passed.
# Without --updated (first install, or running the installer by hand) every page is shown as before.

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    # The page already has the mode of the installation being updated selected. Press its Next button once the page
    # is up: elevation for an "all users" install, and what it reports when that fails, stay the page's own.
    # Posted, not sent: the page's controls do not exist yet. If the post fails, the page waits for the user.
    ${If} ${isUpdated}
      System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_COMMAND}, p 1, p 0)'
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
