# Browser Pool Broker — супервизор (mirrors playwright-mcp-daemon.ps1).
#
# Гоняет `bun run scripts/browser-pool-broker.ts` в цикле, перезапуская
# при падении. Сам брокер слушает http://127.0.0.1:8930 и лениво поднимает
# изолированный Chrome+@playwright/mcp на каждый топик. См. шапку
# browser-pool-broker.ts.
#
# Запускается из launchers\browser-pool-broker.vbs (silent)
# через Scheduled Task BrowserPoolBroker (logon trigger).
# Health подхватывает mcp-health-watchdog.ps1 (порт 8930).

$ErrorActionPreference = 'Stop'

$RepoDir  = (Split-Path -Parent $PSScriptRoot)
$Script   = Join-Path $RepoDir 'scripts\browser-pool-broker.ts'
$LogDir   = $(if ($env:TELECLAUDE_LOG_DIR) { $env:TELECLAUDE_LOG_DIR } else { Join-Path (Split-Path -Parent $PSScriptRoot) 'logs' })
$LogFile  = Join-Path $LogDir 'browser-pool-broker-daemon.log'
$LockFile = Join-Path $LogDir 'browser-pool-broker-daemon.lock'
$BunPath  = (Join-Path $env:USERPROFILE '.bun\bin\bun.exe')

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

# --- single-instance lock -----------------------------------------------
# 2026-12-03: a lock is only honoured if its pid is still THIS daemon. After a
# reboot Windows reuses pids (03.12 pid 6604 from the lock belonged to svchost
# and the daemon exited three times). Owner must be powershell/pwsh, its
# command line must contain the script name, and it must have started before
# the lock file was written.
function Test-LockOwnerAlive([string]$Path, [string]$ScriptTag) {
  $raw = Get-Content $Path -TotalCount 1 -ErrorAction SilentlyContinue
  $lockPid = 0
  if (-not [int]::TryParse("$raw".Trim(), [ref]$lockPid) -or $lockPid -le 0) { return $false }
  if ($lockPid -eq $PID) { return $false }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$lockPid" -ErrorAction SilentlyContinue
  if (-not $p) { return $false }
  if ($p.Name -notmatch '^(powershell|pwsh)\.exe$') { return $false }
  if ($p.CommandLine -and ($p.CommandLine -notlike "*$ScriptTag*")) { return $false }
  try {
    $lockTime = (Get-Item $Path).LastWriteTime
    if ($p.CreationDate -and $p.CreationDate -gt $lockTime.AddSeconds(5)) { return $false }
  } catch {}
  return $true
}
if (Test-Path $LockFile) {
  if (Test-LockOwnerAlive $LockFile 'browser-pool-broker-daemon') {
    $oldPid = (Get-Content $LockFile -TotalCount 1).Trim()
    Write-Log "Supervisor already running (pid=$oldPid). Exiting."
    exit 0
  }
  $stale = Get-Content $LockFile -TotalCount 1 -ErrorAction SilentlyContinue
  Write-Log "Stale lock (pid=$stale is not this daemon), taking over."
  Remove-Item $LockFile -ErrorAction SilentlyContinue
}
Set-Content -Path $LockFile -Value $PID -Encoding ASCII

if (-not (Test-Path $BunPath)) {
  $BunPath = (Get-Command bun -ErrorAction SilentlyContinue).Source
}
if (-not $BunPath) { Write-Log "ERROR: bun not found"; Remove-Item $LockFile -ErrorAction SilentlyContinue; exit 1 }

try {
  while ($true) {
    Write-Log "spawn: $BunPath run $Script"
    $ErrorActionPreference = 'Continue'
    & $BunPath run $Script 2>&1 | ForEach-Object {
      Add-Content -Path $LogFile -Value ("[bun] " + $_.ToString()) -Encoding UTF8
    }
    $ErrorActionPreference = 'Stop'
    Write-Log "broker exited (LASTEXITCODE=$LASTEXITCODE), restarting in 5s..."
    Start-Sleep -Seconds 5
  }
} finally {
  Remove-Item $LockFile -ErrorAction SilentlyContinue
}
