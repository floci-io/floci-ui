import {z} from 'zod'
import {KEY_CONDITION_OPERATORS, MAX_PAGE_LIMIT, parseKeyQuery, type CollectionActionName, type ItemActionName} from '../cloud-spi/childCollections'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'
import {MAX_QUERY_LOG_GROUPS, type PowerService} from '../cloud-spi/types'
import type {
    CapabilitySchema,
    CloudServiceAdapter,
    CloudProvider,
    CloudServiceType,
    ObjectActionName,
    ResourceActionName,
    ServiceSchema,
} from '../cloud-spi/types'
import type {CloudProxyService} from '../service/CloudProxyService'

/** How an action changes the emulator: read-only tools are the only ones a read-only server offers. */
export type McpActionKind = 'read' | 'write' | 'destructive'

/** The capability list of a schema an action is advertised in. */
export type CapabilityLevel = 'resourceActions' | 'objectActions' | 'collectionActions' | 'itemActions'

export interface ActionTarget {
    service: CloudProxyService
    cloud: CloudProvider
    serviceType: CloudServiceType
    id: string
}

export interface McpAction {
    level: CapabilityLevel
    /** The capability's name in the schema's list. */
    capability: string
    kind: McpActionKind
    description: string
    input: z.ZodObject<z.ZodRawShape>
    run(target: ActionTarget, input: Record<string, unknown>): Promise<unknown>
    /**
     * For a read action whose input can still write (a query language with
     * INSERT or DELETE): whether this call only reads. A read-only server
     * refuses the call when it answers false.
     */
    readsOnly?(target: ActionTarget, input: Record<string, unknown>): boolean
    /**
     * For an action no schema capability names: the adapter verb it needs. It
     * is offered when the service's adapter has it, as the console's panel is.
     */
    method?: keyof CloudServiceAdapter
}

/** Above this an object download returns its metadata only, so one call cannot flood an agent's context. */
export const MAX_OBJECT_DOWNLOAD_BYTES = 1024 * 1024
/** The same cap for an upload, decoded. */
export const MAX_OBJECT_UPLOAD_BYTES = 5 * 1024 * 1024
const MAX_KMS_PAYLOAD_BYTES = 4096
const EMPTY_BUCKET_DEADLINE_MS = 120_000

const page = {
    cursor: z.string().optional().describe('The nextCursor of a previous page.'),
    limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).optional(),
}
const collectionId = z.string().min(1).optional()
    .describe('The collection (table, container, log stream) inside the resource. Omit for a store with no collections.')
const encryptionAlgorithm = z.enum(['SYMMETRIC_DEFAULT', 'RSAES_OAEP_SHA_1', 'RSAES_OAEP_SHA_256']).default('SYMMETRIC_DEFAULT')
const signingAlgorithm = z.enum([
    'SHA_256_RSA_PKCS1_V1_5',
    'SHA_384_RSA_PKCS1_V1_5',
    'SHA_512_RSA_PKCS1_V1_5',
    'ECDSA_SHA_256',
    'ECDSA_SHA_384',
    'ECDSA_SHA_512',
])
const encryptionContext = z.record(z.string(), z.string()).optional()

function action<S extends z.ZodRawShape>(
    level: CapabilityLevel,
    capability: string,
    kind: McpActionKind,
    description: string,
    shape: S,
    run: (target: ActionTarget, input: z.infer<z.ZodObject<S>>) => Promise<unknown>,
): McpAction {
    return {
        level,
        capability,
        kind,
        description,
        input: z.object(shape) as unknown as z.ZodObject<z.ZodRawShape>,
        run: run as McpAction['run'],
    }
}

/**
 * Reads a body up to maxBytes, or answers null and stops reading once it is
 * longer, so a runtime that sends no length cannot fill the API's memory.
 */
async function readAtMost(body: BodyInit, maxBytes: number): Promise<Uint8Array | null> {
    const reader = new Response(body).body?.getReader()
    if (!reader) return new Uint8Array()
    const chunks: Uint8Array[] = []
    let length = 0
    for (;;) {
        const {done, value} = await reader.read()
        if (done) break
        length += value.length
        if (length > maxBytes) {
            await reader.cancel()
            return null
        }
        chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
    }
    return bytes
}

