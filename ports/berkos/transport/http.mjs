// One anonymous HTTP hop per Blood request. The worker owns navigation, decoding,
// the DOM and script execution. Origin headers are data, never response headers.
import http from 'node:http'
import https from 'node:https'
import {Resolver} from 'node:dns/promises'
import {isIP} from 'node:net'
import {networkInterfaces} from 'node:os'
import {once} from 'node:events'
import ipaddr from './ipaddr.cjs'

const maxBody = 12 * 1024 * 1024
const maxInput = 16384
const minute = 60000
const requestsPerMinute = 180
const bytesPerMinute = 48 * 1024 * 1024
const burstMinutes = 2
const clients = new Map()
let active = 0

class Refusal extends Error {
  constructor(status) { super(); this.status = status }
}

function reserve(key) {
  const now = performance.now()
  for (const [id, client] of clients) {
    if (!client.active && now - client.updated >= burstMinutes * minute) clients.delete(id)
  }
  if (!clients.has(key)) {
    if (clients.size >= 512) throw new Refusal(429)
    clients.set(key, {active:0, requests:0, bytes:0, updated:now})
  }
  const client = clients.get(key)
  // Two page loads can arrive back to back. Only requests get the
  // larger burst. Refill both allowances at their sustained rates.
  const elapsed = (now - client.updated) / minute
  client.requests = Math.max(0, client.requests - elapsed * requestsPerMinute)
  client.bytes = Math.max(0, client.bytes - elapsed * bytesPerMinute)
  client.updated = now
  if (active >= 12 || client.active >= 6 ||
      client.requests + 1 > burstMinutes * requestsPerMinute || client.bytes >= bytesPerMinute)
    throw new Refusal(429)
  active++
  client.active++
  client.requests++
  return client
}

function publicAddress(address, local) {
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast' || local.has(ip.toString())) return false
  if (ip.kind() === 'ipv4') return address !== '168.63.129.16'
  return (ip.parts[0] & 0xe000) === 0x2000
}

async function resolvePublic(url, signal) {
  const host = url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'')
  let answers
  if (isIP(host)) answers = [host]
  else {
    if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host) || host.includes('..') ||
        /\.(?:arpa|internal|local|localhost|invalid|test|onion|home|lan)$/.test(host)) throw new Refusal(403)
    const resolver = new Resolver({timeout:2400, tries:2})
    signal.addEventListener('abort', () => resolver.cancel(), {once:true})
    const lookup = async request => {
      try { return await request } catch (error) {
        if (['ENODATA','ENOTFOUND'].includes(error.code)) return []
        throw error
      }
    }
    answers = (await Promise.all([lookup(resolver.resolve4(host)), lookup(resolver.resolve6(host))])).flat()
  }
  if (!answers.length) throw new Refusal(502)
  const local = new Set(Object.values(networkInterfaces()).flat().map(a=>ipaddr.parse(a.address).toString()))
  if (!answers.every(address=>publicAddress(address,local))) throw new Refusal(403)
  return answers[0]
}

