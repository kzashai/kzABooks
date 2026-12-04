const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, nativeImage, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { createEmbeddedSchedule } = require('./lib/schedule/main');
const { SCHEME: scheduleBackgroundScheme } = require('./lib/schedule/backgrounds');
const { trustedFrame } = require('./lib/schedule/embed');
const { Store, DEFAULT_SETTINGS, READING_KEYS } = require('./lib/store');
const { readEpubMeta } = require('./lib/epubMeta');
const { lookupCharacter, isWikipediaUrl } = require('./lib/lookup');
const bookFiles = require('./lib/book-files');
const { planTidy, tidyOne } = require('./lib/titles');
const { dupKey } = require('./lib/dupes');
const { naturalAuthor } = require('./lib/authors');
const { execFile } = require('child_process');
const { BOOK_FILE, formatOf, detailsFromFilename, BOOK_EXTENSIONS } = require('./lib/formats');
const { buildFontCss, bundledFontFile } = require('./lib/fonts');
const { fontInfo, FORMATS } = require('./lib/fontInfo');

let win = null;
let store = null;
let schedule = null;
const bookShellUrl = pathToFileURL(path.join(__dirname, 'src', 'index.html')).href;
const chineseUI = require('./src/locale-zh');
const uiText = (english) => store?.data.settings.uiLanguage === 'en' ? english : (Object.hasOwn(chineseUI, english) ? chineseUI[english] : english);
let dirs = null;
const pendingOpen = [];

const TITLEBAR = {
  linen: { color: '#00000000', symbolColor: '#554763' },
  parchment: { color: '#00000000', symbolColor: '#5a4127' },
  dusk: { color: '#00000000', symbolColor: '#d9cbb0' },
};

app.setPath('userData', process.env.AION_DATA_DIR || path.join(app.getPath('appData'), 'kzABooks'));

// On Linux, read aloud's voices come from speech-dispatcher, which Chromium only uses when asked.
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-speech-dispatcher');

// ---------- single instance + "Open with" ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    queueBookArgs(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      flushPendingOpen();
    }
  });
}

function queueBookArgs(argv) {
  for (const a of argv.slice(1)) {
    if (BOOK_FILE.test(a) && fs.existsSync(a)) pendingOpen.push(a);
  }
}

async function flushPendingOpen() {
  if (!win || !pendingOpen.length) return;
  const paths = pendingOpen.splice(0);
  const result = await importFiles(paths);
  const id = result.ids[result.ids.length - 1];
  if (id) win.webContents.send('library:open-book', id);
}

// ---------- library helpers ----------
function bookView(b) {
  // The grid shows small thumbnails; fall back to the original if there isn't one yet.
  let coverUrl = null;
  if (b.cover) {
    const thumb = path.join(dirs.thumbs, thumbName(b.cover));
    coverUrl = pathToFileURL(fs.existsSync(thumb) ? thumb : path.join(dirs.covers, b.cover)).href;
  }
  return { ...b, coverUrl };
}

// ---------- cover thumbnails ----------
// Book covers are often several megabytes; decoding 100+ of them for a grid of
// small cards wastes hundreds of MB. Keep a ~360px JPEG copy for display.
const thumbName = (cover) => `${path.parse(cover).name}.jpg`;

// Where a book's file lives in the library (older books are all EPUBs).
function bookPath(book) {
  return path.join(dirs.books, `${book.id}.${book.format || 'epub'}`);
}

// Returns the cover's shape (width / height), so it can be shown whole.
function makeThumb(cover) {
  try {
    const img = nativeImage.createFromPath(path.join(dirs.covers, cover));
    if (img.isEmpty()) return false;
    const { width, height } = img.getSize();
    const small = width > 360 ? img.resize({ width: 360, quality: 'good' }) : img;
    fs.writeFileSync(path.join(dirs.thumbs, thumbName(cover)), small.toJPEG(84));
    return height ? Math.round((width / height) * 1000) / 1000 : false;
  } catch {
    return false;
  }
}

// A cover's shape, from its thumbnail (or the cover itself).
function coverAspect(cover) {
  for (const file of [path.join(dirs.thumbs, thumbName(cover)), path.join(dirs.covers, cover)]) {
    try {
      const { width, height } = nativeImage.createFromPath(file).getSize();
      if (width && height) return Math.round((width / height) * 1000) / 1000;
    } catch {
      /* try the next */
    }
  }
  return null;
}

async function backfillThumbs() {
  let made = 0;
  for (const b of store.data.books) {
    if (!b.cover) continue;
    if (!fs.existsSync(path.join(dirs.thumbs, thumbName(b.cover)))) {
      const aspect = makeThumb(b.cover);
      if (aspect) b.coverAspect = aspect;
      made++;
    } else if (!b.coverAspect) {
      b.coverAspect = coverAspect(b.cover) || undefined;
      made++;
    } else continue;
    await new Promise((r) => setImmediate(r)); // keep the app responsive
  }
  if (made) {
    store.save();
    notify();
  }
}

function snapshot() {
  return {
    books: store.data.books.map(bookView),
    shelves: store.data.shelves,
    settings: store.data.settings,
    orders: store.data.orders,
    fonts: fontFamilies(),
  };
}

// ---------- custom fonts ----------
function fontFamilies() {
  const fams = new Map();
  for (const f of store.data.fonts) {
    if (!fams.has(f.family)) fams.set(f.family, { family: f.family, faces: 0 });
    fams.get(f.family).faces++;
  }
  return [...fams.values()];
}

function customFontCss() {
  const out = {};
  for (const f of store.data.fonts) {
    const file = path.join(dirs.fonts, f.file);
    if (!fs.existsSync(file)) continue;
    const [fmt] = FORMATS[path.extname(f.file).toLowerCase()] || ['truetype'];
    out[f.family] =
      (out[f.family] || '') +
      `@font-face{font-family:'${f.family.replace(/'/g, "\\'")}';font-style:${f.style};font-weight:${f.weight};` +
      `font-display:swap;src:url(aion-font://user/${encodeURIComponent(f.file)}) format('${fmt}');}\n`;
  }
  return out;
}

const BUNDLED_FAMILIES = ['EB Garamond', 'Literata', 'Lora', 'IM Fell English'];

