param(
  [Parameter(Mandatory = $true)]
  [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$serverRoot = Join-Path $repoRoot 'server'
$logRoot = Join-Path $serverRoot '.data'
New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$logPath = Join-Path $logRoot 'windows-startup.log'

try {
  foreach ($requiredPath in @($NodePath, (Join-Path $serverRoot '.env'),
      (Join-Path $repoRoot 'client/dist/index.html'),
      (Join-Path $repoRoot 'node_modules/tsx/dist/cli.mjs'))) {
    if (-not (Test-Path -LiteralPath $requiredPath)) {
      throw "Missing required file: $requiredPath. See the Windows recovery steps in README.md."
    }
  }
  # A task may inherit an old PATH until the next login. Include Node explicitly.
  $env:PATH = "$(Split-Path -Parent $NodePath);$env:PATH"
  $env:NODE_ENV = 'production'
  Set-Location -LiteralPath $serverRoot
  Add-Content -LiteralPath $logPath -Value "`n[$(Get-Date -Format o)] Starting dashboard"
  # Invoke Node directly so Task Scheduler tracks the server's lifetime and exit code.
  $tsxPath = Join-Path $repoRoot 'node_modules/tsx/dist/cli.mjs'
  # Windows PowerShell treats redirected native stderr as an error record. Separate
  # process redirection lets harmless provider warnings reach the log without stopping Node.
  $serverProcess = Start-Process -FilePath $NodePath -ArgumentList ('"{0}" "src/index.ts"' -f $tsxPath) `
    -WorkingDirectory $serverRoot -WindowStyle Hidden -Wait -PassThru `
    -RedirectStandardOutput (Join-Path $logRoot 'windows-server.log') `
    -RedirectStandardError (Join-Path $logRoot 'windows-server-error.log')
  Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] Server exited: $($serverProcess.ExitCode)"
  exit $serverProcess.ExitCode
} catch {
  Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] $($_.Exception.Message)"
  exit 1
}
