import {describe, expect, test} from 'bun:test'
import {
    BadRequestException,
    CreateGroupCommand,
    DeleteGroupCommand,
    GetGroupCommand,
    GetGroupQueryCommand,
    ListGroupResourcesCommand,
    ListGroupsCommand,
    NotFoundException,
    ResourceGroupsServiceException,
    type ResourceGroupsClient,
} from '@aws-sdk/client-resource-groups'
import {AwsResourceGroupsAdapter} from './AwsResourceGroupsAdapter'
import {mapAwsSdkError} from './awsErrors'
import {RuntimeError, ValidationError, toHttpError} from '../cloud-spi/errors'
import {awsResourceGroupsSchema} from '../cloud-spi/resourceGroupsSchema'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsResourceGroupsAdapter({send} as unknown as ResourceGroupsClient)
}

/** Floci answers a missing group with NotFoundException and status 404. */
function notFound() {
    return new NotFoundException({message: 'The resource group was not found.', $metadata: {httpStatusCode: 404}})
}

/**
 * A 404 that names no error type, as a server that does not know the path answers it. The SDK
 * raises the service's base exception named Unknown for a JSON body of {"message":"Not Found"}.
 */
function untypedNotFound() {
    return new ResourceGroupsServiceException({name: 'Unknown', $fault: 'client', $metadata: {httpStatusCode: 404}, message: 'Not Found'})
}

/** Floci refuses a request it cannot serve with BadRequestException and status 400. */
function badRequest(message: string) {
    return new BadRequestException({message, $metadata: {httpStatusCode: 400}})
}

/**
 * Floci's IAM enforcement denies a REST-JSON request with 403 AccessDeniedException. The
 * Resource Groups model does not declare that name, so the SDK raises the service's base exception.
 */
function denied(action: string) {
    return new ResourceGroupsServiceException({
        name: 'AccessDeniedException',
        $fault: 'client',
        $metadata: {httpStatusCode: 403},
        message: `User: arn:aws:iam::000000000000:user/reader is not authorized to perform: ${action} on resource: ${GROUP_ARN} because no identity-based policy allows the ${action} action`,
    })
}

const GROUP_ARN = 'arn:aws:resource-groups:us-east-1:000000000000:group/dev'
const QUERY = '{"ResourceTypeFilters":["AWS::AllSupported"],"TagFilters":[{"Key":"env","Values":["dev"]}]}'
const QUEUE_ARN = 'arn:aws:sqs:us-east-1:000000000000:orders'
const BUCKET_ARN = 'arn:aws:s3:::dev-assets'

/** The length CreateGroup measures: the tag query the console sends, in characters. */
function queryLength(key: string, values: string[]): number {
    return [...JSON.stringify({ResourceTypeFilters: ['AWS::AllSupported'], TagFilters: [{Key: key, Values: values}]})].length
}

/** The inputs each command was sent with, in order. */
function inputsOf<T>(sent: unknown[], type: new (...args: never[]) => T): unknown[] {
    return sent.filter((command) => command instanceof type).map((command) => (command as {input: unknown}).input)
}