function addFonts(files) {
  const added = new Set();
  const failed = [];
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (!FORMATS[ext]) {
      failed.push({ name: path.basename(file), reason: 'Not a font file' });
      continue;
    }
    try {
      const buf = fs.readFileSync(file);
      if (buf.length > 15 * 1024 * 1024) throw new Error('Larger than 15 MB');
      let { family, weight, style } = fontInfo(buf, file);
      family = family.replace(/['"\\<>;{}]/g, '').trim().slice(0, 60) || 'My font';
      if (BUNDLED_FAMILIES.includes(family)) family = `${family} (yours)`;
      const id = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
      if (store.data.fonts.some((f) => f.id === id)) {
        added.add(family);
        continue;
      }
      // A second file with the same weight & style replaces the first.
      store.data.fonts = store.data.fonts.filter((f) => !(f.family === family && f.weight === weight && f.style === style));
      const name = `${id}${ext}`;
      fs.writeFileSync(path.join(dirs.fonts, name), buf);
      store.data.fonts.push({ id, family, weight, style, file: name });
      added.add(family);
    } catch (err) {
      failed.push({ name: path.basename(file), reason: err.message });
    }
  }
  store.save();
  return { added: [...added], failed };
}

// ---------- reading stats ----------
function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function findBook(id) {
  return store.data.books.find((b) => b.id === id);
}

function collectBooks(p, out = []) {
  let stat;
  try {
    stat = fs.statSync(p);
  } catch {
    return out;
  }
  if (stat.isDirectory()) {
    let entries = [];
    try {
      entries = fs.readdirSync(p);
    } catch {
      return out;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      collectBooks(path.join(p, name), out);
    }
  } else if (BOOK_FILE.test(p)) {
    out.push(p);
  }
  return out;
}

async function importFiles(inputPaths, { quiet = false } = {}) {
  const files = [...new Set(inputPaths.flatMap((p) => collectBooks(p)))];
  const added = [];
  const ids = [];
  const failed = [];
  let i = 0;
  const known = new Set(store.data.books.map((b) => b.sourcePath));
  // Books already here, to notice a new one that's a copy of one of them.
  const had = new Map(store.data.books.map((b) => [dupKey(b), b.id]).filter(([k]) => k));
  const dupes = [];

  for (const file of files) {
    i += 1;
    // Watched-folder scans skip files we've already imported from that exact path.
    if (quiet && known.has(file)) continue;
    if (!quiet) win?.webContents.send('import:progress', { done: i - 1, total: files.length, name: path.basename(file) });
    try {
      const buf = fs.readFileSync(file);
      const id = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
      ids.push(id);
      if (findBook(id)) continue; // already in the library

      // EPUB details are read here; other formats get a title from the file name
      // for now, and the reader fills in the rest (see Reader.fillMissingMeta).
      const format = formatOf(file);
      const meta = format === 'epub' ? await readEpubMeta(buf) : detailsFromFilename(file);
      fs.writeFileSync(bookPath({ id, format }), buf);

      let cover = null;
      let coverShape;
      if (meta.cover) {
        cover = `${id}${meta.cover.ext}`;
        fs.writeFileSync(path.join(dirs.covers, cover), meta.cover.data);
        coverShape = makeThumb(cover) || undefined;
      }

      const book = {
        id,
        title: meta.title,
        author: naturalAuthor(meta.author),
        description: meta.description,
        publisher: meta.publisher,
        language: meta.language,
        published: meta.published,
        subjects: meta.subjects,
        series: meta.series,
        seriesIndex: meta.seriesIndex,
        seriesChecked: true,
        format,
        needsMeta: format !== 'epub',
        cover,
        coverAspect: coverShape,
        sourcePath: file,
        size: buf.length,
        addedAt: Date.now(),
        lastOpenedAt: 0,
        progress: 0,
        location: null,
        finished: false,
        favorite: false,
        shelves: [],
        bookmarks: [],
        highlights: [],
      };
      // Take the clutter off the title (ISBNs, series numbers…); the original is kept.
      const tidy = tidyOne(book, store.data.books);
      if (tidy) applyTidy(book, tidy);
      store.data.books.push(book);
      added.push(id);
      if (!quiet && had.has(dupKey(book))) dupes.push({ id, of: had.get(dupKey(book)) });
    } catch (err) {
      failed.push({ name: path.basename(file), reason: err.message });
    }
  }

  if (added.length) {
    store.save();
  }
  if (!quiet) win?.webContents.send('import:progress', { done: files.length, total: files.length, finished: true });
  return { added: added.length, found: files.length, ids, failed, dupes, library: snapshot() };
}

function notify() {
  win?.webContents.send('library:changed', snapshot());
}

// ---------- series (backfilled for books added before series support) ----------
async function backfillSeries() {
  let changed = false;
  for (const b of store.data.books) {
    if (b.seriesChecked || (b.format && b.format !== 'epub')) continue;
    try {
      const meta = await readEpubMeta(fs.readFileSync(bookPath(b)));
      b.series = meta.series || '';
      b.seriesIndex = meta.seriesIndex;
    } catch {
      /* unreadable: leave as is */
    }
    b.seriesChecked = true;
    changed = true;
  }
  if (changed) {
    store.save();
    notify();
  }
}

// ---------- watched folder ----------
let watcher = null;
const watchQueue = new Map();

function startWatching(folder) {
  stopWatching();
  if (!folder || !fs.existsSync(folder)) return;
  // Pick up anything already there that isn't in the library yet.
  importQuietly([folder]);
  try {
    watcher = fs.watch(folder, { recursive: true }, (_evt, name) => {
      if (!name || !BOOK_FILE.test(name)) return;
      const full = path.join(folder, name);
      clearTimeout(watchQueue.get(full));
      // Wait for the copy to finish before importing.
      watchQueue.set(full, setTimeout(() => waitStable(full).then(() => importQuietly([full])), 1500));
    });
  } catch {
    watcher = null;
  }
}

function stopWatching() {
  watcher?.close();
  watcher = null;
}

async function waitStable(file, tries = 10) {
  let last = -1;
  for (let i = 0; i < tries; i++) {
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      return;
    }
    if (size === last && size > 0) return;
    last = size;
    await new Promise((r) => setTimeout(r, 700));
  }
}

async function importQuietly(paths) {
  const res = await importFiles(paths, { quiet: true });
  if (res.added) {
    notify();
    win?.webContents.send('import:auto', { added: res.added });
  }
}

// ---------- backup & restore ----------
const DATA_DIRS = ['books', 'covers', 'locations', 'fonts'];

async function createBackup(file) {
  store.flush();
  const JSZip = require('jszip');
  const zip = new JSZip();
  zip.file('library.json', fs.readFileSync(store.file));
  zip.file('aion-backup.json', JSON.stringify({ app: 'AionBooks', version: app.getVersion(), createdAt: Date.now() }));
  for (const d of DATA_DIRS) {
    const dir = path.join(dirs.root, d);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isFile()) zip.file(`${d}/${name}`, fs.createReadStream(p), { compression: d === 'books' ? 'STORE' : 'DEFLATE' });
    }
  }
  await new Promise((resolve, reject) => {
    zip
      .generateNodeStream({ type: 'nodebuffer', streamFiles: true })
      .pipe(fs.createWriteStream(file))
      .on('finish', resolve)
      .on('error', reject);
  });
  return { books: store.data.books.length };
}

