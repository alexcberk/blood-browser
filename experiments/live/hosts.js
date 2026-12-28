// Shared by the browser adapter and the Node relay. The relay enforces it.
export const HOSTS = Object.freeze(['www.spawn.co', 'wall.spawn.co', 'play.spawn.co', 'spawn.co', 'spawnfile.io'])
export function spawnHost(host) {
  return typeof host === 'string' &&
    (HOSTS.includes(host) || /^\d{1,2}\.us-east-1-atl-2a\.hosts\.hosts\.spawn\.world$/.test(host))
}
export const RELAY_PATH = '/spawn-relay/'
export const CA_PATH = '/spawn-ca.pem'
export const DNS_PATH = '/spawn-dns/'