function base64Bytes(value: string, field: string, maxBytes: number): Uint8Array {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
        throw new ValidationError(`${field} must be base64`)
    }
    const bytes = new Uint8Array(Buffer.from(value, 'base64'))
    if (bytes.length > maxBytes) throw new ValidationError(`${field} is larger than ${maxBytes} bytes`)
    return bytes
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

/** The power route a service's verbs go through: compute instances are the default. */
function powerServiceOf(service: CloudServiceType): PowerService {
    return service === 'containers' || service === 'pipes' ? service : 'compute'
}

function requireService(target: ActionTarget, services: CloudServiceType[], verb: string): void {
    if (!services.includes(target.serviceType)) {
        throw new NotSupportedError(`${verb} is not supported for ${target.cloud}/${target.serviceType}`)
    }
}

const TEXT_CONTENT_TYPE = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript)|[^;]*\+(json|xml))/i

/**
 * The run_action entries for resource-level capabilities. Typed by the capability
 * name, so a new verb in `ResourceActionName` fails the build until it is mapped
 * here or given a tool of its own (null).
 */
const RESOURCE_ACTIONS: Record<ResourceActionName, McpAction | null> = {
    // These have tools of their own.
    list: null,
    create: null,
    update: null,
    delete: null,
    inspect: null,
    updateTags: null,
    // A secret's value stays in the console: agents can list, create and inspect
    // secrets, but are not handed their plaintext or a way to overwrite it.
    revealValue: null,
    setValue: null,

    invoke: action('resourceActions', 'invoke', 'write', 'Invoke a function with a JSON payload.', {
        payload: z.string().optional().describe('The JSON payload as a string; {} when omitted.'),
    }, (t, i) => t.service.invokeResource(t.cloud, t.serviceType, t.id, i.payload ?? '{}')),

    sendMessage: action('resourceActions', 'sendMessage', 'write', 'Send a message to a queue or topic.', {
        body: z.string().min(1),
        attributes: z.record(z.string(), z.string()).optional(),
    }, (t, i) => t.service.sendQueueMessage(t.cloud, t.serviceType, t.id, i.body, i.attributes)),

    receiveMessages: action('resourceActions', 'receiveMessages', 'write',
        'Receive messages from a queue. Receiving hides them for the visibility timeout; delete one to acknowledge it.', {
            maxMessages: z.number().int().min(1).max(10).optional(),
        }, async (t, i) => ({messages: await t.service.receiveQueueMessages(t.cloud, t.serviceType, t.id, i.maxMessages)})),

    deleteMessage: action('resourceActions', 'deleteMessage', 'destructive', 'Delete (acknowledge) a received message.', {
        receiptHandle: z.string().min(1),
    }, async (t, i) => {
        await t.service.deleteQueueMessage(t.cloud, t.serviceType, t.id, i.receiptHandle)
        return {ok: true}
    }),

    purgeQueue: action('resourceActions', 'purgeQueue', 'destructive', 'Delete every message in a queue.', {}, async (t) => {
        await t.service.purgeQueue(t.cloud, t.serviceType, t.id)
        return {ok: true}
    }),

    putMessages: action('resourceActions', 'putMessages', 'write', 'Put records on a stream.', {
        messages: z.array(z.object({key: z.string().optional(), value: z.string()})).min(1).max(500),
    }, (t, i) => t.service.putStreamMessages(t.cloud, t.serviceType, t.id, i.messages)),

    readMessages: action('resourceActions', 'readMessages', 'read', 'Read records from one partition (shard) of a stream.', {
        partition: z.string().min(1),
        cursorType: z.enum(['TRIM_HORIZON', 'LATEST', 'AT_OFFSET', 'AFTER_OFFSET', 'AT_TIME']).default('TRIM_HORIZON'),
        offset: z.number().int().min(0).optional().describe('Required for AT_OFFSET and AFTER_OFFSET.'),
        time: z.string().optional().describe('Required for AT_TIME, an RFC 3339 timestamp.'),
        limit: z.number().int().min(1).max(10_000).optional(),
        cursor: z.string().optional().describe('The cursor of a previous read; takes the place of cursorType.'),
    }, (t, i) => t.service.readStreamMessages(t.cloud, t.serviceType, t.id, i)),

    emptyBucket: action('resourceActions', 'emptyBucket', 'destructive', 'Delete every object (and version) in a bucket.', {}, (t) =>
        t.service.emptyBucket(t.cloud, t.id, {signal: AbortSignal.timeout(EMPTY_BUCKET_DEADLINE_MS)})),

    encrypt: action('resourceActions', 'encrypt', 'read', 'Encrypt up to 4 KiB with a key.', {
        plaintextBase64: z.string(),
        encryptionAlgorithm,
        encryptionContext,
    }, async (t, i) => {
        requireService(t, ['kms'], 'Encrypt')
        const result = await t.service.encryptKms(t.cloud, t.id, {
            plaintext: base64Bytes(i.plaintextBase64, 'plaintextBase64', MAX_KMS_PAYLOAD_BYTES),
            encryptionAlgorithm: i.encryptionAlgorithm,
            encryptionContext: i.encryptionContext,
        })
        return {ciphertextBlobBase64: toBase64(result.ciphertextBlob), keyId: result.keyId, encryptionAlgorithm: result.encryptionAlgorithm}
    }),

    decrypt: action('resourceActions', 'decrypt', 'read', 'Decrypt a ciphertext blob.', {
        ciphertextBlobBase64: z.string(),
        encryptionAlgorithm,
        encryptionContext,
    }, async (t, i) => {
        requireService(t, ['kms'], 'Decrypt')
        const result = await t.service.decryptKms(t.cloud, t.id, {
            ciphertextBlob: base64Bytes(i.ciphertextBlobBase64, 'ciphertextBlobBase64', 6144),
            encryptionAlgorithm: i.encryptionAlgorithm,
            encryptionContext: i.encryptionContext,
        })
        return {plaintextBase64: toBase64(result.plaintext), keyId: result.keyId, encryptionAlgorithm: result.encryptionAlgorithm}
    }),

    sign: action('resourceActions', 'sign', 'read', 'Sign a message with an asymmetric key.', {
        messageBase64: z.string(),
        signingAlgorithm,
    }, async (t, i) => {
        requireService(t, ['kms'], 'Sign')
        const result = await t.service.signKms(t.cloud, t.id, {
            message: base64Bytes(i.messageBase64, 'messageBase64', MAX_KMS_PAYLOAD_BYTES),
            signingAlgorithm: i.signingAlgorithm,
        })
        return {
            signatureBase64: toBase64(result.signature),
            keyId: result.keyId,
            keyVersionId: result.keyVersionId,
            signingAlgorithm: result.signingAlgorithm,
        }
    }),

    verify: action('resourceActions', 'verify', 'read', 'Verify a signature made with an asymmetric key.', {
        messageBase64: z.string(),
        signatureBase64: z.string(),
        keyVersionId: z.string().min(1),
        signingAlgorithm,
    }, (t, i) => {
        requireService(t, ['kms'], 'Verify')
        return t.service.verifyKms(t.cloud, t.id, {
            message: base64Bytes(i.messageBase64, 'messageBase64', MAX_KMS_PAYLOAD_BYTES),
            signature: base64Bytes(i.signatureBase64, 'signatureBase64', 6144),
            keyVersionId: i.keyVersionId,
            signingAlgorithm: i.signingAlgorithm,
        })
    }),

    rotate: action('resourceActions', 'rotate', 'write', 'Rotate a key now.', {}, (t) => {
        requireService(t, ['kms'], 'Rotate')
        return t.service.rotateKms(t.cloud, t.id)
    }),

    cancelDeletion: action('resourceActions', 'cancelDeletion', 'write', 'Cancel a key\'s scheduled deletion.', {}, (t) => {
        requireService(t, ['kms'], 'Cancel deletion')
        return t.service.cancelKmsDeletion(t.cloud, t.id)
    }),

    setKeyUsage: action('resourceActions', 'setKeyUsage', 'write', 'Enable or disable a payment key: a disabled key stays readable and does no work until enabled again.', {
        enabled: z.boolean().describe('true to let the key be used, false to stop it.'),
    }, (t, i) => t.service.setPaymentCryptographyKeyUsage(t.cloud, t.serviceType, t.id, {enabled: i.enabled})),

    setKeyPolicy: action('resourceActions', 'setKeyPolicy', 'write', 'Attach or replace the resource policy that lets another account use a payment key; an empty policy or null removes it.', {
        policy: z.string().nullable().describe('The policy document as JSON text, or "" or null to remove the policy.'),
    }, (t, i) => t.service.setPaymentCryptographyKeyPolicy(t.cloud, t.serviceType, t.id, {policy: i.policy})),

    setKeyReplication: action('resourceActions', 'setKeyReplication', 'write', 'Add or remove the Regions a payment key is replicated to.', {
        addReplicationRegions: z.array(z.string()).optional().describe('Regions to replicate the key to.'),
        removeReplicationRegions: z.array(z.string()).optional().describe('Regions to stop replicating the key to.'),
    }, (t, i) => t.service.setPaymentCryptographyKeyReplication(t.cloud, t.serviceType, t.id, {
        ...(i.addReplicationRegions ? {addReplicationRegions: i.addReplicationRegions} : {}),
        ...(i.removeReplicationRegions ? {removeReplicationRegions: i.removeReplicationRegions} : {}),
    })),

    recover: action('resourceActions', 'recover', 'write', 'Recover a soft-deleted resource.', {}, (t) => {
        switch (t.serviceType) {
            case 'kms': return t.service.recoverKms(t.cloud, t.id)
            case 'secrets': return t.service.recoverSecret(t.cloud, t.id)
            case 'identity': return t.service.recoverIdentity(t.cloud, t.id)
            case 'organizations': return t.service.recoverOrganization(t.cloud, t.id)
            case 'certificates': return t.service.recoverCertificate(t.cloud, t.id)
            default: throw new NotSupportedError(`Recover is not supported for ${t.cloud}/${t.serviceType}`)
        }
    }),

    purgeDeleted: action('resourceActions', 'purgeDeleted', 'destructive', 'Permanently delete a soft-deleted resource.', {}, async (t) => {
        switch (t.serviceType) {
            case 'kms': await t.service.purgeDeletedKms(t.cloud, t.id); break
            case 'secrets': await t.service.purgeDeletedSecret(t.cloud, t.id); break
            case 'certificates': await t.service.purgeDeletedCertificate(t.cloud, t.id); break
            default: throw new NotSupportedError(`Purge is not supported for ${t.cloud}/${t.serviceType}`)
        }
        return {ok: true}
    }),

    start: action('resourceActions', 'start', 'write', 'Start an instance or a pipe.', {}, (t) => {
        requireService(t, ['compute', 'containers', 'pipes'], 'Start')
        return t.service.powerCompute(t.cloud, t.id, 'start', powerServiceOf(t.serviceType))
    }),
    stop: action('resourceActions', 'stop', 'write', 'Stop an instance or a pipe.', {}, (t) => {
        requireService(t, ['compute', 'containers', 'pipes'], 'Stop')
        return t.service.powerCompute(t.cloud, t.id, 'stop', powerServiceOf(t.serviceType))
    }),
    reboot: action('resourceActions', 'reboot', 'write', 'Reboot an instance.', {}, (t) => {
        requireService(t, ['compute', 'containers'], 'Reboot')
        return t.service.powerCompute(t.cloud, t.id, 'reboot', powerServiceOf(t.serviceType))
    }),
}

