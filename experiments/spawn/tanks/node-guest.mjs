import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { guest, libraries } from './guest.mjs'

export async function boot(directory, bin, files) {
  const local = path => pathToFileURL(resolve(directory, path))
  const { createKernel, fetchRoutes, checkSupport } = await import(local('vendor/web.mjs'))
  const { connect } = await import(local('cdp.js'))
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  const kernel = await readFile(local('vendor/unkernel.wasm'))
  const pkg = { 'blood-browser': new Uint8Array(await readFile(bin)) }
  await Promise.all(libraries.map(async name => {
    pkg[name] = new Uint8Array(await readFile(local('vendor/' + name)))
  }))
  return guest({ createKernel, fetchRoutes, connect, kernel, pkg, files, status: console.log })
}
