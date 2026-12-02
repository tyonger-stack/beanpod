import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ALIGNMENT = 32;
const MAX_HEADER = 32 * 1024 * 1024;
const CHUNK_SIZE = 4 * 1024 * 1024;
const SCALAR_BYTES = [1, 1, 2, 2, 4, 4, 4, 1, null, null, 8, 8, 8];
const LAYER_NAMES = {
  'input_layernorm.weight': 'attn_norm.weight',
  'self_attn.q_proj.weight': 'attn_q.weight',
  'self_attn.k_proj.weight': 'attn_k.weight',
  'self_attn.v_proj.weight': 'attn_v.weight',
  'self_attn.o_proj.weight': 'attn_output.weight',
  'self_attn.q_norm.weight': 'attn_q_norm.weight',
  'self_attn.k_norm.weight': 'attn_k_norm.weight',
  'post_attention_layernorm.weight': 'ffn_norm.weight',
  'mlp.gate_proj.weight': 'ffn_gate.weight',
  'mlp.down_proj.weight': 'ffn_down.weight',
  'mlp.up_proj.weight': 'ffn_up.weight',
};
const SHARED_NAMES = {
  'fc.weight': 'fc.weight',
  'hidden_norm.weight': 'enc.output_norm.weight',
  'norm.weight': 'output_norm.weight',
  'lm_head.weight': 'output.weight',
  d2t: 'd2t',
};

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function u64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

function string(value) {
  const buffer = Buffer.from(value, 'utf8');
  return Buffer.concat([u64(buffer.length), buffer]);
}

function metadata(key, type, value) {
  let encoded;
  if (type === 8) encoded = string(value);
  else if (type === 7) encoded = Buffer.from([Number(value)]);
  else if (type === 6) {
    encoded = Buffer.alloc(4);
    encoded.writeFloatLE(value);
  } else if (type === 9) encoded = Buffer.concat([u32(4), u64(value.length), ...value.map(u32)]);
  else encoded = u32(value);
  return Buffer.concat([string(key), u32(type), encoded]);
}

async function readExactly(file, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('模型文件不完整，请重新下载');
    offset += bytesRead;
  }
  return buffer;
}

async function targetMetadata(path) {
  const file = await open(path, 'r');
  try {
    const size = (await file.stat()).size;
    const buffer = await readExactly(file, Math.min(MAX_HEADER, size), 0);
    if (buffer.toString('ascii', 0, 4) !== 'GGUF' || buffer.readUInt32LE(4) !== 3) {
      throw new Error('主模型必须为 GGUF v3');
    }
    let offset = 24;
    function integer64() {
      const value = Number(buffer.readBigUInt64LE(offset));
      offset += 8;
      if (!Number.isSafeInteger(value)) throw new Error('GGUF 元数据超出范围');
      return value;
    }
    function readString() {
      const length = integer64();
      const end = offset + length;
      if (end > buffer.length) throw new Error('GGUF 元数据过大或文件不完整');
      const value = buffer.toString('utf8', offset, end);
      offset = end;
      return value;
    }
    function skipValue(type) {
      if (type === 8) {
        const length = integer64();
        offset += length;
      } else if (type === 9) {
        const itemType = buffer.readUInt32LE(offset);
        offset += 4;
        const count = integer64();
        if (itemType === 9 || count > 1_000_000) throw new Error('不支持的 GGUF 元数据数组');
        if (SCALAR_BYTES[itemType]) offset += count * SCALAR_BYTES[itemType];
        else for (let index = 0; index < count; index++) skipValue(itemType);
      } else if (SCALAR_BYTES[type]) offset += SCALAR_BYTES[type];
      else throw new Error(`不支持的 GGUF 元数据类型 ${type}`);
      if (offset > buffer.length) throw new Error('GGUF 元数据过大或文件不完整');
    }
    const values = new Map();
    const tokenizer = [];
    const count = Number(buffer.readBigUInt64LE(16));
    if (count > 100_000) throw new Error('GGUF 元数据数量超出范围');
    for (let index = 0; index < count; index++) {
      const start = offset;
      const key = readString();
      const type = buffer.readUInt32LE(offset);
      offset += 4;
      const valueStart = offset;
      skipValue(type);
      if (type === 4) values.set(key, buffer.readUInt32LE(valueStart));
      if (type === 8) values.set(key, buffer.toString('utf8', valueStart + 8, offset));
      if (key === 'tokenizer.ggml.tokens') values.set('vocab_size', Number(buffer.readBigUInt64LE(valueStart + 4)));
      if (key.startsWith('tokenizer.') && key !== 'tokenizer.ggml.mask_token_id') tokenizer.push(buffer.subarray(start, offset));
    }
    return { values, tokenizer };
  } finally {
    await file.close();
  }
}

