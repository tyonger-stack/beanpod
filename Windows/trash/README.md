# Recoverable local trash

`RecordingTrash` takes a `RecordingLibrary` instance or an absolute library directory. It shares the library's queue and `.library-write-lock` directory with all cooperative library writers. Do not open the same library for editing in the Mac app or an unrelated process while Windows is using it.

- `moveToTrash(recordingId)` returns the new entry, including its UUID `id`.
- `list()` returns entries newest first, with `recoveryRequired` and absolute `recoveryPath`.
- `restore(entryId)` returns the original recording object. Existing record IDs or destination filenames cause an error. Case-insensitive filename collisions are rejected even on case-sensitive hosts.
- `deleteForever(entryId)` is an explicit irreversible command. A UI should confirm the user's intent before invoking it. Interrupted explicit deletion can be retried.

Each entry stores the complete original JSON recording object and SHA-256 checksums of every regular file named `<recordingId>.*` or `<recordingId>-video-*`. Audio referenced outside that namespace is rejected. Audio in Ogg, WebM, WAV and the existing library import formats is supported. Text-only notes need no audio. Files referenced by another recording are rejected. Paths, symlinks and case-colliding filenames are rejected before source removal.

## Transactions and interruption

Entries live in `WindowsTrash/<UUID>/entry.json` beside their copied files. The journal state is `prepared`, `trashed`, `restoring`, `restored`, or `deleting`. Metadata writes use a synced temporary file and atomic rename. Copies use exclusive creation, are synced and checked before any original is removed. Move commits the library index only after all backups exist. Restore commits the library only after all exclusive destination copies exist. Restored backups are then removed. Existing record objects are preserved without dropping unknown fields. Journal recordings and the complete proposed restored index pass the same exported validator as the library before restore writes any asset or index.

The app purges completed, recoverable trash entries after seven days at startup and during normal operation. Entries marked for recovery require inspection. A process exit leaves the library lock intact. This intentionally blocks further cooperative writes until someone inspects the interrupted operation. Exceptions normally release the lock but leave the manifest and surviving copies. Entries in interrupted states are visible and require inspection. A failed operation can have committed its library change; callers must refresh the library and report the recovery path rather than claiming nothing changed.

Before manual repair, stop all library users and copy the entire library directory to a separate backup. Inspect `library.json`, the entry manifest, source files and backup files. Compare the stored SHA-256 digests before choosing a copy. Never remove a lock while its owning process may be alive. This module does not provide an automated repair command. An interrupted restore can leave valid destination files and a pending entry; a later restore deliberately refuses to overwrite them. An unexpected file or missing/corrupt manifest blocks processing rather than silently discarding data. If final directory removal was interrupted, an empty UUID directory is omitted from listing and does not block other moves. Explicit `deleteForever` retries its removal. Only a genuinely empty real directory receives this treatment; remaining files without a manifest still block processing and are preserved.

The guarantee covers application exceptions and process crashes on a cooperative local filesystem. Directory metadata is synced on POSIX. Node does not provide portable directory flushing on Windows, so this is not a guarantee against power loss, storage failure, network filesystem behavior or an unrelated program concurrently editing these files. File contents are synced on both platforms. Physical Windows execution has not been validated in this change.

## Mac interoperability

`library.json` metadata retains the Mac recording schema and its numeric Swift dates unchanged. The trash journal deliberately uses a separate Windows format with ISO timestamps. The native Mac trash journal is separate. Both apps use a seven-day retention period. Mac cannot display these Windows trash entries directly. Restore on Windows first. Mac's current `loadLibrary` requires `<id>.wav` for non-text records, so restored Ogg/WebM-only imports are not automatically usable by that Mac loader. After restoration, the app can export a Mac-compatible library copy and convert legacy audio to WAV.

## Verification

Run `node --test --test-reporter=tap Windows/trash/index.test.mjs` from the repository root. Tests use isolated temporary directories. The `checkpoint` constructor option is a fault-injection hook used to interrupt copy, index commit, source unlink and delete boundaries. Tests include a real child process exiting after index commit, preserving the backup and stale lock.
