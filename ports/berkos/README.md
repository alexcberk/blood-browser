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
The reference `out/berkos/browser.wasm` built on macOS arm64 is 17,520,894
bytes, SHA-256 `7bf307fefd995cd6a9b936e790f4adbf9198f1fff953b0ed2d7521d9dcdb4561`.

## Browser and device boundary

- [build](build) uses a temporary copy of the checked-out packages.
  [compile](compile) connects the Wasm clock, adjusts the stack and
  caps linear memory at 768 MiB. [prepare.mjs](prepare.mjs) resolves a
  package name conflict, moves a shared helper, updates field visibility
  and connects the cooperative event pump. In the Wasm build the JS
  collector excludes script metadata from its collection interval, caps
  allocation debt between requests for collection at 8 MiB and requests
  a full sweep after a partial one. The native workspace is unchanged.
- [WordHeap](word-heap.blood) stores the JS engine's 32,768-word regions
  in separate 256 KiB allocations. A new region preserves existing cell
  IDs without copying the entire heap. [Build preparation](prepare-heap.mjs)
  maps word reads and writes to these regions, including overlapping
  moves and BigInts that span a boundary. The build checks the number
  of load and store sites against the pinned release. Run
  `timeout -k 2 15 z3 -T:12 ports/berkos/browser-heap.smt2 </dev/null`
  to check the [region and copy arithmetic](browser-heap.smt2). The four
  `unsat` results cover valid ranges and assume successful allocation.
  The model does not verify the compiler or the complete browser.
- [page.blood](page.blood) creates a live upstream `web.Page`. Blood
  owns the document, script heap, event handlers, navigation, layout
  and rasterization. [main.blood](main.blood) pumps browser and network
  events. Asyncify suspends the page between host calls.
- [transport.blood](transport.blood) connects the existing `netio`
  dispatcher to anonymous HTTP exchanges. Blood parses the response
  head and processes the original body, redirects and nested resources.
  [platform.blood](platform.blood) denies raw sockets.
- [engine.js](engine.js) exchanges input, resize and timer events for
  frames, reading text and navigation metadata. When the root requests
  `touch-action: none`, the frame sets `direct`. Hosts can forward
  individual pointer and key transitions so scripts can track a held
  key or multiple touches. Run it in a dedicated worker with an
  independent deadline. The browser host reads same-origin files
  without credentials or redirects and sends other requests to
  `/net/http`, or can supply an equivalent exchange function. The host
  never inserts remote markup into its DOM.

## Network limits

The [HTTP device](transport/http.mjs) performs DNS resolution, connection
and certificate verification. It sees full URLs and response bodies.
It processes one hop at a time and returns headers and bytes as binary
data. Use it only for public content. Do not enter passwords or private links.

The device accepts anonymous GET and HEAD requests on the standard HTTP
and HTTPS ports. It rejects nonpublic addresses and local interfaces, pins
a validated address per request and limits body size to 12 MiB. Response
fields have a separate 64 KiB allowance. The bridge checks the actual
receive capacity and rejects an oversized resource with status 413.
For CORS requests, Blood supplies the page's serialized origin. Cookies,
authenticated sessions, uploads, raw TCP and WebSockets are unavailable.
The server needs permission to enumerate its interfaces. Origin checks
help protect browsers but do not authenticate clients. Public operators
should also impose request and bandwidth limits at their edge.

The device allows up to six simultaneous requests per client and twelve
in total. A client can start with up to 360 requests and 48 MiB of bodies.
Those allowances refill at 180 requests and 48 MiB per minute.

Pages can use POST even for a search. If the address changes and the
site shows an offline message, refresh to request that address with GET.
The [upstream media implementation](../../pkg/engine/web/html_media_types.blood)
does not decode video. The port has no alternate renderer for media sites.

## Attribution

This target uses the [upstream engine](../../pkg/engine/), the
[Blood toolchain](https://github.com/anomalyco/blood/tree/v0.0.25) and
the upstream [LabWeb font](../../tests/corpus/Lato-OFL.txt). See the
[MIT license](../../LICENSE), [third-party notices](../../THIRD-PARTY.md),
[Unicode license](../../UNICODE-LICENSE.txt) and the
[distribution credits and source links](https://two.alexcberk.com/guest/sources.html).
[The vendored ipaddr.js 2.5.0 source](transport/ipaddr.cjs) carries its
[MIT notice](transport/ipaddr.LICENSE).
