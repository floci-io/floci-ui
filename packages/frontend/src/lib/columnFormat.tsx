import type {ReactNode} from 'react'
import type {TableColumnSchema} from '@/types/schema'
import {formatBytes, formatDateTime, formatRelativeTime, slugify} from '@/lib/format'
import {DateTime} from '@/components/DateTime'

/**
 * Render one table cell from a schema-declared column.
 *
 * Formats are server-declared, so an unknown one degrades to plain text rather
 * than breaking the table.
 */
export function renderColumnValue(
    value: unknown,
    column: TableColumnSchema,
    metadata?: Record<string, unknown>,
): ReactNode {
    const empty = column.emptyText ?? '-'
    // A value that could not be read is not an empty value, so the cell says so
    // rather than showing the empty text of a value that is not there.
    if (metadata && column.unknownWhen && unknownMember(metadata, column.unknownWhen)) {
        return 'Unknown'
    }
    if (value === null || value === undefined || value === '') return empty

    switch (column.format) {
        case 'datetime':
            return formatDateTime(value) === null ? empty : <DateTime value={value}/>
        case 'relative':
            return formatRelativeTime(value) === null ? empty : <DateTime value={value} relative/>
        case 'bytes':
            return typeof value === 'number' ? formatBytes(value) : empty
        case 'boolean':
            return value ? 'Yes' : 'No'
        case 'badge':
            return <span className={`badge ${slugify(String(value))}`}>{String(value)}</span>
        case 'code':
            return <code>{String(value)}</code>
        case 'list':
            return Array.isArray(value) ? value.join(', ') || empty : String(value)
        case 'text':
        default:
            return String(value)
    }
}

/**
 * Whether the row's metadata publishes the state as its own.
 *
 * <p>The state comes from the service, so a name inherited from the prototype
 * is not a state it published.
 */
function unknownMember(metadata: Record<string, unknown>, name: string): boolean {
    return Object.prototype.hasOwnProperty.call(metadata, name) && metadata[name] === true
}
