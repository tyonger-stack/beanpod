import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { RecordingLibrary, validate } from '../library/index.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const states = new Set(['prepared', 'trashed', 'restoring', 'restored', 'deleting']);
function safeName(name) {
  if (typeof name !== 'string' || !name || /[\\/:\x00-\x1f]/.test(name) || /[. ]$/.test(name) || name === '.' || name === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('Unsafe trash filename');
  return name;
}
async function regular(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Expected regular file: ${file}`);
}
async function directory(dir) {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Expected real directory: ${dir}`);
}
async function hash(file) {
  await regular(file);
  const digest = createHash('sha256');
  const handle = await fs.open(file, 'r');
  try { for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk); }
  finally { await handle.close(); }
  return digest.digest('hex');
}
async function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
async function atomicJSON(file, data) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(data, null, 2) + '\n'); await handle.sync(); }
  finally { await handle.close(); }
  await fs.rename(temporary, file);
  await syncDirectory(path.dirname(file));
}
async function copy(source, destination) {
  await regular(source);
  await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
  const handle = await fs.open(destination, 'r+');
  try { await handle.sync(); } finally { await handle.close(); }
}

export class RecordingTrash {
  constructor(library, { checkpoint = async () => {} } = {}) {
    this.library = library instanceof RecordingLibrary ? library : new RecordingLibrary(library);
    this.checkpoint = checkpoint;
  }

  async base(root) {
    const base = path.join(root, 'WindowsTrash');
    await fs.mkdir(base, { recursive: true });
    await directory(base);
    return base;
  }

  async entry(root, id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid trash ID');
    const dir = path.join(await this.base(root), id);
    await directory(dir);
    const file = path.join(dir, 'entry.json');
    try { await regular(file); }
    catch (error) {
      if (error.code === 'ENOENT' && (await fs.readdir(dir)).length === 0) return { dir, entry: null };
      throw error;
    }
    const entry = JSON.parse(await fs.readFile(file, 'utf8'));
    if (entry.version !== 1 || entry.id !== id || !states.has(entry.state) || !entry.recording || !Number.isInteger(entry.recording.id) || entry.recording.id < 0 || entry.recording.id > 0xffffffff || !Array.isArray(entry.files)) throw new Error(`Invalid trash manifest: ${file}`);
    validate([entry.recording]);
    if (typeof entry.deletedAt !== 'string' || !Number.isFinite(Date.parse(entry.deletedAt))) throw new Error(`Invalid trash date: ${file}`);
    if (entry.recording.audioFile != null && !entry.files.some(item => item?.name === entry.recording.audioFile)) throw new Error(`Missing referenced trash audio: ${file}`);
    const names = new Set();
    for (const item of entry.files) {
      safeName(item.name);
      if (names.has(item.name.toLowerCase()) || !/^[a-f0-9]{64}$/.test(item.sha256) || !(item.name.startsWith(`${entry.recording.id}.`) || item.name.startsWith(`${entry.recording.id}-video-`))) throw new Error(`Invalid trash assets: ${file}`);
      names.add(item.name.toLowerCase());
    }
    return { dir, entry };
  }

  async list() {
    return this.library.withLock(async root => {
      const base = await this.base(root);
      const result = [];
      for (const id of await fs.readdir(base)) {
        const { dir, entry } = await this.entry(root, id);
        if (!entry) continue;
        result.push({ ...entry, recoveryRequired: entry.state !== 'trashed', recoveryPath: dir });
      }
      return result.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    });
  }

  async transaction(operation) {
    return this.library.withLock(async root => {
      try { return await operation(root); }
      catch (error) {
        error.message += ` (Data retained where possible. Inspect ${path.join(root, 'WindowsTrash')} and ${path.join(root, 'library.json')} before retrying.)`;
        throw error;
      }
    });
  }

