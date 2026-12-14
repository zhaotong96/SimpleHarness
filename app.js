
// 全屏图片灯箱 (Lightbox)
const lightbox = document.createElement("div");
lightbox.id = "lightbox";
lightbox.className = "hidden";
lightbox.innerHTML = `<img id="lightbox-img" alt="enlarged view"><button id="lightbox-close">&times;</button>`;
document.body.appendChild(lightbox);

const lightboxImg = lightbox.querySelector("#lightbox-img");
const lightboxClose = lightbox.querySelector("#lightbox-close");

function openLightbox(src) {
  if (!src) return;
  lightboxImg.src = src;
  lightbox.classList.remove("hidden");
}

function closeLightbox() {
  lightbox.classList.add("hidden");
  lightboxImg.src = "";
}

lightbox.onclick = (e) => {
  if (e.target === lightbox || e.target === lightboxClose || e.target === lightboxImg) {
    closeLightbox();
  }
};

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !lightbox.classList.contains("hidden")) {
    closeLightbox();
  }
});

// 会话状态就是 messages 一个数组, 每次请求全量带上; 存哪个文件、叫什么名、要不要新建, 全在这里决定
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
let currentId = null;
let sessionRecords = [];
let stagedImages = [];
let stagedFiles = [];
let messages = [];
let convo = "";
let systemPrompt = "";
let lastUsage = null;
let busy = false;

// 常用文本文件后缀与 Markdown 语言标识映射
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

// 格式化文件字节尺寸
function fmtSize(bytes) {
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + "KB";
  return (bytes / (1024 * 1024)).toFixed(1) + "MB";
}

// 新对话名: 本地时间戳, 定长且字典序即时间序, 所以服务端只需按名字排序
function newName() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w || 2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

// 渲染消息内容: 支持纯文本字符串或包含文本与 image_url 的 parts 数组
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
        img.style.cursor = "zoom-in";
        img.title = "点击放大查看";
        img.onclick = () => openLightbox(img.src);
        el.appendChild(img);
      }
    }
  }
}

// 渲染待发送附件的预览列表 (缩略图与文本文件标签)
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
    del.textContent = "×";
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
    del.textContent = "×";
    del.onclick = () => {
      stagedFiles.splice(i, 1);
      renderPreview();
    };
    item.append(icon, info, del);
    previewEl.appendChild(item);
  });
}

// 读取并暂存文本或图片文件
function stageFile(file) {
  if (!file) return;
  if (file.type.startsWith("image/")) {
    const reader = new FileReader();
    reader.onload = (e) => {
      stagedImages.push(e.target.result);
      renderPreview();
    };
    reader.readAsDataURL(file);
    return;
  }
  const reader = new FileReader();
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

// 读取图片文件转为 Base64 Data URL (兼容别名)
function stageImageFile(file) {
  stageFile(file);
}

// 从服务端加载只追加账本流, 回放其中追加的编辑事件并构建分支图谱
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
    if (!currentId && sessionRecords.length) {
      currentId = sessionRecords[sessionRecords.length - 1].id;
    }
    renderGraph();
  } catch (e) {}
}

// 切换检出至指定历史节点, 从账本重建祖先路径并在前端重绘; 用量随节点恢复为该节点当时的真实消耗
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

  messages = chain.filter((m) => m.role !== "system").map((m) => {
    const copy = {...m};
    delete copy.server;
    delete copy.model;
    delete copy.ts;
    return copy;
  });
  currentId = targetId;
  // 用量跟着节点走: 目标节点或它最近一个带 _usage 的祖先, 一条都没有才留空交给估算兜底
  lastUsage = null;
  for (let n = nodeMap.get(targetId); n; n = n.parent ? nodeMap.get(n.parent) : null) {
    if (n._usage) {
      lastUsage = n._usage;
      break;
    }
  }
  usageEl.textContent = lastUsage ? fmtUsage(lastUsage) : "";

  chat.textContent = "";
  messages.forEach(history);
  chat.scrollTop = chat.scrollHeight;

  try {
    await fetch("/checkout/" + convo, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({messages})
    });
  } catch (e) {}

  renderGraph();
}

