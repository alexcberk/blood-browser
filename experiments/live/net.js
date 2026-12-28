// Browser-safe network for a guest in a web worker. No Node imports.
// The guest's TLS stays end to end; the relay only carries its bytes.
import { spawnHost, RELAY_PATH, CA_PATH, DNS_PATH } from './hosts.js'

const relayUrl = (origin) => origin.replace(/^http/, 'ws') + RELAY_PATH

/** For createKernel({ worker: false, net }) inside your own worker.
 * wispBackend comes from the unkernel SDK (vendor/web.mjs). */
export function spawnNet(wispBackend, { policyBackend, origin = location.origin, headers, log } = {}) {
  // Wisp normally assigns 198.18/15 aliases. Blood rightly treats those
  // addresses as private. Give it genuine public DNS answers instead.
  const answers = new Map()
  const wisp = wispBackend(relayUrl(origin), { headers, log })
  // Several virtual hosts can share an address. Connect by the verified TLS
  // name, checking the guest's selected address before forwarding any bytes.
  const gated = policyBackend(wisp, ({ host, transport, protocol, port, name }) =>
    transport === 'tcp' && protocol === 'tls' && port === 443 &&
    spawnHost(name) && host === answers.get(name), { connectByName: true, timeoutMs: 6500 })
  return {
    connect: gated.connect,
    close: gated.close,
    async lookup(name) {
      const host = name.toLowerCase().replace(/\.$/, '')
      if (spawnHost(host)) {
        const r = await fetch(origin + DNS_PATH + host, { credentials: 'omit', signal: AbortSignal.timeout(6500) })
        if (!r.ok) throw Object.assign(Error('No public answer'), { code: 'ENOTFOUND' })
        const address = await r.text()
        answers.set(host, address)
        return [address]
      }
      log?.('refused DNS ' + host)
      throw Object.assign(Error('Out of scope'), { code: 'ENOTFOUND' })
    },
  }
}

/** For createKernel({ worker: true, net }), where objects cannot cross threads. */
export const spawnNetSpec = (origin = location.origin) => ({
  kind: 'net',
  backend: { kind: 'wisp', servers: relayUrl(origin) },
})

/** Node's root certificates as PEM bytes, for the guest's own TLS checks. */
export async function spawnCa(origin = location.origin) {
  return (await spawnTrust(origin)).ca
}

export async function spawnTrust(origin = location.origin) {
  const r = await fetch(origin + CA_PATH, { credentials: 'omit', signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw Error('Spawn certificates unavailable')
  const ca = new Uint8Array(await r.arrayBuffer())
  const policy = JSON.parse(r.headers.get('x-spawn-transport') ?? 'null')
  if (!Number.isSafeInteger(policy?.expiresAt) || policy.expiresAt <= Date.now() ||
      !Array.isArray(policy.addresses) || policy.addresses.length !== 2 ||
      !policy.addresses.every(a => typeof a === 'string' && /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(a)))
    return {ca}
  return {ca,transport:{origins:policy.addresses.map(a => 'https://'+a),expiresAt:policy.expiresAt}}
}
