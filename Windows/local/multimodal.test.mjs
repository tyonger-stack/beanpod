import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMultimodalOutput } from './multimodal.mjs';
test('Qwen ASR returns only text inside model transcription tags',()=>{assert.equal(cleanMultimodalOutput('language Chinese<asr_text>明天下午三点开会。<|im_end|></asr_text>extra','qwen-asr'),'明天下午三点开会。');assert.throws(()=>cleanMultimodalOutput('Running in chat mode','qwen-asr'));});
test('Gemma exposes final answer and excludes internal thought channel',()=>{assert.equal(cleanMultimodalOutput('<|channel>thought\nreasoning text<channel|>会议正文','gemma-asr'),'会议正文');assert.throws(()=>cleanMultimodalOutput('Running in chat mode','gemma-asr'));});
