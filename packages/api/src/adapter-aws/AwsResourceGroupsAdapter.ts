import {
    CreateGroupCommand,
    DeleteGroupCommand,
    GetGroupCommand,
    GetGroupQueryCommand,
    ListGroupResourcesCommand,
    ListGroupsCommand,
    type GroupIdentifier,
    type ResourceGroupsClient,
    type ResourceQuery as GroupResourceQuery,
} from '@aws-sdk/client-resource-groups'
import {regionFromArn} from './arnRegion'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AWS_RESOURCE_GROUP_DESCRIPTION_MESSAGE,
    AWS_RESOURCE_GROUP_DESCRIPTION_PATTERN,
    AWS_RESOURCE_GROUP_NAME_MESSAGE,
    AWS_RESOURCE_GROUP_NAME_PATTERN,
    AWS_RESOURCE_GROUP_QUERY_MAX_LENGTH,
    AWS_TAG_KEY_MAX_LENGTH,
    AWS_TAG_VALUE_MAX_LENGTH,
    awsResourceGroupsSchema,
} from '../cloud-spi/resourceGroupsSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * AWS Resource Groups through Floci core, which serves the resource-groups
 * REST-JSON API. Every call here is one the floci/floci Resource Groups service
 * documents:
 *
 *   ListGroups, GetGroup, GetGroupQuery, CreateGroup, DeleteGroup, ListGroupResources
 *
 * A group is addressed by its name, which is unique in the account and Region.
 * The console creates tag-query groups over every supported resource type, the
 * only query Floci answers. Inspect adds the group's query and the resources it
 * holds: Floci answers a tag query when it is listed, so the list is current.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100

const TAG_QUERY_TYPE = 'TAG_FILTERS_1_0'
const ALL_SUPPORTED = 'AWS::AllSupported'

