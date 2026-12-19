import {Cloud} from 'lucide-react'
import {Navigate, useNavigate, useParams, useSearchParams} from 'react-router-dom'
import {
    RuntimeFlow,
    ServiceGrid,
    SummarySection,
} from '@/features/cloud-console/CloudConsoleSections'
import {useCloudConsoleHomeData} from '@/features/cloud-console/useCloudConsoleHomeData'
import type {CloudProvider} from '@/types/cloud'
import {isCloudProvider} from '@/lib/cloudProvider'
import {useDocumentTitle} from '@/lib/useDocumentTitle'
import {useCloudDisplayName} from '@/api/queries/cloudQueries'

export function CloudConsoleHomePage() {
    const navigate = useNavigate()
    const params = useParams()
    const [searchParams] = useSearchParams()
    const search = (searchParams.get('search') ?? '').trim().toLowerCase()
    const routeCloud = normalizeCloud(params.cloud)
    const cloud = routeCloud ?? 'aws'
    const data = useCloudConsoleHomeData(cloud)
    const cloudName = useCloudDisplayName(cloud)
    useDocumentTitle('Console Home', cloudName)

    if (!routeCloud) return <Navigate to="/console/aws" replace/>

    const filteredServices = search
        ? data.serviceCards.filter((s) =>
            s.label.toLowerCase().includes(search) ||
            s.id.toLowerCase().includes(search) ||
            s.description?.toLowerCase().includes(search) ||
            s.meta?.toLowerCase().includes(search)
          )
        : data.serviceCards

    const available = filteredServices.filter((service) => service.status === 'available')
    const unavailable = filteredServices.filter((service) => service.status !== 'available')

    return (
        <>
            <div className="page-header cloud-explorer-header">
                <div className="page-title">
                    <Cloud size={20}/>
                    <div>
                        <h1>Console Home</h1>
                        <p className="muted">Cloud-aware local runtime overview</p>
                    </div>
                </div>
            </div>

            <div className="content cloud-console-home">
                <SummarySection
                    cloud={cloud}
                    runtimeLabel={data.runtimeLabel}
                    runtimeState={data.runtimeState}
                    runtimeClass={data.runtimeClass}
                    runtimeDetail={data.runtimeDetail}
                    activeServices={data.activeServices}
                    activeServicesDetail={data.activeServicesDetail}
                    resourceCount={data.resourceCount}
                    resourceDetail={data.resourceDetail}
                />

                <RuntimeFlow cloud={cloud} status={data.status}/>

                {(available.length > 0 || unavailable.length === 0) && <ServiceGrid
                    services={available}
                    searchQuery={search}
                    runtimeReachable={data.status?.runtime === 'reachable'}
                    onNavigate={(route) => navigate(route)}
                />}
                {unavailable.length > 0 && (
                    <details key={`${cloud}:${search}`} className="console-unavailable" open={search ? true : undefined}>
                        <summary>Not available in this emulator ({unavailable.length})</summary>
                        <ServiceGrid
                            services={unavailable}
                            searchQuery={search}
                            runtimeReachable={false}
                            onNavigate={(route) => navigate(route)}
                        />
                    </details>
                )}
            </div>
        </>
    )
}

function normalizeCloud(value?: string): CloudProvider | null {
    return isCloudProvider(value) ? value : null
}
