import {
    CreateAliasCommand,
    CreateKeyCommand,
    DeleteAliasCommand,
    DeleteKeyCommand,
    GetAliasCommand,
    GetKeyCommand,
    GetPublicKeyCertificateCommand,
    ListAliasesCommand,
    ListKeysCommand,
    ListTagsForResourceCommand,
    type Alias,
    type Key,
    type KeyModesOfUse,
    type PaymentCryptographyClient,
    TagResourceCommand,
    UntagResourceCommand,
} from '@aws-sdk/client-payment-cryptography'
import {setKeyUsage} from './paymentCryptographyLifecycle'
import {deleteKeyPolicy, getKeyPolicy, isKeyArn, putKeyPolicy, type KeyPolicyLookup} from './paymentCryptographyPolicies'
import {isPolicyRemoval} from '../cloud-spi/keyPolicy'
import {isNotFound} from './paymentCryptographyErrors'
import {
    addReplicationRegions,
    removeReplicationRegions,
} from './paymentCryptographyReplication'
import {exportKeyTr31, importKeyTr31, type ExportedKeyMaterial} from './paymentCryptographyTransfer'
import {NotFoundError, RefusalError, RuntimeError} from '../cloud-spi/errors'
import {
    algorithmsForUsage,
    awsPaymentCryptographySchema,
    keyClassForAlgorithm,
    mayWrapWith,
    PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES,
    PAYMENT_CRYPTOGRAPHY_KEY_ALGORITHMS,
    PAYMENT_CRYPTOGRAPHY_KEY_CLASSES,
    PAYMENT_CRYPTOGRAPHY_KEY_USAGES,
    PAYMENT_CRYPTOGRAPHY_KIND_PREFIX,
    PAYMENT_CRYPTOGRAPHY_KINDS,
    PAYMENT_CRYPTOGRAPHY_MODES_OF_USE,
    PAYMENT_CRYPTOGRAPHY_SOURCES,
    PAYMENT_CRYPTOGRAPHY_USAGE_RULES,
    PAYMENT_CRYPTOGRAPHY_WRAPPING_USAGES,
    isWrappingUsage,
    mayUnwrapKey,
    mayWrapKey,
    modesAllowUnwrapping,
    modesAllowWrapping,
    wrappingAlgorithmsFor,
    type ModeCombination,
    type PaymentCryptographyCertificateState,
    type PaymentCryptographyKeyAlgorithm,
    type PaymentCryptographyKeyUsage,
    type PaymentCryptographyKind,
    type PaymentCryptographyModeOfUse,
} from '../cloud-spi/paymentCryptographySchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ExportKeyInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {regionFromArn} from './arnRegion'

type KeyTag = {key: string; value: string}

/** Tags plus whether the lookup itself failed, so an untagged key and an unreadable one stay distinguishable. */
type TagLookup = {tags: KeyTag[]; unavailable?: true}

/**
 * The certificate of a key's public half, as the read found it.
 *
 * <p>The state says which of the five there is, so the console never has to
 * work it out for itself. The state, the certificate and the chain are
 * published only where the service answered: absent means it did not, and
 * null means it answered that there is none.
 */
type CertificateLookup = {
    /** The state the certificate is in, where the question was asked of the key. */
    state?: PaymentCryptographyCertificateState
    /** The certificate the service signed, or null for a key that has none. */
    certificate?: string | null
    /** The chain the certificate is signed in, when the service handed one out. */
    chain?: string | null
}

/** ListKeys takes at most 100 keys per page. */
const LIST_PAGE_SIZE = 100

/** The prefix an alias's own name carries, as the reference names it. */
const ALIAS_PREFIX = 'alias/'

/** The reference's own rule for the name of an alias. */
const ALIAS_NAME_PATTERN = /^alias\/[A-Za-z0-9/_-]+$/

export class AwsPaymentCryptographyAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'paymentcryptography' as const

    constructor(private readonly client: PaymentCryptographyClient) {}

    schema(): ServiceSchema {
        return awsPaymentCryptographySchema()
    }

    /**
     * The keys and the aliases that name them, in one table.
     *
     * The summary of a key carries the attributes, the check value and the flags, but
     * not the moment the key was made, so every key is read in full. The count of
     * keys is the count of a local account, not of a cloud one.
     */
    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = optionalKind(query.filters?.kind)
        const kinds = kind ? [kind] : [...PAYMENT_CRYPTOGRAPHY_KINDS]
        // The aliases are read once. They are rows of the table, and they name
        // the keys the table shows.
        //
        // When the list holds alias rows, the aliases are what the list is, so
        // a read that fails fails the list. When it does not, they only name
        // the keys, and a read that fails leaves the names unknown and the keys
        // standing.
        const read = kinds.includes('aliases')
            ? {aliases: await this.listAliases(), unavailable: false}
            : await this.aliasesOfAccount()
        const aliases = read.aliases
        const groups = await Promise.all(kinds.map((each) => this.listKind(each, aliases)))
        const resources = groups.flat()
        if (kinds.includes('keys')) {
            this.nameKeysByTheirAliases(resources, aliases)
            // The names of the keys could not be read, so a key is not read as a
            // key that has none: the two views of one key say the same thing.
            if (read.unavailable) {
                for (const resource of resources) {
                    if (resource.type === 'key') resource.metadata.namesUnavailable = true
                }
            }
        }
        return filterBySearch(resources, query.search)
    }

    /**
     * The aliases that name each key.
     *
     * <p>An alias is a friendly name for a key, and it is the name the operator
     * knows it by: a key has no name of its own, so an ARN is all the console
     * could offer. The alias names the key and the key is what the service
     * takes, so the key carries the names it was given and the console offers
     * it under one of them.
     */
    private nameKeysByTheirAliases(resources: CloudResource[], aliases: Alias[]): void {
        for (const resource of resources) {
            if (resource.type !== 'key') continue
            const names = namesOfKey(aliases, String(resource.metadata.arn))
            if (names.length > 0) resource.metadata.names = names
        }
    }

    async count(query: ResourceQuery = {}): Promise<number> {
        if (query.search) return (await this.list(query)).length
        const kind = optionalKind(query.filters?.kind)
        const kinds = kind ? [kind] : [...PAYMENT_CRYPTOGRAPHY_KINDS]
        const counts = await Promise.all(kinds.map(async (each) => {
            if (each === 'aliases') return (await this.listAliases()).length
            return (await this.listKeyArns()).length
        }))
        return counts.reduce((total, count) => total + count, 0)
    }

    async get(id: string): Promise<CloudResource | null> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            const alias = await this.describeAlias(identifier)
            return alias ? toAliasResource(alias) : null
        }
        const key = await this.describe(identifier)
        if (!key) return null
        // The tags, the certificate and the policy are reads of their own and do
        // not depend on each other, so they are asked together rather than one
        // after the other. All three are addressed by the ARN the key resolved
        // to, because the service takes an ARN and a key may have been asked
        // for by an alias or a short id.
        const arn = key.KeyArn ?? identifier
        const [tags, certificate, policy, aliases] = await Promise.all([
            this.getTags(arn),
            this.publicKeyCertificate(arn, key),
            getKeyPolicy(this.client, arn),
            this.aliasesOf(arn),
        ])
        const resource = toResource(key, tags, certificate, policy)
        // The key carries the names it was given here as well as in the list, so
        // the two never disagree about what a key is called. The names are the
        // aliases that name this key, so the ones that name another key are
        // left out: the list path tells an alias from its key by the ARN, and
        // the detail path does the same.
        const names = namesOfKey(aliases.aliases, arn)
        if (names.length > 0) resource.metadata.names = names
        // The names that could not be read are said so, so a key whose aliases
        // could not be read is not read as a key that has none.
        if (aliases.unavailable) resource.metadata.namesUnavailable = true
        return resource
    }

    /**
     * The aliases that name one key, or the reason they could not be read.
     *
     * <p>The service lists the aliases of a key when it is asked for them, so
     * the key's own detail can say what it is called.
     *
     * <p>A read that fails leaves the names unknown and the key standing: a key
     * whose names could not be read is still a key, and the console says what
     * it does not know rather than losing the key with it. The marker is
     * published so a key whose aliases could not be read is not read as a key
     * that has none.
     */
    private async aliasesOf(keyArn: string): Promise<{aliases: Alias[]; unavailable: boolean}> {
        try {
            return {aliases: await this.listAliases(keyArn), unavailable: false}
        } catch {
            return {aliases: [], unavailable: true}
        }
    }

    /** The aliases of the account, or the reason they could not be read. */
    private async aliasesOfAccount(): Promise<{aliases: Alias[]; unavailable: boolean}> {
        try {
            return {aliases: await this.listAliases(), unavailable: false}
        } catch {
            return {aliases: [], unavailable: true}
        }
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        // The source is validated once against the sources the service names,
        // and the branch is taken on the validated value. A request that does
        // not say what it makes is refused: it would otherwise make a key where
        // the caller meant an alias.
        // The form names the source, and the kind the form used to name is
        // still read, so a client written against the older contract still
        // makes what it asked for. A request that names neither is refused:
        // it would otherwise make a key where the caller meant an alias.
        const named = optionalString(input.values.source, 'source') ?? optionalString(input.values.kind, 'kind')
        if (named === undefined) throw new RefusalError('source is required')
        const source = oneOf(named, PAYMENT_CRYPTOGRAPHY_SOURCES, 'source')
        if (source === 'import') {
            return this.importKey(input)
        }
        if (source === 'aliases') {
            return this.createAlias(input)
        }

        const keyUsage = oneOf(input.values.keyUsage, PAYMENT_CRYPTOGRAPHY_KEY_USAGES, 'keyUsage')
        const keyAlgorithm = algorithmFor(keyUsage, input.values.keyAlgorithm)
        const keyModesOfUse = modesOfUse(input.values, keyUsage)

        const res = await this.client.send(
            new CreateKeyCommand({
                KeyAttributes: {
                    KeyUsage: keyUsage,
                    KeyAlgorithm: keyAlgorithm,
                    KeyClass: keyClassForAlgorithm(keyAlgorithm),
                    KeyModesOfUse: keyModesOfUse,
                },
                Exportable: booleanValue(input.values.exportable, 'exportable', false),
                Enabled: booleanValue(input.values.enabled, 'enabled', true),
            }),
        )
        if (!res.Key) throw new RuntimeError('Payment Cryptography did not return the key it created')

        // A brand new key has no tags, so this skips the ListTagsForResource call.
        return toResource(res.Key, {tags: []})
    }

    /**
     * The material a key leaves under.
     *
     * <p>The wrapping key has to be one the reference allows: a key encryption key
     * that may wrap, and at least as strong as the key it carries. The matrix is
     * the reference's own, and it is in one place, so the panel and this agree
     * about it.
     */
    async exportKey(id: string, input: ExportKeyInput): Promise<ExportedKeyMaterial> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            throw new RefusalError('an alias is a name for a key; it is the key that leaves')
        }
        // The form names a resource, and the resource id carries its kind, so the
        // prefix is taken off before the runtime is asked about it.
        const wrappingKeyArn = targetKeyArn(input.wrappingKeyArn, 'wrappingKeyArn')

        const carried = await this.describe(identifier)
        if (!carried) throw new RefusalError(`the key ${identifier} is not there`)
        // A key that may not leave does not leave, and the service refuses it,
        // so the reason is given here rather than there. A key whose state the
        // service did not say is a key that may not leave either: a state that
        // is not read is not a permission.
        if (carried.Exportable !== true) {
            throw new RefusalError(
                carried.Exportable === false
                    ? `the key ${identifier} is not exportable, so its material does not leave`
                    : `the service did not say whether the key ${identifier} may leave, so its material does not leave`,
            )
        }
        // A key that is disabled does no work, and the service refuses to
        // export it, so the reason is given here rather than there.
        if (carried.Enabled !== true) {
            throw new RefusalError(
                carried.Enabled === false
                    ? `the key ${identifier} is not enabled, so its material does not leave`
                    : `the service did not say whether the key ${identifier} is enabled, so its material does not leave`,
            )
        }
        const wrapping = await this.requireWrappingKey(wrappingKeyArn)
        // The service takes an ARN, and a key may have been asked for by an alias
        // or a short id, so the two keys are addressed by the ARN they resolved
        // to rather than by the identifier the request named.
        const carriedArn = carried.KeyArn ?? identifier
        const wrappingArn = wrapping.KeyArn ?? wrappingKeyArn
        // A key may not carry itself, and the service refuses a key that does.
        // The two are compared by the ARN they resolved to, so a key that is
        // named two ways is caught as well.
        if (carriedArn === wrappingArn) {
            throw new RefusalError(`the key ${identifier} may not carry itself`)
        }

        const carriedAlgorithm = String(carried.KeyAttributes?.KeyAlgorithm ?? '')
        const wrappingAlgorithm = String(wrapping.KeyAttributes?.KeyAlgorithm ?? '')
        if (!mayWrapWith(carriedAlgorithm, wrappingAlgorithm)) {
            const allowed = wrappingAlgorithmsFor(carriedAlgorithm)
            // A state that was not read is named as such, so the refusal does
            // not leave a hole in the sentence.
            const carriedName = carriedAlgorithm || 'key of an unknown algorithm'
            const wrappingName = wrappingAlgorithm || 'key of an unknown algorithm'
            throw new RefusalError(
                `a ${carriedName} may not be carried by a ${wrappingName}: ` +
                'the wrapping key has to be at least as strong as the key it carries, ' +
                (allowed.length > 0
                    ? `so it may be one of ${allowed.join(', ')}`
                    : 'and the matrix names no key that may carry it'),
            )
        }

        return exportKeyTr31(this.client, carriedArn, wrappingArn)
    }

    /**
     * A key that comes in under a TR-31 block a key the account holds wraps.
     *
     * <p>An imported key carries its own attributes, so the block says what it is
     * and the form asks for the block and the wrapping key alone.
     */
    private async importKey(input: CreateResourceInput): Promise<CloudResource> {
        // The form names a resource, and the resource id carries its kind, so the
        // prefix is taken off before the runtime is asked about it.
        const wrappingKeyArn = targetKeyArn(input.values?.wrappingKeyArn, 'wrappingKeyArn')
        const wrappedKeyBlock = requiredString(input.values.wrappedKeyBlock, 'wrappedKeyBlock')
        // The choice the import group publishes, and not the one the key group
        // publishes: a field hidden by another answer keeps its value, so the
        // stale one would make the key disabled without the reader having
        // chosen that.
        const enabled = booleanValue(input.values.importEnabled, 'importEnabled', true)
        // The name is checked before the key is made, so a slip of the keyboard
        // does not leave a key behind.
        const aliasName = optionalString(input.values.importAliasName, 'importAliasName')
        if (aliasName) requiredAliasName(aliasName)

        // The block comes in under a key of the account, so the key is held to
        // the rules of that direction: a key that a block comes in under
        // unwraps it, where a key that a block leaves under wraps it.
        const wrapping = await this.requireUnwrappingKey(wrappingKeyArn)

        // The service takes an ARN, and a key may have been asked for by an alias
        // or a short id, so the key the block comes in under is addressed by the
        // ARN it resolved to rather than by the identifier the request named.
        // The answer carries the key the service made, so it is used as it is:
        // a read that fails after the key was made would turn a made key into a
        // failed import, and a retry would make a second key.
        const key = await importKeyTr31(
            this.client,
            wrapping.KeyArn ?? wrappingKeyArn,
            wrappedKeyBlock,
            enabled,
        )
        if (!key) throw new RuntimeError('Payment Cryptography did not return the key it imported')
        const arn = key.KeyArn ?? ''

        // The key that comes in is made by the service, and the service gives
        // it an identity of its own, so the name the operator knows it by is an
        // alias the console makes for it.
        const resource = toResource(key, {tags: []})
        if (aliasName) {
            try {
                await this.createAlias({values: {aliasName, aliasTargetKey: arn}})
                // The key carries the name it was just given, so the operator
                // sees it under the name they know it by.
                resource.metadata.names = [aliasName]
            } catch {
                // The key was made, so the import has happened; the name did
                // not. The key is returned rather than the import failed, so a
                // retry does not make a second key, and the console is told
                // that the name is unknown.
                resource.metadata.namesUnavailable = true
            }
        }

        return resource
    }

    /**
     * Deletion is scheduled, not immediate: the key is disabled and stays readable
     * until the waiting period ends, which is the reference's own behaviour.
     *
     * <p>An alias is removed at once, which is the reference's own behaviour too.
     */
    async delete(id: string): Promise<void> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            await this.client.send(new DeleteAliasCommand({AliasName: aliasNameOf(identifier)}))
            return
        }
        await this.client.send(new DeleteKeyCommand({KeyIdentifier: identifier}))
    }

    /**
     * The Regions a key is replicated to.
     *
     * <p>The route is the only way in, so this is what decides what the operation
     * does.
     */
    async setReplication(id: string, input: Record<string, unknown>): Promise<void> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            throw new RefusalError('an alias has no settings of its own; the key it names does')
        }
        // A request that says nothing at all is a fault of the caller, and it
        // is refused rather than read as a request to change nothing. A list is
        // an object too, so it is refused as well.
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            throw new RefusalError('the request must say which Regions to add or remove')
        }
        // The reference's own commands add and remove Regions, and the service
        // holds the set the key has, so the request says which Region to add
        // and which to remove rather than a set the service has to diff. A list
        // that is not there is a list of no Regions: a request that adds a
        // Region and says nothing about the ones that go says the ones that go
        // are none.
        const added = regionList(input.addReplicationRegions, 'addReplicationRegions')
        const removed = regionList(input.removeReplicationRegions, 'removeReplicationRegions')
        // A request that names no Region changes nothing, and a route that
        // answers it with a success says a write happened when none did. It is
        // refused.
        if (added.length === 0 && removed.length === 0) {
            throw new RefusalError('the request must say which Regions to add or remove')
        }
        // A Region named in both lists says two things about the same Region,
        // and the request is refused rather than resolved, because which of the
        // two would happen depends on the state the key is in.
        refuseAmbiguousRegions(added, removed)
        const key = await this.describe(identifier)
        // The Regions a key holds are the key's own state, and the rules of
        // its replication are read from there, so a key that is not there is
        // refused rather than changed blind.
        if (!key) {
            throw new NotFoundError('the key does not exist, so its Regions cannot be changed')
        }
        // A replica is read-only: the reference says a Replica Region key cannot
        // be configured to replicate to other Regions, so the API refuses what
        // it cannot do rather than sending a request the service would refuse.
        if (key.MultiRegionKeyType === 'REPLICA') {
            throw new RefusalError(
                'a replica is read-only, so the Regions it is replicated to are those of its primary',
            )
        }
        const primary = key.PrimaryRegion ?? null
        if (primary && (added.includes(primary) || removed.includes(primary))) {
            // The Region the primary is in is not a replica, and the reference
            // refuses it. It is refused here too, before anything is changed:
            // the Regions that are gone go first, so a request that named the
            // primary would take a replica away and then fail.
            throw new RefusalError(
                `the key is the primary in ${primary}, so it is not replicated to it`,
            )
        }
        // A replica is refused above, so the Regions the key holds are known
        // here and the key's own status names them.
        const current = replicationRegionsOf(key) ?? []
        // A Region the key already holds is not added again, and one it does not
        // hold is not taken away.
        const toAdd = added.filter((region) => !current.includes(region))
        const toRemove = removed.filter((region) => current.includes(region))
        // The Regions that are gone go first: a key that replicates to as many
        // Regions as it may would be refused another one, so a Region that is
        // replaced would fail to be replaced.
        // The commands take the ARN of the key, and the key was just read, so
        // the ARN it resolved to is what they are addressed by.
        const keyArn = key.KeyArn ?? identifier
        await removeReplicationRegions(this.client, keyArn, toRemove)
        try {
            await addReplicationRegions(this.client, keyArn, toAdd)
        } catch (error) {
            // The Regions that were taken away are put back, so a change that
            // failed leaves the key holding the Regions it held before. The
            // failure that is reported is the one that caused it, not one that
            // came of putting them back.
            await addReplicationRegions(this.client, keyArn, toRemove).catch(() => undefined)
            throw error
        }
    }

    /**
     * Whether a key may be used.
     *
     * <p>The route is the only way in, so this is what decides what the operation
     * does. StartKeyUsage and StopKeyUsage take a key ARN or an alias, so an
     * alias is passed through and the reference sets the usage of the key it
     * names.
     */
    async setUsage(id: string, input: Record<string, unknown>): Promise<void> {
        const {kind, identifier} = parseId(id)
        const enabled = input?.enabled
        if (enabled !== 'true' && enabled !== 'false' && enabled !== true && enabled !== false) {
            throw new RefusalError('the enabled member of the request must say whether the key may be used')
        }
        // StartKeyUsage and StopKeyUsage take a key ARN or an alias, so an alias
        // is passed through and the reference sets the usage of the key it
        // names.
        const keyIdentifier = kind === 'aliases' ? aliasNameOf(identifier) : identifier
        await setKeyUsage(this.client, keyIdentifier, enabled === true || enabled === 'true')
    }

    /**
     * The policy that lets another account use a key.
     *
     * <p>The route is the only way in, so this is what decides what the operation
     * does.
     */
    async setPolicy(id: string, input: Record<string, unknown>): Promise<void> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            throw new RefusalError('an alias has no settings of its own; the key it names does')
        }
        const policy = input?.policy
        // A request that says nothing about the policy is a fault of the caller,
        // and it is refused: reading it as a removal would take the policy away
        // from a key that still holds one.
        if (policy === undefined) {
            throw new RefusalError('the request must say what the policy is')
        }
        if (policy !== null && typeof policy !== 'string') {
            throw new RefusalError('the policy of the request must be the policy document itself')
        }
        // The policy is written against the ARN of the key, because the service's
        // ResourceArn takes the ARN of the key: a key addressed by an alias or a
        // short id would otherwise be refused by the service with an error that
        // says nothing.
        const keyArn = isKeyArn(identifier) ? identifier : await this.resolvedArnOf(identifier)
        // An empty policy and an explicit null are the two ways a request says
        // the policy is gone, so it removes the one the key holds rather than
        // attaching nothing. The rule is one rule, and the feed that records
        // what this did asks the same one.
        if (isPolicyRemoval(policy)) {
            await deleteKeyPolicy(this.client, keyArn)
            return
        }
        // The checks above have refused everything that is neither the document
        // nor the removal, so what is left here is the document.
        await putKeyPolicy(this.client, keyArn, policy as string)
    }

    /**
     * The ARN of the key, from an identifier that is not one.
     *
     * <p>The service accepts an alias name and a short key id as well, so an
     * identifier that is not an ARN is resolved to the ARN the key has: the
     * policy commands take the ARN alone.
     */
    private async resolvedArnOf(identifier: string): Promise<string> {
        const key = await this.describe(identifier)
        if (!key) throw new NotFoundError(`the key ${identifier} is not there`)
        if (!key.KeyArn) {
            throw new RefusalError(`the key ${identifier} has no ARN, so its policy cannot be changed`)
        }
        return key.KeyArn
    }

    async updateTags(id: string, tags: Record<string, string | null>): Promise<void> {
        const {kind, identifier} = parseId(id)
        if (kind === 'aliases') {
            // An alias carries no tags of its own: the tags belong to the key it names.
            throw new RefusalError('an alias carries no tags of its own; the key it names does')
        }

        const added = Object.entries(tags).filter((entry): entry is [string, string] => entry[1] !== null)
        const removed = Object.keys(tags).filter((key) => tags[key] === null)

        if (added.length > 0) {
            await this.client.send(
                new TagResourceCommand({
                    ResourceArn: identifier,
                    Tags: added.map(([key, value]) => ({Key: key, Value: value})),
                }),
            )
        }
        if (removed.length > 0) {
            await this.client.send(new UntagResourceCommand({ResourceArn: identifier, TagKeys: removed}))
        }
    }

    /**
     * One page is enough to prove liveness without paging the whole account.
     *
     * The status is polled every few seconds, and the table's own list reads every
     * key in full, so the probe reads one page rather than the account.
     */
    async health(): Promise<void> {
        await this.client.send(new ListKeysCommand({MaxResults: 1}))
    }

    /** ListKeys pages at 100 keys, so an account past that would silently truncate. */
    private async listKeyArns(): Promise<string[]> {
        const arns: string[] = []
        let nextToken: string | undefined

        do {
            const res = await this.client.send(
                new ListKeysCommand({
                    MaxResults: LIST_PAGE_SIZE,
                    ...(nextToken ? {NextToken: nextToken} : {}),
                }),
            )
            for (const key of res.Keys ?? []) {
                if (key.KeyArn) arns.push(key.KeyArn)
            }
            nextToken = res.NextToken
        } while (nextToken)

        return arns
    }

    /** One kind of resource: the keys, or the aliases that name them. */
    private async listKind(kind: PaymentCryptographyKind, aliases: Alias[]): Promise<CloudResource[]> {
        if (kind === 'aliases') {
            return aliases.map(toAliasResource)
        }

        const arns = await this.listKeyArns()
        const resources = await Promise.all(
            arns.map(async (arn) => {
                const key = await this.describe(arn)
                return key ? toResource(key, {tags: []}) : null
            }),
        )
        return resources.filter((resource): resource is CloudResource => resource !== null)
    }

    /** ListAliases pages like ListKeys, so an account past that would be truncated. */
    private async listAliases(keyArn?: string): Promise<Alias[]> {
        const aliases: Alias[] = []
        let nextToken: string | undefined

        do {
            const res = await this.client.send(
                new ListAliasesCommand({
                    MaxResults: LIST_PAGE_SIZE,
                    ...(keyArn ? {KeyArn: keyArn} : {}),
                    ...(nextToken ? {NextToken: nextToken} : {}),
                }),
            )
            aliases.push(...(res.Aliases ?? []))
            nextToken = res.NextToken
        } while (nextToken)

        return aliases
    }

    /** An alias, by the name it goes under. */
    private async describeAlias(identifier: string): Promise<Alias | null> {
        try {
            const res = await this.client.send(new GetAliasCommand({AliasName: aliasNameOf(identifier)}))
            return res.Alias ?? null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }

    /** An alias points at a key, and the reference refuses one that points at none. */
    private async createAlias(input: CreateResourceInput): Promise<CloudResource> {
        const aliasName = requiredAliasName(input.values.aliasName)
        const targetKey = targetKeyArn(input.values.aliasTargetKey, 'aliasTargetKey')

        const res = await this.client.send(new CreateAliasCommand({AliasName: aliasName, KeyArn: targetKey}))
        if (!res.Alias) throw new RuntimeError('Payment Cryptography did not return the alias it created')

        return toAliasResource(res.Alias)
    }

    private async describe(id: string): Promise<Key | null> {
        try {
            const res = await this.client.send(new GetKeyCommand({KeyIdentifier: id}))
            return res.Key ?? null
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }

    /**
     * The key a block is wrapped under, held to the rules the reference holds
     * it to.
     *
     * <p>The export and the import path both wrap a block under a key of the
     * account, so both refuse the same keys: a key that is not there, a key
     * whose usage may not wrap a key, a key that is not allowed to wrap and a
     * disabled key.
     */
    private async requireWrappingKey(wrappingKeyArn: string): Promise<Key> {
        return this.requireWrappingKeyOf(wrappingKeyArn, modesAllowWrapping, 'wrap')
    }

    /**
     * The key a block comes in under, which unwraps it rather than wraps it.
     *
     * <p>The reference names the wrapping key by its usage and its modes of use,
     * and the two differ between the two directions: a key that leaves under a
     * block wraps it, and a key that a block comes in under unwraps it.
     */
    private async requireUnwrappingKey(wrappingKeyArn: string): Promise<Key> {
        return this.requireWrappingKeyOf(wrappingKeyArn, modesAllowUnwrapping, 'unwrap')
    }

    /**
     * The key a block is wrapped under, held to the rule of the direction it
     * is used in.
     */
    private async requireWrappingKeyOf(
        wrappingKeyArn: string,
        allows: (modes: KeyModesOfUse | undefined) => boolean,
        direction: 'wrap' | 'unwrap',
    ): Promise<Key> {
        const wrapping = await this.describe(wrappingKeyArn)
        if (!wrapping) throw new RefusalError(`the wrapping key ${wrappingKeyArn} is not there`)

        // The reference names the wrapping key by its usage: a key encryption key
        // or a key block protection key. A key with any other usage may not wrap
        // or unwrap a key, so it is refused here rather than by the service.
        const usage = String(wrapping.KeyAttributes?.KeyUsage ?? '')
        if (!isWrappingUsage(usage)) {
            const verb = direction === 'wrap' ? 'wrap' : 'unwrap'
            throw new RefusalError(
                `the wrapping key ${wrappingKeyArn} has the usage ${usage || 'of an unknown usage'}, ` +
                `which may not ${verb} a key: a wrapping key has to be one of ${PAYMENT_CRYPTOGRAPHY_WRAPPING_USAGES.join(', ')}`,
            )
        }
        // A key that is allowed to encrypt may not wrap a block, and a key that
        // is not enabled does no work at all. A key whose enabled state was not
        // read is not a key that may wrap either: a state that is not read is
        // not a permission, the same way the modes of use are not one.
        if (!allows(wrapping.KeyAttributes?.KeyModesOfUse)) {
            throw new RefusalError(
                direction === 'wrap'
                    ? `the wrapping key ${wrappingKeyArn} is not allowed to wrap a key`
                    : `the wrapping key ${wrappingKeyArn} is not allowed to unwrap a key`,
            )
        }
        if (wrapping.Enabled !== true) {
            throw new RefusalError(
                wrapping.Enabled === false
                    ? `the wrapping key ${wrappingKeyArn} is not enabled`
                    : `the wrapping key ${wrappingKeyArn} does not say whether it is enabled`,
            )
        }
        return wrapping
    }

    /**
     * The certificate of an asymmetric key, which the reference signs and hands out
     * for the key's public half.
     *
     * <p>A symmetric key has no public half and so no certificate, and the reference
     * refuses the question, so it is only asked of a key that has a pair. The
     * certificate belongs to the key's detail rather than to the table, so it is read
     * when a key is inspected and not for every row.
     *
     * <p>The certificate is enrichment, so a failure degrades the inspector rather
     * than the request, the way the tag lookup does: it is reported as unreadable
     * and the key itself is still shown.
     */
    private async publicKeyCertificate(identifier: string, key: Key): Promise<CertificateLookup> {
        const keyClass = key.KeyAttributes?.KeyClass
        // A key whose class was not read is neither a pair nor a symmetric key, so
        // the question of a certificate was never asked of it.
        if (keyClass === undefined) {
            return {state: PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES.unknown}
        }
        if (keyClass !== PAYMENT_CRYPTOGRAPHY_KEY_CLASSES.pair) {
            return {state: PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES.noPublicHalf}
        }
        try {
            const res = await this.client.send(
                // The certificate is addressed by the key's ARN, which is what the
                // service takes, and a key may have been asked for by an alias or a
                // short id.
                new GetPublicKeyCertificateCommand({KeyIdentifier: key.KeyArn ?? identifier}),
            )
            if (!res.KeyCertificate) {
                // The service answered about the leaf only, so the chain is left
                // absent rather than claimed to be none.
                return {state: PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES.unsigned, certificate: null}
            }
            return {
                state: PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES.signed,
                certificate: res.KeyCertificate,
                // The service hands out the chain with the certificate, so both are
                // published: the leaf alone cannot be verified against anything.
                ...(res.KeyCertificateChain !== undefined ? {chain: res.KeyCertificateChain} : {}),
            }
        } catch (error) {
            // The reference gives a refusal one meaning: a denied permission, a
            // throttled service, a key that is gone or a request whose parameters
            // are invalid. The adapter already knows whether the key has a public
            // half, so it never asks the service about a key that has none, and
            // every refusal here is a read that did not come: the console is told
            // which one it was rather than told the service signed no certificate.
            return {state: PAYMENT_CRYPTOGRAPHY_CERTIFICATE_STATES.unreadable}
        }
    }

    /**
     * Tags are enrichment, so a failure degrades the inspector rather than the
     * request, and is reported so it cannot pass for an untagged key.
     */
    private async getTags(id: string): Promise<TagLookup> {
        const tags: KeyTag[] = []
        let nextToken: string | undefined

        try {
            do {
                const res = await this.client.send(
                    new ListTagsForResourceCommand({
                        ResourceArn: id,
                        ...(nextToken ? {NextToken: nextToken} : {}),
                    }),
                )
                for (const tag of res.Tags ?? []) {
                    tags.push({key: tag.Key ?? '', value: tag.Value ?? ''})
                }
                nextToken = res.NextToken
            } while (nextToken)
        } catch {
            // Keep whatever pages already arrived rather than discarding them.
            return {tags, unavailable: true}
        }

        return {tags}
    }
}

/**
 * The names one key is given by, the aliases that name it.
 *
 * <p>The list and the detail of one key read the same names this way, so the
 * two never disagree about what a key is called.
 */
function namesOfKey(aliases: Alias[], keyArn: string): string[] {
    return aliases
        .filter((alias) => alias.KeyArn === keyArn)
        .map((alias) => alias.AliasName)
        .filter((name): name is string => Boolean(name))
}

/**
 * The algorithm a key is made of, for the usage it is made for.
 *
 * The usage binds the key to its purpose, so a key whose algorithm does not serve
 * that purpose is refused. The local runtime is more permissive here than the
 * reference, so this table, not the runtime, is the authority.
 */
function algorithmFor(
    keyUsage: PaymentCryptographyKeyUsage,
    raw: unknown,
): PaymentCryptographyKeyAlgorithm {
    const allowed = algorithmsForUsage(keyUsage)
    const requested = oneOf(raw, PAYMENT_CRYPTOGRAPHY_KEY_ALGORITHMS, 'keyAlgorithm', allowed[0])

    if (!(allowed as readonly string[]).includes(requested)) {
        throw new RefusalError(
            `keyAlgorithm ${requested} is not valid for keyUsage ${keyUsage}; use one of ${allowed.join(', ')}`,
        )
    }
    return requested
}

/**
 * The modes of use the key is made with.
 *
 * A mode says what the key may be used for, so a key with none of them does no
 * work. The reference allows a fixed set of combinations of them per usage, so a
 * combination that is not one of those is refused and the ones that are named.
 */
function modesOfUse(values: Record<string, unknown>, keyUsage: PaymentCryptographyKeyUsage): KeyModesOfUse {
    const modes: KeyModesOfUse = {}

    for (const mode of PAYMENT_CRYPTOGRAPHY_MODES_OF_USE) {
        const value = values[`mode${mode}`]
        if (value === undefined || value === null || value === '') continue
        // A mode is a yes or a no, so anything else is a fault of the caller rather
        // than a quiet "no".
        if (booleanValue(value, `mode${mode}`)) {
            modes[mode] = true
        }
    }

    const allowed = Object.keys(modes) as PaymentCryptographyModeOfUse[]
    const combinations = PAYMENT_CRYPTOGRAPHY_USAGE_RULES[keyUsage].modes
    if (!combinations.some((combination) => sameModes(combination, allowed))) {
        throw new RefusalError(
            `the modes of use ${labelModes(allowed)} are not valid for keyUsage ${keyUsage}; ` +
            `use one of ${combinations.map(labelModes).join(', ')}`,
        )
    }
    return modes
}

/** Whether two sets of modes of use are the same, whatever order they are in. */
function sameModes(combination: ModeCombination, allowed: readonly PaymentCryptographyModeOfUse[]): boolean {
    if (combination.length !== allowed.length) return false
    const left = orderedModes(combination)
    const right = orderedModes(allowed)
    return left.every((mode, index) => mode === right[index])
}

/**
 * A combination of modes of use, for a message.
 *
 * The modes are in the order the reference names them in, so a combination reads the
 * way the reference's own table writes it.
 */
function labelModes(modes: readonly PaymentCryptographyModeOfUse[]): string {
    return modes.length === 0 ? 'none' : orderedModes(modes).join('+')
}

function orderedModes(modes: readonly PaymentCryptographyModeOfUse[]): PaymentCryptographyModeOfUse[] {
    return [...modes].sort((a, b) => PAYMENT_CRYPTOGRAPHY_MODES_OF_USE.indexOf(a) - PAYMENT_CRYPTOGRAPHY_MODES_OF_USE.indexOf(b))
}

/**
 * The Regions a key is replicated to, or none when the service did not say.
 *
 * <p>The key's own status names them, and the primary Region is not one of
 * them: it is where the key is. A key that is not part of a replication
 * carries no status at all, and a key that is in no replication is replicated
 * to no other Region.
 *
 * <p>A replica is answered with the kind of the key and its primary Region
 * alone: the Regions it is replicated to are its primary's, and the service
 * does not say them. They are not published as none, which is not what the
 * service said.
 */
function replicationRegionsOf(key: Key): string[] | undefined {
    if (key.MultiRegionKeyType === 'REPLICA') return undefined
    const status = key.ReplicationStatus
    if (!status) return []
    return Object.keys(status).filter((region) => region !== key.PrimaryRegion)
}

function toResource(
    key: Key,
    tagLookup: TagLookup,
    // A row of the table, or a key that was just made, has had no certificate
    // read, so it carries no state at all.
    certificateLookup: CertificateLookup = {},
    // The policy is read with the key, and a policy that could not be read is
    // said rather than taken for none.
    policyLookup?: KeyPolicyLookup,
): CloudResource {
    const arn = key.KeyArn ?? ''

    return {
        id: `${PAYMENT_CRYPTOGRAPHY_KIND_PREFIX.keys}/${arn}`,
        // A payment key has no name of its own: the ARN is its identity.
        name: arn,
        cloud: 'aws',
        service: 'paymentcryptography',
        type: 'key',
        region: regionFromArn(arn),
        createdAt: key.CreateTimestamp ? key.CreateTimestamp.toISOString() : null,
        status: key.KeyState ?? null,
        metadata: {
            arn,
            keyClass: key.KeyAttributes?.KeyClass,
            keyUsage: key.KeyAttributes?.KeyUsage,
            keyAlgorithm: key.KeyAttributes?.KeyAlgorithm,
            keyModesOfUse: key.KeyAttributes?.KeyModesOfUse,
            // Whether the key may wrap another one is the service's to say, so it
            // is published with the key rather than worked out by the console
            // from the usage and the modes of use.
            mayWrap: mayWrapKey(
                key.KeyAttributes?.KeyUsage,
                key.KeyAttributes?.KeyModesOfUse,
                key.Enabled,
            ),
            // Whether the key may unwrap a block that comes in under it is the
            // other half of the same question, and it is published as well: a
            // key that comes in under a block is unwrapped by it.
            mayUnwrap: mayUnwrapKey(
                key.KeyAttributes?.KeyUsage,
                key.KeyAttributes?.KeyModesOfUse,
                key.Enabled,
            ),
            keyCheckValue: key.KeyCheckValue,
            keyCheckValueAlgorithm: key.KeyCheckValueAlgorithm,
            keyOrigin: key.KeyOrigin,
            enabled: key.Enabled,
            exportable: key.Exportable,
            usageStartTimestamp: isoDate(key.UsageStartTimestamp),
            usageStopTimestamp: isoDate(key.UsageStopTimestamp),
            deletePendingTimestamp: isoDate(key.DeletePendingTimestamp),
            deleteTimestamp: isoDate(key.DeleteTimestamp),
            multiRegionKeyType: key.MultiRegionKeyType,
            primaryRegion: key.PrimaryRegion,
            // The Regions the key is replicated to are published where the key
            // is read, so the console does not work them out for itself. A
            // replica carries none, because the service did not say them.
            replicationRegions: replicationRegionsOf(key),
            // The certificate is published only where it was read, so a row that
            // was never inspected does not claim that the key has none. The
            // state says which of the five it is, so the console does not have
            // to work it out from the key's class, and it is published only
            // where the question was asked, so it never contradicts the key
            // class above.
            ...(certificateLookup.certificate !== undefined
                ? {publicKeyCertificate: certificateLookup.certificate}
                : {}),
            ...(certificateLookup.chain !== undefined
                ? {publicKeyCertificateChain: certificateLookup.chain}
                : {}),
            ...(certificateLookup.state !== undefined
                ? {publicKeyCertificateState: certificateLookup.state}
                : {}),
            ...policyMetadata(policyLookup),
            tags: tagLookup.tags,
            ...(tagLookup.unavailable ? {tagsUnavailable: true} : {}),
        },
    }
}

/**
 * The policy of a key, as the metadata carries it.
 *
 * <p>The policy is published only where it was read: a row of the table carries
 * none, because it never read one. A read that failed is said so, so it cannot
 * pass for a key that holds none.
 *
 * <p>The three states cannot happen at once, so the type keeps them apart and
 * the order these are checked in does not decide what is published: a lookup
 * that failed carries no policy, and a lookup the runtime cannot answer
 * carries neither.
 *
 * <p>A runtime that does not serve the operation is published as its own state,
 * because it is not a policy that could not be read: the runtime has no policies
 * yet, and the console says so rather than blaming the call.
 */
function policyMetadata(policyLookup: KeyPolicyLookup | undefined): Record<string, unknown> {
    if (!policyLookup) return {}
    if (policyLookup.policy !== null) return {keyPolicy: policyLookup.policy}
    if (policyLookup.unsupported) return {keyPolicyUnsupported: true}
    if (policyLookup.unavailable) return {keyPolicyUnavailable: true}
    return {keyPolicy: null}
}

/**
 * An alias, which is a name for a key.
 *
 * <p>The reference's own alias list carries the name and the key it points at, and
 * nothing else: an alias has no attributes of its own, so the row shows the key's
 * name and leaves the key's own columns empty.
 */
function toAliasResource(alias: Alias): CloudResource {
    const name = alias.AliasName ?? ''
    const identifier = name.startsWith(ALIAS_PREFIX) ? name.slice(ALIAS_PREFIX.length) : name

    return {
        id: `${PAYMENT_CRYPTOGRAPHY_KIND_PREFIX.aliases}/${identifier}`,
        name,
        cloud: 'aws',
        service: 'paymentcryptography',
        type: 'alias',
        // An alias is regional, and it is in the region of the key it names.
        region: regionFromArn(alias.KeyArn),
        createdAt: null,
        status: null,
        metadata: {
            aliasName: name,
            // An alias is named by the alias it is, which is its own name.
            names: name ? [name] : [],
            targetKeyArn: alias.KeyArn ?? null,
            tags: [],
        },
    }
}

/**
 * The kind and the identifier of a resource id.
 *
 * <p>The explorer holds several kinds in one table, so the id says which kind it is:
 * `key/<arn>` for a key and `alias/<name>` for an alias. The name is the one the
 * alias goes under, without the `alias/` the reference's own name carries.
 */
function parseId(id: string): {kind: PaymentCryptographyKind; identifier: string} {
    const slash = id.indexOf('/')
    if (slash < 0) {
        throw new RefusalError(`the resource id ${id} names no kind`)
    }
    const prefix = id.slice(0, slash)
    const kind = kindForPrefix(prefix)
    return {kind, identifier: id.slice(slash + 1)}
}

function kindForPrefix(prefix: string): PaymentCryptographyKind {
    for (const kind of PAYMENT_CRYPTOGRAPHY_KINDS) {
        if (PAYMENT_CRYPTOGRAPHY_KIND_PREFIX[kind] === prefix) return kind
    }
    throw new RefusalError(`the resource id names the unknown kind ${prefix}`)
}

/** The kind a request asks for, or none when it asks for every kind. */
function optionalKind(value: unknown): PaymentCryptographyKind | undefined {
    if (value === undefined || value === null || value === '') return undefined
    return oneOf(value, PAYMENT_CRYPTOGRAPHY_KINDS, 'kind')
}

/**
 * The key an alias points at.
 *
 * <p>The form offers the keys the account holds, by the id the console knows them
 * by, and an ARN is accepted as well for a caller that has one. The reference names
 * a key that exists, so the alias never names one that is not there yet.
 *
 * <p>The field is named by the caller, so the refusal is about the field the
 * caller asked for rather than about one this helper made up.
 */
function targetKeyArn(value: unknown, field: string): string {
    const raw = requiredString(value, field)
    const prefix = `${PAYMENT_CRYPTOGRAPHY_KIND_PREFIX.keys}/`
    return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
}

/**
 * The name the reference gives an alias, which carries the `alias/` prefix.
 *
 * <p>parseId removes exactly one prefix, and the name may itself begin with one
 * (`alias/alias/foo` is the alias named `alias/foo`), so the one removed is always
 * restored rather than guessed from what the identifier starts with.
 */
function aliasNameOf(identifier: string): string {
    return `${ALIAS_PREFIX}${identifier}`
}

/**
 * The name an alias is created under.
 *
 * <p>The reference's own rule: the name begins with `alias/` and holds only letters,
 * digits, slashes, underscores and dashes.
 */
function requiredAliasName(value: unknown): string {
    const name = requiredString(value, 'aliasName')
    if (!ALIAS_NAME_PATTERN.test(name)) {
        throw new RefusalError(
            'aliasName must begin with "alias/" and hold only letters, digits, slashes, underscores and dashes',
        )
    }
    return name
}

function isoDate(value: Date | undefined): string | null {
    return value ? value.toISOString() : null
}

/** Matches on the ARN and the usage, because the ARN alone says nothing of the key. */
function filterBySearch(resources: CloudResource[], search?: string): CloudResource[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return resources

    return resources.filter((resource) => {
        const usage = String(resource.metadata.keyUsage ?? '').toLowerCase()
        if (resource.name.toLowerCase().includes(normalized) || usage.includes(normalized)) return true
        // A key is known by the name it was given, so the search finds it by
        // that name and not only by its ARN.
        const names: unknown[] = Array.isArray(resource.metadata.names) ? resource.metadata.names : []
        return names.some((each) => typeof each === 'string' && each.toLowerCase().includes(normalized))
    })
}

function optionalString(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    if (typeof value !== 'string') throw new RefusalError(`${field} must be a string`)
    return value
}

function requiredString(value: unknown, field: string): string {
    const raw = optionalString(value, field)?.trim()
    if (!raw) throw new RefusalError(`${field} is required`)
    return raw
}

/**
 * The Regions a request names, or none when it names none.
 *
 * <p>A list that is not there is a list of no Regions: a request that adds a
 * Region and says nothing about the ones that go says the ones that go are
 * none. A list that is there and is not a list of Region names is a fault of
 * the caller and is refused. A name that names no Region is refused as well,
 * because the console's Region field is free text, and the same Region named
 * twice is one Region, so the list holds it once.
 */
function regionList(value: unknown, field: string): string[] {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.some((region) => typeof region !== 'string')) {
        throw new RefusalError(`the ${field} of the request must be a list of Region names`)
    }
    // A Region is kept under the name the catalog knows it by, and that is its
    // lower-case name, so a name that differs only in case is the same Region
    // rather than two. The names are folded here, so the diff against the
    // Regions the key holds is a diff of Region names.
    const names = value.map((region) => region.trim().toLowerCase())
    if (names.some((region) => region === '')) {
        throw new RefusalError(`the ${field} of the request must not hold a blank Region name`)
    }
    return [...new Set(names)]
}

