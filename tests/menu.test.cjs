const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const load = Module._load;
Module._load = (name, ...rest) => {
  if (name === 'electron') return { app: { getVersion: () => '0' }, shell: {}, ipcMain: {} };
  if (name === 'electron-store') return class { get(_key, fallback) { return fallback; } set() {} };
  return load(name, ...rest);
};
const createMenuTemplate = require('../out/menu-template');
Module._load = load;

test('keys handled by the page are shown in the menu but not registered, so they act once and typing works', () => {
  const items = [];
  const walk = list => { for (const item of list) { items.push(item); if (Array.isArray(item.submenu)) walk(item.submenu); } };
  walk(createMenuTemplate({ webContents: { send() {} } }, async () => {}));
  const plain = items.filter(item => item.accelerator && !/(Ctrl|CmdOrCtrl|CommandOrControl|Alt|Shift)\+/.test(item.accelerator) && !/^F\d+$/.test(item.accelerator));
  assert.ok(plain.length >= 8);
  assert.deepEqual(plain.filter(item => item.registerAccelerator !== false).map(item => item.accelerator), []);
});
