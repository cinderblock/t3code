<#
.SYNOPSIS
Wait until no T3 Code thread is working or waiting and nobody is using T3 Code, then relaunch through start-t3.ps1.

.DESCRIPTION
For an update that needs a restart without cutting off a running agent or
someone typing. Polls the live database READ-ONLY (never written) for runs that
have started, requests waiting on the user, and clients in use on any machine,
across every project, and Windows for input on this one. Once the count has
been zero for -QuietSeconds straight, it starts start-t3.ps1 -WaitForIdle,
which installs and builds, checks again that nothing started meanwhile (the
build takes minutes), stops the running app and launches the new build.

Run it OUTSIDE the app's process tree, or stopping the app kills it too. From
inside T3 Code (an agent's shell), start it through WMI, which parents it to
the WMI service instead. Use Windows PowerShell: a Store (MSIX) pwsh started
this way has failed to list processes.

  Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{ CommandLine =
    'powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File <repo>\scripts\restart-t3-when-idle.ps1' }

An elevated caller gives an elevated watcher, so the launch needs no UAC click.
Progress goes to C:\temp\t3runs\restart-when-idle.log.

An elevated watcher then stays until the launch has an outcome, because a start
that fails leaves no app to report it. With no app running it launches once
more, and if that fails too it opens the t3-alert.ps1 window. A launcher that
fails with the old app still up (a failed build) opens the same alert without
launching again: nothing was lost, but the update did not land.
#>
[CmdletBinding()]
param(
  # Idle this long, continuously, before restarting. Long enough for a queued
  # follow-up message to start its run (queued runs alone don't count as busy).
  [int]$QuietSeconds = 120,
  [int]$PollSeconds = 20,
  # Give up, without restarting, after this long. 0 waits as long as it takes:
  # with agents busy all day, an idle window can be many hours away.
  [double]$MaxHours = 0,
  # Claude-only: lets a test keep its log and run markers away from the real ones.
  [string]$RunsRoot = 'C:\temp\t3runs'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 't3-toolchain.ps1')
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Database = Join-Path $env:USERPROFILE '.t3\userdata\statev2.sqlite'
$LogPath = Join-Path $RunsRoot 'restart-when-idle.log'
New-Item -ItemType Directory -Force -Path (Split-Path $LogPath) | Out-Null

function Write-Log {
  param([string]$Message)
  $line = "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) $Message"
  # A log write that fails (the file open in an editor) must not end the watch.
  try { Add-Content -Path $LogPath -Value $line -Encoding utf8 } catch {}
  Write-Host $line
}

# One watcher at a time: two would both launch, and the loser's failure hides
# the winner's build. Held for this process's life; a dead holder's is ours.
$watchMutex = New-Object System.Threading.Mutex($false, 'Local\T3CodeIdleRelaunchWatcher')
$ownsWatch = $false
try { $ownsWatch = $watchMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsWatch = $true }
if (-not $ownsWatch) {
  Write-Log "another idle-relaunch watcher is already running; leaving it to relaunch (pid $PID exits)"
  exit 0
}

$node = Get-VitePlusNode
# Fail now, not after the restart, if this shell cannot see the running app.
[void](Get-Win32Processes "Name = 'electron.exe' OR Name LIKE 'T3 Code%'")

$limit = if ($MaxHours -gt 0) { "give up after ${MaxHours}h" } else { 'no time limit' }
Write-Log "watching for idle (quiet ${QuietSeconds}s, poll ${PollSeconds}s, $limit, pid $PID)"
$deadline = if ($MaxHours -gt 0) { (Get-Date).AddHours($MaxHours) } else { [datetime]::MaxValue }
$idleSince = $null
$lastReport = ''
while ($true) {
  # Nothing in one poll may end the watch; a failed poll just counts as busy.
  $busy = @(try { Get-T3Busy $node $Database } catch {
      Write-Log "WARN $($_.Exception.Message)"
      [pscustomobject]@{ status = 'unknown'; title = 'database query failed' }
    })

  if ($busy.Count -gt 0) {
    $idleSince = $null
    $report = ($busy | ForEach-Object { "$($_.status): $($_.title)" } | Sort-Object -Unique) -join '; '
    if ($report -ne $lastReport) { Write-Log "busy ($($busy.Count)) - $report"; $lastReport = $report }
  } elseif ($null -eq $idleSince) {
    $idleSince = Get-Date
    $lastReport = ''
    Write-Log 'idle - waiting out the quiet period'
  } elseif (((Get-Date) - $idleSince).TotalSeconds -ge $QuietSeconds) {
    break
  }

  if ((Get-Date) -ge $deadline) {
    Write-Log "gave up after ${MaxHours}h without an idle window; nothing restarted"
    exit 1
  }
  Start-Sleep -Seconds $PollSeconds
}

# The run directory of the launcher this watcher started. latest.txt is no guide:
# a launch started by hand meanwhile overwrites it, and its run never reports
# ready, so a watcher following it waited forever and held the watcher lock.
# The launcher's transcript header names its process id.
function Get-LauncherRun {
  param($Launcher)
  $since = $Launcher.StartTime.AddSeconds(-2)
  $header = "^Process ID: $($Launcher.Id)\s*$"
  foreach ($dir in Get-ChildItem $RunsRoot -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.CreationTime -ge $since } | Sort-Object Name) {
    $head = Get-Content (Join-Path $dir.FullName 'launcher.log') -TotalCount 20 -ErrorAction SilentlyContinue
    if ($head -match $header) { return $dir.FullName }
  }
}

