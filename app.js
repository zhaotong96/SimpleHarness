// 灯箱
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxClose = document.getElementById("lightbox-close");

// 打开灯箱
function openLightbox(src) {
  if (!src) return;
  lightboxImg.src = src;
  lightbox.classList.remove("hidden");
}

// 关闭灯箱
function closeLightbox() {
  lightbox.classList.add("hidden");
  lightboxImg.src = "";
}

lightbox.onclick = (e) => {
  if (e.target === lightbox || e.target === lightboxClose || e.target === lightboxImg) closeLightbox();
};
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !lightbox.classList.contains("hidden")) closeLightbox();
});

// 会话状态: messages 全量发送, 文件与命名在此决定
const chat = document.getElementById("chat");
const sysBox = document.getElementById("sys");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const effortEl = document.getElementById("effort");
const usageEl = document.getElementById("usage");
const serverEl = document.getElementById("server");
const modelEl = document.getElementById("model");
const previewEl = document.getElementById("preview");
const fileInput = document.getElementById("file");
const graphEl = document.getElementById("graph");
const newBranchBtn = document.getElementById("new-branch-btn");
// 图谱布局与分支色盘由 CSS 提供, JS 只读
const rootStyle = getComputedStyle(document.documentElement);
const BRANCH_COLORS = rootStyle.getPropertyValue("--branch-colors").trim().split(/\s+/);
const ROW_H = parseFloat(rootStyle.getPropertyValue("--row-h"));
const LANE_W = parseFloat(rootStyle.getPropertyValue("--lane-w"));
const PAD_L = parseFloat(rootStyle.getPropertyValue("--pad-l"));
let currentId = null;
let sessionRecords = [];
let stagedImages = [];
let stagedFiles = [];
let messages = [];
let convo = "";
let systemPrompt = "";
let lastUsage = null;
let busy = false;

// 后缀 → 语言
function getCodeLang(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map = {
    js: "javascript", mjs: "javascript", cjs: "javascript",
    ts: "typescript", tsx: "typescript", jsx: "javascript",
    py: "python", md: "markdown", json: "json",
    html: "html", htm: "html", css: "css", scss: "css",
    sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell",
    yml: "yaml", yaml: "yaml", toml: "toml", xml: "xml",
    c: "c", h: "c", cpp: "cpp", hpp: "cpp", rs: "rust", go: "go",
    java: "java", sql: "sql", log: "text", txt: "text", bat: "cmd"
  };
  return map[ext] || ext || "text";
}

// 字节尺寸
function fmtSize(bytes) {
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + "KB";
  return (bytes / (1024 * 1024)).toFixed(1) + "MB";
}

// 时间戳对话名, 字典序即时间序
function newName() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w || 2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

// 渲染内容: 字符串或 text/image_url parts
function renderContent(el, content) {
  if (typeof content === "string") {
    el.textContent = content;
  } else if (Array.isArray(content)) {
    el.textContent = "";
    for (const part of content) {
      if (part.type === "text") {
        const p = document.createElement("p");
        p.textContent = part.text;
        el.appendChild(p);
      } else if (part.type === "image_url") {
        const img = document.createElement("img");
        img.src = part.image_url?.url || "";
        img.className = "chat-img";
        img.title = "点击放大查看";
        img.onclick = () => openLightbox(img.src);
        el.appendChild(img);
      }
    }
  }
}

// 渲染附件预览
function renderPreview() {
  previewEl.textContent = "";
  stagedImages.forEach((url, i) => {
    const item = document.createElement("div");
    item.className = "preview-item";
    const img = document.createElement("img");
    img.src = url;
    img.className = "preview-thumb";
    const del = document.createElement("span");
    del.className = "preview-del";
    del.onclick = () => {
      stagedImages.splice(i, 1);
      renderPreview();
    };
    item.append(img, del);
    previewEl.appendChild(item);
  });
  stagedFiles.forEach((f, i) => {
    const item = document.createElement("div");
    item.className = "preview-file";
    const icon = document.createElement("span");
    icon.className = "preview-file-icon";
    icon.textContent = "📄";
    const info = document.createElement("span");
    info.className = "preview-file-name";
    info.title = `${f.name} (${fmtSize(f.size)})`;
    info.textContent = `${f.name} (${fmtSize(f.size)})`;
    const del = document.createElement("span");
    del.className = "preview-del";
    del.onclick = () => {
      stagedFiles.splice(i, 1);
      renderPreview();
    };
    item.append(icon, info, del);
    previewEl.appendChild(item);
  });
}

// 暂存文件
function stageFile(file) {
  if (!file) return;
  const reader = new FileReader();
  if (file.type.startsWith("image/")) {
    reader.onload = (e) => {
      stagedImages.push(e.target.result);
      renderPreview();
    };
    reader.readAsDataURL(file);
    return;
  }
  reader.onload = (e) => {
    stagedFiles.push({
      name: file.name,
      size: file.size,
      text: e.target.result,
      lang: getCodeLang(file.name)
    });
    renderPreview();
  };
  reader.readAsText(file, "utf-8");
}

// 全量重绘
function redraw() {
  chat.textContent = "";
  messages.forEach(history);
  chat.scrollTop = chat.scrollHeight;
}

// 保存工作态快照
function saveCheckout(body) {
  return fetch("/checkout/" + convo, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body)
  });
}

// 加载账本, 回放编辑, 建图谱
async function loadGraph() {
  if (!convo) return;
  try {
    const resp = await fetch("/sessions/" + convo);
    if (!resp.ok) return;
    const raw = await resp.json();
    sessionRecords = raw.filter((m) => !m.edit_id);
    sessionRecords.forEach((m, i) => {
      if (!m.id) m.id = "m_legacy_" + i;
      if (!m.parent && i > 0) m.parent = sessionRecords[i - 1].id;
    });
    const byId = new Map(sessionRecords.map((m) => [m.id, m]));
    for (const e of raw) {
      if (e.edit_id && byId.has(e.edit_id) && (e.field === "content" || e.field === "reasoning_content")) {
        byId.get(e.edit_id)[e.field] = e.value;
      }
    }
    if (!currentId && sessionRecords.length) currentId = sessionRecords.at(-1).id;
    renderGraph();
  } catch (e) {}
}

