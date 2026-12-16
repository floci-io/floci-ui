import {OciServiceAvailability} from './OciServiceAvailability'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import {ociNetworkingSchema} from '../cloud-spi/networkingSchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

const API = '/20160918'
interface NetworkResource {id?: string; displayName?: string; compartmentId?: string; lifecycleState?: string; timeCreated?: string; cidrBlock?: string; cidrBlocks?: string[]; vcnId?: string; dnsLabel?: string; availabilityDomain?: string; routeTableId?: string; securityListIds?: string[]; defaultRouteTableId?: string; defaultSecurityListId?: string}

export class OciNetworkingAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'networking' as const
    private readonly availability: OciServiceAvailability
    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'networking', 'Networking')
    }
    async resolveDescriptorOverride() { return this.availability.resolve() }
    schema(): ServiceSchema { return ociNetworkingSchema() }
    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const kind = query.filters?.kind
        if (kind && kind !== 'vcns' && kind !== 'subnets') throw new ValidationError('Invalid networking resource type')
        const collections = kind ? [kind] : ['vcns', 'subnets']
        const groups = await Promise.all(collections.map(async collection => (await this.client.listAll<NetworkResource>(this.collection(collection))).map(record => this.resource(record, collection))))
        const search = query.search?.trim().toLowerCase()
        return groups.flat().filter(row => !search || row.name.toLowerCase().includes(search))
    }
    async get(id: string): Promise<CloudResource | null> {
        const collection = this.kind(id)
        const record = await this.client.json<NetworkResource>(`${API}/${collection}/${encodeURIComponent(id)}`, {}, {emptyOnNotFound: true})
        if (!record) return null
        const resource = this.resource(record, collection)
        if (collection === 'vcns') {
            const collections = ['subnets', 'internetGateways', 'natGateways', 'serviceGateways', 'routeTables', 'securityLists', 'networkSecurityGroups']
            const groups = await Promise.all(collections.map(name => this.client.listAll<Record<string, unknown>>(`${this.collection(name)}&vcnId=${encodeURIComponent(id)}`)))
            collections.forEach((name, index) => { resource.metadata[name] = groups[index] })
        }
        return resource
    }
    async create(input: CreateResourceInput): Promise<CloudResource> {
        const kind = input.values.kind ?? 'vcns'
        if (kind !== 'vcns' && kind !== 'subnets') throw new ValidationError('Invalid networking resource type')
        const displayName = required(input.values.name, 'name')
        const cidrBlock = required(input.values.cidrBlock, 'cidrBlock')
        const body: Record<string, unknown> = {compartmentId: this.client.tenancyId, displayName}
        if (kind === 'vcns') body.cidrBlocks = [cidrBlock]
        else {
            const vcnId = required(input.values.vcnId, 'vcnId')
            if (this.kind(vcnId) !== 'vcns') throw new ValidationError('vcnId must be a VCN OCID')
            body.vcnId = vcnId; body.cidrBlock = cidrBlock
        }
        if (typeof input.values.dnsLabel === 'string' && input.values.dnsLabel.trim()) body.dnsLabel = input.values.dnsLabel.trim()
        const record = await this.client.json<NetworkResource>(`${API}/${kind}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
        if (!record?.id) throw new RuntimeError('OCI networking create returned no resource id')
        return this.resource(record, kind)
    }
    async delete(id: string): Promise<void> {
        await this.client.fetch(`${API}/${this.kind(id)}/${encodeURIComponent(id)}`, {method: 'DELETE'})
    }
    private kind(id: string): 'vcns' | 'subnets' {
        if (id.startsWith('ocid1.vcn.')) return 'vcns'
        if (id.startsWith('ocid1.subnet.')) return 'subnets'
        throw new ValidationError('A VCN or subnet OCID is required')
    }
    private collection(name: string): string { return `${API}/${name}?compartmentId=${encodeURIComponent(this.client.tenancyId)}` }
    private resource(record: NetworkResource, kind: string): CloudResource {
        if (!record.id) throw new RuntimeError('OCI networking returned a resource without an id')
        return {id: record.id, name: record.displayName || record.id, cloud: this.cloud, service: this.service,
            type: kind === 'vcns' ? 'vcn' : 'subnet', region: this.client.region, createdAt: record.timeCreated ?? null, status: record.lifecycleState ?? null,
            metadata: {compartmentId: record.compartmentId, cidrBlock: record.cidrBlock ?? record.cidrBlocks?.[0], cidrBlocks: record.cidrBlocks, vcnId: record.vcnId, dnsLabel: record.dnsLabel, availabilityDomain: record.availabilityDomain,
                routeTableId: record.routeTableId, securityListIds: record.securityListIds, defaultRouteTableId: record.defaultRouteTableId, defaultSecurityListId: record.defaultSecurityListId}}
    }
}
function required(value: unknown, name: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${name} is required`)
    return value.trim()
}
