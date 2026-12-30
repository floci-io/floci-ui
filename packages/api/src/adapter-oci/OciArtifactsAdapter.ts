import {OciServiceAvailability} from './OciServiceAvailability'
import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    DEFAULT_PAGE_LIMIT,
    MAX_PAGE_LIMIT,
    type ChildCollection,
    type ChildItem,
    type CollectionPage,
    type DocumentStoreAdapter,
    type PageQuery,
} from '../cloud-spi/childCollections'
import {OCIR_REPOSITORY_NAME_MAX_LENGTH, OCIR_REPOSITORY_NAME_PATTERN, ociRegistrySchema} from '../cloud-spi/registrySchema'
import type {CloudResource, CloudServiceAdapter, CreateResourceInput, ResourceQuery, ServiceSchema} from '../cloud-spi/types'
import {oci, type OciRuntimeClient} from '../oci'

/**
 * OCI Container Registry (Artifacts API `/20160918/container`) as `registry`
 * resources, verified against `floci/floci-oci` 0.9.1 on 2026-12-29:
 *
 *   POST   /repositories {compartmentId, displayName, isPublic, isImmutable} -> 200, 409 for a taken name
 *   GET    /repositories?compartmentId= -> {items, repositoryCount, imageCount, ...} with opc-next-page
 *   GET    /images?compartmentId=&repositoryId= -> {items}; a DELETED image is left out unless asked for
 *   GET    /images/{id} -> layers, layersSizeInBytes and `versions`
 *   DELETE /images/{id} -> 204, a soft delete: the image stays readable as DELETED
 *   POST   /images/{id}/actions/removeVersion {version} -> 200 with the image, 404 for an unknown version
 *   DELETE /repositories/{id} -> 204
 *
 * Every management operation is synchronous. A repository is a row, its images
 * are the collections under it and an image's versions (tags) are the items, so
 * "delete an image" and "remove a version" are the two delete verbs of the
 * generic child routes. A DELETED image is left out the way OCI Compute leaves
 * out a TERMINATED instance.
 */

const API = '/20160918/container'
const VERSION_PATTERN = /^[\w][\w.-]{0,127}$/

interface OciRepository {
    id?: string
    displayName?: string
    compartmentId?: string
    lifecycleState?: string
    timeCreated?: string
    timeLastPushed?: string
    imageCount?: number
    layerCount?: number
    layersSizeInBytes?: number
    isPublic?: boolean
    isImmutable?: boolean
    namespace?: string
    readme?: {content?: string; format?: string}
    freeformTags?: Record<string, string>
}

interface OciImageVersion {
    version?: string
    timeCreated?: string
}

interface OciImage {
    id?: string
    displayName?: string
    repositoryId?: string
    repositoryName?: string
    digest?: string
    lifecycleState?: string
    timeCreated?: string
    version?: string
    versions?: OciImageVersion[]
    layers?: Array<{digest?: string; sizeInBytes?: number}>
    layersSizeInBytes?: number
    manifestSizeInBytes?: number
    pullCount?: number
}

interface OciCollection<T> {
    items?: T[]
}

export class OciArtifactsAdapter implements CloudServiceAdapter {
    readonly cloud = 'oci' as const
    readonly service = 'registry' as const
    readonly documents: DocumentStoreAdapter
    private readonly availability: OciServiceAvailability

    constructor(private readonly client: OciRuntimeClient = oci) {
        this.availability = new OciServiceAvailability(client, 'artifacts', 'Container Registry')
        this.documents = new OciImageStore(client)
    }

    async resolveDescriptorOverride() { return this.availability.resolve() }

