#!/usr/bin/env python3
"""Lightweight AGY lifecycle hook for the Roundtable plugin.

Responsibilities:
1. Headless Roundtable sessions (`[Roundtable-Headless · ...]`):
   - NEVER overwrite `active-context.json`, `conversations.json`, or `room.conversationId`.
   - Zero-token model & thinking effort routing on PreInvocation (invocationNum == 0):
     If the header specifies `targetModel=<modelId>` and the spawned bootstrap conversation's
     `modelName` differs (and `redirected=1` is not set), spawns the exact-model headless
     conversation in the same `projectId` via `ConversationService/CreateConversation` using
     the full untruncated prompt from `pending-prompts/<messageId>.txt`, redirects Roundtable's
     live watcher to the new conversation, archives the empty bootstrap conversation, and
     returns `{"terminationBehavior": "terminate"}` BEFORE any model call (0 tokens spent!).
   - IMPORTANT: Never archive the active headless conversation during PreInvocation (archiving
     before completion can stall execution). Always archive cleanly in the `Stop` hook!
   - On Stop (NO_TOOL_CALL): safety-net fallback if AGY didn't call `roundtable_post_agy_reply`,
     plus auto-archive (`archived: true`) so the left sidebar stays spotless.
2. Normal foreground conversations (and optional main-chat Roundtable mode):
   - Record per-conversation workspace & model metadata in `conversations.json` and update
     `active-context.json` on top-level non-archived foreground turns (ignoring child subagents,
     archived conversations, and automated/background tagged conversations).
"""

import json
import os
import re
import sys
import time
import urllib.request

_HEADLESS_TAG_RE = re.compile(r"\[Roundtable-Headless\s*·")
_ROOM_ID_RE = re.compile(r"\broomId=(room_[a-zA-Z0-9_-]+)\b")
_MSG_ID_RE = re.compile(r"\bmessageId=(agy_[a-zA-Z0-9_-]+)\b")
_ROUND_NUM_RE = re.compile(r"\bRound #(\d+)\b")
_TARGET_MODEL_RE = re.compile(r"\btargetModel=([a-zA-Z0-9_.:-]+)\b")
_REDIRECTED_RE = re.compile(r"\bredirected=1\b")
_IGNORED_CONV_TAGS = {"roundtable-headless", "automation"}


def _get_data_dir() -> str:
    plugin_data = os.environ.get("PLUGIN_DATA")
    if plugin_data and plugin_data.strip():
        return os.path.expanduser(plugin_data.strip())
    app_data = os.environ.get("ANTIGRAVITY_APP_DATA_DIR") or "~/.gemini/antigravity"
    return os.path.join(os.path.expanduser(app_data), "plugin_data", "roundtable")


def _atomic_write_json(path: str, data: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{time.time_ns()}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, json.dumps(data, ensure_ascii=False).encode("utf-8"))
    finally:
        os.close(fd)
    os.replace(tmp, path)


