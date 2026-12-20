const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * Tailscale Funnel provider.
 *
 * Uses `tailscale funnel` to expose the local feed server on a public URL of
 * the form `https://<machine>.<tailnet>.ts.net`. No domain config required:
 * Tailscale auto-assigns a hostname based on your tailnet.
 *
 * Prerequisites (one-time setup by the user):
 *   1. Install Tailscale: https://tailscale.com/download
 *   2. Run `tailscale up` (or log in via the GUI).
 *   3. Enable Funnel + HTTPS for the tailnet at https://login.tailscale.com
 *      (Admin console -> DNS / ACLs: grant `funnel` to this device).
 *   4. This app will run `tailscale funnel --bg <port>` to expose the feed server.
 *
 * The state lives in the Tailscale daemon, not in a subprocess: `--bg` makes
 * Funnel persist across reboots until `tailscale funnel reset` is called.
 */

let tunnelStatus = 'stopped'; // 'stopped' | 'starting' | 'running' | 'error'
let desiredState = 'stopped'; // 'stopped' | 'running'
let runGeneration = 0; // Incremented on start/stop to cancel stale async operations
let reconnectTimer = null;
let retryCount = 0;
let tunnelLog = [];
let statusCallback = null;
let pollTimer = null;
const MAX_LOG_LINES = 200;
const MAX_CMD_OUTPUT = 64 * 1024;

let _resolvedPath = null;

// Short-TTL cache & in-flight deduplication for `tailscale status --json`
const STATUS_CACHE_TTL_MS = 3000;
let _statusCache = null;
let _statusCacheTime = 0;
let _statusInFlight = null;

function invalidateStatusCache() {
  _statusCache = null;
  _statusCacheTime = 0;
}

function getSafePort(store) {
  const raw = Number(store && store.get('serverPort'));
  return Number.isInteger(raw) && raw > 0 && raw <= 65535 ? raw : 3845;
}

function isPermanentPolicyError(output) {
  return /Funnel is not enabled|HTTPS must be enabled|not allowed by the tailnet policy/i.test(output || '');
}

/**
 * Find the tailscale executable. The Windows installer doesn't always add the
 * CLI to PATH for GUI apps, so we probe common install locations.
 */
