import { expect, test } from "bun:test"
import path from "node:path"
import { createModelPreferenceRepository, decodeModelPreference } from "../src/model-preference"
import { tmpdir } from "./fixture/fixture"

test("repairs known model preferences and preserves unrelated fields", () => {
  expect(
    decodeModelPreference({
      unrelated: { keep: true },
      recent: [{ providerID: "openai", modelID: "gpt-5", ignored: true }, null],
      favorite: "malformed",
      variant: { "openai/gpt-5": "high", default: "default", invalid: 42 },
      temperature: { "openai/gpt-5": 0.7, "openai/gpt-4": 3, "openai/gpt-3": "hot", "openai/o3": 0 },
      topP: { "openai/gpt-5": 0.9, "openai/gpt-4": 1.5, "openai/o3": "x" },
      topK: { "openai/gpt-5": 40, "openai/gpt-4": 2.5, "openai/o3": -1, "openai/o4": 0 },
    }),
  ).toEqual({
    unrelated: { keep: true },
    recent: [{ providerID: "openai", modelID: "gpt-5" }],
    favorite: [],
    variant: { "openai/gpt-5": "high", default: "default" },
    temperature: { "openai/gpt-5": 0.7, "openai/o3": 0 },
    topP: { "openai/gpt-5": 0.9 },
    topK: { "openai/gpt-5": 40, "openai/o4": 0 },
    rejected: {},
  })
})

test("keeps a model's temperature off until the user turns it on", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "model.json")
  const repository = createModelPreferenceRepository(file)
  const openai = { providerID: "openai", modelID: "gpt-5" }
  const anthropic = { providerID: "anthropic", modelID: "sonnet" }

  await repository.saveTemperature(openai, 0.3)
  await repository.saveTemperature(anthropic, 0)
  expect((await Bun.file(file).json()).temperature).toEqual({ "openai/gpt-5": 0.3, "anthropic/sonnet": 0 })

  // Off removes the entry instead of storing a value, so the provider's own default applies again.
  await repository.saveTemperature(openai, undefined)
  expect((await Bun.file(file).json()).temperature).toEqual({ "anthropic/sonnet": 0 })
})

test("atomically serializes model preference updates", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "model.json")
  await Bun.write(file, JSON.stringify({ unrelated: "keep", favorite: [], variant: {} }))
  const repository = createModelPreferenceRepository(file)
  const openai = { providerID: "openai", modelID: "org/gpt-5" }
  const anthropic = { providerID: "anthropic", modelID: "claude/sonnet" }

  await Promise.all([
    repository.addRecent(openai),
    repository.saveVariant(openai, "high"),
    repository.saveVariant(anthropic, "low"),
  ])
  expect(await Bun.file(file).json()).toEqual({
    unrelated: "keep",
    recent: [openai],
    favorite: [],
    variant: { "openai/org/gpt-5": "high", "anthropic/claude/sonnet": "low" },
    temperature: {},
    topP: {},
    topK: {},
    rejected: {},
  })

  await repository.saveVariant(openai, "default")
  expect(await repository.resolveVariant(openai)).toBeUndefined()
  expect((await Bun.file(file).json()).variant).toEqual({
    "openai/org/gpt-5": "default",
    "anthropic/claude/sonnet": "low",
  })
})