function makeMetadata(config, target) {
  const layer = config.transformer_layer_config;
  const arch = target.values.get('general.architecture');
  if (config.architectures?.[0] !== 'DFlashDraftModel' || layer?.model_type !== 'qwen3'
      || config.sample_from_anchor !== false || config.sliding_window_non_causal !== false) {
    throw new Error('草稿配置不属于支持的 Qwen3-ASR DFlash 模型');
  }
  if (![1024, 2048].includes(layer.hidden_size) || layer.num_hidden_layers !== 5
      || layer.head_dim !== 128 || layer.num_attention_heads !== 16 || layer.num_key_value_heads !== 8
      || config.block_size !== 8 || config.mask_token_id !== 151705 || config.draft_vocab_size !== 48000
      || layer.vocab_size !== 151936 || layer.intermediate_size !== layer.hidden_size * 3
      || !Number.isFinite(layer.rope_parameters?.rope_theta ?? layer.rope_theta)
      || !Number.isFinite(layer.rms_norm_eps) || layer.rms_norm_eps <= 0) {
    throw new Error('草稿模型规格与已支持的 Qwen3-ASR 检查点不符');
  }
  if (arch !== 'qwen3vl' || target.values.get(`${arch}.embedding_length`) !== layer.hidden_size
      || target.values.get('vocab_size') !== layer.vocab_size) {
    throw new Error('主模型与草稿模型不匹配，请下载同一规格的 Qwen3-ASR 模型');
  }
  if (!config.aux_hidden_state_layer_ids?.length
      || config.aux_hidden_state_layer_ids.some(id => !Number.isInteger(id) || id < 0 || id >= target.values.get(`${arch}.block_count`))) {
    throw new Error('草稿模型引用的主模型层无效');
  }
  const items = [
    ['general.architecture', 8, 'dflash'],
    ['general.name', 8, `Qwen3-ASR-${layer.hidden_size === 2048 ? '1.7B' : '0.6B'}-DFlash`],
    ['general.file_type', 4, 1],
    ['general.alignment', 4, ALIGNMENT],
    ['dflash.context_length', 4, layer.max_position_embeddings],
    ['dflash.embedding_length', 4, layer.hidden_size],
    ['dflash.block_count', 4, layer.num_hidden_layers],
    ['dflash.feed_forward_length', 4, layer.intermediate_size],
    ['dflash.attention.head_count', 4, layer.num_attention_heads],
    ['dflash.attention.head_count_kv', 4, layer.num_key_value_heads],
    ['dflash.attention.key_length', 4, layer.head_dim],
    ['dflash.attention.value_length', 4, layer.head_dim],
    ['dflash.attention.layer_norm_rms_epsilon', 6, layer.rms_norm_eps],
    ['dflash.attention.causal', 7, true],
    ['dflash.rope.dimension_count', 4, layer.head_dim],
    ['dflash.rope.freq_base', 6, layer.rope_parameters?.rope_theta ?? layer.rope_theta],
    ['dflash.rope.dimension_sections', 9, [layer.head_dim / 2, 0, 0, 0]],
    ['dflash.block_size', 4, config.block_size],
    // Speculators IDs already index layer inputs, unlike the original DFlash export schema.
    ['dflash.target_layers', 9, config.aux_hidden_state_layer_ids],
    ['tokenizer.ggml.mask_token_id', 4, config.mask_token_id],
  ];
  return [...items.map(item => metadata(...item)), ...target.tokenizer];
}

