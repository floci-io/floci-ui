import type {DatabaseInsightsRequest} from './databaseInsights'
// Derived from SERVICE_CATALOG so a new catalog row is a new service type.
// This type-only cycle with serviceCatalog.ts is erased at compile time.
import type {CloudServiceType, ServiceGroup} from './serviceCatalog'
import type {
    CollectionActionName,
    DocumentStoreAdapter,
    ItemActionName,
    ItemStoreAdapter,
} from './childCollections'

export type {CloudServiceType, ServiceGroup}

export type CloudProvider = 'aws' | 'azure' | 'gcp' | 'oci'

export type CloudAvailability = 'available' | 'coming_soon'

export interface CloudDescriptor {
    id: CloudProvider
    displayName: string
    availability: CloudAvailability
    /** The cloud the console opens on: the one FLOCI_CLOUD names, else AWS. */
    default: boolean
}

/**
 * What the frontend needs to render a nav entry. Everything except
 * `availability` and `reason` comes from the service catalog; those two are
 * resolved per cloud at request time.
 */
export interface CloudServiceDescriptor {
    cloud: CloudProvider
    service: CloudServiceType
    displayName: string
    description: string
    docsUrl?: string
    availability: CloudAvailability
    /** Why the service is unavailable. Always set when availability is coming_soon. */
    reason?: string
    /** Route slug, or an absolute path for a page outside Cloud Explorer. */
    route: string
    /** Icon hint; the frontend maps it to a component and falls back if unknown. */
    iconKey: string
    group: ServiceGroup
    order: number
    /** Its resources belong to no region on this cloud, so the region picked does not narrow its list. */
    global?: boolean
}

export type RuntimeReachability = 'reachable' | 'unavailable' | 'coming_soon'

export interface CloudStatus {
    cloud: CloudProvider
    adapterRegistered: boolean
    runtime: RuntimeReachability
    endpoint: string | null
    checkedAt: string
    error: string | null
    /** Set while the runtime is reachable but should be upgraded, e.g. it predates `/_floci/health`. */
    hint?: string
    /** AWS only: the region this request was served in. */
    region?: string
    /** Present only when the caller asks for per-service detail. */
    services?: CloudServiceStatus[]
}

/**
 * Health of one service rather than the whole cloud. Needed because a cloud can
 * be up while an individual service is not — the Azure runtime serves blob
 * storage but answers 501 for functions.
 */
export interface CloudServiceStatus {
    cloud: CloudProvider
    service: CloudServiceType
    adapterRegistered: boolean
    runtime: RuntimeReachability
    endpoint: string | null
    checkedAt: string
    latencyMs: number | null
    error: string | null
    /** The mapped error code, so the UI can tell "not implemented" from "down". */
    errorCode: string | null
}

export type FieldType = 'text' | 'textarea' | 'password' | 'select'

/** Holds when the named field equals `equals`, or when it differs from `notEquals`. Set one of them. */
export interface FieldCondition {
    field: string
    equals?: string
    notEquals?: string
}

export interface FieldSchema {
    name: string
    label: string
    type: FieldType
    required: boolean
    requiredWhen?: FieldCondition
    description?: string
    group?: string
    span?: boolean
    valuePath?: string
    defaultValue?: string
    visibleWhen?: FieldCondition
    validation?: {
        pattern?: string
        minLength?: number
        maxLength?: number
        message?: string
    }
    options?: Array<{
        label: string
        value: string
        /**
         * What the form makes when this option is the one picked, for a form that
         * makes more than one kind of thing: the button says so.
         */
        submitLabel?: string
    }>
    /**
     * The kind of resource whose rows become the options, for a field that names
     * another resource of the same service: the key an alias points at, say.
     *
     * <p>The rows come from the list the form belongs to, so the options are the
     * resources the account holds now rather than a list baked into the schema.
     */
    optionsFrom?: string
    /**
     * The published state of a row that makes it an option of this field.
     *
     * <p>A field that names another resource of the same service offers every row
     * of that kind by default. A field that may name only some of them says
     * which state the service published, so the choices are the ones the service
     * allows rather than the ones the console worked out for itself.
     *
     * <p>The value names a member of the row's metadata, and a row is an option
     * only when that member is the boolean `true`: a state published as a word
     * would leave the field with no options and no error.
     */
    optionsState?: string
}

