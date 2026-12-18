import {describe, expect, test} from 'bun:test'
import {gcpCloudTasksSchema} from './tasksSchema'

function pattern(name: string): RegExp {
    const field = gcpCloudTasksSchema().fields.find((item) => item.name === name)
    return new RegExp(field?.validation?.pattern ?? '', 'v')
}

describe('Cloud Tasks queue form', () => {
    test('the dispatch rate stops at 500 and refuses zero', () => {
        const rate = pattern('maxDispatchesPerSecond')

        for (const accepted of ['1', '10', '499', '500', '0.5', '12.25', '499.9']) expect(rate.test(accepted)).toBe(true)
        for (const refused of ['0', '0.0', '501', '999', '1000', '-1', 'abc', '.5']) expect(rate.test(refused)).toBe(false)
    })

    test('the concurrency stops at 5000 and refuses zero', () => {
        const concurrent = pattern('maxConcurrentDispatches')

        for (const accepted of ['1', '99', '100', '4999', '5000']) expect(concurrent.test(accepted)).toBe(true)
        for (const refused of ['0', '5001', '9999', '10000', '1.5']) expect(concurrent.test(refused)).toBe(false)
    })
})
