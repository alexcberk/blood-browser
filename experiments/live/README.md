# Live pages in the Blood display

For the freestanding WebAssembly build used by BerkOS, see
[the worker port](../port/README.md). This document covers the earlier Linux prototype.

This experimental adapter starts an ARM64 Linux guest in a web worker. Inside the guest, the display command opens the selected HTTPS game as a top-level document. Blood runs the page scripts, dispatches input and renders the view. The outer website supplies the display, a restricted network connection and WebGPU commands through the worker's hardware device. There is no general remote evaluation command.

## Local setup

Use the ARM64 Linux Blood executable from this fork. A desktop browser needs WebAssembly JSPI and WebGPU in workers. The local server uses Node 26, GNU timeout and a clean export of the older Linux-based BerkOS public directory. Its guest bundle supplies the unkernel SDK, Linux image and guest libraries. The matching unkernel source revision is `8c60aa6`. These host files are external prerequisites. The current freestanding desktop cannot substitute for that guest.

From the fork root, point `BERKOS` at a BerkOS Git checkout, `VENDOR` at its provisioned guest vendor directory, `SDK` at the extracted unkernel source and `BROWSER` at the new ARM64 executable.

```sh
bash experiments/live/run-local.sh "$BERKOS" "$VENDOR" "$SDK" "$BROWSER" HEAD 300
```

Open the printed loopback URL. Select **Open Berk Tanks** in the Blood panel. The page can also open a different Spawn project through the catalog. The launcher exports a committed website to a temporary directory, applies `berkos.patch` there and cleans up the export at exit. The last argument limits the session in seconds.

## Checks

The hardware test uses Dawn on macOS. The relay tests make bounded HTTPS connections to public Spawn hosts.

```sh
export CI=1
timeout -k 2 60 npm ci --prefix experiments/live --ignore-scripts --no-fund --no-audit --fetch-retries=0 </dev/null
timeout -k 2 20 node experiments/live/check-gpu.mjs </dev/null
timeout -k 2 30 node experiments/live/check-network.mjs "$BERKOS/public" "$VENDOR" "$SDK" "$BROWSER" </dev/null
```

Run the engine tests from the fork root with the Blood toolchain installed. Keep the external watchdog in addition to the per-test limit.

```sh
CI=1 BLOOD_DEV_BACKEND=llvm BLOOD_JOBS=5 timeout -k 2 420 blood test \
  pkg/engine/web/graphics_port_tests.blood pkg/engine/web/worker_queue_tests.blood \
  pkg/engine/web/worker_tests.blood pkg/engine/web/worker_csp_tests.blood \
  pkg/engine/web/csp_nonce_tests.blood pkg/engine/web/csp_trusted_tests.blood \
  --dev --engine native --timeout 22 --format compact </dev/null
```

## Deployment boundary

This server listens on loopback. It verifies the page origin and allows TLS on port 443 to the catalog's Spawn hosts and the observed regional game servers. The guest verifies certificates. Requests for other hosts, literal IPs, mismatched TLS names, non-TLS connections and UDP are refused.

A public deployment would also need to provision the guest binary, its matching sources and license notices, the worker modules, the DNS and certificate routes, and a separately reviewed relay with appropriate public service limits. Applying the website patch alone does not install these services.