    schema(): ServiceSchema {
        return ociRegistrySchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const repositories = await this.listRepositories()
        const resources = repositories.filter(isLive).map((repository) => this.resource(repository))
        const search = query.search?.trim().toLowerCase()
        return search ? resources.filter((resource) => resource.name.toLowerCase().includes(search)) : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const repository = await this.client.json<OciRepository>(this.path(id), {}, {emptyOnNotFound: true})
        if (!repository || !isLive(repository)) return null
        const resource = this.resource(repository)
        const images = await this.documents.listCollections(id, {limit: INSPECT_IMAGE_LIMIT}).then(
            (page) => ({images: page.items.map((image) => ({id: image.id, name: image.name, ...image.metadata})), more: page.nextCursor !== null}),
            () => null,
        )
        resource.metadata.images = images?.images ?? []
        // A runtime that cannot reach its registry still shows the repository, with the read marked as failed.
        if (!images) resource.metadata.imagesUnavailable = true
        if (images?.more) resource.metadata.imagesTruncated = true
        return resource
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const values = input.values
        const name = typeof values.name === 'string' ? values.name.trim() : ''
        if (!name || name.length > OCIR_REPOSITORY_NAME_MAX_LENGTH || !new RegExp(OCIR_REPOSITORY_NAME_PATTERN).test(name)) {
            throw new ValidationError(
                `name is required, at most ${OCIR_REPOSITORY_NAME_MAX_LENGTH} characters, in lowercase letters and digits joined by . _ - or /`,
            )
        }
        const repository = await this.client.json<OciRepository>(`${API}/repositories`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                compartmentId: this.client.tenancyId,
                displayName: name,
                isPublic: flag(values.isPublic, 'isPublic'),
                isImmutable: flag(values.isImmutable, 'isImmutable'),
            }),
        })
        if (!repository?.id) throw new RuntimeError('OCI Container Registry returned no repository id')
        return this.resource(repository)
    }

    async delete(id: string): Promise<void> {
        await this.client.fetch(this.path(id), {method: 'DELETE'})
    }

    async health(): Promise<void> {
        await this.client.fetch(`${API}/repositories?compartmentId=${encodeURIComponent(this.client.tenancyId)}&limit=1`)
    }

    private async listRepositories(): Promise<OciRepository[]> {
        const repositories: OciRepository[] = []
        const seen = new Set<string>()
        let page: string | null = null
        do {
            const base: string = `${API}/repositories?compartmentId=${encodeURIComponent(this.client.tenancyId)}`
            const res = await this.client.fetch(page ? `${base}&page=${encodeURIComponent(page)}` : base)
            if (!res) break
            repositories.push(...(((await res.json()) as OciCollection<OciRepository>).items ?? []))
            if (page) seen.add(page)
            page = res.headers.get('opc-next-page')
        } while (page && !seen.has(page))
        return repositories
    }

    private path(id: string): string {
        if (!id.startsWith('ocid1.containerrepo.')) throw new ValidationError('A repository OCID is required')
        return `${API}/repositories/${encodeURIComponent(id)}`
    }

    private resource(repository: OciRepository): CloudResource {
        if (!repository.id) throw new RuntimeError('OCI Container Registry returned a repository without an id')
        return {
            id: repository.id,
            name: repository.displayName || repository.id,
            cloud: this.cloud,
            service: this.service,
            type: 'repository',
            region: this.client.region,
            createdAt: repository.timeCreated ?? null,
            status: repository.lifecycleState ?? null,
            metadata: {
                compartmentId: repository.compartmentId,
                namespace: repository.namespace ?? null,
                imageCount: repository.imageCount ?? 0,
                layerCount: repository.layerCount ?? 0,
                layersSizeInBytes: repository.layersSizeInBytes ?? 0,
                isPublic: repository.isPublic ?? false,
                // The list summary leaves isImmutable out, so an unknown value stays null instead of reading as mutable.
                isImmutable: repository.isImmutable ?? null,
                timeLastPushed: repository.timeLastPushed ?? null,
                readme: repository.readme?.content ?? null,
                tags: repository.freeformTags ?? {},
            },
        }
    }
}

const INSPECT_IMAGE_LIMIT = 25

/**
 * Images of one repository as collections, their versions as items. An image is
 * one manifest digest and its tags are its versions; a repository whose images
 * cannot be read surfaces the runtime's error, so a repository that cannot be
 * emptied stays visible with the reason.
 */
class OciImageStore implements DocumentStoreAdapter {
    constructor(private readonly client: OciRuntimeClient) {}

