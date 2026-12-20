/**
 * Tunnel dispatcher.
 *
 * Routes tunnel operations to the active provider (Cloudflare or Tailscale).
 * The provider is selected via the `tunnelProvider` store key and can be
 * switched at runtime from the Public Access overlay.
 *
 * Every provider exposes the same shape (see tunnel-cloudflare.js /
 * tunnel-tailscale.js) so the IPC layer and renderer don't have to care
 * which one is active.
 */

const cloudflare = require('./tunnel-cloudflare');
const tailscale = require('./tunnel-tailscale');

const PROVIDERS = {
  cloudflare,
  tailscale,
};

const DEFAULT_PROVIDER = 'cloudflare';

let activeProviderId = DEFAULT_PROVIDER;
let externalStatusCallback = null;
let providerSwitchPromise = Promise.resolve();

function getProviderId(store) {
  if (store) {
    const saved = store.get('tunnelProvider');
    if (saved && PROVIDERS[saved]) {
      activeProviderId = saved;
      return saved;
    }
  }
  return activeProviderId;
}

function getProvider(store) {
  const id = getProviderId(store);
  return PROVIDERS[id] || PROVIDERS[DEFAULT_PROVIDER];
}

function getAvailableProviders() {
  return Object.keys(PROVIDERS);
}

/**
 * Switch providers. Serialized so rapid toggles cannot race, and stops the
 * previous provider first so two tunnels are never left running.
 */
function setProvider(store, newId) {
  if (!PROVIDERS[newId]) {
    return Promise.reject(new Error(`Unknown tunnel provider: ${newId}`));
  }

  const run = async () => {
    const currentId = getProviderId(store);
    if (currentId === newId) {
      return { provider: currentId, changed: false };
    }

    try {
      await PROVIDERS[currentId].stopTunnel();
    } catch (err) {
      console.error(`[Tunnel] Failed to stop ${currentId} while switching:`, err.message);
    }
    try {
      PROVIDERS[currentId].killOrphaned?.();
    } catch (_) {}

    activeProviderId = newId;
    if (store) store.set('tunnelProvider', newId);

    return { provider: newId, changed: true };
  };

  providerSwitchPromise = providerSwitchPromise.then(run, run);
  return providerSwitchPromise;
}

// ── Provider API passthrough ────────────────────────────────────────────────

function checkInstalled(store) {
  return getProvider(store).checkInstalled();
}

function checkAuthenticated(store) {
  return getProvider(store).checkAuthenticated();
}

function checkSetup(store) {
  return getProvider(store).checkSetup(store);
}

function runWizardStep(store, step) {
  return getProvider(store).runWizardStep(step, store);
}

function startTunnel(store) {
  return getProvider(store).startTunnel(store);
}

function stopTunnel(store) {
  return getProvider(store).stopTunnel();
}

function killOrphaned(store) {
  return getProvider(store).killOrphaned?.();
}

function getPublicUrl(store) {
  return getProvider(store).getPublicUrl(store);
}

async function getTunnelState(store) {
  const id = getProviderId(store);
  const provider = PROVIDERS[id] || PROVIDERS[DEFAULT_PROVIDER];
  const state = await provider.getTunnelState(store);
  return { ...state, provider: id };
}

/**
 * Register a single status callback that only forwards events from whichever
 * provider is currently active.
 */
function onTunnelStatusChange(cb) {
  externalStatusCallback = cb;
  const notify = (id) => (data) => {
    if (id === activeProviderId && externalStatusCallback) {
      externalStatusCallback({ ...data, provider: id });
    }
  };
  for (const [id, provider] of Object.entries(PROVIDERS)) {
    provider.onStatusChange(notify(id));
  }
}

module.exports = {
  // Dispatcher helpers
  getProviderId,
  getAvailableProviders,
  setProvider,

  // Provider-agnostic API
  checkInstalled,
  checkAuthenticated,
  checkSetup,
  runWizardStep,
  startTunnel,
  stopTunnel,
  killOrphaned,
  getPublicUrl,
  getTunnelState,
  onTunnelStatusChange,
};
