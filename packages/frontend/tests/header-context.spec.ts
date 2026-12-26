import {expect, test, type Page} from '@playwright/test'

async function mockApi(page: Page) {
    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
        const request = route.request()
        const path = new URL(request.url()).pathname
        const cloud = path.split('/')[3] ?? 'aws'
        const service = path.split('/')[5] ?? 'storage'
        const region = request.headers()['x-floci-region'] ?? 'us-east-1'
        if (path === '/api/clouds') {
            await route.fulfill({json: [
                {id: 'aws', displayName: 'AWS', availability: 'available'},
                {id: 'azure', displayName: 'Azure', availability: 'available'},
                {id: 'gcp', displayName: 'GCP', availability: 'available'},
            ]})
        } else if (path.endsWith('/services')) {
            await route.fulfill({json: [
                {cloud, service: 'storage', displayName: 'Storage', description: 'Objects.', availability: 'available', route: 'storage', iconKey: 'storage', group: 'Storage', order: 1},
                {cloud, service: 'dns', displayName: 'DNS', description: 'Unavailable DNS.', availability: 'coming_soon', route: 'dns', iconKey: 'dns', group: 'Networking', order: 2},
            ]})
        } else if (path.endsWith('/status')) {
            await route.fulfill({json: {cloud, runtime: 'reachable', adapterRegistered: true, region: cloud === 'aws' ? region : undefined}})
        } else if (path.endsWith('/schema')) {
            await route.fulfill({json: {cloud, service, displayName: 'Storage', actions: ['list'], fields: [], filters: [], columns: [{name: 'name', label: 'Name'}]}})
        } else if (path.endsWith('/resource-counts')) {
            const serviceFilter = new URL(request.url()).searchParams.get('services')
            const requested = serviceFilter ? serviceFilter.split(',') : null
            const items = [{cloud, service: 'storage', count: 1}]
            await route.fulfill({json: requested ? items.filter((item) => requested.includes(item.service)) : items})
        } else if (path.endsWith('/resources')) {
            const name = region === 'eu-west-3' ? 'paris-bucket' : 'east-bucket'
            await route.fulfill({json: [{id: name, name, cloud, service, type: 'bucket', region}]})
        } else {
            await route.fulfill({json: []})
        }
    })
}

test('header region follows persisted scope, updates resources, and survives reload', async ({page}) => {
    await mockApi(page)
    await page.goto('/cloud-explorer/aws/storage')
    await expect(page.getByRole('cell', {name: 'east-bucket', exact: true})).toBeVisible()
    await page.getByRole('button', {name: 'Switch AWS region us-east-1', exact: true}).click()
    await page.getByRole('option', {name: /eu-west-3.*Europe \(Paris\)/}).click()
    await expect(page.getByRole('cell', {name: 'paris-bucket', exact: true})).toBeVisible()
    await expect(page.getByRole('cell', {name: 'east-bucket', exact: true})).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('button', {name: 'Switch AWS region eu-west-3', exact: true})).toBeVisible()
    await expect(page.getByRole('cell', {name: 'paris-bucket', exact: true})).toBeVisible()
})

test('header cloud switch preserves an available service and hides AWS-only context', async ({page}) => {
    await mockApi(page)
    await page.goto('/cloud-explorer/aws/storage')
    await page.getByRole('button', {name: 'Switch cloud, currently AWS'}).click()
    await page.getByRole('option', {name: 'Azure', exact: true}).click()
    await expect(page).toHaveURL(/\/cloud-explorer\/azure\/storage$/)
    await expect(page.getByRole('button', {name: /Switch AWS region/})).toHaveCount(0)
})

test('unavailable services are collapsed but discoverable on Home and navigation', async ({page}) => {
    await mockApi(page)
    await page.goto('/console/aws')
    const home = page.getByRole('main')
    const nav = page.getByRole('navigation', {name: 'Console'})
    await expect(home.getByRole('heading', {name: 'Storage', exact: true})).toBeVisible()
    await expect(home.getByRole('heading', {name: 'DNS', exact: true})).not.toBeVisible()
    await home.getByText('Not available in this emulator (1)', {exact: true}).click()
    await expect(home.getByRole('heading', {name: 'DNS', exact: true})).toBeVisible()
    await expect(nav.getByText('DNS', {exact: true})).not.toBeVisible()
    await nav.getByText('Unavailable (1)', {exact: true}).click()
    await expect(nav.getByText('DNS', {exact: true})).toBeVisible()
    await expect(nav.getByRole('link', {name: 'DNS', exact: true})).toHaveCount(0)
})

for (const width of [320, 390]) {
    test(`header controls and keyboard menus fit at ${width}px`, async ({page}) => {
        await mockApi(page)
        await page.setViewportSize({width, height: 844})
        await page.goto('/cloud-explorer/aws/storage')
        for (const name of ['Switch cloud, currently AWS', 'Switch AWS region us-east-1']) {
            const trigger = page.getByRole('button', {name, exact: true})
            await trigger.focus()
            await page.keyboard.press('Enter')
            const list = page.getByRole('listbox')
            await expect(list).toBeVisible()
            expect(await list.evaluate((element) => {
                const bounds = (element.closest('.account-popover') ?? element).getBoundingClientRect()
                return bounds.left >= 0 && bounds.right <= innerWidth
            })).toBe(true)
            await page.keyboard.press('Escape')
            await expect(trigger).toBeFocused()
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    })
}


test('new searches reopen unavailable matches after manual collapse', async ({page}) => {
    await mockApi(page)
    await page.goto('/console/aws?search=dn')
    const home = page.locator('.console-unavailable')
    const nav = page.locator('.nav-unavailable')
    await expect(home).toHaveAttribute('open', '')
    await expect(nav).toHaveAttribute('open', '')
    await home.locator('summary').click()
    await nav.locator('summary').click()
    await expect(home).not.toHaveAttribute('open')
    await expect(nav).not.toHaveAttribute('open')
    await page.getByRole('textbox', {name: 'Search services'}).fill('dns')
    await expect(page).toHaveURL(/search=dns$/)
    await expect(home).toHaveAttribute('open', '')
    await expect(nav).toHaveAttribute('open', '')
})

for (const entry of ['/cloud-explorer/aws/storage', '/settings']) {
    test(`pending cloud switch survives debounced search from ${entry}`, async ({page}) => {
        await mockApi(page)
        let release!: () => void
        const catalog = new Promise<void>((resolve) => {release = resolve})
        await page.route('**/api/clouds/azure/services', async (route) => {
            await catalog
            await route.fallback()
        })
        await page.goto('/cloud-explorer/aws/storage')
        await expect(page.getByRole('cell', {name: 'east-bucket', exact: true})).toBeVisible()
        if (entry === '/settings') await page.getByRole('link', {name: 'Settings', exact: true}).click()
        await page.getByRole('button', {name: 'Switch cloud, currently AWS'}).click()
        await page.getByRole('option', {name: 'Azure', exact: true}).click()
        await page.getByRole('textbox', {name: 'Search services'}).fill('storage')
        await expect(page).toHaveURL(/search=storage$/)
        release()
        await expect(page).toHaveURL(/\/cloud-explorer\/azure\/storage$/)
    })
}
