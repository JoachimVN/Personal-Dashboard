# Narrow bridge to the installed Auto Resume plugin's own MCP server.
# Called only by the Pi's existing authenticated 'pc exec' channel. No direct
# queue/send, config/database mutation, reset redemption or arbitrary MCP method.
param(
  [Parameter(Mandatory=$true)][ValidateSet('status','pause','resume','cancel','retry')][string]$Action,
  [string]$InterruptionId
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$child = $null

function Send-Rpc($message) {
  $child.StandardInput.WriteLine(($message | ConvertTo-Json -Depth 20 -Compress))
  $child.StandardInput.Flush()
}

function Read-Rpc([int]$id) {
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  while ([DateTime]::UtcNow -lt $deadline) {
    $lineTask = $child.StandardOutput.ReadLineAsync()
    if (!$lineTask.Wait([Math]::Max(1, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds))) {
      throw 'auto-resume-timeout'
    }
    if ($null -eq $lineTask.Result) { throw 'auto-resume-unavailable' }
    $message = $lineTask.Result | ConvertFrom-Json
    if ($message.id -ne $id) { continue }
    if ($message.error -or $message.result.isError) { throw 'auto-resume-refused' }
    return $message.result
  }
  throw 'auto-resume-timeout'
}

function Invoke-Tool([int]$id, [string]$name, $arguments) {
  Send-Rpc @{jsonrpc='2.0';id=$id;method='tools/call';params=@{name=$name;arguments=$arguments}}
  $result = Read-Rpc $id
  if ($null -eq $result.structuredContent) { throw 'auto-resume-unavailable' }
  return $result.structuredContent
}

# Read only title metadata for the exact unresolved threads returned by the
# installed watcher. No turn contents requested, no prompt/preview/path returned.
# Failure is deliberately non-fatal to recovery status and all control actions.
function Get-ThreadTitles($rows) {
  $titles = @{}
  $probe = $null
  try {
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin\codex.exe'
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { return $titles }
    $ids = @($rows | Where-Object { !$_.terminal -and $_.thread_id -cmatch '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' } | Select-Object -ExpandProperty thread_id -Unique | Select-Object -First 32)
    if (!$ids.Count) { return $titles }
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $exe
    $info.Arguments = '--no-daemon app-server --listen stdio://'
    $info.WorkingDirectory = [IO.Path]::GetTempPath()
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
    $probe = [System.Diagnostics.Process]::Start($info)
    $stderr = $probe.StandardError.ReadToEndAsync()
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    function Write-TitleRpc($value) {
      $probe.StandardInput.WriteLine(($value | ConvertTo-Json -Depth 10 -Compress))
      $probe.StandardInput.Flush()
    }
    function Read-TitleRpc([int]$id) {
      while ([DateTime]::UtcNow -lt $deadline) {
        $task = $probe.StandardOutput.ReadLineAsync()
        if (!$task.Wait([Math]::Max(1, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds))) { throw 'title-timeout' }
        if ($null -eq $task.Result) { throw 'title-unavailable' }
        $response = $task.Result | ConvertFrom-Json
        if ($response.id -eq $id) { return $response }
      }
      throw 'title-timeout'
    }
    Write-TitleRpc @{id=1;method='initialize';params=@{clientInfo=@{name='personal-dashboard-recovery-metadata';version='1.0.0'}}}
    $hello = Read-TitleRpc 1
    if ($hello.error) { return $titles }
    Write-TitleRpc @{method='initialized'}
    $next = 2
    foreach ($id in $ids) {
      Write-TitleRpc @{id=$next;method='thread/read';params=@{threadId=$id;includeTurns=$false}}
      $response = Read-TitleRpc $next
      $thread = $response.result.thread
      if (!$response.error -and $thread.id -ceq $id -and $thread.name -is [string] -and $thread.name.Trim()) {
        $name = $thread.name.Trim()
        $titles[$id] = $name.Substring(0, [Math]::Min(240, $name.Length))
      }
      $next++
    }
  } catch {
    # Missing title never prevents the watcher from reporting a pending recovery.
  } finally {
    if ($probe -and !$probe.HasExited) {
      try { $probe.StandardInput.Close(); if (!$probe.WaitForExit(500)) { $probe.Kill() } } catch {}
    }
  }
  return $titles
}

try {
  if ($Action -in @('cancel','retry')) {
    if ($InterruptionId -cnotmatch '^[0-9a-fA-F]{64}$') { throw 'invalid-interruption' }
  } elseif ($InterruptionId) { throw 'invalid-interruption' }

  $exe = Join-Path $env:USERPROFILE '.codex-auto-resume\app\mcp\codex-auto-resume-mcp.exe'
  if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'auto-resume-unavailable' }
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $exe
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $child = [System.Diagnostics.Process]::Start($start)
  $stderr = $child.StandardError.ReadToEndAsync()
  Send-Rpc @{jsonrpc='2.0';id=1;method='initialize';params=@{
    protocolVersion='2024-11-05';capabilities=@{};clientInfo=@{name='personal-dashboard-recovery';version='1.0'}
  }}
  $null = Read-Rpc 1
  Send-Rpc @{jsonrpc='2.0';method='notifications/initialized'}

  if ($Action -ne 'status') {
    $method = switch ($Action) {
      'pause' { 'pause_auto_recovery' }
      'resume' { 'resume_auto_recovery' }
      'cancel' { 'cancel_recovery' }
      'retry' { 'retry_now' }
    }
    $arguments = @{}
    if ($Action -in @('cancel','retry')) {
      # A stale row or guessed identifier must never become a request.
      $list = Invoke-Tool 2 'list_pending' @{}
      $row = @($list.pending | Where-Object { $_.interruption_id -ceq $InterruptionId -and !$_.terminal })
      if ($row.Count -ne 1) { throw 'stale-interruption' }
      if ($Action -eq 'retry') {
        $status = Invoke-Tool 3 'get_status' @{}
        if (!$status.enabled -or $status.observe_only -or !$status.watcher_running -or !$status.watcher.ticking -or
          !$status.settings.recover_usage_limit -or $row[0].category -ne 'usage_limit' -or
          $row[0].state -ne 'waiting_reset' -or $row[0].cancel_requested -or !$row[0].thread_enabled -or
          @($row[0].overlays).Count -ne 0 -or $row[0].hold -or $row[0].not_before -or $row[0].postponed_until) {
          throw 'recovery-not-eligible'
        }
      }
      $arguments.interruption_id = $InterruptionId
    }
    $result = Invoke-Tool 4 $method $arguments
    # MCP isError is checked above; also fail closed if a tool exposes an
    # explicit false outcome in its structured result.
    if (($result.PSObject.Properties.Name -contains 'ok' -and $result.ok -eq $false) -or
      ($result.PSObject.Properties.Name -contains 'success' -and $result.success -eq $false)) {
      throw 'auto-resume-refused'
    }
    @{ok=$true;result=$result} | ConvertTo-Json -Compress -Depth 25
  } else {
    $status = Invoke-Tool 2 'get_status' @{}
    $list = Invoke-Tool 3 'list_pending' @{}
    $titles = Get-ThreadTitles @($list.pending)
    foreach ($row in @($list.pending)) {
      if ($titles.ContainsKey([string]$row.thread_id)) {
        $row | Add-Member -NotePropertyName name -NotePropertyValue $titles[[string]$row.thread_id] -Force
      }
    }
    @{ok=$true;status=$status;pending=@($list.pending)} | ConvertTo-Json -Compress -Depth 25
  }
} catch {
  $safe = @('auto-resume-timeout','auto-resume-unavailable','auto-resume-refused','invalid-interruption','stale-interruption','recovery-not-eligible')
  $code = if ($safe -contains $_.Exception.Message) { $_.Exception.Message } else { 'auto-resume-unavailable' }
  @{ok=$false;error=$code} | ConvertTo-Json -Compress
  exit 1
} finally {
  # Close only the short-lived MCP process created by this script. Never kill
  # the watcher, Codex desktop app, app-server, or the user's running tasks.
  if ($child -and !$child.HasExited) {
    $child.StandardInput.Close()
    if (!$child.WaitForExit(500)) { $child.Kill() }
  }
}