// 检出节点: 重建祖先链, 恢复用量
async function checkout(targetId) {
  if (!targetId) return;
  const nodeMap = new Map(sessionRecords.map((m) => [m.id, m]));
  if (!nodeMap.has(targetId)) return;
  const chain = [];
  let curr = nodeMap.get(targetId);
  while (curr) {
    chain.unshift(curr);
    curr = curr.parent ? nodeMap.get(curr.parent) : null;
  }
  // 压缩节点不在主链上, 取最新匹配 tail 锚点的插回
  for (const c of [...sessionRecords].reverse()) {
    if (!c.is_compact || !c.tail) continue;
    const i = chain.findIndex((m) => m.id === c.tail);
    if (i >= 0) {
      chain.splice(i, 0, c);
      break;
    }
  }
  messages = chain.filter((m) => m.role !== "system" || m.is_compact).map((m) => {
    const copy = {...m};
    delete copy.server;
    delete copy.model;
    delete copy.ts;
    return copy;
  });
  currentId = targetId;
  // 用量取节点或最近祖先的 _usage
  showUsage();
  redraw();
  try {
    await saveCheckout({messages});
  } catch (e) {}
  renderGraph();
}

// 渲染分支图谱
function renderGraph() {
  graphEl.textContent = "";
  if (!sessionRecords || !sessionRecords.length) return;

  const nodes = sessionRecords.filter((m) => m.role !== "system");
  if (!nodes.length) return;

  // 补齐 id 与 parent
  nodes.forEach((m, i) => {
    if (!m.id) m.id = "m_legacy_" + i;
    if (!m.parent && i > 0) m.parent = nodes[i - 1].id;
  });

  const nodeMap = new Map(nodes.map((m) => [m.id, m]));
  const idToIdx = new Map(nodes.map((m, i) => [m.id, i]));

  // 祖先链
  const activeChainIds = new Set();
  let curr = currentId ? nodeMap.get(currentId) : null;
  while (curr) {
    activeChainIds.add(curr.id);
    curr = curr.parent ? nodeMap.get(curr.parent) : null;
  }

  // 父子拓扑
  const childrenMap = new Map();
  for (const m of nodes) {
    const pid = m.parent || "root";
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(m.id);
  }

  // 1. 识别分支
  const branchOfNode = new Map();
  let nextBranchId = 0;

  for (let i = 0; i < nodes.length; i++) {
    const m = nodes[i];
    const pid = m.parent;
    if (!pid || !nodeMap.has(pid)) {
      branchOfNode.set(m.id, nextBranchId++);
    } else {
      const sibs = childrenMap.get(pid);
      if (sibs && sibs[0] === m.id) {
        branchOfNode.set(m.id, branchOfNode.get(pid));
      } else {
        branchOfNode.set(m.id, nextBranchId++);
      }
    }
  }

  // 2. 分支区间, 起点取父索引以预占泳道
  const branchSpans = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const m = nodes[i];
    const bId = branchOfNode.get(m.id);
    const pid = m.parent;
    const pIdx = pid && idToIdx.has(pid) ? idToIdx.get(pid) : i;

    if (!branchSpans.has(bId)) {
      branchSpans.set(bId, [pIdx, i]);
    } else {
      branchSpans.get(bId)[1] = i;
    }
  }

  // 3. 贪心分配泳道
  const laneOfBranch = new Map();
  const sortedBranches = Array.from(branchSpans.entries()).sort((a, b) => a[1][0] - b[1][0]);

  for (const [bId, [start, end]] of sortedBranches) {
    const usedLanes = new Set();
    for (const [otherB, otherLane] of laneOfBranch.entries()) {
      const [oStart, oEnd] = branchSpans.get(otherB);
      if (Math.max(start, oStart) <= Math.min(end, oEnd)) {
        usedLanes.add(otherLane);
      }
    }
    let lane = 0;
    while (usedLanes.has(lane)) lane++;
    laneOfBranch.set(bId, lane);
  }

  const maxLane = Math.max(0, ...laneOfBranch.values());

  // 4. 绘 SVG 泳道
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "graph-svg-canvas");
  graphEl.style.setProperty("--lanes", maxLane);
  graphEl.style.setProperty("--rows", nodes.length);

  for (let i = 0; i < nodes.length; i++) {
    const m = nodes[i];
    const pid = m.parent;
    if (!pid || !idToIdx.has(pid)) continue;

    const pIdx = idToIdx.get(pid);
    const pLane = laneOfBranch.get(branchOfNode.get(pid)) || 0;
    const cLane = laneOfBranch.get(branchOfNode.get(m.id)) || 0;
    const bId = branchOfNode.get(m.id);
    const color = BRANCH_COLORS[bId % BRANCH_COLORS.length];

    const px = PAD_L + pLane * LANE_W;
    const py = pIdx * ROW_H + ROW_H / 2;
    const cx = PAD_L + cLane * LANE_W;
    const cy = i * ROW_H + ROW_H / 2;

    const isActiveEdge = activeChainIds.has(m.id) && activeChainIds.has(pid);

    const path = document.createElementNS(svgNS, "path");
    if (px === cx) {
      path.setAttribute("d", `M ${px} ${py} L ${cx} ${cy}`);
    } else {
      if (i === pIdx + 1) {
        path.setAttribute("d", `M ${px} ${py} C ${px} ${py + 13}, ${cx} ${cy - 13}, ${cx} ${cy}`);
      } else {
        const yCurveEnd = py + ROW_H;
        path.setAttribute("d", `M ${px} ${py} C ${px} ${py + 13}, ${cx} ${yCurveEnd - 10}, ${cx} ${yCurveEnd} L ${cx} ${cy}`);
      }
    }
    path.setAttribute("class", "graph-edge" + (isActiveEdge ? " active" : ""));
    path.style.setProperty("--branch-color", color);
    svg.appendChild(path);
  }

  graphEl.appendChild(svg);

  // 5. 渲染节点行
  for (let i = 0; i < nodes.length; i++) {
    const m = nodes[i];
    const isCurrent = m.id === currentId;
    const inPath = activeChainIds.has(m.id);
    const bId = branchOfNode.get(m.id);
    const lane = laneOfBranch.get(bId) || 0;
    const color = BRANCH_COLORS[bId % BRANCH_COLORS.length];
    const dotX = PAD_L + lane * LANE_W;

    const row = document.createElement("div");
    row.className = "graph-node" + (isCurrent ? " checked-out" : inPath ? " in-path" : "");
    row.style.setProperty("--branch-color", color);

    const spacer = document.createElement("div");
    spacer.className = "graph-spacer";

    const dot = document.createElement("span");
    dot.className = "graph-dot";
    dot.style.left = `${dotX}px`;
    spacer.appendChild(dot);

    const roleTag = document.createElement("span");
    roleTag.className = "graph-role " + (m.role || "user");

    let preview = "";
    if (typeof m.content === "string") {
      preview = m.content.replace(/\s+/g, " ").trim();
    } else if (Array.isArray(m.content)) {
      const textPart = m.content.find((p) => p.type === "text");
      preview = (textPart ? textPart.text : "[图片]").trim();
    } else if (m.tool_calls) {
      preview = "call " + m.tool_calls.map((c) => c.function?.name).join(", ");
    }
    if (!preview) preview = m.role || "msg";

    const text = document.createElement("span");
    text.className = "graph-text";
    text.textContent = preview;

    row.title = `ID: ${m.id}\nRole: ${m.role}\nBranch: ${bId} (Lane ${lane})\nParent: ${m.parent || "root"}\n${preview}`;

    row.append(spacer, roleTag, text);
    row.onclick = () => checkout(m.id);
    graphEl.appendChild(row);
  }

  const checkedOutRow = graphEl.querySelector(".graph-node.checked-out");
  if (checkedOutRow) {
    checkedOutRow.scrollIntoView({ block: "nearest" });
  }
}

