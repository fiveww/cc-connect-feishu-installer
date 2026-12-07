# Hook wrapper for cc-connect (called via PowerShell -Command). ASCII only on purpose:
# this file is read as UTF-8 by PowerShell only with a BOM; pure ASCII sidesteps the issue.
# Node resolution: the private Node bundled by setup.cmd (~/.cc-connect/node) wins, so the status card
# works even when no Node.js is installed system-wide; otherwise whatever "node" is on PATH.
param([string]$Action = "start", [string]$Why = "done")
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$reporter = Join-Path $root "progress-reporter.mjs"
$errLog = Join-Path $root "logs\progress-hook.err.log"
$node = Join-Path $root "node\node.exe"
if (-not (Test-Path -LiteralPath $node)) { $node = "node" }
$stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
if ($Action -eq "start") {
  # The hook command itself is killed after 10s, so the reporter must be detached.
  Start-Process -FilePath $node -ArgumentList @($reporter, "start") -WindowStyle Hidden
  Add-Content -Path $errLog -Value "$stamp start : reporter=$reporter node=$node"
} else {
  # Synchronous: finalize the card (one PATCH). Keep exit code and output for diagnosis.
  $out = & $node $reporter stop $Why 2>&1 | Out-String
  Add-Content -Path $errLog -Value "$stamp stop $Why : exit=$LASTEXITCODE node=$node key=$env:CC_HOOK_SESSION_KEY out=$($out.Trim())"
}
