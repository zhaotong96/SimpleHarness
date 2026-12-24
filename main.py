# 无参启动 http 服务: 客户端带 messages, 服务端跑 agent 环, 工具即 skills/*.py
import importlib.util
import inspect
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent

# 活跃会话登记表: 只标记正在跑的轮次, 重启归零
ACTIVE_CONVOS = set()
ACTIVE_LOCK = threading.Lock()


# 读 config.json, 不缓存以便即改即用
def read_config():
    return json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


# ${ENV} 占位返回变量名, 字面量返回 None
def env_name(s):
    k = s.get("api-key") or ""
    return k[2:-1] if k.startswith("${") and k.endswith("}") else None


# 解析 api-key: 占位取环境变量, 密钥不落盘
def api_key(s):
    name = env_name(s)
    return os.environ.get(name, "") if name else s.get("api-key") or ""


# 上游鉴权头: 有 key 才带 Bearer
def auth(s):
    k = api_key(s)
    return {"Authorization": f"Bearer {k}"} if k else {}


# 按配置目录键定位文件, 确保目录存在
def store_file(key, name, ext):
    p = ROOT / read_config()[key] / f"{name}.{ext}"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


# opener: 显式代理, 空串直连, None 跟随系统
def make_opener(proxy=None):
    if proxy:
        return urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    if proxy == "":
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


# 请求上游 /models 列表
def fetch_models(s, timeout, proxy=None):
    req = urllib.request.Request(s["host"].rstrip("/") + "/models", headers=auth(s))
    with make_opener(proxy).open(req, timeout=timeout) as r:
        return json.loads(r.read().decode())["data"]


# 模型上下文窗口: llama meta.n_ctx 或 OpenRouter context_length
def model_n_ctx(m):
    return (m.get("meta") or {}).get("n_ctx") or m.get("context_length") or (m.get("top_provider") or {}).get("context_length")


# 选上游节点与模型, 未指定则用配置或探测; n_ctx 可由前端传入
def upstream(cfg, server_id=None, model_id=None, n_ctx=None):
    sid = server_id or cfg["current-llm"]
    s = next(x for x in cfg["llm-servers"] if x["id"] == sid)
    base = s["host"].rstrip("/")
    proxy = s.get("proxy") if "proxy" in s else cfg.get("proxy")
    if model_id or s.get("model"):
        model = model_id or s["model"]
    else:
        m = fetch_models(s, cfg["models-timeout"], proxy)[0]
        model = m["id"]
        n_ctx = n_ctx or model_n_ctx(m)
    n_ctx = n_ctx or s.get("n-ctx") or cfg.get("default-n-ctx")
    return base, model, n_ctx, auth(s), proxy


# skills -> tool schema; desc 与 run 形参必须一致
def load_skills():
    tools, runs = [], {}
    for f in sorted((ROOT / read_config()["skills-dir"]).glob("*.py")):
        spec = importlib.util.spec_from_file_location(f.stem, f)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        props = {k: v for k, v in mod.desc.items() if k != "required"}
        params = set(inspect.signature(mod.run).parameters)
        if set(props) != params:
            raise RuntimeError(f"{f.name}: desc {sorted(props)} != run {sorted(params)}")
        tools.append({"type": "function", "function": {
            "name": f.stem, "description": mod.__doc__ or "",
            "parameters": {"type": "object", "properties": props, "required": mod.desc.get("required", [])}}})
        runs[f.stem] = mod.run
    return tools, runs


# 执行工具调用, 错误原文回给模型
def do_call(runs, call):
    fn = call.get("function") or {}
    name = fn.get("name") or ""
    t0 = time.perf_counter()
    if name not in runs:
        content = f"no tool {name}"
    else:
        try:
            content = str(runs[name](**json.loads(fn.get("arguments") or "{}")))
        except Exception as e:
            content = f"call error {type(e).__name__} {e}"
    ms = int((time.perf_counter() - t0) * 1000)
    bad = content.startswith(("no tool ", "call error "))
    print(f"[tool] {name} -> {len(content)}c {ms}ms{' error' if bad else ''}", flush=True)
    return {"role": "tool", "tool_call_id": call["id"], "content": content}


