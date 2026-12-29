# This fork

A fork of [OpenCode](https://github.com/anomalyco/opencode) with two additions:

1. **Sampling you control** in the TUI: temperature, plus top-p and top-k as advanced settings.
2. **GitHub automation** that follows upstream releases, builds the binaries, and makes `opencode upgrade` use this fork.

## Temperature

OpenCode sends no temperature of its own; the provider default applies unless a plugin hook or an agent's `request.body` sets one. This fork adds a per-model setting that only you change.

- It shows in the prompt's status row next to the model and its effort (variant): `temp default` (muted) while it's off, `temp 0.7` (highlighted) when it's on.
- Change it with the `/temperature` slash command (alias `/temp`) or "Set model temperature" in the command palette. Pick `Default` to turn it off, a preset (0, 0.2, 0.5, 0.7, 1, 1.2, 1.5), or `Custom…` for any value from 0 to 2. Bind `temperature.list` in your keybinds to open it with a key.
- It is remembered per model (`model.json`, next to your recent/favorite models) and stored on the session, so a session keeps its temperature when you resume it.
- The control is hidden for models that don't accept a temperature (`capabilities.temperature === false`).
- Plugin hooks and agent config can still override it, as they could before.

Only the TUI has the control; the desktop app does not.

## Top P, Top K and server checks

- `/sampling` (aliases `/top_p`, `/top_k`; also "Advanced" in the temperature dialog) sets Top P (0 to 1) and Top K (0 to 1000). Both are off by default and sent only when you turn them on; they are stored per model and per session like temperature.
- Top K goes out as the non-standard `top_k` field on OpenAI-compatible endpoints, which llama.cpp, vLLM and LM Studio read. Ollama's `/v1` endpoint drops it and OpenAI's own API rejects it.
- The status row shows `temp 0.7 · top_p 0.9 · top_k 40` and a `⚠` when the model's API drops or may refuse a setting that is on.
- **Check server** (in the sampling dialog) reads the server's own endpoints: llama.cpp `/props` (defaults) and `/slots` (what the last request applied), SGLang `/model_info`. Chat endpoints echo nothing, so other servers answer "no info". It needs the provider's `settings.baseURL` in your config.
- When a request fails with an error that names a setting you turned on, the model is flagged for it (stored in `model.json`). Setting a new value clears the flag.

## Automation

| Workflow                                                 | What it does                                                                                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`fork-sync.yml`](.github/workflows/fork-sync.yml)       | Every 3 hours (or on demand) merges upstream's latest **release tag** into `dev`, pushes, and starts `fork-release.yml`. A conflict opens an issue.             |
| [`fork-release.yml`](.github/workflows/fork-release.yml) | On every push to `dev` (or on demand) builds the CLI for all 12 targets and publishes the GitHub release `v<upstream version>-fork.<n>` (e.g. `v2.6.4-fork.1`). |

Each release has the per-platform archives, the npm-style packages `opencode upgrade` installs from, `SHA256SUMS`, and an `install` script.

### One-time setup

1. **Actions permissions** — Settings → Actions → General → Workflow permissions: _Read and write permissions_.
2. **`FORK_SYNC_TOKEN` secret** — a personal access token (classic: `repo` + `workflow`; or fine-grained with Contents, Workflows, Issues and Actions write on this repo; Actions lets `fork-sync` start `fork-release`), saved under Settings → Secrets and variables → Actions. Merging an upstream release that changes `.github/workflows` can't be pushed with the built-in token. Without the secret, those merges fail with a clear git error and everything else still works.
3. **Disable the inherited upstream workflows** — Actions tab → each workflow except `fork-sync` and `fork-release` → Disable. They are upstream's CI and release jobs and will fail or add noise here. (Upstream's `release.yml` already refuses to run outside `anomalyco/opencode`.)
4. Merge this work into `dev`. The workflows run from the default branch (`dev`); the first push builds `v<base version>-fork.1`, and the first scheduled sync follows upstream from there.

Run them by hand from the Actions tab (_Run workflow_); `fork-sync` takes an optional upstream tag, `fork-release` an optional `force`.

### Install and update

```sh
curl -fsSL https://github.com/noname9006/opencode/releases/latest/download/install | bash
```

Builds from `fork-release.yml` have the fork's repository baked in (`OPENCODE_UPDATE_REPO`), so `opencode upgrade` checks this fork's latest release and, for the curl install method, installs from that release's `install` script. Set `OPENCODE_UPDATE_REPO=owner/repo` at runtime to point a build at another fork. Package-manager installs (brew, winget) still follow their own registries.

macOS and Windows binaries are not signed or notarized.

### Keeping merges easy

Fork-only code lives in new files where possible (`dialog-temperature.tsx`, `.github/fork/`, the two workflows). Edits to upstream files are small and additive, so release merges rarely conflict. When one does, the issue opened by `fork-sync` lists the files.
