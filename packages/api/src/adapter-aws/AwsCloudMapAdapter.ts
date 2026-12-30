import {
    CreateHttpNamespaceCommand,
    CreatePrivateDnsNamespaceCommand,
    CreatePublicDnsNamespaceCommand,
    CreateServiceCommand,
    DeleteNamespaceCommand,
    DeleteServiceCommand,
    GetNamespaceCommand,
    GetOperationCommand,
    GetServiceCommand,
    ListInstancesCommand,
    ListNamespacesCommand,
    ListServicesCommand,
    type InstanceSummary,
    type Namespace,
    type NamespaceSummary,
    type NamespaceType,
    type Operation,
    type ServiceDiscoveryClient,
    type ServiceSummary,
} from '@aws-sdk/client-servicediscovery'
import {mapWithLimit} from '../concurrency'
import {regionFromArn} from './arnRegion'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    AWS_CLOUD_MAP_DESCRIPTION_MAX_LENGTH,
    AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_MESSAGE,
    AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_PATTERN,
    AWS_CLOUD_MAP_KINDS,
    AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_MESSAGE,
    AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_PATTERN,
    AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_MESSAGE,
    AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_PATTERN,
    AWS_CLOUD_MAP_RESOURCE_TYPES,
    AWS_CLOUD_MAP_SERVICE_NAME_MESSAGE,
    AWS_CLOUD_MAP_SERVICE_NAME_PATTERN,
    AWS_CLOUD_MAP_VPC_MAX_LENGTH,
    awsCloudMapSchema,
} from '../cloud-spi/cloudMapSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'

/**
 * AWS Cloud Map through Floci core, which serves the servicediscovery JSON API.
 * Every call here is one the floci/floci Cloud Map service documents:
 *
 *   ListNamespaces, GetNamespace, CreateHttpNamespace, CreatePublicDnsNamespace,
 *   CreatePrivateDnsNamespace, DeleteNamespace, GetOperation,
 *   ListServices, GetService, CreateService, DeleteService, ListInstances
 *
 * Namespaces and services share one table, told apart by their id: `ns-...` for
 * a namespace and `srv-...` for a service. A service row names its namespace as
 * its parent, so a bulk delete removes the services first.
 *
 * Creating or deleting a namespace returns an operation id, not a namespace. The
 * operation is read once with GetOperation and not polled. On SUCCESS the
 * namespace is read with GetNamespace; while it is SUBMITTED or PENDING the row
 * is built from the request and the operation's target, and offers no delete; on
 * FAIL the operation's error is raised. Floci completes an operation at once
 * unless FLOCI_SERVICES_CLOUDMAP_OPERATION_COMPLETION_DELAY_SECONDS is set; AWS
 * does not. An operation id that stands in for a pending namespace's id is never
 * sent to GetNamespace or DeleteNamespace.
 *
 * ListServices filters a page after picking it, so a filtered page can be empty
 * and still carry a NextToken: every list follows the token until it is absent.
 * Instances are read with ListInstances. DiscoverInstances is sent to a `data-`
 * host prefix, which an endpoint on localhost does not answer.
 */

/** Bound on token hops, so a runtime that never stops paging cannot hang a request. */
const MAX_PAGES = 100
const LIST_CONCURRENCY = 8

type ResourceType = (typeof AWS_CLOUD_MAP_RESOURCE_TYPES)[number]
type NamespaceResourceType = Exclude<ResourceType, 'service'>
type Kind = (typeof AWS_CLOUD_MAP_KINDS)[number]

const NAMESPACE_TYPES: Record<NamespaceResourceType, NamespaceType> = {
    httpNamespace: 'HTTP',
    publicDnsNamespace: 'DNS_PUBLIC',
    privateDnsNamespace: 'DNS_PRIVATE',
}

