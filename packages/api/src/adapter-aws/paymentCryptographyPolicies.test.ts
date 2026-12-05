import {describe, expect, test} from 'bun:test'
import {
    DeleteResourcePolicyCommand,
    GetKeyCommand,
    GetPublicKeyCertificateCommand,
    GetResourcePolicyCommand,
    PutResourcePolicyCommand,
    type PaymentCryptographyClient,
} from '@aws-sdk/client-payment-cryptography'
import {AwsPaymentCryptographyAdapter} from './AwsPaymentCryptographyAdapter'
import {getKeyPolicy, putKeyPolicy, deleteKeyPolicy, isKeyArn, type KeyPolicyLookup} from './paymentCryptographyPolicies'
import {isPolicyRemoval} from '../cloud-spi/keyPolicy'
import {NotFoundError, ValidationError} from '../cloud-spi/errors'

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

const ARN = 'arn:aws:payment-cryptography:us-east-1:000000000000:key/4a1b2c3d4e5f60718293a4b5c6d7e8f9'
const KEY_ID = `key/${ARN}`
const ALIAS_ID = 'alias/ExampleAlias'

const attributes = {
    KeyClass: 'SYMMETRIC_KEY',
    KeyUsage: 'TR31_K0_KEY_ENCRYPTION_KEY',
    KeyAlgorithm: 'AES_256',
    KeyModesOfUse: {Encrypt: true, Decrypt: true, Wrap: true, Unwrap: true},
}

const key = {
    KeyArn: ARN,
    KeyAttributes: attributes,
    KeyCheckValue: '3F2A1B',
    KeyCheckValueAlgorithm: 'CMAC',
    Enabled: true,
    Exportable: false,
    KeyState: 'CREATE_COMPLETE',
    KeyOrigin: 'AWS_PAYMENT_CRYPTOGRAPHY',
    CreateTimestamp: new Date('2026-11-04T09:15:00.000Z'),
}

/** A key with a public half, so the certificate is read with it. */
const pairKey = {
    ...key,
    KeyAttributes: {...attributes, KeyClass: 'ASYMMETRIC_KEY_PAIR'},
}

const POLICY = JSON.stringify({
    Version: '2012-10-17',
    Statement: [{Sid: 'Allow', Effect: 'Allow', Principal: {AWS: 'arn:aws:iam::111122223333:root'}, Action: 'kms:Decrypt', Resource: '*'}],
})

function runtimeStub(policy: string | null = POLICY) {
    return stubClient((command) => {
        if (command instanceof GetKeyCommand) return {Key: key}
        if (command instanceof GetResourcePolicyCommand) return {Policy: policy ?? undefined}
        if (command instanceof PutResourcePolicyCommand) return {ResourceArn: ARN, Policy: POLICY}
        if (command instanceof DeleteResourcePolicyCommand) return {ResourceArn: ARN}
        return {}
    })
}

/**
 * The answer of a runtime that does not serve the operation at all.
 *
 * <p>It carries the name and the status a missing key carries, so a rule that
 * reads the status alone cannot tell the two apart.
 */
function unknownOperation(): Error {
    return Object.assign(new Error('Unknown operation: PaymentCryptographyControlPlane.GetResourcePolicy'), {
        name: 'UnknownOperationException',
        $metadata: {httpStatusCode: 404},
    })
}

