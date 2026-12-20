const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { app } = require('electron');

/**
 * Cloudflare Tunnel provider.
 *
 * Manages a Cloudflare Tunnel (`cloudflared`) process that exposes the
 * local RSS feed server to the internet via a custom domain.
 *
 * Prerequisites (one-time setup by the user):
 *   1. Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
 *   2. Run:  cloudflared tunnel login
 *   3. Run:  cloudflared tunnel create <tunnel-name>
 *   4. Add DNS route:  cloudflared tunnel route dns <tunnel-name> <your-domain>
 *   5. The app handles config file creation and running the tunnel.
 */

let tunnelProcess = null;
let tunnelStatus = 'stopped'; // 'stopped' | 'starting' | 'running' | 'error'
let tunnelLog = [];
let statusCallback = null;
const MAX_LOG_LINES = 200;
const MAX_CMD_OUTPUT = 64 * 1024;

// Cache resolved path
let _resolvedCloudflaredPath = null;

function getDefaultCloudflaredDir() {
  return path.join(os.homedir(), '.cloudflared');
}

function sanitizeCliArg(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/[\r\n\0]/g, '').trim();
  if (!trimmed || trimmed.startsWith('-')) return '';
  return trimmed;
}

/**
 * Find the cloudflared executable. Electron GUI apps on Windows often don't
 * inherit PATH changes made after boot, so we check known install locations.
 */
function getCloudflaredPath() {
  if (_resolvedCloudflaredPath) return _resolvedCloudflaredPath;

  if (process.platform === 'win32') {
    const home = os.homedir();
    const candidates = [
      path.join('C:', 'Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
      path.join('C:', 'Program Files', 'cloudflared', 'cloudflared.exe'),
      path.join(home, 'cloudflared', 'cloudflared.exe'),
      path.join(home, '.cloudflared', 'cloudflared.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'cloudflared', 'cloudflared.exe'),
      path.join(home, 'scoop', 'shims', 'cloudflared.exe'),
      path.join('C:', 'ProgramData', 'chocolatey', 'bin', 'cloudflared.exe'),
    ];
    for (const p of candidates) {
      try {
        if (p && fs.existsSync(p)) {
          _resolvedCloudflaredPath = p;
          return _resolvedCloudflaredPath;
        }
      } catch (_) {}
    }
  } else {
    // macOS / Linux — check common install locations
    const unixCandidates = [
      '/usr/local/bin/cloudflared',
      '/opt/homebrew/bin/cloudflared',
      '/usr/bin/cloudflared',
    ];
    for (const p of unixCandidates) {
      try {
        if (fs.existsSync(p)) {
          _resolvedCloudflaredPath = p;
          return _resolvedCloudflaredPath;
        }
      } catch (_) {}
    }
  }

  _resolvedCloudflaredPath = 'cloudflared';
  return 'cloudflared';
}

function getTunnelConfigDir() {
  return path.join(app.getPath('userData'), 'cloudflared');
}

function getTunnelConfigPath() {
  return path.join(getTunnelConfigDir(), 'config.yml');
}

/**
 * Write the cloudflared config file based on the user's settings.
 */
function writeTunnelConfig(store) {
  const configDir = getTunnelConfigDir();
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  const domain = sanitizeCliArg(store.get('tunnelDomain') || '');
  const tunnelName = sanitizeCliArg(store.get('tunnelName') || 'unsocial-tunnel') || 'unsocial-tunnel';
  const rawPort = Number(store.get('serverPort'));
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3845;

  const defaultCloudflaredDir = getDefaultCloudflaredDir();

  let credentialsFile = '';
  try {
    if (fs.existsSync(defaultCloudflaredDir)) {
      const files = fs.readdirSync(defaultCloudflaredDir);
      const credFile = files.find((f) => f.endsWith('.json'));
      if (credFile) {
        credentialsFile = path.join(defaultCloudflaredDir, credFile);
      }
    }
  } catch (_) {}

  const config = [
    `tunnel: ${JSON.stringify(tunnelName)}`,
    credentialsFile
      ? `credentials-file: ${JSON.stringify(credentialsFile)}`
      : '# credentials-file: <auto-detected>',
    'protocol: http2',
    '',
    'ingress:',
    `  - hostname: ${JSON.stringify(domain)}`,
    `    service: http://localhost:${port}`,
    '  - service: http_status:404',
    '',
  ].join('\n');

  fs.writeFileSync(getTunnelConfigPath(), config, 'utf-8');
  return getTunnelConfigPath();
}

/**
 * Run a short-lived cloudflared CLI command with a timeout and bounded output.
 */
function runCloudflaredCommand(args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let output = '';
    let proc = null;
    let timer = null;

    const finish = (result, shouldKill = false) => {
      if (done) return;
      done = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (shouldKill && proc && !proc.killed) {
        try { proc.kill(); } catch (_) {}
      }
      resolve(result);
    };

    try {
      proc = spawn(getCloudflaredPath(), args);
      const appendChunk = (d) => {
        if (output.length < MAX_CMD_OUTPUT) {
          output += d.toString().slice(0, MAX_CMD_OUTPUT - output.length);
        }
      };
      proc.stdout.on('data', appendChunk);
      proc.stderr.on('data', appendChunk);
      proc.on('close', (code) => {
        finish({ success: code === 0, output: output.trim() }, false);
      });
      proc.on('error', (err) => {
        finish({ success: false, output: err.message }, false);
      });
      timer = setTimeout(() => {
        finish({ success: false, output: output.trim() || 'Command timed out' }, true);
      }, timeoutMs);
    } catch (err) {
      finish({ success: false, output: err.message }, false);
    }
  });
}

