const serverURL = process.env.KLAC_MOBILE_URL;
const url = serverURL ? new URL(serverURL) : undefined;
if (!url || url.href !== url.origin + '/' || !['https:', 'http:'].includes(url.protocol)) {
  throw new Error('Set KLAC_MOBILE_URL to the trusted Klac Web origin.');
}
if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error('Use HTTPS for Klac deployments. HTTP is available only on loopback.');
}

module.exports = {
  appId: 'dev.klac.mobile',
  appName: 'Klac',
  webDir: '../web/dist',
  server: { url: url.href },
  android: { adjustMarginsForEdgeToEdge: 'auto' },
};
