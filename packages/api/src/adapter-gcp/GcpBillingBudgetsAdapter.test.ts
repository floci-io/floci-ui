import {afterEach, describe, expect, test} from 'bun:test'
import {GcpBillingBudgetsAdapter} from './GcpBillingBudgetsAdapter'
import {GcpRestRuntimeClient} from '../gcp'
import {NotFoundError, ValidationError} from '../cloud-spi/errors'

const originalFetch = globalThis.fetch
const ENDPOINT = 'http://localhost:4588'
const ACCOUNT = '000000-000000-000000'
const BUDGETS = `/v1/billingAccounts/${ACCOUNT}/budgets`
const ID = 'f5e14020-2a9e-460c-9e86-5f5486121645'

afterEach(() => {
    globalThis.fetch = originalFetch
})

function adapter(): GcpBillingBudgetsAdapter {
    return new GcpBillingBudgetsAdapter(new GcpRestRuntimeClient(ENDPOINT, 'floci-local', 'us-central1'), ACCOUNT)
}

function stubFetch(handler: (url: URL, init?: RequestInit) => Response) {
    const calls: Array<{url: URL; init?: RequestInit}> = []
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const parsed = new URL(String(url))
        calls.push({url: parsed, init})
        return handler(parsed, init)
    }) as unknown as typeof fetch
    return calls
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status})
const notFound = () => json({error: {code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND'}}, 404)

/** Shape captured from floci/floci-gcp. */
function budget(id: string, extra: Record<string, unknown> = {}) {
    return {
        name: `billingAccounts/${ACCOUNT}/budgets/${id}`,
        displayName: 'Monthly cap',
        budgetFilter: {projects: ['projects/floci-local'], creditTypesTreatment: 'INCLUDE_ALL_CREDITS', calendarPeriod: 'MONTH'},
        amount: {specifiedAmount: {currencyCode: 'USD', units: '100'}},
        thresholdRules: [
            {thresholdPercent: 0.5, spendBasis: 'CURRENT_SPEND'},
            {thresholdPercent: 0.9, spendBasis: 'FORECASTED_SPEND'},
        ],
        notificationsRule: {pubsubTopic: 'projects/floci-local/topics/alerts', schemaVersion: '1.0'},
        etag: '1798118223419000',
        ...extra,
    }
}

describe('GcpBillingBudgetsAdapter', () => {
    test('identifies itself as the GCP budgets adapter', () => {
        const instance = adapter()
        expect(instance.cloud).toBe('gcp')
        expect(instance.service).toBe('budgets')
        expect(instance.schema().displayName).toBe('Billing Budgets')
        expect(instance.schema().notice).toContain('does not track spend')
    })

    test('lists budgets with amount, period, thresholds and projects, and no spend or creation time', async () => {
        stubFetch(() => json({budgets: [budget(ID)]}))
        const [resource] = await adapter().list()

        expect(resource).toMatchObject({id: ID, name: 'Monthly cap', type: 'budget', service: 'budgets', createdAt: null})
        expect(resource?.metadata).toMatchObject({
            amount: 'USD 100',
            period: 'MONTH',
            thresholds: '50%, 90% forecast',
            thresholdRules: ['50% of current spend', '90% of forecasted spend'],
            projects: ['floci-local'],
            billingAccount: ACCOUNT,
            pubsubTopic: 'projects/floci-local/topics/alerts',
        })
        expect(JSON.stringify(resource)).not.toMatch(/spent|actualSpend|costAmount/i)
    })

    test('lists nothing as an empty array when the runtime answers {}', async () => {
        const calls = stubFetch(() => json({}))
        expect(await adapter().list()).toEqual([])
        expect(calls[0]?.url.pathname).toBe(BUDGETS)
    })

    test('describes a last period budget, nanos and an absent filter', async () => {
        stubFetch(() => json({budgets: [
            budget('a1', {displayName: 'Last', amount: {lastPeriodAmount: {}}, thresholdRules: undefined, budgetFilter: {calendarPeriod: 'QUARTER'}}),
            budget('b2', {displayName: 'Nanos', amount: {specifiedAmount: {currencyCode: 'USD', units: '12', nanos: 500000000}}}),
        ]}))
        const [last, nanos] = await adapter().list()

        expect(last?.metadata).toMatchObject({amount: 'Last period spend', period: 'QUARTER'})
        expect(last?.metadata.thresholds).toBeUndefined()
        expect(last?.metadata.projects).toBeUndefined()
        expect(nanos?.metadata.amount).toBe('USD 12.50')
    })

    test('keeps every stored fractional digit, so a sub cent budget does not read as zero', async () => {
        const money = (units: string, nanos?: number) => ({specifiedAmount: {currencyCode: 'USD', units, ...(nanos ? {nanos} : {})}})
        stubFetch(() => json({budgets: [
            budget('a1', {amount: money('0', 1000000)}),
            budget('b2', {amount: money('12', 1000000)}),
            budget('c3', {amount: money('7', 123456789)}),
            budget('d4', {amount: money('1000000000000')}),
        ]}))
        const amounts = (await adapter().list()).map((resource) => resource.metadata.amount)
        expect(amounts).toEqual(['USD 0.001', 'USD 12.001', 'USD 7.123456789', 'USD 1000000000000'])
    })

    test('follows the next page token and refuses a loop', async () => {
        const calls = stubFetch((url) => url.searchParams.get('pageToken') === 'MQ=='
            ? json({budgets: [budget('second')]})
            : json({budgets: [budget('first')], nextPageToken: 'MQ=='}))
        expect((await adapter().list()).map((resource) => resource.id)).toEqual(['first', 'second'])
        expect(calls).toHaveLength(2)

        stubFetch(() => json({budgets: [budget('loop')], nextPageToken: 'same'}))
        await expect(adapter().list()).rejects.toThrow('pagination loop')
    })

    test('searches by name and id', async () => {
        stubFetch(() => json({budgets: [budget('aaa111', {displayName: 'Marketing'}), budget('bbb222', {displayName: 'Platform'})]}))
        expect((await adapter().list({search: 'market'})).map((resource) => resource.id)).toEqual(['aaa111'])
        expect((await adapter().list({search: 'bbb'})).map((resource) => resource.id)).toEqual(['bbb222'])
    })

    test('inspects a budget and reports a missing one as null', async () => {
        stubFetch((url) => url.pathname.endsWith(ID) ? json(budget(ID)) : notFound())
        expect((await adapter().get(ID))?.metadata.etag).toBe('1798118223419000')
        expect(await adapter().get('00000000-0000-0000-0000-000000000000')).toBeNull()

        const untouched = stubFetch(() => json({}))
        expect(await adapter().get('../etc')).toBeNull()
        expect(untouched).toHaveLength(0)
    })

    test('creates a budget with the amount split into units and nanos, fractions and project paths', async () => {
        const calls = stubFetch(() => json(budget(ID, {amount: {specifiedAmount: {currencyCode: 'USD', units: '250', nanos: 500000000}}})))
        const resource = await adapter().create({values: {
            displayName: 'Monthly cap',
            amountType: 'specified',
            amount: '250.50',
            calendarPeriod: 'MONTH',
            thresholds: '50, 90 , 100',
            projects: 'floci-local, projects/other-proj',
        }})

        expect(resource.id).toBe(ID)
        const request = calls[0]
        expect(request?.url.pathname).toBe(BUDGETS)
        expect(request?.init?.method).toBe('POST')
        expect(JSON.parse(String(request?.init?.body))).toEqual({
            displayName: 'Monthly cap',
            amount: {specifiedAmount: {currencyCode: 'USD', units: '250', nanos: 500000000}},
            budgetFilter: {calendarPeriod: 'MONTH', projects: ['projects/floci-local', 'projects/other-proj']},
            thresholdRules: [{thresholdPercent: 0.5}, {thresholdPercent: 0.9}, {thresholdPercent: 1}],
        })
    })

    test('creates a last period budget with only a name', async () => {
        const calls = stubFetch(() => json(budget(ID, {amount: {lastPeriodAmount: {}}})))
        await adapter().create({values: {displayName: 'Last', amountType: 'lastPeriod', amount: '', thresholds: '', projects: ''}})
        expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
            displayName: 'Last',
            amount: {lastPeriodAmount: {}},
            budgetFilter: {calendarPeriod: 'MONTH'},
        })
    })

    test('validates the input before calling the runtime', async () => {
        const calls = stubFetch(() => json({}))
        const create = (values: Record<string, unknown>) => adapter().create({values})
        const ok = {displayName: 'Cap', amount: '10'}

        await expect(create({})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, displayName: 'a'.repeat(61)})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({displayName: 'Cap'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, amount: 'ten'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, amount: '-5'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, amountType: 'forecast'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, calendarPeriod: 'WEEK'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, thresholds: '50, high'})).rejects.toBeInstanceOf(ValidationError)
        await expect(create({...ok, projects: 'BAD'})).rejects.toBeInstanceOf(ValidationError)
        expect(calls).toHaveLength(0)
    })

    test('deletes an existing budget', async () => {
        const calls = stubFetch((url, init) => init?.method === 'DELETE' ? json({}) : json(budget(ID)))
        await adapter().delete(ID)

        const request = calls.find((call) => call.init?.method === 'DELETE')
        expect(request?.url.pathname).toBe(`${BUDGETS}/${ID}`)
    })

    test('reports a delete of a budget that does not exist instead of the runtime 200', async () => {
        const calls = stubFetch((url, init) => init?.method === 'DELETE' ? json({}) : notFound())
        await expect(adapter().delete('00000000-0000-0000-0000-000000000000')).rejects.toBeInstanceOf(NotFoundError)
        expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(false)
    })
})