// 追加消息块
function add(cls, content) {
  const el = document.createElement("div");
  el.className = cls;
  if (content !== undefined && content !== null) renderContent(el, content);
  chat.appendChild(el);
  chat.scrollTop = chat.scrollHeight;
  return el;
}

// 追加折叠块, 返回 pre
function fold(cls, title, body, parent) {
  const box = document.createElement("details");
  box.className = cls;
  const sum = document.createElement("summary");
  const icon = document.createElement("span");
  icon.className = "fold-icon";
  const label = document.createElement("span");
  label.className = "fold-label";
  label.textContent = title;
  const pv = document.createElement("span");
  pv.className = "fold-preview";
  pv.textContent = (body || "").replace(/\s+/g, " ").trim();
  sum.append(icon, label, pv);
  const pre = document.createElement("pre");
  pre.textContent = body || "";
  box.append(sum, pre);

  // 截图结果附带缩略图
  if (cls === "result" && body) {
    const match = body.match(/\/screenshots\/[a-zA-Z0-9_\-\.]+\.png/);
    if (match) {
      box.open = true;
      const url = match[0];
      const thumbWrap = document.createElement("div");
      thumbWrap.className = "tool-thumb-wrap";
      const thumb = document.createElement("img");
      thumb.className = "tool-thumb";
      thumb.src = url;
      thumb.alt = "操作截图";
      thumb.title = "点击放大查看";
      thumb.onclick = (e) => {
        e.stopPropagation();
        openLightbox(url);
      };
      thumbWrap.appendChild(thumb);
      box.appendChild(thumbWrap);
    }
  }

  (parent || chat).appendChild(box);
  chat.scrollTop = chat.scrollHeight;
  return pre;
}

// 工具调用折叠块
function showCall(name, args) {
  fold("call", "call " + name, args || "");
}

// usage 单行显示
function fmtUsage(u) {
  if (u.prompt_tokens === undefined) return "";
  return `${u.prompt_tokens}+${u.completion_tokens} / ${u.n_ctx}` + (u.tps ? ` · ${u.tps} tok/s` : "");
}

// 刷新用量显示: 真实 _usage 优先, 没有则按当前消息估算
function showUsage() {
  const real = usageFrom(messages);
  if (real && real.prompt_tokens !== undefined) {
    lastUsage = real;
    const nCtx = currentNctx();
    usageEl.textContent = fmtUsage(nCtx ? {...real, n_ctx: nCtx} : real);
    usageEl.title = nCtx ? `本轮记录: ${fmtUsage(real)}` : "";
    return;
  }
  lastUsage = null;
  usageEl.title = "";
  if (!messages.length) {
    usageEl.textContent = "";
    return;
  }
  const nCtx = currentNctx() || Number(serverById(serverEl.value)?.["n-ctx"] || cfgCache?.["default-n-ctx"]) || 0;
  usageEl.textContent = `~${estimateTokens(messages)}` + (nCtx ? ` / ${nCtx}` : "");
}

// 折叠旧工具结果, 只改工作态
function foldOldToolResults(keep = 6, maxChars = 240) {
  const idx = [];
  messages.forEach((m, i) => { if (m.role === "tool") idx.push(i); });
  let n = 0, saved = 0;
  for (const i of idx.slice(0, -keep)) {
    const c = String(messages[i].content || "");
    if (c.length <= maxChars) continue;
    messages[i].content = `[已折叠早期工具结果, 原长 ${c.length} 字符: ${c.slice(0, 120).replace(/\n/g, " ")}...]`;
    saved += c.length - messages[i].content.length;
    n++;
  }
  return {n, saved};
}

