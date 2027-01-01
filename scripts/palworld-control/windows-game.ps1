. (Join-Path $PSScriptRoot 'windows-menu.ps1')

Add-Type -AssemblyName System.Drawing, System.Runtime.WindowsRuntime
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class PalworldDesktop {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rectangle);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int length, out int needed);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);

  public static bool IsUnlocked() {
    IntPtr desktop = OpenInputDesktop(0, false, 1);
    if (desktop == IntPtr.Zero) return false;
    try {
      int needed;
      var name = new StringBuilder(128);
      return GetUserObjectInformation(desktop, 2, name, 256, out needed) && name.ToString() == "Default";
    } finally { CloseDesktop(desktop); }
  }
  public static uint ProcessFor(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    return process;
  }
  public static bool IsInputQuiet() {
    foreach (int key in new[] { 0x01, 0x02, 0x10, 0x11, 0x12, 0x5B, 0x5C }) {
      if ((GetAsyncKeyState(key) & 0x8000) != 0) return false;
    }
    return true;
  }
}
'@
[void][PalworldDesktop]::SetProcessDpiAwarenessContext([IntPtr](-4))

[void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Wait-OcrOperation($Operation, [type]$ResultType) {
  $task = $script:asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.GetAwaiter().GetResult()
}

function Wait-PalworldDesktop([DateTimeOffset]$Deadline) {
  while (![PalworldDesktop]::IsUnlocked()) {
    if ([DateTimeOffset]::UtcNow -ge $Deadline) { throw 'request-expired' }
    Start-Sleep -Seconds 2
  }
}

function Start-PalworldGame {
  if (![PalworldDesktop]::IsUnlocked()) { throw 'input-interrupted' }
  $session = (Get-Process -Id $PID).SessionId
  $existing = @(Get-Process -Name 'Palworld','Palworld-Win64-Shipping' -ErrorAction SilentlyContinue)
  if (!$existing.Count) { Start-Process 'steam://rungameid/1623730' }
  $deadline = [DateTimeOffset]::UtcNow.AddMinutes(3)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    $game = @(Get-Process -Name 'Palworld-Win64-Shipping' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
    if ($game.Count -eq 1 -and $game[0].MainWindowHandle -ne [IntPtr]::Zero) {
      return [pscustomobject]@{ Process = $game[0]; AlreadyOpen = [bool]$existing.Count }
    }
    Start-Sleep -Seconds 2
  }
  throw 'launch-timeout'
}

function Measure-PalworldWords($Words, [double]$Scale, $Bitmap) {
  $left = ($Words.BoundingRect.X | Measure-Object -Minimum).Minimum
  $top = ($Words.BoundingRect.Y | Measure-Object -Minimum).Minimum
  $right = ($Words.BoundingRect | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
  $bottom = ($Words.BoundingRect | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
  $x = [int](($left + $right) / (2 * $Scale))
  $y = [int](($top + $bottom) / (2 * $Scale))
  [pscustomobject]@{ Text = ($Words.Text -join ' '); X = $x; Y = $y; NX = $x / $Bitmap.Width; NY = $y / $Bitmap.Height; Selected = $false; Multiplayer = $false }
}

function Read-PalworldImage($Bitmap, $Ocr) {
  $width = $Bitmap.Width
  $height = $Bitmap.Height
  $scale = [Math]::Min(1, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension / [Math]::Max($width, $height))
  $inputImage = [Drawing.Bitmap]::new([int]($width * $scale), [int]($height * $scale))
  $data = [IO.MemoryStream]::new()
  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  try {
    $resize = [Drawing.Graphics]::FromImage($inputImage)
    try { $resize.DrawImage($Bitmap, 0, 0, $inputImage.Width, $inputImage.Height) } finally { $resize.Dispose() }
    $inputImage.Save($data, [Drawing.Imaging.ImageFormat]::Png)
    $writer = [Windows.Storage.Streams.DataWriter]::new($stream)
    try {
      $writer.WriteBytes($data.ToArray())
      [void](Wait-OcrOperation ($writer.StoreAsync()) ([uint32]))
      [void]$writer.DetachStream()
    } finally { $writer.Dispose() }
    $stream.Seek(0)
    $decoder = Wait-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $software = Wait-OcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try { $result = Wait-OcrOperation ($Ocr.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult]) } finally { $software.Dispose() }
    foreach ($line in $result.Lines) {
      # OCR sometimes returns a single line for an entire table row. Split at column gaps.
      $group = @()
      $previous = $null
      foreach ($word in $line.Words) {
        $box = $word.BoundingRect
        if ($previous -and $box.X - ($previous.X + $previous.Width) -gt [Math]::Max(20, 1.5 * $box.Height)) {
          Measure-PalworldWords $group $scale $Bitmap
          $group = @()
        }
        $group += $word
        $previous = $box
      }
      if ($group.Count) { Measure-PalworldWords $group $scale $Bitmap }
    }
  } finally {
    $inputImage.Dispose()
    $data.Dispose()
    $stream.Dispose()
  }
}

function Read-PalworldFrame($Game, $Ocr) {
  $window = [PalworldDesktop]::GetForegroundWindow()
  if (![PalworldDesktop]::IsUnlocked() -or [PalworldDesktop]::ProcessFor($window) -ne $Game.Id) { return }
  $rect = [PalworldDesktop+Rect]::new()
  $origin = [PalworldDesktop+Point]::new()
  if (![PalworldDesktop]::GetClientRect($window, [ref]$rect) -or ![PalworldDesktop]::ClientToScreen($window, [ref]$origin)) { return }
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -lt 600 -or $height -lt 400 -or $width -gt 7680 -or $height -gt 4320) { return }
  $bitmap = [Drawing.Bitmap]::new($width, $height)
  try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($origin.X, $origin.Y, 0, 0, $bitmap.Size) } finally { $graphics.Dispose() }
    [pscustomobject]@{ Lines = @(Read-PalworldImage $bitmap $Ocr); Window = $window; Origin = $origin; Bitmap = $bitmap.Clone() }
  } finally { $bitmap.Dispose() }
}

