import {useEffect, useState} from 'react'
import {Loader2, RefreshCw, ScrollText} from 'lucide-react'
import {useQuery} from '@tanstack/react-query'
import {listChildCollections, listCollectionItems} from '@/api/cloudProxyClient'
import {EmptyState} from '@/components/EmptyState'
import type {CloudResource} from '@/types/resource'

interface OciContainerLogsPanelProps {
    resource?: CloudResource
    runtimeReachable: boolean
}

/**
 * The containers of an OCI container instance and the log of the one picked,
 * through the generic child collections: a container is a collection and its
 * log lines are the items. The log is read when the container is picked and
 * again on Refresh, never on a timer, because every read is a runtime call.
 */
export function OciContainerLogsPanel({resource, runtimeReachable}: OciContainerLogsPanelProps) {
    if (!resource || resource.cloud !== 'oci' || resource.service !== 'containers') return null
    // Keyed so another instance starts from its own containers.
    return <LogsPanel key={resource.id} instance={resource} runtimeReachable={runtimeReachable}/>
}

function LogsPanel({instance, runtimeReachable}: {instance: CloudResource; runtimeReachable: boolean}) {
    const [picked, setPicked] = useState<string | null>(null)
    const containers = useQuery({
        // The state is part of the key so the picker reads the containers again when a power action changes it.
        queryKey: ['oci-container-instance-containers', instance.id, instance.status],
        queryFn: ({signal}) => listChildCollections('oci', 'containers', instance.id, undefined, signal),
        enabled: runtimeReachable,
    })
    const rows = containers.data?.items ?? []
    const containerId = picked && rows.some((row) => row.id === picked) ? picked : rows[0]?.id ?? null

    useEffect(() => {
        setPicked(null)
    }, [instance.id])

    const logs = useQuery({
        queryKey: ['oci-container-logs', instance.id, containerId],
        queryFn: ({signal}) => listCollectionItems('oci', 'containers', instance.id, containerId!, undefined, signal),
        enabled: runtimeReachable && containerId !== null,
    })
    const lines = (logs.data?.items ?? []).map((item) => String(item.body.message ?? ''))
    const error = (containers.error ?? logs.error) as Error | null

    return (
        <section className="table-panel">
            <div className="dynamic-stage-header">
                <div>
                    <p className="eyebrow">Containers</p>
                    <h2>{instance.name}</h2>
                    <p className="muted compact-text">The last 1000 lines of the container's output, read on demand.</p>
                </div>
            </div>

            {error && <p className="error-text compact-text" role="alert">{error.message}</p>}

            {containers.isSuccess && rows.length === 0 ? (
                <EmptyState icon={ScrollText} title="No containers" description="This container instance has no containers." compact/>
            ) : rows.length > 0 && (
                <>
                    <div className="resource-create-inline">
                        <label className="metric-label" htmlFor="oci-container-pick">Container</label>
                        <select id="oci-container-pick" className="input" value={containerId ?? ''}
                                onChange={(event) => setPicked(event.target.value)}>
                            {rows.map((row) => (
                                <option key={row.id} value={row.id}>
                                    {row.name} ({String(row.metadata.state ?? 'unknown')}, {String(row.metadata.image ?? 'no image')})
                                </option>
                            ))}
                        </select>
                        <button className="button" type="button" disabled={!runtimeReachable || logs.isFetching}
                                onClick={() => void logs.refetch()}>
                            {logs.isFetching ? <Loader2 size={13} className="spin"/> : <RefreshCw size={13}/>} Refresh logs
                        </button>
                    </div>
                    {logs.isSuccess && lines.length === 0
                        ? <EmptyState icon={ScrollText} title="No log output" description="The container has not written anything yet." compact/>
                        : lines.length > 0 && <pre className="invoke-result" aria-label="Container log">{lines.join('\n')}</pre>}
                </>
            )}
        </section>
    )
}