function tensorName(name) {
  if (SHARED_NAMES[name]) return SHARED_NAMES[name];
  const match = /^layers\.(\d+)\.(.+)$/.exec(name);
  if (!match || !LAYER_NAMES[match[2]]) throw new Error(`不支持的草稿权重 ${name}`);
  return `blk.${match[1]}.${LAYER_NAMES[match[2]]}`;
}

function validateTensorShapes(header, config) {
  const layer = config.transformer_layer_config;
  const hidden = layer.hidden_size;
  const query = layer.head_dim * layer.num_attention_heads;
  const keyValue = layer.head_dim * layer.num_key_value_heads;
  const expected = {
    d2t: [config.draft_vocab_size],
    'fc.weight': [hidden, hidden * config.aux_hidden_state_layer_ids.length],
    'hidden_norm.weight': [hidden],
    'norm.weight': [hidden],
    'lm_head.weight': [config.draft_vocab_size, hidden],
  };
  const layerShapes = {
    'input_layernorm.weight': [hidden],
    'self_attn.q_proj.weight': [query, hidden],
    'self_attn.k_proj.weight': [keyValue, hidden],
    'self_attn.v_proj.weight': [keyValue, hidden],
    'self_attn.o_proj.weight': [hidden, query],
    'self_attn.q_norm.weight': [layer.head_dim],
    'self_attn.k_norm.weight': [layer.head_dim],
    'post_attention_layernorm.weight': [hidden],
    'mlp.gate_proj.weight': [layer.intermediate_size, hidden],
    'mlp.down_proj.weight': [hidden, layer.intermediate_size],
    'mlp.up_proj.weight': [layer.intermediate_size, hidden],
  };
  for (let index = 0; index < layer.num_hidden_layers; index++) {
    for (const [name, shape] of Object.entries(layerShapes)) expected[`layers.${index}.${name}`] = shape;
  }
  for (const [name, shape] of Object.entries(expected)) {
    if (JSON.stringify(header[name]?.shape) !== JSON.stringify(shape)) throw new Error(`草稿权重缺失或尺寸不匹配 ${name}`);
  }
}

function bf16ToHalf(bits) {
  const sign = bits & 0x8000;
  const exponent = (bits >>> 7) & 0xff;
  const fraction = bits & 0x7f;
  if (exponent === 255) return sign | 0x7c00 | (fraction ? 0x200 : 0);
  const halfExponent = exponent - 112;
  if (halfExponent >= 31) return sign | 0x7c00;
  if (halfExponent > 0) return sign | (halfExponent << 10) | (fraction << 3);
  if (halfExponent < -10) return sign;
  const significant = (0x80 | fraction) << 3;
  const shift = 1 - halfExponent;
  const quotient = significant >>> shift;
  const remainder = significant & ((1 << shift) - 1);
  const midpoint = 1 << (shift - 1);
  return sign | (quotient + Number(remainder > midpoint || (remainder === midpoint && (quotient & 1))));
}

