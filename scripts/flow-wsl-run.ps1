[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.json') -Raw | ConvertFrom-Json
$log = Join-Path $PSScriptRoot $(if ($CheckOnly) { 'probe.log' } else { 'last-run.log' })
$arguments = @('-d', $config.Distro, '--exec', '/usr/bin/python3',
    ($config.Repo + '/scripts/flow_local_runner.py'),
    '--gh', $config.Gh, '--gh-cwd', $config.GhCwd, '--state-dir', $config.StateDir)
if ($CheckOnly) { $arguments += '--check-auth' } else { $arguments += '--publish' }
& wsl.exe @arguments *> $log
exit $LASTEXITCODE
