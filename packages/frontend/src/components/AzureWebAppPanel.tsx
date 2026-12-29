import {Globe} from 'lucide-react'
import {EmptyState} from '@/components/EmptyState'
import type {CloudResource} from '@/types/resource'

interface AzureWebAppPanelProps {
    /** The detail the console read for the web app: the list row carries neither slots nor settings. */
    resource?: CloudResource
    /** The detail read of the selected web app failed, so the panel has nothing to show but that. */
    detailError?: Error | null
    /** The selected web app, for naming it when its detail could not be read. */
    selected?: CloudResource
}

interface Slot {
    name?: string
    state?: string | null
    defaultHostName?: string | null
}

const HOST_STATUS_LABEL: Record<string, string> = {
    serving: 'Serving requests',
    mocked: 'Mocked mode',
    starting: 'Starting',
    unavailable: 'Not answering',
}

/**
 * What the generic inspector does not show for an App Service web app: whether
 * its host answers (mocked mode is stated as what it is, not as a failure), the
 * names of its app settings (never the values) and its deployment slots.
 */
export function AzureWebAppPanel({resource, detailError, selected}: AzureWebAppPanelProps) {
    if (!resource && detailError && selected?.cloud === 'azure' && selected.service === 'webapps') {
        return (
            <section className="table-panel">
                <div className="dynamic-stage-header">
                    <div>
                        <p className="eyebrow">Web app</p>
                        <h2>{selected.name}</h2>
                    </div>
                </div>
                <p className="error-text compact-text" role="alert">
                    Could not read the settings, slots and host status of this web app: {detailError.message}
                </p>
            </section>
        )
    }
    if (!resource || resource.cloud !== 'azure' || resource.service !== 'webapps') return null

    const metadata = resource.metadata
    const hostStatus = typeof metadata.hostStatus === 'string' ? metadata.hostStatus : null
    const hostMessage = typeof metadata.hostStatusMessage === 'string' ? metadata.hostStatusMessage : null
    const settingNames = Array.isArray(metadata.appSettingNames) ? metadata.appSettingNames.map(String) : []
    const slots = Array.isArray(metadata.slots) ? (metadata.slots as Slot[]) : []
    const detailRead = hostStatus !== null

    return (
        <section className="table-panel">
            <div className="dynamic-stage-header">
                <div>
                    <p className="eyebrow">Web app</p>
                    <h2>{resource.name}</h2>
                </div>
            </div>

            {detailRead && hostStatus !== 'not-probed' && (
                <p className="compact-text">
                    <strong>Host: {HOST_STATUS_LABEL[hostStatus] ?? hostStatus}</strong>
                    {hostMessage && <span className="muted"> {hostMessage}</span>}
                </p>
            )}

            <p className="metric-label">App settings</p>
            {settingNames.length === 0 ? (
                <p className="muted compact-text">No app settings. Values are never shown.</p>
            ) : (
                <>
                    <p className="muted compact-text">Names only: the values are not shown.</p>
                    <ul className="compact-text">
                        {settingNames.map((name) => <li key={name}><code>{name}</code></li>)}
                    </ul>
                </>
            )}

            <p className="metric-label">Deployment slots</p>
            {slots.length === 0 ? (
                <EmptyState icon={Globe} title="No deployment slots" description="This web app has no slots." compact/>
            ) : (
                <div className="table-scroll">
                    <table className="table">
                        <thead>
                        <tr><th>Slot</th><th>State</th><th>Hostname</th></tr>
                        </thead>
                        <tbody>
                        {slots.map((slot) => (
                            <tr key={slot.name}>
                                <td>{slot.name}</td>
                                <td>{slot.state ?? '-'}</td>
                                <td><code>{slot.defaultHostName ?? '-'}</code></td>
                            </tr>
                        ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}
