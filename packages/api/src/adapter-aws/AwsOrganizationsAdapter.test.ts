import {describe, expect, test} from 'bun:test'
import {
    CreateAccountCommand,
    CreateOrganizationCommand,
    CreateOrganizationalUnitCommand,
    DeleteOrganizationalUnitCommand,
    DescribeAccountCommand,
    DescribeCreateAccountStatusCommand,
    DescribeOrganizationCommand,
    DescribeOrganizationalUnitCommand,
    ListAccountsForParentCommand,
    ListCreateAccountStatusCommand,
    ListOrganizationalUnitsForParentCommand,
    ListParentsCommand,
    ListRootsCommand,
    type OrganizationsClient,
} from '@aws-sdk/client-organizations'
import {AwsOrganizationsAdapter} from './AwsOrganizationsAdapter'
import {NotSupportedError, ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsOrganizationsAdapter({send} as unknown as OrganizationsClient)
}

function sdkError(name: string, message = name): Error {
    return Object.assign(new Error(message), {name, $metadata: {httpStatusCode: 400}})
}

const ORGANIZATION = {
    Id: 'o-abcdef1234',
    Arn: 'arn:aws:organizations::000000000000:organization/o-abcdef1234',
    FeatureSet: 'ALL' as const,
    MasterAccountId: '000000000000',
    MasterAccountEmail: 'master@example.com',
}
const UNIT = 'ou-naju-aaaaaaaa'
const NESTED = 'ou-naju-bbbbbbbb'

/** A root holding one unit, which holds another; one account at the root, one in the nested unit. */
function runtime(): SendHandler {
    return async (command) => {
        if (command instanceof DescribeOrganizationCommand) return {Organization: ORGANIZATION}
        if (command instanceof ListRootsCommand) return {Roots: [{Id: 'r-naju', Name: 'Root'}]}
        if (command instanceof ListOrganizationalUnitsForParentCommand) {
            if (command.input.ParentId === 'r-naju') return {OrganizationalUnits: [{Id: UNIT, Name: 'Engineering'}]}
            if (command.input.ParentId === UNIT) return {OrganizationalUnits: [{Id: NESTED, Name: 'Platform'}]}
            return {OrganizationalUnits: []}
        }
        if (command instanceof ListAccountsForParentCommand) {
            if (command.input.ParentId === 'r-naju') {
                return {Accounts: [{Id: '000000000000', Name: 'management', State: 'ACTIVE', Email: 'master@example.com'}]}
            }
            if (command.input.ParentId === NESTED) {
                return {Accounts: [{Id: '111111111111', Name: 'prod', Status: 'SUSPENDED', Email: 'prod@example.com', JoinedTimestamp: new Date('2026-12-01T00:00:00Z')}]}
            }
            return {Accounts: []}
        }
        if (command instanceof ListCreateAccountStatusCommand) {
            return {CreateAccountStatuses: [{Id: 'car-abcdefgh', AccountName: 'prod', State: 'SUCCEEDED', AccountId: '111111111111'}]}
        }
        return {}
    }
}

describe('AwsOrganizationsAdapter list', () => {
    test('is empty when the account is in no organization', async () => {
        const adapter = createAdapter(async () => {
            throw sdkError('AWSOrganizationsNotInUseException', 'Your account is not a member of an organization.')
        })

        expect(await adapter.list()).toEqual([])
    })

    test('lists the organization, every unit however deep, each account with its parent, and the requests', async () => {
        const resources = await createAdapter(runtime()).list()

        expect(resources.map((resource) => [resource.id, resource.type, resource.status, resource.metadata.parentId ?? null])).toEqual([
            ['o-abcdef1234', 'organization', null, null],
            [UNIT, 'organizational-unit', null, 'r-naju'],
            [NESTED, 'organizational-unit', null, UNIT],
            ['000000000000', 'account', 'ACTIVE', 'r-naju'],
            ['111111111111', 'account', 'SUSPENDED', NESTED],
            ['car-abcdefgh', 'account-request', 'SUCCEEDED', null],
        ])
    })

    test('follows NextToken', async () => {
        const base = runtime()
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListCreateAccountStatusCommand) {
                return command.input.NextToken
                    ? {CreateAccountStatuses: [{Id: 'car-second00'}]}
                    : {CreateAccountStatuses: [{Id: 'car-first000'}], NextToken: 'more'}
            }
            return base(command)
        })

        const requests = (await adapter.list()).filter((resource) => resource.type === 'account-request')

        expect(requests.map((resource) => resource.id)).toEqual(['car-first000', 'car-second00'])
    })

    test('searches by name, email and state', async () => {
        const adapter = createAdapter(runtime())

        expect((await adapter.list({search: 'PROD@'})).map((resource) => resource.id)).toEqual(['111111111111'])
        expect((await adapter.list({search: 'suspended'})).map((resource) => resource.id)).toEqual(['111111111111'])
    })

    test('offers delete on units only', async () => {
        const resources = await createAdapter(runtime()).list()

        for (const resource of resources) {
            expect(Boolean(resource.unavailableActions?.delete)).toBe(resource.type !== 'organizational-unit')
        }
    })
})

