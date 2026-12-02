# Windows MCP and CLI

Run with Node.js 22 or later. No dependency installation is needed. The entry point does not start a server when imported or when run without a command.

Point the CLI at the same directory as the Electron app's `RecordingLibrary`. Set `BEANPOD_LIBRARY_DIR` in both processes or pass an absolute directory through `--library`. The Electron client otherwise uses `path.join(app.getPath('userData'), 'library')`; this CLI deliberately requires an explicit directory.

```powershell
$env:BEANPOD_LIBRARY_DIR = 'C:\Users\me\AppData\Roaming\beanpod-windows\library'
node Windows/mcp/index.mjs search budget --limit 10
node Windows/mcp/index.mjs show 123 --transcript
node Windows/mcp/index.mjs todos --all
node Windows/mcp/index.mjs topics
Get-Content -Raw -Encoding utf8 note.txt | node Windows/mcp/index.mjs add-note 'Meeting notes'
node Windows/mcp/index.mjs add-audio 'C:\Recordings\meeting.wav'
node Windows/mcp/index.mjs mcp
node Windows/mcp/index.mjs serve --port 8791
```

Use your actual application library path. PowerShell piping must use UTF-8 when passing Chinese text. Search also accepts `--from`, `--to`, `--scene`, `--person`, and `--tag`. Dates accept `YYYY-MM-DD`, `today`, `yesterday`, and `7d`. The end date includes the whole local calendar day. Limits range from 1 to 50.

The MCP client configuration uses command `node`, arguments `['C:\\path\\to\\Windows\\mcp\\index.mjs', '--library', 'C:\\absolute\\library', 'mcp']`, and standard input/output pipes. stdout contains only newline-delimited JSON-RPC responses. Diagnostics go to stderr. The six tool names and arguments match the Mac CLI. Results contain JSON text in MCP text content rather than the Mac Markdown layout.

HTTP can be enabled in the application’s AI assistant settings or by running `serve`. It binds only `127.0.0.1`. POST JSON-RPC to `http://127.0.0.1:8791/mcp`; GET `/health` checks liveness. Requests require the exact loopback Host header and no Origin header. There is no CORS access, SSE stream, session state, authentication, or JSON-RPC batch support. Local processes can read and write this library while the server is running. Request bodies and stdio lines are limited to 1 MiB. The implementation supports MCP protocols `2025-06-18` and `2025-03-26`. Initialization echoes a supported requested version or proposes `2025-06-18`. HTTP requests without `MCP-Protocol-Version` use the `2025-03-26` compatibility default. An invalid or unsupported header returns HTTP 400. Unknown tools and schema-invalid arguments return JSON-RPC -32602; execution failures return tool content with `isError`. Missing scenes match both `other` and `其他`.

Notes are trimmed and imported directly; blank notes fail. Audio uses the shared library importer, copies supported formats, rejects relative paths and symlink files, and never removes the source. Supported extensions are `.wav`, `.ogg`, `.mp3`, `.m4a`, `.aac`, `.flac`, `.webm`, and `.mp4`. Imports are marked as pending in the local library. The application discovers pending records on arrival and at startup. Its automatic processing setting controls whether to transcribe and analyze them. Dictation entries are hidden from read tools by default. Users can opt in locally under assistant sharing.

## Electron packaging

Package `Windows/mcp/index.mjs` with its sibling `Windows/library/index.mjs`, preserving their relative layout. A standalone distribution also needs a Node.js 22+ runtime. Do not assume that a normal Electron executable runs `.mjs` like Node. An Electron integration can import `createHandler`, `runStdio`, or `runHTTP` and explicitly provide the application's `RecordingLibrary` instance. Configure such a process before normal app startup and keep its stdout free of application logs. The packaged Windows app includes `beanpod-cli.exe` and `beanpod.cmd` beside `Beanpod.exe`. Use the executable for clients that launch a child process directly. The launcher uses Electron with `ELECTRON_RUN_AS_NODE=1` to run the bundled ASAR entry. For example, run `beanpod.cmd --library "C:\absolute\library" mcp` or replace `mcp` with `serve`. Servers still require an explicit command.

Run `node --test Windows/mcp/test.mjs` from the repository root. Tests spawn real CLI and server processes with temporary libraries. They cover six tool calls, note/audio persistence, source preservation, dictation filtering, malformed requests, invalid dates and paths, HTTP routes, Host/Origin rejection, request size limits, and no incidental stdout. These tests run on the development host; Windows PE command-line programs and packaged Electron Node were exercised under Wine. Physical Windows validation is pending.

Run `node --test Windows/mcp/packaging.test.mjs` with the Windows project development dependencies installed to verify the bundled Electron runtime against a scratch ASAR. It checks direct and linked archive paths and confirms module imports produce no output. The test uses a directory junction on Windows and a symlink elsewhere. A pass on macOS does not verify Windows execution.
