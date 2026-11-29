# Install Kip on Windows. Nothing else needs to be installed first: this brings
# its own copy of Node.js and doesn't need git. Open PowerShell and run:
#
#   irm https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.ps1 | iex
#
# What it does:
#   1. Downloads Node.js from nodejs.org into %LOCALAPPDATA%\Kip\node and checks its checksum.
#   2. Downloads Kip into %LOCALAPPDATA%\Kip\app and installs what it needs.
#   3. Adds a `kip` command, Start menu shortcuts, and a folder %USERPROFILE%\Kip
#      for your settings and documents.
# No administrator rights are needed. To remove Kip, delete %LOCALAPPDATA%\Kip,
# %USERPROFILE%\Kip and the two Kip shortcuts in the Start menu.
#
# Settings: $env:KIP_VERSION (default main), $env:KIP_DIR, $env:KIP_HOME,
# $env:KIP_SOURCE (a .zip of Kip to install instead of downloading one).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # makes downloads much faster
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$NodeMajor = 24
$KipVersion = if ($env:KIP_VERSION) { $env:KIP_VERSION } else { 'main' }
$KipDir = if ($env:KIP_DIR) { $env:KIP_DIR } else { Join-Path $env:LOCALAPPDATA 'Kip' }
$KipHome = if ($env:KIP_HOME) { $env:KIP_HOME } else { Join-Path $env:USERPROFILE 'Kip' }

function Fail($msg) { Write-Host "`nKip could not be installed: $msg" -ForegroundColor Red; exit 1 }

$arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'ARM64' { 'arm64' } 'AMD64' { 'x64' } default { Fail "this computer's processor ($env:PROCESSOR_ARCHITECTURE) isn't supported." } }
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("kip-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  Write-Host "`nInstalling Kip. This takes a minute or two.`n"

  # ---- 1. Node.js ----
  $base = "https://nodejs.org/dist/latest-v$NodeMajor.x"
  try { $sums = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing).Content } catch { Fail "couldn't reach nodejs.org. Check the internet connection." }
  $line = ($sums -split "`n") | Where-Object { $_ -match "  (node-v[\d.]+-win-$arch\.zip)$" } | Select-Object -First 1
  if (-not $line) { Fail "nodejs.org has no Node.js for win-$arch." }
  $want, $file = ($line.Trim() -split '\s+')
  $nodeDir = Join-Path $KipDir 'node'
  $marker = Join-Path $nodeDir '.from'
  if ((Test-Path (Join-Path $nodeDir 'node.exe')) -and (Test-Path $marker) -and ((Get-Content $marker -Raw).Trim() -eq $file)) {
    Write-Host "  Node.js is already here ($($file -replace '\.zip$',''))."
  } else {
    Write-Host "  Downloading $($file -replace '\.zip$','')..."
    $zip = Join-Path $tmp $file
    Invoke-WebRequest "$base/$file" -OutFile $zip -UseBasicParsing
    if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $want.ToLower()) { Fail "the Node.js download didn't match its checksum, so it wasn't used." }
    Expand-Archive $zip -DestinationPath (Join-Path $tmp 'node') -Force
    New-Item -ItemType Directory -Force -Path $KipDir | Out-Null
    if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
    Move-Item (Get-ChildItem (Join-Path $tmp 'node') | Select-Object -First 1).FullName $nodeDir
    Set-Content $marker $file
  }
  $env:Path = "$nodeDir;$env:Path"

  # ---- 2. Kip ----
  if ($env:KIP_SOURCE) { Write-Host "  Using Kip from $($env:KIP_SOURCE)..." } else { Write-Host "  Downloading Kip ($KipVersion)..." }
  $kipZip = Join-Path $tmp 'kip.zip'
  if ($env:KIP_SOURCE) {
    if ($env:KIP_SOURCE -match '^https?://') { Invoke-WebRequest $env:KIP_SOURCE -OutFile $kipZip -UseBasicParsing } else { Copy-Item $env:KIP_SOURCE $kipZip }
  } else {
    $ref = if ($KipVersion -match '^v\d') { "tags/$KipVersion" } else { "heads/$KipVersion" }
    try { Invoke-WebRequest "https://codeload.github.com/Quiet-Robot/kip/zip/refs/$ref" -OutFile $kipZip -UseBasicParsing } catch { Fail "couldn't download Kip from GitHub. Check the internet connection." }
  }
  Expand-Archive $kipZip -DestinationPath (Join-Path $tmp 'src') -Force
  $src = (Get-ChildItem (Join-Path $tmp 'src') | Select-Object -First 1).FullName
  if (-not (Test-Path (Join-Path $src 'apps\kip\src\main.ts'))) { Fail "the Kip download looks incomplete." }
  # npm links Kip's own packages with junctions, which on Windows point to a fixed
  # path. So Kip is installed in its final folder; the old copy is kept until
  # the new one works.
  New-Item -ItemType Directory -Force -Path $KipDir | Out-Null
  $appDir = Join-Path $KipDir 'app'
  $oldApp = Join-Path $KipDir 'app-old'
  if (Test-Path $oldApp) { Remove-Item $oldApp -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path $appDir) { Rename-Item $appDir 'app-old' }
  Move-Item $src $appDir
  Write-Host "  Installing what Kip needs (this is the slow part)..."
  Push-Location $appDir
  & (Join-Path $nodeDir 'npm.cmd') ci --omit=dev --no-audit --no-fund --loglevel=error *> (Join-Path $tmp 'npm.log')
  $ok = $LASTEXITCODE -eq 0
  Pop-Location
  if (-not $ok) {
    Get-Content (Join-Path $tmp 'npm.log')
    Remove-Item $appDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $oldApp) { Rename-Item $oldApp 'app' }
    Fail "installing Kip's parts didn't work (details above)."
  }
  if (Test-Path $oldApp) { Remove-Item $oldApp -Recurse -Force -ErrorAction SilentlyContinue }

  # ---- 3. The kip command, shortcuts and your folder ----
  $binDir = Join-Path $KipDir 'bin'
  New-Item -ItemType Directory -Force -Path $binDir, $KipHome | Out-Null
  $loader = 'file:///' + ((Join-Path $appDir 'node_modules\tsx\dist\esm\index.mjs') -replace '\\', '/')
  @"
