import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID, randomInt } from 'node:crypto';

// 指纹只比对文字内容：时间戳改动不应作废译文和学习笔记
const segmentSource = segments => Array.isArray(segments)
  ? segments.map(segment => [segment?.text, segment?.clean ?? null])
  : [];

export function correctionOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['from', 'to', 'everywhere', 'remember'].includes(key))) throw new Error('Invalid correction');
  const { from, to, everywhere = false, remember = false } = value;
  if (typeof from !== 'string' || !from.length || from.length > 200 || typeof to !== 'string' || to.length > 200 ||
      from === to || typeof everywhere !== 'boolean' || typeof remember !== 'boolean') throw new Error('Invalid correction');
  return { from, to, everywhere, remember };
}

const epoch = Date.UTC(2001, 0, 1);
const queues = new Map();
const extensions = new Set(['.wav', '.ogg', '.mp3', '.m4a', '.aac', '.flac', '.webm', '.mp4']);
const editable = new Set(['title', 'titleEdited', 'transcript', 'summary', 'sections', 'todos', 'tags', 'people', 'analyzedBy', 'transcribedBy', 'starred', 'duration', 'segments', 'speakers', 'marks', 'notes', 'translation', 'study', 'studyMode', 'scene', 'sceneLocked', 'source', 'sourceURL', 'platform', 'transcriptPartial', 'transcriptRun']);

const retryableRename = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Windows 上杀毒软件或目录监听会短暂锁住目标文件，覆盖式改名会报 EPERM。多试几次，避免写到一半就失败。
export async function replaceFile(temporary, target, options = {}) {
  const rename = options.rename ?? ((from, to) => fs.rename(from, to));
  const wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const attempts = options.attempts ?? 12;
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await rename(temporary, target);
      return;
    } catch (error) {
      last = error;
      // 有的系统在改名已经完成后仍返回 EPERM。临时文件不在了就说明已经换上去了。
      if (retryableRename.has(error?.code) && !(await fs.stat(temporary).catch(() => null))) return;
      if (!retryableRename.has(error?.code) || attempt === attempts - 1) break;
      await wait(40 * (attempt + 1));
    }
  }
  throw last;
}

export function swiftDateToISO(value) {
  return value == null ? null : new Date(epoch + value * 1000).toISOString();
}

function idValue(id) {
  if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new Error('Invalid recording ID');
  return id;
}

function basename(name) {
  if (typeof name !== 'string' || !name || /[\\/:\x00-\x1f]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) throw new Error('Unsafe library filename');
  return name;
}

async function regularFile(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Expected a regular file');
  return info;
}

export function validate(records) {
  if (!Array.isArray(records)) throw new Error('library.json must contain an array');
  const ids = new Set();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid recording');
    idValue(record.id);
    if (ids.has(record.id)) throw new Error('Duplicate recording ID');
    ids.add(record.id);
    if (record.audioFile != null) basename(record.audioFile);
  }
  return records;
}

const lockBusy = 'Library is busy. A stale .library-write-lock must be inspected before removal.';

function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function staleLock(lock, owner) {
  let holder = null;
  try { holder = JSON.parse(await fs.readFile(owner, 'utf8')); } catch { holder = null; }
  const born = Number.isFinite(holder?.at) ? holder.at : await fs.stat(lock).then(info => info.mtimeMs, () => null);
  if (born == null) return true;
  const age = Date.now() - born;
  // 刚崩溃的事务留下的锁要留给人工检查，只有持有进程早已消失或明显陈旧的锁才自动清理
  if (Number.isInteger(holder?.pid) && !processAlive(holder.pid)) return age > 60000;
  return age > 600000;
}

