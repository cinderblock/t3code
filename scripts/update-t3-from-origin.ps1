<#
.SYNOPSIS
Fast-forward this checkout's master to origin/master and, when it moved, hand
the relaunch to restart-t3-when-idle.ps1.

.DESCRIPTION
For a machine that runs the fork but where no one develops: nothing else would
pull the work merged elsewhere. Run hourly by Task Scheduler; -Register creates
that task. It only fast-forwards: a checkout that is off master, dirty, or ahead
of origin is left alone and logged, since someone is working in it.

The watcher waits until no T3 Code turn is running, then installs, builds and
relaunches. It is started through WMI with Windows PowerShell, as its header
asks, so it outlives this task.

Progress goes to C:\temp\t3runs\update-from-origin.log. A failure exits 1,
which Task Scheduler shows as the task's last result.
#>
[CmdletBinding()]
param(
  # Create or replace the hourly task "T3 Code fork update", then exit.
  [switch]$Register,
  # Claude-only: lets a test keep its log away from the real one.
  [string]$RunsRoot = 'C:\temp\t3runs'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TaskName = 'T3 Code fork update'

if ($Register) {
  $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  # A headless console: -WindowStyle Hidden alone still flashes a window every hour.
  $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -WorkingDirectory $RepoRoot `
    -Argument "--headless `"$windowsPowerShell`" -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  # Elevated, like the logon task that starts the app, so the relaunch needs no UAC click.
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Hours 1)
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
  Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Principal $principal -Trigger $trigger `
    -Settings $settings -Description "Fast-forwards $RepoRoot to origin/master and relaunches T3 Code when idle." -Force |
    Out-Null
  Write-Host "registered '$TaskName': hourly, runs $PSCommandPath"
  exit 0
}

$LogPath = Join-Path $RunsRoot 'update-from-origin.log'
New-Item -ItemType Directory -Force -Path $RunsRoot | Out-Null

function Write-Log {
  param([string]$Message)
  $line = "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) $Message"
  Add-Content -Path $LogPath -Value $line -Encoding utf8
  Write-Host $line
}

# Native git, failing on a non-zero exit. Windows PowerShell turns git's
# progress on stderr into errors under 'Stop', so stderr is folded into output.
function Invoke-Git {
  $ErrorActionPreference = 'Continue'
  $output = & git -C $RepoRoot @args 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed (exit $LASTEXITCODE): $($output -join ' ')" }
  $output
}

try {
  # A hidden scheduled run has nobody to answer a host-key or passphrase prompt.
  $env:GIT_TERMINAL_PROMPT = '0'
  if (-not (& git -C $RepoRoot config --get core.sshCommand)) { $env:GIT_SSH_COMMAND = 'ssh -o BatchMode=yes' }

  $branch = Invoke-Git rev-parse --abbrev-ref HEAD
  if ($branch -ne 'master') { Write-Log "skipped: checkout is on $branch, not master"; exit 0 }
  if (Invoke-Git status --porcelain --untracked-files=no) { Write-Log 'skipped: checkout has uncommitted changes'; exit 0 }

  Invoke-Git fetch --quiet origin master | Out-Null
  $local = Invoke-Git rev-parse HEAD
  $remote = Invoke-Git rev-parse origin/master
  if ($local -eq $remote) { exit 0 }
  $ahead = [int](Invoke-Git rev-list --count origin/master..HEAD)
  if ($ahead -gt 0) { Write-Log "skipped: master has $ahead commit(s) not on origin/master"; exit 0 }

  # A launcher mid-build must not have its tree moved under it; the next run catches up.
  $launchMutex = New-Object System.Threading.Mutex($false, 'Local\T3CodeDesktopLauncher')
  $launcherIdle = $false
  try { $launcherIdle = $launchMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $launcherIdle = $true }
  if (-not $launcherIdle) { Write-Log 'skipped: a launch is in progress'; exit 0 }
  try {
    Invoke-Git merge --ff-only --quiet origin/master | Out-Null
  } finally {
    $launchMutex.ReleaseMutex()
  }
  $count = [int](Invoke-Git rev-list --count "$local..$remote")
  Write-Log "updated: $($local.Substring(0, 10)) -> $($remote.Substring(0, 10)) ($count commit(s))"

  $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $watcher = Join-Path $PSScriptRoot 'restart-t3-when-idle.ps1'
  $started = Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{
    CommandLine      = "`"$windowsPowerShell`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watcher`""
    CurrentDirectory = $RepoRoot
  }
  if ($started.ReturnValue -ne 0) { throw "starting the idle watcher failed (Win32_Process.Create returned $($started.ReturnValue))" }
  Write-Log "idle watcher started, pid $($started.ProcessId); see $(Join-Path $RunsRoot 'restart-when-idle.log')"
} catch {
  Write-Log "FAILED $($_.Exception.Message)"
  exit 1
}
