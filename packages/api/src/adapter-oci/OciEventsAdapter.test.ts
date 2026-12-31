import {afterEach, describe, expect, test} from 'bun:test'
import {OciEventsAdapter} from './OciEventsAdapter'
import {OciRestRuntimeClient} from '../oci'
import {ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = originalFetch
})

const compartment = 'ocid1.tenancy.oc1..test'
const topicId = 'ocid1.onstopic.oc1.iad.alerts'
const streamId = 'ocid1.stream.oc1.iad.events'
const functionId = 'ocid1.fnfunc.oc1.iad.handler'

const ruleSummary = {
    id: 'ocid1.eventrule.oc1.iad.rule1',
    displayName: 'bucket-uploads',
    description: 'Notify on new objects',
    lifecycleState: 'ACTIVE',
    condition: '{"eventType":["com.oraclecloud.objectstorage.createobject"]}',
    compartmentId: compartment,
    isEnabled: true,
    timeCreated: '2026-12-30T12:00:00.000Z',
    freeformTags: {env: 'dev'},
}

const fullRule = {
    ...ruleSummary,
    lifecycleMessage: '',
    actions: {
        actions: [
            {
                id: 'ocid1.eventaction.oc1.iad.act1',
                actionType: 'ONS',
                isEnabled: true,
                lifecycleState: 'ACTIVE',
                lifecycleMessage: '',
                topicId,
            },
        ],
    },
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
    return {calls, adapter: new OciEventsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1'))}
}

describe('OCI Events', () => {
    test('lists rules with an empty state and filters by state and search', async () => {
        const empty = setup(() => Response.json([]))
        expect(await empty.adapter.list()).toEqual([])

        const inactiveSummary = {
            ...ruleSummary,
            id: 'ocid1.eventrule.oc1.iad.rule2',
            displayName: 'paused-rule',
            lifecycleState: 'INACTIVE',
            isEnabled: false,
            condition: '{}',
        }
        const {adapter, calls} = setup((path) => {
            if (path.includes('lifecycleState=INACTIVE')) return Response.json([inactiveSummary])
            return Response.json([ruleSummary, inactiveSummary])
        })

        const rows = await adapter.list()
        expect(rows.map((row) => [row.name, row.status, row.metadata.isEnabled])).toEqual([
            ['bucket-uploads', 'ACTIVE', true],
            ['paused-rule', 'INACTIVE', false],
        ])
        expect(rows[0].metadata.condition).toBe(ruleSummary.condition)
        expect(rows[0].metadata.actions).toBeUndefined()
        expect(calls[0].path).toBe(`/20181201/rules?compartmentId=${encodeURIComponent(compartment)}`)

        const filtered = await adapter.list({filters: {state: 'INACTIVE'}})
        expect(filtered.map((row) => row.id)).toEqual([inactiveSummary.id])
        expect(calls[1].path).toContain('lifecycleState=INACTIVE')

        expect((await adapter.list({search: 'createobject'})).map((row) => row.id)).toEqual([ruleSummary.id])
        expect(await adapter.list({search: 'missing'})).toEqual([])
        await expect(adapter.list({filters: {state: 'DELETED'}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('inspects a rule with its condition and actions, and returns null when missing', async () => {
        const {adapter, calls} = setup(() => Response.json(fullRule))

        const resource = await adapter.get(fullRule.id)

        expect(calls[0].path).toBe(`/20181201/rules/${fullRule.id}`)
        expect(resource).toMatchObject({
            id: fullRule.id,
            name: 'bucket-uploads',
            type: 'rule',
            status: 'ACTIVE',
            metadata: {
                condition: fullRule.condition,
                isEnabled: true,
                actionCount: 1,
                actions: [
                    {
                        id: 'ocid1.eventaction.oc1.iad.act1',
                        actionType: 'ONS',
                        isEnabled: true,
                        lifecycleState: 'ACTIVE',
                        topicId,
                    },
                ],
            },
        })

        const missing = setup(() => Response.json({code: 'NotAuthorizedOrNotFound', message: 'not found'}, {status: 404}))
        expect(await missing.adapter.get(fullRule.id)).toBeNull()
        await expect(missing.adapter.get('nope')).rejects.toBeInstanceOf(ValidationError)
    })

    test('rejects non-eventrule OCI resource OCIDs without calling the runtime', async () => {
        const {adapter, calls} = setup(() => Response.json(fullRule))

        for (const wrongId of [topicId, streamId, functionId]) {
            await expect(adapter.get(wrongId)).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.update(wrongId, {values: {isEnabled: false}})).rejects.toBeInstanceOf(ValidationError)
            await expect(adapter.delete(wrongId)).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('creates rules with ONS, OSS and FAAS actions', async () => {
        const {adapter, calls} = setup(() => Response.json(fullRule))

        const created = await adapter.create({
            values: {
                name: ' bucket-uploads ',
                description: ' Notify on new objects ',
                condition: '{"eventType":["com.oraclecloud.objectstorage.createobject"]}',
                actionType: 'ONS',
                topicId: ` ${topicId} `,
            },
        })

        expect(calls[0].init.method).toBe('POST')
        expect(calls[0].path).toBe('/20181201/rules')
        expect(JSON.parse(String(calls[0].init.body))).toEqual({
            compartmentId: compartment,
            displayName: 'bucket-uploads',
            description: 'Notify on new objects',
            condition: '{"eventType":["com.oraclecloud.objectstorage.createobject"]}',
            isEnabled: true,
            actions: {
                actions: [{actionType: 'ONS', isEnabled: true, topicId}],
            },
        })
        expect(created).toMatchObject({id: fullRule.id, status: 'ACTIVE', metadata: {actionCount: 1}})

        await adapter.create({
            values: {
                name: 'stream-rule',
                condition: '{}',
                isEnabled: 'false',
                actionType: 'OSS',
                streamId,
            },
        })
        expect(JSON.parse(String(calls[1].init.body))).toEqual({
            compartmentId: compartment,
            displayName: 'stream-rule',
            condition: '{}',
            isEnabled: false,
            actions: {
                actions: [{actionType: 'OSS', isEnabled: true, streamId}],
            },
        })

        await adapter.create({
            values: {
                name: 'fn-rule',
                condition: '{}',
                actionType: 'FAAS',
                functionId,
            },
        })
        expect(JSON.parse(String(calls[2].init.body))).toEqual({
            compartmentId: compartment,
            displayName: 'fn-rule',
            condition: '{}',
            isEnabled: true,
            actions: {
                actions: [{actionType: 'FAAS', isEnabled: true, functionId}],
            },
        })
    })

    test('preserves surrounding whitespace on a valid condition and leading NBSP on a malformed condition', async () => {
        const paddedCondition = '  {"eventType":["com.oraclecloud.objectstorage.createobject"]}  '
        const ok = setup(() => Response.json({...fullRule, condition: paddedCondition}))

        await ok.adapter.create({
            values: {
                name: 'padded-condition',
                condition: paddedCondition,
                actionType: 'ONS',
                topicId,
            },
        })
        expect(JSON.parse(String(ok.calls[0].init.body)).condition).toBe(paddedCondition)

        const nbspCondition = '\u00A0{}'
        const bad = setup(() =>
            Response.json({code: 'InvalidParameter', message: 'condition must be a JSON object'}, {status: 400}),
        )
        const err = await bad.adapter.create({
            values: {
                name: 'nbsp-condition',
                condition: nbspCondition,
                actionType: 'ONS',
                topicId,
            },
        }).catch((caught: unknown) => caught)

        expect(bad.calls).toHaveLength(1)
        expect(JSON.parse(String(bad.calls[0].init.body)).condition).toBe(nbspCondition)
        expect(err).toBeInstanceOf(ValidationError)
        expect((err as Error).message).toContain('InvalidParameter: condition must be a JSON object')
    })

    test('surfaces the runtime 400 when condition JSON is invalid', async () => {
        const {adapter, calls} = setup(() =>
            Response.json({code: 'InvalidParameter', message: 'condition must be a JSON object'}, {status: 400}),
        )

        const err = await adapter.create({
            values: {
                name: 'bad-condition',
                condition: '{not valid json',
                actionType: 'ONS',
                topicId,
            },
        }).catch((caught: unknown) => caught)

        expect(calls).toHaveLength(1)
        expect(err).toBeInstanceOf(ValidationError)
        expect((err as Error).message).toContain('InvalidParameter: condition must be a JSON object')
    })

    test('enables and disables a rule through update', async () => {
        const disabledRule = {...fullRule, isEnabled: false, lifecycleState: 'INACTIVE'}
        const {adapter, calls} = setup((_path, init) => {
            const payload = JSON.parse(String(init.body)) as {isEnabled: boolean}
            return Response.json(payload.isEnabled ? fullRule : disabledRule)
        })

        const disabled = await adapter.update(fullRule.id, {values: {isEnabled: 'false'}})
        expect(calls[0].init.method).toBe('PUT')
        expect(calls[0].path).toBe(`/20181201/rules/${fullRule.id}`)
        expect(JSON.parse(String(calls[0].init.body))).toEqual({isEnabled: false})
        expect(disabled).toMatchObject({status: 'INACTIVE', metadata: {isEnabled: false}})

        const enabled = await adapter.update(fullRule.id, {values: {isEnabled: true}})
        expect(JSON.parse(String(calls[1].init.body))).toEqual({isEnabled: true})
        expect(enabled).toMatchObject({status: 'ACTIVE', metadata: {isEnabled: true}})

        await expect(adapter.update(fullRule.id, {values: {isEnabled: 'maybe'}})).rejects.toBeInstanceOf(ValidationError)
        await expect(adapter.update('not-an-ocid', {values: {isEnabled: true}})).rejects.toBeInstanceOf(ValidationError)
    })

    test('deletes a rule by its OCID', async () => {
        const {adapter, calls} = setup(() => new Response(null, {status: 204}))

        await adapter.delete(fullRule.id)

        expect(calls).toHaveLength(1)
        expect(calls[0].init.method).toBe('DELETE')
        expect(calls[0].path).toBe(`/20181201/rules/${fullRule.id}`)
        await expect(adapter.delete('bad-id')).rejects.toBeInstanceOf(ValidationError)
    })

    test('rejects missing required fields before sending a request', async () => {
        const {adapter, calls} = setup(() => Response.json(fullRule))
        const invalid = [
            {condition: '{}', actionType: 'ONS', topicId},
            {name: 'a'.repeat(256), condition: '{}', actionType: 'ONS', topicId},
            {name: 'missing-cond', actionType: 'ONS', topicId},
            {name: 'blank-cond', condition: '   ', actionType: 'ONS', topicId},
            {name: 'non-string-cond', condition: {}, actionType: 'ONS', topicId},
            {name: 'bad-action', condition: '{}', actionType: 'SQS', topicId},
            {name: 'missing-topic', condition: '{}', actionType: 'ONS'},
            {name: 'missing-stream', condition: '{}', actionType: 'OSS'},
            {name: 'missing-fn', condition: '{}', actionType: 'FAAS'},
            {name: 'bad-enabled', condition: '{}', isEnabled: 'yes', actionType: 'ONS', topicId},
        ]

        for (const values of invalid) {
            await expect(adapter.create({values})).rejects.toBeInstanceOf(ValidationError)
        }
        expect(calls).toHaveLength(0)
    })

    test('reports coming_soon when Floci-OCI health does not list events as running', async () => {
        const {adapter} = setup(() => Response.json({services: {notifications: 'running'}}))
        const override = await adapter.resolveDescriptorOverride()
        expect(override.availability).toBe('coming_soon')
        expect(override.reason).toContain('Events')

        const running = setup(() => Response.json({services: {events: 'running'}}))
        expect(await running.adapter.resolveDescriptorOverride()).toEqual({})
    })

    test('the schema advertises what the adapter performs', () => {
        const schema = new OciEventsAdapter(new OciRestRuntimeClient('http://runtime', compartment, 'us-ashburn-1')).schema()
        expect(schema.actions).toEqual(['list', 'create', 'update', 'delete', 'inspect'])
        expect(schema.capabilities?.resourceActions?.map((action) => action.name)).toEqual(schema.actions)
        expect(schema.updateFields?.map((field) => field.name)).toEqual(['isEnabled'])
        expect(schema.fields.find((field) => field.name === 'actionType')?.description).toContain('must be running')
    })
})