const NAMESPACE_NAME_RULES: Record<NamespaceType, {pattern: RegExp; message: string}> = {
    HTTP: {pattern: new RegExp(AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_PATTERN), message: AWS_CLOUD_MAP_HTTP_NAMESPACE_NAME_MESSAGE},
    DNS_PUBLIC: {pattern: new RegExp(AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_PATTERN), message: AWS_CLOUD_MAP_PUBLIC_DNS_NAMESPACE_NAME_MESSAGE},
    DNS_PRIVATE: {pattern: new RegExp(AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_PATTERN), message: AWS_CLOUD_MAP_PRIVATE_DNS_NAMESPACE_NAME_MESSAGE},
}

const SERVICE_NAME = new RegExp(AWS_CLOUD_MAP_SERVICE_NAME_PATTERN)

const SERVICE_HAS_INSTANCES = 'Deregister its instances first: this console does not deregister instances.'
const NAMESPACE_PENDING = 'Cloud Map is still creating this namespace.'

/** What a service row says about its namespace. */
interface NamespaceRef {
    id: string
    name: string | null
    type: string | null
}

interface NamespaceRequest {
    name: string
    namespaceType: NamespaceType
    description?: string
    vpc?: string
}

export class AwsCloudMapAdapter implements CloudServiceAdapter {
    readonly cloud = 'aws' as const
    readonly service = 'servicediscovery' as const

    constructor(private readonly serviceDiscovery: ServiceDiscoveryClient) {}

    schema(): ServiceSchema {
        return awsCloudMapSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = listKind(query.filters?.kind)
        const namespaces = await this.listNamespaces()
        const rows = kind === 'service' ? [] : namespaces.map(namespaceResource)
        if (kind !== 'namespace') {
            // shortcut: a service with no namespace, which Floci accepts, is not listed: services are read per
            // namespace, because a ListServices summary does not name its namespace. Add an unfiltered
            // ListServices if the console has to show those.
            const listed = namespaces.filter((namespace): namespace is NamespaceSummary & {Id: string} => Boolean(namespace.Id))
            const servicesByNamespace = await mapWithLimit(listed, LIST_CONCURRENCY, (namespace) => this.listServices(namespace.Id))
            rows.push(...listed.flatMap((namespace, index) =>
                servicesByNamespace[index].map((service) => serviceResource(service, namespaceRef(namespace))),
            ))
        }
        const search = query.search?.trim().toLowerCase()
        return search ? rows.filter((row) => matches(row, search)) : rows
    }

    async get(id: string): Promise<CloudResource | null> {
        if (isServiceId(id)) return this.getService(id)
        // Any other id, such as the operation id a pending create answers with, names no namespace.
        return isNamespaceId(id) ? this.getNamespace(id) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const resourceType = oneOf(input.values.resourceType, AWS_CLOUD_MAP_RESOURCE_TYPES, 'resourceType')
        return resourceType === 'service'
            ? this.createService(input.values)
            : this.createNamespace(NAMESPACE_TYPES[resourceType], input.values)
    }

    async delete(id: string): Promise<void> {
        if (isServiceId(id)) {
            await this.serviceDiscovery.send(new DeleteServiceCommand({Id: id}))
            return
        }
        if (!isNamespaceId(id)) {
            throw new NotFoundError(`Cloud Map has no namespace or service ${id}: a namespace it is still creating can be deleted once it is listed`)
        }
        const deleted = await this.serviceDiscovery.send(new DeleteNamespaceCommand({Id: id}))
        const action = `delete namespace ${id}`
        const operation = await this.readOperation(deleted.OperationId, action)
        if (operation.Status === 'FAIL') throw operationFailed(operation, action)
    }

    async health(): Promise<void> {
        await this.serviceDiscovery.send(new ListNamespacesCommand({MaxResults: 1}))
    }