/**
 * Check if cloudflared is installed and accessible.
 */
async function checkInstalled() {
  _resolvedCloudflaredPath = null;
  const r = await runCloudflaredCommand(['version'], { timeoutMs: 10000 });
  return {
    installed: r.success,
    version: (r.output.split('\n')[0] || '').trim(),
  };
}

/**
 * Check if cloudflared has been authenticated (cert.pem exists).
 */
function checkAuthenticated() {
  const certPath = path.join(getDefaultCloudflaredDir(), 'cert.pem');
  return fs.existsSync(certPath);
}

/**
 * Check if the tunnel has been created by looking for a local credentials file.
 */
async function checkSetup() {
  const defaultDir = getDefaultCloudflaredDir();

  let credentialsFound = false;
  let tunnelId = '';
  try {
    const files = await fs.promises.readdir(defaultDir);
    const credFile = files.find((f) => f.endsWith('.json'));
    if (credFile) {
      credentialsFound = true;
      tunnelId = credFile.replace(/\.json$/, '');
    }
  } catch (_) {}

  if (credentialsFound && tunnelId) {
    try {
      const credPath = path.join(defaultDir, `${tunnelId}.json`);
      const raw = await fs.promises.readFile(credPath, 'utf-8');
      const credContent = JSON.parse(raw);
      if (credContent.AccountTag && credContent.TunnelID) {
        return { exists: true, tunnelId: credContent.TunnelID };
      }
    } catch (_) {
      return { exists: true, tunnelId };
    }
  }

  return { exists: credentialsFound, tunnelId };
}

/**
 * Translate a wizard-level setup step into the cloudflared CLI args.
 */
function runWizardStep(step, store) {
  const tunnelName = sanitizeCliArg(store.get('tunnelName') || '');
  const domain = sanitizeCliArg(store.get('tunnelDomain') || '');

  switch (step) {
    case 'login':
      return runCloudflaredCommand(['tunnel', 'login'], { timeoutMs: 5 * 60 * 1000 });
    case 'create':
      if (!tunnelName) {
        return Promise.resolve({ success: false, output: 'Tunnel name is required' });
      }
      return runCloudflaredCommand(['tunnel', 'create', tunnelName], { timeoutMs: 60000 });
    case 'dns':
      if (!tunnelName || !domain) {
        return Promise.resolve({ success: false, output: 'Tunnel name and domain are required' });
      }
      return runCloudflaredCommand(['tunnel', 'route', 'dns', tunnelName, domain], { timeoutMs: 60000 });
    default:
      return Promise.resolve({ success: false, output: `Unknown setup step: ${step}` });
  }
}

let desiredState = 'stopped';
let startTimer = null;
let reconnectTimer = null;
let retryCount = 0;

