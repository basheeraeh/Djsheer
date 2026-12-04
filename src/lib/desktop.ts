// True inside the Windows desktop app (Electron), which tags its requests with this marker.
export const IS_DESKTOP = typeof navigator !== 'undefined' && navigator.userAgent.includes('DjsheerDesktop');