// 渲染分支图谱节点列表: 计算泳道、分支着色、贝塞尔连接线与 SourceGit 风格树状图
function renderGraph() {
  graphEl.textContent = "";
  if (!sessionRecords || !sessionRecords.length) return;

  const nodes = sessionRecords.filter((m) => m.role !== "system");
  if (!nodes.length) return;

  // 确保所有节点具备有效 id 与 parent
  nodes.forEach((m, i) => {
    if (!m.id) m.id = "m_legacy_" + i;
    if (!m.parent && i > 0) m.parent = nodes[i - 1].id;
  });

  const nodeMap = new Map(nodes.map((m) => [m.id, m]));
  const idToIdx = new Map(nodes.map((m, i) => [m.id, i]));

  // 追踪当前检出节点的祖先链 (用于高亮活跃路径)
  const activeChainIds = new Set();
  let curr = currentId ? nodeMap.get(currentId) : null;
  while (curr) {
    activeChainIds.add(curr.id);
    curr = curr.parent ? nodeMap.get(curr.parent) : null;
  }

  // 构建父子拓扑映射
  const childrenMap = new Map();
  for (const m of nodes) {
    const pid = m.parent || "root";
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(m.id);
  }

  // 1. 识别分支 (Branch Detection)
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

  // 2. 计算各分支生命周期区间 [startIdx, endIdx] (startIdx 取父节点索引以确保分叉点预先占用泳道)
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

  // 3. 贪心区间着色算法分配泳道 (Lane Allocation)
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

  // SourceGit 经典分支色盘
  const BRANCH_COLORS = [
    "#4a90e2", // 0: 经典蓝
    "#50b870", // 1: 翡翠绿
    "#f59e0b", // 2: 暖琥珀
    "#a855f7", // 3: 紫罗兰
    "#06b6d4", // 4: 湖蓝青
    "#f43f5e", // 5: 珊瑚红
    "#ec4899", // 6: 霓虹粉
    "#14b8a6", // 7: 薄荷绿
    "#84cc16", // 8: 鲜柠檬
    "#eab308"  // 9: 暖金
  ];

  const ROW_H = 26;
  const LANE_W = 16;
  const PAD_L = 14;

  let maxLane = 0;
  for (const l of laneOfBranch.values()) {
    if (l > maxLane) maxLane = l;
  }
  const svgWidth = PAD_L + (maxLane + 1) * LANE_W + 8;
  const totalHeight = nodes.length * ROW_H;

  // 4. 绘制内联 SVG 泳道图谱画布
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "graph-svg-canvas");
  svg.setAttribute("width", String(svgWidth));
  svg.setAttribute("height", String(totalHeight));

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
    const strokeWidth = isActiveEdge ? "2.5" : "1.8";
    const opacity = isActiveEdge ? "1" : "0.45";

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
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", strokeWidth);
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("opacity", opacity);
    path.setAttribute("fill", "none");
    svg.appendChild(path);
  }

  graphEl.appendChild(svg);

  // 5. 渲染各节点行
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
    row.style.height = `${ROW_H}px`;

    const spacer = document.createElement("div");
    spacer.className = "graph-spacer";
    spacer.style.width = `${svgWidth}px`;

    const dot = document.createElement("span");
    dot.className = "graph-dot";
    dot.style.left = `${dotX - 4}px`;
    dot.style.backgroundColor = color;
    dot.style.color = color;
    spacer.appendChild(dot);

    const roleTag = document.createElement("span");
    roleTag.className = "graph-role " + (m.role || "user");
    roleTag.textContent = m.role === "user" ? "U" : m.role === "assistant" ? "A" : "T";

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
    if (preview.length > 20) preview = preview.slice(0, 20) + "...";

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

// 往对话区追加一个普通消息块, 返回元素本身便于继续往里加字
function add(cls, content) {
  const el = document.createElement("div");
  el.className = cls;
  if (content !== undefined && content !== null) renderContent(el, content);
  chat.appendChild(el);
  chat.scrollTop = chat.scrollHeight;
  return el;
}

