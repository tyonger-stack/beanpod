# Rewrite backend

`index.mjs` supplies the main process with text rewrites. It does not read settings, choose a provider, or persist recordings.

```js
import { REWRITE_MODES, buildRewriteMaterial, rewriteTranscript } from './rewrite/index.mjs';

const material = buildRewriteMaterial(recording);
const text = await rewriteTranscript(material, textModelConfig, {
  mode: 'email',
  extra: '保留负责人和截止日期。',
  profession: '通用',
  signal: abortController.signal,
});
```

`textModelConfig` has `{ baseURL, model, key? }`. The caller explicitly supplies the text model configuration. The base URL includes the API prefix, such as `http://127.0.0.1:8080/v1`. The backend appends `/chat/completions`. HTTP and HTTPS are supported. Embedded credentials, query parameters, fragments, and redirects are rejected. There is one request, with no retry or provider fallback.

`REWRITE_MODES` contains frozen `{ id, name, prompt }` entries. IDs match `Shared/Domain.swift`: `voiceover`, `shortVideo`, `thread`, `article`, `email`, `teardown`, `imitate`, and `custom`. The default is `voiceover`. `extra` adds an instruction to a named mode and supplies the entire instruction for `custom`. An empty custom instruction fails before a request. `profession` is the human-readable profession name, defaulting to `通用`.

`buildRewriteMaterial(recording)` is pure. It uses nonempty `segments` in preference to `transcript`, and each segment's `clean` text in preference to `text`. It includes `title` and optional `summary`, following `Shared/Pipeline.swift`. The caller supplies any display-title fallback through `title`.

`rewriteTranscript` resolves to a trimmed string. Complete `<think>...</think>` sections are removed as in `Shared/Analyzer.swift`. Empty results, malformed response envelopes, unfinished thinking, refusals, nontext content, truncated output, and non-successful finish reasons reject. A missing finish reason is accepted for compatible providers. The caller persists successful results and assigns their ID, timestamp, and mode name.

The exported `REWRITE_LIMITS` gives UTF-8 byte limits of 2 MiB for material, 16 KiB for the combined instruction, 256 KiB for model content, and 1 MiB for the complete response. `profession` is limited to 512 bytes. Requests time out after 300 seconds. Tests can shorten the timeout with `timeoutMs`. `fetchImpl` accepts a standard Fetch implementation for testing.

`RewriteError.code` is `NOT_CONFIGURED`, `INVALID_INPUT`, `INPUT_LIMIT`, `HTTP_ERROR`, `BAD_REPLY`, `OUTPUT_LIMIT`, or `UNREACHABLE`. HTTP errors contain the status without response bodies. Caller cancellation preserves the abort reason; the backend timeout has name `TimeoutError`. Failed and cancelled calls never return partial text.

The cloud adapter sends the entire material in one request. When the desktop selects llama.cpp, `local-material.mjs` applies the Mac `localMaterialChat` workflow to the same source and instruction. Short rewrites use one generation. Long rewrites extract ordered notes for the selected template and recursively merge them until the final prompt fits. A context overflow halves the byte budget and restarts from the original material, with at most four attempts. An extraction that hits its output limit retries once with a tighter prompt. Each generation has its own timeout. Cancellation covers the entire job.

The synthetic HTTP suite runs with `node --test Windows/rewrite/index.test.mjs` from the repository root. It starts only loopback servers and uses invented material and keys. Live provider quality, persistence, cancellation UI, and Windows runtime behavior require integration validation.
