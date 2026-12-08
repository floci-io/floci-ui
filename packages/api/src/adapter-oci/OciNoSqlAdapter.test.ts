import {OciNoSqlAdapter} from './OciNoSqlAdapter'
import {afterEach, describe, expect, test} from 'bun:test'
import {OciRestRuntimeClient} from '../oci'
import {ValidationError} from '../cloud-spi/errors'
const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const compartment = 'ocid1.tenancy.oc1..test'
function setup(reply: (path: string, init: RequestInit) => Response) {
    const calls: {path: string; init: RequestInit}[] = []
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        const path = String(url).replace('http://runtime', '')
        calls.push({path, init}); return reply(path, init)
    }) as unknown as typeof fetch
    return {calls, client: new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1')}
}

const table = {id: 'ocid1.nosqltable.oc1..table', name: 'users', lifecycleState: 'ACTIVE', ddlStatement: 'CREATE TABLE users (id INTEGER, PRIMARY KEY (id))', schema: {columns: [{name: 'id', type: 'INTEGER'}]}, tableLimits: {capacityMode: 'PROVISIONED', maxReadUnits: 1, maxWriteUnits: 2, maxStorageInGBs: 3}}
describe('OCI NoSQL tables', () => {
    test('maps wrapped lists and provider limits, hiding tombstones', async () => {
        const {client} = setup(() => Response.json({items: [table, {...table, lifecycleState: 'DELETED'}]}));const api = new OciNoSqlAdapter(client)
        expect((await api.list())[0].metadata.tableLimits).toEqual(table.tableLimits)
        expect(await api.list({search: 'missing'})).toEqual([])
    })
    test('empty tables stay empty', async () => {
        const {client} = setup(() => Response.json({items: []}));expect(await new OciNoSqlAdapter(client).list()).toEqual([])
    })
    test('follows opc-next-page on wrapped tables', async () => {
        const {client} = setup(path => path.includes('page=next') ? Response.json({items: [table]}) : Response.json({items: []}, {headers: {'opc-next-page': 'next'}}))
        expect(await new OciNoSqlAdapter(client).list()).toHaveLength(1)
    })
    test('inspect includes schema, DDL and indexes', async () => {
        const {client} = setup(path => Response.json(path.endsWith('/indexes') ? {items: [{name: 'by_id'}]} : table))
        const resource = await new OciNoSqlAdapter(client).get(table.id)
        expect(resource?.metadata.schema).toEqual(table.schema);expect(resource?.metadata.indexes).toEqual([{name: 'by_id'}])
    })
    test('create resolves the table OCID from the work request', async () => {
        const {client, calls} = setup((path, init) => init.method === 'POST' ? new Response(null, {status: 202, headers: {'opc-work-request-id': 'work'}}) : path.endsWith('/workRequests/work') ? Response.json({status: 'SUCCEEDED', resources: [{entityType: 'TABLE', identifier: table.id}]}) : Response.json(path.endsWith('/indexes') ? {items: []} : table))
        const api = new OciNoSqlAdapter(client)
        expect((await api.create({values: {name: 'users', ddlStatement: table.ddlStatement}})).id).toBe(table.id)
        expect(JSON.parse(String(calls[0].init.body))).toMatchObject({compartmentId: compartment, name: 'users', ddlStatement: table.ddlStatement})
        await api.delete(table.id);expect(calls.at(-1)?.init.method).toBe('DELETE')
    })
    test('failed work requests and invalid DDL are errors, not successful tables', async () => {
        const {client} = setup((_path, init) => init.method === 'POST' ? new Response(null, {status: 202, headers: {'opc-work-request-id': 'work'}}) : Response.json({status: 'FAILED'}))
        await expect(new OciNoSqlAdapter(client).create({values: {name: 'users', ddlStatement: table.ddlStatement}})).rejects.toThrow('FAILED')
        const next = setup(() => Response.json({code: 'InvalidParameter', message: 'Invalid DDL'}, {status: 400}))
        await expect(new OciNoSqlAdapter(next.client).create({values: {name: 'users', ddlStatement: 'bad'}})).rejects.toThrow('Invalid DDL')
    })
    test('missing and deleted tables return null', async () => {
        const {client} = setup(() => Response.json({}, {status: 404}));expect(await new OciNoSqlAdapter(client).get(table.id)).toBeNull()
        const next = setup(() => Response.json({...table, lifecycleState: 'DELETED'}));expect(await new OciNoSqlAdapter(next.client).get(table.id)).toBeNull()
    })
    test('invalid ids and limits are rejected without a write', async () => {
        const {client, calls} = setup(() => Response.json({}));const api = new OciNoSqlAdapter(client)
        await expect(api.get('bad')).rejects.toBeInstanceOf(ValidationError)
        await expect(api.create({values: {name: 'users', ddlStatement: table.ddlStatement, readUnits: 0}})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })
})

test('rejects wrong JSON capacity types without sending a create request', async () => {
    for (const field of ['readUnits', 'writeUnits', 'storageInGBs']) {
        for (const value of [true, false, [2], {}, null, '1.5', 'not-a-number']) {
            const {client, calls} = setup(() => Response.json({}))
            await expect(new OciNoSqlAdapter(client).create({values: {name: 'users', ddlStatement: table.ddlStatement, [field]: value}})).rejects.toBeInstanceOf(ValidationError)
            expect(calls).toHaveLength(0)
        }
    }
})
