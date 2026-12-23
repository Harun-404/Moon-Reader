; Extra installer steps for electron-builder's NSIS target.
; Registers Noor Read as a PDF handler exactly like the old setup wizard did (same keys, ProgID "NoorRead.pdf"),
; Keys from earlier versions are removed by the old uninstaller during an upgrade. Per-user install => SHCTX is HKCU, no admin rights.
; Windows still requires the person to confirm the default-app choice themselves (Settings > Default apps).

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\NoorRead.pdf" "" "PDF document (Noor Read)"
  WriteRegStr SHCTX "Software\Classes\NoorRead.pdf\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\NoorRead.pdf\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "Noor Read"
  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".pdf" ""

  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "NoorRead.pdf" ""

  ; Capabilities + RegisteredApplications: what Windows looks at to list Noor Read on Settings > Default apps
  WriteRegStr SHCTX "Software\NoorRead\Capabilities" "ApplicationName" "Noor Read"
  WriteRegStr SHCTX "Software\NoorRead\Capabilities" "ApplicationDescription" "A fast PDF reader with highlighting, drawing and notes."
  WriteRegStr SHCTX "Software\NoorRead\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\NoorRead\Capabilities\FileAssociations" ".pdf" "NoorRead.pdf"
  WriteRegStr SHCTX "Software\RegisteredApplications" "NoorRead" "Software\NoorRead\Capabilities"

  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\NoorRead.pdf"
  DeleteRegKey SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "NoorRead.pdf"
  DeleteRegKey SHCTX "Software\NoorRead"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "NoorRead"
  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ; user data (%APPDATA%\PDFViewer: library, settings, recovery copies, logs) is deliberately left alone
!macroend