/** The power verbs a compute adapter may implement, reached through `/compute/resources/:id/<verb>`. */
export const COMPUTE_POWER_ACTIONS = ['start', 'stop', 'reboot'] as const
export type ComputePowerAction = (typeof COMPUTE_POWER_ACTIONS)[number]
/** The services whose resources take the power verbs: compute instances, OCI container instances and EventBridge pipes. */
export const POWER_SERVICES = ['compute', 'containers', 'pipes'] as const
export type PowerService = (typeof POWER_SERVICES)[number]

/**
 * Verbs a service can advertise. `ActionSchema` drives which controls the
 * generic view renders; `ResourceActionName` additionally covers lifecycle verbs
 * that a capability block can describe but that are not table-level controls.
 */
export type ActionSchema = 'list' | 'create' | 'update' | 'delete' | 'inspect'
export type ResourceActionName =
    | 'list'
    | 'create'
    | 'update'
    | 'delete'
    | 'inspect'
    | 'encrypt'
    | 'decrypt'
    | 'rotate'
    | 'sign'
    | 'verify'
    | 'cancelDeletion'
    | 'recover'
    | 'purgeDeleted'
    | 'revealValue'
    | 'setValue'
    | 'invoke'
    | 'start'
    | 'stop'
    | 'reboot'
    | 'updateTags'
    | 'setKeyUsage'
    | 'setKeyPolicy'
    | 'setKeyReplication'
    | 'sendMessage'
    | 'receiveMessages'
    | 'deleteMessage'
    | 'purgeQueue'
    | 'putMessages'
    | 'readMessages'
    | 'emptyBucket'
export type ObjectActionName = 'list' | 'upload' | 'download' | 'delete' | 'createFolder' | 'copy'
export type DatabaseActionName = 'listSnapshots' | 'createSnapshot' | 'deleteSnapshot' | 'restoreSnapshot'
export type KubernetesActionName =
    | 'listNodegroups'
    | 'createNodegroup'
    | 'deleteNodegroup'
    | 'listFargateProfiles'
    | 'createFargateProfile'
    | 'deleteFargateProfile'
export type CapabilityStatus = 'available' | 'blocked' | 'partial' | 'coming_soon'

export interface CapabilitySchema<TAction extends string> {
    name: TAction
    label: string
    enabled: boolean
    status: CapabilityStatus
    reason?: string
    runtimeRequired?: boolean
    /**
     * The kinds of resource the capability does not apply to, named by the type
     * their rows carry.
     *
     * <p>A service can hold kinds of resource that do not take the same actions:
     * an alias carries no tags of its own, so the service that holds a key and
     * an alias edits the tags of a key only. The rule lives here, beside the
     * capability it qualifies, and the frontend reads it.
     */
    excludedTypes?: string[]
}

/**
 * How a column is rendered. Everything past `label` is optional and every
 * default reproduces the previous behaviour, so existing schemas are unaffected.
 */
export type ColumnFormat = 'text' | 'datetime' | 'relative' | 'bytes' | 'boolean' | 'badge' | 'code' | 'list'

export interface TableColumnSchema {
    /** Column identity and sort key. */
    name: string
    label: string
    /**
     * Dotted accessor into the resource, defaulting to `name`. Needed because
     * most provider detail lives under `metadata`, which a top-level lookup
     * cannot reach — those columns previously rendered blank for every row.
     */
    path?: string
    format?: ColumnFormat
    emptyText?: string
    /**
     * A member of the row's metadata that says the value of this column could
     * not be read.
     *
     * <p>A column whose value is empty because the read failed reads the same
     * as one whose value is empty because there is none, so the column names
     * the member that says which of the two it is.
     */
    unknownWhen?: string
    width?: string
}

/**
 * The discriminators a service publishes a pairing rule under.
 *
 * <p>The discriminator is part of the wire contract: a consumer picks its rule
 * by comparing this value against a literal, so a rename on the service side
 * has to be a mistake the compiler catches where the rule is published.
 */
export type PairingDiscriminator = 'keyAlgorithm'

/**
 * A rule a service publishes about what may carry what, for a panel that has to
 * offer only the pairings the service allows.
 */
export interface PairingRule {
    /** The metadata member that says what the resource is, such as its algorithm. */
    discriminator: PairingDiscriminator
    /**
     * The pairings, keyed by the discriminator value of the resource that is
     * carried: `allowed[X]` holds the discriminator values of the resources that
     * may carry a resource whose discriminator value is `X`. A value the map
     * does not name may not be carried at all, which is not the same as a
     * service that publishes no table at all.
     *
     * <p>The map is partial on purpose: a value the map does not name is
     * `undefined` by type as well as by runtime, so a consumer that reads one
     * is told by the compiler that it may be absent.
     */
    allowed: Readonly<Partial<Record<string, readonly string[]>>>
}

