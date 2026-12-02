import {
    ExportKeyCommand,
    ImportKeyCommand,
    type PaymentCryptographyClient,
} from '@aws-sdk/client-payment-cryptography'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {ExportedKeyMaterial} from '../cloud-spi/types'

export type {ExportedKeyMaterial}

/**
 * The form a TR-31 block is written in: a version identifier and then the
 * block itself, one character per byte.
 *
 * <p>The block is not hexadecimal throughout: its header carries the usage and
 * the algorithm as the characters the reference names them with, so the block
 * is written in digits and letters rather than in digits and A to F. Only the
 * version identifier is written in hexadecimal, and it is the first two
 * characters of the block.
 *
 * <p>Nothing else is checked here: the length of a block is not a rule of the
 * reference, so a check that refused a block the service would have accepted
 * would blame the caller for the service's own format.
 */
const BLOCK_PATTERN = /^[0-9A-Fa-f]{2}[0-9A-Za-z]*$/

/**
 * The block a key comes in under, in the form the reference writes it in.
 *
 * <p>A block that came out of a tool or out of a textarea carries the line
 * breaks it was wrapped at, and the reference has no room for them, so the
 * whitespace is taken off here rather than refused there. What is left has to
 * be a block, so a slip of the keyboard is refused as one.
 */
export function canonicalBlock(block: string): string {
    const canonical = stripWhitespace(block)
    if (!canonical) throw new ValidationError('the wrapped key block is empty')
    if (!BLOCK_PATTERN.test(canonical)) {
        throw new ValidationError(
            'the wrapped key block must be a TR-31 key block: a version identifier and then the block itself',
        )
    }
    return canonical
}

/**
 * The whitespace of a block, which the reference writes none of.
 *
 * <p>Both halves of the exchange take it off, so the material the console
 * shows is the material its own import form takes.
 */
export function stripWhitespace(block: string): string {
    return block.replace(/\s+/g, '')
}

/**
 * A key leaves under a TR-31 block the service wraps with a key the account holds.
 *
 * <p>The caller is the one that has to make sure of the wrapping key: it has to
 * be a key encryption key that may wrap, and at least as strong as the key it
 * carries. The service refuses a weaker one, so that refusal comes from there.
 */
export async function exportKeyTr31(
    client: PaymentCryptographyClient,
    keyArn: string,
    wrappingKeyArn: string,
): Promise<ExportedKeyMaterial> {
    const res = await client.send(
        new ExportKeyCommand({
            ExportKeyIdentifier: keyArn,
            KeyMaterial: {Tr31KeyBlock: {WrappingKeyIdentifier: wrappingKeyArn}},
        }),
    )
    const wrapped = res.WrappedKey
    // The service answered without the material, so the export produced
    // nothing: an empty block would look like an export that worked. The
    // material is stripped of the whitespace it may be wrapped at before it is
    // judged, so a material that is nothing but whitespace is caught here too.
    const material = stripWhitespace(wrapped?.KeyMaterial ?? '')
    if (!material) {
        throw new RuntimeError('Payment Cryptography did not return the material the key left under')
    }
    // The material the console publishes is one its own import form takes, so
    // the two halves of the exchange agree on what a block is.
    if (!BLOCK_PATTERN.test(material)) {
        throw new RuntimeError('Payment Cryptography returned material that is not a TR-31 key block')
    }
    // The service publishes the form the material is in, and the payment
    // cryptography service publishes a block and not a cryptogram, so a form
    // that is not one of the two is not published to the console.
    const format = wrapped?.WrappedKeyMaterialFormat
    return {
        keyMaterial: material,
        format: format === 'TR31_KEY_BLOCK' || format === 'TR34_KEY_BLOCK' ? format : null,
        wrappingKeyArn: wrapped?.WrappingKeyArn ?? null,
        keyCheckValue: wrapped?.KeyCheckValue ?? null,
    }
}

/**
 * A key comes in under a TR-31 block a key the account holds wraps.
 *
 * <p>The block and the wrapping key are the two halves of the same exchange, so
 * the service refuses a pair that does not go together.
 */
export async function importKeyTr31(
    client: PaymentCryptographyClient,
    wrappingKeyArn: string,
    wrappedKeyBlock: string,
    enabled: boolean,
): Promise<string | null> {
    const res = await client.send(
        new ImportKeyCommand({
            KeyMaterial: {
                Tr31KeyBlock: {
                    WrappingKeyIdentifier: wrappingKeyArn,
                    WrappedKeyBlock: canonicalBlock(wrappedKeyBlock),
                },
            },
            Enabled: enabled,
        }),
    )
    return res.Key?.KeyArn ?? null
}