// 追加一个默认收起的块, thinking / 工具结果 / 系统提示用它; 返回内部 pre 便于流式追加
function fold(cls, title, body, parent) {
  const box = document.createElement("details");
  box.className = cls;
  const sum = document.createElement("summary");
  sum.textContent = title;
  const pre = document.createElement("pre");
  pre.textContent = body || "";
  box.append(sum, pre);

  // 若结果包含截图路径 /screenshots/*.png，自动附带缩略图并支持点击放大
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

// call 文本形如 "技能名 参数JSON"; 技能名来自文件名不含空格, 故按首个空格切
function showCall(text) {
  const i = text.indexOf(" ");
  fold("call", "call " + (i < 0 ? text : text.slice(0, i)), i < 0 ? "" : text.slice(i + 1));
}

// 把 usage 折成一行: 上下文占用 + 本次生成 / 上限 · tok/s
function fmtUsage(u) {
  if (u.prompt_tokens === undefined) return "";
  return `${u.prompt_tokens}+${u.completion_tokens} / ${u.n_ctx}` + (u.tps ? ` · ${u.tps} tok/s` : "");
}

// 折叠最老 keep 条之外的超长工具结果, 返回折叠条数与节省字符; 只改工作态, 账本原文不动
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

// 读一条 SSE 流, 逐个事件交给回调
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

// 让模型把一段历史压成交接摘要: 走 /chat 的 no_tools 单轮透传并关思考, 超过 limit 字符只留首尾, 失败返回空串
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
        conversation: "",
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

// 粗估一次真实上行载荷的 token 量: 与 cleanMsgs 同构, 只算真正发出去的 role/content/tool_calls/tool_call_id,
// 历史 reasoning_content 已被 cleanMsgs 剥掉故不计, 图片每张折 2600 字符, 整体按 2.5 字符/token 折算
function estimateTokens(msgs) {
  let n = systemPrompt ? systemPrompt.length : 0;
  for (const m of msgs) {
    if (typeof m.content === "string") n += m.content.length;
    else if (Array.isArray(m.content)) for (const p of m.content) n += p.type === "text" ? p.text.length : 2600;
    if (m.tool_calls) n += JSON.stringify(m.tool_calls).length;
    if (m.tool_call_id) n += String(m.tool_call_id).length;
  }
  return Math.ceil(n / 2.5);
}

// 从消息链尾部取最近一条持久化的真实用量: 服务端每轮都把上游回报的 usage 钉在 assistant 节点上
function usageFrom(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]._usage) return msgs[i]._usage;
  }
  return null;
}

// 磁盘快照归一: 主 system 丢弃, 压缩交接单按正文前缀认回来并补上 is_compact
function normalizeMsgs(list) {
  return list
    .map((m) => (m.role === "system" && String(m.content || "").startsWith("[系统通知] 本会话上下文已达阈值") ? {...m, is_compact: true} : m))
    .filter((m) => m.role !== "system" || m.is_compact);
}

// 消息数组指纹: 条数 + 末条 id 与正文长度, 用来判断磁盘上是否又落了新事件
function msgSig(msgs) {
  const m = msgs[msgs.length - 1];
  if (!m) return "0";
  const c = typeof m.content === "string" ? m.content.length : JSON.stringify(m.content || "").length;
  return `${msgs.length}|${m.id || ""}|${c}`;
}

// 取首轮用户指令: 已压缩过就沿用交接单里记下的原文, 否则取 messages 里第一条 user 的正文
function firstUserText() {
  const c = messages.find((m) => m.is_compact);
  if (c) return c.first_user;
  const u = messages.find((m) => m.role === "user");
  if (!u) return "(无)";
  const text = typeof u.content === "string" ? u.content : u.content.map((p) => (p.type === "text" ? p.text : "[图片]")).join(" ");
  return text.slice(0, 800) || "(无)";
}

// 从尾部往前数第 keep 条 user 的下标, 作为"保留最近 keep 轮"的切点; 不足 keep 轮返回 -1
function recentCut(msgs, keep) {
  let n = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user" && ++n === keep) return i;
  }
  return -1;
}

