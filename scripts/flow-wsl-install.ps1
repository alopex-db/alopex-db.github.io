[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$Distro = 'Ubuntu-24.04',
    [string]$CommitSha,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$taskName = 'AlopexDB-Flow-WSL'
$description = 'AlopexDB flow collector, installed by flow-wsl-install.ps1'
$directory = Join-Path $env:LOCALAPPDATA 'AlopexFlow'
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($Uninstall) {
    if (!$existing) { return }
    if ($existing.Description -ne $description) { throw 'Task ownership could not be verified.' }
    if ($PSCmdlet.ShouldProcess($taskName, 'Unregister collector task')) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    return
}
if ($existing) { throw 'Collector task already exists. Uninstall it explicitly before installing a new revision.' }
if ($CommitSha -notmatch '^[a-f0-9]{40}$') { throw 'Specify the merged 40-character source commit SHA.' }
if ((Test-Path -LiteralPath (Join-Path $directory 'config.json')) -or
    (Test-Path -LiteralPath (Join-Path $directory 'flow-wsl-run.ps1'))) {
    throw 'An existing installation configuration is present. Review it before reinstalling.'
}
$gh = (Get-Command gh.exe -ErrorAction Stop).Source
function Invoke-FlowWsl([string[]]$Arguments) {
    $result = & wsl.exe -d $Distro --exec @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'WSL command failed.' }
    return $result
}
$homePath = (Invoke-FlowWsl @('printenv', 'HOME')).Trim()
$ghPath = (Invoke-FlowWsl @('wslpath', '-a', '-u', $gh)).Trim()
$ghCwd = (Invoke-FlowWsl @('wslpath', '-a', '-u', $env:USERPROFILE)).Trim()
if (!$homePath.StartsWith('/') -or !$ghPath.StartsWith('/') -or !$ghCwd.StartsWith('/')) {
    throw 'WSL path conversion failed.'
}
$root = "$homePath/.local/share/alopex-flow"
$repo = "$root/releases/$CommitSha"
$state = "$homePath/.local/state/alopex-flow"
if (!$PSCmdlet.ShouldProcess($taskName, "Install pinned WSL collector $CommitSha")) { return }
Invoke-FlowWsl @('mkdir', '-p', "$root/releases") | Out-Null
$exists = $false
try {
    Invoke-FlowWsl @('test', '-d', $repo) | Out-Null
    $exists = $true
} catch {}
if (!$exists) {
    Invoke-FlowWsl @('git', 'init', '--quiet', $repo) | Out-Null
    Invoke-FlowWsl @('git', '-C', $repo, 'remote', 'add', 'origin', 'https://github.com/alopex-db/alopex-db.github.io.git') | Out-Null
    Invoke-FlowWsl @('git', '-C', $repo, 'fetch', '--quiet', '--depth=1', 'origin', $CommitSha) | Out-Null
    Invoke-FlowWsl @('git', '-C', $repo, 'sparse-checkout', 'set', '--no-cone', '/scripts/') | Out-Null
    Invoke-FlowWsl @('git', '-C', $repo, 'checkout', '--quiet', '--detach', 'FETCH_HEAD') | Out-Null
}
$head = (Invoke-FlowWsl @('git', '-C', $repo, 'rev-parse', 'HEAD')).Trim()
$dirty = Invoke-FlowWsl @('git', '-C', $repo, 'status', '--porcelain')
if ($head -ne $CommitSha -or $dirty) { throw 'Pinned release does not match or has local changes.' }
[void](New-Item -ItemType Directory -Force -Path $directory)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'flow-wsl-run.ps1') -Destination (Join-Path $directory 'flow-wsl-run.ps1')
@{ Distro = $Distro; Repo = $repo; Gh = $ghPath; GhCwd = $ghCwd; StateDir = $state; CommitSha = $CommitSha } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $directory 'config.json') -Encoding UTF8
$wrapper = Join-Path $directory 'flow-wsl-run.ps1'
$exe = Join-Path $PSHOME 'powershell.exe'
if (!(Test-Path -LiteralPath $exe)) { $exe = Join-Path $PSHOME 'pwsh.exe' }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 55)
$probe = "$taskName-Probe-$([guid]::NewGuid().ToString('N'))"
$registered = $false
try {
    $probeAction = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -File "' + $wrapper + '" -CheckOnly')
    Register-ScheduledTask -TaskName $probe -Action $probeAction -Principal $principal -Settings $settings -Description $description | Out-Null
    $registered = $true
    $started = Get-Date
    Start-ScheduledTask -TaskName $probe
    $deadline = $started.AddMinutes(3)
    do {
        Start-Sleep -Seconds 2
        $info = Get-ScheduledTaskInfo -TaskName $probe
        $task = Get-ScheduledTask -TaskName $probe
    } while (($info.LastRunTime -lt $started.AddSeconds(-2) -or $task.State -eq 'Running' -or $task.State -eq 'Queued') -and (Get-Date) -lt $deadline)
    if ($info.LastRunTime -lt $started.AddSeconds(-2) -or $task.State -in @('Running', 'Queued')) {
        throw "Scheduled-context probe did not complete. See $directory\probe.log."
    }
    $probeResult = Get-Content -LiteralPath (Join-Path $directory 'probe.log') -Raw | ConvertFrom-Json
    if ($info.LastTaskResult -eq 1 -and $probeResult.authenticated_and_repo_push -eq $false) {
        Write-Warning "GitHub access is unavailable in the task context. The collector will retry with backoff. Actions remains the fallback."
    } elseif ($info.LastTaskResult -ne 0 -or $probeResult.authenticated_and_repo_push -ne $true) {
        throw "Scheduled-context probe failed. See $directory\probe.log."
    }
} catch {
    Remove-Item -LiteralPath (Join-Path $directory 'config.json'), $wrapper -Force -ErrorAction SilentlyContinue
    throw
} finally {
    if ($registered) { Unregister-ScheduledTask -TaskName $probe -Confirm:$false -ErrorAction SilentlyContinue }
}
$action = New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -File "' + $wrapper + '"')
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $description | Out-Null
Start-ScheduledTask -TaskName $taskName
"Installed $taskName for $user. The first collection is running. Logs are in $directory."