const OBJECT_ACTIONS: Record<ObjectActionName, McpAction | null> = {
    list: action('objectActions', 'list', 'read', 'List the objects in a bucket or container under a prefix.', {
        prefix: z.string().optional(),
    }, (t, i) => t.service.listObjects(t.cloud, t.serviceType, t.id, i.prefix)),

    download: action('objectActions', 'download', 'read',
        `Read an object. Text comes back as text, anything else as base64; above ${MAX_OBJECT_DOWNLOAD_BYTES} bytes only its metadata.`, {
            key: z.string().min(1),
        }, async (t, i) => {
            const object = await t.service.getObject(t.cloud, t.serviceType, t.id, i.key)
            if (object.contentLength !== null && object.contentLength > MAX_OBJECT_DOWNLOAD_BYTES) {
                await new Response(object.body).body?.cancel()
                return {key: i.key, contentType: object.contentType, contentLength: object.contentLength, truncated: true}
            }
            const bytes = await readAtMost(object.body, MAX_OBJECT_DOWNLOAD_BYTES)
            if (bytes === null) {
                return {key: i.key, contentType: object.contentType, contentLength: object.contentLength, truncated: true}
            }
            const meta = {key: i.key, contentType: object.contentType, contentLength: bytes.length}
            return TEXT_CONTENT_TYPE.test(object.contentType)
                ? {...meta, text: new TextDecoder().decode(bytes)}
                : {...meta, contentBase64: toBase64(bytes)}
        }),

    upload: action('objectActions', 'upload', 'write', 'Write an object from text or base64 content. A key ending in / makes a folder.', {
        key: z.string().min(1),
        text: z.string().optional(),
        contentBase64: z.string().optional(),
        contentType: z.string().optional(),
    }, async (t, i) => {
        if (i.text !== undefined && i.contentBase64 !== undefined) throw new ValidationError('Give text or contentBase64, not both')
        const body = i.contentBase64 !== undefined
            ? base64Bytes(i.contentBase64, 'contentBase64', MAX_OBJECT_UPLOAD_BYTES)
            : new TextEncoder().encode(i.text ?? '')
        if (body.length > MAX_OBJECT_UPLOAD_BYTES) throw new ValidationError(`The object is larger than ${MAX_OBJECT_UPLOAD_BYTES} bytes`)
        const contentType = i.contentType ?? (i.contentBase64 !== undefined ? 'application/octet-stream' : 'text/plain; charset=utf-8')
        await t.service.putObject(t.cloud, t.serviceType, t.id, i.key, body, contentType)
        return {ok: true, key: i.key, contentLength: body.length}
    }),

    // A folder is an upload of an empty object whose key ends in `/`.
    createFolder: null,

    delete: action('objectActions', 'delete', 'destructive', 'Delete an object.', {
        key: z.string().min(1),
    }, async (t, i) => {
        await t.service.deleteObject(t.cloud, t.serviceType, t.id, i.key)
        return {ok: true}
    }),

    copy: action('objectActions', 'copy', 'write', 'Copy an object, within the resource or to another one of the same service.', {
        sourceKey: z.string().min(1),
        destinationKey: z.string().min(1),
        destinationResourceId: z.string().min(1).optional(),
    }, async (t, i) => {
        await t.service.copyObject(t.cloud, t.serviceType, t.id, i.sourceKey, i.destinationKey, i.destinationResourceId)
        return {ok: true}
    }),
}

