import { isPublicIPv4, publicAddresses } from './relay.mjs'

export const TRANSPORT_HOSTS = Object.freeze([
  '2.us-east-1-atl-2a.hosts.hosts.spawn.world',
  '3.us-east-1-atl-2a.hosts.hosts.spawn.world',
])
export const TRANSPORT_HEADER = 'x-spawn-transport'
export const SNAPSHOT_MS = 60_000

export function transportSnapshot(answers, now) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - SNAPSHOT_MS ||
      !Array.isArray(answers) || answers.length !== TRANSPORT_HOSTS.length ||
      !Array.from(answers).every(list => Array.isArray(list) && list.length === 1 && isPublicIPv4(list[0])))
    return null
  const addresses = answers.map(list => list[0])
  if (new Set(addresses).size !== TRANSPORT_HOSTS.length) return null
  return Object.freeze({ expiresAt: now + SNAPSHOT_MS, addresses: Object.freeze(addresses) })
}

/** Call on a single, server-owned refresh loop and publish the result atomically. */
export async function resolveTransportSnapshot({ resolve = publicAddresses, now = Date.now, timeoutMs = 2500 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000)
    throw RangeError('Invalid transport DNS deadline')
  const started = now()
  let timer
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Transport DNS deadline exceeded')), timeoutMs)
    })
    const answers = await Promise.race([Promise.all(TRANSPORT_HOSTS.map(host => resolve(host))), deadline])
    return transportSnapshot(answers, started)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Use one active snapshot for the worker CSP and the CA response header. */
export function transportPolicy(snapshot, now) {
  if (!snapshot || !Number.isSafeInteger(snapshot.expiresAt) || !Number.isSafeInteger(now) ||
      now < snapshot.expiresAt - SNAPSHOT_MS || now >= snapshot.expiresAt ||
      !Array.isArray(snapshot.addresses))
    return { connectSources: [], header: undefined }
  const active = transportSnapshot(snapshot.addresses.map(address => [address]), snapshot.expiresAt - SNAPSHOT_MS)
  if (!active) return { connectSources: [], header: undefined }
  return {
    connectSources: active.addresses.map(ip => 'https://' + ip + ':443'),
    header: JSON.stringify(active),
  }
}

// Resolve only for the worker's CSP and its trust request. Avoid background
// traffic on a portfolio visit that never opens a live project.
export function transportResolver(options = {}) {
  let snapshot, pending
  const clock = options.now ?? Date.now
  return async function policy() {
    if (!snapshot || snapshot.expiresAt - clock() < 10_000) {
      pending ??= resolveTransportSnapshot(options).finally(() => { pending = undefined })
      snapshot = await pending
    }
    return transportPolicy(snapshot,clock())
  }
}
