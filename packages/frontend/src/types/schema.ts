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
    | 'sendMessage'
    | 'receiveMessages'
    | 'deleteMessage'
    | 'purgeQueue'
    | 'putMessages'
    | 'readMessages'
    | 'emptyBucket'
export type ObjectActionName = 'list' | 'upload' | 'download' | 'delete' | 'createFolder' | 'copy'
export type DatabaseActionName = 'listSnapshots' | 'createSnapshot'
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
}

export type ColumnFormat = 'text' | 'datetime' | 'relative' | 'bytes' | 'boolean' | 'badge' | 'code' | 'list'

export interface TableColumnSchema {
    name: string
    label: string
    /** Dotted accessor, defaulting to `name`; needed to reach `metadata.*`. */
    path?: string
    format?: ColumnFormat
    emptyText?: string
    width?: string
}

export interface ServiceSchema {
    cloud: CloudProvider
    service: CloudServiceType
    displayName: string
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
    notice?: string
}
