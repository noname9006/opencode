/** What a model's API does with the sampling settings the user turns on, so the footer and dialogs can warn up front. */
export type SamplingParam = "temperature" | "topP" | "topK"

export type SamplingNote = {
  /** `dropped` never reaches the server; `uncertain` is sent but the server may ignore or reject it; `rejected` made the server answer with an error. */
  readonly level: "dropped" | "uncertain" | "rejected"
  readonly message: string
}

export type SamplingModel = {
  /** The model's provider package, e.g. `@opencode/ai/providers/openai-compatible`. Empty when unknown. */
  readonly package?: string
  /** `false` when the catalog says the model takes no temperature. */
  readonly temperature?: boolean
  /** Settings this model's server answered with an error that named them. */
  readonly rejected?: readonly SamplingParam[]
}

export type SamplingValues = {
  readonly temperature?: number
  readonly topP?: number
  readonly topK?: number
}

// Providers whose own API takes top_k, so the value is sent in its native field.
const NATIVE_TOP_K = /anthropic|google|gemini|vertex|bedrock|cohere|venice|alibaba|xai/i
// APIs that read top_p and temperature but have no top_k: the AI package leaves it out.
const NO_TOP_K = /mistral|responses/i

/** Returns the note for one setting, or undefined when the model's API takes it as is. */
export function samplingNote(
  param: SamplingParam,
  model: SamplingModel,
  values: SamplingValues,
): SamplingNote | undefined {
  const api = model.package ?? ""
  if (model.rejected?.includes(param))
    return {
      level: "rejected",
      message: "This server answered an earlier request with an error naming this setting. Turn it off if requests fail.",
    }
  const compatible = /compatible/i.test(api)
  if (param === "temperature") {
    if (model.temperature === false)
      return { level: "dropped", message: "This model does not accept a temperature, so none is sent." }
    if (values.topP !== undefined && /anthropic/i.test(api))
      return {
        level: "uncertain",
        message: "Anthropic recommends changing temperature or top-p, not both. Newer Claude models reject the pair.",
      }
    return undefined
  }
  if (param === "topP") {
    if (model.temperature === false)
      return {
        level: "uncertain",
        message: "Models that take no temperature, such as reasoning models, usually reject top-p as well.",
      }
    if (values.temperature !== undefined && /anthropic/i.test(api))
      return {
        level: "uncertain",
        message: "Anthropic recommends changing temperature or top-p, not both. Newer Claude models reject the pair.",
      }
    return undefined
  }
  if (compatible)
    return {
      level: "uncertain",
      message:
        "top-k is sent as a non-standard `top_k` field. llama.cpp, vLLM, Ollama and LM Studio read it; hosted OpenAI-style APIs may ignore or reject it.",
    }
  if (NATIVE_TOP_K.test(api)) return undefined
  if (NO_TOP_K.test(api))
    return { level: "dropped", message: "This model's API has no top-k, so none is sent." }
  if (/openai|azure/i.test(api))
    return { level: "uncertain", message: "OpenAI's API has no top-k and rejects it. The request may fail." }
  return { level: "uncertain", message: "Whether this server honours top-k depends on the server." }
}

/** The notes for every setting the user has turned on, in display order. */
export function samplingNotes(model: SamplingModel, values: SamplingValues) {
  return (["temperature", "topP", "topK"] as const).flatMap((param) => {
    if (values[param] === undefined) return []
    const note = samplingNote(param, model, values)
    return note ? [{ param, ...note }] : []
  })
}

const SETTING_NAMES: Record<SamplingParam, RegExp> = {
  temperature: /temperature/i,
  topP: /top[_\-\s]?p\b/i,
  topK: /top[_\-\s]?k\b/i,
}

/** The turned-on settings an error message names, e.g. `top_k: extra inputs are not permitted` names `topK`. */
export function namedSettings(message: string, values: SamplingValues) {
  return (Object.keys(SETTING_NAMES) as SamplingParam[]).filter(
    (param) => values[param] !== undefined && SETTING_NAMES[param].test(message),
  )
}