// 读 SSE 流
async function readSSE(resp, onEvent) {
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    buf += dec.decode(value, {stream: true});
    let cut;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, cut).trim();
      buf = buf.slice(cut + 2);
      if (chunk.startsWith("data:")) onEvent(JSON.parse(chunk.slice(5)));
    }
  }
}

// 压历史为交接摘要: no_tools 单轮, 显式 ephemeral 不落盘, 超限留首尾, 失败返回空串
async function summarizeHistory(msgs, limit) {
  let transcript = msgs.map((m) => {
    if (m.tool_calls) {
      const calls = m.tool_calls.map((c) => `${c.function?.name}(${String(c.function?.arguments || "").slice(0, 120)})`).join(", ");
      return `[assistant 调用工具]: ${calls}`;
    }
    if (m.role === "tool") return `[工具返回]: ${String(m.content || "").slice(0, 400)}`;
    let text = "";
    if (typeof m.content === "string") text = m.content;
    else if (Array.isArray(m.content)) text = m.content.map((p) => (p.type === "text" ? p.text : "[图片]")).join(" ");
    return `[${m.role}]: ${text}`;
  }).join("\n");
  if (transcript.length > limit) {
    const half = Math.floor(limit / 2);
    transcript = transcript.slice(0, half) + "\n...[中段省略]...\n" + transcript.slice(-half);
  }
  const prompt = "把下面的历史对话与工具执行记录浓缩成一份【工作交接摘要】, 供后续继续开发使用。必须包含: 1.核心目标 2.已改动或创建的文件路径与关键改动 3.已排查报错的结论 4.当前进度与待办。600 字以内, 客观准确, 只输出摘要正文:\n\n" + transcript;
  try {
    const resp = await fetch("/chat", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        messages: [
          {role: "system", content: "你是上下文压缩器, 只输出摘要正文, 不调用工具, 不复述指令。"},
          {role: "user", content: prompt}
        ],
        effort: "none",
        ephemeral: true,
        server: serverEl.value,
        model: modelEl.value,
        no_tools: true
      })
    });
    if (!resp.ok) return "";
    let text = "";
    await readSSE(resp, (ev) => {
      if (ev.type === "ans") text += ev.text;
      if (ev.type === "error") text = "";
    });
    return text.trim();
  } catch (e) {
    return "";
  }
}

// 粗估 token: 与发送载荷同构, 图片 2600 字符, 2.5 字符/token
function estimateTokens(msgs) {
  let n = systemPrompt ? systemPrompt.length : 0;
  for (const m of msgs) {
    if (typeof m.content === "string") n += m.content.length;
    else if (Array.isArray(m.content)) for (const p of m.content) n += p.type === "text" ? p.text.length : 2600;
    if (m.id) n += String(m.id).length;
    if (m.parent) n += String(m.parent).length;
    if (m.tool_calls) n += JSON.stringify(m.tool_calls).length;
    if (m.tool_call_id) n += String(m.tool_call_id).length;
  }
  return Math.ceil(n / 2.5);
}

// 最近真实用量
function usageFrom(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]._usage) return msgs[i]._usage;
  }
  return null;
}

// 最近带真实用量的节点下标, 无则 -1
function usageIndex(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]._usage) return i;
  }
  return -1;
}

// 快照归一: 丢主 system, 认回交接单
function normalizeMsgs(list) {
  return list
    .map((m) => (m.role === "system" && String(m.content || "").startsWith("[系统通知] 本会话上下文已达阈值") ? {...m, is_compact: true} : m))
    .filter((m) => m.role !== "system" || m.is_compact);
}

// 消息指纹
function msgSig(msgs) {
  const m = msgs[msgs.length - 1];
  if (!m) return "0";
  const c = typeof m.content === "string" ? m.content.length : JSON.stringify(m.content || "").length;
  return `${msgs.length}|${m.id || ""}|${c}`;
}

// 首轮指令
function firstUserText() {
  const c = messages.find((m) => m.is_compact);
  if (c) return c.first_user;
  const u = messages.find((m) => m.role === "user");
  if (!u) return "(无)";
  const text = typeof u.content === "string" ? u.content : u.content.map((p) => (p.type === "text" ? p.text : "[图片]")).join(" ");
  return text.slice(0, 800) || "(无)";
}

// 尾部第 keep 条 user 的下标
function recentCut(msgs, keep) {
  let n = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user" && ++n === keep) return i;
  }
  return -1;
}

