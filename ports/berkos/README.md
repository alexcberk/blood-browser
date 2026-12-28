# Run Blood Browser inside BerkOS

[Up](https://two.alexcberk.com/#browser/up) and
[PianoTuner](https://two.alexcberk.com/#browser/piano) use this target.
Choose **Blood** in either browser window to start it.

## Build and run

Use Bash, GNU `timeout`, Node 22.7 or newer, and `shasum`. Install
[Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25)
with its matching standard store, [WASI SDK 35](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-35)
and [Binaryen 134.a](https://github.com/WebAssembly/binaryen/releases/tag/version_134.a).
Put `blood` and `wasm-opt` on PATH. The first build needs access to the
four public Git dependencies in [package.lock](package.lock).

From the fork root, with `WASI_SDK_PATH` set to the SDK directory, run

```sh
export BLOOD_CC="$WASI_SDK_PATH/bin/clang"
export BLOOD_WASM_LD="$WASI_SDK_PATH/bin/wasm-ld"
timeout -k 5 500 ports/berkos/build </dev/null
timeout -k 2 15 node ports/berkos/render.mjs </dev/null
```

The [example host](render.mjs) opens an HTML document, sends a keystroke
and resizes the viewport. Each frame reports the visible text and RGBA
buffer size. The desktop builds this same target as
`out/berkos/browser.wasm`. The reference image is 16,772,105 bytes with
SHA-256 `d97cd008863ba4bf83d75c2488a274593ad4581700385d5e500dbe366a21db60`.

## Where the work happens

- [build](build) copies the checked-out engine into a temporary workspace.
  [prepare.mjs](prepare.mjs) copies a pure cookie-site helper and updates
  field visibility for Blood 0.0.25. The native workspace stays untouched.
- [page.blood](page.blood) opens an offline `web.Page` and handles input,
  layout and painting. [main.blood](main.blood) exports `browser_run` and
  imports only `env.berkos_frame`. Binaryen Asyncify suspends that call
  until the next event.
- [engine.js](engine.js) copies the pixels and reading text out of Wasm.
  Events are `key`, `click`, `wheel` and `resize`. The page keeps its own
  JavaScript heap. A viewport can range from 300 × 180 to 720 × 560.

Use a dedicated worker with a deadline for each page. The host supplies
trusted, self-contained HTML and font bytes. The engine has no general URL
loader. BerkOS supplies a local puzzle or a document assembled from two
fixed PianoTuner pages. The display budget limits each frame, not total
engine memory or CPU time.

## Attribution

This target uses the [upstream engine](../../pkg/engine/), the
[Blood toolchain](https://github.com/anomalyco/blood/tree/v0.0.25) and
the upstream [LabWeb font](../../tests/corpus/Lato-OFL.txt). See the
[MIT license](../../LICENSE), [third-party notices](../../THIRD-PARTY.md),
[Unicode license](../../UNICODE-LICENSE.txt) and the
[distribution credits and source links](https://two.alexcberk.com/guest/sources.html).
