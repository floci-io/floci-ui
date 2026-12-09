import {describe, expect, it} from 'vitest'
import {optionsFromRows} from './resourceOptions'
import type {CloudResource} from '@/types/resource'
const row = (id: string): CloudResource => ({id, name: 'events', cloud: 'azure', service: 'messaging', type: 'servicebus-topic', region: null, createdAt: null, metadata: {arm: true}})
describe('parent resource options', () => {
    it('distinguishes equal names with canonical IDs without changing submitted IDs', () => {
        expect(optionsFromRows({name: 'parent', label: 'Parent', type: 'select', required: true, optionsFrom: 'servicebus-topic'}, [row('rg/a/topics/events'), row('rg/b/topics/events')]).options).toEqual([
            {label: 'events · rg/a/topics/events', value: 'rg/a/topics/events'},
            {label: 'events · rg/b/topics/events', value: 'rg/b/topics/events'},
        ])
    })
    it('retains eligibility filtering and concise unique names', () => {
        expect(optionsFromRows({name: 'parent', label: 'Parent', type: 'select', required: true, optionsFrom: 'servicebus-topic', optionsState: 'arm'}, [row('one'), {...row('two'), metadata: {arm: false}}]).options).toEqual([{label: 'events', value: 'one'}])
    })
})
