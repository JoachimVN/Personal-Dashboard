# The documented MCP server must run in the signed-in desktop session, where it
# can actually see Auto Resume's watcher. The existing Pi->PC SSH connection
# starts one fixed, limited scheduled task, not an arbitrary interactive shell.
param(
  [Parameter(Mandatory=$true)][ValidateSet('status','pause','resume','cancel','retry','work')][string]$Action,
  [string]$InterruptionId
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$taskName = 'Personal Dashboard - Codex Recovery'
$dir = Join-Path $env:LOCALAPPDATA 'PersonalDashboard\CodexRecovery'
$requestPath = Join-Path $dir 'request.json'
$lockPath = Join-Path $dir 'request.lock'
$validActions = @('status','pause','resume','cancel','retry')

function Valid-Request([string]$verb, [string]$interruption) {
  if ($validActions -cnotcontains $verb) { return $false }
  if ($verb -in @('cancel','retry')) { return $interruption -cmatch '^[a-fA-F0-9]{64}$' }
  return !$interruption
}

function Write-Atomic([string]$file, $object) {
  $temp = "$file.$([Guid]::NewGuid().ToString('N')).tmp"
  [IO.File]::WriteAllText($temp, ($object | ConvertTo-Json -Depth 30 -Compress), (New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $temp -Destination $file -Force
}

if ($Action -eq 'work') {
  if (!(Test-Path -LiteralPath $requestPath -PathType Leaf)) { exit 0 }
  try {
    $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($request.id -cnotmatch '^[a-f0-9]{32}$' -or !(Valid-Request $request.action $request.interruptionId)) { exit 1 }
    $expires = [DateTimeOffset]::Parse($request.expiresAt)
    if ($expires -le [DateTimeOffset]::UtcNow -or $expires -gt [DateTimeOffset]::UtcNow.AddMinutes(1)) { exit 1 }
    # Only fixed verbs and a validated id reach the plugin; no request text is
    # executed as PowerShell. The actual watcher still checks every safety gate.
    $bridge = Join-Path $PSScriptRoot 'codex-recovery.ps1'
    $raw = (& $bridge -Action $request.action -InterruptionId $request.interruptionId) -join [Environment]::NewLine
    $result = $raw | ConvertFrom-Json
    Write-Atomic (Join-Path $dir "$($request.id).json") $result
  } catch {
    if ($request -and $request.id -cmatch '^[a-f0-9]{32}$') {
      Write-Atomic (Join-Path $dir "$($request.id).json") @{ok=$false;error='auto-resume-unavailable'}
    }
  }
  exit 0
}

$lock = $null
$responsePath = $null
$ownsRequest = $false
try {
  if (!(Valid-Request $Action $InterruptionId)) { throw 'invalid-interruption' }
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (!$task) { throw 'desktop-bridge-unavailable' }
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') } catch { throw 'desktop-bridge-busy' }
  if ((Get-ScheduledTask -TaskName $taskName).State -eq 'Running') { throw 'desktop-bridge-busy' }
  $id = [Guid]::NewGuid().ToString('N')
  $responsePath = Join-Path $dir "$id.json"
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds(20)
  Write-Atomic $requestPath @{id=$id;action=$Action;interruptionId=$InterruptionId;expiresAt=$deadline.ToString('o')}
  $ownsRequest = $true
  Start-ScheduledTask -TaskName $taskName
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $responsePath -PathType Leaf) {
      $result = Get-Content -LiteralPath $responsePath -Raw -Encoding UTF8 | ConvertFrom-Json
      # Windows PowerShell hosts and SSH can disagree on console encoding.
      # Escape non-ASCII JSON code units so conversation names survive intact.
      $json = $result | ConvertTo-Json -Depth 30 -Compress
      [regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
      if (!$result.ok) { exit 1 }
      exit 0
    }
    Start-Sleep -Milliseconds 150
  }
  throw 'desktop-bridge-timeout'
} catch {
  $safe = @('desktop-bridge-unavailable','desktop-bridge-busy','desktop-bridge-timeout','invalid-interruption')
  $code = if ($safe -contains $_.Exception.Message) { $_.Exception.Message } else { 'desktop-bridge-unavailable' }
  @{ok=$false;error=$code} | ConvertTo-Json -Compress
  exit 1
} finally {
  if ($ownsRequest -and (Test-Path -LiteralPath $requestPath)) { Remove-Item -LiteralPath $requestPath -Force }
  if ($responsePath -and (Test-Path -LiteralPath $responsePath)) { Remove-Item -LiteralPath $responsePath -Force }
  if ($lock) { $lock.Dispose() }
}
