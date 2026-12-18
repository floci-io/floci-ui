import type {CloudProvider, CloudServiceType} from './cloud'

export type FieldType = 'text' | 'textarea' | 'password' | 'select'
export type ActionSchema = 'list' | 'create' | 'update' | 'delete' | 'inspect'
// Mirrors packages/api/src/cloud-spi/types.ts. Lifecycle verbs can be advertised
// in a capability block even though they are not table-level controls.
export type ResourceActionName =
    | 'list'
    | 'create'
    | 'update'
    | 'delete'
    | 'inspect'
    | 'encrypt'
    | 'decrypt'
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
    | 'revealValue'
    | 'setValue'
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
     * their rows carry. Mirrors packages/api/src/cloud-spi/types.ts.
     */
    excludedTypes?: string[]
}

/** Holds when the named field equals `equals`, or when it differs from `notEquals`. Set one of them. */
export interface FieldCondition {
    field: string
    equals?: string
    notEquals?: string
}

/**
 * The discriminators a service publishes a pairing rule under.
 *
 * <p>The console reads one value, so a rule under another one is not read at
 * all and the console offers nothing rather than every pairing.
 *
 * <p>Mirrors packages/api/src/cloud-spi/types.ts.
 */
export type PairingDiscriminator = 'keyAlgorithm'

/** The discriminator the console reads its pairing rules under. */
export const PAIRING_DISCRIMINATOR: PairingDiscriminator = 'keyAlgorithm'

/**
 * A rule a service publishes about what may carry what, for a panel that has to
 * offer only the pairings the service allows.
 *
 * <p>Mirrors packages/api/src/cloud-spi/types.ts.
 */
export interface PairingRule {
    /** The metadata member that says what the resource is, such as its algorithm. */
    discriminator: PairingDiscriminator
    /**
     * The pairings, keyed by the discriminator value of the resource that is
     * carried: `allowed[X]` holds the discriminator values of the resources that
     * may carry a resource whose discriminator value is `X`. A value the map
     * does not name may not be carried at all.
     *
     * <p>The map is partial on purpose: a value the map does not name is
     * `undefined` by type as well as by runtime, so a consumer that reads one
     * is told by the compiler that it may be absent.
     */
    allowed: Readonly<Partial<Record<string, readonly string[]>>>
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
        maxLengthWhen?: {field: string; equals: string; value: number; message?: string}
        message?: string
    }
    options?: Array<{
        label: string
        value: string
        /** What the form makes when this option is the one picked. */
        submitLabel?: string
    }>
    /**
     * The kind of resource whose rows become the options, for a field that names
     * another resource of the same service.
     */
    optionsFrom?: string
    /**
     * The published state of a row that makes it an option of this field.
     *
     * <p>The value names a member of the row's metadata, and a row is an option
     * only when that member is the boolean `true`: a state published as a word
     * would leave the field with no options and no error.
     *
     * <p>The console resolves the options of the fields of the create form, so
     * a filter or an update field that names this member has no effect.
     *
     * <p>A field that names another resource of the same service offers every
     * row of that kind by default. A field that may name only some of them says
     * which state the service published, so the choices are the ones the service
     * allows rather than the ones the console worked out for itself.
     */
    optionsState?: string
}

export type ColumnFormat = 'text' | 'datetime' | 'relative' | 'bytes' | 'boolean' | 'badge' | 'code' | 'list'

export interface TableColumnSchema {
    name: string
    label: string
    /** Dotted accessor, defaulting to `name`; needed to reach `metadata.*`. */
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

export interface ServiceSchema {
    cloud: CloudProvider
    service: CloudServiceType
    displayName: string
    /** What one list holds, plural and lower case ("buckets"), for counts and empty states. Left out when the list mixes kinds. */
    resourceName?: string
    fields: FieldSchema[]
    actions: ActionSchema[]
    capabilities?: {
        resourceActions?: Array<CapabilitySchema<ResourceActionName> | ResourceActionName>
        objectActions?: Array<CapabilitySchema<ObjectActionName> | ObjectActionName>
        databaseActions?: Array<CapabilitySchema<DatabaseActionName> | DatabaseActionName>
        kubernetesActions?: Array<CapabilitySchema<KubernetesActionName> | KubernetesActionName>
    }
    filters: FieldSchema[]
    columns: TableColumnSchema[]
    updateFields?: FieldSchema[]
    /**
     * The pairings the service allows, for a panel that chooses one resource to
     * carry another. At most one rule per discriminator: a consumer that asks
     * for a discriminator takes the first rule that names it.
     *
     * <p>The absence of a rule is a rule of its own and both sides must read it
     * the same way: a service that publishes no pairings, a rule for another
     * discriminator, and a discriminator value the table does not name all mean
     * that nothing may carry the resource. A panel that reads the absence as
     * "anything goes" offers pairings the adapter refuses.
     */
    pairings?: PairingRule[]
    notice?: string
}
