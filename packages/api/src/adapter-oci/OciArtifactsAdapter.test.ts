import {afterEach, describe, expect, test} from 'bun:test'
import {OciArtifactsAdapter} from './OciArtifactsAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ConflictError, NotFoundError, ValidationError} from '../cloud-spi/errors'
import {OCIR_REPOSITORY_NAME_PATTERN} from '../cloud-spi/registrySchema'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const repoId = 'ocid1.containerrepo.oc1.iad.app'
const imageId = 'ocid1.containerimage.oc1.iad.0.abc'

const repository = {
    id: repoId,
    displayName: 'demo/app',
    compartmentId: compartment,
    lifecycleState: 'AVAILABLE',
    timeCreated: '2026-12-29T14:03:47.459Z',
    imageCount: 1,
    layerCount: 1,
    layersSizeInBytes: 4092319,
    isPublic: false,
    isImmutable: false,
    namespace: 'floci-local',
}
const summary = {
    id: imageId,
    displayName: 'demo/app:v2',
    repositoryId: repoId,
    digest: 'sha256:d10b',
    lifecycleState: 'AVAILABLE',
    version: 'v2',
    timeCreated: '2026-12-29T14:03:57.758Z',
}
const image = {
    ...summary,
    layers: [{digest: 'sha256:3f26', sizeInBytes: 4092319}],
    layersSizeInBytes: 4092319,
    manifestSizeInBytes: 527,
    pullCount: 0,
    versions: [
        {version: 'v2', timeCreated: '2026-12-29T14:03:57.758Z'},
        {version: 'v1', timeCreated: '2026-12-29T14:03:57.758Z'},
    ],
}

interface Call {
    path: string
    init: RequestInit
}

