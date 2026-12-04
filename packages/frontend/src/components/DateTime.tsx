import {formatDateTime, formatRelativeTime} from '@/lib/format'

interface DateTimeProps {
    value: unknown
    /** Shown when the value is not a date. */
    fallback?: string
    /** "5 minutes ago" rather than the date and time. */
    relative?: boolean
}

/**
 * A date in the console's one style: the local date and time (or how long
 * ago), with the exact ISO timestamp on hover and in the element's dateTime, so
 * times read the same in every panel and can still be compared to the second.
 */
export function DateTime({value, fallback = '-', relative = false}: DateTimeProps) {
    const shown = relative ? formatRelativeTime(value) : formatDateTime(value)
    if (shown === null) return <>{fallback}</>
    // A string is shown as the runtime sent it, so a timestamp finer than milliseconds keeps its digits.
    const exact = typeof value === 'string' ? value : new Date(value as number).toISOString()
    return <time dateTime={exact} title={exact}>{shown}</time>
}
