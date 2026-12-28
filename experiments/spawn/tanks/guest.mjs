import { limit } from '../page.mjs'

export const libraries = [
  'ld-linux-aarch64.so.1', 'libm.so.6', 'libc.so.6', 'libdl.so.2', 'libpthread.so.0',
]
export const gameURL = 'http://solo.test/'

function endpoint(child) {
  return new Promise((resolve, reject) => {
    child.ended.then(() => reject(Error('Blood Browser exited during startup')), reject)
    for (const stream of [child.stdout, child.stderr]) {
      let output = ''
      stream.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({
        write(chunk) {
          output = (output + chunk).slice(-512)
          const match = output.match(/\/devtools\/browser\/[a-f0-9-]{36}/)
          if (match) resolve(match[0])
        },
      })).catch(reject)
    }
  })
}

// All requests are served from the supplied files. There is no fallback network.
export async function guest({ createKernel, fetchRoutes, connect, kernel, pkg, files, status = () => {} }) {
  const net = fetchRoutes(undefined, {
    'solo.test'(request) {
      const file = files.get(new URL(request.url).pathname)
      if (!file) return new Response(null, { status: 404 })
      return new Response(file.body, { headers: { 'Content-Type': file.type } })
    },
  })
  let vm
  async function close() {
    net.close()
    if (vm) await limit(vm.stop(), 4000, 'Linux shutdown')
  }
  try {
    status('Booting ARM64 Linux')
    vm = await limit(createKernel({
      kernel, worker: false, memoryMiB: 256, net, mounts: { '/mnt/pkg': pkg },
    }), 20000, 'Kernel start')
    const setup = await limit(vm.exec('sh', ['-c',
      'mkdir -p /lib && cp /mnt/pkg/*.so.* /lib/ && cp /mnt/pkg/blood-browser /tmp/ && chmod +x /lib/ld* /tmp/blood-browser',
    ]), 10000, 'Linux setup')
    if (setup.code || setup.exitCode) throw Error(setup.stderr)
    status('Starting Blood Browser')
    const child = await limit(vm.spawn('/tmp/blood-browser', ['serve', '--cdp'], { pty: false }), 8000, 'Spawn')
    const path = await limit(endpoint(child), 20000, 'Blood startup')
    const cdp = await limit(connect(vm, path), 5000, 'CDP open')
    // BerkOS's CDP connection must finish reading each reply before the next command.
    let pending = Promise.resolve()
    function send(method, params, sessionId) {
      pending = pending.then(() => limit(cdp(method, params, sessionId), 15000, method))
      return pending
    }
    return { send, close }
  } catch (error) {
    await close()
    throw error
  }
}
