!macro customInstall
  DetailPrint "Installing VB-CABLE virtual audio driver (if needed)..."
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\install-vbcable.ps1"'
  Pop $0
  DetailPrint "VB-CABLE setup result: $0"
  StrCmp $0 "10" 0 +2
    SetRebootFlag true
!macroend
