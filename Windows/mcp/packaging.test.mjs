import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { createPackage } = require('@electron/asar');
const electron = require('electron');

test('Electron RUN_AS_NODE executes linked ASAR entry and leaves imports silent', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'beanpod-asar-entry-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source');
  for (const directory of ['mcp', 'library']) await fs.mkdir(path.join(source, directory), { recursive: true });
  await fs.copyFile(fileURLToPath(new URL('./index.mjs', import.meta.url)), path.join(source, 'mcp/index.mjs'));
  await fs.copyFile(fileURLToPath(new URL('../library/index.mjs', import.meta.url)), path.join(source, 'library/index.mjs'));
  await fs.copyFile(fileURLToPath(new URL('../library/sharing.mjs', import.meta.url)), path.join(source, 'library/sharing.mjs'));
  await fs.writeFile(path.join(source, 'import.mjs'), "import './mcp/index.mjs';\n");
  const archive = path.join(temporary, 'app.asar');
  await createPackage(source, archive);
  const linked = path.join(temporary, 'linked');
  await fs.symlink(temporary, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const execute = args => new Promise((resolve, reject) => {
    const child = spawn(electron, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data);
    child.stderr.on('data', data => stderr += data);
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  for (const archivePath of [archive, path.join(linked, 'app.asar')]) {
    const result = await execute([path.join(archivePath, 'mcp/index.mjs'), '--help']);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /BeanPod Windows CLI/);
    assert.equal(result.stderr, '');
    const imported = await execute([path.join(archivePath, 'import.mjs')]);
    assert.deepEqual(imported, { code: 0, stdout: '', stderr: '' });
  }
});