describe('AwsResourceGroupsAdapter list', () => {
    test('is empty when the account has no groups', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
        expect(await createAdapter(async () => ({GroupIdentifiers: []})).list()).toEqual([])
    })

    test('lists each group by its name, with its ARN, Region and description', async () => {
        const adapter = createAdapter(async () => ({
            GroupIdentifiers: [{GroupName: 'dev', GroupArn: GROUP_ARN, Description: 'dev stack'}],
        }))

        expect(await adapter.list()).toEqual([{
            id: 'dev',
            name: 'dev',
            cloud: 'aws',
            service: 'resourcegroups',
            type: 'resource-group',
            region: 'us-east-1',
            createdAt: null,
            status: null,
            metadata: {provider: 'aws', arn: GROUP_ARN, description: 'dev stack'},
        }])
    })

    test('reads fields the runtime leaves out as unknown rather than inventing them', async () => {
        const adapter = createAdapter(async () => ({
            GroupIdentifiers: [{GroupArn: GROUP_ARN}, {GroupName: 'no-arn'}],
        }))

        const [fromArn, noArn] = await adapter.list()

        expect(fromArn).toMatchObject({id: 'dev', name: 'dev', region: 'us-east-1', metadata: {arn: GROUP_ARN, description: null}})
        expect(noArn).toMatchObject({id: 'no-arn', name: 'no-arn', region: null, metadata: {arn: null, description: null}})
    })

    test('follows the next token to the last page and searches name and description', async () => {
        const inputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (!(command instanceof ListGroupsCommand)) throw new Error('unexpected command')
            inputs.push(command.input)
            if (command.input.NextToken === undefined) {
                return {GroupIdentifiers: [{GroupName: 'dev', GroupArn: GROUP_ARN}], NextToken: 'next-page'}
            }
            return {GroupIdentifiers: [{GroupName: 'prod', GroupArn: `${GROUP_ARN}-prod`, Description: 'Payments stack'}]}
        })

        expect((await adapter.list()).map((resource) => resource.name)).toEqual(['dev', 'prod'])
        expect(inputs).toEqual([{NextToken: undefined}, {NextToken: 'next-page'}])
        expect((await adapter.list({search: ' DEV '})).map((resource) => resource.name)).toEqual(['dev'])
        expect((await adapter.list({search: 'payments'})).map((resource) => resource.name)).toEqual(['prod'])
        expect(await adapter.list({search: 'missing'})).toEqual([])
    })

    test('stops after 100 pages of a runtime that never stops paging', async () => {
        const pages: unknown[] = []
        const adapter = createAdapter(async (command) => {
            pages.push(command)
            return {GroupIdentifiers: [], NextToken: 'same'}
        })

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
        expect(pages).toHaveLength(100)
    })
})

