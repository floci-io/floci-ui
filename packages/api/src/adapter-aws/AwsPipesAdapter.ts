import {
    CreatePipeCommand,
    DeletePipeCommand,
    DescribePipeCommand,
    ListPipesCommand,
    StartPipeCommand,
    StopPipeCommand,
    type DescribePipeResponse,
    type Pipe,
    type PipesClient,
} from '@aws-sdk/client-pipes'
import {regionFromArn} from './arnRegion'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AWS_PIPE_DESIRED_STATES,
    AWS_PIPE_NAME_MESSAGE,
    AWS_PIPE_NAME_PATTERN,
    awsPipesSchema,
} from '../cloud-spi/pipesSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * EventBridge Pipes through Floci core, which serves the pipes REST-JSON API.
 * Every call here is one the floci/floci Pipes service documents:
 *
 *   ListPipes, DescribePipe, CreatePipe, DeletePipe, StartPipe, StopPipe
 *
 * A pipe is named per Region, and the calls take the name, so the id a resource
 * carries is its name. Inspecting adds the description, the source, enrichment
 * and target parameter blocks, the role and the tags.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
const PAGE_SIZE = 100

export class AwsPipesAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'pipes' as const

    constructor(private readonly pipes: PipesClient) {}

    schema(): ServiceSchema {
        return awsPipesSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const resources = (await this.listPipes()).map(pipeResource)
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => matches(resource, search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        let pipe
        try {
            pipe = await this.pipes.send(new DescribePipeCommand({Name: id}))
        } catch (error) {
            if (isNotFound(error)) return null
            throw error
        }
        return describedResource(pipe, id)
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = pipeName(input.values.name)
        const desiredState = desiredStateOf(input.values.desiredState)
        const created = await this.pipes.send(new CreatePipeCommand({
            Name: name,
            Source: requiredString(input.values.source, 'source'),
            Target: requiredString(input.values.target, 'target'),
            RoleArn: requiredString(input.values.roleArn, 'roleArn'),
            DesiredState: desiredState,
            ...(optionalString(input.values.enrichment) ? {Enrichment: optionalString(input.values.enrichment)} : {}),
        }))
        if (!created.Name && !created.Arn) throw new RuntimeError('EventBridge Pipes did not return the created pipe')
        return (await this.get(created.Name ?? name)) ?? pipeResource({
            Name: created.Name ?? name,
            Arn: created.Arn,
            DesiredState: created.DesiredState,
            CurrentState: created.CurrentState,
            CreationTime: created.CreationTime,
            LastModifiedTime: created.LastModifiedTime,
        })
    }

    async delete(id: string): Promise<void> {
        await this.pipes.send(new DeletePipeCommand({Name: id}))
    }

    async start(id: string): Promise<void> {
        await this.pipes.send(new StartPipeCommand({Name: id}))
    }

    async stop(id: string): Promise<void> {
        await this.pipes.send(new StopPipeCommand({Name: id}))
    }

    async health(): Promise<void> {
        await this.pipes.send(new ListPipesCommand({Limit: 1}))
    }

    private async listPipes(): Promise<Pipe[]> {
        const pipes: Pipe[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.pipes.send(new ListPipesCommand({Limit: PAGE_SIZE, NextToken: nextToken}))
            pipes.push(...(response.Pipes ?? []))
            nextToken = response.NextToken
            if (!nextToken) return pipes
        }
        throw new RuntimeError(`EventBridge Pipes kept returning pages after ${MAX_PAGES}; refusing a partial list`)
    }
}

function pipeResource(pipe: Pipe): CloudResource {
    const name = pipe.Name ?? ''
    const arn = pipe.Arn ?? ''
    return {
        id: name || arn,
        name: name || arn,
        cloud: 'aws',
        service: 'pipes',
        type: 'pipe',
        region: regionFromArn(arn),
        createdAt: pipe.CreationTime?.toISOString() ?? null,
        status: pipe.CurrentState ?? null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            desiredState: pipe.DesiredState ?? null,
            stateReason: pipe.StateReason ?? null,
            source: pipe.Source ?? null,
            enrichment: pipe.Enrichment ?? null,
            target: pipe.Target ?? null,
            lastModifiedAt: pipe.LastModifiedTime?.toISOString() ?? null,
        },
    }
}

function describedResource(pipe: DescribePipeResponse, requestedName: string): CloudResource {
    const resource = pipeResource({
        Name: pipe.Name ?? requestedName,
        Arn: pipe.Arn,
        DesiredState: pipe.DesiredState === 'DELETED' ? undefined : pipe.DesiredState,
        CurrentState: pipe.CurrentState,
        StateReason: pipe.StateReason,
        CreationTime: pipe.CreationTime,
        LastModifiedTime: pipe.LastModifiedTime,
        Source: pipe.Source,
        Enrichment: pipe.Enrichment,
        Target: pipe.Target,
    })
    return {
        ...resource,
        metadata: {
            ...resource.metadata,
            description: pipe.Description ?? null,
            roleArn: pipe.RoleArn ?? null,
            sourceParameters: pipe.SourceParameters ?? null,
            enrichmentParameters: pipe.EnrichmentParameters ?? null,
            targetParameters: pipe.TargetParameters ?? null,
            tags: pipe.Tags ?? {},
        },
    }
}

function pipeName(value: unknown): string {
    const name = requiredString(value, 'name')
    if (!new RegExp(AWS_PIPE_NAME_PATTERN).test(name)) throw new ValidationError(AWS_PIPE_NAME_MESSAGE)
    return name
}

function desiredStateOf(value: unknown): 'RUNNING' | 'STOPPED' {
    const state = optionalString(value) ?? AWS_PIPE_DESIRED_STATES[0]
    if (state !== 'RUNNING' && state !== 'STOPPED') {
        throw new ValidationError(`desiredState must be one of ${AWS_PIPE_DESIRED_STATES.join(', ')}`)
    }
    return state
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.status, resource.metadata.source, resource.metadata.target]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** EventBridge Pipes answers a missing pipe with NotFoundException. */
function isNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    const value = error as {name?: string; $metadata?: {httpStatusCode?: number}}
    return value.name === 'NotFoundException' || value.$metadata?.httpStatusCode === 404
}
