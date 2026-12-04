const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./helpers');

test('public edition opens planner and translation without any cloud credentials', async () => {
  const { app, page, dataDir } = await launch({ books: [] });
  try {
    const dict = path.join(dataDir, 'dict');
    fs.mkdirSync(dict, { recursive: true });
    fs.writeFileSync(path.join(dict, 'b.json'), JSON.stringify({
      words: { book: ['bʊk', '测试词义', '', 'n', ''] }, forms: {}
    }));
    await page.locator('#openTranslation').click();
    await expect(page.locator('#translationSlot')).toBeVisible();
    await page.locator('#trInput').fill('book');
    await page.locator('#trRun').click();
    await expect(page.locator('#trSource')).toHaveText('离线词典');
    await expect(page.locator('#trResult')).toContainText('测试词义');
    await page.locator('#trInput').fill('An example sentence.');
    await page.locator('#trRun').click();
    await expect(page.locator('#trResult')).toContainText('还没有 API 密钥');
    await page.locator('#openSchedule').click();
    await expect(page.locator('#scheduleSlot')).toBeVisible();
    await expect(page.locator('#translationSlot')).toBeHidden();
    const status = await page.evaluate(() => window.aion.translationSettings());
    expect(status.hasKey).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'translation-settings.json'))).toBe(false);
  } finally {
    await app.close();
  }
});