@echo off
rem Kip launcher. Your settings and documents live in $KipHome.
setlocal
set "PATH=$nodeDir;%PATH%"
set KIP_LAUNCHER=1
if not defined KIP_OPEN_BROWSER set KIP_OPEN_BROWSER=1
cd /d "$KipHome"
set "CMD=%~1"
if "%CMD%"=="" set CMD=start
if /i "%CMD%"=="start" (
  if not exist kip.config.json ( node --disable-warning=ExperimentalWarning --import "$loader" "$appDir\apps\kip\src\setup.ts" || exit /b 1 )
  node --disable-warning=ExperimentalWarning --import "$loader" "$appDir\apps\kip\src\main.ts" & exit /b
)
if /i "%CMD%"=="setup" ( node --disable-warning=ExperimentalWarning --import "$loader" "$appDir\apps\kip\src\setup.ts" & exit /b )
if /i "%CMD%"=="demo" ( node --disable-warning=ExperimentalWarning --import "$loader" "$appDir\apps\kip\src\demo.ts" & exit /b )
if /i "%CMD%"=="update" ( powershell -NoProfile -ExecutionPolicy Bypass -Command "`$env:KIP_NO_START='1'; irm https://raw.githubusercontent.com/Quiet-Robot/kip/main/install.ps1 | iex" & exit /b )
if /i "%CMD%"=="folder" ( echo $KipHome & exit /b )
echo Usage: kip [start^|setup^|demo^|update^|folder]
exit /b 1
"@ | Set-Content (Join-Path $binDir 'kip.cmd') -Encoding ASCII

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $userPath) { $userPath = '' }
  if (($userPath -split ';') -notcontains $binDir) {
    [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ";$binDir").TrimStart(';'), 'User')
  }

  # Start menu shortcuts: "Kip" (asks the setup questions the first time) and "Kip demo".
  $menu = Join-Path ([Environment]::GetFolderPath('Programs')) ''
  $shell = New-Object -ComObject WScript.Shell
  foreach ($s in @(@{ Name = 'Kip'; Args = 'start' }, @{ Name = 'Kip demo'; Args = 'demo' })) {
    $lnk = $shell.CreateShortcut((Join-Path $menu "$($s.Name).lnk"))
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\cmd.exe'
    $lnk.Arguments = "/k `"`"$binDir\kip.cmd`" $($s.Args)`""
    $lnk.WorkingDirectory = $KipHome
    $lnk.Save()
  }

  Write-Host "`nKip is installed.`n"
  Write-Host "  Your Kip folder:  $KipHome  (put documents in its 'documents' folder)"
  Write-Host "  Try it now:       kip demo     (no API key needed), or 'Kip demo' in the Start menu"
  Write-Host "  Set it up:        kip setup    then  kip start, or 'Kip' in the Start menu"
  Write-Host "`nOpen a new PowerShell window first so the 'kip' command is found."

  if (-not $env:KIP_NO_START) {
    $answer = Read-Host "`nStart the demo now? [Y/n]"
    if ($answer -notmatch '^[nN]') { & (Join-Path $binDir 'kip.cmd') demo }
  }
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