    async listCollections(repositoryId: string, page: PageQuery = {}): Promise<CollectionPage<ChildCollection>> {
        const limit = Math.min(Math.max(page.limit ?? DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT)
        const query = `compartmentId=${encodeURIComponent(this.client.tenancyId)}&repositoryId=${encodeURIComponent(repositoryId)}&limit=${limit}`
            + (page.cursor ? `&page=${encodeURIComponent(page.cursor)}` : '')
        const res = await this.client.fetch(`${API}/images?${query}`, {signal: page.signal})
        const body = (await res?.json()) as OciCollection<OciImage> | undefined
        // The list answers a summary with one version; layers, size and every version are on the image itself.
        const images = await Promise.all((body?.items ?? [])
            .filter((image) => image.lifecycleState !== 'DELETED')
            .map(async (summary) => (summary.id
                ? await this.client.json<OciImage>(this.imagePath(summary.id), {signal: page.signal}, {emptyOnNotFound: true}) ?? summary
                : summary)))
        return {
            items: images.filter((image) => image.lifecycleState !== 'DELETED').map((image) => this.collection(repositoryId, image)),
            nextCursor: res?.headers.get('opc-next-page') ?? null,
        }
    }

    /** DeleteContainerImage is a soft delete: the runtime hides the image and its tags. */
    async deleteCollection(repositoryId: string, imageId: string): Promise<void> {
        await this.requireImageIn(repositoryId, imageId)
        await this.client.fetch(this.imagePath(imageId), {method: 'DELETE'})
    }

    async listItems(repositoryId: string, imageId: string): Promise<CollectionPage<ChildItem>> {
        const image = await this.client.json<OciImage>(this.imagePath(imageId), {}, {emptyOnNotFound: true})
        if (!image || image.lifecycleState === 'DELETED' || image.repositoryId !== repositoryId) {
            throw new NotFoundError('That image is not in this repository')
        }
        return {
            items: (image.versions ?? []).filter((entry) => entry.version).map((entry) => ({
                id: entry.version!,
                collectionId: imageId,
                timestamp: entry.timeCreated ?? null,
                body: {version: entry.version, timeCreated: entry.timeCreated ?? null},
                metadata: {},
            })),
            nextCursor: null,
        }
    }

    /** RemoveContainerVersion untags one version; the image stays while the runtime holds the digest. */
    async deleteItem(repositoryId: string, imageId: string, version: string): Promise<void> {
        if (!VERSION_PATTERN.test(version)) throw new ValidationError('version must be a valid image tag')
        await this.requireImageIn(repositoryId, imageId)
        await this.client.fetch(`${this.imagePath(imageId)}/actions/removeVersion`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({version}),
        })
    }

    /** The image ids are global, so a write names its repository and the image has to belong to it. */
    private async requireImageIn(repositoryId: string, imageId: string): Promise<void> {
        const image = await this.client.json<OciImage>(this.imagePath(imageId), {}, {emptyOnNotFound: true})
        if (!image || image.repositoryId !== repositoryId) throw new NotFoundError('That image is not in this repository')
    }

    private imagePath(imageId: string): string {
        if (!imageId.startsWith('ocid1.containerimage.')) throw new ValidationError('An image OCID is required')
        return `${API}/images/${encodeURIComponent(imageId)}`
    }

    private collection(repositoryId: string, image: OciImage): ChildCollection {
        if (!image.id) throw new RuntimeError('OCI Container Registry returned an image without an id')
        return {
            id: image.id,
            name: image.displayName || image.id,
            parentId: repositoryId,
            createdAt: image.timeCreated ?? null,
            metadata: {
                digest: image.digest ?? null,
                version: image.version ?? null,
                versions: (image.versions ?? []).map((entry) => entry.version).filter((version): version is string => !!version),
                layerCount: image.layers?.length ?? null,
                layersSizeInBytes: image.layersSizeInBytes ?? null,
                manifestSizeInBytes: image.manifestSizeInBytes ?? null,
                pullCount: image.pullCount ?? null,
                lifecycleState: image.lifecycleState ?? null,
            },
        }
    }
}

function isLive(repository: OciRepository): boolean {
    return repository.lifecycleState !== 'DELETED' && repository.lifecycleState !== 'DELETING'
}

function flag(value: unknown, name: string): boolean {
    if (value === undefined || value === null || value === '') return false
    if (value === true || value === 'true') return true
    if (value === false || value === 'false') return false
    throw new ValidationError(`${name} must be true or false`)
}
