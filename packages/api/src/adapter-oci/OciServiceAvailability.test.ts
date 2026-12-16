import {describe, expect, test} from 'bun:test'
import {OciServiceAvailability} from './OciServiceAvailability'
import type {OciRuntimeClient} from '../oci'

function support(services: Record<string, unknown>) {
    const client = {fetch: async () => Response.json({status: 'UP', services})} as unknown as OciRuntimeClient
    return new OciServiceAvailability(client, 'compute', 'Compute')
}
describe('OCI service availability', () => {
    test('requires a running service, not just its presence', async () => {
        expect(await support({compute: 'running'}).resolve()).toEqual({})
        for (const services of [{}, {compute: 'stopped'}, {compute: 'disabled'}, {compute: false}]) {
            expect(await support(services).resolve()).toMatchObject({availability: 'coming_soon', reason: expect.stringContaining('Enable the service or upgrade')})
        }
    })
    test('leaves connectivity errors to the runtime probe', async () => {
        const client = {fetch: async () => { throw new Error('offline') }} as unknown as OciRuntimeClient
        expect(await new OciServiceAvailability(client, 'nosql', 'NoSQL').resolve()).toEqual({})
    })
})
