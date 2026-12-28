# Blood Browser for BerkOS

Open [Browser](https://two.alexcberk.com/#browser) and type a public web
address. [Up](https://two.alexcberk.com/#browser/up) and
[PianoTuner](https://two.alexcberk.com/#browser/piano) are bookmarks that
go through the same loader as a typed URL.

## Build and run

Use Bash, GNU `timeout`, a native C compiler, Node 22.7 or newer, and
`shasum`. Install [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25),
[WASI SDK 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35)
and [Binaryen 134.a](https://github.com/WebAssembly/binaryen/releases/tag/version_134.a).
Place `blood` and `wasm-opt` on PATH and set `WASI_SDK_PATH` to the SDK
directory. The build verifies the Blood source archive and the nine
public packages pinned in [package.lock](package.lock).

From the fork root, run

```sh
export BLOOD_CC="$WASI_SDK_PATH/bin/clang"
export BLOOD_WASM_LD="$WASI_SDK_PATH/bin/wasm-ld"
timeout -k 5 500 ports/berkos/build </dev/null
timeout -k 2 50 node ports/berkos/render.mjs https://two.alexcberk.com/guest/sources.html </dev/null
```

The [command-line host](render.mjs) accepts a URL and prints the status,
title, pixel buffer size and reading text. Its temporary HTTP device only
listens on loopback. Use the external deadline even for the example.
The reference `out/berkos/browser.wasm` built on macOS arm64 is 17,451,008
bytes, SHA-256 `1d3f0057d11e00ccb6222459de2879c6b8cd96ae5f83ae1cb6e3ad8744a16092`.

## Browser and device boundary

- [build](build) uses a temporary copy of the checked-out packages.
  [compile](compile) connects the Wasm clock, adjusts the stack and
  caps linear memory at 512 MiB. [prepare.mjs](prepare.mjs) resolves a
  package name conflict, moves a shared helper, updates field visibility
  and connects the cooperative event pump. The native workspace is unchanged.
- [page.blood](page.blood) creates a live upstream `web.Page`. Blood
  owns the document, script heap, event handlers, navigation, layout
  and rasterization. [main.blood](main.blood) pumps browser and network
  events. Asyncify suspends the page between host calls.
- [transport.blood](transport.blood) connects the existing `netio`
  dispatcher to anonymous HTTP exchanges. Blood parses the response
  head and processes the original body, redirects and nested resources.
  [platform.blood](platform.blood) denies raw sockets.
- [engine.js](engine.js) exchanges key, click, wheel, resize and timer
  events for frames, reading text and navigation metadata. Run it in
  a dedicated worker with an independent deadline. The browser host
  sends a request to `/net/http` for each hop, or can supply an equivalent
  exchange function. The host never inserts remote markup into its DOM.

## Network limits

The [HTTP device](transport/http.mjs) performs DNS resolution, connection
and certificate verification. It sees full URLs and response bodies.
It processes one hop at a time and returns headers and bytes as binary
data. Use it only for public content. Do not enter passwords or private links.

The device accepts anonymous GET and HEAD requests on the standard HTTP
and HTTPS ports. It rejects nonpublic addresses and local interfaces, pins
a validated address per request and limits body size to 6 MiB. Cookies,
authenticated sessions, uploads, raw TCP and WebSockets are unavailable.
The server needs permission to enumerate its interfaces. Origin checks
help protect browsers but do not authenticate clients. Public operators
should also impose request and bandwidth limits at their edge.

## Attribution

This target uses the [upstream engine](../../pkg/engine/), the
[Blood toolchain](https://github.com/anomalyco/blood/tree/v0.0.25) and
the upstream [LabWeb font](../../tests/corpus/Lato-OFL.txt). See the
[MIT license](../../LICENSE), [third-party notices](../../THIRD-PARTY.md),
[Unicode license](../../UNICODE-LICENSE.txt) and the
[distribution credits and source links](https://two.alexcberk.com/guest/sources.html).
[The vendored ipaddr.js 2.5.0 source](transport/ipaddr.cjs) carries its
[MIT notice](transport/ipaddr.LICENSE).
