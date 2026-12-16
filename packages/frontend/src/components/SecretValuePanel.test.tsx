import {act, render, screen} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {beforeEach, describe, expect, it, vi} from 'vitest'
import type {CloudResource} from '@/types/resource'
import {SecretValuePanel} from './SecretValuePanel'

vi.mock('@/api/cloudProxyClient', () => ({
  revealSecretValue: vi.fn(),
  setSecretValue: vi.fn(),
}))

import {revealSecretValue, setSecretValue} from '@/api/cloudProxyClient'

const secret: CloudResource = {
  cloud: 'aws', service: 'secrets', type: 'secret', id: 'db-password', name: 'db-password',
  region: null, createdAt: null, status: 'active', metadata: {},
}

function renderPanel(overrides: Partial<Parameters<typeof SecretValuePanel>[0]> = {}) {
  const onChanged = vi.fn()
  render(<SecretValuePanel cloud="aws" resource={secret} runtimeReachable canSet onChanged={onChanged} {...overrides} />)
  return {onChanged}
}

describe('SecretValuePanel', () => {
  beforeEach(() => vi.clearAllMocks())

  it('reads nothing until Reveal, and shows plain text with its version', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    renderPanel()
    expect(revealSecretValue).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))

    expect(await screen.findByTestId('secret-value')).toHaveTextContent('hunter2')
    expect(screen.getByText('Version: v-1')).toBeInTheDocument()
    expect(revealSecretValue).toHaveBeenCalledWith('aws', 'db-password', expect.any(AbortSignal))
  })

  it('drops the value on Hide', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await screen.findByTestId('secret-value')

    await userEvent.click(screen.getByRole('button', {name: 'Hide secret value'}))

    expect(screen.queryByText('hunter2')).not.toBeInTheDocument()
    expect(screen.getByRole('button', {name: 'Reveal secret value'})).toBeInTheDocument()
  })

  it('keeps a binary value read-only', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretBinaryBase64: 'AQL/', createdAt: null})
    renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))

    expect(await screen.findByText('Binary value (base64)')).toBeInTheDocument()
    expect(screen.getByTestId('secret-value')).toHaveTextContent('AQL/')
    expect(screen.queryByRole('button', {name: 'Edit value'})).not.toBeInTheDocument()
  })

  it('offers no edit when the service cannot set values', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    renderPanel({canSet: false})
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await screen.findByTestId('secret-value')

    expect(screen.queryByRole('button', {name: 'Edit value'})).not.toBeInTheDocument()
  })

  it('saves plain text as a new version and reports the change', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    vi.mocked(setSecretValue).mockResolvedValue({versionId: 'v-2'})
    const {onChanged} = renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Edit value'}))
    const editor = screen.getByRole('textbox', {name: 'Secret value'})
    await userEvent.clear(editor)
    await userEvent.type(editor, 'hunter3')
    await userEvent.click(screen.getByRole('button', {name: 'Save new version'}))

    expect(setSecretValue).toHaveBeenCalledWith('aws', 'db-password', 'hunter3')
    expect(await screen.findByText('Version: v-2')).toBeInTheDocument()
    expect(screen.getByTestId('secret-value')).toHaveTextContent('hunter3')
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('says why a deleted secret has no value, and offers no Reveal', () => {
    renderPanel({resource: {...secret, status: 'deleted'}})

    expect(screen.getByText('A deleted secret has no value to show.')).toBeInTheDocument()
    expect(screen.queryByRole('button', {name: 'Reveal secret value'})).not.toBeInTheDocument()
  })

  it('reads and writes by ARN when the secret has one', async () => {
    const arn = 'arn:aws:secretsmanager:us-east-1:000000000000:secret:db-password-AbCdEf'
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    renderPanel({resource: {...secret, metadata: {arn}}})
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))

    expect(revealSecretValue).toHaveBeenCalledWith('aws', arn, expect.any(AbortSignal))
  })

  it('cannot leave the editor while a save is in flight, so Hide never races the write', async () => {
    vi.mocked(revealSecretValue).mockResolvedValue({versionId: 'v-1', secretString: 'hunter2', createdAt: null})
    let finish: (value: {versionId: string}) => void = () => {}
    vi.mocked(setSecretValue).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const {onChanged} = renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Edit value'}))
    await userEvent.type(screen.getByRole('textbox', {name: 'Secret value'}), '!')
    await userEvent.click(screen.getByRole('button', {name: 'Save new version'}))

    expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled()
    await act(async () => { finish({versionId: 'v-2'}) })
    expect(await screen.findByText('Version: v-2')).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('offers to set a value when the secret has none to reveal', async () => {
    vi.mocked(revealSecretValue).mockRejectedValue(new Error('Resource not found'))
    vi.mocked(setSecretValue).mockResolvedValue({versionId: 'v-1'})
    const {onChanged} = renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await userEvent.click(await screen.findByRole('button', {name: 'Set a value'}))
    await userEvent.type(screen.getByRole('textbox', {name: 'Secret value'}), 'first')
    await userEvent.click(screen.getByRole('button', {name: 'Save new version'}))

    expect(setSecretValue).toHaveBeenCalledWith('aws', 'db-password', 'first')
    expect(await screen.findByTestId('secret-value')).toHaveTextContent('first')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('offers no way to set a missing value when the service cannot set values', async () => {
    vi.mocked(revealSecretValue).mockRejectedValue(new Error('Resource not found'))
    renderPanel({canSet: false})
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))
    await screen.findByRole('alert')

    expect(screen.queryByRole('button', {name: 'Set a value'})).not.toBeInTheDocument()
  })

  it('shows a refusal instead of a value', async () => {
    vi.mocked(revealSecretValue).mockRejectedValue(new Error('Secrets rejected the request'))
    renderPanel()
    await userEvent.click(screen.getByRole('button', {name: 'Reveal secret value'}))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the value: Secrets rejected the request')
  })
})
