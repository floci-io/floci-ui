import {describe, expect, test} from 'bun:test'
import {awsServerlessSchema, gcpServerlessSchema} from './serverlessSchema'
import type {ServiceSchema} from './types'

const runtimeFilter = (schema: ServiceSchema) => schema.filters?.find((filter) => filter.name === 'runtime')
const createRuntimes = (schema: ServiceSchema) =>
    (schema.fields.find((field) => field.name === 'runtime')?.options ?? []).map((option) => option.value)

describe.each([
    ['AWS Lambda', awsServerlessSchema()],
    ['GCP Cloud Functions', gcpServerlessSchema()],
] as const)('%s runtime filter', (_name, schema) => {
    test('is a choice of runtime families, not a second free-text box', () => {
        expect(runtimeFilter(schema)?.type).toBe('select')
    })

    test('offers a family for every runtime the create form offers', () => {
        // The adapters keep functions whose runtime contains the chosen value.
        const families = (runtimeFilter(schema)?.options ?? []).map((option) => option.value)
        for (const runtime of createRuntimes(schema)) {
            expect(families.some((family) => runtime.includes(family))).toBe(true)
        }
    })
})

describe('AWS Lambda inline code field', () => {
    const code = awsServerlessSchema().fields.find((field) => field.name === 'code')

    test('is a multi-line input, so pasted source keeps its lines', () => {
        expect(code?.type).toBe('textarea')
    })

    test('describes what the field does today', () => {
        expect(code?.description).toBe('Optional inline starter code.')
    })
})
