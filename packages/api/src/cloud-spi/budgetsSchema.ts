import type {CapabilitySchema, FieldSchema, ResourceActionName, ServiceSchema, TableColumnSchema} from './types'

export const GCP_BUDGET_PERIODS = ['MONTH', 'QUARTER', 'YEAR'] as const
export const GCP_BUDGET_AMOUNT_TYPES = ['specified', 'lastPeriod'] as const
export const GCP_BUDGET_NAME_MAX_LENGTH = 60
/** A decimal with up to 9 fractional digits, the precision of the API's `nanos`. */
export const GCP_BUDGET_AMOUNT_PATTERN = '^[0-9]{1,12}(\\.[0-9]{1,9})?$'
export const GCP_BUDGET_AMOUNT_MESSAGE = 'Use a number such as 100 or 250.50.'

const gcpBudgetColumns: TableColumnSchema[] = [
    {name: 'name', label: 'Name'},
    {name: 'amount', label: 'Amount', path: 'metadata.amount'},
    {name: 'period', label: 'Period', path: 'metadata.period', format: 'badge'},
    {name: 'thresholds', label: 'Thresholds', path: 'metadata.thresholds', emptyText: '-'},
    {name: 'projects', label: 'Projects', path: 'metadata.projects', emptyText: 'All projects'},
    {name: 'id', label: 'Budget ID', format: 'code'},
]

const gcpBudgetFields: FieldSchema[] = [
    {
        name: 'displayName',
        label: 'Name',
        type: 'text',
        required: true,
        group: 'Required',
        description: 'Up to 60 characters.',
        validation: {minLength: 1, maxLength: GCP_BUDGET_NAME_MAX_LENGTH},
    },
    {
        name: 'amountType',
        label: 'Budget amount',
        type: 'select',
        required: true,
        defaultValue: 'specified',
        group: 'Required',
        options: [
            {label: 'Specified amount', value: 'specified'},
            {label: 'Last period spend', value: 'lastPeriod'},
        ],
    },
    {
        name: 'amount',
        label: 'Amount (USD)',
        type: 'text',
        required: false,
        requiredWhen: {field: 'amountType', equals: 'specified'},
        visibleWhen: {field: 'amountType', equals: 'specified'},
        group: 'Required',
        description: 'The budget currency is the billing account currency, USD.',
        validation: {pattern: GCP_BUDGET_AMOUNT_PATTERN, message: GCP_BUDGET_AMOUNT_MESSAGE},
    },
    {
        name: 'calendarPeriod',
        label: 'Period',
        type: 'select',
        required: true,
        defaultValue: 'MONTH',
        group: 'Optional',
        options: GCP_BUDGET_PERIODS.map((value) => ({label: value.charAt(0) + value.slice(1).toLowerCase(), value})),
    },
    {
        name: 'thresholds',
        label: 'Alert thresholds (%)',
        type: 'text',
        required: false,
        group: 'Optional',
        description: 'Percentages of the budget, separated by commas, such as 50, 90, 100.',
    },
    {
        name: 'projects',
        label: 'Projects',
        type: 'text',
        required: false,
        group: 'Optional',
        description: 'Project IDs separated by commas. Leave empty to cover every project of the billing account.',
    },
]

const gcpBudgetResourceActions: CapabilitySchema<ResourceActionName>[] = [
    {name: 'list', label: 'List budgets', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'create', label: 'Create budget', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'inspect', label: 'Inspect budget', enabled: true, status: 'available', runtimeRequired: true},
    {name: 'delete', label: 'Delete budget', enabled: true, status: 'available', runtimeRequired: true},
]

/**
 * Cloud Billing budgets of one billing account. The runtime tracks no spend, so a
 * budget never crosses a threshold and the view shows no spend figure at all.
 * Updating a budget and its Pub/Sub notifications are not offered.
 */
export function gcpBudgetsSchema(): ServiceSchema {
    return {
        cloud: 'gcp',
        service: 'budgets',
        displayName: 'Billing Budgets',
        resourceName: 'budgets',
        fields: gcpBudgetFields,
        actions: ['list', 'create', 'inspect', 'delete'],
        capabilities: {resourceActions: gcpBudgetResourceActions},
        filters: [{name: 'search', label: 'Search', type: 'text', required: false}],
        columns: gcpBudgetColumns,
        notice: 'The runtime does not track spend, so a budget never crosses a threshold and no alert is sent.',
    }
}
