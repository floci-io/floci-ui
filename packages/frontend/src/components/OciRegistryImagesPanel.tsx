import {Boxes, Loader2, Trash2, X} from 'lucide-react'
import {useInfiniteQuery, useMutation, useQueryClient} from '@tanstack/react-query'
import {deleteChildCollection, deleteCollectionItem, listChildCollections} from '@/api/cloudProxyClient'
import {EmptyState} from '@/components/EmptyState'
import {formatBytes} from '@/lib/format'
import type {ChildCollection, CloudResource} from '@/types/resource'

interface OciRegistryImagesPanelProps {
    resource?: CloudResource
    runtimeReachable: boolean
    /** Tells the explorer the repository row (image count, size) is stale. */
    onChanged?: () => void
}

function versionsOf(image: ChildCollection): string[] {
    const versions = image.metadata.versions
    return Array.isArray(versions) ? versions.filter((version): version is string => typeof version === 'string') : []
}

function numberOf(value: unknown): number | null {
    return typeof value === 'number' ? value : null
}

/**
 * The images of an OCI Container Registry repository, through the generic child
 * collections: an image is a collection and its versions (tags) are the items.
 * Deleting an image is a soft delete in the runtime and removing a version
 * untags it, so both stay one click and neither needs a confirmation of its own.
 */
export function OciRegistryImagesPanel({resource, runtimeReachable, onChanged}: OciRegistryImagesPanelProps) {
    if (!resource || resource.cloud !== 'oci' || resource.service !== 'registry') return null
    // Keyed so another repository starts from its own list.
    return <ImagesPanel key={resource.id} repository={resource} runtimeReachable={runtimeReachable} onChanged={onChanged}/>
}

function ImagesPanel({repository, runtimeReachable, onChanged}: {repository: CloudResource; runtimeReachable: boolean; onChanged?: () => void}) {
    const qc = useQueryClient()
    const queryKey = ['oci-registry-images', repository.id]
    const images = useInfiniteQuery({
        queryKey,
        queryFn: ({signal, pageParam}) => listChildCollections('oci', 'registry', repository.id, pageParam, signal),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last) => last.nextCursor ?? undefined,
        enabled: runtimeReachable,
    })
    const refresh = () => {
        void qc.invalidateQueries({queryKey})
        onChanged?.()
    }
    const deleteImage = useMutation({
        mutationFn: (imageId: string) => deleteChildCollection('oci', 'registry', repository.id, imageId),
        onSuccess: refresh,
    })
    const removeVersion = useMutation({
        mutationFn: ({imageId, version}: {imageId: string; version: string}) =>
            deleteCollectionItem('oci', 'registry', repository.id, imageId, version),
        onSuccess: refresh,
    })

    // Each action clears the other's last error, so only the latest outcome is shown.
    const runDeleteImage = (imageId: string) => {
        removeVersion.reset()
        deleteImage.mutate(imageId)
    }
    const runRemoveVersion = (imageId: string, version: string) => {
        deleteImage.reset()
        removeVersion.mutate({imageId, version})
    }

    const rows = images.data?.pages.flatMap((page) => page.items) ?? []
    const busy = !runtimeReachable || deleteImage.isPending || removeVersion.isPending
    const error = (deleteImage.error ?? removeVersion.error) as Error | null

    return (
        <section className="table-panel">
            <div className="dynamic-stage-header">
                <div>
                    <p className="eyebrow">Images</p>
                    <h2>{repository.name}</h2>
                    <p className="muted compact-text">
                        Push with docker to the registry host. Removing a version untags it, and deleting an image can be undone by pushing it again.
                    </p>
                </div>
            </div>

            {images.isError && <p className="error-text compact-text" role="alert">{(images.error as Error).message}</p>}
            {error && <p className="error-text compact-text" role="alert">{error.message}</p>}

            {images.isSuccess && rows.length === 0 ? (
                <EmptyState icon={Boxes} title="No images"
                            description="Push an image to this repository with docker push." compact/>
            ) : rows.length > 0 && (
                <div className="table-scroll">
                    <table className="table">
                        <thead>
                        <tr><th>Image</th><th>Versions</th><th>Layers</th><th>Size</th><th/></tr>
                        </thead>
                        <tbody>
                        {rows.map((image) => (
                            <tr key={image.id}>
                                <td>
                                    <div>{image.name}</div>
                                    <code className="muted compact-text">{String(image.metadata.digest ?? '')}</code>
                                </td>
                                <td>
                                    {versionsOf(image).length === 0 ? <span className="muted">Untagged</span> : versionsOf(image).map((version) => (
                                        <span key={version} className="badge neutral compact" style={{marginRight: 4}}>
                                            {version}
                                            <button className="button" type="button" aria-label={`Remove version ${version}`}
                                                    disabled={busy}
                                                    onClick={() => runRemoveVersion(image.id, version)}>
                                                <X size={11}/>
                                            </button>
                                        </span>
                                    ))}
                                </td>
                                <td>{numberOf(image.metadata.layerCount) ?? '-'}</td>
                                <td>{numberOf(image.metadata.layersSizeInBytes) === null ? '-' : formatBytes(numberOf(image.metadata.layersSizeInBytes)!)}</td>
                                <td>
                                    <button className="button" type="button" aria-label={`Delete image ${image.name}`}
                                            disabled={busy} onClick={() => runDeleteImage(image.id)}>
                                        <Trash2 size={13}/>
                                    </button>
                                </td>
                            </tr>
                        ))}
                        </tbody>
                    </table>
                </div>
            )}
            {images.hasNextPage && (
                <button className="button" type="button" disabled={!runtimeReachable || images.isFetchingNextPage}
                        onClick={() => void images.fetchNextPage()}>
                    {images.isFetchingNextPage ? <Loader2 size={13} className="spin"/> : null} Load more images
                </button>
            )}
        </section>
    )
}