const COLLECTION_ACTIONS: Record<CollectionActionName, McpAction | null> = {
    list: action('collectionActions', 'list', 'read', 'List the collections inside a resource.', page,
        (t, i) => t.service.listChildCollections(t.cloud, t.serviceType, t.id, i)),
    create: action('collectionActions', 'create', 'write', 'Create a collection inside the resource, such as a log stream in a CloudWatch Logs group.', {
        name: z.string().min(1).describe('The new collection\'s name.'),
    }, (t, i) => t.service.createChildCollection(t.cloud, t.serviceType, t.id, {values: {name: i.name}})),
    delete: action('collectionActions', 'delete', 'destructive', 'Delete a collection and its items.', {
        collectionId: z.string().min(1),
    }, async (t, i) => {
        await t.service.deleteChildCollection(t.cloud, t.serviceType, t.id, i.collectionId)
        return {ok: true}
    }),
}

const ITEM_ACTIONS: Record<ItemActionName, McpAction | null> = {
    list: action('itemActions', 'list', 'read', 'List items, in a collection when the store has collections.', {
        collectionId,
        ...page,
    }, (t, i) => i.collectionId
        ? t.service.listCollectionItems(t.cloud, t.serviceType, t.id, i.collectionId, i)
        : t.service.listFlatItems(t.cloud, t.serviceType, t.id, i)),

    // No single-item read in the dispatcher: query or keyQuery for one key.
    get: null,

    put: action('itemActions', 'put', 'write', 'Create or replace an item, written as plain JSON.', {
        collectionId,
        item: z.record(z.string(), z.unknown()),
    }, (t, i) => i.collectionId
        ? t.service.putCollectionItem(t.cloud, t.serviceType, t.id, i.collectionId, i.item)
        : t.service.putFlatItem(t.cloud, t.serviceType, t.id, i.item)),

    delete: action('itemActions', 'delete', 'destructive', 'Delete an item by the id list or query returned for it.', {
        collectionId,
        itemId: z.string().min(1),
        partitionKey: z.string().optional(),
    }, async (t, i) => {
        if (i.collectionId) {
            await t.service.deleteCollectionItem(t.cloud, t.serviceType, t.id, i.collectionId, i.itemId, i.partitionKey)
        } else {
            await t.service.deleteFlatItem(t.cloud, t.serviceType, t.id, i.itemId, i.partitionKey)
        }
        return {ok: true}
    }),

    query: {
        ...action('itemActions', 'query', 'read', 'Run the store\'s own query language (PartiQL or SQL for documents, a filter pattern for logs). A read-only server runs only SELECT statements on a document store.', {
            collectionId,
            query: z.string().min(1),
            ...page,
        }, (t, i) => {
            const pageQuery = {cursor: i.cursor, limit: i.limit}
            return i.collectionId
                ? t.service.queryCollectionItems(t.cloud, t.serviceType, t.id, i.collectionId, i.query, pageQuery)
                : t.service.queryFlatItems(t.cloud, t.serviceType, t.id, i.query, pageQuery)
        }),
        // DynamoDB's ExecuteStatement takes INSERT, UPDATE and DELETE as well as SELECT.
        readsOnly: (t, i) => t.serviceType !== 'nosql' || /^\s*SELECT\b/i.test(String(i.query)),
    },

    keyQuery: action('itemActions', 'keyQuery', 'read', 'Read items by partition key, with an optional sort key condition.', {
        index: z.string().optional(),
        partitionKey: z.string().min(1),
        sortKey: z.object({
            operator: z.enum(KEY_CONDITION_OPERATORS),
            value: z.string(),
            to: z.string().optional().describe('The upper bound; required with between, refused otherwise.'),
        }).optional(),
        descending: z.boolean().optional(),
        ...page,
    }, (t, i) => {
        const {cursor, limit, ...query} = i
        return t.service.queryFlatItemsByKey(t.cloud, t.serviceType, t.id, parseKeyQuery(query), {cursor, limit})
    }),
}