async function restoreBackup(file) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  if (!zip.file('library.json') || !zip.file('aion-backup.json')) throw new Error('This isn’t an AionBooks backup');
  JSON.parse(await zip.file('library.json').async('string')); // validate before touching anything
  stopWatching();
  store.flush();
  // From here on, nothing in memory may be written back over the restored files.
  fs.unwatchFile(store.file);
  store.save = store.flush = () => {};
  // Keep the current library aside rather than deleting it.
  const aside = path.join(dirs.root, `_before-restore-${dayKey()}-${Date.now() % 100000}`);
  fs.mkdirSync(aside, { recursive: true });
  for (const d of [...DATA_DIRS, 'library.json']) {
    const p = path.join(dirs.root, d);
    if (fs.existsSync(p)) fs.renameSync(p, path.join(aside, d));
  }
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const rel = path.normalize(entry.name);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const top = rel.split(path.sep)[0];
    if (!(top === 'library.json' || DATA_DIRS.includes(top))) continue;
    const out = path.join(dirs.root, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await entry.async('nodebuffer'));
  }
  return { aside };
}

// ---------- library location (e.g. a OneDrive folder for syncing) ----------
const configFile = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  } catch {
    return {};
  }
}
function writeConfig(cfg) {
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 1));
}

// When the library lives in a synced folder, another PC may update it.
// Reload when library.json changes on disk and we weren't the writer.
function watchLibraryFile() {
  fs.watchFile(store.file, { interval: 4000 }, (cur) => {
    if (!cur.mtimeMs || cur.mtimeMs <= (store.lastWrite || 0) + 1500) return;
    try {
      store = new Store(dirs.root);
      store.lastWrite = cur.mtimeMs;
      notify();
    } catch {
      /* half-synced file: try again next time */
    }
  });
}

// ---------- translation ----------
const TRANSLATION_DEFAULT_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const TRANSLATION_DEFAULT_MODEL = 'deepseek-chat';
const TRANSLATION_SAMPLE = 'The morning light fell across the open book.';
const TRANSLATION_PROMPT = '你是阅读器里的翻译助手。原文是英文时译成自然流畅的中文，其他语言译成英文。只输出译文，不要解释、不要加引号。';

function translationStorePath() {
  return path.join(app.getPath('userData'), 'translation-settings.json');
}

function translateConfig() {
  const read = file => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
  };
  const saved = read(translationStorePath());
  if (saved) {
    let apiKey = '';
    try {
      if (saved.keyEncrypted) apiKey = require('electron').safeStorage.decryptString(Buffer.from(saved.keyEncrypted, 'base64'));
      else if (saved.useLegacyKey) {
        const old = read(path.join(app.getPath('userData'), 'translate.json'));
        if (canonicalTranslationEndpoint(old?.endpoint || TRANSLATION_DEFAULT_ENDPOINT) === saved.endpoint) {
          apiKey = String(old?.apiKey || '').trim();
        }
      }
    } catch (_) {}
    return { endpoint: saved.endpoint, model: saved.model, instructions: saved.instructions || '', apiKey };
  }
  const old = read(path.join(app.getPath('userData'), 'translate.json')) || {};
  return {
    endpoint: String(old.endpoint || TRANSLATION_DEFAULT_ENDPOINT).trim(),
    model: String(old.model || TRANSLATION_DEFAULT_MODEL).trim(),
    apiKey: String(old.apiKey || '').trim(),
    instructions: '',
  };
}

function canonicalTranslationEndpoint(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch (_) { throw new Error('请输入有效的 API 地址。'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('请使用 HTTPS 地址（本机可用 HTTP），不要在地址里放密钥、参数或片段。');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) url.pathname += '/chat/completions';
  return url.href;
}

function publicTranslationConfig() {
  const { endpoint, model, instructions, apiKey } = translateConfig();
  // A legacy nonstandard URL might have embedded credentials; do not expose it.
  let publicEndpoint = '';
  try { publicEndpoint = canonicalTranslationEndpoint(endpoint); } catch (_) {}
  return { endpoint: publicEndpoint, model, instructions, hasKey: Boolean(apiKey) };
}

function candidateTranslationConfig(payload) {
  const current = translateConfig();
  const endpoint = canonicalTranslationEndpoint(payload?.endpoint);
  let currentEndpoint = '';
  try { currentEndpoint = canonicalTranslationEndpoint(current.endpoint); } catch (_) {}
  const model = String(payload?.model || '').trim();
  const typedKey = String(payload?.apiKey || '').trim();
  const instructions = String(payload?.instructions || '').trim();
  if (!model || model.length > 180) throw new Error('请填写有效的模型名称。');
  if (typedKey.length > 1024 || /[^\x21-\x7E]/.test(typedKey)) throw new Error('密钥格式不正确，请检查是否包含空格。');
  if (instructions.length > 1000) throw new Error('AI 翻译要求最多 1000 字。');
  if (!typedKey && endpoint !== currentEndpoint && current.apiKey) throw new Error('更换 API 地址时请填入该地址的密钥。原密钥不会发给新地址。');
  const apiKey = typedKey || (endpoint === currentEndpoint ? current.apiKey : '');
  if (!apiKey) throw new Error('请填写 API 密钥。');
  return { endpoint, model, apiKey, instructions, typedKey };
}

function saveTranslationSettings(payload) {
  let temp;
  try {
    const { endpoint, model, apiKey, instructions, typedKey } = candidateTranslationConfig(payload);
    const safe = require('electron').safeStorage;
    const file = translationStorePath();
    let keyEncrypted, useLegacyKey;
    if (!typedKey && !fs.existsSync(file)) useLegacyKey = true;
    else if (!typedKey && JSON.parse(fs.readFileSync(file, 'utf8')).useLegacyKey) useLegacyKey = true;
    else {
      if (!safe.isEncryptionAvailable()) return { error: '系统暂时不能加密密钥，配置没有保存。' };
      keyEncrypted = safe.encryptString(apiKey).toString('base64');
    }
    temp = file + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ endpoint, model, instructions, keyEncrypted, useLegacyKey }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
    return { settings: publicTranslationConfig() };
  } catch (e) {
    return { error: e.code ? '无法保存配置。原设置未改动。' : (e instanceof SyntaxError ? '无法读取已有设置。原设置未改动。' : e.message) };
  } finally {
    if (temp) try { fs.unlinkSync(temp); } catch (_) {}
  }
}

