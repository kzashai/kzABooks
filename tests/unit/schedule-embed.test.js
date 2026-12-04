const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { scheduleDataDir, paneBounds, trustedFrame } = require('../../lib/schedule/embed');

test('public planner uses its own schedule directory unless explicitly overridden', () => {
  const profile = path.resolve('isolated-test-profile');
  assert.equal(scheduleDataDir(profile), path.join(profile, 'schedule'));
  assert.equal(scheduleDataDir(profile, 'override'), path.resolve('override'));
});

test('slot bounds are clipped within the content area and a hidden slot is not a view', () => {
  assert.deepEqual(paneBounds({x: 220, y: 44, width: 1000, height: 900}, {width: 960, height: 670}),
    {x: 220, y: 44, width: 740, height: 626});
  assert.equal(paneBounds(null, {width: 960, height: 670}), null);
  assert.equal(paneBounds({x: 0, y: 44, width: Infinity, height: 50}, {width: 960, height: 670}), null);
});

test('only the exact top-level renderer may call scheduler IPC', () => {
  const mainFrame = { url: 'file:///planner.html' };
  const sender = { mainFrame };
  assert.equal(trustedFrame({sender, senderFrame: mainFrame}, sender, mainFrame.url), true);
  assert.equal(trustedFrame({sender, senderFrame: {url: mainFrame.url}}, sender, mainFrame.url), false);
  assert.equal(trustedFrame({sender, senderFrame: mainFrame}, sender, 'file:///reader.html'), false);
  assert.equal(trustedFrame({sender: {}, senderFrame: mainFrame}, sender, mainFrame.url), false);
});