/** Convert the pinned Speculators Qwen3-ASR DFlash checkpoint without a Python installation. */
export async function convertAsrDraft({ target, config, weights, output, signal }) {
  signal?.throwIfAborted();
  if ([target, config, weights].some(path => resolve(path) === resolve(output))) throw new Error('输出路径不能覆盖模型源文件');
  const configuration = JSON.parse(await readFile(config, 'utf8'));
  const fields = makeMetadata(configuration, await targetMetadata(target));
  const source = await open(weights, 'r');
  const temporary = `${output}.${randomUUID()}.tmp`;
  let destination;
  try {
    const headerLength = Number((await readExactly(source, 8, 0)).readBigUInt64LE());
    if (!Number.isSafeInteger(headerLength) || headerLength > MAX_HEADER) throw new Error('草稿权重头无效');
    const header = JSON.parse((await readExactly(source, headerLength, 8)).toString('utf8'));
    validateTensorShapes(header, configuration);
    const sourceSize = (await source.stat()).size;
    let tensorOffset = 0;
    const tensors = Object.entries(header).filter(([name]) => name !== '__metadata__' && name !== 't2d').map(([name, info]) => {
      const mappedName = tensorName(name);
      const isMap = name === 'd2t';
      const isNorm = info.shape.length === 1 && !isMap;
      if ((isMap && info.dtype !== 'I64') || (!isMap && info.dtype !== 'BF16')) throw new Error(`草稿权重类型无效 ${name}`);
      const elements = info.shape.reduce((size, dimension) => size * dimension, 1);
      const sourceBytes = elements * (isMap ? 8 : 2);
      if (!Number.isSafeInteger(elements) || elements <= 0 || info.data_offsets[1] - info.data_offsets[0] !== sourceBytes
          || info.data_offsets[0] < 0 || info.data_offsets[1] + 8 + headerLength > sourceSize) throw new Error(`草稿权重不完整 ${name}`);
      const type = isMap ? 27 : isNorm ? 0 : 1;
      const size = elements * (isMap ? 8 : isNorm ? 4 : 2);
      const offset = tensorOffset;
      tensorOffset += Math.ceil(size / ALIGNMENT) * ALIGNMENT;
      const entry = Buffer.concat([string(mappedName), u32(info.shape.length), ...info.shape.toReversed().map(u64), u32(type), u64(offset)]);
      return { name, isMap, isNorm, size, sourceBytes, offset, entry, info };
    });
    if (!tensors.some(item => item.isMap) || !tensors.some(item => item.name === 'lm_head.weight')) throw new Error('草稿缺少词表映射或输出层');
    const ggufHeader = Buffer.concat([Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(fields.length), ...fields, ...tensors.map(item => item.entry)]);
    await mkdir(dirname(output), { recursive: true });
    destination = await open(temporary, 'wx');
    const digest = createHash('sha256');
    let bytes = 0;
    async function write(buffer) {
      let offset = 0;
      while (offset < buffer.length) offset += (await destination.write(buffer, offset, buffer.length - offset)).bytesWritten;
      digest.update(buffer);
      bytes += buffer.length;
    }
    await write(ggufHeader);
    await write(Buffer.alloc((ALIGNMENT - bytes % ALIGNMENT) % ALIGNMENT));
    for (const tensor of tensors) {
      const mappedIds = tensor.isMap ? new Set() : null;
      for (let offset = 0; offset < tensor.sourceBytes; offset += CHUNK_SIZE) {
        signal?.throwIfAborted();
        const input = await readExactly(source, Math.min(CHUNK_SIZE, tensor.sourceBytes - offset), 8 + headerLength + tensor.info.data_offsets[0] + offset);
        let converted = input;
        if (tensor.isMap) {
          if (tensor.info.shape[0] !== configuration.draft_vocab_size) throw new Error('草稿词表映射长度无效');
          for (let index = 0; index < input.length; index += 8) {
            const token = input.readBigInt64LE(index) + BigInt((offset + index) / 8);
            if (token < 0n || token >= BigInt(configuration.transformer_layer_config.vocab_size) || mappedIds.has(token)) throw new Error('草稿词表映射无效');
            mappedIds.add(token);
            input.writeBigInt64LE(token, index);
          }
        } else if (tensor.isNorm) {
          converted = Buffer.alloc(input.length * 2);
          for (let index = 0; index < input.length; index += 2) converted.writeUInt32LE(input.readUInt16LE(index) * 65536, index * 2);
        } else {
          for (let index = 0; index < input.length; index += 2) input.writeUInt16LE(bf16ToHalf(input.readUInt16LE(index)), index);
        }
        await write(converted);
      }
      await write(Buffer.alloc((ALIGNMENT - tensor.size % ALIGNMENT) % ALIGNMENT));
    }
    signal?.throwIfAborted();
    await destination.sync();
    await destination.close();
    destination = null;
    await rename(temporary, output);
    return { path: output, bytes, sha256: digest.digest('hex'), tensors: tensors.length };
  } finally {
    await source.close();
    await destination?.close();
    await rm(temporary, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    if (!['--target', '--config', '--weights', '--output'].includes(args[index]) || !args[index + 1]) throw new Error('Usage: --target model.gguf --config config.json --weights model.safetensors --output draft.gguf');
    options[args[index].slice(2)] = args[index + 1];
  }
  console.log(JSON.stringify(await convertAsrDraft(options)));
}
