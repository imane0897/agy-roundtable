<div align="center">

<img src="assets/logo.svg" alt="Roundtable Logo" width="72" height="72" />

# Roundtable · AGY × Codex

**A 3-way AI meeting room in Antigravity for You, AGY, and local Codex CLI.**

</div>

<p align="center">
  <img src="assets/screenshots/timeline-dark.png" alt="Roundtable Timeline View (Dark Theme)" width="820" />
</p>

## Features

- **Parallel Independent Answers** — Ask once; AGY and Codex answer simultaneously without seeing each other's drafts.
- **Auto-Relay & Peer Critique** — Run 1–5 automated alternating rounds with **Pause / Resume / +1 Round / Stop**, early consensus stop, or one-click mutual critique.
- **Headless AGY Mode** — Runs AGY in a quiet background session by default so your main chat stays clean, with full model and thinking-effort control.
- **Live Model & Sandbox Switching** — Switch AGY/Codex models, reasoning effort (`Low`–`XHigh`), and Codex permissions (`Read-only`, `Workspace`, `Full Access`) right inside the panel.
- **Timeline & Split Views** — Toggle between a unified chat timeline and a side-by-side comparison view in Light or Dark theme.
- **Project-Scoped Rooms** — Rooms stay isolated per workspace, with `⌘K` search, quote-to-reply, and Markdown export.

## More Views

<p align="center">
  <img src="assets/screenshots/split-light.png" alt="Roundtable Split Comparison View (Light Theme)" width="860" />
</p>

<p align="center">
  <img src="assets/screenshots/controls-dark.png" alt="Roundtable Model and Sandbox Controls" width="820" />
</p>

## Installation

Requires **Antigravity**, **Node.js 20+**, **Python 3**, and a signed-in **[Codex CLI](https://github.com/openai/codex)**.

```bash
git clone https://github.com/imane0897/agy-roundtable.git
cd agy-roundtable
npm install && npm run build
ln -sfn "$(pwd)" ~/.gemini/config/plugins/roundtable
```

Antigravity detects the plugin automatically—no restart needed.

## Usage

1. **Open**: Click **`+`** in any conversation's side pane and choose **Roundtable** (or ask AGY to open Roundtable).
2. **Ask**: Type a prompt and press **Enter**. Pick **All**, **AGY**, or **Codex** in the composer to choose who replies.
3. **Debate**: Click **Critique** for a one-round review, or click the **Parallel / Relay** pill (or **Relay** button) to start multi-round alternating debates—type anytime to chime in.
4. **Configure**: Click the **AGY** or **Codex** pills in the top dock to change models, reasoning effort, Headless vs. Main Chat mode, or Codex sandbox permissions.
5. **Organize**: Switch between **Timeline** and **Split** in the header, press `⌘K` to search, click the room title to switch/create rooms, or open the sliders menu to export Markdown minutes.
