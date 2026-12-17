$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-world.ps1')

function Assert-World($Actual, $Expected, [string]$Description) {
  if ($Actual -ne $Expected) { throw "$Description (got '$Actual')" }
}

$started = [DateTimeOffset]::Parse('2026-12-17T07:45:18Z')
$now = [DateTimeOffset]::Parse('2026-12-17T09:48:50Z')
function Save([string]$Id, [string]$At) { [pscustomobject]@{ WorldId = $Id; WrittenAt = [DateTimeOffset]::Parse($At) } }

$trekant = Save 'A' '2026-12-17T09:48:24Z'
$older = Save 'B' '2026-12-15T10:37:57Z'
Assert-World (Select-PalworldLoadedWorld $started $now @($trekant, $older)) 'A' 'The world that just autosaved is the loaded one.'
Assert-World (Select-PalworldLoadedWorld $started $now @($older)) $null 'Old saves mean no world is loaded.'
Assert-World (Select-PalworldLoadedWorld $started $now @()) $null 'No saves mean no world is loaded.'

$beforeLaunch = Save 'A' '2026-12-17T07:45:00Z'
Assert-World (Select-PalworldLoadedWorld $started ([DateTimeOffset]::Parse('2026-12-17T07:46:00Z')) @($beforeLaunch)) $null `
  'A save written before the game started belongs to an earlier session.'

$stale = Save 'A' '2026-12-17T09:44:00Z'
Assert-World (Select-PalworldLoadedWorld $started $now @($stale)) $null 'A world left for the title screen goes stale after a few missed autosaves.'

$switched = Save 'B' '2026-12-17T09:48:40Z'
Assert-World (Select-PalworldLoadedWorld $started $now @($trekant, $switched)) 'B' 'After switching worlds, the latest write wins.'
'windows-world tests passed'
