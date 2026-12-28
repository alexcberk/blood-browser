const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

// Length-delimited packets. GPU uploads go across as bytes, without Base64.
export function encode(kind, owner = 0, text = '', bytes = new Uint8Array()) {
  const body = encoder.encode(text)
  if (body.length > 1048576 || bytes.byteLength > 16777216) throw Error('Display packet too large')
  const result = new Uint8Array(16 + body.length + bytes.byteLength)
  const view = new DataView(result.buffer)
  for (const [i, value] of [kind, owner, body.length, bytes.byteLength].entries()) view.setUint32(i * 4, value, true)
  result.set(body, 16)
  result.set(bytes, 16 + body.length)
  return result
}

export async function receive(stream, accept) {
  let buffer = new Uint8Array(16384), n = 0
  for await (const chunk of stream) {
    if (n + chunk.length > 32 * 1024 * 1024) throw Error('Invalid display stream')
    if (n + chunk.length > buffer.length) {
      const larger = new Uint8Array(Math.max(buffer.length * 2, n + chunk.length))
      larger.set(buffer.subarray(0, n))
      buffer = larger
    }
    buffer.set(chunk, n)
    n += chunk.length
    const view = new DataView(buffer.buffer)
    let offset = 0
    while (n - offset >= 16) {
      const kind = view.getUint32(offset, true), owner = view.getUint32(offset + 4, true)
      const size = view.getUint32(offset + 8, true), binary = view.getUint32(offset + 12, true)
      if (size > 1048576 || binary > 16777216) throw Error('Invalid display packet length')
      const first = offset + 16, last = first + size + binary
      if (last > n) break
      const text = decoder.decode(buffer.subarray(first, first + size))
      await accept(kind, owner, text, buffer.slice(first + size, last))
      offset = last
    }
    if (offset) {
      buffer.copyWithin(0, offset, n)
      n -= offset
    }
  }
  if (n) throw Error('Incomplete display packet')
}
