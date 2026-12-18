using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Co-op Mart Back-Office Control Panel")]
[assembly: AssemblyDescription("Desktop Server Control Panel for Co-op Mart Back-Office")]
[assembly: AssemblyProduct("Co-op Mart Back-Office")]
[assembly: AssemblyCompany("Co-op Mart")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace CoopMartControlPanel
{
    internal enum WorkPhase
    {
        Idle,
        Installing,
        Building,
        Starting
    }

    internal sealed class MainForm : Form
    {
        private readonly string _appDir;
        private readonly string _dataDir;
        private readonly string _pidFile;
        private readonly string _logFile;
        private readonly string _stepLogFile;
        private readonly string _envFile;
        private readonly string _pkgFile;
        private readonly string _lockFile;
        private readonly string _stampFile;
        private readonly string _tsxCmd;
        private readonly string _distIndex;
        private readonly string _dbFile;
        private readonly string _icoFile;

        private const string HealthUrl = "http://127.0.0.1:3000/api/health";
        private const string AppUrl = "http://localhost:3000";

        private WorkPhase _phase = WorkPhase.Idle;
        private Process _activeProc;
        private long _lastLogLen;
        private int _startTicks;
        private bool _portOpen;
        private int? _serverPid;
        private bool _nodeOk;
        private string _nodeText = "Checking...";
        private bool _forceExit;

        private readonly Label _statusBadge;
        private readonly Label _lblNodeInfo;
        private readonly Label _lblDbInfo;
        private readonly Label _lblSetupHint;
        private readonly Button _btnStart;
        private readonly Button _btnStop;
        private readonly Button _btnOpen;
        private readonly Button _btnRebuild;
        private readonly Button _btnDataFolder;
        private readonly Button _btnShortcut;
        private readonly CheckBox _chkAutoOpen;
        private readonly Button _btnClearLog;
        private readonly TextBox _logBox;
        private readonly System.Windows.Forms.Timer _timer;
        private readonly NotifyIcon _trayIcon;

        public MainForm()
        {
            _appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            if (string.IsNullOrEmpty(_appDir))
            {
                _appDir = Environment.CurrentDirectory;
            }
            Environment.CurrentDirectory = _appDir;

            _dataDir = Path.Combine(_appDir, "data");
            _pidFile = Path.Combine(_dataDir, "server.pid");
            _logFile = Path.Combine(_dataDir, "server.log");
            _stepLogFile = Path.Combine(_dataDir, "setup.log");
            _envFile = Path.Combine(_appDir, ".env");
            _pkgFile = Path.Combine(_appDir, "package.json");
            _lockFile = Path.Combine(_appDir, "package-lock.json");
            _stampFile = Path.Combine(_appDir, "node_modules", ".coop-pkg-stamp");
            _tsxCmd = Path.Combine(_appDir, "node_modules", ".bin", "tsx.cmd");
            _distIndex = Path.Combine(_appDir, "dist", "index.html");
            _dbFile = Path.Combine(_dataDir, "workspace.db");
            _icoFile = Path.Combine(_appDir, "favicon.ico");

            if (!Directory.Exists(_dataDir))
            {
                Directory.CreateDirectory(_dataDir);
            }

            Icon appIcon = LoadAppIcon();
            if (appIcon != null)
            {
                Icon = appIcon;
            }

            Text = "Co-op Mart Back-Office - Server Control Panel";
            Size = new Size(724, 566);
            MinimumSize = new Size(650, 490);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(246, 248, 250);
            Font = new Font("Segoe UI", 9.5f);

            // Header Panel
            Panel headerPanel = new Panel();
            headerPanel.Dock = DockStyle.Top;
            headerPanel.Height = 76;
            headerPanel.BackColor = Color.FromArgb(10, 79, 68);
            Controls.Add(headerPanel);

            Label lblTitle = new Label();
            lblTitle.Text = "Co-op Mart Back-Office";
            lblTitle.ForeColor = Color.White;
            lblTitle.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(18, 12);
            headerPanel.Controls.Add(lblTitle);

            Label lblSubtitle = new Label();
            lblSubtitle.Text = "Local Desktop Server & Offline SQLite Workspace (http://localhost:3000)";
            lblSubtitle.ForeColor = Color.FromArgb(205, 232, 226);
            lblSubtitle.Font = new Font("Segoe UI", 9f);
            lblSubtitle.AutoSize = true;
            lblSubtitle.Location = new Point(20, 44);
            headerPanel.Controls.Add(lblSubtitle);

            _statusBadge = new Label();
            _statusBadge.Text = "CHECKING...";
            _statusBadge.TextAlign = ContentAlignment.MiddleCenter;
            _statusBadge.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _statusBadge.ForeColor = Color.White;
            _statusBadge.BackColor = Color.FromArgb(100, 116, 139);
            _statusBadge.Size = new Size(176, 32);
            _statusBadge.Location = new Point(514, 22);
            _statusBadge.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            headerPanel.Controls.Add(_statusBadge);

            // Info Panel
            Panel infoPanel = new Panel();
            infoPanel.Location = new Point(18, 90);
            infoPanel.Size = new Size(672, 56);
            infoPanel.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            infoPanel.BackColor = Color.White;
            infoPanel.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(infoPanel);

            _lblNodeInfo = new Label();
            _lblNodeInfo.Location = new Point(12, 8);
            _lblNodeInfo.Size = new Size(320, 18);
            _lblNodeInfo.ForeColor = Color.FromArgb(30, 41, 59);
            infoPanel.Controls.Add(_lblNodeInfo);

            _lblDbInfo = new Label();
            _lblDbInfo.Location = new Point(12, 30);
            _lblDbInfo.Size = new Size(440, 18);
            _lblDbInfo.ForeColor = Color.FromArgb(71, 85, 105);
            infoPanel.Controls.Add(_lblDbInfo);

            _lblSetupHint = new Label();
            _lblSetupHint.Location = new Point(340, 8);
            _lblSetupHint.Size = new Size(318, 18);
            _lblSetupHint.TextAlign = ContentAlignment.TopRight;
            _lblSetupHint.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            _lblSetupHint.ForeColor = Color.FromArgb(71, 85, 105);
            infoPanel.Controls.Add(_lblSetupHint);

            // Buttons
            _btnStart = CreateActionButton("Start Server", new Point(18, 158), new Size(132, 38), Color.FromArgb(16, 124, 65), Color.White, true);
            _btnStart.Click += delegate { BeginStartFlow(false); };
            Controls.Add(_btnStart);

            _btnStop = CreateActionButton("Stop Server", new Point(158, 158), new Size(132, 38), Color.FromArgb(185, 28, 28), Color.White, true);
            _btnStop.Click += delegate { StopCoopServer(); };
            Controls.Add(_btnStop);

            _btnOpen = CreateActionButton("Open App", new Point(298, 158), new Size(115, 38), Color.FromArgb(15, 118, 110), Color.White, true);
            _btnOpen.Click += delegate { OpenBrowser(AppUrl); };
            Controls.Add(_btnOpen);

            _btnRebuild = CreateActionButton("Rebuild UI", new Point(421, 158), new Size(95, 38), Color.White, Color.FromArgb(30, 41, 59), false);
            _btnRebuild.FlatAppearance.BorderSize = 1;
            _btnRebuild.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            _btnRebuild.Click += delegate { OnRebuildClick(); };
            Controls.Add(_btnRebuild);

            _btnDataFolder = CreateActionButton("Data Folder", new Point(522, 158), new Size(90, 38), Color.White, Color.FromArgb(30, 41, 59), false);
            _btnDataFolder.FlatAppearance.BorderSize = 1;
            _btnDataFolder.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            _btnDataFolder.Click += delegate { OpenFolder(_dataDir); };
            Controls.Add(_btnDataFolder);

            _btnShortcut = CreateActionButton("Shortcut", new Point(618, 158), new Size(72, 38), Color.White, Color.FromArgb(30, 41, 59), false);
            _btnShortcut.FlatAppearance.BorderSize = 1;
            _btnShortcut.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225);
            _btnShortcut.Click += delegate { CreateDesktopShortcut(); };
            Controls.Add(_btnShortcut);

            _chkAutoOpen = new CheckBox();
            _chkAutoOpen.Text = "Automatically open browser when server starts";
            _chkAutoOpen.Checked = true;
            _chkAutoOpen.AutoSize = true;
            _chkAutoOpen.Location = new Point(18, 206);
            _chkAutoOpen.ForeColor = Color.FromArgb(51, 65, 85);
            Controls.Add(_chkAutoOpen);

            Label lblLogTitle = new Label();
            lblLogTitle.Text = "Server Output & Setup Log:";
            lblLogTitle.AutoSize = true;
            lblLogTitle.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            lblLogTitle.Location = new Point(18, 232);
            lblLogTitle.ForeColor = Color.FromArgb(51, 65, 85);
            Controls.Add(lblLogTitle);

            _btnClearLog = new Button();
            _btnClearLog.Text = "Clear Log";
            _btnClearLog.Size = new Size(76, 22);
            _btnClearLog.Location = new Point(614, 228);
            _btnClearLog.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            _btnClearLog.FlatStyle = FlatStyle.Flat;
            _btnClearLog.BackColor = Color.White;
            _btnClearLog.Font = new Font("Segoe UI", 8f);
            _btnClearLog.Click += delegate { _logBox.Clear(); };
            Controls.Add(_btnClearLog);

            _logBox = new TextBox();
            _logBox.Multiline = true;
            _logBox.ReadOnly = true;
            _logBox.ScrollBars = ScrollBars.Both;
            _logBox.WordWrap = false;
            _logBox.BackColor = Color.FromArgb(15, 23, 42);
            _logBox.ForeColor = Color.FromArgb(226, 232, 240);
            _logBox.Font = new Font("Consolas", 9f);
            _logBox.Location = new Point(18, 254);
            _logBox.Size = new Size(672, 254);
            _logBox.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
            Controls.Add(_logBox);

            // System Tray Icon
            _trayIcon = new NotifyIcon();
            _trayIcon.Text = "Co-op Mart Back-Office";
            _trayIcon.Icon = appIcon != null ? appIcon : SystemIcons.Application;
            _trayIcon.Visible = true;
            ContextMenuStrip trayMenu = new ContextMenuStrip();
            trayMenu.Items.Add("Show Control Panel", null, delegate { RestoreWindow(); });
            trayMenu.Items.Add("Open App in Browser", null, delegate { OpenBrowser(AppUrl); });
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("Start Server", null, delegate { BeginStartFlow(false); });
            trayMenu.Items.Add("Stop Server", null, delegate { StopCoopServer(); });
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("Exit Control Panel", null, delegate
            {
                _forceExit = false;
                Close();
            });
            _trayIcon.ContextMenuStrip = trayMenu;
            _trayIcon.DoubleClick += delegate { RestoreWindow(); };

            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 700;
            _timer.Tick += OnTimerTick;

            Shown += OnFormShown;
            FormClosing += OnFormClosing;
        }

        private Icon LoadAppIcon()
        {
            try
            {
                Icon exeIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (exeIcon != null)
                {
                    return exeIcon;
                }
            }
            catch { }

            try
            {
                if (File.Exists(_icoFile))
                {
                    return new Icon(_icoFile);
                }
            }
            catch { }

            return null;
        }

        private static Button CreateActionButton(string text, Point location, Size size, Color back, Color fore, bool bold)
        {
            Button btn = new Button();
            btn.Text = text;
            btn.Location = location;
            btn.Size = size;
            btn.BackColor = back;
            btn.ForeColor = fore;
            btn.FlatStyle = FlatStyle.Flat;
            btn.FlatAppearance.BorderSize = 0;
            btn.Font = new Font("Segoe UI", bold ? 10f : 9.2f, bold ? FontStyle.Bold : FontStyle.Regular);
            btn.Cursor = Cursors.Hand;
            return btn;
        }

        private void RestoreWindow()
        {
            if (WindowState == FormWindowState.Minimized)
            {
                WindowState = FormWindowState.Normal;
            }
            Show();
            Activate();
        }

        private void OnFormShown(object sender, EventArgs e)
        {
            CheckNodeInfo();
            RefreshStatusUI();
            if (_portOpen)
            {
                AppendLogLine(string.Format("Detected server already running on port 3000{0}.",
                    _serverPid.HasValue ? string.Format(" (PID {0})", _serverPid.Value) : ""));
            }
            else
            {
                AppendLogLine("Click \"Start Server\" to run first-time setup (if needed) and launch the app.");
            }
            _timer.Start();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (!_forceExit)
            {
                CheckPort3000();
                if (_portOpen || _phase != WorkPhase.Idle)
                {
                    string pidLabel = _serverPid.HasValue
                        ? string.Format(" (PID {0})", _serverPid.Value)
                        : " (setup in progress)";
                    DialogResult ans = MessageBox.Show(
                        string.Format(
                            "The Co-op Mart server is currently running{0}.\r\n\r\n" +
                            "Click YES to stop the server and exit.\r\n" +
                            "Click NO to keep the server running in the background.\r\n" +
                            "Click CANCEL to stay in the Control Panel.",
                            pidLabel),
                        "Server Still Running",
                        MessageBoxButtons.YesNoCancel,
                        MessageBoxIcon.Question);

                    if (ans == DialogResult.Cancel)
                    {
                        e.Cancel = true;
                        return;
                    }
                    if (ans == DialogResult.Yes)
                    {
                        StopCoopServer();
                    }
                }
            }

            _timer.Stop();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
        }

        private void OnRebuildClick()
        {
            DialogResult res = MessageBox.Show(
                "Rebuild the production UI bundle now (and restart if running)?",
                "Rebuild Production UI",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (res == DialogResult.Yes)
            {
                BeginStartFlow(true);
            }
        }

        private void AppendLogLine(string line)
        {
            string ts = DateTime.Now.ToString("HH:mm:ss");
            _logBox.AppendText(string.Format("[{0}] {1}\r\n", ts, line));
            if (_logBox.TextLength > 60000)
            {
                _logBox.Text = _logBox.Text.Substring(_logBox.TextLength - 40000);
            }
            _logBox.SelectionStart = _logBox.TextLength;
            _logBox.ScrollToCaret();
        }

        private void CheckNodeInfo()
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "cmd.exe";
                psi.Arguments = "/c node -v";
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    string outStr = p.StandardOutput.ReadToEnd().Trim();
                    p.WaitForExit(3000);
                    if (string.IsNullOrEmpty(outStr))
                    {
                        _nodeOk = false;
                        _nodeText = "Not Found (Install Node.js 22+)";
                        return;
                    }
                    string clean = outStr.TrimStart('v', 'V');
                    string[] parts = clean.Split('.');
                    int major;
                    if (parts.Length > 0 && int.TryParse(parts[0], out major) && major >= 22)
                    {
                        _nodeOk = true;
                        _nodeText = outStr + " (OK)";
                    }
                    else
                    {
                        _nodeOk = false;
                        _nodeText = outStr + " (Needs Node.js 22+)";
                    }
                }
            }
            catch
            {
                _nodeOk = false;
                _nodeText = "Not Found (Install Node.js 22+)";
            }
        }

        private string GetPkgStampHash()
        {
            try
            {
                using (MemoryStream ms = new MemoryStream())
                {
                    if (File.Exists(_pkgFile))
                    {
                        byte[] b1 = File.ReadAllBytes(_pkgFile);
                        ms.Write(b1, 0, b1.Length);
                    }
                    if (File.Exists(_lockFile))
                    {
                        byte[] b2 = File.ReadAllBytes(_lockFile);
                        ms.Write(b2, 0, b2.Length);
                    }
                    using (SHA256 sha = SHA256.Create())
                    {
                        byte[] hash = sha.ComputeHash(ms.ToArray());
                        return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant();
                    }
                }
            }
            catch
            {
                return "";
            }
        }

        private bool NeedsNpmInstall()
        {
            if (!File.Exists(_tsxCmd)) return true;
            if (!File.Exists(_stampFile)) return true;
            try
            {
                string cur = GetPkgStampHash();
                string saved = File.ReadAllText(_stampFile).Trim();
                return string.IsNullOrEmpty(saved) || cur != saved;
            }
            catch
            {
                return true;
            }
        }

        private bool NeedsViteBuild()
        {
            if (!File.Exists(_distIndex)) return true;
            DateTime outTime = File.GetLastWriteTimeUtc(_distIndex);

            string[] dirs = new string[] { "src", "public" };
            foreach (string d in dirs)
            {
                string fullDir = Path.Combine(_appDir, d);
                if (Directory.Exists(fullDir))
                {
                    string[] files = Directory.GetFiles(fullDir, "*", SearchOption.AllDirectories);
                    foreach (string f in files)
                    {
                        if (File.GetLastWriteTimeUtc(f) > outTime)
                        {
                            return true;
                        }
                    }
                }
            }

            string[] rootFiles = new string[] { "index.html", "package.json", "vite.config.ts", "tsconfig.json" };
            foreach (string rf in rootFiles)
            {
                string fp = Path.Combine(_appDir, rf);
                if (File.Exists(fp) && File.GetLastWriteTimeUtc(fp) > outTime)
                {
                    return true;
                }
            }

            return false;
        }

        private static bool IsPort3000ListeningFast()
        {
            try
            {
                IPEndPoint[] endpoints = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners();
                foreach (IPEndPoint ep in endpoints)
                {
                    if (ep.Port == 3000)
                    {
                        return true;
                    }
                }
            }
            catch { }
            return false;
        }

        private static List<int> FindPort3000Pids()
        {
            List<int> pids = new List<int>();
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "netstat";
                psi.Arguments = "-ano -p tcp";
                psi.RedirectStandardOutput = true;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    string output = p.StandardOutput.ReadToEnd();
                    p.WaitForExit(3000);
                    string[] lines = output.Split(new char[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                    foreach (string line in lines)
                    {
                        if (line.IndexOf(":3000 ", StringComparison.OrdinalIgnoreCase) >= 0 &&
                            line.IndexOf("LISTENING", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            string[] cols = Regex.Split(line.Trim(), "\\s+");
                            int pid;
                            if (cols.Length >= 5 && int.TryParse(cols[cols.Length - 1], out pid) && pid > 0)
                            {
                                if (!pids.Contains(pid))
                                {
                                    pids.Add(pid);
                                }
                            }
                        }
                    }
                }
            }
            catch { }
            return pids;
        }

        private void CheckPort3000()
        {
            bool open = IsPort3000ListeningFast();
            if (!open)
            {
                _portOpen = false;
                _serverPid = null;
                return;
            }

            _portOpen = true;
            if (!_serverPid.HasValue)
            {
                List<int> pids = FindPort3000Pids();
                if (pids.Count > 0)
                {
                    _serverPid = pids[0];
                }
                else if (File.Exists(_pidFile))
                {
                    try
                    {
                        int saved;
                        if (int.TryParse(File.ReadAllText(_pidFile).Trim(), out saved))
                        {
                            _serverPid = saved;
                        }
                    }
                    catch { }
                }
            }
        }

        private static bool TestHealthEndpoint()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(HealthUrl);
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                req.Method = "GET";
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private void EnsureFirstTimeEnv()
        {
            if (!File.Exists(_envFile))
            {
                File.WriteAllLines(_envFile, new string[]
                {
                    "# Optional: Add your Gemini API key below if using AI receipt/statement reading while online.",
                    "GEMINI_API_KEY=\"\""
                }, Encoding.UTF8);
                AppendLogLine("Created first-time .env configuration file.");
            }
        }

        private static void TaskKillPid(int pid)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "taskkill";
                psi.Arguments = string.Format("/PID {0} /T /F", pid);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(4000);
                }
            }
            catch { }
        }

        private void StopCoopServer()
        {
            AppendLogLine("Stopping server on port 3000...");
            bool stopped = false;

            if (File.Exists(_pidFile))
            {
                try
                {
                    int savedPid;
                    if (int.TryParse(File.ReadAllText(_pidFile).Trim(), out savedPid) && savedPid > 0)
                    {
                        TaskKillPid(savedPid);
                        stopped = true;
                    }
                    File.Delete(_pidFile);
                }
                catch { }
            }

            List<int> pids = FindPort3000Pids();
            foreach (int pid in pids)
            {
                TaskKillPid(pid);
                stopped = true;
            }

            Thread.Sleep(350);
            _serverPid = null;
            CheckPort3000();

            if (!_portOpen)
            {
                AppendLogLine(stopped ? "Server stopped cleanly." : "No running server found on port 3000.");
            }
            else
            {
                AppendLogLine(string.Format("Warning: Port 3000 is still held{0}.",
                    _serverPid.HasValue ? string.Format(" by PID {0}", _serverPid.Value) : ""));
            }
            RefreshStatusUI();
        }

        private void StartNpmInstallAsync()
        {
            _phase = WorkPhase.Installing;
            File.WriteAllText(_stepLogFile, "", Encoding.UTF8);
            _lastLogLen = 0;
            AppendLogLine("First-time setup or package update: running npm install...");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            psi.Arguments = string.Format("/c \"npm install --no-audit --no-fund > \"{0}\" 2>&1\"", _stepLogFile);
            psi.WorkingDirectory = _appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            _activeProc = Process.Start(psi);
            RefreshStatusUI();
        }

        private void StartViteBuildAsync()
        {
            _phase = WorkPhase.Building;
            File.WriteAllText(_stepLogFile, "", Encoding.UTF8);
            _lastLogLen = 0;
            AppendLogLine("Building production UI bundle (npm run build)...");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            psi.Arguments = string.Format("/c \"npm run build > \"{0}\" 2>&1\"", _stepLogFile);
            psi.WorkingDirectory = _appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            _activeProc = Process.Start(psi);
            RefreshStatusUI();
        }

        private void StartNodeServerAsync()
        {
            _phase = WorkPhase.Starting;
            _startTicks = 0;
            File.WriteAllText(_logFile, "", Encoding.UTF8);
            _lastLogLen = 0;
            AppendLogLine("Starting Co-op Mart Back-Office server on http://localhost:3000 ...");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "cmd.exe";
            if (File.Exists(_tsxCmd))
            {
                psi.Arguments = string.Format("/c \"\"{0}\" \"{1}\" > \"{2}\" 2>&1\"",
                    _tsxCmd, Path.Combine(_appDir, "server.ts"), _logFile);
            }
            else
            {
                psi.Arguments = string.Format("/c \"node \"{0}\" > \"{1}\" 2>&1\"",
                    Path.Combine(_appDir, "server.ts"), _logFile);
            }
            psi.WorkingDirectory = _appDir;
            psi.EnvironmentVariables["NODE_ENV"] = "production";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            _activeProc = Process.Start(psi);
            RefreshStatusUI();
        }

        private void BeginStartFlow(bool forceRebuild)
        {
            if (_phase != WorkPhase.Idle) return;

            CheckNodeInfo();
            if (!_nodeOk)
            {
                MessageBox.Show(
                    string.Format("Node.js 22+ is required to run Co-op Mart Back-Office.\r\nCurrent: {0}\r\nDownload from https://nodejs.org/", _nodeText),
                    "Node.js Required",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return;
            }

            EnsureFirstTimeEnv();
            CheckPort3000();
            bool needInstall = NeedsNpmInstall();
            bool needBuild = forceRebuild || needInstall || NeedsViteBuild();

            if (_portOpen && !needInstall && !needBuild)
            {
                AppendLogLine(string.Format("Server is already running{0}.",
                    _serverPid.HasValue ? string.Format(" (PID {0})", _serverPid.Value) : ""));
                RefreshStatusUI();
                if (_chkAutoOpen.Checked)
                {
                    OpenBrowser(AppUrl);
                }
                return;
            }

            if (_portOpen && (needInstall || needBuild))
            {
                StopCoopServer();
            }

            if (needInstall)
            {
                StartNpmInstallAsync();
            }
            else if (needBuild)
            {
                StartViteBuildAsync();
            }
            else
            {
                StartNodeServerAsync();
            }
        }

        private void TailFileIntoLog(string filePath)
        {
            if (!File.Exists(filePath)) return;
            try
            {
                using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    if (fs.Length < _lastLogLen)
                    {
                        _lastLogLen = 0;
                    }
                    if (fs.Length > _lastLogLen)
                    {
                        fs.Seek(_lastLogLen, SeekOrigin.Begin);
                        using (StreamReader sr = new StreamReader(fs, Encoding.UTF8, true))
                        {
                            string chunk = sr.ReadToEnd();
                            _lastLogLen = fs.Position;
                            if (!string.IsNullOrEmpty(chunk))
                            {
                                string norm = chunk.Replace("\r\n", "\n").Replace("\n", "\r\n");
                                _logBox.AppendText(norm);
                                if (_logBox.TextLength > 60000)
                                {
                                    _logBox.Text = _logBox.Text.Substring(_logBox.TextLength - 40000);
                                }
                                _logBox.SelectionStart = _logBox.TextLength;
                                _logBox.ScrollToCaret();
                            }
                        }
                    }
                }
            }
            catch { }
        }

        private void RefreshStatusUI()
        {
            _lblNodeInfo.Text = "Node.js: " + _nodeText;

            if (File.Exists(_dbFile))
            {
                FileInfo fi = new FileInfo(_dbFile);
                double kb = Math.Round(fi.Length / 1024.0, 1);
                _lblDbInfo.Text = string.Format("Local DB: data\\workspace.db ({0} KB)", kb);
            }
            else
            {
                _lblDbInfo.Text = "Local DB: Will be created on first local login (data\\workspace.db)";
            }

            bool firstTime = NeedsNpmInstall() || NeedsViteBuild();
            _lblSetupHint.Text = firstTime ? "Setup: First-time build needed on Start" : "Setup: Ready (bundle built)";

            CheckPort3000();

            if (_phase == WorkPhase.Installing)
            {
                _statusBadge.Text = "INSTALLING...";
                _statusBadge.BackColor = Color.FromArgb(217, 119, 6);
            }
            else if (_phase == WorkPhase.Building)
            {
                _statusBadge.Text = "BUILDING UI...";
                _statusBadge.BackColor = Color.FromArgb(217, 119, 6);
            }
            else if (_phase == WorkPhase.Starting)
            {
                _statusBadge.Text = "STARTING...";
                _statusBadge.BackColor = Color.FromArgb(37, 99, 235);
            }
            else if (_portOpen)
            {
                _statusBadge.Text = _serverPid.HasValue
                    ? string.Format("RUNNING (PID {0})", _serverPid.Value)
                    : "RUNNING (PORT 3000)";
                _statusBadge.BackColor = Color.FromArgb(22, 163, 74);
            }
            else
            {
                _statusBadge.Text = "STOPPED";
                _statusBadge.BackColor = Color.FromArgb(100, 116, 139);
            }

            bool isBusy = (_phase != WorkPhase.Idle);
            _btnStart.Enabled = (!isBusy) && (!_portOpen);
            _btnStop.Enabled = (!isBusy) && _portOpen;
            _btnOpen.Enabled = _portOpen;
            _btnRebuild.Enabled = (!isBusy);
        }

        private void OnTimerTick(object sender, EventArgs e)
        {
            if (_phase == WorkPhase.Installing)
            {
                TailFileIntoLog(_stepLogFile);
                if (_activeProc != null && _activeProc.HasExited)
                {
                    int code = _activeProc.ExitCode;
                    _activeProc.Dispose();
                    _activeProc = null;
                    if (code != 0)
                    {
                        _phase = WorkPhase.Idle;
                        AppendLogLine(string.Format("ERROR: npm install failed (exit code {0}).", code));
                        RefreshStatusUI();
                        return;
                    }
                    try
                    {
                        File.WriteAllText(_stampFile, GetPkgStampHash(), Encoding.UTF8);
                    }
                    catch { }
                    AppendLogLine("Dependencies installed successfully.");
                    StartViteBuildAsync();
                }
            }
            else if (_phase == WorkPhase.Building)
            {
                TailFileIntoLog(_stepLogFile);
                if (_activeProc != null && _activeProc.HasExited)
                {
                    int code = _activeProc.ExitCode;
                    _activeProc.Dispose();
                    _activeProc = null;
                    if (code != 0)
                    {
                        _phase = WorkPhase.Idle;
                        AppendLogLine(string.Format("ERROR: npm run build failed (exit code {0}).", code));
                        RefreshStatusUI();
                        return;
                    }
                    AppendLogLine("Production UI build completed.");
                    StartNodeServerAsync();
                }
            }
            else if (_phase == WorkPhase.Starting)
            {
                TailFileIntoLog(_logFile);
                _startTicks++;
                if (TestHealthEndpoint())
                {
                    _serverPid = null;
                    CheckPort3000();
                    if (_serverPid.HasValue)
                    {
                        try
                        {
                            File.WriteAllText(_pidFile, _serverPid.Value.ToString(), Encoding.UTF8);
                        }
                        catch { }
                    }
                    _phase = WorkPhase.Idle;
                    AppendLogLine(string.Format("Server ready at {0}{1}.",
                        AppUrl, _serverPid.HasValue ? string.Format(" (PID {0})", _serverPid.Value) : ""));
                    RefreshStatusUI();
                    if (_chkAutoOpen.Checked)
                    {
                        OpenBrowser(AppUrl);
                    }
                    return;
                }

                if (_activeProc != null && _activeProc.HasExited)
                {
                    int code = _activeProc.ExitCode;
                    TailFileIntoLog(_logFile);
                    _activeProc.Dispose();
                    _activeProc = null;
                    _phase = WorkPhase.Idle;
                    AppendLogLine(string.Format("ERROR: Server process exited unexpectedly (exit code {0}).", code));
                    RefreshStatusUI();
                    return;
                }

                if (_startTicks > 65)
                {
                    _phase = WorkPhase.Idle;
                    AppendLogLine("Timeout waiting for /api/health on port 3000.");
                    RefreshStatusUI();
                }
            }
            else
            {
                bool prevOpen = _portOpen;
                int? prevPid = _serverPid;
                CheckPort3000();
                if (_portOpen)
                {
                    TailFileIntoLog(_logFile);
                }
                if (_portOpen != prevOpen || _serverPid != prevPid)
                {
                    RefreshStatusUI();
                }
            }
        }

        private static void OpenBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }

        private static void OpenFolder(string path)
        {
            try
            {
                Process.Start("explorer.exe", path);
            }
            catch { }
        }

        private void CreateDesktopShortcut()
        {
            try
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string lnkPath = Path.Combine(desktop, "Co-op Mart Back-Office.lnk");
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { Application.ExecutablePath });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { _appDir });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "Launch Co-op Mart Back-Office Control Panel" });
                string iconSrc = File.Exists(_icoFile) ? _icoFile : Application.ExecutablePath;
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { iconSrc });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);

                AppendLogLine("Desktop shortcut created: " + lnkPath);
                MessageBox.Show(
                    "Desktop shortcut created at:\r\n" + lnkPath,
                    "Shortcut Created",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Could not create Desktop shortcut: " + ex.Message,
                    "Shortcut Error",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
