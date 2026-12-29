# Fixed native preference action; no Claude CLI, session, prompt or managed-policy writes.
param([Parameter(Mandatory=$true)][ValidateSet('status','enable','disable')][string]$Action)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    if ($env:CLAUDE_CONFIG_DIR -or [Environment]::GetEnvironmentVariable('CLAUDE_CONFIG_DIR','User') -or [Environment]::GetEnvironmentVariable('CLAUDE_CONFIG_DIR','Machine')) {
        @{ok=$false;error='unsupported-config-scope'} | ConvertTo-Json -Compress
        exit 1
    }
    $registry='clear'
    # Conservative: a present ClaudeCode policy key makes the toggle read-only.
    foreach ($key in @('HKLM:\SOFTWARE\Policies\ClaudeCode','HKCU:\SOFTWARE\Policies\ClaudeCode','HKLM:\SOFTWARE\WOW6432Node\Policies\ClaudeCode')) {
        if (Test-Path -LiteralPath $key) { $registry='managed' }
    }
    $node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    & $node.Source (Join-Path $PSScriptRoot 'claude-auto-continue.mjs') $Action $registry
    exit $LASTEXITCODE
} catch {
    @{ok=$false;error='settings-unavailable'} | ConvertTo-Json -Compress
    exit 1
}
