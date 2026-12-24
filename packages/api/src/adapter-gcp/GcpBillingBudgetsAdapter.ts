import {NotFoundError, RuntimeError, ValidationError} from '../cloud-spi/errors'
import {
    GCP_BUDGET_AMOUNT_MESSAGE,
    GCP_BUDGET_AMOUNT_PATTERN,
    GCP_BUDGET_AMOUNT_TYPES,
    GCP_BUDGET_NAME_MAX_LENGTH,
    GCP_BUDGET_PERIODS,
    gcpBudgetsSchema,
} from '../cloud-spi/budgetsSchema'
import {GCP_PROJECT_ID_PATTERN} from '../cloud-spi/organizationsSchema'
import type {
    CloudResource,
    CloudServiceAdapter,
    CreateResourceInput,
    ResourceQuery,
    ServiceSchema,
} from '../cloud-spi/types'
import {gcp, gcpBillingAccount, type GcpRuntimeClient} from '../gcp'

/**
 * Cloud Billing budgets of one billing account on the Floci-GCP runtime, verified against
 * `floci/floci-gcp` (docs/services/billing-budgets.md on main):
 *
 *   list    GET    /v1/billingAccounts/{account}/budgets?pageSize=&pageToken=   -> `{}` when there are none
 *   get     GET    .../budgets/{id}                                              -> 404 when missing
 *   create  POST   .../budgets                                                   -> the Budget, with a generated id
 *   delete  DELETE .../budgets/{id}                                              -> `{}`, also for a budget that does not exist
 *
 * The delete answers 200 for any id, so it reads the budget first and reports a missing one.
 * The runtime tracks no spend and the API returns no creation time, so neither is shown.
 */
const PAGE_SIZE = 100
const MAX_PAGES = 100
const BUDGET_ID = /^[A-Za-z0-9_-]{1,100}$/
/** Floci-GCP's billing account is in USD, and a budget must use its account's currency. */
const CURRENCY = 'USD'

interface Money {
    currencyCode?: string
    units?: string
    nanos?: number
}

interface ThresholdRule {
    thresholdPercent?: number
    spendBasis?: string
}

interface GcpBudget {
    name?: string
    displayName?: string
    budgetFilter?: {
        projects?: string[]
        calendarPeriod?: string
        customPeriod?: unknown
        creditTypesTreatment?: string
    }
    amount?: {specifiedAmount?: Money; lastPeriodAmount?: unknown}
    thresholdRules?: ThresholdRule[]
    notificationsRule?: {pubsubTopic?: string}
    etag?: string
}

interface GcpBudgetList {
    budgets?: GcpBudget[]
    nextPageToken?: string
}

export class GcpBillingBudgetsAdapter implements CloudServiceAdapter {
    readonly cloud = 'gcp' as const
    readonly service = 'budgets' as const

    constructor(
        private readonly client: GcpRuntimeClient = gcp,
        private readonly billingAccount: string = gcpBillingAccount(),
    ) {}

    schema(): ServiceSchema {
        return gcpBudgetsSchema()
    }

    async list(query: ResourceQuery = {}): Promise<CloudResource[]> {
        const resources = (await this.listAll()).map((budget) => this.toResource(budget))
        const search = query.search?.trim().toLowerCase()
        return search
            ? resources.filter((resource) => [resource.name, resource.id].some((text) => text.toLowerCase().includes(search)))
            : resources
    }

    async get(id: string): Promise<CloudResource | null> {
        const budget = await this.read(id)
        return budget ? this.toResource(budget) : null
    }

    async create(input: CreateResourceInput): Promise<CloudResource> {
        const displayName = requiredString(input.values.displayName, 'displayName')
        if (displayName.length > GCP_BUDGET_NAME_MAX_LENGTH) {
            throw new ValidationError(`displayName is too long. Use up to ${GCP_BUDGET_NAME_MAX_LENGTH} characters.`)
        }
        const amountType = optionalString(input.values.amountType, 'amountType') ?? 'specified'
        if (!(GCP_BUDGET_AMOUNT_TYPES as readonly string[]).includes(amountType)) {
            throw new ValidationError(`amountType must be one of ${GCP_BUDGET_AMOUNT_TYPES.join(', ')}`)
        }
        const calendarPeriod = optionalString(input.values.calendarPeriod, 'calendarPeriod') ?? 'MONTH'
        if (!(GCP_BUDGET_PERIODS as readonly string[]).includes(calendarPeriod)) {
            throw new ValidationError(`calendarPeriod must be one of ${GCP_BUDGET_PERIODS.join(', ')}`)
        }
        const amount = amountType === 'specified'
            ? {specifiedAmount: parseAmount(input.values.amount)}
            : {lastPeriodAmount: {}}
        const thresholds = parseThresholds(input.values.thresholds)
        const projects = parseProjects(input.values.projects)

        const created = await this.client.json<GcpBudget>(this.budgetsPath(), {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({
                displayName,
                amount,
                budgetFilter: {calendarPeriod, ...(projects.length ? {projects} : {})},
                ...(thresholds.length ? {thresholdRules: thresholds} : {}),
            }),
        })
        if (!created?.name) throw new RuntimeError('GCP runtime did not return the created budget')
        return this.toResource(created)
    }

    async delete(id: string): Promise<void> {
        const budgetId = requiredString(id, 'id')
        // The runtime answers `{}` for a budget that does not exist, which would read as a success.
        if (!(await this.read(budgetId))) throw new NotFoundError(`Budget ${budgetId} not found`)

        await this.client.fetch(`${this.budgetsPath()}/${encodeURIComponent(budgetId)}`, {method: 'DELETE'})
    }

