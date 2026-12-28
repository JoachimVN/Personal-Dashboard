# Read-only progress snapshot from the user's existing AGD project. The Pi
# invokes this exact script with no arguments. -Root is for offline tests.
param([string]$Root = (Join-Path $env:USERPROFILE 'GitHub\agd-mods'), [switch]$SkipProcess)
$ErrorActionPreference = 'Stop'
$script:partial = $false
$script:deadline = [Diagnostics.Stopwatch]::StartNew()
$script:cutoff = [DateTime]::UtcNow.AddDays(-7)

function Get-Stamp([DateTime]$DateTime) { $DateTime.ToUniversalTime().ToString('o') }
function Get-Id([string]$Value) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace('-','').Substring(0,24).ToLowerInvariant() }
    finally { $hash.Dispose() }
}
function Test-SafeDirectory([string]$Directory) {
    if (![IO.Directory]::Exists($Directory)) { return $false }
    try { return !([IO.DirectoryInfo]::new($Directory).Attributes -band [IO.FileAttributes]::ReparsePoint) }
    catch { return $false }
}
function Get-Actor([string]$Value) {
    switch -Regex ($Value.Trim()) {
        '^Remy(?:\b|$)' { return 'Remy' }
        '^Claude(?:\b|$)' { return 'Claude' }
        '^Codex(?:\b|$)' { return 'Codex' }
        '^(Astra|Helper)(?:\b|$)' { return 'Helper' }
    }
    return $null
}
function Get-SafeTopic([string]$Topic) {
    $value = ($Topic.Trim() -replace '\s+', ' ' -replace '(?i)\bnative/Unity\b','native / Unity' -replace '(?i)\bVFX/SFX\b','VFX / SFX')
    # Headings are already workspace-visible, unlike agent transcripts. Still
    # refuse unexpected paths, URLs, credentials, emails, and opaque IDs.
    # Do not echo suspicious input, even partially, into the Pi cache.
    if (!$value -or $value.Length -gt 120 -or $value -match '(?i)https?://|[\\]|(?:[A-Za-z]:|~|\.\.)/|[A-Za-z0-9_.-]/[A-Za-z0-9_.-]|\S+@\S+|(?:api.?key|token|password|secret|bearer|credential)\s*[:=]|[a-z0-9_-]{32,}|[`<>\p{C}]') {
        return 'Project handoff'
    }
    return $value
}

function Get-Handoffs {
    $file = Join-Path $Root 'docs\AGENT-CHAT.md'
    if (!(Test-SafeDirectory (Join-Path $Root 'docs')) -or ![IO.File]::Exists($file)) { $script:partial = $true; return }
    try {
        if ([IO.FileInfo]::new($file).Attributes -band [IO.FileAttributes]::ReparsePoint) { $script:partial = $true; return }
        $sharing = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.FileStream]::new($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,$sharing)
        try {
            $count = [int][Math]::Min(65536,$stream.Length)
            $offset = $stream.Length - $count
            $stream.Position = $offset
            $buffer = New-Object byte[] $count
            $total = 0
            while ($total -lt $count) { $n = $stream.Read($buffer,$total,$count-$total); if (!$n) { break }; $total += $n }
            $tail = [Text.Encoding]::UTF8.GetString($buffer,0,$total)
        } finally { $stream.Dispose() }
        if ($offset -gt 0) {
            # We may have started in a multibyte line or mid-message. Drop it.
            $newline = $tail.IndexOf("`n")
            if ($newline -lt 0) { $script:partial = $true; return }
            $tail = $tail.Substring($newline + 1)
        }
        $complete = $tail.EndsWith("`n")
        $blocks = [regex]::Matches($tail, '(?ms)^## (?<heading>[^\r\n]+)\r?\n(?<body>.*?)(?=^## |\z)')
        $seen = @{}
        $rows = New-Object 'System.Collections.Generic.List[object]'
        for ($i = $blocks.Count - 1; $i -ge 0 -and $rows.Count -lt 20; $i--) {
            if (!$complete -and $i -eq $blocks.Count-1) { $script:partial = $true; continue }
            $block = $blocks[$i]
            $heading = $block.Groups['heading'].Value.Trim()
            if ($heading -notmatch '^(?<date>\d{4}-\d{2}-\d{2})(?: (?<time>\d{2}:\d{2}))?,\s*(?<content>.+)$') { continue }
            $date = $Matches.date; $time = $Matches.time; $content = $Matches.content
            $at = $null
            try {
                $day = [DateTime]::ParseExact($date,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
                if ($time) {
                    $local = [DateTime]::ParseExact("$date $time",'yyyy-MM-dd HH:mm',[Globalization.CultureInfo]::InvariantCulture)
                    # Ambiguous DST wall-time cannot be made into an exact instant.
                    if (!( [TimeZoneInfo]::Local.IsAmbiguousTime($local) -or [TimeZoneInfo]::Local.IsInvalidTime($local)) -and
                        $local.ToUniversalTime() -le [DateTime]::UtcNow) {
                        $at = Get-Stamp $local
                    }
                }
            } catch { continue }
            $actor = $null; $to = @(); $topic = ''; $subject = ''
            if ($content -match '^(?<sender>.+?)\s*->\s*(?<recipient>[^,]+?)(?:,\s*(?<topic>.+))?$') {
                $sender = $Matches.sender; $recipient = $Matches.recipient; $topic = $Matches.topic
                $actor = Get-Actor $sender
                $to = @($recipient -split '[/&+]' | ForEach-Object { Get-Actor $_ } | Where-Object { $_ -and $_ -ne $actor } | Select-Object -Unique -First 4)
                # Existing helper headings frequently omit the optional topic, or
                # say only "source ready". Their safe sender descriptor is already
                # the task's workspace-visible name. Keep that useful context.
                $subject = ($sender -replace '^(?i:Remy|Claude|Codex|Astra|Helper)\b\s*','' -replace '(?i)\s+helper\s*$','').Trim()
            } elseif ($content -match '^(?<sender>Remy|Claude|Codex|Astra|Helper)\b[\s,]+(?<topic>.+)$') {
                $sender = $Matches.sender; $topic = $Matches.topic; $actor = Get-Actor $sender
            }
            if (!$actor) { continue }
            $safeTopic = Get-SafeTopic $topic
            $safeSubject = Get-SafeTopic $subject
            if ($safeSubject -ne 'Project handoff') {
                if ($safeTopic -eq 'Project handoff' -and !$topic) { $safeTopic = $safeSubject }
                elseif ($safeTopic -ne 'Project handoff' -and $safeTopic.IndexOf($safeSubject,[StringComparison]::OrdinalIgnoreCase) -lt 0) {
                    $joined = "${safeSubject}: $safeTopic"
                    if ($joined.Length -le 120) { $safeTopic = $joined }
                }
            }
            $id = Get-Id $heading
            if ($seen.ContainsKey($id)) { continue }; $seen[$id] = $true
            $rows.Add([pscustomobject]@{id=$id; at=$at; date=$date; from=$actor; to=@($to); topic=$safeTopic;
                askedForReply=($block.Groups['body'].Value -match '(?im)^\s*Needs reply\s*:')})
        }
        return $rows.ToArray()
    } catch { $script:partial = $true }
}

