# Blood Browser in a WebAssembly worker

This is the live page engine used for Spawn in BerkOS. It builds the
v0.1.10 fork with Blood 0.0.21. The browser runs in the visitor’s worker,
without a Linux guest. A URL goes to `web.Page` in [main.blood](main.blood).
Blood runs the page’s JavaScript, handles its frames and workers, composes
the page, and returns pixels to the caller. No Spawn game code, game assets
or account credentials ship in the engine.

## Building

Use Blood 0.0.21, a Wasm-capable Clang and wasm-ld 23, Node.js, GNU
coreutils, Git, curl, shasum and tar. Set `BLOOD_CC` and `WASM_LINKER`
to absolute paths if the Wasm tools are outside PATH. From this fork’s root:

```sh
CI=1 timeout -k 8 1340 experiments/port/build "$PWD/spawn.wasm" </dev/null
```

Set `BLOOD_LANGUAGE_ARCHIVE` to the absolute path of a previously downloaded
language tarball to reuse it. Both paths check the same SHA-256 digest.
The script checks the compiler version and pinned language archive, seals
a sysroot with a working monotonic clock and checks the workspace lockfile.
The temporary tree uses the same 32,768-word segmented heap as the
BerkOS page engine. A collection after a native call can reclaim cells
held during that call. Growing the heap adds blocks without copying
older ones. The 16 MiB stack and
1.5 GiB memory ceiling accommodate nested scripts and temporary GPU
uploads. The ceiling is a limit on growth, not an up-front allocation.

## Embedding

BerkOS stages [session.mjs](session.mjs), [engine.mjs](engine.mjs) and
[streams.mjs](streams.mjs) alongside the display and network adapters
in [live](../live). Its asset builder supplies `transport.mjs` from the
Wisp and policy modules of unkernel 8c60aa6. It also copies the browser’s
font and serves the Wasm image as `application/wasm`.

Use a secure browser context with WebAssembly JSPI, WebGPU and
WebTransport in workers. The supervisor supplies a viewport, a frame
budget and one input per frame. Present the returned RGBA bytes, then
send another input or a tick. Terminate the worker on close. Background
tabs, disabled graphics and browser memory limits can interrupt a session.

Blood owns HTTP, cookies, TLS and secure WebSockets. The same-origin
WebSocket relay carries encrypted streams to a limited set of public
Spawn hosts on port 443. It checks the destination again at the network
boundary. The host worker provides the GPU and direct WebTransport
connections to certificate-pinned public IPv4 endpoints. These adapters
implement the subset used here. They do not implement every web API.

The canvas adapter records copies by value when a page encodes them.
It presents at the end of a turn, with at most one readback in flight
and one newer frame waiting per surface. The resource table limits each
device to 8,192 handles and charges at most 128 MiB for buffers, queries
and texture storage. This is an accounting limit. It excludes driver
overhead and shader compilation.

The production relay expects exact HTTPS origins, a trusted loopback
ingress and an overwritten client-address header. It issues short-lived
origin-bound grants and limits the number, duration and volume of sessions.
Keep this configuration separate from the loopback-only development mode.

For the earlier Linux display prototype, see [live/README.md](../live/README.md).
