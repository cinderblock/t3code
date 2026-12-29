<#
.SYNOPSIS
Count down to a T3 Code restart in a corner of the screen, and give way to anyone at the computer.

.DESCRIPTION
Shown by start-t3.ps1 -WaitForIdle just before it closes the app. The window
never takes focus. Any keyboard, mouse or touch input ends it early.

Exit code 0: the countdown ran out, so the restart may go ahead. 2: someone used
the computer, so wait. Anything else: the notice itself failed.
#>
[CmdletBinding()]
param(
  [int]$Seconds = 30,
  # Claude-only: draw the notice off-screen into this PNG and exit.
  [string]$RenderTo
)

$ErrorActionPreference = 'Stop'
trap { Write-Host "$_"; exit 1 }
. (Join-Path $PSScriptRoot 't3-toolchain.ps1')

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace T3 -Name NoticeDpi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(System.IntPtr value);'
# System DPI aware, so the text is sharp. False only means the host already chose.
[void][T3.NoticeDpi]::SetProcessDpiAwarenessContext([IntPtr](-2))

$formAssembly = [Windows.Forms.Form].Assembly
$references = @('System.Windows.Forms')
# .NET splits WinForms' base types into further assemblies; .NET Framework does not.
if ($PSVersionTable.PSEdition -eq 'Core') {
  $references = @($formAssembly.GetReferencedAssemblies().Name + $formAssembly.GetName().Name + 'System.Runtime')
}
# TOPMOST | TOOLWINDOW | NOACTIVATE. Setting Form.TopMost instead can activate the window.
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
public class T3NoticeForm : System.Windows.Forms.Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override System.Windows.Forms.CreateParams CreateParams {
    get {
      System.Windows.Forms.CreateParams p = base.CreateParams;
      p.ExStyle |= 0x00000008 | 0x00000080 | 0x08000000;
      return p;
    }
  }
}
'@

$form = New-Object T3NoticeForm -Property @{
  FormBorderStyle = 'None'; StartPosition = 'Manual'; ShowInTaskbar = $false
  BackColor = [Drawing.ColorTranslator]::FromHtml('#17181C')
  Font = New-Object Drawing.Font('Segoe UI', 9.75)
  AutoScaleDimensions = New-Object Drawing.SizeF(96, 96); AutoScaleMode = 'Dpi'
  ClientSize = New-Object Drawing.Size(380, 104)
}
function Add-Line {
  param([string]$Text, [int]$Top, [int]$Height, [string]$Color)
  $label = New-Object Windows.Forms.Label -Property @{
    Text = $Text; ForeColor = [Drawing.ColorTranslator]::FromHtml($Color)
    Location = New-Object Drawing.Point(18, $Top); Size = New-Object Drawing.Size(344, $Height)
  }
  $form.Controls.Add($label)
  $label
}
$title = Add-Line "T3 Code restarts in $Seconds seconds" 14 26 '#E7E8EC'
$title.Font = New-Object Drawing.Font('Segoe UI Semibold', 11.5)
[void](Add-Line 'Your drafts and open thread will be back.' 44 20 '#A9ACB6')
[void](Add-Line 'Move the mouse or press a key to wait.' 66 22 '#A9ACB6')
$form.PerformAutoScale()

$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object Drawing.Point(($area.Right - $form.Width - 16), ($area.Bottom - $form.Height - 16))

if ($RenderTo) {
  # Child controls only draw once the window has been shown, so show it off-screen.
  $form.Location = New-Object Drawing.Point(-32000, -32000)
  $form.Show()
  [Windows.Forms.Application]::DoEvents()
  $bitmap = New-Object Drawing.Bitmap($form.Width, $form.Height)
  $form.DrawToBitmap($bitmap, (New-Object Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
  $bitmap.Save($RenderTo, [Drawing.Imaging.ImageFormat]::Png)
  exit 0
}

$script:outcome = 1
$clock = [Diagnostics.Stopwatch]::StartNew()
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = 250 }
$timer.Add_Tick({
    $elapsed = $clock.Elapsed.TotalSeconds
    if ((Get-SecondsSinceInput) -lt $elapsed) {
      $script:outcome = 2
    } elseif ($elapsed -ge $Seconds) {
      $script:outcome = 0
    } else {
      $left = [math]::Ceiling($Seconds - $elapsed)
      $title.Text = "T3 Code restarts in $left second$(if ($left -ne 1) { 's' })"
      return
    }
    $timer.Stop()
    $form.Close()
  })
$timer.Start()
[Windows.Forms.Application]::Run($form)
exit $script:outcome