describe('AwsResourceGroupsAdapter get', () => {
    test('a tag-query group carries its query, parsed, and the resources it holds', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev', Description: 'dev stack'}}
            if (command instanceof GetGroupQueryCommand) {
                return {GroupQuery: {GroupName: 'dev', ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: QUERY}}}
            }
            // Floci names a tag-query member by its ARN alone.
            if (command instanceof ListGroupResourcesCommand) {
                return {Resources: [{Identifier: {ResourceArn: QUEUE_ARN}}, {Identifier: {ResourceArn: BUCKET_ARN}}]}
            }
            throw new Error('unexpected command')
        })

        const resource = await adapter.get('dev')

        expect(inputsOf(sent, GetGroupCommand)).toEqual([{Group: 'dev'}])
        expect(inputsOf(sent, GetGroupQueryCommand)).toEqual([{Group: 'dev'}])
        expect(inputsOf(sent, ListGroupResourcesCommand)).toEqual([{Group: 'dev', NextToken: undefined}])
        expect(resource).toEqual({
            id: 'dev',
            name: 'dev',
            cloud: 'aws',
            service: 'resourcegroups',
            type: 'resource-group',
            region: 'us-east-1',
            createdAt: null,
            status: null,
            metadata: {
                provider: 'aws',
                arn: GROUP_ARN,
                description: 'dev stack',
                queryType: 'TAG_FILTERS_1_0',
                query: {ResourceTypeFilters: ['AWS::AllSupported'], TagFilters: [{Key: 'env', Values: ['dev']}]},
                resources: [QUEUE_ARN, BUCKET_ARN],
            },
        })
    })

    test('lists every page of resources and skips entries without an ARN', async () => {
        const inputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
            if (command instanceof GetGroupQueryCommand) return {GroupQuery: {GroupName: 'dev', ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: QUERY}}}
            if (command instanceof ListGroupResourcesCommand) {
                inputs.push(command.input)
                if (command.input.NextToken === undefined) {
                    return {Resources: [{Identifier: {ResourceArn: QUEUE_ARN}}, {Identifier: {}}, {}], NextToken: 'next-page'}
                }
                return {Resources: [{Identifier: {ResourceArn: BUCKET_ARN}}]}
            }
            throw new Error('unexpected command')
        })

        const resource = await adapter.get('dev')

        expect(inputs).toEqual([{Group: 'dev', NextToken: undefined}, {Group: 'dev', NextToken: 'next-page'}])
        expect(resource?.metadata.resources).toEqual([QUEUE_ARN, BUCKET_ARN])
    })

    test('a group whose query matches nothing holds no resources, and a missing description reads as none', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
            if (command instanceof GetGroupQueryCommand) return {GroupQuery: {GroupName: 'dev', ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: QUERY}}}
            if (command instanceof ListGroupResourcesCommand) return {}
            throw new Error('unexpected command')
        })

        const resource = await adapter.get('dev')

        expect(resource?.metadata).toMatchObject({description: null, queryType: 'TAG_FILTERS_1_0', resources: []})
    })

    test('a capacity reservation pool has no query, and its members are still listed', async () => {
        const reservation = 'arn:aws:ec2:us-east-1:000000000000:capacity-reservation/cr-0123456789abcdef0'
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
            if (command instanceof GetGroupQueryCommand) throw badRequest('The group is not defined by a resource query.')
            if (command instanceof ListGroupResourcesCommand) {
                return {Resources: [{Identifier: {ResourceArn: reservation, ResourceType: 'AWS::EC2::CapacityReservation'}}]}
            }
            throw new Error('unexpected command')
        })

        const resource = await adapter.get('dev')

        expect(resource?.metadata).toMatchObject({queryType: null, query: null, resources: [reservation]})
    })

    test('a query that does not parse is shown as the runtime sent it', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
            if (command instanceof GetGroupQueryCommand) return {GroupQuery: {GroupName: 'dev', ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: 'not json'}}}
            return {}
        })

        expect((await adapter.get('dev'))?.metadata).toMatchObject({queryType: 'TAG_FILTERS_1_0', query: 'not json'})
    })

    test('is null for a missing group', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            throw notFound()
        })

        expect(await adapter.get('gone')).toBeNull()
        expect(sent).toHaveLength(1)
    })

    test('is null for a 404 that names no error type', async () => {
        const adapter = createAdapter(async () => {
            throw untypedNotFound()
        })

        expect(await adapter.get('gone')).toBeNull()
    })

    test('a denied read fails the inspect instead of reading as a missing group, query or member list', async () => {
        const group = {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        const query = {GroupQuery: {GroupName: 'dev', ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: QUERY}}}
        const deniedGroup = createAdapter(async () => {
            throw denied('resource-groups:GetGroup')
        })
        const deniedQuery = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return group
            if (command instanceof GetGroupQueryCommand) throw denied('resource-groups:GetGroupQuery')
            return {}
        })
        const deniedMembers = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return group
            if (command instanceof GetGroupQueryCommand) return query
            throw denied('resource-groups:ListGroupResources')
        })

        const failure = await deniedGroup.get('dev').catch((error: unknown) => error)

        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({status: 403, body: {code: 'access_denied'}})
        await expect(deniedQuery.get('dev')).rejects.toThrow('is not authorized to perform: resource-groups:GetGroupQuery')
        await expect(deniedMembers.get('dev')).rejects.toThrow('is not authorized to perform: resource-groups:ListGroupResources')
    })

    test('fails instead of inventing a group when the runtime answers without one', async () => {
        await expect(createAdapter(async () => ({})).get('dev')).rejects.toBeInstanceOf(RuntimeError)
    })

    test('stops after 100 pages of resources from a runtime that never stops paging', async () => {
        const pages: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetGroupCommand) return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
            if (command instanceof GetGroupQueryCommand) return {}
            pages.push(command)
            return {Resources: [], NextToken: 'same'}
        })

        await expect(adapter.get('dev')).rejects.toBeInstanceOf(RuntimeError)
        expect(pages).toHaveLength(100)
    })
})

