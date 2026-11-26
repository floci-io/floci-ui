import {useEffect, useId, useRef, useState} from 'react'
import {ChevronLeft, ChevronRight, Copy, Download, Eye, File, Folder, Loader2, RefreshCw, Search, Trash2, Upload, X} from 'lucide-react'
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query'
import {
    copyStorageObject,
    createCloudResource,
    deleteStorageObject,
    listCloudResources,
    listStorageObjects,
    storageObjectDownloadUrl,
    uploadStorageObject,
} from '@/api/cloudProxyClient'
import {capabilityEnabled, capabilityFor, normalizeCapabilities, withRuntimeState} from '@/lib/capabilities'
import type {CloudProvider} from '@/types/cloud'
import type {CloudResource, StorageObject} from '@/types/resource'
import type {CapabilitySchema, ObjectActionName} from '@/types/schema'
import {formatBytes, objectIconKind, objectPreviewKind} from '@/lib/format'
import {useAccountId} from '@/lib/accountStore'
import {useRegion} from '@/lib/regionStore'
import {cloudQueryKeys} from '@/api/queries/cloudQueries'
import {storageObjectsKey, storageObjectWriteKey, storageTargetKey, type StorageTarget} from '@/lib/storageQueryKeys'
import {ImagePreviewModal} from '@/components/ImagePreviewModal'
import {ObjectThumbnail} from '@/components/ObjectThumbnail'
import {ModalOverlay} from './ModalOverlay'

interface StorageObjectBrowserProps {
    cloud: CloudProvider
    resource?: CloudResource
    capabilities?: Array<CapabilitySchema<ObjectActionName> | ObjectActionName>
    runtimeReachable?: boolean
    selectedObjectKey?: string
    onSelectObject: (object?: StorageObject) => void
    /** True while Empty bucket runs on this bucket: a write now would spoil its final check. */
    writesBlocked?: boolean
}

const WRITE_ACTIONS: ObjectActionName[] = ['upload', 'delete', 'createFolder', 'copy']

