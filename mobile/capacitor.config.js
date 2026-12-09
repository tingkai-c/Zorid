const serverURL = process.env.ZORID_MOBILE_URL || process.env.KLAC_MOBILE_URL || 'https://web.zorid.app';
const url = serverURL ? new URL(serverURL) : undefined;
if (!url || url.href !== url.origin + '/' || !['https:', 'http:'].includes(url.protocol)) {
  throw new Error('Set ZORID_MOBILE_URL to the trusted Zorid Web origin.');
}
if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error('Use HTTPS for Zorid deployments. HTTP is available only on loopback.');
}

module.exports = {
  appId: 'dev.klac.mobile',
  appName: 'Zorid',
  loggingBehavior: 'none',
  webDir: '../web/dist',
  server: { url: url.origin },
  android: { adjustMarginsForEdgeToEdge: 'auto' },
};
