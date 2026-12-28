# Shared by the launcher scripts; dot-source it: . (Join-Path $PSScriptRoot 't3-toolchain.ps1')

# vite-plus before 1.10 installed to ~\.vite-plus with node.exe in its bin;
# 1.10 installs to %LOCALAPPDATA%\vite-plus with node.exe in data\fallback-bin.
# VP_HOME overrides both. A hidden or WMI-started shell has no profile, so the
# PATH entries the installer wrote cannot be relied on.
function Get-VitePlusHome {
  $candidates = @($env:VP_HOME, (Join-Path $env:LOCALAPPDATA 'vite-plus'), (Join-Path $env:USERPROFILE '.vite-plus')) |
    Where-Object { $_ }
  foreach ($candidate in $candidates) {
    if (Test-Path (Join-Path $candidate 'bin\vp.exe')) { return $candidate }
  }
  throw "vite-plus not found: no bin\vp.exe under $($candidates -join ', '). Install it from https://vite.plus."
}

function Get-VitePlusNode {
  $vpHome = Get-VitePlusHome
  foreach ($relative in 'bin\node.exe', 'data\fallback-bin\node.exe') {
    $node = Join-Path $vpHome $relative
    if (Test-Path $node) { return $node }
  }
  throw "vite-plus at $vpHome has no node.exe in bin or data\fallback-bin. Run 'vp env setup'."
}

# The pnpm that vite-plus cached for this version: pnpm.exe in newer releases,
# pnpm.cjs (run with node) in older ones. Returns the command and its leading
# arguments, or $null when that version is not cached.
function Get-VitePlusPnpm {
  param([string]$Version)
  $vpHome = Get-VitePlusHome
  foreach ($root in (Join-Path $vpHome 'data\package_manager'), (Join-Path $vpHome 'package_manager')) {
    $bin = Join-Path $root "pnpm\$Version\pnpm\bin"
    if (Test-Path (Join-Path $bin 'pnpm.exe')) { return , @(Join-Path $bin 'pnpm.exe') }
    if (Test-Path (Join-Path $bin 'pnpm.cjs')) { return , @((Get-VitePlusNode), (Join-Path $bin 'pnpm.cjs')) }
  }
  $null
}

# Seconds since the last keyboard, mouse or touch input in this Windows session.
function Get-SecondsSinceInput {
  if (-not ('T3.LastInput' -as [type])) {
    Add-Type -Namespace T3 -Name LastInput -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct Info { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll", SetLastError = true)] static extern bool GetLastInputInfo(ref Info info);
public static double Seconds() {
  Info info = new Info();
  info.cbSize = (uint)Marshal.SizeOf(info);
  if (!GetLastInputInfo(ref info)) throw new System.ComponentModel.Win32Exception();
  return unchecked((uint)System.Environment.TickCount - info.dwTime) / 1000.0;
}
'@
  }
  [T3.LastInput]::Seconds()
}

# What a restart would interrupt, one object per item: what t3-busy.mjs lists,
# and someone using this computer, whose window would close under them. The
# database can't show that when the threads they use run on another machine.
# Wrap the call in @(). Throws when the query fails, so callers can count that as busy.
# Only stdout is parsed: node writes warnings (an ExperimentalWarning for
# node:sqlite on some versions) to stderr. Windows PowerShell's ConvertFrom-Json
# emits a JSON array as one object, hence the ForEach-Object.
function Get-T3Busy {
  param([string]$Node, [string]$Database)
  $stderr = New-TemporaryFile
  try {
    # Windows PowerShell turns a redirected stderr line into a terminating
    # error under 'Stop'; the exit code decides failure here instead.
    $ErrorActionPreference = 'Continue'
    $json = & $Node (Join-Path $PSScriptRoot 't3-busy.mjs') $Database 2> $stderr.FullName
    $ErrorActionPreference = 'Stop'
    if ($LASTEXITCODE -ne 0) {
      throw "database query failed (exit $LASTEXITCODE): $((Get-Content $stderr.FullName -Raw))"
    }
    ($json -join "`n") | ConvertFrom-Json | ForEach-Object { $_ }
    if ((Get-SecondsSinceInput) -lt 60) {
      [pscustomobject]@{ status = 'in use'; title = 'keyboard or mouse on this computer' }
    }
  } finally {
    Remove-Item $stderr.FullName -ErrorAction SilentlyContinue
  }
}

# CIM's Win32_Process, failing loudly: a silently empty list reads as "no app
# running". Seen 2026-12-10 in a Store (MSIX) pwsh 7.7.1 started through WMI:
# "The specified process is not part of a job".
function Get-Win32Processes {
  param([string]$Filter)
  try {
    @(Get-CimInstance Win32_Process -Filter $Filter -ErrorAction Stop)
  } catch {
    throw "listing processes failed under $((Get-Process -Id $PID).Path): $($_.Exception.Message). " +
      'Start launcher scripts through WMI with Windows PowerShell (powershell.exe).'
  }
}