    private async read(id: string): Promise<GcpBudget | null> {
        const budgetId = id.trim()
        if (!BUDGET_ID.test(budgetId)) return null
        return this.client.json<GcpBudget>(
            `${this.budgetsPath()}/${encodeURIComponent(budgetId)}`,
            {method: 'GET'},
            {emptyOnNotFound: true},
        )
    }

    private async listAll(): Promise<GcpBudget[]> {
        const budgets: GcpBudget[] = []
        const seen = new Set<string>()
        let pageToken: string | undefined
        for (let page = 0; page < MAX_PAGES; page += 1) {
            const params = new URLSearchParams({pageSize: String(PAGE_SIZE)})
            if (pageToken) params.set('pageToken', pageToken)
            const body: GcpBudgetList | null = await this.client.json<GcpBudgetList>(`${this.budgetsPath()}?${params.toString()}`)
            budgets.push(...(body?.budgets ?? []))
            pageToken = body?.nextPageToken
            if (!pageToken) return budgets
            if (seen.has(pageToken)) throw new RuntimeError('GCP runtime returned a pagination loop')
            seen.add(pageToken)
        }
        throw new RuntimeError('GCP runtime returned too many pages of budgets')
    }

    private budgetsPath(): string {
        return `/v1/billingAccounts/${encodeURIComponent(this.billingAccount)}/budgets`
    }

    private toResource(budget: GcpBudget): CloudResource {
        const path = budget.name ?? ''
        const id = path.split('/').pop() ?? ''
        const rules = budget.thresholdRules ?? []
        const projects = (budget.budgetFilter?.projects ?? []).map((project) => project.replace(/^projects\//, ''))
        return {
            id,
            name: budget.displayName || id,
            cloud: 'gcp',
            service: 'budgets',
            type: 'budget',
            region: null,
            // The API returns no creation time, and inventing one would be fake data.
            createdAt: null,
            metadata: {
                provider: 'gcp',
                billingAccount: this.billingAccount,
                resourcePath: path,
                amount: describeAmount(budget.amount),
                period: budget.budgetFilter?.customPeriod ? 'CUSTOM' : budget.budgetFilter?.calendarPeriod,
                thresholds: rules.length ? rules.map(describeThreshold).join(', ') : undefined,
                thresholdRules: rules.length ? rules.map(describeThresholdRule) : undefined,
                projects: projects.length ? projects : undefined,
                creditTypesTreatment: budget.budgetFilter?.creditTypesTreatment,
                pubsubTopic: budget.notificationsRule?.pubsubTopic,
                etag: budget.etag,
            },
        }
    }
}

function describeAmount(amount: GcpBudget['amount']): string {
    if (amount?.specifiedAmount) {
        const {currencyCode, units, nanos} = amount.specifiedAmount
        // The stored digits are kept as they are, two at least, so 0.001 does not read as zero.
        const fraction = nanos ? String(nanos).padStart(9, '0').replace(/0+$/, '').padEnd(2, '0') : ''
        return `${currencyCode ?? CURRENCY} ${units ?? '0'}${fraction ? `.${fraction}` : ''}`
    }
    return amount?.lastPeriodAmount ? 'Last period spend' : '-'
}

function percent(rule: ThresholdRule): string {
    return `${Number(((rule.thresholdPercent ?? 0) * 100).toFixed(4))}%`
}

function describeThreshold(rule: ThresholdRule): string {
    return rule.spendBasis === 'FORECASTED_SPEND' ? `${percent(rule)} forecast` : percent(rule)
}

function describeThresholdRule(rule: ThresholdRule): string {
    return `${percent(rule)} of ${rule.spendBasis === 'FORECASTED_SPEND' ? 'forecasted' : 'current'} spend`
}

function parseAmount(value: unknown): Money {
    const text = requiredString(value, 'amount')
    if (!new RegExp(GCP_BUDGET_AMOUNT_PATTERN).test(text)) throw new ValidationError(`amount is invalid. ${GCP_BUDGET_AMOUNT_MESSAGE}`)
    const [units, fraction = ''] = text.split('.')
    const nanos = Number(fraction.padEnd(9, '0'))
    return {currencyCode: CURRENCY, units: String(Number(units)), ...(nanos ? {nanos} : {})}
}

function parseThresholds(value: unknown): ThresholdRule[] {
    const entries = splitList(value, 'thresholds')
    return entries.map((entry) => {
        if (!/^[0-9]{1,4}(\.[0-9]{1,4})?$/.test(entry)) {
            throw new ValidationError(`threshold "${entry}" is invalid. Use percentages such as 50, 90 or 100.`)
        }
        return {thresholdPercent: Number((Number(entry) / 100).toFixed(6))}
    })
}

function parseProjects(value: unknown): string[] {
    return splitList(value, 'projects').map((entry) => {
        const project = entry.replace(/^projects\//, '')
        if (!new RegExp(GCP_PROJECT_ID_PATTERN).test(project)) throw new ValidationError(`project "${entry}" is not a valid project ID`)
        return `projects/${project}`
    })
}

function splitList(value: unknown, field: string): string[] {
    if (value === undefined || value === null || value === '') return []
    if (typeof value !== 'string') throw new ValidationError(`${field} must be text separated by commas`)
    return [...new Set(value.split(/[\s,]+/).filter(Boolean))]
}

function requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new ValidationError(`${field} is required`)
    return value.trim()
}

function optionalString(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null || value === '') return undefined
    return requiredString(value, field)
}