# 读上游 SSE: 只透传 OpenAI 消息字段, 跨轮思考(keep_reason_from 之前)剥离, 同轮续问保留; 产出 think/ans, 返回 calls/回答/思考/usage/错误
def stream_upstream(base, model, tools, messages, max_tokens, timeout, temp, min_p, top_p, top_k, repeat_penalty, effort, headers, proxy=None, keep_reason_from=0):
    up_msgs = []
    for i, m in enumerate(messages):
        d = {k: m[k] for k in ("role", "content", "tool_calls", "tool_call_id") if k in m}
        if i >= keep_reason_from and "reasoning_content" in m:
            d["reasoning_content"] = m["reasoning_content"]
        up_msgs.append(d)
    body = {"model": model, "messages": up_msgs, "tools": tools, "temperature": temp, "min_p": min_p,
            "top_p": top_p, "top_k": top_k, "repeat_penalty": repeat_penalty, "stream": True,
            "max_tokens": max_tokens, "reasoning_effort": effort, "stream_options": {"include_usage": True}}
    req = urllib.request.Request(base + "/chat/completions", data=json.dumps(body).encode("utf-8"),
                                 headers={"Content-Type": "application/json", **headers})
    calls, answer, thought, usage = {}, [], [], {}
    t0, ttft, err = time.perf_counter(), None, None
    try:
        with make_opener(proxy).open(req, timeout=timeout) as r:
            for raw in r:
                line = raw.decode("utf-8").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                frame = json.loads(data)
                if frame.get("usage"):
                    t = (frame.get("timings") or {}).get("predicted_per_second")
                    usage = dict(frame["usage"], tps=round(t, 2) if t else None)
                    continue
                d = frame["choices"][0].get("delta") or {}
                if ttft is None and (d.get("reasoning_content") or d.get("content") or d.get("tool_calls")):
                    ttft = time.perf_counter() - t0
                if d.get("reasoning_content"):
                    thought.append(d["reasoning_content"])
                    yield ("think", d["reasoning_content"])
                if d.get("content"):
                    answer.append(d["content"])
                    yield ("ans", d["content"])
                for tc in d.get("tool_calls") or []:
                    slot = calls.setdefault(tc.get("index", 0), {
                        "id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                    fn = tc.get("function") or {}
                    slot["id"] += tc.get("id") or ""
                    slot["function"]["name"] += fn.get("name") or ""
                    slot["function"]["arguments"] += fn.get("arguments") or ""
    except Exception as e:
        # 流中断: 保留已收内容, 交给上层落盘
        err = f"{type(e).__name__} {e}"[:200]
    answer, thought = "".join(answer), "".join(thought)
    u = usage or {}
    print(f"[llm] ttft={round(ttft, 2) if ttft else None}s total={round(time.perf_counter() - t0, 1)}s "
          f"think={len(thought)}c ans={len(answer)}c tps={u.get('tps')} "
          f"tokens={u.get('prompt_tokens')}+{u.get('completion_tokens')}", flush=True)
    return [calls[k] for k in sorted(calls)], answer, thought, usage, err


# 跑一轮: 补齐新提问 id/parent 后即时落盘, 增量外抛, usage 钉在节点, 有工具续问; retry 不重复追加 user
def round_events(messages, effort=None, server=None, model=None, path=None, name="", no_tools=False, retry=False, n_ctx=None):
    # 落盘: 先写快照, 再追加账本
    def flush(new_msgs):
        if not path:
            return None
        err = save_blob(path, messages)
        if err:
            return ("error", f"save fail {name} {err}"[:200])
        append_session(name, new_msgs, server, model)
        return None

    # 新提问缺 id/parent 时补齐 (裸 API 同构), 先于落盘使快照与账本一致
    if not retry and messages and messages[-1].get("role") == "user":
        u = messages[-1]
        if not u.get("id"):
            u["id"] = f"m_{time.time_ns()}"
        if not u.get("parent"):
            u["parent"] = next((m["id"] for m in reversed(messages[:-1]) if m.get("id")), None)

    if messages and not retry:
        if ev := flush(messages[-1:]):
            yield ev
    cfg = read_config()
    effort = effort or cfg["reasoning-effort"]
    base, model, n_ctx, hdrs, proxy = upstream(cfg, server, model, n_ctx)
    tools, runs = ([], {}) if no_tools else load_skills()
    max_turns = cfg["max-turns"]
    last = {}
    prev_id = messages[-1].get("id") if messages else None
    # 客户端已有消息与同轮新消息的分界, 上游仅同轮保留思考
    client_len = len(messages)
    for _ in range(max_turns):
        calls, answer, thought, usage, err = yield from stream_upstream(
            base, model, tools, messages, cfg["max-tokens"], cfg["upstream-timeout"], cfg["temperature"],
            cfg["min-p"], cfg["top-p"], cfg["top-k"], cfg["repeat-penalty"], effort, hdrs, proxy, client_len)
        last = usage or last
        nid = f"m_{time.time_ns()}"
        asst = {"id": nid, "parent": prev_id, "role": "assistant"}
        # 真实用量钉在节点上, 随快照与账本落盘
        if last:
            asst["_usage"] = {**last, "n_ctx": n_ctx}
        if thought:
            asst["reasoning_content"] = thought
        # 上游流中断: 已收到的内容原样落盘, 半截工具调用不执行
        if err:
            if answer or thought:
                asst["content"] = answer
                messages.append(asst)
                prev_id = nid
                if ev := flush([asst]):
                    yield ev
            if last:
                yield ("usage", {**last, "n_ctx": n_ctx})
            yield ("done", messages)
            yield ("error", err)
            return
        prev_id = nid
        if not calls:
            asst["content"] = answer
            messages.append(asst)
            ev = flush([asst])
            if ev:
                yield ev
            yield ("usage", {**last, "n_ctx": n_ctx})
            yield ("done", messages)
            return
        asst["content"] = None
        asst["tool_calls"] = calls
        messages.append(asst)
        if ev := flush([asst]):
            yield ev
        for c in calls:
            fn = c["function"]
            yield ("call", {"name": fn["name"], "arguments": fn["arguments"] or "{}"})
            msg = do_call(runs, c)
            tid = f"m_{time.time_ns()}"
            msg["id"] = tid
            msg["parent"] = prev_id
            prev_id = tid
            messages.append(msg)
            if ev := flush([msg]):
                yield ev
            yield ("result", msg["content"])
    asst = {"id": f"m_{time.time_ns()}", "parent": prev_id, "role": "assistant", "content": f"turns over {max_turns}"}
    if thought:
        asst["reasoning_content"] = thought
    messages.append(asst)
    if ev := flush([asst]):
        yield ev
    yield ("usage", {**last, "n_ctx": n_ctx})
    yield ("done", messages)


# 对话名换路径: 只允许安全字符, 挡穿越
def convo_path(name):
    name = str(name or "")
    if not re.fullmatch(r"[0-9A-Za-z._-]+", name) or ".." in name:
        return None
    return store_file("conversation-dir", name, "json")


# 服务端生成时间戳会话名 (与前端 newName 同构), 占用或已存在则顺延毫秒
def new_convo_name():
    t = time.time()
    while True:
        name = time.strftime("%Y%m%d-%H%M%S", time.localtime(t)) + f"-{int(t * 1000) % 1000:03d}"
        with ACTIVE_LOCK:
            if name not in ACTIVE_CONVOS and not convo_path(name).exists():
                ACTIVE_CONVOS.add(name)
                return name
        t += 0.001


# 读对话块, 不存在返回 None, 坏了抛出
def load_blob(path):
    return json.loads(path.read_text(encoding="utf-8")) if path and path.exists() else None


# 写对话块: 临时名 + 原子改名, 失败返回错误文本
def save_blob(path, messages):
    tmp = path.with_suffix(f".{os.getpid()}.{time.time_ns()}.tmp")
    try:
        tmp.write_text(json.dumps(messages, ensure_ascii=False), encoding="utf-8")
        # 目标被占用时 os.replace 抛 WinError 5, 短暂重试
        for i in range(20):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if i == 19:
                    raise
                time.sleep(0.02)
    except OSError as e:
        return f"{type(e).__name__} {e}"
    finally:
        tmp.unlink(missing_ok=True)
    return None


# 原子写回 config.json, 保持缩进格式
def save_config(cfg):
    path = ROOT / "config.json"
    tmp = path.with_suffix(f".{os.getpid()}.{time.time_ns()}.tmp")
    try:
        tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=4), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


# 追加账本: 新消息逐条写 jsonl 并打标模型
def append_session(name, new_msgs, server, model):
    path = store_file("sessions-dir", name, "jsonl")
    now = time.time_ns() // 1_000_000
    with open(path, "a", encoding="utf-8") as f:
        for m in new_msgs:
            f.write(json.dumps({**m, "server": server, "model": model, "ts": now}, ensure_ascii=False) + "\n")


class Handler(BaseHTTPRequestHandler):
    # 客户端断开不打断本轮, 事件容错
    dead = False

    # 屏蔽 GET 200 日志, 避免静态资源刷屏
    def log_message(self, fmt, *args):
        if self.command == "GET" and len(args) >= 2 and str(args[1]) == "200":
            return
        super().log_message(fmt, *args)

    # 读请求体并解析 JSON
    def payload(self):
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))).decode("utf-8"))

    # 定长响应, 禁止缓存
    def send(self, status, body, kind="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", kind if kind.startswith("image/") else f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    # JSON 响应
    def send_json(self, status, obj):
        self.send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    # SSE 事件, 每条 flush
    def emit(self, ev):
        obj = {"type": ev[0], "text": ev[1] if len(ev) > 1 else None}
        try:
            self.wfile.write(f"data: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()
        except OSError:
            self.dead = True

    # POST: 跑一轮 / 存配置 / 切分支快照
    def do_POST(self):
        if self.path == "/config":
            try:
                payload = self.payload()
            except Exception:
                return self.send(400, b'{"error":"bad json"}')
            cfg = read_config()
            server, model, effort = payload.get("server"), payload.get("model"), payload.get("effort")
            if server:
                cfg["current-llm"] = server
                if model:
                    for s in cfg["llm-servers"]:
                        if s["id"] == server:
                            s["model"] = model
                            break
                if effort in ("none", "low", "high", "xhigh"):
                    cfg["reasoning-effort"] = effort
                save_config(cfg)
                print(f"[config] server={server} model={model or '-'} effort={cfg['reasoning-effort']}", flush=True)
            return self.send(200, b'{"ok":true}')
        if self.path.startswith("/checkout/"):
            name = self.path[len("/checkout/"):]
            path = convo_path(name)
            if not path:
                return self.send(400, b'{"error":"bad conversation name"}')
            try:
                payload = self.payload()
                msgs = payload.get("messages", [])
            except Exception:
                return self.send(400, b'{"error":"need messages"}')
            err = save_blob(path, msgs)
            if err:
                return self.send_json(500, {"error": err})
            # 原位编辑作为新事件追加, 前端回放
            edit_id, field = payload.get("edit_id"), payload.get("field")
            if isinstance(edit_id, str) and field in ("content", "reasoning_content") and "value" in payload:
                append_session(name, [{"edit_id": edit_id, "field": field, "value": payload["value"]}], None, None)
            # 压缩节点入账本, 分支检出时按 tail 锚点重放
            if payload.get("append"):
                append_session(name, payload["append"], None, None)
            node = msgs[-1].get("id") if msgs else "-"
            print(f"[checkout] convo={name} node={node} msgs={len(msgs)}", flush=True)
            return self.send(200, b'{"ok":true}')
        if self.path != "/chat":
            return self.send(404, b'{"error":"no path"}')
        try:
            payload = self.payload()
            msgs = payload["messages"]
        except Exception:
            return self.send(400, b'{"error":"need messages"}')
        name = payload.get("conversation", "")
        path = convo_path(name) if name else None
        if name and not path:
            return self.send(400, b'{"error":"bad conversation name"}')
        # 先读齐配置再占位, 否则会话可能永久 busy
        no_tools, retry = bool(payload.get("no_tools")), bool(payload.get("retry"))
        cfg = read_config()
        server = payload.get("server") or cfg["current-llm"]
        model = payload.get("model") or ""
        effort = payload.get("effort") or cfg["reasoning-effort"]
        auto_name = False
        if name:
            # 同一会话只准跑一轮, 防结果互相覆盖
            with ACTIVE_LOCK:
                if name in ACTIVE_CONVOS:
                    return self.send(409, b'{"error":"conversation busy"}')
                ACTIVE_CONVOS.add(name)
        elif not payload.get("ephemeral"):
            # 无会话名自动建会话并落盘; 仅显式 ephemeral 的内部一次性调用不落盘
            name = new_convo_name()
            path = convo_path(name)
            auto_name = True
        print(f"[chat] convo={name or '-'} server={server} model={model or '(auto)'} effort={effort} temp={cfg['temperature']} msgs={len(msgs)}", flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.end_headers()
        if auto_name:
            self.emit(("conversation", name))
        try:
            for ev in round_events(msgs, effort, server, model, path, name, no_tools, retry, payload.get("n_ctx")):
                self.emit(ev)
        except Exception as e:
            self.emit(("error", str(e)[:200]))
        finally:
            # 整轮结束后才摘牌, 断连也摘
            if name:
                with ACTIVE_LOCK:
                    ACTIVE_CONVOS.discard(name)
        self.emit(("end", None))

    # GET: 动态 API 优先, 其余静态白名单
    def do_GET(self):
        cfg = read_config()
        if self.path == "/env":
            # 只报 ${ENV} 是否配置, 不回传值
            names = [env_name(s) for s in cfg["llm-servers"]]
            return self.send_json(200, {n: bool(os.environ.get(n)) for n in names if n})
        if self.path.startswith("/models"):
            sid = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("server", [cfg["current-llm"]])[0]
            s = next((x for x in cfg["llm-servers"] if x["id"] == sid), None)
            if not s:
                return self.send_json(404, {"error": "no server"})
            try:
                proxy = s.get("proxy") if "proxy" in s else cfg.get("proxy")
                return self.send_json(200, [{"id": m["id"], "reasoning": m.get("reasoning"), "n_ctx": model_n_ctx(m)}
                                            for m in fetch_models(s, cfg["models-timeout"], proxy)])
            except Exception as e:
                return self.send_json(500, {"error": str(e)[:120]})
        if self.path == "/skills":
            tools, _ = load_skills()
            return self.send_json(200, [t["function"] for t in tools])
        if self.path == "/conversation":
            root = ROOT / cfg["conversation-dir"]
            return self.send_json(200, sorted(p.stem for p in root.glob("*.json")) if root.is_dir() else [])
        if self.path.startswith("/status/"):
            # 刷新后判断后台是否仍在跑
            with ACTIVE_LOCK:
                busy = self.path[len("/status/"):] in ACTIVE_CONVOS
            return self.send_json(200, {"busy": busy})
        if self.path.startswith("/sessions/"):
            name = self.path[len("/sessions/"):]
            if not convo_path(name):
                return self.send_json(400, {"error": "bad session name"})
            spath = store_file("sessions-dir", name, "jsonl")
            lines = [json.loads(l) for l in spath.read_text(encoding="utf-8").splitlines()] if spath.exists() else []
            return self.send_json(200, lines)
        if self.path.startswith("/screenshots/"):
            file_path = ROOT / ".agent" / "screenshots" / Path(self.path[len("/screenshots/"):]).name
            if not file_path.is_file():
                return self.send_json(404, {"error": "not found"})
            return self.send(200, file_path.read_bytes(), "image/png")
        if self.path.startswith("/conversation/"):
            path = convo_path(self.path[len("/conversation/"):])
            if not path:
                return self.send_json(400, {"error": "bad conversation name"})
            try:
                msgs = load_blob(path) or []
            except (OSError, ValueError) as e:
                return self.send_json(500, {"error": f"conversation unreadable {str(e)[:120]}"})
            return self.send_json(200, {"messages": msgs})
        name = cfg["pages"].get(self.path)
        if not name:
            return self.send_json(404, {"error": "no page"})
        self.send(200, (ROOT / name).read_bytes(), cfg["types"][Path(name).suffix])


if __name__ == "__main__":
    # 绑定配置 IP: shell 技能可执行任意命令, 勿暴露局域网
    cfg = read_config()
    host, port = cfg["bind-host"], cfg["port"]
    print(f"tools={len(load_skills()[0])} model={upstream(cfg)[1]} url=http://{host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
