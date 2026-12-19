import {useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {Check, ChevronDown, Globe} from 'lucide-react'
import {useCloudStatusQuery} from '@/api/queries/cloudQueries'
import {AWS_REGIONS, setRegion, useRegion, useRegionRecents} from '@/lib/regionStore'
import {useListboxPopover} from '@/lib/useListboxPopover'

const REGION_NAMES = new Map(AWS_REGIONS.map((region) => [region.id, region.name]))
const DEFAULT_KEY = 'default'
const DEFAULT_LABEL = 'Console default'

/**
 * AWS region switcher, the region counterpart of the AccountSwitcher: one active
 * region, picked from the standard AWS regions with recent ones on top, and
 * "default" returning to the region Floci started the console with. Reuses the
 * account switcher's styles.
 */
export function RegionSwitcher() {
    const selected = useRegion()
    const recents = useRegionRecents()
    const queryClient = useQueryClient()
    // The API reports the region it served the status in: the selected one, or
    // the console's default when none is selected. The default is remembered once
    // seen, so returning to it doesn't show the region just left while the status
    // is asked again.
    const status = useCloudStatusQuery('aws')
    const served = status.data?.region ?? null
    const [knownDefault, setKnownDefault] = useState<string | null>(null)
    useEffect(() => {
        if (selected === null && !status.isFetching && served !== null) setKnownDefault(served)
    }, [selected, status.isFetching, served])
    const defaultRegion = knownDefault ?? (selected === null && !status.isFetching ? served : null)
    const current = selected ?? defaultRegion
    const typeahead = useRef({text: '', at: 0})
    // A button activates on the Space keyup, and Firefox has done so even when the
    // keydown was cancelled, so a space that continued a search cancels its keyup too.
    const spaceInSearch = useRef(false)
    const {open, toggle, close, containerRef, triggerRef, listboxRef, onListKeyDown, optionProps} = useListboxPopover({
        initialKey: () => selected ?? DEFAULT_KEY,
        onOpen: () => {
            typeahead.current = {text: '', at: 0}
            spaceInSearch.current = false
        },
        onOtherKey: typeToFind,
    })

    // Each region is offered once: the recent ones on top, the rest below them.
    const others = AWS_REGIONS.filter((region) => !recents.includes(region.id))

    // Typing jumps to the next region whose code or name starts with what was typed.
    // A space continues a search in progress ("US West"); on its own it selects.
    function typeToFind(event: ReactKeyboardEvent<HTMLDivElement>, options: HTMLElement[], index: number): number | null {
        spaceInSearch.current = false
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return null
        const now = Date.now()
        const searching = typeahead.current.text !== '' && now - typeahead.current.at < 700
        if (event.key === ' ' && !searching) return null
        if (/\s/.test(event.key)) {
            event.preventDefault()
            spaceInSearch.current = event.key === ' '
        }
        const text = (searching ? typeahead.current.text : '') + event.key.toLowerCase()
        typeahead.current = {text, at: now}
        const ordered = [...options.slice(index + (text.length === 1 ? 1 : 0)), ...options.slice(0, index)]
        const match = ordered.find((option) => {
            const key = option.dataset.key ?? ''
            const name = (key === DEFAULT_KEY ? DEFAULT_LABEL : REGION_NAMES.get(key) ?? '').toLowerCase()
            return key.startsWith(text) || name.startsWith(text)
        })
        return match ? options.indexOf(match) : null
    }

    function onListKeyUp(event: ReactKeyboardEvent<HTMLDivElement>) {
        if (event.key !== ' ' || !spaceInSearch.current) return
        spaceInSearch.current = false
        event.preventDefault()
    }

    function applyRegion(region: string | null) {
        const changed = region !== selected
        if (!setRegion(region)) return
        close()
        // As on an account switch: queries keyed by region refetch under their new
        // key, and the few that carry neither account nor region are refreshed.
        // Re-picking the current region changes nothing.
        if (changed) void queryClient.invalidateQueries()
    }

    function option(region: string) {
        const name = REGION_NAMES.get(region)
        return (
            <button
                key={region}
                type="button"
                className={`account-option${region === selected ? ' active' : ''}`}
                role="option"
                aria-selected={region === selected}
                {...optionProps(region)}
                title={name}
                onClick={() => applyRegion(region)}
            >
                <span className="account-option-id region-option-id">{region}</span>
                {name && <span className="region-option-name">{name}</span>}
                {region === selected && <Check size={13}/>}
            </button>
        )
    }

    return (
        <div className="account-switcher region-switcher" ref={containerRef}>
            <button
                ref={triggerRef}
                type="button"
                className="account-trigger"
                onClick={toggle}
                data-override={selected !== null || undefined}
                title={selected === null ? 'Switch AWS region' : 'Switch AWS region (overrides console default)'}
                aria-label={`Switch AWS region ${current ?? ''}`.trim()}
                aria-haspopup="listbox"
                aria-expanded={open}
            >
                <Globe size={14}/>
                <span className="account-meta">
                    <span className="account-label">Region</span>
                    <span className="account-value">{current ?? '…'}</span>
                </span>
                <ChevronDown size={14}/>
            </button>

            {open && (
                <div className="account-popover region-popover">
                    <div className="account-popover-title">Switch region</div>
                    <div
                        className="account-recents"
                        role="listbox"
                        aria-label="Regions"
                        ref={listboxRef}
                        onKeyDown={onListKeyDown}
                        onKeyUp={onListKeyUp}
                    >
                        <button
                            type="button"
                            className={`account-option${selected === null ? ' active' : ''}`}
                            role="option"
                            aria-selected={selected === null}
                            {...optionProps(DEFAULT_KEY)}
                            onClick={() => applyRegion(null)}
                        >
                            <span className="account-option-id region-option-id">{DEFAULT_LABEL}</span>
                            {defaultRegion && <span className="region-option-name">{defaultRegion}</span>}
                            {selected === null && <Check size={13}/>}
                        </button>
                        {recents.length > 0 && (
                            <div role="group" aria-label="Recent regions">
                                <div className="account-popover-title" aria-hidden="true">Recent</div>
                                {recents.map(option)}
                            </div>
                        )}
                        <div role="group" aria-label={recents.length > 0 ? 'Other regions' : 'All regions'}>
                            <div className="account-popover-title" aria-hidden="true">
                                {recents.length > 0 ? 'Other regions' : 'All regions'}
                            </div>
                            {others.map((region) => option(region.id))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