const PREFIX: Record<CapabilityLevel, string> = {
    resourceActions: '',
    objectActions: 'object.',
    collectionActions: 'collection.',
    itemActions: 'item.',
}

/** An action offered when the adapter has `method`, rather than by a schema capability. */
function adapterAction<S extends z.ZodRawShape>(
    method: keyof CloudServiceAdapter,
    name: string,
    kind: McpActionKind,
    description: string,
    shape: S,
    run: (target: ActionTarget, input: z.infer<z.ZodObject<S>>) => Promise<unknown>,
): McpAction {
    return {...action('resourceActions', name, kind, description, shape, run), method}
}

const sqlConnection = {
    username: z.string().optional().describe('Omit for an engine that signs in with an IAM token, as Aurora DSQL does.'),
    password: z.string().optional(),
    database: z.string().optional(),
    engine: z.enum(['azure-sql', 'postgresql']).optional(),
}

/** Epoch seconds, defaulting to the last hour. */
function queryWindow(input: {startTime?: number; endTime?: number}): {startTime: number; endTime: number} {
    const endTime = input.endTime ?? Math.floor(Date.now() / 1000)
    return {startTime: input.startTime ?? endTime - 3600, endTime}
}

/**
 * Actions the console offers as panels of their own (Logs Insights, a
 * function's triggers, the SQL explorer) rather than as schema capabilities.
 */
