import {expect, test, type Page} from '@playwright/test'
import type {CloudResource} from '../src/types/resource'

const secret: CloudResource = {
    cloud: 'aws', service: 'secrets', type: 'secret', id: 'db-password', name: 'db-password',
    region: null, createdAt: null, status: 'active',
    metadata: {arn: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:db-password'},
}

async function mockApi(page: Page) {
    const requests = {reveals: 0, stored: [] as string[]}
    let current = '{"user":"app","password":"hunter2"}'
    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
        const request = route.request()
        const path = decodeURIComponent(new URL(request.url()).pathname)
        let json: unknown = []
        if (path === '/api/clouds') json = [{id: 'aws', displayName: 'AWS', availability: 'available'}]
        else if (path.endsWith('/status')) json = {cloud: 'aws', runtime: 'reachable', adapterRegistered: true, endpoint: 'http://localhost:4566'}
        else if (path.endsWith('/services')) json = [{
            cloud: 'aws', service: 'secrets', displayName: 'Secrets Manager', route: 'secrets',
            group: 'Security', availability: 'available', iconKey: 'secrets',
        }]
        else if (path.endsWith('/schema')) json = {
            cloud: 'aws', service: 'secrets', displayName: 'AWS Secrets Manager', resourceName: 'secrets',
            actions: ['list', 'inspect'], fields: [], filters: [], columns: [{name: 'name', label: 'Name'}],
            capabilities: {resourceActions: [
                {name: 'list', label: 'List secrets', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'inspect', label: 'Inspect metadata', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'revealValue', label: 'Reveal value', enabled: true, status: 'available', runtimeRequired: true},
                {name: 'setValue', label: 'Set value', enabled: true, status: 'available', runtimeRequired: true},
            ]},
        }
        else if (path.endsWith(`/resources/${secret.metadata.arn}/value`) && request.method() === 'GET') {
            requests.reveals += 1
            json = {versionId: 'v-1', secretString: current, createdAt: null}
        } else if (path.endsWith(`/resources/${secret.metadata.arn}/value`) && request.method() === 'PUT') {
            current = (request.postDataJSON() as {value: string}).value
            requests.stored.push(current)
            json = {versionId: 'v-2'}
        }
        else if (path.endsWith('/resources')) json = [secret]
        else if (path.endsWith(`/resources/${secret.id}`)) json = secret
        await route.fulfill({json})
    })
    return requests
}

test('the old Secrets Manager address opens AWS secrets in Cloud Explorer', async ({page}) => {
    await mockApi(page)
    await page.goto('/secretsmanager')

    await expect(page).toHaveURL(/\/cloud-explorer\/aws\/secrets$/)
    await expect(page.getByRole('cell', {name: secret.name})).toBeVisible()
})

test('a secret value is read only on Reveal, dropped on Hide, and saved as a new version', async ({page}) => {
    const requests = await mockApi(page)
    await page.goto('/cloud-explorer/aws/secrets')
    await page.getByRole('cell', {name: secret.name}).click()

    const reveal = page.getByRole('button', {name: 'Reveal secret value'})
    await expect(reveal).toBeVisible()
    expect(requests.reveals).toBe(0)

    await reveal.click()
    await expect(page.getByText('hunter2')).toBeVisible()
    expect(requests.reveals).toBe(1)

    await page.getByRole('button', {name: 'Hide secret value'}).click()
    await expect(page.getByText('hunter2')).toHaveCount(0)

    await page.getByRole('button', {name: 'Reveal secret value'}).click()
    await page.getByRole('button', {name: 'Edit value'}).click()
    await page.getByRole('textbox', {name: 'Value for password'}).fill('hunter3')
    await page.getByRole('button', {name: 'Save new version'}).click()

    await expect(page.getByText('Version: v-2')).toBeVisible()
    expect(JSON.parse(requests.stored[0] ?? '{}')).toEqual({user: 'app', password: 'hunter3'})
})
