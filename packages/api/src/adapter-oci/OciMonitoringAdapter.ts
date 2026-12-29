import {OciServiceAvailability} from './OciServiceAvailability'
import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    OCI_ALARM_SEVERITIES,
    OCI_METRIC_NAMESPACE_PATTERN,
    OCI_TOPIC_OCID_PATTERN,
    ociMonitoringSchema,
} from '../cloud-spi/cloudwatchSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Monitoring (`/20180401`) as `cloudwatch` resources: alarms, and the
 * custom metrics they watch. Verified against `floci/floci-oci` 0.9.1 on
 * 2026-12-29:
 *
 *   POST   /alarms {compartmentId, displayName, metricCompartmentId, namespace, query, severity, destinations, isEnabled}
 *            -> 200 with the alarm, 400 for a query with no condition or a missing topic
 *   GET    /alarms?compartmentId= -> bare array; a deleted alarm stays readable as DELETED
 *   GET    /alarms/status?compartmentId= -> bare array of {id, status: OK | FIRING | SUSPENDED, timestampTriggered}
 *   GET    /alarms/{id}/history -> {entries}; GET /alarmSuppressions?compartmentId=&alarmId= -> {items}
 *   DELETE /alarms/{id} -> 204
 *   POST   /metrics/actions/listMetrics {groupBy} -> bare array, one entry per namespace, name and resource group
 *   POST   /metrics/actions/summarizeMetricsData {namespace, query, startTime, endTime} -> bare array of streams
 *
 * A metric has no OCID, so its id is `<namespace>/<name>` (and `/<resourceGroup>`
 * when it has one). A time range with no end the runtime counts from now
 * returns nothing for the minute still filling, so the read sends both ends.
 */

const API = '/20180401'
const LIST_PAGE_LIMIT = 1000
const MAX_PAGES = 100
/** Raw data points are kept for 14 days; three hours is the default window of a read. */
const SERIES_WINDOW_MS = 3 * 60 * 60 * 1000
/** The aggregation window is `(t - interval, t]`, so the minute still filling needs the end pushed ahead. */
const SERIES_AHEAD_MS = 2 * 60 * 1000
const LATEST_POINTS = 20
const MAX_STREAMS = 20
const ALARM_NAME_MAX_LENGTH = 255
const PENDING_DURATION_PATTERN = /^PT([1-9]|[1-5][0-9])M$|^PT1H$/
/** Letters, digits and `_ . - $`: what the runtime accepts when a metric is posted. */
const METRIC_NAME_PATTERN = /^[A-Za-z0-9_.\-$]+$/
const METRIC_GROUP_PATTERN = /^[A-Za-z0-9_.\-$]+$/
const KINDS = ['alarm', 'metric'] as const

interface OciAlarm {
    id?: string
    displayName?: string
    compartmentId?: string
    metricCompartmentId?: string
    namespace?: string
    resourceGroup?: string
    query?: string
    severity?: string
    body?: string
    destinations?: string[]
    isEnabled?: boolean
    lifecycleState?: string
    resolution?: string
    pendingDuration?: string
    repeatNotificationDuration?: string
    messageFormat?: string
    ruleName?: string
    suppression?: {description?: string; timeSuppressFrom?: string; timeSuppressUntil?: string}
    timeCreated?: string
    freeformTags?: Record<string, string>
}

interface OciAlarmStatus {
    id?: string
    status?: string
    severity?: string
    timestampTriggered?: string
    alarmSummary?: string
}

interface OciMetric {
    name?: string
    namespace?: string
    resourceGroup?: string
    dimensions?: Record<string, string>
}

interface OciMetricStream extends OciMetric {
    resolution?: string
    aggregatedDatapoints?: Array<{timestamp?: string; value?: number}>
}

