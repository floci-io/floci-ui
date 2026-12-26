import type {
    CloudAvailability,
    CloudDescriptor,
    CloudProvider,
    CloudResource,
    CloudResourceCount,
    CloudServiceAdapter,
    CloudServiceDescriptor,
    CloudServiceType,
    CloudServiceStatus,
    CloudStatus,
    ComputePowerAction,
    CosmosContainer,
    CosmosItem,
    CosmosQueryResult,
    CreateDatabaseSnapshotInput,
    CreateKubernetesFargateProfileInput,
    CreateKubernetesNodegroupInput,
    CreateLambdaTriggerInput,
    CreateResourceInput,
    DeleteLambdaTriggerOptions,
    EmptyBucketOptions,
    EmptyBucketResult,
    ExportKeyInput,
    ExportedKeyMaterial,
    AppConfigConfigurationProfile,
    AppConfigDeployment,
    AppConfigDeploymentStrategy,
    AppConfigEnvironment,
    AppConfigHostedConfigurationVersion,
    DatabaseSnapshot,
    RestoreDatabaseSnapshotInput,
    KubernetesFargateProfile,
    KubernetesNodegroup,
    LambdaTrigger,
    LogsInsightsQueryInput,
    LogsInsightsQueryResult,
    KmsDecryptInput,
    KmsDecryptResult,
    SecretValue,
    SecretValueVersion,
    KmsEncryptInput,
    KmsEncryptResult,
    KmsSignInput,
    KmsSignResult,
    KmsVerifyInput,
    KmsVerifyResult,
    PutStreamMessageInput,
    PutStreamMessagesResult,
    QueueMessage,
    ReadStreamMessagesInput,
    ReadStreamMessagesResult,
    ResourceQuery,
    SendQueueMessageResult,
    ServerlessInvokeResult,
    SqlConnectionInput,
    SqlDatabase,
    SqlQueryResult,
    SqlTable,
    RuntimeReachability,
    ServiceSchema,
    StorageObjectDownload,
    StorageObjectList,
    UpdateResourceInput,
} from '../cloud-spi/types'
import type {
    ChildCollection,
    ChildItem,
    CollectionPage,
    DocumentStoreAdapter,
    ItemStoreAdapter,
    KeyQuery,
    PageQuery,
} from '../cloud-spi/childCollections'
import {ConflictError, NotFoundError, NotSupportedError, RefusalError, ValidationError} from '../cloud-spi/errors'
import {CloudAdapterRegistry} from '../registry/CloudAdapterRegistry'
import {SERVICE_CATALOG_ENTRIES, descriptionFor, displayNameFor, docsUrlFor, routeFor, type ServiceCatalogEntry} from '../cloud-spi/serviceCatalog'
import {toHttpError} from '../cloud-spi/errors'
import {mapAwsSdkError} from '../adapter-aws/awsErrors'
import {endpointFor, runtimeProbes, type RuntimeProbe} from './runtimeProbe'
import {resolveScopedCloud} from './defaultCloud'

interface RuntimeProbeOutcome {
    runtime: RuntimeReachability
    checkedAt: string
    error: string | null
    hint: string | null
}

/**
 * Status probes are real network calls and the console polls them on a short
 * interval, so results are memoized briefly. Without this, asking for
 * per-service detail turns one page load into a probe per registered service.
 */
const STATUS_TTL_MS = 5_000

export class CloudProxyService {
    private readonly runtimeCache = new Map<CloudProvider, {at: number; value: RuntimeProbeOutcome}>()
    private readonly serviceStatusCache = new Map<string, {at: number; value: CloudServiceStatus}>()
    private readonly resourceCountsCache = new Map<CloudProvider, {at: number; value: CloudResourceCount[]}>()
    private readonly probes: Record<CloudProvider, RuntimeProbe>
    // Empty bucket's final check proves a bucket empty only if no object write
    // this service started is still landing in it, so the two exclude each other
    // per bucket. Held here, where the write runs, because a write outlives the
    // browser's request timeout and other tabs share this service.
    private readonly objectWrites = new Map<string, number>()
    private readonly emptying = new Set<string>()

    /**
     * `probes` is injectable so tests can exercise status without reaching the
     * network — the probes hit real runtime endpoints, which are present on a
     * developer machine and absent in CI.
     *
     * `awsRegion` is the region the registry's AWS clients are bound to, reported
     * on the AWS status so the console can show which region it is serving.
     */
    constructor(
        private readonly registry: CloudAdapterRegistry,
        probes: Record<CloudProvider, RuntimeProbe> = runtimeProbes,
        private readonly scope: CloudProvider | null = resolveScopedCloud(),
        private readonly awsRegion: string | null = null,
    ) {
        this.probes = probes
    }

    clouds(): CloudDescriptor[] {
        const clouds: Omit<CloudDescriptor, 'default'>[] = [
            {id: 'aws', displayName: 'AWS', availability: 'available'},
            {id: 'azure', displayName: 'Azure', availability: 'available'},
            {id: 'gcp', displayName: 'GCP', availability: 'available'},
            {id: 'oci', displayName: 'OCI', availability: 'available'},
        ]
        const defaultCloud = this.scope ?? 'aws'
        return clouds
            .filter((cloud) => this.allows(cloud.id))
            .map((cloud) => ({...cloud, default: cloud.id === defaultCloud}))
    }

    /** The one cloud this console serves when an emulator started it, else null. */
    scopedCloud(): CloudProvider | null {
        return this.scope
    }

    private allows(cloud: CloudProvider): boolean {
        return this.scope === null || this.scope === cloud
    }

    /**
     * Derived from the service catalog and the adapter registry — never from a
     * hardcoded per-cloud list. Registering an adapter is therefore the only
     * thing needed to make a service appear as available in the UI.
     */
    async services(cloud: CloudProvider): Promise<CloudServiceDescriptor[]> {
        return Promise.all(SERVICE_CATALOG_ENTRIES.map((entry) => this.describeService(cloud, entry)))
    }

    /** One service's descriptor, so a caller that needs a few does not wait on every adapter's probe. */
    async serviceDescriptor(cloud: CloudProvider, service: CloudServiceType): Promise<CloudServiceDescriptor> {
        const entry = SERVICE_CATALOG_ENTRIES.find((e) => e.service === service)
        if (!entry) throw new NotFoundError(`Unknown service ${service}`)
        return this.describeService(cloud, entry)
    }

