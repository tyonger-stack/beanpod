# D3200 device session

Import `D3200Session` from `session.mjs` in the Node/Electron main process. This module uses the existing Node protocol and crypto modules. It does not access Web Bluetooth directly.

```js
const session = new D3200Session(transport);
const info = await session.connect();
const { files, activeFileID } = await session.listFiles();
const recording = await session.downloadFile(files[0].id, {
  audioBytes: files[0].audioBytes,
  onProgress: ({ received, expected }) => updateProgress(received, expected),
});
// recording.raw and recording.ogg are Buffers. marks contains seconds.
await session.disconnect();
```

The injected transport implements these methods.

| Method | Contract |
| --- | --- |
| `onData(callback)` | Subscribe to notification bytes, return an unsubscribe function. |
| `onDisconnect(callback)` | Subscribe to link loss, return an unsubscribe function. |
| `connect()` | Resolve only after GATT notification subscription is ready. Reject connection failures. |
| `write(bytes)` | Write one full protocol frame in order. The bridge splits it to the supported GATT write size and waits for all fragments. Reject write failures. |
| `disconnect()` | Cancel any pending connection, disconnect the device, and resolve when complete. Must be safe to repeat. |

Registering callbacks must be synchronous and must not throw. The transport owns device selection, BLE service discovery, permissions, MTU, and stale connection cancellation. In Electron, forward notification arrays through a narrow preload bridge and convert them to bytes before passing to `onData`. Use protocol `BLEID` identifiers for discovery. A requestDevice call still needs a user gesture in the renderer.

`connect()` negotiates a fresh P-256 session key, synchronizes the clock with an acknowledged command, and returns parsed device information. `getDeviceInfo()` refreshes that information. `listFiles()` returns `{files, activeFileID, complete: true}` only after the final page. It rejects repeated full pages, malformed replies, and more than 201 pages. No partial list is labelled complete.

Only one public operation runs at once. Overlap rejects with a busy error. Command failure closes the connection so late replies cannot satisfy a later request. Every response wait has an inactivity timeout, default 8 seconds. Incoming transfer packets renew the timeout. A bridge must not keep promises pending after disconnect.

`downloadFile(id, {audioBytes, onProgress})` returns `{id, raw, ogg, marks}` after a matching completion and contiguous authenticated-key-decrypted slices. AES-CTR itself provides no payload authentication. Duplicate identical slices are accepted; conflicting duplicates reject. Missing slices trigger a new pull from the first gap, in 166-byte wire units. Resume attempts stop after no progress or 200 resumes, matching the Swift session ceiling. Maximum in-memory audio defaults to 512 MiB; Ogg and concatenation allocate additional memory. Configure a smaller `maxAudioBytes` where necessary. A known header length or caller-supplied `audioBytes` from the file listing is required. If both are absent, the transfer rejects at the header. Completion duration cannot establish total length because paused recordings may emit completion after each segment. Wrong file IDs, missing keys, invalid lengths, permanent gaps, disconnect, and timeout reject without returning an Ogg file.

This implementation is for offline recording download. Recording control, realtime streaming, file deletion, Wi-Fi transfer, automatic reconnection and persistent partial-download recovery are not exposed here.

Run `node --test Windows/transport/session.test.mjs` from the repository root. Simulated tests exercise actual frame reassembly, ECDH, AES-CTR and Ogg generation. They do not verify Windows physical BLE, Web Bluetooth IPC integration, real device pagination/resume behavior, or audible playback of device audio.
