const path = require('node:path');

function scheduleDataDir(appData, override) {
  if (override) return path.resolve(override);
  return path.join(appData, 'schedule');
}

function paneBounds(rect, content) {
  if (!rect || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(rect[key]))) return null;
  const x = Math.max(0, Math.ceil(rect.x));
  const y = Math.max(0, Math.ceil(rect.y));
  const width = Math.min(content.width, Math.floor(rect.x + rect.width)) - x;
  const height = Math.min(content.height, Math.floor(rect.y + rect.height)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function trustedFrame(event, sender, url) {
  return !!sender && event.sender === sender && !!event.senderFrame &&
    event.senderFrame === sender.mainFrame && event.senderFrame.url === url;
}

module.exports = { scheduleDataDir, paneBounds, trustedFrame };
