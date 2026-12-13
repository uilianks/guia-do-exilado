'use strict';
// Fractions of the game window's inside (fx/fy 0..1), so it lands next to the game's panels at any resolution.
const { screen } = require('electron');
const { gameClientRect } = require('../app/win32.cjs');

// e.g. 'top-right' puts the overlay's top right corner at (fx, fy).
const ANCHORS = {
  'top-left': [0, 0],
  top: [0.5, 0],
  'top-right': [1, 0],
  left: [0, 0.5],
  center: [0.5, 0.5],
  right: [1, 0.5],
  'bottom-left': [0, 1],
  bottom: [0.5, 1],
  'bottom-right': [1, 1],
};

function placementRect(game, size, opts, area) {
  const [ax, ay] = ANCHORS[opts.anchor] || ANCHORS['top-left'];
  const fx = Number.isFinite(opts.fx) ? opts.fx : 0;
  const fy = Number.isFinite(opts.fy) ? opts.fy : 0;
  const width = Math.round(size.width);
  // Taller than the screen: the overlay scrolls inside instead of running off the bottom.
  const height = Math.min(Math.round(size.height), area.height);
  const x0 = game.x + game.width * fx - width * ax;
  const y0 = game.y + game.height * fy - height * ay;
  const x = Math.round(Math.max(area.x, Math.min(x0, area.x + area.width - width)));
  const y = Math.round(Math.max(area.y, Math.min(y0, area.y + area.height - height)));
  return { x, y, width, height };
}

// In DIP, or null without the game window.
function gameBounds() {
  const px = gameClientRect();
  if (!px) return null;
  try {
    return screen.screenToDipRect(null, px);
  } catch {
    // Windows-only call. X11 has one scale for the whole screen, so the conversion is a plain division.
    const scale = screen.getPrimaryDisplay().scaleFactor || 1;
    return { x: px.x / scale, y: px.y / scale, width: px.width / scale, height: px.height / scale };
  }
}

// Returns true when the game window was found (false = placed on the screen under the mouse).
function placeOnGame(win, opts = {}) {
  if (!win || win.isDestroyed()) return false;
  const cur = win.getBounds();
  const size = { width: opts.width ?? cur.width, height: opts.height ?? cur.height };
  const game = gameBounds();
  const display = game ? screen.getDisplayMatching(game) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const ref = game || display.bounds;
  win.setBounds(placementRect(ref, size, opts, display.bounds));
  return !!game;
}

Object.assign(exports, { placeOnGame, gameBounds });
