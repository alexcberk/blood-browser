// Shared by the browser adapter and the Node relay. The relay enforces it.
export const HOSTS = Object.freeze(['www.spawn.co', 'wall.spawn.co', 'play.spawn.co', 'spawn.co', 'spawnfile.io'])
export function spawnHost(host) {
  return typeof host === 'string' &&
    (HOSTS.includes(host) || /^[a-z0-9]{33}-[a-z0-9]{6}\.spawnfile\.io$/.test(host) ||
     /^(?:any|\d{1,3})\.[a-z]{2}-[a-z]+-\d(?:-[a-z]{3}-\d[a-z])?\.(?:actors|hosts)\.hosts\.spawn\.world$/.test(host))
}
export const RELAY_PATH = '/spawn-relay/'
export const RELAY_PROTOCOL = 'berkos.wisp.v1'
export const CA_PATH = '/spawn-ca.pem'
export const DNS_PATH = '/spawn-dns/'

// Spawn announces its WebTransport peers as certificate-pinned public IPv4
// addresses. Use the same exclusion ranges for relay DNS answers and QUIC.
const reserved = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['192.88.99.0', 24], ['168.63.129.16', 32], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]

export function isPublicIPv4(address) {
  if (typeof address !== 'string') return false
  const fields = address.split('.')
  if (fields.length !== 4 || fields.some(n => !/^(?:0|[1-9]\d{0,2})$/.test(n) || +n > 255)) return false
  const value = fields.reduce((v,n) => (v << 8) | Number(n),0)
  return !reserved.some(([network,bits]) => {
    const base = network.split('.').reduce((v,n) => (v << 8) | Number(n),0)
    return ((value ^ base) >>> (32-bits)) === 0
  })
}
