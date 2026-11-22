// Runs inside the page, before it loads. Gives the Oriole website a tiny, safe bridge to the app: it can ask "am I inside the app?"
// and say "the exam is over". Nothing else from the computer is exposed to the page.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("orioleBrowser", {
  isOrioleBrowser: true as const,
  version: ipcRenderer.sendSync("oriole:version") as string,
  /** The exam is over (the main process only believes this from the school's own pages). */
  finish: () => ipcRenderer.send("oriole:finished"),
});

// Used only by the small exit window (assets/exit.html); the main process refuses these from any other window.
contextBridge.exposeInMainWorld("orioleExit", {
  tryExit: (password: string): Promise<boolean> => ipcRenderer.invoke("oriole:exit", password),
  cancel: () => ipcRenderer.send("oriole:cancel-exit"),
});
