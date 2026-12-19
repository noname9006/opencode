import { readJson, writeJsonAtomic } from "./util/persistence"
import { isRecord } from "./util/record"
import { safeWatch } from "./util/watch"
import { Flock } from "@opencode/util/flock"
import path from "node:path"

export type ModelPreferenceModel = {
  providerID: string
  modelID: string
}

export type ModelPreference = {
  recent: ModelPreferenceModel[]
  favorite: ModelPreferenceModel[]
  variant: Record<string, string | undefined>
  /** Temperature the user turned on for a model. A model without an entry sends none and keeps its provider's default. */
  temperature: Record<string, number | undefined>
}

export type ModelPreferenceDocument = Record<string, unknown> & ModelPreference

function models(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item): ModelPreferenceModel[] => {
    if (!isRecord(item)) return []
    if (typeof item.providerID !== "string" || item.providerID.length === 0) return []
    if (typeof item.modelID !== "string" || item.modelID.length === 0) return []
    return [{ providerID: item.providerID, modelID: item.modelID }]
  })
}

function variants(value: unknown) {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (key.length === 0 || typeof item !== "string" || item.length === 0) return []
      // Preserve explicit "default" so it can override an agent's configured variant.
      return [[key, item]] as const
    }),
  )
}

function temperatures(value: unknown) {
  if (!isRecord(value)) return {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      key.length === 0 || typeof item !== "number" || !validTemperature(item) ? [] : ([[key, item]] as const),
    ),
  )
}

/** The widest range any provider accepts; the server rejects values outside it. */
export const TEMPERATURE_MIN = 0
export const TEMPERATURE_MAX = 2
/** Where turning temperature on starts: what most providers use when none is sent. */
export const TEMPERATURE_START = 1

export function validTemperature(value: number) {
  return Number.isFinite(value) && value >= TEMPERATURE_MIN && value <= TEMPERATURE_MAX
}

/** Rounds to one decimal, as the temperature dialog and the footer show it. */
export function roundTemperature(value: number) {
  return Math.round(value * 10) / 10
}

export function normalizeModelVariant(value: string | undefined) {
  return value === "default" ? undefined : value
}

export function modelPreferenceKey(model: ModelPreferenceModel) {
  return `${model.providerID}/${model.modelID}`
}

export function recentModels(model: ModelPreferenceModel, recent: ModelPreferenceModel[]) {
  const seen = new Set<string>()
  return [model, ...recent]
    .filter((item) => {
      const key = modelPreferenceKey(item)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 10)
    .map((item) => ({ providerID: item.providerID, modelID: item.modelID }))
}

export function favoriteModels(model: ModelPreferenceModel, favorite: ModelPreferenceModel[], enabled: boolean) {
  const current = favorite.filter((item) => modelPreferenceKey(item) !== modelPreferenceKey(model))
  return enabled ? [model, ...current] : current
}

export function cycleModelVariant(current: string | undefined, variants: string[]) {
  const named = variants.filter((variant) => variant !== "default")
  if (named.length === 0) return undefined
  const value = normalizeModelVariant(current)
  if (value === undefined) return named[0]
  const index = named.indexOf(value)
  if (index === -1 || index === named.length - 1) return undefined
  return named[index + 1]
}

export function decodeModelPreference(value: unknown): ModelPreferenceDocument {
  const root = isRecord(value) ? value : {}
  return {
    ...root,
    recent: models(root.recent),
    favorite: models(root.favorite),
    variant: variants(root.variant),
    temperature: temperatures(root.temperature),
  }
}

function preference(value: ModelPreferenceDocument): ModelPreference {
  return {
    recent: value.recent,
    favorite: value.favorite,
    variant: value.variant,
    temperature: value.temperature,
  }
}

function patch(value: Partial<ModelPreference>) {
  return {
    ...(value.recent === undefined ? {} : { recent: models(value.recent) }),
    ...(value.favorite === undefined ? {} : { favorite: models(value.favorite) }),
    ...(value.variant === undefined ? {} : { variant: variants(value.variant) }),
    ...(value.temperature === undefined ? {} : { temperature: temperatures(value.temperature) }),
  }
}

export function createModelPreferenceRepository(filePath: string) {
  let pending = Promise.resolve()
  let revision = 0
  let watcher: ReturnType<typeof safeWatch>
  let reload: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<(value: ModelPreference) => void>()
  const read = () =>
    readJson<unknown>(filePath)
      .then(decodeModelPreference)
      .catch(() => decodeModelPreference(undefined))

  function update(change: (current: ModelPreference) => Partial<ModelPreference>) {
    const result = pending.then(() =>
      Flock.withLock(
        filePath,
        async () => {
          const current = await read()
          await writeJsonAtomic(filePath, { ...current, ...patch(change(preference(current))) })
        },
        { dir: path.join(path.dirname(filePath), "locks") },
      ),
    )
    pending = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  function load() {
    return pending.then(read).then(preference)
  }

  async function refresh() {
    const current = ++revision
    const value = await load()
    if (current !== revision) return
    listeners.forEach((listener) => listener(value))
  }

  return {
    load,
    addRecent(model: ModelPreferenceModel) {
      return update((current) => ({ recent: recentModels(model, current.recent) }))
    },
    setFavorite(model: ModelPreferenceModel, enabled: boolean) {
      return update((current) => ({ favorite: favoriteModels(model, current.favorite, enabled) }))
    },
    subscribe(listener: (value: ModelPreference) => void) {
      listeners.add(listener)
      void refresh()
      if (!watcher) {
        watcher = safeWatch(path.dirname(filePath), (_event, filename) => {
          const changed = filename?.toString()
          const name = path.basename(filePath)
          if (changed !== undefined && changed !== name && !changed.startsWith(name + ".")) return
          clearTimeout(reload)
          reload = setTimeout(() => void refresh(), 50)
        })
        watcher?.on("error", () => {
          watcher = undefined
        })
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        clearTimeout(reload)
        watcher?.close()
        watcher = undefined
      }
    },
    async resolveVariant(model: ModelPreferenceModel) {
      return normalizeModelVariant((await load()).variant[modelPreferenceKey(model)])
    },
    saveVariant(model: ModelPreferenceModel, value: string | undefined) {
      const key = modelPreferenceKey(model)
      const next = normalizeModelVariant(value) ?? "default"
      return update((current) => ({ variant: { ...current.variant, [key]: next } }))
    },
    /** `undefined` turns temperature off for the model, which then sends none. */
    saveTemperature(model: ModelPreferenceModel, value: number | undefined) {
      const key = modelPreferenceKey(model)
      return update((current) => ({
        temperature: Object.fromEntries(
          Object.entries({ ...current.temperature, [key]: value }).filter(([, item]) => item !== undefined),
        ),
      }))
    },
  }
}
