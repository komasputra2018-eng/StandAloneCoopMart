Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

[System.Windows.Forms.Application]::EnableVisualStyles()

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $AppDir) { $AppDir = (Get-Location).Path }
Set-Location $AppDir

$DataDir = Join-Path $AppDir 'data'
$PidFile = Join-Path $DataDir 'server.pid'
$LogFile = Join-Path $DataDir 'server.log'
$EnvFile = Join-Path $AppDir '.env'
$PkgFile = Join-Path $AppDir 'package.json'
$LockFile = Join-Path $AppDir 'package-lock.json'
$StampFile = Join-Path $AppDir 'node_modules\.coop-pkg-stamp'
$TsxCmd = Join-Path $AppDir 'node_modules\.bin\tsx.cmd'
$DistIndex = Join-Path $AppDir 'dist\index.html'
$DbFile = Join-Path $DataDir 'workspace.db'
$IcoFile = Join-Path $AppDir 'favicon.ico'
$ExeLauncher = Join-Path $AppDir 'Co-op Mart Control Panel.exe'
$VbsLauncher = Join-Path $AppDir 'Co-op Mart Control Panel.vbs'
$BatLauncher = Join-Path $AppDir 'Co-op Mart Control Panel.bat'
$HealthUrl = 'http://127.0.0.1:3000/api/health'
$AppUrl = 'http://localhost:3000'

if (-not (Test-Path $DataDir)) {
  New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

# --- App State ---
$script:Phase = 'IDLE'   # IDLE | INSTALLING | BUILDING | STARTING
$script:ActiveProc = $null
$script:StepLogFile = Join-Path $DataDir 'setup.log'
$script:LastLogLen = 0
$script:PendingRebuildAfterStart = $false
$script:PendingStartAfterInstall = $false
$script:StartTicks = 0
$script:PortOpen = $false
$script:ServerPid = $null

function Append-LogLine([string]$Line) {
  $ts = (Get-Date).ToString('HH:mm:ss')
  $txt = "[$ts] $Line`r`n"
  $logBox.AppendText($txt)
  if ($logBox.TextLength -gt 60000) {
    $logBox.Text = $logBox.Text.Substring($logBox.TextLength - 40000)
  }
  $logBox.SelectionStart = $logBox.TextLength
  $logBox.ScrollToCaret()
}

function Get-NodeInfo {
  try {
    $ver = (& node -v 2>$null)
    if (-not $ver) { return @{ Ok = $false; Text = 'Not Found (Install Node.js 22+)' } }
    $maj = [int](($ver.Trim() -replace '^v', '').Split('.')[0])
    if ($maj -lt 22) {
      return @{ Ok = $false; Text = "$ver (Needs Node.js 22+)" }
    }
    return @{ Ok = $true; Text = "$ver (OK)" }
  } catch {
    return @{ Ok = $false; Text = 'Not Found (Install Node.js 22+)' }
  }
}

function Get-PkgStampHash {
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $ms = New-Object System.IO.MemoryStream
    if (Test-Path $PkgFile) {
      $b1 = [System.IO.File]::ReadAllBytes($PkgFile)
      $ms.Write($b1, 0, $b1.Length)
    }
    if (Test-Path $LockFile) {
      $b2 = [System.IO.File]::ReadAllBytes($LockFile)
      $ms.Write($b2, 0, $b2.Length)
    }
    $bytes = $sha.ComputeHash($ms.ToArray())
    $ms.Dispose()
    $sha.Dispose()
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
  } catch {
    return ''
  }
}

function Needs-NpmInstall {
  if (-not (Test-Path $TsxCmd)) { return $true }
  if (-not (Test-Path $StampFile)) { return $true }
  $cur = Get-PkgStampHash
  $saved = (Get-Content $StampFile -Raw -ErrorAction SilentlyContinue)
  if (-not $saved) { return $true }
  return ($cur -ne $saved.Trim())
}