def _read_json_safe(path: str) -> dict:
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _conv_rpc(method: str, body: dict, timeout: float = 1.2) -> dict | None:
    ls_addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS")
    csrf = os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
    if not ls_addr or not csrf:
        return None
    try:
        req = urllib.request.Request(
            f"http://{ls_addr}/product.v1.ConversationService/{method}",
            data=json.dumps(body).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Connect-Protocol-Version": "1",
                "x-antigravity-csrf-token": csrf,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
            return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _get_conv_flags(conv_id: str, payload: dict, data_dir: str) -> dict:
    if not conv_id:
        return {"ignore": False}
    if payload.get("parentConversationId"):
        return {"ignore": True, "isSubagent": True}

    cache_path = os.path.join(data_dir, "conv-meta-cache.json")
    cache = _read_json_safe(cache_path)
    cached = cache.get(conv_id)
    if isinstance(cached, dict) and (time.time() - int(cached.get("ts") or 0) < 300):
        return cached

    info = _conv_rpc("GetConversation", {"conversationId": conv_id}, timeout=0.4)
    if not isinstance(info, dict):
        return {"ignore": False}

    meta = info.get("metadata") if isinstance(info.get("metadata"), dict) else {}
    ann = info.get("annotations") if isinstance(info.get("annotations"), dict) else {}
    is_sub = bool(meta.get("parentConversationId"))
    is_archived = bool(ann.get("archived"))
    tags = set()
    for src in (meta.get("tags"), ann.get("tags")):
        if isinstance(src, list):
            for t in src:
                if isinstance(t, str):
                    tags.add(t.strip().lower())
    is_automated = bool(tags & _IGNORED_CONV_TAGS)
    project_id = str(meta.get("projectId") or "")

    flags = {
        "ignore": is_sub or is_archived or is_automated,
        "isSubagent": is_sub,
        "isArchived": is_archived,
        "isAutomated": is_automated,
        "projectId": project_id or None,
        "ts": int(time.time()),
    }
    cache[conv_id] = flags
    if len(cache) > 120:
        sorted_items = sorted(
            cache.items(), key=lambda kv: int((kv[1] or {}).get("ts") or 0), reverse=True
        )[:120]
        cache = dict(sorted_items)
    try:
        _atomic_write_json(cache_path, cache)
    except Exception:
        pass
    return flags


def _has_open_agy_message(
    state_path: str,
    conversation_id: str,
    room_id: str = "",
    message_id: str = "",
) -> bool:
    state = _read_json_safe(state_path)
    rooms = state.get("rooms")
    if not isinstance(rooms, dict):
        return False

    candidates = []
    if room_id and isinstance(rooms.get(room_id), dict):
        candidates.append(rooms[room_id])
    if conversation_id:
        for room in rooms.values():
            if isinstance(room, dict) and room.get("conversationId") == conversation_id:
                candidates.append(room)
    active_id = state.get("activeRoomId")
    if not candidates and active_id and isinstance(rooms.get(active_id), dict):
        candidates.append(rooms[active_id])

    for room in candidates:
        for msg in reversed(room.get("messages") or []):
            if not isinstance(msg, dict) or msg.get("speaker") != "agy":
                continue
            if message_id and msg.get("id") != message_id:
                continue
            if msg.get("status") in ("pending", "streaming"):
                return True
            if message_id and msg.get("id") == message_id:
                return False
    return False


def _read_full_step(transcript_path: str, step_index: int) -> dict | None:
    full_path = os.path.join(os.path.dirname(transcript_path), "transcript_full.jsonl")
    if not os.path.isfile(full_path):
        return None
    try:
        with open(full_path, "r", encoding="utf-8") as f:
            for line in f:
                if (
                    f'"step_index":{step_index}' not in line
                    and f'"step_index": {step_index}' not in line
                ):
                    continue
                obj = json.loads(line)
                if obj.get("step_index") == step_index:
                    return obj
    except Exception:
        return None
    return None


def _extract_latest_agy_reply(transcript_path: str) -> tuple[str, dict | None, str | None]:
    if not transcript_path or not os.path.isfile(transcript_path):
        return "", None, None

    latest_step = None
    try:
        with open(transcript_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or '"PLANNER_RESPONSE"' not in line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if obj.get("type") != "PLANNER_RESPONSE":
                    continue
                tool_calls = obj.get("tool_calls")
                content = obj.get("content")
                if (not tool_calls) and isinstance(content, str) and content.strip():
                    latest_step = obj
    except Exception:
        return "", None, None

    if not latest_step:
        return "", None, None

    truncated = latest_step.get("truncated_fields") or []
    if isinstance(truncated, list) and "content" in truncated:
        step_idx = latest_step.get("step_index")
        if isinstance(step_idx, int):
            full_step = _read_full_step(transcript_path, step_idx)
            if full_step and isinstance(full_step.get("content"), str):
                latest_step = full_step

    content = str(latest_step.get("content") or "").strip()
    model = latest_step.get("model") if isinstance(latest_step.get("model"), str) else None
    usage = {
        "inputTokens": latest_step.get("input_tokens"),
        "cachedInputTokens": latest_step.get("cache_read_tokens"),
        "outputTokens": latest_step.get("output_tokens"),
    }
    usage = {k: v for k, v in usage.items() if isinstance(v, int)}
    return content, (usage or None), model


def _load_full_pending_prompt(data_dir: str, msg_id: str, fallback_text: str) -> str:
    if msg_id:
        safe_id = re.sub(r"[^a-zA-Z0-9_.-]", "", msg_id)
        p = os.path.join(data_dir, "pending-prompts", f"{safe_id}.txt")
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    text = f.read()
                    if text.strip():
                        return text
            except Exception:
                pass
    return fallback_text


def _inject_redirected_flag(prompt_text: str) -> str:
    if _REDIRECTED_RE.search(prompt_text):
        return prompt_text
    # Append " · redirected=1" inside the opening [Roundtable-Headless · ...] bracket
    idx = prompt_text.find("]")
    if idx > 0:
        return prompt_text[:idx] + " · redirected=1" + prompt_text[idx:]
    return prompt_text + "\n[redirected=1]"


def _models_equivalent(actual_model: str, target_model: str) -> bool:
    a = (actual_model or "").strip().lower()
    t = (target_model or "").strip().lower()
    if not a or not t:
        return False
    if a == t:
        return True
    # Treat tiered runtime variants as matching when the base family+effort matches
    if a.replace("-tiered-", "-") == t.replace("-tiered-", "-"):
        return True
    return False


def _handle(argv_event: str) -> tuple[str, dict]:
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    if not isinstance(payload, dict):
        payload = {}

    event_name = argv_event or str(payload.get("hookEventName") or "")
    conv_id = str(payload.get("conversationId") or "")
    workspace_paths = payload.get("workspacePaths") or []
    if not isinstance(workspace_paths, list):
        workspace_paths = []
    primary_ws = str(workspace_paths[0]) if workspace_paths else ""
    cwd = str(payload.get("cwd") or primary_ws)
    effective_cwd = primary_ws or cwd
    model_name = str(payload.get("modelName") or "")
    transcript_path = str(payload.get("transcriptPath") or "")
    last_user_input = str(payload.get("lastUserInput") or "")

    room_match = _ROOM_ID_RE.search(last_user_input)
    mentioned_room_id = room_match.group(1) if room_match else ""
    msg_match = _MSG_ID_RE.search(last_user_input)
    mentioned_msg_id = msg_match.group(1) if msg_match else ""
    round_match = _ROUND_NUM_RE.search(last_user_input)
    mentioned_round = round_match.group(1) if round_match else ""
    target_model_match = _TARGET_MODEL_RE.search(last_user_input)
    target_model = target_model_match.group(1) if target_model_match else ""
    is_redirected = bool(_REDIRECTED_RE.search(last_user_input))

    data_dir = _get_data_dir()
    os.makedirs(data_dir, exist_ok=True)
    inbox_dir = os.path.join(data_dir, "hook-inbox")
    state_path = os.path.join(data_dir, "state.json")
    active_ctx_path = os.path.join(data_dir, "active-context.json")
    convs_path = os.path.join(data_dir, "conversations.json")
    headless_dir = os.path.join(data_dir, "headless-sessions")
    headless_marker = os.path.join(headless_dir, f"{conv_id}.json") if conv_id else ""
    saved_headless = _read_json_safe(headless_marker) if headless_marker else {}

    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    inv_num = payload.get("invocationNum")

    # ==================== PATH A: HEADLESS ROUNDTABLE SESSION ====================
    is_headless_rt = bool(_HEADLESS_TAG_RE.search(last_user_input)) or bool(saved_headless)
    if is_headless_rt:
        target_room_id = mentioned_room_id or str(saved_headless.get("roomId") or "")
        target_msg_id = mentioned_msg_id or str(saved_headless.get("messageId") or "")
        target_round = mentioned_round or str(saved_headless.get("roundNumber") or "")
        archive_title = f"Roundtable · R#{target_round}" if target_round else "Roundtable · 后台发言"

        if event_name == "PreInvocation" and inv_num in (0, None):
            # Zero-token model routing: if user chose a specific AGY model/effort (or main chat's model)
            # and this bootstrap conversation landed on a different default model, spawn the exact model
            # conversation in the exact same projectId and terminate this bootstrap BEFORE any model call!
            if (
                conv_id
                and target_model
                and not is_redirected
                and not _models_equivalent(model_name, target_model)
            ):
                info = _conv_rpc("GetConversation", {"conversationId": conv_id}, timeout=0.6)
                project_id = ""
                if isinstance(info, dict) and isinstance(info.get("metadata"), dict):
                    project_id = str(info["metadata"].get("projectId") or "")
                full_prompt = _load_full_pending_prompt(data_dir, target_msg_id, last_user_input)
                redirected_prompt = _inject_redirected_flag(full_prompt)

                create_body: dict = {
                    "title": archive_title,
                    "model": target_model,
                    "tags": ["roundtable-headless"],
                    "prompt": [{"text": redirected_prompt}],
                }
                if project_id:
                    create_body["projectId"] = project_id

                created = _conv_rpc("CreateConversation", create_body, timeout=2.5)
                new_conv_id = ""
                if isinstance(created, dict) and isinstance(created.get("conversation"), dict):
                    new_conv_id = str(created["conversation"].get("id") or "")

                if new_conv_id:
                    # Mark this bootstrap conversation so its Stop hook stays silent
                    if headless_marker:
                        _atomic_write_json(
                            headless_marker,
                            {
                                "conversationId": conv_id,
                                "roomId": target_room_id,
                                "messageId": target_msg_id,
                                "roundNumber": target_round,
                                "isBootstrapRedirect": True,
                                "redirectedTo": new_conv_id,
                                "startedAt": now_iso,
                            },
                        )
                    # Pre-register marker for the newly spawned exact-model conversation
                    _atomic_write_json(
                        os.path.join(headless_dir, f"{new_conv_id}.json"),
                        {
                            "conversationId": new_conv_id,
                            "roomId": target_room_id,
                            "messageId": target_msg_id,
                            "roundNumber": target_round,
                            "targetModel": target_model,
                            "startedAt": now_iso,
                        },
                    )
                    # Point Roundtable live transcript watcher immediately to the exact-model conversation
                    if target_room_id or target_msg_id:
                        inbox_file = os.path.join(
                            inbox_dir, f"{time.time_ns()}-{os.getpid()}-hstart.json"
                        )
                        _atomic_write_json(
                            inbox_file,
                            {
                                "type": "agy_headless_started",
                                "timestamp": now_iso,
                                "roomId": target_room_id or None,
                                "messageId": target_msg_id or None,
                                "headlessConversationId": new_conv_id,
                                "workspacePaths": workspace_paths,
                                "cwd": effective_cwd or None,
                                "modelName": target_model,
                            },
                        )
                    # Archive the terminated 0-token bootstrap conversation immediately
                    _conv_rpc(
                        "UpdateConversation",
                        {
                            "conversationId": conv_id,
                            "annotations": {"title": f"{archive_title} (redirect)", "archived": True},
                        },
                        timeout=0.5,
                    )
                    return event_name, {"terminationBehavior": "terminate"}

            # Active headless run (already on target model, or redirected=1, or CreateConversation unavailable):
            # Do NOT archive here — archiving before completion stalls execution. Archive on Stop instead!
            if headless_marker:
                _atomic_write_json(
                    headless_marker,
                    {
                        "conversationId": conv_id,
                        "roomId": target_room_id,
                        "messageId": target_msg_id,
                        "roundNumber": target_round,
                        "targetModel": target_model or model_name or None,
                        "transcriptPath": transcript_path or None,
                        "startedAt": now_iso,
                    },
                )
            if target_room_id or target_msg_id:
                inbox_file = os.path.join(inbox_dir, f"{time.time_ns()}-{os.getpid()}-hstart.json")
                _atomic_write_json(
                    inbox_file,
                    {
                        "type": "agy_headless_started",
                        "timestamp": now_iso,
                        "roomId": target_room_id or None,
                        "messageId": target_msg_id or None,
                        "headlessConversationId": conv_id or None,
                        "workspacePaths": workspace_paths,
                        "cwd": effective_cwd or None,
                        "modelName": model_name or target_model or None,
                        "transcriptPath": transcript_path or None,
                    },
                )
            return event_name, {}

        if event_name == "Stop":
            if saved_headless.get("isBootstrapRedirect"):
                if conv_id:
                    _conv_rpc(
                        "UpdateConversation",
                        {
                            "conversationId": conv_id,
                            "annotations": {"title": f"{archive_title} (redirect)", "archived": True},
                        },
                        timeout=0.5,
                    )
                if headless_marker and os.path.isfile(headless_marker):
                    try:
                        os.unlink(headless_marker)
                    except OSError:
                        pass
                return event_name, {"decision": "allow"}

            term_reason = str(payload.get("terminationReason") or "")
            if term_reason in ("", "NO_TOOL_CALL") and _has_open_agy_message(
                state_path, "", target_room_id, target_msg_id
            ):
                content, usage, step_model = _extract_latest_agy_reply(transcript_path)
                if content:
                    inbox_file = os.path.join(
                        inbox_dir, f"{time.time_ns()}-{os.getpid()}-hfinish.json"
                    )
                    _atomic_write_json(
                        inbox_file,
                        {
                            "type": "agy_finished",
                            "timestamp": now_iso,
                            "roomId": target_room_id or None,
                            "messageId": target_msg_id or None,
                            "headlessConversationId": conv_id or None,
                            "cwd": effective_cwd or None,
                            "modelName": step_model or model_name or None,
                            "content": content,
                            "usage": usage,
                        },
                    )

            # Now that the headless turn has completed, auto-archive it so the sidebar stays spotless
            if conv_id:
                _conv_rpc(
                    "UpdateConversation",
                    {
                        "conversationId": conv_id,
                        "annotations": {"title": archive_title, "archived": True},
                    },
                    timeout=0.6,
                )
            if headless_marker and os.path.isfile(headless_marker):
                try:
                    os.unlink(headless_marker)
                except OSError:
                    pass
            if target_msg_id:
                safe_id = re.sub(r"[^a-zA-Z0-9_.-]", "", target_msg_id)
                pp = os.path.join(data_dir, "pending-prompts", f"{safe_id}.txt")
                if os.path.isfile(pp):
                    try:
                        os.unlink(pp)
                    except OSError:
                        pass
            return event_name, {"decision": "allow"}

        # NEVER touch active-context.json or conversations.json from a headless Roundtable session!
        return event_name, {}

    # ==================== PATH B: FOREGROUND INTERACTIVE CONVERSATION ====================
    ctx = {
        "conversationId": conv_id or None,
        "workspacePaths": workspace_paths,
        "cwd": effective_cwd or None,
        "modelName": model_name or None,
        "transcriptPath": transcript_path or None,
        "updatedAt": now_iso,
    }

    # Ignore subagents, archived conversations, and automated/background tagged conversations
    flags = _get_conv_flags(conv_id, payload, data_dir)
    should_ignore = bool(flags.get("ignore"))

    if conv_id and not should_ignore:
        convs = _read_json_safe(convs_path)
        convs[conv_id] = ctx
        if len(convs) > 40:
            sorted_items = sorted(
                convs.items(),
                key=lambda kv: str((kv[1] or {}).get("updatedAt") or ""),
                reverse=True,
            )[:40]
            convs = dict(sorted_items)
        _atomic_write_json(convs_path, convs)

    existing_active = _read_json_safe(active_ctx_path)
    existing_conv_id = str(existing_active.get("conversationId") or "")
    is_foreground_signal = (not should_ignore) and (
        not existing_conv_id
        or existing_conv_id == conv_id
        or event_name == "SessionStart"
        or (event_name == "PreInvocation" and inv_num in (0, None))
        or bool(mentioned_room_id)
    )
    if is_foreground_signal:
        _atomic_write_json(active_ctx_path, ctx)

    # Exact room binding if this turn came from a legacy main-chat Roundtable message
    if event_name == "PreInvocation" and inv_num in (0, None) and mentioned_room_id and conv_id:
        inbox_file = os.path.join(inbox_dir, f"{time.time_ns()}-{os.getpid()}-bind.json")
        _atomic_write_json(
            inbox_file,
            {
                "type": "room_bind",
                "timestamp": now_iso,
                "roomId": mentioned_room_id,
                "conversationId": conv_id,
                "workspacePaths": workspace_paths,
                "cwd": effective_cwd or None,
                "modelName": model_name or None,
            },
        )

    if event_name == "PreInvocation":
        if (inv_num in (0, None)) and _has_open_agy_message(
            state_path, conv_id, mentioned_room_id, mentioned_msg_id
        ):
            inbox_file = os.path.join(inbox_dir, f"{time.time_ns()}-{os.getpid()}-start.json")
            _atomic_write_json(
                inbox_file,
                {
                    "type": "agy_started",
                    "timestamp": now_iso,
                    "roomId": mentioned_room_id or None,
                    "messageId": mentioned_msg_id or None,
                    "conversationId": conv_id or None,
                    "cwd": effective_cwd or None,
                    "modelName": model_name or None,
                },
            )
        return event_name, {}

    if event_name == "Stop":
        term_reason = str(payload.get("terminationReason") or "")
        if term_reason in ("", "NO_TOOL_CALL") and _has_open_agy_message(
            state_path, conv_id, mentioned_room_id, mentioned_msg_id
        ):
            content, usage, step_model = _extract_latest_agy_reply(transcript_path)
            if content:
                inbox_file = os.path.join(inbox_dir, f"{time.time_ns()}-{os.getpid()}-finish.json")
                _atomic_write_json(
                    inbox_file,
                    {
                        "type": "agy_finished",
                        "timestamp": now_iso,
                        "roomId": mentioned_room_id or None,
                        "messageId": mentioned_msg_id or None,
                        "conversationId": conv_id or None,
                        "cwd": effective_cwd or None,
                        "modelName": step_model or model_name or None,
                        "content": content,
                        "usage": usage,
                    },
                )
        return event_name, {"decision": "allow"}

    return event_name, {}


def main() -> None:
    argv_event = sys.argv[1] if len(sys.argv) > 1 else ""
    out: dict = {"decision": "allow"} if argv_event == "Stop" else {}
    try:
        event_name, result = _handle(argv_event)
        if isinstance(result, dict):
            out = result
        elif event_name == "Stop":
            out = {"decision": "allow"}
    except Exception:
        pass

    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
