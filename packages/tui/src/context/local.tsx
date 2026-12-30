import { createStore } from "solid-js/store"
import { dedupeWith } from "effect/Array"
import { createSimpleContext } from "./helper"
import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { useEvent } from "./event"
import path from "path"
import { useTuiPaths } from "./runtime"
import { useArgs } from "./args"
import { RGBA } from "@opentui/core"
import { readJson, writeJsonAtomic } from "../util/persistence"
import {
  createModelPreferenceRepository,
  cycleModelVariant,
  favoriteModels,
  modelPreferenceKey,
  normalizeModelVariant,
  recentModels,
  roundTemperature,
  roundTopP,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  TEMPERATURE_START,
  TOP_K_MAX,
  TOP_K_MIN,
  TOP_K_START,
  TOP_P_MAX,
  TOP_P_MIN,
  TOP_P_START,
  type ModelPreference,
  type ModelPreferenceModel,
} from "../model-preference"
import { namedSettings, samplingNotes, type SamplingParam } from "../sampling-support"
import { readServerSampling, samplingDifferences } from "../server-sampling"
import { useTheme } from "./theme"
import { useConfig, useNewDesigns } from "../config"
import { useToast } from "../ui/toast"
import { useRoute } from "./route"
import { useClient } from "./client"
import { useData } from "./data"
import { usePermission } from "./permission"
import { useLocation } from "./location"
import { parse } from "../util/model"

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: () => {
    const client = useClient()
    const config = useConfig().data
    const data = useData()
    const toast = useToast()
    const theme = useTheme()
    const newDesigns = useNewDesigns()
    const route = useRoute()
    const paths = useTuiPaths()
    const args = useArgs()
    const event = useEvent()
    const permission = usePermission()
    const location = useLocation()
    // A focused embedded session (such as a /btw side panel) receives model and variant changes instead of the route.
    const [focusedSession, setFocusedSession] = createSignal<string>()
    const routedSessionID = () => (route.data.type === "session" ? route.data.sessionID : undefined)
    const activeSessionID = () => focusedSession() ?? routedSessionID()
    const isSide = (sessionID: string | undefined) =>
      sessionID !== undefined && data.session.sideParent(sessionID) !== undefined
    createEffect(
      on(
        routedSessionID,
        () => setFocusedSession(undefined),
        { defer: true },
      ),
    )

    const models = () => data.location.model.list(location.ref)
    const providers = () => data.location.provider.list(location.ref)

    // Indexed because the model picker looks up every model, and catalogs such as OpenRouter's hold thousands.
    const modelIndex = createMemo(
      () =>
        new Map(
          (models() ?? []).map((item) => [modelPreferenceKey({ providerID: item.providerID, modelID: item.id }), item]),
        ),
    )

    function findModel(model: ModelPreferenceModel) {
      return modelIndex().get(modelPreferenceKey(model))
    }

    function isModelValid(model: ModelPreferenceModel) {
      return !!findModel(model)
    }

    function getFirstValidModel(...modelFns: (() => ModelPreferenceModel | undefined)[]) {
      for (const modelFn of modelFns) {
        const model = modelFn()
        if (model && isModelValid(model)) return model
      }
    }

    function createAgent() {
      const primaryAgents = createMemo(() =>
        (data.location.agent.list(location.ref) ?? []).filter((agent) => agent.mode !== "subagent"),
      )
      const agents = createMemo(() => primaryAgents().filter((agent) => !agent.hidden))
      const visibleAgents = createMemo(() =>
        (data.location.agent.list(location.ref) ?? []).filter((agent) => !agent.hidden),
      )
      const [agentStore, setAgentStore] = createStore({
        current: undefined as string | undefined,
        draftBySession: {} as Record<string, { agent?: string } | undefined>,
      })
      onCleanup(event.on("session.deleted", (evt) => setAgentStore("draftBySession", evt.data.sessionID, undefined)))
      onCleanup(
        event.on("session.agent.selected", (evt) => {
          // Keep an entry after acknowledgment: CLI defaults must not override a user's later choice.
          if (agentStore.draftBySession[evt.data.sessionID]?.agent === evt.data.agent)
            setAgentStore("draftBySession", evt.data.sessionID, { agent: undefined })
        }),
      )
      const colors = createMemo(() => {
        // The new designs palette keeps its vivid accent at 400; 200 there is a muted tint.
        const step = newDesigns() ? 400 : 200
        return dedupeWith(
          theme.categorical.map((scale) => scale[step]),
          (first, second) => first.equals(second),
        )
      })
      return {
        list() {
          return agents()
        },
        current(sessionID = activeSessionID()) {
          const draft = sessionID ? agentStore.draftBySession[sessionID] : undefined
          const selected = sessionID
            ? (draft?.agent ??
              (draft ? undefined : args.agent) ??
              data.session.get(sessionID)?.agent ??
              agentStore.current)
            : agentStore.current
          // A command can switch the session to a hidden agent, which stays out of the list but is still in use.
          return primaryAgents().find((agent) => agent.id === selected) ?? agents().at(0)
        },
        set(id: string) {
          const sessionID = activeSessionID()
          // A /btw side thread keeps the agent it inherited from its main session.
          if (isSide(sessionID)) return
          if (!agents().some((agent) => agent.id === id))
            return toast.show({
              variant: "warning",
              message: `Agent not found: ${id}`,
              duration: 3000,
            })
          batch(() => {
            const changed = this.current()?.id !== id
            if (changed) model.remember()
            setAgentStore("current", id)
            if (sessionID) setAgentStore("draftBySession", sessionID, { agent: id })
            // Retain both selections while agent and model commits arrive separately.
            const selected = changed && sessionID ? model.current() : undefined
            if (selected) model.set(selected)
          })
        },
        move(direction: 1 | -1) {
          batch(() => {
            const current = this.current()
            if (!current) return
            let next = agents().findIndex((agent) => agent.id === current.id) + direction
            if (next < 0) next = agents().length - 1
            if (next >= agents().length) next = 0
            const value = agents()[next]
            this.set(value.id)
          })
        },
        color(id: string) {
          const index = visibleAgents().findIndex((agent) => agent.id === id)
          if (index === -1) return colors()[0]
          const agent = visibleAgents()[index]

          if (agent?.color) return RGBA.fromHex(agent.color)
          return colors()[index % colors().length]
        },
      }
    }

    const agent = createAgent()

    function createModel() {
      type ModelSelection = ModelPreferenceModel & { variant?: string; temperature?: number; topP?: number; topK?: number }
      const [preferences, setPreferences] = createStore<ModelPreference & { ready: boolean }>({
        ready: false,
        recent: [],
        favorite: [],
        variant: {},
        temperature: {},
        topP: {},
        topK: {},
        rejected: {},
      })
      const [selectionState, setSelectionState] = createStore<{
        newSessionModelByLocationAgent: Record<string, ModelPreferenceModel | undefined>
        selectionBySessionAgent: Record<string, Record<string, ModelSelection | undefined> | undefined>
      }>({
        newSessionModelByLocationAgent: {},
        selectionBySessionAgent: {},
      })

      const repository = createModelPreferenceRepository(path.join(paths.state, "model.json"))
      const pendingSelectionCommits = new Map<string, { agentID: string; selection: string }>()
      const selectionKey = (value: ModelSelection) =>
        `${modelPreferenceKey(value)}:${normalizeModelVariant(value.variant) ?? "default"}:${value.temperature ?? "default"}:${value.topP ?? "default"}:${value.topK ?? "default"}`


      // A new value gets a fresh try: the server may have refused the old one.
      function forgetRejected(m: ModelPreferenceModel, param: SamplingParam) {
        const key = modelPreferenceKey(m)
        if (!preferences.rejected[key]?.includes(param)) return
        setPreferences("rejected", key, (current) => (current ?? []).filter((item) => item !== param))
        void repository.saveRejected(m, param, false).catch(() => undefined)
      }

      // Servers name the setting they refuse in a 400 ("top_k: extra inputs are not permitted"), so remember it per model.
      onCleanup(
        data.on("session.step.failed", (event) => {
          const session = data.session.get(event.data.sessionID)
          if (!session?.model) return
          const ref = { providerID: session.model.providerID, modelID: session.model.id }
          const named = namedSettings(event.data.error.message, {
            temperature: session.model.temperature,
            topP: session.model.topP,
            topK: session.model.topK,
          })
          if (named.length === 0) return
          batch(() =>
            named.forEach((param) => {
              const key = modelPreferenceKey(ref)
              if (preferences.rejected[key]?.includes(param)) return
              setPreferences("rejected", key, (current) => [...(current ?? []), param])
              void repository.saveRejected(ref, param, true).catch(() => undefined)
            }),
          )
          toast.show({
            title: "Server refused a sampling setting",
            message: `The error names ${named.join(", ")}. It is flagged for this model; turn it off to retry.`,
            variant: "warning",
            duration: 8000,
          })
        }),
      )

      /** The server's `baseURL` and headers for the model, read from the provider's (or the model's own) configuration. */
      async function serverEndpoint(m: ModelPreferenceModel) {
        const entries = await client.api.config.get().catch(() => [])
        const docs = entries.flatMap((entry) => (entry.type === "document" ? [entry.info] : []))
        const providers = docs.map((info) => info.providers?.[m.providerID]).filter((item) => item !== undefined)
        const provider = providers.at(-1)
        const baseURL =
          providers.map((item) => item.models?.[m.modelID]?.settings?.baseURL).findLast((item) => item !== undefined) ??
          providers.map((item) => item.settings?.baseURL).findLast((item) => item !== undefined)
        return typeof baseURL === "string" ? { baseURL, headers: provider?.headers } : undefined
      }

      function applyPreferences(value: ModelPreference) {
        batch(() => {
          setPreferences("recent", value.recent)
          setPreferences("favorite", value.favorite)
          setPreferences("variant", value.variant)
          setPreferences("temperature", value.temperature)
          setPreferences("topP", value.topP)
          setPreferences("topK", value.topK)
          setPreferences("rejected", value.rejected)
          setPreferences("ready", true)
        })
      }

      onCleanup(repository.subscribe(applyPreferences))

      const configuredModel = createMemo(() => {
        const entry = data.location.config
          .list(location.ref)
          ?.findLast((entry) => entry.type === "document" && entry.info.model !== undefined)
        const configured = entry?.type === "document" ? entry.info.model : undefined
        if (!configured) return
        return typeof configured === "string"
          ? { ...parse(configured), variant: undefined }
          : { providerID: configured.providerID, modelID: configured.model, variant: configured.variant }
      })

      const fallbackModel = createMemo(() => {
        if (args.model) {
          const { providerID, modelID } = parse(args.model)
          if (isModelValid({ providerID, modelID })) {
            return {
              providerID,
              modelID,
            }
          }
        }

        const configured = configuredModel()
        if (configured && isModelValid(configured)) return configured

        for (const item of preferences.recent) {
          if (isModelValid(item)) {
            return item
          }
        }

        const model = models()?.[0]
        if (!model) return undefined
        return {
          providerID: model.providerID,
          modelID: model.id,
        }
      })

      const newSessionModel = createMemo(() => {
        const a = agent.current()
        return getFirstValidModel(
          () => a && selectionState.newSessionModelByLocationAgent[locationAgentKey(a.id)],
          () => a?.model && { providerID: a.model.providerID, modelID: a.model.id },
          fallbackModel,
        )
      })

      const currentSelection = createMemo<ModelSelection | undefined>(() => {
        const sessionID = activeSessionID()
        if (sessionID) return sessionSelection(sessionID)
        const model = newSessionModel()
        if (!model) return
        return preferredSelection(model)
      })

      const currentModel = createMemo(() => {
        const selection = currentSelection()
        if (!selection) return
        return { providerID: selection.providerID, modelID: selection.modelID }
      })

      function locationAgentKey(agentID: string) {
        const ref = location.ref ?? data.location.default()
        return `${JSON.stringify([ref.directory, ref.workspaceID])}:${agentID}`
      }

      function preferredSelection(model: ModelPreferenceModel): ModelSelection {
        const configured = agent.current()?.model
        const fallback = configuredModel()
        const preferred = preferences.variant[modelPreferenceKey(model)]
        const variant = normalizeModelVariant(
          preferred ??
            (configured?.providerID === model.providerID && configured.id === model.modelID
              ? configured.variant
              : undefined) ??
            (fallback?.providerID === model.providerID && fallback.modelID === model.modelID
              ? fallback.variant
              : undefined),
        )
        const info = findModel(model)
        return {
          ...model,
          variant: info?.variants.some((item) => item.id === variant) ? variant : undefined,
          temperature: preferences.temperature[modelPreferenceKey(model)],
          topP: preferences.topP[modelPreferenceKey(model)],
          topK: preferences.topK[modelPreferenceKey(model)],
        }
      }

      function durableSelection(sessionID: string): ModelSelection | undefined {
        const model = data.session.get(sessionID)?.model
        if (!model) return
        return {
          providerID: model.providerID,
          modelID: model.id,
          variant: normalizeModelVariant(model.variant),
          temperature: model.temperature,
          topP: model.topP,
          topK: model.topK,
        }
      }

      function sessionSelection(sessionID: string) {
        const current = agent.current(sessionID)
        if (!current) return
        const session = data.session.get(sessionID)
        const selected =
          selectionState.selectionBySessionAgent[sessionID]?.[current.id] ??
          (!session?.agent || session.agent === current.id ? durableSelection(sessionID) : undefined)
        if (selected) {
          const info = models()?.find((item) => item.providerID === selected.providerID && item.id === selected.modelID)
          return {
            ...selected,
            variant:
              !info || info.variants.some((variant) => variant.id === selected.variant) ? selected.variant : undefined,
          }
        }
        const model = newSessionModel()
        return model && preferredSelection(model)
      }

      function setSessionSelection(sessionID: string, agentID: string, selection: ModelSelection | undefined) {
        setSelectionState("selectionBySessionAgent", sessionID, {
          ...selectionState.selectionBySessionAgent[sessionID],
          [agentID]: selection,
        })
      }

      function setSessionDraft(sessionID: string, selection: ModelSelection) {
        const current = agent.current(sessionID)
        if (!current) return
        const durable = durableSelection(sessionID)
        const session = data.session.get(sessionID)
        setSessionSelection(
          sessionID,
          current.id,
          (!session?.agent || session.agent === current.id) &&
            durable &&
            selectionKey(durable) === selectionKey(selection)
            ? undefined
            : selection,
        )
      }

      function selectModel(model: ModelPreferenceModel) {
        const sessionID = activeSessionID()
        if (sessionID) {
          const current = sessionSelection(sessionID)
          setSessionDraft(
            sessionID,
            current?.providerID === model.providerID && current.modelID === model.modelID
              ? current
              : preferredSelection(model),
          )
          return true
        }
        const current = agent.current()
        if (!current) return false
        setSelectionState("newSessionModelByLocationAgent", locationAgentKey(current.id), model)
        return true
      }

      function reconcileSessionSelection(sessionID: string) {
        const expected = pendingSelectionCommits.get(sessionID)
        const durable = durableSelection(sessionID)
        if (!expected || !durable || data.session.get(sessionID)?.agent !== expected.agentID) return
        if (selectionKey(durable) !== expected.selection) return
        pendingSelectionCommits.delete(sessionID)
        // Inactive agents keep their remembered choices after another agent commits.
        if (agent.current(sessionID)?.id !== expected.agentID) return
        const draft = selectionState.selectionBySessionAgent[sessionID]?.[expected.agentID]
        if (draft && selectionKey(draft) === expected.selection)
          setSessionSelection(sessionID, expected.agentID, undefined)
      }

      onCleanup(event.on("session.model.selected", (evt) => reconcileSessionSelection(evt.data.sessionID)))
      onCleanup(event.on("session.agent.selected", (evt) => reconcileSessionSelection(evt.data.sessionID)))

      onCleanup(
        event.on("session.deleted", (evt) => {
          pendingSelectionCommits.delete(evt.data.sessionID)
          setSelectionState("selectionBySessionAgent", evt.data.sessionID, undefined)
        }),
      )

      function parseSelection(value: ModelSelection | undefined) {
        if (!value) {
          return {
            provider: "Connect a provider",
            model: "No provider selected",
            reasoning: false,
          }
        }
        const provider = providers()?.find((item) => item.id === value.providerID)
        const info = findModel(value)
        return {
          provider: provider?.name ?? value.providerID,
          model: info?.name ?? `${value.modelID} (unavailable)`,
          reasoning: (info?.variants?.length ?? 0) !== 0,
        }
      }
      const parsedCurrent = createMemo(() => parseSelection(currentSelection()))

      return {
        current(sessionID?: string) {
          if (!sessionID) return currentModel()
          const selection = sessionSelection(sessionID)
          if (!selection) return
          return { providerID: selection.providerID, modelID: selection.modelID }
        },
        selection(sessionID?: string) {
          return sessionID ? sessionSelection(sessionID) : currentSelection()
        },
        remember() {
          const sessionID = activeSessionID()
          const current = agent.current()
          const selection = currentSelection()
          if (!sessionID || !current || !selection) return
          setSessionSelection(sessionID, current.id, { ...selection })
        },
        available(model = currentModel()) {
          return model ? isModelValid(model) : false
        },
        trackSessionCommit(
          sessionID: string,
          value: {
            providerID: string
            id: string
            variant?: string
            temperature?: number
            topP?: number
            topK?: number
          },
          agentID: string,
        ) {
          const committed = {
            agentID,
            selection: selectionKey({
              providerID: value.providerID,
              modelID: value.id,
              variant: value.variant,
              temperature: value.temperature,
              topP: value.topP,
              topK: value.topK,
            }),
          }
          pendingSelectionCommits.set(sessionID, committed)
          // An unchanged model emits no event; the agent may be the only durable change.
          reconcileSessionSelection(sessionID)
          return () => {
            if (pendingSelectionCommits.get(sessionID) === committed) pendingSelectionCommits.delete(sessionID)
          }
        },
        get ready() {
          return preferences.ready
        },
        get catalogReady() {
          return models() !== undefined
        },
        recent() {
          return preferences.recent
        },
        favorite() {
          return preferences.favorite
        },
        parsed(sessionID?: string) {
          return sessionID ? parseSelection(sessionSelection(sessionID)) : parsedCurrent()
        },
        cycle(direction: 1 | -1) {
          const current = currentSelection()
          if (!current) return
          const recent = preferences.recent.filter(isModelValid)
          const index = recent.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          let next = index === -1 ? (direction === 1 ? 0 : recent.length - 1) : index + direction
          if (next < 0) next = recent.length - 1
          if (next >= recent.length) next = 0
          const val = recent[next]
          if (!val) return
          selectModel({ ...val })
        },
        cycleFavorite(direction: 1 | -1) {
          const favorites = preferences.favorite.filter((item) => isModelValid(item))
          if (!favorites.length) {
            toast.show({
              variant: "info",
              message: "Add a favorite model to use this shortcut",
              duration: 3000,
            })
            return
          }
          const current = currentSelection()
          let index = -1
          if (current) {
            index = favorites.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          }
          if (index === -1) {
            index = direction === 1 ? 0 : favorites.length - 1
          } else {
            index += direction
            if (index < 0) index = favorites.length - 1
            if (index >= favorites.length) index = 0
          }
          const next = favorites[index]
          if (!next) return
          if (!selectModel({ ...next })) return
          if (isSide(activeSessionID())) return
          setPreferences("recent", recentModels(next, preferences.recent))
          void repository.addRecent(next).catch(() => undefined)
        },
        set(model: { providerID: string; modelID: string }, options?: { recent?: boolean }) {
          batch(() => {
            if (!isModelValid(model)) return
            if (!selectModel(model)) return
            if (options?.recent && !isSide(activeSessionID())) {
              setPreferences("recent", recentModels(model, preferences.recent))
              void repository.addRecent(model).catch(() => undefined)
            }
          })
        },
        toggleFavorite(model: { providerID: string; modelID: string }) {
          batch(() => {
            if (!isModelValid(model)) return
            const exists = preferences.favorite.some(
              (x) => x.providerID === model.providerID && x.modelID === model.modelID,
            )
            setPreferences("favorite", favoriteModels(model, preferences.favorite, !exists))
            void repository.setFavorite(model, !exists).catch(() => undefined)
          })
        },
        variant: {
          selected(sessionID?: string) {
            return (sessionID ? sessionSelection(sessionID) : currentSelection())?.variant
          },
          current(sessionID?: string) {
            return this.selected(sessionID)
          },
          list() {
            const m = currentSelection()
            if (!m) return []
            return findModel(m)?.variants?.map((variant) => variant.id) ?? []
          },
          set(value: string | undefined) {
            const m = currentSelection()
            if (!m) return
            const sessionID = activeSessionID()
            if (sessionID) {
              setSessionDraft(sessionID, { ...m, variant: normalizeModelVariant(value) })
            }
            if (isSide(sessionID)) return
            setPreferences("variant", modelPreferenceKey(m), value ?? "default")
            void repository.saveVariant(m, value).catch(() => undefined)
          },
          cycle() {
            const variants = this.list()
            if (variants.length === 0) return
            this.set(cycleModelVariant(this.current(), variants))
          },
        },
        temperature: {
          /** The value sent with each request; undefined while the setting is off. */
          current() {
            return currentSelection()?.temperature
          },
          /** False for a model that does not accept a temperature, where the server would drop it anyway. */
          supported() {
            const m = currentSelection()
            return m ? findModel(m)?.capabilities?.temperature !== false : false
          },
          /** `undefined` turns it off, so requests send none and the provider's own default applies. */
          set(value: number | undefined) {
            const m = currentSelection()
            if (!m) return
            const next = value === undefined ? undefined : roundTemperature(Math.min(TEMPERATURE_MAX, Math.max(TEMPERATURE_MIN, value)))
            if (route.data.type === "session") setSessionDraft(route.data.sessionID, { ...m, temperature: next })
            setPreferences("temperature", modelPreferenceKey(m), next)
            void repository.saveTemperature(m, next).catch(() => undefined)
            forgetRejected(m, "temperature")
          },
          toggle() {
            this.set(this.current() === undefined ? TEMPERATURE_START : undefined)
          },
        },
        /** Nucleus sampling. Off by default; any model can be given one, and `notes()` says where it will not work. */
        topP: {
          current() {
            return currentSelection()?.topP
          },
          set(value: number | undefined) {
            const m = currentSelection()
            if (!m) return
            const next = value === undefined ? undefined : roundTopP(Math.min(TOP_P_MAX, Math.max(TOP_P_MIN, value)))
            if (route.data.type === "session") setSessionDraft(route.data.sessionID, { ...m, topP: next })
            setPreferences("topP", modelPreferenceKey(m), next)
            void repository.saveTopP(m, next).catch(() => undefined)
            forgetRejected(m, "topP")
          },
          toggle() {
            this.set(this.current() === undefined ? TOP_P_START : undefined)
          },
        },
        /** Top-k sampling. Off by default; OpenAI-compatible servers get it as a non-standard `top_k` field. */
        topK: {
          current() {
            return currentSelection()?.topK
          },
          set(value: number | undefined) {
            const m = currentSelection()
            if (!m) return
            const next = value === undefined ? undefined : Math.min(TOP_K_MAX, Math.max(TOP_K_MIN, Math.round(value)))
            if (route.data.type === "session") setSessionDraft(route.data.sessionID, { ...m, topK: next })
            setPreferences("topK", modelPreferenceKey(m), next)
            void repository.saveTopK(m, next).catch(() => undefined)
            forgetRejected(m, "topK")
          },
          toggle() {
            this.set(this.current() === undefined ? TOP_K_START : undefined)
          },
        },
        /** Asks the model's server what it defaults to and applied on its last request. Servers without such endpoints answer undefined. */
        async checkServer() {
          const m = currentSelection()
          if (!m) return undefined
          const endpoint = await serverEndpoint(m)
          if (!endpoint) return undefined
          const result = await readServerSampling(endpoint.baseURL, { headers: endpoint.headers })
          if (!result) return undefined
          const sent = { temperature: m.temperature, topP: m.topP, topK: m.topK }
          return { ...result, differences: samplingDifferences(sent, result.applied) }
        },
        /** Warnings for the sampling settings that are on, where the current model's API drops or may refuse them. */
        samplingNotes() {
          const m = currentSelection()
          if (!m) return []
          const info = findModel(m)
          return samplingNotes(
            {
              package: info?.package,
              temperature: info?.capabilities?.temperature,
              rejected: (preferences.rejected[modelPreferenceKey(m)] ?? []) as SamplingParam[],
            },
            { temperature: m.temperature, topP: m.topP, topK: m.topK },
          )
        },
      }
    }

    const model = createModel()

    function createSession() {
      const [sessionStore, setSessionStore] = createStore<{
        ready: boolean
        pinned: string[]
      }>({
        ready: false,
        pinned: [],
      })

      const filePath = path.join(paths.state, "session.json")
      const state = {
        pending: false,
      }

      function save() {
        if (!sessionStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void writeJsonAtomic(filePath, {
          pinned: sessionStore.pinned,
        })
      }

      readJson<unknown>(filePath)
        .then((x) => {
          if (!x || typeof x !== "object") return
          const pinned = (x as Record<string, unknown>).pinned
          if (Array.isArray(pinned))
            setSessionStore(
              "pinned",
              pinned.filter((item): item is string => typeof item === "string"),
            )
        })
        .catch(() => {})
        .finally(() => {
          setSessionStore("ready", true)
          if (state.pending) save()
        })

      createEffect(() => {
        if (config.tabs.enabled || client.connection.status() !== "connected") return
        for (const id of sessionStore.pinned) {
          if (data.session.get(id) || data.session.missing(id)) continue
          void data.session.sync(id).catch(() => undefined)
        }
      })

      const slots = createMemo(() =>
        sessionStore.pinned
          .filter((id) => {
            const session = data.session.get(id)
            return session && !session.parentID && !data.session.sideParent(id) && session.time.archived === undefined
          })
          .slice(0, 9),
      )

      function prune(sessionID: string) {
        batch(() => {
          if (sessionStore.pinned.includes(sessionID)) {
            setSessionStore(
              "pinned",
              sessionStore.pinned.filter((x) => x !== sessionID),
            )
          }
          save()
        })
      }

      event.on("session.deleted", (evt) => {
        prune(evt.data.sessionID)
      })

      return {
        get ready() {
          return sessionStore.ready
        },
        focused: focusedSession,
        focus(sessionID: string | undefined) {
          setFocusedSession(sessionID)
        },
        pinned() {
          return sessionStore.pinned
        },
        slots,
        isPinned(sessionID: string) {
          return sessionStore.pinned.includes(sessionID)
        },
        togglePin(sessionID: string) {
          batch(() => {
            const exists = sessionStore.pinned.includes(sessionID)
            const next = exists
              ? sessionStore.pinned.filter((x) => x !== sessionID)
              : [...sessionStore.pinned, sessionID]
            setSessionStore("pinned", next)
            save()
          })
        },
        quickSwitch(slot: number) {
          const target = slots()[slot - 1]
          if (!target) return
          if (route.data.type === "session" && route.data.sessionID === target) return
          route.navigate({ type: "session", sessionID: target })
        },
      }
    }

    const session = createSession()

    const result = {
      model,
      agent,
      session,
      permission,
    }
    return result
  },
})