function Confirm-PalworldWorldRow($Frame, $Row) {
  $blue = 0
  foreach ($x in 0.30, 0.34, 0.38, 0.42, 0.46) {
    $pixel = $Frame.Bitmap.GetPixel([int]($Frame.Bitmap.Width * $x), $Row.Y)
    if ($pixel.B -ge 54 -and ($pixel.B - $pixel.R) -ge 28 -and ($pixel.G - $pixel.R) -ge 13) { $blue++ }
  }
  $Row.Selected = $blue -ge 4
  $on = @($Frame.Lines | Where-Object {
    $_.Text -eq 'ON' -and $_.NX -gt 0.74 -and $_.NX -lt 0.88 -and [Math]::Abs($_.NY - $Row.NY) -lt 0.021
  })
  $Row.Multiplayer = $on.Count -eq 1
}

function Read-PalworldImageRegion($Bitmap, $Ocr, [double]$X, [double]$Y, [double]$Width, [double]$Height) {
  $source = [Drawing.Rectangle]::new(
    [int]($Bitmap.Width * $X), [int]($Bitmap.Height * $Y),
    [int]($Bitmap.Width * $Width), [int]($Bitmap.Height * $Height)
  )
  $detail = [Drawing.Bitmap]::new(($source.Width * 2), ($source.Height * 2))
  try {
    $drawing = [Drawing.Graphics]::FromImage($detail)
    try {
      $drawing.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $target = [Drawing.Rectangle]::new(0, 0, $detail.Width, $detail.Height)
      $drawing.DrawImage($Bitmap, $target, $source, [Drawing.GraphicsUnit]::Pixel)
    } finally { $drawing.Dispose() }
    $lines = @(Read-PalworldImage $detail $Ocr)
    foreach ($line in $lines) {
      $line.X = $source.X + [int]($line.X / 2)
      $line.Y = $source.Y + [int]($line.Y / 2)
      $line.NX = $line.X / $Bitmap.Width
      $line.NY = $line.Y / $Bitmap.Height
      $line
    }
  } finally { $detail.Dispose() }
}

function Confirm-PalworldActiveWorld($Frame, $Ocr, [string]$WorldId) {
  if (Test-PalworldActiveWorld $Frame.Lines $WorldId) { return $true }
  # The version banner is small. Reading just this corner at twice its size
  # helps when the scenery behind the text makes the whole-frame OCR miss it.
  $banner = @(Read-PalworldImageRegion $Frame.Bitmap $Ocr 0 0 0.18 0.036)
  Test-PalworldActiveWorld $banner $WorldId
}

function Find-PalworldInviteIcon($Frame) {
  $anchor = Get-PalworldInviteAnchor $Frame.Lines
  if (!$anchor -or [Math]::Abs($Frame.Bitmap.Width / $Frame.Bitmap.Height - (16.0 / 9)) -gt 0.06) { return }
  # The game's reveal icon is on the same row, left of Copy. Check for the white glyph
  # at that position after confirming the surrounding Options labels.
  $width = $Frame.Bitmap.Width
  $height = $Frame.Bitmap.Height
  $bright = 0
  $total = 0
  for ($x = [int]($width * 0.808); $x -le [int]($width * 0.825); $x += 2) {
    for ($y = [int]($anchor.Y - $height * 0.013); $y -le [int]($anchor.Y + $height * 0.013); $y += 2) {
      $pixel = $Frame.Bitmap.GetPixel($x, $y)
      if ($pixel.R -gt 200 -and $pixel.G -gt 200 -and $pixel.B -gt 200) { $bright++ }
      $total++
    }
  }
  if ($total -gt 0 -and ($bright / $total) -ge 0.10 -and ($bright / $total) -lt 0.65) {
    [pscustomobject]@{ X = [int]($width * 0.8165); Y = $anchor.Y }
  }
}

