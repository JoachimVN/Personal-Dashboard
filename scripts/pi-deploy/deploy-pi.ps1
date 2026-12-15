<#
.SYNOPSIS
  Deploys a committed branch of a private Games app (Palworld Tools) to the Raspberry Pi.

.DESCRIPTION
  Zips the commit with `git archive` (committed files only, never the working tree or saves)
  and streams it over SSH to the Pi's deploy-gate, which installs it, restarts the app's
  service, checks that it answers and rolls back if it does not. See README.md here.

.EXAMPLE
  .\deploy-pi.ps1                 # deploy Palworld's main
  .\deploy-pi.ps1 -Status         # what the Pi runs now
  .\deploy-pi.ps1 -Rollback       # put the previous install back
#>
param(
  [string]$App = 'palworld',
  [string]$Repo = (Join-Path $env:USERPROFILE 'GitHub\Palworld'),
  [string]$Ref = 'main',
  [string]$SshHost = 'pi-deploy',
  [switch]$Status,
  [switch]$Rollback,
  [switch]$AllowUnpushed
)
$ErrorActionPreference = 'Stop'

if ($Status) { ssh $SshHost status; exit $LASTEXITCODE }
if ($Rollback) { ssh $SshHost rollback $App; exit $LASTEXITCODE }

$commit = (git -C $Repo rev-parse --verify "$Ref^{commit}").Trim()
if ($LASTEXITCODE) { throw "No commit '$Ref' in $Repo" }
if (-not $AllowUnpushed) {
  git -C $Repo fetch --quiet origin $Ref 2>$null
  $remote = (git -C $Repo rev-parse --verify "origin/$Ref" 2>$null)
  if ($remote -and $remote.Trim() -ne $commit) {
    throw "$Ref ($($commit.Substring(0,7))) is not what origin/$Ref has ($($remote.Trim().Substring(0,7))). Push first, or pass -AllowUnpushed."
  }
}

Write-Host "Deploying $App $Ref ($($commit.Substring(0,7))) to $SshHost ..."
# cmd pipes raw bytes; Windows PowerShell 5.1 would re-encode a binary pipe as text.
$archive = "git -C `"$Repo`" archive --format=zip $commit -- . `":(exclude).github`""
cmd /d /c "$archive | ssh $SshHost deploy $App $commit"
exit $LASTEXITCODE
