import {describe, expect, test} from 'bun:test'
import {
    CreateHttpNamespaceCommand,
    CreatePrivateDnsNamespaceCommand,
    CreatePublicDnsNamespaceCommand,
    CreateServiceCommand,
    DeleteNamespaceCommand,
    DeleteServiceCommand,
    DiscoverInstancesCommand,
    GetNamespaceCommand,
    GetOperationCommand,
    GetServiceCommand,
    ListInstancesCommand,
    ListNamespacesCommand,
    ListServicesCommand,
    type ServiceDiscoveryClient,
} from '@aws-sdk/client-servicediscovery'
import {AwsCloudMapAdapter} from './AwsCloudMapAdapter'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'

type SendHandler = (command: unknown) => Promise<unknown>

function createAdapter(send: SendHandler = async () => ({})) {
    return new AwsCloudMapAdapter({send} as unknown as ServiceDiscoveryClient)
}

/** Records every command sent, so a test can say which calls were made and which were not. */
function recordingAdapter(handler: SendHandler) {
    const sent: unknown[] = []
    const adapter = createAdapter(async (command) => {
        sent.push(command)
        return handler(command)
    })
    return {adapter, sent, count: (type: new (...args: never[]) => unknown) => sent.filter((command) => command instanceof type).length}
}

/** AWS answers a missing namespace or service with 400; Floci with 404. Both send the name. */
function sdkError(name: string, status = 400, message = name): Error {
    return Object.assign(new Error(message), {name, $metadata: {httpStatusCode: status}})
}

const HTTP_NAMESPACE = {
    Id: 'ns-http0000000000001',
    Arn: 'arn:aws:servicediscovery:us-east-1:000000000000:namespace/ns-http0000000000001',
    Name: 'orders',
    Type: 'HTTP',
    Description: 'order services',
    ServiceCount: 1,
    CreateDate: new Date('2026-12-01T00:00:00Z'),
    Properties: {HttpProperties: {HttpName: 'orders'}},
}

const DNS_NAMESPACE = {
    Id: 'ns-dns00000000000002',
    Arn: 'arn:aws:servicediscovery:us-east-1:000000000000:namespace/ns-dns00000000000002',
    Name: 'example.com',
    Type: 'DNS_PUBLIC',
    ServiceCount: 0,
    CreateDate: new Date('2026-12-02T00:00:00Z'),
    Properties: {DnsProperties: {HostedZoneId: 'Z0123456789ABC', SOA: {TTL: 15}}, HttpProperties: {HttpName: 'example.com'}},
}

const SERVICE = {
    Id: 'srv-backend000000001',
    Arn: 'arn:aws:servicediscovery:us-east-1:000000000000:service/srv-backend000000001',
    Name: 'backend',
    Type: 'HTTP',
    Description: 'the API',
    InstanceCount: 2,
    CreateDate: new Date('2026-12-03T00:00:00Z'),
}

function namespaceFilter(command: unknown): string | undefined {
    return (command as ListServicesCommand).input.Filters?.find((filter) => filter.Name === 'NAMESPACE_ID')?.Values?.[0]
}

