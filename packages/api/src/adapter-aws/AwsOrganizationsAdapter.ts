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
    type Account,
    type CreateAccountStatus,
    type Organization,
    type OrganizationalUnit,
    type OrganizationsClient,
} from '@aws-sdk/client-organizations'
import {
    AWS_ORGANIZATIONS_FEATURE_SETS,
    AWS_ORGANIZATIONS_RESOURCE_TYPES,
    awsOrganizationsSchema,
} from '../cloud-spi/organizationsSchema'
import {NotSupportedError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {mapWithLimit} from '../concurrency'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * AWS Organizations through Floci core, which serves the JSON 1.1
 * `AWSOrganizationsV20161128` target. Verified against `floci/floci:latest-compat`:
 *
 *   DescribeOrganization, CreateOrganization, ListRoots
 *   ListOrganizationalUnitsForParent, DescribeOrganizationalUnit,
 *   CreateOrganizationalUnit, DeleteOrganizationalUnit
 *   ListAccountsForParent, DescribeAccount, ListParents
 *   CreateAccount, ListCreateAccountStatus, DescribeCreateAccountStatus
 *
 * An account that is not in an organization answers
 * `AWSOrganizationsNotInUseException`, which is an empty list here. The ids tell
 * the kinds apart: `o-` an organization, `ou-` a unit, `car-` an account creation
 * request, twelve digits an account. A unit or an account is addressed by its own
 * id and its parent is read from `ListParents`.
 *
 * Closing accounts, moving them, policies and invitations are not part of this
 * adapter: the first slice is the tree and its accounts.
 */

const ORGANIZATION_ID = /^o-[a-z0-9]{4,32}$/
const UNIT_ID = /^ou-[a-z0-9]{4,32}-[a-z0-9]{8,32}$/
const ROOT_ID = /^r-[a-z0-9]{4,32}$/
const ACCOUNT_ID = /^\d{12}$/
const REQUEST_ID = /^car-[a-z0-9]{8,32}$/
/** Bound on `NextToken` hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
/** AWS nests units five deep under the root. */
const MAX_UNIT_DEPTH = 5
const LIST_CONCURRENCY = 8
const REQUEST_STATES = ['IN_PROGRESS', 'SUCCEEDED', 'FAILED'] as const
const NOT_IN_USE = 'AWSOrganizationsNotInUseException'

type Kind = 'organization' | 'unit' | 'account' | 'request'

export class AwsOrganizationsAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'organizations' as const

    constructor(private readonly organizations: OrganizationsClient) {}

    schema(): ServiceSchema {
        return awsOrganizationsSchema()
    }

    descriptorOverride(): {displayName: string} {
        return {displayName: 'Organizations'}
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const organization = await this.loadOrganization()
        if (!organization) return []

        const roots = await this.listRoots()
        const units = await this.listUnits(roots.map((root) => root.Id ?? ''))
        const parents = [...roots.map((root) => root.Id ?? ''), ...units.map((unit) => unit.unit.Id ?? '')]
        const accountsByParent = await mapWithLimit(parents, LIST_CONCURRENCY, async (parentId) => {
            const accounts = await this.listAccounts(parentId)
            return accounts.map((account) => ({account, parentId}))
        })
        const requests = await this.listRequests()

        const resources = [
            organizationResource(organization),
            ...units.map(({unit, parentId}) => unitResource(unit, parentId)),
            ...accountsByParent.flat().map(({account, parentId}) => accountResource(account, parentId)),
            ...requests.map((request) => requestResource(request)),
        ]
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const kind = kindOf(id)
        if (kind === 'organization') {
            const organization = await this.loadOrganization()
            return organization?.Id === id ? organizationResource(organization, true) : null
        }
        if (kind === 'unit') {
            const unit = await this.describe(() => this.organizations.send(new DescribeOrganizationalUnitCommand({OrganizationalUnitId: id})))
            if (!unit?.OrganizationalUnit) return null
            return unitResource(unit.OrganizationalUnit, await this.parentOf(id))
        }
        if (kind === 'account') {
            const account = await this.describe(() => this.organizations.send(new DescribeAccountCommand({AccountId: id})))
            if (!account?.Account) return null
            return accountResource(account.Account, await this.parentOf(id), true)
        }
        if (kind === 'request') {
            const request = await this.describe(() => this.organizations.send(new DescribeCreateAccountStatusCommand({CreateAccountRequestId: id})))
            return request?.CreateAccountStatus ? requestResource(request.CreateAccountStatus, true) : null
        }
        return null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const resourceType = oneOf(input.values.resourceType, AWS_ORGANIZATIONS_RESOURCE_TYPES, 'resourceType')

        if (resourceType === 'organization') {
            const featureSet = input.values.featureSet === undefined || input.values.featureSet === ''
                ? 'ALL'
                : oneOf(input.values.featureSet, AWS_ORGANIZATIONS_FEATURE_SETS, 'featureSet')
            const created = await this.organizations.send(new CreateOrganizationCommand({FeatureSet: featureSet}))
            if (!created.Organization?.Id) throw new RuntimeError('Organizations did not return the created organization')
            return organizationResource(created.Organization, true)
        }

        if (resourceType === 'organizationalUnit') {
            const name = required(input.values.unitName, 'unitName', 128)
            const parentId = stringValue(input.values.parentId) || await this.rootId()
            if (!ROOT_ID.test(parentId) && !UNIT_ID.test(parentId)) {
                throw new ValidationError('parentId must be the id of the root or of an organizational unit')
            }
            const created = await this.organizations.send(new CreateOrganizationalUnitCommand({ParentId: parentId, Name: name}))
            if (!created.OrganizationalUnit?.Id) throw new RuntimeError('Organizations did not return the created unit')
            return unitResource(created.OrganizationalUnit, parentId)
        }

        const accountName = required(input.values.accountName, 'accountName', 50)
        const email = required(input.values.email, 'email', 64)
        if (email.length < 6 || !/^[^@\s]+@[^@\s]+$/.test(email)) {
            throw new ValidationError('email must be an address of 6 to 64 characters')
        }
        const created = await this.organizations.send(new CreateAccountCommand({AccountName: accountName, Email: email}))
        if (!created.CreateAccountStatus?.Id) throw new RuntimeError('Organizations did not return the account request')
        return requestResource(created.CreateAccountStatus, true)
    }

    async delete(id: string): Promise<void> {
        if (kindOf(id) !== 'unit') {
            throw new NotSupportedError('Only organizational units can be deleted from the console.')
        }
        await this.organizations.send(new DeleteOrganizationalUnitCommand({OrganizationalUnitId: id}))
    }

    async health(): Promise<void> {
        try {
            await this.organizations.send(new DescribeOrganizationCommand({}))
        } catch (error) {
            if (!isNotInUse(error)) throw error
        }
    }

    /** The organization, or null when the account is not in one. */
    private async loadOrganization(): Promise<Organization | null> {
        try {
            return (await this.organizations.send(new DescribeOrganizationCommand({}))).Organization ?? null
        } catch (error) {
            if (isNotInUse(error)) return null
            throw error
        }
    }

    private async listRoots() {
        const roots = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.organizations.send(new ListRootsCommand({NextToken: nextToken}))
            roots.push(...(response.Roots ?? []))
            nextToken = response.NextToken
            if (!nextToken) return roots
        }
        throw new RuntimeError(`Organizations kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async rootId(): Promise<string> {
        let roots
        try {
            roots = await this.listRoots()
        } catch (error) {
            if (isNotInUse(error)) throw new ValidationError('Create the organization first.')
            throw error
        }
        const id = roots[0]?.Id
        if (!id) throw new RuntimeError('Organizations did not return a root')
        return id
    }

    /** Every unit under the roots, level by level, each with the id of its parent. */
    private async listUnits(parentIds: string[]): Promise<Array<{unit: OrganizationalUnit; parentId: string}>> {
        const found: Array<{unit: OrganizationalUnit; parentId: string}> = []
        let level = parentIds
        for (let depth = 0; depth < MAX_UNIT_DEPTH && level.length > 0; depth++) {
            const children = await mapWithLimit(level, LIST_CONCURRENCY, async (parentId) => {
                const units = await this.listUnitsOf(parentId)
                return units.map((unit) => ({unit, parentId}))
            })
            const flat = children.flat()
            found.push(...flat)
            level = flat.map(({unit}) => unit.Id ?? '').filter(Boolean)
        }
        return found
    }

    private async listUnitsOf(parentId: string): Promise<OrganizationalUnit[]> {
        const units: OrganizationalUnit[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.organizations.send(new ListOrganizationalUnitsForParentCommand({ParentId: parentId, NextToken: nextToken}))
            units.push(...(response.OrganizationalUnits ?? []))
            nextToken = response.NextToken
            if (!nextToken) return units
        }
        throw new RuntimeError(`Organizations kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listAccounts(parentId: string): Promise<Account[]> {
        const accounts: Account[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.organizations.send(new ListAccountsForParentCommand({ParentId: parentId, NextToken: nextToken}))
            accounts.push(...(response.Accounts ?? []))
            nextToken = response.NextToken
            if (!nextToken) return accounts
        }
        throw new RuntimeError(`Organizations kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listRequests(): Promise<CreateAccountStatus[]> {
        const requests: CreateAccountStatus[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.organizations.send(new ListCreateAccountStatusCommand({States: [...REQUEST_STATES], NextToken: nextToken}))
            requests.push(...(response.CreateAccountStatuses ?? []))
            nextToken = response.NextToken
            if (!nextToken) return requests
        }
        throw new RuntimeError(`Organizations kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async parentOf(childId: string): Promise<string | null> {
        const response = await this.organizations.send(new ListParentsCommand({ChildId: childId}))
        return response.Parents?.[0]?.Id ?? null
    }

    /** The response, or null when the runtime says the entity is not there. */
    private async describe<T>(read: () => Promise<T>): Promise<T | null> {
        try {
            return await read()
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
    }
}

function kindOf(id: string): Kind | null {
    if (ORGANIZATION_ID.test(id)) return 'organization'
    if (UNIT_ID.test(id)) return 'unit'
    if (REQUEST_ID.test(id)) return 'request'
    if (ACCOUNT_ID.test(id)) return 'account'
    return null
}

function organizationResource(organization: Organization, includeDetails = false): CloudResource {
    const id = organization.Id ?? ''
    return {
        id,
        name: id,
        cloud: 'aws',
        service: 'organizations',
        type: 'organization',
        region: null,
        createdAt: null,
        status: null,
        unavailableActions: {delete: 'Only organizational units can be deleted from the console.'},
        metadata: {
            provider: 'aws',
            arn: organization.Arn,
            featureSet: organization.FeatureSet,
            managementAccountId: organization.MasterAccountId,
            email: organization.MasterAccountEmail,
            ...(includeDetails ? {
                managementAccountArn: organization.MasterAccountArn,
                availablePolicyTypes: organization.AvailablePolicyTypes ?? [],
            } : {}),
        },
    }
}

function unitResource(unit: OrganizationalUnit, parentId: string | null): CloudResource {
    return {
        id: unit.Id ?? '',
        name: unit.Name ?? unit.Id ?? '',
        cloud: 'aws',
        service: 'organizations',
        type: 'organizational-unit',
        region: null,
        createdAt: null,
        status: null,
        metadata: {
            provider: 'aws',
            arn: unit.Arn,
            parentId,
        },
    }
}

function accountResource(account: Account, parentId: string | null, includeDetails = false): CloudResource {
    return {
        id: account.Id ?? '',
        name: account.Name ?? account.Id ?? '',
        cloud: 'aws',
        service: 'organizations',
        type: 'account',
        region: null,
        createdAt: account.JoinedTimestamp?.toISOString() ?? null,
        status: account.State ?? account.Status ?? null,
        unavailableActions: {delete: 'Only organizational units can be deleted from the console.'},
        metadata: {
            provider: 'aws',
            arn: account.Arn,
            email: account.Email,
            parentId,
            ...(includeDetails ? {joinedMethod: account.JoinedMethod} : {}),
        },
    }
}

function requestResource(request: CreateAccountStatus, includeDetails = false): CloudResource {
    const id = request.Id ?? ''
    return {
        id,
        name: request.AccountName ?? id,
        cloud: 'aws',
        service: 'organizations',
        type: 'account-request',
        region: null,
        createdAt: request.RequestedTimestamp?.toISOString() ?? null,
        status: request.State ?? null,
        unavailableActions: {delete: 'An account request is history: it cannot be deleted.'},
        metadata: {
            provider: 'aws',
            accountId: request.AccountId,
            failureReason: request.FailureReason,
            ...(includeDetails ? {completedAt: request.CompletedTimestamp?.toISOString()} : {}),
        },
    }
}

function matches(resource: CloudResource, search: string): boolean {
    const metadata = resource.metadata
    return [resource.id, resource.name, resource.status, resource.type, metadata.email, metadata.parentId, metadata.accountId]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

function required(value: unknown, field: string, maxLength: number): string {
    const text = stringValue(value)
    if (!text) throw new ValidationError(`${field} is required`)
    if (text.length > maxLength) throw new ValidationError(`${field} must be at most ${maxLength} characters`)
    return text
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    throw new ValidationError(`${field} must be one of ${allowed.join(', ')}`)
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function isNotInUse(error: unknown): boolean {
    return !!error && typeof error === 'object' && (error as {name?: string}).name === NOT_IN_USE
}

const NOT_FOUND_NAMES = new Set([
    'OrganizationalUnitNotFoundException',
    'AccountNotFoundException',
    'CreateAccountStatusNotFoundException',
    NOT_IN_USE,
])

function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return NOT_FOUND_NAMES.has(value.name ?? '') || value.$metadata?.httpStatusCode === 404
}