function Get-RecentDirs([string]$Dir, [int]$Limit, [int]$Keep, [string]$Pattern) {
    if (!(Test-SafeDirectory $Dir)) { $script:partial = $true; return }
    $entries = New-Object 'System.Collections.Generic.List[object]'
    $scanned = 0
    try {
        foreach ($name in [IO.Directory]::EnumerateDirectories($Dir)) {
            if (++$scanned -gt $Limit -or $script:deadline.ElapsedMilliseconds -gt 1600) { $script:partial = $true; break }
            $info = [IO.DirectoryInfo]::new($name)
            if ($info.Name -notmatch $Pattern -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $info.LastWriteTimeUtc -lt $script:cutoff) { continue }
            $entries.Add($info)
        }
    } catch { $script:partial = $true }
    return $entries | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First $Keep
}

function Get-Proof([string]$File, [string]$Kind, [string]$Label, [switch]$Manifest) {
    if (![IO.File]::Exists($File)) { return }
    try {
        $info = [IO.FileInfo]::new($File)
        if ($info.Length -le 0 -or ($Manifest -and $info.Length -notin @(64,65,66)) -or
            ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $info.LastWriteTimeUtc -lt $script:cutoff -or
            $info.LastWriteTimeUtc -gt [DateTime]::UtcNow.AddMinutes(5)) { return }
        $stamp = Get-Stamp $info.LastWriteTimeUtc
        # Only a positive marker; raw logs, save/settings backups, media and
        # hashes are never open/read. No claims about final visual quality.
        [pscustomobject]@{id=(Get-Id "$Kind|$Label|$stamp"); kind=$Kind; label=$Label; at=$stamp}
    } catch { $script:partial = $true }
}

function Get-Proofs {
    $demos = Join-Path $Root 'obj\demos'
    $work = Join-Path $demos 'work'
    $proofs = New-Object 'System.Collections.Generic.List[object]'
    if ((Test-SafeDirectory (Join-Path $Root 'obj')) -and (Test-SafeDirectory $demos)) {
        foreach ($fixture in @(Get-RecentDirs $work 512 12 '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$')) {
            if ($script:deadline.ElapsedMilliseconds -gt 1600) { $script:partial = $true; break }
            $label = $fixture.Name -replace '_',' '
            foreach ($take in @(Get-RecentDirs $fixture.FullName 256 2 '^\d{8}-\d{6}$')) {
                $proof = Get-Proof (Join-Path $take.FullName 'ok.txt') 'fixture-passed' $label
                if ($proof) { $proofs.Add($proof) }
            }
            $proof = Get-Proof (Join-Path $demos ($fixture.Name + '.mp4')) 'capture-produced' $label
            if ($proof) { $proofs.Add($proof) }
        }
    } else { $script:partial = $true }
    foreach ($pack in @(Get-RecentDirs (Join-Path $Root 'dist') 256 18 '^jakki\.[a-z0-9_.-]{1,55}$')) {
        if ($script:deadline.ElapsedMilliseconds -gt 1600) { $script:partial = $true; break }
        $proof = Get-Proof (Join-Path $pack.FullName 'manifest.sha256') 'pack-built' ($pack.Name.Substring(6) -replace '_',' ') -Manifest
        if ($proof) { $proofs.Add($proof) }
    }
    return $proofs | Sort-Object at -Descending | Select-Object -First 18
}

if (!(Test-SafeDirectory $Root)) { throw 'project-unavailable' }
$handoffs = @(Get-Handoffs)
$proofs = @(Get-Proofs)
$copies = $null
if (!$SkipProcess) {
    try {
        # Existing isolated copies have these exact executable names. Do not
        # inspect command lines, owner chats, lock files or even process logs.
        $copies = @(Get-Process -Name 'AGD Test 1','AGD Test 2','AGD Test 3' -ErrorAction SilentlyContinue |
            ForEach-Object { [int]$_.ProcessName.Substring(9) } | Sort-Object -Unique)
    } catch { $script:partial = $true }
}
$result = [pscustomobject]@{version=1; observedAt=(Get-Stamp ([DateTime]::UtcNow)); handoffs=$handoffs;
    nativeCopies=$copies; proofs=$proofs; partial=$script:partial}
$result | ConvertTo-Json -Depth 7 -Compress