/**
 * A Region named in both lists is ambiguous.
 *
 * <p>Which of the two would win depends on the state the key happens to be in,
 * so the request is refused rather than resolved.
 */
function refuseAmbiguousRegions(added: string[], removed: string[]): void {
    const ambiguous = added.filter((region) => removed.includes(region))
    if (ambiguous.length === 0) return
    throw new RefusalError(
        `the request names ${ambiguous.length > 1 ? 'the Regions' : 'the Region'} ${ambiguous.join(', ')} both to add and to remove`,
    )
}

/**
 * A yes-or-no member of the create form, which arrives as the text of the answer
 * the form offered. Anything else is a fault of the caller, not a quiet "no".
 */
function booleanValue(value: unknown, field: string, fallback = false): boolean {
    const raw = optionalString(value, field)
    if (raw === undefined) return fallback
    if (raw === 'true') return true
    if (raw === 'false') return false
    throw new RefusalError(`${field} must be either true or false`)
}

/**
 * Keeps create honest about the schema: a value the form never offers would be
 * rejected by the service anyway, and failing here gives a typed error instead.
 */
function oneOf<T extends readonly string[]>(
    value: unknown,
    allowed: T,
    field: string,
    fallback: T[number] = allowed[0] as T[number],
): T[number] {
    const raw = optionalString(value, field)
    if (raw === undefined) return fallback
    if (!allowed.includes(raw)) {
        throw new RefusalError(`${field} must be one of ${allowed.join(', ')}`)
    }
    return raw as T[number]
}