export interface ServiceSchema {
    cloud: CloudProvider
    service: CloudServiceType
    displayName: string
    /** What one list holds, plural and lower case ("buckets"), for counts and empty states. Left out when the list mixes kinds. */
    resourceName?: string
    fields: FieldSchema[]
    actions: ActionSchema[]
    capabilities?: {
        resourceActions?: CapabilitySchema<ResourceActionName>[]
        objectActions?: CapabilitySchema<ObjectActionName>[]
        databaseActions?: CapabilitySchema<DatabaseActionName>[]
        kubernetesActions?: CapabilitySchema<KubernetesActionName>[]
        // Child levels advertise separately from the resource level because a
        // store can be readable at the leaf and writable at the collection —
        // CloudWatch Logs creates streams but cannot delete an event.
        collectionActions?: CapabilitySchema<CollectionActionName>[]
        itemActions?: CapabilitySchema<ItemActionName>[]
    }
    filters: FieldSchema[]
    columns: TableColumnSchema[]
    updateFields?: FieldSchema[]
    /**
     * The pairings the service allows, for a panel that chooses one resource to
     * carry another.
     *
     * <p>The absence of a rule is a rule of its own and both sides must read it
     * the same way: a service that publishes no `pairings`, a rule for another
     * discriminator, or a discriminator value the table does not name all mean
     * that nothing may carry the resource. A panel that reads the absence as
     * "anything goes" offers pairings the adapter refuses.
     *
     * <p>At most one rule per discriminator: a consumer that asks for a
     * discriminator takes the first rule that names it, so two rules for one
     * discriminator would leave the second of them unread.
     */
    pairings?: PairingRule[]
    /** A standing caveat shown above the list, for what the local runtime emulates but does not do. */
    notice?: string
}

export type KnownResourceType =
    | 'bucket' | 'container' | 'cluster' | 'db-instance' | 'cosmos-database' | 'dynamodb-table'
    | 'instance' | 'image' | 'vpc' | 'lambda' | 'azure-function' | 'gcp-function' | 'oci-function'
    | 'secret' | 'iam-user' | 'user-pool' | 'servicebus-namespace' | 'queue' | 'fifo-queue'
    | 'topic' | 'kinesis-stream' | 'event-bus' | 'rest-api' | 'stack' | 'email' | 'sql-server'
    | 'postgres-flexible-server' | 'load-balancer' | 'state-machine' | 'scheduler-job' | 'key' | 'parameter' | 'cloud-run-service' | 'log-group'

export interface CloudResource {
    id: string
    name: string
    cloud: CloudProvider
    service: CloudServiceType
    /** Provider resource kind. Open so adapters can evolve independently. */
    type: KnownResourceType | (string & {})
    region: string | null
    createdAt: string | null
    status?: string | null
    version?: string | null
    engine?: string | null
    instanceClass?: string | null
    /**
     * Actions this resource refuses although its service offers them, each with
     * the reason: an AWS managed KMS key cannot be deleted, a build has no delete.
     * The adapter sets it, so the console can disable the control and say why.
     */
    unavailableActions?: Record<string, string>
    /**
     * Why rows that belong under this resource are missing from the list: the
     * adapter listed it but could not read all of its children. A count of the
     * list is then a lower bound, and the console says so.
     */
    incompleteListing?: string
    metadata: Record<string, unknown>
}

export interface DatabaseSnapshot {
    id: string
    name: string
    instanceIdentifier: string | null
    status: string | null
    engine: string | null
    version: string | null
    createdAt: string | null
    metadata: Record<string, unknown>
}

export interface CreateDatabaseSnapshotInput {
    instanceIdentifier: string
    snapshotIdentifier: string
}

export interface RestoreDatabaseSnapshotInput {
    instanceIdentifier: string
    instanceClass?: string
}

export interface StorageObject {
    key: string
    name: string
    type: 'folder' | 'object'
    size: number | null
    lastModified: string | null
    metadata: Record<string, unknown>
}

export interface StorageObjectList {
    prefix: string
    objects: StorageObject[]
}

