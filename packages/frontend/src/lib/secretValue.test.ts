import {describe, expect, it} from 'vitest'
import {parseKeyValueEntries, serializeKeyValueEntries} from './secretValue'

describe('secret key-value rows', () => {
  it('reads a JSON object as rows, keeping each value type', () => {
    expect(parseKeyValueEntries('{"user":"app","port":5432,"tls":true,"extra":null,"tags":["a"]}')).toEqual([
      {id: '0-user', key: 'user', value: 'app', kind: 'string'},
      {id: '1-port', key: 'port', value: '5432', kind: 'number'},
      {id: '2-tls', key: 'tls', value: 'true', kind: 'boolean'},
      {id: '3-extra', key: 'extra', value: 'null', kind: 'null'},
      {id: '4-tags', key: 'tags', value: '["a"]', kind: 'json'},
    ])
  })

  it('offers no rows for text, arrays or invalid JSON', () => {
    for (const value of ['hunter2', '["a"]', 'null', '{oops']) {
      expect(parseKeyValueEntries(value)).toBeNull()
    }
  })

  it('writes rows back with their original types', () => {
    const rows = parseKeyValueEntries('{"user":"app","port":5432,"tls":true}')!
    expect(JSON.parse((serializeKeyValueEntries(rows) as {secretString: string}).secretString)).toEqual({
      user: 'app', port: 5432, tls: true,
    })
  })

  it('refuses a missing key, a duplicate key or a value that no longer fits its type', () => {
    expect(serializeKeyValueEntries([{id: 'a', key: '', value: 'x', kind: 'string'}])).toEqual({error: 'Every entry needs a key.'})
    expect(serializeKeyValueEntries([
      {id: 'a', key: 'k', value: 'x', kind: 'string'},
      {id: 'b', key: 'k', value: 'y', kind: 'string'},
    ])).toEqual({error: 'Duplicate key: k'})
    expect(serializeKeyValueEntries([{id: 'a', key: 'port', value: 'eighty', kind: 'number'}])).toEqual({error: 'Invalid number value for port.'})
  })
})
