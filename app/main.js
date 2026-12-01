const { app, BrowserWindow, shell, dialog, ipcMain, safeStorage, session } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const path = require('path');

let mainWindow = null;

// ---------- AI key storage (encrypted with the OS keychain via safeStorage) ----------
const keyFile = () => path.join(app.getPath('userData'), 'ai-key.bin');

function readKey() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(fs.readFileSync(keyFile()));
  } catch {
    return null;
  }
}

const ALLOWED_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'];

ipcMain.handle('ai:status', () => ({ hasKey: !!readKey(), available: safeStorage.isEncryptionAvailable() }));

ipcMain.handle('ai:saveKey', (_event, key) => {
  key = String(key || '').trim();
  if (!/^sk-ant-[\w-]{10,}$/.test(key)) {
    return { error: 'That does not look like an Anthropic API key. Keys start with sk-ant-.' };
  }
  if (!safeStorage.isEncryptionAvailable()) return { error: 'Secure storage is not available on this PC.' };
  fs.writeFileSync(keyFile(), safeStorage.encryptString(key));
  return { ok: true };
});

ipcMain.handle('ai:clearKey', () => {
  try { fs.unlinkSync(keyFile()); } catch { /* already gone */ }
  return { ok: true };
});

ipcMain.handle('ai:chat', async (_event, payload) => {
  const key = readKey();
  if (!key) return { error: 'Add your API key first.' };
  const model = payload && payload.model;
  if (!ALLOWED_MODELS.includes(model)) return { error: 'That model is not available.' };
  const messages = ((payload && payload.messages) || [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-30)
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') return { error: 'Nothing to send.' };
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: String((payload && payload.system) || '').slice(0, 6000),
        messages,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) return { error: 'The API key was rejected. Remove it and add a valid key.' };
      return { error: (data.error && data.error.message) || `Request failed (${res.status}).` };
    }
    const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    return { text: text || '(no reply)' };
  } catch {
    return { error: 'Could not reach the AI service. Check your connection.' };
  }
});

// ---------- window ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 360,
    minHeight: 560,
    title: 'MySpace Dashboard',
    backgroundColor: '#0b1014',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  // Links that open in a new tab go to the user's default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// Only location is allowed for the weather widget. Everything else is refused.
function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'geolocation');
  });
}

// Checks GitHub Releases on every launch. Downloads in the background and asks
// before restarting. Only runs in the installed build, not during `npm start`.
function setupAutoUpdate() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', info => {
    dialog.showMessageBox(mainWindow || undefined, {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `MySpace Dashboard ${info.version} is ready to install.`,
      detail: 'Restart the app to finish updating.',
    }).then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall();
    });
  });
  autoUpdater.on('error', err => console.error('Update check failed:', err && err.message));

  autoUpdater.checkForUpdates().catch(err => console.error('Update check failed:', err && err.message));
}

app.whenReady().then(() => {
  setupPermissions();
  createWindow();
  setupAutoUpdate();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
