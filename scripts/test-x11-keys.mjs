// Usage: npm run test:x11
// The Linux key layer (main/src/app/x11.cjs) against a fake X server: which window counts as the game, and what the game
// receives when the app sends keys while the player still holds the shortcut. Runs on any system.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const ROOT = 1;
const WM_NAME = 39;
const WM_CLASS = 67;
const atoms = new Map();
const keycodes = new Map();
// What the fake server knows: window properties, keys held down (by anyone) and the keys the app injected.
const x = { props: new Map(), down: new Set(), sent: [] };
const bytes = (s) => [...Buffer.from(s, 'utf8')];
const setProp = (win, prop, format, values) => x.props.set(`${win}:${prop}`, { format, values });
const atom = (name) => atoms.get(name) ?? atoms.set(name, 100 + atoms.size).get(name);
const keycode = (keysym) => keycodes.get(keysym) ?? keycodes.set(keysym, 10 + keycodes.size).get(keysym);

const xlib = {
  XOpenDisplay: () => 1,
  XDefaultRootWindow: () => ROOT,
  XInternAtom: (_dpy, name) => atom(name),
  XGetWindowProperty(_dpy, win, prop, _offset, _length, _del, _type, _actualType, format, count, _after, data) {
    const found = x.props.get(`${win}:${prop}`);
    format[0] = found ? found.format : 0;
    count[0] = found ? found.values.length : 0;
    data[0] = found ? found.values : null;
    return 0;
  },
  XQueryKeymap(_dpy, keys) {
    keys.fill(0);
    for (const k of x.down) keys[k >> 3] |= 1 << (k & 7);
    return 1;
  },
  XKeysymToKeycode: (_dpy, keysym) => keycode(keysym),
  XTestFakeKeyEvent(_dpy, k, press) {
    x.sent.push((press ? '+' : '-') + k);
    if (press) x.down.add(k);
    else x.down.delete(k);
    return 1;
  },
  XFixesQueryExtension(_dpy, eventBase) {
    eventBase[0] = 87;
    return 1;
  },
  XkbGetAutoRepeatRate(_dpy, _device, delay) {
    delay[0] = 660; // KDE's default
    return 1;
  },
};
const fakeKoffi = {
  load: () => ({ func: (sig) => xlib[/(\w+)\(/.exec(sig)?.[1] ?? sig] ?? (() => 0) }),
  struct: () => ({}),
  array: () => ({}),
  proto: () => ({}),
  pointer: () => ({}),
  register: () => ({}),
  sizeof: () => 8,
  decode: (values) => values,
};
const koffiPath = require.resolve('koffi');
require.cache[koffiPath] = { id: koffiPath, filename: koffiPath, loaded: true, exports: fakeKoffi };
process.env.DISPLAY = ':99';

const { load, keysymOf } = require('../main/src/app/x11.cjs');
const api = load(/^pathofexile(_x64)?(steam|egs)?(_kg)?\.exe$/i);
assert.ok(api, 'the layer connects to the fake server');

const GAME = 20;
const OTHER = 21;
const CTRL = 0x11;
const C = 0x43;
const D = 0x44;
const KEYUP = 2;
const code = (vk) => keycode(keysymOf(vk));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const windowOf = (win, cls, title) => {
  setProp(win, WM_CLASS, 8, bytes(`${cls}\0${cls}\0`));
  setProp(win, atom('_NET_WM_NAME'), 8, bytes(title));
};
const focus = (win) => setProp(ROOT, atom('_NET_ACTIVE_WINDOW'), 32, [win]);
const read = (fn, win) => {
  const buf = new Uint16Array(256);
  return String.fromCharCode(...buf.subarray(0, fn(win, buf)));
};
const tapCtrlC = () => {
  api.keybd_event(CTRL, 0, 0, 0);
  api.keybd_event(C, 0, 0, 0);
  api.keybd_event(C, 0, KEYUP, 0);
  api.keybd_event(CTRL, 0, KEYUP, 0);
};
const CTRL_C = [`+${code(CTRL)}`, `+${code(C)}`, `-${code(C)}`, `-${code(CTRL)}`];

let passed = 0;
async function test(name, fn) {
  x.down.clear();
  x.sent.length = 0;
  windowOf(GAME, 'steam_app_2694490', 'Path of Exile 2');
  focus(GAME);
  await fn();
  passed++;
  console.log('ok -', name);
}

await test('the game under Steam Proton is reported with its Windows class, title untouched', () => {
  assert.equal(api.GetForegroundWindow(), GAME);
  assert.equal(read(api.GetClassNameW, GAME), 'POEWindowClass');
  assert.equal(read(api.GetWindowTextW, GAME), 'Path of Exile 2');
});

await test('plain Wine names the class after the exe; another Wine game or a browser tab is not the game', () => {
  windowOf(GAME, 'pathofexile_x64steam.exe', 'Path of Exile 2');
  assert.equal(read(api.GetClassNameW, GAME), 'POEWindowClass');
  windowOf(GAME, 'steam_app_238960', 'Path of Exile');
  assert.equal(read(api.GetClassNameW, GAME), 'steam_app_238960');
  windowOf(OTHER, 'firefox', 'Path of Exile 2');
  assert.equal(read(api.GetClassNameW, OTHER), 'firefox');
});

await test('the game window is found by class among the open windows', () => {
  windowOf(OTHER, 'firefox', 'Path of Exile 2 - Wiki');
  setProp(ROOT, atom('_NET_CLIENT_LIST'), 32, [OTHER, GAME]);
  assert.equal(api.FindWindowW('POEWindowClass', null), GAME);
  setProp(ROOT, atom('_NET_CLIENT_LIST'), 32, [OTHER]);
  assert.equal(api.FindWindowW('POEWindowClass', null), null);
});

await test('no shortcut held: keys go out at once, in order', () => {
  tapCtrlC();
  assert.deepEqual(x.sent, CTRL_C);
});

await test('shortcut still held: nothing is sent until the player lets go, then everything in order', async () => {
  x.down.add(code(CTRL)).add(code(D)); // the player holds Ctrl+D
  api.hotkeyFired([CTRL, D]);
  tapCtrlC();
  await sleep(40);
  assert.deepEqual(x.sent, [], 'held back while the shortcut is down');
  x.down.clear();
  await sleep(40);
  assert.deepEqual(x.sent, CTRL_C);
  x.sent.length = 0;
  tapCtrlC();
  assert.deepEqual(x.sent, CTRL_C, 'the next keys are not held back');
});

await test('the game loses focus while the keys wait: nothing is typed into the other window', async () => {
  x.down.add(code(D));
  api.hotkeyFired([D]);
  tapCtrlC();
  focus(OTHER);
  x.down.clear();
  await sleep(40);
  assert.deepEqual(x.sent, []);
});

await test('a key the player holds is never released by the app', () => {
  x.down.add(code(CTRL));
  api.keybd_event(CTRL, 0, KEYUP, 0);
  assert.deepEqual(x.sent, []);
  assert.ok(x.down.has(code(CTRL)));
});

await test('key state and repeat delay answer like the Windows calls', () => {
  assert.equal(api.GetAsyncKeyState(D), 0);
  x.down.add(code(D));
  assert.equal(api.GetAsyncKeyState(D), 0x8000);
  const step = [0];
  assert.equal(api.SystemParametersInfoW(0x16, 0, step, 0), true);
  assert.equal(step[0], 2, '660 ms rounds up to the 750 ms step');
});

console.log(`teclas no X11: ${passed} testes ok`);
