# Recording library

`index.mjs` is a dependency-free Node.js ES module for the Electron main process. Use one Electron application instance. This module coordinates its own writes but cannot coordinate with the Mac application, which does not honor its lock.

```js
import { RecordingLibrary, swiftDateToISO } from './library/index.mjs';
const library = new RecordingLibrary(absoluteLibraryDirectory);
const records = await library.list();
const note = await library.importNote('Meeting notes', { title: 'Meeting' });
await library.update(note.id, { starred: true });
await library.exportNote(note.id, absoluteDestination, { format: 'md' });
```

All methods return promises. `get(id)` returns a recording or throws. `update(id, patch)` merges editable metadata and returns the saved recording. `importAudio(absoluteSourcePath, {title, duration, origin})` copies the source and returns its recording. `audioPath(id)` resolves an existing regular audio file. `exportAudio(id, absoluteDestinationPath)` copies its bytes. `exportNote(id, absoluteDestinationPath, {format})` writes the title, summary and transcript as Markdown or plain text. Exports refuse to replace an existing destination. `swiftDateToISO(value)` converts the Swift reference-date seconds to an ISO string.

The data shape is the existing Mac `library.json` array. `Shared/Domain.swift` defines uint32 recording IDs and optional fields. `Shared/BeanStore.swift` uses default Swift date encoding and `<id>.wav` and `<id>.ogg` audio filenames. Lookup prefers WAV and falls back to Ogg only when WAV is absent. An explicit `audioFile` never falls back. Reads retain missing-audio entries and unknown fields. Updates preserve fields outside the patch, including nested fields. Invalid JSON, duplicate IDs, invalid IDs and unsafe audio filenames fail without replacing the index. Opening an empty directory does not write an index.

New audio records add an `audioFile` property for the copied filename. WAV imports can be opened by the Mac implementation. Other supported extensions remain in their original encoding and need conversion to `<id>.wav` before Mac playback. This module does not decode or verify media content. File extensions only select supported import filenames. `importNote` accepts decoded text; the Electron caller handles file dialogs and text file reading. Copying an existing Mac folder into a separate Windows library preserves all its data. There is no merge, migration, conversion or deletion command.

Writes use a canonical root directory, a per-root promise queue, an exclusive `.library-write-lock` directory and a synced temporary JSON file followed by rename. A process crash may leave the lock behind. Inspect it before manually removing it. Failed index writes can leave an unreferenced imported audio file so original bytes are not deleted. The module rejects symlink index and audio files, but assumes the library directory and selected export directories are trusted and not being maliciously changed during filesystem operations. Rename and flush behavior under Windows antivirus, power loss and network shares requires Windows validation.

Run `node --test Windows/library/library.test.mjs` from the repository root. The tests use temporary folders and remove them after each scenario. `.omo/evidence/node-test.txt` contains the captured successful run on macOS. `.omo/evidence/initial-node-test.txt` records the initial canonical-path assertion failure, which was corrected to compare canonical paths.

The Model the Domain principle led to one library owner over the Mac recording array. A direct JSON helper was considered, but it would expose write coordination and ID allocation to each caller. The selected class keeps those invariants together. Parent-level independent review remains necessary before shipping.
