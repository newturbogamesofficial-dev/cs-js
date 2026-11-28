// Electron-обёртка CS.js. Открывает игру в окне и подключается к серверу.
// Адрес сервера берётся в порядке приоритета:
//   1. переменная окружения CS_SERVER_URL
//   2. файл electron/config.json (поле serverUrl), он попадает в сборку

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Menu, dialog } = require('electron');

function loadServerUrl() {
  if (process.env.CS_SERVER_URL) return process.env.CS_SERVER_URL;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
    if (cfg.serverUrl) return cfg.serverUrl;
  } catch { /* файла нет или он повреждён, используем значение по умолчанию */ }
  return 'http://localhost:3000';
}

const SERVER_URL = loadServerUrl();
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 800,
    minHeight: 500,
    title: 'CS.js',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0f1319',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  // F11 — полноэкранный режим
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    dialog.showErrorBox(
      'Не удалось подключиться к серверу',
      `Адрес: ${url}\nОшибка: ${desc} (${code})\n\nПроверьте адрес в electron/config.json или подключение к сети.`,
    );
  });

  win.loadURL(SERVER_URL);
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
