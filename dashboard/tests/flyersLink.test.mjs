import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../src/props/Flyers.jsx', import.meta.url), 'utf8')

test('See weekly ranking sets the hash to #flyers', () => {
  const params = source.match(/export default function Flyers\(\{([^}]+)\}\)/)[1]
  const onClick = source.match(/onClick=\{\(\) => \{([^}]+)\}\}/)[1]
  const location = { hash: '#bets/flyers' }
  const previous = globalThis.window
  globalThis.window = { location, HashChangeEvent: class HashChangeEvent {}, dispatchEvent() {} }
  try {
    const open = new Function(
      `function Flyers({${params}}) {
         return () => { ${onClick} }
       }
       return Flyers({ lookbackWindow: 18, halfLife: 3, includeBackups: false })`,
    )()
    open()
    assert.equal(location.hash, '#flyers')
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})