const ADAPTER_ACTIONS: McpAction[] = [
    adapterAction('queryLogs', 'queryLogs', 'read',
        'Run a CloudWatch Logs Insights query on this log group (and any others named), by default over the last hour. Times are epoch seconds.', {
            queryString: z.string().min(1).describe('A Logs Insights query, such as: fields @timestamp, @message | sort @timestamp desc | limit 20'),
            startTime: z.number().int().optional(),
            endTime: z.number().int().optional(),
            limit: z.number().int().positive().optional(),
            logGroupNames: z.array(z.string().min(1)).max(MAX_QUERY_LOG_GROUPS - 1).optional().describe('More log groups to query with this one.'),
        }, (t, i) => {
            const groups = [t.id, ...(i.logGroupNames ?? []).filter((name) => name !== t.id)]
            return t.service.queryLogs(t.cloud, groups.length === 1 ? t.id : groups, {queryString: i.queryString, ...queryWindow(i), limit: i.limit})
        }),

    adapterAction('listLambdaTriggers', 'listTriggers', 'read', 'List the event sources that invoke this function: S3, DynamoDB, SQS and Kinesis.', {},
        (t) => t.service.listLambdaTriggers(t.cloud, t.id)),

    adapterAction('createLambdaTrigger', 'createTrigger', 'write',
        'Make an event source invoke this function: an S3 bucket (with events, prefix, suffix), a DynamoDB table stream, an SQS queue or a Kinesis stream.', {
            type: z.enum(['s3', 'dynamodb', 'sqs', 'kinesis']),
            bucketName: z.string().optional().describe('For s3.'),
            events: z.array(z.string()).optional().describe('For s3, such as s3:ObjectCreated:*.'),
            prefix: z.string().optional(),
            suffix: z.string().optional(),
            tableName: z.string().optional().describe('For dynamodb; the table needs a stream.'),
            queueNameOrUrl: z.string().optional().describe('For sqs.'),
            streamName: z.string().optional().describe('For kinesis.'),
            batchSize: z.number().int().positive().optional(),
            startingPosition: z.enum(['LATEST', 'TRIM_HORIZON', 'AT_TIMESTAMP']).optional(),
            enabled: z.boolean().optional(),
            filterCriteria: z.record(z.string(), z.unknown()).optional(),
        }, (t, i) => t.service.createLambdaTrigger(t.cloud, t.id, i)),

    adapterAction('deleteLambdaTrigger', 'deleteTrigger', 'destructive',
        'Stop an event source invoking this function. Pass the id, type and (for s3) bucket listTriggers answered.', {
            triggerId: z.string().min(1),
            type: z.string().optional(),
            bucket: z.string().optional(),
        }, async (t, i) => {
            await t.service.deleteLambdaTrigger(t.cloud, t.id, i.triggerId, {type: i.type, bucket: i.bucket})
            return {ok: true}
        }),

    adapterAction('listSqlDatabases', 'listSqlDatabases', 'read', 'List the databases of this server or cluster, signed in with the credentials given.', sqlConnection,
        (t, i) => t.service.listSqlDatabases(t.cloud, t.serviceType, t.id, i)),

    adapterAction('listSqlTables', 'listSqlTables', 'read', 'List the tables of one database of this server or cluster.', sqlConnection,
        (t, i) => t.service.listSqlTables(t.cloud, t.serviceType, t.id, i)),

    // The query runs as given, and SQL can change data, so a read-only server never offers it.
    adapterAction('querySql', 'querySql', 'write',
        'Run one SQL statement on this server or cluster as given, signed in with the credentials given, and answer its rows. It can change data.', {
            ...sqlConnection,
            query: z.string().min(1),
        }, (t, {query, ...connection}) => t.service.querySql(t.cloud, t.serviceType, t.id, connection, query)),
]

