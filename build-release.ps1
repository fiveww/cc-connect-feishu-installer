# build-release.ps1 - assemble dist/cc-connect-feishu.zip: scripts + docs + verified official binaries.
#
#   powershell -ExecutionPolicy Bypass -File build-release.ps1 [-OutDir dist]
#
# Binaries: a local copy under bin\ is used when its sha256 matches; otherwise it is downloaded from the
# official source and verified before use. Nothing unverified ever ends up in the package.
# ASCII only on purpose (PowerShell 5.1 reads BOM-less files in the ANSI code page); Chinese-named docs are
# picked up by pattern instead of by name.
param([string]$OutDir = "dist")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$staging = Join-Path $env:TEMP ("cc-connect-feishu-build-" + [guid]::NewGuid().ToString("N"))
$app = Join-Path $staging "cc-connect-feishu"
$bin = Join-Path $app "bin"
New-Item -ItemType Directory -Force -Path $bin | Out-Null
try {

function Sha($p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower() }
function Fetch($url, $dst, $sha) {
  if ((Test-Path -LiteralPath $dst) -and ((Sha $dst) -eq $sha)) { return }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
  Write-Host "downloading $url"
  Invoke-WebRequest -Uri $url -OutFile $dst -UseBasicParsing
  if ((Sha $dst) -ne $sha) { throw "sha256 mismatch for $dst (expected $sha)" }
}

# --- scripts and docs -------------------------------------------------------------------------
$named = @("setup.cmd", "setup-node.ps1", "install.mjs", "console.mjs", "config.template.toml",
  "progress-reporter.mjs", "feishu-api.mjs", "progress-hook.ps1", "progress.settings.json",
  "README.md", "LICENSE", "THIRD-PARTY.md", "INSTALL.custom.md")
foreach ($f in $named) { Copy-Item -LiteralPath (Join-Path $root $f) -Destination $app }
Get-ChildItem -LiteralPath $root -File -Filter "*.md" | Where-Object { $_.Name -match "[^\x00-\x7F]" } | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination $app            # the Chinese-named user docs
}

# --- cc-connect v1.5.4 (official release, unmodified) -------------------------------------------
$CC_VER = "v1.5.4"
$CC_ZIP_SHA = "9a9ccb8ccc71539b298b10e22eb1f3b2965ab1ddc8c41eb7bea93137601166e0"
$CC_EXE_SHA = "0663e259b0f2b03610bb64862ef11cb783e1604d649e804a9692a8059da8915a"
$CC_ZIP = "cc-connect-$CC_VER-windows-amd64.zip"
$exe = Join-Path $bin "cc-connect.exe"
$localExe = Join-Path (Join-Path $root "bin") "cc-connect.exe"
if ((Test-Path -LiteralPath $localExe) -and ((Sha $localExe) -eq $CC_EXE_SHA)) {
  Copy-Item -LiteralPath $localExe -Destination $exe
  Write-Host "cc-connect.exe: local copy used"
} else {
  $zip = Join-Path $env:TEMP $CC_ZIP
  Fetch "https://github.com/chenhg5/cc-connect/releases/download/$CC_VER/$CC_ZIP" $zip $CC_ZIP_SHA
  $x = Join-Path $staging "cc"
  Expand-Archive -LiteralPath $zip -DestinationPath $x -Force
  $inner = Get-ChildItem -LiteralPath $x | Where-Object { $_.Name -match "^cc-connect.*\.exe$" } | Select-Object -First 1
  if (-not $inner -or ((Sha $inner.FullName) -ne $CC_EXE_SHA)) { throw "inner cc-connect.exe failed its sha256 check" }
  Copy-Item -LiteralPath $inner.FullName -Destination $exe
  Write-Host "cc-connect.exe: official release used"
}

# --- Node.js 22 LTS (official zip, unmodified) ----------------------------------------------------
$NODE_VER = "v22.23.5"
$NODE_ZIP = "node-$NODE_VER-win-x64.zip"
$NODE_SHA = "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3"
$localNode = Join-Path (Join-Path $root "bin") $NODE_ZIP
if ((Test-Path -LiteralPath $localNode) -and ((Sha $localNode) -eq $NODE_SHA)) {
  Copy-Item -LiteralPath $localNode -Destination $bin
  Write-Host "Node.js: local copy used"
} else {
  $nz = Join-Path $env:TEMP $NODE_ZIP
  Fetch "https://nodejs.org/dist/$NODE_VER/$NODE_ZIP" $nz $NODE_SHA
  Copy-Item -LiteralPath $nz -Destination $bin
  Write-Host "Node.js: official download used"
}

# --- zip ------------------------------------------------------------------------------------------
$outRoot = Join-Path $root $OutDir
New-Item -ItemType Directory -Force -Path $outRoot | Out-Null
$zipOut = Join-Path $outRoot "cc-connect-feishu.zip"
if (Test-Path -LiteralPath $zipOut) { Remove-Item -LiteralPath $zipOut -Force }
Compress-Archive -LiteralPath $app -DestinationPath $zipOut -CompressionLevel Optimal
Write-Host ""
Write-Host ("built  " + $zipOut)
Write-Host ("size   " + [math]::Round((Get-Item -LiteralPath $zipOut).Length / 1MB, 1) + " MB")
Write-Host ("sha256 " + (Sha $zipOut))

} finally {
  if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue }
}
