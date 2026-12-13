// Usage: npm run test:log-paths
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { findClientLogs, rankClientLogs, steamLibraries } = require('../main/src/host-files/poe-paths.cjs');
const { LogWatcher, parseLine } = require('../main/src/host-files/log-watcher.cjs');

let checked = 0;
let errors = 0;
const test = async (name, fn) => {
  checked++;
  try {
    await fn();
  } catch (err) {
    errors++;
    console.error(`FALHOU: ${name}\n  ${err.message}`);
  }
};

const A = path.join('C:\\', 'Games', 'Path of Exile 2', 'logs');
const B = path.join('D:\\', 'SteamLibrary', 'steamapps', 'common', 'Path of Exile 2', 'logs');
const entry = (dir, name, mtime) => ({ file: path.join(dir, name), mtime, size: 1 });
const names = (list) => list.map((f) => f.file);

test('same folder, same time: Client.txt comes first', () => {
  const out = rankClientLogs([entry(A, 'LatestClient.txt', 1000), entry(A, 'Client.txt', 1000)]);
  assert.deepEqual(names(out), [path.join(A, 'Client.txt'), path.join(A, 'LatestClient.txt')]);
});

test('same folder: Client.txt wins even when LatestClient.txt is a bit newer', () => {
  const out = rankClientLogs([entry(A, 'LatestClient.txt', 2000), entry(A, 'Client.txt', 1990)]);
  assert.equal(out[0].file, path.join(A, 'Client.txt'));
});

const DAY = 24 * 60 * 60 * 1000;

test('same folder: a Client.txt left over for more than a day loses to the live LatestClient.txt', () => {
  const out = rankClientLogs([entry(A, 'Client.txt', 0), entry(A, 'LatestClient.txt', DAY + 1)]);
  assert.equal(out[0].file, path.join(A, 'LatestClient.txt'));
});

test('same folder: exactly one day older still keeps Client.txt first', () => {
  const out = rankClientLogs([entry(A, 'Client.txt', 0), entry(A, 'LatestClient.txt', DAY)]);
  assert.equal(out[0].file, path.join(A, 'Client.txt'));
});

test('only LatestClient.txt: it is still used as a fallback', () => {
  const out = rankClientLogs([entry(A, 'LatestClient.txt', 1000)]);
  assert.equal(out[0].file, path.join(A, 'LatestClient.txt'));
});

test('two installs: the folder with the newest activity wins, then Client.txt inside it', () => {
  const out = rankClientLogs([
    entry(A, 'Client.txt', 500),
    entry(B, 'LatestClient.txt', 3000),
    entry(B, 'Client.txt', 3000),
  ]);
  assert.deepEqual(names(out), [path.join(B, 'Client.txt'), path.join(B, 'LatestClient.txt'), path.join(A, 'Client.txt')]);
});

test('an install with only LatestClient.txt still wins when it is the most recent', () => {
  const out = rankClientLogs([entry(A, 'Client.txt', 500), entry(B, 'LatestClient.txt', 3000)]);
  assert.equal(out[0].file, path.join(B, 'LatestClient.txt'));
});

test('ranking does not change the list it receives', () => {
  const list = [entry(A, 'LatestClient.txt', 1000), entry(A, 'Client.txt', 1000)];
  const before = names(list);
  rankClientLogs(list);
  assert.deepEqual(names(list), before);
});