describe('AwsCloudMapAdapter list', () => {
    test('is empty when there are no namespaces', async () => {
        const {adapter, count} = recordingAdapter(async () => ({}))

        expect(await adapter.list()).toEqual([])
        expect(count(ListServicesCommand)).toBe(0)
    })

    test('lists namespaces and their services in one table, told apart by type', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [HTTP_NAMESPACE, DNS_NAMESPACE]}
            if (command instanceof ListServicesCommand) {
                return namespaceFilter(command) === HTTP_NAMESPACE.Id ? {Services: [SERVICE]} : {Services: []}
            }
            return {}
        })

        const rows = await adapter.list()

        expect(rows.map((row) => [row.type, row.id, row.name])).toEqual([
            ['namespace', HTTP_NAMESPACE.Id, 'orders'],
            ['namespace', DNS_NAMESPACE.Id, 'example.com'],
            ['service', SERVICE.Id, 'backend'],
        ])
        const [http, dns, service] = rows
        expect(http.region).toBe('us-east-1')
        expect(http.createdAt).toBe('2026-12-01T00:00:00.000Z')
        expect(http.metadata).toMatchObject({namespaceType: 'HTTP', serviceCount: 1, hostedZoneId: null, description: 'order services'})
        expect(dns.metadata).toMatchObject({namespaceType: 'DNS_PUBLIC', serviceCount: 0, hostedZoneId: 'Z0123456789ABC'})
        expect(service.metadata).toMatchObject({
            namespaceId: HTTP_NAMESPACE.Id,
            parentId: HTTP_NAMESPACE.Id,
            namespaceName: 'orders',
            namespaceType: 'HTTP',
            serviceType: 'HTTP',
            instanceCount: 2,
        })
    })

    test('the kind filter lists namespaces only, without reading services, or services only', async () => {
        const handler: SendHandler = async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [HTTP_NAMESPACE]}
            if (command instanceof ListServicesCommand) return {Services: [SERVICE]}
            return {}
        }
        const namespaces = recordingAdapter(handler)
        expect((await namespaces.adapter.list({filters: {kind: 'namespace'}})).map((row) => row.type)).toEqual(['namespace'])
        expect(namespaces.count(ListServicesCommand)).toBe(0)

        const services = recordingAdapter(handler)
        expect((await services.adapter.list({filters: {kind: 'service'}})).map((row) => row.type)).toEqual(['service'])
    })

    test('refuses an unknown kind', async () => {
        await expect(createAdapter().list({filters: {kind: 'instance'}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('follows the token across namespace pages', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) {
                return (command as ListNamespacesCommand).input.NextToken
                    ? {Namespaces: [DNS_NAMESPACE]}
                    : {Namespaces: [HTTP_NAMESPACE], NextToken: 'more'}
            }
            return {}
        })

        expect((await adapter.list()).map((row) => row.name)).toEqual(['orders', 'example.com'])
    })

    test('follows the token past an empty filtered service page', async () => {
        const {adapter, sent} = recordingAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [HTTP_NAMESPACE]}
            if (command instanceof ListServicesCommand) {
                // The filter applies after the page is picked, so the first page can be empty.
                return (command as ListServicesCommand).input.NextToken ? {Services: [SERVICE]} : {Services: [], NextToken: 'page-2'}
            }
            return {}
        })

        expect((await adapter.list({filters: {kind: 'service'}})).map((row) => row.id)).toEqual([SERVICE.Id])
        const pages = sent.filter((command) => command instanceof ListServicesCommand) as ListServicesCommand[]
        expect(pages.map((page) => [namespaceFilter(page), page.input.NextToken])).toEqual([
            [HTTP_NAMESPACE.Id, undefined],
            [HTTP_NAMESPACE.Id, 'page-2'],
        ])
    })

    test('searches name, id and the namespace a service is in', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [HTTP_NAMESPACE, DNS_NAMESPACE]}
            if (command instanceof ListServicesCommand) {
                return namespaceFilter(command) === HTTP_NAMESPACE.Id ? {Services: [SERVICE]} : {}
            }
            return {}
        })

        expect((await adapter.list({search: 'BACKEND'})).map((row) => row.name)).toEqual(['backend'])
        expect((await adapter.list({search: 'orders'})).map((row) => row.name)).toEqual(['orders', 'backend'])
        expect((await adapter.list({search: DNS_NAMESPACE.Id})).map((row) => row.name)).toEqual(['example.com'])
    })

    test('refuses a runtime that never stops paging', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [], NextToken: 'again'}
            return {}
        })

        await expect(adapter.list()).rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsCloudMapAdapter get', () => {
    test('a namespace carries its services, read past an empty page, and its hosted zone id', async () => {
        const {adapter, sent} = recordingAdapter(async (command) => {
            if (command instanceof GetNamespaceCommand) return {Namespace: DNS_NAMESPACE}
            if (command instanceof ListServicesCommand) {
                return (command as ListServicesCommand).input.NextToken ? {Services: [SERVICE]} : {Services: [], NextToken: 't'}
            }
            return {}
        })

        const namespace = await adapter.get(DNS_NAMESPACE.Id)

        expect((sent[0] as GetNamespaceCommand).input).toEqual({Id: DNS_NAMESPACE.Id})
        expect(namespace?.type).toBe('namespace')
        expect(namespace?.metadata.hostedZoneId).toBe('Z0123456789ABC')
        expect(namespace?.metadata.services).toEqual([
            {id: SERVICE.Id, name: 'backend', serviceType: 'HTTP', instanceCount: 2, description: 'the API', createdAt: '2026-12-03T00:00:00.000Z'},
        ])
        expect(sent.filter((command) => command instanceof ListServicesCommand).map(namespaceFilter)).toEqual([DNS_NAMESPACE.Id, DNS_NAMESPACE.Id])
    })

    test('an HTTP namespace has no hosted zone id', async () => {
        const adapter = createAdapter(async (command) => (command instanceof GetNamespaceCommand ? {Namespace: HTTP_NAMESPACE} : {}))

        const namespace = await adapter.get(HTTP_NAMESPACE.Id)

        expect(namespace?.metadata).toMatchObject({hostedZoneId: null, services: []})
    })

    test('a missing namespace is null, as AWS answers it with 400 and Floci with 404', async () => {
        for (const status of [400, 404]) {
            const adapter = createAdapter(async () => {
                throw sdkError('NamespaceNotFound', status)
            })
            expect(await adapter.get('ns-missing')).toBeNull()
        }
    })

    test('a service carries its instances and the name of its namespace, read with ListInstances', async () => {
        const {adapter, count} = recordingAdapter(async (command) => {
            if (command instanceof GetServiceCommand) return {Service: {...SERVICE, NamespaceId: HTTP_NAMESPACE.Id}}
            if (command instanceof GetNamespaceCommand) return {Namespace: HTTP_NAMESPACE}
            if (command instanceof ListInstancesCommand) {
                return (command as ListInstancesCommand).input.NextToken
                    ? {Instances: [{Id: 'i-2', Attributes: {AWS_INSTANCE_IPV4: '10.0.0.2'}}]}
                    : {Instances: [{Id: 'i-1', Attributes: {AWS_INSTANCE_IPV4: '10.0.0.1'}}], NextToken: 'next'}
            }
            return {}
        })

        const service = await adapter.get(SERVICE.Id)

        expect(service?.type).toBe('service')
        expect(service?.metadata).toMatchObject({namespaceId: HTTP_NAMESPACE.Id, parentId: HTTP_NAMESPACE.Id, namespaceName: 'orders', namespaceType: 'HTTP'})
        expect(service?.metadata.instances).toEqual([
            {id: 'i-1', attributes: {AWS_INSTANCE_IPV4: '10.0.0.1'}},
            {id: 'i-2', attributes: {AWS_INSTANCE_IPV4: '10.0.0.2'}},
        ])
        expect(count(DiscoverInstancesCommand)).toBe(0)
    })

    test('a service whose namespace is gone still inspects, naming the namespace by id', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof GetServiceCommand) return {Service: {...SERVICE, NamespaceId: 'ns-gone'}}
            if (command instanceof GetNamespaceCommand) throw sdkError('NamespaceNotFound')
            return {}
        })

        expect((await adapter.get(SERVICE.Id))?.metadata).toMatchObject({namespaceId: 'ns-gone', namespaceName: null, instances: []})
    })

    test('a missing service is null', async () => {
        const adapter = createAdapter(async () => {
            throw sdkError('ServiceNotFound')
        })

        expect(await adapter.get('srv-missing')).toBeNull()
    })

    test('another failure propagates', async () => {
        const adapter = createAdapter(async () => {
            throw sdkError('InternalFailure', 500)
        })

        await expect(adapter.get(HTTP_NAMESPACE.Id)).rejects.toThrow('InternalFailure')
    })
})

