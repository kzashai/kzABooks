const { app, BrowserWindow, ipcMain, WebContentsView, Notification, nativeImage, shell, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('node:url');
const { scheduleDataDir, paneBounds, trustedFrame } = require('./embed');
const { SCHEME, createBackgroundLibrary } = require('./backgrounds');

const plannerPath = path.join(__dirname, 'renderer', 'index.html');
const plannerUrl = pathToFileURL(plannerPath).href;

function createEmbeddedSchedule({ getWindow, getTheme = () => 'linen' }) {
  let calendarTheme = getTheme() === 'dusk' ? 'dusk' : 'day';
  const DEFAULT_SETTINGS = { notify: true, leadMinutes: 5, launchAtLogin: false };
  const directory = scheduleDataDir(app.getPath('userData'), process.env.WEEKCAL_USERDATA);
  const dataDir = () => directory;
  const dataFile = (name) => path.join(directory, name);
  const rawSnapshots = new Map();
  let pane = null;
  let host = null;
  let endWin = null;
  let pendingDay = null;
  let timer = null;
  let ready = false;

  function readRaw(name) {
    try { return fs.readFileSync(dataFile(name), 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  function readJson(name, fallback) {
    const raw = readRaw(name);
    const parsed = raw === null ? fallback : JSON.parse(raw);
    rawSnapshots.set(name, raw);
    return parsed;
  }

  function writeJson(name, value) {
    const data = JSON.stringify(value, null, 2);
    const existing = readRaw(name);
    if (rawSnapshots.has(name) && rawSnapshots.get(name) !== existing) {
      throw new Error('日程数据被另一个程序修改。请退出独立日程程序并重启 Book 后重试。');
    }
    if (existing === data) return;
    fs.mkdirSync(directory, { recursive: true });
    const tmp = dataFile(name + '.' + process.pid + '.book.tmp');
    try {
      fs.writeFileSync(tmp, data, 'utf8');
      fs.renameSync(tmp, dataFile(name));
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    rawSnapshots.set(name, data);
  }

  let settingsCache = { ...DEFAULT_SETTINGS };
  let eventsCache = [];
  let notified = {};
  let initError = null;
  try {
    settingsCache = { ...DEFAULT_SETTINGS, ...readJson('settings.json', {}) };
    eventsCache = readJson('events.json', []);
    notified = readJson('notified.json', {});
    if (!Array.isArray(eventsCache)) throw new Error('events.json is not an array');
  } catch (error) {
    initError = error;
    console.error('Schedule profile could not be read:', error.message);
  }
  const backgrounds = createBackgroundLibrary(directory, (bytes) => !nativeImage.createFromBuffer(bytes).isEmpty());
  let backgroundSession = null;
  function sendDay() {
    if (!ready || !pendingDay || !pane || pane.webContents.isDestroyed() || !pane.getVisible()) return;
    pane.webContents.send('ui:open-day', pendingDay);
    pendingDay = null;
  }

  function showDay(date) {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    pendingDay = date;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('schedule:open');
  }

  function destroyPane() {
    if (!pane) return;
    const previous = pane;
    pane = null;
    ready = false;
    if (host && !host.isDestroyed()) host.contentView.removeChildView(previous);
    host = null;
    if (!previous.webContents.isDestroyed()) previous.webContents.close({ waitForBeforeUnload: false });
  }

  function setTheme(value) {
    calendarTheme = value === 'dusk' ? 'dusk' : 'day';
    if (pane && !pane.webContents.isDestroyed()) {
      pane.setBackgroundColor(calendarTheme === 'dusk' ? '#16181f' : '#f5eff9');
      if (ready) pane.webContents.send('schedule:theme', calendarTheme);
    }
  }

  function setBounds(win, rect) {
    const [width, height] = win.getContentSize();
    const bounds = paneBounds(rect, { width, height });
    if (!bounds) {
      if (pane && host === win) pane.setVisible(false);
      return;
    }
    if (host !== win || !pane || pane.webContents.isDestroyed()) {
      destroyPane();
      host = win;
      pane = new WebContentsView({
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          partition: 'schedule-embedded',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false
        }
      });
      pane.setBackgroundColor(calendarTheme === 'dusk' ? '#16181f' : '#f5eff9');
      win.contentView.addChildView(pane);
      win.once('closed', () => { if (host === win) destroyPane(); });
      pane.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      pane.webContents.on('will-navigate', (event) => event.preventDefault());
      pane.webContents.on('will-frame-navigate', (event) => event.preventDefault());
      if (backgroundSession !== pane.webContents.session) {
        backgroundSession = pane.webContents.session;
        backgroundSession.protocol.handle(SCHEME, backgrounds.respond);
      }
      pane.webContents.loadFile(plannerPath).catch((error) => console.error('Schedule view failed:', error.message));
    }
    pane.setBounds(bounds);
    pane.setVisible(true);
    sendDay();
  }

  const handle = (channel, action) => ipcMain.handle('schedule:' + channel, (event, ...args) => {
    if (!trustedFrame(event, pane?.webContents, plannerUrl)) throw new Error('Schedule IPC sender denied');
    if (initError && channel !== 'app:open-data') throw new Error('日程文件无法读取，未写入任何更改。');
    return action(event, ...args);
  });

  function localDateString(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function minutesOf(time) {
    const [h, m] = String(time || '00:00').split(':').map(Number);
    return h * 60 + m;
  }

  function pruneNotified(now) {
    const cutoff = now - 3 * 24 * 60 * 60 * 1000;
    for (const key of Object.keys(notified)) {
      if (!(notified[key] >= cutoff)) delete notified[key];
    }
  }

  function checkReminders() {
    const settings = settingsCache;
    if (!settings.notify) return;

    const now = Date.now();
    const today = new Date();
    const todayKey = localDateString(today);
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const tomorrowKey = localDateString(tomorrow);
    const defaultLead = Math.max(0, Number(settings.leadMinutes) || 0);
    let dirty = false;

    for (const ev of eventsCache) {
      if (!ev || !ev.date || (ev.date !== todayKey && ev.date !== tomorrowKey) || !ev.title) continue;

      const [y, m, d] = ev.date.split('-').map(Number);
      const [sh, sm] = String(ev.start || '00:00').split(':').map(Number);
      const [eh, em] = String(ev.end || '00:00').split(':').map(Number);
      const start = new Date(y, m - 1, d, sh, sm, 0, 0).getTime();
      const end = new Date(y, m - 1, d, eh, em, 0, 0).getTime();

      const hasOwnRemind = Object.prototype.hasOwnProperty.call(ev, 'remind');
      const remind = hasOwnRemind ? ev.remind : defaultLead;
      if (remind === null) continue;
      const lead = Math.max(0, Number(remind) || 0);

      if (ev.date === todayKey && end > start && end - start > 90 * 60000) {
        const midAt = start + 90 * 60000;
        const midKey = `mid|${ev.id}|${ev.date}|${ev.start}`;
        if (!notified[midKey] && now >= midAt && now <= midAt + 90000) {
          notified[midKey] = now;
          dirty = true;
          showEndReminder(ev, 'mid');
        }
      }

      if (ev.date === todayKey && end > start && end - start >= 45 * 60000) {
        const endKey = `end|${ev.id}|${ev.date}|${ev.end}`;
        if (!notified[endKey] && now >= end && now <= end + 90000) {
          notified[endKey] = now;
          dirty = true;
          showEndReminder(ev);
        }
      }

      const targets = [{ kind: 'start', at: start }];
      if (lead > 0) targets.push({ kind: 'lead', at: start - lead * 60000 });

      for (const target of targets) {
        const inWindow = now >= target.at && now <= target.at + 90000;
        const remainingMs = start - now;
        const catchUp =
          target.kind === 'lead' &&
          now > target.at + 90000 &&
          remainingMs >= 60000;
        if (!inWindow && !catchUp) continue;
        const key = `${ev.id}|${ev.date}|${ev.start}|${target.kind}`;
        if (notified[key]) continue;
        notified[key] = now;
        dirty = true;

        if (!Notification.isSupported()) continue;
        const when =
          target.kind === 'lead'
            ? catchUp
              ? `还有 ${Math.max(1, Math.floor(remainingMs / 60000))} 分钟开始`
              : `${lead} 分钟后开始`
            : '现在开始';
        const note = new Notification({
          title: ev.title,
          body: `${ev.start} - ${ev.end}  ·  ${when}`,
          silent: false
        });
        note.on('click', () => {
          showDay(ev.date);
        });
        note.show();
      }
    }

    if (dirty) {
      pruneNotified(now);
      writeJson('notified.json', notified);
    }
  }

  function showEndReminder(ev, kind = 'end') {
    if (endWin && !endWin.isDestroyed()) {
      endWin.close();
      endWin = null;
    }
    const area = screen.getPrimaryDisplay().workArea;
    endWin = new BrowserWindow({
      x: area.x,
      y: area.y,
      width: area.width,
      height: area.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload-end.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    endWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    endWin.webContents.on('will-navigate', (event) => event.preventDefault());
    endWin.setAlwaysOnTop(true, 'screen-saver');
    endWin.loadFile(path.join(__dirname, 'renderer', 'end-reminder.html'), {
      query: {
        title: ev.title,
        start: ev.start,
        end: ev.end,
        kind
      }
    });
    endWin.once('ready-to-show', () => {
      if (!endWin) return;
      endWin.show();
      endWin.focus();
    });
    endWin.on('closed', () => {
      endWin = null;
    });
  }

  function setupIpc() {
    handle('state:load', () => {
      return {
        events: eventsCache,
        settings: settingsCache,
        backgrounds: backgrounds.state(),
        theme: calendarTheme,
        dataDir: dataDir(),
        now: new Date().toISOString()
      };
    });

    handle('state:save', (_event, payload) => {
      if (payload && Array.isArray(payload.events)) {
        const previous = eventsCache;
        const next = payload.events;
        const byId = new Map(previous.map((ev) => [ev.id, ev]));
        for (const ev of next) {
          const old = byId.get(ev.id);
          const comparableOld = old ? JSON.stringify({ ...old, updatedAt: 0 }) : null;
          const comparableNew = JSON.stringify({ ...ev, updatedAt: 0 });
          if (!old || comparableOld !== comparableNew) ev.updatedAt = Date.now();
        }
        writeJson('events.json', next);
        eventsCache = next;
      }
      if (payload && payload.settings) {
        const nextSettings = { ...DEFAULT_SETTINGS, ...payload.settings, launchAtLogin: settingsCache.launchAtLogin };
        writeJson('settings.json', nextSettings);
        settingsCache = nextSettings;
      }
      return true;
    });

    handle('background:pick', async (event) => {
      const parent = getWindow();
      const result = await dialog.showOpenDialog(parent, {
        title: '选择日历背景',
        properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png'] }]
      });
      return result.canceled ? null : backgrounds.importImage(result.filePaths[0]);
    });
    handle('background:select', (_event, id) => backgrounds.select(id));

    handle('app:open-data', () => { fs.mkdirSync(dataDir(), { recursive: true }); return shell.openPath(dataDir()); });
    handle('app:data-dir', () => dataDir());

    ipcMain.on('schedule:renderer-ready', (event) => {
      if (!trustedFrame(event, pane?.webContents, plannerUrl)) return;
      ready = true;
      pane.webContents.send('schedule:theme', calendarTheme);
      sendDay();
    });
    ipcMain.on('schedule:end:close', (event) => {
      if (endWin && !endWin.isDestroyed() && event.sender === endWin.webContents &&
          event.senderFrame === endWin.webContents.mainFrame) endWin.close();
    });
  }

  setupIpc();
  if (!initError) {
    const runReminders = () => {
      try { checkReminders(); } catch (error) { console.error('Schedule reminder error:', error.message); }
    };
    timer = setInterval(runReminders, 20000);
  }
  app.once('before-quit', () => {
    clearInterval(timer);
  });

  return { setBounds, setTheme };
}

module.exports = { createEmbeddedSchedule };
