import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { PromptMetadataRow } from "../../src/component/prompt/metadata"
import { renderLocal } from "../fixture/local"

const row = (temperature?: { text: string; on: boolean }) => () => (
  <PromptMetadataRow
    mode="normal"
    agent="Build"
    auto={false}
    model="Claude Sonnet"
    provider="Anthropic"
    variant="high"
    temperature={temperature}
    muted={false}
    highlight={RGBA.fromHex("#44aaff")}
    agentAlpha={1}
    modelAlpha={1}
    variantAlpha={1}
    temperatureAlpha={1}
  />
)

test("shows the temperature beside the model and effort, as default or as the chosen value", async () => {
  await using setup = await renderLocal()
  setup.dialog.replace(row({ text: "temp default", on: false }))
  await setup.waitForFrame((frame) => frame.includes("Claude Sonnet"))
  expect(setup.captureCharFrame()).toContain("Claude Sonnet Anthropic · high · temp default")

  setup.dialog.replace(row({ text: "temp 0.7", on: true }))
  await setup.waitForFrame((frame) => frame.includes("temp 0.7"))
  expect(setup.captureCharFrame()).toContain("Claude Sonnet Anthropic · high · temp 0.7")

  setup.dialog.replace(row(undefined))
  await setup.waitForFrame((frame) => frame.includes("Claude Sonnet") && !frame.includes("temp"))
})