describe('the policy of a payment key', () => {
    test('a request says the policy is gone in two ways', () => {
        // The console's own removal sends an empty policy, and a caller that
        // writes the removal as null means the same thing. The adapter acts on
        // both, so the rule is one rule.
        expect(isPolicyRemoval('')).toBe(true)
        expect(isPolicyRemoval('   ')).toBe(true)
        expect(isPolicyRemoval(null)).toBe(true)
        expect(isPolicyRemoval(POLICY)).toBe(false)
        expect(isPolicyRemoval(undefined)).toBe(false)
        expect(isPolicyRemoval(42)).toBe(false)
    })

    test('a policy is put on the key', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await adapter.setPolicy(KEY_ID, {policy: POLICY})

        const command = sent.find((each) => each instanceof PutResourcePolicyCommand)
        expect(command).toBeDefined()
        const input = (command as PutResourcePolicyCommand).input
        expect(input.ResourceArn).toBe(ARN)
        expect(input.Policy).toBe(POLICY)
    })

    test('an empty policy removes the one the key has', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await adapter.setPolicy(KEY_ID, {policy: ''})

        const command = sent.find((each) => each instanceof DeleteResourcePolicyCommand)
        expect(command).toBeDefined()
        expect((command as DeleteResourcePolicyCommand).input.ResourceArn).toBe(ARN)
        expect(sent.some((each) => each instanceof PutResourcePolicyCommand)).toBe(false)
    })

    test('the policy the key holds is read with the key', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        const resource = await adapter.get(KEY_ID)

        // The panel shows the policy the key holds, so it is read with the key
        // rather than left for the panel to ask for.
        expect(sent.some((command) => command instanceof GetResourcePolicyCommand)).toBe(true)
        expect(resource?.metadata.keyPolicy).toBe(POLICY)
    })

    test('a key with no policy says so', async () => {
        const {client} = runtimeStub(null)
        const adapter = new AwsPaymentCryptographyAdapter(client)

        const resource = await adapter.get(KEY_ID)

        expect(resource?.metadata.keyPolicy).toBeNull()
    })

    test('a policy that is null removes the one the key has', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await adapter.setPolicy(KEY_ID, {policy: null})

        // A caller that writes the removal as null means the same thing as the
        // empty policy the console sends.
        const command = sent.find((each) => each instanceof DeleteResourcePolicyCommand)
        expect(command).toBeDefined()
        expect(sent.some((each) => each instanceof PutResourcePolicyCommand)).toBe(false)
    })

    test('a request that says nothing about the policy is refused, not a removal', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        // A request without a policy is a fault of the caller. Reading it as a
        // removal would take the policy away from a key that still holds one.
        await expect(adapter.setPolicy(KEY_ID, {})).rejects.toBeInstanceOf(ValidationError)
        expect(sent.some((command) => command instanceof DeleteResourcePolicyCommand)).toBe(false)
        expect(sent.some((command) => command instanceof PutResourcePolicyCommand)).toBe(false)
    })

    test('a policy that is not a document is refused', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await expect(adapter.setPolicy(KEY_ID, {policy: 42})).rejects.toBeInstanceOf(ValidationError)
        expect(sent.some((command) => command instanceof PutResourcePolicyCommand)).toBe(false)
    })

    test('a request that says nothing is refused, not a fault', async () => {
        const {client, sent} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await expect(adapter.setPolicy(KEY_ID, null as never)).rejects.toBeInstanceOf(ValidationError)
        expect(sent.some((command) => command instanceof DeleteResourcePolicyCommand)).toBe(false)
    })

    test('an alias has no policy of its own; the key it names does', async () => {
        const {client} = runtimeStub()
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await expect(adapter.setPolicy(ALIAS_ID, {policy: POLICY})).rejects.toBeInstanceOf(ValidationError)
    })

    test('a policy that cannot be read is reported, not thrown', async () => {
        const {client} = stubClient(() => {
            throw Object.assign(new Error('throttled'), {name: 'ThrottlingException'})
        })

        // The policy is enrichment: a refusal says nothing of the policy the key
        // holds, so it must not take the key with it.
        expect(await getKeyPolicy(client, ARN)).toEqual({policy: null, unavailable: true})
    })

    test('a policy that is not read with the ARN of a key is not read at all', async () => {
        const {client, sent} = stubClient(() => ({Policy: POLICY}))

        // The policy commands take the ARN of a key, so a value that is not one
        // is not asked about: the service would refuse it with an error that
        // says nothing the console can show.
        expect(await getKeyPolicy(client, 'abcd1234')).toEqual({policy: null, unavailable: true})
        expect(sent.some((command) => command instanceof GetResourcePolicyCommand)).toBe(false)
    })

    test('a key that holds no policy is not a policy that could not be read', async () => {
        const {client} = stubClient(() => {
            throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
        })

        expect(await getKeyPolicy(client, ARN)).toEqual({policy: null})
    })

    test('a policy that cannot be read leaves the key on screen and says so', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof GetKeyCommand) return {Key: key}
            if (command instanceof GetResourcePolicyCommand) {
                throw Object.assign(new Error('Access denied'), {name: 'AccessDeniedException'})
            }
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        const resource = await adapter.get(KEY_ID)

        expect(resource?.name).toBe(ARN)
        expect(resource?.metadata.keyPolicyUnavailable).toBe(true)
    })

    test('a runtime that does not serve the operation says so, rather than that the policy could not be read', async () => {
        const {client} = stubClient(() => {
            // A Floci build that predates the policy operations answers every
            // call for one with this name, and with the status a missing key
            // answers with.
            throw unknownOperation()
        })

        // A runtime without the operation is not a policy that could not be
        // read: there is no policy on this runtime to read.
        expect(await getKeyPolicy(client, ARN)).toEqual({policy: null, unsupported: true})
    })

    test('a runtime that does not serve the operation leaves the key on screen and says so', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof GetKeyCommand) return {Key: key}
            if (command instanceof GetResourcePolicyCommand) throw unknownOperation()
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        const resource = await adapter.get(KEY_ID)

        // The key is still a key: the policy is enrichment, and a runtime that
        // has no policy operation does not take the key with it.
        expect(resource?.name).toBe(ARN)
        expect(resource?.metadata.keyPolicyUnsupported).toBe(true)
        expect(resource?.metadata.keyPolicyUnavailable).toBeUndefined()
        expect(resource?.metadata.keyPolicy).toBeUndefined()
    })

    test('a runtime that does not serve the operation has removed no policy', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) throw unknownOperation()
            return {}
        })

        // The removal must not pass for one that happened: the runtime has no
        // policy to remove.
        await expect(deleteKeyPolicy(client, ARN)).rejects.toThrow('Unknown operation')
    })

    test('the policy is read with the key, not after it', async () => {
        let inFlight = 0
        let peak = 0
        const {client} = stubClient(async (command) => {
            inFlight += 1
            peak = Math.max(peak, inFlight)
            await new Promise((resolve) => setTimeout(resolve, 0))
            inFlight -= 1
            if (command instanceof GetKeyCommand) return {Key: pairKey}
            if (command instanceof GetResourcePolicyCommand) return {Policy: POLICY}
            if (command instanceof GetPublicKeyCertificateCommand) return {KeyCertificate: 'CERTIFICATE-PEM'}
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await adapter.get(KEY_ID)

        // The tags, the certificate, the policy and the names depend on none of
        // each other, so they are asked together: reading one key costs one
        // round trip and not four.
        expect(peak).toBe(4)
    })

    test('a key that holds no policy is a policy that is already gone', async () => {
        const {client, sent} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) {
                throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
            }
            if (command instanceof GetKeyCommand) return {Key: key}
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        // The policy is already gone, so the removal has happened: refusing it
        // would fail the case the caller wanted anyway.
        await adapter.setPolicy(KEY_ID, {policy: ''})

        expect(sent.some((command) => command instanceof DeleteResourcePolicyCommand)).toBe(true)
    })

    test('removing the policy of a key that is not there, named by its ARN, is not found', async () => {
        const {client, sent} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand || command instanceof GetKeyCommand) {
                throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
            }
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        // The service answers a missing key and a key without a policy alike, so
        // the key is asked for before the removal passes for one that happened.
        await expect(adapter.setPolicy(KEY_ID, {policy: ''})).rejects.toBeInstanceOf(NotFoundError)
        expect(sent.some((command) => command instanceof GetKeyCommand)).toBe(true)
    })

    test('removing the policy of a key that is not there, named by its short id, is not found', async () => {
        const {client, sent} = stubClient((command) => {
            if (command instanceof GetKeyCommand) {
                throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
            }
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await expect(adapter.setPolicy('key/4a1b2c3d4e5f60718293a4b5c6d7e8f9', {policy: ''})).rejects.toBeInstanceOf(NotFoundError)
        expect(sent.some((command) => command instanceof DeleteResourcePolicyCommand)).toBe(false)
    })

    test('a key that holds no policy is checked to be there before the removal passes', async () => {
        const {client, sent} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) {
                throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
            }
            if (command instanceof GetKeyCommand) return {Key: key}
            return {}
        })

        await deleteKeyPolicy(client, ARN)

        const asked = sent.find((command) => command instanceof GetKeyCommand) as GetKeyCommand | undefined
        expect(asked?.input.KeyIdentifier).toBe(ARN)
    })

    test('a key lookup that fails another way is not taken for a missing key', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) {
                throw Object.assign(new Error('not found'), {name: 'ResourceNotFoundException'})
            }
            throw Object.assign(new Error('throttled'), {name: 'ThrottlingException'})
        })

        await expect(deleteKeyPolicy(client, ARN)).rejects.toThrow('throttled')
    })

    test('a removal that answers with a status alone is not a removal that happened', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) {
                // A refusal that names nothing says the request failed, not that
                // the policy was already gone.
                throw Object.assign(new Error('not found'), {$metadata: {httpStatusCode: 404}})
            }
            return {}
        })

        await expect(deleteKeyPolicy(client, ARN)).rejects.toThrow('not found')
    })

    test('a refusal that is not a missing policy still fails the removal', async () => {
        const {client} = stubClient((command) => {
            if (command instanceof DeleteResourcePolicyCommand) {
                throw Object.assign(new Error('Access denied'), {name: 'AccessDeniedException'})
            }
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        await expect(adapter.setPolicy(KEY_ID, {policy: ''})).rejects.toThrow('Access denied')
    })

    test('a lookup that failed carries no policy', async () => {
        const {client} = stubClient(() => {
            throw Object.assign(new Error('throttled'), {name: 'ThrottlingException'})
        })

        const lookup = await getKeyPolicy(client, ARN)

        expect(lookup).toEqual({policy: null, unavailable: true})
    })

    test('a lookup that failed cannot carry a policy', () => {
        const failed: KeyPolicyLookup = {policy: null, unavailable: true}
        const read: KeyPolicyLookup = {policy: POLICY}

        expect(failed.policy).toBeNull()
        expect(read.policy).toBe(POLICY)

        // @ts-expect-error a lookup that failed carries no policy of its own.
        const impossible: KeyPolicyLookup = {policy: POLICY, unavailable: true}
        expect(impossible.policy).toBe(POLICY)
    })

    test('a lookup the runtime cannot answer cannot carry a policy', () => {
        const unsupported: KeyPolicyLookup = {policy: null, unsupported: true}
        const read: KeyPolicyLookup = {policy: POLICY}

        expect(unsupported.policy).toBeNull()
        expect(read.policy).toBe(POLICY)

        // @ts-expect-error a runtime that does not serve the operation carries no policy of its own.
        const impossible: KeyPolicyLookup = {policy: POLICY, unsupported: true}
        expect(impossible.policy).toBe(POLICY)
    })

    test('the policy of a key asked for by a short id is written with its ARN', async () => {
        const {client, sent} = stubClient((command) => {
            if (command instanceof GetKeyCommand) return {Key: key}
            return {}
        })
        const adapter = new AwsPaymentCryptographyAdapter(client)

        // The key was asked for by a short key id, which the service resolves to
        // the key it names.
        await adapter.setPolicy('key/abcd1234', {policy: POLICY})

        // The policy is written against the ARN the key resolved to, because the
        // service's ResourceArn takes the ARN of the key.
        const put = sent.find((command) => command instanceof PutResourcePolicyCommand)
        expect(put).toBeDefined()
        expect((put as PutResourcePolicyCommand).input.ResourceArn).toBe(ARN)
    })

    test('the ARN of an alias is not the ARN of a key', async () => {
        // The ARN of an alias carries the payment cryptography prefix as well,
        // so the resource part is what tells the two apart.
        const aliasArn = 'arn:aws:payment-cryptography:us-east-1:000000000000:alias/ExampleAlias'
        const {client, sent} = stubClient(() => ({}))

        expect(isKeyArn(ARN)).toBe(true)
        expect(isKeyArn(aliasArn)).toBe(false)

        // The policy commands take the ARN of a key alone, so the alias ARN is
        // refused here rather than by the service.
        await expect(putKeyPolicy(client, aliasArn, POLICY)).rejects.toBeInstanceOf(ValidationError)
        await expect(deleteKeyPolicy(client, aliasArn)).rejects.toBeInstanceOf(ValidationError)
        expect(sent.some((command) => command instanceof PutResourcePolicyCommand)).toBe(false)
    })

    test('a policy that is not written against a value that is not an ARN', async () => {
        const {client, sent} = stubClient(() => ({}))

        // The service would refuse this with an InvalidArnException, so it is
        // refused here with the reason the console can show.
        await expect(putKeyPolicy(client, 'abcd1234', POLICY)).rejects.toBeInstanceOf(ValidationError)
        await expect(deleteKeyPolicy(client, 'abcd1234')).rejects.toBeInstanceOf(ValidationError)
        expect(sent.some((command) => command instanceof PutResourcePolicyCommand)).toBe(false)
        expect(sent.some((command) => command instanceof DeleteResourcePolicyCommand)).toBe(false)
    })
})
