const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const SCHEME = 'schedule-background';
const ID = /^[a-f0-9]{64}\.(jpg|png)$/;
const MAX_BYTES = 25 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function createBackgroundLibrary(userData, canDecode) {
  const directory = path.join(userData, 'backgrounds');
  const manifest = path.join(directory, 'library.json');
  let images = [];
  let selected = null;

  try {
    const saved = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    images = saved.images.filter((image) =>
      ID.test(image?.id) &&
      typeof image.name === 'string' &&
      fs.existsSync(path.join(directory, image.id))
    );
    if (images.some((image) => image.id === saved.selected)) selected = saved.selected;
  } catch {
    // New profiles start with the built-in background.
  }

  function state() {
    return {
      selected,
      images: images.map((image) => ({
        ...image,
        src: SCHEME + '://image/' + image.id
      }))
    };
  }

  function commit(nextSelected, nextImages = images) {
    const pending = manifest + '.tmp';
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(pending, JSON.stringify({ selected: nextSelected, images: nextImages }), 'utf8');
    fs.renameSync(pending, manifest);
    selected = nextSelected;
    images = nextImages;
    return state();
  }

  function importImage(source) {
    if (fs.statSync(source).size > MAX_BYTES) throw new Error('请选择小于或等于 25 MB 的图片。');
    const bytes = fs.readFileSync(source);
    if (bytes.length > MAX_BYTES) throw new Error('请选择小于或等于 25 MB 的图片。');
    const isPng = bytes.subarray(0, 8).equals(PNG_SIGNATURE);
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if ((!isPng && !isJpeg) || !canDecode(bytes)) {
      throw new Error('无法打开这张图片，请选择有效的 JPG 或 PNG 文件。');
    }

    const id = createHash('sha256').update(bytes).digest('hex') + (isPng ? '.png' : '.jpg');
    const existing = images.find((image) => image.id === id);
    if (existing) return commit(id);
    const name = path.parse(source).name;
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, id), bytes);
    return commit(id, [{ id, name }, ...images]);
  }

  function select(id) {
    if (id !== null && !images.some((image) => image.id === id)) {
      throw new Error('找不到这张背景图片。');
    }
    return commit(id);
  }

  async function respond(request) {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (url.host !== 'image' || !ID.test(id) || !images.some((image) => image.id === id)) {
      return new Response(null, { status: 404 });
    }
    try {
      const bytes = await fs.promises.readFile(path.join(directory, id));
      const type = id.endsWith('.png') ? 'image/png' : 'image/jpeg';
      return new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'max-age=86400' } });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  return { state, importImage, select, respond };
}

module.exports = { SCHEME, createBackgroundLibrary };

