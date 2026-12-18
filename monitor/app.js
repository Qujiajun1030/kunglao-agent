import icons from "./icons.js";
const $ = (id) => document.getElementById(id);
const svg = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
document
  .querySelectorAll("[data-i]")
  .forEach((el) => (el.innerHTML = svg(el.dataset.i)));
const esc = (x) =>
  String(x).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const clock = (t) => new Date(t).toTimeString().slice(0, 8);
const duration = (t) =>
  t < 1000
    ? Math.max(0, t) + " ms"
    : t < 60000
      ? (t / 1000).toFixed(2) + " s"
      : `${Math.floor(t / 60000)}m ${Math.floor((t % 60000) / 1000)}s`;
const status = {
  all: "全部",
  running: "执行中",
  ok: "成功",
  error: "失败",
  cancelled: "中断",
};
const badge = (r) =>
  `<span class="status ${r.state}">${status[r.state]}</span>`;
const glyph = (r) => {
  const [name, color] = {
    read: ["file-text", "running"],
    write: ["file-plus-2", "ok"],
    edit: ["pencil-line", "gold"],
    Agent: ["bot", "purple"],
    bash: ["terminal", "cancelled"],
    grep: ["search", "running"],
  }[r.tool] || ["blocks", "purple"];
  return `<i class="${color}">${svg(name)}</i>`;
};
const start = Date.now() - 50000;
const demo = {
  id: "demo",
  project: "示例会话",
  phase: "回放",
  start,
  closed: true,
  rows: [
    ["ls", "docs", 0, 380],
    ["read", "README.md", 1, 1870],
    ["read", "notes.md", 1.6, 1050],
    ["grep", "docs", 4, 1230],
    ["Agent", "doc-reader", 7, 14800],
    ["Agent", "doc-reader", 8, 9100],
    ["read", "plan.md", 10, 3100],
    ["write", "summary.md", 24, 3210],
    ["bash", "", 28, 3550, 1],
    ["edit", "summary.md", 33, 2200],
    ["bash", "", 36, 3200],
    ["Agent", "doc-checker", 40, 9850],
  ]
    .map(([tool, target, offset, ms, code], i) => ({
      id: i + 1,
      tool,
      target,
      start: start + offset * 1000,
      end: start + offset * 1000 + ms,
      state: code ? "error" : "ok",
      code,
    }))
    .reverse(),
};
let sessions = [],
  current = demo,
  selected,
  filter = "all",
  slow = false,
  paused = false,
  online = false,
  now = Date.now(),
  pinned = false;
const elapsed = (r) =>
  (r.end ?? Math.max(r.start, Math.min(now, current.seen + 12000))) - r.start;