// 发送前压缩: 超阈值先折叠, 仍超则留 3 轮并压成交接单
async function preCompress() {
  if (!messages.length) return;
  // 配置读不到必须报错, 否则压缩链静默失效
  let cfg;
  try {
    cfg = await (await fetch("/config.json", {cache: "no-store"})).json();
  } catch (e) {
    add("err", "前置压缩读取 config.json 失败: " + e);
    return;
  }
  const curSrv = (cfg["llm-servers"] || []).find((x) => x.id === serverEl.value);
  const nCtx = currentNctx() || Number(curSrv?.["n-ctx"] || cfg["default-n-ctx"]) || 0;
  const ratio = Number(cfg["compact-ratio"]) || 0.8;
  // 有真实用量就用真实用量并补上其后新增消息(本轮输入/附件等)的估算, 否则整体估算
  let used;
  if (lastUsage && lastUsage.prompt_tokens !== undefined && !lastUsage.synthetic) {
    const base = (lastUsage.prompt_tokens || 0) + (lastUsage.completion_tokens || 0);
    const ui = usageIndex(messages);
    if (ui >= 0) {
      used = base + estimateTokens(messages) - estimateTokens(messages.slice(0, ui + 1));
    } else {
      // 找不到 _usage 节点时按末条新增消息补差, 并取整体估算的较大值
      const lastDelta = estimateTokens(messages) - estimateTokens(messages.slice(0, -1));
      used = Math.max(base + lastDelta, estimateTokens(messages));
    }
  } else {
    used = estimateTokens(messages);
  }
  if (!nCtx || used < nCtx * ratio) return;

  // 一级: 折叠旧工具结果
  const {n, saved} = foldOldToolResults();
  let note = n ? `已折叠 ${n} 条早期工具结果` : "";
  let compactNode = null;

  // 二级: 摘要压缩, 失败退化为截断
  if (used - saved / 2.5 >= nCtx * ratio) {
    let cut = -1;
    for (let keep = 3; keep > 0 && cut <= 0; keep--) cut = recentCut(messages, keep);
    // 切点落在交接单上则跳过
    if (cut > 1) {
      const goal = firstUserText();
      const tail = messages.slice(cut);
      const prompts = tail.filter((m) => m.role === "user")
        .map((m, i) => `${i + 1}. ${typeof m.content === "string" ? m.content.slice(0, 300) : "[多模态消息]"}`)
        .join("\n");
      const status = add("bot", `⏳ 发送前检测到上下文已达 ${(used / nCtx * 100).toFixed(1)}%（${used} / ${nCtx}，阈值 ${ratio * 100}%），正在压缩前 ${cut} 条历史...`);
      const summary = await summarizeHistory(messages.slice(0, cut), Math.floor(nCtx * 0.4) * 2);
      status.remove();
      const banner = `[系统通知] 本会话上下文已达阈值, 刚刚执行了一次历史压缩, 更早的对话不再逐条保留。` +
        `以下三条是继续工作的全局依据, 后续回答必须延续它们, 不得重复已完成的工作:\n` +
        `【首轮用户原始指令】\n${goal}\n\n` +
        `【历史阶段工作摘要】\n${summary || "(摘要生成失败, 早期历史已丢弃)"}\n\n` +
        `【最近三轮用户指令】\n${prompts}`;
      compactNode = {id: "m_compact_" + Date.now(), parent: messages[cut - 1]?.id || null, tail: tail[0]?.id || null, role: "system", is_compact: true, first_user: goal, content: banner};
      messages = [compactNode, ...tail];
      note = summary ? `已压缩前 ${cut} 条历史并锚定首轮与近三轮指令` : `已裁剪前 ${cut} 条历史并保留目标锚点`;
      // 刷新用量, 避免重复压缩
      lastUsage = {prompt_tokens: estimateTokens(messages), completion_tokens: 0, n_ctx: nCtx, synthetic: true};
      usageEl.textContent = "~" + fmtUsage(lastUsage);
      usageEl.title = "";
    }
  }

  // 没动到东西不发回执
  if (!note) return;

  redraw();
  add("bot", `🗜️ 前置压缩完成（原用量 ${used} / ${nCtx}），${note}`);

  // 落工作态快照; 压缩节点同时入账本供分支检出重放
  if (!convo) return;
  try {
    await saveCheckout(compactNode ? {messages, append: [compactNode]} : {messages});
  } catch (e) {
  }
}

// 行内标记, 纯 DOM 免疫 XSS
function renderInline(parent, text) {
  for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g)) {
    if (!part) continue;
    const tag = part.startsWith("**") && part.endsWith("**") && part.length >= 4 ? "strong"
      : part.startsWith("`") && part.endsWith("`") && part.length >= 2 ? "code"
      : part.startsWith("*") && part.endsWith("*") && part.length >= 2 ? "em" : null;
    if (!tag) {
      parent.appendChild(document.createTextNode(part));
      continue;
    }
    const el = document.createElement(tag);
    el.textContent = part.slice(tag === "strong" ? 2 : 1, tag === "strong" ? -2 : -1);
    parent.appendChild(el);
  }
}

// 渲染代码块
function codeBlock(container, lang, lines) {
  const pre = document.createElement("pre");
  pre.className = "code-block";
  if (lang) {
    const badge = document.createElement("div");
    badge.className = "code-lang";
    badge.textContent = lang;
    pre.appendChild(badge);
  }
  const code = document.createElement("code");
  code.textContent = lines.join("\n");
  pre.appendChild(code);
  container.appendChild(pre);
}

