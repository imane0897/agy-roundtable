<div align="center">

<img src="assets/logo.svg" alt="Roundtable Logo" width="76" height="76" />

# Roundtable · AGY × Codex

**A three-way AI meeting room inside Antigravity for You, AGY, and your local Codex CLI.**

Get independent second opinions in parallel, run multi-round AI debates on autopilot, and switch models, thinking effort, and workspace permissions right from the side pane.

</div>

<p align="center">
  <img src="assets/screenshots/timeline-dark.png" alt="Roundtable Timeline View (Dark Theme)" width="820" />
</p>

## Why Roundtable?

When tackling tricky architecture trade-offs, code reviews, or debugging, asking a single model often leads to blind spots—and manually copy-pasting between two tools breaks your flow. **Roundtable** puts **You**, **AGY**, and **Codex** around the same table right inside your Antigravity workspace:

- **Parallel Independent Answers** — Ask once and have AGY and Codex answer simultaneously without seeing each other's drafts, preventing anchoring bias.
- **Auto Turn-Taking Debates** — Let AGY and Codex debate back and forth for 1–5 rounds automatically. Pause, resume, add `+1` round, chime in to steer the conversation at any time, or let them wrap up early once they reach consensus.
- **One-Click Peer Critique** — Trigger a quick critique round where each model reviews and challenges the other's latest response.
- **Uncluttered Headless AGY** — By default, AGY responds in a quiet background session so your main chat stays clean, while still referencing your current project context. Switch to main-chat mode anytime if you prefer.
- **Live Model, Effort & Permission Controls** — Change AGY's model and thinking effort, or Codex's model, reasoning effort, and sandbox permissions (`Read-Only`, `Workspace Write`, `Full Access`) on the fly.
- **Two Views, Light & Dark Themes** — Flip between a unified **Group Timeline** and a **Side-by-Side Comparison** layout that automatically follows Antigravity's theme.
- **Project-Isolated Rooms & Built for Long Threads** — Rooms stay organized by workspace so different projects never mix. Includes `⌘K` search and speaker filtering, round jumping, quote-to-reply, one-click code copy, and Markdown meeting minutes export.

---

## Screenshots

### Side-by-Side Comparison View (Light Theme)

Compare AGY and Codex proposals column-by-column to spot agreements, trade-offs, and blind spots at a glance.

<p align="center">
  <img src="assets/screenshots/split-light.png" alt="Roundtable Side-by-Side Split View (Light Theme)" width="860" />
</p>

### Live Model, Reasoning Effort & Sandbox Controls

Switch models, dial reasoning effort (`Low` / `Med` / `High` / `XHigh`), and control Codex's file permissions—defaulting to **Read-Only** to prevent accidental edits during exploration.

<p align="center">
  <img src="assets/screenshots/controls-dark.png" alt="Roundtable Model and Sandbox Controls" width="820" />
</p>

---

## Installation

### Prerequisites

- **Antigravity** desktop app
- **Node.js** 20 or newer
- **Python 3**
- **[Codex CLI](https://github.com/openai/codex)** installed and signed in (`codex` available in your shell)

### Setup

1. Clone and build the plugin:

   ```bash
   git clone https://github.com/imane0897/agy-roundtable.git
   cd agy-roundtable
   npm install
   npm run build
   ```

2. Link the plugin into Antigravity's plugins folder:

   ```bash
   ln -sfn "$(pwd)" ~/.gemini/config/plugins/roundtable
   ```

Antigravity automatically picks up the plugin—no app restart required.

---

## How to Use

### 1. Open Roundtable

- Click **`+`** in the top-right corner of any Antigravity conversation side pane and select **Roundtable**.
- Or simply ask AGY directly—for example: *"Open Roundtable and review this project's architecture with Codex."*

### 2. Ask a Question

Type your prompt in the composer at the bottom and press **Enter**:

- Choose who responds using the target selector on the left of the composer: **All** (both AGY & Codex), **AGY**, or **Codex**.
- By default, both models answer in **parallel** so you get two independent perspectives right away.

### 3. Critique or Auto-Debate

- **Peer Critique**: After any round, click the critique button in the composer toolbar to have AGY and Codex review each other's latest answers.
- **Auto Turn-Taking Relay**:
  - Click the **flow pill** on the right side of the top dock to pick a starting order (*Parallel*, *AGY First*, or *Codex First*) and the number of alternating rounds (`1` / `2` / `3` / `5`).
  - Or click the **Relay** button next to Send at any time to start an alternating back-and-forth based on the current discussion.
  - Use the live progress bar at the bottom to **Pause**, **Resume**, add **`+1` Round**, or **Stop**—or just type a message to step in as the host.

### 4. Tune Models & Permissions

Click the pills in the top dock to configure each participant without leaving the panel:

- **AGY pill**: Toggle between **Headless** (keeps your main chat clean) and **Main Chat**, pick a model and thinking effort, and choose whether headless AGY can read a digest of your main conversation.
- **Codex pill**: Pick any model available in your Codex CLI, adjust reasoning effort, reset Codex's conversation memory, or switch permissions between:
  - **Read-Only** *(default)* — safe for analysis, architecture reviews, and Q&A.
  - **Workspace Write** — allows Codex to edit files in the current workspace.
  - **Full Access** — removes sandbox restrictions (use with care).

### 5. Navigate, Organize & Export

- **Switch Views**: Toggle between **Timeline** and **Split** mode in the top-right header.
- **Switch or Create Rooms**: Click the room title in the top-left to switch between rooms for the current project, create a new room, or browse rooms from other projects in read-only mode.
- **Search & Quote**: Press `⌘K` (or `Ctrl+K`) to search messages and filter by speaker; click **Quote** on any reply to ask a targeted follow-up.
- **Workspace & Export**: Open the settings drawer (sliders icon in the top-right) to rename/clear rooms, adjust the working directory, or **export the entire discussion as Markdown**.
