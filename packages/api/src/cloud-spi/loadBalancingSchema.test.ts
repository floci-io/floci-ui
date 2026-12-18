import {describe, expect, test} from 'bun:test'
import {ociLoadBalancingSchema} from './loadBalancingSchema'

describe('OCI load balancer form', () => {
    test('the bandwidth pattern accepts 10 to 8000 and nothing outside it', () => {
        const field = ociLoadBalancingSchema().fields.find((item) => item.name === 'maximumBandwidthInMbps')
        const pattern = new RegExp(field?.validation?.pattern ?? '')

        for (const accepted of ['10', '100', '999', '1000', '7999', '8000']) expect(pattern.test(accepted)).toBe(true)
        for (const refused of ['0', '5', '8001', '9999', '10000', '01', '1.5']) expect(pattern.test(refused)).toBe(false)
    })
})