async function modelChat(messages, cfg = translateConfig()) {
  if (!cfg.apiKey) return { error: '还没有 API 密钥，请在侧栏「翻译」的 API 设置中填写。' };
  const { net } = require('electron');
  const body = JSON.stringify({ model: cfg.model, stream: false, temperature: 0.2, messages });
  const opts = () => ({
    method: 'POST', signal: AbortSignal.timeout(22000), redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }, body,
  });

  let res;
  try { res = await fetch(cfg.endpoint, opts()); }
  catch (_) {
    try { res = await net.fetch(cfg.endpoint, opts()); }
    catch (_) { return { error: '连接失败。请检查 API 地址、网络或代理。' }; }
  }
  if (!res.ok) {
    const hint = { 400: '请检查模型名称和接口参数。', 401: '请检查 API 密钥。', 402: '请检查账户余额。', 403: '密钥没有访问权限。', 404: '请检查 API 地址和模型名称。', 429: '请求太多或额度不足，请稍后试。' }[res.status] || '请稍后再试。';
    return { error: `请求失败（${res.status}）。${hint}` };
  }
  const json = await res.json().catch(() => null);
  if (!json) return { error: '接口未返回有效的 JSON。请使用兼容 Chat Completions 的地址。' };
  const out = json?.choices?.[0]?.message?.content;
  return typeof out === 'string' && out.trim() ? { text: out.trim().slice(0, 12000) } : { error: '模型没有返回可显示的内容。' };
}

async function translateText(text, cfg = translateConfig()) {
  const source = String(text || '').trim().slice(0, 2000);
  if (!source) return { error: '没有可翻译的内容' };
  const instructions = cfg.instructions ? `\n补充翻译偏好：${cfg.instructions}` : '';
  return modelChat([
    { role: 'system', content: TRANSLATION_PROMPT + instructions },
    { role: 'user', content: source },
  ], cfg);
}

async function testTranslationSettings(payload) {
  let cfg;
  try { cfg = candidateTranslationConfig(payload); } catch (e) { return { error: e.message }; }
  return translateText(TRANSLATION_SAMPLE, cfg);
}



async function translateAsk(payload) {
  const original = String(payload?.original || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
  const translated = String(payload?.translation || '').trim().slice(0, 2000);
  const question = String(payload?.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!question) return { error: '问题为空' };
  return modelChat([
    {
      role: 'system',
      content:
        '你在帮用户读懂一段英文。结合原文和译文，用简洁的中文回答。问到词，给出音标、词性和它在这句话里的具体含义；问到语法或背景，直接讲清楚。不要寒暄，不要重复原文。',
    },
    { role: 'user', content: `英文原文：${original}${translated ? `\n中文翻译：${translated}` : ''}` },
    { role: 'user', content: question },
  ]);
}

// ---------- Chinese dictionary (ECDICT shards in ./dict) ----------
const dictShards = new Map();

function dictLetter(word) {
  const c = String(word).charAt(0).toLowerCase();
  return c >= 'a' && c <= 'z' ? c : '_';
}

function dictShard(letter) {
  if (dictShards.has(letter)) return dictShards.get(letter);
  let data = { words: {}, forms: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'dict', `${letter}.json`), 'utf8'));
    data = { words: raw.words || {}, forms: raw.forms || {} };
  } catch (_) {
    /* shard missing: behave like a miss */
  }
  dictShards.set(letter, data);
  return data;
}

function dictRow(word) {
  const row = dictShard(dictLetter(word)).words[String(word).toLowerCase()];
  return Array.isArray(row) ? row : null;
}

function baseOfExchange(exchange) {
  for (const piece of String(exchange || '').split('/')) {
    if (piece.startsWith('0:')) return piece.slice(2).trim().toLowerCase();
  }
  return '';
}

function lookupDictWord(word) {
  const key = String(word).toLowerCase();
  let row = dictRow(key);
  let base = '';
  if (!row) {
    const mapped = dictShard(dictLetter(key)).forms[key];
    if (typeof mapped === 'string' && mapped) {
      const baseRow = dictRow(mapped);
      if (baseRow) {
        row = baseRow;
        base = mapped;
      }
    }
  }
  if (!Array.isArray(row)) return null;
  if (!base) base = baseOfExchange(row[4]);
  if (base === key) base = '';

  let phonetic = row[0] || '';
  if (base) {
    const baseRow = dictRow(base);
    if (baseRow && !phonetic) phonetic = baseRow[0] || '';
  }
  return {
    word: key,
    phonetic,
    translation: row[1] || '',
    definition: row[2] || '',
    pos: row[3] || '',
  };
}

async function wordCard(word) {
  const w = String(word || '')
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .slice(0, 40);
  if (!w) return { found: false };

  const local = lookupDictWord(w);
  if (local) return { found: true, source: 'local', entry: local };

  const online = await define(w);
  const entry = online?.entries?.[0];
  if (!entry) return { found: false, localReady: true };
  const lines = [];
  for (const m of entry.meanings || []) {
    for (const d of m.defs || []) if (lines.length < 4) lines.push(d.text);
  }
  return {
    found: true,
    source: 'online',
    entry: {
      word: entry.word || w,
      phonetic: entry.phonetic || '',
      translation: '',
      definition: lines.join('\n'),
      pos: (entry.meanings || []).map((m) => m.part).join(' '),
    },
  };
}

// ---------- dictionary ----------
async function define(word) {
  const { net } = require('electron');
  const w = String(word || '').trim().toLowerCase().slice(0, 60);
  if (!w) return { error: 'Nothing to look up' };
  // Node's fetch first; Electron's network stack (which follows system proxy settings) as a fallback.
  const get = async (url, ms) => {
    const opts = () => {
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), ms);
      return { signal: ctrl.signal, headers: { 'User-Agent': 'AionBooks/1.0 (desktop e-book reader)' } };
    };
    try {
      return await fetch(url, opts());
    } catch {
      return net.fetch(url, opts());
    }
  };
  const strip = (html) =>
    String(html || '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();

  // Wiktionary first (Wikimedia's REST API), then the Free Dictionary API.
  try {
    const res = await get(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`, 7000);
    if (res.status === 404) return { word: w, entries: [] };
    if (res.ok) {
      const data = await res.json();
      const meanings = (data.en || [])
        .slice(0, 3)
        .map((m) => ({
          part: m.partOfSpeech,
          defs: (m.definitions || [])
            .filter((d) => strip(d.definition))
            .slice(0, 2)
            .map((d) => ({ text: strip(d.definition), example: strip(d.parsedExamples?.[0]?.example || d.examples?.[0] || '') })),
        }))
        .filter((m) => m.defs.length);
      return { word: w, entries: meanings.length ? [{ word: w, phonetic: '', meanings }] : [] };
    }
  } catch {
    /* fall through to the second source */
  }
  try {
    const res = await get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`, 5000);
    if (res.status === 404) return { word: w, entries: [] };
    if (!res.ok) return { error: 'The dictionary isn’t answering right now' };
    const data = await res.json();
    const entries = data.slice(0, 1).map((e) => ({
      word: e.word,
      phonetic: e.phonetic || (e.phonetics || []).find((p) => p.text)?.text || '',
      meanings: (e.meanings || []).slice(0, 3).map((m) => ({
        part: m.partOfSpeech,
        defs: (m.definitions || []).slice(0, 2).map((d) => ({ text: d.definition, example: d.example || '' })),
      })),
    }));
    return { word: w, entries };
  } catch {
    return { error: 'Couldn’t reach the dictionary' };
  }
}

