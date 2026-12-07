import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {fireEvent, render, screen} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {AWS_REGIONS, getRegion, setRegion} from '@/lib/regionStore'
import {RegionSwitcher} from './RegionSwitcher'

vi.mock('@/api/queries/cloudQueries', () => ({
    useCloudStatusQuery: () => ({data: {region: 'us-east-1'}, isFetching: false}),
}))

function renderSwitcher() {
    const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    render(
        <QueryClientProvider client={queryClient}>
            <RegionSwitcher/>
        </QueryClientProvider>,
    )
    return {invalidate}
}

async function openSwitcher(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', {name: /Switch AWS region/}))
    return screen.getByRole('listbox', {name: 'Regions'})
}

describe('RegionSwitcher', () => {
    beforeEach(() => {
        setRegion(null)
    })

    afterEach(() => {
        setRegion(null)
    })

    it('offers each region once, with exactly one selected option', async () => {
        const user = userEvent.setup()
        setRegion('eu-west-1')
        setRegion('us-west-2')
        renderSwitcher()
        await openSwitcher(user)

        const options = screen.getAllByRole('option')
        // The console default, then every region exactly once.
        expect(options).toHaveLength(AWS_REGIONS.length + 1)
        expect(options.filter((option) => option.getAttribute('aria-selected') === 'true')).toHaveLength(1)
        expect(screen.getByRole('option', {selected: true})).toHaveAccessibleName(/us-west-2/)
        expect(screen.getAllByRole('option', {name: /eu-west-1/})).toHaveLength(1)
    })

    it('keeps one label for the console default', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        expect(screen.getByRole('option', {selected: true})).toHaveAccessibleName(/^Console default/)
        await user.click(screen.getByRole('option', {name: /eu-central-1/}))

        await openSwitcher(user)
        expect(screen.getByRole('option', {name: /^Console default/})).toHaveAttribute('aria-selected', 'false')
    })

    it('moves the active option with the arrow keys, Home and End, as the only Tab stop', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)

        const defaultOption = screen.getByRole('option', {name: /^Console default/})
        expect(defaultOption).toHaveFocus()

        // Recent regions from earlier tests come first, so follow the list's own order.
        const options = screen.getAllByRole('option')
        await user.keyboard('{ArrowDown}')
        const first = options[1]
        expect(first).toHaveFocus()
        expect(first).toHaveAttribute('tabindex', '0')
        expect(defaultOption).toHaveAttribute('tabindex', '-1')
        expect(screen.getAllByRole('option').filter((option) => option.tabIndex === 0)).toHaveLength(1)

        await user.keyboard('{ArrowUp}')
        expect(defaultOption).toHaveFocus()

        await user.keyboard('{End}')
        expect(options[options.length - 1]).toHaveFocus()
        await user.keyboard('{Home}')
        expect(defaultOption).toHaveFocus()

        await user.keyboard('eu-w')
        expect(screen.getByRole('option', {name: /eu-west-1/})).toHaveFocus()
    })

    it('selects the active option with Enter and returns focus to the trigger', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        const target = screen.getAllByRole('option')[2].dataset.key

        await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')

        expect(getRegion()).toBe(target)
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        expect(screen.getByRole('button', {name: `Switch AWS region ${target}`})).toHaveFocus()
    })

    it('selects with Space', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        const options = screen.getAllByRole('option')
        const last = options[options.length - 1].dataset.key

        await user.keyboard('{End} ')

        expect(getRegion()).toBe(last)
    })

    it('closes on Escape and returns focus to the trigger', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        await user.keyboard('{ArrowDown}{Escape}')

        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        expect(getRegion()).toBeNull()
        expect(screen.getByRole('button', {name: /Switch AWS region/})).toHaveFocus()
    })

    it('continues a name search across a space instead of selecting', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)

        await user.keyboard('us west')

        expect(screen.getByRole('listbox', {name: 'Regions'})).toBeInTheDocument()
        expect(getRegion()).toBeNull()
        expect(document.activeElement?.getAttribute('data-key')).toMatch(/^us-west-/)
    })

    it('cancels the Space keyup that continued a search, and only that one', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        await user.keyboard('us')
        const option = document.activeElement as HTMLElement

        fireEvent.keyDown(option, {key: ' '})
        expect(fireEvent.keyUp(option, {key: ' '})).toBe(false)
        expect(getRegion()).toBeNull()

        await new Promise((resolve) => setTimeout(resolve, 750))
        fireEvent.keyDown(option, {key: ' '})
        expect(fireEvent.keyUp(option, {key: ' '})).toBe(true)
    })

    it('lets a lone Space select even when an earlier search space never saw its keyup', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        await user.keyboard('us')
        const option = document.activeElement as HTMLElement
        fireEvent.keyDown(option, {key: ' '})

        await new Promise((resolve) => setTimeout(resolve, 750))
        fireEvent.keyDown(option, {key: ' '})
        expect(fireEvent.keyUp(option, {key: ' '})).toBe(true)
    })

    it('finds the console default by the label it shows', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)

        await user.keyboard('{End}console')

        expect(document.activeElement?.getAttribute('data-key')).toBe('default')
    })

    it('starts a new search each time the list opens', async () => {
        const user = userEvent.setup()
        renderSwitcher()
        await openSwitcher(user)
        await user.keyboard('e{Escape}')
        await user.keyboard('{Enter}')
        await user.keyboard('a')

        expect(document.activeElement?.getAttribute('data-key')).toMatch(/^a/)
    })

    it('refreshes queries only when the region actually changes', async () => {
        const user = userEvent.setup()
        setRegion('eu-west-1')
        const {invalidate} = renderSwitcher()

        await openSwitcher(user)
        await user.click(screen.getByRole('option', {selected: true}))
        expect(getRegion()).toBe('eu-west-1')
        expect(invalidate).not.toHaveBeenCalled()

        await openSwitcher(user)
        await user.click(screen.getByRole('option', {name: /^Console default/}))
        expect(getRegion()).toBeNull()
        expect(invalidate).toHaveBeenCalledTimes(1)
    })
})