export class AwsResourceGroupsAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'resourcegroups' as const

    constructor(private readonly resourceGroups: ResourceGroupsClient) {}

    schema(): ServiceSchema {
        return awsResourceGroupsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const resources = (await this.listGroups()).map(groupResource)
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        let response
        try {
            response = await this.resourceGroups.send(new GetGroupCommand({Group: id}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        const group = response.Group
        if (!group) throw new RuntimeError(`AWS Resource Groups did not return group ${id}`)

        const [resourceQuery, resources] = await Promise.all([this.groupQuery(id), this.groupResources(id)])
        const resource = groupResource({GroupName: group.Name, GroupArn: group.GroupArn, Description: group.Description})
        return {...resource, metadata: {...resource.metadata, ...queryView(resourceQuery), resources}}
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = groupName(input.values.name)
        const description = optionalDescription(input.values.description)
        const created = await this.resourceGroups.send(new CreateGroupCommand({
            Name: name,
            ...(description ? {Description: description} : {}),
            ResourceQuery: tagQuery(input.values.tagKey, input.values.tagValues),
        }))
        const group = created.Group
        if (!group?.GroupArn) throw new RuntimeError('AWS Resource Groups did not return the created group')

        const resource = groupResource({GroupName: group.Name ?? name, GroupArn: group.GroupArn, Description: group.Description})
        return {...resource, metadata: {...resource.metadata, ...queryView(created.ResourceQuery)}}
    }

    async delete(id: string): Promise<void> {
        await this.resourceGroups.send(new DeleteGroupCommand({Group: id}))
    }

    async health(): Promise<void> {
        await this.resourceGroups.send(new ListGroupsCommand({MaxResults: 1}))
    }

    private async listGroups(): Promise<GroupIdentifier[]> {
        const groups: GroupIdentifier[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.resourceGroups.send(new ListGroupsCommand({NextToken: nextToken}))
            groups.push(...(response.GroupIdentifiers ?? []))
            nextToken = response.NextToken
            if (!nextToken) return groups
        }
        throw new RuntimeError(`AWS Resource Groups kept returning group pages after ${MAX_PAGES}; refusing a partial list`)
    }

    private async groupQuery(group: string): Promise<GroupResourceQuery | null> {
        try {
            const response = await this.resourceGroups.send(new GetGroupQueryCommand({Group: group}))
            return response.GroupQuery?.ResourceQuery ?? null
        } catch (error) {
            // A group made from a service configuration, such as an EC2 capacity
            // reservation pool, has no query: Floci answers BadRequestException.
            if (isBadRequest(error)) return null
            throw error
        }
    }

    /** The ARNs of the group's resources, every page of them. */
    private async groupResources(group: string): Promise<string[]> {
        const arns: string[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.resourceGroups.send(new ListGroupResourcesCommand({Group: group, NextToken: nextToken}))
            for (const item of response.Resources ?? []) {
                if (item.Identifier?.ResourceArn) arns.push(item.Identifier.ResourceArn)
            }
            nextToken = response.NextToken
            if (!nextToken) return arns
        }
        throw new RuntimeError(`AWS Resource Groups kept returning resource pages for ${group} after ${MAX_PAGES}; refusing a partial list`)
    }
}

function groupResource(group: GroupIdentifier): CloudResource {
    const arn = group.GroupArn ?? ''
    const name = group.GroupName || nameFromArn(arn)
    return {
        id: name,
        name,
        cloud: 'aws',
        service: 'resourcegroups',
        type: 'resource-group',
        region: regionFromArn(arn),
        // Resource Groups reports no creation time, and inventing one would be fake data.
        createdAt: null,
        status: null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            description: group.Description ?? null,
        },
    }
}

function queryView(query: GroupResourceQuery | null | undefined) {
    return {queryType: query?.Type ?? null, query: parsedQuery(query?.Query)}
}

/** The runtime stores the query as a JSON document; show it parsed, or as sent when it does not parse. */
function parsedQuery(document: string | undefined): unknown {
    if (!document) return null
    try {
        return JSON.parse(document)
    } catch {
        return document
    }
}

/**
 * The tag query the console creates a group from: one tag key over every
 * supported resource type. A key without values matches any value of the key.
 */
function tagQuery(keyValue: unknown, valuesValue: unknown): GroupResourceQuery {
    const key = text(keyValue)
    if (!key) throw new ValidationError('tagKey is required')
    if (key.length > AWS_TAG_KEY_MAX_LENGTH) {
        throw new ValidationError(`tagKey must be at most ${AWS_TAG_KEY_MAX_LENGTH} characters`)
    }
    const values = optionalText(valuesValue, 'tagValues must be a string of comma-separated values')
        .split(',').map((value) => value.trim()).filter(Boolean)
    if (values.some((value) => value.length > AWS_TAG_VALUE_MAX_LENGTH)) {
        throw new ValidationError(`Each tag value must be at most ${AWS_TAG_VALUE_MAX_LENGTH} characters`)
    }
    const query = JSON.stringify({
        ResourceTypeFilters: [ALL_SUPPORTED],
        TagFilters: [values.length ? {Key: key, Values: values} : {Key: key}],
    })
    // Floci counts the limit in Unicode characters, not UTF-16 units, so count the same way.
    const length = [...query].length
    if (length > AWS_RESOURCE_GROUP_QUERY_MAX_LENGTH) {
        throw new ValidationError(
            `tagValues make the tag query ${length} characters long, and CreateGroup accepts at most `
            + `${AWS_RESOURCE_GROUP_QUERY_MAX_LENGTH}. Shorten the list of tag values.`,
        )
    }
    return {Type: TAG_QUERY_TYPE, Query: query}
}

function groupName(value: unknown): string {
    const name = text(value)
    if (!name) throw new ValidationError('name is required')
    if (!new RegExp(AWS_RESOURCE_GROUP_NAME_PATTERN).test(name)) {
        throw new ValidationError(`name is invalid. ${AWS_RESOURCE_GROUP_NAME_MESSAGE}`)
    }
    return name
}

function optionalDescription(value: unknown): string | undefined {
    const description = optionalText(value, 'description must be a string')
    if (!description) return undefined
    if (!new RegExp(AWS_RESOURCE_GROUP_DESCRIPTION_PATTERN).test(description)) {
        throw new ValidationError(`description is invalid. ${AWS_RESOURCE_GROUP_DESCRIPTION_MESSAGE}`)
    }
    return description
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

/**
 * An optional string, trimmed. An omitted value (undefined or null) reads as
 * blank. Any other value that is not a string is refused with the refusal given,
 * because reading it as blank would widen the tag query or drop the description.
 */
function optionalText(value: unknown, refusal: string): string {
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw new ValidationError(refusal)
    return value.trim()
}

/** The name a group ARN ends with: arn:aws:resource-groups:<region>:<account>:group/<name>. */
function nameFromArn(arn: string): string {
    return /:group\/(.+)$/.exec(arn)?.[1] ?? ''
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.name, resource.metadata.description]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** Floci answers a missing group with NotFoundException and status 404. */
function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'NotFoundException' || value.$metadata?.httpStatusCode === 404
}

function isBadRequest(error: unknown): boolean {
    return !!error && typeof error === 'object' && (error as {name?: string}).name === 'BadRequestException'
}