// 发送前压缩: 按当前服务器节点 n-ctx(缺省回落 default-n-ctx) 与 config.json 的 compact-ratio 判定已用量是否超限, 超限就先折叠旧工具结果,
// 仍超限则保留最近 3 轮完整对话, 把更早历史压成"压缩告知 + 首轮指令 + 交接摘要 + 近三轮指令"的 system 交接单
async function preCompress() {
  if (!messages.length) return;
  // 配置读不到必须报出来, 静默吞错会让 nCtx 归零而整条压缩链无声失效
  let cfg;
  try {
    cfg = await (await fetch("/config.json", {cache: "no-store"})).json();
  } catch (e) {
    add("err", "前置压缩读取 config.json 失败: " + e);
    return;
  }
  const curSrv = (cfg["llm-servers"] || []).find((x) => x.id === serverEl.value);
  const nCtx = Number(curSrv?.["n-ctx"] || cfg["default-n-ctx"]) || 0;
  const ratio = Number(cfg["compact-ratio"]) || 0.8;
  // 有真实用量就用真实用量, 只有全新对话或极早期没有 _usage 的会话才退回估算
  const used = lastUsage && lastUsage.prompt_tokens !== undefined
    ? (lastUsage.prompt_tokens || 0) + (lastUsage.completion_tokens || 0)
    : estimateTokens(messages);
  if (!nCtx || used < nCtx * ratio) return;

  // 第一级: 折叠最老的工具结果, 按 2.5 字符/token 粗估, 省够了就不惊动模型
  const {n, saved} = foldOldToolResults();
  let note = n ? `已折叠 ${n} 条早期工具结果` : "";

  // 第二级: 仍超限就在 user 边界切掉最近 3 轮之前的历史, 让模型压成交接摘要; 摘要失败就退化为直接截断
  if (used - saved / 2.5 >= nCtx * ratio) {
    let cut = -1;
    for (let keep = 3; keep > 0 && cut <= 0; keep--) cut = recentCut(messages, keep);
    // cut 落在交接单上时已无正文可压, 再压只会拿交接单去生成交接单, 必须跳过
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
      messages = [{id: "m_compact_" + Date.now(), parent: null, role: "system", is_compact: true, first_user: goal, content: banner}, ...tail];
      note = summary ? `已压缩前 ${cut} 条历史并锚定首轮与近三轮指令` : `已裁剪前 ${cut} 条历史并保留目标锚点`;
      // 用量按压缩后的估算刷新, 否则下一轮还按压缩前的旧数字重复压缩
      lastUsage = {prompt_tokens: estimateTokens(messages), completion_tokens: 0, n_ctx: nCtx};
      usageEl.textContent = fmtUsage(lastUsage);
    }
  }

  // 两级都没真正动到东西(典型是刚压完又刷新, 真实用量还是压前那个大数)就别发假回执, 也别白落一次盘
  if (!note) return;

  chat.textContent = "";
  messages.forEach(history);
  add("bot", `🗜️ 前置压缩完成（原用量 ${used} / ${nCtx}），${note}`);

  // 只落工作态快照, 账本保持只追加不动
  if (!convo) return;
  try {
    await fetch("/checkout/" + convo, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({messages})
    });
  } catch (e) {
  }
}

// 行内标记渲染: 代码、加粗、斜体, 纯 DOM 操作彻底免疫 XSS
function renderInline(parent, text) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const code = document.createElement("code");
      code.textContent = part.slice(1, -1);
      parent.appendChild(code);
    } else if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      parent.appendChild(strong);
    } else if (part.startsWith("*") && part.endsWith("*") && part.length >= 2) {
      const em = document.createElement("em");
      em.textContent = part.slice(1, -1);
      parent.appendChild(em);
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

// 块级 Markdown 渲染: 标题、代码块、列表、引用与段落, 全走 createElement/textContent
function renderMarkdown(container, text) {
  container.textContent = "";
  const lines = text.split("\n");
  let inCode = false, codeLang = "", codeLines = [];
  let currentList = null;
  let paraLines = [];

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

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inCode) {
      if (line.startsWith("```")) {
        const pre = document.createElement("pre");
        pre.className = "code-block";
        if (codeLang) {
          const badge = document.createElement("div");
          badge.className = "code-lang";
          badge.textContent = codeLang;
          pre.appendChild(badge);
        }
        const code = document.createElement("code");
        code.textContent = codeLines.join("\n");
        pre.appendChild(code);
        container.appendChild(pre);
        inCode = false;
        codeLines = [];
        codeLang = "";
      } else {
        codeLines.push(line);
      }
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
      const level = Math.min(5, hMatch[1].length + 2);
      const h = document.createElement("h" + level);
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
    const ulMatch = line.match(/^[\*\-]\s+(.*)$/);
    if (ulMatch) {
      flushPara();
      if (!currentList || currentList.tagName !== "UL") {
        currentList = document.createElement("ul");
        container.appendChild(currentList);
      }
      const li = document.createElement("li");
      renderInline(li, ulMatch[1]);
      currentList.appendChild(li);
      continue;
    }
    const olMatch = line.match(/^(\d+)\.\s+(.*)$/);
    if (olMatch) {
      flushPara();
      if (!currentList || currentList.tagName !== "OL") {
        currentList = document.createElement("ol");
        container.appendChild(currentList);
      }
      const li = document.createElement("li");
      renderInline(li, olMatch[2]);
      currentList.appendChild(li);
      continue;
    }
    flushList();
    paraLines.push(line);
  }

  if (inCode) {
    const pre = document.createElement("pre");
    pre.className = "code-block";
    if (codeLang) {
      const badge = document.createElement("div");
      badge.className = "code-lang";
      badge.textContent = codeLang;
      pre.appendChild(badge);
    }
    const code = document.createElement("code");
    code.textContent = codeLines.join("\n");
    pre.appendChild(code);
    container.appendChild(pre);
  }
  flushPara();
}

