param(
  [ValidateSet('status', 'host', 'invite', 'stop', 'work')][string]$Action = 'status',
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
  if ($script:inviteOnly) { $data.inviteOnly = $true }
  if ($script:trackedSession) { $data.sessionId = $script:trackedSession }
  if ($Game) {
    $data.pid = $Game.Id
    $data.startedAt = $Game.StartTime.ToUniversalTime().ToString('o')
  }
  if ($Code) {
    $data.code = $Code
    $data.readyAt = [DateTimeOffset]::UtcNow.ToString('o')
  }
  $null = [IO.Directory]::CreateDirectory($dataDir)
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
    return @{ phase = 'ready'; worldId = $job.worldId; code = $job.code; canStop = !$job.inviteOnly }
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
    return @{ phase = 'failed'; worldId = $job.worldId; reason = 'worker-error'; canStop = [bool]($game -and !$job.inviteOnly) }
  }
  if ($job.phase -eq 'failed') {
    return @{ phase = 'failed'; worldId = $job.worldId; reason = $job.reason; canStop = [bool]($game -and !$job.inviteOnly) }
  }
  return @{ phase = $job.phase; worldId = $job.worldId; reason = $job.reason }
}

# The dashboard's own job, corrected by what the game is doing: a world opened in-game shows as
# hosted, so it can't be hosted a second time from the dashboard.
function Get-JobStatus {
  $status = Get-DashboardJobStatus
  $tracked = Get-PalworldToolsCoop
  if ($status.phase -in 'sign-in', 'starting', 'stopping') {
    if ($status.phase -eq 'stopping' -and $tracked.world -eq $status.worldId) { $status.session = $tracked.session }
    return $status
  }
  $running = if (!$tracked) { Get-PalworldRunningWorld $worlds }
  $loaded = if ($tracked) { $tracked.world } else { $running.WorldId }
  if ($status.phase -eq 'ready') {
    $job = Read-Job
    if (Test-PalworldReadyJob $job $loaded $tracked.session ([DateTimeOffset]::UtcNow)) {
      if ($tracked.session) { $status.session = $tracked.session }
      if ($tracked.code) { $status.code = $tracked.code }
      return $status
    }
    $status = @{ phase = 'idle' }
  }
  if ($loaded) {
    if ($status.phase -eq 'failed' -and $status.canStop -and $loaded -eq $status.worldId) { return $status }
    $active = @{ phase = 'in-game'; worldId = $loaded }
    if ($tracked.session) { $active.session = $tracked.session }
    if ($tracked.code) { $active.phase = 'ready'; $active.code = $tracked.code; $active.canStop = $false }
    if ($active.phase -eq 'in-game' -and $status.phase -eq 'failed' -and $status.worldId -eq $loaded -and $status.reason) {
      $active.reason = $status.reason
    }
    return $active
  }
  if ($status.phase -eq 'failed') { return $status }
  if ($running -or $tracked.phase -eq 'game-open') { return @{ phase = 'game-open' } }
  return @{ phase = 'idle' }
}

function Send-Status($Worlds) {
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  @{ worlds = @($Worlds); job = (Get-JobStatus); canHost = $script:registered } | ConvertTo-Json -Depth 8 -Compress
}

$script:registered = [bool](Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)
if ($Action -in 'host', 'invite', 'stop' -and !$script:registered) {
  throw 'Register the Palworld host task first.'
}

[object[]]$worlds = @()
if (Test-Path -LiteralPath $catalogue) {
  [object[]]$worlds = Get-Content -LiteralPath $catalogue -Raw -Encoding UTF8 | ConvertFrom-Json
}
if ($Action -eq 'status') { Send-Status $worlds; return }

if ($Action -in 'host', 'invite') {
  $current = Get-JobStatus
  $sameWorld = $current.phase -eq 'in-game' -and $current.worldId -eq $WorldId
  if ($Action -eq 'invite' -and !$sameWorld) { Send-Status $worlds; return }
  if ($current.phase -notin 'idle', 'failed', 'game-open' -and !$sameWorld) { Send-Status $worlds; return }
  if (!$sameWorld -and !($worlds | Where-Object id -EQ $WorldId)) { throw 'Unknown Palworld world.' }
  $script:requestedAt = [DateTimeOffset]::UtcNow.ToString('o')
  $script:inviteOnly = $sameWorld
  $script:trackedSession = $current.session.id
  $game = if ($script:inviteOnly) { Get-PalworldGame }
  if ($script:inviteOnly -and !$game) { Send-Status $worlds; return }
  Write-Job 'sign-in' '' $game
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
  $current = Get-JobStatus
  if (!$game -or $job.worldId -ne $WorldId -or $current.worldId -ne $WorldId -or !$current.canStop) {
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
$script:inviteOnly = $job.inviteOnly
$script:trackedSession = $job.sessionId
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
$prefix = $WorldId.Substring(0, 4) + '*'
$conflicts = @($worlds | Where-Object { $_.id -ne $WorldId -and $_.id -like $prefix })
if ($conflicts.Count -or (!$script:inviteOnly -and
    ($matches.Count -ne 1 -or @($worlds | Where-Object name -EQ $matches[0].name).Count -ne 1))) {
  Write-Job 'failed' 'world-ambiguous'
  return
}
try {
  . (Join-Path $PSScriptRoot 'windows-game.ps1')
  Wait-PalworldDesktop ([DateTimeOffset]::Parse($script:requestedAt).AddMinutes(30))
  Write-Job 'starting'
  if ($script:inviteOnly) {
    $game = Get-JobGame $job
    if (!$game) { throw 'screen-unrecognized' }
    if ($script:trackedSession) {
      $tracked = Get-PalworldToolsCoop
      if ($tracked.world -ne $WorldId -or $tracked.session.id -ne $script:trackedSession) { throw 'screen-unrecognized' }
    }
    $launch = @{ Process = $game; AlreadyOpen = $true }
  } else { $launch = Start-PalworldGame }
  Write-Job 'starting' '' $launch.Process
  $code = if ($script:inviteOnly) { Read-PalworldInviteCode -Game $launch.Process -WorldId $WorldId }
          else { Open-PalworldWorld -Game $launch.Process -WorldName $matches[0].name -WorldId $WorldId -AlreadyOpen:$launch.AlreadyOpen }
  $tracked = Get-PalworldToolsCoop
  if ($script:inviteOnly -and $script:trackedSession -and
      ($tracked.world -ne $WorldId -or $tracked.session.id -ne $script:trackedSession)) { throw 'screen-unrecognized' }
  if ($tracked.world -eq $WorldId) { $script:trackedSession = $tracked.session.id }
  Write-Job 'ready' '' $launch.Process $code
} catch {
  $reason = $_.Exception.Message
  if ($reason -notin 'request-expired', 'already-running', 'launch-timeout', 'screen-unrecognized', 'input-interrupted', 'invite-unreadable', 'unsafe-spawn') {
    $reason = 'worker-error'
  }
  Write-Job 'failed' $reason $launch.Process
}
