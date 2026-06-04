// Cloudflare Worker: 自动从 ip.164746.xyz + vps789 获取优选 IP，并套入 UUID/域名/WS 路径生成 VLESS 节点
// 部署位置：Cloudflare Workers & Pages -> Workers -> Quick edit，复制本文件全部内容即可。

const DEFAULT_SOURCES = [
  {
    key: 'ip164746',
    name: 'ip.164746.xyz',
    displayUrl: 'https://ip.164746.xyz',
    url: 'https://ip.164746.xyz/ipTop10.html',
    fallbackUrl: 'https://ip.164746.xyz/',
    type: 'auto'
  },
  {
    key: 'vps789',
    name: 'vps789.com/cfip',
    displayUrl: 'https://vps789.com/cfip',
    url: 'https://vps789.com/public/sum/cfIpApi',
    fallbackUrl: 'https://vps789.com/cfip',
    type: 'vps789',
    jsonPath: 'data.AllAvg'
  }
];

function withCors(body, status = 200, contentType = 'application/json; charset=utf-8') {
  return new Response(body, {
    status,
    headers: {
      'content-type': contentType,
      'access-control-allow-origin': '*',
      'cache-control': 'no-store, no-cache, must-revalidate, max-age=0'
    }
  });
}

function json(data, status = 200) {
  return withCors(JSON.stringify(data, null, 2), status);
}

function getByPath(obj, path) {
  if (!path) return undefined;
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
    else return undefined;
  }
  return cur;
}

