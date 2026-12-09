import {
    CreateRestApiCommand,
    DeleteRestApiCommand,
    GetRestApiCommand,
    GetRestApisCommand,
    type APIGatewayClient,
    type RestApi,
} from '@aws-sdk/client-api-gateway'
import {
    DeleteApiCommand,
    GetApiCommand,
    GetApisCommand,
    type Api,
    type ApiGatewayV2Client,
    type GetApiResponse,
} from '@aws-sdk/client-apigatewayv2'
import {apiGateway as defaultApiGateway, apiGatewayV2 as defaultApiGatewayV2} from '../aws'
import {awsApiGatewaySchema} from '../cloud-spi/apigatewaySchema'
import {ValidationError} from '../cloud-spi/errors'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

export class AwsApiGatewayAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'apigateway' as const

    constructor(
        private readonly apiGateway: APIGatewayClient = defaultApiGateway,
        private readonly apiGatewayV2: ApiGatewayV2Client = defaultApiGatewayV2,
    ) {}

    schema(): ServiceSchema {
        return awsApiGatewaySchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const apis: RestApi[] = []
        let position: string | undefined

        do {
            const res = await this.apiGateway.send(new GetRestApisCommand({position}))
            apis.push(...(res.items ?? []))
            position = res.position
        } while (position)

        const v2Apis: Api[] = []
        let nextToken: string | undefined

        do {
            const res = await this.apiGatewayV2.send(new GetApisCommand({NextToken: nextToken}))
            v2Apis.push(...(res.Items ?? []))
            nextToken = res.NextToken
        } while (nextToken)

        return filterBySearch([...apis.map(toResource), ...v2Apis.map(toV2Resource)], query.search)
    }

    async get(id: string): Promise<CloudResource | null> {
        try {
            const res = await this.apiGateway.send(new GetRestApiCommand({restApiId: id}))
            return toResource(res)
        } catch (error) {
            if (!hasHttpStatus(error, 404)) throw error
        }
        try {
            const res = await this.apiGatewayV2.send(new GetApiCommand({ApiId: id}))
            return toV2Resource(res)
        } catch (error) {
            if (hasHttpStatus(error, 404)) return null
            throw error
        }
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const name = stringValue(input.values.name)
        const description = stringValue(input.values.description)
        if (!name) throw new ValidationError('name is required')

        const res = await this.apiGateway.send(new CreateRestApiCommand({
            name,
            description: description || undefined,
        }))
        return toResource(res)
    }

    async delete(id: string): Promise<void> {
        try {
            await this.apiGateway.send(new DeleteRestApiCommand({restApiId: id}))
        } catch (error) {
            if (!hasHttpStatus(error, 404)) throw error
            await this.apiGatewayV2.send(new DeleteApiCommand({ApiId: id}))
        }
    }
}

function toResource(api: RestApi): CloudResource {
    const id = api.id ?? ''
    return {
        id,
        name: api.name ?? '',
        cloud: 'aws',
        service: 'apigateway',
        type: 'rest-api',
        region: null,
        createdAt: api.createdDate?.toISOString() ?? null,
        metadata: {
            provider: 'aws',
            apigatewayService: 'rest',
            protocolType: 'REST',
            description: api.description,
            version: api.version,
            endpointTypes: api.endpointConfiguration?.types,
            rootResourceId: api.rootResourceId,
        },
    }
}

function toV2Resource(api: Api | GetApiResponse): CloudResource {
    const protocolType = api.ProtocolType ?? ''
    return {
        id: api.ApiId ?? '',
        name: api.Name ?? '',
        cloud: 'aws',
        service: 'apigateway',
        type: protocolType === 'WEBSOCKET' ? 'websocket-api' : 'http-api',
        region: null,
        createdAt: api.CreatedDate?.toISOString() ?? null,
        metadata: {
            provider: 'aws',
            apigatewayService: 'v2',
            protocolType,
            description: api.Description,
            version: api.Version,
            apiEndpoint: api.ApiEndpoint,
            routeSelectionExpression: api.RouteSelectionExpression,
            apiKeySelectionExpression: api.ApiKeySelectionExpression,
            disableExecuteApiEndpoint: api.DisableExecuteApiEndpoint,
        },
    }
}

function stringValue(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function filterBySearch(resources: CloudResource[], search?: string): CloudResource[] {
    const normalized = search?.trim().toLowerCase()
    if (!normalized) return resources
    return resources.filter((resource) => resource.name.toLowerCase().includes(normalized))
}

function hasHttpStatus(error: unknown, status: number): boolean {
    if (typeof error !== 'object' || error === null) return false
    const metadata = (error as {$metadata?: {httpStatusCode?: number}}).$metadata
    return metadata?.httpStatusCode === status
}