function getTailscalePath() {
  if (_resolvedPath) return _resolvedPath;

  if (process.platform === 'win32') {
    const home = os.homedir();
    const candidates = [
      path.join('C:', 'Program Files', 'Tailscale', 'tailscale.exe'),
      path.join('C:', 'Program Files (x86)', 'Tailscale', 'tailscale.exe'),
      path.join(process.env.ProgramFiles || '', 'Tailscale', 'tailscale.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Tailscale', 'tailscale.exe'),
      path.join(home, 'scoop', 'shims', 'tailscale.exe'),
    ];
    for (const p of candidates) {
      try {
        if (p && fs.existsSync(p)) {
          _resolvedPath = p;
          return p;
        }
      } catch (_) {}
    }
    _resolvedPath = 'tailscale';
    return 'tailscale';
  }

  // macOS / Linux — the CLI is usually on PATH
  const unixCandidates = [
    '/usr/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ];
  for (const p of unixCandidates) {
    try {
      if (fs.existsSync(p)) {
        _resolvedPath = p;
        return p;
      }
    } catch (_) {}
  }
  _resolvedPath = 'tailscale';
  return 'tailscale';
}

/**
 * Run a tailscale command, returning stdout+stderr and exit code.
 */
function runCommand(args, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let output = '';
    let proc = null;
    let timer = null;
    let earlyExitTimer = null;

    const finish = (result, shouldKill = false) => {
      if (done) return;
      done = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (earlyExitTimer) {
        clearTimeout(earlyExitTimer);
        earlyExitTimer = null;
      }
      if (shouldKill && proc && !proc.killed) {
        try { proc.kill(); } catch (_) {}
      }
      resolve(result);
    };

    try {
      proc = spawn(getTailscalePath(), args);
      const onData = (d) => {
        if (output.length < MAX_CMD_OUTPUT) {
          output += d.toString().slice(0, MAX_CMD_OUTPUT - output.length);
        }
        // Check for common error signatures that indicate Tailscale is prompting/blocking.
        // Wait briefly (250ms) so any accompanying enable URL finishes flushing to output.
        if (
          !earlyExitTimer &&
          (output.includes('Funnel is not enabled') ||
            output.includes('To enable, visit:') ||
            output.includes('HTTPS must be enabled') ||
            output.includes('not allowed by the tailnet policy'))
        ) {
          earlyExitTimer = setTimeout(() => {
            finish({ success: false, output: output.trim(), code: -1 }, true);
          }, 250);
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('close', (code) => finish({ success: code === 0, output: output.trim(), code }, false));
      proc.on('error', (err) => finish({ success: false, output: err.message, code: -1 }, false));
      timer = setTimeout(
        () => finish({ success: false, output: output.trim() || 'timeout', code: -1 }, true),
        timeoutMs
      );
    } catch (err) {
      finish({ success: false, output: err.message, code: -1 }, false);
    }
  });
}

/**
 * Check if tailscale CLI is installed.
 */
async function checkInstalled() {
  _resolvedPath = null;
  const r = await runCommand(['version'], { timeoutMs: 10000 });
  return {
    installed: r.success,
    version: (r.output.split('\n')[0] || '').trim(),
  };
}

/**
 * Parse `tailscale status --json` safely with short-TTL caching & deduplication.
 */
async function getStatusJson(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && _statusCache && now - _statusCacheTime < STATUS_CACHE_TTL_MS) {
    return _statusCache;
  }
  if (!forceRefresh && _statusInFlight) {
    return _statusInFlight;
  }

  _statusInFlight = (async () => {
    const r = await runCommand(['status', '--json']);
    if (!r.success) {
      invalidateStatusCache();
      return null;
    }
    try {
      const parsed = JSON.parse(r.output);
      _statusCache = parsed;
      _statusCacheTime = Date.now();
      return parsed;
    } catch {
      invalidateStatusCache();
      return null;
    }
  })();

  try {
    return await _statusInFlight;
  } finally {
    _statusInFlight = null;
  }
}

/**
 * Check if this node is logged in and online.
 */
async function checkAuthenticated(forceRefresh = false) {
  const status = await getStatusJson(forceRefresh);
  if (!status) return false;
  // Backend states we accept as "logged in": Running, Starting.
  const state = status.BackendState || '';
  if (state === 'NeedsLogin' || state === 'NoState' || state === 'Stopped') return false;
  return !!status.Self;
}

/**
 * Derive the tailnet hostname (e.g. "box.tail1234.ts.net") for this node.
 */
async function getHostname() {
  const status = await getStatusJson();
  if (!status || !status.Self) return '';
  const dns = status.Self.DNSName || '';
  return dns.replace(/\.$/, '');
}

/**
 * Check Funnel setup: node must be able to use funnel (policy grants it) and
 * the tailnet must have HTTPS enabled. We do this indirectly by running
 * `tailscale funnel status`: it will error on misconfigured tailnets.
 */
async function checkSetup() {
  const [hostname, r] = await Promise.all([
    getHostname(),
    runCommand(['funnel', 'status']),
  ]);
  const output = r.output || '';
  const ready = r.success && !/must be enabled|not allowed|not configured/i.test(output);
  return {
    exists: !!hostname && ready,
    hostname,
    output,
  };
}

/**
 * Is funnel currently forwarding our feed-server port?
 */