/** A runtime whose namespace create returns operation `op-1` in the status given. */
function namespaceCreate(operation: Record<string, unknown>, namespace: Record<string, unknown> = HTTP_NAMESPACE) {
    return recordingAdapter(async (command) => {
        if (
            command instanceof CreateHttpNamespaceCommand
            || command instanceof CreatePublicDnsNamespaceCommand
            || command instanceof CreatePrivateDnsNamespaceCommand
        ) return {OperationId: 'op-1'}
        if (command instanceof GetOperationCommand) return {Operation: {Id: 'op-1', Type: 'CREATE_NAMESPACE', ...operation}}
        if (command instanceof GetNamespaceCommand) return {Namespace: namespace}
        return {}
    })
}

describe('AwsCloudMapAdapter create namespace', () => {
    test('SUCCESS reads the operation once, then the namespace it names', async () => {
        const {adapter, sent, count} = namespaceCreate({Status: 'SUCCESS', Targets: {NAMESPACE: HTTP_NAMESPACE.Id}})

        const created = await adapter.create({values: {resourceType: 'httpNamespace', namespaceName: ' orders ', description: 'order services'}})

        expect((sent[0] as CreateHttpNamespaceCommand).input).toEqual({Name: 'orders', Description: 'order services'})
        expect((sent[1] as GetOperationCommand).input).toEqual({OperationId: 'op-1'})
        expect((sent[2] as GetNamespaceCommand).input).toEqual({Id: HTTP_NAMESPACE.Id})
        expect(count(GetOperationCommand)).toBe(1)
        expect(created).toMatchObject({id: HTTP_NAMESPACE.Id, name: 'orders', type: 'namespace', status: null})
    })

    test('a public DNS namespace is created without a VPC and shows its hosted zone id', async () => {
        const {adapter, sent} = namespaceCreate({Status: 'SUCCESS', Targets: {NAMESPACE: DNS_NAMESPACE.Id}}, DNS_NAMESPACE)

        const created = await adapter.create({values: {resourceType: 'publicDnsNamespace', namespaceName: 'example.com', vpc: 'vpc-ignored'}})

        expect((sent[0] as CreatePublicDnsNamespaceCommand).input).toEqual({Name: 'example.com', Description: undefined})
        expect(created.metadata).toMatchObject({namespaceType: 'DNS_PUBLIC', hostedZoneId: 'Z0123456789ABC'})
    })

    test('a private DNS namespace sends its VPC, and is refused without one before any call', async () => {
        const {adapter, sent} = namespaceCreate({Status: 'SUCCESS', Targets: {NAMESPACE: DNS_NAMESPACE.Id}}, {...DNS_NAMESPACE, Type: 'DNS_PRIVATE'})

        await adapter.create({values: {resourceType: 'privateDnsNamespace', namespaceName: 'internal.local', vpc: 'vpc-0abc'}})
        expect((sent[0] as CreatePrivateDnsNamespaceCommand).input).toEqual({Name: 'internal.local', Vpc: 'vpc-0abc', Description: undefined})

        const refused = namespaceCreate({Status: 'SUCCESS'})
        await expect(refused.adapter.create({values: {resourceType: 'privateDnsNamespace', namespaceName: 'internal.local', vpc: ' '}}))
            .rejects.toBeInstanceOf(ValidationError)
        expect(refused.sent).toEqual([])
    })

    test('PENDING returns a row built from the request and the operation target, without reading the namespace', async () => {
        const {adapter, count} = namespaceCreate({Status: 'PENDING', Targets: {NAMESPACE: 'ns-pending0000000001'}})

        const created = await adapter.create({values: {resourceType: 'privateDnsNamespace', namespaceName: 'internal.local', vpc: 'vpc-0abc', description: 'soon'}})

        expect(created).toMatchObject({id: 'ns-pending0000000001', name: 'internal.local', type: 'namespace', status: 'PENDING', createdAt: null})
        expect(created.metadata).toMatchObject({namespaceType: 'DNS_PRIVATE', vpc: 'vpc-0abc', description: 'soon', operationId: 'op-1', hostedZoneId: null})
        expect(count(GetOperationCommand)).toBe(1)
        expect(count(GetNamespaceCommand)).toBe(0)
    })

    test('SUBMITTED with no target yet is known by its operation id', async () => {
        const {adapter, count} = namespaceCreate({Status: 'SUBMITTED'})

        const created = await adapter.create({values: {resourceType: 'httpNamespace', namespaceName: 'orders'}})

        expect(created).toMatchObject({id: 'op-1', name: 'orders', status: 'SUBMITTED'})
        expect(count(GetNamespaceCommand)).toBe(0)
    })

    test('FAIL raises the operation error and reads no namespace', async () => {
        const {adapter, count} = namespaceCreate({
            Status: 'FAIL',
            ErrorCode: 'CANNOT_CREATE_HOSTED_ZONE',
            ErrorMessage: 'The hosted zone could not be created',
            Targets: {NAMESPACE: DNS_NAMESPACE.Id},
        })

        const attempt = adapter.create({values: {resourceType: 'publicDnsNamespace', namespaceName: 'example.com'}})

        await expect(attempt).rejects.toBeInstanceOf(RuntimeError)
        await expect(attempt).rejects.toThrow('Cloud Map could not create namespace example.com: The hosted zone could not be created (CANNOT_CREATE_HOSTED_ZONE)')
        expect(count(GetNamespaceCommand)).toBe(0)
    })

    test('SUCCESS without a target, or no operation id at all, is a runtime error', async () => {
        await expect(namespaceCreate({Status: 'SUCCESS'}).adapter.create({values: {resourceType: 'httpNamespace', namespaceName: 'orders'}}))
            .rejects.toBeInstanceOf(RuntimeError)

        const noOperation = recordingAdapter(async () => ({}))
        await expect(noOperation.adapter.create({values: {resourceType: 'httpNamespace', namespaceName: 'orders'}}))
            .rejects.toBeInstanceOf(RuntimeError)
        expect(noOperation.count(GetOperationCommand)).toBe(0)
    })

    test('checks the name rule of the namespace type before any call', async () => {
        const refusals = [
            {resourceType: 'httpNamespace', namespaceName: 'has space'},
            {resourceType: 'httpNamespace', namespaceName: 'arn:aws:thing'},
            {resourceType: 'httpNamespace', namespaceName: ''},
            {resourceType: 'publicDnsNamespace', namespaceName: 'local'},
            {resourceType: 'publicDnsNamespace', namespaceName: 'under_score.com'},
            {resourceType: 'privateDnsNamespace', namespaceName: 'x'.repeat(254), vpc: 'vpc-1'},
            {resourceType: 'httpNamespace', namespaceName: 'orders', description: 'd'.repeat(1025)},
            {resourceType: 'cluster', namespaceName: 'orders'},
        ]
        for (const values of refusals) {
            const {adapter, sent} = namespaceCreate({Status: 'SUCCESS'})
            await expect(adapter.create({values}), JSON.stringify(values)).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toEqual([])
        }

        const accepted = namespaceCreate({Status: 'PENDING'})
        await accepted.adapter.create({values: {resourceType: 'privateDnsNamespace', namespaceName: 'Internal_Zone.local', vpc: 'vpc-1'}})
        expect(accepted.count(CreatePrivateDnsNamespaceCommand)).toBe(1)
    })
})

