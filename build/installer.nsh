; Extra installer steps for electron-builder's NSIS target.
; Registers Moon Reader as a PDF handler exactly like the old setup wizard did (same keys, same ProgID "MoonReader.pdf"),
; so an existing "default app" choice keeps working after upgrading. Per-user install => SHCTX is HKCU, no admin rights.
; Windows still requires the person to confirm the default-app choice themselves (Settings > Default apps).

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\MoonReader.pdf" "" "PDF document (Moon Reader)"
  WriteRegStr SHCTX "Software\Classes\MoonReader.pdf\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\MoonReader.pdf\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "Moon Reader"
  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".pdf" ""

  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "MoonReader.pdf" ""

  ; Capabilities + RegisteredApplications: what Windows looks at to list Moon Reader on Settings > Default apps
  WriteRegStr SHCTX "Software\MoonReader\Capabilities" "ApplicationName" "Moon Reader"
  WriteRegStr SHCTX "Software\MoonReader\Capabilities" "ApplicationDescription" "A fast PDF reader with highlighting, drawing and notes."
  WriteRegStr SHCTX "Software\MoonReader\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\MoonReader\Capabilities\FileAssociations" ".pdf" "MoonReader.pdf"
  WriteRegStr SHCTX "Software\RegisteredApplications" "MoonReader" "Software\MoonReader\Capabilities"

  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\MoonReader.pdf"
  DeleteRegKey SHCTX "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "MoonReader.pdf"
  DeleteRegKey SHCTX "Software\MoonReader"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "MoonReader"
  System::Call 'shell32.dll::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ; user data (%APPDATA%\PDFViewer: library, settings, recovery copies, logs) is deliberately left alone
!macroend
