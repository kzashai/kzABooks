const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('embedded planner uses authenticated IPC, persists edits, and never overwrites an external change', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'book-planner-runtime-'));
  const file = path.join(root, 'events.json');
  const original = { id: 'original', title: '原日程', date: '2026-01-01', start: '08:00', end: '09:00' };
  fs.writeFileSync(file, JSON.stringify([original]));
  const app = Object.assign(new EventEmitter(), { getPath: () => root });
  const handlers = new Map();
  const listeners = new Map();
  const protocolHandlers = new Map();
  class View {
    constructor(options) {
      this.options = options;
      const wc = new EventEmitter();
      this.webContents = Object.assign(wc, {
        send: (...args) => { wc.lastSent = args; },
        isDestroyed: () => !!wc.closed,
        close: () => { wc.closed = true; },
        session: { protocol: {handle: (scheme, fn) => protocolHandlers.set(scheme, fn)} },
        setWindowOpenHandler: (fn) => { wc.open = fn; },
        loadFile: async (entry) => { wc.mainFrame = { url: pathToFileURL(entry).href }; }
      });
    }
    setBackgroundColor(value) { this.backgroundColor = value; }
    setBounds(bounds) { this.bounds = bounds; }
    setVisible(value) { this.visible = value; }
    getVisible() { return this.visible; }
  }
  const win = Object.assign(new EventEmitter(), {
    getContentSize: () => [1000, 700],
    isDestroyed: () => false,
    contentView: {
      children: [],
      addChildView(view) { this.children.push(view); },
      removeChildView(view) { this.children = this.children.filter((child) => child !== view); }
    }
  });
  const electron = {
    app, WebContentsView: View,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => listeners.set(name, fn) },
    shell: {}, net: {}
  };
  const load = Module._load;
  const overrideOld = process.env.WEEKCAL_USERDATA;
  process.env.WEEKCAL_USERDATA = root;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  try {
    const { createEmbeddedSchedule } = require('../../lib/schedule/main');
    const schedule = createEmbeddedSchedule({ getWindow: () => win });
    schedule.setBounds(win, {x: 210, y: 44, width: 790, height: 656});
    const [view] = win.contentView.children;
    assert.equal(view.getVisible(), true);
    assert.equal(view.options.webPreferences.sandbox, true);
    assert.equal(protocolHandlers.has('schedule-background'), true);
    assert.deepEqual(view.webContents.open({ url: 'https://example.com' }), { action: 'deny' });
    const e = { sender: view.webContents, senderFrame: view.webContents.mainFrame };
    assert.throws(() => handlers.get('schedule:state:load')({ ...e, senderFrame: { ...e.senderFrame } }), /denied/);
    assert.equal(handlers.has('app:open-data'), false);
    assert.equal([...handlers.keys()].some(k => k.includes('schedule:google:')), false);
    assert.deepEqual(handlers.get('schedule:state:load')(e).events, [original]);
    assert.equal(handlers.get('schedule:state:load')(e).theme, 'day');
    listeners.get('schedule:renderer-ready')(e);
    schedule.setTheme('dusk');
    assert.equal(view.backgroundColor, '#16181f');
    assert.deepEqual(view.webContents.lastSent, ['schedule:theme','dusk']);
    const edited = { ...original, title: '修改后的日程' };
    handlers.get('schedule:state:save')(e, { events: [edited] });
    assert.equal(JSON.parse(fs.readFileSync(file))[0].title, edited.title);
    const outside = { ...original, title: '独立应用已修改' };
    fs.writeFileSync(file, JSON.stringify([outside]));
    assert.throws(() => handlers.get('schedule:state:save')(e, { events: [edited] }), /另一个程序/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), [outside]);
    schedule.setBounds(win, null);
    assert.equal(view.getVisible(), false);
    win.emit('closed');
    assert.equal(view.webContents.isDestroyed(), true);
  } finally {
    app.emit('before-quit');
    Module._load = load;
    if (overrideOld === undefined) delete process.env.WEEKCAL_USERDATA;
    else process.env.WEEKCAL_USERDATA = overrideOld;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