    private async createNamespace(namespaceType: NamespaceType, values: Record<string, unknown>): Promise<CloudResource> {
        const request: NamespaceRequest = {
            name: namespaceName(values.namespaceName, namespaceType),
            namespaceType,
            description: description(values.description),
            vpc: namespaceType === 'DNS_PRIVATE' ? vpcId(values.vpc) : undefined,
        }
        const action = `create namespace ${request.name}`
        const operation = await this.readOperation(await this.submitNamespace(request), action)
        switch (operation.Status) {
            case 'SUCCESS': {
                const namespaceId = operation.Targets?.NAMESPACE
                if (!namespaceId) throw new RuntimeError(`Cloud Map did not name the namespace that operation ${operation.Id} created`)
                const namespace = await this.namespace(namespaceId)
                if (!namespace) throw new RuntimeError(`Cloud Map did not return the created namespace ${namespaceId}`)
                return namespaceResource(namespace)
            }
            case 'SUBMITTED':
            case 'PENDING':
                return pendingNamespaceResource(request, operation)
            case 'FAIL':
                throw operationFailed(operation, action)
            default:
                throw new RuntimeError(`Cloud Map returned operation ${operation.Id} with an unknown status ${operation.Status}`)
        }
    }

    private async submitNamespace(request: NamespaceRequest): Promise<string | undefined> {
        const {name, description} = request
        if (request.namespaceType === 'HTTP') {
            return (await this.serviceDiscovery.send(new CreateHttpNamespaceCommand({Name: name, Description: description}))).OperationId
        }
        if (request.namespaceType === 'DNS_PUBLIC') {
            return (await this.serviceDiscovery.send(new CreatePublicDnsNamespaceCommand({Name: name, Description: description}))).OperationId
        }
        return (await this.serviceDiscovery.send(new CreatePrivateDnsNamespaceCommand({Name: name, Vpc: request.vpc, Description: description}))).OperationId
    }

    private async createService(values: Record<string, unknown>): Promise<CloudResource> {
        const name = serviceName(values.serviceName)
        const namespaceId = text(values.namespaceId)
        if (!namespaceId) throw new ValidationError('namespaceId is required')
        const created = await this.serviceDiscovery.send(new CreateServiceCommand({
            Name: name,
            NamespaceId: namespaceId,
            Description: description(values.description),
        }))
        const service = created.Service
        if (!service?.Id) throw new RuntimeError('Cloud Map did not return the created service')
        return serviceResource(service, {id: service.NamespaceId ?? namespaceId, name: null, type: null})
    }

    /** Reads an operation once. Floci completes one at once by default; AWS may still be working on it. */
    private async readOperation(operationId: string | undefined, action: string): Promise<Operation> {
        if (!operationId) throw new RuntimeError(`Cloud Map did not return an operation id to ${action}`)
        const response = await this.serviceDiscovery.send(new GetOperationCommand({OperationId: operationId}))
        if (!response.Operation) throw new RuntimeError(`Cloud Map did not return operation ${operationId}`)
        return response.Operation
    }

    private async getNamespace(id: string): Promise<CloudResource | null> {
        const namespace = await this.namespace(id)
        if (!namespace) return null
        const services = await this.listServices(namespace.Id ?? id)
        const resource = namespaceResource(namespace)
        return {...resource, metadata: {...resource.metadata, services: services.map(serviceView)}}
    }

    private async getService(id: string): Promise<CloudResource | null> {
        let response
        try {
            response = await this.serviceDiscovery.send(new GetServiceCommand({Id: id}))
        } catch (error) {
            if (hasName(error, 'ServiceNotFound')) return null
            throw error
        }
        const service = response.Service
        if (!service) throw new RuntimeError(`Cloud Map did not return service ${id}`)

        const namespaceId = service.NamespaceId
        const [namespace, instances] = await Promise.all([
            namespaceId ? this.namespace(namespaceId) : Promise.resolve(null),
            this.listInstances(id),
        ])
        const parent = namespace ? namespaceRef(namespace) : namespaceId ? {id: namespaceId, name: null, type: null} : null
        const resource = serviceResource(service, parent)
        return {...resource, metadata: {...resource.metadata, instances: instances.map(instanceView)}}
    }

    /** The namespace of the id, or null when Cloud Map has none: AWS answers 400 NamespaceNotFound, Floci 404. */
    private async namespace(id: string): Promise<Namespace | null> {
        try {
            const response = await this.serviceDiscovery.send(new GetNamespaceCommand({Id: id}))
            return response.Namespace ?? null
        } catch (error) {
            if (hasName(error, 'NamespaceNotFound')) return null
            throw error
        }
    }