let updateStatus = { state: 'unsupported' };

// ---------- IPC ----------
function registerIpc() {
  ipcMain.on('schedule:bounds', (event, rect) => {
    if (win && !win.isDestroyed() && trustedFrame(event, win.webContents, bookShellUrl)) {
      schedule?.setBounds(win, rect);
    }
  });
  ipcMain.handle('update:get', () => updateStatus);
  ipcMain.handle('update:check', () => updateStatus);
  ipcMain.handle('update:install', () => ({ error: '此版本未启用自动更新。' }));

  ipcMain.handle('library:get', () => snapshot());

  ipcMain.handle('library:import-dialog', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: uiText('Add books to your library'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Books', extensions: BOOK_EXTENSIONS },
        { name: 'EPUB', extensions: ['epub'] },
        { name: 'Kindle (MOBI, AZW3)', extensions: ['mobi', 'azw', 'azw3', 'prc'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: 'Comics (CBZ)', extensions: ['cbz'] },
        { name: 'FictionBook (FB2)', extensions: ['fb2', 'fbz'] },
      ],
    });
    if (res.canceled) return null;
    return importFiles(res.filePaths);
  });

  ipcMain.handle('library:import-folder-dialog', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: uiText('Add a folder of books'),
      properties: ['openDirectory'],
    });
    if (res.canceled) return null;
    return importFiles(res.filePaths);
  });

  ipcMain.handle('library:import-paths', (_e, paths) => importFiles(Array.isArray(paths) ? paths : []));

  const EDITABLE = new Set([
    'title', 'author', 'progress', 'location', 'finished', 'favorite',
    'shelves', 'bookmarks', 'highlights', 'lastOpenedAt', 'chapter', 'rating', 'series', 'seriesIndex', 'setAside', 'msLeft', 'readerPrefs',
  ]);
  ipcMain.handle('book:update', (_e, id, patch) => {
    const book = findBook(id);
    if (!book) return null;
    // A series you set yourself is yours (shown even with one book in it).
    if (patch && ('series' in patch || 'seriesIndex' in patch)) {
      patch = { ...patch };
      if ('series' in patch) patch.series = String(patch.series || '').trim();
      if ('seriesIndex' in patch) patch.seriesIndex = patch.seriesIndex === '' || patch.seriesIndex == null ? null : Number(patch.seriesIndex) || null;
      book.seriesSource = 'you';
    }
    // An author written as people write it ("Brandon Sanderson").
    if (typeof patch?.author === 'string') patch = { ...patch, author: naturalAuthor(patch.author.trim()) };
    // A title you change yourself is never tidied again.
    if (typeof patch?.title === 'string' && patch.title !== book.title) book.titleEdited = true;
    if (patch && 'finished' in patch) {
      if (patch.finished && !book.finished) book.finishedAt = Date.now();
      if (!patch.finished) book.finishedAt = null;
    }
    // The first time a book is opened is when you began it (for the reading timeline).
    if (patch?.lastOpenedAt && !book.startedAt) book.startedAt = patch.lastOpenedAt;
    // A book set aside from Continue reading comes back when you open it again.
    if (patch?.lastOpenedAt) delete book.setAside;
    for (const [k, v] of Object.entries(patch || {})) if (EDITABLE.has(k)) book[k] = v;
    store.save();
    return bookView(book);
  });

  // ---- custom order ----
  ipcMain.handle('library:set-order', (_e, key, ids) => {
    if (typeof key !== 'string' || !Array.isArray(ids)) return store.data.orders;
    const known = new Set(store.data.books.map((b) => b.id));
    store.data.orders[key] = ids.filter((id) => known.has(id));
    store.save();
    return store.data.orders;
  });

  // ---- reading stats ----
  ipcMain.handle('stats:log', (_e, id, ms, pages, locs) => {
    ms = Math.max(0, Math.min(Number(ms) || 0, 10 * 60 * 1000));
    pages = Math.max(0, Math.min(Number(pages) || 0, 500));
    locs = Math.max(0, Math.min(Number(locs) || 0, 200));
    if (!ms && !pages) return;
    const key = dayKey();
    const day = (store.data.stats.days[key] ||= { ms: 0, pages: 0 });
    day.ms += ms;
    day.pages += pages;
    // Reading speed, in time per epub.js "location" (~1,200 characters of text).
    if (locs > 0 && ms > 0) {
      const sp = (store.data.stats.speed ||= { ms: 0, locs: 0 });
      sp.ms += ms;
      sp.locs += locs;
    }
    const book = findBook(id);
    if (book) {
      book.readingMs = (book.readingMs || 0) + ms;
      book.pagesRead = (book.pagesRead || 0) + pages;
    }
    store.save();
  });
  ipcMain.handle('stats:get', () => ({ days: store.data.stats.days, speed: store.data.stats.speed || null, today: dayKey() }));

  // ---- covers ----
  ipcMain.handle('book:set-cover', async (_e, id) => {
    const book = findBook(id);
    if (!book) return null;
    const res = await dialog.showOpenDialog(win, {
      title: store.data.settings.uiLanguage === 'en' ? `Choose a cover for “${book.title}”` : `为《${book.title}》选择封面`,
      properties: ['openFile'],
      filters: [{ name: uiText('Images'), extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    });
    if (res.canceled) return null;
    const src = res.filePaths[0];
    const name = `${id}-${Date.now().toString(36)}${path.extname(src).toLowerCase()}`;
    fs.copyFileSync(src, path.join(dirs.covers, name));
    if (book.cover && book.cover !== name) fs.rmSync(path.join(dirs.covers, book.cover), { force: true });
    if (book.cover) fs.rmSync(path.join(dirs.thumbs, thumbName(book.cover)), { force: true });
    book.cover = name;
    book.coverAspect = makeThumb(name) || undefined;
    store.save();
    return snapshot();
  });

  // ---- watched folder ----
  ipcMain.handle('watch:choose', async () => {
    const res = await dialog.showOpenDialog(win, { title: uiText('Choose a folder to watch for new books'), properties: ['openDirectory'] });
    if (res.canceled) return null;
    store.data.settings.watchFolder = res.filePaths[0];
    store.save();
    startWatching(res.filePaths[0]);
    return store.data.settings;
  });
  ipcMain.handle('watch:clear', () => {
    store.data.settings.watchFolder = '';
    store.save();
    stopWatching();
    return store.data.settings;
  });

  // ---- backup & restore ----
  ipcMain.handle('backup:create', async () => {
    const res = await dialog.showSaveDialog(win, {
      title: uiText('Back up your library'),
      defaultPath: path.join(app.getPath('documents'), `AionBooks backup ${dayKey()}.aionbackup`),
      filters: [{ name: uiText('AionBooks backup'), extensions: ['aionbackup'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const info = await createBackup(res.filePath);
    shell.showItemInFolder(res.filePath);
    return info;
  });
  ipcMain.handle('backup:restore', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: uiText('Restore a backup'),
      properties: ['openFile'],
      filters: [{ name: uiText('AionBooks backup'), extensions: ['aionbackup', 'zip'] }],
    });
    if (res.canceled) return null;
    try {
      await bookFiles.closeAll();
      await restoreBackup(res.filePaths[0]);
    } catch (err) {
      return { error: err.message };
    }
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 600);
    return { ok: true };
  });

  // ---- library location ----
  ipcMain.handle('location:pick', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: uiText('Choose where your library lives'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled) return null;
    const folder = res.filePaths[0];
    if (path.resolve(folder) === path.resolve(dirs.root)) return { same: true };
    return { folder, hasLibrary: fs.existsSync(path.join(folder, 'library.json')) };
  });
  ipcMain.handle('location:set', async (_e, folder, mode) => {
    if (!folder || !fs.existsSync(folder)) return { error: 'That folder no longer exists' };
    store.flush();
    await bookFiles.closeAll();
    if (mode === 'move') {
      for (const d of [...DATA_DIRS, 'library.json']) {
        const p = path.join(dirs.root, d);
        if (fs.existsSync(p)) fs.cpSync(p, path.join(folder, d), { recursive: true, force: true });
      }
    }
    const cfg = readConfig();
    if (path.resolve(folder) === path.resolve(app.getPath('userData'))) delete cfg.dataDir;
    else cfg.dataDir = folder;
    writeConfig(cfg);
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 500);
    return { ok: true };
  });
  ipcMain.handle('location:reset', () => {
    const cfg = readConfig();
    delete cfg.dataDir;
    writeConfig(cfg);
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 500);
    return { ok: true };
  });

  // ---- dictionary ----
  ipcMain.handle('lookup:define', (_e, word) => define(word));
  ipcMain.handle('translate:text', (_e, text) => translateText(text));
  const translationFromBook = (event, fn, payload) => {
    if (!win || win.isDestroyed() || !trustedFrame(event, win.webContents, bookShellUrl)) return { error: "翻译设置只能从阅读器主窗口打开。" };
    return fn(payload);
  };
  ipcMain.handle('translate:settings', event => translationFromBook(event, publicTranslationConfig));
  ipcMain.handle('translate:test', (event, payload) => translationFromBook(event, testTranslationSettings, payload));
  ipcMain.handle('translate:save', (event, payload) => translationFromBook(event, saveTranslationSettings, payload));
  ipcMain.handle('translate:ask', (_e, payload) => translateAsk(payload));
  ipcMain.handle('lookup:word', (_e, word) => wordCard(word));
  ipcMain.handle('lookup:character', (_e, name, context) => lookupCharacter(name, context));
  ipcMain.handle('lookup:open-wikipedia', (_e, url) => {
    if (isWikipediaUrl(url)) shell.openExternal(url);
  });
  ipcMain.handle('lookup:web', (_e, word) => {
    const w = String(word || '').trim().slice(0, 80);
    if (w) shell.openExternal(`https://en.wiktionary.org/wiki/${encodeURIComponent(w)}`);
  });

  // ---- custom fonts ----
  ipcMain.handle('fonts:add-dialog', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: uiText('Add a font'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: uiText('Fonts'), extensions: ['ttf', 'otf', 'woff', 'woff2'] }],
    });
    if (res.canceled) return null;
    return { ...addFonts(res.filePaths), library: snapshot() };
  });
  ipcMain.handle('fonts:remove', (_e, family) => {
    for (const f of store.data.fonts.filter((x) => x.family === family)) {
      fs.rmSync(path.join(dirs.fonts, f.file), { force: true });
    }
    store.data.fonts = store.data.fonts.filter((f) => f.family !== family);
    if (store.data.settings.fontFamily === family) store.data.settings.fontFamily = DEFAULT_SETTINGS.fontFamily;
    store.save();
    return snapshot();
  });
  ipcMain.handle('fonts:custom-css', () => customFontCss());

  ipcMain.handle('book:remove', async (_e, id) => {
    const book = findBook(id);
    if (!book) return snapshot();
    await bookFiles.closeFile(bookPath(book)); // Windows won't delete a file that's open
    store.data.books = store.data.books.filter((b) => b.id !== id);
    for (const k of Object.keys(store.data.orders)) store.data.orders[k] = store.data.orders[k].filter((x) => x !== id);
    for (const f of [
      bookPath(book),
      book.cover && path.join(dirs.covers, book.cover),
      book.cover && path.join(dirs.thumbs, thumbName(book.cover)),
      path.join(dirs.locations, `${id}.json`),
    ]) {
      if (f) fs.rmSync(f, { force: true });
    }
    store.save();
    return snapshot();
  });

  // Parts of a book's file, as the reader asks for them (see lib/book-files.js).
  ipcMain.handle('book:size', (_e, id) => {
    const book = findBook(id);
    return book ? bookFiles.sizeOf(bookPath(book)) : 0;
  });
  ipcMain.handle('book:read', (_e, id, start, end) => {
    const book = findBook(id);
    return book ? bookFiles.readRange(bookPath(book), start, end) : null;
  });

  ipcMain.handle('book:data', (_e, id) => {
    const book = findBook(id);
    return book ? fs.readFileSync(bookPath(book)) : null;
  });

  // Details the reader worked out for a book that isn't an EPUB (see Reader.fillMissingMeta).
  // ---- tidying titles ----
  // ---- series ----
  // Rename a series, or take its books out of it: every book in it at once.
  ipcMain.handle('series:rename', (_e, ids, name) => {
    name = String(name || '').trim();
    for (const id of Array.isArray(ids) ? ids : []) {
      const b = findBook(id);
      if (!b) continue;
      b.series = name;
      if (!name) b.seriesIndex = null;
      b.seriesSource = 'you';
    }
    store.save();
    return snapshot();
  });
  // A new order for a series' books: numbered 1, 2, 3… in that order.
  ipcMain.handle('series:order', (_e, ids) => {
    (Array.isArray(ids) ? ids : []).forEach((id, i) => {
      const b = findBook(id);
      if (!b) return;
      b.seriesIndex = i + 1;
      b.seriesSource = 'you';
    });
    store.save();
    return snapshot();
  });

  ipcMain.handle('titles:plan', () => planTidy(store.data.books));
  ipcMain.handle('titles:apply', (_e, ids) => {
    const want = new Set(Array.isArray(ids) ? ids : []);
    for (const p of planTidy(store.data.books)) {
      const book = findBook(p.id);
      if (book && want.has(p.id)) applyTidy(book, p);
    }
    store.save();
    return snapshot();
  });
  ipcMain.handle('book:restore-title', (_e, id) => {
    const book = findBook(id);
    if (!book?.originalTitle) return snapshot();
    book.title = book.originalTitle;
    delete book.originalTitle;
    book.titleEdited = true; // keep it as it was from now on
    store.save();
    return snapshot();
  });

  ipcMain.handle('book:set-meta', (_e, id, meta, cover) => {
    const book = findBook(id);
    if (!book) return null;
    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    if (text(meta?.title)) book.title = text(meta.title);
    if (text(meta?.author)) book.author = naturalAuthor(text(meta.author));
    for (const k of ['description', 'publisher', 'language', 'published']) if (text(meta?.[k])) book[k] = text(meta[k]);
    if (Array.isArray(meta?.subjects)) book.subjects = meta.subjects.filter((s) => typeof s === 'string').slice(0, 12);
    if (text(meta?.series)) {
      book.series = text(meta.series);
      book.seriesIndex = Number(meta.seriesIndex) || undefined;
    }
    if (!book.titleEdited) {
      const tidy = tidyOne(book, store.data.books);
      if (tidy) applyTidy(book, tidy);
    }
    if (cover?.data?.length && !book.cover) {
      const ext = { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' }[cover.type] || '.jpg';
      book.cover = `${id}${ext}`;
      fs.writeFileSync(path.join(dirs.covers, book.cover), Buffer.from(cover.data));
      book.coverAspect = makeThumb(book.cover) || undefined;
    }
    book.needsMeta = false;
    store.save();
    notify();
    return bookView(book);
  });

  ipcMain.handle('book:show-source', (_e, id) => {
    const book = findBook(id);
    const target = book && fs.existsSync(book.sourcePath) ? book.sourcePath : book && bookPath(book);
    shell.showItemInFolder(target);
  });

  ipcMain.handle('book:locations-get', (_e, id) => {
    try {
      return fs.readFileSync(path.join(dirs.locations, `${id}.json`), 'utf8');
    } catch {
      return null;
    }
  });

  ipcMain.handle('book:locations-save', (_e, id, json) => {
    fs.writeFileSync(path.join(dirs.locations, `${id}.json`), json);
  });

  ipcMain.handle('shelf:create', (_e, name) => {
    const shelf = { id: crypto.randomUUID().slice(0, 8), name: String(name).trim().slice(0, 60) || 'New shelf' };
    store.data.shelves.push(shelf);
    store.save();
    return snapshot();
  });

  ipcMain.handle('shelf:rename', (_e, id, name) => {
    const shelf = store.data.shelves.find((s) => s.id === id);
    if (shelf && String(name).trim()) shelf.name = String(name).trim().slice(0, 60);
    store.save();
    return snapshot();
  });

  ipcMain.handle('shelf:delete', (_e, id) => {
    store.data.shelves = store.data.shelves.filter((s) => s.id !== id);
    delete store.data.orders[`shelf:${id}`];
    for (const b of store.data.books) b.shelves = (b.shelves || []).filter((s) => s !== id);
    store.save();
    return snapshot();
  });

  ipcMain.handle('settings:set', (_e, patch) => {
    const s = store.data.settings;
    if (patch?.theme && s.followSystem && !('followSystem' in patch)) {
      // Choosing a paper by hand: a light one becomes the paper for light mode;
      // one that goes against Windows' current mode stops following it.
      if ((patch.theme === 'dusk') !== systemDark) patch = { ...patch, followSystem: false };
    }
    if (patch?.theme && s.duskEvening && !('duskEvening' in patch)) {
      // The same for the evening hours.
      if ((patch.theme === 'dusk') !== eveningNow(s)) patch = { ...patch, duskEvening: false };
    }
    // One or the other: following Windows, or the evening hours.
    if (patch?.followSystem) patch = { ...patch, duskEvening: false };
    if (patch?.duskEvening) patch = { ...patch, followSystem: false };
    for (const [k, v] of Object.entries(patch || {})) {
      if (!Object.hasOwn(DEFAULT_SETTINGS, k)) continue;
      s[k] = k === 'uiLanguage' && v !== 'en' ? 'zh-CN' : v;
    }
    if (patch?.theme && patch.theme !== 'dusk') s.lightTheme = patch.theme;
    store.save();
    if (patch && patch.theme) applyTitlebar(patch.theme);
    if (patch?.followSystem || patch?.duskEvening || 'duskFrom' in (patch || {}) || 'duskTo' in (patch || {})) checkSystemTheme();
    return s;
  });

  ipcMain.handle('settings:reset', (_e, scope) => {
    const keys = scope === 'reading' ? READING_KEYS : Object.keys(DEFAULT_SETTINGS);
    for (const k of keys) store.data.settings[k] = DEFAULT_SETTINGS[k];
    store.save();
    applyTitlebar(store.data.settings.theme);
    return store.data.settings;
  });

  // A picture of part of the window (in CSS pixels), for the page-curl animation.
  ipcMain.handle('reader:snapshot', async (e, rect) => {
    const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    if (r.width < 1 || r.height < 1) return null;
    const img = await e.sender.capturePage(r);
    return img.isEmpty() ? null : img.toJPEG(88);
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: dirs.root,
    customLocation: !!readConfig().dataDir,
    electron: process.versions.electron,
  }));

  ipcMain.handle('app:open-data', () => shell.openPath(dirs.root));

  ipcMain.handle('notes:export', async () => {
    const books = store.data.books.filter((b) => (b.highlights || []).length || (b.bookmarks || []).length);
    if (!books.length) return { written: false, empty: true };
    const res = await dialog.showSaveDialog(win, {
      title: uiText('Export highlights & notes'),
      defaultPath: path.join(app.getPath('documents'), 'AionBooks highlights & notes.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { written: false };
    fs.writeFileSync(res.filePath, notesMarkdown(books), 'utf8');
    shell.showItemInFolder(res.filePath);
    return { written: true, count: books.length };
  });

  ipcMain.handle('fonts:css', () => buildFontCss());

  ipcMain.handle('window:fullscreen', () => {
    win.setFullScreen(!win.isFullScreen());
    return win.isFullScreen();
  });

  ipcMain.on('app:ready', () => flushPendingOpen());
}

function notesMarkdown(books) {
  const out = ['# Highlights & notes', '', `_Exported from AionBooks on ${new Date().toLocaleDateString()}_`, ''];
  for (const b of books) {
    out.push(`## ${b.title}`, `*${b.author}*`, '');
    for (const h of b.highlights || []) {
      out.push(`> ${h.text.replace(/\n+/g, ' ')}`);
      if (h.note) out.push('', h.note);
      if (h.chapter) out.push('', `*${h.chapter}*`);
      out.push('');
    }
    const bms = b.bookmarks || [];
    if (bms.length) {
      out.push('**Bookmarks**', '');
      for (const m of bms) out.push(`- ${m.chapter || 'Bookmark'} (${Math.round((m.progress || 0) * 100)}%)`);
      out.push('');
    }
  }
  return out.join('\n');
}

// ---------- following Windows' light / dark mode ----------
// AionBooks keeps its own paper colors, so it reads Windows' "app mode" setting
// directly rather than letting Chromium switch to dark controls.
let systemDark = false;
function readSystemDark() {
  if (process.env.AION_SYSTEM_DARK) return Promise.resolve(process.env.AION_SYSTEM_DARK === '1'); // tests
  if (process.platform !== 'win32') return Promise.resolve(nativeTheme.shouldUseDarkColors);
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
  return new Promise((resolve) =>
    execFile('reg', ['query', key, '/v', 'AppsUseLightTheme'], { windowsHide: true }, (err, out) =>
      resolve(!err && /AppsUseLightTheme\s+REG_DWORD\s+0x0\b/i.test(String(out)))
    )
  );
}
// Is it evening, by the hours chosen for Dusk (which may run past midnight)?
function eveningNow(s) {
  const h = new Date().getHours();
  const from = Number(s.duskFrom ?? 20);
  const to = Number(s.duskTo ?? 7);
  return from > to ? h >= from || h < to : h >= from && h < to;
}

async function checkSystemTheme() {
  systemDark = await readSystemDark();
  const s = store?.data.settings;
  if (!s?.followSystem && !s?.duskEvening) return;
  const dark = s.followSystem ? systemDark : eveningNow(s);
  const want = dark ? 'dusk' : s.lightTheme && s.lightTheme !== 'dusk' ? s.lightTheme : 'linen';
  if (s.theme === want) return;
  s.theme = want;
  store.save();
  applyTitlebar(want);
  win?.webContents.send('settings:changed', s);
}

let notifyTimer = null;
function notifyLater() {
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(notify, 400);
}

// A tidied title onto a book; the original title is kept.
function applyTidy(book, p) {
  if (p.title && p.title !== book.title) {
    book.originalTitle ||= book.title;
    book.title = p.title;
  }
}

function applyTitlebar(theme) {
  schedule?.setTheme(theme);
  if (!win || (process.platform !== 'win32' && process.platform !== 'linux')) return;
  try {
    win.setTitleBarOverlay({ ...(TITLEBAR[theme] || TITLEBAR.linen), height: 44 });
  } catch {
    /* overlay not supported */
  }
}

// ---------- window ----------
// The window's size and place, as you left it (kept per PC, not in the synced library).
function savedBounds() {
  const w = readConfig().window;
  if (!w || !(w.width > 0) || !(w.height > 0)) return null;
  // Only put it back where it was if that's still on a screen (a monitor may be gone).
  const { screen } = require('electron');
  const area = screen.getDisplayMatching({ x: w.x ?? 0, y: w.y ?? 0, width: w.width, height: w.height }).workArea;
  const visible =
    w.x != null && w.x < area.x + area.width - 80 && w.x + w.width > area.x + 80 && w.y >= area.y - 10 && w.y < area.y + area.height - 80;
  return {
    width: Math.min(w.width, area.width),
    height: Math.min(w.height, area.height),
    ...(visible ? { x: w.x, y: w.y } : {}),
    maximized: !!w.maximized,
  };
}

function rememberBounds() {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  const cfg = readConfig();
  const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
  cfg.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
  writeConfig(cfg);
}

function createWindow() {
  const theme = store.data.settings.theme;
  const saved = savedBounds();
  win = new BrowserWindow({
    width: saved?.width || 1280,
    height: saved?.height || 840,
    ...(saved?.x != null ? { x: saved.x, y: saved.y } : {}),
    minWidth: 760,
    minHeight: 560,
    title: 'k',
    backgroundColor: theme === 'dusk' ? '#2b2620' : '#faf7fd',
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...(TITLEBAR[theme] || TITLEBAR.linen), height: 44 },
    icon: nativeImage.createFromPath(path.join(__dirname, 'build', 'k-icon.png')),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    if (saved?.maximized) win.maximize();
    win.show();
  });
  let boundsTimer;
  const later = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(rememberBounds, 600);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, later);
  win.on('close', () => {
    clearTimeout(boundsTimer);
    rememberBounds();
  });
  win.on('focus', () => checkSystemTheme());
  win.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Links inside books open in the default browser, never in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  win.on('closed', () => {
    win = null;
  });
}

