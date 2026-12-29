import { readFileSync } from 'node:fs'

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Review the upstream JS heap at ' + before)
  return source.replace(before, after)
}

function prepareCollector(source) {
  if (!source.includes('const REGION: u32 = 32768')) throw Error('Review the JS region size.')
  // Script metadata is charged against the limit but cannot be reclaimed
  // by sweeping cells. Collect the older generation after a native returns.
  source = replaceOnce(source, 'rt.gc_at = std.num.max(rt.gc_min, rt.live_bytes)',
    'rt.gc_at = std.num.max(rt.gc_min, std.num.min(8_388_608, rt.live_bytes.saturating_sub(rt.metadata_bytes)))')
  source = replaceOnce(source, 'rt.full_due = partial && heap_pressure(rt)', 'rt.full_due = partial')

  // Digits are the only borrowed slice of the word array. A BigInt's
  // magnitude can now cross a region boundary.
  source = replaceOnce(source, 'v: Value) -> [u64] {', 'v: Value) -> Vec<u64> {')
  source = replaceOnce(source, '    rt.heap[at + 1..at + 1 + rt.heap[at].to_u32().to_u64()]',
    `    let n = rt.heap.read(at).to_u32().to_u64()
    let words: Vec<u64> = Vec.with_capacity(n)
    for i in 0..n { words.push(rt.heap.read(at + 1 + i)) }
    move words`)
  const growth = source.match(/^const NO_WORDS: [^\n]+\n\npriv fn grow_words\([^]*?^\}/gm)
  if (growth?.length !== 1) throw Error('Review JS word allocation.')
  return source.replace(growth[0], readFileSync(new URL('word-heap.blood', import.meta.url), 'utf8').trimEnd())
}

// Only the disposable Wasm build changes representation. The engine still
// owns every cell index, allocation decision, root and collection pass.
export function prepareHeap(file, source) {
  switch (file) {
    case 'js/runtime.blood':
      source = replaceOnce(source, 'pub heap: Vec<u64>', 'pub heap: WordHeap')
      break
    case 'js/realm.blood':
      source = replaceOnce(source, 'heap: [KIND_LIST.to_u64() << 32, 0]', 'heap: initial_heap()')
      break
    case 'js/heap.blood':
      source = prepareCollector(source)
      break
    case 'web/idb_control.blood':
    case 'web/worker_wire.blood':
      source = replaceOnce(source, 'std.slice.to_vec(words)', 'move words')
      break
    case 'web/html_proxy.blood':
      source = replaceOnce(source, 'std.slice.to_vec(rt.bigint_digits(v))', 'rt.bigint_digits(v)')
      break
    case 'js/lib_iterator_more.blood':
      // Allocate before borrowing the heap for the store.
      source = replaceOnce(source, 'rt.heap[out.ix() + 1] = rt.new_list(n).to_u64()',
        'let list = rt.new_list(n)\n        rt.heap[out.ix() + 1] = list.to_u64()')
      break
  }

  // In the pinned source every store is the final statement on its line
  // or in an inline block. Keep its closing brace outside the method call.
  let writes = 0, reads = 0
  const methods = {'=':'write', '|=':'set_bits', '&=':'keep_bits'}
  source = source.replace(/\brt\.heap\[([^\[\]\n]+)\] ([|&]?=) (.+)$/gm, (_, index, op, rhs) => {
    const end = rhs.endsWith(' }') && !rhs.includes('{') ? ' }' : ''
    const value = rhs.slice(0, rhs.length - end.length)
    if (value.includes(';') || value.split('{').length !== value.split('}').length)
      throw Error('Review the word store in ' + file)
    // Two vector loops already index in u64. The literal takes its
    // type from the parameter. Cell IDs elsewhere are u32.
    const wide = index === '0' || index === 'first + i' || index === 'list.to_u64() + 1 + i'
    const at = wide ? index : `(${index}).to_u64()`
    writes++
    return `rt.heap.${methods[op]}(${at}, ${value})${end}`
  })
  // A handful of loads also index another array inside the subscript.
  while (source.includes('rt.heap[')) {
    const next = source.replace(/\brt\.heap\[((?:[^\[\]\n]|\[[^\[\]\n]+\])+)\]/g, (_, index) => {
      reads++
      return `rt.heap.read((${index}).to_u64())`
    })
    if (source === next) throw Error('Review the word load in ' + file)
    source = next
  }
  return {source, reads, writes}
}
