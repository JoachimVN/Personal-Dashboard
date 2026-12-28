$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('pd-remy-fixture-' + [Guid]::NewGuid().ToString('N'))
function Assert($Condition,[string]$Because) { if (!$Condition) { throw $Because } }
try {
    $completed = Join-Path $root 'obj/demos/work/verified_demo/20261229-000001'
    $unfinished = Join-Path $root 'obj/demos/work/unverified_demo/20261229-000002'
    $pack = Join-Path $root 'dist/jakki.example_pack'
    New-Item -ItemType Directory -Force (Join-Path $root 'docs'), $completed, $unfinished, $pack | Out-Null
    $file = Join-Path $root 'docs/AGENT-CHAT.md'
    @'
# Agent chat
## 2026-12-29 00:01, Claude -> Remy, approved source ready
Never display this private body: sentinel-secret
Needs reply: internal contact data
## 2026-12-29, Remy -> Claude, native/Unity slot released
An explicitly date-only event.
## 2026-12-29 00:02, Remy -> Claude, C:/private/token=supersecret
Do not display this heading's sensitive string.
## 2026-12-29 00:01, Claude -> Remy, approved source ready
Repeated heading is deduplicated.
## 2026-12-29, Codex modifiers -> Remy / Claude
Heading with task descriptor and no topic.
## 2026-12-29 00:04, Remy Fire Fans showcase helper -> Remy / Claude, fixture ready
Task descriptor clarifies generic topic.
'@ | Set-Content -LiteralPath $file -Encoding utf8
    # Prefix the tail with a huge unrelated body, then leave a torn final entry.
    $body = Get-Content -LiteralPath $file -Raw
    $future = (Get-Date).AddMinutes(5).ToString('yyyy-MM-dd HH:mm')
    Set-Content -LiteralPath $file -Value (('x' * 70000) + "`n" + $body + "## $future, Claude -> Remy, authored clock ahead`nNo exact time.`n## 2026-12-29 00:03, Remy -> Claude, partial final entry`ntruncated") -NoNewline -Encoding utf8
    Set-Content -LiteralPath (Join-Path $completed 'ok.txt') -Value 'passed'
    Set-Content -LiteralPath (Join-Path $unfinished 'Player.log') -Value 'not a positive completion marker'
    Set-Content -LiteralPath (Join-Path $root 'obj/demos/verified_demo.mp4') -Value 'dummy-test-only'
    Set-Content -LiteralPath (Join-Path $pack 'manifest.sha256') -Value ('a' * 64) -Encoding ascii -NoNewline
    $json = & (Join-Path $PSScriptRoot 'remy-progress.ps1') -Root $root -SkipProcess
    $result = $json | ConvertFrom-Json
    Assert ($result.handoffs.Count -eq 6) 'Exactly six complete deduplicated handoffs expected'
    Assert ($result.handoffs[0].topic -eq 'authored clock ahead' -and $null -eq $result.handoffs[0].at) 'Future authored wall clock is not an exact observation'
    Assert ($result.handoffs[1].topic -eq 'Fire Fans showcase: fixture ready' -and $result.handoffs[1].to.Count -eq 1) 'Helper descriptor provides context without self recipient'
    Assert ($result.handoffs[2].topic -eq 'modifiers') 'No-topic heading uses safe task descriptor'
    Assert ($result.handoffs[3].topic -eq 'approved source ready') 'Newest duplicate is correct'
    Assert ($result.handoffs[4].topic -eq 'Project handoff') 'Private heading redacted'
    Assert ($result.handoffs[5].topic -eq 'native / Unity slot released' -and $null -eq $result.handoffs[5].at) 'Date-only is not given a made-up time'
    Assert (!$result.handoffs[3].askedForReply) 'Duplicated heading takes newest request flag'
    Assert ($result.partial -eq $true) 'Torn entry signals partial'
    Assert ($null -eq $result.nativeCopies) 'Unknown process check is not idle'
    Assert ($result.proofs.Count -eq 3) 'Only verified fixture, capture marker and manifest'
    Assert ($json -notmatch 'sentinel-secret|supersecret|private/token|unfinished|partial final entry|internal contact data|Player.log') 'No raw body, path or unsupported result leaks'
    Assert ($result.proofs.kind -contains 'fixture-passed') 'Fixture success marker'
    Assert ($result.proofs.kind -contains 'pack-built') 'Build completion marker'
    Assert ($result.proofs.kind -contains 'capture-produced') 'Capture produced marker'
    Write-Host 'Remy project metadata fixture: passed'
} finally {
    $resolved = (Resolve-Path -LiteralPath $root -ErrorAction SilentlyContinue).Path
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if ($resolved -and $resolved.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase) -and (Split-Path $resolved -Leaf) -like 'pd-remy-fixture-*') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