/**
 * A runtime that is still creating a namespace: the create answers op-1 in the
 * status given, GetNamespace answers NamespaceNotFound as AWS does until the
 * create completes, and a namespace delete answers op-del, still pending.
 */
function pendingRuntime(operation: Record<string, unknown>) {
    return recordingAdapter(async (command) => {
        if (command instanceof CreateHttpNamespaceCommand) return {OperationId: 'op-1'}
        if (command instanceof DeleteNamespaceCommand) return {OperationId: 'op-del'}
        if (command instanceof GetOperationCommand) {
            return (command as GetOperationCommand).input.OperationId === 'op-del'
                ? {Operation: {Id: 'op-del', Type: 'DELETE_NAMESPACE', Status: 'PENDING'}}
                : {Operation: {Id: 'op-1', Type: 'CREATE_NAMESPACE', ...operation}}
        }
        if (command instanceof GetNamespaceCommand) throw sdkError('NamespaceNotFound')
        return {}
    })
}

/** The ids sent to GetNamespace and DeleteNamespace, in order. */
function namespaceIdsSent(sent: unknown[]): string[][] {
    return sent.flatMap((command) => {
        if (command instanceof GetNamespaceCommand) return [['GetNamespace', command.input.Id ?? '']]
        if (command instanceof DeleteNamespaceCommand) return [['DeleteNamespace', command.input.Id ?? '']]
        return []
    })
}