export function StorageObjectBrowser({cloud, resource, capabilities = [], runtimeReachable = false, selectedObjectKey, onSelectObject, writesBlocked = false}: StorageObjectBrowserProps) {
    const qc = useQueryClient()
    const accountId = useAccountId()
    const region = useRegion()
    // Captured into each mutation, so a write that settles after the account or
    // bucket changed still refreshes the listing it wrote to.
    const target: StorageTarget | undefined = resource ? {accountId, region, cloud, bucketId: resource.id} : undefined
    // What is on screen now, read by settle callbacks: a write for another target
    // refreshes its own listing but leaves this view's selection and dialogs alone.
    const currentTargetKey = useRef('')
    useEffect(() => {
        currentTargetKey.current = target ? storageTargetKey(target) : ''
    })
    const isCurrent = (written: StorageTarget) => currentTargetKey.current === storageTargetKey(written)
    const fileRef = useRef<HTMLInputElement | null>(null)
    const [prefix, setPrefix] = useState('')
    const [uploadPrefix, setUploadPrefix] = useState('')
    const [folderName, setFolderName] = useState('')
    const [createFolderOpen, setCreateFolderOpen] = useState(false)
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
    const returnFocusToKey = useRef<string | null>(null)
    const headingRef = useRef<HTMLHeadingElement | null>(null)
    // Confirmed deletes whose rows the listing may still show, never a focus target. An entry is tied to its
    // bucket and lasts until its delete has finished and a listing without the key has arrived.
    const pendingDeletes = useRef(new Map<string, {scope: string; done: boolean}>())
    const [copyObject, setCopyObject] = useState<StorageObject | null>(null)
    const [search, setSearch] = useState('')
    const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
    const [bulkDeleting, setBulkDeleting] = useState(false)
    const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false)
    const returnFocusToBulkDelete = useRef(false)
    const bulkDeleteConfirmTextId = useId()
    const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null)
    const [previewObject, setPreviewObject] = useState<StorageObject | null>(null)

    const resolvedCapabilities = withRuntimeState(normalizeCapabilities(capabilities), runtimeReachable).map((capability) =>
        writesBlocked && WRITE_ACTIONS.includes(capability.name)
            ? {...capability, enabled: false, status: 'blocked' as const, reason: 'Empty bucket is running on this bucket.'}
            : capability)
    const uploadCapability = capabilityFor(resolvedCapabilities, 'upload')
    const downloadCapability = capabilityFor(resolvedCapabilities, 'download')
    const deleteCapability = capabilityFor(resolvedCapabilities, 'delete')
    const createFolderCapability = capabilityFor(resolvedCapabilities, 'createFolder')
    const copyCapability = capabilityFor(resolvedCapabilities, 'copy')
    const canUpload = capabilityEnabled(uploadCapability)
    const canDownload = capabilityEnabled(downloadCapability)
    const canDelete = capabilityEnabled(deleteCapability)
    const canCreateFolder = capabilityEnabled(createFolderCapability)
    const canCopy = capabilityEnabled(copyCapability)

    // Runtime reachability can flip while a preview is already open (it's polled
    // independently of this component). Re-checking canDownload only at the
    // moment the Eye button is clicked isn't enough — close an already-open
    // preview the instant download capability is revoked, so its modal can't
    // keep serving object content (img/video/audio src, the Download link,
    // an in-flight text fetch) after the gate that allowed it closes.
    useEffect(() => {
        if (!canDownload) setPreviewObject(null)
    }, [canDownload])

    useEffect(() => {
        setPrefix('')
        setUploadPrefix('')
        setFolderName('')
        setCreateFolderOpen(false)
        setDeleteConfirm(null)
        setCopyObject(null)
        setSearch('')
        setSelectedKeys(new Set())
        setBulkDeleteConfirm(false)
        setBulkDeleteError(null)
        setPreviewObject(null)
        onSelectObject(undefined)
    }, [accountId, region, cloud, resource?.id, onSelectObject])

    const query = useQuery({
        queryKey: target ? storageObjectsKey(target, prefix) : ['storage-objects', accountId, region, cloud, undefined, prefix],
        queryFn: ({signal}) => listStorageObjects({accountId, region}, cloud, resource?.id ?? '', prefix, signal),
        enabled: !!resource,
    })

    // Keys can vanish without this view deleting them (Empty bucket, another
    // tab), and a delete of a key that is gone would add a delete marker.
    useEffect(() => {
        const present = new Set((query.data?.objects ?? []).map((object) => object.key))
        setSelectedKeys((prev) => {
            const next = new Set([...prev].filter((key) => present.has(key)))
            return next.size === prev.size ? prev : next
        })
        // A finished delete is forgotten once a listing without its key arrives, so a new object of that name can take focus.
        for (const [key, entry] of pendingDeletes.current) if (entry.done && !present.has(key)) pendingDeletes.current.delete(key)
    }, [query.data])

    // The confirm answers for the selection it was opened on. The checkboxes stay live beside it, so any
    // change to the selection closes it, and Delete can only ever send the set whose count it showed.
    useEffect(() => {
        setBulkDeleteConfirm(false)
    }, [selectedKeys])

    // A confirm hidden because delete became unavailable is closed, so it cannot come back by itself and
    // take focus when delete returns. Focus it took with it waits on the heading, as after a confirmed delete.
    useEffect(() => {
        if (canDelete || !bulkDeleteConfirm) return
        setBulkDeleteConfirm(false)
        if (document.activeElement === document.body) headingRef.current?.focus()
    }, [canDelete, bulkDeleteConfirm])

    const uploadMut = useMutation({
        mutationKey: storageObjectWriteKey,
        mutationFn: async ({file, target}: {file: File; target: StorageTarget}) => {
            const key = `${uploadPrefix || prefix}${file.name}`
            await uploadStorageObject(target, target.cloud, target.bucketId, key, file)
        },
        onSuccess: (_, {target}) => qc.invalidateQueries({queryKey: storageObjectsKey(target)}),
    })

    const createFolderMut = useMutation({
        mutationKey: storageObjectWriteKey,
        mutationFn: async ({name, target}: {name: string; target: StorageTarget}) => {
            const folderKey = `${prefix}${normalizeFolderName(name)}`
            await uploadStorageObject(target, target.cloud, target.bucketId, folderKey, new Blob([], {type: 'application/x-directory'}))
        },
        onSuccess: (_, {target}) => {
            if (isCurrent(target)) {
                setFolderName('')
                setCreateFolderOpen(false)
            }
            void qc.invalidateQueries({queryKey: storageObjectsKey(target)})
        },
    })

    const deleteMut = useMutation({
        mutationKey: storageObjectWriteKey,
        mutationFn: async ({object, target}: {object: StorageObject; target: StorageTarget}) => {
            await deleteStorageObject(target, target.cloud, target.bucketId, object.key)
        },
        onSuccess: (_, {object, target}) => {
            if (isCurrent(target) && selectedObjectKey === object.key) onSelectObject(undefined)
            const pending = pendingDeletes.current.get(object.key)
            if (pending) pending.done = true
            void qc.invalidateQueries({queryKey: storageObjectsKey(target)})
        },
        onError: (_, {object}) => {
            pendingDeletes.current.delete(object.key)
        },
    })

    // A mutation rather than a bare promise so Empty bucket can see it pending.
    // allSettled never rejects, so the caller reads every outcome.
    const bulkDeleteMut = useMutation({
        mutationKey: storageObjectWriteKey,
        mutationFn: ({keys, target}: {keys: string[]; target: StorageTarget}) =>
            Promise.allSettled(keys.map((key) => deleteStorageObject(target, target.cloud, target.bucketId, key))),
    })

    const moveCopyMut = useMutation({
        mutationKey: storageObjectWriteKey,
        mutationFn: async ({srcKey, destKey, destResourceId, mode, target}: {
            srcKey: string; destKey: string; destResourceId?: string; mode: 'move' | 'copy'; target: StorageTarget
        }) => {
            // Copying an object onto itself and then deleting the source would delete the only copy.
            if (!destResourceId && destKey === srcKey) throw new Error('The destination is the object itself.')
            await copyStorageObject(target, target.cloud, target.bucketId, srcKey, destKey, destResourceId)
            if (mode === 'move') await deleteStorageObject(target, target.cloud, target.bucketId, srcKey)
        },
        onSuccess: (_, vars) => {
            if (isCurrent(vars.target)) {
                setCopyObject(null)
                if (vars.mode === 'move') onSelectObject(undefined)
            }
            void qc.invalidateQueries({queryKey: storageObjectsKey(vars.target)})
            if (vars.destResourceId) void qc.invalidateQueries({queryKey: storageObjectsKey({...vars.target, bucketId: vars.destResourceId})})
        },
    })

    // ── Navigation helpers ──
    function navigate(nextPrefix: string) {
        setPrefix(nextPrefix)
        setSearch('')
        setSelectedKeys(new Set())
        setDeleteConfirm(null)
        setPreviewObject(null)
        onSelectObject(undefined)
    }

    // ── Bulk delete ──
    // Every delete settles before anything is reported, and the listing is always
    // refreshed: keys that did go are dropped from the selection, so retrying the
    // rest cannot send a delete for an object that is already gone.
    async function handleBulkDelete() {
        if (!target || selectedKeys.size === 0) return
        const bulkTarget = target
        const keys = [...selectedKeys]
        setBulkDeleting(true)
        setBulkDeleteError(null)
        const results = await bulkDeleteMut.mutateAsync({keys, target: bulkTarget})
        const deleted = new Set(keys.filter((_, index) => results[index].status === 'fulfilled'))
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (isCurrent(bulkTarget)) {
            if (selectedObjectKey && deleted.has(selectedObjectKey)) onSelectObject(undefined)
            setSelectedKeys((prev) => new Set([...prev].filter((key) => !deleted.has(key))))
            setBulkDeleteError(failure
                ? `Could not delete ${keys.length - deleted.size} of ${keys.length} selected. ${failure.reason instanceof Error ? failure.reason.message : ''}`.trim()
                : null)
        }
        setBulkDeleting(false)
        void qc.invalidateQueries({queryKey: storageObjectsKey(bulkTarget)})
    }

    if (!resource) {
        return (
            <section className="object-browser empty compact">
                <h2>Select a storage resource</h2>
                <p>Choose a bucket or container to browse objects and blobs.</p>
            </section>
        )
    }

    const objects = query.data?.objects ?? []
    const objectLabel = cloud === 'azure' ? 'blobs' : 'objects'

    // ── Filtered data ──
    const q = search.toLowerCase()
    const filteredObjects = q
        ? objects.filter((o) => o.name.toLowerCase().includes(q) || o.key.toLowerCase().includes(q))
        : objects
    const filteredFolders = filteredObjects.filter((o) => o.type === 'folder')
    const filteredFiles = filteredObjects.filter((o) => o.type === 'object')
    const totalFolders = objects.filter((o) => o.type === 'folder').length
    const totalFiles = objects.filter((o) => o.type === 'object').length

    // ── Bulk select state ──
    const allSelected = filteredFiles.length > 0 && filteredFiles.every((f) => selectedKeys.has(f.key))
    const someSelected = !allSelected && filteredFiles.some((f) => selectedKeys.has(f.key))

    const error = query.error ?? uploadMut.error ?? createFolderMut.error ?? deleteMut.error ?? moveCopyMut.error

    return (
        <section className="object-browser" onKeyDown={(event) => {
            // Escape closes the bulk confirm from anywhere in the browser, since focus can go back to the table
            // while it is open. An open preview or copy dialog answers Escape itself.
            if (event.key !== 'Escape' || !canDelete || !bulkDeleteConfirm || previewObject || copyObject) return
            returnFocusToBulkDelete.current = true
            setBulkDeleteConfirm(false)
        }}>
            {previewObject && resource && objectPreviewKind(previewObject.name) && (
                <ImagePreviewModal
                    kind={objectPreviewKind(previewObject.name)!}
                    name={previewObject.name}
                    src={storageObjectDownloadUrl(cloud, resource.id, previewObject.key)}
                    onClose={() => setPreviewObject(null)}
                />
            )}

            {copyObject && resource && (
                <MoveOrCopyModal
                    cloud={cloud}
                    resource={resource}
                    srcObject={copyObject}
                    canCopy={canCopy}
                    isPending={moveCopyMut.isPending}
                    error={moveCopyMut.error instanceof Error ? moveCopyMut.error.message : null}
                    onClose={() => { setCopyObject(null); moveCopyMut.reset() }}
                    onConfirm={(destKey, destResourceId, mode) => { if (target) moveCopyMut.mutate({srcKey: copyObject.key, destKey, destResourceId, mode, target}) }}
                />
            )}

            {/* ── Header ── */}
            <div className="object-browser-header">
                <div>
                    <p className="eyebrow">Objects</p>
                    <h2 ref={headingRef} tabIndex={-1}>{resource.name}</h2>
                    <div className="object-browser-subtitle">
                        <ObjectBreadcrumb prefix={prefix} onNavigate={navigate}/>
                        <span>{totalFolders} folders, {totalFiles} {objectLabel}</span>
                    </div>
                </div>
                <div className="object-browser-actions">
                    {prefix && (
                        <button className="button" type="button" onClick={() => navigate(parentPrefix(prefix))}>
                            <ChevronLeft size={14}/>
                            Back
                        </button>
                    )}
                    {createFolderCapability && (
                        <button className="button" type="button" disabled={!canCreateFolder} title={createFolderCapability.reason} onClick={() => setCreateFolderOpen((open) => !open)}>
                            <Folder size={14}/>
                            New folder
                        </button>
                    )}
                    {uploadCapability && (
                        <>
                            <input aria-label="Upload prefix" className="input object-prefix-input" value={uploadPrefix} onChange={(event) => setUploadPrefix(normalizePrefix(event.target.value))} placeholder={prefix ? `Upload to ${prefix}` : 'Upload prefix'}/>
                            <input aria-label="Choose file to upload" ref={fileRef} type="file" hidden onChange={(event) => {
                                const file = event.target.files?.[0]
                                if (file && target) uploadMut.mutate({file, target})
                                event.currentTarget.value = ''
                            }}/>
                            <button className="button" type="button" disabled={!canUpload} title={uploadCapability.reason} onClick={() => fileRef.current?.click()}>
                                <Upload size={14}/>
                                {uploadMut.isPending ? 'Uploading' : 'Upload'}
                            </button>
                        </>
                    )}
                    <button className="button" type="button" disabled={query.isFetching} onClick={() => query.refetch()}>
                        <RefreshCw size={14}/>
                        {query.isFetching ? 'Loading' : 'Refresh'}
                    </button>
                </div>
            </div>

            {/* ── Create folder ── */}
            {createFolderOpen && (
                <form className="object-create-folder" onSubmit={(event) => {
                    event.preventDefault()
                    if (folderName.trim() && target) createFolderMut.mutate({name: folderName, target})
                }}>
                    <label>
                        <span>Folder name</span>
                        <input className="input" value={folderName} onChange={(event) => setFolderName(event.target.value)} placeholder={prefix ? `${prefix}new-folder/` : 'new-folder/'}/>
                    </label>
                    <button className="button primary" type="submit" disabled={createFolderMut.isPending || !folderName.trim()}>
                        <Folder size={14}/>
                        {createFolderMut.isPending ? 'Creating' : 'Create folder'}
                    </button>
                </form>
            )}

            {/* ── Error ── */}
            {bulkDeleteError && <div className="inline-error">{bulkDeleteError}</div>}
            {error && (
                <div className="inline-error">
                    {error instanceof Error ? error.message : 'Storage operation failed'}
                </div>
            )}

            {/* ── Search bar ── */}
            {!query.isLoading && objects.length > 0 && (
                <div className="object-search-bar">
                    <div className="search-field">
                        <Search size={13} aria-hidden="true"/>
                        <input aria-label={`Search ${objectLabel} and folders`}
                            className="input"
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setSelectedKeys(new Set()) }}
                            placeholder={`Search ${objectLabel} and folders…`}
                        />
                    </div>
                    {search && (
                        <button className="icon-btn" type="button" onClick={() => setSearch('')} aria-label="Clear search" title="Clear search">
                            <X size={13} aria-hidden="true"/>
                        </button>
                    )}
                    {search && (
                        <span style={{fontSize: 12, color: 'var(--text-3)', whiteSpace: 'nowrap'}}>
                            {filteredObjects.length} / {objects.length}
                        </span>
                    )}
                </div>
            )}

            {/* ── Table ── */}
            {query.isLoading ? (
                <div className="empty compact">
                    <h2>Loading objects</h2>
                    <p>Reading objects from the selected storage resource.</p>
                </div>
            ) : objects.length === 0 ? (
                <div className="empty compact">
                    <h2>No {objectLabel}</h2>
                    <p>{prefix ? `The ${prefix} prefix is empty.` : `This ${resource.type} has no ${objectLabel} yet.`}</p>
                </div>
            ) : filteredObjects.length === 0 ? (
                <div className="empty compact">
                    <h2>No results</h2>
                    <p>Nothing matches &ldquo;{search}&rdquo;.</p>
                </div>
            ) : (
                <div className="table-scroll">
                <table className="table object-table">
                    <thead>
                        <tr>
                            <th style={{width: 32, textAlign: 'center'}}>
                                <input
                                    type="checkbox"
                                    ref={(el) => { if (el) el.indeterminate = someSelected }}
                                    checked={allSelected}
                                    title={allSelected ? 'Deselect all' : 'Select all files'}
                                    onChange={() => {
                                        if (allSelected) setSelectedKeys(new Set())
                                        else setSelectedKeys(new Set(filteredFiles.map((f) => f.key)))
                                    }}
                                />
                            </th>
                            <th>Name</th>
                            <th>Type</th>
                            <th>Size</th>
                            <th>Last modified</th>
                            <th aria-label="Actions"/>
                        </tr>
                    </thead>
                    <tbody>
                        {filteredFolders.map((object) => (
                            <tr key={object.key}>
                                <td/>
                                <td onClick={() => navigate(object.key)} style={{cursor: 'pointer'}}>
                                    <span className="object-name">
                                        <Folder size={14}/>
                                        {object.name}
                                        <ChevronRight size={12}/>
                                    </span>
                                </td>
                                <td>{object.type}</td>
                                <td>—</td>
                                <td>{object.lastModified ?? '—'}</td>
                                <td/>
                            </tr>
                        ))}
                        {filteredFiles.map((object) => {
                            const isSelected = selectedKeys.has(object.key)
                            const iconKind = objectIconKind(object.name)
                            const previewKind = objectPreviewKind(object.name)
                            return (
                                <tr
                                    key={object.key}
                                    className={[
                                        selectedObjectKey === object.key ? 'selected' : '',
                                        isSelected ? 'bulk-selected' : '',
                                    ].filter(Boolean).join(' ')}
                                >
                                    <td style={{textAlign: 'center'}}>
                                        <input aria-label={`Select ${object.name}`}
                                            type="checkbox"
                                            checked={isSelected}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={(e) => {
                                                const next = new Set(selectedKeys)
                                                if (e.target.checked) next.add(object.key)
                                                else next.delete(object.key)
                                                setSelectedKeys(next)
                                            }}
                                        />
                                    </td>
                                    <td onClick={() => onSelectObject(object)} style={{cursor: 'pointer'}}>
                                        <span className="object-name">
                                            {iconKind ? (
                                                <ObjectThumbnail kind={iconKind} src={storageObjectDownloadUrl(cloud, resource.id, object.key)} name={object.name} canLoad={canDownload}/>
                                            ) : (
                                                <File size={14}/>
                                            )}
                                            {object.name}
                                        </span>
                                    </td>
                                    <td>{object.type}</td>
                                    <td>{object.size === null ? '—' : formatBytes(object.size)}</td>
                                    <td>{object.lastModified ?? '—'}</td>
                                    <td className="table-actions">
                                        {previewKind && (
                                            <button
                                                className="icon-btn"
                                                type="button"
                                                disabled={!canDownload}
                                                title={canDownload ? `Preview ${object.name}` : (downloadCapability?.reason ?? `Preview ${object.name}`)}
                                                onClick={(e) => { e.stopPropagation(); if (canDownload) setPreviewObject(object) }}
                                            >
                                                <Eye size={13}/>
                                            </button>
                                        )}
                                        {downloadCapability && (
                                            <a className={`icon-btn ${canDownload ? '' : 'disabled'}`} href={canDownload ? storageObjectDownloadUrl(cloud, resource.id, object.key) : undefined} title={downloadCapability.reason ?? `Download ${object.name}`}>
                                                <Download size={13}/>
                                            </a>
                                        )}
                                        {copyCapability && (
                                            <button className="icon-btn" disabled={!canCopy} title={copyCapability.reason ?? `Move / Copy ${object.name}`} onClick={() => setCopyObject(object)}>
                                                <Copy size={13}/>
                                            </button>
                                        )}
                                        {canDelete && deleteConfirm === object.key ? (
                                            <div className="table-confirm-actions">
                                                <span>Delete {object.name}?</span>
                                                <button className="button danger compact" type="button" disabled={deleteMut.isPending} onClick={() => {
                                                    if (target) deleteMut.mutate({object, target})
                                                    // The row is about to go, so focus lands on a neighbour that stays,
                                                    // skipping rows already deleted that this listing still shows.
                                                    const scope = target ? JSON.stringify(storageObjectsKey(target)) : ''
                                                    for (const [key, entry] of pendingDeletes.current) if (entry.scope !== scope) pendingDeletes.current.delete(key)
                                                    pendingDeletes.current.set(object.key, {scope, done: false})
                                                    const stays = (file: StorageObject) => !pendingDeletes.current.has(file.key)
                                                    const index = filteredFiles.findIndex((file) => file.key === object.key)
                                                    const neighbour = filteredFiles.slice(index + 1).find(stays)
                                                        ?? filteredFiles.slice(0, Math.max(index, 0)).reverse().find(stays)
                                                    if (neighbour) returnFocusToKey.current = neighbour.key
                                                    else headingRef.current?.focus()
                                                    setDeleteConfirm(null)
                                                }}>
                                                    Delete
                                                </button>
                                                <button className="button compact" type="button" autoFocus onClick={() => {
                                                    returnFocusToKey.current = object.key
                                                    setDeleteConfirm(null)
                                                }}>
                                                    Cancel
                                                </button>
                                            </div>
                                        ) : (
                                            deleteCapability && (
                                                <button
                                                    ref={(el) => {
                                                        if (el && returnFocusToKey.current === object.key) {
                                                            returnFocusToKey.current = null
                                                            el.focus()
                                                        }
                                                    }}
                                                    className="icon-btn danger"
                                                    disabled={!canDelete}
                                                    title={deleteCapability.reason ?? `Delete ${object.name}`}
                                                    onClick={() => setDeleteConfirm(object.key)}
                                                >
                                                    <Trash2 size={13}/>
                                                </button>
                                            )
                                        )}
                                    </td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>
                </div>
            )}

            {/* ── Bulk action bar ── */}
            {selectedKeys.size > 0 && (
                <div className="bulk-bar">
                    <span className="bulk-count">
                        {selectedKeys.size} {objectLabel.replace(/s$/, '')}{selectedKeys.size !== 1 ? 's' : ''} selected
                    </span>
                    <span className="bulk-spacer"/>
                    {canDelete && bulkDeleteConfirm ? (
                        <div className="table-confirm-actions">
                            <span id={bulkDeleteConfirmTextId}>Delete {selectedKeys.size} {objectLabel.replace(/s$/, '')}{selectedKeys.size !== 1 ? 's' : ''}?</span>
                            <button className="button danger compact" type="button" aria-describedby={bulkDeleteConfirmTextId} onClick={() => {
                                // The bulk bar goes once the selection is deleted, so focus waits on the heading.
                                headingRef.current?.focus()
                                setBulkDeleteConfirm(false)
                                void handleBulkDelete()
                            }}>
                                Delete
                            </button>
                            <button className="button compact" type="button" autoFocus aria-describedby={bulkDeleteConfirmTextId} onClick={() => {
                                returnFocusToBulkDelete.current = true
                                setBulkDeleteConfirm(false)
                            }}>
                                Cancel
                            </button>
                        </div>
                    ) : (
                        <>
                            <button
                                className="button"
                                onClick={() => setSelectedKeys(new Set())}
                                disabled={bulkDeleting}
                            >
                                Deselect all
                            </button>
                            {deleteCapability && (
                                <button
                                    ref={(el) => {
                                        if (el && returnFocusToBulkDelete.current) {
                                            returnFocusToBulkDelete.current = false
                                            el.focus()
                                        }
                                    }}
                                    className="button danger"
                                    disabled={!canDelete || bulkDeleting}
                                    title={deleteCapability.reason}
                                    onClick={() => setBulkDeleteConfirm(true)}
                                >
                                    {bulkDeleting ? <Loader2 size={13}/> : <Trash2 size={13}/>}
                                    Delete {selectedKeys.size}
                                </button>
                            )}
                        </>
                    )}
                </div>
            )}
        </section>
    )
}

// ─── Move / Copy modal ────────────────────────────────────────────────────────

const NEW_RESOURCE_SENTINEL = '__new__'

function MoveOrCopyModal({
    cloud,
    resource,
    srcObject,
    canCopy,
    isPending,
    error,
    onClose,
    onConfirm,
}: {
    cloud: CloudProvider
    resource: CloudResource
    srcObject: StorageObject
    canCopy: boolean
    isPending: boolean
    error: string | null
    onClose: () => void
    onConfirm: (destKey: string, destResourceId: string | undefined, mode: 'move' | 'copy') => void
}) {
    const qc = useQueryClient()
    const resourceLabel = cloud === 'azure' ? 'container' : 'bucket'
    const [mode, setMode] = useState<'move' | 'copy'>('move')
    const [destKey, setDestKey] = useState(() => {
        const parts = srcObject.key.split('/')
        const filename = parts.pop() ?? srcObject.key
        const dir = parts.join('/')
        return dir ? `${dir}/copy-of-${filename}` : `copy-of-${filename}`
    })
    const [destResourceId, setDestResourceId] = useState(resource.id)
    const [newResourceName, setNewResourceName] = useState('')

    const accountId = useAccountId()
    const region = useRegion()
    // The same key as the explorer's bucket list, so a bucket made here shows there too.
    const resourcesKey = cloudQueryKeys.explorer(cloud, 'storage', accountId, region)

    const resourcesQuery = useQuery({
        queryKey: resourcesKey,
        queryFn: ({signal}) => listCloudResources(cloud, 'storage', undefined, signal),
    })

    const createResourceMut = useMutation({
        mutationFn: () => {
            const nameField = cloud === 'azure' ? 'containerName' : 'bucketName'
            return createCloudResource(cloud, 'storage', {[nameField]: newResourceName.trim()})
        },
        onMutate: () => ({resourcesKey}),
        onSuccess: (created, _vars, keys) => {
            setDestResourceId(created.id)
            setNewResourceName('')
            void qc.invalidateQueries({queryKey: keys.resourcesKey})
            void qc.invalidateQueries({queryKey: cloudQueryKeys.resourceCounts(cloud)})
        },
    })

    const sameAsSourceId = useId()
    const isCreatingNew = destResourceId === NEW_RESOURCE_SENTINEL
    const resources = resourcesQuery.data ?? []
    const resolvedDestId = isCreatingNew ? undefined : (destResourceId !== resource.id ? destResourceId : undefined)
    const isSource = !isCreatingNew && !resolvedDestId && destKey === srcObject.key

    return (
        <ModalOverlay className="copy-modal-overlay" onClose={onClose} aria-label={`${mode === 'move' ? 'Move' : 'Copy'} ${srcObject.key}`}>
            <div className="copy-modal">
                <div className="drawer-tabs" style={{marginBottom: 14}}>
                    <button className={`drawer-tab ${mode === 'move' ? 'active' : ''}`} onClick={() => setMode('move')}>Move</button>
                    <button className={`drawer-tab ${mode === 'copy' ? 'active' : ''}`} onClick={() => setMode('copy')}>Copy</button>
                </div>

                <div style={{fontSize: 12, color: 'var(--text-3)', marginBottom: 12}}>
                    Source: <span className="mono" style={{color: 'var(--text-2)'}}>{resource.name}/{srcObject.key}</span>
                </div>

                <div className="form-row">
                    <label>Destination {resourceLabel}</label>
                    {resourcesQuery.isLoading ? (
                        <div style={{display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--text-3)'}}>
                            <Loader2 size={13}/> Loading {resourceLabel}s…
                        </div>
                    ) : (
                        <select aria-label={`Destination ${resourceLabel}`} className="input" value={destResourceId} onChange={(e) => setDestResourceId(e.target.value)}>
                            {resources.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name}{r.id === resource.id ? ' (current)' : ''}
                                </option>
                            ))}
                            <option value={NEW_RESOURCE_SENTINEL}>+ New {resourceLabel}…</option>
                        </select>
                    )}
                </div>

                {isCreatingNew && (
                    <div style={{display: 'flex', gap: 6, alignItems: 'center', marginTop: -6, marginBottom: 4}}>
                        <input aria-label={`New ${resourceLabel} name`}
                            className="input"
                            autoFocus
                            value={newResourceName}
                            onChange={(e) => setNewResourceName(e.target.value.toLowerCase().replace(cloud === 'azure' ? /[^a-z0-9-]/g : /[^a-z0-9.-]/g, ''))}
                            placeholder={`new-${resourceLabel}-name`}
                            onKeyDown={(e) => { if (e.key === 'Enter' && newResourceName.trim().length >= 3) createResourceMut.mutate() }}
                        />
                        <button
                            className="button primary"
                            disabled={newResourceName.trim().length < 3 || createResourceMut.isPending}
                            onClick={() => createResourceMut.mutate()}
                        >
                            {createResourceMut.isPending ? <Loader2 size={13}/> : 'Create'}
                        </button>
                    </div>
                )}
                {createResourceMut.isError && (
                    <p style={{fontSize: 12, color: 'var(--status-error)', margin: '0 0 6px'}}>
                        {createResourceMut.error instanceof Error ? createResourceMut.error.message : 'Create failed'}
                    </p>
                )}

                <div className="form-row">
                    <label>Destination key</label>
                    <input aria-label="Destination key" className="input" value={destKey} onChange={(e) => setDestKey(e.target.value)}
                        aria-invalid={isSource || undefined} aria-describedby={isSource ? sameAsSourceId : undefined}/>
                </div>
                {isSource && (
                    <p id={sameAsSourceId} style={{fontSize: 12, color: 'var(--status-error)', margin: '0 0 4px'}}>
                        This is the object itself. Choose another key or {resourceLabel}.
                    </p>
                )}

                {error && <p style={{fontSize: 12, color: 'var(--status-error)', margin: '0 0 4px'}}>{error}</p>}

                <div className="copy-modal-footer">
                    <button className="button" onClick={onClose} disabled={isPending}>Cancel</button>
                    <button
                        className="button primary"
                        disabled={!destKey.trim() || isCreatingNew || isSource || !canCopy || isPending}
                        onClick={() => onConfirm(destKey, resolvedDestId, mode)}
                    >
                        {isPending ? <Loader2 size={13}/> : <Copy size={13}/>}
                        {mode === 'move' ? 'Move' : 'Copy'}
                    </button>
                </div>
            </div>
        </ModalOverlay>
    )
}

