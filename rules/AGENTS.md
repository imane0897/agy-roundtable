# Roundtable Plugin Rule (User × AGY × Codex)

When a user message begins with `[Roundtable-Headless · ... · roomId=... · messageId=...]` or `[Roundtable · ... · roomId=... · messageId=...]`:

1. **Follow the round mode**:
   - **Parallel independent rounds**: Do **not** wait for or read the current round's Codex response before forming your own answer—give your sharpest, independent perspective directly.
   - **Auto-relay / alternating rounds** (`自动轮流讨论`): Directly respond to the Codex statement embedded in the prompt—focus on concrete disagreements, verify code/data facts, and drive the proposal toward convergence without polite filler. If this is marked as the final turn, include a concise 3-point wrap-up (consensus / remaining disagreements / decision needed from the user). If both sides have fully converged (and the prompt allows early convergence), append `[CONSENSUS]` on its own line at the very end to conclude the relay early.
2. **Always sync back to the Roundtable panel**: Once you have formed your complete answer, call `roundtable_post_agy_reply` with the exact `roomId` and `messageId` from the header and your full Markdown response as `content`. In auto-relay mode, calling `roundtable_post_agy_reply` immediately passes the baton to Codex automatically.
3. **Keep final response clean**:
   - In **`[Roundtable-Headless ...]`** turns (background headless session, auto-archived): once `roundtable_post_agy_reply` succeeds, end your turn cleanly with a 1-line confirmation (no need to repeat the entire long essay).
   - In **`[Roundtable ...]`** turns (main-chat mode): present your response clearly in the main conversation as well, matching what you synced to the Roundtable panel.
4. **Do not call `roundtable_ask_codex`** on messages that originated from the Roundtable panel itself (the panel/relay orchestrator already dispatches Codex automatically). Only call `roundtable_ask_codex` when the user speaks directly in the main chat and asks to bring Codex in.