function reset(s) {
  current = s;
  filter = "all";
  selected = undefined;
  $("search").value = "";
  $("list").scrollTop = 0;
  $("details").classList.remove("open");
}
function library() {
  const data =
    current.id === "demo"
      ? {
          items: [
            { name: "doc-review", candidate: true, records: 1, loaded: false },
            { name: "doc-outline", candidate: false, records: 3, loaded: true },
            {
              name: "release-notes",
              candidate: false,
              records: 0,
              loaded: false,
            },
          ],
        }
      : current.skills;
  const skills = Array.isArray(data?.items)
    ? data.items.filter((s) => s && typeof s.name === "string")
    : [];
  const rows = skills
    .map(
      (s) =>
        `<tr><td class="mono">${esc(s.name)}</td><td class="${s.candidate ? "gold" : "running"}">${s.candidate ? "候选" : "正式"}</td><td class="${s.loaded ? "ok" : "cancelled"}">${s.loaded ? "已加载" : "未加载"}</td><td>${Number.isInteger(s.records) ? s.records : "未知"}</td></tr>`,
    )
    .join("");
  const base = current.builtins;
  $("library").innerHTML =
    `<h2>空佬基础技能</h2><p class="note">${Array.isArray(base) ? `已注册 ${base.length} 个命令` : '此会话未上报基础技能，请在 Pi 使用 /kunglao-doctor 查看。'}</p>
    <div class="chips">${Array.isArray(base)?base.map(n=>`<code>/skill:${esc(n)}</code>`).join(''):''}</div>
    <h2>项目经验技能</h2><p class="note">候选技能仍在暂存目录。经验记录统计日志条数，验证结果请在 Pi 中核对。</p>` +
    `${data?.partial ? '<small class="gold">部分记录不可读或已截断</small>' : ""}<table><thead><tr><th>项目技能</th><th>目录</th><th>会话状态</th><th>经验记录</th></tr></thead><tbody>${rows}</tbody></table>${rows ? "" : `<div class="empty">${data ? "当前项目暂无技能" : "无技能快照"}</div>`}`;
}
let view = 'activityView';
const number = n => Number.isSafeInteger(n) ? n.toLocaleString('zh-CN') : '—';
const agentLabel = r => new Map(Object.entries({completed:'已完成',background:'后台已派发',running:'执行中',queued:'排队中',steered:'已调整',aborted:'已取消',stopped:'已停止',error:'执行失败',failed:'执行失败'})).get(r.agent) || (r.state==='running'?'调度中':r.state==='error'?'派发失败':r.state==='cancelled'?'调度中断':'结果未上报');
const agentTime = r => Number.isSafeInteger(r.durationMs) ? duration(r.durationMs) : '—';
const sessionState = s => s.closed ? '已结束' : now-s.seen>12000 ? '心跳中断' : '在线';
let taskChoice;
const fee = t => t.priced ? `Pi 估算 $${Number(t.cost).toFixed(4)}（${number(t.priced)}/${number(t.replies)} 条有正数报价）` : '费用未知 · Pi 未提供可核实的价格';
function taskReport(s,cards) {
  const tasks=Array.isArray(s.tasks)?s.tasks:[];
  if(!tasks.length) return '<h2>任务复盘</h2><p class="note">当前会话没有任务统计。加载新版扩展后，输入 /kunglao-web history 可补录当前分支。</p>';
  const chosen=tasks.find(t=>taskChoice===`${s.id}:${t.id}`) ?? tasks.reduce((a,b)=>a.tools>=b.tools?a:b);
  const t=chosen;
  const when=ts=>new Date(ts).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const finish=new Map([['stop','正常结束'],['error','模型报错'],['length','达到长度限制'],['aborted','已取消'],['toolUse','已请求工具'],['waiting','等待回复']]).get(t.finish) || '未知';
  const list=tasks.map(a=>`<button data-task="${Number(a.id)}" aria-pressed="${a===t}"><b>任务 #${number(a.id)}</b><small>${when(a.start)} · ${number(a.tools)} 次调用</small></button>`).join('');
  const check=(k,v)=>`<div class="evidence"><span>${k}</span><b>${v}</b></div>`;
  const visible=s.rows.filter(r=>r.task===t.id).length;
  return `<h2>任务复盘 · ${esc(s.project)}</h2><p class="note">按用户输入分段，默认选中主工具调用最多的一段。保留最近 48 段，迟到的回执归入原任务。</p>
  <div class="taskgrid"><div class="tasklist">${list}</div><div class="taskbody">
  <h2>任务 #${number(t.id)}</h2><p class="note">${when(t.start)} → ${when(t.last)} · 记录跨度 ${duration(t.last-t.start)}</p>
  ${cards([['主工具结果',number(t.tools)],['主工具报错',number(t.failures)],['子代理调用工具',number(t.childTools)],['模型回复',number(t.replies)]])}
  <h2>完成情况</h2>${check('主模型最后一次回复',finish)}${check('子任务完成',`${number(t.completed)} / ${number(t.dispatch)} · 失败或中断 ${number(t.failed)}`)}${check('后台回执',`${number(t.receipts)} / ${number(t.background)}`)}${check('业务验收','<span class="gold">未核验 · 无独立判题数据</span>')}
  <h2>用量明细</h2>${check('主模型输入 / 输出',t.measured?`${number(t.input)} / ${number(t.output)} Token`:'未上报')}${check('缓存读取 / 写入',t.measured?`${number(t.cacheRead)} / ${number(t.cacheWrite)} Token`:'未上报')}${check('子代理 Token',`${t.reported?number(t.childTokens):'—'} · ${number(t.reported)}/${number(t.dispatch)} 次上报`)}
  <p class="note">${fee(t)}。缓存和子代理用量分列。主会话统计覆盖 ${number(t.measured)} / ${number(t.replies)} 条回复。</p>
  <small>保留的活动明细 ${number(visible)} 条 · 会话累计 ${number(s.usage?.tools)} 条主工具结果</small></div></div>`;
}
function report() {
  const rows = current.rows;
  const agents = rows.filter(r=>r.tool==='Agent');
  const cards = pairs => `<div class="facts">${pairs.map(([name,value])=>`<div><small>${name}</small><b>${esc(value)}</b></div>`).join('')}</div>`;
  let html='';
  if(view==='tasksView') html=taskReport(current,cards);
  else if(view==='agentsView') {
    const failures=agents.filter(r=>r.state==='error'||['failed','error'].includes(r.agent));
    html=`<h2>主会话 · ${esc(current.project)}</h2><p class="note">按派发时间倒序排列。后台派发后，收到独立回执才更新子任务结果。横线表示插件未提供数据。</p>`+
      cards([['派发记录',agents.length],['确认完成',agents.filter(r=>r.agent==='completed').length],['失败',failures.length],['后台待回执',agents.filter(r=>r.agent==='background').length]])+
      agents.map(r=>`<button class="record" data-call="${r.id}"><div><b>${esc(r.target||'未提供角色名')}</b><small>#${r.id} · ${clock(r.start)} · 调度${status[r.state]}</small></div><div><span class="${['failed','error'].includes(r.agent)||r.state==='error'?'error':r.agent==='completed'?'ok':'gold'}">${agentLabel(r)}</span><small>工具 ${number(r.toolUses)} · Token ${number(r.totalTokens)} · 耗时 ${agentTime(r)}</small></div></button>`).join('') + (agents.length?'':'<p class="empty">当前记录中没有子代理调度</p>');
  } else if(view==='usageView') {
    const u=current.usage;
    html='<h2>主会话用量</h2><p class="note">按 Pi 返回的模型消息统计。缓存单独列出，子代理用量不计入主会话。</p>';
    if(u){
      const parts=[['输入',u.input],['输出',u.output],['缓存读取',u.cacheRead],['缓存写入',u.cacheWrite]];
      const peak=Math.max(1,...parts.map(([,n])=>n));
      html+=cards([['模型回复',number(u.replies)],['含用量的回复',number(u.measured)],['模型报错',number(u.errors)],['输入 + 输出 Token',u.measured?number(u.input+u.output):'—']]);
      html+=`<p class="note">${fee(u)}。金额仅供参考，实际扣费以服务商账单为准。</p>`;
      if(u.measured) html+=parts.map(([k,n])=>`<div class="comparison"><span>${k}</span><strong>${number(n)}</strong><div><i style="background:var(--live);width:${100*n/peak}%"></i></div></div>`).join('');
    }else html+='<p class="note gold">该会话没有上报模型用量。新版扩展加载后可使用 /kunglao-web history 补录当前分支。</p>';
    const measured=agents.filter(r=>Number.isSafeInteger(r.totalTokens));
    html+=`<h2>子代理已上报用量</h2><p class="note">${measured.length} / ${agents.length} 次调度提供了 Token 数，未上报的任务不参与统计。</p>`+measured.map(r=>`<button class="record" data-call="${r.id}"><b>#${r.id} · ${esc(r.target)}</b><span>${number(r.totalTokens)} Token</span></button>`).join('');
  } else if(view==='historyView') {
    html='<h2>最近共享的会话</h2><p class="note">点击查看活动。服务只在内存中保留最近 12 个会话，每个最多 300 条工具记录。服务重启后清空。</p>'+sessions.map(s=>`<button class="record" data-session="${esc(s.id)}"><div><b>${esc(s.project)}</b><small>接入于 ${esc(new Date(s.start).toLocaleString('zh-CN',{hour12:false}))} · ${s.history?'含历史':'实时记录'}</small></div><div><span class="${sessionState(s)==='在线'?'ok':'cancelled'}">${sessionState(s)}</span><small>${s.rows.length} 条 · ${s.rows.filter(r=>r.state==='error').length} 次失败</small></div></button>`).join('')+`<p class="note">补录历史时，在尚未共享的 Pi 会话输入 <code>/kunglao-web history</code>。只读取当前分支的工具结果和用量，历史记录按结果时间显示。</p>`;
  }
  if($('report').dataset.rendered!==html) {
    const top=$('report').querySelector('.tasklist')?.scrollTop;
    $('report').dataset.rendered=html;
    $('report').innerHTML=html;
    const list=$('report').querySelector('.tasklist');
    if(list) list.scrollTop=top??0;
  }
}
function showView(id) {
  view=id;
  $('library').hidden=id!=='skillsView';
  $('report').hidden=['skillsView','activityView'].includes(id);
  for(const button of $('views').querySelectorAll('button')) button.setAttribute('aria-pressed',String(button.id===id));
  $("details").classList.remove("open");
  render();
}
$('views').onclick=e=>{const b=e.target.closest('button');if(b)showView(b.id)};
$('report').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.task){taskChoice=`${current.id}:${b.dataset.task}`;report();return;}
  if(b.dataset.session){$('sessions').value=b.dataset.session;$('sessions').dispatchEvent(new Event('change'));}
  else {filter='all';$('search').value='';selected=Number(b.dataset.call);}
  showView('activityView');
  if(b.dataset.call){$('details').classList.add('open');$('list').querySelector('.selected')?.scrollIntoView({block:'nearest'});}
};
const operation = (r) => {
  const verb = new Map([
    ["read", "读取"], ["write", "写入"], ["edit", "编辑"], ["ls", "查看目录"],
    ["find", "查找文件"], ["grep", "搜索"], ["bash", "执行命令"], ["Agent", "子代理"],
  ]).get(r.tool) || r.tool;
  return [verb, r.target].filter(Boolean).join(" ");
};
function summary(rows, example, stale) {
  const active = rows.filter(r => r.state === "running");
  const last = rows.reduce((a, b) => !a || (b.end ?? b.start) > (a.end ?? a.start) ? b : a, null);
  const failures = rows.filter(r => r.state === "error").length;
  let title = current.phase, tone = "ok", label = "当前状态";
  let note = last
    ? `${clock(last.end ?? last.start)} · ${operation(last)} · ${last.end ? status[last.state] : "开始执行"}`
    : "尚无工具记录";
  if (example) {
    title = "等待 Pi 接入";
    label = "示例回放";
    note = "在 Pi 终端输入 /kunglao-web 查看自己的会话。下方是示例数据。";
  } else if (paused || !online || stale || current.closed) {
    label = `最后同步 ${clock(current.seen)}`;
    title = paused ? "已暂停刷新" : !online ? "看板连接中断" : stale ? "会话离线" : "会话已结束";
    tone = paused || current.closed ? "cancelled" : "gold";
    if (!current.closed) note = `仅显示上次记录 · ${note}`;
  } else if (current.phase === "模型出错") {
    tone = "error";
    note = "请回到 Pi 终端查看错误信息";
  } else if (active.length) {
    tone = "running";
    label = active.length > 1 ? `${active.length} 项并行执行` : "正在执行";
    title = operation(active[0]);
    note = `已用 ${duration(elapsed(active[0]))} · ${active.length > 1 ? '同时执行 ' + operation(active[1]) : '开始于 ' + clock(active[0].start)}`;
  } else if (current.phase === "已取消") tone = "gold";
  else if (!rows.length && current.phase==='就绪') note='已连接，等待主会话调用工具。接入前的记录需用 history 模式补录。';
  else if (current.phase!=='模型处理中' && rows.some(r=>r.agent==='background')) {
    title='等待后台回执'; tone='gold';
    note=`${rows.filter(r=>r.agent==='background').length} 次后台派发尚未收到完成通知，详情见子代理页。`;
  }
  $("summaryLabel").textContent = label;
  $("phase").textContent = title;
  $("summary").dataset.tone = tone;
  $("lastEvent").textContent = note;
  $("issues").hidden = !failures || example;
  $("issues").textContent = `查看 ${failures} 条失败记录`;
}
$("issues").onclick = () => {
  filter = "error";
  $("search").value = "";
  selected = undefined;
  render();
  $("tabs").querySelector('.chosen').focus();
  $("tabs").scrollIntoView({block: "center"});
};
function detail(row, rows, disconnected) {
  const shell = /^(bash|powershell|pwsh)$/i.test(row.tool);
  const pending = row.state === 'running';
  const stamp = t => `${clock(t)}.${String(new Date(t).getMilliseconds()).padStart(3, '0')}`;
  const info = [];
  if (shell) info.push(['退出码', Number.isInteger(row.code) ? row.code : pending ? '尚无结果' : '工具未提供']);
  if (row.target) info.push([row.tool === 'Agent' ? '子代理角色' : ['ls','grep','find'].includes(row.tool) ? '搜索范围' : '文件名', row.target]);
  const message = row.issue==='timeout'?'工具报告执行超时。':{
    running: disconnected ? '同步已停止，无法确认是否仍在执行。' : '正在等待工具返回。',
    ok: row.tool === 'Agent' ? '调度调用已返回，不能据此判定子任务完成。' : 'Pi 未报告工具错误。',
    error: 'Pi 报告调用失败。错误原文请在终端查看。',
    cancelled: '记录中断，未收到工具的最终结果。',
  }[row.state];
  const hint = shell ? '为保护隐私，看板不采集命令、参数和输出。' : '';
  if(row.tool==='Agent') info.push(['子任务状态',agentLabel(row)],['工具调用',number(row.toolUses)],['子任务 Token',number(row.totalTokens)],['子任务耗时',agentTime(row)]);
  if(row.historical) info.push(['历史结果时间',stamp(row.end)]);
  else info.push(['开始时间', stamp(row.start)], [row.state === 'cancelled' ? '记录截止' : '结束时间', row.end ? stamp(row.end) : '未收到结束事件']);
  const same = rows.filter(r => r.tool === row.tool);
  const times = same.filter(r => !r.historical && ['ok','error'].includes(r.state)).map(elapsed).sort((a,b) => a-b);
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[mid] : (times[mid-1] + times[mid]) / 2;
  const ms = elapsed(row);
  const bar = (label,value,color) => `<div class="comparison"><span>${label}</span><strong class="mono">${duration(value)}</strong><div><i style="width:${100*value/Math.max(ms,median || 0,1)}%;background:var(--${color})"></i></div></div>`;
  const index = rows.indexOf(row);
  const jump = (label,r) => r ? `<button data-id="${r.id}" title="${esc(operation(r))}"><span>${label} #${r.id}</span><b>${esc(operation(r))}</b>${badge(r)}</button>` : '';
  return `<div class="identity">${glyph(row)}<div><b>${esc(operation({...row,target:''}))}</b><small class="mono">${esc(row.tool)} · #${row.id}</small></div>${pending && disconnected ? '<small>状态未知</small>' : badge(row)}</div>
    <p class="verdict">${message} ${hint}</p>
    <dl>${info.map(([key,value])=>`<dt>${key}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
    <section class="compare">${row.historical?'<p>历史结果没有准确的开始时间，不计入耗时统计。</p>':bar(pending ? '已观察时长' : row.tool==='Agent'?'调度耗时':'本次耗时',ms,'live')}${times.length ? bar(`同工具中位数（${times.length} 次）`,median,'muted') : ''}
    <small>当前记录中调用 ${same.length} 次，失败 ${same.filter(r=>r.state==='error').length} 次</small></section>
    <div class="nearby">${jump('上一条',rows[index+1])}${jump('下一条',rows[index-1])}</div>`;
}
function render() {
  if (!$('report').hidden) report();
  if (!$("library").hidden) library();
  const rows = current.rows,
    example = current.id === "demo",
    stale = !example && !current.closed && now - current.seen > 12000;
  $("connection").className = online ? "online" : "error";
  $("connection").textContent = online ? "本地服务在线" : "连接中断";
  summary(rows, example, stale);
  $("pause").innerHTML =
    svg(paused ? "play" : "pause") + (paused ? "继续刷新" : "暂停刷新");
  $("pause").title = paused ? "继续刷新" : "暂停刷新";
  const choices = [...sessions, demo]
    .map(
      (s) =>
        `<option value="${esc(s.id)}">${esc(s.project)}${s.id === "demo" ? "" : " · " + clock(s.start)}</option>`,
    )
    .join("");
  if ($("sessions").dataset.options !== choices) {
    $("sessions").innerHTML = choices;
    $("sessions").dataset.options = choices;
  }
  $("sessions").value = current.id;
  const stats = [
    ["layers-3", "工具调用", rows.length, ""],
    [
      "activity",
      !example && (stale || !online || paused || current.closed) ? "未确认结束" : "执行中",
      rows.filter((r) => r.state === "running").length,
      "running",
    ],
    ["circle-check", "成功", rows.filter((r) => r.state === "ok").length, "ok"],
    [
      "circle-x",
      "失败",
      rows.filter((r) => r.state === "error").length,
      "error",
    ],
  ];
  $("metrics").innerHTML = stats
    .map(
      ([i, name, v, c]) =>
        `<div><small>${svg(i)}${name}</small><b class="${c}">${v}</b></div>`,
    )
    .join("");
  const q = $("search").value.trim().toLowerCase();
  const visible = rows.filter(
    (r) =>
      (filter === "all" || filter === r.state) &&
      (q.startsWith('#') ? q === `#${r.id}` : `${r.tool} ${operation(r)}`.toLowerCase().includes(q)),
  );
  if (slow) visible.sort((a, b) => elapsed(b) - elapsed(a));
  const row = visible.find((r) => r.id === selected) || visible[0];
  if (selected !== undefined && selected !== row?.id) selected = undefined;
  $("tabs").innerHTML = Object.entries(status)
    .map(
      ([k, v]) =>
        `<button class="${filter === k ? "chosen" : ""}" data-filter="${k}">${v}</button>`,
    )
    .join("");
  $("sort").innerHTML = svg("arrow-down") + (slow ? "最耗时" : "最新");
  const list =
    visible
      .map(
        (r) =>
          `<button class="row ${row === r ? "selected" : ""}" data-id="${r.id}" title="${esc(operation(r))}"><time>${clock(r.start)}<small>#${r.id}</small></time><span class="op">${glyph(r)}<b>${esc(r.tool)}</b><span class="target">${esc(r.target || operation(r))}</span></span>${badge(r)}<span class="mono">${r.historical?'历史':duration(elapsed(r))}</span></button>`,
      )
      .join("") ||
    `<div class="empty">${svg("inbox")}${rows.length ? "没有匹配的操作" : "等待工具调用"}</div>`;
  if ($("list").innerHTML !== list) $("list").innerHTML = list;
  const live = rows.filter(r=>!r.historical);
  const from = live.at(-1)?.start ?? current.start;
  const to = Math.max(from + 1000, ...live.map((r) => r.start + elapsed(r)));
  const lanes = [];
  const bars = live
    .slice()
    .reverse()
    .map((r) => {
      let lane = lanes.findIndex((t) => t <= r.start);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = r.start + elapsed(r);
      return { r, lane };
    });
  const h = 100 / Math.max(3, lanes.length);
  $("chart").innerHTML = bars
    .map(
      ({ r, lane }) =>
        `<button class="${r.state} ${row === r ? "selected" : ""}" style="left:${Math.min(99.3, (100 * (r.start - from)) / (to - from))}%;width:${(100 * elapsed(r)) / (to - from)}%;top:${(lane + 0.2) * h}%;height:${h * 0.6}%" title="${esc(r.tool + " " + r.target)} · ${duration(elapsed(r))}" data-id="${r.id}"></button>`,
    )
    .join("");
  $("interval").textContent = live.length
    ? `跨度 ${duration(to - from)}`
    : rows.length ? '历史记录无计时' : '暂无活动';
  $("axis").innerHTML = Array.from(
    { length: 7 },
    (_, i) => `<span>${clock(from + ((to - from) * i) / 6)}</span>`,
  ).join("");
  $("copy").disabled = !row;
  const html = row ? detail(row, rows, paused || !online || stale || current.closed) : '<div class="empty">暂无操作</div>';
  if ($('info').dataset.view !== html) {
    $('info').dataset.view = html;
    $('info').innerHTML = html;
  }
  $("foot").textContent = paused
    ? "已暂停刷新"
    : example
      ? "示例数据 · /kunglao-web"
      : `最后同步 ${clock(current.seen)}`;
  $("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(row, null, 2));
      $("copy").innerHTML = svg("check");
    } catch {
      $("copy").innerHTML = svg("triangle-alert");
    }
    setTimeout(() => ($("copy").innerHTML = svg("copy")), 1500);
  };
}
function choose(e) {
  const el = e.target.closest("[data-id]");
  if (!el) return;
  selected = Number(el.dataset.id);
  if (e.currentTarget.id === "chart") {
    filter = "all";
    $("search").value = "";
  }
  render();
  $("details").classList.add("open");
  if (e.currentTarget.id === "chart")
    $("list").querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}
