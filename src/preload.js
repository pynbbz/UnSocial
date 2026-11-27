const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Instagram Auth
  openLogin: () => ipcRenderer.invoke('open-login'),
  checkLogin: () => ipcRenderer.invoke('check-login'),
  logout: () => ipcRenderer.invoke('logout'),

  // Twitter Auth
  openTwitterLogin: () => ipcRenderer.invoke('open-twitter-login'),
  checkTwitterLogin: () => ipcRenderer.invoke('check-twitter-login'),
  logoutTwitter: () => ipcRenderer.invoke('logout-twitter'),

  // Facebook Auth
  openFacebookLogin: () => ipcRenderer.invoke('open-facebook-login'),
  checkFacebookLogin: () => ipcRenderer.invoke('check-facebook-login'),
  logoutFacebook: () => ipcRenderer.invoke('logout-facebook'),

  // LinkedIn Auth
  openLinkedInLogin: () => ipcRenderer.invoke('open-linkedin-login'),
  checkLinkedInLogin: () => ipcRenderer.invoke('check-linkedin-login'),
  logoutLinkedIn: () => ipcRenderer.invoke('logout-linkedin'),

  // Reddit Auth & Features
  openRedditLogin: () => ipcRenderer.invoke('open-reddit-login'),
  checkRedditLogin: () => ipcRenderer.invoke('check-reddit-login'),
  logoutReddit: () => ipcRenderer.invoke('logout-reddit'),
  parseRedditUrl: (url) => ipcRenderer.invoke('parse-reddit-url', url),
  toggleRedditDirectLink: (username, platform) => ipcRenderer.invoke('toggle-reddit-direct-link', username, platform),

  // Telegram Auth & Features (for Private Channels)
  openTelegramLogin: () => ipcRenderer.invoke('open-telegram-login'),
  checkTelegramLogin: () => ipcRenderer.invoke('check-telegram-login'),
  logoutTelegram: () => ipcRenderer.invoke('logout-telegram'),
  listTelegramChannels: () => ipcRenderer.invoke('list-telegram-channels'),

  // Calendar Features
  parseCalendarUrl: (url) => ipcRenderer.invoke('parse-calendar-url', url),
  pickCalendarFile: () => ipcRenderer.invoke('pick-calendar-file'),


  // Force reset (nuclear option — clears ALL data for a platform)
  forceResetPlatform: (platform) => ipcRenderer.invoke('force-reset-platform', platform),

  // Custom website
  startCustomFeed: (url) => ipcRenderer.invoke('start-custom-feed', url),
  reconfigureCustomFeed: (username) => ipcRenderer.invoke('reconfigure-custom-feed', username),
  openCustomLogin: (url, username) => ipcRenderer.invoke('open-custom-login', url, username),
  confirmCustomLogin: (username) => ipcRenderer.invoke('confirm-custom-login', username),
  toggleCustomLogin: (username, usesLogin) => ipcRenderer.invoke('toggle-custom-login', username, usesLogin),
  logoutCustomFeed: (username) => ipcRenderer.invoke('logout-custom-feed', username),

  // Feeds
  getFeeds: () => ipcRenderer.invoke('get-feeds'),
  addFeed: (url) => ipcRenderer.invoke('add-feed', url),
  reconfigureFeed: (oldUsername, oldPlatform, input) => ipcRenderer.invoke('reconfigure-feed', oldUsername, oldPlatform, input),
  renameFeed: (username, platform, newAlias, filterKeywords, usesLogin) => ipcRenderer.invoke('rename-feed', username, platform, newAlias, filterKeywords, usesLogin),
  toggleFeedBoost: (username, platform) => ipcRenderer.invoke('toggle-feed-boost', username, platform),
  removeFeed: (username, platform) => ipcRenderer.invoke('remove-feed', username, platform),
  refreshFeed: (username, platform) => ipcRenderer.invoke('refresh-feed', username, platform),
  refreshAll: () => ipcRenderer.invoke('refresh-all'),
  exportOpml: (groups, tunnelDomain) => ipcRenderer.invoke('export-opml', groups, tunnelDomain),

  // Server
  getServerPort: () => ipcRenderer.invoke('get-server-port'),

  // Tunnel
  tunnelCheckInstalled: () => ipcRenderer.invoke('tunnel-check-installed'),
  tunnelCheckAuthenticated: () => ipcRenderer.invoke('tunnel-check-authenticated'),
  tunnelCheckSetup: () => ipcRenderer.invoke('tunnel-check-setup'),
  tunnelRunSetup: (step) => ipcRenderer.invoke('tunnel-run-setup', step),
  tunnelStart: () => ipcRenderer.invoke('tunnel-start'),
  tunnelStop: () => ipcRenderer.invoke('tunnel-stop'),
  tunnelState: () => ipcRenderer.invoke('tunnel-state'),
  tunnelGetSettings: () => ipcRenderer.invoke('tunnel-get-settings'),
  tunnelSaveSettings: (s) => ipcRenderer.invoke('tunnel-save-settings', s),
  tunnelGetProvider: () => ipcRenderer.invoke('tunnel-get-provider'),
  tunnelSetProvider: (providerId) => ipcRenderer.invoke('tunnel-set-provider', providerId),

  // Feed Token
  getFeedToken: () => ipcRenderer.invoke('get-feed-token'),
  setFeedToken: (token) => ipcRenderer.invoke('set-feed-token', token),
  generateFeedToken: () => ipcRenderer.invoke('generate-feed-token'),

  getFeedPublicBaseUrl: () => ipcRenderer.invoke('get-feed-public-base-url'),
  setFeedPublicBaseUrl: (url) => ipcRenderer.invoke('set-feed-public-base-url', url),
  getResolvedFeedBaseUrl: () => ipcRenderer.invoke('get-resolved-feed-base-url'),

  // Remote Web Access
  getRemoteAuthSettings: () => ipcRenderer.invoke('get-remote-auth-settings'),
  setRemoteAuthSettings: (settings) => ipcRenderer.invoke('set-remote-auth-settings', settings),
  generateRemotePassword: () => ipcRenderer.invoke('generate-remote-password'),

  // Utils
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // Events from main process
  onLoginStatus: (callback) => {
    ipcRenderer.on('login-status', (_e, data) => callback(data));
  },
  onTunnelStatus: (callback) => {
    ipcRenderer.on('tunnel-status', (_e, data) => callback(data));
  },
  onFeedsUpdated: (callback) => {
    ipcRenderer.on('feeds-updated', () => callback());
  },
  onNotificationsUpdated: (callback) => {
    ipcRenderer.on('notifications-updated', (_e, data) => callback(data));
  },

  // Notifications
  getNotifications: () => ipcRenderer.invoke('get-notifications'),
  resolveNotification: (id) => ipcRenderer.invoke('resolve-notification', id),
  clearNotifications: () => ipcRenderer.invoke('clear-notifications'),
});