function Click-PalworldTarget($Game, $Frame, $Target) {
  Assert-PalworldInput $Frame
  $point = [PalworldDesktop+Point]::new()
  $point.X = $Frame.Origin.X + $Target.X
  $point.Y = $Frame.Origin.Y + $Target.Y
  if ([PalworldDesktop]::ProcessFor([PalworldDesktop]::WindowFromPoint($point)) -ne $Game.Id) { throw 'input-interrupted' }
  if (![PalworldDesktop]::SetCursorPos($point.X, $point.Y)) { throw 'input-interrupted' }
  [PalworldDesktop]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  try { Start-Sleep -Milliseconds 70 } finally { [PalworldDesktop]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
}

function Assert-PalworldInput($Frame) {
  if (![PalworldDesktop]::IsUnlocked() -or [PalworldDesktop]::GetForegroundWindow() -ne $Frame.Window -or
      ![PalworldDesktop]::IsInputQuiet()) { throw 'input-interrupted' }
}

function Confirm-PalworldGameplayHud($Frame, $Ocr) {
  if (Test-PalworldGameplayHud $Frame.Lines) { return $true }
  $controls = @(Read-PalworldImageRegion $Frame.Bitmap $Ocr 0.82 0.72 0.16 0.13)
  Test-PalworldGameplayHud $controls
}

function Wait-PalworldMenu($Game, $Ocr, [string]$Step, [string]$WorldName, [string]$ActiveWorldId) {
  $seconds = if ($ActiveWorldId) { 12 } else { 40 }
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds($seconds)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    $frame = Read-PalworldFrame $Game $Ocr
    if ($frame) {
      try {
        if ($ActiveWorldId -and (Confirm-PalworldActiveWorld $frame $Ocr $ActiveWorldId) -and
            ((Get-PalworldInviteAnchor $frame.Lines) -or (Confirm-PalworldGameplayHud $frame $Ocr))) { return 'active' }
        if ($Step -eq 'title' -and (Test-PalworldWorldPicker $frame.Lines)) { return }
        if ($Step -eq 'start-world') {
          $row = Get-PalworldMenuTarget $frame.Lines 'world' $WorldName
          if ($row) {
            Confirm-PalworldWorldRow $frame $row
            if ($row.Selected -and $row.Multiplayer -and !(Get-PalworldMenuTarget $frame.Lines $Step $WorldName)) {
              $actions = @(Read-PalworldImageRegion $frame.Bitmap $Ocr 0.46 0.88 0.43 0.066)
              $frame.Lines = @($frame.Lines | Where-Object { $_.NY -lt 0.88 -or $_.NX -lt 0.46 }) + $actions
            }
          }
        }
        $target = Get-PalworldMenuTarget $frame.Lines $Step $WorldName
        if ($target) {
          Click-PalworldTarget $Game $frame $target
          Start-Sleep -Milliseconds 350
          if ($Step -eq 'world') {
            # Give the game time to handle the click, then remove the hover highlight.
            [void][PalworldDesktop]::SetCursorPos(($frame.Origin.X + 6), ($frame.Origin.Y + 6))
          }
          return
        }
      } finally { $frame.Bitmap.Dispose() }
    }
    Start-Sleep -Seconds 1
  }
  if ($ActiveWorldId) { throw 'already-running' }
  throw 'screen-unrecognized'
}

function Wait-PalworldOptions($Game, $Ocr, [string]$WorldId, [DateTimeOffset]$Deadline, [switch]$Ending) {
  $escapeAttempts = 0
  $lastEscape = [DateTimeOffset]::MinValue
  $optionsSelected = $false
  while ([DateTimeOffset]::UtcNow -lt $Deadline) {
    if ($Game.HasExited -and $Ending) { return }
    $frame = Read-PalworldFrame $Game $Ocr
    if ($frame) {
      $keepFrame = $false
      try {
        if ($Ending -and ((Test-PalworldWorldPicker $frame.Lines) -or (Get-PalworldMenuTarget $frame.Lines 'title' ''))) { return }
        if (Confirm-PalworldActiveWorld $frame $Ocr $WorldId) {
          if (!$Ending -and (Test-PalworldTemperatureDamage $frame.Lines)) { throw 'unsafe-spawn' }
          if (Get-PalworldInviteAnchor $frame.Lines) { $keepFrame = $true; return $frame }
          $options = Get-PalworldMenuTarget $frame.Lines 'options' ''
          if ($options -and !$optionsSelected) {
            Click-PalworldTarget $Game $frame $options
            $optionsSelected = $true
          } elseif (!$options -and $escapeAttempts -lt 2 -and [DateTimeOffset]::UtcNow -ge $lastEscape.AddSeconds(4) -and
              (Confirm-PalworldGameplayHud $frame $Ocr)) {
            Assert-PalworldInput $frame
            [PalworldDesktop]::keybd_event(0x1B, 0x01, 0, [UIntPtr]::Zero)
            try { Start-Sleep -Milliseconds 70 } finally { [PalworldDesktop]::keybd_event(0x1B, 0x01, 2, [UIntPtr]::Zero) }
            $escapeAttempts++
            $lastEscape = [DateTimeOffset]::UtcNow
          }
        }
      } finally {
        if (!$keepFrame) { $frame.Bitmap.Dispose() }
      }
    }
    Start-Sleep -Milliseconds 750
  }
  if ($Ending) { throw 'stop-unverified' }
  throw 'invite-unreadable'
}

