import {azure, azureLocationIn, type AzureRuntimeClient} from '../azure'
import {ConflictError, NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {WEB_APP_LOCATIONS, WEB_APP_NAME_MESSAGE, WEB_APP_NAME_PATTERN, azureWebAppsSchema} from '../cloud-spi/webAppsSchema'

/**
 * Talks to the Floci-AZ runtime's ARM surface for Microsoft.Web, verified against
 * `floci/floci-az` 0.20.0 in real and mocked mode:
 *
 *   list     GET    /subscriptions/{s}/providers/Microsoft.Web/sites
 *   get      GET    /subscriptions/{s}/resourceGroups/{rg}/providers/Microsoft.Web/sites/{n}
 *   create   PUT    (same path as get)                       -> 200, and it replaces an existing site
 *   delete   DELETE (same path as get)                       -> 200, also for a site that is not there
 *   slots    GET    (site path)/slots
 *   settings POST   (site path)/config/appsettings/list      -> the app settings WITH their values
 *
 * Function Apps are `Microsoft.Web/sites` of kind `functionapp,*`. The Serverless
 * row serves them through the runtime's admin API, so they are left out here.
 *
 * App settings: the site document carries none, and the only read returns the
 * values, which are routinely credentials. The adapter keeps the names.
 */
const API_VERSION = '2024-11-01'
const RESOURCE_API_VERSION = '2021-04-01'
const WEBSITES_PORT = 'WEBSITES_PORT'
/** How long inspecting a site waits for its host before reporting that it is still starting. */
const HOST_PROBE_TIMEOUT_MS = 5_000

interface ArmList<T> {
    value?: T[]
}

interface ArmSite {
    id?: string
    name?: string
    kind?: string
    location?: string
    tags?: Record<string, string>
    properties?: {
        serverFarmId?: string
        state?: string
        enabled?: boolean
        httpsOnly?: boolean
        defaultHostName?: string
        hostNames?: string[]
        siteConfig?: {linuxFxVersion?: string; appCommandLine?: string}
    }
}

/**
 * The runtime answers 200 and replaces a site that already exists, so the
 * existence check before the PUT is the only conflict signal and two creates of
 * one name racing past it would overwrite each other. Creates for the same
 * site are chained instead. Module-level because `cloudProxy.ts` builds one
 * adapter per account over one shared runtime.
 */
const createLocks = new Map<string, Promise<unknown>>()

type HostStatus = 'serving' | 'mocked' | 'starting' | 'unavailable' | 'not-probed'

export class AzureWebAppsAdapter implements CloudServiceAdapter {
    readonly cloud = 'azure' as const
    readonly service = 'webapps' as const

    private subscriptionId: string | null = null

    constructor(private readonly client: AzureRuntimeClient = azure) {}

    schema(): ServiceSchema {
        return azureWebAppsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const subscription = await this.subscription()
        const sites = await this.json<ArmList<ArmSite>>(
            `/subscriptions/${subscription}/providers/Microsoft.Web/sites?api-version=${API_VERSION}`,
        )
        const resources = (sites?.value ?? []).filter(isWebApp).map((site) => toResource(site))

        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const {resourceGroup, name} = parseId(id)
        const path = await this.sitePath(resourceGroup, name)
        const site = await this.json<ArmSite>(`${path}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
        if (!site || !isWebApp(site)) return null

        const [settings, slots, host] = await Promise.all([
            this.json<{properties?: Record<string, unknown>}>(
                `${path}/config/appsettings/list?api-version=${API_VERSION}`,
                {method: 'POST'},
                {emptyOnNotFound: true},
            ),
            this.json<ArmList<ArmSite>>(`${path}/slots?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true}),
            this.probeHost(site),
        ])

        return toResource(site, {
            // Names only: the runtime returns the values of every setting.
            appSettingNames: Object.keys(settings?.properties ?? {}).sort(),
            slots: (slots?.value ?? []).map(toSlot),
            host,
        })
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = requiredString(input.values.name, 'name')
        if (!new RegExp(WEB_APP_NAME_PATTERN).test(name)) {
            throw new ValidationError(`name is invalid. ${WEB_APP_NAME_MESSAGE}`)
        }
        const image = requiredString(input.values.image, 'image')
        const port = optionalPort(input.values.port)
        const location = optionalLocation(input.values.location)
        const resourceGroup = await this.resolveResourceGroup(requiredString(input.values.resourceGroup, 'resourceGroup'))
        const plan = optionalString(input.values.plan)

        const path = await this.sitePath(resourceGroup, name)
        return await withCreateLock(path.toLowerCase(), async () => {
            // The runtime answers 200 and replaces a site that already exists, so the check lives here.
            const existing = await this.json<ArmSite>(`${path}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
            if (existing) throw new ConflictError(`web app ${name} already exists in resource group ${resourceGroup}`)

            const serverFarmId = plan ? await this.planId(resourceGroup, plan) : undefined

            await this.json(
                `${path}?api-version=${API_VERSION}`,
                putJson({
                    location,
                    kind: 'app,linux,container',
                    properties: {
                        ...(serverFarmId ? {serverFarmId} : {}),
                        siteConfig: {
                            linuxFxVersion: `DOCKER|${image}`,
                            ...(port ? {appSettings: [{name: WEBSITES_PORT, value: String(port)}]} : {}),
                        },
                    },
                }),
            )

            const created = await this.get(`${resourceGroup}/${name}`)
            if (!created) throw new RuntimeError(`${name} was created but could not be read back`)
            return created
        })
    }

    async delete(id: string): Promise<void> {
        const {resourceGroup, name} = parseId(id)
        const path = await this.sitePath(resourceGroup, name)
        // The sites path is shared with Function Apps, which this row never lists, so one must not be deleted through it.
        const site = await this.json<ArmSite>(`${path}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
        if (site && !isWebApp(site)) throw new NotFoundError(`${name} is a Function App, not a web app`)
        // A site that is already gone is left alone: the runtime answers 200 for it.
        if (!site) return
        await this.client.fetch(`${path}?api-version=${API_VERSION}`, {method: 'DELETE'}, {emptyOnNotFound: true})
    }

    /**
     * Floci-AZ starts a site's container on the first request to its host, and
     * answers 503 with a page that names mocked mode when it keeps state only.
     * One bounded request is the only way to tell the two apart, so it runs when
     * a single web app is inspected, never for the list.
     */
    private async probeHost(site: ArmSite): Promise<{status: HostStatus; message: string | null}> {
        const hostName = site.properties?.defaultHostName
        if (!hostName || site.properties?.enabled === false) return {status: 'not-probed', message: null}

        try {
            const res = await globalThis.fetch(`${this.client.endpoint}/`, {
                headers: {host: hostName},
                signal: AbortSignal.timeout(HOST_PROBE_TIMEOUT_MS),
                redirect: 'manual',
            })
            const body = res.status === 503 ? await res.text() : ''
            if (res.status === 503 && /mocked mode/i.test(body)) {
                return {
                    status: 'mocked',
                    message:
                        'Floci-AZ runs App Service in mocked mode: it keeps this web app\'s settings and answers its hostname with 503 instead of running the container. Set FLOCI_AZ_SERVICES_APP_SERVICE_MOCKED=false to run it.',
                }
            }
            if (res.status === 503) return {status: 'unavailable', message: 'The runtime answered 503: the container did not start or did not answer HTTP in time.'}
            if (res.status >= 500) return {status: 'unavailable', message: `The site answered HTTP ${res.status}.`}
            return {status: 'serving', message: null}
        } catch (error) {
            if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
                return {status: 'starting', message: 'The container is still starting; inspect again in a moment.'}
            }
            return {status: 'unavailable', message: 'The web app host could not be reached.'}
        }
    }

    /** The runtime ignores the subscription id, but a real one keeps the emitted ids honest. */
    private async subscription(): Promise<string> {
        if (this.subscriptionId) return this.subscriptionId

        const body = await this.json<ArmList<{subscriptionId?: string}>>('/subscriptions')
        const id = body?.value?.[0]?.subscriptionId
        if (!id) throw new RuntimeError('Floci-AZ returned no subscription to scope App Service requests to')

        this.subscriptionId = id
        return id
    }

    private async sitePath(resourceGroup: string, name: string): Promise<string> {
        const subscription = await this.subscription()
        return `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(name)}`
    }

    private async planId(resourceGroup: string, plan: string): Promise<string> {
        const subscription = await this.subscription()
        const path = `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/serverfarms/${encodeURIComponent(plan)}`
        const found = await this.json<{id?: string}>(`${path}?api-version=${API_VERSION}`, {}, {emptyOnNotFound: true})
        if (!found?.id) {
            throw new ValidationError(`App Service plan ${plan} does not exist in resource group ${resourceGroup}`)
        }
        return found.id
    }

    /**
     * The runtime accepts a resource group that does not exist, while real Azure
     * answers ResourceGroupNotFound, so the check lives here. The runtime's own
     * spelling is returned so the id matches the one `list()` reports.
     */
    private async resolveResourceGroup(resourceGroup: string): Promise<string> {
        const subscription = await this.subscription()
        const body = await this.json<ArmList<{name?: string}>>(
            `/subscriptions/${subscription}/resourceGroups?api-version=${RESOURCE_API_VERSION}`,
        )
        const match = (body?.value ?? []).find((group) => group.name?.toLowerCase() === resourceGroup.toLowerCase())
        if (!match?.name) {
            throw new ValidationError(`resource group ${resourceGroup} does not exist; create it first`)
        }
        return match.name
    }

    private async json<T>(path: string, init: RequestInit = {}, options = {}): Promise<T | null> {
        const res = await this.client.fetch(path, {...init, headers: {accept: 'application/json', ...(init.headers ?? {})}}, options)
        if (!res || res.status === 204) return null

        const text = await res.text()
        if (!text) return null
        return JSON.parse(text) as T
    }
}

