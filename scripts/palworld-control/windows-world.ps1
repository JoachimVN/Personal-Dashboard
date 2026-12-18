# Which world the running game has loaded, when nobody asked the dashboard to open it.
# A loaded world autosaves Level.sav about every 30 s (verified on the PC, 2026-12-17), and a
# world at the title screen or a joined friend's world writes nothing locally. So the world whose
# Level.sav was written since the game started, and recently, is the one that is open.

$script:PalworldAutosaveWindowSeconds = 150

function Select-PalworldLoadedWorld([DateTimeOffset]$GameStarted, [DateTimeOffset]$Now, $Saves) {
  $recent = @($Saves | Where-Object {
    $_.WrittenAt -gt $GameStarted -and $_.WrittenAt -le $Now -and
      ($Now - $_.WrittenAt).TotalSeconds -lt $script:PalworldAutosaveWindowSeconds
  } | Sort-Object WrittenAt -Descending)
  if ($recent.Count) { $recent[0].WorldId }
}

function Get-PalworldToolsCoop {
  # Only connect to the host PC's loopback listener. The Pi invokes this worker on that PC.
  $ports = @(8765, 8770)
  if ($env:PALWORLD_TOOLS_PORT -match '^\d{1,5}$' -and [int]$env:PALWORLD_TOOLS_PORT -gt 0 -and [int]$env:PALWORLD_TOOLS_PORT -le 65535) {
    $ports = @([int]$env:PALWORLD_TOOLS_PORT)
  }
  foreach ($port in $ports) {
    try {
      $local = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/coop/current" -UseBasicParsing -TimeoutSec 1 -MaximumRedirection 0
      if ($local.job -and $local.job.phase -in 'idle', 'game-open', 'in-game', 'ready') { return $local.job }
    } catch {}
  }
}

function Test-PalworldReadyJob($Job, [string]$Loaded, $Session, [DateTimeOffset]$Now) {
  $ready = if ($Job.readyAt) { [DateTimeOffset]::Parse($Job.readyAt) }
  if (!$Loaded) { return [bool](!$Job.sessionId -and $ready -and ($Now - $ready).TotalSeconds -lt 90) }
  if ($Loaded -ne $Job.worldId) { return $false }
  if ($Job.sessionId) { return [bool]($Session -and $Job.sessionId -eq $Session.id) }
  if (!$Session) { return $true }
  if (!$ready) { return $false }
  # A newly opened world can expose its invite before the first autosave is observed.
  $started = [DateTimeOffset]::FromUnixTimeSeconds([long][Math]::Floor($Session.started_at))
  $started -le $ready -or ($started -le $ready.AddSeconds(90) -and $Now -le $ready.AddSeconds(90))
}

function Get-PalworldGame {
  $session = (Get-Process -Id $PID).SessionId
  # Over SSH this script runs in another session, so prefer the desktop's copy but accept any.
  $games = @(Get-Process -Name 'Palworld-Win64-Shipping' -ErrorAction SilentlyContinue | Sort-Object StartTime)
  $own = @($games | Where-Object SessionId -EQ $session)
  if ($own.Count) { return $own[-1] }
  if ($games.Count) { $games[-1] }
}

function Get-PalworldRunningWorld($Worlds) {
  $game = Get-PalworldGame
  if (!$game) { return }
  $root = Join-Path $env:LOCALAPPDATA 'Pal\Saved\SaveGames'
  $saves = foreach ($world in $Worlds) {
    foreach ($file in @(Get-Item -Path (Join-Path $root "*\$($world.id)\Level.sav") -ErrorAction SilentlyContinue)) {
      [pscustomobject]@{ WorldId = $world.id; WrittenAt = [DateTimeOffset]$file.LastWriteTimeUtc }
    }
  }
  $started = [DateTimeOffset]$game.StartTime.ToUniversalTime()
  [pscustomobject]@{
    Game = $game
    WorldId = Select-PalworldLoadedWorld $started ([DateTimeOffset]::UtcNow) $saves
  }
}