async function isFunnelActive(store) {
  const port = getSafePort(store);
  const r = await runCommand(['funnel', 'status']);
  if (!r.success) return false;
  const re = new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`);
  return re.test(r.output || '');
}

/**
 * Wizard steps for Tailscale. Most setup is done in the admin console, but we
 * can run `tailscale login` (and `up`) from here.
 */
function runWizardStep(step, _store) {
  invalidateStatusCache();
  switch (step) {
    case 'login':
      return runCommand(['login'], { timeoutMs: 5 * 60 * 1000 });
    case 'up':
      return runCommand(['up'], { timeoutMs: 5 * 60 * 1000 });
    case 'status':
      return runCommand(['status']);
    default:
      return Promise.resolve({ success: false, output: `Unknown setup step: ${step}` });
  }
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function getBackoffDelay(attempt) {
  if (attempt <= 1) return 5000;
  if (attempt <= 2) return 10000;
  return 15000;
}

/**
 * Configure the three Funnel paths (/remote, /feed, /search_engines) without
 * disturbing other services configured on this Tailscale node.
 * Checks generation/desiredState after each step so a concurrent stop aborts immediately.
 */
async function configureFunnelRoutes(port, gen) {
  const isCancelled = () => desiredState !== 'running' || gen !== runGeneration;

  // Reset only UnSocial's specific paths first so other host services are untouched
  for (const routePath of ['/remote', '/feed', '/search_engines']) {
    if (isCancelled()) return { cancelled: true, success: false, output: '' };
    await runCommand(['serve', '--set-path', routePath, 'off']);
  }

  const funnelCommands = [
    ['funnel', '--bg', '--set-path', '/remote', String(port)],
    ['funnel', '--bg', '--set-path', '/feed', String(port)],
    ['funnel', '--bg', '--set-path', '/search_engines', `http://127.0.0.1:${port}/search_engines`],
  ];

  let lastResult = { success: true, output: '' };
  for (const args of funnelCommands) {
    if (isCancelled()) return { cancelled: true, success: false, output: '' };
    const r = await runCommand(args, { timeoutMs: 30000 });
    lastResult = r;
    if (!r.success) {
      return { cancelled: false, success: false, output: r.output || 'Funnel command failed' };
    }
  }

  return { cancelled: isCancelled(), success: lastResult.success, output: lastResult.output };
}

/**
 * Schedule an automatic reconnection attempt if the tunnel is in 'running' desired state.
 */
function scheduleReconnect(store, delayMs = 5000, reason = '') {
  if (desiredState !== 'running') return;
  if (reconnectTimer) return; // already scheduled

  const gen = runGeneration;
  retryCount++;
  const delaySec = Math.round(delayMs / 1000);
  appendLog(`[tailscale] ${reason ? reason + '. ' : ''}Retrying connection in ${delaySec}s (attempt ${retryCount})...`);

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (desiredState !== 'running' || gen !== runGeneration) return;

    appendLog(`[tailscale] Reconnect attempt ${retryCount}...`);
    setStatus('starting', `Reconnecting (attempt ${retryCount})...`);

    try {
      const authed = await checkAuthenticated(true);
      if (desiredState !== 'running' || gen !== runGeneration) return;
      if (!authed) {
        appendLog('[tailscale] Tailscale daemon not ready or not logged in. Will retry...');
        setStatus('error', 'Tailscale not logged in / daemon not ready');
        scheduleReconnect(store, getBackoffDelay(retryCount), 'Tailscale daemon not ready');
        return;
      }

      const port = getSafePort(store);
      const r = await configureFunnelRoutes(port, gen);
      if (r.cancelled) return;

      appendLog(r.output || (r.success ? 'Funnel started' : 'Funnel command failed'));

      if (!r.success) {
        setStatus('error', r.output || 'Funnel failed to start');
        if (!isPermanentPolicyError(r.output)) {
          scheduleReconnect(store, getBackoffDelay(retryCount), r.output || 'Funnel command failed');
        }
        return;
      }

      startPolling(store, gen);
    } catch (err) {
      if (desiredState !== 'running' || gen !== runGeneration) return;
      appendLog(`[tailscale] Reconnect error: ${err.message}`);
      setStatus('error', err.message);
      scheduleReconnect(store, getBackoffDelay(retryCount), err.message);
    }
  }, delayMs);
}

/**
 * Start Funnel: `tailscale funnel --bg <port>`.
 *
 * Unlike cloudflared there's no long-running child process to manage — the
 * command just reconfigures the tailscaled daemon and returns. We then poll
 * `funnel status` to reflect "running" in the UI.
 */
