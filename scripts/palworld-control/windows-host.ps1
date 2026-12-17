param(
  [ValidateSet('status', 'host', 'stop', 'work')][string]$Action = 'status',
  [ValidatePattern('^[A-Fa-f0-9]{32}$')][string]$WorldId
)

$ErrorActionPreference = 'Stop'
$dataDir = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'server/.data'
$catalogue = Join-Path $dataDir 'palworld-worlds.json'
$jobPath = Join-Path $dataDir 'palworld-host-job.json'
$taskName = 'Personal Dashboard - Palworld Host'
. (Join-Path $PSScriptRoot 'windows-world.ps1')

function Read-Job {
  if (!(Test-Path -LiteralPath $jobPath -PathType Leaf)) { return $null }
  Get-Content -LiteralPath $jobPath -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Write-Job([string]$Phase, [string]$Reason = '', $Game = $null, [string]$Code = '') {
  $data = [ordered]@{
    phase = $Phase
    worldId = $WorldId
    requestedAt = $script:requestedAt
    reason = $Reason
  }
  if ($Game) {
    $data.pid = $Game.Id
    $data.startedAt = $Game.StartTime.ToUniversalTime().ToString('o')
  }
  if ($Code) { $data.code = $Code }
  $temp = "$jobPath.$PID.tmp"
  [IO.File]::WriteAllText($temp, ($data | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
  if ([IO.File]::Exists($jobPath)) {
    [IO.File]::Replace($temp, $jobPath, [NullString]::Value)
  } else {
    [IO.File]::Move($temp, $jobPath)
  }
}

function Get-JobGame($Job) {
  if (!$Job.pid -or !$Job.startedAt) { return }
  try {
    $game = Get-Process -Id $Job.pid -ErrorAction Stop
    if ($game.ProcessName -eq 'Palworld-Win64-Shipping' -and $game.StartTime.ToUniversalTime().ToString('o') -eq $Job.startedAt) { $game }
  } catch {}
}

function Get-DashboardJobStatus {
  $job = Read-Job
  if (!$job -or $job.phase -eq 'idle') { return @{ phase = 'idle' } }
  $game = Get-JobGame $job
  if ($job.phase -eq 'ready') {
    if (!$game) { return @{ phase = 'idle' } }
    return @{ phase = 'ready'; worldId = $job.worldId; code = $job.code; canStop = $true }
  }
  if ($job.phase -in 'stop-requested', 'saving') {
    if (!$game) { return @{ phase = 'idle' } }
    $running = (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue).State -eq 'Running'
    $age = ([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($job.requestedAt)).TotalSeconds
    if ($age -gt 180 -or (!$running -and ($job.phase -eq 'saving' -or $age -gt 10))) {
      return @{ phase = 'failed'; worldId = $job.worldId; reason = 'stop-unverified'; canStop = $true }
    }
    return @{ phase = 'stopping'; worldId = $job.worldId }
  }
  if ($job.phase -ne 'failed' -and [DateTimeOffset]::Parse($job.requestedAt).AddMinutes(30) -lt [DateTimeOffset]::UtcNow) {
    return @{ phase = 'failed'; worldId = $job.worldId; reason = 'request-expired' }
  }
  if ($job.phase -eq 'starting' -and (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue).State -ne 'Running') {
    return @{ phase = 'failed'; worldId = $job.worldId; reason = 'worker-error'; canStop = [bool]$game }
  }
  if ($job.phase -eq 'failed') {
    return @{ phase = 'failed'; worldId = $job.worldId; reason = $job.reason; canStop = [bool]$game }
  }
  return @{ phase = $job.phase; worldId = $job.worldId; reason = $job.reason }
}

# The dashboard's own job, corrected by what the game is doing: a world opened in-game shows as
# hosted, so it can't be hosted a second time from the dashboard.
function Get-JobStatus {
  $status = Get-DashboardJobStatus
  $detect = $status.phase -in 'idle', 'ready' -or ($status.phase -eq 'failed' -and !$status.canStop)
  if (!$detect) { return $status }
  $running = Get-PalworldRunningWorld $worlds
  if (!$running) { return $status }
  if ($running.WorldId -and $running.WorldId -ne $status.worldId -or ($running.WorldId -and $status.phase -ne 'ready')) {
    return @{ phase = 'in-game'; worldId = $running.WorldId }
  }
  if ($status.phase -eq 'idle') { return @{ phase = 'game-open' } }
  return $status
}

function Send-Status($Worlds) {
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  @{ worlds = @($Worlds); job = (Get-JobStatus) } | ConvertTo-Json -Depth 6 -Compress
}

if ($Action -ne 'work' -and !(Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
  throw 'Register the Palworld host task first.'
}

[object[]]$worlds = Get-Content -LiteralPath $catalogue -Raw -Encoding UTF8 | ConvertFrom-Json
if ($Action -eq 'status') { Send-Status $worlds; return }

if ($Action -eq 'host') {
  $current = Get-JobStatus
  $sameWorld = $current.phase -eq 'in-game' -and $current.worldId -eq $WorldId
  if ($current.phase -notin 'idle', 'failed', 'game-open' -and !$sameWorld) { Send-Status $worlds; return }
  if (!($worlds | Where-Object id -EQ $WorldId)) { throw 'Unknown Palworld world.' }
  $script:requestedAt = [DateTimeOffset]::UtcNow.ToString('o')
  Write-Job 'sign-in'
  # An interactive task cannot run at a signed-out desktop. Its logon trigger resumes this request.
  if ((Get-CimInstance Win32_ComputerSystem -Property UserName).UserName) {
    try { Start-ScheduledTask -TaskName $taskName } catch { Write-Job 'failed' 'worker-error' }
  }
  Send-Status $worlds
  return
}

if ($Action -eq 'stop') {
  $job = Read-Job
  $game = Get-JobGame $job
  if (!$game -or $job.worldId -ne $WorldId -or (Get-JobStatus).phase -notin 'ready', 'failed') {
    Send-Status $worlds
    return
  }
  if ((Get-ScheduledTask -TaskName $taskName).State -eq 'Running') { throw 'Wait for the current Palworld task to finish.' }
  $script:requestedAt = [DateTimeOffset]::UtcNow.ToString('o')
  Write-Job 'stop-requested' '' $game
  try { Start-ScheduledTask -TaskName $taskName } catch { Write-Job 'failed' 'stop-unverified' $game }
  Send-Status $worlds
  return
}

$job = Read-Job
if (!$job -or $job.phase -notin 'sign-in', 'stop-requested') { return }
$WorldId = $job.worldId
$script:requestedAt = $job.requestedAt
if ($job.phase -eq 'stop-requested') {
  $game = Get-JobGame $job
  if (!$game) { Write-Job 'idle'; return }
  try {
    . (Join-Path $PSScriptRoot 'windows-game.ps1')
    Wait-PalworldDesktop ([DateTimeOffset]::Parse($script:requestedAt).AddMinutes(2))
    Write-Job 'saving' '' $game
    Stop-PalworldWorld -Game $game -WorldId $WorldId
    Write-Job 'idle'
  } catch { Write-Job 'failed' 'stop-unverified' $game }
  return
}
if ([DateTimeOffset]::Parse($script:requestedAt).AddMinutes(30) -lt [DateTimeOffset]::UtcNow) { Write-Job 'failed' 'request-expired'; return }
$matches = @($worlds | Where-Object id -EQ $WorldId)
if ($matches.Count -ne 1 -or @($worlds | Where-Object name -EQ $matches[0].name).Count -ne 1 -or
    @($worlds | Where-Object id -Like ($WorldId.Substring(0, 4) + '*')).Count -ne 1) {
  Write-Job 'failed' 'world-ambiguous'
  return
}
try {
  . (Join-Path $PSScriptRoot 'windows-game.ps1')
  Wait-PalworldDesktop ([DateTimeOffset]::Parse($script:requestedAt).AddMinutes(30))
  Write-Job 'starting'
  $launch = Start-PalworldGame
  Write-Job 'starting' '' $launch.Process
  $code = Open-PalworldWorld -Game $launch.Process -WorldName $matches[0].name -WorldId $WorldId -AlreadyOpen:$launch.AlreadyOpen
  Write-Job 'ready' '' $launch.Process $code
} catch {
  $reason = $_.Exception.Message
  if ($reason -notin 'request-expired', 'already-running', 'launch-timeout', 'screen-unrecognized', 'input-interrupted', 'invite-unreadable', 'unsafe-spawn') {
    $reason = 'worker-error'
  }
  Write-Job 'failed' $reason $launch.Process
}
