import {render, screen} from '@testing-library/react'
import {describe, expect, it} from 'vitest'
import {DateTime} from '@/components/DateTime'
import {renderColumnValue} from '@/lib/columnFormat'

const ISO = '2026-11-24T17:02:52.123Z'

describe('DateTime', () => {
    it('shows the local date and time with the exact ISO timestamp on hover', () => {
        render(<DateTime value={ISO}/>)
        const time = screen.getByText(new Date(ISO).toLocaleString())
        expect(time.tagName).toBe('TIME')
        expect(time).toHaveAttribute('title', ISO)
        expect(time).toHaveAttribute('dateTime', ISO)
    })

    it('keeps a timestamp finer than milliseconds as the runtime sent it', () => {
        const nanos = '2026-07-28T09:37:46.091123168Z'
        render(<DateTime value={nanos}/>)
        expect(screen.getByTitle(nanos)).toHaveAttribute('dateTime', nanos)
    })

    it('reads an epoch number the same way', () => {
        render(<DateTime value={Date.parse(ISO)}/>)
        expect(screen.getByTitle(ISO)).toBeInTheDocument()
    })

    it('falls back for a value that is not a date', () => {
        render(<DateTime value="soon" fallback="Never"/>)
        expect(screen.getByText('Never')).toBeInTheDocument()
    })

    it('is what a datetime column renders, so tables share the style', () => {
        render(<>{renderColumnValue(ISO, {name: 'createdAt', label: 'Created', format: 'datetime'})}</>)
        expect(screen.getByTitle(ISO)).toHaveTextContent(new Date(ISO).toLocaleString())
    })
})
