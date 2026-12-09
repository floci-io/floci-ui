import {describe, expect, test} from 'bun:test'
import {
    CreateRestApiCommand,
    DeleteRestApiCommand,
    GetRestApiCommand,
    GetRestApisCommand,
    type APIGatewayClient,
} from '@aws-sdk/client-api-gateway'
import {
    DeleteApiCommand,
    GetApiCommand,
    GetApisCommand,
    type ApiGatewayV2Client,
} from '@aws-sdk/client-apigatewayv2'
import {AwsApiGatewayAdapter} from './AwsApiGatewayAdapter'

function fakeClient(handler: (command: unknown) => unknown): APIGatewayClient {
    return {
        send: async (command: unknown) => handler(command),
    } as unknown as APIGatewayClient
}

function fakeV2Client(handler: (command: unknown) => unknown = () => ({Items: []})): ApiGatewayV2Client {
    return {
        send: async (command: unknown) => handler(command),
    } as unknown as ApiGatewayV2Client
}

function notFound(): Error {
    return Object.assign(new Error('NotFoundException'), {$metadata: {httpStatusCode: 404}})
}

const chat = {
    ApiId: 'ws1234',
    Name: 'chat-ws',
    ProtocolType: 'WEBSOCKET',
    CreatedDate: new Date('2026-02-03T04:05:06.000Z'),
    ApiEndpoint: 'wss://ws1234.execute-api.us-east-1.amazonaws.com',
    RouteSelectionExpression: '$request.body.action',
}

const web = {
    ApiId: 'http5678',
    Name: 'web-http',
    ProtocolType: 'HTTP',
    CreatedDate: new Date('2026-02-04T04:05:06.000Z'),
    ApiEndpoint: 'https://http5678.execute-api.us-east-1.amazonaws.com',
    RouteSelectionExpression: '${request.method} ${request.path}',
}

const orders = {
    id: 'a1b2c3',
    name: 'orders-api',
    description: 'Orders REST API',
    createdDate: new Date('2026-01-02T03:04:05.000Z'),
    version: '1.0',
    endpointConfiguration: {types: ['REGIONAL']},
    rootResourceId: 'root123',
}