async function readRequest(request) {
  const headers = request.headers
  const origin = headers.origin
  if (!origin || headers['content-type'] !== 'application/json' ||
      (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin') ||
      !(origin === 'https://'+headers.host ||
        (origin === 'http://'+headers.host && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(headers.host)))) {
    throw new Refusal(403)
  }
  if (Number(headers['content-length']) > maxInput) throw new Refusal(413)
  const parts = []
  let size = 0
  for await (const chunk of request) {
    if ((size += chunk.length) > maxInput) throw new Refusal(413)
    parts.push(chunk)
  }
  try {
    const {url:href, method, accept, origin:pageOrigin = ''} = JSON.parse(Buffer.concat(parts))
    if (typeof href !== 'string' || href.length > 8192 || !['HEAD','GET'].includes(method) ||
        typeof accept !== 'string' || !/^[\x20-\x7e]{1,512}$/.test(accept)) throw new Refusal(403)
    const url = new URL(href)
    if (!['https:','http:'].includes(url.protocol) || url.port || url.username || url.password)
      throw new Refusal(403)
    // Only the serialized origin chosen by Blood travels on CORS requests.
    // The outer page's Origin, its cookies and its other headers stay here.
    if (typeof pageOrigin !== 'string' || pageOrigin.length > 512) throw new Refusal(403)
    if (pageOrigin && pageOrigin !== 'null') {
      const page = new URL(pageOrigin)
      if (!['https:','http:'].includes(page.protocol) || page.port || page.origin !== pageOrigin)
        throw new Refusal(403)
    }
    url.hash = ''
    return {url,method,accept,pageOrigin}
  } catch { throw new Refusal(403) }
}

function responseHead(input) {
  const skip = new Set(['connection','transfer-encoding','keep-alive','upgrade','trailer','proxy-connection'])
  const lines = ['HTTP/1.1 ' + input.statusCode + ' ' + input.statusMessage]
  for (let i = 0; i < input.rawHeaders.length; i += 2) {
    const name = input.rawHeaders[i]
    if (!skip.has(name.toLowerCase())) lines.push(name + ': ' + input.rawHeaders[i+1])
  }
  const data = Buffer.from(lines.join('\r\n') + '\r\n\r\n','latin1')
  if (data.length > 65536) throw new Refusal(413)
  return data
}

export async function transport(request, response) {
  response.setHeader('Cache-Control','private, no-store, no-transform')
  response.setHeader('Content-Type','application/octet-stream')
  response.setHeader('Cross-Origin-Resource-Policy','same-origin')
  response.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; sandbox")
  response.setHeader('X-Content-Type-Options','nosniff')
  const abort = new AbortController()
  const {signal} = abort
  const timer = setTimeout(()=>abort.abort(),16000)
  response.once('close',()=>abort.abort())
  const stopReading = () => { if (!request.complete) request.destroy() }
  signal.addEventListener('abort',stopReading,{once:true})
  let client, outgoing
  try {
    const ip = request.headers['cf-connecting-ip']
    client = reserve(isIP(ip) ? ip : request.socket.remoteAddress)
    const {url,method,accept,pageOrigin} = await readRequest(request)
    const address = await resolvePublic(url,signal)
    signal.throwIfAborted()
    const family = isIP(address)
    const protocol = url.protocol === 'https:' ? https : http
    // Never perform another lookup after validation or reuse a pooled socket.
    // The original host remains the TLS name, certificate identity and Host.
    outgoing = protocol.request(url, {
      agent:false, family, autoSelectFamily:false, signal, method, maxHeaderSize:49152,
      lookup(_host,_options,done) { done(null,address,family) },
      headers:{'User-Agent':'BloodBrowser/0.1.12 (BerkOS)',Accept:accept,...(pageOrigin && {Origin:pageOrigin}),
        'Accept-Language':'en-US,en;q=0.9','Accept-Encoding':'identity',Connection:'close'}
    })
    outgoing.on('error',()=>{})
    const result = once(outgoing,'response',{signal})
    outgoing.end()
    const [input] = await result
    if (method === 'GET' && Number(input.headers['content-length']) > maxBody) throw new Refusal(413)
    let size = 0
    response.write(responseHead(input))
    for await (const chunk of input) {
      size += chunk.length
      client.bytes += chunk.length
      if (size > maxBody || client.bytes > bytesPerMinute) throw new Refusal(413)
      if (!response.write(chunk)) await once(response,'drain',{signal})
    }
    if (!input.complete) throw new Refusal(502)
    response.end()
  } catch (error) {
    if (response.headersSent) response.destroy()
    else if (!response.destroyed) response.writeHead(error instanceof Refusal ? error.status : 502).end()
  } finally {
    clearTimeout(timer)
    outgoing?.destroy()
    if (client) { client.active--; active-- }
  }
}