function isIPv4(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every(p => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function unique(items) {
  const seen = new Set();
  const out = [];
  for (let item of items) {
    item = String(item || '').trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function extractIPv4(text) {
  const re = /(?<!\d)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?!\d)/g;
  return unique(text.match(re) || []).filter(isIPv4);
}

function normalizeVps789Item(item, sourceName) {
  if (!item) return null;
  if (typeof item === 'string') {
    return isIPv4(item) ? { ip: item, source: sourceName } : null;
  }
  if (typeof item === 'object' && item.ip && isIPv4(String(item.ip))) {
    return {
      ip: String(item.ip),
      source: sourceName,
      latency: {
        yd: item.ydLatencyAvg,
        dx: item.dxLatencyAvg,
        lt: item.ltLatencyAvg
      },
      loss: {
        yd: item.ydPkgLostRateAvg,
        dx: item.dxPkgLostRateAvg,
        lt: item.ltPkgLostRateAvg
      },
      score: item.avgScore,
      createdTime: item.createdTime
    };
  }
  return null;
}

function parseVps789(text, sourceName, jsonPath = 'data.AllAvg') {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (_) {
    return extractIPv4(text).map(ip => ({ ip, source: sourceName }));
  }

  // 优先 data.AllAvg；如果接口格式变化，就尝试 CT/CU/CM/AllAvg 全部提取
  let arr = getByPath(obj, jsonPath);
  let items = [];
  if (Array.isArray(arr)) {
    items = arr.map(x => normalizeVps789Item(x, sourceName)).filter(Boolean);
  }

  if (items.length === 0 && obj.data && typeof obj.data === 'object') {
    for (const key of ['AllAvg', 'CT', 'CU', 'CM']) {
      const list = obj.data[key];
      if (Array.isArray(list)) {
        for (const x of list) {
          const item = normalizeVps789Item(x, `${sourceName}-${key}`);
          if (item) items.push(item);
        }
      }
    }
  }

  // 去重保序
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (seen.has(item.ip)) continue;
    seen.add(item.ip);
    out.push(item);
  }
  return out;
}

function parseIp164746(text, sourceName) {
  // ipTop10.html 通常是纯 IP/文本；主页是表格 HTML。两种都用正则提取 IPv4。
  return extractIPv4(text).map(ip => ({ ip, source: sourceName }));
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      'accept': 'text/html,application/json,text/plain,*/*',
      'cache-control': 'no-cache'
    },
    cf: { cacheTtl: 0, cacheEverything: false }
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
  return text;
}

async function fetchSource(source, limit) {
  let text = '';
  let usedUrl = source.url;
  try {
    text = await fetchText(source.url);
  } catch (e1) {
    if (!source.fallbackUrl) throw e1;
    usedUrl = source.fallbackUrl;
    text = await fetchText(source.fallbackUrl);
  }

  let items = [];
  if (source.type === 'vps789') {
    items = parseVps789(text, source.name, source.jsonPath || 'data.AllAvg');
  } else {
    items = parseIp164746(text, source.name);
  }

  items = items.slice(0, limit).map((item, idx) => ({ ...item, order: idx + 1 }));
  return {
    key: source.key,
    name: source.name,
    displayUrl: source.displayUrl || source.url,
    usedUrl,
    count: items.length,
    items
  };
}

async function handleApiIps(request) {
  const u = new URL(request.url);
  const limit = Math.max(1, Math.min(Number(u.searchParams.get('limit') || 10), 50));
  const ip164Url = (u.searchParams.get('ip164Url') || DEFAULT_SOURCES[0].url).trim();
  const vps789Url = (u.searchParams.get('vps789Url') || DEFAULT_SOURCES[1].url).trim();
  const vps789JsonPath = (u.searchParams.get('vps789JsonPath') || 'data.AllAvg').trim();

  const sources = [
    { ...DEFAULT_SOURCES[0], url: ip164Url || DEFAULT_SOURCES[0].url },
    { ...DEFAULT_SOURCES[1], url: vps789Url || DEFAULT_SOURCES[1].url, jsonPath: vps789JsonPath || 'data.AllAvg' }
  ];

  const results = [];
  for (const source of sources) {
    try {
      results.push(await fetchSource(source, limit));
    } catch (e) {
      results.push({
        key: source.key,
        name: source.name,
        displayUrl: source.displayUrl || source.url,
        usedUrl: source.url,
        count: 0,
        items: [],
        error: String(e && e.message ? e.message : e)
      });
    }
  }

  const globalSeen = new Set();
  const all = [];
  for (const r of results) {
    for (const item of r.items) {
      if (globalSeen.has(item.ip)) continue;
      globalSeen.add(item.ip);
      all.push(item);
    }
  }

  return json({
    ok: true,
    updatedAt: new Date().toISOString(),
    limit,
    results,
    allCount: all.length,
    all
  });
}

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CF 优选 IP 自动生成节点</title>
  <style>
    :root{--bg:#0b1020;--card:#111a33;--card2:#0f172d;--text:#ecf3ff;--muted:#9fb0d0;--line:#263657;--accent:#70a7ff;--ok:#62d68e;--bad:#ff7a7a;}
    *{box-sizing:border-box} body{margin:0;background:linear-gradient(160deg,#080c18,#0d1630 50%,#0b1020);color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.55;padding:18px;}
    .wrap{max-width:1100px;margin:0 auto}.hero{padding:18px 4px 8px}h1{font-size:26px;margin:0 0 8px}p{color:var(--muted);margin:6px 0}.grid{display:grid;grid-template-columns:1fr;gap:14px}@media(min-width:900px){.grid{grid-template-columns:1fr 1fr}}
    .card{background:rgba(17,26,51,.92);border:1px solid var(--line);border-radius:16px;padding:16px;box-shadow:0 12px 35px rgba(0,0,0,.25)}
    label{display:block;font-size:13px;color:var(--muted);margin:10px 0 5px}input,textarea,select{width:100%;background:#0a1124;color:var(--text);border:1px solid #304265;border-radius:10px;padding:10px 11px;font-size:14px;outline:none}input:focus,textarea:focus,select:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(112,167,255,.15)}textarea{min-height:230px;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:12px;white-space:pre;}
    .row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.row3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}@media(max-width:640px){.row,.row3{grid-template-columns:1fr}}
    button{border:0;border-radius:12px;padding:11px 14px;margin-top:12px;background:var(--accent);color:#07101f;font-weight:700;cursor:pointer}button.secondary{background:#253657;color:var(--text)}button.small{font-size:12px;padding:8px 10px;margin-top:8px}.btns{display:flex;gap:10px;flex-wrap:wrap}.status{font-size:13px;margin-top:10px;color:var(--muted)}.ok{color:var(--ok)}.bad{color:var(--bad)}.pill{display:inline-block;background:#0a1124;border:1px solid #304265;border-radius:999px;padding:3px 8px;margin:3px;color:var(--muted);font-size:12px}.template{background:rgba(15,23,45,.9);border:1px solid #253657;border-radius:14px;padding:12px;margin-top:10px}.template h3{font-size:15px;margin:0 0 6px}.note{font-size:12px;color:var(--muted)}.ips{background:#0a1124;border:1px solid #304265;border-radius:12px;padding:10px;min-height:80px;max-height:220px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}.footer{font-size:12px;color:var(--muted);padding:12px 3px}.hide{display:none}.sourceTitle{font-weight:700;margin-top:8px}.serialTip{color:var(--ok)}
  </style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <h1>CF 优选 IP 自动生成 VLESS 节点</h1>
    <p>自动从 <b>ip.164746.xyz</b> 和 <b>vps789.com/cfip</b> 获取最新优选 IP，然后套入你填写的 UUID、域名/SNI、WS 路径。节点名称最后会自动加序号。</p>
  </div>

  <div class="grid">
    <div class="card">
      <h2>1. 节点模板</h2>
      <p class="note">只填写你已有的模板。空模板会自动跳过。域名会同时用作 SNI 和 WS Host。</p>

      <div class="template">
        <h3>模板 1</h3>
        <label>备注名称</label><input id="name1" placeholder="例如：节点A" value="节点A">
        <label>UUID</label><input id="uuid1" placeholder="粘贴第一个 UUID">
        <label>域名 / SNI / Host</label><input id="domain1" placeholder="例如：你的域名.com">
        <label>WS 路径</label><input id="path1" placeholder="例如：/你的路径 或 /?ed=2048">
      </div>

      <div class="template">
        <h3>模板 2</h3>
        <label>备注名称</label><input id="name2" placeholder="例如：节点B" value="节点B">
        <label>UUID</label><input id="uuid2" placeholder="粘贴第二个 UUID">
        <label>域名 / SNI / Host</label><input id="domain2" placeholder="例如：你的域名.com">
        <label>WS 路径</label><input id="path2" placeholder="例如：/你的路径 或 /?ed=2048">
      </div>

      <details>
        <summary style="cursor:pointer;margin-top:10px;color:var(--accent)">可选：模板 3 / 高级设置</summary>
        <div class="template">
          <h3>模板 3</h3>
          <label>备注名称</label><input id="name3" placeholder="例如：节点C" value="节点C">
          <label>UUID</label><input id="uuid3" placeholder="以后有第三个 UUID 再填">
          <label>域名 / SNI / Host</label><input id="domain3" placeholder="以后有第三个域名再填">
          <label>WS 路径</label><input id="path3" placeholder="以后有第三个 WS 路径再填">
        </div>
        <div class="row3">
          <div><label>端口</label><input id="port" value="443"></div>
          <div><label>Fingerprint</label><select id="fp"><option value="chrome">chrome</option><option value="random">random</option><option value="firefox">firefox</option><option value="safari">safari</option><option value="edge">edge</option></select></div>
          <div><label>每个网站取几个 IP</label><input id="limit" value="10" type="number" min="1" max="50"></div>
        </div>
      </details>

      <div class="btns">
        <button id="genBtn">获取 IP 并生成节点</button>
        <button class="secondary" id="saveBtn">保存填写内容</button>
        <button class="secondary" id="clearBtn">清空输出</button>
      </div>
      <div id="status" class="status">准备就绪。</div>
    </div>

    <div class="card">
      <h2>2. 生成结果</h2>
      <p class="note"><span class="serialTip">节点备注最后会自动加：-001、-002、-003...</span></p>
      <textarea id="output" placeholder="生成后的 vless:// 节点会出现在这里"></textarea>
      <div class="btns">
        <button class="secondary" id="copyBtn">复制节点</button>
        <button class="secondary" id="copyIpsBtn">复制 IP</button>
      </div>
      <h3>获取到的 IP</h3>
      <div id="ipBox" class="ips">还没有获取。</div>
    </div>
  </div>

  <div class="card" style="margin-top:14px">
    <h2>3. 来源网址</h2>
    <p class="note">默认已经配置好这两个来源。第一个用 ipTop10 接口；第二个显示为 vps789.com/cfip，实际优先使用它的动态接口。</p>
    <div class="row">
      <div><label>ip.164746.xyz 接口</label><input id="ip164Url" value="https://ip.164746.xyz/ipTop10.html"></div>
      <div><label>vps789 接口</label><input id="vps789Url" value="https://vps789.com/public/sum/cfIpApi"></div>
    </div>
    <div class="row">
      <div><label>vps789 分类</label><select id="vps789JsonPath"><option value="data.AllAvg">综合 AllAvg</option><option value="data.CT">电信 CT</option><option value="data.CU">联通 CU</option><option value="data.CM">移动 CM</option></select></div>
      <div><label>说明</label><input value="如果某个接口失效，可以在这里换网址" disabled></div>
    </div>
  </div>

  <div class="footer">只生成链接，不保存到服务器；填写内容保存在你自己的浏览器 localStorage 里。</div>
</div>
<script>
const $ = id => document.getElementById(id);
const storeKey = 'cf_auto_node_generator_v2';
const ids = ['name1','uuid1','domain1','path1','name2','uuid2','domain2','path2','name3','uuid3','domain3','path3','port','fp','limit','ip164Url','vps789Url','vps789JsonPath'];
let lastIps = [];

function saveForm(){
  const data = {};
  for (const id of ids) data[id] = $(id).value;
  localStorage.setItem(storeKey, JSON.stringify(data));
  setStatus('已保存填写内容。', true);
}
function loadForm(){
  try {
    const data = JSON.parse(localStorage.getItem(storeKey) || '{}');
    for (const id of ids) if (data[id] !== undefined && $(id)) $(id).value = data[id];
  } catch(e) {}
}
function setStatus(msg, ok){
  $('status').innerHTML = ok === true ? '<span class="ok">'+escapeHtml(msg)+'</span>' : ok === false ? '<span class="bad">'+escapeHtml(msg)+'</span>' : escapeHtml(msg);
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function pad(n){return String(n).padStart(3,'0');}
function normalizePath(p){
  p = String(p || '').trim();
  if (!p) return '';
  if (!p.startsWith('/')) p = '/' + p;
  return p;
}
function validTemplate(i){
  return $('uuid'+i).value.trim() && $('domain'+i).value.trim() && $('path'+i).value.trim();
}
function getTemplates(){
  const arr = [];
  for (let i=1;i<=3;i++) {
    if (!validTemplate(i)) continue;
    arr.push({
      name: $('name'+i).value.trim() || ('节点'+i),
      uuid: $('uuid'+i).value.trim(),
      domain: $('domain'+i).value.trim(),
      path: normalizePath($('path'+i).value.trim())
    });
  }
  return arr;
}
function makeVless(ip, tpl, serial){
  const port = Number($('port').value || 443);
  const fp = $('fp').value || 'chrome';
  const remark = encodeURIComponent(`${tpl.name}-${serial}`);
  const path = encodeURIComponent(tpl.path);
  const domain = encodeURIComponent(tpl.domain);
  return `vless://${tpl.uuid}@${ip}:${port}?encryption=none&security=tls&sni=${domain}&fp=${fp}&type=ws&host=${domain}&path=${path}#${remark}`;
}
function renderIps(data){
  let html = '';
  lastIps = data.all || [];
  for (const r of data.results || []) {
    html += `<div class="sourceTitle">${escapeHtml(r.name)}：${r.count || 0} 个</div>`;
    if (r.error) html += `<div class="bad">错误：${escapeHtml(r.error)}</div>`;
    for (const item of r.items || []) {
      html += `<span class="pill">${escapeHtml(item.ip)}</span>`;
    }
  }
  if (!html) html = '没有获取到 IP。';
  $('ipBox').innerHTML = html;
}
async function fetchIps(){
  const params = new URLSearchParams();
  params.set('limit', $('limit').value || '10');
  params.set('ip164Url', $('ip164Url').value.trim());
  params.set('vps789Url', $('vps789Url').value.trim());
  params.set('vps789JsonPath', $('vps789JsonPath').value.trim());
  const res = await fetch('/api/ips?' + params.toString(), { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || '获取失败');
  return data;
}
async function generate(){
  saveForm();
  const templates = getTemplates();
  if (!templates.length) { setStatus('请至少填写一套 UUID、域名、WS 路径。', false); return; }
  setStatus('正在获取两个网站的最新 IP...', null);
  $('genBtn').disabled = true;
  try {
    const data = await fetchIps();
    renderIps(data);
    const ips = (data.all || []).map(x => x.ip);
    if (!ips.length) { setStatus('没有获取到 IP，请检查来源网址。', false); return; }
    const links = [];
    let serial = 1;
    for (const tpl of templates) {
      for (const ip of ips) {
        links.push(makeVless(ip, tpl, pad(serial)));
        serial++;
      }
    }
    $('output').value = links.join('\n');
    setStatus(`完成：获取 ${ips.length} 个去重 IP，生成 ${links.length} 个节点。`, true);
  } catch(e) {
    setStatus('失败：' + (e.message || e), false);
  } finally {
    $('genBtn').disabled = false;
  }
}
async function copyText(text, okMsg){
  if (!text) { setStatus('没有内容可复制。', false); return; }
  await navigator.clipboard.writeText(text);
  setStatus(okMsg, true);
}
$('genBtn').addEventListener('click', generate);
$('saveBtn').addEventListener('click', saveForm);
$('clearBtn').addEventListener('click', () => {$('output').value=''; $('ipBox').textContent='还没有获取。'; lastIps=[];});
$('copyBtn').addEventListener('click', () => copyText($('output').value, '节点已复制。'));
$('copyIpsBtn').addEventListener('click', () => copyText(lastIps.map(x=>x.ip).join('\n'), 'IP 已复制。'));
loadForm();
</script>
</body>
</html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return withCors('', 204, 'text/plain');
    if (url.pathname === '/api/ips') return handleApiIps(request);
    if (url.pathname === '/health') return json({ ok: true, time: new Date().toISOString() });
    return new Response(HTML, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store, no-cache, must-revalidate, max-age=0'
      }
    });
  }
};