describe('AwsApiGatewayAdapter', () => {
    test('lists every page and maps REST APIs to normalized resources', async () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient((command) => {
            if (!(command instanceof GetRestApisCommand)) throw new Error('Unexpected command')
            if (!command.input.position) return {items: [orders], position: 'next'}
            return {items: [{...orders, id: 'd4e5f6', name: 'accounts-api'}]}
        }), fakeV2Client())

        const result = await adapter.list()

        expect(result).toHaveLength(2)
        expect(result[0]).toMatchObject({
            id: 'a1b2c3',
            name: 'orders-api',
            cloud: 'aws',
            service: 'apigateway',
            type: 'rest-api',
            region: null,
            createdAt: '2026-01-02T03:04:05.000Z',
        })
        expect(result[0].metadata).toMatchObject({
            apigatewayService: 'rest',
            protocolType: 'REST',
            description: 'Orders REST API',
            rootResourceId: 'root123',
        })
    })

    test('filters APIs by search term', async () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient(() => ({
            items: [orders, {...orders, id: 'd4e5f6', name: 'accounts-api'}],
        })), fakeV2Client())

        const result = await adapter.list({search: 'ORDERS'})

        expect(result.map((resource) => resource.name)).toEqual(['orders-api'])
    })

    test('lists WebSocket and HTTP APIs from API Gateway v2 next to the REST APIs', async () => {
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => ({items: [orders]})),
            fakeV2Client((command) => {
                if (!(command instanceof GetApisCommand)) throw new Error('Unexpected command')
                if (!command.input.NextToken) return {Items: [chat], NextToken: 'next'}
                return {Items: [web]}
            }),
        )

        const result = await adapter.list()

        expect(result.map((resource) => [resource.id, resource.type, resource.metadata.protocolType])).toEqual([
            ['a1b2c3', 'rest-api', 'REST'],
            ['ws1234', 'websocket-api', 'WEBSOCKET'],
            ['http5678', 'http-api', 'HTTP'],
        ])
        expect(result[1]).toMatchObject({
            name: 'chat-ws',
            cloud: 'aws',
            service: 'apigateway',
            region: null,
            createdAt: '2026-02-03T04:05:06.000Z',
        })
        expect(result[1].metadata).toMatchObject({
            apigatewayService: 'v2',
            apiEndpoint: 'wss://ws1234.execute-api.us-east-1.amazonaws.com',
            routeSelectionExpression: '$request.body.action',
        })
    })

    test('searches API Gateway v2 APIs by name too', async () => {
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => ({items: [orders]})),
            fakeV2Client(() => ({Items: [chat, web]})),
        )

        const result = await adapter.list({search: 'chat'})

        expect(result.map((resource) => resource.id)).toEqual(['ws1234'])
    })

    test('gets an API Gateway v2 API when no REST API has the id', async () => {
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => {
                throw notFound()
            }),
            fakeV2Client((command) => {
                expect(command).toBeInstanceOf(GetApiCommand)
                expect((command as GetApiCommand).input.ApiId).toBe('ws1234')
                return chat
            }),
        )

        const result = await adapter.get('ws1234')

        expect(result).toMatchObject({id: 'ws1234', type: 'websocket-api'})
    })

    test('returns null when neither API Gateway version knows the id', async () => {
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => {
                throw notFound()
            }),
            fakeV2Client(() => {
                throw notFound()
            }),
        )

        await expect(adapter.get('missing')).resolves.toBeNull()
    })

    test('deletes an API Gateway v2 API when no REST API has the id', async () => {
        const deleted: string[] = []
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => {
                throw notFound()
            }),
            fakeV2Client((command) => {
                expect(command).toBeInstanceOf(DeleteApiCommand)
                deleted.push((command as DeleteApiCommand).input.ApiId ?? '')
                return {}
            }),
        )

        await adapter.delete('ws1234')

        expect(deleted).toEqual(['ws1234'])
    })

    test('does not fall back to API Gateway v2 on a failure other than not found', async () => {
        let v2Called = false
        const adapter = new AwsApiGatewayAdapter(
            fakeClient(() => {
                throw Object.assign(new Error('TooManyRequestsException'), {$metadata: {httpStatusCode: 429}})
            }),
            fakeV2Client(() => {
                v2Called = true
                return {}
            }),
        )

        await expect(adapter.delete('a1b2c3')).rejects.toThrow('TooManyRequestsException')
        await expect(adapter.get('a1b2c3')).rejects.toThrow('TooManyRequestsException')
        expect(v2Called).toBeFalse()
    })

    test('gets and maps one REST API', async () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient((command) => {
            expect(command).toBeInstanceOf(GetRestApiCommand)
            return orders
        }))

        const result = await adapter.get('a1b2c3')

        expect(result?.id).toBe('a1b2c3')
        expect(result?.metadata.rootResourceId).toBe('root123')
    })

    test('creates a REST API with an optional description', async () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient((command) => {
            expect(command).toBeInstanceOf(CreateRestApiCommand)
            expect((command as CreateRestApiCommand).input).toEqual({name: 'orders-api', description: 'Orders REST API'})
            return orders
        }))

        const result = await adapter.create({values: {name: 'orders-api', description: 'Orders REST API'}})

        expect(result.id).toBe('a1b2c3')
    })

    test('rejects a missing name before calling API Gateway', async () => {
        let called = false
        const adapter = new AwsApiGatewayAdapter(fakeClient(() => {
            called = true
            return {}
        }))

        await expect(adapter.create({values: {}})).rejects.toThrow('name is required')
        expect(called).toBeFalse()
    })

    test('deletes the requested REST API', async () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient((command) => {
            expect(command).toBeInstanceOf(DeleteRestApiCommand)
            expect((command as DeleteRestApiCommand).input.restApiId).toBe('a1b2c3')
            return {}
        }))

        await adapter.delete('a1b2c3')
    })

    test('returns the AWS API Gateway schema', () => {
        const adapter = new AwsApiGatewayAdapter(fakeClient(() => ({})))

        expect(adapter.schema()).toMatchObject({
            cloud: 'aws',
            service: 'apigateway',
            displayName: 'AWS API Gateway',
            actions: ['list', 'create', 'delete', 'inspect'],
        })
    })
})
