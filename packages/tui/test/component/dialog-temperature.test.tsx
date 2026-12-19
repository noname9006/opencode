import { expect, test } from "bun:test"
import { CliRenderEvents, InputRenderable } from "@opentui/core"
import { once } from "node:events"
import path from "node:path"
import { DialogTemperature } from "../../src/component/dialog-temperature"
import { model, renderLocal } from "../fixture/local"
import { until } from "../fixture/turn"

test("temperature stays off, with the provider's default, until the user picks a value", async () => {
  await using setup = await renderLocal({ models: [model("first")] })
  expect(setup.local.model.temperature.supported()).toBe(true)
  expect(setup.local.model.temperature.current()).toBeUndefined()

  setup.dialog.replace(() => <DialogTemperature />)
  await setup.waitForFrame((frame) => frame.includes("Temperature") && frame.includes("Default"))
  if (!(setup.renderer.currentFocusedRenderable instanceof InputRenderable))
    await once(setup.renderer, CliRenderEvents.FOCUSED_RENDERABLE)
  await setup.mockInput.typeText("0.7")
  await setup.renderOnce()
  setup.mockInput.pressEnter()
  await setup.waitFor(() => setup.dialog.stack.length === 0)
  expect(setup.local.model.temperature.current()).toBe(0.7)

  setup.local.model.temperature.toggle()
  expect(setup.local.model.temperature.current()).toBeUndefined()
  setup.local.model.temperature.toggle()
  // Turning it on starts from what most providers use when none is sent.
  expect(setup.local.model.temperature.current()).toBe(1)
})

test("temperature is remembered per model and kept within the accepted range", async () => {
  await using setup = await renderLocal({ models: [model("first")] })
  setup.local.model.temperature.set(5)
  expect(setup.local.model.temperature.current()).toBe(2)
  setup.local.model.temperature.set(0.33)
  expect(setup.local.model.temperature.current()).toBe(0.3)
  await until(async () => {
    const saved = await Bun.file(path.join(setup.state, "model.json")).json()
    return saved.temperature?.["provider/first"] === 0.3
  })
})

test("a model that takes no temperature offers none", async () => {
  const none = model("first")
  await using setup = await renderLocal({
    models: [{ ...none, capabilities: { ...none.capabilities, temperature: false } }],
  })
  expect(setup.local.model.temperature.supported()).toBe(false)
})