export class OciMonitoringAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'cloudwatch' as const
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'monitoring', 'Monitoring')
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociMonitoringSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = query.filters?.kind
        if (kind && !(KINDS as readonly string[]).includes(kind)) throw new ValidationError('kind must be alarm or metric')
        const [alarms, metrics] = await Promise.all([
            kind === 'metric' ? [] : this.alarms(),
            kind === 'alarm' ? [] : this.metrics(),
        ])
        const search = query.search?.trim().toLowerCase()
        const rows = [...alarms, ...metrics]
        return search ? rows.filter((row) => row.name.toLowerCase().includes(search)) : rows
    }

    async get(id: string): Promise<CloudResource | null> {
        if (!id.startsWith('ocid1.alarm.')) return this.metric(id)
        const alarm = await this.client.json<OciAlarm>(this.alarmPath(id), {}, {emptyOnNotFound: true})
        if (!alarm || alarm.lifecycleState === 'DELETED') return null
        const compartment = encodeURIComponent(alarm.compartmentId ?? this.client.tenancyId)
        const [statuses, history, suppressions] = await Promise.all([
            this.statuses(),
            this.listObjectPages(`${this.alarmPath(id)}/history`, 'entries'),
            this.listObjectPages(`${API}/alarmSuppressions?compartmentId=${compartment}&alarmId=${encodeURIComponent(id)}`, 'items'),
        ])
        const resource = this.alarmResource(alarm, statuses.get(id))
        resource.metadata.history = history
        resource.metadata.suppressions = suppressions
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const displayName = text(values.name)
        if (!displayName || displayName.length > ALARM_NAME_MAX_LENGTH) {
            throw new ValidationError(`name is required and at most ${ALARM_NAME_MAX_LENGTH} characters`)
        }
        const namespace = text(values.namespace)
        if (!new RegExp(OCI_METRIC_NAMESPACE_PATTERN).test(namespace)) {
            throw new ValidationError('namespace must start with a letter and hold only letters, digits and underscores')
        }
        const query = text(values.query)
        if (!query) throw new ValidationError('query is required')
        const severity = text(values.severity) || 'CRITICAL'
        if (!(OCI_ALARM_SEVERITIES as readonly string[]).includes(severity)) {
            throw new ValidationError(`severity must be one of ${OCI_ALARM_SEVERITIES.join(', ')}`)
        }
        const destination = text(values.destination)
        if (!new RegExp(OCI_TOPIC_OCID_PATTERN).test(destination)) throw new ValidationError('destination must be a Notifications topic OCID')
        const pendingDuration = text(values.pendingDuration)
        if (pendingDuration && !PENDING_DURATION_PATTERN.test(pendingDuration)) {
            throw new ValidationError('pendingDuration must be an ISO 8601 duration from PT1M to PT1H')
        }

        const alarm = await this.client.json<OciAlarm>(`${API}/alarms`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                compartmentId: this.client.tenancyId,
                displayName,
                metricCompartmentId: this.client.tenancyId,
                namespace,
                query,
                severity,
                destinations: [destination],
                isEnabled: true,
                ...(pendingDuration ? {pendingDuration} : {}),
            }),
        })
        if (!alarm?.id) throw new RuntimeError('OCI Monitoring returned no alarm id')
        return this.alarmResource(alarm, undefined)
    }

    async delete(id: string): Promise<void> {
        if (!id.startsWith('ocid1.alarm.')) throw new NotSupportedError('A metric cannot be deleted: posted data points expire after 14 days')
        await this.client.fetch(this.alarmPath(id), {method: 'DELETE'})
    }

    async health(): Promise<void> {
        await this.client.fetch(`${API}/alarms?compartmentId=${encodeURIComponent(this.client.tenancyId)}&limit=1`)
    }

    private async alarms(): Promise<CloudResource[]> {
        const [alarms, statuses] = await Promise.all([
            this.listAll<OciAlarm>(`${API}/alarms?compartmentId=${encodeURIComponent(this.client.tenancyId)}`),
            this.statuses(),
        ])
        return alarms
            .filter((alarm) => alarm.lifecycleState !== 'DELETED')
            .map((alarm) => this.alarmResource(alarm, alarm.id ? statuses.get(alarm.id) : undefined))
    }

    private async statuses(): Promise<Map<string, OciAlarmStatus>> {
        const entries = await this.listAll<OciAlarmStatus>(`${API}/alarms/status?compartmentId=${encodeURIComponent(this.client.tenancyId)}`)
        return new Map(entries.filter((entry) => entry.id).map((entry) => [entry.id!, entry]))
    }

    /** One row per metric: the runtime groups the streams by namespace, name and resource group. */
    private async metrics(): Promise<CloudResource[]> {
        const metrics = await this.listAll<OciMetric>(this.metricsPath('listMetrics'), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({groupBy: ['namespace', 'name', 'resourceGroup']}),
        })
        return metrics.filter((metric) => metric.namespace && metric.name).map((metric) => this.metricResource(metric))
    }

    private async metric(id: string): Promise<CloudResource | null> {
        const {namespace, name, resourceGroup} = parseMetricId(id)
        const now = Date.now()
        const streams = await this.client.json<OciMetricStream[]>(this.metricsPath('summarizeMetricsData'), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                namespace,
                ...(resourceGroup ? {resourceGroup} : {}),
                query: `${name}[1m].mean()`,
                startTime: new Date(now - SERIES_WINDOW_MS).toISOString(),
                endTime: new Date(now + SERIES_AHEAD_MS).toISOString(),
            }),
        })
        const known = await this.listAll<OciMetric>(this.metricsPath('listMetrics'), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({namespace, name, ...(resourceGroup ? {resourceGroup} : {}), groupBy: ['namespace', 'name', 'resourceGroup']}),
        })
        const match = known.find((metric) => metric.namespace === namespace && metric.name === name && (metric.resourceGroup ?? undefined) === resourceGroup)
        if (!match) return null
        const resource = this.metricResource(match)
        resource.metadata.series = (streams ?? []).slice(0, MAX_STREAMS).map((stream) => ({
            dimensions: stream.dimensions ?? {},
            resolution: stream.resolution ?? null,
            datapoints: (stream.aggregatedDatapoints ?? []).slice(-LATEST_POINTS).reverse()
                .map((point) => ({timestamp: point.timestamp ?? null, value: point.value ?? null})),
        }))
        resource.metadata.seriesTruncated = (streams?.length ?? 0) > MAX_STREAMS
        return resource
    }

    /** A bare-array list that pages with `opc-next-page`, which `OciRuntimeClient.listAll` only does for GET. */
    private async listAll<T>(path: string, init: RequestInit = {}): Promise<T[]> {
        const items: T[] = []
        const seen = new Set<string>()
        let page: string | null = null
        for (let hop = 0; ; hop += 1) {
            if (hop === MAX_PAGES) throw new RuntimeError(`OCI Monitoring kept returning pages after ${MAX_PAGES}; refusing a partial list`)
            const res = await this.client.fetch(withPage(path, page), init)
            if (!res) break
            items.push(...((await res.json()) as T[]))
            if (page) seen.add(page)
            page = res.headers.get('opc-next-page')
            if (!page || seen.has(page)) break
        }
        return items
    }

    /** History and suppressions answer `{entries}` or `{items}` and page with `opc-next-page`; a missing alarm reads as empty. */
    private async listObjectPages(path: string, key: 'entries' | 'items'): Promise<unknown[]> {
        const items: unknown[] = []
        const seen = new Set<string>()
        let page: string | null = null
        for (let hop = 0; ; hop += 1) {
            if (hop === MAX_PAGES) throw new RuntimeError(`OCI Monitoring kept returning pages after ${MAX_PAGES}; refusing a partial read`)
            const res = await this.client.fetch(withPage(path, page), {}, {emptyOnNotFound: true})
            if (!res) break
            items.push(...(((await res.json()) as Record<string, unknown[] | undefined>)[key] ?? []))
            if (page) seen.add(page)
            page = res.headers.get('opc-next-page')
            if (!page || seen.has(page)) break
        }
        return items
    }

    private alarmPath(id: string): string {
        return `${API}/alarms/${encodeURIComponent(id)}`
    }

    private metricsPath(action: string): string {
        return `${API}/metrics/actions/${action}?compartmentId=${encodeURIComponent(this.client.tenancyId)}`
    }

    private alarmResource(alarm: OciAlarm, status: OciAlarmStatus | undefined): CloudResource {
        if (!alarm.id) throw new RuntimeError('OCI Monitoring returned an alarm without an id')
        return {
            id: alarm.id,
            name: alarm.displayName || alarm.id,
            cloud: this.cloud,
            service: this.service,
            type: 'alarm',
            region: this.client.region,
            createdAt: alarm.timeCreated ?? null,
            status: status?.status ?? alarm.lifecycleState ?? null,
            metadata: {
                compartmentId: alarm.compartmentId,
                metricCompartmentId: alarm.metricCompartmentId ?? null,
                namespace: alarm.namespace ?? null,
                resourceGroup: alarm.resourceGroup ?? null,
                query: alarm.query ?? null,
                severity: alarm.severity ?? null,
                isEnabled: alarm.isEnabled ?? null,
                lifecycleState: alarm.lifecycleState ?? null,
                destinations: alarm.destinations ?? [],
                resolution: alarm.resolution ?? null,
                pendingDuration: alarm.pendingDuration ?? null,
                repeatNotificationDuration: alarm.repeatNotificationDuration ?? null,
                messageFormat: alarm.messageFormat ?? null,
                ruleName: alarm.ruleName ?? null,
                body: alarm.body ?? null,
                suppression: alarm.suppression ?? null,
                timeTriggered: status?.timestampTriggered ?? null,
                summary: status?.alarmSummary ?? null,
                tags: alarm.freeformTags ?? {},
            },
        }
    }

    private metricResource(metric: OciMetric): CloudResource {
        const id = [metric.namespace, metric.name, metric.resourceGroup].filter(Boolean).join('/')
        return {
            id,
            name: id,
            cloud: this.cloud,
            service: this.service,
            type: 'metric',
            region: this.client.region,
            createdAt: null,
            status: null,
            unavailableActions: {delete: 'A metric cannot be deleted: posted data points expire after 14 days.'},
            metadata: {
                namespace: metric.namespace ?? null,
                metricName: metric.name ?? null,
                resourceGroup: metric.resourceGroup ?? null,
            },
        }
    }
}

function parseMetricId(id: string): {namespace: string; name: string; resourceGroup?: string} {
    const [namespace, name, resourceGroup, ...rest] = id.split('/')
    if (rest.length > 0 || !namespace || !name || !new RegExp(OCI_METRIC_NAMESPACE_PATTERN).test(namespace) || !METRIC_NAME_PATTERN.test(name)
        || (resourceGroup !== undefined && !METRIC_GROUP_PATTERN.test(resourceGroup))) {
        throw new ValidationError('An alarm OCID or a metric id of the form namespace/name is required')
    }
    return {namespace, name, resourceGroup}
}

function withPage(path: string, page: string | null): string {
    return page ? `${path}${path.includes('?') ? '&' : '?'}page=${encodeURIComponent(page)}` : path
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}
