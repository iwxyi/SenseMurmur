const { clipboard, contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('senseMurmurDesktop', {
  platform: process.platform,
  writeClipboardText(text) {
    const value = String(text || '');
    if (!value) return false;
    clipboard.writeText(value);
    return clipboard.readText() === value;
  },
});

contextBridge.exposeInMainWorld('electronAPI', {
  mcp: {
    save: (config) => ipcRenderer.invoke('pneumata:mcp-save', config),
    remove: (id) => ipcRenderer.invoke('pneumata:mcp-remove', id),
    open: (id) => ipcRenderer.invoke('pneumata:mcp-open', id),
    send: (request) => ipcRenderer.invoke('pneumata:mcp-send', request),
    close: (token) => ipcRenderer.invoke('pneumata:mcp-close', token),
  },
  runCommand(request) {
    return ipcRenderer.invoke('pneumata:run-command', request);
  },
  transformOffice(request) {
    return ipcRenderer.invoke('pneumata:transform-office', request);
  },
  systemAction(request) {
    return ipcRenderer.invoke('pneumata:system-action', request);
  },
  fetchNetworkResource(request) {
    return ipcRenderer.invoke('pneumata:fetch-network-resource', request);
  },
});