    private async listNamespaces(): Promise<NamespaceSummary[]> {
        const namespaces: NamespaceSummary[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.serviceDiscovery.send(new ListNamespacesCommand({NextToken: nextToken}))
            namespaces.push(...(response.Namespaces ?? []))
            nextToken = response.NextToken
            if (!nextToken) return namespaces
        }
        throw new RuntimeError(`Cloud Map kept returning namespace pages after ${MAX_PAGES}; refusing a partial list`)
    }

    /** The services of a namespace. The filter applies after a page is picked, so an empty page can still carry a token. */
    private async listServices(namespaceId: string): Promise<ServiceSummary[]> {
        const services: ServiceSummary[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.serviceDiscovery.send(new ListServicesCommand({
                Filters: [{Name: 'NAMESPACE_ID', Values: [namespaceId]}],
                NextToken: nextToken,
            }))
            services.push(...(response.Services ?? []))
            nextToken = response.NextToken
            if (!nextToken) return services
        }
        throw new RuntimeError(`Cloud Map kept returning service pages for ${namespaceId} after ${MAX_PAGES}; refusing a partial list`)
    }

    private async listInstances(serviceId: string): Promise<InstanceSummary[]> {
        const instances: InstanceSummary[] = []
        let nextToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page++) {
            const response = await this.serviceDiscovery.send(new ListInstancesCommand({ServiceId: serviceId, NextToken: nextToken}))
            instances.push(...(response.Instances ?? []))
            nextToken = response.NextToken
            if (!nextToken) return instances
        }
        throw new RuntimeError(`Cloud Map kept returning instance pages for ${serviceId} after ${MAX_PAGES}; refusing a partial list`)
    }
}

function namespaceResource(namespace: NamespaceSummary): CloudResource {
    const arn = namespace.Arn ?? ''
    const id = namespace.Id ?? ''
    return {
        id,
        name: namespace.Name || id,
        cloud: 'aws',
        service: 'servicediscovery',
        type: 'namespace',
        region: regionFromArn(arn),
        createdAt: namespace.CreateDate?.toISOString() ?? null,
        status: null,
        metadata: {
            provider: 'aws',
            arn: arn || null,
            namespaceType: namespace.Type ?? null,
            description: namespace.Description ?? null,
            serviceCount: namespace.ServiceCount ?? null,
            // An HTTP namespace has no hosted zone.
            hostedZoneId: namespace.Properties?.DnsProperties?.HostedZoneId ?? null,
            httpName: namespace.Properties?.HttpProperties?.HttpName ?? null,
        },
    }
}

/**
 * The row of a namespace Cloud Map is still creating, built from the request and
 * the operation. Until the operation names its target, the operation id is the
 * only handle on the namespace: get() answers null for it and delete() refuses
 * it, so it never reaches GetNamespace or DeleteNamespace. The row offers no
 * delete; the namespace's own row, once it is listed, does.
 */
function pendingNamespaceResource(request: NamespaceRequest, operation: Operation): CloudResource {
    return {
        id: operation.Targets?.NAMESPACE ?? operation.Id ?? '',
        name: request.name,
        cloud: 'aws',
        service: 'servicediscovery',
        type: 'namespace',
        region: null,
        createdAt: null,
        status: operation.Status ?? null,
        unavailableActions: {delete: NAMESPACE_PENDING},
        metadata: {
            provider: 'aws',
            arn: null,
            namespaceType: request.namespaceType,
            description: request.description ?? null,
            vpc: request.vpc ?? null,
            serviceCount: null,
            hostedZoneId: null,
            operationId: operation.Id ?? null,
        },
    }
}

