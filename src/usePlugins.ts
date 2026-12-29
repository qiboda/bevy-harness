import { useEffect, useState } from 'react'
import { invoke, read, store, type PluginCatalog, type Project } from './types'
import { collectPlugins, pluginPreferences, pluginStorageKey, type PluginChange } from './plugins'
import overview from './plugins/overview.json'
import frames from './plugins/frames.json'
import ability from './plugins/atom-ability.json'
import data from './plugins/atom-data.json'
import terrain from './plugins/atom-terrain.json'

type Registry = Awaited<ReturnType<typeof collectPlugins>> & {
  project: Project
  enabled: string[]
}

async function load(project: Project): Promise<Registry> {
  const prefs = read<{ installed?: unknown[]; enabled?: string[] }>(pluginStorageKey(project.root), {})
  const installed = Array.isArray(prefs.installed) ? prefs.installed.slice(0, 32) : []
  const catalog = await invoke<PluginCatalog>('list_plugins').catch((error) => ({
    files: [],
    errors: ['项目插件读取失败 · ' + String(error)],
  }))
  const registry = await collectPlugins([overview, frames, ability, data, terrain], installed, catalog)
  const enabled = registry.plugins
    .map((p) => p.fingerprint)
    .filter((key) => Array.isArray(prefs.enabled) && prefs.enabled.includes(key))
  return { ...registry, project, enabled }
}

export function usePlugins(project?: Project) {
  const [registry, setRegistry] = useState<Registry>()
  const [revision, setRevision] = useState(0)
  const [error, fail] = useState('')
  const refresh = () => setRevision((n) => n + 1)
  useEffect(() => {
    if (!project) return
    let ignore = false
    setRegistry(undefined)
    fail('')
    load(project)
      .then((next) => {
        if (!ignore) setRegistry(next)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [project, revision])

  // A project switch can render before the old effect has been cleaned up.
  const current = registry?.project === project ? registry : undefined
  const plugins = current?.plugins ?? []
  const active = plugins.filter((p) => current?.enabled.includes(p.fingerprint))
  function update(change: PluginChange) {
    if (!current) return false
    const prefs = pluginPreferences(plugins, active, change)
    try {
      store(pluginStorageKey(current.project.root), prefs)
      if ('toggle' in change) setRegistry({ ...current, enabled: prefs.enabled })
      else refresh()
      fail('')
      return true
    } catch {
      fail('无法保存插件配置，请检查本机存储空间。')
      return false
    }
  }
  return {
    plugins,
    active,
    refresh,
    update,
    error,
    errors: current?.errors ?? [],
    loading: !current && !error,
  }
}
