import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { useToast } from "../ui/toast"
import { DialogPrompt } from "../ui/dialog-prompt"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { useNewDesigns } from "../config"
import { TOP_K_MAX, TOP_K_MIN, TOP_P_MAX, TOP_P_MIN, validTopK, validTopP } from "../model-preference"
import type { SamplingParam } from "../sampling-support"
import { DialogTemperature } from "./dialog-temperature"

type Extra = Exclude<SamplingParam, "temperature">

const labels: Record<Extra, string> = { topP: "Top P", topK: "Top K" }

function warn(local: ReturnType<typeof useLocal>, toast: ReturnType<typeof useToast>, param: Extra) {
  const note = local.model.samplingNotes().find((item) => item.param === param)
  if (!note) return
  toast.show({
    title: `${labels[param]} may not work`,
    message: note.message,
    variant: "warning",
    duration: 8000,
  })
}

/** The advanced sampling settings, beside the temperature that stays the main control. Off sends none. */
export function DialogSampling() {
  const local = useLocal()
  const dialog = useDialog()
  const toast = useToast()
  const newDesigns = useNewDesigns()
  const show = (value: number | undefined) => (value === undefined ? "off" : String(value))
  const options = createMemo(() => {
    const notes = local.model.samplingNotes()
    const note = (param: Extra) => notes.find((item) => item.param === param)
    return [
      {
        value: "topP",
        title: `Top P · ${show(local.model.topP.current())}`,
        description: note("topP")?.message ?? `Nucleus sampling, ${TOP_P_MIN} to ${TOP_P_MAX}`,
        onSelect: () => dialog.replace(() => <DialogSamplingValue param="topP" />),
      },
      {
        value: "topK",
        title: `Top K · ${show(local.model.topK.current())}`,
        description: note("topK")?.message ?? `Keeps the ${TOP_K_MIN} to ${TOP_K_MAX} likeliest tokens`,
        onSelect: () => dialog.replace(() => <DialogSamplingValue param="topK" />),
      },
      {
        value: "check",
        title: "Check server",
        description: "Read the server's defaults and the values it applied to the last request (llama.cpp, SGLang)",
        onSelect: async () => {
          const result = await local.model.checkServer()
          if (!result)
            return toast.show({
              title: "No sampling info",
              message:
                "This server does not report its sampling settings, or it has no configured base URL. Chat endpoints do not echo them.",
              variant: "info",
              duration: 8000,
            })
          const list = (values: { temperature?: number; topP?: number; topK?: number }) =>
            [
              values.temperature !== undefined && `temp ${values.temperature}`,
              values.topP !== undefined && `top_p ${values.topP}`,
              values.topK !== undefined && `top_k ${values.topK}`,
            ]
              .filter(Boolean)
              .join(" · ") || "none"
          const diff = result.differences.map((item) => `${item.param}: sent ${item.sent}, server used ${item.applied}`)
          toast.show({
            title: diff.length > 0 ? `${result.backend}: a setting was not applied` : `${result.backend} defaults`,
            message:
              diff.length > 0
                ? diff.join("; ")
                : `Defaults ${list(result.defaults)}${result.applied ? `. Last request used ${list(result.applied)}.` : ""}`,
            variant: diff.length > 0 ? "warning" : "info",
            duration: 10000,
          })
        },
      },
      {
        value: "temperature",
        title: "Temperature…",
        description: "Back to the main setting",
        onSelect: () => dialog.replace(() => <DialogTemperature />),
      },
    ]
  })

  return (
    <DialogSelect<string>
      options={options()}
      title="Advanced sampling"
      description="Sent only when set; models and servers that ignore them are flagged"
      renderFilter={!newDesigns()}
      flat={true}
    />
  )
}

function DialogSamplingValue(props: { param: Extra }) {
  const local = useLocal()
  const dialog = useDialog()
  const toast = useToast()
  const control = () => (props.param === "topP" ? local.model.topP : local.model.topK)
  const range = props.param === "topP" ? `${TOP_P_MIN} to ${TOP_P_MAX}` : `a whole number, ${TOP_K_MIN} to ${TOP_K_MAX}`
  return (
    <DialogPrompt
      title={labels[props.param]}
      placeholder={`${range}, or "off"`}
      value={String(control().current() ?? "")}
      onConfirm={(text) => {
        const trimmed = text.trim().toLowerCase()
        if (trimmed === "" || trimmed === "off" || trimmed === "default") {
          control().set(undefined)
          return dialog.replace(() => <DialogSampling />)
        }
        const value = Number(trimmed)
        const valid = props.param === "topP" ? validTopP(value) : validTopK(value)
        if (!valid)
          return toast.show({ message: `Enter ${range}, or "off" to send none`, variant: "warning" })
        control().set(value)
        warn(local, toast, props.param)
        dialog.replace(() => <DialogSampling />)
      }}
      onCancel={() => dialog.replace(() => <DialogSampling />)}
    />
  )
}
