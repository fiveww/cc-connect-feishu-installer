# setup-node.ps1 - resolve a Node.js >= 22 for setup.cmd. Prints the path of node.exe on stdout; everything else goes to stderr.
# Order: 1) the private copy already extracted to %USERPROFILE%\.cc-connect\node  2) the bundled node-v22 zip in bin\
#        3) a system Node.js >= 22 on PATH. Exit code 3 when none is available. The system Node and PATH are never modified.
# ASCII only on purpose (PowerShell 5.1 reads BOM-less files in the ANSI code page).
$ErrorActionPreference = 'Stop'
$bundle = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Join-Path $env:USERPROFILE '.cc-connect'
$nodeDir = Join-Path $root 'node'
$priv = Join-Path $nodeDir 'node.exe'
$err = { param($m) [Console]::Error.WriteLine($m) }
$pinned = @{ 'node-v22.23.5-win-x64.zip' = '4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3' }

if (Test-Path -LiteralPath $priv) { $priv; exit 0 }

$zip = $null
if (Test-Path -LiteralPath (Join-Path $bundle 'bin')) {                                   # a git checkout has no bin\ at all
  $zip = Get-ChildItem -LiteralPath (Join-Path $bundle 'bin') | Where-Object { $_.Name -match '^node-v22\.\d+\.\d+-win-x64\.zip$' } | Select-Object -First 1   # -Filter/-like with "*-" is unreliable here
}
if (-not $zip) {
  # git checkout without bin/: fetch the official build (sha256-verified) into ~/.cc-connect/downloads
  $name = 'node-v22.23.5-win-x64.zip'
  $dl = Join-Path $root 'downloads'
  $dst = Join-Path $dl $name
  if (-not (Test-Path -LiteralPath $dst) -or (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLower() -ne $pinned[$name]) {
    New-Item -ItemType Directory -Force -Path $dl | Out-Null
    $ProgressPreference = 'SilentlyContinue'
    foreach ($u in @("https://nodejs.org/dist/v22.23.5/$name", "https://npmmirror.com/mirrors/node/v22.23.5/$name")) {
      & $err "[setup] downloading $u ..."
      try { Invoke-WebRequest -Uri $u -OutFile $dst -UseBasicParsing; break } catch { & $err "[setup] download failed: $($_.Exception.Message)" }
    }
  }
  if ((Test-Path -LiteralPath $dst) -and (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLower() -eq $pinned[$name]) { $zip = Get-Item -LiteralPath $dst }
}
if ($zip) {
  & $err "[setup] Node.js >= 22 not set up yet, extracting the bundled copy to $nodeDir ..."
  $expected = $pinned[$zip.Name]
  if ($expected -and (Get-FileHash -LiteralPath $zip.FullName -Algorithm SHA256).Hash.ToLower() -ne $expected) { & $err "[setup] bundled Node zip failed its sha256 check"; exit 4 }
  $tmp = Join-Path $env:TEMP ('cc-node-' + [guid]::NewGuid().ToString('N'))
  Expand-Archive -LiteralPath $zip.FullName -DestinationPath $tmp -Force
  $d = Get-ChildItem -LiteralPath $tmp -Directory | Select-Object -First 1
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  if (Test-Path -LiteralPath $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
  Move-Item -LiteralPath $d.FullName -Destination $nodeDir
  Remove-Item -LiteralPath $tmp -Recurse -Force
  $priv; exit 0
}

$v = (& node -v 2>$null)                       # e.g. "v24.19.0"
$m = 0; if ($v -match '^v(\d+)\.') { $m = [int]$Matches[1] }
if ($m -ge 22) { (Get-Command node).Source; exit 0 }
exit 3