# Same identity as Get-T3Processes in start-t3.ps1.
function Test-T3Running {
  $electronRoot = (Join-Path $RepoRoot 'node_modules') + '\'
  @(Get-Win32Processes "Name = 'electron.exe' OR Name LIKE 'T3 Code%'" |
      Where-Object { $_.Name -like 'T3 Code*' -or ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($electronRoot, [StringComparison]::OrdinalIgnoreCase)) }
  ).Count -gt 0
}

# No -KeepOpen: this console is hidden, so a failure would wait for an Enter
# nobody can press, holding the launch mutex against any later launch.
function Start-Launcher {
  foreach ($attempt in 1..3) {
    try {
      $launcher = Start-Process -PassThru -FilePath $shell -WindowStyle Hidden -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'start-t3.ps1'), '-WaitForIdle'
      )
      Write-Log "launcher started, pid $($launcher.Id); its run is the newest in $RunsRoot naming that pid"
      return $launcher
    } catch {
      Write-Log "WARN launcher did not start (attempt $attempt): $($_.Exception.Message)"
      Start-Sleep -Seconds 10
    }
  }
}

# ready, slow (it printed its 5-minute warning) or failed. The launcher writes
# every line it prints to its run's launcher.log.
function Wait-LaunchOutcome {
  param($Launcher)
  while ($true) {
    # Read before the log, so a last line written just before exiting is seen.
    $exited = $Launcher.HasExited
    if (-not $script:launchRun) { $script:launchRun = Get-LauncherRun $Launcher }
    if ($script:launchRun) {
      $log = Get-Content (Join-Path $script:launchRun 'launcher.log') -Raw -ErrorAction SilentlyContinue
      if ($log -match '(?m)^\s*ready\s+:') { return 'ready' }
      if ($log -match '(?m)^\s*SLOW\s+:') { return 'slow' }
    }
    if ($exited) { return 'failed' }
    Start-Sleep -Seconds $PollSeconds
  }
}

# A separate process, so the watcher can exit while the alert stays open.
function Show-Failure {
  param([string]$Message, [switch]$AppDown)
  $run = $script:launchRun
  $arguments = @(
    '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', "`"$(Join-Path $PSScriptRoot 't3-alert.ps1')`"", '-Message', "`"$Message`""
  )
  if ($run) { $arguments += @('-RunDir', "`"$run`"") }
  if ($AppDown) { $arguments += '-AppDown' }
  $alert = Start-Process -PassThru -FilePath $shell -ArgumentList $arguments
  Write-Log "ALERT $Message; alert pid $($alert.Id), details in $(Join-Path $RunsRoot 'relaunch-failed.txt')"
}

Write-Log 'idle - starting start-t3.ps1'
$shell = (Get-Process -Id $PID).Path
$elevated = (New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
foreach ($try in 1..2) {
  $script:launchRun = $null
  $launcher = Start-Launcher
  if (-not $launcher) {
    Write-Log 'gave up: the launcher would not start; nothing restarted'
    exit 1
  }
  if (-not $elevated) {
    # It re-launches itself through UAC and exits, so this process says nothing.
    Write-Log 'not elevated: the launcher asks for elevation, and its outcome is not followed'
    exit 0
  }

  $outcome = Wait-LaunchOutcome $launcher
  if ($outcome -eq 'ready') {
    Write-Log "relaunched: backend answered, run $script:launchRun"
    exit 0
  }
  if ($outcome -eq 'slow') {
    Show-Failure 'The backend has not answered after 5 minutes. The app may still come up.'
    exit 1
  }
  # 0xC000013A: Ctrl+C reached the launcher's console, or the console was closed.
  $cause = if ($launcher.ExitCode -eq -1073741510) { ' Its console was closed or got Ctrl+C.' } else { '' }
  Write-Log "launcher failed (exit $($launcher.ExitCode)), run $script:launchRun$cause"
  if (Test-T3Running) {
    Write-Log 'the running app is still up; not launching again'
    Show-Failure "The relaunch failed, so the update was not applied.$cause"
    exit 1
  }
  if ($try -eq 1) { Write-Log 'no app is running; launching once more' }
}
Show-Failure 'The launcher failed twice, and no T3 Code is running.' -AppDown
exit 1
