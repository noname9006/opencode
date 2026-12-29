import { afterAll, beforeAll, expect, test } from "bun:test"
import { readServerSampling, samplingDifferences, serverRoot } from "../src/server-sampling"

// Response shapes captured from llama-server b13412 (floats are float32 noise) and the SGLang docs.
const llama = {
  "/props": { default_generation_settings: { params: { temperature: 0.800000011920929, top_p: 0.949999988079071, top_k: 40 } } },
  "/slots": [
    { id: 0, id_task: 3, params: { temperature: 0.699999988079071, top_p: 0.8999999761581421, top_k: 7 } },
    { id: 1, id_task: 1, params: { temperature: 1, top_p: 1, top_k: 1 } },
  ],
}
const sglang = { "/model_info": { preferred_sampling_params: '{"temperature":0.6,"top_p":0.95,"top_k":20}' } }

const servers: Record<string, ReturnType<typeof Bun.serve>> = {}
beforeAll(() => {
  const make = (routes: Record<string, unknown>) =>
    Bun.serve({
      port: 0,
      fetch: (request) => {
        const body = routes[new URL(request.url).pathname]
        return body === undefined ? new Response("no", { status: 404 }) : Response.json(body)
      },
    })
  servers.llama = make(llama)
  servers.sglang = make(sglang)
  servers.plain = make({})
})
afterAll(() => Object.values(servers).forEach((server) => server.stop(true)))

test("reads llama.cpp defaults and the values its newest slot applied", async () => {
  expect(await readServerSampling(`http://localhost:${servers.llama.port}/v1`)).toEqual({
    backend: "llama.cpp",
    defaults: { temperature: 0.8, topP: 0.95, topK: 40 },
    applied: { temperature: 0.7, topP: 0.9, topK: 7 },
  })
})

test("reads SGLang's preferred sampling params", async () => {
  expect(await readServerSampling(`http://localhost:${servers.sglang.port}`)).toEqual({
    backend: "sglang",
    defaults: { temperature: 0.6, topP: 0.95, topK: 20 },
  })
})

test("answers undefined for servers without the endpoints or nothing listening", async () => {
  expect(await readServerSampling(`http://localhost:${servers.plain.port}/v1`)).toBeUndefined()
  expect(await readServerSampling("http://localhost:9/v1", { timeout: 500 })).toBeUndefined()
})

test("lists the settings the server applied differently", () => {
  expect(samplingDifferences({ temperature: 0.7, topK: 7 }, { temperature: 0.7, topP: 0.9, topK: 40 })).toEqual([
    { param: "topK", sent: 7, applied: 40 },
  ])
  expect(samplingDifferences({ topP: 0.9 }, undefined)).toEqual([])
})

test("strips the OpenAI /v1 suffix to reach native endpoints", () => {
  expect(serverRoot("http://host:8080/v1/")).toBe("http://host:8080")
  expect(serverRoot("http://host:8080/proxy")).toBe("http://host:8080/proxy")
})
