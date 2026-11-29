Unicode True
Name "Invexiqs WMS Preview"
OutFile "${OUTPUT}"
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
InstallDir "$LOCALAPPDATA\Programs\Invexiqs WMS Preview"
RequestExecutionLevel user
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "Invexiqs WMS Preview"
VIAddVersionKey "CompanyName" "Invexiqs"
VIAddVersionKey "FileDescription" "Invexiqs WMS Windows Launcher Installer"
VIAddVersionKey "FileVersion" "0.1.0"
VIAddVersionKey "LegalCopyright" "Invexiqs"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\InvexiqsWMSPreview"

Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /oname=Invexiqs-WMS.exe "${LAUNCHER}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\Invexiqs WMS Preview.lnk" "$INSTDIR\Invexiqs-WMS.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Invexiqs WMS Preview"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Invexiqs"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Invexiqs-WMS.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\Invexiqs WMS Preview.lnk"
  Delete "$INSTDIR\Invexiqs-WMS.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
SectionEnd