// 服务端每条 SSE 事件按类型落到不同的块里; done 回来的数组滤掉主 system, 压缩交接单从前端工作态补回
function paint(ev, st) {
  if (ev.type === "think") {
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
  } else if (ev.type === "call") {
    st.bubble = null;
    st.raw = "";
    st.think = null;
    showCall(ev.text);
  } else if (ev.type === "result") {
    st.bubble = null;
    st.raw = "";
    st.think = null;
    fold("result", "result", ev.text);
  } else if (ev.type === "usage") {
    lastUsage = ev.text;
    usageEl.textContent = fmtUsage(ev.text);
  } else if (ev.type === "done") {
    // 交接单只活在前端工作态: 发送时 cleanMsgs 剥掉了 is_compact, 服务端回显里认不出来, 必须从本地补回
    const compactNode = messages.find((m) => m.is_compact);
    const nonSystem = ev.text.filter((m) => m.role !== "system");
    messages = compactNode ? [compactNode, ...nonSystem] : nonSystem;
    if (messages.length) currentId = messages[messages.length - 1].id;
    // 全量重绘: 以服务端权威 messages 重建所有气泡, 多工具中间气泡与旧轮次都绑到最新对象
    chat.textContent = "";
    messages.forEach(history);
    chat.scrollTop = chat.scrollHeight;
    loadGraph();
  } else if (ev.type === "error") {
    add("err", "error " + ev.text);
  }
}

// 首条 system 消息: OpenRouter 节点带 ephemeral 缓存标记, 复用它稳定的前缀缓存
function systemMessage() {
  const s = (cfgCache?.["llm-servers"] || []).find((x) => x.id === serverEl.value);
  if (!/openrouter\.ai/.test(s?.host || "")) return {role: "system", content: systemPrompt};
  return {role: "system", content: [{type: "text", text: systemPrompt, cache_control: {type: "ephemeral"}}]};
}

// 发一轮对话: 先做发送前压缩, 有输入就追加新 user 节点; 无输入但历史非空时, 绝对原样重发当前 messages(不截断、不重绘)
async function run() {
  const text = input.value.trim();
  const hasAttachment = stagedImages.length > 0 || stagedFiles.length > 0;
  const retry = !text && !hasAttachment && messages.length > 0;
  if ((!text && !hasAttachment && !retry) || busy) return;
  busy = true;
  sendBtn.disabled = true;
  await preCompress();

  if (!retry) {
    let attachedText = "";
    if (stagedFiles.length) {
      attachedText = stagedFiles.map((f) => `[附加文件: ${f.name}]\n\`\`\`${f.lang}\n${f.text}\n\`\`\``).join("\n\n");
    }
    const combinedText = [attachedText, text].filter(Boolean).join("\n\n");

    let userContent = combinedText;
    if (stagedImages.length) {
      const parts = [];
      if (combinedText) parts.push({type: "text", text: combinedText});
      for (const url of stagedImages) {
        parts.push({type: "image_url", image_url: {url}});
      }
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
  // 请求体结构: 主 system(AGENTS.md+技能清单) -> 压缩交接单(若有, 固定在 messages[0]) -> 最近对话 -> 新提问
  const st = {bubble: null, think: null, raw: ""};
  try {
    const cleanMsgs = messages.map(({role, content, tool_calls, tool_call_id}) => {
      const m = {role, content};
      if (tool_calls) m.tool_calls = tool_calls;
      if (tool_call_id) m.tool_call_id = tool_call_id;
      return m;
    });
    const resp = await fetch("/chat", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        messages: [systemMessage()].concat(cleanMsgs),
        effort: effortEl.value,
        conversation: convo,
        server: serverEl.value,
        model: modelEl.value,
        retry
      }),
    });
    // 后端以 409 挡住同一会话的并发轮次, 必须显式报出来, 不能当成空流静默收场
    if (!resp.ok) throw new Error(`chat ${resp.status} ${await resp.text()}`);
    await readSSE(resp, (ev) => paint(ev, st));
  } catch (e) {
    add("err", String(e));
  }
  busy = false;
  sendBtn.disabled = false;
}

