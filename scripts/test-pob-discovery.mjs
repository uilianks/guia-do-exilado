// Usage: npm run test:pob-discovery
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { discoverPobInstallations, validatePobPath } = require('../main/src/pob/pob-discovery.cjs');

let checked = 0;
let errors = 0;
const test = (name, fn) => {
  checked++;
  try {
    fn();
  } catch (err) {
    errors++;
    console.error(`FALHOU: ${name}\n  ${err.message}`);
  }
};

// The rules of each system are tested on whatever system this runs.
const realPlatform = process.platform;
const on = (platform, fn) => {
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform });
  }
};

// Every file validatePobPath asks for, except lua51.dll.
function fakePob(home) {
  const dir = path.join(home, 'Documentos', 'PathOfBuildingCommunity-PoE2-Portable');
  for (const file of ['Launch.lua', 'Modules/Main.lua', 'Modules/Build.lua', 'Data/ModItem.lua', 'lua/xml.lua']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), '');
  }
  return dir;
}

const withHome = (fn) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-pob-'));
  try {
    fn(home, fakePob(home));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
};

test('Linux: a portable PoB2 in a home folder with a translated name is found, with the system LuaJIT in place of lua51.dll', () =>
  withHome((home, pob) => {
    const found = on('linux', () => discoverPobInstallations('', { USERPROFILE: home }));
    assert.equal(found.selected?.path, pob);
    assert.equal(on('linux', () => validatePobPath(pob)).luaDll, 'libluajit-5.1.so.2');
  }));

test('Windows: the same folder is refused until lua51.dll is there', () =>
  withHome((_home, pob) => {
    assert.deepEqual(on('win32', () => validatePobPath(pob)).details?.missing, ['lua51.dll']);
    fs.writeFileSync(path.join(pob, 'lua51.dll'), '');
    assert.equal(on('win32', () => validatePobPath(pob)).luaDll, path.join(pob, 'lua51.dll'));
  }));

test('headless wrapper: the lua-utf8 stand-in keeps whole characters', () => {
  const wrapper = fs.readFileSync(path.join(import.meta.dirname, '..', 'main', 'src', 'pob', 'lua', 'pob_headless_wrapper.lua'), 'utf8');
  const block = /-- utf8 stand-in: begin([\s\S]*?)-- utf8 stand-in: end/.exec(wrapper)?.[1];
  assert.ok(block, 'bloco "utf8 stand-in" não achado em pob_headless_wrapper.lua');
  const lua = `local l_require = require ${block}
    local u = require("lua-utf8")
    assert(u.reverse("aé€") == "€éa")
    assert(u.sub("€12", 2) == "12" and u.sub("a€b", 2, 2) == "€" and u.sub("abc", -2) == "bc" and u.sub("abc", 3, 2) == "")
    assert(u.find("1,234", ",", 1, true) == 2 and u.gsub("1.5", "%.", ",") == "1,5")`;
  // Run on the same library the app loads on Linux; other systems use PoB's own lua-utf8.dll.
  let lib;
  try {
    lib = require('koffi').load('libluajit-5.1.so.2');
  } catch {
    return console.log('LuaJIT do sistema não encontrado: teste do substituto do lua-utf8 pulado.');
  }
  const L = lib.func('void* luaL_newstate()')();
  lib.func('void luaL_openlibs(void* L)')(L);
  const failed = lib.func('int luaL_loadstring(void* L, const char* s)')(L, lua) || lib.func('int lua_pcall(void* L, int nargs, int nresults, int errfunc)')(L, 0, 0, 0);
  assert.ok(!failed, String(failed && lib.func('const char* lua_tolstring(void* L, int idx, void* len)')(L, -1, null)));
});

console.log(errors ? `\n${errors} de ${checked} testes falharam.` : `pasta do PoB2: ${checked} testes OK`);
process.exit(errors ? 1 : 0);
