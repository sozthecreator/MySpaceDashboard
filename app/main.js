const { app, BrowserWindow, shell, dialog, ipcMain, safeStorage, session } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('fs');
const path = require('path');

let mainWindow = null;

// ---------- AI providers ----------
// Each provider has its own API key, stored encrypted with the OS keychain (safeStorage).
const PROVIDERS = {
  anthropic: { label: 'Anthropic', file: 'ai-key-anthropic.bin', valid: k => /^sk-ant-[\w-]{10,}$/.test(k), hint: 'Anthropic keys start with sk-ant-.' },
  openai:    { label: 'OpenAI',    file: 'ai-key-openai.bin',    valid: k => /^sk-[\w-]{20,}$/.test(k),        hint: 'OpenAI keys start with sk-.' },
  google:    { label: 'Gemini',    file: 'ai-key-google.bin',    valid: k => /^AIza[\w-]{20,}$/.test(k),       hint: 'Gemini keys start with AIza.' },
};
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,80}$/;

const keyFile = provider => path.join(app.getPath('userData'), PROVIDERS[provider].file);

// Anthropic keys saved by v1.1.0 live in ai-key.bin. Read that file as a fallback.
const LEGACY_ANTHROPIC_FILE = path.join(app.getPath('userData'), 'ai-key.bin');

function readKey(provider) {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const files = [keyFile(provider)];
  if (provider === 'anthropic') files.push(LEGACY_ANTHROPIC_FILE);
  for (const f of files) {
    try {
      return safeStorage.decryptString(fs.readFileSync(f));
    } catch { /* try the next file */ }
  }
  return null;
}

function keyStatus() {
  const keys = {};
  for (const p of Object.keys(PROVIDERS)) keys[p] = !!readKey(p);
  return keys;
}

function describeError(res, data) {
  if (res.status === 401 || res.status === 403) return 'The API key was rejected. Remove it and add a valid key.';
  const msg = data && data.error && (data.error.message || data.error);
  const detail = typeof msg === 'string' ? msg : '';
  if (res.status === 429) {
    // 429 covers both "no credit left on the account" and a real rate limit.
    // Show the provider's own text so the user can tell which one it is.
    return detail
      ? `The provider said: ${detail}`
      : 'The provider refused the request (rate limit or no credit). Check the account billing.';
  }
  return detail || `Request failed (${res.status}).`;
}

async function callAnthropic(key, model, system, messages) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(describeError(res, data));
  return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
}

async function callOpenAI(key, model, system, messages) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_completion_tokens: 1024,
      messages: [{ role: 'system', content: system }, ...messages],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(describeError(res, data));
  const choice = data.choices && data.choices[0];
  return String((choice && choice.message && choice.message.content) || '').trim();
}

async function callGemini(key, model, system, messages) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: 1024 },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(describeError(res, data));
  const cand = data.candidates && data.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  return parts.map(p => p.text || '').join('').trim();
}

const ADAPTERS = { anthropic: callAnthropic, openai: callOpenAI, google: callGemini };

// ---------- IPC ----------
ipcMain.handle('ai:status', () => ({ keys: keyStatus(), available: safeStorage.isEncryptionAvailable() }));

ipcMain.handle('ai:saveKey', (_event, provider, key) => {
  if (!PROVIDERS[provider]) return { error: 'Unknown provider.' };
  key = String(key || '').trim();
  if (!PROVIDERS[provider].valid(key)) return { error: `That does not look like a valid key. ${PROVIDERS[provider].hint}` };
  if (!safeStorage.isEncryptionAvailable()) return { error: 'Secure storage is not available on this PC.' };
  fs.writeFileSync(keyFile(provider), safeStorage.encryptString(key));
  return { ok: true };
});

ipcMain.handle('ai:clearKey', (_event, provider) => {
  if (!PROVIDERS[provider]) return { error: 'Unknown provider.' };
  try { fs.unlinkSync(keyFile(provider)); } catch { /* already gone */ }
  return { ok: true };
});

ipcMain.handle('ai:chat', async (_event, payload) => {
  const provider = payload && payload.provider;
  if (!ADAPTERS[provider]) return { error: 'That AI provider is not available.' };
  const key = readKey(provider);
  if (!key) return { error: `Add your ${PROVIDERS[provider].label} key first.` };
  const model = String((payload && payload.model) || '');
  if (!MODEL_RE.test(model)) return { error: 'Enter a valid model name.' };
  const messages = ((payload && payload.messages) || [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-30)
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') return { error: 'Nothing to send.' };
  const system = String((payload && payload.system) || '').slice(0, 6000);
  try {
    const text = await ADAPTERS[provider](key, model, system, messages);
    return { text: text || '(no reply)' };
  } catch (err) {
    return { error: err.message || 'Could not reach the AI service. Check your connection.' };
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
      webviewTag: true, // needed for the built-in browser panel
    },
  });

  // The built-in browser is an embedded web page. Strip anything privileged from it.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (params.src !== 'about:blank' && !/^https:\/\//.test(params.src || '')) event.preventDefault();
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  // Links that open in a new tab go to the user's default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// Only location is allowed (for the weather widget). Everything else is refused.
function setupPermissions() {
  // The browser panel gets no permissions at all (no camera, mic, location, notifications).
  session.fromPartition('persist:browser').setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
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

// Sign-in pages often open a popup. Allow those only over https.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => (/^https:\/\//.test(url) ? { action: 'allow' } : { action: 'deny' }));
});

app.whenReady().then(() => {
  setupPermissions();
  createWindow();
  setupAutoUpdate();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
