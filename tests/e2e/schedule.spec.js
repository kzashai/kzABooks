const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Schedule works in one Book window and stores changes in the original planner directory', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'book-schedule-e2e-'));
  const book = path.join(root, 'book');
  const schedule = path.join(root, 'schedule');
  fs.mkdirSync(book); fs.mkdirSync(schedule);
  const file = path.join(schedule, 'events.json');
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((v) => String(v).padStart(2, '0')).join('-');
  fs.writeFileSync(file, JSON.stringify([{ id: 'seed', date, title: 'Existing schedule event', start: '09:00', end: '10:00', remind: null }]));
  const go = () => electron.launch({
    args: [path.join(__dirname, '../..')],
    env: { ...process.env, AION_DATA_DIR: book, WEEKCAL_USERDATA: schedule },
  });
  const guest = (app, code) => app.evaluate(async ({ webContents }, js) => {
    const wc = webContents.getAllWebContents().find((entry) => entry.getURL().endsWith('/lib/schedule/renderer/index.html'));
    return wc ? wc.executeJavaScript(js) : null;
  }, code);
  const visible = (app) => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.some((v) =>
      v.webContents?.getURL().includes('/lib/schedule/renderer/index.html') && v.getVisible()));
  let app = await go();
  try {
    let page = await app.firstWindow();
    await page.locator('#openSchedule').click();
    await expect.poll(() => guest(app, "document.querySelector('#calInner').textContent.includes('Existing schedule event')")).toBe(true);
    expect(await visible(app)).toBe(true);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    await guest(app, `(() => {
      const original = state.events.find((item) => item.id === 'seed');
      const added = { ...original, id: 'added', title: 'Added in Book', start: '11:00', end: '12:00' };
      state.events.push(added);
      openQuickCreate(added.id);
      document.querySelector('#qcSave').click();
    })()`);
    await expect.poll(() => JSON.parse(fs.readFileSync(file)).map((e) => e.title)).toContain('Added in Book');
    await guest(app, `(() => {
      const added = state.events.find((item) => item.id === 'added');
      openQuickCreate(added.id);
      document.querySelector('#qcTitle').value = 'Edited in Book';
      document.querySelector('#qcSave').click();
    })()`);
    await expect.poll(() => JSON.parse(fs.readFileSync(file)).map((e) => e.title)).toContain('Edited in Book');

    await page.locator('#nav [data-view="all"]').click();
    await expect(page.locator('#libScroll')).toBeVisible();
    await expect.poll(() => visible(app)).toBe(false);
    await app.close();
    app = await go();
    page = await app.firstWindow();
    await page.locator('#openSchedule').click();
    await expect.poll(() => guest(app, "document.querySelector('#calInner').textContent.includes('Edited in Book')")).toBe(true);
    expect(fs.existsSync(path.join(book, 'events.json'))).toBe(false);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