function Needs-ViteBuild {
  if (-not (Test-Path $DistIndex)) { return $true }
  $outTime = (Get-Item $DistIndex).LastWriteTimeUtc
  $checkDirs = @('src', 'public')
  foreach ($d in $checkDirs) {
    $p = Join-Path $AppDir $d
    if (Test-Path $p) {
      $newer = Get-ChildItem -Path $p -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTimeUtc -gt $outTime } |
        Select-Object -First 1
      if ($newer) { return $true }
    }
  }
  foreach ($f in @('index.html', 'package.json', 'vite.config.ts', 'tsconfig.json')) {
    $fp = Join-Path $AppDir $f
    if ((Test-Path $fp) -and ((Get-Item $fp).LastWriteTimeUtc -gt $outTime)) {
      return $true
    }
  }
  return $false
}

function Test-Port3000 {
  try {
    $c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) {
      return @{ Running = $true; Pid = $c.OwningProcess }
    }
  } catch {}
  return @{ Running = $false; Pid = $null }
}

function Test-HealthEndpoint {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri $HealthUrl -TimeoutSec 1 -ErrorAction Stop
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Ensure-FirstTimeEnv {
  if (-not (Test-Path $EnvFile)) {
    @(
      '# Optional: Add your Gemini API key below if using AI receipt/statement reading while online.'
      'GEMINI_API_KEY=""'
    ) | Set-Content -Path $EnvFile -Encoding UTF8
    Append-LogLine 'Created first-time .env configuration file.'
  }
}

function Stop-CoopServer {
  Append-LogLine 'Stopping server on port 3000...'
  $stopped = $false

  if (Test-Path $PidFile) {
    $saved = (Get-Content $PidFile -Raw -ErrorAction SilentlyContinue)
    if ($saved -and $saved.Trim() -match '^\d+$') {
      try {
        & taskkill /PID $saved.Trim() /T /F 2>$null | Out-Null
        $stopped = $true
      } catch {}
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }

  try {
    $conns = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
    if ($conns) {
      $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
      foreach ($p in $pids) {
        try {
          $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue
          $ppid = if ($proc) { $proc.ParentProcessId } else { $null }
          & taskkill /PID $p /T /F 2>$null | Out-Null
          if ($ppid) {
            $pproc = Get-CimInstance Win32_Process -Filter "ProcessId=$ppid" -ErrorAction SilentlyContinue
            if ($pproc -and $pproc.Name -match '^cmd(\.exe)?$' -and $pproc.CommandLine -match 'server\.ts') {
              Stop-Process -Id $ppid -Force -ErrorAction SilentlyContinue
            }
          }
          $stopped = $true
        } catch {}
      }
    }
  } catch {}

  try {
    $net = (& netstat -ano 2>$null | Select-String ':3000\s+.*LISTENING')
    foreach ($line in $net) {
      $parts = ($line.ToString().Trim() -split '\s+')
      $pidStr = $parts[-1]
      if ($pidStr -match '^\d+$') {
        & taskkill /PID $pidStr /T /F 2>$null | Out-Null
        $stopped = $true
      }
    }
  } catch {}

  & taskkill /FI 'WINDOWTITLE eq Co-op Mart Back-Office Server*' /T /F 2>$null | Out-Null
  & taskkill /FI 'WINDOWTITLE eq Co-op Mart Server*' /T /F 2>$null | Out-Null

  Start-Sleep -Milliseconds 400
  $check = Test-Port3000
  if (-not $check.Running) {
    if ($stopped) {
      Append-LogLine 'Server stopped cleanly.'
    } else {
      Append-LogLine 'No running server found on port 3000.'
    }
  } else {
    Append-LogLine "Warning: Port 3000 is still held by PID $($check.Pid)."
  }
  Refresh-StatusUI
}

function Start-NpmInstallAsync {
  $script:Phase = 'INSTALLING'
  Set-Content -Path $script:StepLogFile -Value '' -Encoding UTF8
  $script:LastLogLen = 0
  Append-LogLine 'First-time setup or package update: running npm install...'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = "/c `"npm install --no-audit --no-fund > `"$($script:StepLogFile)`" 2>&1`""
  $psi.WorkingDirectory = $AppDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $script:ActiveProc = [System.Diagnostics.Process]::Start($psi)
  Refresh-StatusUI
}

function Start-ViteBuildAsync {
  $script:Phase = 'BUILDING'
  Set-Content -Path $script:StepLogFile -Value '' -Encoding UTF8
  $script:LastLogLen = 0
  Append-LogLine 'Building production UI bundle (npm run build)...'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = "/c `"npm run build > `"$($script:StepLogFile)`" 2>&1`""
  $psi.WorkingDirectory = $AppDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $script:ActiveProc = [System.Diagnostics.Process]::Start($psi)
  Refresh-StatusUI
}

function Start-NodeServerAsync {
  $script:Phase = 'STARTING'
  $script:StartTicks = 0
  Set-Content -Path $LogFile -Value '' -Encoding UTF8
  $script:LastLogLen = 0
  Append-LogLine 'Starting Co-op Mart Back-Office server on http://localhost:3000 ...'

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  if (Test-Path $TsxCmd) {
    $psi.Arguments = "/c `"`"$TsxCmd`" `"$AppDir\server.ts`" > `"$LogFile`" 2>&1`""
  } else {
    $psi.Arguments = "/c `"node `"$AppDir\server.ts`" > `"$LogFile`" 2>&1`""
  }
  $psi.WorkingDirectory = $AppDir
  $psi.EnvironmentVariables['NODE_ENV'] = 'production'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $script:ActiveProc = [System.Diagnostics.Process]::Start($psi)
  Refresh-StatusUI
}

function Begin-StartFlow([bool]$ForceRebuild = $false) {
  if ($script:Phase -ne 'IDLE') { return }
  $nodeInfo = Get-NodeInfo
  if (-not $nodeInfo.Ok) {
    [System.Windows.Forms.MessageBox]::Show(
      "Node.js 22+ is required to run Co-op Mart Back-Office.`r`nCurrent: $($nodeInfo.Text)`r`nDownload from https://nodejs.org/",
      'Node.js Required',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    return
  }

  Ensure-FirstTimeEnv

  $portCheck = Test-Port3000
  $needInstall = Needs-NpmInstall
  $needBuild = $ForceRebuild -or $needInstall -or (Needs-ViteBuild)

  if ($portCheck.Running -and -not $needInstall -and -not $needBuild) {
    Append-LogLine "Server is already running (PID $($portCheck.Pid))."
    Refresh-StatusUI
    if ($chkAutoOpen.Checked) {
      Start-Process $AppUrl
    }
    return
  }

  if ($portCheck.Running -and ($needInstall -or $needBuild)) {
    Stop-CoopServer
  }

  if ($needInstall) {
    $script:PendingRebuildAfterStart = $true
    $script:PendingStartAfterInstall = $true
    Start-NpmInstallAsync
  } elseif ($needBuild) {
    $script:PendingRebuildAfterStart = $false
    $script:PendingStartAfterInstall = $true
    Start-ViteBuildAsync
  } else {
    Start-NodeServerAsync
  }
}

function Tail-FileIntoLog([string]$FilePath) {
  if (-not (Test-Path $FilePath)) { return }
  try {
    $fs = New-Object System.IO.FileStream($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    if ($fs.Length -lt $script:LastLogLen) { $script:LastLogLen = 0 }
    if ($fs.Length -gt $script:LastLogLen) {
      $fs.Seek($script:LastLogLen, [System.IO.SeekOrigin]::Begin) | Out-Null
      $sr = New-Object System.IO.StreamReader($fs)
      $chunk = $sr.ReadToEnd()
      $script:LastLogLen = $fs.Length
      $sr.Close()
      if ($chunk) {
        $norm = ($chunk -replace "`r?`n", "`r`n")
        $logBox.AppendText($norm)
        if ($logBox.TextLength -gt 60000) {
          $logBox.Text = $logBox.Text.Substring($logBox.TextLength - 40000)
        }
        $logBox.SelectionStart = $logBox.TextLength
        $logBox.ScrollToCaret()
      }
    } else {
      $fs.Close()
    }
  } catch {}
}

# --- Build Native WinForms UI ---
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Co-op Mart Back-Office - Server Control Panel'
$form.Size = New-Object System.Drawing.Size(720, 560)
$form.MinimumSize = New-Object System.Drawing.Size(640, 480)
$form.StartPosition = 'CenterScreen'
$form.BackColor = [System.Drawing.Color]::FromArgb(246, 248, 250)
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)
if (Test-Path $IcoFile) {
  try { $form.Icon = New-Object System.Drawing.Icon($IcoFile) } catch {}
}

# Header Panel
$headerPanel = New-Object System.Windows.Forms.Panel
$headerPanel.Dock = 'Top'
$headerPanel.Height = 76
$headerPanel.BackColor = [System.Drawing.Color]::FromArgb(10, 79, 68)
$form.Controls.Add($headerPanel)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = 'Co-op Mart Back-Office'
$lblTitle.ForeColor = [System.Drawing.Color]::White
$lblTitle.Font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold)
$lblTitle.AutoSize = $true
$lblTitle.Location = New-Object System.Drawing.Point(18, 12)
$headerPanel.Controls.Add($lblTitle)

$lblSubtitle = New-Object System.Windows.Forms.Label
$lblSubtitle.Text = 'Local Desktop Server & Offline SQLite Workspace (http://localhost:3000)'
$lblSubtitle.ForeColor = [System.Drawing.Color]::FromArgb(205, 232, 226)
$lblSubtitle.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$lblSubtitle.AutoSize = $true
$lblSubtitle.Location = New-Object System.Drawing.Point(20, 43)
$headerPanel.Controls.Add($lblSubtitle)

$statusBadge = New-Object System.Windows.Forms.Label
$statusBadge.Text = 'CHECKING...'
$statusBadge.TextAlign = 'MiddleCenter'
$statusBadge.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)
$statusBadge.ForeColor = [System.Drawing.Color]::White
$statusBadge.BackColor = [System.Drawing.Color]::FromArgb(100, 116, 139)
$statusBadge.Size = New-Object System.Drawing.Size(170, 32)
$statusBadge.Location = New-Object System.Drawing.Point(515, 22)
$statusBadge.Anchor = 'Top,Right'
$headerPanel.Controls.Add($statusBadge)

# Info Card
$infoPanel = New-Object System.Windows.Forms.Panel
$infoPanel.Location = New-Object System.Drawing.Point(18, 90)
$infoPanel.Size = New-Object System.Drawing.Size(668, 56)
$infoPanel.Anchor = 'Top,Left,Right'
$infoPanel.BackColor = [System.Drawing.Color]::White
$infoPanel.BorderStyle = 'FixedSingle'
$form.Controls.Add($infoPanel)

$lblNodeInfo = New-Object System.Windows.Forms.Label
$lblNodeInfo.Location = New-Object System.Drawing.Point(12, 8)
$lblNodeInfo.Size = New-Object System.Drawing.Size(310, 18)
$lblNodeInfo.ForeColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$infoPanel.Controls.Add($lblNodeInfo)

$lblDbInfo = New-Object System.Windows.Forms.Label
$lblDbInfo.Location = New-Object System.Drawing.Point(12, 30)
$lblDbInfo.Size = New-Object System.Drawing.Size(420, 18)
$lblDbInfo.ForeColor = [System.Drawing.Color]::FromArgb(71, 85, 105)
$infoPanel.Controls.Add($lblDbInfo)

$lblSetupHint = New-Object System.Windows.Forms.Label
$lblSetupHint.Location = New-Object System.Drawing.Point(340, 8)
$lblSetupHint.Size = New-Object System.Drawing.Size(315, 18)
$lblSetupHint.TextAlign = 'TopRight'
$lblSetupHint.Anchor = 'Top,Right'
$lblSetupHint.ForeColor = [System.Drawing.Color]::FromArgb(71, 85, 105)
$infoPanel.Controls.Add($lblSetupHint)

# Button Toolbar
$btnStart = New-Object System.Windows.Forms.Button
$btnStart.Text = 'Start Server'
$btnStart.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$btnStart.BackColor = [System.Drawing.Color]::FromArgb(16, 124, 65)
$btnStart.ForeColor = [System.Drawing.Color]::White
$btnStart.FlatStyle = 'Flat'
$btnStart.FlatAppearance.BorderSize = 0
$btnStart.Size = New-Object System.Drawing.Size(132, 38)
$btnStart.Location = New-Object System.Drawing.Point(18, 158)
$btnStart.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnStart)

$btnStop = New-Object System.Windows.Forms.Button
$btnStop.Text = 'Stop Server'
$btnStop.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$btnStop.BackColor = [System.Drawing.Color]::FromArgb(185, 28, 28)
$btnStop.ForeColor = [System.Drawing.Color]::White
$btnStop.FlatStyle = 'Flat'
$btnStop.FlatAppearance.BorderSize = 0
$btnStop.Size = New-Object System.Drawing.Size(132, 38)
$btnStop.Location = New-Object System.Drawing.Point(158, 158)
$btnStop.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnStop)

$btnOpen = New-Object System.Windows.Forms.Button
$btnOpen.Text = 'Open App'
$btnOpen.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Bold)
$btnOpen.BackColor = [System.Drawing.Color]::FromArgb(15, 118, 110)
$btnOpen.ForeColor = [System.Drawing.Color]::White
$btnOpen.FlatStyle = 'Flat'
$btnOpen.FlatAppearance.BorderSize = 0
$btnOpen.Size = New-Object System.Drawing.Size(115, 38)
$btnOpen.Location = New-Object System.Drawing.Point(298, 158)
$btnOpen.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnOpen)

$btnRebuild = New-Object System.Windows.Forms.Button
$btnRebuild.Text = 'Rebuild UI'
$btnRebuild.BackColor = [System.Drawing.Color]::White
$btnRebuild.ForeColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$btnRebuild.FlatStyle = 'Flat'
$btnRebuild.Size = New-Object System.Drawing.Size(96, 38)
$btnRebuild.Location = New-Object System.Drawing.Point(421, 158)
$btnRebuild.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnRebuild)

$btnDataFolder = New-Object System.Windows.Forms.Button
$btnDataFolder.Text = 'Data Folder'
$btnDataFolder.BackColor = [System.Drawing.Color]::White
$btnDataFolder.ForeColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$btnDataFolder.FlatStyle = 'Flat'
$btnDataFolder.Size = New-Object System.Drawing.Size(88, 38)
$btnDataFolder.Location = New-Object System.Drawing.Point(522, 158)
$btnDataFolder.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnDataFolder)

$btnShortcut = New-Object System.Windows.Forms.Button
$btnShortcut.Text = 'Shortcut'
$btnShortcut.BackColor = [System.Drawing.Color]::White
$btnShortcut.ForeColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$btnShortcut.FlatStyle = 'Flat'
$btnShortcut.Size = New-Object System.Drawing.Size(71, 38)
$btnShortcut.Location = New-Object System.Drawing.Point(615, 158)
$btnShortcut.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnShortcut)

$chkAutoOpen = New-Object System.Windows.Forms.CheckBox
$chkAutoOpen.Text = 'Automatically open browser when server starts'
$chkAutoOpen.Checked = $true
$chkAutoOpen.AutoSize = $true
$chkAutoOpen.Location = New-Object System.Drawing.Point(18, 205)
$chkAutoOpen.ForeColor = [System.Drawing.Color]::FromArgb(51, 65, 85)
$form.Controls.Add($chkAutoOpen)

$lblLogTitle = New-Object System.Windows.Forms.Label
$lblLogTitle.Text = 'Server Output & Setup Log:'
$lblLogTitle.AutoSize = $true
$lblLogTitle.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
$lblLogTitle.Location = New-Object System.Drawing.Point(18, 232)
$lblLogTitle.ForeColor = [System.Drawing.Color]::FromArgb(51, 65, 85)
$form.Controls.Add($lblLogTitle)

$btnClearLog = New-Object System.Windows.Forms.Button
$btnClearLog.Text = 'Clear Log'
$btnClearLog.Size = New-Object System.Drawing.Size(76, 22)
$btnClearLog.Location = New-Object System.Drawing.Point(610, 228)
$btnClearLog.Anchor = 'Top,Right'
$btnClearLog.FlatStyle = 'Flat'
$btnClearLog.BackColor = [System.Drawing.Color]::White
$btnClearLog.Font = New-Object System.Drawing.Font('Segoe UI', 8)
$form.Controls.Add($btnClearLog)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.ScrollBars = 'Both'
$logBox.WordWrap = $false
$logBox.BackColor = [System.Drawing.Color]::FromArgb(15, 23, 42)
$logBox.ForeColor = [System.Drawing.Color]::FromArgb(226, 232, 240)
$logBox.Font = New-Object System.Drawing.Font('Consolas', 9)
$logBox.Location = New-Object System.Drawing.Point(18, 254)
$logBox.Size = New-Object System.Drawing.Size(668, 248)
$logBox.Anchor = 'Top,Bottom,Left,Right'
$form.Controls.Add($logBox)

function Refresh-StatusUI {
  $nodeInfo = Get-NodeInfo
  $lblNodeInfo.Text = "Node.js: $($nodeInfo.Text)"

  if (Test-Path $DbFile) {
    $kb = [math]::Round(((Get-Item $DbFile).Length / 1KB), 1)
    $lblDbInfo.Text = "Local DB: data\workspace.db ($kb KB)"
  } else {
    $lblDbInfo.Text = 'Local DB: Will be created on first local login (data\workspace.db)'
  }

  $firstTime = (Needs-NpmInstall) -or (Needs-ViteBuild)
  if ($firstTime) {
    $lblSetupHint.Text = 'Setup: First-time build needed on Start'
  } else {
    $lblSetupHint.Text = 'Setup: Ready (bundle built)'
  }

  $p = Test-Port3000
  $script:PortOpen = $p.Running
  $script:ServerPid = $p.Pid

  if ($script:Phase -eq 'INSTALLING') {
    $statusBadge.Text = 'INSTALLING...'
    $statusBadge.BackColor = [System.Drawing.Color]::FromArgb(217, 119, 6)
  } elseif ($script:Phase -eq 'BUILDING') {
    $statusBadge.Text = 'BUILDING UI...'
    $statusBadge.BackColor = [System.Drawing.Color]::FromArgb(217, 119, 6)
  } elseif ($script:Phase -eq 'STARTING') {
    $statusBadge.Text = 'STARTING...'
    $statusBadge.BackColor = [System.Drawing.Color]::FromArgb(37, 99, 235)
  } elseif ($p.Running) {
    $statusBadge.Text = "RUNNING (PID $($p.Pid))"
    $statusBadge.BackColor = [System.Drawing.Color]::FromArgb(22, 163, 74)
  } else {
    $statusBadge.Text = 'STOPPED'
    $statusBadge.BackColor = [System.Drawing.Color]::FromArgb(100, 116, 139)
  }

  $isBusy = ($script:Phase -ne 'IDLE')
  $btnStart.Enabled = (-not $isBusy) -and (-not $p.Running)
  $btnStop.Enabled = (-not $isBusy) -and $p.Running
  $btnOpen.Enabled = $p.Running
  $btnRebuild.Enabled = (-not $isBusy)
}

# --- Button Handlers ---
$btnStart.Add_Click({
  Begin-StartFlow $false
})

$btnStop.Add_Click({
  Stop-CoopServer
})

$btnOpen.Add_Click({
  Start-Process $AppUrl
})

$btnRebuild.Add_Click({
  $res = [System.Windows.Forms.MessageBox]::Show(
    'Rebuild the production UI bundle now (and restart if running)?',
    'Rebuild Production UI',
    [System.Windows.Forms.MessageBoxButtons]::YesNo,
    [System.Windows.Forms.MessageBoxIcon]::Question
  )
  if ($res -eq [System.Windows.Forms.DialogResult]::Yes) {
    Begin-StartFlow $true
  }
})

$btnDataFolder.Add_Click({
  Start-Process 'explorer.exe' $DataDir
})

$btnShortcut.Add_Click({
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnkPath = Join-Path $desktop 'Co-op Mart Back-Office.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnkPath)
    if (Test-Path $ExeLauncher) {
      $sc.TargetPath = $ExeLauncher
    } elseif (Test-Path $VbsLauncher) {
      $sc.TargetPath = $VbsLauncher
    } else {
      $sc.TargetPath = $BatLauncher
    }
    $sc.WorkingDirectory = $AppDir
    $sc.Description = 'Launch Co-op Mart Back-Office Control Panel'
    if (Test-Path $IcoFile) { $sc.IconLocation = $IcoFile }
    $sc.Save()
    Append-LogLine "Desktop shortcut created: $lnkPath"
    [System.Windows.Forms.MessageBox]::Show(
      "Desktop shortcut created at:`r`n$lnkPath",
      'Shortcut Created',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Information
    ) | Out-Null
  } catch {
    [System.Windows.Forms.MessageBox]::Show(
      "Could not create Desktop shortcut: $($_.Exception.Message)",
      'Shortcut Error',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  }
})

$btnClearLog.Add_Click({
  $logBox.Clear()
})

# --- Background Async Poller (700ms) ---
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 700
$timer.Add_Tick({
  if ($script:Phase -eq 'INSTALLING') {
    Tail-FileIntoLog $script:StepLogFile
    if ($script:ActiveProc -and $script:ActiveProc.HasExited) {
      $code = $script:ActiveProc.ExitCode
      $script:ActiveProc = $null
      if ($code -ne 0) {
        $script:Phase = 'IDLE'
        Append-LogLine "ERROR: npm install failed (exit code $code)."
        Refresh-StatusUI
        return
      }
      try {
        Set-Content -Path $StampFile -Value (Get-PkgStampHash) -NoNewline
      } catch {}
      Append-LogLine 'Dependencies installed successfully.'
      Start-ViteBuildAsync
    }
  } elseif ($script:Phase -eq 'BUILDING') {
    Tail-FileIntoLog $script:StepLogFile
    if ($script:ActiveProc -and $script:ActiveProc.HasExited) {
      $code = $script:ActiveProc.ExitCode
      $script:ActiveProc = $null
      if ($code -ne 0) {
        $script:Phase = 'IDLE'
        Append-LogLine "ERROR: npm run build failed (exit code $code)."
        Refresh-StatusUI
        return
      }
      Append-LogLine 'Production UI build completed.'
      Start-NodeServerAsync
    }
  } elseif ($script:Phase -eq 'STARTING') {
    Tail-FileIntoLog $LogFile
    $script:StartTicks++
    if (Test-HealthEndpoint) {
      $p = Test-Port3000
      if ($p.Pid) {
        Set-Content -Path $PidFile -Value $p.Pid -NoNewline -ErrorAction SilentlyContinue
      }
      $script:Phase = 'IDLE'
      Append-LogLine "Server ready at $AppUrl (PID $($p.Pid))."
      Refresh-StatusUI
      if ($chkAutoOpen.Checked) {
        Start-Process $AppUrl
      }
      return
    }
    if ($script:ActiveProc -and $script:ActiveProc.HasExited) {
      $code = $script:ActiveProc.ExitCode
      Tail-FileIntoLog $LogFile
      $script:ActiveProc = $null
      $script:Phase = 'IDLE'
      Append-LogLine "ERROR: Server process exited unexpectedly (exit code $code)."
      Refresh-StatusUI
      return
    }
    if ($script:StartTicks -gt 65) {
      $script:Phase = 'IDLE'
      Append-LogLine 'Timeout waiting for /api/health on port 3000.'
      Refresh-StatusUI
    }
  } else {
    $p = Test-Port3000
    if ($p.Running) {
      Tail-FileIntoLog $LogFile
    }
    if ($p.Running -ne $script:PortOpen -or $p.Pid -ne $script:ServerPid) {
      Refresh-StatusUI
    }
  }
})

$form.Add_Shown({
  Refresh-StatusUI
  $p = Test-Port3000
  if ($p.Running) {
    Append-LogLine "Detected server already running on port 3000 (PID $($p.Pid))."
  } else {
    Append-LogLine 'Click "Start Server" to run first-time setup (if needed) and launch the app.'
  }
  $timer.Start()
})

$form.Add_FormClosing({
  param($sender, $e)
  $p = Test-Port3000
  if ($p.Running -or $script:Phase -ne 'IDLE') {
    $pidLabel = if ($p.Pid) { " (PID $($p.Pid))" } else { ' (setup in progress)' }
    $ans = [System.Windows.Forms.MessageBox]::Show(
      "The Co-op Mart server is currently running$pidLabel.`r`n`r`nClick YES to stop the server and exit.`r`nClick NO to keep the server running in the background.`r`nClick CANCEL to stay in the Control Panel.",
      'Server Still Running',
      [System.Windows.Forms.MessageBoxButtons]::YesNoCancel,
      [System.Windows.Forms.MessageBoxIcon]::Question
    )
    if ($ans -eq [System.Windows.Forms.DialogResult]::Cancel) {
      $e.Cancel = $true
      return
    }
    if ($ans -eq [System.Windows.Forms.DialogResult]::Yes) {
      Stop-CoopServer
    }
  }
  $timer.Stop()
})

[void]$form.ShowDialog()