function setup(reply: (path: string, init: RequestInit) => Response) {
    const calls: Call[] = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const path = String(url).replace('http://runtime', '')
        calls.push({path, init})
        return reply(path, init)
    }) as unknown as typeof fetch
    return {calls, adapter: new OciArtifactsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

const collection = (items: unknown[]) => ({items, repositoryCount: items.length, remainingItemsCount: 0})

describe('OCI Container Registry repositories', () => {
    test('lists repositories with their image counts and size', async () => {
        const {isImmutable: _omitted, ...summary} = repository
        const {adapter, calls} = setup(() => Response.json(collection([summary])))
        const [row] = await adapter.list()

        expect(calls[0].path).toBe(`/20160918/container/repositories?compartmentId=${encodeURIComponent(compartment)}`)
        expect(row).toMatchObject({id: repoId, name: 'demo/app', type: 'repository', status: 'AVAILABLE', region: 'us-ashburn-1'})
        expect(row.metadata).toMatchObject({imageCount: 1, layerCount: 1, layersSizeInBytes: 4092319, isPublic: false})
        // The list summary has no isImmutable, so it must not read as mutable.
        expect(row.metadata.isImmutable).toBeNull()
    })

    test('follows opc-next-page and stops on a repeated token', async () => {
        const second = {...repository, id: 'ocid1.containerrepo.oc1.iad.web', displayName: 'web'}
        const {adapter, calls} = setup((path) => path.includes('page=p2')
            ? Response.json(collection([second]), {headers: {'opc-next-page': 'p2'}})
            : Response.json(collection([repository]), {headers: {'opc-next-page': 'p2'}}))
        const rows = await adapter.list()

        expect(rows.map((row) => row.name)).toEqual(['demo/app', 'web'])
        expect(calls).toHaveLength(2)
    })

    test('an empty registry lists nothing', async () => {
        const {adapter} = setup(() => Response.json(collection([])))
        expect(await adapter.list()).toEqual([])
    })

    test('searches by name and hides deleted repositories', async () => {
        const gone = {...repository, id: 'ocid1.containerrepo.oc1.iad.gone', displayName: 'demo/gone', lifecycleState: 'DELETED'}
        const {adapter} = setup(() => Response.json(collection([repository, gone, {...repository, id: 'x', displayName: 'web'}])))

        expect((await adapter.list()).map((row) => row.name)).toEqual(['demo/app', 'web'])
        expect((await adapter.list({search: 'DEMO'})).map((row) => row.name)).toEqual(['demo/app'])
    })

    test('inspect carries each image with its versions, layers and size', async () => {
        const {adapter} = setup((path) => {
            if (path.startsWith('/20160918/container/images?')) return Response.json({items: [summary], remainingItemsCount: 0})
            if (path.startsWith('/20160918/container/images/')) return Response.json(image)
            return Response.json(repository)
        })
        const resource = await adapter.get(repoId)

        expect(resource?.metadata.images).toEqual([
            expect.objectContaining({id: imageId, name: 'demo/app:v2', versions: ['v2', 'v1'], layerCount: 1, layersSizeInBytes: 4092319}),
        ])
        expect(resource?.metadata.imagesUnavailable).toBeUndefined()
    })

    test('inspect keeps the repository when its images cannot be read', async () => {
        const {adapter} = setup((path) => path.includes('/images?')
            ? Response.json({code: 'ExternalServerUnreachable', message: 'registry down'}, {status: 503})
            : Response.json(repository))
        const resource = await adapter.get(repoId)

        expect(resource?.name).toBe('demo/app')
        expect(resource?.metadata.images).toEqual([])
        expect(resource?.metadata.imagesUnavailable).toBe(true)
    })

    test('get answers null for a missing or deleted repository', async () => {
        expect(await setup(() => new Response('{}', {status: 404})).adapter.get(repoId)).toBeNull()
        expect(await setup(() => Response.json({...repository, lifecycleState: 'DELETED'})).adapter.get(repoId)).toBeNull()
    })

    test('creates a private mutable repository by default', async () => {
        const {adapter, calls} = setup(() => Response.json(repository))
        const created = await adapter.create({values: {name: 'demo/app'}})

        expect(created.id).toBe(repoId)
        expect(calls[0].path).toBe('/20160918/container/repositories')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({compartmentId: compartment, displayName: 'demo/app', isPublic: false, isImmutable: false})
    })

    test('creates a public immutable repository from select values', async () => {
        const {adapter, calls} = setup(() => Response.json({...repository, isPublic: true, isImmutable: true}))
        await adapter.create({values: {name: 'demo/app', isPublic: 'true', isImmutable: 'true'}})

        expect(JSON.parse(String(calls[0].init.body))).toMatchObject({isPublic: true, isImmutable: true})
    })

    test('rejects a bad name or flag before calling the runtime', async () => {
        const {adapter, calls} = setup(() => Response.json(repository))

        await expect(adapter.create({values: {}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {name: 'Bad Name'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {name: 'a'.repeat(256)}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.create({values: {name: 'ok', isPublic: 'maybe'}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('a taken name is a conflict', async () => {
        const {adapter} = setup(() => Response.json({code: 'NotAuthorizedOrResourceAlreadyExists', message: 'A repository named demo/app already exists'}, {status: 409}))
        await expect(adapter.create({values: {name: 'demo/app'}})).rejects.toBeInstanceOf(ConflictError)
    })

    test('deletes a repository by OCID and refuses another kind of id', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204}))
        await adapter.delete(repoId)

        expect(calls[0]).toMatchObject({path: `/20160918/container/repositories/${repoId}`})
        expect(calls[0].init.method).toBe('DELETE')
        await expect(adapter.delete('demo/app')).rejects.toBeInstanceOf(ValidationError)
    })

    test('a repository whose images cannot be deleted keeps the runtime error', async () => {
        const {adapter} = setup(() => Response.json({code: 'ExternalServerUnreachable', message: 'registry down'}, {status: 503}))
        await expect(adapter.delete(repoId)).rejects.toThrow('ExternalServerUnreachable')
    })

    test('health lists one repository', async () => {
        const {adapter, calls} = setup(() => Response.json(collection([])))
        await adapter.health()
        expect(calls[0].path).toContain('limit=1')
    })
})

describe('OCI Container Registry images', () => {
    test('lists images as collections, hiding deleted ones, with versions and size', async () => {
        const deleted = {...summary, id: 'ocid1.containerimage.oc1.iad.0.old', lifecycleState: 'DELETED'}
        const {adapter, calls} = setup((path) => path.includes('/images?')
            ? Response.json({items: [summary, deleted]}, {headers: {'opc-next-page': 'next'}})
            : Response.json(image))
        const page = await adapter.documents.listCollections(repoId)

        expect(calls[0].path).toContain(`repositoryId=${repoId}`)
        expect(page.nextCursor).toBe('next')
        expect(page.items).toHaveLength(1)
        expect(page.items[0]).toMatchObject({id: imageId, name: 'demo/app:v2', parentId: repoId})
        expect(page.items[0].metadata).toMatchObject({digest: 'sha256:d10b', versions: ['v2', 'v1'], layerCount: 1, layersSizeInBytes: 4092319})
    })

    test('an image deleted since the list is left out', async () => {
        const {adapter} = setup((path) => path.includes('/images?')
            ? Response.json({items: [summary]})
            : Response.json({...image, lifecycleState: 'DELETED'}))
        expect((await adapter.documents.listCollections(repoId)).items).toEqual([])
    })

    test('lists the versions of an image as items', async () => {
        const {adapter} = setup(() => Response.json(image))
        const page = await adapter.documents.listItems(repoId, imageId)

        expect(page.items.map((item) => item.id)).toEqual(['v2', 'v1'])
        expect(page.items[0]).toMatchObject({collectionId: imageId, body: {version: 'v2'}})
    })

    test('answers not found for the versions of an image from another repository', async () => {
        const {adapter} = setup(() => Response.json({...image, repositoryId: 'ocid1.containerrepo.oc1.iad.other'}))
        await expect(adapter.documents.listItems(repoId, imageId)).rejects.toBeInstanceOf(NotFoundError)
    })

    test('deletes an image through DeleteContainerImage after checking its repository', async () => {
        const {adapter, calls} = setup((_path, init) => init.method === 'DELETE' ? new Response(null, {status: 204}) : Response.json(image))
        await adapter.documents.deleteCollection!(repoId, imageId)

        expect(calls.map((call) => `${call.init.method ?? 'GET'} ${call.path}`)).toEqual([
            `GET /20160918/container/images/${imageId}`,
            `DELETE /20160918/container/images/${imageId}`,
        ])
    })

    test('removes a version through RemoveContainerVersion after checking its repository', async () => {
        const {adapter, calls} = setup(() => Response.json(image))
        await adapter.documents.deleteItem!(repoId, imageId, 'v1')

        const post = calls.find((call) => call.init.method === 'POST')!
        expect(post.path).toBe(`/20160918/container/images/${imageId}/actions/removeVersion`)
        expect(JSON.parse(String(post.init.body))).toEqual({version: 'v1'})
        expect(calls[0].init.method ?? 'GET').toBe('GET')
    })

    test('never writes to an image of another repository, or one that is gone', async () => {
        const other = setup(() => Response.json({...image, repositoryId: 'ocid1.containerrepo.oc1.iad.other'}))
        await expect(other.adapter.documents.deleteCollection!(repoId, imageId)).rejects.toBeInstanceOf(NotFoundError)
        await expect(other.adapter.documents.deleteItem!(repoId, imageId, 'v1')).rejects.toBeInstanceOf(NotFoundError)
        expect(other.calls.every((call) => (call.init.method ?? 'GET') === 'GET')).toBe(true)

        const gone = setup(() => new Response('{}', {status: 404}))
        await expect(gone.adapter.documents.deleteCollection!(repoId, imageId)).rejects.toBeInstanceOf(NotFoundError)
    })

    test('accepts the repository names the runtime accepts', () => {
        const pattern = new RegExp(OCIR_REPOSITORY_NAME_PATTERN)
        for (const name of ['a', 'demo/app', 'a--b', 'a__b', 'a-b/c--d', 'a.b', 'team/app-1.2_x']) expect(pattern.test(name), name).toBe(true)
        for (const name of ['A_b', 'a b', '-a', 'a-', 'a//b', '/a', 'a/', 'a___b', 'a._b']) expect(pattern.test(name), name).toBe(false)
    })

    test('an unknown version is not found, and a bad id or version never reaches the runtime', async () => {
        const {adapter, calls} = setup((_path, init) => init.method === 'POST'
            ? Response.json({code: 'NotAuthorizedOrNotFound', message: 'version nope of image'}, {status: 404})
            : Response.json(image))

        await expect(adapter.documents.deleteItem!(repoId, imageId, 'nope')).rejects.toBeInstanceOf(NotFoundError)
        calls.length = 0
        await expect(adapter.documents.deleteItem!(repoId, 'bad', 'v1')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.documents.deleteItem!(repoId, imageId, '../x')).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.documents.deleteCollection!(repoId, 'bad')).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})
