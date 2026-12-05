import {Check, ChevronDown, Cloud} from 'lucide-react'
import type {CloudDescriptor, CloudProvider} from '@/types/cloud'
import {useListboxPopover} from '@/lib/useListboxPopover'

interface CloudSwitcherProps {
    clouds: CloudDescriptor[]
    selected: CloudProvider
    onSelect: (cloud: CloudProvider) => void
}

/** Cloud provider dropdown, styled after AccountSwitcher's popover. */
export function CloudSwitcher({clouds, selected, onSelect}: CloudSwitcherProps) {
    const selectedCloud = clouds.find((cloud) => cloud.id === selected)
    const {open, toggle, close, containerRef, triggerRef, onListKeyDown, listboxRef, optionProps} = useListboxPopover({
        initialKey: () => (clouds.some((cloud) => cloud.id === selected) ? selected : clouds[0]?.id ?? selected),
        wrap: true,
    })

    function choose(cloud: CloudProvider) {
        close()
        if (cloud !== selected) onSelect(cloud)
    }

    return (
        <div className="cloud-switcher" ref={containerRef}>
            <button
                ref={triggerRef}
                type="button"
                className="account-trigger"
                onClick={toggle}
                title="Switch cloud"
                aria-label={`Switch cloud, currently ${selectedCloud?.displayName ?? selected.toUpperCase()}`}
                aria-haspopup="listbox"
                aria-expanded={open}
            >
                <Cloud size={14}/>
                <span className="account-meta">
                    <span className="account-label">Cloud</span>
                    <span className="account-value">{selectedCloud?.displayName ?? selected.toUpperCase()}</span>
                </span>
                <ChevronDown size={14}/>
            </button>

            {open && (
                <div className="account-popover">
                    <div className="account-popover-title">Switch cloud</div>
                    <div className="account-recents" role="listbox" aria-label="Clouds" ref={listboxRef} onKeyDown={onListKeyDown}>
                        {clouds.map((cloud) => (
                            <button
                                key={cloud.id}
                                type="button"
                                className={`account-option${cloud.id === selected ? ' active' : ''}`}
                                role="option"
                                {...optionProps(cloud.id)}
                                aria-selected={cloud.id === selected}
                                onClick={() => choose(cloud.id)}
                            >
                                <span className="account-option-id">{cloud.displayName}</span>
                                {cloud.availability === 'coming_soon' && <span className="badge neutral">Soon</span>}
                                {cloud.id === selected && <Check size={13}/>}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    )
}
