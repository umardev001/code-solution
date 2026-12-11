; IronicXsoft QR Menu: extra installer steps (spec Section 9), included by electron-builder.
;  1. program in C:\Program Files\IronicXsoft\QRMenu (the user can still change it)
;  2. data in C:\ProgramData\IronicXsoft\QRMenu, writable by the Windows account that runs the
;     tray app, and never deleted (not on update, not on uninstall)
;  3. Windows Firewall: phones may reach ports 80 and 8080, on Private networks only
;  4. update = run the new installer over the old one; the server makes a backup itself
;     before it opens the data with the new version

!define QRMENU_RULE "IronicXsoft QR Menu"

!macro preInit
  ; default install folder, unless an earlier install chose another one
  SetRegView 64
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $0 "" 0 +3
    WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\IronicXsoft\QRMenu"
    WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\IronicXsoft\QRMenu"
  SetRegView 32
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $0 "" 0 +3
    WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\IronicXsoft\QRMenu"
    WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\IronicXsoft\QRMenu"
!macroend

!macro customInstall
  ; --- data folder (BUILTIN\Users = S-1-5-32-545, works in every Windows language) ---
  ReadEnvStr $1 ProgramData
  StrCmp $1 "" 0 +2
    StrCpy $1 "C:\ProgramData"
  CreateDirectory "$1\IronicXsoft\QRMenu"
  CreateDirectory "$1\IronicXsoft\QRMenu\data"
  CreateDirectory "$1\IronicXsoft\QRMenu\logs"
  nsExec::ExecToLog 'icacls "$1\IronicXsoft\QRMenu" /grant *S-1-5-32-545:(OI)(CI)M /T /C /Q'
  Pop $0

  ; --- firewall: replace old rules, then allow the ports and the server program, Private only ---
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${QRMENU_RULE}"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${QRMENU_RULE}" dir=in action=allow protocol=TCP localport=80,8080 profile=private description="Phones on the restaurant WiFi open the QR Menu"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${QRMENU_RULE}" dir=in action=allow program="$INSTDIR\resources\app\runtime\qrmenu-node.exe" profile=private'
  Pop $0
  ; no "allow on public networks?" popup: on a Public network the app explains how to make it Private
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${QRMENU_RULE}" dir=in action=block program="$INSTDIR\resources\app\runtime\qrmenu-node.exe" profile=public'
  Pop $0
!macroend

!macro customUnInstall
  ; an update runs the old uninstaller first: keep the rules then, the new installer replaces them
  ${ifNot} ${isUpdated}
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${QRMENU_RULE}"'
    Pop $0
    ; stop starting with Windows (the tray app set this for the user who ran it)
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.ironicxsoft.qrmenu"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IronicXsoft QR Menu"
  ${endIf}
  ; C:\ProgramData\IronicXsoft\QRMenu (menu, orders, bills, backups) is kept on purpose
!macroend