export interface StorageObjectDownload {
    body: BodyInit
    contentType: string
    contentLength: number | null
}

export interface EmptyBucketOptions {
    signal?: AbortSignal
}

export interface EmptyBucketResult {
    /** Object versions and delete markers permanently deleted by this call. */
    deleted: number
}

export interface CosmosContainer {
    id: string
    name: string
    databaseId: string
    partitionKeyPath: string
    createdAt: string | null
    metadata: Record<string, unknown>
}

export interface CosmosItem {
    id: string
    databaseId: string
    containerId: string
    partitionKey: string | null
    etag: string | null
    timestamp: string | null
    document: Record<string, unknown>
}

export interface CosmosQueryResult {
    items: Array<Record<string, unknown> | string | number | boolean | null>
    count: number
}

export interface SqlConnectionInput {
    /** Absent for an engine that signs in with an IAM token, as Aurora DSQL does. */
    username?: string
    password?: string
    database?: string
    engine?: 'azure-sql' | 'postgresql'
}

export interface SqlDatabase {
    name: string
    state: string
    createdAt: string | null
    isSystem: boolean
}

export interface SqlTable {
    schema: string
    name: string
    type: 'table' | 'view'
    rowCount: number | null
}

export interface SqlColumn {
    name: string
    type: string
}

export interface SqlResultSet {
    columns: SqlColumn[]
    rows: Array<Record<string, unknown>>
    truncated: boolean
}

export interface SqlQueryResult {
    // `resultSets` holds only the statements that returned columns, while `rowsAffected`
    // has one entry per executed statement. On a multi-statement script the two arrays
    // therefore have different lengths — treat `rowsAffected` as a total, never as an
    // index-for-index companion to `resultSets`.
    resultSets: SqlResultSet[]
    rowsAffected: number[]
    durationMs: number
}

/** Mirrors the real StartQuery contract: epoch seconds, inclusive range. */
/** The most log groups one Logs Insights query may span. */
export const MAX_QUERY_LOG_GROUPS = 50

export interface LogsInsightsQueryInput {
    queryString: string
    startTime: number
    endTime: number
    limit?: number
}

export interface LogsInsightsQueryResult {
    /**
     * Always present, including when `status` is still Running/Scheduled after
     * the poll deadline — dropping it in that case would leave no way to ever
     * check back on that query again, even though it is still running server-side.
     */
    queryId: string
    /** CloudWatch Logs' own QueryStatus: Complete, Running, Failed, Timeout, ... */
    status: string
    rows: Array<Record<string, string>>
}

/** Provider-neutral representation of a managed Kubernetes node pool. */
export interface KubernetesNodegroup {
    id: string
    name: string
    clusterId: string
    arn: string | null
    status: string | null
    version: string | null
    releaseVersion: string | null
    createdAt: string | null
    modifiedAt: string | null
    capacityType: string | null
    instanceTypes: string[]
    subnets: string[]
    nodeRole: string | null
    scalingConfig: {minSize?: number; maxSize?: number; desiredSize?: number} | null
    labels: Record<string, string>
    tags: Record<string, string>
}

export interface CreateKubernetesNodegroupInput {
    name: string
    nodeRole: string
    subnets: string[]
    instanceTypes?: string[]
    scalingConfig?: {minSize?: number; maxSize?: number; desiredSize?: number}
    labels?: Record<string, string>
    tags?: Record<string, string>
}

export interface KubernetesFargateProfile {
    id: string
    name: string
    clusterId: string
    arn: string | null
    status: string | null
    createdAt: string | null
    podExecutionRoleArn: string | null
    subnets: string[]
    selectors: Array<{namespace: string | null; labels: Record<string, string>}>
    tags: Record<string, string>
}

export interface CreateKubernetesFargateProfileInput {
    name: string
    podExecutionRoleArn: string
    subnets?: string[]
    selectors: Array<{namespace: string; labels?: Record<string, string>}>
    tags?: Record<string, string>
}

export interface AppConfigEnvironment {
    id: string
    applicationId: string
    name: string
    description: string | null
    state: string | null
}

export interface AppConfigConfigurationProfile {
    id: string
    applicationId: string
    name: string
    description: string | null
    locationUri: string | null
    type: string | null
}

export interface AppConfigHostedConfigurationVersion {
    id: string
    applicationId: string
    configurationProfileId: string
    versionNumber: number
    description: string | null
    contentType: string | null
    /** Decoded configuration payload; only GetHostedConfigurationVersion returns it. */
    content: string | null
}

