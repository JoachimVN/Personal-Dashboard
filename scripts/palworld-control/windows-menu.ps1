# This module operates on recognized text and is also used by the offline checks.
function Find-PalworldLine($Lines, [string]$Text) {
  $matches = @($Lines | Where-Object { ([string]$_.Text).Trim() -eq $Text })
  if ($matches.Count -eq 1) { return $matches[0] }
}

function Test-PalworldWorldPicker($Lines) {
  $header = $Lines | Where-Object { $_.NY -lt 0.15 }
  if (!(Find-PalworldLine $header 'World Select') -and !(Find-PalworldLine $header 'World Selection')) { return $false }
  # The action bar only appears after a row is selected in Palworld 1.0.
  $columns = $Lines | Where-Object { $_.NY -ge 0.14 -and $_.NY -lt 0.21 }
  (Find-PalworldLine ($columns | Where-Object { $_.NX -lt 0.30 }) 'World Name') -and
    (Find-PalworldLine ($columns | Where-Object { $_.NX -gt 0.72 }) 'Multiplayer')
}

function Get-PalworldMenuTarget($Lines, [string]$Step, [string]$WorldName) {
  $text = @($Lines | ForEach-Object { ([string]$_.Text).Trim() }) -join "`n"
  if ($text -match '(?im)\b(?:delete this world|cannot be undone|confirm deletion)\b') { return }
  switch ($Step) {
    'title' {
      $menu = $Lines | Where-Object { $_.NX -gt 0.42 -and $_.NX -lt 0.58 -and $_.NY -gt 0.49 }
      if ((Find-PalworldLine $menu 'Join Multiplayer Game') -and (Find-PalworldLine $menu 'Quit Game')) {
        Find-PalworldLine $menu 'Start Game'
      }
    }
    'world' {
      if (Test-PalworldWorldPicker $Lines) {
        Find-PalworldLine ($Lines | Where-Object { $_.NX -ge 0.16 -and $_.NX -le 0.45 -and $_.NY -ge 0.19 -and $_.NY -lt 0.80 }) $WorldName
      }
    }
    'start-world' {
      # The list can show many worlds simultaneously. Only click Start Game after the
      # selected-world row has been independently confirmed by a fresh observation.
      $row = Get-PalworldMenuTarget $Lines 'world' $WorldName
      $settings = Find-PalworldLine ($Lines | Where-Object { $_.NX -gt 0.46 -and $_.NX -lt 0.64 -and $_.NY -ge 0.80 }) 'Change World Settings'
      if ($row -and $row.Selected -and $row.Multiplayer -and $settings) {
        Find-PalworldLine ($Lines | Where-Object { $_.NX -ge 0.65 -and $_.NX -le 0.89 -and $_.NY -ge 0.80 }) 'Start Game'
      }
    }
    'options' {
      $tabs = @($Lines | Where-Object { $_.NY -lt 0.14 })
      if ((Find-PalworldLine $tabs 'Inventory') -and ((Find-PalworldLine $tabs 'Technology') -or (Find-PalworldLine $tabs 'Guild'))) {
        Find-PalworldLine ($tabs | Where-Object { $_.NX -gt 0.62 }) 'Options'
      }
    }
  }
}

function Get-PalworldInviteAnchor($Lines) {
  if (Find-PalworldLine $Lines 'Return to title?') { return }
  $invite = @($Lines | Where-Object {
    $_.NX -gt 0.45 -and $_.NX -lt 0.62 -and $_.NY -gt 0.14 -and $_.NY -lt 0.27 -and
      $_.Text.Trim() -match '^Invite Code(?:\s+(?:\*+|[A-Z0-9]{6,10}))?$'
  })
  if ($invite.Count -eq 1 -and (Find-PalworldLine $Lines 'Player List') -and (Find-PalworldLine $Lines 'Return to Title')) { return $invite[0] }
}

function Get-PalworldVisibleCode($Lines) {
  $invite = Get-PalworldInviteAnchor $Lines
  if (!$invite) { return }
  $found = @($Lines | Where-Object {
    $_.NX -gt $invite.NX -and $_.NX -lt 0.76 -and [Math]::Abs($_.NY - $invite.NY) -lt 0.017 -and
      $_.Text.Trim() -cmatch '^[A-Z0-9]{6,10}$'
  })
  $codes = @($found | ForEach-Object { $_.Text.Trim() })
  if ($invite.Text.Trim() -cmatch '^(?i:Invite Code)\s+([A-Z0-9]{6,10})$') { $codes += $Matches[1] }
  if ($codes.Count -eq 1) { return $codes[0] }
}

function Test-PalworldActiveWorld($Lines, [string]$WorldId) {
  # The top-left local-server banner shows the first four characters of the world ID.
  if ($WorldId -notmatch '^[0-9a-f]{32}$') { return $false }
  $prefix = [regex]::Escape($WorldId.Substring(0, 4))
  # OCR can split the tiny banner or omit characters at the screen edge.
  $banner = '^W?inLSv?[0-9ilo.\-]+\(' + $prefix + '(?:\.{2,3}|\u2026)?\)$'
  $corner = @($Lines | Where-Object { $_.NX -lt 0.18 -and $_.NY -lt 0.035 } | Sort-Object NX)
  ($corner.Text -join '' -replace '\s', '') -match $banner
}

function Test-PalworldGameplayHud($Lines) {
  $controls = $Lines | Where-Object { $_.NX -gt 0.80 -and $_.NY -gt 0.65 -and $_.NY -lt 0.89 }
  (Find-PalworldLine $controls 'Command Pal') -and (Find-PalworldLine $controls 'Throw Pal Sphere')
}

function Test-PalworldTemperatureDamage($Lines) {
  $notices = $Lines | Where-Object { $_.NX -lt 0.4 -and $_.NY -gt 0.38 -and $_.NY -lt 0.80 }
  if ($notices | Where-Object { $_.Text.Trim() -match '^Insufficient (?:cold|heat) resistance!?$' }) { return $true }
  $condition = $Lines | Where-Object { $_.NX -gt 0.43 -and $_.NX -lt 0.56 -and $_.NY -gt 0.70 -and $_.NY -lt 0.80 }
  [bool]($condition | Where-Object { $_.Text.Trim() -match '^(?:Cold|Hot)$' })
}

function Get-PalworldReturnTarget($Lines) {
  if (!(Get-PalworldInviteAnchor $Lines)) { return }
  Find-PalworldLine ($Lines | Where-Object { $_.NX -gt 0.13 -and $_.NX -lt 0.35 -and $_.NY -gt 0.72 -and $_.NY -lt 0.86 }) 'Return to Title'
}

function Get-PalworldReturnConfirmation($Lines) {
  $dialog = @($Lines | Where-Object { $_.NX -gt 0.32 -and $_.NX -lt 0.68 -and $_.NY -gt 0.38 -and $_.NY -lt 0.72 })
  if (!(Find-PalworldLine $dialog 'Return to title?')) { return }
  $notes = @($dialog | Where-Object { $_.Text -match '^(?:Note\s*:\s*)?Game will automatically save when returning to title\.?$' })
  if ($notes.Count -ne 1 -or !(Find-PalworldLine ($dialog | Where-Object { $_.NX -gt 0.5 -and $_.NY -gt 0.60 }) 'No')) { return }
  Find-PalworldLine ($dialog | Where-Object { $_.NX -lt 0.49 -and $_.NY -gt 0.60 }) 'Yes'
}
