// node tests/run-all.mjs : runs both suites at the same time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'time-tracker-'));
const run = (name, ...args) => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(here, name), ...args], { timeout: 120_000 });
  let out = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
  p.on('close', (code) => {
    console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${name} (${(out.match(/^PASS/gm) || []).length} checks)`);
    if (code !== 0) console.log(out.split('\n').filter((l) => !l.startsWith('PASS')).join('\n'));
    done(code === 0);
  });
});
const results = await Promise.all([run('unit.mjs'), run('e2e.mjs', tmp)]);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.log('left behind:', tmp); }
process.exit(results.every(Boolean) ? 0 : 1);
