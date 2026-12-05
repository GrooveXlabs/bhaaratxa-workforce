@ECHO OFF
SETLOCAL
SET "BW_CLI="
SET "BW_ELECTRON="
IF EXIST "%~dp0..\cli\index.js" IF EXIST "%~dp0..\..\Bhaaratxa Workforce.exe" (
  SET "BW_CLI=%~dp0..\cli\index.js"
  SET "BW_ELECTRON=%~dp0..\..\Bhaaratxa Workforce.exe"
)
IF DEFINED BW_ELECTRON (
  SET "ELECTRON_RUN_AS_NODE=1"
  "%BW_ELECTRON%" "%BW_CLI%" %*
  EXIT /B %ERRORLEVEL%
)
IF EXIST "%~dp0index.js" SET "BW_CLI=%~dp0index.js"
IF NOT DEFINED BW_CLI IF EXIST "%~dp0..\cli\index.js" SET "BW_CLI=%~dp0..\cli\index.js"
IF NOT DEFINED BW_CLI IF EXIST "%~dp0..\out\cli\index.js" SET "BW_CLI=%~dp0..\out\cli\index.js"
IF NOT DEFINED BW_CLI (
  ECHO Bhaaratxa Workforce CLI entry point not found. Run "npm run build:cli" first. 1>&2
  EXIT /B 1
)
node "%BW_CLI%" %*
EXIT /B %ERRORLEVEL%
