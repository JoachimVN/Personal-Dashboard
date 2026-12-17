# Which world the running game has loaded, when nobody asked the dashboard to open it.
# A loaded world autosaves Level.sav about every 30 s (verified on the PC, 2026-12-17), and a
# world at the title screen or a joined friend's world writes nothing locally. So the world whose
# Level.sav was written since the game started, and recently, is the one that is open.

$script:PalworldAutosaveWindowSeconds = 150

function Select-PalworldLoadedWorld([DateTimeOffset]$GameStarted, [DateTimeOffset]$Now, $Saves) {
  $recent = @($Saves | Where-Object {
    $_.WrittenAt -gt $GameStarted -and ($Now - $_.WrittenAt).TotalSeconds -lt $script:PalworldAutosaveWindowSeconds
  } | Sort-Object WrittenAt -Descending)
  if ($recent.Count) { $recent[0].WorldId }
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