    private async describeService(cloud: CloudProvider, entry: ServiceCatalogEntry): Promise<CloudServiceDescriptor> {
        const adapter = this.registry.get(cloud, entry.service)
        const override = (await adapter?.resolveDescriptorOverride?.()) ?? adapter?.descriptorOverride?.() ?? {}
        const derived: CloudAvailability = entry.legacyAvailability?.[cloud]
            ?? (adapter ? 'available' : 'coming_soon')
        const availability = override.availability ?? derived
        const displayName = override.displayName ?? displayNameFor(entry, cloud)

        return {
            cloud,
            service: entry.service,
            displayName,
            description: descriptionFor(entry, cloud),
            docsUrl: docsUrlFor(entry, cloud),
            availability,
            reason: override.reason ?? unavailableReason(availability, cloud, displayName),
            route: routeFor(entry, cloud),
            iconKey: entry.iconKey,
            group: entry.group,
            order: entry.order,
            ...(entry.globalIn?.includes(cloud) ? {global: true} : {}),
        }
    }

    /**
     * Only a registered adapter can describe a service. Returning a static
     * schema for an unregistered pair used to make the UI render a table that
     * then failed on every request.
     */
    schema(cloud: CloudProvider, service: CloudServiceType): ServiceSchema | null {
        return this.registry.get(cloud, service)?.schema() ?? null
    }

    /**
     * Cloud-level reachability, probed against the runtime itself rather than
     * inferred from one adapter's list call.
     *
     * Per-service detail is opt-in: the sidebar polls this every few seconds, so
     * fanning out across every service by default would hammer the runtime.
     */
    async status(cloud: CloudProvider, options: {includeServices?: boolean} = {}): Promise<CloudStatus> {
        const services = this.registry.servicesFor(cloud)
        const cached = await this.probeRuntime(cloud)

        const base: CloudStatus = {
            cloud,
            adapterRegistered: services.length > 0,
            runtime: cached.runtime,
            endpoint: endpointFor(cloud),
            checkedAt: cached.checkedAt,
            error: cached.error,
            ...(cached.hint ? {hint: cached.hint} : {}),
            ...(cloud === 'aws' && this.awsRegion ? {region: this.awsRegion} : {}),
        }

        if (!options.includeServices) return base

        return {
            ...base,
            services: await Promise.all(services.map((service) => this.serviceStatus(cloud, service))),
        }
    }

    /** Health of a single service, so the UI can gate on the service it is showing. */
    async serviceStatus(cloud: CloudProvider, service: CloudServiceType): Promise<CloudServiceStatus> {
        const cacheKey = `${cloud}:${service}`
        const cached = this.serviceStatusCache.get(cacheKey)
        if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.value

        const value = await this.measureServiceStatus(cloud, service)
        this.serviceStatusCache.set(cacheKey, {at: Date.now(), value})
        return value
    }

    private async measureServiceStatus(cloud: CloudProvider, service: CloudServiceType): Promise<CloudServiceStatus> {
        const endpoint = endpointFor(cloud)
        const adapter = this.registry.get(cloud, service)
        const checkedAt = new Date().toISOString()

        if (!adapter) {
            return {
                cloud, service, adapterRegistered: false, runtime: 'coming_soon',
                endpoint, checkedAt, latencyMs: null, error: null, errorCode: null,
            }
        }

        const startedAt = performance.now()
        try {
            // list() is a valid probe for every current adapter; health() overrides it.
            if (adapter.health) await adapter.health()
            else await adapter.list()
            return {
                cloud, service, adapterRegistered: true, runtime: 'reachable',
                endpoint, checkedAt, latencyMs: Math.round(performance.now() - startedAt),
                error: null, errorCode: null,
            }
        } catch (error) {
            // The mapped code is what lets the UI distinguish "the runtime does not
            // implement this" from "the runtime is down".
            const {body} = toHttpError(error, mapAwsSdkError)
            return {
                cloud, service, adapterRegistered: true, runtime: 'unavailable',
                endpoint, checkedAt, latencyMs: Math.round(performance.now() - startedAt),
                error: body.detail ?? body.message, errorCode: body.code,
            }
        }
    }

    private async probeRuntime(cloud: CloudProvider): Promise<RuntimeProbeOutcome> {
        const cached = this.runtimeCache.get(cloud)
        if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.value

        const checkedAt = new Date().toISOString()
        let value: RuntimeProbeOutcome
        try {
            const result = await this.probes[cloud]()
            value = {runtime: 'reachable', checkedAt, error: null, hint: result?.hint ?? null}
        } catch (error) {
            value = {
                runtime: 'unavailable',
                checkedAt,
                error: error instanceof Error ? error.message : 'Runtime check failed',
                hint: null,
            }
        }

        this.runtimeCache.set(cloud, {at: Date.now(), value})
        return value
    }

    async listResources(cloud: CloudProvider, service: CloudServiceType, query: ResourceQuery): Promise<CloudResource[]> {
        return this.requireAdapter(cloud, service).list(query)
    }

