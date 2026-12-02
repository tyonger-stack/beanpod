# D3200 protocol reference

`index.mjs` exports the dependency-free Node.js protocol core ported from `Sources/BeanKit` and `docs/PROTOCOL.md`. All binary results are `Buffer` objects. The transport owns packet delivery, timeouts, retries, and file persistence.

| Export | Contract |
| --- | --- |
| `Command` | Encodes device commands as binary frames. Methods include `deviceInfo()`, `syncTime(date, offsetMinutes)`, recording controls, `listFiles(page)`, `deleteFile(id)`, `pullFile(id, {offset, realtime})`, `stopTransfer()`, `keyExchange(publicKey)`, `bind()`, and `unbind()`. |
| `Command.wifiConfig({ssid,password})` | Encodes UTF-8 credentials with byte lengths. |
| `Command.wifiPullText(id, {offset})`, `wifiDoneText()` | Returns lowercase hexadecimal text matching the Swift Wi-Fi commands. |
| `BLEID`, `Reply` | Service and characteristic IDs, and reply `[type,id]` pairs. |
| `Reassembler` | `feed(bytes)` returns complete `Packet` objects. `reset()` clears partial data. Default checksum validation is enabled. `{validateChecksum:false}` matches Swift Wi-Fi framing. |
| `Packet` | Owns a copy of `raw`. Exposes `status`, `type`, `id`, `payload`, `isSuccess`, and `matches(type,id)`. Direct construction validates framing, but checksum validation belongs to `Reassembler`. |
| `parseDeviceInfo(packet)` | Returns battery, firmware, serial, capacity, charging, and recording fields, or `null` for a short or wrong packet. Optional tail fields retain defaults. |
| `parseFileList(packet)` | Returns `{files,activeFileID,hasMore}` for current or legacy lists. Each file has `id`, `durationMs`, `duration`, `audioBytes`, and `startDate`. A truncated declared list returns `null`. |
| `CryptoSession` | Generates a P-256 key pair. Optional constructor argument is a raw private-key buffer for deterministic tests. Exposes `publicKey`, `isReady`, `completeHandshake(packet)`, and `fileDecryptor(head)`. A failed handshake clears session readiness. |
| `parseFileHead(packet)` | Returns `fileID`, `size`, `audioBytes`, `nonce`, `encryptedKey`, `sessionNonce`, and `errorCode`, or `null`. Zero and unknown sizes yield `audioBytes:null`. |
| `parseSlices(packet)` | Returns `{sequence,offset,marked,data}` objects. `offset` is the audio-file position, `sequence * 160`. A final missing padding byte is accepted. |
| `FileDecryptor` | `decrypt(bytes,sequence)` uses the first 12 nonce bytes and the big-endian counter `sequence * 10`, modulo 2³². |
| `aesCTR(key,iv,data)` | AES CTR with a big-endian counter. Invalid key or nonce sizes throw. |
| `OggOpus` | `frames(raw)` splits complete 160-byte frames and ignores a partial tail. `mux(raw)` wraps these frames. `muxPackets(packets)` accepts variable byte lengths but assumes each packet contains 20 ms mono Opus at 48 kHz. |
| `oggCRC(bytes)` | Ogg CRC-32 with polynomial `0x04c11db7` and initial value zero. |

`syncTime` defaults to the current date and its local UTC offset in minutes. File download offsets use the wire transfer-byte domain, while parsed slice offsets use the decoded audio-byte domain. Callers must not substitute one for the other.

The transport must check `packet.isSuccess` before consuming a reply. It must match the expected command before completing a handshake. A file decryptor returns `null` until a matching handshake succeeds, for a nonzero file-head error code, or for a wrong wrapped-key prefix. Invalid encryption lengths throw instead of returning ciphertext as if it were plaintext.

Unit validation runs with `node --test Windows/protocol/protocol.test.mjs` from the repository root. Real Opus validation runs with `node Windows/protocol/verify-audio.mjs` and requires `ffmpeg` with `libopus`. The latter records generated audio and a JSON result under this directory's `.omo/evidence` folder.

The tests ran on macOS Node.js. Windows execution and physical D3200 BLE communication remain unverified. This module does not decode Opus, perform BLE operations, or implement secure binding for newer firmware.
