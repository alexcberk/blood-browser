import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTransportSnapshot, SNAPSHOT_MS, TRANSPORT_HOSTS, transportPolicy, transportSnapshot, transportResolver } from './transport-addresses.mjs'

// Synthetic resolver results only. These addresses are never contacted.
const now = 100_000
const answers = [['9.87.65.43'], ['11.22.33.44']]
const closed = { connectSources: [], header: undefined }
const testOptions = { timeout: 500 }

test('resolves only the two configured hosts and produces exact HTTPS/443 origins', testOptions, async () => {
  const queried = []
  const snapshot = await resolveTransportSnapshot({
    resolve(host) {
      queried.push(host)
      return answers[queried.length - 1]
    },
    now: () => now,
  })
  assert.deepEqual(queried, TRANSPORT_HOSTS)
  const policy = transportPolicy(snapshot, now)
  assert.deepEqual(policy.connectSources, ['https://9.87.65.43:443', 'https://11.22.33.44:443'])
  assert.deepEqual(JSON.parse(policy.header), { expiresAt: now + SNAPSHOT_MS, addresses: ['9.87.65.43', '11.22.33.44'] })
})

test('rejects incomplete, ambiguous, reserved, and noncanonical DNS replies', testOptions, () => {
  const [first, second] = answers
  for (const set of [
    [first], [first, second, first], [first, ,], [first, []], [first, first], [first, [...second, ...first]],
    ...['127.0.0.1', '192.0.2.1', '168.63.129.16', '::ffff:11.22.33.44', '011.22.33.44', '9.8.7.6\n']
      .map(address => [first, [address]]),
  ]) assert.equal(transportSnapshot(set, now), null)
})

test('expiration, failed refreshes and invalid snapshots produce no CSP additions or header', testOptions, async () => {
  const snapshot = transportSnapshot(answers, now)
  assert.deepEqual(transportPolicy(snapshot, now + SNAPSHOT_MS), closed)
  assert.deepEqual(transportPolicy(snapshot, now - 1), closed)
  assert.deepEqual(transportPolicy({ ...snapshot, addresses: ["1.2.3.4; img-src *", answers[1][0]] }, now), closed)
  const failed = await resolveTransportSnapshot({
    resolve() { throw Error('synthetic DNS error') },
    now: () => now,
  })
  assert.deepEqual(transportPolicy(failed, now), closed)
  const timedOut = await resolveTransportSnapshot({
    resolve: () => new Promise(() => {}),
    now: () => now,
    timeoutMs: 20,
  })
  assert.deepEqual(transportPolicy(timedOut, now), closed)
})

test('rotation replaces the old address instead of retaining it in the allowlist', testOptions, () => {
  const before = transportSnapshot(answers, now)
  const after = transportSnapshot([answers[0], ['12.11.10.9']], now + 1000)
  assert.ok(transportPolicy(before, now).connectSources.includes('https://11.22.33.44:443'))
  assert.deepEqual(transportPolicy(after, now + 1000).connectSources, ['https://9.87.65.43:443', 'https://12.11.10.9:443'])
})

test('the worker policy and trust response share a fresh lookup', testOptions, async () => {
  let calls = 0, time = now
  const policy = transportResolver({now:()=>time, resolve:async name => {
    calls++
    return answers[TRANSPORT_HOSTS.indexOf(name)]
  }})
  assert.equal(calls,0)
  const [worker, trust] = await Promise.all([policy(),policy()])
  assert.deepEqual(worker,trust)
  assert.equal(calls,2)
  time += SNAPSHOT_MS
  const next = await policy()
  assert.notEqual(next.header,worker.header)
  assert.equal(calls,4)
})