    async resourceCounts(cloud: CloudProvider, services?: CloudServiceType[]): Promise<CloudResourceCount[]> {
        const requested = services?.length ? new Set(services) : null
        const cached = this.resourceCountsCache.get(cloud)
        if (!requested && cached && Date.now() - cached.at < STATUS_TTL_MS) {
            console.debug(`[resource-counts] cache hit cloud=${cloud} services=${cached.value.length}`)
            return cached.value
        }

        const startedAt = Date.now()
        const descriptors = await this.services(cloud)
        const available = descriptors.filter((service) =>
            service.availability === 'available' && (!requested || requested.has(service.service)),
        )
        const results: CloudResourceCount[] = []
        const concurrency = 4

        for (let i = 0; i < available.length; i += concurrency) {
            const batch = available.slice(i, i + concurrency)
            const batchResults = await Promise.all(batch.map(async (descriptor) => {
                const serviceStartedAt = Date.now()
                const adapter = this.registry.get(cloud, descriptor.service)
                if (!adapter) {
                    return {cloud, service: descriptor.service, error: 'Service not registered'}
                }
                try {
                    const count = adapter.count
                        ? await adapter.count()
                        : (await adapter.list()).length
                    return {cloud, service: descriptor.service, count, latencyMs: Date.now() - serviceStartedAt}
                } catch (error) {
                    const {body} = toHttpError(error, mapAwsSdkError)
                    return {
                        cloud,
                        service: descriptor.service,
                        error: body.detail ?? body.message ?? 'Failed to count resources',
                        latencyMs: Date.now() - serviceStartedAt,
                    }
                }
            }))
            results.push(...batchResults.map(({latencyMs: _latencyMs, ...result}) => result))
            for (const result of batchResults) {
                if (result.error) {
                    console.debug(`[resource-counts] cloud=${cloud} service=${result.service} error=${result.error} latencyMs=${result.latencyMs}`)
                }
            }
        }

        const errorCount = results.filter((result) => result.error).length
        console.debug(`[resource-counts] cloud=${cloud} partial=${requested ? 'true' : 'false'} services=${results.length} errors=${errorCount} durationMs=${Date.now() - startedAt}`)

        if (!requested) {
            this.resourceCountsCache.set(cloud, {at: Date.now(), value: results})
            return results
        }

        if (cached) {
            const merged = cached.value.map((item) => results.find((result) => result.service === item.service) ?? item)
            for (const result of results) {
                if (!merged.some((item) => item.service === result.service)) merged.push(result)
            }
            this.resourceCountsCache.set(cloud, {at: Date.now(), value: merged})
        } else {
            this.resourceCountsCache.set(cloud, {at: Date.now(), value: results})
        }

        return results
    }

    invalidateResourceCounts(cloud: CloudProvider): void {
        this.resourceCountsCache.delete(cloud)
    }

    async getResource(cloud: CloudProvider, service: CloudServiceType, id: string): Promise<CloudResource | null> {
        return this.requireAdapter(cloud, service).get(id)
    }

    async createResource(cloud: CloudProvider, service: CloudServiceType, input: CreateResourceInput): Promise<CloudResource> {
        const created = await this.requireAdapter(cloud, service).create(input)
        this.invalidateResourceCounts(cloud)
        return created
    }