await test('real files on disk: Client.txt is picked over LatestClient.txt in the same logs folder', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-logs-'));
  try {
    const logs = path.join(root, 'logs');
    fs.mkdirSync(logs);
    const latest = path.join(logs, 'LatestClient.txt');
    const client = path.join(logs, 'Client.txt');
    fs.writeFileSync(client, 'old session\n');
    fs.writeFileSync(latest, 'new session\n');
    const when = new Date();
    fs.utimesSync(client, when, when);
    fs.utimesSync(latest, when, when);
    const found = await findClientLogs([root]);
    assert.equal(found.length, 2);
    assert.equal(found[0].file, client);
    fs.rmSync(client);
    assert.equal((await findClientLogs([root]))[0].file, latest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await test('Linux: Steam libraries come from libraryfolders.vdf, each one once even through a link', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gde-steam-')));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    const steam = path.join(root, 'Steam');
    const second = path.join(root, 'second');
    // ~/.steam/steam is a link like this one.
    const link = path.join(root, 'link');
    fs.mkdirSync(path.join(steam, 'steamapps'), { recursive: true });
    fs.mkdirSync(path.join(second, 'steamapps'), { recursive: true });
    fs.symlinkSync(steam, link, 'junction');
    const entry = (i, dir) => `\t"${i}"\n\t{\n\t\t"path"\t\t${JSON.stringify(dir)}\n\t}\n`;
    fs.writeFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n${entry(0, steam)}${entry(1, second)}}\n`);
    assert.deepEqual(await steamLibraries([], [steam, link, path.join(root, 'missing')]), [steam, second]);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AREA = (id) => `2026/12/09 10:00:00 1 2 [INFO Client 3] Generating level 5 area "${id}" with seed 1`;

await test('log watcher: history on start, then live lines', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-watch-'));
  const file = path.join(root, 'Client.txt');
  fs.writeFileSync(file, AREA('g1_1') + '\n');
  const events = [];
  const w = new LogWatcher((ev) => events.push(ev));
  try {
    w.start(file);
    await sleep(100);
    assert.deepEqual(events.map((e) => [e.type, e.areaId ?? e.ok, e.initial ?? null]), [['status', true, null], ['area', 'g1_1', true]]);
    fs.appendFileSync(file, AREA('g1_2') + '\n');
    await w.poll();
    assert.deepEqual(events.at(-1).areaId, 'g1_2');
    assert.equal(events.at(-1).initial, false);
  } finally {
    w.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

await test('log watcher: a passing read error is not reported; a lasting one is, and so is the recovery', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-watch-'));
  const file = path.join(root, 'Client.txt');
  fs.writeFileSync(file, AREA('g1_1') + '\n');
  const events = [];
  const w = new LogWatcher((ev) => events.push(ev));
  const realOpen = fs.promises.open;
  let failing = 0;
  fs.promises.open = (...args) => (failing-- > 0 ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })) : realOpen(...args));
  try {
    w.start(file);
    await sleep(100);
    w.stop();
    events.length = 0;
    w.file = file;
    fs.appendFileSync(file, AREA('g1_2') + '\n');
    failing = 1;
    await w.poll();
    await w.poll();
    assert.ok(!events.some((e) => e.type === 'status'), 'one EBUSY must not report an error');
    assert.equal(events.at(-1).areaId, 'g1_2');
    events.length = 0;
    fs.appendFileSync(file, AREA('g1_3') + '\n');
    failing = 6;
    for (let i = 0; i < 6; i++) await w.poll();
    assert.deepEqual(events.map((e) => [e.type, e.ok, e.error]), [['status', false, 'EBUSY']]);
    await w.poll();
    assert.deepEqual(events.slice(1).map((e) => e.type), ['area', 'status']);
    assert.equal(events.at(-1).ok, true);
  } finally {
    fs.promises.open = realOpen;
    w.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const LINE = (text) => `2026/12/10 10:00:00 1 2 [INFO Client 3] : ${text}`;

test('level-up line in every game language', () => {
  const cases = [
    ['Zahduk (Witch) is now level 12', 12, 'Witch'],
    ['Zahduk (Bruxa) chegou ao nível 12', 12, 'Bruxa'],
    ['Zahduk (Bruja) es ahora nivel 12', 12, 'Bruja'],
    ['Zahduk (Hexe) ist jetzt Stufe 12', 12, 'Hexe'],
    ['Zahduk (Sorcière) vient de passer au niveau 12.', 12, 'Sorcière'],
    ['Zahduk (Ведьма) достигает 12 уровня', 12, 'Ведьма'],
  ];
  for (const [text, level, cls] of cases) {
    const ev = parseLine(LINE(text));
    assert.equal(ev?.type, 'level', text);
    assert.equal(ev.level, level, text);
    assert.equal(ev.className, cls, text);
    assert.equal(ev.character, 'Zahduk', text);
  }
});

test('a chat message quoting the level-up text is not a level-up', () => {
  assert.equal(parseLine('2026/12/10 10:00:00 1 2 [INFO Client 3] #Fulano: Zahduk (Bruxa) chegou ao nível 99'), null);
});

test('death line in English and Portuguese (same format as the game log)', () => {
  for (const text of ['Zahduk has been slain.', 'Zahduk morreu.']) {
    const ev = parseLine(LINE(text));
    assert.equal(ev?.type, 'death', text);
    assert.equal(ev.character, text.split(' ')[0], text);
  }
});

test('a chat message ending in the death text is not a death', () => {
  assert.equal(parseLine(LINE('#Fulano: o chefe morreu.')), null);
  assert.equal(parseLine(LINE('@From Fulano: you has been slain.')), null);
});

test('a chat message typing a whole system line counts as nothing', () => {
  const chat = (text) => `2026/12/10 10:00:00 1 2 [INFO Client 3] #Fulano: ${text}`;
  assert.equal(parseLine(chat('] Generating level 40 area "G3_town" with seed 1')), null);
  assert.equal(parseLine(chat('[DEBUG Client 9] Generating level 40 area "G3_town"')), null);
  assert.equal(parseLine(chat('] : Zahduk (Monk) is now level 90')), null);
  assert.equal(parseLine(chat('] : Zahduk has been slain.')), null);
  assert.equal(parseLine('2026/12/10 10:00:00 1 2 [DEBUG Client 3] Generating level 40 area "G3_town" with seed 1')?.areaId, 'g3_town');
});

await test('Portuguese client in D:\\Jogos: the log is found and the level is read', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gde-pt-'));
  const game = path.join(root, 'Jogos', 'Path of Exile 2');
  fs.mkdirSync(path.join(game, 'logs'), { recursive: true });
  const file = path.join(game, 'logs', 'Client.txt');
  fs.writeFileSync(file, [AREA('g1_1'), LINE('Zahduk (Bruxa) chegou ao nível 2'), AREA('g1_2'), LINE('Zahduk (Bruxa) chegou ao nível 3')].join('\n') + '\n');
  const events = [];
  const w = new LogWatcher((ev) => events.push(ev));
  try {
    const found = await findClientLogs([game]);
    assert.equal(found[0]?.file, file);
    w.start(found[0].file);
    await sleep(100);
    const levels = events.filter((e) => e.type === 'level').map((e) => e.level);
    assert.equal(levels.at(-1), 3);
    fs.appendFileSync(file, LINE('Zahduk (Bruxa) chegou ao nível 4') + '\n');
    await w.poll();
    assert.equal(events.at(-1).level, 4);
  } finally {
    w.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

console.log(errors ? `\n${errors} de ${checked} testes falharam.` : `log do jogo: ${checked} testes OK`);
process.exit(errors ? 1 : 0);
