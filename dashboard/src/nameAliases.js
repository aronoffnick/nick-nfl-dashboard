// First-name aliases. Keep in step with pipeline/nflboard/aliases.py.
// Used only after an ESPN id and the exact name both miss, and only inside one team.

export const FIRST_NAME_GROUPS = [
  ['joshua', 'josh'],
  ['matthew', 'matt'],
  ['christopher', 'chris'],
  ['michael', 'mike'],
  ['nicholas', 'nick'],
  ['william', 'will'],
  ['robert', 'rob', 'bob'],
  ['kenneth', 'ken'],
  ['daniel', 'dan'],
  ['benjamin', 'ben'],
  ['zachary', 'zach'],
]

export function aliasNames(normalized) {
  const parts = String(normalized || '').split(' ')
  if (parts.length < 2) return []
  const [first, ...rest] = parts
  const group = FIRST_NAME_GROUPS.find(names => names.includes(first))
  if (!group) return []
  return group.filter(name => name !== first).map(name => [name, ...rest].join(' '))
}
