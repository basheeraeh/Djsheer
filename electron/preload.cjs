// The only bridge between the app page and the desktop shell: driving the YouTube window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('djsheerDesktop', {
  youtube: {
    /** Open a youtube.com page in Djsheer's YouTube window. */
    open: (url) => ipcRenderer.invoke('yt:open', String(url)),
    /** Pause whatever the YouTube window is playing; resolves true if something was playing. */
    pause: () => ipcRenderer.invoke('yt:pause'),
    resume: () => ipcRenderer.invoke('yt:resume'),
    /** Called with { open, playing } whenever the window opens, closes, plays or pauses. */
    onState: (cb) => {
      const handler = (_e, s) => cb(s);
      ipcRenderer.on('yt:state', handler);
      return () => ipcRenderer.removeListener('yt:state', handler);
    },
  },
});
