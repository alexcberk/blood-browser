// Every path crossing the boundary is fixed or a content-addressed local PNG.
export async function readGame(read) {
  const manifest = await read('assets.json')
  const assets = JSON.parse(new TextDecoder().decode(manifest))
  if (!Array.isArray(assets) || assets.length > 12 ||
    assets.some(name => typeof name !== 'string' || !/^cdn\/value\.[a-f0-9]{64}\.png$/.test(name))) {
    throw Error('Invalid asset list')
  }
  const files = new Map()
  files.set('/assets.json', { body: manifest, type: 'application/json' })
  await Promise.all(['index.html', 'solo.js', ...assets].map(async name => {
    const type = name === 'index.html' ? 'text/html; charset=utf-8' :
      name === 'solo.js' ? 'text/javascript; charset=utf-8' : 'image/png'
    files.set('/' + name, { body: await read(name), type })
  }))
  files.set('/', files.get('/index.html'))
  return files
}