function Open-PalworldWorld($Game, [string]$WorldName, [string]$WorldId, [switch]$AlreadyOpen) {
  $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
  if (!$ocr) { throw 'worker-error' }
  $existingWorld = if ($AlreadyOpen) { $WorldId } else { '' }
  $entry = Wait-PalworldMenu $Game $ocr 'title' $WorldName -ActiveWorldId $existingWorld
  if ($entry -ne 'active') {
    Wait-PalworldMenu $Game $ocr 'world' $WorldName
    Wait-PalworldMenu $Game $ocr 'start-world' $WorldName
  }
  Read-PalworldInviteCode $Game $WorldId $ocr
}

function Read-PalworldInviteCode($Game, [string]$WorldId, $Ocr = $null) {
  # For a world the player opened, begin with the active world check. Never go through the picker.
  if (!$Ocr) { $Ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
  if (!$Ocr) { throw 'worker-error' }
  $frame = Wait-PalworldOptions $Game $ocr $WorldId ([DateTimeOffset]::UtcNow.AddMinutes(2))
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds(20)
  $inviteRevealed = $false
  $lastVisibleCode = ''
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    if ($frame) {
      try {
        if ((Get-PalworldInviteAnchor $frame.Lines) -and (Confirm-PalworldActiveWorld $frame $ocr $WorldId)) {
          if (Test-PalworldTemperatureDamage $frame.Lines) { throw 'unsafe-spawn' }
          $visible = Get-PalworldVisibleCode $frame.Lines
          if ($visible -and $visible -ceq $lastVisibleCode) { return $visible }
          $lastVisibleCode = $visible
          if (!$visible -and !$inviteRevealed) {
            $eye = Find-PalworldInviteIcon $frame
            if ($eye) { Click-PalworldTarget $Game $frame $eye; $inviteRevealed = $true }
          }
        } else { $lastVisibleCode = '' }
      } finally { $frame.Bitmap.Dispose() }
    } else { $lastVisibleCode = '' }
    Start-Sleep -Seconds 1
    if ([DateTimeOffset]::UtcNow -lt $deadline) { $frame = Read-PalworldFrame $Game $ocr }
  }
  throw 'invite-unreadable'
}

function Stop-PalworldWorld($Game, [string]$WorldId) {
  $ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
  if (!$ocr) { throw 'stop-unverified' }
  $frame = Wait-PalworldOptions $Game $ocr $WorldId ([DateTimeOffset]::UtcNow.AddSeconds(25)) -Ending
  if (!$frame) { return }
  try {
    $target = Get-PalworldReturnTarget $frame.Lines
    if (!$target) { throw 'stop-unverified' }
    Click-PalworldTarget $Game $frame $target
  } finally { $frame.Bitmap.Dispose() }

  $confirmed = $false
  $deadline = [DateTimeOffset]::UtcNow.AddSeconds(35)
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    if ($Game.HasExited) { return }
    $frame = Read-PalworldFrame $Game $ocr
    if ($frame) {
      try {
        if ((Test-PalworldWorldPicker $frame.Lines) -or (Get-PalworldMenuTarget $frame.Lines 'title' '')) { return }
        if (!$confirmed) {
          $confirm = Get-PalworldReturnConfirmation $frame.Lines
          if (!$confirm) {
            $dialog = @(Read-PalworldImageRegion $frame.Bitmap $ocr 0.32 0.38 0.36 0.34)
            $confirm = Get-PalworldReturnConfirmation $dialog
          }
          if ($confirm) { Click-PalworldTarget $Game $frame $confirm; $confirmed = $true }
        }
      } finally { $frame.Bitmap.Dispose() }
    }
    Start-Sleep -Milliseconds 750
  }
  throw 'stop-unverified'
}
