import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { useToast } from "../ui/toast"
import { DialogPrompt } from "../ui/dialog-prompt"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { useNewDesigns } from "../config"
import { DialogSampling } from "./dialog-sampling"
import { TEMPERATURE_MAX, TEMPERATURE_MIN, validTemperature } from "../model-preference"

const presets = [0, 0.2, 0.5, 0.7, 1, 1.2, 1.5]

/** Off sends no temperature, so the provider's own default applies; on sends the chosen value with every request. */
export function DialogTemperature() {
  const local = useLocal()
  const dialog = useDialog()
  const newDesigns = useNewDesigns()
  const current = () => local.model.temperature.current()

  const options = createMemo(() => [
    {
      value: "default",
      title: "Default",
      description: "Off: send none, the provider decides",
      onSelect: () => {
        dialog.clear()
        local.model.temperature.set(undefined)
      },
    },
    ...presets.map((value) => ({
      value: String(value),
      title: String(value),
      onSelect: () => {
        dialog.clear()
        local.model.temperature.set(value)
      },
    })),
    {
      value: "custom",
      title: "Custom…",
      description: `A number from ${TEMPERATURE_MIN} to ${TEMPERATURE_MAX}`,
      onSelect: () => dialog.replace(() => <DialogTemperatureValue />),
    },
    {
      value: "advanced",
      title: "Advanced: Top P, Top K…",
      description: "Extra sampling settings, off by default",
      onSelect: () => dialog.replace(() => <DialogSampling />),
    },
  ])

  return (
    <DialogSelect<string>
      options={options()}
      title="Temperature"
      description="Sampling temperature for this model"
      renderFilter={!newDesigns()}
      current={current() === undefined ? "default" : presets.includes(current()!) ? String(current()) : "custom"}
      flat={true}
    />
  )
}

function DialogTemperatureValue() {
  const local = useLocal()
  const dialog = useDialog()
  const toast = useToast()
  return (
    <DialogPrompt
      title="Temperature"
      placeholder={`${TEMPERATURE_MIN} to ${TEMPERATURE_MAX}`}
      value={String(local.model.temperature.current() ?? "")}
      onConfirm={(text) => {
        const value = Number(text.trim())
        if (text.trim() === "" || !validTemperature(value))
          return toast.show({
            message: `Enter a number from ${TEMPERATURE_MIN} to ${TEMPERATURE_MAX}`,
            variant: "warning",
          })
        local.model.temperature.set(value)
        dialog.clear()
      }}
      onCancel={() => dialog.clear()}
    />
  )
}