// ─── Breadcrumb ───────────────────────────────────────────────────────────────

function ObjectBreadcrumb({prefix, onNavigate}: {prefix: string; onNavigate: (prefix: string) => void}) {
    const segments = prefix ? prefix.replace(/\/$/, '').split('/') : []
    return (
        <div className="object-breadcrumb">
            <button type="button" onClick={() => onNavigate('')}>Root</button>
            {segments.map((segment, index) => {
                const path = `${segments.slice(0, index + 1).join('/')}/`
                return (
                    <span key={path}>
                        <ChevronRight size={11}/>
                        <button type="button" onClick={() => onNavigate(path)}>{segment}</button>
                    </span>
                )
            })}
        </div>
    )
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function normalizePrefix(value: string): string {
    const trimmed = value.trim().replace(/^\/+/, '')
    return trimmed && !trimmed.endsWith('/') ? `${trimmed}/` : trimmed
}

function normalizeFolderName(value: string): string {
    const normalized = value.trim().replace(/^\/+/, '')
    return normalized.endsWith('/') ? normalized : `${normalized}/`
}

function parentPrefix(prefix: string): string {
    const segments = prefix.replace(/\/$/, '').split('/').filter(Boolean)
    segments.pop()
    return segments.length ? `${segments.join('/')}/` : ''
}