describe('AwsResourceGroupsAdapter create', () => {
    test('creates a tag-query group over every supported type from the trimmed key, values and description', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            const input = (command as CreateGroupCommand).input
            return {
                Group: {GroupArn: GROUP_ARN, Name: 'dev', Description: 'dev stack'},
                ResourceQuery: input.ResourceQuery,
                Tags: {},
            }
        })

        const resource = await adapter.create({
            values: {name: ' dev ', tagKey: ' env ', tagValues: ' dev, staging ,, ', description: ' dev stack '},
        })

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(CreateGroupCommand)
        expect((sent[0] as CreateGroupCommand).input).toEqual({
            Name: 'dev',
            Description: 'dev stack',
            ResourceQuery: {
                Type: 'TAG_FILTERS_1_0',
                Query: '{"ResourceTypeFilters":["AWS::AllSupported"],"TagFilters":[{"Key":"env","Values":["dev","staging"]}]}',
            },
        })
        expect(resource).toMatchObject({
            id: 'dev',
            name: 'dev',
            region: 'us-east-1',
            metadata: {
                arn: GROUP_ARN,
                description: 'dev stack',
                queryType: 'TAG_FILTERS_1_0',
                query: {ResourceTypeFilters: ['AWS::AllSupported'], TagFilters: [{Key: 'env', Values: ['dev', 'staging']}]},
            },
        })
    })

    test('a key without values matches any value of it, and an empty description is not sent', async () => {
        const inputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            inputs.push((command as CreateGroupCommand).input)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })

        await adapter.create({values: {name: 'dev', tagKey: 'env'}})
        const resource = await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: ' , ', description: '  '}})

        const anyValue = {
            Name: 'dev',
            ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: '{"ResourceTypeFilters":["AWS::AllSupported"],"TagFilters":[{"Key":"env"}]}'},
        }
        expect(inputs).toEqual([anyValue, anyValue])
        // The runtime did not echo the query back, so none is shown.
        expect(resource.metadata).toMatchObject({description: null, queryType: null, query: null})
    })

    test('reads a null tagValues or description as omitted, as it reads a blank one', async () => {
        const inputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            inputs.push((command as CreateGroupCommand).input)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })

        await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: null, description: null}})

        expect(inputs).toEqual([{
            Name: 'dev',
            ResourceQuery: {Type: 'TAG_FILTERS_1_0', Query: '{"ResourceTypeFilters":["AWS::AllSupported"],"TagFilters":[{"Key":"env"}]}'},
        }])
    })

    test('refuses a tagValues or description that is not a string, before any request', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })

        // Read as blank, ["prod"] would make a group of every value of the key.
        for (const tagValues of [['prod'], 5, true, {prod: true}]) {
            const failure = await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues}}).catch((error: unknown) => error)
            expect(failure).toBeInstanceOf(ValidationError)
            expect((failure as Error).message).toBe('tagValues must be a string of comma-separated values')
        }
        for (const description of [['dev stack'], 42, false, {text: 'dev stack'}]) {
            const failure = await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: 'prod', description}})
                .catch((error: unknown) => error)
            expect(failure).toBeInstanceOf(ValidationError)
            expect((failure as Error).message).toBe('description must be a string')
        }
        expect(sent).toEqual([])
    })

    test('refuses tag values that are each valid but together make a query longer than CreateGroup accepts', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })
        // Sixteen distinct values of 256 characters, the longest one tag value can be.
        const values = Array.from({length: 16}, (_, index) => `${index}-`.padEnd(256, 'v'))

        const failure = await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: values.join(',')}})
            .catch((error: unknown) => error)

        expect(queryLength('env', values)).toBe(4229)
        expect(failure).toBeInstanceOf(ValidationError)
        expect((failure as Error).message).toBe(
            'tagValues make the tag query 4229 characters long, and CreateGroup accepts at most 4096. Shorten the list of tag values.',
        )
        expect(sent).toEqual([])
    })

    test('sends a tag query of exactly 4096 characters and refuses one of 4097', async () => {
        const queries: string[] = []
        const adapter = createAdapter(async (command) => {
            queries.push((command as CreateGroupCommand).input.ResourceQuery?.Query ?? '')
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })
        const values = Array.from({length: 15}, (_, index) => `${index}-`.padEnd(256, 'v'))
        // The last value takes what is left of the 4096 characters.
        const last = 'v'.repeat(4096 - queryLength('env', [...values, '']))

        await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: [...values, last].join(',')}})
        const failure = await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: [...values, `${last}v`].join(',')}})
            .catch((error: unknown) => error)

        expect(queries).toHaveLength(1)
        expect([...queries[0]].length).toBe(4096)
        expect(failure).toBeInstanceOf(ValidationError)
        expect((failure as Error).message).toContain('tag query 4097 characters long')
    })

    test('counts the query in characters as Floci does, so a letter outside the Basic Multilingual Plane counts once', async () => {
        const queries: string[] = []
        const adapter = createAdapter(async (command) => {
            queries.push((command as CreateGroupCommand).input.ResourceQuery?.Query ?? '')
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })
        // Each value is 128 characters, two UTF-16 units apiece: 256 units, still one valid tag value.
        const values = Array.from({length: 16}, () => '𝒜'.repeat(128))

        await adapter.create({values: {name: 'dev', tagKey: 'env', tagValues: values.join(',')}})

        expect(queries).toHaveLength(1)
        expect(queries[0].length).toBeGreaterThan(4096)
        expect([...queries[0]].length).toBeLessThanOrEqual(4096)
    })

    test('fails instead of inventing a group when the runtime returns no ARN', async () => {
        const adapter = createAdapter(async () => ({Group: {Name: 'dev'}}))

        await expect(adapter.create({values: {name: 'dev', tagKey: 'env'}})).rejects.toBeInstanceOf(RuntimeError)
    })

    test('names the created group as requested when the runtime answers with an ARN and no name', async () => {
        // The model lets a group ARN end in the name and a 26-character suffix, so the ARN is no source for the name.
        const arn = `${GROUP_ARN}/0123456789abcdefghijklmnop`
        const adapter = createAdapter(async () => ({Group: {GroupArn: arn}}))

        const resource = await adapter.create({values: {name: ' dev ', tagKey: 'env'}})

        expect(resource).toMatchObject({id: 'dev', name: 'dev', region: 'us-east-1', metadata: {arn}})
    })

    test('refuses a name of only one or two periods, which a URL path drops, before any request', async () => {
        const names: unknown[] = []
        const adapter = createAdapter(async (command) => {
            names.push((command as CreateGroupCommand).input.Name)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })

        for (const name of ['.', '..', ' . ', ' .. ']) {
            const failure = await adapter.create({values: {name, tagKey: 'env'}}).catch((error: unknown) => error)
            expect(failure).toBeInstanceOf(ValidationError)
            expect((failure as Error).message).toContain('A name of only one or two periods is not allowed.')
        }
        expect(names).toEqual([])

        const accepted = ['...', '....', '.hidden', 'a.b', '..a', 'a..', '._', '-', '_']
        for (const name of accepted) await adapter.create({values: {name, tagKey: 'env'}})
        expect(names).toEqual(accepted)
    })

    test('the create form refuses and accepts the same names as the adapter', () => {
        const pattern = awsResourceGroupsSchema().fields.find((field) => field.name === 'name')?.validation?.pattern
        expect(pattern).toBeString()
        // What a browser compiles for <input pattern>, and what the form's own check runs.
        const asHtml = new RegExp(`^(?:${pattern})$`, 'v')
        const asScript = new RegExp(pattern!)

        for (const name of ['.', '..', ' .. ', 'aws-dev', 'AWS', 'has space', 'x'.repeat(301)]) {
            expect([name, asHtml.test(name), asScript.test(name)]).toEqual([name, false, false])
        }
        for (const name of ['...', '.hidden', 'a.b', '..a', 'a..', 'my-aws_group.1', 'dev', 'x'.repeat(300)]) {
            expect([name, asHtml.test(name), asScript.test(name)]).toEqual([name, true, true])
        }
    })

    test('rejects a missing or malformed name, key, value or description before any request', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })
        const refused = [
            {tagKey: 'env'},
            {name: '  ', tagKey: 'env'},
            {name: 'has space', tagKey: 'env'},
            {name: 'x'.repeat(301), tagKey: 'env'},
            {name: 'aws-dev', tagKey: 'env'},
            {name: 'AWSdev', tagKey: 'env'},
            {name: 'Aws', tagKey: 'env'},
            {name: 'dev'},
            {name: 'dev', tagKey: '  '},
            {name: 'dev', tagKey: 'k'.repeat(129)},
            {name: 'dev', tagKey: 'env', tagValues: `ok,${'v'.repeat(257)}`},
            {name: 'dev', tagKey: 'env', description: 'not allowed!'},
            {name: 'dev', tagKey: 'env', description: 'd'.repeat(1025)},
        ]

        for (const values of refused) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(sent).toHaveLength(0)
    })

    test('accepts the longest name, key, value and description AWS allows, and a name that only contains aws', async () => {
        const names: unknown[] = []
        const adapter = createAdapter(async (command) => {
            names.push((command as CreateGroupCommand).input.Name)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        })

        await adapter.create({
            values: {name: 'x'.repeat(300), tagKey: 'k'.repeat(128), tagValues: 'v'.repeat(256), description: 'd'.repeat(1024)},
        })
        await adapter.create({values: {name: 'my-aws_group.1', tagKey: 'env'}})

        expect(names).toEqual(['x'.repeat(300), 'my-aws_group.1'])
    })

    test('passes the runtime refusal of a taken name through as a 400 with its message', async () => {
        const taken = badRequest('A resource group with this name already exists.')
        const adapter = createAdapter(async () => {
            throw taken
        })

        const failure = await adapter.create({values: {name: 'dev', tagKey: 'env'}}).catch((error: unknown) => error)

        expect(failure).toBe(taken)
        expect(toHttpError(failure, mapAwsSdkError)).toEqual({
            status: 400,
            body: {error: taken.message, code: 'invalid_request', message: taken.message},
        })
    })
})

describe('AwsResourceGroupsAdapter delete', () => {
    test('deletes the group by its name', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {Group: {GroupArn: GROUP_ARN, Name: 'dev'}}
        }).delete('dev')

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(DeleteGroupCommand)
        expect((sent[0] as DeleteGroupCommand).input).toEqual({Group: 'dev'})
    })

    test('passes a missing group through as a 404', async () => {
        const failure = await createAdapter(async () => {
            throw notFound()
        }).delete('gone').catch((error: unknown) => error)

        expect(toHttpError(failure, mapAwsSdkError)).toMatchObject({status: 404, body: {code: 'resource_not_found'}})
    })
})

describe('AwsResourceGroupsAdapter health', () => {
    test('asks the runtime for a single group', async () => {
        const sent: unknown[] = []
        await createAdapter(async (command) => {
            sent.push(command)
            return {}
        }).health()

        expect(sent).toHaveLength(1)
        expect(sent[0]).toBeInstanceOf(ListGroupsCommand)
        expect((sent[0] as ListGroupsCommand).input).toEqual({MaxResults: 1})
    })
})