// Fonts for the app and for book pages, from one place: aion-font://app/<file>
// for the bundled typefaces, aion-font://user/<file> for fonts you've added.
// Each is read once and then shared by every page, instead of every chapter
// carrying its own copy inline.
protocol.registerSchemesAsPrivileged([
  { scheme: scheduleBackgroundScheme, privileges: { standard: true, secure: true } },
  { scheme: 'aion-font', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
const fontBytes = new Map();
function serveFonts() {
  protocol.handle('aion-font', async (req) => {
    const { host, pathname } = new URL(req.url);
    const name = decodeURIComponent(pathname.replace(/^\//, ''));
    let file = null;
    if (host === 'app') file = bundledFontFile(__dirname, name);
    else if (host === 'user' && store.data.fonts.some((f) => f.file === name)) file = path.join(dirs.fonts, name);
    if (!file) return new Response(null, { status: 404 });
    try {
      let bytes = fontBytes.get(file);
      if (!bytes) fontBytes.set(file, (bytes = await fs.promises.readFile(file)));
      const mime = (FORMATS[path.extname(file).toLowerCase()] || [])[1] || 'font/woff2';
      return new Response(bytes, { headers: { 'content-type': mime, 'access-control-allow-origin': '*', 'cache-control': 'max-age=31536000, immutable' } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'light';
  // Windows' light/dark mode, for "Dusk when Windows is dark".
  nativeTheme.on('updated', () => checkSystemTheme());
  setInterval(() => checkSystemTheme(), 60000);
  checkSystemTheme();
  // The library can live elsewhere (e.g. a OneDrive folder); fall back if it's gone.
  const cfgDir = readConfig().dataDir;
  const root = cfgDir && fs.existsSync(cfgDir) ? cfgDir : app.getPath('userData');
  dirs = {
    root,
    books: path.join(root, 'books'),
    covers: path.join(root, 'covers'),
    locations: path.join(root, 'locations'),
    fonts: path.join(root, 'fonts'),
    thumbs: path.join(root, 'thumbs'),
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  store = new Store(root);
  serveFonts();
  schedule = createEmbeddedSchedule({ getWindow: () => win, getTheme: () => store.data.settings.theme });

  queueBookArgs(process.argv);
  registerIpc();
  createWindow();
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      backfillSeries();
      backfillThumbs();
      if (store.data.settings.watchFolder) startWatching(store.data.settings.watchFolder);
      watchLibraryFile();
      // Upstream builds do not contain this feature; do not auto-replace this edition.
      setUpdateStatus({ state: 'unsupported' });
    }, 1500);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  stopWatching();
  store?.flush();
});
app.on('window-all-closed', () => {
  store?.flush();
  if (process.platform !== 'darwin') app.quit();
});