function serviceResource(service: ServiceSummary, namespace: NamespaceRef | null): CloudResource {
    const arn = service.Arn ?? ''
    const id = service.Id ?? ''
    return {
        id,
        name: service.Name || id,
        cloud: 'aws',
        service: 'servicediscovery',
        type: 'service',
        region: regionFromArn(arn),
        createdAt: service.CreateDate?.toISOString() ?? null,
        status: null,
        // The runtime refuses to delete a service that has instances, and this console cannot deregister them.
        ...((service.InstanceCount ?? 0) > 0 ? {unavailableActions: {delete: SERVICE_HAS_INSTANCES}} : {}),
        metadata: {
            provider: 'aws',
            arn: arn || null,
            namespaceId: namespace?.id ?? null,
            // The delete order puts a child before its parent.
            parentId: namespace?.id ?? null,
            namespaceName: namespace?.name ?? null,
            namespaceType: namespace?.type ?? null,
            serviceType: service.Type ?? null,
            description: service.Description ?? null,
            instanceCount: service.InstanceCount ?? null,
        },
    }
}

function namespaceRef(namespace: NamespaceSummary): NamespaceRef {
    return {id: namespace.Id ?? '', name: namespace.Name ?? null, type: namespace.Type ?? null}
}

function serviceView(service: ServiceSummary) {
    return {
        id: service.Id ?? null,
        name: service.Name ?? null,
        serviceType: service.Type ?? null,
        instanceCount: service.InstanceCount ?? null,
        description: service.Description ?? null,
        createdAt: service.CreateDate?.toISOString() ?? null,
    }
}

function instanceView(instance: InstanceSummary) {
    return {id: instance.Id ?? null, attributes: instance.Attributes ?? {}}
}

function operationFailed(operation: Operation, action: string): RuntimeError {
    const reason = operation.ErrorMessage || 'the operation failed'
    const code = operation.ErrorCode ? ` (${operation.ErrorCode})` : ''
    return new RuntimeError(`Cloud Map could not ${action}: ${reason}${code}`)
}

function isServiceId(id: string): boolean {
    return id.startsWith('srv-')
}

/** A namespace id, or its ARN, which Cloud Map also takes. */
function isNamespaceId(id: string): boolean {
    return id.startsWith('ns-') || id.includes(':namespace/')
}

function listKind(value: string | undefined): Kind | undefined {
    if (value === undefined || value === '') return undefined
    if ((AWS_CLOUD_MAP_KINDS as readonly string[]).includes(value)) return value as Kind
    throw new ValidationError(`kind must be one of ${AWS_CLOUD_MAP_KINDS.join(', ')}`)
}

function namespaceName(value: unknown, namespaceType: NamespaceType): string {
    const name = text(value)
    if (!name) throw new ValidationError('namespaceName is required')
    const rule = NAMESPACE_NAME_RULES[namespaceType]
    if (!rule.pattern.test(name)) throw new ValidationError(`namespaceName is invalid. ${rule.message}`)
    return name
}

function serviceName(value: unknown): string {
    const name = text(value)
    if (!name) throw new ValidationError('serviceName is required')
    if (!SERVICE_NAME.test(name)) throw new ValidationError(`serviceName is invalid. ${AWS_CLOUD_MAP_SERVICE_NAME_MESSAGE}`)
    return name
}

function vpcId(value: unknown): string {
    const vpc = text(value)
    if (!vpc) throw new ValidationError('vpc is required for a private DNS namespace')
    if (vpc.length > AWS_CLOUD_MAP_VPC_MAX_LENGTH) throw new ValidationError(`vpc must be at most ${AWS_CLOUD_MAP_VPC_MAX_LENGTH} characters`)
    return vpc
}

function description(value: unknown): string | undefined {
    const described = text(value)
    if (described.length > AWS_CLOUD_MAP_DESCRIPTION_MAX_LENGTH) {
        throw new ValidationError(`description must be at most ${AWS_CLOUD_MAP_DESCRIPTION_MAX_LENGTH} characters`)
    }
    return described || undefined
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
    throw new ValidationError(`${field} must be one of ${allowed.join(', ')}`)
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function matches(resource: CloudResource, search: string): boolean {
    return [resource.id, resource.name, resource.metadata.namespaceName, resource.metadata.description]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(search))
}

/** Cloud Map names its errors the same on AWS and Floci, though the two send different statuses. */
function hasName(error: unknown, name: string): boolean {
    return !!error && typeof error === 'object' && (error as {name?: string}).name === name
}
