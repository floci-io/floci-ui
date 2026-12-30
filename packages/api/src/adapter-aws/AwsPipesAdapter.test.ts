import {describe, expect, test} from 'bun:test'
import {
    ConflictException,
    CreatePipeCommand,
    DeletePipeCommand,
    DescribePipeCommand,
    ListPipesCommand,
    NotFoundException,
    StartPipeCommand,
    StopPipeCommand,
    type PipesClient,
} from '@aws-sdk/client-pipes'
import {AwsPipesAdapter} from './AwsPipesAdapter'
import {mapAwsSdkError} from './awsErrors'
import {RuntimeError, ValidationError, toHttpError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsPipesAdapter({send} as unknown as PipesClient)
}

const SOURCE = 'arn:aws:sqs:us-east-1:000000000000:src-q'
const TARGET = 'arn:aws:sqs:us-east-1:000000000000:dst-q'
const ROLE = 'arn:aws:iam::000000000000:role/pipe-role'
const PIPE_ARN = 'arn:aws:pipes:us-east-1:000000000000:pipe/p1'

/** A pipe as ListPipes answers: summaries only, with no parameter blocks. */
const SUMMARY = {
    Name: 'p1',
    Arn: PIPE_ARN,
    DesiredState: 'RUNNING',
    CurrentState: 'RUNNING',
    CreationTime: new Date('2026-12-30T16:41:05Z'),
    LastModifiedTime: new Date('2026-12-30T16:41:05Z'),
    Source: SOURCE,
    Target: TARGET,
}

const DESCRIBED = {
    Arn: PIPE_ARN,
    Name: 'p1',
    Description: 'orders',
    DesiredState: 'RUNNING',
    CurrentState: 'RUNNING',
    Source: SOURCE,
    Enrichment: 'arn:aws:lambda:us-east-1:000000000000:function:enrich',
    Target: TARGET,
    RoleArn: ROLE,
    SourceParameters: {SqsQueueParameters: {BatchSize: 5}},
    Tags: {team: 'a'},
    CreationTime: new Date('2026-12-30T16:41:05Z'),
    LastModifiedTime: new Date('2026-12-30T16:41:07Z'),
}

const VALID_VALUES = {name: 'p1', source: SOURCE, target: TARGET, roleArn: ROLE}

function notFound(message: string) {
    return new NotFoundException({message, $metadata: {httpStatusCode: 404}})
}

describe('AwsPipesAdapter list', () => {
    test('is empty when there are no pipes', async () => {
        expect(await createAdapter(async () => ({})).list()).toEqual([])
    })

    test('lists pipes with their state, source and target', async () => {
        const adapter = createAdapter(async (command) => (command instanceof ListPipesCommand ? {Pipes: [SUMMARY]} : {}))

        const [pipe] = await adapter.list()

        expect(pipe).toMatchObject({id: 'p1', name: 'p1', type: 'pipe', service: 'pipes', status: 'RUNNING', region: 'us-east-1'})
        expect(pipe.createdAt).toBe('2026-12-30T16:41:05.000Z')
        expect(pipe.metadata).toMatchObject({arn: PIPE_ARN, desiredState: 'RUNNING', source: SOURCE, target: TARGET, enrichment: null})
    })

    test('reads fields the runtime leaves out as unknown rather than inventing them', async () => {
        const adapter = createAdapter(async (command) => (command instanceof ListPipesCommand ? {Pipes: [{Name: 'p1'}]} : {}))

        const [pipe] = await adapter.list()

        expect(pipe.status).toBeNull()
        expect(pipe.createdAt).toBeNull()
        expect(pipe.region).toBeNull()
        expect(pipe.metadata).toMatchObject({source: null, target: null, desiredState: null})
    })

    test('filters by search over name, state, source and target', async () => {
        const adapter = createAdapter(async (command) => (command instanceof ListPipesCommand
            ? {Pipes: [SUMMARY, {...SUMMARY, Name: 'other', CurrentState: 'STOPPED', Source: 'arn:aws:kinesis:us-east-1:000000000000:stream/events'}]}
            : {}))

        expect((await adapter.list({search: 'STOPPED'})).map((pipe) => pipe.name)).toEqual(['other'])
        expect((await adapter.list({search: 'kinesis'})).map((pipe) => pipe.name)).toEqual(['other'])
        expect((await adapter.list({search: 'dst-q'})).map((pipe) => pipe.name)).toEqual(['p1', 'other'])
        expect(await adapter.list({search: 'nothing'})).toEqual([])
    })

    test('follows page tokens with the maximum page size', async () => {
        const inputs: unknown[] = []
        const adapter = createAdapter(async (command) => {
            if (!(command instanceof ListPipesCommand)) return {}
            inputs.push(command.input)
            return command.input.NextToken === undefined
                ? {Pipes: [SUMMARY], NextToken: 'next'}
                : {Pipes: [{...SUMMARY, Name: 'p2'}]}
        })

        expect((await adapter.list()).map((pipe) => pipe.name)).toEqual(['p1', 'p2'])
        expect(inputs).toEqual([{Limit: 100, NextToken: undefined}, {Limit: 100, NextToken: 'next'}])
    })

    test('refuses a partial list when a runtime never stops paging', async () => {
        const adapter = createAdapter(async () => ({Pipes: [], NextToken: 'same'}))

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsPipesAdapter get', () => {
    test('inspects a pipe with source, enrichment, target, role and tags', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return DESCRIBED
        })

        const pipe = await adapter.get('p1')

        expect(pipe).toMatchObject({id: 'p1', status: 'RUNNING'})
        expect(pipe?.metadata).toMatchObject({
            description: 'orders',
            source: SOURCE,
            enrichment: 'arn:aws:lambda:us-east-1:000000000000:function:enrich',
            target: TARGET,
            roleArn: ROLE,
            sourceParameters: {SqsQueueParameters: {BatchSize: 5}},
            enrichmentParameters: null,
            tags: {team: 'a'},
        })
        expect((sent[0] as DescribePipeCommand).input).toEqual({Name: 'p1'})
    })

    test('a missing pipe is null, not an error', async () => {
        const adapter = createAdapter(async () => {
            throw notFound('Pipe nope does not exist.')
        })

        expect(await adapter.get('nope')).toBeNull()
    })

    test('any other failure surfaces', async () => {
        const adapter = createAdapter(async () => {
            throw new Error('connection reset')
        })

        await expect(adapter.get('p1')).rejects.toThrow('connection reset')
    })
})

