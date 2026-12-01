// Checks on the Windows launcher scripts in ../windows that can be made
// without Windows: file format, script hygiene, and the exact Node one-liners
// the scripts run. They do NOT prove the scripts work in cmd.exe.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../store.js';
import { createApp } from '../server.js';

const WIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'windows');
const scripts = readdirSync(WIN_DIR).filter(f => f.endsWith('.bat')).sort();
const read = name => readFileSync(path.join(WIN_DIR, name), 'latin1');
const lines = name => read(name).split('\r\n');

test('the expected Windows scripts exist', () => {
  assert.deepEqual(scripts, [
    'Allow phones and tablets.bat', 'Install autostart.bat', 'Remove autostart.bat',
    'Remove phone access.bat', 'Restore backup.bat', 'Start Pharma ERP.bat',
  ]);
});

for (const name of scripts) {
  test(`${name}: CRLF line endings and plain ASCII`, () => {
    const text = read(name);
    assert.ok(text.endsWith('\r\n'), 'must end with CRLF');
    assert.equal(text.replaceAll('\r\n', '').search(/[\r\n]/), -1, 'bare CR or LF found (cmd.exe needs CRLF)');
    assert.equal(text.search(/[^\x09\x0d\x0a\x20-\x7e]/), -1, 'non-ASCII or control character found');
  });

  test(`${name}: script hygiene`, () => {
    const all = lines(name);
    assert.equal(all[0], '@echo off');
    // Delayed expansion would mangle folder names containing "!".
    assert.ok(all.includes('setlocal EnableExtensions DisableDelayedExpansion'));
    assert.ok(!/EnableDelayedExpansion/i.test(all.filter(l => !l.startsWith('setlocal')).join('\n')));

    const labels = all.filter(l => /^:[A-Za-z_]/.test(l)).map(l => l.slice(1).trim().toLowerCase());
    assert.equal(new Set(labels).size, labels.length, 'duplicate label');
    for (const line of all) {
      for (const [, target] of line.matchAll(/\b(?:goto|call)\s+:?([A-Za-z_]+)\s*$/gi)) {
        assert.ok(labels.includes(target.toLowerCase()), `no label for "${line.trim()}"`);
      }
      // Messages and comments must not contain characters cmd.exe treats specially.
      if (/^echo\b/i.test(line)) assert.ok(!/[&|<>^]/.test(line), `special character in: ${line}`);
      if (/^rem\b/i.test(line)) assert.ok(!/[%&|<>^]/.test(line), `special character in: ${line}`);
      // No ( ... ) blocks: a folder name containing ")" would end the block early.
      assert.ok(!/\(\s*$/.test(line) && !/^\s*\)/.test(line), `parenthesised block in: ${line}`);
      // Every path is used inside double quotes (an odd number of quotes before it).
      for (const use of line.matchAll(/%(?:APP_DIR|DB_FILE|BACKUP_DIR|KEEP_DIR|NEW_FILE|LIST_FILE|LOG_FILE|OLD_LOG_FILE|SELF|PE_TARGET|ProgramFiles|PATH|TEMP)%|%~(?:dp|f)0/g)) {
        const quotesBefore = line.slice(0, use.index).split('"').length - 1;
        assert.equal(quotesBefore % 2, 1, `unquoted path in: ${line}`);
      }
    }
  });
}

test('all scripts agree on the port and the firewall rule name', () => {
  const setting = (name, key) => new RegExp(`^set "${key}=(.*)"$`, 'm').exec(read(name).replaceAll('\r', ''))?.[1];
  for (const name of ['Start Pharma ERP.bat', 'Allow phones and tablets.bat', 'Restore backup.bat']) {
    assert.equal(setting(name, 'PORT'), '3000', name);
  }
  const rule = setting('Allow phones and tablets.bat', 'RULE_NAME');
  assert.ok(rule);
  assert.equal(setting('Remove phone access.bat', 'RULE_NAME'), rule);
});

test('the start script runs the same command as "npm start" and pins the data location', () => {
  const start = read('Start Pharma ERP.bat');
  const npmStart = JSON.parse(readFileSync(path.join(WIN_DIR, '..', 'package.json'), 'utf8')).scripts.start;
  assert.equal(npmStart, 'node --disable-warning=ExperimentalWarning server.js');
  assert.ok(start.includes('\r\nnode --disable-warning=ExperimentalWarning "%APP_DIR%\\server.js" >"%LOG_FILE%" 2>&1\r\n'));
  assert.ok(start.includes('set "HOST=0.0.0.0"'));
  assert.ok(start.includes('set "DB_FILE=%APP_DIR%\\data.db"'));
  assert.ok(start.includes('set "BACKUP_DIR=%APP_DIR%\\backups"'));
});

test('the restore script looks for the backup names the server writes', () => {
  const pattern = /findstr \/R \/X \/C:"(data-[^"]+)"/.exec(read('Restore backup.bat'))[1];
  const todaysBackup = `data-${new Date().toISOString().slice(0, 10)}.db`; // as in server.js
  assert.match(todaysBackup, new RegExp(`^${pattern}$`));
  assert.doesNotMatch('data-2026-12-01.db-wal', new RegExp(`^${pattern}$`));
});

// ---- the Node one-liners inside "Start Pharma ERP.bat" --------------------
// Each is taken from the file exactly as written, so what is tested is what runs.
const snippets = [...read('Start Pharma ERP.bat').matchAll(/node -e "([^"]+)"/g)].map(m => m[1]);
const run = (code, env = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, ['-e', code], { env: { ...process.env, ...env } });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.on('close', status => resolve({ status, out }));
});
const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

test('start script one-liners are safe to pass through cmd.exe', () => {
  assert.equal(snippets.length, 4);
  // No characters that cmd.exe would act on even inside double quotes.
  for (const code of snippets) assert.ok(!/[%^!"\r\n]/.test(code), code);
});

test('version check accepts this Node (22.13 or newer)', async () => {
  const [versionCheck] = snippets;
  assert.match(versionCheck, /process\.versions\.node/);
  assert.equal((await run(versionCheck)).status, 0);
});

test('"already running?" check tells Pharma ERP, another program and a free port apart', async () => {
  const check = snippets.find(s => s.includes('fetch('));
  assert.equal((await run(check, { PORT: String(await freePort()) })).status, 2);

  const app = createApp(openStore());
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal((await run(check, { PORT: String(app.address().port) })).status, 0);
  } finally {
    await new Promise(resolve => app.close(resolve));
  }

  const other = http.createServer((req, res) => res.end('some other program'));
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal((await run(check, { PORT: String(other.address().port) })).status, 1);
  } finally {
    other.closeAllConnections();
    await new Promise(resolve => other.close(resolve));
  }
});

test('address list prints one "ip|adapter" line per network address', async () => {
  const list = snippets.find(s => s.includes('networkInterfaces'));
  const { status, out } = await run(list);
  assert.equal(status, 0);
  for (const line of out.split('\n').filter(Boolean)) assert.match(line, /^\d+\.\d+\.\d+\.\d+\|[A-Za-z0-9 ._-]*$/);
});

test('browser helper waits until the port answers', async () => {
  const wait = snippets.find(s => s.includes('setTimeout'));
  const port = await freePort();
  const waiting = run(wait, { PORT: String(port) });
  await new Promise(resolve => setTimeout(resolve, 700)); // the first tries fail
  const late = net.createServer(socket => socket.destroy());
  await new Promise(resolve => late.listen(port, '127.0.0.1', resolve));
  try {
    assert.equal((await waiting).status, 0);
  } finally {
    await new Promise(resolve => late.close(resolve));
  }
});
