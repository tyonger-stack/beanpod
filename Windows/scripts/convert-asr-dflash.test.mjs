import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { convertAsrDraft } from './convert-asr-dflash.mjs';

function uint(value, bytes) {
  const result = Buffer.alloc(bytes);
  if (bytes === 8) result.writeBigUInt64LE(BigInt(value));
  else result.writeUInt32LE(value);
  return result;
}

function text(value) {
  const bytes = Buffer.from(value);
  return Buffer.concat([uint(bytes.length, 8), bytes]);
}

function field(name, type, value) {
  return Buffer.concat([text(name), uint(type, 4), type === 8 ? text(value) : uint(value, 4)]);
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'beanpod-draft-converter-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const options = Object.fromEntries(['target', 'config', 'weights', 'output'].map(key => [key, join(directory, key)]));
  const config = {
    architectures: ['DFlashDraftModel'], sample_from_anchor: false, sliding_window_non_causal: false,
    aux_hidden_state_layer_ids: [2, 14, 25], block_size: 8, mask_token_id: 151705, draft_vocab_size: 48000,
    transformer_layer_config: {
      model_type: 'qwen3', hidden_size: 1024, num_hidden_layers: 5, head_dim: 128,
      num_attention_heads: 16, num_key_value_heads: 8, vocab_size: 151936,
      intermediate_size: 3072, max_position_embeddings: 65536,
      rope_parameters: { rope_theta: 1000000 }, rms_norm_eps: 0.000001,
    },
  };
  const tokens = Buffer.concat([text('tokenizer.ggml.tokens'), uint(9, 4), uint(8, 4), uint(151936, 8), Buffer.alloc(151936 * 8)]);
  await writeFile(options.target, Buffer.concat([
    Buffer.from('GGUF'), uint(3, 4), uint(0, 8), uint(4, 8),
    field('general.architecture', 8, 'qwen3vl'),
    field('qwen3vl.embedding_length', 4, 1024),
    field('qwen3vl.block_count', 4, 28), tokens,
  ]));
  await writeFile(options.config, JSON.stringify(config));
  await writeFile(options.weights, Buffer.concat([uint(2, 8), Buffer.from('{}')]));
  await writeFile(options.output, 'previous verified model');
  return { options, config, directory };
}

test('a pre-cancelled conversion preserves the existing model', async t => {
  const { options, directory } = await fixture(t);
  const signal = AbortSignal.abort(new Error('cancel conversion'));
  await assert.rejects(convertAsrDraft({ ...options, signal }), /cancel conversion/);
  assert.equal(await readFile(options.output, 'utf8'), 'previous verified model');
  assert.equal((await readdir(directory)).filter(name => name.endsWith('.tmp')).length, 0);
});

test('a 1.7B draft cannot be prepared for a 0.6B target', async t => {
  const { options, config } = await fixture(t);
  config.transformer_layer_config.hidden_size = 2048;
  config.transformer_layer_config.intermediate_size = 6144;
  await writeFile(options.config, JSON.stringify(config));
  await assert.rejects(convertAsrDraft(options), /主模型与草稿模型不匹配/);
  assert.equal(await readFile(options.output, 'utf8'), 'previous verified model');
});

test('missing draft tensors fail before replacing a verified model', async t => {
  const { options, directory } = await fixture(t);
  await assert.rejects(convertAsrDraft(options), /草稿权重缺失或尺寸不匹配/);
  assert.equal(await readFile(options.output, 'utf8'), 'previous verified model');
  assert.equal((await readdir(directory)).filter(name => name.endsWith('.tmp')).length, 0);
});

test('a truncated safetensors header is rejected', async t => {
  const { options } = await fixture(t);
  await writeFile(options.weights, uint(1000, 8));
  await assert.rejects(convertAsrDraft(options), /模型文件不完整/);
});

test('output cannot overwrite any input model', async t => {
  const { options } = await fixture(t);
  for (const output of [options.target, options.weights, options.config]) {
    await assert.rejects(convertAsrDraft({ ...options, output }), /输出路径不能覆盖/);
  }
});

test('unsupported causal semantics are rejected', async t => {
  const { options, config } = await fixture(t);
  config.sliding_window_non_causal = true;
  await writeFile(options.config, JSON.stringify(config));
  await assert.rejects(convertAsrDraft(options), /草稿配置不属于支持/);
});