  async moveToTrash(recordingId) {
    return this.transaction(async root => {
      const records = await this.library.read(root);
      const index = records.findIndex(record => record.id === recordingId);
      if (index < 0) throw new Error('Recording not found');
      const recording = records[index];
      if (recording.inProgress || recording.downloaded === false) throw new Error('Recording is not a completed local recording');
      const base = await this.base(root);
      for (const other of await fs.readdir(base)) {
        const { entry } = await this.entry(root, other);
        if (entry && entry.recording.id === recordingId && entry.state !== 'trashed') throw new Error('Interrupted trash operation requires inspection');
      }
      const names = (await fs.readdir(root)).filter(name => name.startsWith(`${recordingId}.`) || name.startsWith(`${recordingId}-video-`));
      if (recording.audioFile && !names.includes(recording.audioFile)) throw new Error('Audio file missing or outside recording namespace');
      if (!recording.textOnly && !names.some(name => /\.(ogg|wav|mp3|m4a|aac|flac|webm|mp4)$/i.test(name))) throw new Error('Recording audio is missing');
      const files = [];
      const folded = new Set();
      for (const name of names) {
        safeName(name);
        if (folded.has(name.toLowerCase())) throw new Error('Case-colliding files cannot be moved safely');
        folded.add(name.toLowerCase());
        if (records.some(record => record.id !== recordingId && record.audioFile?.toLowerCase() === name.toLowerCase())) throw new Error('File is referenced by another recording');
        files.push({ name, sha256: await hash(path.join(root, name)) });
      }
      const entry = { version: 1, id: randomUUID(), state: 'prepared', recording, deletedAt: new Date().toISOString(), files };
      const dir = path.join(base, entry.id);
      await fs.mkdir(dir);
      await atomicJSON(path.join(dir, 'entry.json'), entry);
      await this.checkpoint('move:prepared');
      for (const item of files) {
        await copy(path.join(root, item.name), path.join(dir, item.name));
        if (await hash(path.join(dir, item.name)) !== item.sha256) throw new Error('Source changed during trash copy');
        await this.checkpoint('move:copied');
      }
      await syncDirectory(dir);
      records.splice(index, 1);
      await this.checkpoint('move:before-library');
      await atomicJSON(path.join(root, 'library.json'), records);
      await this.checkpoint('move:after-library');
      for (const item of files) {
        if (await hash(path.join(root, item.name)) !== item.sha256) throw new Error('Source changed before removal');
        await fs.unlink(path.join(root, item.name));
        await this.checkpoint('move:unlinked');
      }
      entry.state = 'trashed';
      await atomicJSON(path.join(dir, 'entry.json'), entry);
      return entry;
    });
  }

  async restore(id) {
    return this.transaction(async root => {
      const { dir, entry } = await this.entry(root, id);
      if (!entry) throw new Error('Trash entry is already empty');
      if (entry.state !== 'trashed') throw new Error('Interrupted trash operation requires inspection');
      const records = await this.library.read(root);
      if (records.some(record => record.id === entry.recording.id)) throw new Error('Recording ID already exists');
      validate([entry.recording, ...records]);
      const existing = (await fs.readdir(root)).map(name => name.toLowerCase());
      for (const item of entry.files) {
        if (existing.includes(item.name.toLowerCase())) throw new Error(`Restore destination already exists: ${item.name}`);
        if (await hash(path.join(dir, item.name)) !== item.sha256) throw new Error('Trash asset is damaged');
      }
      entry.state = 'restoring';
      await atomicJSON(path.join(dir, 'entry.json'), entry);
      for (const item of entry.files) {
        await copy(path.join(dir, item.name), path.join(root, item.name));
        if (await hash(path.join(root, item.name)) !== item.sha256) throw new Error('Restored asset failed verification');
        await this.checkpoint('restore:copied');
      }
      await syncDirectory(root);
      await this.checkpoint('restore:before-library');
      records.unshift(entry.recording);
      await atomicJSON(path.join(root, 'library.json'), records);
      await this.checkpoint('restore:after-library');
      entry.state = 'restored';
      await atomicJSON(path.join(dir, 'entry.json'), entry);
      await this.removeEntry(dir, entry);
      return entry.recording;
    });
  }

  async removeEntry(dir, entry) {
    const allowed = new Set(['entry.json', ...entry.files.map(item => item.name)]);
    if ((await fs.readdir(dir)).some(name => !allowed.has(name))) throw new Error(`Unexpected files retained in ${dir}`);
    for (const item of entry.files) {
      const file = path.join(dir, item.name);
      try { await regular(file); await fs.unlink(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await this.checkpoint('delete:unlinked');
    }
    await fs.unlink(path.join(dir, 'entry.json'));
    await fs.rmdir(dir);
  }

  async purgeExpired(now = Date.now()) {
    if (!Number.isFinite(now)) throw new Error('Invalid expiry date');
    const entries = await this.list();
    const expired = entries.filter(entry => !entry.recoveryRequired && Date.parse(entry.deletedAt) + 7 * 86400000 <= now);
    for (const entry of expired) await this.deleteForever(entry.id);
    return expired.length;
  }

  async deleteForever(id) {
    return this.transaction(async root => {
      const { dir, entry } = await this.entry(root, id);
      if (!entry) {
        await fs.rmdir(dir);
        return { id, deleted: true };
      }
      if (!['trashed', 'deleting'].includes(entry.state)) throw new Error('Interrupted trash operation requires inspection');
      entry.state = 'deleting';
      await atomicJSON(path.join(dir, 'entry.json'), entry);
      await this.checkpoint('delete:prepared');
      await this.removeEntry(dir, entry);
      return { id, deleted: true };
    });
  }
}
