import {
    ExportKeyCommand,
    ImportKeyCommand,
    type Key,
    type PaymentCryptographyClient,
} from '@aws-sdk/client-payment-cryptography'
import {RuntimeError, ValidationError} from '../cloud-spi/errors'
import type {ExportedKeyMaterial, ExportedKeyMaterialFormat} from '../cloud-spi/types'

export type {ExportedKeyMaterial}

/**
 * The block a key comes in under, in the form the reference writes it in.
 *
 * <p>A block that came out of a tool or out of a textarea carries the line
 * breaks it was wrapped at, and the reference has no room for them, so the
 * whitespace is taken off here rather than refused there.
 *
 * <p>The form of a block is the service's own rule: a block travels in the
 * characters the reference names it with, and a rule written here would refuse
 * blocks the service takes. Only the emptiness of the block is told apart here,
 * and the service says whether it accepts the rest.
 */
function canonicalBlock(block: string): string {
    const canonical = stripWhitespace(block)
    if (!canonical) throw new ValidationError('the wrapped key block is empty')
    return canonical
}

/**
 * The whitespace of a block, which the reference writes none of.
 *
 * <p>Both halves of the exchange take it off, so the material the console
 * shows is the material its own import form takes.
 */
function stripWhitespace(block: string): string {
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
    // The request asked for a TR-31 block, so the material is in that form
    // whether or not the service says so.
    const format: ExportedKeyMaterialFormat = 'TR31_KEY_BLOCK'
    return {
        keyMaterial: material,
        format,
        // The wrapping key is known: it is the one that was asked for.
        wrappingKeyArn: wrapped?.WrappingKeyArn ?? wrappingKeyArn,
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
): Promise<Key | null> {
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
    // The answer carries the key the service made, so the console does not read
    // it again: a read that fails after the key was made would turn a made key
    // into a failed import.
    return res.Key ?? null
}
