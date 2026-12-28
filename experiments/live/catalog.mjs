export const games = Object.freeze({
  'berk-tanks': 'Berk Tanks',
  'berk-ball': 'Berk Ball',
  'judah-s-journey': 'Judah’s Journey',
  'learn-chess': 'Learn Chess',
  'saber-budokai': 'Saber Budokai',
  'unwrapped': 'Unwrapped',
})

export function gameURL(id) {
  if (!Object.hasOwn(games, id)) throw Error('Select a catalog game')
  return 'https://www.spawn.co/@alexcberk/' + id
}

export const libraries = [
  'ld-linux-aarch64.so.1', 'libm.so.6', 'libc.so.6', 'libdl.so.2', 'libpthread.so.0',
]
