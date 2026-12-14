'use strict';
// Linux (X11, or XWayland on a Wayland desktop): stands in for the few user32 calls win32.cjs makes, with the same names
// and arguments, so every rule above them (what counts as the game, one key = one action, copy timings) is the same code
// on both systems. Same limits as on Windows: only the class and title of windows are read; no memory, no screen.
// The game runs under Wine/Proton, so its window is always an X11 one (main.cjs starts the app on X11 as well).

const KEYUP = 0x0002;
const SPI_GETKEYBOARDDELAY = 0x0016;
// Steam's Proton names the X11 class after the app id (2694490 = Path of Exile 2); plain Wine names it after the exe.
const STEAM_CLASS = 'steam_app_2694490';
const WINE_CLASS = /^(steam_app_\w+|.+\.exe)$/i;

// Windows virtual keys with no formula (letters, digits, F keys and the numpad are computed in keysymOf).
const KEYSYMS = {
  0x08: 0xff08, // BackSpace
  0x09: 0xff09, // Tab
  0x0d: 0xff0d, // Return
  0x10: 0xffe1, // Shift_L
  0x11: 0xffe3, // Control_L
  0x12: 0xffe9, // Alt_L
  0x14: 0xffe5, // Caps_Lock
  0x1b: 0xff1b, // Escape
  0x20: 0x0020, // space
  0x21: 0xff55, // Prior (Page Up)
  0x22: 0xff56, // Next (Page Down)
  0x23: 0xff57, // End
  0x24: 0xff50, // Home
  0x25: 0xff51, // Left
  0x26: 0xff52, // Up
  0x27: 0xff53, // Right
  0x28: 0xff54, // Down
  0x2d: 0xff63, // Insert
  0x2e: 0xffff, // Delete
  0x6b: 0xffab, // KP_Add
  0x6d: 0xffad, // KP_Subtract
  0xbb: 0x003d, // equal
  0xbd: 0x002d, // minus
};
// The right-hand Shift, Ctrl and Alt: either side held counts as down.
const RIGHT_SIDE = { 0xffe1: 0xffe2, 0xffe3: 0xffe4, 0xffe9: 0xffea };
// VK_LBUTTON, VK_RBUTTON, VK_MBUTTON -> the pointer's button mask.
const BUTTON_MASKS = { 0x01: 1 << 8, 0x02: 1 << 10, 0x04: 1 << 9 };

function keysymOf(vk) {
  if (vk >= 0x41 && vk <= 0x5a) return vk + 0x20; // a-z
  if (vk >= 0x30 && vk <= 0x39) return vk; // 0-9
  if (vk >= 0x70 && vk <= 0x87) return 0xffbe + vk - 0x70; // F1-F24
  if (vk >= 0x60 && vk <= 0x69) return 0xffb0 + vk - 0x60; // KP_0-KP_9
  return KEYSYMS[vk] || 0;
}

// Returns the api object, or false when X11 is not there (pure Wayland, missing library): focus detection then stays off.
function load(POE_EXE) {
  if (!process.env.DISPLAY) return false;
  try {
    return connect(require('koffi'), POE_EXE);
  } catch (err) {
    console.warn('[x11] indisponível, detecção de foco desativada:', err.message);
    return false;
  }
}