describe('AwsCloudMapAdapter pending namespace rows', () => {
    test('a PENDING create that names its namespace offers no delete, and inspect and delete send the namespace id', async () => {
        const {adapter, sent} = pendingRuntime({Status: 'PENDING', Targets: {NAMESPACE: 'ns-pending0000000001'}})

        const row = await adapter.create({values: {resourceType: 'httpNamespace', namespaceName: 'orders'}})

        expect(row).toMatchObject({id: 'ns-pending0000000001', status: 'PENDING', unavailableActions: {delete: 'Cloud Map is still creating this namespace.'}})
        sent.length = 0
        expect(await adapter.get(row.id)).toBeNull()
        await adapter.delete(row.id)
        expect(namespaceIdsSent(sent)).toEqual([
            ['GetNamespace', 'ns-pending0000000001'],
            ['DeleteNamespace', 'ns-pending0000000001'],
        ])
    })

    test('a SUBMITTED create that names no namespace yet offers no delete, and its operation id reaches neither GetNamespace nor DeleteNamespace', async () => {
        const {adapter, sent} = pendingRuntime({Status: 'SUBMITTED'})

        const row = await adapter.create({values: {resourceType: 'httpNamespace', namespaceName: 'orders'}})

        expect(row).toMatchObject({id: 'op-1', status: 'SUBMITTED', unavailableActions: {delete: 'Cloud Map is still creating this namespace.'}})
        sent.length = 0
        expect(await adapter.get(row.id)).toBeNull()
        await expect(adapter.delete(row.id)).rejects.toBeInstanceOf(NotFoundError)
        expect(sent).toEqual([])
    })

    test('a namespace ARN is still read and deleted as a namespace', async () => {
        const {adapter, sent} = pendingRuntime({Status: 'SUCCESS'})

        expect(await adapter.get(HTTP_NAMESPACE.Arn)).toBeNull()
        await adapter.delete(HTTP_NAMESPACE.Arn)

        expect(namespaceIdsSent(sent)).toEqual([['GetNamespace', HTTP_NAMESPACE.Arn], ['DeleteNamespace', HTTP_NAMESPACE.Arn]])
    })
})

