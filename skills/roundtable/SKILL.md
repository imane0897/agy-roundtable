---
name: roundtable
description: >-
  Start or facilitate a 3-way Roundtable meeting between the User, AGY, and local
  Codex CLI inside Antigravity's side pane. Use when the user asks to open the
  roundtable, discuss with Codex together, compare AGY and Codex opinions side by
  side, or run a cross-critique round between AGY and Codex.
---

# Roundtable (User × AGY × Codex)

This plugin provides an interactive side-pane Roundtable panel (`Roundtable`) where
the User, AGY, and local Codex CLI participate together with parallel independent
replies, group timeline / side-by-side views, and live Codex model & sandbox controls.

## When the user asks to start or open a Roundtable

1. Always call `roundtable_open` passing `workspacePath` (your active workspace
   directory) and `conversationId` (your current Conversation ID) so the Roundtable
   room binds immediately and exclusively to this conversation's workspace.
2. If the user only asked to open the panel without a topic yet, let them know the
   panel is open and they can speak directly inside the right-hand Roundtable panel
   (supports parallel independent replies, automatic alternating AGY ↔ Codex turn-taking
   relays for 1–5 rounds with pause/resume/extend/consensus stop, group timeline &
   side-by-side views, auto-synced workspace, and live Codex model & sandbox controls).

## When the user poses a topic directly in the main AGY chat for the Roundtable

1. Call `roundtable_open` if the panel isn't open yet.
2. Call `roundtable_ask_codex` with `prompt` set to the user's question and
   `waitForReply: false` (default) so Codex runs **in parallel** while you think
   independently. Note the returned `roomId` and `agyMessageId`.
3. Form your own independent answer (do not wait for Codex during parallel mode),
   then call `roundtable_post_agy_reply(roomId, messageId=agyMessageId, content=...)`
   to publish your statement into the shared timeline, and reply normally in chat.

## When the user asks to review what Codex said or summarize the meeting

1. Call `roundtable_get_context` to read the latest messages from all three parties.
2. Synthesize points of agreement, concrete disagreements, and next steps.
