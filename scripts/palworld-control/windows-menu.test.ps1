$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-menu.ps1')

function New-Line([string]$Text, [double]$X, [double]$Y) {
  [pscustomobject]@{ Text = $Text; NX = $X; NY = $Y; Selected = $false; Multiplayer = $false }
}

function Assert-Menu($Condition, [string]$Description) {
  if (!$Condition) { throw $Description }
}

$trekant = New-Line 'trekant' 0.21 0.23
$start = New-Line 'Start Game' 0.76 0.91
$picker = @(
  (New-Line 'World Select' 0.19 0.06)
  (New-Line 'World Name' 0.21 0.18)
  (New-Line 'Multiplayer' 0.79 0.18)
  $trekant
  (New-Line 'Other World' 0.23 0.29)
)

Assert-Menu (Get-PalworldMenuTarget $picker 'world' 'trekant') 'The unselected picker is recognizable without an action bar.'
Assert-Menu (!(Get-PalworldMenuTarget $picker 'world' 'trek')) 'A partial name must not match a world.'
Assert-Menu (!(Get-PalworldMenuTarget ($picker + (New-Line 'trekant' 0.23 0.34)) 'world' 'trekant')) 'Duplicate names must stop selection.'
Assert-Menu (!(Get-PalworldMenuTarget ($picker + (New-Line 'Delete this world?' 0.50 0.40)) 'world' 'trekant')) 'A deletion prompt must stop all menu input.'

$selectedPicker = $picker + $start + (New-Line 'Change World Settings' 0.55 0.91)
Assert-Menu (!(Get-PalworldMenuTarget $selectedPicker 'start-world' 'trekant')) 'The start button requires a confirmed selection.'
$trekant.Selected = $true
Assert-Menu (!(Get-PalworldMenuTarget $selectedPicker 'start-world' 'trekant')) 'The start button requires multiplayer on the selected row.'
$trekant.Multiplayer = $true
Assert-Menu ((Get-PalworldMenuTarget $selectedPicker 'start-world' 'trekant') -eq $start) 'The selected multiplayer row can be started.'
Assert-Menu (!(Get-PalworldMenuTarget $selectedPicker 'start-world' 'Other World')) 'The selected row must match the requested world.'

$options = @(
  (New-Line 'in LS' 0.02 0.01)
  (New-Line '.0.5.1 02999(a1b2. . .)' 0.08 0.01)
  (New-Line 'Player List' 0.58 0.15)
  (New-Line 'Return to Title' 0.24 0.80)
  (New-Line 'Invite Code' 0.52 0.19)
)
Assert-Menu (Test-PalworldActiveWorld $options ('A1B2' + ('0' * 28))) 'The local server banner identifies the requested world despite OCR spacing.'
Assert-Menu (!(Test-PalworldActiveWorld $options ('A1B3' + ('0' * 28)))) 'A different world ID must be rejected.'
Assert-Menu (!(Get-PalworldVisibleCode $options)) 'The masked invite has no code.'
$revealed = $options + (New-Line 'DEMO12' 0.58 0.19)
Assert-Menu ((Get-PalworldVisibleCode $revealed) -ceq 'DEMO12') 'The visible code comes from the invite row.'
Assert-Menu (!(Get-PalworldVisibleCode ($revealed + (New-Line 'Return to title?' 0.50 0.43)))) 'A lobby exit confirmation must not return a code.'
Assert-Menu (Get-PalworldReturnTarget $options) 'Only the invite screen exposes the return-to-title action.'
Assert-Menu (!(Get-PalworldReturnTarget $picker)) 'The picker must not expose the return-to-title action.'

$saveConfirmation = @(
  (New-Line 'Return to title?' 0.50 0.43)
  (New-Line 'Note: Game will automatically save when returning to title.' 0.50 0.49)
  (New-Line 'Yes' 0.43 0.66)
  (New-Line 'No' 0.57 0.66)
)
Assert-Menu (Get-PalworldReturnConfirmation $saveConfirmation) 'The exact save confirmation can be accepted.'
Assert-Menu (!(Get-PalworldReturnConfirmation ($saveConfirmation | Where-Object Text -NotLike 'Note:*'))) 'A confirmation without the autosave language must be rejected.'
$saveConfirmation[0].Text = 'Quit playing the game?'
Assert-Menu (!(Get-PalworldReturnConfirmation $saveConfirmation)) 'A different confirmation must never be accepted.'
Assert-Menu (Test-PalworldTemperatureDamage @((New-Line 'Insufficient cold resistance!' 0.11 0.54))) 'A confirmed temperature warning stops invite retrieval.'
Assert-Menu (Test-PalworldTemperatureDamage @((New-Line 'Cold' 0.49 0.76))) 'The temperature indicator is recognized in the gameplay HUD.'
Assert-Menu (!(Test-PalworldTemperatureDamage @((New-Line 'Cold' 0.72 0.20)))) 'Unrelated text outside the temperature indicator is ignored.'

Write-Output 'Palworld menu safety checks passed.'