// 块级 Markdown
function renderMarkdown(container, text) {
  container.textContent = "";
  let inCode = false, codeLang = "", codeLines = [], currentList = null, paraLines = [];

  const flushPara = () => {
    if (!paraLines.length) return;
    const p = document.createElement("p");
    renderInline(p, paraLines.join("\n"));
    container.appendChild(p);
    paraLines = [];
  };
  const flushList = () => {
    currentList = null;
  };

  for (const line of text.split("\n")) {
    if (inCode) {
      if (line.startsWith("```")) {
        codeBlock(container, codeLang, codeLines);
        inCode = false;
        codeLines = [];
        codeLang = "";
      } else codeLines.push(line);
      continue;
    }
    if (line.startsWith("```")) {
      flushPara();
      flushList();
      inCode = true;
      codeLang = line.slice(3).trim();
      codeLines = [];
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (hMatch) {
      flushPara();
      flushList();
      const h = document.createElement("h" + Math.min(5, hMatch[1].length + 2));
      renderInline(h, hMatch[2]);
      container.appendChild(h);
      continue;
    }
    if (line.startsWith("> ")) {
      flushPara();
      flushList();
      const bq = document.createElement("blockquote");
      renderInline(bq, line.slice(2));
      container.appendChild(bq);
      continue;
    }
    const listMatch = line.match(/^[\*\-]\s+(.*)$/) || line.match(/^(\d+)\.\s+(.*)$/);
    if (listMatch) {
      flushPara();
      const tag = /^\d/.test(line) ? "OL" : "UL";
      if (!currentList || currentList.tagName !== tag) {
        currentList = document.createElement(tag.toLowerCase());
        container.appendChild(currentList);
      }
      const li = document.createElement("li");
      renderInline(li, listMatch[listMatch.length - 1]);
      currentList.appendChild(li);
      continue;
    }
    flushList();
    paraLines.push(line);
  }
  if (inCode) codeBlock(container, codeLang, codeLines);
  flushPara();
}

// SSE 事件落块; done 时补回交接单
function paint(ev, st) {
  if (ev.type === "conversation") {
    // 服务端自动建会话时认领名字, 供后续轮次与图谱复用
    convo = ev.text;
  } else if (ev.type === "think") {
    if (!st.think) st.think = fold("think", "thinking", "");
    st.think.textContent += ev.text;
  } else if (ev.type === "ans") {
    if (!st.bubble) {
      st.bubble = add("bot");
      st.raw = "";
    }
    st.raw += ev.text;
    renderMarkdown(st.bubble, st.raw);
    chat.scrollTop = chat.scrollHeight;
  } else if (ev.type === "call" || ev.type === "result") {
    st.bubble = null;
    st.raw = "";
    st.think = null;
    if (ev.type === "call") showCall(ev.text.name, ev.text.arguments);
    else fold("result", "result", ev.text);
  } else if (ev.type === "usage") {
    lastUsage = ev.text;
    usageEl.textContent = fmtUsage(ev.text);
  } else if (ev.type === "done") {
    // is_compact 被 cleanMsgs 剥掉, 必须本地补回
    const compactNode = messages.find((m) => m.is_compact);
    const nonSystem = ev.text.filter((m) => m.role !== "system");
    messages = compactNode ? [compactNode, ...nonSystem] : nonSystem;
    if (messages.length) currentId = messages.at(-1).id;
    // 全量重绘权威消息
    redraw();
    loadGraph();
  } else if (ev.type === "error") {
    add("err", "error " + ev.text);
  }
}

// 首条 system: OpenRouter 带缓存标记
function systemMessage() {
  const s = serverById(serverEl.value);
  if (!/openrouter\.ai/.test(s?.host || "")) return {role: "system", content: systemPrompt};
  return {role: "system", content: [{type: "text", text: systemPrompt, cache_control: {type: "ephemeral"}}]};
}

// 发一轮; 空输入且末尾是 user 时原样重发, 压缩判定在新提问入列之后
async function run() {
  const text = input.value.trim();
  const hasAttachment = stagedImages.length > 0 || stagedFiles.length > 0;
  const retry = !text && !hasAttachment && messages.at(-1)?.role === "user";
  if ((!text && !hasAttachment && !retry) || busy) return;
  busy = true;
  sendBtn.disabled = true;

  if (!retry) {
    const attachedText = stagedFiles.map((f) => `[附加文件: ${f.name}]\n\`\`\`${f.lang}\n${f.text}\n\`\`\``).join("\n\n");
    const combinedText = [attachedText, text].filter(Boolean).join("\n\n");
    let userContent = combinedText;
    if (stagedImages.length) {
      const parts = stagedImages.map((url) => ({type: "image_url", image_url: {url}}));
      if (combinedText) parts.unshift({type: "text", text: combinedText});
      userContent = parts;
    }
    stagedImages = [];
    stagedFiles = [];
    renderPreview();

    const userMsgId = "m_" + Date.now();
    messages.push({id: userMsgId, parent: currentId, role: "user", content: userContent});
    currentId = userMsgId;
    add("me", userContent);
    input.value = "";
  }
  await preCompress();
  // 主 system -> 交接单 -> 对话 -> 新提问
  const st = {bubble: null, think: null, raw: ""};
  try {
    // 保留节点完整元数据供服务端快照/账本落盘, 跨轮思考由服务端上游载荷剥离
    const cleanMsgs = messages.map(({server, model, ts, ...m}) => m);
    const resp = await fetch("/chat", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        messages: [systemMessage(), ...cleanMsgs],
        effort: effortEl.value,
        conversation: convo,
        server: serverEl.value,
        model: modelEl.value,
        n_ctx: currentNctx(),
        retry
      }),
    });
    // 409 并发拦截必须报出
    if (!resp.ok) throw new Error(`chat ${resp.status} ${await resp.text()}`);
    await readSSE(resp, (ev) => paint(ev, st));
  } catch (e) {
    add("err", String(e));
  }
  busy = false;
  sendBtn.disabled = false;
}

// 单击编辑正文或思考
function bindEditable(el, msg, field = "content") {
  if (!el || !msg) return;
  el.classList.add("editable");
  el.title = "单击编辑内容";
  el.onclick = (e) => {
    if (busy || el.dataset.editing || window.getSelection().toString()) return;
    if (e.target.tagName === "IMG" || e.target.closest("a")) return;
    e.stopPropagation();
    el.dataset.editing = "1";

    const val = msg[field];
    let origText = "";
    if (typeof val === "string") origText = val;
    else if (Array.isArray(val)) origText = val.filter((p) => p.type === "text").map((p) => p.text).join("\n");

    const wrap = document.createElement("div");
    wrap.className = "edit-wrap";
    wrap.onclick = (ev) => ev.stopPropagation();

    const ta = document.createElement("textarea");
    ta.className = "edit-ta";
    ta.value = origText;

    const bar = document.createElement("div");
    bar.className = "edit-bar";

    const okBtn = document.createElement("button");
    okBtn.textContent = "✓";
    okBtn.title = "保存并落盘 (Ctrl+Enter)";

    const cancelBtn = document.createElement("button");
    cancelBtn.textContent = "✕";
    cancelBtn.title = "取消 (Esc)";

    const restoreView = () => {
      delete el.dataset.editing;
      if (field === "reasoning_content") el.textContent = msg.reasoning_content || "";
      else if (msg.role === "user") renderContent(el, msg.content);
      else renderMarkdown(el, msg.content || "");
    };

    const commitSave = async () => {
      const nextText = ta.value;
      if (Array.isArray(msg[field])) {
        const imgs = msg[field].filter((p) => p.type !== "text");
        msg[field] = nextText ? [{type: "text", text: nextText}, ...imgs] : imgs;
      } else {
        msg[field] = nextText;
      }
      const rec = sessionRecords.find((r) => r.id === msg.id);
      if (rec) rec[field] = msg[field];
      restoreView();
      renderGraph();
      if (convo) {
        try {
          const resp = await saveCheckout({messages, edit_id: msg.id, field, value: msg[field]});
          if (!resp.ok) throw new Error(resp.status);
        } catch (err) {
          add("err", "保存修改失败: " + err);
        }
      }
    };

    okBtn.onclick = commitSave;
    cancelBtn.onclick = restoreView;
    ta.onkeydown = (ev) => {
      if (ev.ctrlKey && ev.key === "Enter") commitSave();
      if (ev.key === "Escape") restoreView();
    };

    bar.append(cancelBtn, okBtn);
    wrap.append(ta, bar);
    el.textContent = "";
    el.appendChild(wrap);
    ta.focus();
  };
}