// 绑定单击原位编辑: 支持正文 content 或思考 reasoning_content, 兼容图文混合数组
function bindEditable(el, msg, field = "content") {
  if (!el || !msg) return;
  el.style.cursor = "pointer";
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
    ta.style.cssText = "width:100%;min-height:80px;box-sizing:border-box;font:inherit;padding:6px;border-radius:6px;";

    const bar = document.createElement("div");
    bar.style.cssText = "display:flex;gap:6px;justify-content:flex-end;margin-top:6px;";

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
          const resp = await fetch("/checkout/" + convo, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({messages, edit_id: msg.id, field, value: msg[field]})
          });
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
    ta.style.height = Math.min(400, Math.max(80, ta.scrollHeight + 4)) + "px";
  };
}

// 把磁盘恢复出来的一条消息画成与实时流一致的样式, 压缩交接单画成折叠块, 正文与思考块可单击编辑
function history(m) {
  if (m.is_compact) return fold("system", "🗜️ 上下文压缩交接摘要（点击展开）", m.content);
  if (m.reasoning_content) bindEditable(fold("think", "thinking", m.reasoning_content), m, "reasoning_content");
  if (m.role === "user") bindEditable(add("me", m.content), m, "content");
  else if (m.role === "tool") fold("result", "result", m.content);
  else if (m.tool_calls) for (const c of m.tool_calls) showCall(c.function.name + " " + (c.function.arguments || "{}"));
  else if (m.content) {
    const el = add("bot");
    renderMarkdown(el, m.content);
    bindEditable(el, m, "content");
  }
}

let watchTimer = null;
let watchHint = null;
let watchOn = false;

// 后台同步提示条: 有文字就显示, 传空就隐藏; 元素首次用到才建, 不占静态页面结构
function setWatchHint(text) {
  if (!watchHint) {
    watchHint = document.createElement("div");
    watchHint.id = "watch-hint";
    document.getElementById("bar").appendChild(watchHint);
  }
  watchHint.textContent = text || "";
  if (text) watchHint.classList.remove("hidden");
  else watchHint.classList.add("hidden");
}

// 页面恢复后探测该会话后台是否仍在生成: 是则锁住发送、每 1.5s 拉磁盘快照增量重绘, 结束后解锁并回填真实用量
function watchActive(name) {
  if (!name) return;
  if (watchTimer) clearInterval(watchTimer);
  watchOn = false;
  const sync = async () => {
    const data = await (await fetch("/conversation/" + name, {cache: "no-store"})).json();
    const fresh = normalizeMsgs(data.messages || []);
    if (msgSig(fresh) === msgSig(messages)) return;
    messages = fresh;
    currentId = messages.length ? messages[messages.length - 1].id || null : null;
    chat.textContent = "";
    messages.forEach(history);
    chat.scrollTop = chat.scrollHeight;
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
    // 已结束: 补最后一次同步, 解锁界面, 并用磁盘上的真实 _usage 回填底栏
    watchOn = false;
    try {
      await sync();
    } catch (e) {}
    setWatchHint("");
    busy = false;
    sendBtn.disabled = false;
    lastUsage = usageFrom(messages);
    usageEl.textContent = lastUsage ? fmtUsage(lastUsage) : "";
  };
  watchTimer = setInterval(tick, 1500);
  tick();
}

// 打开页面先要回磁盘上的对话: 列名字取最新的一个, 没有就新建; 读不到必须报错, 不能装成空对话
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
  if (messages.length) {
    currentId = messages[messages.length - 1].id || null;
  }
  // 刷新后第一件事是把上一轮真实用量接回来, 有它就绝不再走估算
  lastUsage = usageFrom(messages);
  usageEl.textContent = lastUsage ? fmtUsage(lastUsage) : "";
  await loadGraph();
  watchActive(convo);
}