describe('AwsOrganizationsAdapter get', () => {
    test('reads each kind by its id, with the parent of a unit and of an account', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeOrganizationCommand) return {Organization: ORGANIZATION}
            if (command instanceof DescribeOrganizationalUnitCommand) return {OrganizationalUnit: {Id: UNIT, Name: 'Engineering'}}
            if (command instanceof DescribeAccountCommand) return {Account: {Id: '111111111111', Name: 'prod', JoinedMethod: 'CREATED'}}
            if (command instanceof DescribeCreateAccountStatusCommand) return {CreateAccountStatus: {Id: 'car-abcdefgh', State: 'FAILED', FailureReason: 'EMAIL_ALREADY_EXISTS'}}
            if (command instanceof ListParentsCommand) return {Parents: [{Id: 'r-naju', Type: 'ROOT'}]}
            return {}
        })

        expect((await adapter.get('o-abcdef1234'))?.metadata.featureSet).toBe('ALL')
        expect((await adapter.get(UNIT))?.metadata.parentId).toBe('r-naju')
        expect((await adapter.get('111111111111'))?.metadata).toMatchObject({parentId: 'r-naju', joinedMethod: 'CREATED'})
        expect((await adapter.get('car-abcdefgh'))?.metadata.failureReason).toBe('EMAIL_ALREADY_EXISTS')
    })

    test('is null for a missing entity, for another organization and for an unknown id', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DescribeOrganizationCommand) return {Organization: ORGANIZATION}
            if (command instanceof DescribeOrganizationalUnitCommand) throw sdkError('OrganizationalUnitNotFoundException')
            if (command instanceof DescribeAccountCommand) throw sdkError('AccountNotFoundException')
            throw sdkError('CreateAccountStatusNotFoundException')
        })

        expect(await adapter.get(UNIT)).toBeNull()
        expect(await adapter.get('999999999999')).toBeNull()
        expect(await adapter.get('car-abcdefgh')).toBeNull()
        expect(await adapter.get('o-zzzzzzzzzz')).toBeNull()
        expect(await adapter.get('garbage')).toBeNull()
    })

    test('does not hide another failure', async () => {
        const adapter = createAdapter(async () => {
            throw sdkError('AccessDeniedException', 'denied')
        })

        await expect(adapter.get(UNIT)).rejects.toThrow('denied')
    })
})

describe('AwsOrganizationsAdapter create', () => {
    function recording(responses: SendHandler) {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return responses(command)
        })
        return {sent, adapter}
    }

    test('creates the organization with every feature unless told otherwise', async () => {
        const {sent, adapter} = recording(async () => ({Organization: ORGANIZATION}))

        await adapter.create({values: {resourceType: 'organization'}})

        expect((sent[0] as CreateOrganizationCommand).input).toEqual({FeatureSet: 'ALL'})
    })

    test('creates a unit under the root when no parent is given', async () => {
        const {sent, adapter} = recording(async (command) => {
            if (command instanceof ListRootsCommand) return {Roots: [{Id: 'r-naju'}]}
            return {OrganizationalUnit: {Id: UNIT, Name: 'Engineering'}}
        })

        const created = await adapter.create({values: {resourceType: 'organizationalUnit', unitName: ' Engineering '}})

        const command = sent.find((each) => each instanceof CreateOrganizationalUnitCommand) as CreateOrganizationalUnitCommand
        expect(command.input).toEqual({ParentId: 'r-naju', Name: 'Engineering'})
        expect(created.metadata.parentId).toBe('r-naju')
    })

    test('says to create the organization first when there is none', async () => {
        const {adapter} = recording(async () => {
            throw sdkError('AWSOrganizationsNotInUseException')
        })

        await expect(adapter.create({values: {resourceType: 'organizationalUnit', unitName: 'x'}}))
            .rejects.toThrow('Create the organization first.')
    })

    test('returns the request status of a new account', async () => {
        const {sent, adapter} = recording(async () => ({CreateAccountStatus: {Id: 'car-abcdefgh', AccountName: 'prod', State: 'IN_PROGRESS'}}))

        const created = await adapter.create({values: {resourceType: 'account', accountName: 'prod', email: 'prod@example.com'}})

        expect((sent[0] as CreateAccountCommand).input).toEqual({AccountName: 'prod', Email: 'prod@example.com'})
        expect(created).toMatchObject({type: 'account-request', status: 'IN_PROGRESS'})
    })

    test('rejects bad input before calling the runtime', async () => {
        const {sent, adapter} = recording(async () => ({}))

        for (const values of [
            {resourceType: 'zzz'},
            {resourceType: 'organization', featureSet: 'NONE'},
            {resourceType: 'organizationalUnit'},
            {resourceType: 'organizationalUnit', unitName: 'x', parentId: 'nope'},
            {resourceType: 'account', accountName: 'a', email: 'nope'},
            {resourceType: 'account', accountName: 'a'.repeat(51), email: 'a@example.com'},
        ]) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(sent).toEqual([])
    })
})

describe('AwsOrganizationsAdapter delete', () => {
    test('deletes a unit', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {}
        }).delete(UNIT)

        expect((sent[0] as DeleteOrganizationalUnitCommand).input).toEqual({OrganizationalUnitId: UNIT})
    })

    test('refuses everything else', async () => {
        const adapter = createAdapter()

        for (const id of ['111111111111', 'o-abcdef1234', 'car-abcdefgh', 'garbage']) {
            await expect(adapter.delete(id)).rejects.toBeInstanceOf(NotSupportedError)
        }
    })
})

describe('AwsOrganizationsAdapter health', () => {
    test('treats an account with no organization as healthy', async () => {
        await createAdapter(async () => {
            throw sdkError('AWSOrganizationsNotInUseException')
        }).health()
    })
})
