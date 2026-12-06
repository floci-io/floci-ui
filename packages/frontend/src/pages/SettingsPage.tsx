import {useEffect, useRef} from 'react'
import {Settings} from 'lucide-react'
import {useQueryClient} from '@tanstack/react-query'
import {useLocation, useNavigate} from 'react-router-dom'
import {AccountSwitcher} from '@/components/AccountSwitcher'
import {CloudSwitcher} from '@/components/CloudSwitcher'
import {RegionSwitcher} from '@/components/RegionSwitcher'
import {cloudServicesQueryOptions, useCloudsQuery} from '@/api/queries/cloudQueries'
import {serviceRouteOf} from '@/lib/explorerRoute'
import {useActiveCloud} from '@/lib/useActiveCloud'
import {useTheme} from '@/lib/useTheme'
import {useDocumentTitle} from '@/lib/useDocumentTitle'
import type {CloudProvider} from '@/types/cloud'

export function SettingsPage() {
    const navigate = useNavigate()
    const location = useLocation()
    const from = location.state as {fromCloudExplorer?: boolean; fromService?: string} | null
    const fromCloudExplorer = from?.fromCloudExplorer === true
    const queryClient = useQueryClient()
    const cloud = useActiveCloud()
    const cloudsQuery = useCloudsQuery()
    const {theme, setTheme} = useTheme()
    useDocumentTitle('Settings')

    // Only the latest choice may navigate, and only while Settings is still open:
    // a slow catalog for an earlier pick must not pull the user away afterwards.
    const latestChoice = useRef(0)
    useEffect(() => () => {
        latestChoice.current += 1
    }, [])

    // From the explorer, stay on the same service when the other cloud serves it,
    // opening it where its catalog entry routes it; otherwise land on that cloud's
    // Console Home.
    async function selectCloud(nextCloud: CloudProvider) {
        const choice = ++latestChoice.current
        const service = fromCloudExplorer ? from?.fromService : undefined
        let target = `/console/${nextCloud}`
        if (service) {
            const services = await queryClient.fetchQuery(cloudServicesQueryOptions(nextCloud)).catch(() => undefined)
            const match = services?.find((item) => item.service === service && item.availability === 'available')
            if (match) target = serviceRouteOf(nextCloud, match)
        }
        if (choice === latestChoice.current) navigate(target)
    }

    return (
        <>
            <div className="page-header">
                <div className="page-title">
                    <Settings size={20}/>
                    <div>
                        <h1>Settings</h1>
                        <p className="muted">Application preferences</p>
                    </div>
                </div>
            </div>
            <div className="content">
                <section className="settings-section">
                    <h2>Environment</h2>
                    <div className="settings-row">
                        <div className="settings-row-text">
                            <span className="settings-label">Cloud</span>
                            <span className="settings-description">Current cloud environment</span>
                        </div>
                        <CloudSwitcher
                            clouds={cloudsQuery.data ?? []}
                            selected={cloud}
                            onSelect={selectCloud}
                        />
                    </div>
                    {cloud === 'aws' && (
                        <>
                            <div className="settings-row">
                                <div className="settings-row-text">
                                    <span className="settings-label">Account</span>
                                    <span className="settings-description">Account used for scoped resources</span>
                                </div>
                                <AccountSwitcher/>
                            </div>
                            <div className="settings-row">
                                <div className="settings-row-text">
                                    <span className="settings-label">Region</span>
                                    <span className="settings-description">AWS region used for regional resources</span>
                                </div>
                                <RegionSwitcher/>
                            </div>
                        </>
                    )}
                </section>
                <div className="settings-section">
                    <h2>Appearance</h2>
                    <div className="settings-row">
                        <div className="settings-row-text">
                            <span className="settings-label">Theme</span>
                            <span className="settings-description">Choose light, dark, or your system preference</span>
                        </div>
                        <div className="settings-toggle-group" role="radiogroup" aria-label="Theme">
                            <button
                                type="button"
                                className={`settings-toggle-btn${theme === 'dark' ? ' active' : ''}`}
                                role="radio"
                                aria-checked={theme === 'dark'}
                                onClick={() => setTheme('dark')}
                            >
                                Dark
                            </button>
                            <button
                                type="button"
                                className={`settings-toggle-btn${theme === 'light' ? ' active' : ''}`}
                                role="radio"
                                aria-checked={theme === 'light'}
                                onClick={() => setTheme('light')}
                            >
                                Light
                            </button>
                            <button
                                type="button"
                                className={`settings-toggle-btn${theme === 'system' ? ' active' : ''}`}
                                role="radio"
                                aria-checked={theme === 'system'}
                                onClick={() => setTheme('system')}
                            >
                                System
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </>
    )
}