// 系统提示由 AGENTS.md 与启动时遍历的技能清单拼接而成, 发送时作为首条 system 消息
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
}

let cfgCache = null;

// 持久化当前选中的服务器、模型与思考强度至 config.json; 环境变量服务器的模型是自动识别的, 绝不落盘
async function saveChoice(server, model, effort) {
  if (!server) return;
  const s = (cfgCache?.["llm-servers"] || []).find((x) => x.id === server);
  if (envKeyName(s)) return;
  try {
    await fetch("/config", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({server, model: model || "", effort: effort || ""})
    });
  } catch (e) {}
}

let modelMeta = new Map();

// OpenRouter 的思考档位映射到界面的 low/high/xhigh
const EFFORT_LEVEL = {max: "xhigh", xhigh: "xhigh", high: "high", medium: "high", low: "low", minimal: "low"};

// 强制思考的模型不允许选 none: 隐藏该档位, 当前是 none 就切到模型默认强度
function applyEffort() {
  const meta = modelMeta.get(modelEl.value);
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

// 联动拉取指定服务器下的模型列表并恢复已选模型
async function loadModels(serverId) {
  if (!serverId) return;
  modelEl.innerHTML = "<option>loading...</option>";
  try {
    const list = await (await fetch("/models?server=" + encodeURIComponent(serverId))).json();
    const ids = list.map((m) => m.id).sort((a, b) => a.localeCompare(b));
    modelMeta = new Map(list.map((m) => [m.id, m.reasoning || null]));
    modelEl.innerHTML = "";
    for (const id of ids) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      modelEl.appendChild(opt);
    }
    const s = (cfgCache?.["llm-servers"] || []).find((x) => x.id === serverId);
    if (s && s.model && ids.includes(s.model)) {
      modelEl.value = s.model;
    } else if (ids.length) {
      modelEl.value = ids[0];
      if (s) s.model = ids[0];
      saveChoice(serverId, ids[0]);
    }
  } catch (e) {
    modelEl.innerHTML = "<option value=''>load error</option>";
  }
  applyEffort();
}

// 形如 ${ENV_NAME} 的 api-key 返回变量名, 普通字面量返回 null
function envKeyName(s) {
  const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(s?.["api-key"] || "");
  return m ? m[1] : null;
}

let envCache = null;

// 探测环境变量是否已配置: 后端只回布尔值, 前端永远拿不到密钥本身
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

// 读取 config.json 配置并填充服务器列表, 随后联动拉取可用模型
async function initServers() {
  try {
    cfgCache = await (await fetch("/config.json")).json();
    serverEl.innerHTML = "";
    // 环境变量没配置的服务器不展示, 已配置的收进 servers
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
    // 环境变量服务器自动选中: 模型列表自动加载, 且选择永不落盘
    let want = servers[0]?.id;
    if (servers.some((s) => s.id === cfgCache["current-llm"])) want = cfgCache["current-llm"];
    const auto = servers.find((s) => envKeyName(s));
    if (auto) want = auto.id;
    if (want) serverEl.value = want;
    await loadModels(serverEl.value);
    if (cfgCache["reasoning-effort"]) effortEl.value = cfgCache["reasoning-effort"];
  } catch (e) {
    add("err", "read config.json failed " + e);
  }
}

serverEl.onchange = async () => {
  await loadModels(serverEl.value);
  const s = (cfgCache?.["llm-servers"] || []).find((x) => x.id === serverEl.value);
  if (s) s.model = modelEl.value;
  saveChoice(serverEl.value, modelEl.value);
};

modelEl.onchange = () => {
  const s = (cfgCache?.["llm-servers"] || []).find((x) => x.id === serverEl.value);
  if (s) s.model = modelEl.value;
  applyEffort();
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

input.ondragover = (e) => e.preventDefault();
input.ondrop = (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (files && files.length) {
    for (const f of files) stageFile(f);
  }
};

document.body.ondragover = (e) => e.preventDefault();
document.body.ondrop = (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (files && files.length) {
    for (const f of files) stageFile(f);
  }
};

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

sendBtn.onclick = run;
input.onkeydown = (e) => {
  if (e.ctrlKey && e.key === "Enter") run();
};
