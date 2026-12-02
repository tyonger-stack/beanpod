import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runCLI, stopLocalCLIs, runLlama, verifyLlamaCompletion } from './cli.mjs';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFile(file) {
  for (let i = 0; i < 100; i++) {
    try {
      const pid = Number(await readFile(file, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(10);
  }
  throw new Error('child did not publish its PID');
}
async function expectExited(pid) { for (let i=0;i<100;i++) { try { process.kill(pid,0); } catch(error) { if(error.code==='ESRCH')return; throw error; } await delay(10); } throw new Error('child remains alive'); }
test('managed local command returns stdout only after successful exit and rejects failed output',async()=>{
 assert.equal((await runCLI(process.execPath,['-e','process.stdout.write("generated output")'])).trim(),'generated output');
 await assert.rejects(runCLI(process.execPath,['-e','console.log("misleading output");process.exit(7)']));
});
test('user cancellation terminates a real running local provider child',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'beanpod-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'pid');
 const controller=new AbortController();
 const running=runCLI(process.execPath,['-e',`require('fs').writeFileSync(${JSON.stringify(file)},String(process.pid));setInterval(()=>{},1000)`],{signal:controller.signal});
 const rejected=assert.rejects(running);const pid=await waitFile(file);controller.abort();await rejected;await expectExited(pid);
});
test('app shutdown cancels real active provider and timeout rejects stalled provider',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'beanpod-cli-stop-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'pid');
 const running=runCLI(process.execPath,['-e',`require('fs').writeFileSync(${JSON.stringify(file)},String(process.pid));setInterval(()=>{},1000)`]);
 const rejected=assert.rejects(running);const pid=await waitFile(file);stopLocalCLIs();await rejected;await expectExited(pid);
 await assert.rejects(runCLI(process.execPath,['-e','setInterval(()=>{},1000)'],{timeoutSeconds:0.05}));
});

const perf = runs => `common_perf_print: eval time = 10 ms / ${runs} runs (2 ms per token, 500 tokens per second)\n`;
test('completion proof requires terminal EOS and eval count below the cap', () => {
 assert.doesNotThrow(() => verifyLlamaCompletion('body [end of text]\n\n', perf(5), 64));
 for (const [output, stderr] of [
  ['body', perf(5)], ['body [end of text]\n', perf(63)],
  ['literal [end of text] in the body', perf(5)], ['body [end of text]\n', 'sampling time = 1 ms / 2 tokens'],
  ['body [end of text]\n', 'prompt eval time = 1 ms / 2 runs'],
 ]) assert.throws(() => verifyLlamaCompletion(output, stderr, 64), { code: 'OUTPUT_LIMIT' });
 for (const diagnostic of ['main: context full and context shift is disabled => stopping', 'main: prompt is too long (100 tokens, max 10)', '<<input too long: skipped 44 tokens>>']) {
  assert.throws(() => verifyLlamaCompletion('partial [end of text]\n', diagnostic + '\n' + perf(5), 64), { code: 'CONTEXT_OVERFLOW' });
 }
});
test('rewrite invocation requests 16K nonshifting context and preserves literal body markers', async t => {
 const dir = await mkdtemp(path.join(os.tmpdir(), 'beanpod-completion-'));
 t.after(() => rm(dir, { recursive: true, force: true }));
 const executable = path.join(dir, 'fixture.mjs');
 const modelPath = path.join(dir, 'model.gguf');
 const trace = path.join(dir, 'args.json');
 await writeFile(modelPath, 'fixture');
 await writeFile(executable, `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';\nif(process.argv.includes('--list-devices')) process.exit(0);\nwriteFileSync(${JSON.stringify(trace)},JSON.stringify(process.argv.slice(2)));\nprocess.stderr.write(${JSON.stringify(perf(5))});\nprocess.stdout.write('literal [end of text] body [end of text]\\n');\n`);
 await chmod(executable, 0o755);
 const config = { executable, modelPath, runtimeMode: 'cpu' };
 assert.equal(await runLlama(config, [{ role: 'user', content: 'rewrite' }], { maxTokens: 2048 }), 'literal [end of text] body');
 let args = JSON.parse(await readFile(trace, 'utf8'));
 assert.equal(args[args.indexOf('-c') + 1], '16384');
 assert.equal(args[args.indexOf('-n') + 1], '2048');
 assert.ok(args.includes('--no-context-shift') && args.includes('--perf'));
 await runLlama(config, [{ role: 'user', content: 'ordinary' }]);
 args = JSON.parse(await readFile(trace, 'utf8'));
 assert.equal(args[args.indexOf('-c') + 1], '8192');
 assert.ok(!args.includes('--no-context-shift') && !args.includes('--perf'));
});