describe('AwsPipesAdapter create', () => {
    test('creates a running pipe and returns it described', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            if (command instanceof CreatePipeCommand) return {Name: 'p1', Arn: PIPE_ARN, CurrentState: 'RUNNING'}
            return DESCRIBED
        })

        const pipe = await adapter.create({values: VALID_VALUES})

        expect((sent[0] as CreatePipeCommand).input).toEqual({
            Name: 'p1',
            Source: SOURCE,
            Target: TARGET,
            RoleArn: ROLE,
            DesiredState: 'RUNNING',
        })
        expect(pipe).toMatchObject({id: 'p1', type: 'pipe'})
    })

    test('sends the enrichment and a stopped desired state when given', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return command instanceof CreatePipeCommand ? {Name: 'p1', Arn: PIPE_ARN} : DESCRIBED
        })

        await adapter.create({values: {...VALID_VALUES, enrichment: ' arn:aws:lambda:us-east-1:000000000000:function:enrich ', desiredState: 'STOPPED'}})

        expect((sent[0] as CreatePipeCommand).input).toMatchObject({
            Enrichment: 'arn:aws:lambda:us-east-1:000000000000:function:enrich',
            DesiredState: 'STOPPED',
        })
    })

    test('falls back to the create answer when the pipe cannot be described yet', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof CreatePipeCommand) return {Name: 'p1', Arn: PIPE_ARN, CurrentState: 'CREATING'}
            throw notFound('Pipe p1 does not exist.')
        })

        expect(await adapter.create({values: VALID_VALUES})).toMatchObject({id: 'p1', status: 'CREATING'})
    })

    test('refuses a result with no pipe', async () => {
        const adapter = createAdapter(async () => ({}))

        await expect(adapter.create({values: VALID_VALUES})).rejects.toBeInstanceOf(RuntimeError)
    })

    test('validates the input before calling the runtime, since Floci accepts any name', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        for (const values of [
            {...VALID_VALUES, name: ''},
            {...VALID_VALUES, name: 'bad name'},
            {...VALID_VALUES, name: '.'},
            {...VALID_VALUES, name: '..'},
            {...VALID_VALUES, name: 'x'.repeat(65)},
            {...VALID_VALUES, source: ' '},
            {...VALID_VALUES, target: undefined},
            {...VALID_VALUES, roleArn: ''},
            {...VALID_VALUES, desiredState: 'DELETED'},
        ]) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(sent).toEqual([])
    })

    test('a duplicate name is a conflict', async () => {
        const failure = new ConflictException({message: 'Pipe p1 already exists.', resourceId: 'p1', resourceType: 'pipe', $metadata: {httpStatusCode: 409}})
        const adapter = createAdapter(async () => {
            throw failure
        })

        const caught = await adapter.create({values: VALID_VALUES}).catch((error: unknown) => error)

        expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 409, body: {code: 'resource_conflict', detail: failure.message}})
    })
})

describe('AwsPipesAdapter delete, start and stop', () => {
    test('deletes, starts and stops by pipe name', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.delete('p1')
        await adapter.start('p1')
        await adapter.stop('p1')

        expect(sent[0]).toBeInstanceOf(DeletePipeCommand)
        expect(sent[1]).toBeInstanceOf(StartPipeCommand)
        expect(sent[2]).toBeInstanceOf(StopPipeCommand)
        expect(sent.map((command) => (command as {input: unknown}).input)).toEqual([{Name: 'p1'}, {Name: 'p1'}, {Name: 'p1'}])
    })

    test('a missing pipe is a not found on delete and on start', async () => {
        const adapter = createAdapter(async () => {
            throw notFound('Pipe nope does not exist.')
        })

        for (const run of [adapter.delete('nope'), adapter.start('nope'), adapter.stop('nope')]) {
            const caught = await run.catch((error: unknown) => error)
            expect(toHttpError(caught, mapAwsSdkError)).toMatchObject({status: 404})
        }
    })
})

describe('AwsPipesAdapter health', () => {
    test('lists one pipe', async () => {
        const sent: unknown[] = []
        const adapter = createAdapter(async (command) => {
            sent.push(command)
            return {}
        })

        await adapter.health()

        expect((sent[0] as ListPipesCommand).input).toEqual({Limit: 1})
    })
})