export interface AppConfigDeploymentStrategy {
    id: string
    name: string
    description: string | null
    deploymentDurationInMinutes: number | null
    growthType: string | null
    growthFactor: number | null
    finalBakeTimeInMinutes: number | null
    replicateTo: string | null
}

export interface AppConfigDeployment {
    applicationId: string
    environmentId: string
    deploymentNumber: number
    configurationProfileId: string | null
    configurationVersion: string | null
    deploymentStrategyId: string | null
    state: string | null
    percentageComplete: number | null
    startedAt: string | null
    completedAt: string | null
    description: string | null
}

export interface ResourceQuery {
    search?: string
    /**
     * Values for the non-search facets a schema declares in `filters`.
     *
     * Needed because some services hold several kinds of resource in one category,
     * IAM lists users, roles and policies, and a free-text search cannot express
     * "only roles". The route populates this from query params, but only for
     * names the service's own schema declares, so an unknown param is ignored
     * rather than reaching an adapter that never asked for it.
     */
    filters?: Record<string, string>
}

export interface CreateResourceInput {
    values: Record<string, unknown>
}

export interface UpdateResourceInput {
    values: Record<string, unknown>
}
export interface LambdaTriggerDetails {
    events?: string[]
    prefix?: string
    suffix?: string
    batchSize?: number
    startingPosition?: string
    filterCriteria?: Record<string, unknown>
}

export interface LambdaTrigger {
    id: string
    type: 's3' | 'dynamodb' | 'sqs' | 'kinesis'
    sourceArn: string
    sourceName: string
    status: string
    createdAt?: string | null
    details: LambdaTriggerDetails
}

export interface CreateLambdaTriggerInput {
    type: 's3' | 'dynamodb' | 'sqs' | 'kinesis'
    bucketName?: string
    events?: string[]
    prefix?: string
    suffix?: string
    tableName?: string
    queueNameOrUrl?: string
    streamName?: string
    batchSize?: number
    startingPosition?: 'LATEST' | 'TRIM_HORIZON' | 'AT_TIMESTAMP'
    enabled?: boolean
    filterCriteria?: Record<string, unknown>
}

export interface DeleteLambdaTriggerOptions {
    type?: string
    bucket?: string
}

export interface ServerlessInvokeResult {
    statusCode: number
    payload: string
    functionError?: string
    logResult?: string
    executionDuration?: number
}

export type KmsEncryptionAlgorithm =
    | 'SYMMETRIC_DEFAULT'
    | 'RSAES_OAEP_SHA_1'
    | 'RSAES_OAEP_SHA_256'

export interface KmsEncryptInput {
    plaintext: Uint8Array
    encryptionAlgorithm: KmsEncryptionAlgorithm
    encryptionContext?: Record<string, string>
}

export interface KmsEncryptResult {
    ciphertextBlob: Uint8Array
    keyId: string
    encryptionAlgorithm: KmsEncryptionAlgorithm
}

/**
 * The key the material a key leaves under is wrapped under.
 *
 * <p>Declared here rather than written out at every use, so the route that
 * serves the export and the adapter that answers it are checked against the
 * same shape.
 */
export interface ExportKeyInput {
    /**
     * The key the material is wrapped under, named by its ARN.
     *
     * <p>The console knows a key by the id it holds it under, so it resolves
     * that id to the ARN the service wants before it asks.
     */
    wrappingKeyArn: string
}

/**
 * The forms the material a key leaves under is in, as the reference names them.
 */
export type ExportedKeyMaterialFormat = 'TR31_KEY_BLOCK' | 'TR34_KEY_BLOCK'

/**
 * The material a key leaves under, and what the service says about it.
 */
export interface ExportedKeyMaterial {
    /** The protected material, in the form the reference writes it in. */
    keyMaterial: string
    /** The form the material is in, as the reference names it. */
    format: ExportedKeyMaterialFormat | null
    /** The key it is wrapped under, as the reference names it. */
    wrappingKeyArn: string | null
    /** The check value of the key that left. */
    keyCheckValue: string | null
}

export interface KmsDecryptInput {
    ciphertextBlob: Uint8Array
    encryptionAlgorithm: KmsEncryptionAlgorithm
    encryptionContext?: Record<string, string>
}

