const { contextBridge, ipcRenderer, webFrame } = require('electron');

const ALLOWED_WIZARD_CHANNELS = new Set([
  'go-back',
  'reload-page',
  'navigate-to',
  'clear-cookies',
  'confirm-login-only',
  'start-selector',
  'cancel',
  'login-done',
  'confirm-items',
  'finish-scroll',
  'custom-relogin-clear',
  'custom-relogin-confirm',
  'custom-relogin-close',
]);

/**
 * Suppress navigator.webdriver in the main world so that Cloudflare Turnstile,
 * managed challenges, and anti-bot verification run naturally for the user
 * without flagging the window as an automated browser.
 */
try {
  Promise.resolve(
    webFrame.executeJavaScript(`
      try {
        if (Object.getPrototypeOf(navigator)) {
          delete Object.getPrototypeOf(navigator).webdriver;
        }
      } catch (_) {}
      try {
        Object.defineProperty(navigator, 'webdriver', {
          get: () => undefined,
          configurable: true,
        });
      } catch (_) {}
    `)
  ).catch(() => {});
} catch (_) {}

/**
 * Preload for the Custom Website Wizard & Login window.
 * Exposes a minimal allowlisted IPC bridge so injected toolbar / selector JS can
 * communicate with the main process.
 */
contextBridge.exposeInMainWorld('unsocial', {
  /** Send a message from the wizard page -> main process */
  send: (channel, data) => {
    if (typeof channel !== 'string' || !ALLOWED_WIZARD_CHANNELS.has(channel)) return;
    ipcRenderer.send('custom-wizard-msg', channel, data);
  },
});
