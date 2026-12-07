@echo off
rem setup.cmd - entry point for the cc-connect Feishu bundle. Needs no Node installed:
rem   setup.cmd                 install (same as: node install.mjs)
rem   setup.cmd --dry-run       read-only self-check
rem   setup.cmd list            list your enabled Feishu bots (same as: node console.mjs list)
rem   setup.cmd use APP_ID      fetch that bot's credentials (same as: node console.mjs use APP_ID)
rem   setup.cmd logout          forget the Feishu console login
rem Any other arguments are passed through to install.mjs (--app-pending, --new-bot, --mode default, ...).
rem Node resolution lives in setup-node.ps1 (a for /f set cannot hold redirection or pipe characters, so nothing
rem clever is done here): private copy in %USERPROFILE%\.cc-connect\node, else the bundled zip in bin\, else a
rem system Node.js 22+ on PATH. The system Node installation and PATH are never modified.
rem ASCII only: cmd.exe reads batch files in the OEM code page.
setlocal EnableExtensions
set "BUNDLE=%~dp0"
set "NODEEXE="
for /f "usebackq delims=" %%p in (`powershell -NoProfile -ExecutionPolicy Bypass -File "%BUNDLE%setup-node.ps1"`) do set "NODEEXE=%%p"
if not defined NODEEXE (
  echo [setup] ERROR: Node.js 22 or newer is required and no bundled copy is available.
  echo          Install the Node.js 22 LTS from https://nodejs.org/ and run setup.cmd again.
  exit /b 3
)

set "SCRIPT=install.mjs"
if /i "%~1"=="list"   set "SCRIPT=console.mjs"
if /i "%~1"=="use"    set "SCRIPT=console.mjs"
if /i "%~1"=="logout" set "SCRIPT=console.mjs"

"%NODEEXE%" "%BUNDLE%%SCRIPT%" %*
exit /b %ERRORLEVEL%
