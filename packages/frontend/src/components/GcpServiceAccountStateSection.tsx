import {useMutation, useQueryClient} from '@tanstack/react-query'
import {Power, PowerOff} from 'lucide-react'
import {updateCloudResource} from '@/api/cloudProxyClient'
import {cloudQueryKeys} from '@/api/queries/cloudQueries'
import {getAccountId} from '@/lib/accountStore'
import {getRegion} from '@/lib/regionStore'
import type {CloudResource} from '@/types/resource'

export function GcpServiceAccountStateSection({resource, runtimeReachable}: {resource: CloudResource; runtimeReachable: boolean}) {
    const queryClient = useQueryClient()
    const accountId = getAccountId()
    const region = getRegion()
    const disabled = resource.status === 'DISABLED'
    const known = disabled || resource.status === 'ENABLED'
    const toggle = useMutation({
        mutationFn: () => updateCloudResource('gcp', 'identity', resource.id, {disabled: !disabled}),
        onSuccess: (updated) => {
            queryClient.setQueryData(cloudQueryKeys.explorerResource('gcp', 'identity', accountId, region, resource.id), updated)
            queryClient.setQueriesData<CloudResource[]>({queryKey: cloudQueryKeys.explorer('gcp', 'identity', accountId, region)}, rows => rows?.map(row => row.id === updated.id ? updated : row))
            void queryClient.invalidateQueries({queryKey: cloudQueryKeys.explorer('gcp', 'identity', accountId, region)})
            void queryClient.invalidateQueries({queryKey: cloudQueryKeys.explorerResource('gcp', 'identity', accountId, region, resource.id)})
        },
    })
    return <section className="inspector-section" aria-label="Service account state">
        <p className="metric-label">Service account state</p>
        <p className="muted compact-text">{known ? disabled ? 'This service account is disabled.' : 'This service account is enabled.' : 'The service account state is unknown.'}</p>
        <button className="button small" type="button" disabled={!known || !runtimeReachable || toggle.isPending} onClick={() => toggle.mutate()}>
            {disabled ? <Power size={12} /> : <PowerOff size={12} />}
            {disabled ? 'Enable service account' : 'Disable service account'}
        </button>
        {toggle.isError && <p role="alert" className="error-text">{toggle.error instanceof Error ? toggle.error.message : 'Could not change service account state.'}</p>}
    </section>
}
