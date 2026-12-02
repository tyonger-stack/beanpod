#!/usr/bin/env node
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--list-devices')) { console.log('Available devices:'); process.exit(0); }
const root = process.env.BEANPOD_REWRITE_FIXTURE;
const control = JSON.parse(readFileSync(path.join(root, 'control.json'), 'utf8'));
const file = args[args.indexOf('-f') + 1];
const prompt = readFileSync(file, 'utf8');
let previous = [];
try { previous = readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch {}
const call = { scenario: control.scenario, event: 'start', date: new Date().toISOString(), args, prompt, bytes: Buffer.byteLength(prompt), pid: process.pid };
const log = event => appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify({ ...call, ...event }) + '\n');
log({});
if (control.failFirst && !previous.some(row => row.scenario === control.scenario)) {
  log({ event: 'context-error' });
  console.error('main: prompt is too long (12345 tokens, max 9876)');
  process.exit(1);
}
if (control.failure) { log({ event: 'runtime-error' }); console.error('failed to load model: fixture unavailable'); process.exit(1); }
await new Promise(resolve => setTimeout(resolve, control.delay || 60));
const facts = [...new Set(prompt.match(/【事实\d{3}】[^。]+。/g) || [])];
const extraction = args[args.indexOf('-n') + 1] === '2048';
const output = extraction ? (facts.join('\n') || '片段包含项目讨论，负责人按约定执行。') : '各位同事：\n' + (facts.join('\n') || '请于周五交付。') + '\n请保留上述负责人、日期和数字。谢谢。';
log({ event: 'complete', extraction, output });
console.error('common_perf_print:    sampling time = 1.00 ms / 24 tokens');
console.error(`common_perf_print: eval time = 10 ms / ${control.outputLimit ? Number(args[args.indexOf('-n') + 1]) - 1 : 5} runs (2 ms per token, 500 tokens per second)`);
console.log(output + ' [end of text]');
