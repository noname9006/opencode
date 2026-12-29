import { expect, test } from "bun:test"
import path from "node:path"
import { DialogSampling } from "../../src/component/dialog-sampling"
import { model, renderLocal } from "../fixture/local"
import { until } from "../fixture/turn"

test("top-p and top-k stay off until the user sets them, and \"off\" turns them back off", async () => {
  await using setup = await renderLocal({ models: [model("first")] })
  expect(setup.local.model.topP.current()).toBeUndefined()
  expect(setup.local.model.topK.current()).toBeUndefined()

  setup.dialog.replace(() => <DialogSampling />)
  await setup.waitForFrame((frame) => frame.includes("Advanced sampling") && frame.includes("Top P · off"))
  expect(setup.local.model.topP.current()).toBeUndefined()

  setup.local.model.topP.set(0.9)
  await setup.waitForFrame((frame) => frame.includes("Top P · 0.9") && frame.includes("Top K · off"))
  expect(setup.local.model.topP.current()).toBe(0.9)

  setup.local.model.topK.set(40)
  expect(setup.local.model.topK.current()).toBe(40)
  setup.local.model.topK.set(12.7)
  expect(setup.local.model.topK.current()).toBe(13)
  setup.local.model.topP.set(7)
  expect(setup.local.model.topP.current()).toBe(1)
  setup.local.model.topP.toggle()
  expect(setup.local.model.topP.current()).toBeUndefined()
  setup.local.model.topK.toggle()
  expect(setup.local.model.topK.current()).toBeUndefined()
})

test("top-p and top-k are remembered per model", async () => {
  await using setup = await renderLocal({ models: [model("first")] })
  setup.local.model.topP.set(0.85)
  setup.local.model.topK.set(20)
  await until(async () => {
    const saved = await Bun.file(path.join(setup.state, "model.json")).json()
    return saved.topP?.["provider/first"] === 0.85 && saved.topK?.["provider/first"] === 20
  })
})

test("a setting the model's API may refuse is reported for the current model", async () => {
  await using setup = await renderLocal({ models: [model("first")] })
  setup.local.model.topK.set(40)
  const notes = setup.local.model.samplingNotes()
  expect(notes.map((item) => item.param)).toEqual(["topK"])
  setup.local.model.topK.set(undefined)
  expect(setup.local.model.samplingNotes()).toEqual([])
})
