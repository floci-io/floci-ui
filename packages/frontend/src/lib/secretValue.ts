/** Reading and writing a secret value that holds a JSON object, as key-value rows. */

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
export type JsonValueKind = 'string' | 'number' | 'boolean' | 'null' | 'json'

export interface SecretKeyValueEntry {
  id: string
  key: string
  value: string
  kind: JsonValueKind
}

export type SerializedKeyValueEntries = { secretString: string } | { error: string }

function valueKind(value: JsonValue): JsonValueKind {
  if (value === null) return 'null'
  if (Array.isArray(value) || typeof value === 'object') return 'json'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return 'string'
}

function valueText(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** The rows of a value that is a JSON object; null for anything else. */
export function parseKeyValueEntries(secretString: string): SecretKeyValueEntry[] | null {
  try {
    const parsed: unknown = JSON.parse(secretString)
    if (parsed === null || Array.isArray(parsed) || typeof parsed !== 'object') return null

    return Object.entries(parsed as Record<string, JsonValue>).map(([key, value], index) => ({
      id: `${index}-${key}`,
      key,
      value: valueText(value),
      kind: valueKind(value),
    }))
  } catch {
    return null
  }
}

function parseEntryValue(entry: SecretKeyValueEntry): JsonValue | undefined {
  if (entry.kind === 'string') return entry.value

  if (entry.kind === 'number') {
    const value = Number(entry.value)
    return Number.isFinite(value) ? value : undefined
  }

  if (entry.kind === 'boolean') {
    if (entry.value === 'true') return true
    if (entry.value === 'false') return false
    return undefined
  }

  try {
    const value: unknown = JSON.parse(entry.value)
    if (entry.kind === 'null') return value === null ? null : undefined
    return value as JsonValue
  } catch {
    return undefined
  }
}

/** The rows back as a JSON object, keeping each value's original JSON type. */
export function serializeKeyValueEntries(entries: SecretKeyValueEntry[]): SerializedKeyValueEntries {
  const output: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>

  for (const entry of entries) {
    const key = entry.key
    if (!key) return { error: 'Every entry needs a key.' }
    if (Object.prototype.hasOwnProperty.call(output, key)) return { error: `Duplicate key: ${key}` }

    const value = parseEntryValue(entry)
    if (value === undefined) {
      return { error: `Invalid ${entry.kind} value for ${key}.` }
    }
    output[key] = value
  }

  return { secretString: JSON.stringify(output, null, 2) }
}
