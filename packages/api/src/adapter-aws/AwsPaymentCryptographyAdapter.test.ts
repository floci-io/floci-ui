import {describe, expect, test} from 'bun:test'
import {readFileSync} from 'node:fs'
import {
    CreateAliasCommand,
    CreateKeyCommand,
    DeleteAliasCommand,
    DeleteKeyCommand,
    ExportKeyCommand,
    GetAliasCommand,
    GetKeyCommand,
    GetResourcePolicyCommand,
    ListAliasesCommand,
    GetPublicKeyCertificateCommand,
    ImportKeyCommand,
    ListKeysCommand,
    ListTagsForResourceCommand,
    type PaymentCryptographyClient,
    TagResourceCommand,
    UntagResourceCommand,
} from '@aws-sdk/client-payment-cryptography'
import {AwsPaymentCryptographyAdapter} from './AwsPaymentCryptographyAdapter'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'

type SendResult = Record<string, unknown>

/** Minimal PaymentCryptographyClient stub that records the commands it was sent. */
function stubClient(handler: (command: object) => SendResult | Promise<SendResult>) {
    const sent: object[] = []
    const client = {
        async send(command: object) {
            sent.push(command)
            return handler(command)
        },
    } as unknown as PaymentCryptographyClient
    return {client, sent}
}

/**
 * The doc block that sits above each method of a file, by the method's name.
 *
 * <p>A block that documents nothing is a block stacked on another one, so the
 * map says where the blocks of the file really are.
 */
