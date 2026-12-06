import {expect, test, type Page} from '@playwright/test'

async function mockCloudApi(page: Page) {
    await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === '/api/clouds') {
            await route.fulfill({json: [
                {id: 'aws', displayName: 'AWS', availability: 'available'},
                {id: 'azure', displayName: 'Azure', availability: 'available'},
                {id: 'oci', displayName: 'OCI', availability: 'available'},
            ]})
        } else if (path.endsWith('/services')) {
            const cloud = path.split('/')[3]
            await route.fulfill({json: [{
                cloud, service: 'storage', displayName: 'Storage', description: 'Object storage.',
                availability: 'available', route: 'storage', iconKey: 'storage', group: 'Storage', order: 1,
            }]})
        } else if (path.endsWith('/schema')) {
            await route.fulfill({json: {
                cloud: path.split('/')[3], service: 'storage', displayName: 'Storage',
                actions: ['list'], fields: [], filters: [], columns: [{name: 'name', label: 'Name'}],
            }})
        } else if (path.endsWith('/status')) {
            await route.fulfill({json: {
                cloud: path.split('/')[3], runtime: 'reachable', adapterRegistered: true,
            }})
        } else {
            await route.fulfill({json: []})
        }
    })
}

test('Settings switcher menus fit within narrow screens', async ({page}) => {
    await page.addInitScript(() => localStorage.removeItem('floci-sidebar'))
    await mockCloudApi(page)

    for (const width of [320, 390]) {
        await page.setViewportSize({width, height: 720})
        await page.goto('/settings')

        for (const name of ['Switch cloud, currently AWS', /Switch AWS account/]) {
            const trigger = page.getByRole('button', {name})
            await trigger.click()
            const menu = page.getByRole('listbox')
            await expect(menu).toBeVisible()
            const fits = await menu.evaluate((element) => {
                // The account list sits inside its popover, which also holds the add-account form.
                const bounds = (element.closest('.account-popover') ?? element).getBoundingClientRect()
                const row = element.closest('.settings-row')?.getBoundingClientRect()
                return row !== undefined && bounds.left >= row.left - 1
                    && bounds.right <= row.right + 1 && bounds.right <= window.innerWidth
            })
            expect(fits, `${width}px ${String(name)} menu overflows its Settings row`).toBe(true)
            if (typeof name !== 'string') {
                const accountIdFits = await menu.locator('.account-option-id').first().evaluate((element) => {
                    const bounds = element.getBoundingClientRect()
                    return bounds.height <= 20 && element.scrollWidth <= element.clientWidth + 1
                })
                expect(accountIdFits, `${width}px account ID wraps or clips`).toBe(true)
                await expect(menu.locator('.account-tag').first()).toBeVisible()
            }
            await trigger.click()
        }
    }
})

test('cloud switching from Explorer Settings stays on the service the other cloud also serves', async ({page}) => {
    await mockCloudApi(page)
    await page.goto('/cloud-explorer/aws/storage')
    await page.getByRole('link', {name: 'Settings'}).click()
    await expect(page).toHaveURL(/\/settings$/)
    // Navigations render as transitions, so the URL changes before the page commits.
    await expect(page.getByRole('heading', {name: 'Settings', exact: true})).toBeVisible()

    await page.getByRole('textbox', {name: 'Search services'}).fill('storage')
    await expect(page).toHaveURL(/\/settings\?search=storage$/)
    await page.reload()

    await page.getByRole('button', {name: 'Switch cloud, currently AWS'}).click()
    await page.getByRole('option', {name: 'Azure'}).click()
    await expect(page).toHaveURL(/\/cloud-explorer\/azure\/storage$/)
})

test('cloud switching from direct Settings keeps the console landing', async ({page}) => {
    await mockCloudApi(page)
    await page.goto('/settings')

    await page.getByRole('button', {name: 'Switch cloud, currently AWS'}).click()
    await page.getByRole('option', {name: 'Azure'}).click()
    await expect(page).toHaveURL(/\/console\/azure$/)
})

test('OCI Settings keeps one cloud control, no AWS account control, and shares the main theme toggle', async ({page}) => {
    await mockCloudApi(page)
    await page.goto('/console/oci')
    await page.getByRole('link', {name: 'Settings', exact: true}).click()
    await expect(page).toHaveURL(/\/settings$/)

    await expect(page.getByRole('button', {name: 'Switch cloud, currently OCI'})).toHaveCount(1)
    await expect(page.getByRole('button', {name: /Switch AWS account/})).toHaveCount(0)
    await expect(page.locator('.topbar .cloud-switcher, .topbar .account-switcher')).toHaveCount(0)

    const toggle = page.getByRole('button', {name: /^Theme: /})
    await expect(toggle).toHaveCount(1)
    await page.getByRole('radio', {name: 'Light', exact: true}).click()
    await expect(toggle).toHaveAccessibleName('Theme: Light')
    await toggle.click()
    await expect(page.getByRole('radio', {name: 'System', exact: true})).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(page.getByRole('radio', {name: 'Dark', exact: true})).toHaveAttribute('aria-checked', 'true')

    await page.getByRole('button', {name: 'Switch cloud, currently OCI'}).click()
    await expect(page.getByRole('option', {name: 'OCI'})).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('option', {name: 'AWS'}).click()
    await expect(page).toHaveURL(/\/console\/aws$/)
})
