const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

test('default reader stays warm paper while application chrome uses lavender', () => {
  const css = read('src/styles.css');
  assert.match(css, /--paper: #f9f4e8/);
  assert.match(css, /--accent: #694b99/);
  assert.match(css, /--chrome: #f3edf9/);
  assert.match(read('src/reader.js'), /linen: .*swatch: '#f9f4e8'/);
  assert.match(read('src/settings.js'), /'linen', 'Linen', '#f9f4e8'/);
  assert.match(css, /\[data-theme='dusk'\][\s\S]*?--paper: #27221d/);
});

test('embedded schedule loads the light palette without replacing event colors', () => {
  const html = read('lib/schedule/renderer/index.html');
  assert.match(html, /href="styles.css"[\s\S]*href="paper-lavender.css"/);
  const palette = read('lib/schedule/renderer/paper-lavender.css');
  assert.match(palette, /--accent: #694b99/);
  assert.match(palette, /--grid-line:/);
  assert.doesNotMatch(palette, /\.ev\s*\{/);
  assert.match(read('lib/schedule/renderer/styles.css'), /background: var\(--ev-bg,/);
});