/** A secret's current value: text, or binary as base64 when the secret holds no text. */
export interface SecretValue {
    versionId: string | null
    secretString?: string
    secretBinaryBase64?: string
    createdAt: string | null
}

export interface SecretValueVersion {
    versionId: string | null
}

export interface KmsDecryptResult {
    plaintext: Uint8Array
    keyId: string
    encryptionAlgorithm: KmsEncryptionAlgorithm
}

export type KmsSigningAlgorithm =
    | 'SHA_256_RSA_PKCS1_V1_5'
    | 'SHA_384_RSA_PKCS1_V1_5'
    | 'SHA_512_RSA_PKCS1_V1_5'
    | 'ECDSA_SHA_256'
    | 'ECDSA_SHA_384'
    | 'ECDSA_SHA_512'

export interface KmsSignInput {
    message: Uint8Array
    signingAlgorithm: KmsSigningAlgorithm
}

export interface KmsSignResult {
    signature: Uint8Array
    keyId: string
    keyVersionId: string
    signingAlgorithm: KmsSigningAlgorithm
}

export interface KmsVerifyInput extends KmsSignInput {
    signature: Uint8Array
    keyVersionId: string
}

export interface KmsVerifyResult {
    isSignatureValid: boolean
}

export interface QueueMessageAttribute {
    dataType: string
    value: string
}

export interface QueueMessage {
    messageId: string
    body: string
    receiptHandle: string
    attributes?: Record<string, string>
    messageAttributes?: Record<string, QueueMessageAttribute>
    md5OfBody?: string
}

export interface SendQueueMessageResult {
    messageId: string
    md5OfMessageBody?: string
}

/** Cursor positions a partitioned log can start a read from. */
export type StreamCursorType = 'TRIM_HORIZON' | 'LATEST' | 'AT_OFFSET' | 'AFTER_OFFSET' | 'AT_TIME'

export interface PutStreamMessageInput {
    /** Optional partition key: messages with the same key land on the same partition. */
    key?: string
    value: string
}

export interface PutStreamMessageEntry {
    partition?: string
    offset?: number
    timestamp?: string
    error?: string
    errorMessage?: string
}

export interface PutStreamMessagesResult {
    failures: number
    entries: PutStreamMessageEntry[]
}

export interface ReadStreamMessagesInput {
    partition: string
    cursorType: StreamCursorType
    /** Required for AT_OFFSET and AFTER_OFFSET. */
    offset?: number
    /** Required for AT_TIME, an RFC 3339 timestamp. */
    time?: string
    limit?: number
    /** An `opc-next-cursor` from a previous read; takes the place of the cursor type. */
    cursor?: string
}

export interface StreamMessage {
    partition: string
    offset: number
    timestamp: string
    key: string | null
    /** Text when the payload is UTF-8, otherwise the base64 payload (see `valueEncoding`). */
    value: string
    valueEncoding: 'utf8' | 'base64'
}

export interface ReadStreamMessagesResult {
    messages: StreamMessage[]
    nextCursor?: string
}
/**
 * Lets a registered adapter correct its own advertised availability.
 *
 * Needed because "an adapter exists" and "the local runtime implements it" are
 * different facts: floci-az ships no /functions endpoint, so the Azure
 * serverless adapter is registered but cannot serve a request. Declaring that
 * here keeps the sidebar, the console card and the explorer surface consistent
 * from one string.
 */
export interface CloudServiceDescriptorOverride {
    availability?: CloudAvailability
    reason?: string
    displayName?: string
}

