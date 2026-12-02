# Projects and tags

`ProjectOrganizer(rootDir)` uses the existing `RecordingLibrary` queue and `.library-write-lock`. Pass an absolute library directory. It reads Mac `projects.json` arrays and recording `project`, `tags`, `tagsEdited`, and `starred` fields. Unknown properties survive writes. Project IDs are UUID strings, and `created` uses seconds since 2001-01-01 UTC. Names trim whitespace and truncate to 40 grapheme clusters.

- `listProjects()` returns project objects.
- `createProject(name)` returns an existing project with the same normalized name or creates one.
- `renameProject(id, name)` returns the renamed project.
- `removeProject(id)` returns whether an empty project was removed. A nonempty project raises an error. Explicitly call `moveRecordings(ids, null)` first to detach recordings.
- `moveRecordings(ids, projectId)` returns updated recordings. `null` removes membership. Unknown recording or project IDs reject the whole operation.
- `recordingsInProject(id)` lists members. `null` lists unassigned recordings.
- `setStar(ids, on)` updates the selected recordings and returns them.
- `listTags()` returns `{ name, count }` entries counted once per recording.
- `recordingsTagged(tag)` lists matching recordings.
- `addTag(id, tag)` and `removeTag(id, tag)` return the recording.
- `renameTag(old, replacement)` merges duplicates across matching recordings and returns the number affected.
- `deleteTag(tag)` removes that tag everywhere and returns the number affected.
- `cleanTag(text)` applies the Mac edge trimming rules for hash characters, spaces, tabs and newlines.

String comparisons use NFC normalization to match Swift canonical Unicode equivalence. Tag edits set `tagsEdited` and existing AI analysis preservation respects that flag. Duplicate additions remain no-ops, matching Mac behavior. Blank names/tags and unknown recording IDs throw rather than silently succeeding. Creation deduplicates the truncated name, unlike Mac's pre-truncation comparison.

Each file replacement uses a unique temporary file, fsync and rename. The existing library serializes same-process writes, including writes from other library instances. Another cooperating process receives a busy error while the lock is held. Stale locks require inspection. Mac and third-party writers do not honor this lock and must not write the folder simultaneously.

There is no cross-file transaction. Project operations use `RecordingLibrary.withLock` and replace only projects.json. They never attempt a library.json write. A failed project replacement leaves both stored files unchanged. Removal requires an empty project. Moving recordings and removing the now-empty project are separate explicit operations; a concurrent new assignment makes removal fail safely. Atomic replacement is not a claim of power-loss durability across files.

Run `node --test Windows/organize/index.test.mjs`. Tests use real temporary files on the current host. Native Windows filesystem behavior remains unverified; the symlink rejection scenario requires permission to create symlinks on Windows.

`RecordingLibrary.withLock(operation)` passes the canonical root to an asynchronous callback while holding the shared queue and directory lock. It does not write files. Do not call another mutation or lock operation from the callback, since the lock is non-reentrant.