function connect(koffi, POE_EXE) {
  const X = koffi.load('libX11.so.6');
  const XOpenDisplay = X.func('void* XOpenDisplay(const char* name)');
  const XDefaultRootWindow = X.func('unsigned long XDefaultRootWindow(void* dpy)');
  const XInternAtom = X.func('unsigned long XInternAtom(void* dpy, const char* name, int onlyIfExists)');
  const XGetWindowProperty = X.func('int XGetWindowProperty(void* dpy, unsigned long win, unsigned long prop, long offset, long length, int del, unsigned long type, _Out_ unsigned long* actualType, _Out_ int* format, _Out_ unsigned long* count, _Out_ unsigned long* after, _Out_ void** data)');
  const XFree = X.func('int XFree(void* data)');
  const XFlush = X.func('int XFlush(void* dpy)');
  const XSync = X.func('int XSync(void* dpy, int discard)');
  const XPending = X.func('int XPending(void* dpy)');
  const XNextEvent = X.func('int XNextEvent(void* dpy, void* event)');
  const XRefreshKeyboardMapping = X.func('int XRefreshKeyboardMapping(void* event)');
  const XQueryKeymap = X.func('int XQueryKeymap(void* dpy, _Out_ uint8_t* keys)');
  const XGetInputFocus = X.func('int XGetInputFocus(void* dpy, _Out_ unsigned long* win, _Out_ int* revertTo)');
  const XSetInputFocus = X.func('int XSetInputFocus(void* dpy, unsigned long win, int revertTo, unsigned long time)');
  const XKeysymToKeycode = X.func('uint8_t XKeysymToKeycode(void* dpy, unsigned long keysym)');
  const XQueryPointer = X.func('int XQueryPointer(void* dpy, unsigned long win, _Out_ unsigned long* root, _Out_ unsigned long* child, _Out_ int* rootX, _Out_ int* rootY, _Out_ int* winX, _Out_ int* winY, _Out_ unsigned int* mask)');
  const XGetGeometry = X.func('int XGetGeometry(void* dpy, unsigned long win, _Out_ unsigned long* root, _Out_ int* x, _Out_ int* y, _Out_ unsigned int* width, _Out_ unsigned int* height, _Out_ unsigned int* border, _Out_ unsigned int* depth)');
  const XTranslateCoordinates = X.func('int XTranslateCoordinates(void* dpy, unsigned long src, unsigned long dst, int x, int y, _Out_ int* dstX, _Out_ int* dstY, _Out_ unsigned long* child)');
  const XkbGetAutoRepeatRate = X.func('int XkbGetAutoRepeatRate(void* dpy, unsigned int device, _Out_ unsigned int* delay, _Out_ unsigned int* interval)');
  const ClientMessage = koffi.struct('GdeXClientMessage', { type: 'int', serial: 'unsigned long', sendEvent: 'int', display: 'void*', window: 'unsigned long', messageType: 'unsigned long', format: 'int', data: koffi.array('long', 5) });
  const XSendEvent = X.func('int XSendEvent(void* dpy, unsigned long win, int propagate, long mask, GdeXClientMessage* event)');
  const ErrorHandler = koffi.proto('int GdeXErrorHandler(void* dpy, void* event)');
  const XSetErrorHandler = X.func('void* XSetErrorHandler(GdeXErrorHandler* handler)');
  const XRestoreErrorHandler = X.func('XSetErrorHandler', 'void*', ['void*']);
  const XTestFakeKeyEvent = koffi.load('libXtst.so.6').func('int XTestFakeKeyEvent(void* dpy, unsigned int keycode, int press, unsigned long delay)');
  const Xfixes = koffi.load('libXfixes.so.3');
  const XFixesQueryExtension = Xfixes.func('int XFixesQueryExtension(void* dpy, _Out_ int* eventBase, _Out_ int* errorBase)');
  const XFixesSelectSelectionInput = Xfixes.func('void XFixesSelectSelectionInput(void* dpy, unsigned long win, unsigned long selection, unsigned long mask)');

  const dpy = XOpenDisplay(null);
  if (!dpy) throw new Error('sem servidor X em ' + process.env.DISPLAY);
  const root = XDefaultRootWindow(dpy);
  const atom = (name) => XInternAtom(dpy, name, 0);
  const NET_ACTIVE_WINDOW = atom('_NET_ACTIVE_WINDOW');
  const NET_CLIENT_LIST = atom('_NET_CLIENT_LIST');
  const NET_WM_NAME = atom('_NET_WM_NAME');
  const NET_WM_STATE = atom('_NET_WM_STATE');
  const NET_WM_STATE_HIDDEN = atom('_NET_WM_STATE_HIDDEN');
  const WM_NAME = 39;
  const WM_CLASS = 67;

  // A window can close between two calls; Xlib's own reaction to the error that follows is to end the process.
  const ignoreError = koffi.register(() => 0, koffi.pointer(ErrorHandler));
  function guarded(fn) {
    const previous = XSetErrorHandler(ignoreError);
    try {
      return fn();
    } finally {
      XSync(dpy, 0);
      XRestoreErrorHandler(previous);
    }
  }

  // Up to 16 KB of a property: bytes for text (format 8), numbers for windows and atoms (format 32).
  function property(win, prop) {
    return guarded(() => {
      const format = [0];
      const count = [0];
      const data = [null];
      if (XGetWindowProperty(dpy, win, prop, 0, 4096, 0, 0, [0], format, count, [0], data) !== 0 || !data[0]) return [];
      try {
        return count[0] ? [...koffi.decode(data[0], format[0] === 32 ? 'unsigned long' : 'uint8_t', count[0])] : [];
      } finally {
        XFree(data[0]);
      }
    });
  }

  const text = (win, prop, encoding) => Buffer.from(property(win, prop)).toString(encoding);
  const titleOf = (win) => text(win, NET_WM_NAME, 'utf8') || text(win, WM_NAME, 'latin1');

  // The game's class is reported under its Windows name, so matchGame() in win32.cjs applies as is.
  function classOf(win) {
    const cls = text(win, WM_CLASS, 'latin1').split('\0')[1] || ''; // "instance\0class\0"
    const isGame = cls === STEAM_CLASS || POE_EXE.test(cls) || (WINE_CLASS.test(cls) && /^path of exile 2$/i.test(titleOf(win).trim()));
    return isGame ? 'POEWindowClass' : cls;
  }

  function copyTo(buf, str) {
    const len = Math.min(str.length, buf.length);
    for (let i = 0; i < len; i++) buf[i] = str.charCodeAt(i);
    return len;
  }

  const keys = new Uint8Array(32);
  const keycodeOf = (keysym) => (keysym ? XKeysymToKeycode(dpy, keysym) : 0);
  const pressed = (keycode) => keycode > 0 && (keys[keycode >> 3] & (1 << (keycode & 7))) !== 0;

  function isDown(vk) {
    if (BUTTON_MASKS[vk]) {
      const mask = [0];
      XQueryPointer(dpy, root, [0], [0], [0], [0], [0], [0], mask);
      return (mask[0] & BUTTON_MASKS[vk]) !== 0;
    }
    const keysym = keysymOf(vk);
    XQueryKeymap(dpy, keys);
    return pressed(keycodeOf(keysym)) || pressed(keycodeOf(RIGHT_SIDE[keysym]));
  }

  // An overlay is outside the window manager, which therefore never gives it the keyboard and never takes it back.
  // The app hands the keyboard over itself when a text field of an overlay is clicked, and puts it back where it was
  // on the first click outside that overlay, or when the foreground is restored (SetForegroundWindow).
  const KEYBOARD_POLL_MS = 15; // shorter than a mouse click
  const REVERT_TO_POINTER_ROOT = 1; // the overlay vanishes with the keyboard: the game is the window under the pointer
  const ANY_BUTTON = Object.values(BUTTON_MASKS).reduce((all, mask) => all | mask, 0);
  let lent = null;

  function inputFocus() {
    const win = [0];
    XGetInputFocus(dpy, win, [0]);
    return win[0];
  }

  // Whether a mouse button is down, and whether the pointer is off the window (a window that is gone counts as off).
  function mouseOver(win) {
    const x = [0];
    const y = [0];
    const mask = [0];
    XQueryPointer(dpy, root, [0], [0], x, y, [0], [0], mask);
    const down = (mask[0] & ANY_BUTTON) !== 0;
    if (!down) return { down, outside: false };
    const left = [0];
    const top = [0];
    const width = [0];
    const height = [0];
    if (!XGetGeometry(dpy, win, [0], [0], [0], width, height, [0], [0]) || !XTranslateCoordinates(dpy, win, root, 0, 0, left, top, [0])) return { down, outside: true };
    return { down, outside: x[0] < left[0] || x[0] >= left[0] + width[0] || y[0] < top[0] || y[0] >= top[0] + height[0] };
  }

  function giveKeyboardBack() {
    if (!lent) return;
    const { win, back, timer } = lent;
    lent = null;
    clearInterval(timer);
    // Somewhere else by now (the player switched windows): it is left there.
    guarded(() => inputFocus() === win && XSetInputFocus(dpy, back, REVERT_TO_POINTER_ROOT, 0));
  }

  function takeKeyboard(win) {
    guarded(() => {
      const now = inputFocus();
      if (now === win) return;
      const back = lent ? lent.back : now;
      if (lent) clearInterval(lent.timer);
      XSetInputFocus(dpy, win, REVERT_TO_POINTER_ROOT, 0);
      // Only a press that starts outside counts: the button is still down from the click on the text field, and a
      // drag that began inside (selecting text) may leave the window.
      let wasDown = true;
      const timer = setInterval(
        () =>
          guarded(() => {
            const { down, outside } = mouseOver(win);
            if (inputFocus() !== win || (down && !wasDown && outside)) giveKeyboardBack();
            wasDown = down;
          }),
        KEYBOARD_POLL_MS,
      );
      lent = { win, back, timer };
    });
  }

  // XFixes tells about every new clipboard owner, repeated copies included: the Windows clipboard sequence number.
  let clipboardCopies = 0;
  const fixesBase = [0];
  if (!XFixesQueryExtension(dpy, fixesBase, [0])) throw new Error('servidor X sem XFIXES');
  XFixesSelectSelectionInput(dpy, root, atom('CLIPBOARD'), 1); // XFixesSetSelectionOwnerNotifyMask
  const event = Buffer.alloc(24 * koffi.sizeof('long')); // XEvent
  const MAPPING_NOTIFY = 34;

  function readEvents() {
    XSync(dpy, 0);
    while (XPending(dpy) > 0) {
      XNextEvent(dpy, event);
      const type = event.readInt32LE(0);
      if (type === fixesBase[0]) clipboardCopies++;
      // The keyboard layout changed: key codes are looked up again.
      else if (type === MAPPING_NOTIFY) XRefreshKeyboardMapping(event);
    }
  }

  // Two things differ from Windows when keys are sent:
  // - a global shortcut holds the whole keyboard until its own keys go up, so keys sent meanwhile reach the app, not the game;
  // - a key the player is holding cannot be lifted by the app (a Wayland desktop ignores the release).
  // So what the app sends is held back until the player lets go of the shortcut that fired, then goes out with the same gaps.
  // One exception: a modifier the keys being sent press anyway (usesModifiers) is not waited for.
  const HOLD_MAX_MS = 10000;
  const HOLD_POLL_MS = 5;
  let firedKeys = [];
  let held = null;
  const sent = new Map(); // key the app was asked to press -> key it really pressed (see fake)

  // The same modifier on the other side of the keyboard; 0 when the layout has none (a right Alt that is AltGr).
  function otherSide(keycode) {
    for (const [left, right] of Object.entries(RIGHT_SIDE)) {
      const sides = [keycodeOf(Number(left)), keycodeOf(right)];
      if (sides.includes(keycode)) return sides[0] === keycode ? sides[1] : sides[0];
    }
    return 0;
  }

  // A key the app itself is pressing right now is not the player's.
  const playerHolds = () => (firedKeys = firedKeys.filter((vk) => isDown(vk) && !sent.has(keycodeOf(keysymOf(vk))))).length > 0;

  function fake(keycode, press) {
    let real = sent.get(keycode);
    if (press && !real) {
      real = keycode;
      XQueryKeymap(dpy, keys);
      // Already held by the player: the app never presses or lifts the player's own key. A modifier goes down on its
      // other side instead, so the game keeps seeing it even if the player lets go in the middle of the keys.
      if (pressed(keycode)) real = otherSide(keycode);
      if (!real || (real !== keycode && pressed(real))) return;
      sent.set(keycode, real);
    } else if (!press) {
      if (!real) return; // not a key the app pressed: left to the player
      sent.delete(keycode);
    }
    XTestFakeKeyEvent(dpy, real, press ? 1 : 0, 0);
    XFlush(dpy);
  }

  // Nothing is typed late or into another window; keys the app already holds are still let go.
  function drop(hold) {
    clearInterval(hold.timer);
    held = null;
    for (const e of hold.events) if (!e.press) fake(e.keycode, false);
  }

  function replay(hold) {
    clearInterval(hold.timer);
    const first = hold.events[0].at;
    const opened = Date.now();
    const next = () => {
      const e = hold.events[0];
      if (!e) return void (held = null);
      const wait = e.at - first - (Date.now() - opened);
      if (wait > 0) return void setTimeout(next, wait);
      hold.events.shift();
      fake(e.keycode, e.press);
      next();
    };
    next();
  }

  function holdBack() {
    const hold = { events: [], since: Date.now(), front: property(root, NET_ACTIVE_WINDOW)[0], timer: null };
    hold.timer = setInterval(() => {
      if (lent || property(root, NET_ACTIVE_WINDOW)[0] !== hold.front || Date.now() - hold.since > HOLD_MAX_MS) drop(hold);
      else if (!playerHolds()) replay(hold);
    }, HOLD_POLL_MS);
    return hold;
  }

  return {
    koffi: { address: (win) => win }, // window handles here are plain X11 ids
    // The keys of a global shortcut that just fired (X11 only; see above).
    hotkeyFired: (vks) => {
      firedKeys = [...new Set([...firedKeys, ...vks])];
    },
    // The keys sent next press these modifiers themselves (the Ctrl of the item copy): the player may keep them down
    // after the shortcut, as holding Ctrl is what keeps the price window open.
    usesModifiers: (vks) => {
      firedKeys = firedKeys.filter((vk) => !vks.includes(vk));
    },
    GetForegroundWindow: () => property(root, NET_ACTIVE_WINDOW)[0] || null,
    GetClassNameW: (win, buf) => copyTo(buf, classOf(win)),
    GetWindowTextW: (win, buf) => copyTo(buf, titleOf(win)),
    FindWindowW: (cls) => property(root, NET_CLIENT_LIST).find((win) => classOf(win) === cls) || null,
    IsIconic: (win) => property(win, NET_WM_STATE).includes(NET_WM_STATE_HIDDEN),
    // X11 only: Electron's focus() does nothing for an overlay (see takeKeyboard above).
    takeKeyboard,
    // Asked as a pager (2), like a taskbar click: the window manager does not treat it as an app stealing focus.
    SetForegroundWindow: (win) =>
      guarded(() => {
        giveKeyboardBack();
        const message = { type: 33, serial: 0, sendEvent: 1, display: dpy, window: win, messageType: NET_ACTIVE_WINDOW, format: 32, data: [2, 0, 0, 0, 0] };
        return XSendEvent(dpy, root, 0, (1 << 20) | (1 << 19), message) !== 0; // SubstructureRedirect | SubstructureNotify
      }),
    GetClientRect: (win, rect) =>
      guarded(() => {
        const width = [0];
        const height = [0];
        if (!XGetGeometry(dpy, win, [0], [0], [0], width, height, [0], [0])) return false;
        Object.assign(rect, { left: 0, top: 0, right: width[0], bottom: height[0] });
        return true;
      }),
    ClientToScreen: (win, point) =>
      guarded(() => {
        const x = [0];
        const y = [0];
        if (!XTranslateCoordinates(dpy, win, root, point.x, point.y, x, y, [0])) return false;
        Object.assign(point, { x: x[0], y: y[0] });
        return true;
      }),
    GetAsyncKeyState: (vk) => (isDown(vk) ? 0x8000 : 0),
    MapVirtualKeyW: () => 0,
    keybd_event: (vk, _scan, flags) => {
      const keycode = keycodeOf(keysymOf(vk));
      if (!keycode) return;
      const press = !(flags & KEYUP);
      // An overlay of the app has the keyboard: keys meant for the game would be typed into it.
      if (press && lent) return;
      if (!held && !(press && playerHolds())) return fake(keycode, press);
      held ??= holdBack();
      held.events.push({ at: Date.now(), keycode, press });
    },
    GetClipboardSequenceNumber: () => {
      readEvents();
      return clipboardCopies;
    },
    // Windows gives the repeat delay in 250 ms steps (0 to 3); X11's is rounded up to the next step.
    SystemParametersInfoW: (action, _param, out) => {
      const delay = [0];
      if (action !== SPI_GETKEYBOARDDELAY || !XkbGetAutoRepeatRate(dpy, 0x0100, delay, [0])) return false; // XkbUseCoreKbd
      out[0] = Math.min(3, Math.max(0, Math.ceil(delay[0] / 250) - 1));
      return true;
    },
  };
}

module.exports = { load, keysymOf };
