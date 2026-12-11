/**
 * electron-builder settings for the Windows installer (spec Section 9):
 *  - per-machine install in C:\Program Files\IronicXsoft\QRMenu (build/installer.nsh)
 *  - data in C:\ProgramData\IronicXsoft\QRMenu, never touched by update or uninstall
 *  - firewall rule for ports 80 and 8080, Private networks only (build/installer.nsh)
 * Build: npm run dist:win (on Windows, or the GitHub Actions workflow qrmenu-windows.yml)
 */
const electronVersion = require('electron/package.json').version;

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.ironicxsoft.qrmenu',
  productName: 'IronicXsoft QR Menu',
  copyright: 'Copyright (c) IronicXsoft',
  electronVersion,
  directories: { app: 'app', output: 'release', buildResources: 'build' },
  // plain files (no asar): the server runs in the bundled Node runtime (app/runtime), which reads
  // the web app, fonts and native modules from disk. The native modules are normal Node builds,
  // so they are NOT rebuilt for Electron.
  asar: false,
  npmRebuild: false,
  buildDependenciesFromSource: false,
  files: ['**/*'],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.ico',
    executableName: 'QRMenuServer',
    // set version info and icon in the .exe (needs Windows, or wine on Linux)
    signAndEditExecutable: process.platform === 'win32',
  },
  nsis: {
    oneClick: false,
    perMachine: true,
    allowElevation: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'IronicXsoft QR Menu',
    menuCategory: 'IronicXsoft',
    runAfterFinish: true,
    deleteAppDataOnUninstall: false,
    include: 'build/installer.nsh',
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    artifactName: 'IronicXsoft-QRMenu-Setup-${version}.exe',
    uninstallDisplayName: 'IronicXsoft QR Menu ${version}',
  },
  linux: { target: ['dir'], icon: 'build/icon.png', category: 'Office', executableName: 'qrmenu-server' },
};