describe('AwsCloudMapAdapter create service', () => {
    test('creates a service in the namespace picked', async () => {
        const {adapter, sent} = recordingAdapter(async (command) => {
            if (command instanceof CreateServiceCommand) return {Service: {...SERVICE, InstanceCount: 0, NamespaceId: HTTP_NAMESPACE.Id}}
            return {}
        })

        const created = await adapter.create({values: {resourceType: 'service', serviceName: 'backend', namespaceId: HTTP_NAMESPACE.Id, description: 'the API', namespaceName: 'ignored'}})

        expect(sent).toHaveLength(1)
        expect((sent[0] as CreateServiceCommand).input).toEqual({Name: 'backend', NamespaceId: HTTP_NAMESPACE.Id, Description: 'the API'})
        expect(created).toMatchObject({id: SERVICE.Id, name: 'backend', type: 'service'})
        expect(created.metadata).toMatchObject({namespaceId: HTTP_NAMESPACE.Id, parentId: HTTP_NAMESPACE.Id, instanceCount: 0})
    })

    test('refuses a bad name or a missing namespace before any call', async () => {
        for (const values of [
            {resourceType: 'service', serviceName: '-backend', namespaceId: HTTP_NAMESPACE.Id},
            {resourceType: 'service', serviceName: 'back end', namespaceId: HTTP_NAMESPACE.Id},
            {resourceType: 'service', serviceName: 'a'.repeat(128), namespaceId: HTTP_NAMESPACE.Id},
            {resourceType: 'service', serviceName: 'backend', namespaceId: ''},
        ]) {
            const {adapter, sent} = recordingAdapter(async () => ({}))
            await expect(adapter.create({values}), JSON.stringify(values)).rejects.toBeInstanceOf(ValidationError)
            expect(sent).toEqual([])
        }
    })

    test('a created service without an id is a runtime error', async () => {
        const adapter = createAdapter(async () => ({Service: {Name: 'backend'}}))

        await expect(adapter.create({values: {resourceType: 'service', serviceName: 'backend', namespaceId: HTTP_NAMESPACE.Id}}))
            .rejects.toBeInstanceOf(RuntimeError)
    })
})

