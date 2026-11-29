import {describe, expect, test} from 'bun:test'
import {isNotFound, isNotImplemented, namesMissingResource} from './paymentCryptographyErrors'

describe('the refusal that says a resource is not there', () => {
    test('the name the reference answers with', () => {
        // Payment Cryptography answers a missing key with
        // `ResourceNotFoundException` and HTTP **400**, the way KMS does, so the
        // name is the signal.
        expect(isNotFound({name: 'ResourceNotFoundException'})).toBe(true)
        expect(isNotFound(Object.assign(new Error('The key was not found.'), {name: 'ResourceNotFoundException'}))).toBe(true)
    })

    test('the status the runtime answers with, when the name says nothing', () => {
        expect(isNotFound({$metadata: {httpStatusCode: 404}})).toBe(true)
    })

    test('a refusal that is not about a missing resource', () => {
        expect(isNotFound({name: 'AccessDeniedException'})).toBe(false)
        expect(isNotFound({name: 'ThrottlingException'})).toBe(false)
        expect(isNotFound({$metadata: {httpStatusCode: 400}})).toBe(false)
        expect(isNotFound({})).toBe(false)
    })

    test('something that is not an object at all', () => {
        expect(isNotFound(null)).toBe(false)
        expect(isNotFound(undefined)).toBe(false)
        expect(isNotFound('The key was not found.')).toBe(false)
        expect(isNotFound(404)).toBe(false)
    })

    test('a refusal that names itself is not a missing resource whatever status it carries', () => {
        // The name is the signal: a read that was refused does not empty the
        // inspector, and a read that was throttled does not either.
        expect(isNotFound({name: 'AccessDeniedException', $metadata: {httpStatusCode: 404}})).toBe(false)
        expect(isNotFound({name: 'ThrottlingException', $metadata: {httpStatusCode: 404}})).toBe(false)
    })
})

describe('the refusal that says the runtime does not serve the operation', () => {
    test('the name the reference answers with', () => {
        expect(isNotImplemented({name: 'UnknownOperationException'})).toBe(true)
        expect(isNotImplemented({name: 'NotImplemented'})).toBe(true)
        expect(isNotImplemented({name: 'UnsupportedOperation'})).toBe(true)
        expect(isNotImplemented({name: 'UnsupportedOperationException'})).toBe(true)
    })

    test('the status the runtime answers with, when the name says nothing', () => {
        expect(isNotImplemented({$metadata: {httpStatusCode: 501}})).toBe(true)
    })

    test('a refusal that is not about a missing operation', () => {
        expect(isNotImplemented({name: 'AccessDeniedException'})).toBe(false)
        expect(isNotImplemented({name: 'ResourceNotFoundException'})).toBe(false)
        expect(isNotImplemented({$metadata: {httpStatusCode: 404}})).toBe(false)
        expect(isNotImplemented({})).toBe(false)
    })

    test('a refusal that names itself is not a missing operation whatever status it carries', () => {
        expect(isNotImplemented({name: 'AccessDeniedException', $metadata: {httpStatusCode: 501}})).toBe(false)
    })

    test('something that is not an object at all', () => {
        expect(isNotImplemented(null)).toBe(false)
        expect(isNotImplemented(undefined)).toBe(false)
        expect(isNotImplemented('Unknown operation')).toBe(false)
        expect(isNotImplemented(501)).toBe(false)
    })
})

describe('the two refusals tell each other apart', () => {
    test('the runtime that does not serve the operation is not a missing resource', () => {
        // The runtime answers 404, the status a missing key carries, so the two
        // answers must not depend on the order they are asked in.
        const unknown = {name: 'UnknownOperationException', $metadata: {httpStatusCode: 404}}

        expect(isNotImplemented(unknown)).toBe(true)
        expect(isNotFound(unknown)).toBe(false)
    })

    test('a missing resource is not a runtime without the operation', () => {
        const missing = {name: 'ResourceNotFoundException', $metadata: {httpStatusCode: 400}}

        expect(isNotFound(missing)).toBe(true)
        expect(isNotImplemented(missing)).toBe(false)
    })

    test('a refusal that names the missing resource names it, whatever the status', () => {
        expect(namesMissingResource({name: 'ResourceNotFoundException'})).toBe(true)
        expect(namesMissingResource({name: 'UnknownOperationException'})).toBe(false)
        expect(namesMissingResource({$metadata: {httpStatusCode: 404}})).toBe(false)
        expect(namesMissingResource(null)).toBe(false)
    })
})