$("list").onclick = choose;
$("chart").onclick = choose;
$("info").onclick = e => {
  const btn = e.target.closest('button[data-id]');
  if (!btn) return;
  filter = 'all';
  $('search').value = '';
  selected = Number(btn.dataset.id);
  render();
  $('list').querySelector('.selected')?.scrollIntoView({block:'nearest'});
  $('details').scrollTop = 0;
};
$("close").onclick = () => $("details").classList.remove("open");
document.onkeydown = (e) => {
  if (e.key === "Escape") $("close").click();
};
$("tabs").onclick = (e) => {
  if (e.target.dataset.filter) {
    filter = e.target.dataset.filter;
    render();
  }
};
$("search").oninput = render;
$("sort").onclick = () => {
  slow = !slow;
  render();
};
$("sessions").onchange = (e) => {
  pinned = true;
  reset(sessions.find((s) => s.id === e.target.value) || demo);
  render();
};
$("pause").onclick = () => {
  paused = !paused;
  render();
  if (!paused) poll();
};
$("export").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(current, null, 2)], { type: "application/json" }),
  );
  a.download = `kunglao-${current.id}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
function theme(light) {
  document.body.classList.toggle("light", light);
  $("theme").innerHTML = svg(light ? "moon" : "sun");
  localStorage.setItem("theme", light ? "light" : "dark");
}
$("theme").onclick = () => theme(!document.body.classList.contains("light"));
theme(localStorage.getItem("theme") === "light");
let busy = false;
async function poll() {
  if (busy || paused) return;
  busy = true;
  try {
    const response = await fetch("/sessions", {
      signal: AbortSignal.timeout(3000),
    });
    const data = await response.json();
    if (paused) return;
    sessions = data.sort((a, b) => b.start - a.start);
    online = true;
    now = Date.now();
    const next =
      (pinned ? [...sessions, demo].find((s) => s.id === current.id) : null) ||
      sessions[0] ||
      demo;
    if (current.id !== next.id) {
      pinned = false;
      reset(next);
    } else current = next;
  } catch {
    online = false;
  } finally {
    busy = false;
    if (!paused) render();
  }
}
render();
poll();
setInterval(poll, 1000);