    async updateResource(cloud: CloudProvider, service: CloudServiceType, id: string, input: UpdateResourceInput): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.update) throw new NotSupportedError(`Resource updates are not supported for ${cloud}/${service}`)
        const updated = await adapter.update(id, input)
        this.invalidateResourceCounts(cloud)
        return updated
    }

    async deleteResource(cloud: CloudProvider, service: CloudServiceType, id: string): Promise<void> {
        await this.requireAdapter(cloud, service).delete(id)
        this.invalidateResourceCounts(cloud)
    }

    /**
     * The tags of a resource, changed.
     *
     * <p>A key with a null value is one whose tag is removed, which is the shape the
     * adapter's own `updateTags` takes.
     */
    async updateTags(cloud: CloudProvider, service: CloudServiceType, id: string, tags: Record<string, string | null>): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.updateTags) throw new NotSupportedError(`Tag editing is not supported for ${cloud}/${service}`)
        await adapter.updateTags(id, tags)
    }

    /**
     * Whether a key may be used.
     *
     * <p>Only the payment cryptography service has this, so the adapter's own
     * method answers it.
     */
    async setPaymentCryptographyKeyUsage(
        cloud: CloudProvider,
        service: CloudServiceType,
        id: string,
        input: Record<string, unknown>,
    ): Promise<void> {
        await this.setKeySetting(
            cloud,
            service,
            'setUsage',
            id,
            input,
            `Setting a key usage is not supported for ${cloud}/${service}`,
        )
    }

    /**
     * The policy that lets another account use a key.
     *
     * <p>Only the payment cryptography service has this, so the adapter's own
     * method answers it.
     */
    async setPaymentCryptographyKeyPolicy(
        cloud: CloudProvider,
        service: CloudServiceType,
        id: string,
        input: Record<string, unknown>,
    ): Promise<void> {
        await this.setKeySetting(
            cloud,
            service,
            'setPolicy',
            id,
            input,
            `Setting a key policy is not supported for ${cloud}/${service}`,
        )
    }

    /**
     * The Regions a key is replicated to.
     *
     * <p>Only the payment cryptography service has this, so the adapter's own
     * method answers it.
     */
    async setPaymentCryptographyKeyReplication(
        cloud: CloudProvider,
        service: CloudServiceType,
        id: string,
        input: Record<string, unknown>,
    ): Promise<void> {
        await this.setKeySetting(
            cloud,
            service,
            'setReplication',
            id,
            input,
            `Setting a key replication is not supported for ${cloud}/${service}`,
        )
    }

    /**
     * A setting of a key, handed to the adapter that owns it.
     *
     * <p>Only the payment cryptography service has these settings, so the
     * dispatch that reaches the adapter lives here once rather than in each of
     * the settings, and the refusal each of them answers with is its own.
     *
     * <p>The service is named here rather than taken from the request: the route
     * that reaches this is registered for every cloud and service, and an
     * adapter that grows a method of the same name for another purpose must not
     * be written to with a payment setting.
     *
     * <p>The verbs are declared on the adapter, so the call is checked against
     * what the adapter says it has.
     */
    private async setKeySetting(
        cloud: CloudProvider,
        service: CloudServiceType,
        method: 'setUsage' | 'setReplication' | 'setPolicy',
        id: string,
        input: Record<string, unknown>,
        refusal: string,
    ): Promise<void> {
        if (service !== 'paymentcryptography') {
            throw new NotSupportedError(refusal)
        }
        const adapter = this.requireAdapter(cloud, 'paymentcryptography')
        const set = adapter[method]
        if (typeof set !== 'function') {
            throw new NotSupportedError(refusal)
        }
        await set.call(adapter, id, input)
    }

    /**
     * The material a key leaves under.
     *
     * <p>Only the payment cryptography service exports a key, so the adapter's own
     * method answers it.
     */
    async exportPaymentCryptographyKey(
        cloud: CloudProvider,
        service: CloudServiceType,
        id: string,
        input: Partial<Record<keyof ExportKeyInput, unknown>>,
    ): Promise<ExportedKeyMaterial> {
        // The route that reaches the export is registered for every cloud and
        // service, so the service is named here rather than taken from the
        // request: an adapter that grows a method of the same name for another
        // purpose must not be written to with an export.
        if (service !== 'paymentcryptography') {
            throw new NotSupportedError(`Exporting a key is not supported for ${cloud}/${service}`)
        }
        const adapter = this.requireAdapter(cloud, 'paymentcryptography')
        const exporter = this.optionalVerb(adapter, 'exportKey', `${cloud}/${service} does not export keys`)
        // The body is what the caller sent, which is not checked before it
        // reaches here, so the value is checked here: the adapter is handed the
        // string the contract says it is handed.
        // A value that was sent and is not a string is a wrongly typed one, and
        // a value that is not there is a missing one: the two are told apart,
        // so the reader is sent to the right place.
        if (input.wrappingKeyArn !== undefined && typeof input.wrappingKeyArn !== 'string') {
            throw new RefusalError('wrappingKeyArn must be a string')
        }
        const wrappingKeyArn = typeof input.wrappingKeyArn === 'string' ? input.wrappingKeyArn.trim() : ''
        if (!wrappingKeyArn) throw new RefusalError('wrappingKeyArn is required')
        return exporter(id, {wrappingKeyArn})
    }

    async encryptKms(cloud: CloudProvider, keyId: string, input: KmsEncryptInput): Promise<KmsEncryptResult> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.encrypt) throw new NotSupportedError(`${cloud}/kms encrypt is not supported`)
        return adapter.encrypt(keyId, input)
    }

    async decryptKms(cloud: CloudProvider, keyId: string, input: KmsDecryptInput): Promise<KmsDecryptResult> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.decrypt) throw new NotSupportedError(`${cloud}/kms decrypt is not supported`)
        return adapter.decrypt(keyId, input)
    }

    /** Runs a power verb, then reads the instance back so the caller sees the state the runtime now reports. */
    async powerCompute(cloud: CloudProvider, id: string, action: ComputePowerAction): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'compute')
        const run = adapter[action]
        if (!run) throw new NotSupportedError(`${cloud}/compute ${action} is not supported`)
        await run.call(adapter, id)
        const resource = await adapter.get(id)
        if (!resource) throw new NotFoundError(`Instance ${id} not found`)
        return resource
    }

    async rotateKms(cloud: CloudProvider, keyId: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.rotate) throw new NotSupportedError(`${cloud}/kms rotate is not supported`)
        return adapter.rotate(keyId)
    }

    async signKms(cloud: CloudProvider, keyId: string, input: KmsSignInput): Promise<KmsSignResult> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.sign) throw new NotSupportedError(`${cloud}/kms sign is not supported`)
        return adapter.sign(keyId, input)
    }

    async verifyKms(cloud: CloudProvider, keyId: string, input: KmsVerifyInput): Promise<KmsVerifyResult> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.verify) throw new NotSupportedError(`${cloud}/kms verify is not supported`)
        return adapter.verify(keyId, input)
    }

    async cancelKmsDeletion(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.cancelDeletion) throw new NotSupportedError(`${cloud}/kms cancelDeletion is not supported`)
        const result = await adapter.cancelDeletion(id)
        this.invalidateResourceCounts(cloud)
        return result
    }

    async recoverKms(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.recover) throw new NotSupportedError(`${cloud}/kms recover is not supported`)
        const result = await adapter.recover(id)
        this.invalidateResourceCounts(cloud)
        return result
    }

    async purgeDeletedKms(cloud: CloudProvider, id: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'kms')
        if (!adapter.purgeDeleted) throw new NotSupportedError(`${cloud}/kms purgeDeleted is not supported`)
        await adapter.purgeDeleted(id)
        this.invalidateResourceCounts(cloud)
    }

    async recoverIdentity(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'identity')
        if (!adapter.recover) throw new NotSupportedError(`${cloud}/identity recover is not supported`)
        const result = await adapter.recover(id)
        this.invalidateResourceCounts(cloud)
        return result
    }

    async recoverOrganization(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'organizations')
        if (!adapter.recover) throw new NotSupportedError(`${cloud}/organizations recover is not supported`)
        return adapter.recover(id)
    }

    async recoverSecret(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'secrets')
        if (!adapter.recover) throw new NotSupportedError(`${cloud}/secrets recover is not supported`)
        const result = await adapter.recover(id)
        this.invalidateResourceCounts(cloud)
        return result
    }

    async revealSecretValue(cloud: CloudProvider, id: string): Promise<SecretValue> {
        const adapter = this.requireAdapter(cloud, 'secrets')
        if (!adapter.revealValue) throw new NotSupportedError(`${cloud}/secrets revealValue is not supported`)
        return adapter.revealValue(id)
    }

    async setSecretValue(cloud: CloudProvider, id: string, value: string): Promise<SecretValueVersion> {
        const adapter = this.requireAdapter(cloud, 'secrets')
        if (!adapter.setValue) throw new NotSupportedError(`${cloud}/secrets setValue is not supported`)
        return adapter.setValue(id, value)
    }

    async purgeDeletedSecret(cloud: CloudProvider, id: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'secrets')
        if (!adapter.purgeDeleted) throw new NotSupportedError(`${cloud}/secrets purgeDeleted is not supported`)
        await adapter.purgeDeleted(id)
        this.invalidateResourceCounts(cloud)
    }

    async recoverCertificate(cloud: CloudProvider, id: string): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'certificates')
        if (!adapter.recover) throw new NotSupportedError(`${cloud}/certificates recover is not supported`)
        const result = await adapter.recover(id)
        this.invalidateResourceCounts(cloud)
        return result
    }

    async purgeDeletedCertificate(cloud: CloudProvider, id: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'certificates')
        if (!adapter.purgeDeleted) throw new NotSupportedError(`${cloud}/certificates purgeDeleted is not supported`)
        await adapter.purgeDeleted(id)
        this.invalidateResourceCounts(cloud)
    }

    async invokeResource(
        cloud: CloudProvider,
        service: CloudServiceType,
        id: string,
        payload: string,
    ): Promise<ServerlessInvokeResult> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.invoke) throw new NotSupportedError(`${cloud}/${service} invoke is not supported`)
        return adapter.invoke(id, payload)
    }

    async sendQueueMessage(cloud: CloudProvider, service: CloudServiceType, id: string, body: string, attributes?: Record<string, string>): Promise<SendQueueMessageResult> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.sendMessage) throw new NotSupportedError(`${cloud}/${service} sendMessage is not supported`)
        return adapter.sendMessage(id, body, attributes)
    }

    async receiveQueueMessages(cloud: CloudProvider, service: CloudServiceType, id: string, maxMessages?: number): Promise<QueueMessage[]> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.receiveMessages) throw new NotSupportedError(`${cloud}/${service} receiveMessages is not supported`)
        return adapter.receiveMessages(id, maxMessages)
    }

    async putStreamMessages(cloud: CloudProvider, service: CloudServiceType, id: string, messages: PutStreamMessageInput[]): Promise<PutStreamMessagesResult> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.putMessages) throw new NotSupportedError(`${cloud}/${service} putMessages is not supported`)
        return adapter.putMessages(id, messages)
    }

    async readStreamMessages(cloud: CloudProvider, service: CloudServiceType, id: string, input: ReadStreamMessagesInput): Promise<ReadStreamMessagesResult> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.readMessages) throw new NotSupportedError(`${cloud}/${service} readMessages is not supported`)
        return adapter.readMessages(id, input)
    }

    async deleteQueueMessage(cloud: CloudProvider, service: CloudServiceType, id: string, receiptHandle: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.deleteMessage) throw new NotSupportedError(`${cloud}/${service} deleteMessage is not supported`)
        await adapter.deleteMessage(id, receiptHandle)
    }

    async purgeQueue(cloud: CloudProvider, service: CloudServiceType, id: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.purgeQueue) throw new NotSupportedError(`${cloud}/${service} purgeQueue is not supported`)
        await adapter.purgeQueue(id)
    }

    async emptyBucket(cloud: CloudProvider, id: string, options?: EmptyBucketOptions): Promise<EmptyBucketResult> {
        const adapter = this.requireAdapter(cloud, 'storage')
        if (!adapter.emptyBucket) throw new NotSupportedError(`${cloud}/storage emptyBucket is not supported`)
        const emptyBucket = adapter.emptyBucket.bind(adapter)
        const key = bucketKey(cloud, id)
        if (this.emptying.has(key)) throw new ConflictError(`Empty bucket is already running on "${id}".`)
        if (this.objectWrites.has(key)) {
            throw new ConflictError(`Object writes to "${id}" are still running, so nothing was deleted. Run Empty bucket again once they finish.`)
        }
        this.emptying.add(key)
        try {
            return await emptyBucket(id, options)
        } finally {
            this.emptying.delete(key)
        }
    }

    /** Runs an object write that lands in `bucket`, refused while that bucket is being emptied. */
    private async objectWrite<T>(cloud: CloudProvider, bucket: string, write: () => Promise<T>): Promise<T> {
        const key = bucketKey(cloud, bucket)
        if (this.emptying.has(key)) throw new ConflictError(`Empty bucket is running on "${bucket}". Try again once it finishes.`)
        this.objectWrites.set(key, (this.objectWrites.get(key) ?? 0) + 1)
        try {
            return await write()
        } finally {
            const left = (this.objectWrites.get(key) ?? 1) - 1
            if (left > 0) this.objectWrites.set(key, left)
            else this.objectWrites.delete(key)
        }
    }

    async listObjects(cloud: CloudProvider, service: CloudServiceType, resourceId: string, prefix?: string): Promise<StorageObjectList> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.listObjects) throw new NotSupportedError(`Object listing is not supported for ${cloud}/${service}`)
        return adapter.listObjects(resourceId, prefix)
    }

    async putObject(cloud: CloudProvider, service: CloudServiceType, resourceId: string, key: string, body: Uint8Array, contentType: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.putObject) throw new NotSupportedError(`Object upload is not supported for ${cloud}/${service}`)
        const putObject = adapter.putObject.bind(adapter)
        await this.objectWrite(cloud, resourceId, () => putObject(resourceId, key, body, contentType))
    }

    async getObject(cloud: CloudProvider, service: CloudServiceType, resourceId: string, key: string): Promise<StorageObjectDownload> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.getObject) throw new NotSupportedError(`Object download is not supported for ${cloud}/${service}`)
        return adapter.getObject(resourceId, key)
    }

    async deleteObject(cloud: CloudProvider, service: CloudServiceType, resourceId: string, key: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.deleteObject) throw new NotSupportedError(`Object delete is not supported for ${cloud}/${service}`)
        const deleteObject = adapter.deleteObject.bind(adapter)
        await this.objectWrite(cloud, resourceId, () => deleteObject(resourceId, key))
    }

    async copyObject(cloud: CloudProvider, service: CloudServiceType, srcResourceId: string, srcKey: string, destKey: string, destResourceId?: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.copyObject) throw new NotSupportedError(`Object copy is not supported for ${cloud}/${service}`)
        // A caller that moves by copying and then deleting the source would delete the only copy.
        if (srcKey === destKey && (destResourceId ?? srcResourceId) === srcResourceId) {
            throw new ValidationError('The destination is the object itself. Choose another key or container.')
        }
        const copyObject = adapter.copyObject.bind(adapter)
        // A copy writes only its destination; a move's source delete is its own deleteObject.
        await this.objectWrite(cloud, destResourceId ?? srcResourceId, () => copyObject(srcResourceId, srcKey, destKey, destResourceId))
    }

    // Child collections. `requireDocuments`/`requireItems` reject the wrong
    // shape rather than the missing method, so a flat store asked for
    // collections gets a 501 that names the actual problem.

    async listChildCollections(cloud: CloudProvider, service: CloudServiceType, resourceId: string, page: PageQuery): Promise<CollectionPage<ChildCollection>> {
        return this.requireDocuments(cloud, service).listCollections(resourceId, page)
    }

    async createChildCollection(cloud: CloudProvider, service: CloudServiceType, resourceId: string, input: CreateResourceInput): Promise<ChildCollection> {
        const documents = this.requireDocuments(cloud, service)
        if (!documents.createCollection) throw new NotSupportedError(`Creating collections is not supported for ${cloud}/${service}`)
        return documents.createCollection(resourceId, input)
    }

    async deleteChildCollection(cloud: CloudProvider, service: CloudServiceType, resourceId: string, collectionId: string): Promise<void> {
        const documents = this.requireDocuments(cloud, service)
        if (!documents.deleteCollection) throw new NotSupportedError(`Deleting collections is not supported for ${cloud}/${service}`)
        await documents.deleteCollection(resourceId, collectionId)
    }

    async listCollectionItems(cloud: CloudProvider, service: CloudServiceType, resourceId: string, collectionId: string, page: PageQuery): Promise<CollectionPage<ChildItem>> {
        return this.requireDocuments(cloud, service).listItems(resourceId, collectionId, page)
    }

    async putCollectionItem(cloud: CloudProvider, service: CloudServiceType, resourceId: string, collectionId: string, body: Record<string, unknown>): Promise<ChildItem> {
        const documents = this.requireDocuments(cloud, service)
        if (!documents.putItem) throw new NotSupportedError(`Writing items is not supported for ${cloud}/${service}`)
        return documents.putItem(resourceId, collectionId, body)
    }

    async deleteCollectionItem(cloud: CloudProvider, service: CloudServiceType, resourceId: string, collectionId: string, itemId: string, partitionKey?: string | null): Promise<void> {
        const documents = this.requireDocuments(cloud, service)
        if (!documents.deleteItem) throw new NotSupportedError(`Deleting items is not supported for ${cloud}/${service}`)
        await documents.deleteItem(resourceId, collectionId, itemId, partitionKey)
    }

    async queryCollectionItems(cloud: CloudProvider, service: CloudServiceType, resourceId: string, collectionId: string, query: string, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        const documents = this.requireDocuments(cloud, service)
        if (!documents.queryItems) throw new NotSupportedError(`Querying items is not supported for ${cloud}/${service}`)
        return documents.queryItems(resourceId, collectionId, query, page)
    }

    async listFlatItems(cloud: CloudProvider, service: CloudServiceType, resourceId: string, page: PageQuery): Promise<CollectionPage<ChildItem>> {
        return this.requireItems(cloud, service).listItems(resourceId, page)
    }

    async putFlatItem(cloud: CloudProvider, service: CloudServiceType, resourceId: string, body: Record<string, unknown>): Promise<ChildItem> {
        const items = this.requireItems(cloud, service)
        if (!items.putItem) throw new NotSupportedError(`Writing items is not supported for ${cloud}/${service}`)
        return items.putItem(resourceId, body)
    }

    async deleteFlatItem(cloud: CloudProvider, service: CloudServiceType, resourceId: string, itemId: string, partitionKey?: string | null): Promise<void> {
        const items = this.requireItems(cloud, service)
        if (!items.deleteItem) throw new NotSupportedError(`Deleting items is not supported for ${cloud}/${service}`)
        await items.deleteItem(resourceId, itemId, partitionKey)
    }

    async queryFlatItems(cloud: CloudProvider, service: CloudServiceType, resourceId: string, query: string, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        const items = this.requireItems(cloud, service)
        if (!items.queryItems) throw new NotSupportedError(`Querying items is not supported for ${cloud}/${service}`)
        return items.queryItems(resourceId, query, page)
    }

    async queryFlatItemsByKey(cloud: CloudProvider, service: CloudServiceType, resourceId: string, query: KeyQuery, page: PageQuery = {}): Promise<CollectionPage<ChildItem>> {
        const items = this.requireItems(cloud, service)
        if (!items.queryItemsByKey) throw new NotSupportedError(`Querying items by key is not supported for ${cloud}/${service}`)
        return items.queryItemsByKey(resourceId, query, page)
    }

    private requireDocuments(cloud: CloudProvider, service: CloudServiceType): DocumentStoreAdapter {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.documents) throw new NotSupportedError(`Nested collections are not supported for ${cloud}/${service}`)
        return adapter.documents
    }

    private requireItems(cloud: CloudProvider, service: CloudServiceType): ItemStoreAdapter {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.items) throw new NotSupportedError(`Flat items are not supported for ${cloud}/${service}`)
        return adapter.items
    }

    async listCosmosContainers(cloud: CloudProvider, databaseId: string): Promise<CosmosContainer[]> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.listCosmosContainers) throw new NotSupportedError(`Cosmos containers are not supported for ${cloud}/database`)
        return adapter.listCosmosContainers(databaseId)
    }

    async createCosmosContainer(cloud: CloudProvider, databaseId: string, input: CreateResourceInput): Promise<CosmosContainer> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.createCosmosContainer) throw new NotSupportedError(`Cosmos container creation is not supported for ${cloud}/database`)
        return adapter.createCosmosContainer(databaseId, input)
    }

    async deleteCosmosContainer(cloud: CloudProvider, databaseId: string, containerId: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.deleteCosmosContainer) throw new NotSupportedError(`Cosmos container deletion is not supported for ${cloud}/database`)
        await adapter.deleteCosmosContainer(databaseId, containerId)
    }

    async listCosmosItems(cloud: CloudProvider, databaseId: string, containerId: string): Promise<CosmosItem[]> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.listCosmosItems) throw new NotSupportedError(`Cosmos items are not supported for ${cloud}/database`)
        return adapter.listCosmosItems(databaseId, containerId)
    }

    async upsertCosmosItem(cloud: CloudProvider, databaseId: string, containerId: string, document: Record<string, unknown>): Promise<CosmosItem> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.upsertCosmosItem) throw new NotSupportedError(`Cosmos item upsert is not supported for ${cloud}/database`)
        return adapter.upsertCosmosItem(databaseId, containerId, document)
    }

    async deleteCosmosItem(cloud: CloudProvider, databaseId: string, containerId: string, itemId: string, partitionKey?: string | null): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.deleteCosmosItem) throw new NotSupportedError(`Cosmos item deletion is not supported for ${cloud}/database`)
        await adapter.deleteCosmosItem(databaseId, containerId, itemId, partitionKey)
    }

    async queryCosmosItems(cloud: CloudProvider, databaseId: string, containerId: string, query: string): Promise<CosmosQueryResult> {
        const adapter = this.requireAdapter(cloud, 'nosql')
        if (!adapter.queryCosmosItems) throw new NotSupportedError(`Cosmos query is not supported for ${cloud}/database`)
        return adapter.queryCosmosItems(databaseId, containerId, query)
    }

    async listDatabaseSnapshots(cloud: CloudProvider, instanceIdentifier?: string): Promise<DatabaseSnapshot[]> {
        const adapter = this.requireAdapter(cloud, 'database')
        if (!adapter.listDatabaseSnapshots) throw new NotSupportedError(`Snapshot listing is not supported for ${cloud}/database`)
        return adapter.listDatabaseSnapshots(instanceIdentifier)
    }

    async createDatabaseSnapshot(cloud: CloudProvider, input: CreateDatabaseSnapshotInput): Promise<DatabaseSnapshot> {
        const adapter = this.requireAdapter(cloud, 'database')
        if (!adapter.createDatabaseSnapshot) throw new NotSupportedError(`Snapshot creation is not supported for ${cloud}/database`)
        return adapter.createDatabaseSnapshot(input)
    }

    async deleteDatabaseSnapshot(cloud: CloudProvider, snapshotIdentifier: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'database')
        if (!adapter.deleteDatabaseSnapshot) throw new NotSupportedError(`Snapshot deletion is not supported for ${cloud}/database`)
        return adapter.deleteDatabaseSnapshot(snapshotIdentifier)
    }

    async restoreDatabaseSnapshot(cloud: CloudProvider, snapshotIdentifier: string, input: RestoreDatabaseSnapshotInput): Promise<CloudResource> {
        const adapter = this.requireAdapter(cloud, 'database')
        if (!adapter.restoreDatabaseSnapshot) throw new NotSupportedError(`Snapshot restore is not supported for ${cloud}/database`)
        return adapter.restoreDatabaseSnapshot(snapshotIdentifier, input)
    }

    async listDatabaseOrderableInstanceClasses(cloud: CloudProvider, engine?: string): Promise<string[]> {
        const adapter = this.requireAdapter(cloud, 'database')
        if (!adapter.listDatabaseOrderableInstanceClasses) throw new NotSupportedError(`Orderable instance class listing is not supported for ${cloud}/database`)
        return adapter.listDatabaseOrderableInstanceClasses(engine)
    }

    async listSqlDatabases(cloud: CloudProvider, service: CloudServiceType, serverId: string, connection: SqlConnectionInput): Promise<SqlDatabase[]> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.listSqlDatabases) throw new NotSupportedError(`SQL database browsing is not supported for ${cloud}/${service}`)
        return adapter.listSqlDatabases(serverId, connection)
    }

    async listSqlTables(cloud: CloudProvider, service: CloudServiceType, serverId: string, connection: SqlConnectionInput): Promise<SqlTable[]> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.listSqlTables) throw new NotSupportedError(`SQL table browsing is not supported for ${cloud}/${service}`)
        return adapter.listSqlTables(serverId, connection)
    }

    async querySql(cloud: CloudProvider, service: CloudServiceType, serverId: string, connection: SqlConnectionInput, query: string): Promise<SqlQueryResult> {
        const adapter = this.requireAdapter(cloud, service)
        if (!adapter.querySql) throw new NotSupportedError(`SQL query is not supported for ${cloud}/${service}`)
        return adapter.querySql(serverId, connection, query)
    }

    async queryLogs(cloud: CloudProvider, logGroupNames: string | string[], input: LogsInsightsQueryInput): Promise<LogsInsightsQueryResult> {
        const adapter = this.requireAdapter(cloud, 'logs')
        if (!adapter.queryLogs) throw new NotSupportedError(`Logs Insights query is not supported for ${cloud}/logs`)
        return adapter.queryLogs(logGroupNames, input)
    }

    async listKubernetesNodegroups(cloud: CloudProvider, clusterId: string): Promise<KubernetesNodegroup[]> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.listKubernetesNodegroups) throw new NotSupportedError(`Nodegroups are not supported for ${cloud}/k8s`)
        return adapter.listKubernetesNodegroups(clusterId)
    }

    async createKubernetesNodegroup(cloud: CloudProvider, clusterId: string, input: CreateKubernetesNodegroupInput): Promise<KubernetesNodegroup> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.createKubernetesNodegroup) throw new NotSupportedError(`Nodegroup creation is not supported for ${cloud}/k8s`)
        return adapter.createKubernetesNodegroup(clusterId, input)
    }

    async deleteKubernetesNodegroup(cloud: CloudProvider, clusterId: string, nodegroupId: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.deleteKubernetesNodegroup) throw new NotSupportedError(`Nodegroup deletion is not supported for ${cloud}/k8s`)
        await adapter.deleteKubernetesNodegroup(clusterId, nodegroupId)
    }

    async listKubernetesFargateProfiles(cloud: CloudProvider, clusterId: string): Promise<KubernetesFargateProfile[]> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.listKubernetesFargateProfiles) throw new NotSupportedError(`Fargate profiles are not supported for ${cloud}/k8s`)
        return adapter.listKubernetesFargateProfiles(clusterId)
    }

    async createKubernetesFargateProfile(cloud: CloudProvider, clusterId: string, input: CreateKubernetesFargateProfileInput): Promise<KubernetesFargateProfile> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.createKubernetesFargateProfile) throw new NotSupportedError(`Fargate profile creation is not supported for ${cloud}/k8s`)
        return adapter.createKubernetesFargateProfile(clusterId, input)
    }

    async deleteKubernetesFargateProfile(cloud: CloudProvider, clusterId: string, profileId: string): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'k8s')
        if (!adapter.deleteKubernetesFargateProfile) throw new NotSupportedError(`Fargate profile deletion is not supported for ${cloud}/k8s`)
        await adapter.deleteKubernetesFargateProfile(clusterId, profileId)
    }

    async clearEmailInbox(cloud: CloudProvider): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'email')
        if (!adapter.clearEmailInbox) throw new NotSupportedError(`Inbox clearing is not supported for ${cloud}/email`)
        await adapter.clearEmailInbox()
    }

    private appConfigAdapter(cloud: CloudProvider): CloudServiceAdapter {
        const adapter = this.requireAdapter(cloud, 'configuration')
        const method = adapter.listAppConfigEnvironments
        if (!method) throw new NotSupportedError(`AppConfig resources are not supported for ${cloud}/configuration`)
        return adapter
    }

    async listAppConfigEnvironments(cloud: CloudProvider, applicationId: string): Promise<AppConfigEnvironment[]> {
        return this.appConfigAdapter(cloud).listAppConfigEnvironments!(applicationId)
    }

    async createAppConfigEnvironment(cloud: CloudProvider, applicationId: string, input: CreateResourceInput): Promise<AppConfigEnvironment> {
        return this.appConfigAdapter(cloud).createAppConfigEnvironment!(applicationId, input)
    }

    async deleteAppConfigEnvironment(cloud: CloudProvider, applicationId: string, environmentId: string): Promise<void> {
        await this.appConfigAdapter(cloud).deleteAppConfigEnvironment!(applicationId, environmentId)
    }

    async listAppConfigConfigurationProfiles(cloud: CloudProvider, applicationId: string): Promise<AppConfigConfigurationProfile[]> {
        return this.appConfigAdapter(cloud).listAppConfigConfigurationProfiles!(applicationId)
    }

    async createAppConfigConfigurationProfile(cloud: CloudProvider, applicationId: string, input: CreateResourceInput): Promise<AppConfigConfigurationProfile> {
        return this.appConfigAdapter(cloud).createAppConfigConfigurationProfile!(applicationId, input)
    }

    async deleteAppConfigConfigurationProfile(cloud: CloudProvider, applicationId: string, profileId: string): Promise<void> {
        await this.appConfigAdapter(cloud).deleteAppConfigConfigurationProfile!(applicationId, profileId)
    }

    async listAppConfigHostedConfigurationVersions(cloud: CloudProvider, applicationId: string, profileId: string): Promise<AppConfigHostedConfigurationVersion[]> {
        return this.appConfigAdapter(cloud).listAppConfigHostedConfigurationVersions!(applicationId, profileId)
    }

    async getAppConfigHostedConfigurationVersion(cloud: CloudProvider, applicationId: string, profileId: string, versionNumber: number): Promise<AppConfigHostedConfigurationVersion | null> {
        return this.appConfigAdapter(cloud).getAppConfigHostedConfigurationVersion!(applicationId, profileId, versionNumber)
    }

    async createAppConfigHostedConfigurationVersion(cloud: CloudProvider, applicationId: string, profileId: string, input: CreateResourceInput): Promise<AppConfigHostedConfigurationVersion> {
        return this.appConfigAdapter(cloud).createAppConfigHostedConfigurationVersion!(applicationId, profileId, input)
    }

    async deleteAppConfigHostedConfigurationVersion(cloud: CloudProvider, applicationId: string, profileId: string, versionNumber: number): Promise<void> {
        await this.appConfigAdapter(cloud).deleteAppConfigHostedConfigurationVersion!(applicationId, profileId, versionNumber)
    }

    async listAppConfigDeploymentStrategies(cloud: CloudProvider): Promise<AppConfigDeploymentStrategy[]> {
        return this.appConfigAdapter(cloud).listAppConfigDeploymentStrategies!()
    }

    async createAppConfigDeploymentStrategy(cloud: CloudProvider, input: CreateResourceInput): Promise<AppConfigDeploymentStrategy> {
        return this.appConfigAdapter(cloud).createAppConfigDeploymentStrategy!(input)
    }

    async deleteAppConfigDeploymentStrategy(cloud: CloudProvider, strategyId: string): Promise<void> {
        await this.appConfigAdapter(cloud).deleteAppConfigDeploymentStrategy!(strategyId)
    }

    async startAppConfigDeployment(cloud: CloudProvider, applicationId: string, environmentId: string, input: CreateResourceInput): Promise<AppConfigDeployment> {
        return this.appConfigAdapter(cloud).startAppConfigDeployment!(applicationId, environmentId, input)
    }

    async getAppConfigDeployment(cloud: CloudProvider, applicationId: string, environmentId: string, deploymentNumber: number): Promise<AppConfigDeployment | null> {
        return this.appConfigAdapter(cloud).getAppConfigDeployment!(applicationId, environmentId, deploymentNumber)
    }

    async listLambdaTriggers(cloud: CloudProvider, functionName: string): Promise<LambdaTrigger[]> {
        const adapter = this.requireAdapter(cloud, 'serverless')
        if (!adapter.listLambdaTriggers) throw new NotSupportedError(`Lambda triggers are not supported for ${cloud}/serverless`)
        return adapter.listLambdaTriggers(functionName)
    }

    async createLambdaTrigger(cloud: CloudProvider, functionName: string, input: CreateLambdaTriggerInput): Promise<LambdaTrigger> {
        const adapter = this.requireAdapter(cloud, 'serverless')
        if (!adapter.createLambdaTrigger) throw new NotSupportedError(`Lambda triggers are not supported for ${cloud}/serverless`)
        return adapter.createLambdaTrigger(functionName, input)
    }

    async deleteLambdaTrigger(cloud: CloudProvider, functionName: string, triggerId: string, options?: DeleteLambdaTriggerOptions): Promise<void> {
        const adapter = this.requireAdapter(cloud, 'serverless')
        if (!adapter.deleteLambdaTrigger) throw new NotSupportedError(`Lambda triggers are not supported for ${cloud}/serverless`)
        await adapter.deleteLambdaTrigger(functionName, triggerId, options)
    }

    /** Whether the service's adapter has this optional verb, for callers that offer it only then. */
    supports(cloud: CloudProvider, service: CloudServiceType, method: keyof CloudServiceAdapter): boolean {
        return typeof this.registry.get(cloud, service)?.[method] === 'function'
    }

    private requireAdapter(cloud: CloudProvider, service: CloudServiceType) {
        const adapter = this.registry.get(cloud, service)
        if (!adapter) throw new NotSupportedError(`No adapter registered for ${cloud}/${service}`)
        return adapter
    }

    /**
     * An optional verb of the adapter, looked up in one place.
     *
     * <p>The lookup and the refusal are here, so the verbs an adapter does not
     * have say the same thing and are looked up the same way.
     */
    private optionalVerb<K extends 'exportKey'>(
        adapter: CloudServiceAdapter,
        name: K,
        reason: string,
    ): NonNullable<CloudServiceAdapter[K]> {
        const verb = adapter[name] as ((...args: unknown[]) => unknown) | undefined
        if (typeof verb !== 'function') throw new NotSupportedError(reason)
        return verb.bind(adapter) as NonNullable<CloudServiceAdapter[K]>
    }
}

/** Keeps the promise that every coming_soon descriptor explains itself. */
function unavailableReason(
    availability: CloudAvailability,
    cloud: CloudProvider,
    displayName: string,
): string | undefined {
    if (availability === 'available') return undefined
    return `No ${cloud.toUpperCase()} adapter is registered for ${displayName} yet.`
}

function bucketKey(cloud: CloudProvider, bucket: string): string {
    return JSON.stringify([cloud, bucket])
}
