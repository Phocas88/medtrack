Unicode True
Name "Invexiqs WMS Preview"
OutFile "${OUTPUT}"
Icon "${APP_ICON}"
RequestExecutionLevel user
SilentInstall silent
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "Invexiqs WMS Preview"
VIAddVersionKey "CompanyName" "Invexiqs"
VIAddVersionKey "FileDescription" "Invexiqs WMS Windows Launcher"
VIAddVersionKey "FileVersion" "0.1.0"
VIAddVersionKey "LegalCopyright" "Invexiqs"

Section
  IfFileExists "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe" edge32
  IfFileExists "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe" edge64
  Goto browser

  edge32:
    StrCpy $0 "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
    Goto edge
  edge64:
    StrCpy $0 "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
  edge:
    ClearErrors
    ExecShell "open" "$0" '--app="${WORKSPACE_URL}"'
    IfErrors browser done
  browser:
    ExecShell "open" "${WORKSPACE_URL}"
  done:
SectionEnd