async function startTunnel(store) {
  runGeneration += 1;
  const gen = runGeneration;
  desiredState = 'running';
  invalidateStatusCache();
  clearReconnectTimer();
  stopPolling();
  retryCount = 0;

  const port = getSafePort(store);
  setStatus('starting');
  tunnelLog = [];
  appendLog(`[tailscale] funnel --bg --set-path /remote ${port}`);
  appendLog(`[tailscale] funnel --bg --set-path /feed ${port}`);
  appendLog(`[tailscale] funnel --bg --set-path /search_engines http://127.0.0.1:${port}/search_engines`);

  const r = await configureFunnelRoutes(port, gen);
  if (r.cancelled) {
    return { status: tunnelStatus };
  }

  appendLog(r.output || (r.success ? 'Funnel started' : 'Funnel failed'));

  if (!r.success) {
    setStatus('error', r.output);
    if (!isPermanentPolicyError(r.output)) {
      scheduleReconnect(store, getBackoffDelay(1), r.output || 'Initial start failed');
    }
    return { status: tunnelStatus, error: r.output };
  }

  // Give tailscaled a moment to publish the forward and the tailnet DNS
  // record, then verify.
  startPolling(store, gen);
  return { status: tunnelStatus };
}

/**
 * Stop Funnel for /remote, /feed, and /search_engines without clearing other node configurations.
 */
async function stopTunnel() {
  runGeneration += 1;
  desiredState = 'stopped';
  invalidateStatusCache();
  clearReconnectTimer();
  stopPolling();
  retryCount = 0;
  await runCommand(['serve', '--set-path', '/remote', 'off']);
  await runCommand(['serve', '--set-path', '/feed', 'off']);
  await runCommand(['serve', '--set-path', '/search_engines', 'off']);
  appendLog('Funnel /remote, /feed, and /search_engines stopped');
  setStatus('stopped');
}

/**
 * No-op: Tailscale Funnel state lives in the daemon, there are no orphaned
 * processes to clean up.
 */
function killOrphaned() {
  /* intentionally empty */
}

/**
 * Start non-overlapping polling of `funnel status` to detect when the funnel
 * becomes reachable and to auto-reconnect if connection is lost.
 */
function startPolling(store, gen = runGeneration) {
  stopPolling();
  let attempts = 0;
  let connected = false;

  const tick = async () => {
    pollTimer = null;
    if (desiredState !== 'running' || gen !== runGeneration) return;

    const active = await isFunnelActive(store);
    if (desiredState !== 'running' || gen !== runGeneration) return;

    if (!connected) {
      attempts += 1;
      if (active) {
        connected = true;
        retryCount = 0;
        clearReconnectTimer();
        setStatus('running');
        appendLog('[tailscale] Funnel connected and active');
        pollTimer = setTimeout(tick, 15000);
      } else if (attempts >= 20) {
        appendLog('[tailscale] Tunnel connection timed out waiting for funnel');
        setStatus('error', 'Tunnel connection timeout');
        scheduleReconnect(store, 10000, 'Connection timeout');
      } else {
        pollTimer = setTimeout(tick, 1500);
      }
    } else if (!active) {
      appendLog('[tailscale] Funnel connection lost (service disconnected / updating)');
      setStatus('error', 'Tunnel connection lost');
      scheduleReconnect(store, 5000, 'Connection lost');
    } else {
      pollTimer = setTimeout(tick, 15000);
    }
  };

  pollTimer = setTimeout(tick, 1000);
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

async function getPublicUrl() {
  const hostname = await getHostname();
  return hostname ? `https://${hostname}` : '';
}

/**
 * Tunnel state for the UI. The `domain` field is populated from the tailnet
 * hostname so the renderer can reuse the same URL-rendering code for both
 * providers.
 */
async function getTunnelState() {
  const hostname = await getHostname();
  const publicUrl = hostname ? `https://${hostname}` : '';
  return {
    status: tunnelStatus,
    domain: hostname,
    publicUrl,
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
