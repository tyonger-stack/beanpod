import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RecordingLibrary } from '../library/index.mjs';

const epoch = Date.UTC(2001, 0, 1);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });

function uuid(value) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw new Error('Invalid project ID');
  return value.toUpperCase();
}

function projectName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Project name must not be empty');
  return Array.from(graphemes.segment(value.trim()), item => item.segment).slice(0, 40).join('');
}

export function cleanTag(value) {
  if (typeof value !== 'string') throw new Error('Tag must be text');
  return value.replace(/^[#＃ \t\n]+|[#＃ \t\n]+$/g, '').normalize('NFC');
}

function tagValue(value) {
  const tag = cleanTag(value);
  if (!tag) throw new Error('Tag must not be empty');
  return tag;
}

function tagsOf(record) {
  if (record.tags === undefined) return [];
  if (!Array.isArray(record.tags) || !record.tags.every(tag => typeof tag === 'string')) throw new Error('Invalid recording tags');
  return record.tags;
}

function select(records, ids) {
  if (!Array.isArray(ids) || !ids.every(id => Number.isInteger(id) && id >= 0 && id <= 0xffffffff)) throw new Error('Invalid recording IDs');
  return [...new Set(ids)].map(id => {
    const record = records.find(item => item.id === id);
    if (!record) throw new Error(`Recording not found: ${id}`);
    return record;
  });
}

async function readProjects(root) {
  const file = path.join(root, 'projects.json');
  let list;
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Expected regular projects.json');
    list = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(list)) throw new Error('projects.json must contain an array');
  const seen = new Set();
  for (const project of list) {
    if (!project || typeof project !== 'object' || Array.isArray(project) || typeof project.name !== 'string' || !Number.isFinite(project.created)) throw new Error('Invalid project');
    const id = uuid(project.id);
    if (seen.has(id)) throw new Error('Duplicate project ID');
    seen.add(id);
  }
  return list;
}

async function writeProjects(root, projects) {
  const temporary = path.join(root, `.projects-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(projects, null, 2) + '\n');
      await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(temporary, path.join(root, 'projects.json'));
  } finally { await fs.rm(temporary, { force: true }); }
}

export class ProjectOrganizer {
  constructor(rootDir) { this.library = new RecordingLibrary(rootDir); }

  async listProjects() { return readProjects(await this.library.root()); }

  async createProject(name) {
    const normalized = projectName(name);
    return this.library.withLock(async root => {
      const projects = await readProjects(root);
      const existing = projects.find(project => project.name.normalize('NFC') === normalized.normalize('NFC'));
      if (existing) return existing;
      const project = { id: randomUUID().toUpperCase(), name: normalized, created: (Date.now() - epoch) / 1000 };
      projects.push(project);
      await writeProjects(root, projects);
      return project;
    });
  }

  async renameProject(id, name) {
    const target = uuid(id);
    const normalized = projectName(name);
    return this.library.withLock(async root => {
      const projects = await readProjects(root);
      const project = projects.find(item => uuid(item.id) === target);
      if (!project) throw new Error('Project not found');
      project.name = normalized;
      await writeProjects(root, projects);
      return project;
    });
  }

  async removeProject(id) {
    const target = uuid(id);
    return this.library.withLock(async root => {
      const records = await this.library.read(root);
      const projects = await readProjects(root);
      if (records.some(record => typeof record.project === 'string' && record.project.toUpperCase() === target)) {
        throw new Error('Project is not empty. Move its recordings out explicitly before removing it.');
      }
      const remaining = projects.filter(project => uuid(project.id) !== target);
      if (remaining.length === projects.length) return false;
      await writeProjects(root, remaining);
      return true;
    });
  }

  async moveRecordings(ids, projectId) {
    const target = projectId === null ? null : uuid(projectId);
    return this.library.mutate(async (records, root) => {
      const selected = select(records, ids);
      const project = target === null ? null : (await readProjects(root)).find(item => uuid(item.id) === target);
      if (target !== null && !project) throw new Error('Project not found');
      for (const record of selected) {
        if (project) record.project = project.id;
        else delete record.project;
      }
      return selected;
    });
  }

  async recordingsInProject(id) {
    const target = id === null ? null : uuid(id);
    return (await this.library.list()).filter(record => target === null ? record.project == null : typeof record.project === 'string' && record.project.toUpperCase() === target);
  }

  async setStar(ids, on) {
    if (typeof on !== 'boolean') throw new Error('Star state must be boolean');
    return this.library.mutate(records => {
      const selected = select(records, ids);
      for (const record of selected) record.starred = on;
      return selected;
    });
  }

  async listTags() {
    const counts = new Map();
    for (const record of await this.library.list()) {
      for (const tag of new Set(tagsOf(record).map(cleanTag).filter(Boolean))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async recordingsTagged(raw) {
    const tag = tagValue(raw);
    return (await this.library.list()).filter(record => tagsOf(record).some(value => cleanTag(value) === tag));
  }

  async addTag(id, raw) {
    const tag = tagValue(raw);
    return this.library.mutate(records => {
      const [record] = select(records, [id]);
      const tags = tagsOf(record);
      if (!tags.some(value => cleanTag(value) === tag)) {
        record.tags = [...tags, tag];
        record.tagsEdited = true;
      }
      return record;
    });
  }

  async removeTag(id, raw) {
    const tag = tagValue(raw);
    return this.library.mutate(records => {
      const [record] = select(records, [id]);
      record.tags = tagsOf(record).filter(value => cleanTag(value) !== tag);
      record.tagsEdited = true;
      return record;
    });
  }

  async renameTag(rawOld, rawNew) {
    const old = tagValue(rawOld);
    const replacement = tagValue(rawNew);
    return this.library.mutate(records => {
      let changed = 0;
      if (old === replacement) return changed;
      for (const record of records) {
        const tags = tagsOf(record);
        if (!tags.some(value => cleanTag(value) === old)) continue;
        record.tags = [...new Set(tags.map(cleanTag).map(value => value === old ? replacement : value))];
        record.tagsEdited = true;
        changed++;
      }
      return changed;
    });
  }

  async deleteTag(raw) {
    const tag = tagValue(raw);
    return this.library.mutate(records => {
      let changed = 0;
      for (const record of records) {
        const tags = tagsOf(record);
        if (!tags.some(value => cleanTag(value) === tag)) continue;
        record.tags = tags.filter(value => cleanTag(value) !== tag);
        record.tagsEdited = true;
        changed++;
      }
      return changed;
    });
  }
}