export interface CloudServiceAdapter {
    readonly cloud: CloudProvider
    readonly service: CloudServiceType
    schema(): ServiceSchema
    descriptorOverride?(): CloudServiceDescriptorOverride
    /**
     * Runtime-derived override for a service whose availability depends on what
     * the running emulator build serves. Takes precedence over `descriptorOverride`
     * when `services()` is built; implementations must not throw.
     */
    resolveDescriptorOverride?(): Promise<CloudServiceDescriptorOverride>
    list(query?: ResourceQuery): Promise<CloudResource[]>
    get(id: string): Promise<CloudResource | null>
    create(input: CreateResourceInput): Promise<CloudResource>
    update?(id: string, input: UpdateResourceInput): Promise<CloudResource>
    delete(id: string): Promise<void>
    listObjects?(resourceId: string, prefix?: string): Promise<StorageObjectList>
    putObject?(resourceId: string, key: string, body: Uint8Array, contentType: string): Promise<void>
    getObject?(resourceId: string, key: string): Promise<StorageObjectDownload>
    deleteObject?(resourceId: string, key: string): Promise<void>
    databaseInsights?(id: string, input: DatabaseInsightsRequest, signal?: AbortSignal): Promise<unknown>
    listDatabaseSnapshots?(instanceIdentifier?: string): Promise<DatabaseSnapshot[]>
    createDatabaseSnapshot?(input: CreateDatabaseSnapshotInput): Promise<DatabaseSnapshot>
    deleteDatabaseSnapshot?(snapshotIdentifier: string): Promise<void>
    restoreDatabaseSnapshot?(snapshotIdentifier: string, input: RestoreDatabaseSnapshotInput): Promise<CloudResource>
    listDatabaseOrderableInstanceClasses?(engine?: string): Promise<string[]>
    invoke?(id: string, payload: string): Promise<ServerlessInvokeResult>
    encrypt?(id: string, input: KmsEncryptInput): Promise<KmsEncryptResult>
    decrypt?(id: string, input: KmsDecryptInput): Promise<KmsDecryptResult>
    rotate?(id: string): Promise<CloudResource>
    sign?(id: string, input: KmsSignInput): Promise<KmsSignResult>
    verify?(id: string, input: KmsVerifyInput): Promise<KmsVerifyResult>
    cancelDeletion?(id: string): Promise<CloudResource>
    /** Brings a soft-deleted resource back; the secrets counterpart of cancelDeletion. */
    recover?(id: string): Promise<CloudResource>
    /** Permanently removes a soft-deleted resource. */
    purgeDeleted?(id: string): Promise<void>
    /** The current value of a secret, read only when the user asks to see it. */
    revealValue?(id: string): Promise<SecretValue>
    /** Stores a new current value for a secret. */
    setValue?(id: string, value: string): Promise<SecretValueVersion>
    sendMessage?(id: string, body: string, attributes?: Record<string, string>): Promise<SendQueueMessageResult>
    receiveMessages?(id: string, maxMessages?: number): Promise<QueueMessage[]>
    deleteMessage?(id: string, receiptHandle: string): Promise<void>
    purgeQueue?(id: string): Promise<void>
    putMessages?(id: string, messages: PutStreamMessageInput[]): Promise<PutStreamMessagesResult>
    readMessages?(id: string, input: ReadStreamMessagesInput): Promise<ReadStreamMessagesResult>
    emptyBucket?(id: string, options?: EmptyBucketOptions): Promise<EmptyBucketResult>
    // Lifecycle verbs. Optional because most categories have no notion of them;
    // an adapter that advertises one in `capabilities` must implement it, which
    // cloudProxy.test.ts enforces.
    start?(id: string): Promise<void>
    stop?(id: string, force?: boolean): Promise<void>
    reboot?(id: string): Promise<void>
    updateTags?(id: string, tags: Record<string, string | null>): Promise<void>
    /**
     * Whether a payment key may be used. Optional because only the payment
     * cryptography service has keys whose usage is a setting of their own.
     */
    setUsage?(id: string, input: Record<string, unknown>): Promise<void>
    /**
     * The Regions a payment key is replicated to. Optional for the same
     * reason: the Regions are a setting of a payment key and of nothing else.
     */
    setReplication?(id: string, input: Record<string, unknown>): Promise<void>
    /**
     * The policy that lets another account use a payment key. Optional for the
     * same reason: the policy is a setting of a payment key and of nothing
     * else.
     */
    setPolicy?(id: string, input: Record<string, unknown>): Promise<void>
    /**
     * Cheap liveness check. Defaults to `list()`, which is a valid probe for
     * every current adapter; override where listing is expensive.
     */
    health?(): Promise<void>
    copyObject?(srcResourceId: string, srcKey: string, destKey: string, destResourceId?: string): Promise<void>
    /**
     * The material a key leaves under, wrapped by a key the account holds.
     *
     * <p>Declared here rather than reached through a cast, so the route that
     * serves it and the adapter that answers it are checked against the same
     * shape.
     */
    exportKey?(id: string, input: ExportKeyInput): Promise<ExportedKeyMaterial>
    /**
     * Child collections. An adapter implements at most one: `documents` when the
     * resource holds collections that hold items, `items` when the resource is
     * itself the collection. Both is a contract violation — the flat item routes
     * would be ambiguous — and cloudProxy.test.ts enforces that.
     */
    documents?: DocumentStoreAdapter
    items?: ItemStoreAdapter
    listCosmosContainers?(databaseId: string): Promise<CosmosContainer[]>
    createCosmosContainer?(databaseId: string, input: CreateResourceInput): Promise<CosmosContainer>
    deleteCosmosContainer?(databaseId: string, containerId: string): Promise<void>
    listCosmosItems?(databaseId: string, containerId: string): Promise<CosmosItem[]>
    upsertCosmosItem?(databaseId: string, containerId: string, document: Record<string, unknown>): Promise<CosmosItem>
    deleteCosmosItem?(databaseId: string, containerId: string, itemId: string, partitionKey?: string | null): Promise<void>
    queryCosmosItems?(databaseId: string, containerId: string, query: string): Promise<CosmosQueryResult>
    listSqlDatabases?(serverId: string, connection: SqlConnectionInput): Promise<SqlDatabase[]>
    listSqlTables?(serverId: string, connection: SqlConnectionInput): Promise<SqlTable[]>
    querySql?(serverId: string, connection: SqlConnectionInput, query: string): Promise<SqlQueryResult>
    queryLogs?(logGroupNames: string | string[], input: LogsInsightsQueryInput): Promise<LogsInsightsQueryResult>
    listKubernetesNodegroups?(clusterId: string): Promise<KubernetesNodegroup[]>
    createKubernetesNodegroup?(clusterId: string, input: CreateKubernetesNodegroupInput): Promise<KubernetesNodegroup>
    deleteKubernetesNodegroup?(clusterId: string, nodegroupId: string): Promise<void>
    listKubernetesFargateProfiles?(clusterId: string): Promise<KubernetesFargateProfile[]>
    createKubernetesFargateProfile?(clusterId: string, input: CreateKubernetesFargateProfileInput): Promise<KubernetesFargateProfile>
    deleteKubernetesFargateProfile?(clusterId: string, profileId: string): Promise<void>
    /** Clears the provider's locally captured email inbox, if it exposes one. */
    clearEmailInbox?(): Promise<void>
    // AppConfig nested resources, keyed by the ids the provider needs. Inspect
    // reuses the full list payloads; only hosted versions (whose content is not
    // in List*) and deployments (which are polled) get a getter.
    listAppConfigEnvironments?(applicationId: string): Promise<AppConfigEnvironment[]>
    createAppConfigEnvironment?(applicationId: string, input: CreateResourceInput): Promise<AppConfigEnvironment>
    deleteAppConfigEnvironment?(applicationId: string, environmentId: string): Promise<void>
    listAppConfigConfigurationProfiles?(applicationId: string): Promise<AppConfigConfigurationProfile[]>
    createAppConfigConfigurationProfile?(applicationId: string, input: CreateResourceInput): Promise<AppConfigConfigurationProfile>
    deleteAppConfigConfigurationProfile?(applicationId: string, profileId: string): Promise<void>
    listAppConfigHostedConfigurationVersions?(applicationId: string, profileId: string): Promise<AppConfigHostedConfigurationVersion[]>
    getAppConfigHostedConfigurationVersion?(applicationId: string, profileId: string, versionNumber: number): Promise<AppConfigHostedConfigurationVersion | null>
    createAppConfigHostedConfigurationVersion?(applicationId: string, profileId: string, input: CreateResourceInput): Promise<AppConfigHostedConfigurationVersion>
    deleteAppConfigHostedConfigurationVersion?(applicationId: string, profileId: string, versionNumber: number): Promise<void>
    listAppConfigDeploymentStrategies?(): Promise<AppConfigDeploymentStrategy[]>
    createAppConfigDeploymentStrategy?(input: CreateResourceInput): Promise<AppConfigDeploymentStrategy>
    deleteAppConfigDeploymentStrategy?(strategyId: string): Promise<void>
    startAppConfigDeployment?(applicationId: string, environmentId: string, input: CreateResourceInput): Promise<AppConfigDeployment>
    getAppConfigDeployment?(applicationId: string, environmentId: string, deploymentNumber: number): Promise<AppConfigDeployment | null>
    listLambdaTriggers?(functionName: string): Promise<LambdaTrigger[]>
    createLambdaTrigger?(functionName: string, input: CreateLambdaTriggerInput): Promise<LambdaTrigger>
    deleteLambdaTrigger?(functionName: string, triggerId: string, options?: DeleteLambdaTriggerOptions): Promise<void>
}