function entries(table: Record<string, McpAction | null>): Array<[string, McpAction]> {
    return Object.values(table)
        .filter((entry): entry is McpAction => entry !== null)
        .map((entry) => [PREFIX[entry.level] + entry.capability, entry])
}

/** Every run_action entry, by the name an agent passes: `invoke`, `object.download`, `item.query`, ... */
export const MCP_ACTIONS: ReadonlyMap<string, McpAction> = new Map([
    ...entries(RESOURCE_ACTIONS),
    ...entries(OBJECT_ACTIONS),
    ...entries(COLLECTION_ACTIONS),
    ...entries(ITEM_ACTIONS),
    ...ADAPTER_ACTIONS.map((entry): [string, McpAction] => [entry.capability, entry]),
])

/** Whether a capability can be used now, the rule the console's controls follow. */
export function capabilityUsable(capability: CapabilitySchema<string> | undefined): boolean {
    return Boolean(capability?.enabled && capability.status !== 'blocked' && capability.status !== 'coming_soon')
}

/** The capability a schema advertises for an action, if any. */
export function capabilityOf(schema: ServiceSchema, action: McpAction): CapabilitySchema<string> | undefined {
    const list = schema.capabilities?.[action.level] as CapabilitySchema<string>[] | undefined
    return list?.find((capability) => capability.name === action.capability)
}

/** Whether a service offers an action now: by its schema, or by its adapter for an adapter action. */
export function actionOffered(schema: ServiceSchema, action: McpAction, supports: (method: keyof CloudServiceAdapter) => boolean): boolean {
    return action.method ? supports(action.method) : capabilityUsable(capabilityOf(schema, action))
}

/** The run_action names a service offers now, for describe_service. */
export function actionsFor(
    schema: ServiceSchema,
    readOnly: boolean,
    supports: (method: keyof CloudServiceAdapter) => boolean = () => false,
): string[] {
    return [...MCP_ACTIONS]
        .filter(([, entry]) => !(readOnly && entry.kind !== 'read'))
        .filter(([, entry]) => actionOffered(schema, entry, supports))
        .map(([name]) => name)
}