/**
 * Runs each caller of the same key after the previous one settles, and drops
 * the entry once nothing is queued behind it so the map does not grow.
 */
function withCreateLock<T>(key: string, action: () => Promise<T>): Promise<T> {
    const run = (createLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(action)
    const tracked = run.catch(() => undefined)
    createLocks.set(key, tracked)
    void tracked.then(() => {
        if (createLocks.get(key) === tracked) createLocks.delete(key)
    })
    return run
}

function putJson(body: unknown): RequestInit {
    return {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}
}

function isWebApp(site: ArmSite): boolean {
    return !(site.kind ?? '').toLowerCase().includes('functionapp')
}

interface InspectDetail {
    appSettingNames: string[]
    slots: Array<Record<string, unknown>>
    host: {status: HostStatus; message: string | null}
}

function toResource(site: ArmSite, detail?: InspectDetail): CloudResource {
    const properties = site.properties ?? {}
    const name = site.name ?? ''
    const resourceGroup = resourceGroupOf(site.id ?? '')
    const image = properties.siteConfig?.linuxFxVersion?.startsWith('DOCKER|')
        ? properties.siteConfig.linuxFxVersion.slice('DOCKER|'.length)
        : null

    return {
        id: `${resourceGroup}/${name}`,
        name,
        cloud: 'azure',
        service: 'webapps',
        type: 'web-app',
        region: site.location ?? null,
        // ARM returns no creation time for a site, and inventing one would be fake data.
        createdAt: null,
        status: properties.state ?? null,
        metadata: {
            provider: 'azure',
            resourceId: site.id,
            resourceGroup,
            kind: site.kind,
            plan: lastSegment(properties.serverFarmId),
            planId: properties.serverFarmId,
            defaultHostName: properties.defaultHostName,
            hostNames: properties.hostNames,
            enabled: properties.enabled,
            httpsOnly: properties.httpsOnly,
            linuxFxVersion: properties.siteConfig?.linuxFxVersion,
            image,
            appCommandLine: properties.siteConfig?.appCommandLine,
            tags: site.tags,
            ...(detail
                ? {
                      appSettingNames: detail.appSettingNames,
                      slots: detail.slots,
                      hostStatus: detail.host.status,
                      hostStatusMessage: detail.host.message,
                  }
                : {}),
        },
    }
}

function toSlot(slot: ArmSite): Record<string, unknown> {
    const properties = slot.properties ?? {}
    return {
        // ARM names a slot `{site}/{slot}`.
        name: (slot.name ?? '').split('/').pop(),
        state: properties.state ?? null,
        defaultHostName: properties.defaultHostName ?? null,
        linuxFxVersion: properties.siteConfig?.linuxFxVersion ?? null,
    }
}

/** ARM cannot address a site without its resource group. */
function parseId(id: string): {resourceGroup: string; name: string} {
    const [resourceGroup, name, ...rest] = id.split('/')
    if (!resourceGroup || !name || rest.length > 0) {
        throw new ValidationError(`id must be "resourceGroup/name", got "${id}"`)
    }
    return {resourceGroup, name}
}

function resourceGroupOf(resourceId: string): string {
    const match = resourceId.match(/resourceGroups\/([^/]+)/i)
    return match ? match[1] : ''
}

function lastSegment(resourceId?: string): string | null {
    const segment = resourceId?.split('/').filter(Boolean).pop()
    return segment ?? null
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalLocation(value: unknown): string {
    const location = optionalString(value)
    if (!location) return azureLocationIn(WEB_APP_LOCATIONS)
    if (!(WEB_APP_LOCATIONS as readonly string[]).includes(location)) {
        throw new ValidationError(`location must be one of: ${WEB_APP_LOCATIONS.join(', ')}`)
    }
    return location
}

function optionalPort(value: unknown): number | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const port = typeof value === 'number' ? value : Number(String(value).trim())
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ValidationError('port must be a whole number between 1 and 65535')
    }
    return port
}
