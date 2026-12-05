import {useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent} from 'react'

interface ListboxPopoverOptions {
    /** The option that holds the one Tab stop when the list opens: usually the selected one. */
    initialKey: () => string
    /** ArrowDown on the last option goes to the first, and ArrowUp on the first to the last. */
    wrap?: boolean
    /** Runs each time the list opens, before focus moves into it. */
    onOpen?: () => void
    /**
     * A key the arrows, Home and End do not handle, such as a typed letter. Returns
     * the index of the option to move to, or null to leave the key alone.
     */
    onOtherKey?: (event: ReactKeyboardEvent<HTMLDivElement>, options: HTMLElement[], index: number) => number | null
}

/**
 * The popover listbox the region, account and cloud switchers share: a trigger that opens a list of
 * options, one Tab stop that the arrows, Home and End move, focus on the active
 * option when it opens, and Escape or a click outside to close it. Options are
 * the list's `[role="option"]` elements, told apart by their `data-key`.
 */
export function useListboxPopover({initialKey, wrap = false, onOpen, onOtherKey}: ListboxPopoverOptions) {
    const [open, setOpen] = useState(false)
    const [activeKey, setActiveKey] = useState(initialKey)
    const containerRef = useRef<HTMLDivElement>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const listboxRef = useRef<HTMLDivElement>(null)
    const onOpenRef = useRef(onOpen)
    onOpenRef.current = onOpen

    useEffect(() => {
        if (!open) return
        const onClick = (event: MouseEvent) => {
            if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
        }
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return
            const hadFocus = containerRef.current?.contains(document.activeElement) ?? false
            setOpen(false)
            if (hadFocus) triggerRef.current?.focus()
        }
        document.addEventListener('mousedown', onClick)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('mousedown', onClick)
            document.removeEventListener('keydown', onKey)
        }
    }, [open])

    // Opening puts focus on the active option, the one Tab stop in the list. It
    // runs only when the list opens, so a refetch of the options while it is
    // open does not pull focus back.
    useEffect(() => {
        if (!open) return
        onOpenRef.current?.()
        listboxRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus()
    }, [open])

    function toggle() {
        if (!open) setActiveKey(initialKey())
        setOpen((value) => !value)
    }

    /** Closes the list and gives focus back to the trigger, as after a choice. */
    function close() {
        setOpen(false)
        triggerRef.current?.focus()
    }

    function onListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
        const options = Array.from(listboxRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])
        if (options.length === 0) return
        const last = options.length - 1
        const index = Math.max(0, options.findIndex((option) => option.dataset.key === activeKey))
        let next: number | null
        if (event.key === 'ArrowDown') next = index < last ? index + 1 : wrap ? 0 : last
        else if (event.key === 'ArrowUp') next = index > 0 ? index - 1 : wrap ? last : 0
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = last
        else next = onOtherKey?.(event, options, index) ?? null
        if (next === null) return
        event.preventDefault()
        const key = options[next].dataset.key
        if (key !== undefined) setActiveKey(key)
        options[next].focus()
    }

    /** What each option needs to take part: its key, its Tab stop and keeping the active key in step with focus. */
    function optionProps(key: string) {
        return {
            'data-key': key,
            tabIndex: key === activeKey ? 0 : -1,
            onFocus: () => setActiveKey(key),
        }
    }

    return {open, toggle, close, containerRef, triggerRef, listboxRef, onListKeyDown, optionProps}
}