// 按消息类型绘制历史气泡, 可编辑
function history(m) {
  if (m.is_compact) return fold("system compact", "上下文压缩交接摘要（点击展开）", m.content);
  if (m.reasoning_content) bindEditable(fold("think", "thinking", m.reasoning_content), m, "reasoning_content");
  if (m.role === "user") bindEditable(add("me", m.content), m, "content");
  else if (m.role === "tool") fold("result", "result", m.content);
  else if (m.tool_calls) for (const c of m.tool_calls) showCall(c.function.name, c.function.arguments || "{}");
  else if (m.content) {
    const el = add("bot");
    renderMarkdown(el, m.content);
    bindEditable(el, m, "content");
  }
}

let watchTimer = null;
let watchOn = false;
const watchHint = document.getElementById("watch-hint");

// 后台同步提示条
function setWatchHint(text) {
  watchHint.textContent = text || "";
  watchHint.classList.toggle("hidden", !text);
}

// 探测后台生成: 锁定并轮询快照, 结束回填用量
function watchActive(name) {
  if (!name) return;
  if (watchTimer) clearInterval(watchTimer);
  watchOn = false;
  const sync = async () => {
    const data = await (await fetch("/conversation/" + name, {cache: "no-store"})).json();
    const fresh = normalizeMsgs(data.messages || []);
    if (msgSig(fresh) === msgSig(messages)) return;
    messages = fresh;
    currentId = messages.at(-1)?.id || null;
    redraw();
    loadGraph();
  };
  const tick = async () => {
    let st;
    try {
      st = await (await fetch("/status/" + name, {cache: "no-store"})).json();
    } catch (e) {
      return;
    }
    if (st.busy) {
      watchOn = true;
      busy = true;
      sendBtn.disabled = true;
      setWatchHint("⏳ 后台仍在生成中，正在自动同步最新进度...");
      try {
        await sync();
      } catch (e) {}
      return;
    }
    clearInterval(watchTimer);
    watchTimer = null;
    if (!watchOn) return;
    // 已结束: 同步一次, 解锁, 回填 _usage
    watchOn = false;
    try {
      await sync();
    } catch (e) {}
    setWatchHint("");
    busy = false;
    sendBtn.disabled = false;
    showUsage();
  };
  watchTimer = setInterval(tick, 1500);
  tick();
}

// 恢复最新对话, 读不到必须报错
async function restore() {
  let names = [];
  try {
    names = await (await fetch("/conversation")).json();
  } catch (e) {
    add("err", "history list failed " + e);
    return;
  }
  convo = names.length ? names[names.length - 1] : newName();
  try {
    const resp = await fetch("/conversation/" + convo);
    const data = await resp.json();
    if (!resp.ok) {
      add("err", "conversation unreadable " + (data.error || resp.status));
      return;
    }
    messages = normalizeMsgs(data.messages || []);
  } catch (e) {
    add("err", "conversation unreadable " + e);
    return;
  }
  messages.forEach(history);
  if (messages.length) currentId = messages.at(-1).id || null;
  // 刷新后接回真实用量, 没有则估算
  showUsage();
  await loadGraph();
  watchActive(convo);
}

// system = AGENTS.md + 技能清单
async function showSystem() {
  let text = "", skills = [];
  try {
    const r = await fetch("/agents.md");
    text = r.ok ? await r.text() : "";
  } catch (e) {
    text = "fetch failed " + e;
  }
  try {
    const r = await fetch("/skills");
    skills = r.ok ? await r.json() : [];
  } catch (e) {}
  const list = skills.map((s) => `- ${s.name}: ${s.description}\n  parameters: ${JSON.stringify(s.parameters)}`).join("\n");
  const sec = list ? `\n\n## Available Skills\n${list}` : "";
  systemPrompt = ((text.trim() || "(AGENTS.md is empty)") + sec).trim();
  fold("system", "system prompt · AGENTS.md + skills", systemPrompt, sysBox);
  showUsage();
}

let cfgCache = null;

// 按 id 取服务器配置
function serverById(id) {
  return (cfgCache?.["llm-servers"] || []).find((x) => x.id === id);
}

// 持久化当前服务器/模型/思考强度; 环境变量服务器的模型由接口自动识别, 不落盘
async function saveChoice(server, model, effort) {
  if (!server) return;
  const s = serverById(server);
  try {
    await fetch("/config", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({server, model: envKeyName(s) ? "" : (model || ""), effort: effort || ""})
    });
  } catch (e) {}
}

let modelMeta = new Map();

// 当前模型的上下文窗口
function currentNctx() {
  return Number(modelMeta.get(modelEl.value)?.n_ctx) || 0;
}

// 思考档位映射
const EFFORT_LEVEL = {max: "xhigh", xhigh: "xhigh", high: "high", medium: "high", low: "low", minimal: "low"};