function documentedMethods(source: string): Map<string, string> {
    const documented = new Map<string, string>()
    const pattern = /((?:\/\*\*[\s\S]*?\*\/\s*)+)(?:public |private |protected )?(?:async )?([A-Za-z_]\w*)\s*\(/g
    for (const match of source.matchAll(pattern)) {
        documented.set(match[2], match[1])
    }
    return documented
}

const ARN = 'arn:aws:payment-cryptography:us-east-1:000000000000:key/4a1b2c3d4e5f60718293a4b5c6d7e8f9'
const OTHER_ARN = 'arn:aws:payment-cryptography:us-east-1:000000000000:key/9f8e7d6c5b4a39281706f5e4d3c2b1a0'

/** A resource id carries the kind it is, because the explorer holds both in one table. */
const KEY_ID = `key/${ARN}`
const OTHER_KEY_ID = `key/${OTHER_ARN}`
const ALIAS_NAME = 'alias/ExampleAlias'
const ALIAS_ID = 'alias/ExampleAlias'

const attributes = {
    KeyClass: 'SYMMETRIC_KEY',
    KeyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
    KeyAlgorithm: 'AES_256',
    KeyModesOfUse: {Encrypt: true, Decrypt: true, Wrap: true, Unwrap: true, DeriveKey: false, Sign: false, Verify: false, Generate: false, NoRestrictions: false},
}

const alias = {
    AliasName: ALIAS_NAME,
    KeyArn: ARN,
}

const key = {
    KeyArn: ARN,
    KeyAttributes: attributes,
    KeyCheckValue: '3F2A1B',
    KeyCheckValueAlgorithm: 'CMAC',
    Enabled: true,
    // A key that may leave, so the export tests are about the wrapping key
    // rather than about the key that leaves.
    Exportable: true,
    KeyState: 'CREATE_COMPLETE',
    KeyOrigin: 'AWS_PAYMENT_CRYPTOGRAPHY',
    CreateTimestamp: new Date('2026-11-04T09:15:00.000Z'),
}

/** Routes each command to the response the real runtime gives for it. */
function runtimeStub(overrides: Record<string, SendResult | (() => never)> = {}) {
    const respond = (name: string, fallback: SendResult): SendResult => {
        const value = overrides[name]
        if (typeof value === 'function') return value()
        return value ?? fallback
    }
    return stubClient((command) => {
        if (command instanceof ListKeysCommand) return respond('list', {Keys: [key]})
        if (command instanceof GetKeyCommand) return respond('get', {Key: key})
        if (command instanceof CreateKeyCommand) return respond('create', {Key: key})
        if (command instanceof DeleteKeyCommand) return respond('delete', {Key: key})
        if (command instanceof ListAliasesCommand) return respond('listAliases', {Aliases: []})
        if (command instanceof GetAliasCommand) return respond('getAlias', {Alias: alias})
        if (command instanceof CreateAliasCommand) return respond('createAlias', {Alias: alias})
        if (command instanceof DeleteAliasCommand) return respond('deleteAlias', {})
        if (command instanceof GetPublicKeyCertificateCommand) {
            return respond('certificate', {KeyCertificate: 'CERTIFICATE-PEM'})
        }
        if (command instanceof ListTagsForResourceCommand) return respond('tags', {Tags: []})
        if (command instanceof GetResourcePolicyCommand) return respond('policy', {})
        if (command instanceof TagResourceCommand) return respond('tag', {})
        if (command instanceof UntagResourceCommand) return respond('untag', {})
        return {}
    })
}

function notFound(): never {
    throw Object.assign(new Error('The key was not found.'), {
        name: 'ResourceNotFoundException',
        $metadata: {httpStatusCode: 400},
    })
}

/** The modes a key encryption key allows, the reference's Encrypt+Wrap combination. */
const ENCRYPT_AND_WRAP = {modeEncrypt: 'true', modeWrap: 'true'}

describe('AwsPaymentCryptographyAdapter', () => {
    test('identifies itself as the AWS payment cryptography adapter', () => {
        const adapter = new AwsPaymentCryptographyAdapter(runtimeStub().client)

        expect(adapter.cloud).toBe('aws')
        expect(adapter.service).toBe('paymentcryptography')
        expect(adapter.schema().cloud).toBe('aws')
        expect(adapter.schema().actions).toEqual(['list', 'create', 'delete', 'inspect'])
    })

    test('the form opens on the values the adapter falls back to', () => {
        const schema = new AwsPaymentCryptographyAdapter(runtimeStub().client).schema()
        const usage = schema.fields.find((field) => field.name === 'keyUsage')
        const algorithm = schema.fields.find((field) => field.name === 'keyAlgorithm')
        const exportable = schema.fields.find((field) => field.name === 'exportable')
        const enabled = schema.fields.find((field) => field.name === 'enabled')

        // A select the form leaves on its default entry would show "Default" and
        // save something the page never showed, so the usage names its value. The
        // algorithm cannot: the one it saves depends on the usage, so it is left
        // unset and the adapter chooses it from the usage's own table.
        expect(usage?.defaultValue).toBe('TR31_B0_BASE_DERIVATION_KEY')
        expect(algorithm?.defaultValue).toBeUndefined()
        expect(exportable?.defaultValue).toBe('false')
        expect(enabled?.defaultValue).toBe('true')
    })

    describe('list', () => {
        test('returns the empty list when the account has no keys', async () => {
            const {client} = runtimeStub({list: {Keys: []}})

            expect(await new AwsPaymentCryptographyAdapter(client).list()).toEqual([])
        })

        test('maps a key onto the table columns', async () => {
            const {client, sent} = runtimeStub()

            const [row] = await new AwsPaymentCryptographyAdapter(client).list()

            // The keys and the aliases are read in parallel, so the list is one
            // ListKeys, one ListAliases and a GetKey for the key.
            expect(sent.filter((command) => command instanceof ListKeysCommand)).toHaveLength(1)
            expect(sent.filter((command) => command instanceof ListAliasesCommand)).toHaveLength(1)
            expect(row).toMatchObject({
                id: KEY_ID,
                name: ARN,
                cloud: 'aws',
                service: 'paymentcryptography',
                type: 'key',
                region: 'us-east-1',
                status: 'CREATE_COMPLETE',
                createdAt: '2026-11-04T09:15:00.000Z',
            })
            expect(row?.metadata).toMatchObject({
                keyClass: 'SYMMETRIC_KEY',
                keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
                keyAlgorithm: 'AES_256',
                keyCheckValue: '3F2A1B',
                enabled: true,
                exportable: true,
            })
        })

        test('a key carries the names it was given', async () => {
            const {client} = runtimeStub({
                listAliases: {Aliases: [{AliasName: 'alias/card-cvk', KeyArn: ARN}]},
            })

            const rows = await new AwsPaymentCryptographyAdapter(client).list()
            const keyRow = rows.find((row) => row.type === 'key')

            // A key has no name of its own, so an alias is the name the
            // operator knows it by.
            expect(keyRow?.metadata.names).toEqual(['alias/card-cvk'])
        })

        test('a key no alias names carries no name', async () => {
            const {client} = runtimeStub()

            const rows = await new AwsPaymentCryptographyAdapter(client).list()
            const keyRow = rows.find((row) => row.type === 'key')

            expect(keyRow?.metadata.names).toBeUndefined()
        })

        test('the search finds a key by the name it was given', async () => {
            const {client} = runtimeStub({
                listAliases: {Aliases: [{AliasName: 'alias/card-cvk', KeyArn: ARN}]},
            })

            const rows = await new AwsPaymentCryptographyAdapter(client).list({search: 'card-cvk'})

            // An ARN is not something an operator remembers, and the name it
            // was given is. The alias is found by its own name as well.
            expect(rows.map((row) => row.id)).toContain(KEY_ID)
            expect(rows.map((row) => row.id)).toContain('alias/card-cvk')
        })

        test("a key's detail carries the names it was given", async () => {
            const {client} = runtimeStub({
                listAliases: {Aliases: [{AliasName: 'alias/card-cvk', KeyArn: ARN}]},
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // The key is called the same thing in the list and in its detail, so
            // the two never disagree about what it is called.
            expect(resource?.metadata.names).toEqual(['alias/card-cvk'])
        })

        test("a key whose names could not be read is still a key", async () => {
            const {client} = runtimeStub({
                listAliases: () => {
                    throw new Error('The aliases could not be read.')
                },
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // A read that fails leaves the key standing, and the console says
            // what it does not know rather than losing the key with it.
            expect(resource?.id).toEqual(KEY_ID)
            expect(resource?.metadata.names).toBeUndefined()
        })

        test('a list of keys whose names could not be read is still a list of keys', async () => {
            const {client} = runtimeStub({
                listAliases: () => {
                    throw new Error('The aliases could not be read.')
                },
            })

            const rows = await new AwsPaymentCryptographyAdapter(client).list({filters: {kind: 'keys'}})

            // The aliases only name the keys here, so a read that fails leaves
            // the names unknown and the keys standing.
            expect(rows.map((row) => row.id)).toEqual([KEY_ID])
            expect(rows[0].metadata.names).toBeUndefined()
            // The names are unknown rather than none, so the list and the
            // detail of one key say the same thing about it.
            expect(rows[0].metadata.namesUnavailable).toBe(true)
        })

        test('a list that holds aliases fails when the aliases cannot be read', async () => {
            const {client} = runtimeStub({
                listAliases: () => {
                    throw new Error('The aliases could not be read.')
                },
            })

            // The aliases are what this list is, so a read that fails fails the
            // list rather than showing fewer rows without saying so.
            expect(new AwsPaymentCryptographyAdapter(client).list()).rejects.toThrow(
                'The aliases could not be read.',
            )
        })

        test('follows NextToken so a long account is not truncated', async () => {
            const pages = [
                {Keys: [key], NextToken: 'page-2'},
                {Keys: [{...key, KeyArn: OTHER_ARN}]},
            ]
            const {client, sent} = stubClient((command) => {
                if (command instanceof ListKeysCommand) return pages.shift() ?? {}
                if (command instanceof GetKeyCommand) {
                    const arn = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: {...key, KeyArn: arn}}
                }
                return {}
            })

            const rows = await new AwsPaymentCryptographyAdapter(client).list()

            expect(rows.map((row) => row.id)).toEqual([KEY_ID, OTHER_KEY_ID])
            const listCalls = sent.filter((command) => command instanceof ListKeysCommand)
            expect((listCalls[1] as ListKeysCommand).input.NextToken).toBe('page-2')
        })

        test('a row of the table carries no policy, because it was not read', async () => {
            const {client} = runtimeStub()

            const [row] = await new AwsPaymentCryptographyAdapter(client).list()

            // The policy is read with the key, not with the table, so a row says
            // nothing of a policy it never read.
            expect(row?.metadata).not.toHaveProperty('keyPolicy')
        })

        test('searches the ARN and the usage', async () => {
            const pinKey = {
                ...key,
                KeyArn: OTHER_ARN,
                KeyAttributes: {...attributes, KeyUsage: 'TR31_P0_PIN_ENCRYPTION_KEY'},
            }
            const {client} = stubClient((command) => {
                if (command instanceof ListKeysCommand) return {Keys: [key, pinKey]}
                if (command instanceof GetKeyCommand) {
                    const arn = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: arn === OTHER_ARN ? pinKey : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            expect((await adapter.list({search: 'K0_KEY'})).map((row) => row.id)).toEqual([KEY_ID])
            expect((await adapter.list({search: 'pin_encryption'})).map((row) => row.id)).toEqual([OTHER_KEY_ID])
            expect((await adapter.list({search: '4a1b2c3d'})).map((row) => row.id)).toEqual([KEY_ID])
            expect(await adapter.list({search: 'nothing'})).toEqual([])
        })
    })

    describe('get', () => {
        test('reads the certificate of an asymmetric key', async () => {
            const {client, sent} = runtimeStub({
                get: {Key: {...key, KeyAttributes: {...attributes, KeyClass: 'ASYMMETRIC_KEY_PAIR'}}},
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.metadata.publicKeyCertificate).toBe('CERTIFICATE-PEM')
            expect(sent.some((command) => command instanceof GetPublicKeyCertificateCommand)).toBe(true)
        })

        test('does not ask a symmetric key for a certificate, which it has none of', async () => {
            const {client, sent} = runtimeStub()

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // A symmetric key has no public half, so the service is not asked
            // and the state says why there is no certificate.
            expect(resource?.metadata.publicKeyCertificate).toBeUndefined()
            expect(resource?.metadata.publicKeyCertificateState).toBe('no-public-half')
            expect(sent.some((command) => command instanceof GetPublicKeyCertificateCommand)).toBe(false)
        })

        test('shows the attributes, the check value and the tags the inspector needs', async () => {
            const {client} = runtimeStub({tags: {Tags: [{Key: 'env', Value: 'prod'}]}})

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.metadata).toMatchObject({
                keyModesOfUse: expect.objectContaining({Encrypt: true, DeriveKey: false}),
                keyCheckValueAlgorithm: 'CMAC',
                keyOrigin: 'AWS_PAYMENT_CRYPTOGRAPHY',
                tags: [{key: 'env', value: 'prod'}],
            })
        })

        test('publishes the Regions the key is replicated to', async () => {
            const {client} = runtimeStub({
                get: {
                    Key: {
                        ...key,
                        MultiRegionKeyType: 'PRIMARY',
                        PrimaryRegion: 'us-east-1',
                        // The status holds the Regions the key is replicated to,
                        // and the Region the primary is in is not one of them.
                        ReplicationStatus: {
                            'us-east-1': {Status: 'SYNCHRONIZED'},
                            'us-east-2': {Status: 'SYNCHRONIZED'},
                        },
                    },
                },
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.metadata.replicationRegions).toEqual(['us-east-2'])
        })

        test('publishes no Regions for a replica, because the service does not say them', async () => {
            const {client} = runtimeStub({
                get: {
                    Key: {
                        ...key,
                        MultiRegionKeyType: 'REPLICA',
                        PrimaryRegion: 'us-east-1',
                        // A replica is answered with the kind of the key and
                        // its primary Region alone, so it carries no status.
                    },
                },
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // The Regions a replica is replicated to are its primary's, and the
            // service does not say them. They are not published as none, which
            // is not what the service said.
            expect(resource?.metadata.replicationRegions).toBeUndefined()
        })

        test('publishes no Regions for a key that is in no replication', async () => {
            const {client} = runtimeStub()

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // A key that is not part of a replication is replicated to no other
            // Region, and that is what the service said by publishing no
            // multi-region members at all.
            expect(resource?.metadata.replicationRegions).toEqual([])
        })

        test('returns null for a key that does not exist', async () => {
            const {client} = runtimeStub({get: notFound})

            expect(await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)).toBeNull()
        })

        test('does not hide a real failure behind null', async () => {
            const {client} = stubClient(() => {
                throw Object.assign(new Error('boom'), {name: 'ServiceUnavailableException', $metadata: {httpStatusCode: 503}})
            })

            await expect(new AwsPaymentCryptographyAdapter(client).get(KEY_ID)).rejects.toThrow('boom')
        })

        test('keeps the key when the tag lookup fails, and says the tags are unknown', async () => {
            const {client} = runtimeStub({
                tags: () => {
                    throw new Error('throttled')
                },
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.name).toBe(ARN)
            expect(resource?.metadata.tags).toEqual([])
            expect(resource?.metadata.tagsUnavailable).toBe(true)
        })

        test('keeps the key when the policy lookup fails, and says the policy is unknown', async () => {
            const {client} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                if (command instanceof ListTagsForResourceCommand) return {Tags: []}
                throw Object.assign(new Error('Access denied'), {name: 'AccessDeniedException'})
            })

            // The policy is enrichment: a refusal leaves the key on screen and
            // says the policy cannot be read.
            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.name).toBe(ARN)
            expect(resource?.metadata.keyPolicyUnavailable).toBe(true)
        })

        test('a key that was read and holds no policy says so', async () => {
            const {client} = runtimeStub({policy: {}})

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            expect(resource?.metadata.keyPolicy).toBeNull()
        })

        test('a policy that could not be read is not a key that holds none', async () => {
            const {client} = runtimeStub({
                policy: () => {
                    throw new Error('denied')
                },
            })

            const resource = await new AwsPaymentCryptographyAdapter(client).get(KEY_ID)

            // The policy was not read, so none is published: the marker says so.
            expect(resource?.metadata).not.toHaveProperty('keyPolicy')
            expect(resource?.metadata.keyPolicyUnavailable).toBe(true)
        })
    })

    describe('create', () => {
        test('sends the usage, the algorithm, the class and the modes of use', async () => {
            const {client, sent} = runtimeStub()

            const created = await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', 
                    keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
                    keyAlgorithm: 'AES_256',
                    exportable: 'true',
                    enabled: 'true',
                    modeEncrypt: 'true',
                    modeDecrypt: 'true',
                    modeWrap: 'true',
                    modeUnwrap: 'true',
                },
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes).toEqual({
                KeyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
                KeyAlgorithm: 'AES_256',
                KeyClass: 'SYMMETRIC_KEY',
                KeyModesOfUse: {Encrypt: true, Decrypt: true, Wrap: true, Unwrap: true},
            })
            expect(request.input.Exportable).toBe(true)
            expect(request.input.Enabled).toBe(true)
            expect(created.id).toBe(KEY_ID)
        })

        test('makes an asymmetric key a key pair', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', 
                    keyUsage: 'TR31_K2_TR34_ASYMMETRIC_KEY',
                    keyAlgorithm: 'RSA_2048',
                    modeDeriveKey: 'true',
                },
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes?.KeyClass).toBe('ASYMMETRIC_KEY_PAIR')
        })

        test('leaves the modes the form did not offer out of the request', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', keyUsage: 'TR31_P0_PIN_ENCRYPTION_KEY', keyAlgorithm: 'TDES_2KEY', ...ENCRYPT_AND_WRAP},
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes?.KeyModesOfUse).toEqual({Encrypt: true, Wrap: true})
        })

        test('defaults a key to enabled and not exportable', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', keyUsage: 'TR31_P0_PIN_ENCRYPTION_KEY', ...ENCRYPT_AND_WRAP},
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.Exportable).toBe(false)
            expect(request.input.Enabled).toBe(true)
        })

        test('takes the usage and the algorithm the form opens on when they are left unset', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({values: {source: 'keys', modeDeriveKey: 'true'}})

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes?.KeyUsage).toBe('TR31_B0_BASE_DERIVATION_KEY')
            expect(request.input.KeyAttributes?.KeyAlgorithm).toBe('TDES_2KEY')
        })

        test('takes the algorithm of the usage when the usage is an asymmetric one', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', keyUsage: 'TR31_K3_ASYMMETRIC_KEY_FOR_KEY_AGREEMENT', modeDeriveKey: 'true'},
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes?.KeyAlgorithm).toBe('ECC_NIST_P256')
        })

        test('refuses an algorithm the usage does not allow, and names the ones it does', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', keyAlgorithm: 'RSA_2048', ...ENCRYPT_AND_WRAP}}),
            ).rejects.toBeInstanceOf(ValidationError)
            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', keyAlgorithm: 'RSA_2048', ...ENCRYPT_AND_WRAP}}),
            ).rejects.toThrow(/use one of TDES_2KEY, TDES_3KEY, AES_128, AES_192, AES_256/)
            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_M1_ISO_9797_1_MAC_KEY', keyAlgorithm: 'AES_256', modeGenerate: 'true'}}),
            ).rejects.toThrow(/use one of TDES_2KEY, TDES_3KEY/)
            expect(sent).toHaveLength(0)
        })

        test('refuses an elliptic curve key for a usage that takes an RSA one', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({
                    values: {source: 'keys', keyUsage: 'TR31_S0_ASYMMETRIC_KEY_FOR_DIGITAL_SIGNATURE', keyAlgorithm: 'ECC_NIST_P256', modeSign: 'true'},
                }),
            ).rejects.toThrow(/use one of RSA_2048, RSA_3072, RSA_4096/)
            expect(sent).toHaveLength(0)
        })

        test('refuses an RSA key for the key agreement usage, which takes an elliptic curve one', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({
                    values: {source: 'keys', keyUsage: 'TR31_K3_ASYMMETRIC_KEY_FOR_KEY_AGREEMENT', keyAlgorithm: 'RSA_2048', modeDeriveKey: 'true'},
                }),
            ).rejects.toThrow(/use one of ECC_NIST_P256, ECC_NIST_P384, ECC_NIST_P521/)
            expect(sent).toHaveLength(0)
        })

        test('makes a hash key of the hash it carries', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'keys', 
                    keyUsage: 'TR31_M7_HMAC_KEY',
                    keyAlgorithm: 'HMAC_SHA512',
                    modeGenerate: 'true',
                    modeVerify: 'true',
                },
            })

            const request = sent.find((command) => command instanceof CreateKeyCommand) as CreateKeyCommand
            expect(request.input.KeyAttributes?.KeyAlgorithm).toBe('HMAC_SHA512')
            expect(request.input.KeyAttributes?.KeyClass).toBe('SYMMETRIC_KEY')
        })

        test('refuses a combination of modes the usage does not allow, and names the ones it does', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', modeEncrypt: 'true'}}),
            ).rejects.toBeInstanceOf(ValidationError)
            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', modeEncrypt: 'true'}}),
            ).rejects.toThrow(
                /use one of Encrypt\+Decrypt\+Wrap\+Unwrap, Encrypt\+Wrap, Decrypt\+Unwrap, NoRestrictions/,
            )
            // A MAC key may not encrypt.
            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_M1_ISO_9797_1_MAC_KEY', modeEncrypt: 'true'}}),
            ).rejects.toThrow(/use one of Generate, Verify, Generate\+Verify, NoRestrictions/)
            expect(sent).toHaveLength(0)
        })

        test('refuses a key with no mode of use, because it would do no work', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', modeEncrypt: 'false'}}),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toHaveLength(0)
        })

        test('refuses a mode that is neither of the two answers', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', modeEncrypt: 'TRUE'}}),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toHaveLength(0)
        })

        test('refuses a usage the reference does not name', async () => {
            const {client, sent} = runtimeStub()

            await expect(
                new AwsPaymentCryptographyAdapter(client).create({values: {source: 'keys', keyUsage: 'TR31_Z9_MADE_UP', modeEncrypt: 'true'}}),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toHaveLength(0)
        })

        test('refuses a request that does not name a source', async () => {
            // The form says what it makes, and a request that does not say is
            // not answered with a key: it would make one where the caller
            // meant an alias.
            const {client, sent} = stubClient(() => ({}))
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.create({values: {keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY'}})).rejects.toBeInstanceOf(
                ValidationError,
            )
            await expect(adapter.create({values: {keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY'}})).rejects.toThrow(
                /source/,
            )
            expect(sent.some((command) => command instanceof CreateKeyCommand)).toBe(false)
        })

        test('a source named the way the form used to name it is still read', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof CreateKeyCommand) return {Key: key}
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            // A client written against the older contract still makes what it
            // asked for.
            await adapter.create({
                values: {
                    kind: 'keys',
                    keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
                    keyAlgorithm: 'AES_256',
                    ...ENCRYPT_AND_WRAP,
                },
            })
            expect(sent.some((command) => command instanceof CreateKeyCommand)).toBe(true)
        })

        test('refuses a source the service does not name', async () => {
            const {client, sent} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.create({values: {source: 'imported'}})).rejects.toBeInstanceOf(ValidationError)
            // The message names the sources, so an imported key is one of them.
            await expect(adapter.create({values: {source: 'imported'}})).rejects.toThrow(/keys, aliases, import/)
            expect(sent).toHaveLength(0)
        })

        test('fails loudly when the service returns no key', async () => {
            const {client} = runtimeStub({create: {}})

            await expect(
                new AwsPaymentCryptographyAdapter(client).create({values: {source: 'keys', keyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY', ...ENCRYPT_AND_WRAP}}),
            ).rejects.toBeInstanceOf(RuntimeError)
        })
    })

    describe('exportKey', () => {
        test('refuses a key whose algorithm the matrix does not name', async () => {
            // The matrix names the symmetric keys, which are the ones that leave
            // under a TR-31 block, so no key may carry an asymmetric one.
            const {client, sent} = runtimeStub({
                get: {Key: {...key, KeyAttributes: {...attributes, KeyAlgorithm: 'RSA_2048'}}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a key whose algorithm the prototype chain answers for', async () => {
            // The algorithm comes from the service, so a name the prototype chain
            // answers for is not a row of the matrix: the request is refused with
            // a typed error, not a crash.
            const {client, sent} = runtimeStub({
                get: {Key: {...key, KeyAttributes: {...attributes, KeyAlgorithm: '__proto__'}}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a wrapping key whose usage may not wrap a key', async () => {
            // The algorithm is one the matrix allows, but the usage is a payment
            // key's own, so the service refuses the export with a message of its
            // own rather than with the reason the rule was broken.
            const paymentKey = {
                ...key,
                KeyArn: OTHER_ARN,
                KeyAttributes: {...attributes, KeyUsage: 'TR31_D0_SYMMETRIC_DATA_ENCRYPTION_KEY'},
            }
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? paymentKey : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(/may not wrap/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a wrapping key whose modes do not let it wrap', async () => {
            // The usage is a wrapping one, but the key is only allowed to
            // encrypt, so it may not wrap a block.
            const encryptOnly = {
                ...key,
                KeyArn: OTHER_ARN,
                KeyAttributes: {
                    ...attributes,
                    KeyModesOfUse: {Encrypt: true, Decrypt: true, Wrap: false, Unwrap: false},
                },
            }
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? encryptOnly : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(/not allowed to wrap/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a wrapping key that is disabled', async () => {
            // A disabled key does no work, so it may not wrap a key.
            const disabled = {...key, KeyArn: OTHER_ARN, Enabled: false}
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? disabled : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(/not enabled/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a wrapping key that does not say whether it is enabled', async () => {
            // A state that was not read is not a permission, the same way the
            // modes of use are read.
            const unknown = {...key, KeyArn: OTHER_ARN, Enabled: undefined}
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? unknown : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(
                /does not say whether it is enabled/,
            )
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('the export is made with the ARN the keys resolved to', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    // The key asked for by a short id is the key the service
                    // resolves it to, and the wrapping key is another one.
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? {...key, KeyArn: OTHER_ARN} : key}
                }
                if (command instanceof ExportKeyCommand) {
                    return {WrappedKey: {KeyMaterial: 'D0112E0TX00E0000E3CAFD79BEF9FAB93', WrappingKeyArn: OTHER_ARN, WrappedKeyMaterialFormat: 'TR31_KEY_BLOCK', KeyCheckValue: '404D63'}}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await adapter.exportKey('key/abcd1234', {wrappingKeyArn: OTHER_KEY_ID})

            const request = sent.find((command) => command instanceof ExportKeyCommand) as ExportKeyCommand
            expect(request.input.ExportKeyIdentifier).toBe(ARN)
        })

        test('a key that is named two ways may not carry itself', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    // Both names are the same key, so the key that is asked for
                    // by a short id and the key that is named by its ARN are one.
                    return {Key: key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.exportKey('key/abcd1234', {wrappingKeyArn: 'key/abcd1234'}),
            ).rejects.toThrow(/may not carry itself/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a key that is asked to carry itself', async () => {
            // A key may not be its own wrapping key, and the service refuses a
            // key that carries itself.
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: KEY_ID})).rejects.toThrow(/itself/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('an export the service answered with no material is refused', async () => {
            // Every other answer of the service is checked, so an export that
            // produced nothing is refused too rather than reported as a success.
            const {client} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    // The wrapping key is another key than the one that leaves.
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? {...key, KeyArn: OTHER_ARN} : key}
                }
                if (command instanceof ExportKeyCommand) return {}
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(RuntimeError)
        })

        test('refuses a key that may not leave', async () => {
            // A key that is not exportable does not leave, and the service
            // refuses it, so the reason is given here rather than there.
            const {client, sent} = runtimeStub({
                get: {Key: {...key, Exportable: false}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(/not exportable/)
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a key whose export the service did not say of', async () => {
            // A state that was not read is not a permission, so a key the
            // service said nothing about does not leave either.
            const {client, sent} = runtimeStub({
                get: {Key: {...key, Exportable: undefined}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(
                /did not say whether the key .* may leave/,
            )
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a key that is not enabled', async () => {
            // A key that is disabled does no work, and the service refuses to
            // export it, so the reason is given here rather than there.
            const {client, sent} = runtimeStub({
                get: {Key: {...key, Enabled: false}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(
                /not enabled/,
            )
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })

        test('refuses a key whose enabled state was not read', async () => {
            const {client, sent} = runtimeStub({
                get: {Key: {...key, Enabled: undefined}},
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(adapter.exportKey(KEY_ID, {wrappingKeyArn: OTHER_KEY_ID})).rejects.toThrow(
                /did not say whether the key .* is enabled/,
            )
            expect(sent.some((command) => command instanceof ExportKeyCommand)).toBe(false)
        })
    })

    describe('the state of a key', () => {
        test('publishes whether the key may wrap another one', async () => {
            const {client} = runtimeStub()
            const adapter = new AwsPaymentCryptographyAdapter(client)

            // The key is a key encryption key that may wrap and is enabled, so it
            // may carry another key.
            const [row] = await adapter.list()
            expect(row?.metadata.mayWrap).toBe(true)
        })

        test('publishes that a payment key does not wrap another one', async () => {
            const paymentKey = {
                ...key,
                KeyAttributes: {...attributes, KeyUsage: 'TR31_D0_SYMMETRIC_DATA_ENCRYPTION_KEY'},
            }
            const {client} = runtimeStub({get: {Key: paymentKey}})
            const adapter = new AwsPaymentCryptographyAdapter(client)

            const [row] = await adapter.list()
            expect(row?.metadata.mayWrap).toBe(false)
        })

        test('publishes that a key without the wrap mode does not wrap another one', async () => {
            const encryptOnly = {
                ...key,
                KeyAttributes: {
                    ...attributes,
                    KeyModesOfUse: {Encrypt: true, Decrypt: true, Wrap: false, Unwrap: false},
                },
            }
            const {client} = runtimeStub({get: {Key: encryptOnly}})
            const adapter = new AwsPaymentCryptographyAdapter(client)

            const [row] = await adapter.list()
            expect(row?.metadata.mayWrap).toBe(false)
        })

        test('publishes that a key with no restrictions may wrap another one', async () => {
            const unrestricted = {
                ...key,
                KeyAttributes: {
                    ...attributes,
                    KeyModesOfUse: {Encrypt: false, Decrypt: false, Wrap: false, Unwrap: false, NoRestrictions: true},
                },
            }
            const {client} = runtimeStub({get: {Key: unrestricted}})
            const adapter = new AwsPaymentCryptographyAdapter(client)

            const [row] = await adapter.list()
            expect(row?.metadata.mayWrap).toBe(true)
        })
    })

    describe('importKey', () => {
        test('refuses an import under a wrapping key that may not unwrap a key', async () => {
            // The import path wraps a block under a key of the account too, so
            // it refuses the same keys the export path refuses.
            const paymentKey = {
                ...key,
                KeyArn: OTHER_ARN,
                KeyAttributes: {...attributes, KeyUsage: 'TR31_D0_SYMMETRIC_DATA_ENCRYPTION_KEY'},
            }
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    return {Key: named === OTHER_ARN ? paymentKey : key}
                }
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({
                    values: {
                        source: 'import',
                        wrappingKeyArn: OTHER_KEY_ID,
                        wrappedKeyBlock: 'D0112K1AB00E0000',
                    },
                }),
            ).rejects.toBeInstanceOf(ValidationError)
            await expect(
                adapter.create({
                    values: {
                        source: 'import',
                        wrappingKeyArn: OTHER_KEY_ID,
                        wrappedKeyBlock: 'D0112K1AB00E0000',
                    },
                }),
            ).rejects.toThrow(/may not unwrap/)
            expect(sent.some((command) => command instanceof ImportKeyCommand)).toBe(false)
        })

        test('refuses an import under a wrapping key that is not there', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: undefined}
                return {}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await expect(
                adapter.create({
                    values: {
                        source: 'import',
                        wrappingKeyArn: OTHER_KEY_ID,
                        wrappedKeyBlock: 'D0112K1AB00E0000',
                    },
                }),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent.some((command) => command instanceof ImportKeyCommand)).toBe(false)
        })

        test('an imported key reads the enabled choice of the import group', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: OTHER_KEY_ID,
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                    importEnabled: 'false',
                },
            })

            const command = sent.find((each) => each instanceof ImportKeyCommand) as ImportKeyCommand
            expect(command.input.Enabled).toBe(false)
        })

        test('a key that was made is returned even when a later read fails', async () => {
            let made = false
            const {client} = stubClient((command) => {
                // The import is answered with the key the service made, and a
                // read after it fails: the import has happened.
                if (command instanceof ImportKeyCommand) {
                    made = true
                    return {Key: {...key, KeyArn: ARN}}
                }
                if (command instanceof GetKeyCommand && made) throw new Error('the runtime is gone')
                return {Key: key}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            // The key was made, so the import has happened. A read that fails
            // after it does not turn a made key into a failed import, or a
            // retry would make a second key.
            const imported = await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: OTHER_KEY_ID,
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                    importAliasName: 'alias/imported-key',
                },
            })

            expect(imported.id).toBe(`key/${ARN}`)
        })

        test('the key that comes in is named by the alias the operator gave it', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                if (command instanceof CreateAliasCommand) {
                    return {Alias: {AliasName: 'alias/imported-key', KeyArn: ARN}}
                }
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            const imported = await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: OTHER_KEY_ID,
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                    importAliasName: 'alias/imported-key',
                },
            })

            // The key that comes in is made by the service, so the name it is
            // known by is an alias the console makes for it.
            const alias = sent.find((each) => each instanceof CreateAliasCommand) as CreateAliasCommand
            expect(alias?.input.AliasName).toBe('alias/imported-key')
            expect(alias?.input.KeyArn).toBe(ARN)
            // The key carries the name it was just given, so the operator sees
            // it under the name they know it by.
            expect(imported.metadata.names).toEqual(['alias/imported-key'])
        })

        test('a name that is not one the reference allows is refused before the key is made', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            // The name is checked before the key is made, so a slip of the
            // keyboard does not leave a key behind.
            await expect(
                adapter.create({
                    values: {
                        source: 'import',
                        wrappingKeyArn: OTHER_KEY_ID,
                        wrappedKeyBlock: 'D0112K1AB00E0000',
                        importAliasName: 'imported-key',
                    },
                }),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent.some((command) => command instanceof ImportKeyCommand)).toBe(false)
        })

        test('a key that was made is returned when the name could not be made', async () => {
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                if (command instanceof CreateAliasCommand) throw new Error('the alias is taken')
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            // The key was made, so the import has happened; the name did not.
            // The key is returned rather than the import failed, so a retry
            // does not make a second key, and the console is told the name is
            // unknown.
            const imported = await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: OTHER_KEY_ID,
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                    importAliasName: 'alias/imported-key',
                },
            })

            expect(imported.metadata.namesUnavailable).toBe(true)
            expect(sent.some((command) => command instanceof ImportKeyCommand)).toBe(true)
        })

        test('the import is made with the ARN the wrapping key resolved to', async () => {
            // The service takes an ARN, and a key may have been asked for by an
            // alias or a short id, so the key the block comes in under is
            // addressed by the ARN it resolved to.
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) {
                    // The wrapping key is asked for by a short id, and the
                    // service resolves it to a key of its own.
                    const named = (command as GetKeyCommand).input.KeyIdentifier
                    if (named === 'abcd1234') return {Key: {...key, KeyArn: OTHER_ARN}}
                    return {Key: {KeyArn: ARN}}
                }
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: 'key/abcd1234',
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                },
            })

            const command = sent.find((each) => each instanceof ImportKeyCommand) as ImportKeyCommand
            expect(command.input.KeyMaterial?.Tr31KeyBlock?.WrappingKeyIdentifier).toBe(OTHER_ARN)
        })

        test('an imported key ignores the enabled choice of the key group', async () => {
            // The choice of the key group is not shown for an imported key, and
            // a field hidden by another answer keeps its value, so a stale one
            // must not make the key disabled.
            const {client, sent} = stubClient((command) => {
                if (command instanceof GetKeyCommand) return {Key: key}
                return {Key: {KeyArn: ARN}}
            })
            const adapter = new AwsPaymentCryptographyAdapter(client)

            await adapter.create({
                values: {
                    source: 'import',
                    wrappingKeyArn: OTHER_KEY_ID,
                    wrappedKeyBlock: 'D0112K1AB00E0000',
                    enabled: 'false',
                },
            })

            const command = sent.find((each) => each instanceof ImportKeyCommand) as ImportKeyCommand
            expect(command.input.Enabled).toBe(true)
        })
    })

    test('the field a caller asks for is the field the refusal names', () => {
        const source = readFileSync(new URL('./AwsPaymentCryptographyAdapter.ts', import.meta.url), 'utf8')

        // The helper is told which field it is reading, so the refusal names
        // the field the caller asked for and the value is not checked twice.
        expect(source).toContain('function targetKeyArn(value: unknown, field: string)')
        expect(source).toContain("targetKeyArn(input.values.aliasTargetKey, 'aliasTargetKey')")
        expect(source).toMatch(/targetKeyArn\(input[^)]*wrappingKeyArn, 'wrappingKeyArn'\)/)
    })

    test('the health check reads one page rather than every key in the account', async () => {
        const {client, sent} = runtimeStub()

        await new AwsPaymentCryptographyAdapter(client).health()

        expect(sent).toHaveLength(1)
        expect((sent[0] as ListKeysCommand).input).toEqual({MaxResults: 1})
    })


    test('the command a key is read with has one name in the file', () => {
        const source = readFileSync(new URL('./AwsPaymentCryptographyAdapter.ts', import.meta.url), 'utf8')

        // The file already imports GetKeyCommand for the detail it reads, so
        // the same command under a second name is one command with two names,
        // and a reader has to know which one a line means.
        expect(source).not.toMatch(/GetKeyCommand as /)
        // One command, one place: the file reads a key in one way only, so
        // the rules of a key's replication are read from the same answer the
        // detail is.
        expect(source.match(/new GetKeyCommand\(/g)).toHaveLength(1)
    })

    test('each method keeps its own documentation', () => {
        const source = readFileSync(new URL('./AwsPaymentCryptographyAdapter.ts', import.meta.url), 'utf8')
        const deletion = source.indexOf('async delete(')

        // The text about the deletion belongs to the deletion and to nothing
        // else, so it is not the documentation of the method above it.
        expect(source.match(/Deletion is scheduled, not immediate/g)).toHaveLength(1)
        expect(source.slice(source.lastIndexOf('/**', deletion), deletion)).toContain(
            'Deletion is scheduled, not immediate',
        )

    })

    describe('aliases', () => {
        test('lists the aliases beside the keys', async () => {
            const {client} = runtimeStub({listAliases: {Aliases: [alias]}})

            const rows = await new AwsPaymentCryptographyAdapter(client).list()

            expect(rows.map((row) => row.id)).toEqual([KEY_ID, ALIAS_ID])
            expect(rows.find((row) => row.id === ALIAS_ID)?.metadata).toMatchObject({
                aliasName: ALIAS_NAME,
                targetKeyArn: ARN,
            })
        })

        test('the kind facet narrows the list to one kind', async () => {
            const {client} = runtimeStub({listAliases: {Aliases: [alias]}})
            const adapter = new AwsPaymentCryptographyAdapter(client)

            expect((await adapter.list({filters: {kind: 'aliases'}})).map((row) => row.id)).toEqual([ALIAS_ID])
            expect((await adapter.list({filters: {kind: 'keys'}})).map((row) => row.id)).toEqual([KEY_ID])
        })

        test('reads an alias, which lives in the region of the key it names', async () => {
            const {client} = runtimeStub()

            const resource = await new AwsPaymentCryptographyAdapter(client).get(ALIAS_ID)

            expect(resource?.name).toBe(ALIAS_NAME)
            expect(resource?.type).toBe('alias')
            expect(resource?.region).toBe('us-east-1')
        })

        test('makes an alias that points at a key', async () => {
            const {client, sent} = runtimeStub()

            const created = await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'aliases', aliasName: ALIAS_NAME, aliasTargetKey: KEY_ID},
            })

            const request = sent.find((command) => command instanceof CreateAliasCommand) as CreateAliasCommand
            expect(request.input).toEqual({AliasName: ALIAS_NAME, KeyArn: ARN})
            expect(created.id).toBe(ALIAS_ID)
        })

        test('takes the ARN of a key as well as the id the console knows it by', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).create({
                values: {source: 'aliases', aliasName: ALIAS_NAME, aliasTargetKey: ARN},
            })

            const request = sent.find((command) => command instanceof CreateAliasCommand) as CreateAliasCommand
            expect(request.input.KeyArn).toBe(ARN)
        })

        test('refuses an alias name the reference does not allow', async () => {
            const {client, sent} = runtimeStub()

            await expect(
                new AwsPaymentCryptographyAdapter(client).create({
                    values: {source: 'aliases', aliasName: 'ExampleAlias', aliasTargetKey: ARN},
                }),
            ).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toHaveLength(0)
        })

        test('removes an alias at once', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).delete(ALIAS_ID)

            expect((sent[0] as DeleteAliasCommand).input).toEqual({AliasName: ALIAS_NAME})
        })

        test('keeps the prefix an alias name of its own carries', async () => {
            // The reference allows a name that begins with the prefix again, so
            // `alias/alias/foo` is one alias named `alias/foo`. Restoring the one
            // prefix parseId removed is what names it, not a guess from the text.
            const nestedName = 'alias/alias/foo'
            const nested = {AliasName: nestedName, KeyArn: ARN}
            const {client, sent} = runtimeStub({listAliases: {Aliases: [nested]}})
            const adapter = new AwsPaymentCryptographyAdapter(client)

            const rows = await adapter.list()
            expect(rows.map((row) => row.id)).toEqual([KEY_ID, nestedName])

            await adapter.get(nestedName)
            expect((sent.find((command) => command instanceof GetAliasCommand) as GetAliasCommand).input).toEqual({
                AliasName: nestedName,
            })

            await adapter.delete(nestedName)
            expect((sent.find((command) => command instanceof DeleteAliasCommand) as DeleteAliasCommand).input).toEqual({
                AliasName: nestedName,
            })
        })

        test('an alias carries no tags of its own', async () => {
            const {client} = runtimeStub()

            await expect(
                new AwsPaymentCryptographyAdapter(client).updateTags(ALIAS_ID, {env: 'prod'}),
            ).rejects.toBeInstanceOf(ValidationError)
        })

        test('a resource id that names no kind is refused', async () => {
            const {client} = runtimeStub()

            await expect(new AwsPaymentCryptographyAdapter(client).get(ARN)).rejects.toBeInstanceOf(ValidationError)
        })
    })

    test('schedules the deletion of a key by its ARN', async () => {
        const {client, sent} = runtimeStub()

        await new AwsPaymentCryptographyAdapter(client).delete(KEY_ID)

        expect((sent[0] as DeleteKeyCommand).input).toEqual({KeyIdentifier: ARN})
    })

    describe('updateTags', () => {
        test('adds and removes the tags it is given', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).updateTags(KEY_ID, {env: 'prod', owner: null})

            const added = sent.find((command) => command instanceof TagResourceCommand) as TagResourceCommand
            expect(added.input).toEqual({ResourceArn: ARN, Tags: [{Key: 'env', Value: 'prod'}]})
            const removed = sent.find((command) => command instanceof UntagResourceCommand) as UntagResourceCommand
            expect(removed.input).toEqual({ResourceArn: ARN, TagKeys: ['owner']})
        })

        test('sends nothing when there is nothing to change', async () => {
            const {client, sent} = runtimeStub()

            await new AwsPaymentCryptographyAdapter(client).updateTags(KEY_ID, {})

            expect(sent).toHaveLength(0)
        })
    })

    describe('the doc blocks of the adapter', () => {
        test('every block sits above the method it documents', () => {
            const source = readFileSync(new URL('./AwsPaymentCryptographyAdapter.ts', import.meta.url), 'utf8')
            const documented = documentedMethods(source)

            // The policy's block sits above setPolicy and the usage's above
            // setUsage: a block stacked on another one documents neither.
            expect(documented.get('setPolicy')).toContain('The policy that lets another account use a key.')
            expect(documented.get('setUsage')).toContain('Whether a key may be used.')
            expect(documented.get('setUsage')).not.toContain('The policy that lets another account use a key.')
        })
    })

    describe('the rules the adapter keeps', () => {
        test('the rule that says a resource is not there is the shared one', () => {
            const source = readFileSync(new URL('./AwsPaymentCryptographyAdapter.ts', import.meta.url), 'utf8')

            // The rule lives in one place, so the adapter and the policy helper
            // cannot drift apart on what a missing resource is.
            expect(source).not.toMatch(/function isNotFound/)
            expect(source).toMatch(/from '\.\/paymentCryptographyErrors'/)
        })
    })
})
