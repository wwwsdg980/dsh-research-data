@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Run the installed DeepSeek Harness in a separate web profile.
chcp 65001 >nul
set "DSHCLI=%DSH_RESEARCH_CLI%"
if not defined DSHCLI if defined DSH_RESEARCH_INSTALL set "DSHCLI=%DSH_RESEARCH_INSTALL%\resources\runtime\cli\bin\dsh.cmd"
if not defined DSHCLI for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\1bf39983-50d0-5fe0-9ef4-cece76f67c5e" /v InstallLocation 2^>nul') do if /i "%%A"=="REG_SZ" set "DSHCLI=%%B\resources\runtime\cli\bin\dsh.cmd"
if not exist "%DSHCLI%" set "DSHCLI=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
if not exist "%DSHCLI%" set "DSHCLI=%ProgramFiles%\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
if not exist "%DSHCLI%" set "DSHCLI=D:\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
if not exist "%DSHCLI%" for %%G in (dsh.cmd) do set "DSHCLI=%%~$PATH:G"
if not exist "%DSHCLI%" (
  echo Cannot find dsh.cmd. Set DSH_RESEARCH_CLI to the full path of the official launcher.
  goto fail
)
for %%G in ("%~dp0.") do set "PLUGIN=%%~fG"
if not exist "%PLUGIN%\client.js" goto fail
if not defined DSH_RESEARCH_PYTHON if exist "%PLUGIN%\.venv\Scripts\python.exe" set "DSH_RESEARCH_PYTHON=%PLUGIN%\.venv\Scripts\python.exe"
if not defined DSH_RESEARCH_HOME set "DSH_RESEARCH_HOME=%LOCALAPPDATA%\ResearchAgent\DataCheck-v01"
set "DSH_HOME=%DSH_RESEARCH_HOME%"
set "NO_UPDATE_NOTIFIER=1"
set "npm_config_update_notifier=false"
set "npm_config_offline=true"
if not exist "%DSH_HOME%" mkdir "%DSH_HOME%"
if not exist "%DSH_HOME%" goto fail
pushd "%DSH_HOME%" || goto fail
echo Setting up local Imaging Dataset Inventory demo...
call "%DSHCLI%" plugin --profile web add "%PLUGIN%"
if errorlevel 1 goto failedpop
if /i "%~1"=="--verify" (
  call "%DSHCLI%" web --dump-config | findstr /C:"name: dsh-research-data"
  if errorlevel 1 goto failedpop
  popd
  exit /b 0
)
echo Opening local DeepSeek Harness. Keep this window open during review.
echo Press Ctrl+C to stop. No model account required for the demo.
call "%DSHCLI%" web --host 127.0.0.1 --port 0
if errorlevel 1 goto failedpop
popd
exit /b 0
:failedpop
popd
:fail
echo Setup failed. Please check README.md.
if /i not "%~1"=="--verify" pause
exit /b 1
