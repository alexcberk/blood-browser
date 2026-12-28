import { libraries, gameURL } from './catalog.mjs'
import { encode, receive } from './wire.mjs'

export async function startDisplay({ vm, id, graphics, screen, status, failure }) {
  const url = gameURL(id)
  const setup = await vm.exec('sh', ['-ec', [
    'mkdir -p /lib /etc/ssl/certs',
    'cp /mnt/pkg/*.so.* /lib/',
    'cp /mnt/pkg/blood-browser /mnt/pkg/driver.js /tmp/',
    'chmod +x /lib/ld* /tmp/blood-browser',
    'cp /mnt/pkg/cert.pem /etc/ssl/certs/ca-certificates.crt',
    'cp /mnt/pkg/cert.pem /etc/ssl/cert.pem',
    'uname -m',
  ].join('\n')])
  if (setup.exitCode || setup.stdout.trim() !== 'aarch64') throw Error('Cannot start ARM64 display')
  status('Linux ARM64')
  const child = await vm.spawn('/tmp/blood-browser', ['display', url, '/tmp/driver.js'], { pty: false })
  const writer = child.stdin.getWriter()
  let stopped = false
  const send = (kind, owner = 0, text, bytes) => {
    if (!stopped) return writer.write(encode(kind, owner, text, bytes))
  }
  const device = graphics((owner, reply, data) => {
    const header = send(3, owner, JSON.stringify(reply))
    if (!data?.length) return header
    return Promise.all([header, send(3, owner, '', data)])
  })
  const failed = err => { if (!stopped) failure(err) }
  child.stderr.pipeTo(new WritableStream({write() { status('Browser diagnostic') }})).catch(failed)
  const stream = receive(child.stdout, async (kind, owner, text, bytes) => {
    if (stopped) return
    if (kind === 1) screen(bytes)
    else if (kind === 2 && owner) await device.request(owner, JSON.parse(text), bytes)
    else if (kind === 3) status(text)
    else throw Error('Unknown display message')
  })
  stream.catch(failed)
  child.ended.then(end => failed(Error('Blood exited (' + (end.code ?? end.signal ?? end.type) + ')')), failed)
  return {
    input: event => send(2, 0, JSON.stringify(event)),
    ack: () => send(1),
    async close() {
      if (stopped) return
      const pending = send(0)
      stopped = true
      device.close()
      await pending?.catch(() => {})
      await writer.close().catch(() => {})
    }
  }
}

export async function loadGuest(read, ca, driver) {
  const files = { 'cert.pem': await ca, 'driver.js': new TextEncoder().encode(driver) }
  await Promise.all([...libraries, 'blood-browser'].map(async file => { files[file] = await read(file) }))
  return { '/mnt/pkg': files }
}