function clearTimers() {
  if (startTimer) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function getRetryDelayMs(attempt) {
  if (attempt <= 1) return 5000;
  if (attempt <= 2) return 10000;
  return 30000;
}

function scheduleReconnect(store, reason) {
  if (desiredState !== 'running' || reconnectTimer) return;
  retryCount += 1;
  const delayMs = getRetryDelayMs(retryCount);
  appendLog(`[cloudflare] ${reason}. Retrying in ${Math.round(delayMs / 1000)}s...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (desiredState === 'running') {
      startTunnel(store);
    }
  }, delayMs);
}

/**
 * Start the Cloudflare Tunnel.
 */
function startTunnel(store) {
  desiredState = 'running';
  clearTimers();

  if (tunnelProcess) {
    return { status: tunnelStatus };
  }

  const domain = sanitizeCliArg(store.get('tunnelDomain') || '');
  if (!domain) {
    setStatus('error', 'Tunnel domain is not configured');
    return { status: tunnelStatus };
  }

  const configPath = writeTunnelConfig(store);

  setStatus('starting');
  tunnelLog = [];

  const launchProcess = () => {
    if (startTimer) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    if (tunnelProcess || desiredState !== 'running') return;

    const proc = spawn(
      getCloudflaredPath(),
      ['tunnel', '--config', configPath, 'run']
    );
    tunnelProcess = proc;

    let stdoutBuf = '';
    let stderrBuf = '';

    const handleLine = (line, isStderr) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      appendLog(trimmed);
      if (trimmed.includes('Registered tunnel connection') || trimmed.includes('Connection registered')) {
        retryCount = 0;
        setStatus('running');
      }
      if (isStderr && trimmed.includes('ERR') && tunnelStatus === 'starting') {
        if (trimmed.includes('failed to connect') || trimmed.includes('authentication')) {
          setStatus('error', trimmed);
        }
      }
    };

    proc.stdout.on('data', (data) => {
      stdoutBuf += data.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) handleLine(line, false);
    });

    proc.stderr.on('data', (data) => {
      stderrBuf += data.toString();
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || '';
      for (const line of lines) handleLine(line, true);
    });

    proc.on('close', (code) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf, false);
      if (stderrBuf.trim()) handleLine(stderrBuf, true);
      if (tunnelProcess !== proc) return; // stale process from a previous run
      appendLog(`[tunnel process exited with code ${code}]`);
      tunnelProcess = null;
      if (desiredState === 'running') {
        setStatus('error', `Process exited (code ${code})`);
        scheduleReconnect(store, 'Tunnel closed unexpectedly');
      } else {
        setStatus('stopped');
      }
    });

    proc.on('error', (err) => {
      if (tunnelProcess !== proc) return;
      appendLog(`[tunnel error: ${err.message}]`);
      tunnelProcess = null;
      setStatus('error', err.message);
      if (desiredState === 'running' && err.code !== 'ENOENT') {
        scheduleReconnect(store, 'Tunnel error');
      }
    });
  };

  // Run stale-connection cleanup and launch as soon as it finishes (capped at 2s)
  const tunnelName = sanitizeCliArg(store.get('tunnelName') || '');
  let launched = false;
  const triggerLaunch = () => {
    if (launched) return;
    launched = true;
    launchProcess();
  };

  startTimer = setTimeout(triggerLaunch, 2000);

  if (tunnelName) {
    try {
      const cleanup = spawn(getCloudflaredPath(), ['tunnel', 'cleanup', tunnelName]);
      cleanup.on('close', () => {
        appendLog('[cleanup] Stale connections cleaned');
        triggerLaunch();
      });
      cleanup.on('error', triggerLaunch);
    } catch (_) {
      triggerLaunch();
    }
  } else {
    triggerLaunch();
  }

  return { status: tunnelStatus };
}

/**
 * Stop the Cloudflare Tunnel.
 */
function stopTunnel() {
  desiredState = 'stopped';
  retryCount = 0;
  clearTimers();
  if (tunnelProcess) {
    const proc = tunnelProcess;
    tunnelProcess = null;
    const pid = proc.pid;
    try {
      if (process.platform === 'win32' && pid) {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
      } else {
        proc.kill('SIGTERM');
      }
    } catch (_) {}
  }
  killOrphaned();
  setStatus('stopped');
}

/**
 * Kill any orphaned cloudflared processes started by UnSocial.
 */
function killOrphaned() {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/F', '/IM', 'cloudflared.exe'], { stdio: 'ignore' });
    } else {
      // Scope pkill to UnSocial's own config path so unrelated user tunnels are untouched
      const configPath = getTunnelConfigPath();
      execFileSync('pkill', ['-f', `cloudflared.*${configPath}`], { stdio: 'ignore' });
    }
  } catch (_) {}
}

/**
 * Public URL exposed by this provider, or '' if not configured.
 */
function getPublicUrl(store) {
  const domain = store.get('tunnelDomain');
  return domain ? `https://${domain}` : '';
}

/**
 * Get current tunnel state.
 */
function getTunnelState(store) {
  return {
    status: tunnelStatus,
    domain: store.get('tunnelDomain'),
    publicUrl: getPublicUrl(store),
    log: tunnelLog.slice(-50),
  };
}

function setStatus(s, message = '') {
  tunnelStatus = s;
  if (statusCallback) statusCallback({ status: s, message });
}

function appendLog(line) {
  if (!line) return;
  tunnelLog.push(`[${new Date().toLocaleTimeString()}] ${line}`);
  if (tunnelLog.length > MAX_LOG_LINES) {
    tunnelLog.shift();
  }
}

function onStatusChange(cb) {
  statusCallback = cb;
}

module.exports = {
  checkInstalled,
  checkAuthenticated,
  checkSetup,
  runWizardStep,
  startTunnel,
  stopTunnel,
  killOrphaned,
  getPublicUrl,
  getTunnelState,
  onStatusChange,
};