// 强制思考模型隐藏 none 档
function applyEffort() {
  const meta = modelMeta.get(modelEl.value)?.reasoning;
  const forced = !!(meta && meta.mandatory);
  const none = effortEl.querySelector('option[value="none"]');
  if (none) {
    none.hidden = forced;
    none.disabled = forced;
  }
  if (forced && effortEl.value === "none") {
    effortEl.value = EFFORT_LEVEL[meta.default_effort] || "high";
  }
}

// 拉取模型列表并恢复选择; 服务器已切走时丢弃过期响应
async function loadModels(serverId) {
  if (!serverId) return;
  modelEl.innerHTML = "<option>loading...</option>";
  try {
    const list = await (await fetch("/models?server=" + encodeURIComponent(serverId))).json();
    if (serverId !== serverEl.value) return;
    const ids = list.map((m) => m.id).sort((a, b) => a.localeCompare(b));
    modelMeta = new Map(list.map((m) => [m.id, m]));
    modelEl.innerHTML = "";
    for (const id of ids) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      modelEl.appendChild(opt);
    }
    const s = serverById(serverId);
    if (s && s.model && ids.includes(s.model)) {
      modelEl.value = s.model;
    } else if (ids.length) {
      modelEl.value = ids[0];
      if (s) s.model = ids[0];
      saveChoice(serverId, ids[0]);
    }
  } catch (e) {
    if (serverId !== serverEl.value) return;
    modelEl.innerHTML = "<option value=''>load error</option>";
  }
  applyEffort();
  showUsage();
}

// ${ENV} 形式返回变量名, 否则 null
function envKeyName(s) {
  const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(s?.["api-key"] || "");
  return m ? m[1] : null;
}

let envCache = null;

// 探测环境变量是否配置, 不拿密钥
async function envSet(name) {
  if (!envCache) {
    try {
      envCache = await (await fetch("/env")).json();
    } catch (e) {
      envCache = {};
    }
  }
  return !!envCache[name];
}

// 填充服务器列表并拉模型
async function initServers() {
  try {
    cfgCache = await (await fetch("/config.json")).json();
    serverEl.innerHTML = "";
    // 只展示已配置环境变量的服务器
    const servers = [];
    for (const s of cfgCache["llm-servers"]) {
      const env = envKeyName(s);
      if (env && !(await envSet(env))) continue;
      servers.push(s);
      const opt = document.createElement("option");
      opt.value = s.id;
      opt.textContent = s.id;
      serverEl.appendChild(opt);
    }
    // 优先恢复已保存的 current-llm; 其不可用时才自动选环境变量服务器或首项
    let want = servers[0]?.id;
    if (servers.some((s) => s.id === cfgCache["current-llm"])) {
      want = cfgCache["current-llm"];
    } else {
      const auto = servers.find((s) => envKeyName(s));
      if (auto) want = auto.id;
    }
    if (want) serverEl.value = want;
    showUsage();
    await loadModels(serverEl.value);
    if (cfgCache["reasoning-effort"]) effortEl.value = cfgCache["reasoning-effort"];
  } catch (e) {
    add("err", "read config.json failed " + e);
  }
}

serverEl.onchange = async () => {
  const serverId = serverEl.value;
  await loadModels(serverId);
  if (serverId !== serverEl.value) return;
  const s = serverById(serverId);
  if (s) s.model = modelEl.value;
  saveChoice(serverId, modelEl.value);
};

modelEl.onchange = () => {
  const s = serverById(serverEl.value);
  if (s) s.model = modelEl.value;
  applyEffort();
  showUsage();
  saveChoice(serverEl.value, modelEl.value);
};

effortEl.onchange = () => {
  if (cfgCache) cfgCache["reasoning-effort"] = effortEl.value;
  saveChoice(serverEl.value, modelEl.value, effortEl.value);
};

initServers();
showSystem();
restore();

fileInput.onchange = () => {
  if (fileInput.files.length) {
    for (const f of fileInput.files) stageFile(f);
    fileInput.value = "";
  }
};

input.onpaste = (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      e.preventDefault();
      stageFile(item.getAsFile());
    } else if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) {
        e.preventDefault();
        stageFile(f);
      }
    }
  }
};

// 拖拽文件入输入区
function dropFiles(e) {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (files && files.length) for (const f of files) stageFile(f);
}

input.ondragover = document.body.ondragover = (e) => e.preventDefault();
input.ondrop = document.body.ondrop = dropFiles;

newBranchBtn.onclick = () => {
  convo = newName();
  messages = [];
  currentId = null;
  sessionRecords = [];
  stagedImages = [];
  stagedFiles = [];
  lastUsage = null;
  usageEl.textContent = "";
  renderPreview();
  chat.textContent = "";
  graphEl.textContent = "";
  renderGraph();
};

// 侧栏宽度拖动
const layout = document.getElementById("layout");
const divider = document.getElementById("divider");
divider.onpointerdown = (e) => {
  divider.setPointerCapture(e.pointerId);
  divider.classList.add("dragging");
  document.body.classList.add("dragging");
  const move = (ev) => layout.style.setProperty("--sidebar-w", `${Math.min(window.innerWidth * 0.6, Math.max(160, ev.clientX))}px`);
  const stop = () => {
    divider.classList.remove("dragging");
    document.body.classList.remove("dragging");
    divider.onpointermove = divider.onpointerup = divider.onpointercancel = null;
  };
  divider.onpointermove = move;
  divider.onpointerup = divider.onpointercancel = stop;
};

// 侧栏收起/展开
const sidebarToggle = document.getElementById("sidebar-toggle");
sidebarToggle.onclick = () => layout.classList.toggle("sidebar-collapsed");

sendBtn.onclick = run;
input.onkeydown = (e) => {
  if (e.ctrlKey && e.key === "Enter") run();
};
