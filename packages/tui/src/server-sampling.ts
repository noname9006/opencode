/**
 * Reads what a local or custom model server says about sampling. OpenAI-style chat endpoints echo nothing, so this uses the
 * server's own endpoints where it has them: llama.cpp `/props` (defaults) and `/slots` (what the last request applied),
 * SGLang `/model_info` (preferred defaults). Any other server answers with `undefined` and the caller falls back to warnings.
 */
import type { SamplingValues } from "./sampling-support"

export type ServerSampling = {
  readonly backend: "llama.cpp" | "sglang"
  /** The server's own defaults, used when a request sets nothing. */
  readonly defaults: SamplingValues
  /** What the most recent request used, when the server reports it (llama.cpp only). */
  readonly applied?: SamplingValues
}

type Fetcher = (url: string, init: { headers?: Record<string, string>; signal: AbortSignal }) => Promise<Response>

export type SamplingDifference = { readonly param: keyof SamplingValues; readonly sent: number; readonly applied: number }

/** The server's origin for its native endpoints: the OpenAI base URL without its `/v1` suffix. */
export function serverRoot(baseURL: string) {
  return baseURL.replace(/\/+$/, "").replace(/\/v1$/, "")
}

/** Probes the server's native endpoints. Resolves `undefined` when none of them answers in the expected shape. */
export async function readServerSampling(
  baseURL: string,
  options: { headers?: Record<string, string>; fetch?: Fetcher; timeout?: number } = {},
): Promise<ServerSampling | undefined> {
  const root = serverRoot(baseURL)
  const send = options.fetch ?? ((url, init) => fetch(url, init))
  const get = async (path: string) => {
    const signal = AbortSignal.timeout(options.timeout ?? 2000)
    const response = await send(root + path, { headers: options.headers, signal }).catch(() => undefined)
    if (!response?.ok) return undefined
    return (await response.json().catch(() => undefined)) as unknown
  }
  const props = await get("/props")
  if (isRecord(props) && isRecord(props.default_generation_settings)) {
    const slots = await get("/slots")
    return {
      backend: "llama.cpp",
      defaults: llamaValues(props.default_generation_settings.params),
      applied: Array.isArray(slots) ? lastSlot(slots) : undefined,
    }
  }
  const info = await get("/model_info")
  if (isRecord(info) && info.preferred_sampling_params !== undefined)
    return { backend: "sglang", defaults: sglangValues(info.preferred_sampling_params) }
  return undefined
}

/** Settings the user sent that the server reports applying differently on its last request. */
export function samplingDifferences(sent: SamplingValues, applied: SamplingValues | undefined) {
  if (!applied) return []
  return (["temperature", "topP", "topK"] as const).flatMap((param): SamplingDifference[] => {
    const want = sent[param]
    const got = applied[param]
    if (want === undefined || got === undefined || Math.abs(want - got) < 0.001) return []
    return [{ param, sent: want, applied: got }]
  })
}

// llama.cpp reports float32 values, such as 0.699999988 for 0.7.
const round = (value: unknown) => (typeof value === "number" ? Math.round(value * 1000) / 1000 : undefined)

function llamaValues(params: unknown): SamplingValues {
  if (!isRecord(params)) return {}
  return { temperature: round(params.temperature), topP: round(params.top_p), topK: round(params.top_k) }
}

// The slot that served the newest task is the one the user's last request went to.
function lastSlot(slots: unknown[]) {
  const newest = slots
    .filter((slot): slot is Record<string, unknown> => isRecord(slot) && isRecord(slot.params))
    .reduce<Record<string, unknown> | undefined>(
      (best, slot) => (!best || Number(slot.id_task) > Number(best.id_task) ? slot : best),
      undefined,
    )
  return newest ? llamaValues(newest.params) : undefined
}

function sglangValues(value: unknown): SamplingValues {
  const params = typeof value === "string" ? parse(value) : value
  if (!isRecord(params)) return {}
  return { temperature: round(params.temperature), topP: round(params.top_p), topK: round(params.top_k) }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
