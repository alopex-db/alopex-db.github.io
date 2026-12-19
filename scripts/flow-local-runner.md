# Local development flow collector

## Ownership

The public data branch remains the source of truth. The browser reads the same
`live/v2/` versioned JSON and Pages remains independent. A local timer starts the
collector periodically. The collector selects only streams that are due.
GitHub Actions remains the fallback. Use one local collector at a time.

| Stream | Interval |
| --- | --- |
| ci | 15 minutes |
| prs, reviews | 30 minutes |
| routing, interventions | 1 hour |
| owners | 2 hours |
| dependencies, lifecycle | 3 hours |
| resources, local | 6 hours |

A successful or partial local publication adds `collector: local` to the
envelope. A scheduled Actions run skips that stream while its timestamp is
within twice the interval plus five minutes and its definition matches. Missing, failed, retained, stale or
unreadable local observations allow the Actions run to proceed. Pushes and
manual dispatches still collect normally. A stopped or sleeping PC cannot
collect until it resumes, and Actions fallback may itself be delayed.

Existing pinned releases continue to write v1. Updating a local installation
requires explicitly installing a reviewed commit. No timer is installed or
changed by a site build or by the v2 migration.

## Install on Linux with systemd

Use an existing signed-in `gh` with write access to the site repository, Git,
Python 3.11 or later, and a running systemd user manager. From the reviewed
source, install a pinned merged commit:

```sh
python3 scripts/flow_linux_install.py --commit <merged-40-character-sha> --gh "$(command -v gh)"
systemctl --user status alopex-flow-collector.timer
journalctl --user -u alopex-flow-collector.service -n 20 --no-pager
```

The installer creates a separate pinned checkout and a five-minute user timer.
It checks existing GitHub access without copying credentials. It refuses to
overwrite an existing installation. The user manager must remain active for
collection to continue. Stop collection with
`systemctl --user disable --now alopex-flow-collector.timer`. An already running
service can finish. Check the public stream's `collector` and `attempted_at`
after the first run. A timer being active does not prove publication succeeded.

For an upgrade, stop the timer, wait for the service to finish, verify the
checkout is clean, fetch main and check out the reviewed merged SHA with
`git -C ~/.local/share/alopex-flow-collector/source checkout --detach <sha>`.
Check access with the pinned runner before restarting the timer. Preserve the
state directory and inspect the journal after the first run.

## Install on Windows with WSL

Prerequisites are a running or startable WSL distribution with Python 3 and
Git, the Windows GitHub CLI already signed in with write access to the site
repository, and permission to register a task for the current interactive
Windows user. No token is copied, read or stored by these scripts.

Run from the repository's scripts directory after reviewing the merged commit.

```powershell
.\flow-wsl-install.ps1 -Distro Ubuntu-24.04 -CommitSha <merged-40-character-sha>
```

The installer fetches only the pinned commit and checks the checkout. A
short-lived scheduled probe checks the actual task context before the
collector task is registered. The task uses the current user's existing
Windows GitHub CLI login. If GitHub access is unavailable, the task is still
registered and retries with a backoff from 30 minutes to six hours. It does
not publish until access is confirmed. Actions remains the fallback.
Review `%LOCALAPPDATA%\AlopexFlow\probe.log` and `last-run.log` for the
observed stage and HTTP status. The scripts do not change authentication settings.

Check status with

```powershell
Get-ScheduledTask -TaskName AlopexDB-Flow-WSL
Get-ScheduledTaskInfo -TaskName AlopexDB-Flow-WSL
Get-Content "$env:LOCALAPPDATA\AlopexFlow\last-run.log"
```

The WSL state file contains only per-stream timestamps and outcomes. The
Windows log contains the last run's summary. A lock and the task's
IgnoreNew setting prevent overlapping runs. GitHub file SHA checks prevent
stale overwrites. A failed publication retains the previous public data.

Uninstall the task with

```powershell
.\flow-wsl-install.ps1 -Uninstall
```

This leaves the pinned checkout, state and logs for inspection. To upgrade,
uninstall the task, review the new commit, and install that commit. Preserve
or archive the previous configuration before reinstalling. The installer
refuses to overwrite an existing configuration.

## Install on macOS

The same Python collector can run as a per-user LaunchAgent. Install Git,
Python 3 and the existing signed-in `gh` CLI first. From the reviewed,
merged source run

```sh
python3 scripts/flow_macos_install.py --commit <merged-40-character-sha>
```

The installer pins the source and probes GitHub access in the actual
LaunchAgent context. If access is unavailable, it registers the five-minute
interval and retries with backoff. Actions remains the fallback until local
publication succeeds. The computer must be awake and the user logged in. Logs are in
`~/Library/Logs/AlopexFlow/`.

```sh
launchctl print "gui/$(id -u)/com.alopex-db.flow-collector"
python3 scripts/flow_macos_install.py --uninstall
```

Uninstall retains the checkout, state and logs. Uninstall before upgrading.
Use one local collector at a time for this repository.

## Manual checks

From WSL, use the existing `gh` executable or the Windows executable through
WSL interop. The following checks authentication and repository permission
without printing or exporting a token.

```sh
python3 scripts/flow_local_runner.py --check-auth
python3 scripts/flow_local_runner.py --stream prs --force
```

The second command collects without publishing. Add `--publish` only when
ready to update the fixed data branch. The `--gh` and `--gh-cwd` options select
the executable and its working directory. The collector never fetches or runs
new source code automatically.

## Acceptance and recovery

The installer probe verifies the scheduled execution context. After the first
run, verify the task result, `last-run.log`, and the stream's public
`collector` and `attempted_at` fields. Compare the browser's freshness panel.
A successful CLI permission probe alone does not prove that a write succeeded.
Inspect the actual published envelope before relying on local ownership.
