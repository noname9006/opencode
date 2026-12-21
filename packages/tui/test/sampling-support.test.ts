import { expect, test } from "bun:test"
import { namedSettings, samplingNote, samplingNotes } from "../src/sampling-support"

const compatible = { package: "@opencode/ai/providers/openai-compatible" }
const openai = { package: "@opencode/ai/providers/openai" }
const anthropic = { package: "@opencode/ai/providers/anthropic" }
const gemini = { package: "@opencode/ai/providers/google" }

test("top-k on an OpenAI-compatible server is sent as a non-standard field and flagged as uncertain", () => {
  const note = samplingNote("topK", compatible, { topK: 40 })
  expect(note?.level).toBe("uncertain")
  expect(note?.message).toContain("top_k")
})

test("top-k is flagged where the API rejects it and silent where the provider takes it natively", () => {
  expect(samplingNote("topK", openai, { topK: 40 })?.level).toBe("uncertain")
  expect(samplingNote("topK", anthropic, { topK: 40 })).toBeUndefined()
  expect(samplingNote("topK", gemini, { topK: 40 })).toBeUndefined()
  expect(samplingNote("topK", { package: "@opencode/ai/providers/mistral" }, { topK: 40 })?.level).toBe("dropped")
  expect(samplingNote("topK", {}, { topK: 40 })?.level).toBe("uncertain")
})

test("a model that takes no temperature drops it and warns about top-p", () => {
  const reasoning = { package: openai.package, temperature: false }
  expect(samplingNote("temperature", reasoning, { temperature: 0.5 })?.level).toBe("dropped")
  expect(samplingNote("topP", reasoning, { topP: 0.9 })?.level).toBe("uncertain")
  expect(samplingNote("temperature", { package: openai.package }, { temperature: 0.5 })).toBeUndefined()
})

test("temperature and top-p together are flagged on Anthropic only", () => {
  const both = { temperature: 0.5, topP: 0.9 }
  expect(samplingNote("temperature", anthropic, both)?.level).toBe("uncertain")
  expect(samplingNote("topP", anthropic, both)?.level).toBe("uncertain")
  expect(samplingNote("temperature", openai, both)).toBeUndefined()
  expect(samplingNote("topP", compatible, both)).toBeUndefined()
})

test("only settings that are on get a note", () => {
  expect(samplingNotes(compatible, {})).toEqual([])
  expect(samplingNotes(compatible, { temperature: 0.7, topP: 0.9 })).toEqual([])
  expect(samplingNotes(compatible, { topK: 40 }).map((item) => item.param)).toEqual(["topK"])
})

test("flags a setting the server refused earlier, ahead of other notes", () => {
  expect(samplingNotes({ package: "@opencode/ai/providers/openai-compatible", rejected: ["topK"] }, { topK: 40 })).toEqual([
    expect.objectContaining({ param: "topK", level: "rejected" }),
  ])
})

test("finds the turned-on settings an error message names", () => {
  const on = { temperature: 0.7, topP: 0.9, topK: 40 }
  expect(namedSettings("400: top_k: Extra inputs are not permitted", on)).toEqual(["topK"])
  expect(namedSettings("Unsupported parameter: 'temperature' and 'top_p'", on)).toEqual(["temperature", "topP"])
  expect(namedSettings("Unsupported parameter: top_k", { temperature: 1 })).toEqual([])
  expect(namedSettings("rate limited", on)).toEqual([])
})
