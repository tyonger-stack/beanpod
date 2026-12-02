# D3200 Web Bluetooth bridge

`WebBluetoothBridge` owns one selected device and its GATT connection. `BluetoothTransport` implements the transport injected into `D3200Session`. Protocol frames and cryptography remain in Node. No module imports Electron at runtime.

## Integration

The renderer creates `new WebBluetoothBridge({bluetooth: navigator.bluetooth, send: window.bluetooth.send})` and routes `window.bluetooth.subscribe(message => bridge.receive(message))` to it. The UI must call `bridge.selectDevice()` directly inside its click handler, before any `await` or IPC. After selection resolves, the UI invokes its existing main-process action that calls `session.connect()`. A failed or disconnected connection needs a fresh selection. Concurrent selection attempts reject while the platform chooser remains pending. `connect()` cannot open a chooser.

The preload exposes `createBluetoothAPI(ipcRenderer)` from `preload.cjs` with `contextBridge.exposeInMainWorld('bluetooth', ...)`. This API fixes the IPC channel, validates messages, copies byte arrays, and never exposes Electron event objects. A sandboxed preload cannot require arbitrary local files. Bundle this helper into the preload or copy its narrow API into the existing preload build. Keep context isolation enabled and Node integration disabled.

The main process calls `bindBluetoothIPC({ipcMain, webContents})` and injects its return value into `new D3200Session(transport)`. The binding accepts only its window's main frame. On window close or main-frame navigation, call `transport.dispose()` before destroying the WebContents. Tear down renderer subscriptions and call `bridge.disconnect()` when disposing the page. Keep the window restricted to trusted local content and deny unexpected navigation. The binding alone does not install navigation or Bluetooth permission policy.

`installDeviceChooser(webContents, present)` handles Electron's `select-bluetooth-device` event. `present(devices, choose)` receives `{deviceId, deviceName}` entries. The UI explicitly calls `choose(deviceId)` for a currently listed entry, or `choose(null)` to cancel. It never selects the first device automatically. Discovery updates replace the list without cancelling the request. The chooser cancels after 30 seconds by default. Renderer timeout or cancellation sends the fixed `cancel-selection` event through the preload and authenticated main IPC binding to cancel the active chooser immediately. Its returned disposer cancels and removes the event listener. Any IPC used by the caller for chooser UI must apply the same sender and main-frame checks.

## Limits and behavior

The bridge grants access to service `020cf5da-0000-1000-8000-00805f9b34fb`, discovers write characteristic `7777` and notification characteristic `8888`, then subscribes before resolving `connect()`. Devices can match the advertised service or the `D3200` name prefix. Firmware exposing these characteristics under another service is not supported without adding its service to the explicit permission list.

Each full frame is queued, copied, and split into 20-byte GATT writes. All chunks finish before the next frame starts. `writeValueWithoutResponse` is preferred when advertised, otherwise `writeValueWithResponse` is used. Notifications preserve the exact DataView range and are copied into Node Buffers. Arrays are limited to 65,536 bytes per bridge message.

Renderer operations time out after 15 seconds by default. Main requests time out after 20 seconds. Timeout or link loss rejects pending operations and disconnects the GATT link. Repeated cleanup is safe. Bluetooth APIs do not abort an in-flight platform call. Late connection success disconnects its server unless a newer link owns the same device. Stale discovery completions cannot restore readiness. Disposal closes the transport and removes subscriptions even if the IPC send fails because the window was destroyed. The application's status UI must handle `selectDevice()` rejection, including chooser cancellation and missing user activation.

## Validation

Run `node --test Windows/bridge/bridge.test.mjs` from the repository root. The tests use simulated Web Bluetooth and an in-memory message bridge. They exercise the actual exported helpers, byte copies, chunk order, selection cancellation, late connection completion, subscription failure, timeout, link loss, chooser refresh, repeated cleanup, and IPC filtering. They do not establish Windows support, physical device connectivity, or audio quality.