describe('AwsCloudMapAdapter delete', () => {
    test('a service is deleted by id', async () => {
        const {adapter, sent} = recordingAdapter(async () => ({}))

        await adapter.delete(SERVICE.Id)

        expect(sent).toHaveLength(1)
        expect((sent[0] as DeleteServiceCommand).input).toEqual({Id: SERVICE.Id})
    })

    test('a service with instances offers no delete, as this console cannot deregister them', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof ListNamespacesCommand) return {Namespaces: [HTTP_NAMESPACE]}
            if (command instanceof ListServicesCommand) {
                return {Services: [SERVICE, {...SERVICE, Id: 'srv-idle000000000001', Name: 'idle', InstanceCount: 0}]}
            }
            return {}
        })

        const [namespace, withInstances, idle] = await adapter.list()

        expect(withInstances.unavailableActions).toEqual({delete: 'Deregister its instances first: this console does not deregister instances.'})
        expect(idle.unavailableActions).toBeUndefined()
        // A namespace keeps its delete, so a bulk delete of it with its services still removes the services first.
        expect(namespace.unavailableActions).toBeUndefined()
    })

    test('a namespace delete reads its operation once, and resolves while it is pending', async () => {
        for (const status of ['SUCCESS', 'PENDING', 'SUBMITTED']) {
            const {adapter, sent, count} = recordingAdapter(async (command) => {
                if (command instanceof DeleteNamespaceCommand) return {OperationId: 'op-del'}
                if (command instanceof GetOperationCommand) return {Operation: {Id: 'op-del', Type: 'DELETE_NAMESPACE', Status: status}}
                return {}
            })

            await adapter.delete(HTTP_NAMESPACE.Id)

            expect((sent[0] as DeleteNamespaceCommand).input).toEqual({Id: HTTP_NAMESPACE.Id})
            expect((sent[1] as GetOperationCommand).input).toEqual({OperationId: 'op-del'})
            expect(count(GetOperationCommand)).toBe(1)
        }
    })

    test('a failed namespace delete raises the operation error', async () => {
        const adapter = createAdapter(async (command) => {
            if (command instanceof DeleteNamespaceCommand) return {OperationId: 'op-del'}
            if (command instanceof GetOperationCommand) {
                return {Operation: {Id: 'op-del', Status: 'FAIL', ErrorMessage: 'The hosted zone holds records', ErrorCode: 'INVALID_CHANGE_BATCH'}}
            }
            return {}
        })

        await expect(adapter.delete(HTTP_NAMESPACE.Id))
            .rejects.toThrow(`Cloud Map could not delete namespace ${HTTP_NAMESPACE.Id}: The hosted zone holds records (INVALID_CHANGE_BATCH)`)
    })

    test('a namespace that still has services is refused by the runtime', async () => {
        const adapter = createAdapter(async () => {
            throw sdkError('ResourceInUse', 400, 'The namespace contains existing services and cannot be deleted.')
        })

        await expect(adapter.delete(HTTP_NAMESPACE.Id)).rejects.toThrow('The namespace contains existing services')
    })
})