async function takeLock(lock, owner) {
  for (let cleaned = false; ;) {
    try {
      await fs.mkdir(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (cleaned || !(await staleLock(lock, owner))) throw new Error(lockBusy);
      await fs.rm(lock, { recursive: true, force: true });
      cleaned = true;
    }
  }
  try {
    await fs.writeFile(owner, JSON.stringify({ pid: process.pid, at: Date.now() }));
  } catch (error) {
    await fs.rm(lock, { recursive: true, force: true });
    throw error;
  }
}

export class RecordingLibrary {
  constructor(rootDir) {
    if (typeof rootDir !== 'string' || !path.isAbsolute(rootDir)) throw new Error('Library directory must be absolute');
    this.rootDir = path.resolve(rootDir);
  }

  async root() {
    await fs.mkdir(this.rootDir, { recursive: true });
    return fs.realpath(this.rootDir);
  }

  async read(root) {
    const file = path.join(root, 'library.json');
    try {
      await regularFile(file);
      return validate(JSON.parse(await fs.readFile(file, 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async withLock(operation) {
    const root = await this.root();
    const previous = queues.get(root) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(async () => {
      const lock = path.join(root, '.library-write-lock');
      const owner = path.join(root, '.library-write-lock.owner');
      await takeLock(lock, owner);
      try {
        return structuredClone(await operation(root));
      } finally {
        await fs.rm(lock, { recursive: true, force: true });
        await fs.rm(owner, { force: true });
      }
    });
    queues.set(root, pending);
    try { return await pending; }
    finally { if (queues.get(root) === pending) queues.delete(root); }
  }

  async mutate(operation, { beforeCommit } = {}) {
    return this.withLock(async root => {
      const records = await this.read(root);
      const result = await operation(records, root);
      validate(records);
      const temporary = path.join(root, `.library-${randomUUID()}.tmp`);
      try {
        const handle = await fs.open(temporary, 'wx', 0o600);
        try { await handle.writeFile(JSON.stringify(records, null, 2) + '\n'); await handle.sync(); }
        finally { await handle.close(); }
        beforeCommit?.();
        await replaceFile(temporary, path.join(root, 'library.json'));
      } finally { await fs.rm(temporary, { force: true }); }
      return result;
    });
  }

  async list() { return this.read(await this.root()); }
  async get(id) {
    idValue(id);
    const record = (await this.list()).find(item => item.id === id);
    if (!record) throw new Error('Recording not found');
    return record;
  }

  async update(id, patch, { checkSource = false, sourceTranscript, sourceSpeakerState, preserveAnalysis = false, beforeCommit } = {}) {
    idValue(id);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid recording patch');
    for (const key of Object.keys(patch)) if (!editable.has(key)) throw new Error(`Field cannot be edited: ${key}`);
    const copy = JSON.parse(JSON.stringify(patch));
    if ('title' in copy && typeof copy.title !== 'string') throw new Error('Title must be text');
    if ('transcript' in copy && typeof copy.transcript !== 'string') throw new Error('Transcript must be text');
    if ('duration' in copy && (!Number.isFinite(copy.duration) || copy.duration < 0)) throw new Error('Invalid duration');
    for (const key of ['summary', 'analyzedBy', 'transcribedBy', 'notes', 'source', 'sourceURL', 'platform']) {
      if (key in copy && typeof copy[key] !== 'string') throw new Error(`${key} must be text`);
    }
    for (const key of ['titleEdited', 'starred', 'studyMode', 'sceneLocked', 'transcriptPartial']) {
      if (key in copy && typeof copy[key] !== 'boolean') throw new Error(`${key} must be boolean`);
    }
    if ('transcriptRun' in copy && copy.transcriptRun != null && !['open', 'paused', 'failed'].includes(copy.transcriptRun)) throw new Error('Invalid transcript run');
    for (const key of ['tags', 'people', 'speakers']) {
      if (key in copy && (!Array.isArray(copy[key]) || !copy[key].every(item => typeof item === 'string'))) throw new Error(`${key} must be a list of text`);
    }
    if ('sections' in copy && (!Array.isArray(copy.sections) || !copy.sections.every(section => section && typeof section.heading === 'string' && Array.isArray(section.items) && section.items.every(item => typeof item === 'string')))) throw new Error('Invalid sections');
    if ('todos' in copy && (!Array.isArray(copy.todos) || !copy.todos.every(todo => todo && typeof todo.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(todo.id) && typeof todo.text === 'string' && typeof todo.done === 'boolean'))) throw new Error('Invalid todos');
    if ('segments' in copy && (!Array.isArray(copy.segments) || !copy.segments.every((segment, index, all) => segment && Number.isFinite(segment.start) && segment.start >= 0 && (index === 0 || segment.start >= all[index - 1].start) && typeof segment.text === 'string' && (segment.clean == null || typeof segment.clean === 'string') && (segment.speaker == null || Number.isInteger(segment.speaker) && segment.speaker >= 0) && (segment.end == null || Number.isFinite(segment.end) && segment.end >= segment.start)))) throw new Error('Invalid segments');
    if ('marks' in copy && (!Array.isArray(copy.marks) || !copy.marks.every(mark => Number.isFinite(mark) && mark >= 0))) throw new Error('Invalid marks');
    if ('scene' in copy && copy.scene !== null && !['meeting', 'interview', 'sales', 'talk', 'call', 'media', 'conference', 'lesson', 'memo', 'other'].includes(copy.scene)) throw new Error('Invalid scene');
    for (const key of ['translation', 'study']) if (key in copy && copy[key] !== null && (typeof copy[key] !== 'object' || Array.isArray(copy[key]))) throw new Error(`Invalid ${key}`);
    return this.mutate(records => {
      const record = records.find(item => item.id === id);
      if (!record) throw new Error('Recording not found');
      beforeCommit?.();
      if (checkSource && record.transcript !== sourceTranscript) throw new Error('正文已修改，结果已丢弃');
      if (sourceSpeakerState !== undefined && JSON.stringify([record.segments, record.speakers]) !== sourceSpeakerState) throw new Error('分段或说话人已修改，结果已丢弃');
      if ('transcript' in copy && copy.transcript !== (record.transcript ?? '') && Array.isArray(record.segments) && record.segments.length && !('segments' in copy)) {
        throw new Error('请通过分句编辑修改带分句时间戳的文字稿，以保留分句信息');
      }
      if (preserveAnalysis) {
        if (record.titleEdited || !copy.title) delete copy.title;
        if (record.tagsEdited) delete copy.tags;
        if (copy.todos) {
          const completed = new Set((record.todos || []).filter(todo => todo.done).map(todo => todo.text));
          copy.todos = copy.todos.map(todo => ({ ...todo, done: completed.has(todo.text) }));
        }
      }
      const changedText = 'transcript' in copy && copy.transcript !== (record.transcript ?? '');
      const changedSegments = 'segments' in copy && JSON.stringify(segmentSource(copy.segments)) !== JSON.stringify(segmentSource(record.segments));
      if (changedText || changedSegments) { delete record.translation; delete record.study; }
      const partial = copy.transcriptPartial;
      const hasRun = Object.hasOwn(copy, 'transcriptRun');
      const run = copy.transcriptRun;
      delete copy.transcriptPartial;
      delete copy.transcriptRun;
      Object.assign(record, copy);
      if (partial === true) record.transcriptPartial = true;
      else if (partial === false || changedText || changedSegments) delete record.transcriptPartial;
      if (run === 'open' || run === 'paused' || run === 'failed') record.transcriptRun = run;
      else if (hasRun) delete record.transcriptRun;
      return record;
    }, { beforeCommit });
  }

  async replaceTranscriptWords(id, options) {
    idValue(id);
    const { from, to, everywhere } = correctionOptions(options);
    return this.mutate(records => {
      const recording = records.find(record => record.id === id);
      if (!recording) throw new Error('Recording not found');
      let count = 0;
      const changedIds = [];
      for (const record of records) {
        if (!everywhere && record.id !== id) continue;
        let changed = false;
        const replace = (text, countRaw = false) => {
          const parts = text.split(from);
          if (parts.length > 1) changed = true;
          if (countRaw) count += parts.length - 1;
          return parts.join(to);
        };
        if (record.segments?.length) {
          for (const segment of record.segments) {
            segment.text = replace(segment.text, true);
            if (typeof segment.clean === 'string') segment.clean = replace(segment.clean, true);
          }
          // 正文保持原有分隔符，缺失时才按分句重建
          if (typeof record.transcript === 'string') record.transcript = replace(record.transcript);
          else if (changed) record.transcript = record.segments.map(segment => segment.text).join(' ');
        } else if (typeof record.transcript === 'string') record.transcript = replace(record.transcript, true);
        if (changed) {
          delete record.translation;
          delete record.study;
          changedIds.push(record.id);
        }
      }
      return { count, recording, changedIds };
    });
  }

  async applyMissingClean(id, source, cleaned) {
    idValue(id);
    return this.mutate(records => {
      const record = records.find(item => item.id === id);
      if (!record) throw new Error('Recording not found');
      let changed = false;
      if (record.segments?.length === source.length && cleaned.length === source.length) {
        record.segments.forEach((segment, index) => {
          if (segment.clean != null || !cleaned[index] || JSON.stringify(segment) !== JSON.stringify(source[index])) return;
          segment.clean = cleaned[index];
          changed = true;
        });
      }
      if (changed) { delete record.translation; delete record.study; }
      return record;
    });
  }

  async removeRewrite(id, rewriteId) {
    idValue(id);
    if (typeof rewriteId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rewriteId)) throw new Error('Invalid rewrite ID');
    return this.mutate(records => {
      const record = records.find(item => item.id === id);
      if (!record) throw new Error('Recording not found');
      if (record.rewrites != null && !Array.isArray(record.rewrites)) throw new Error('Invalid existing rewrites');
      if (record.rewrites) record.rewrites = record.rewrites.filter(item => item.id !== rewriteId);
      return record;
    });
  }

  async toggleTodo(id, todoId) {
    idValue(id);
    if (typeof todoId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(todoId)) throw new Error('Invalid todo ID');
    return this.mutate(records => {
      const record = records.find(item => item.id === id);
      if (!record) throw new Error('Recording not found');
      const todo = Array.isArray(record.todos) ? record.todos.find(item => item?.id === todoId) : null;
      if (!todo || typeof todo.done !== 'boolean') throw new Error('Todo not found or invalid');
      todo.done = !todo.done;
      return record;
    });
  }

  async toggleStar(id) {
    idValue(id);
    return this.mutate(records => {
      const record = records.find(item => item.id === id);
      if (!record) throw new Error('Recording not found');
      if (record.starred != null && typeof record.starred !== 'boolean') throw new Error('Invalid star state');
      record.starred = !record.starred;
      return record;
    });
  }

  async newRecord(records, root, metadata) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = randomInt(1, 0x100000000);
      if (records.some(record => record.id === id)) continue;
      const entries = await fs.readdir(root);
      if (entries.some(name => name.startsWith(`${id}.`))) continue;
      return { id, size: 0, date: (Date.now() - epoch) / 1000, duration: 0, downloaded: true, onDevice: false, ...metadata };
    }
    throw new Error('Could not allocate recording ID');
  }

  async importNote(text, { title = '文字笔记', inboxPending = false, origin = '文字笔记', duration = 0, rawTranscript, typedInto } = {}) {
    if (typeof origin !== 'string' || !Number.isFinite(duration) || duration < 0 || [rawTranscript, typedInto].some(value => value !== undefined && typeof value !== 'string')) throw new Error('Invalid note metadata');
    if (typeof text !== 'string' || typeof title !== 'string') throw new Error('Note and title must be text');
    return this.mutate(async (records, root) => {
      const record = await this.newRecord(records, root, { title, transcript: text, textOnly: true, origin, duration, ...(rawTranscript === undefined ? {} : { rawTranscript }), ...(typedInto === undefined ? {} : { typedInto }), ...(inboxPending ? {inboxPending:true} : {}) });
      records.unshift(record);
      return record;
    });
  }

  async importAudio(sourcePath, { title = path.basename(sourcePath), duration = 0, origin = '导入', recordedAt = null, marks = [], cardDevice, cardFile, inboxPending = false, transcript, segments, transcribedBy, rawTranscript, typedInto } = {}) {
    if ([transcript, rawTranscript, typedInto, transcribedBy].some(value => value !== undefined && typeof value !== 'string')) throw new Error('Invalid dictation metadata');
    if (segments !== undefined && (!Array.isArray(segments) || !segments.every((segment, index, all) => segment && Number.isFinite(segment.start) && segment.start >= 0 && (index === 0 || segment.start >= all[index - 1].start) && typeof segment.text === 'string' && (segment.end == null || Number.isFinite(segment.end) && segment.end >= segment.start)))) throw new Error('Invalid segments');
    if (!path.isAbsolute(sourcePath)) throw new Error('Audio path must be absolute');
    if (typeof title !== 'string' || typeof origin !== 'string' || !Number.isFinite(duration) || duration < 0) throw new Error('Invalid audio metadata');
    if (recordedAt !== null && (!Number.isFinite(recordedAt) || !Number.isFinite(new Date(recordedAt).getTime()))) throw new Error('Invalid recording date');
    if (!Array.isArray(marks) || !marks.every(mark => Number.isFinite(mark) && mark >= 0 && mark <= duration + 1)) throw new Error('Invalid recording marks');
    if (cardDevice !== undefined && (typeof cardDevice !== 'string' || !cardDevice || cardDevice.length > 512 || typeof cardFile !== 'string' || !cardFile || cardFile.length > 240)) throw new Error('Invalid card metadata');
    const extension = path.extname(sourcePath).toLowerCase();
    if (!extensions.has(extension)) throw new Error('Unsupported audio extension');
    const info = await regularFile(sourcePath);
    if (info.size > 0xffffffff) throw new Error('Audio exceeds Mac library size limit');
    return this.mutate(async (records, root) => {
      const record = await this.newRecord(records, root, { title, duration, origin, textOnly: false, ...(transcript === undefined ? {} : { transcript }), ...(segments === undefined ? {} : { segments }), ...(transcribedBy === undefined ? {} : { transcribedBy }), ...(rawTranscript === undefined ? {} : { rawTranscript }), ...(typedInto === undefined ? {} : { typedInto }), ...(inboxPending ? {inboxPending:true} : {}), marks: [...marks], ...(cardDevice === undefined ? {} : { cardDevice, cardFile }), ...(recordedAt === null ? {} : { date: (recordedAt - epoch) / 1000 }) });
      record.audioFile = `${record.id}${extension}`;
      await fs.copyFile(sourcePath, path.join(root, record.audioFile), constants.COPYFILE_EXCL);
      record.size = (await fs.stat(path.join(root, record.audioFile))).size;
      records.unshift(record);
      return record;
    });
  }

  async audioPath(id) {
    const record = await this.get(id);
    if (record.textOnly) throw new Error('Recording has no audio');
    const root = await this.root();
    const names = record.audioFile ? [basename(record.audioFile)] : [`${record.id}.wav`, `${record.id}.ogg`];
    for (const [index, name] of names.entries()) {
      const file = path.join(root, name);
      try {
        await regularFile(file);
        return file;
      } catch (error) {
        if (error.code !== 'ENOENT' || index === names.length - 1) throw error;
      }
    }
  }

  async exportAudio(id, destinationPath) {
    if (!path.isAbsolute(destinationPath)) throw new Error('Export path must be absolute');
    await fs.copyFile(await this.audioPath(id), destinationPath, constants.COPYFILE_EXCL);
    return destinationPath;
  }

  async exportNote(id, destinationPath, { format = 'md' } = {}) {
    if (!path.isAbsolute(destinationPath)) throw new Error('Export path must be absolute');
    if (!['md', 'txt'].includes(format)) throw new Error('Unsupported note format');
    const record = await this.get(id);
    const title = record.title || `录音 ${record.id}`;
    const blocks = [format === 'md' ? `# ${title}` : title, record.summary];
    for (const section of record.sections ?? []) {
      if (typeof section?.heading !== 'string' || !Array.isArray(section.items)) continue;
      const items = section.items.filter(item => typeof item === 'string');
      blocks.push([format === 'md' ? `## ${section.heading}` : section.heading, ...items.map(item => `- ${item}`)].join('\n'));
    }
    if (Array.isArray(record.todos) && record.todos.length) {
      const todos = record.todos.filter(todo => typeof todo?.text === 'string').map(todo => format === 'md' ? `- [${todo.done ? 'x' : ' '}] ${todo.text}` : `- ${todo.text}`);
      if (todos.length) blocks.push([format === 'md' ? '## 待办' : '待办', ...todos].join('\n'));
    }
    if (record.transcript) blocks.push(record.transcript);
    if (record.notes) blocks.push((format === 'md' ? '## 我的笔记\n' : '我的笔记\n') + record.notes);
    const content = blocks.filter(Boolean).join('\n\n') + '\n';
    await fs.writeFile(destinationPath, content, { flag: 'wx', mode: 0o600 });
    return destinationPath;
  }
}
