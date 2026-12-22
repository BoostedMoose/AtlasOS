# The AtlasOS icon next to the clock (Windows). Started and ended by the server (see index.ts). A click opens AtlasOS
# in the default browser; the menu's other entries are written to the output, and the server does them.
param([string]$Url, [string]$Icon, [int]$Server, [string]$Tip = 'AtlasOS')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$size = [System.Windows.Forms.SystemInformation]::SmallIconSize
$picture = New-Object System.Drawing.Bitmap $Icon
$small = New-Object System.Drawing.Bitmap $size.Width, $size.Height
$g = [System.Drawing.Graphics]::FromImage($small)
$g.InterpolationMode = 'HighQualityBicubic'
$g.PixelOffsetMode = 'HighQuality'
$g.DrawImage($picture, 0, 0, $size.Width, $size.Height)
$g.Dispose()
$picture.Dispose()

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.Icon]::FromHandle($small.GetHicon())
$tray.Text = $Tip

function Open-Atlas { Start-Process $Url }
function Send-Server([string]$word) { [Console]::Out.WriteLine($word); [Console]::Out.Flush() }

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open AtlasOS')
$open.Font = New-Object System.Drawing.Font $open.Font, ([System.Drawing.FontStyle]::Bold)
$open.add_Click({ Open-Atlas })
[void]$menu.Items.Add('-')
$menu.Items.Add('Restart AtlasOS').add_Click({ Send-Server 'restart' })
$menu.Items.Add('Stop AtlasOS').add_Click({
  $answer = [System.Windows.Forms.MessageBox]::Show('Stop AtlasOS? Agents it runs are stopped too, and other devices can no longer reach it.', 'AtlasOS', 'OKCancel', 'Question', 'Button2')
  if ($answer -eq 'OK') { Send-Server 'stop' }
})
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Open-Atlas } })

# The server ends this by closing the input, and a server that was killed closes it as well. The process is watched too,
# in case something else still holds the pipe: an icon without a server would lead nowhere.
$parent = Get-Process -Id $Server
$byte = New-Object byte[] 1
$closed = [Console]::OpenStandardInput().ReadAsync($byte, 0, 1)
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 500
$watch.add_Tick({ if ($closed.IsCompleted -or $parent.HasExited) { [System.Windows.Forms.Application]::Exit() } })
$watch.Start()

$tray.Visible = $true
Send-Server 'ready'
try { [System.Windows.Forms.Application]::Run() } finally { $tray.Visible = $false; $tray.Dispose() }
