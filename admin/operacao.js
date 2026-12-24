/* Painel OPERAÇÃO — sociedade Rayner + Cadu (criado 24/12/26).
 * Carregado pelo admin/index.html. Usa o TOKEN do login do Admin e fala com /api/operacao.
 * Regras (alertas, aquecimento, auditoria): admin/op-regras.js (OpRegras).
 * COFRE: cifrado aqui no navegador (PBKDF2-SHA256 600k → AES-GCM 256). O servidor só guarda o embaralhado.
 *        Esqueceu a frase-senha = perdeu o cofre. Por isso ela fica anotada em papel com os 2 sócios.
 */
(function () {
  const RG = window.OpRegras;
  const OP = { d: null, aba: 'hoje', quem: 'todos', carregando: false, cofre: { key: null, ent: {}, timer: null, aberto: null, totpTimer: null } };
  window.OP = OP;

  // ── utilitários ──
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const q = s => esc(JSON.stringify(s));
  const $ = id => document.getElementById(id);
  const hora = iso => { const d = new Date(new Date(iso).getTime() - 3 * 3600e3); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const minAtras = iso => Math.round((Date.now() - new Date(iso)) / 6e4);
  const toast = (msg, erro) => { let t = $('op-toast'); if (!t) { t = document.createElement('div'); t.id = 'op-toast'; document.body.appendChild(t); } t.textContent = msg; t.className = erro ? 'erro on' : 'on'; clearTimeout(t._h); t._h = setTimeout(() => t.className = '', 3200); };

  async function api(action, extra) {
    const r = await fetch('/api/operacao', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ action, ...(extra || {}) }) });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) { const e = new Error(j.error || ('erro ' + r.status)); e.status = r.status; throw e; }
    return j;
  }
  const item = (tipo, id) => (OP.d ? OP.d[{ canal: 'canais', ip: 'ips', chip: 'chips', custo: 'custos' }[tipo]] : []).find(x => x.id === id);

  async function salvar(tipo, id, dados, resumo, novo) {
    const it = item(tipo, id);
    try {
      await api('salvar', { tipo, id, dados, resumo, novo: !!novo, antes: it ? it.updated_at : null });
      await carregar(true);
      return true;
    } catch (e) { toast(e.message, true); if (e.status === 409) await carregar(true); return false; }
  }
  const registrar = (tipo, ref, acao, resumo) => api('registrar', { tipo, ref, acao, resumo }).catch(() => {});

  // ── CSS ──
  const css = `
#op-root{--blue:#2563eb;--blue-s:rgba(37,99,235,.1)}
[data-theme="midnight"] #op-root{--blue:#60a5fa;--blue-s:rgba(96,165,250,.14)}
#op-root .op-top{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:12px}
#op-root .op-top h2{font-size:20px;font-weight:800}#op-root .op-top p{color:var(--text2);font-size:12px;margin-top:2px}
#op-root .op-tabs{display:flex;gap:2px;border-bottom:1px solid var(--border);margin-bottom:16px;overflow-x:auto}
#op-root .op-tab{padding:9px 13px;font:600 13px Inter;color:var(--text2);cursor:pointer;border:0;background:none;border-bottom:2px solid transparent;white-space:nowrap}
#op-root .op-tab.on{color:var(--accent);border-color:var(--accent)}
#op-root .op-tab .n{background:var(--red);color:#fff;border-radius:99px;font-size:10px;padding:1px 6px;margin-left:4px}
#op-root .g{display:grid;gap:12px}#op-root .g4{grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}#op-root .g3{grid-template-columns:repeat(auto-fit,minmax(270px,1fr))}
#op-root .card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:15px;box-shadow:var(--shadow-sm)}
#op-root .kpi .l{font-size:11px;color:var(--text2);text-transform:uppercase;letter-spacing:.05em;font-weight:600}
#op-root .kpi .v{font-size:24px;font-weight:800;margin-top:3px}#op-root .kpi .s{font-size:12px;color:var(--muted)}
#op-root h3{font-size:14px;font-weight:700;margin:20px 0 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#op-root h3 .h{font-weight:500;color:var(--muted);font-size:12px}
#op-root .al{display:flex;gap:11px;align-items:flex-start;padding:11px 13px;border-radius:10px;margin-bottom:7px;cursor:pointer}
#op-root .al b{display:block;font-size:13px}#op-root .al span{font-size:12px;color:var(--text2)}
#op-root .al.r{background:var(--red-s)}#op-root .al.y{background:var(--yellow-s)}#op-root .al.b{background:var(--blue-s)}
#op-root .b{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:7px 12px;font:600 12px Inter;cursor:pointer;white-space:nowrap}
#op-root .b.g,#op-modal .b.g{background:var(--subtle);color:var(--text);border:1px solid var(--border)}
#op-root .b.r,#op-modal .b.r{background:var(--red)}#op-root .b:disabled,#op-modal .b:disabled{opacity:.45;cursor:not-allowed}
#op-root .tk{display:flex;gap:11px;align-items:center;padding:11px 13px;background:var(--card);border:1px solid var(--border);border-radius:10px;margin-bottom:7px;cursor:pointer}
#op-root .tk.bl{opacity:.6}
#op-root .who{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:12px;color:#fff;flex-shrink:0;background:#64748b}
#op-root .who.Rayner{background:#7c3aed}#op-root .who.Cadu{background:#0ea5e9}
#op-root .tk b{font-size:13px;display:block}#op-root .tk span{font-size:12px;color:var(--text2)}
#op-root .tk .qd{margin-left:auto;font-size:12px;font-weight:600;color:var(--text2);text-align:right;white-space:nowrap}
#op-root .tw{background:var(--card);border:1px solid var(--border);border-radius:14px;overflow-x:auto}
#op-root table{width:100%;border-collapse:collapse;font-size:13px}
#op-root th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--text2);padding:9px 11px;border-bottom:1px solid var(--border);white-space:nowrap;background:var(--subtle)}
#op-root td{padding:10px 11px;border-bottom:1px solid var(--border-2);white-space:nowrap}
#op-root tbody tr{cursor:pointer}#op-root tbody tr:hover td{background:var(--hover)}#op-root tr:last-child td{border-bottom:0}
.op-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:99px;font-size:11px;font-weight:700;white-space:nowrap}
.op-pill:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.op-pill.g{background:var(--green-s);color:var(--green)}.op-pill.y{background:var(--yellow-s);color:var(--yellow)}.op-pill.r{background:var(--red-s);color:var(--red)}
.op-pill.b{background:rgba(37,99,235,.1);color:#3b82f6}.op-pill.m{background:var(--subtle);color:var(--text2)}.op-pill.v{background:var(--accent-s);color:var(--accent)}
#op-root .bar{height:6px;background:var(--subtle);border-radius:9px;overflow:hidden;width:80px;display:inline-block;vertical-align:middle;margin-right:6px}
#op-root .bar i{display:block;height:100%;background:var(--accent)}
#op-root .mono,#op-modal .mono{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px}
#op-root .slots{display:flex;gap:6px;margin:10px 0}
#op-root .slot{flex:1;border:1px dashed var(--border);border-radius:8px;padding:7px;font-size:11px;color:var(--muted);text-align:center}
#op-root .slot.f{border-style:solid;background:var(--accent-s);color:var(--accent);font-weight:700}
#op-root .slot.res{border-style:solid;background:var(--yellow-s);color:var(--yellow);font-weight:700}
#op-root .kv{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;font-size:12px}#op-root .kv dt{color:var(--text2)}#op-root .kv dd{font-weight:600;overflow:hidden;text-overflow:ellipsis}
#op-root .days{display:flex;gap:5px;flex-wrap:wrap}
#op-root .day{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;font-size:11px;font-weight:700;background:var(--subtle);color:var(--muted)}
#op-root .day.ok{background:var(--green);color:#fff}#op-root .day.hj{background:var(--accent);color:#fff}
#op-root .note,#op-modal .note{background:var(--subtle);border:1px dashed var(--border);border-radius:10px;padding:11px 13px;font-size:12px;color:var(--text2);line-height:1.55;margin-top:14px}
#op-root .note b,#op-modal .note b{color:var(--text)}
#op-root .vazio{padding:28px;text-align:center;color:var(--muted);font-size:13px}
#op-root .filtro{display:flex;gap:4px}#op-root .filtro button{background:var(--subtle);border:1px solid var(--border);color:var(--text2);border-radius:99px;padding:4px 11px;font:600 12px Inter;cursor:pointer}
#op-root .filtro button.on{background:var(--accent);border-color:var(--accent);color:#fff}
#op-modal{position:fixed;inset:0;background:rgba(10,8,25,.55);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:40px 14px;overflow:auto}
#op-modal .mb{background:var(--card);color:var(--text);border:1px solid var(--border);border-radius:16px;width:100%;max-width:640px;padding:20px;box-shadow:var(--shadow-lg)}
#op-modal h4{font-size:16px;font-weight:800;margin-bottom:4px}#op-modal .sub{font-size:12px;color:var(--text2);margin-bottom:14px}
#op-modal .fg{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#op-modal .fg .w{grid-column:1/-1}
#op-modal label{display:block;font-size:11px;font-weight:700;color:var(--text2);margin-bottom:4px;text-transform:uppercase;letter-spacing:.04em}
#op-modal input[type=text],#op-modal input[type=number],#op-modal input[type=date],#op-modal input[type=password],#op-modal select,#op-modal textarea{width:100%;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px 10px;font:13px Inter}
#op-modal textarea{min-height:70px;resize:vertical}
#op-modal .ck{display:flex;gap:8px;align-items:center;font-size:13px;text-transform:none;letter-spacing:0;color:var(--text);font-weight:500}
#op-modal .ft{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}
#op-modal .ft .esq{margin-right:auto;display:flex;gap:8px;flex-wrap:wrap}
#op-modal .stp{display:flex;gap:10px;align-items:flex-start;padding:9px 11px;border-radius:10px;background:var(--subtle);margin-bottom:6px;font-size:13px}
#op-modal .stp.ok{background:var(--green-s)}#op-modal .stp.on{background:var(--accent-s);outline:1px solid var(--accent)}
#op-modal .aud{padding:10px 12px;border-radius:10px;font-size:13px;font-weight:600;margin-top:10px}
#op-modal .aud.ok{background:var(--green-s);color:var(--green)}#op-modal .aud.r{background:var(--red-s);color:var(--red)}#op-modal .aud.y{background:var(--yellow-s);color:var(--yellow)}
#op-modal .cf{display:flex;gap:8px;align-items:center;padding:9px 0;border-bottom:1px solid var(--border-2)}
#op-modal .cf .n{width:150px;font-size:12px;color:var(--text2);flex-shrink:0}#op-modal .cf .v{flex:1;font-family:'JetBrains Mono',monospace;font-size:13px;word-break:break-all;white-space:pre-wrap}
#op-modal .totp{font:800 24px 'JetBrains Mono',monospace;letter-spacing:.12em;color:var(--accent)}
#op-modal .campo-ed{display:grid;grid-template-columns:150px 110px 1fr 30px;gap:6px;margin-bottom:6px}
#op-toast{position:fixed;bottom:22px;left:50%;transform:translateX(-50%) translateY(30px);background:#1f1640;color:#fff;padding:10px 16px;border-radius:10px;font:600 13px Inter;opacity:0;transition:.25s;z-index:10000;pointer-events:none;max-width:90vw}
#op-toast.on{opacity:1;transform:translateX(-50%)}#op-toast.erro{background:#e11d48}
@media(max-width:700px){#op-modal .fg{grid-template-columns:1fr}#op-modal .campo-ed{grid-template-columns:1fr 1fr}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // ── carregar + desenhar ──
  async function carregar() {
    while (OP.carregando) await OP.carregando.catch(() => {});
    OP.carregando = (async () => {
      try {
        OP.d = await api('listar');
        desenhar();
      } catch (e) {
        const root = $('op-root'); if (root && !OP.d) root.innerHTML = `<div class="card vazio">${esc(e.message)}</div>`; else toast(e.message, true);
      }
    })();
    try { await OP.carregando; } finally { OP.carregando = false; }
  }
  window.opAbrir = function () { if (!OP.d) { $('op-root').innerHTML = '<div class="card vazio">Carregando a Operação…</div>'; } carregar(); };
  window.opAba = function (a) { OP.aba = a; desenhar(); };
  window.opQuem = function (w) { OP.quem = w; desenhar(); };
  window.opRecarregar = () => carregar();

  function desenhar() {
    const root = $('op-root'); if (!root || !OP.d) return;
    const al = RG.alertas(OP.d);
    const nAl = al.filter(a => a.nivel !== 'b').length;
    const abas = [['hoje', 'Hoje', nAl], ['canais', 'Canais'], ['ips', 'IPs'], ['chips', 'Chips'], ['aquec', 'Aquecimento'], ['custos', 'Custos'], ['cofre', '🔒 Cofre'], ['hist', 'Histórico']];
    const corpo = { hoje: vHoje, canais: vCanais, ips: vIps, chips: vChips, aquec: vAquec, custos: vCustos, cofre: vCofre, hist: vHist }[OP.aba](al);
    root.innerHTML = `
      <div class="op-top"><div><h2>Operação YouTube</h2><p>Sociedade Rayner + Cadu · só vocês dois veem este painel · você entrou como <b>${esc(OP.d.eu.nome)}</b></p></div>
      <button class="b g" onclick="opRecarregar()">↻ Atualizar</button></div>
      <div class="op-tabs">${abas.map(([k, t, n]) => `<button class="op-tab ${OP.aba === k ? 'on' : ''}" onclick="opAba('${k}')">${t}${n ? `<span class="n">${n}</span>` : ''}</button>`).join('')}</div>
      ${corpo}`;
    if (OP.aba === 'cofre' && OP.cofre.key) armarAutoTranca();
  }

  const pillCanal = s => { const m = { 'Aguardando Criação': 'm', 'Em Aquecimento': 'y', 'Ativo - Publicando': 'g', 'Monetizado (VIP 1:1)': 'v', 'Pausado': 'm', 'Alerta / Revisão': 'r', 'Encerrado / Strike': 'r', 'Laboratório': 'b' }; return `<span class="op-pill ${m[s] || 'm'}">${esc(s || '—')}</span>`; };
  const pillIp = s => { const m = { 'Aprovado - Em Uso': 'g', 'Em Auditoria': 'y', 'Planejado / Reserva': 'm', 'Reprovado - Pedir Troca': 'r', 'Substituído': 'm' }; return `<span class="op-pill ${m[s] || 'm'}">${esc(s || '—')}</span>`; };
  const custoMes = () => {
    let usd = 0, brl = 0;
    OP.d.custos.forEach(c => { const v = Number(c.dados.valor || 0) * (c.dados.ciclo === 'Anual' ? 1 / 12 : c.dados.ciclo === 'Único' ? 0 : 1); if (c.dados.moeda === 'R$') brl += v; else usd += v; });
    return { usd, brl };
  };
  const fmtMoeda = (v, m) => (m === 'R$' ? 'R$ ' : 'US$ ') + v.toFixed(2).replace('.', ',');

  // ── HOJE ──
  function vHoje(al) {
    const c = OP.d.canais, ips = OP.d.ips;
    const n = s => c.filter(x => x.dados.status === s).length;
    const ipsUso = ips.filter(i => i.dados.status === 'Aprovado - Em Uso');
    const vagas = ipsUso.reduce((s, i) => s + Math.max(0, Number(i.dados.capacidade || 0) - RG.canaisNoIP(i.id, c).length), 0);
    const cm = custoMes();
    const eu = OP.d.eu.nome;
    let tk = RG.tarefas(OP.d);
    if (OP.quem === 'eu') tk = tk.filter(t => t.quem === eu || t.quem === 'Ambos');
    const emUso = c.filter(x => x.dados.uso && !x.dados.uso.fechou && minAtras(x.dados.uso.em) < 180);
    const hBR = RG.horaBR();
    const turnoAgora = Object.entries(RG.TURNOS).find(([k, t]) => !['VIP', 'Livre'].includes(k) && hBR >= t.ini && hBR < t.fim);
    return `
      <div class="g g4">
        <div class="card kpi"><div class="l">Canais</div><div class="v">${c.filter(x => !['Laboratório', 'Encerrado / Strike'].includes(x.dados.status)).length}</div><div class="s">${n('Em Aquecimento')} aquecendo · ${n('Ativo - Publicando')} publicando · ${n('Monetizado (VIP 1:1)')} VIP</div></div>
        <div class="card kpi"><div class="l">IPs em uso</div><div class="v">${ipsUso.length}</div><div class="s">${vagas} vaga(s) livre(s)</div></div>
        <div class="card kpi"><div class="l">Turno agora</div><div class="v" style="font-size:19px">${turnoAgora ? esc(turnoAgora[1].rot) : 'Fora de turno'}</div><div class="s">horário de Brasília · ${String(hBR).padStart(2, '0')}h</div></div>
        <div class="card kpi"><div class="l">Custo do mês</div><div class="v">${fmtMoeda(cm.usd)}</div><div class="s">${fmtMoeda(cm.usd / 2)} para cada${cm.brl ? ' · + ' + fmtMoeda(cm.brl, 'R$') : ''}</div></div>
      </div>
      ${emUso.length ? `<h3>🟢 Perfis abertos agora</h3>${emUso.map(x => `<div class="tk" onclick="opFicha('${esc(x.id)}')"><div class="who ${esc(x.dados.uso.quem)}">${esc((x.dados.uso.quem || '?')[0])}</div><div><b>${esc(x.id)} · ${esc(x.dados.nome || '')}</b><span>${esc(x.dados.ip || '')} · aberto por ${esc(x.dados.uso.quem)} há ${minAtras(x.dados.uso.em)} min</span></div><div class="qd"><button class="b g" onclick="event.stopPropagation();opFechouPerfil('${esc(x.id)}')">Fechei o perfil</button></div></div>`).join('')}` : ''}
      <h3>Alertas <span class="h">${al.length ? '' : 'nada pendente'}</span></h3>
      ${al.map(a => `<div class="al ${a.nivel}" onclick="opIrAlerta(${q(a.tipo)},${q(a.ref)})"><div>${{ r: '🔴', y: '🟡', b: '🔵' }[a.nivel]}</div><div><b>${esc(a.titulo)}</b><span>${esc(a.texto)}</span></div></div>`).join('') || '<div class="card vazio">✅ Nenhum alerta.</div>'}
      <h3>Tarefas de hoje <span class="filtro"><button class="${OP.quem === 'todos' ? 'on' : ''}" onclick="opQuem('todos')">Todos</button><button class="${OP.quem === 'eu' ? 'on' : ''}" onclick="opQuem('eu')">Só as minhas</button></span></h3>
      ${tk.map(t => {
        const bl = t.bloqueadoAte && new Date(t.bloqueadoAte) > new Date();
        return `<div class="tk ${bl ? 'bl' : ''}" onclick="opTarefa(${q(t.tipo)},${q(t.ref)})"><div class="who ${esc(t.quem)}">${esc(t.quem === 'Ambos' ? '2' : t.quem[0])}</div><div><b>${esc(t.titulo)}</b><span>${esc(t.texto)}</span></div><div class="qd">${bl ? 'libera ' + hora(t.bloqueadoAte) : t.turno ? esc((RG.TURNOS[t.turno] || {}).rot || t.turno) : ''}</div></div>`;
      }).join('') || '<div class="card vazio">Nenhuma tarefa para hoje.</div>'}
      <div class="note"><b>Regra de ouro dos turnos:</b> nunca abra 2 canais do mesmo IP ao mesmo tempo. Entre um e outro do mesmo IP, ${RG.INTERVALO_MIN} min de intervalo. Antes de abrir um perfil, clique em <b>Vou abrir este perfil</b> na ficha do canal: o painel avisa se o outro sócio está com um canal do mesmo IP aberto.</div>`;
  }
  window.opIrAlerta = function (tipo, ref) {
    if (tipo === 'canal') return opFicha(ref);
    if (tipo === 'ip') return opFormIp(ref);
    if (tipo === 'chip') return opFormChip(ref);
    if (tipo === 'cofre') { OP.aba = 'cofre'; desenhar(); }
  };
  window.opTarefa = function (tipo, ref) {
    if (tipo === 'aquec') return opAquec(ref);
    if (tipo === 'vip') return opVip(ref);
    if (tipo === 'rotina') return opRotina();
  };

  // ── modal genérico ──
  function modal(html) { fecharModal(); const m = document.createElement('div'); m.id = 'op-modal'; m.innerHTML = `<div class="mb">${html}</div>`; m.addEventListener('mousedown', e => { if (e.target === m) fecharModal(); }); document.body.appendChild(m); return m; }
  function fecharModal() { const m = $('op-modal'); if (m) m.remove(); if (OP.cofre.totpTimer) { clearInterval(OP.cofre.totpTimer); OP.cofre.totpTimer = null; } }
  window.opFechar = fecharModal;

  const opsIps = () => [['', '—'], ...OP.d.ips.map(i => [i.id, `${i.id} · ${i.dados.local || ''}`])];
  const opsChips = () => [['', '—'], ...OP.d.chips.map(c => [c.id, `${c.id} · ${c.dados.operadora || ''} ${c.dados.final ? '…' + c.dados.final : ''}`])];
  const CAMPOS = {
    canal: () => [
      ['id', 'Código do canal', 'text', { ph: 'C10' }], ['perfil', 'Perfil no AdsPower', 'text', { ph: '10 - INCUB - C10' }],
      ['nome', 'Nome do canal', 'text'], ['nicho', 'Nicho', 'text'],
      ['idioma', 'Idioma', 'sel', RG.IDIOMAS], ['status', 'Status', 'sel', RG.STATUS_CANAL],
      ['ip', 'IP', 'sel', opsIps()], ['turno', 'Turno', 'sel', Object.entries(RG.TURNOS).map(([k, t]) => [k, t.rot])],
      ['socio', 'Sócio responsável', 'sel', RG.SOCIOS], ['backup_restantes', 'Backup codes restantes', 'num'],
      ['chip_criacao', 'Chip SMS (criação do Gmail)', 'sel', opsChips()], ['chip_verif', 'Chip SMS (verificação do YouTube)', 'sel', opsChips()],
      ['link', 'Link do canal', 'text', { w: 1, ph: 'https://youtube.com/@…' }], ['obs', 'Observações', 'area', { w: 1 }],
    ],
    ip: () => [
      ['id', 'Código do IP', 'text', { ph: 'IP-04' }], ['finalidade', 'Finalidade', 'sel', RG.FINALIDADES],
      ['provedor', 'Provedor e plano', 'text', { ph: 'NodeMaven Static ISP' }], ['local', 'País / cidade', 'text', { ph: 'US - Dallas' }],
      ['host', 'Host:porta', 'text', { ph: '000.000.000.000:00000', mono: 1, dica: 'Usuário e senha do proxy vão no Cofre.' }], ['asn_nome', 'Operadora (ASN no ipinfo)', 'text'],
      ['capacidade', 'Capacidade (canais)', 'num'], ['custo', 'Custo mensal (US$)', 'num'],
      ['vence', 'Próxima renovação', 'date'], ['autorenew', 'Renovação automática ligada', 'chk'],
      ['status', 'Status', 'sel', RG.STATUS_IP], ['saida', 'Última saída de canal', 'date'],
      ['_aud', 'Auditoria (no Perfil 00 - LAB, sem logar Gmail)', 'titulo'],
      ['asn_tipo', '1 · Tipo de ASN (ipinfo.io)', 'sel', RG.ASN_TIPOS], ['scamalytics', '2 · Score Scamalytics', 'num'],
      ['whoer', '3 · Whoer (%)', 'num'], ['vaza_br', '3 · Aparece IP do Brasil (WebRTC/DNS)', 'chk'],
      ['upload', '4 · Upload (Mbps)', 'num'], ['captcha', '4 · Google pediu CAPTCHA', 'chk'],
      ['obs', 'Observações', 'area', { w: 1 }],
    ],
    chip: () => [
      ['id', 'Código do chip', 'text', { ph: 'CHIP-07' }], ['operadora', 'Operadora', 'sel', RG.OPERADORAS],
      ['final', 'Final do número (4 dígitos)', 'text', { ph: '0001', dica: 'O número completo, se quiser guardar, vai no Cofre.' }], ['com_quem', 'Com quem está', 'sel', RG.SOCIOS],
      ['ultima_recarga', 'Última recarga', 'date'], ['obs', 'Observações', 'area', { w: 1 }],
    ],
    custo: () => [
      ['id', 'Código', 'text', { ph: 'ADSPOWER' }], ['item', 'O que é', 'text'],
      ['valor', 'Valor', 'num'], ['moeda', 'Moeda', 'sel', ['US$', 'R$']],
      ['ciclo', 'Cobrança', 'sel', ['Mensal', 'Anual', 'Único']], ['pago_por', 'Quem paga hoje', 'sel', RG.SOCIOS],
      ['divisao', 'Divisão', 'sel', ['50/50', 'Só de quem paga']], ['dia', 'Dia da cobrança', 'num'],
      ['obs', 'Observações', 'area', { w: 1 }],
    ],
  };
  function campoHtml([k, rot, tipo, ops], v, novo) {
    const o = Array.isArray(ops) ? {} : (ops || {});
    if (tipo === 'titulo') return `<div class="w" style="margin-top:6px;font-weight:800;font-size:13px">${esc(rot)}</div>`;
    const dis = k === 'id' && !novo ? 'disabled' : '';
    const cls = o.w || tipo === 'area' ? 'w' : '';
    const dica = o.dica ? `<div style="font-size:11px;color:var(--muted);margin-top:3px">${esc(o.dica)}</div>` : '';
    if (tipo === 'chk') return `<div class="${cls}" style="align-self:end"><label class="ck"><input type="checkbox" data-k="${k}" ${v ? 'checked' : ''}> ${esc(rot)}</label></div>`;
    let inp;
    if (tipo === 'sel') inp = `<select data-k="${k}">${(Array.isArray(ops) ? ops : []).map(x => { const [val, lab] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(val)}" ${String(v ?? '') === String(val) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`;
    else if (tipo === 'area') inp = `<textarea data-k="${k}">${esc(v || '')}</textarea>`;
    else inp = `<input type="${tipo === 'num' ? 'number' : tipo === 'date' ? 'date' : 'text'}" step="any" data-k="${k}" value="${esc(v ?? '')}" placeholder="${esc(o.ph || '')}" ${dis} class="${o.mono ? 'mono' : ''}">`;
    return `<div class="${cls}"><label>${esc(rot)}</label>${inp}${dica}</div>`;
  }
  function lerForm(m, tipo) {
    const d = {};
    m.querySelectorAll('[data-k]').forEach(el => {
      const k = el.dataset.k;
      if (el.type === 'checkbox') d[k] = el.checked;
      else if (el.type === 'number') d[k] = el.value === '' ? '' : Number(el.value);
      else d[k] = el.value.trim();
    });
    return d;
  }
  function diffResumo(antes, depois) {
    const mud = Object.keys(depois).filter(k => k !== 'id' && String(antes[k] ?? '') !== String(depois[k] ?? ''));
    return mud.length ? mud.map(k => `${k}: ${antes[k] === undefined || antes[k] === '' ? '—' : antes[k]} → ${depois[k] === '' ? '—' : depois[k]}`).join(' · ').slice(0, 380) : 'sem mudança';
  }
  function formGenerico(tipo, id, titulo, extraEsq) {
    const it = id ? item(tipo, id) : null, novo = !it;
    const d = it ? it.dados : {};
    const m = modal(`<h4>${esc(titulo)}</h4><div class="sub">${novo ? 'Novo cadastro' : `Última mudança: ${esc(it.updated_by || '—')} em ${hora(it.updated_at)}`}</div>
      <div class="fg">${CAMPOS[tipo]().map(c => campoHtml(c, c[0] === 'id' ? (it ? it.id : '') : d[c[0]], novo)).join('')}</div>
      <div id="op-extra"></div>
      <div class="ft"><div class="esq">${extraEsq || ''}${!novo ? `<button class="b g" onclick="opApagar(${q(tipo)},${q(id)})">Apagar</button>` : ''}</div><button class="b g" onclick="opFechar()">Cancelar</button><button class="b" id="op-salvar">Salvar</button></div>`);
    m.querySelector('#op-salvar').onclick = async () => {
      const f = lerForm(m, tipo); const nid = novo ? f.id : id; delete f.id;
      if (!nid) return toast('Preencha o código.', true);
      const dados = { ...d, ...f };
      if (await salvar(tipo, nid, dados, novo ? 'cadastro novo' : diffResumo(d, f), novo)) { fecharModal(); toast('Salvo.'); }
    };
    return m;
  }
  window.opApagar = async function (tipo, id) {
    if (!confirm(`Apagar ${id}? Fica uma cópia no Histórico.`)) return;
    try { await api('apagar', { tipo, id }); fecharModal(); await carregar(true); toast('Apagado.'); } catch (e) { toast(e.message, true); }
  };

  // ── CANAIS ──
  function vCanais() {
    const c = OP.d.canais;
    return `<h3>Matriz de canais <span class="h">clique numa linha para abrir a ficha</span><span style="flex:1"></span><button class="b" onclick="opFormCanal()">+ Novo canal</button></h3>
    <div class="tw"><table><thead><tr><th>Canal</th><th>Perfil AdsPower</th><th>Nome / nicho</th><th>Idioma</th><th>IP</th><th>Turno</th><th>Status</th><th>Aquec.</th><th>Sócio</th><th>Backup</th><th>Cofre</th></tr></thead><tbody>
    ${c.map(x => { const d = x.dados, a = RG.aquecInfo(x); const temCofre = OP.d.cofre.some(f => f.vinculo === x.id);
      return `<tr onclick="opFicha(${q(x.id)})"><td><b>${esc(x.id)}</b></td><td class="mono">${esc(d.perfil || '—')}</td><td>${esc(d.nome || '—')}<div style="font-size:11px;color:var(--muted)">${esc(d.nicho || '')}</div></td><td>${esc(d.idioma || '—')}</td><td class="mono">${esc(d.ip || '—')}</td><td>${esc(d.turno || '—')}</td><td>${pillCanal(d.status)}</td>
      <td>${d.status === 'Em Aquecimento' || a.concluido ? `<span class="bar"><i style="width:${a.pct}%"></i></span>${a.concluido}/${a.total}` : '—'}</td><td>${esc(d.socio || '—')}</td><td>${d.backup_restantes === '' || d.backup_restantes == null ? '—' : esc(d.backup_restantes)}</td><td>${temCofre ? '🔒' : '<span style="color:var(--muted)">—</span>'}</td></tr>`; }).join('') || '<tr><td colspan="11" class="vazio">Nenhum canal.</td></tr>'}
    </tbody></table></div>
    <div class="note">E-mails, senhas, chave do 2FA e backup codes <b>não ficam aqui</b>: vão no 🔒 Cofre, ligados ao canal. A matriz mostra só o cadeado quando a ficha existe.</div>`;
  }
  window.opFormCanal = id => formGenerico('canal', id, id ? `Editar ${id}` : 'Novo canal');
  window.opFicha = function (id) {
    const c = item('canal', id); if (!c) return;
    const d = c.dados, a = RG.aquecInfo(c);
    const ip = d.ip ? item('ip', d.ip) : null;
    const fichas = OP.d.cofre.filter(f => f.vinculo === id);
    const vizinhos = OP.d.canais.filter(x => x.id !== id && x.dados.ip && x.dados.ip === d.ip);
    modal(`<h4>${esc(id)} · ${esc(d.nome || 'sem nome')}</h4><div class="sub">${pillCanal(d.status)} · ${esc(d.nicho || '')} · ${esc(d.idioma || '')} · sócio ${esc(d.socio || '—')}</div>
      <div class="fg">
        <div><label>Perfil AdsPower</label><div class="mono">${esc(d.perfil || '—')}</div></div>
        <div><label>IP</label><div class="mono">${esc(d.ip || '—')} ${ip ? '· ' + esc(ip.dados.local || '') : ''}</div></div>
        <div><label>Turno</label><div>${esc((RG.TURNOS[d.turno] || {}).rot || d.turno || '—')}</div></div>
        <div><label>Mesmo IP</label><div>${vizinhos.map(v => esc(v.id + ' (' + (v.dados.turno || '?') + ')')).join(', ') || '—'}</div></div>
        <div><label>Chips</label><div class="mono">criação ${esc(d.chip_criacao || '—')} · verif. ${esc(d.chip_verif || '—')}</div></div>
        <div><label>Backup codes</label><div>${d.backup_restantes === '' || d.backup_restantes == null ? '—' : esc(d.backup_restantes) + ' restantes'}</div></div>
        ${d.link ? `<div class="w"><label>Canal</label><a href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.link)}</a></div>` : ''}
        ${d.obs ? `<div class="w"><label>Observações</label><div style="white-space:pre-wrap;font-size:13px">${esc(d.obs)}</div></div>` : ''}
        <div class="w"><label>Aquecimento</label><div>${d.aquec ? `${a.concluido}/${a.total} dias (roteiro de ${d.aquec.roteiro || 7} dias)` : 'não começou'}</div></div>
        <div class="w"><label>Cofre</label><div>${fichas.length ? fichas.map(f => `<button class="b g" style="margin:2px" onclick="opCofreVer(${q(f.id)})">🔒 ${esc((OP.cofre.ent[f.id] || {}).titulo || 'ficha')}</button>`).join('') : '<span style="color:var(--muted)">nenhuma ficha</span>'} <button class="b g" onclick="opCofreNova(${q(id)})">+ ficha no cofre</button></div></div>
        ${d.uso && !d.uso.fechou ? `<div class="w note" style="margin:0">🟢 Aberto por <b>${esc(d.uso.quem)}</b> há ${minAtras(d.uso.em)} min.</div>` : ''}
      </div>
      <div class="ft"><div class="esq">
        ${d.uso && !d.uso.fechou ? `<button class="b" onclick="opFechouPerfil(${q(id)})">Fechei o perfil</button>` : `<button class="b" onclick="opVouAbrir(${q(id)})">▶ Vou abrir este perfil</button>`}
        ${d.status === 'Aguardando Criação' ? `<button class="b g" onclick="opComecarAquec(${q(id)})">Começar aquecimento</button>` : ''}
        ${d.status === 'Em Aquecimento' ? `<button class="b g" onclick="opAquec(${q(id)})">Aquecimento</button>` : ''}
        ${['Ativo - Publicando'].includes(d.status) || (d.vip && d.vip.etapa < 4) ? `<button class="b g" onclick="opVip(${q(id)})">🎓 Formatura VIP</button>` : ''}
        ${d.status !== 'Encerrado / Strike' && d.status !== 'Laboratório' ? `<button class="b g" onclick="opStrike(${q(id)})">⚠️ Canal encerrado</button>` : ''}
      </div><button class="b g" onclick="opFormCanal(${q(id)})">Editar</button><button class="b g" onclick="opFechar()">Fechar</button></div>`);
  };

  // trava de turno
  window.opVouAbrir = async function (id) {
    const c = item('canal', id), d = c.dados, avisos = [];
    if (d.ip) OP.d.canais.forEach(x => {
      if (x.id === id || x.dados.ip !== d.ip || !x.dados.uso) return;
      const u = x.dados.uso, ref = u.fechou || u.em, mins = minAtras(ref);
      if (!u.fechou && mins < 180) avisos.push(`${x.id} (mesmo IP) está ABERTO por ${u.quem} há ${minAtras(u.em)} min.`);
      else if (mins < RG.INTERVALO_MIN) avisos.push(`${x.id} (mesmo IP) foi fechado há ${mins} min. Espere até completar ${RG.INTERVALO_MIN} min (faltam ${RG.INTERVALO_MIN - mins}).`);
    });
    const t = RG.TURNOS[d.turno], h = RG.horaBR();
    if (t && !['VIP', 'Livre'].includes(d.turno) && (h < t.ini || h >= t.fim)) avisos.push(`Agora são ${h}h e o turno de ${id} é ${t.rot}.`);
    if (avisos.length && !confirm('Atenção:\n\n• ' + avisos.join('\n• ') + '\n\nAbrir mesmo assim?')) return;
    const uso = { em: new Date().toISOString(), quem: OP.d.eu.nome };
    if (await salvar('canal', id, { ...d, uso }, `abriu o perfil${avisos.length ? ' (com aviso: ' + avisos.join(' ') + ')' : ''}`)) { fecharModal(); toast(`${id} marcado como aberto. Lembre de clicar em "Fechei o perfil".`); }
  };
  window.opFechouPerfil = async function (id) {
    const c = item('canal', id); const d = c.dados;
    if (await salvar('canal', id, { ...d, uso: { ...(d.uso || {}), fechou: new Date().toISOString() } }, `fechou o perfil (${d.uso ? minAtras(d.uso.em) : '?'} min aberto)`)) { fecharModal(); toast('Fechado. Próximo canal do mesmo IP liberado em ' + RG.INTERVALO_MIN + ' min.'); }
  };

  // ── AQUECIMENTO ──
  window.opComecarAquec = function (id) {
    modal(`<h4>Começar aquecimento de ${esc(id)}</h4><div class="sub">Escolha o roteiro.</div>
      <div class="stp on" style="cursor:pointer" onclick="opIniciarAquec(${q(id)},'7')"><div>🆕</div><div><b>Gmail novo · 7 dias</b><br><span style="font-size:12px;color:var(--text2)">Cookies no 4G, login, nicho, canal, Studio + SMS, uso leve, 1º upload não listado.</span></div></div>
      <div class="stp" style="cursor:pointer" onclick="opIniciarAquec(${q(id)},'3')"><div>♻️</div><div><b>Gmail antigo / canal migrado do Brasil · 3 dias</b><br><span style="font-size:12px;color:var(--text2)">Migração com calma, segurança, Studio.</span></div></div>
      <div class="ft"><button class="b g" onclick="opFechar()">Cancelar</button></div>`);
  };
  window.opIniciarAquec = async function (id, roteiro) {
    const c = item('canal', id);
    if (await salvar('canal', id, { ...c.dados, status: 'Em Aquecimento', aquec: { roteiro, inicio: new Date().toISOString(), feitos: {} } }, `começou o aquecimento (${roteiro} dias)`)) opAquec(id);
  };
  window.opAquec = function (id) {
    const c = item('canal', id); if (!c) return;
    if (!c.dados.aquec) return opComecarAquec(id);
    const a = RG.aquecInfo(c), fe = c.dados.aquec.feitos || {};
    const bl = a.liberaEm && new Date(a.liberaEm) > new Date();
    modal(`<h4>Aquecimento · ${esc(id)} ${esc(c.dados.nome || '')}</h4><div class="sub">${a.concluido}/${a.total} dias · roteiro de ${esc(c.dados.aquec.roteiro)} dias · cada dia libera 24h depois do anterior · 10–15 min por dia, no turno do canal (${esc((RG.TURNOS[c.dados.turno] || {}).rot || '—')})</div>
      ${a.passos.map((p, i) => { const n = i + 1, ok = fe[n], on = n === a.prox;
        return `<div class="stp ${ok ? 'ok' : on ? 'on' : ''}"><div>${ok ? '✅' : on ? '👉' : '⏳'}</div><div style="flex:1"><b>${esc(p.t)}</b>${ok ? `<span style="font-size:11px;color:var(--text2)"> · feito ${hora(ok)}</span>` : ''}
        ${on ? `<div style="margin-top:6px">${p.c.map(x => `<label class="ck" style="margin:3px 0"><input type="checkbox" class="op-ckd"> ${esc(x)}</label>`).join('')}</div>` : ''}</div></div>`; }).join('')}
      ${bl ? `<div class="aud y">⏳ O dia ${a.prox} libera em ${hora(a.liberaEm)} (24h depois do anterior).</div>` : ''}
      <div class="ft"><div class="esq">${a.concluido ? `<button class="b g" onclick="opDesfazerDia(${q(id)})">Desfazer último dia</button>` : ''}</div><button class="b g" onclick="opFechar()">Fechar</button>
      ${a.prox ? `<button class="b" ${bl ? 'disabled' : ''} onclick="opConcluirDia(${q(id)},${a.prox})">Concluí o dia ${a.prox}</button>` : `<button class="b" onclick="opLiberarCanal(${q(id)})">✅ Liberar para publicar</button>`}</div>`);
  };
  window.opConcluirDia = async function (id, n) {
    const m = $('op-modal'), cks = m ? [...m.querySelectorAll('.op-ckd')] : [];
    if (cks.some(x => !x.checked) && !confirm('Nem todos os itens do dia foram marcados. Concluir mesmo assim?')) return;
    const c = item('canal', id), aq = { ...c.dados.aquec, feitos: { ...(c.dados.aquec.feitos || {}), [n]: new Date().toISOString() } };
    if (await salvar('canal', id, { ...c.dados, aquec: aq }, `concluiu o dia ${n} do aquecimento`)) { opAquec(id); toast(`Dia ${n} concluído.`); }
  };
  window.opDesfazerDia = async function (id) {
    const c = item('canal', id), a = RG.aquecInfo(c); if (!a.concluido) return;
    const f = { ...(c.dados.aquec.feitos || {}) }; delete f[a.concluido];
    if (await salvar('canal', id, { ...c.dados, aquec: { ...c.dados.aquec, feitos: f } }, `desfez o dia ${a.concluido} do aquecimento`)) opAquec(id);
  };
  window.opLiberarCanal = async function (id) {
    const c = item('canal', id);
    if (await salvar('canal', id, { ...c.dados, status: 'Ativo - Publicando' }, 'aquecimento completo → Ativo - Publicando')) { fecharModal(); toast(`${id} liberado para publicar.`); }
  };
  function vAquec() {
    const c = OP.d.canais.filter(x => x.dados.status === 'Em Aquecimento' || x.dados.status === 'Aguardando Criação');
    return `<h3>Esteira de aquecimento <span class="h">um dia por vez, 24h entre um e outro, no turno do canal</span></h3>
    <div class="g g3">${c.map(x => { const a = RG.aquecInfo(x), aq = x.dados.status === 'Em Aquecimento';
      return `<div class="card" style="cursor:pointer" onclick="${aq ? `opAquec(${q(x.id)})` : `opComecarAquec(${q(x.id)})`}"><div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(x.id)} · ${esc(x.dados.nome || '')}</b>${pillCanal(x.dados.status)}</div>
      <div style="font-size:12px;color:var(--text2);margin:4px 0 10px">${esc(x.dados.ip || '—')} · ${esc((RG.TURNOS[x.dados.turno] || {}).rot || '—')} · ${esc(x.dados.socio || '')}</div>
      ${aq ? `<div class="days">${a.passos.map((p, i) => `<div class="day ${i < a.concluido ? 'ok' : i + 1 === a.prox ? 'hj' : ''}" title="${esc(p.t)}">D${i + 1}</div>`).join('')}</div>
      <div style="font-size:12px;margin-top:8px">${a.prox ? (a.liberaEm && new Date(a.liberaEm) > new Date() ? `⏳ D${a.prox} libera ${hora(a.liberaEm)}` : `👉 Hoje: ${esc(a.passos[a.prox - 1].t)}`) : '✅ Completo: liberar para publicar'}</div>` : '<div style="font-size:12px;color:var(--muted)">Clique para começar.</div>'}</div>`; }).join('') || '<div class="card vazio">Nenhum canal aquecendo.</div>'}</div>`;
  }

  // ── FORMATURA VIP ──
  window.opVip = function (id) {
    const c = item('canal', id), d = c.dados, v = d.vip;
    if (!v) {
      const livres = OP.d.ips.filter(i => i.id !== d.ip && i.dados.status === 'Aprovado - Em Uso' && RG.canaisNoIP(i.id, OP.d.canais).length < Number(i.dados.capacidade || 0) && /VIP/.test(i.dados.finalidade || ''));
      return modal(`<h4>🎓 Formatura VIP · ${esc(id)}</h4><div class="sub">Quando o canal monetiza, ele sai da incubadora (3 por IP) e ganha um IP só dele.</div>
        ${RG.VIP_ETAPAS.map((e, i) => `<div class="stp"><div>${i + 1}</div><div>${esc(e.t)}</div></div>`).join('')}
        <div style="margin-top:12px"><label>IP dedicado novo (aprovado, finalidade VIP, com vaga)</label><select id="op-vip-ip">${livres.map(i => `<option value="${esc(i.id)}">${esc(i.id)} · ${esc(i.dados.local || '')}</option>`).join('')}</select>
        ${livres.length ? '' : '<div class="aud y">Nenhum IP VIP aprovado e livre. Contrate um, faça a auditoria no Perfil 00 e marque como Aprovado.</div>'}</div>
        <div class="ft"><button class="b g" onclick="opFechar()">Cancelar</button><button class="b" ${livres.length ? '' : 'disabled'} onclick="opVipIniciar(${q(id)})">Começar a formatura</button></div>`);
    }
    const agora = Date.now();
    const esperaAte = v.etapa === 2 && v.fechado ? new Date(v.fechado).getTime() + 12 * 36e5 : v.etapa === 3 && v.trocou ? new Date(v.trocou).getTime() + 48 * 36e5 : 0;
    const bl = esperaAte > agora;
    const botao = { 1: ['Fechei o perfil agora', 'fechado'], 2: ['Troquei SÓ o proxy e abri', 'trocou'], 3: ['Passaram 48h, tudo normal', 'formou'] }[v.etapa];
    modal(`<h4>🎓 Formatura VIP · ${esc(id)}</h4><div class="sub">${esc(v.ip_antigo || '—')} → <b>${esc(v.novo_ip)}</b> · começou ${hora(v.inicio)}</div>
      ${RG.VIP_ETAPAS.map((e, i) => `<div class="stp ${i < v.etapa || v.etapa === 4 ? 'ok' : i === v.etapa ? 'on' : ''}"><div>${i < v.etapa || v.etapa === 4 ? '✅' : i === v.etapa ? '👉' : '⏳'}</div><div>${esc(e.t)}${i === 1 && v.fechado ? ` <span style="font-size:11px;color:var(--text2)">· ${hora(v.fechado)}</span>` : ''}${i === 2 && v.trocou ? ` <span style="font-size:11px;color:var(--text2)">· ${hora(v.trocou)}</span>` : ''}</div></div>`).join('')}
      ${bl ? `<div class="aud y">⏳ Próximo passo libera em ${hora(new Date(esperaAte).toISOString())}. Não abra o perfil antes.</div>` : ''}
      ${v.etapa === 4 && v.trocou ? `<div class="aud ok">Formado. A vaga antiga em ${esc(v.ip_antigo)} libera em ${hora(new Date(new Date(v.trocou).getTime() + 72 * 36e5).toISOString())}.</div>` : ''}
      <div class="note">No passo 3, troque <b>somente o proxy</b> do perfil no AdsPower. Não mexa em fingerprint, cookies nem extensões.</div>
      <div class="ft"><div class="esq">${v.etapa < 4 ? `<button class="b g" onclick="opVipCancelar(${q(id)})">Cancelar formatura</button>` : ''}</div><button class="b g" onclick="opFechar()">Fechar</button>${botao ? `<button class="b" ${bl ? 'disabled' : ''} onclick="opVipPasso(${q(id)},${q(botao[1])})">${esc(botao[0])}</button>` : ''}</div>`);
  };
  window.opVipIniciar = async function (id) {
    const c = item('canal', id), novo = $('op-vip-ip').value;
    if (await salvar('canal', id, { ...c.dados, vip: { etapa: 1, novo_ip: novo, ip_antigo: c.dados.ip, inicio: new Date().toISOString() } }, `começou a Formatura VIP (${c.dados.ip} → ${novo})`)) opVip(id);
  };
  window.opVipPasso = async function (id, passo) {
    const c = item('canal', id), d = { ...c.dados }, v = { ...d.vip }, agora = new Date().toISOString();
    let res;
    if (passo === 'fechado') { v.fechado = agora; v.etapa = 2; res = 'VIP: fechou o perfil (12–24h)'; }
    if (passo === 'trocou') { v.trocou = agora; v.etapa = 3; d.ip = v.novo_ip; d.turno = 'VIP'; res = `VIP: trocou o proxy para ${v.novo_ip}`; }
    if (passo === 'formou') { v.etapa = 4; v.formou = agora; d.status = 'Monetizado (VIP 1:1)'; res = 'VIP: formado (Monetizado 1:1)'; }
    d.vip = v;
    if (await salvar('canal', id, d, res)) opVip(id);
  };
  window.opVipCancelar = async function (id) {
    if (!confirm('Cancelar a formatura? Se o proxy já foi trocado, volte o IP antigo à mão na ficha.')) return;
    const c = item('canal', id), d = { ...c.dados }; delete d.vip;
    if (await salvar('canal', id, d, 'cancelou a Formatura VIP')) fecharModal();
  };

  // ── CANAL ENCERRADO / STRIKE ──
  window.opStrike = function (id) {
    const c = item('canal', id), sobr = OP.d.canais.filter(x => x.id !== id && x.dados.ip && x.dados.ip === c.dados.ip && !['Encerrado / Strike', 'Laboratório'].includes(x.dados.status));
    modal(`<h4>⚠️ Canal encerrado · ${esc(id)}</h4><div class="sub">Protocolo de contingência: proteger os canais que dividem o IP ${esc(c.dados.ip || '—')}.</div>
      <div class="stp"><div>1</div><div>Marcar ${esc(id)} como <b>Encerrado / Strike</b> (fica no histórico; não apaga nada).</div></div>
      <div class="stp"><div>2</div><div>Sobreviventes no mesmo IP: ${sobr.map(s => '<b>' + esc(s.id) + '</b>').join(', ') || 'nenhum'}. Ficam <b>fechados de 24h a 48h</b> (vão para Pausado).</div></div>
      <div class="stp"><div>3</div><div>Depois, mover cada um para um <b>IP novo auditado</b> (trocar só o proxy) e voltar ao status anterior.</div></div>
      <div style="margin-top:10px"><label>O que aconteceu</label><textarea id="op-strike-obs" placeholder="Ex.: encerrado por spam, aviso de diretrizes…"></textarea></div>
      <div class="ft"><button class="b g" onclick="opFechar()">Cancelar</button><button class="b r" onclick="opStrikeOk(${q(id)})">Confirmar</button></div>`);
  };
  window.opStrikeOk = async function (id) {
    const c = item('canal', id), obs = ($('op-strike-obs') || {}).value || '', hoje = RG.fmtData(RG.hojeBR());
    const sobr = OP.d.canais.filter(x => x.id !== id && x.dados.ip && x.dados.ip === c.dados.ip && !['Encerrado / Strike', 'Laboratório'].includes(x.dados.status));
    if (!await salvar('canal', id, { ...c.dados, status: 'Encerrado / Strike', obs: `[${hoje}] ENCERRADO: ${obs}\n` + (c.dados.obs || '') }, `canal encerrado: ${obs}`)) return;
    for (const s of sobr) {
      const atual = item('canal', s.id);
      await salvar('canal', s.id, { ...atual.dados, status: 'Pausado', status_antes: atual.dados.status, obs: `[${hoje}] Pausado 24–48h por causa do encerramento de ${id}. Mover para IP novo.\n` + (atual.dados.obs || '') }, `pausado por contingência (${id} encerrado)`);
    }
    fecharModal(); toast('Contingência registrada.');
  };

  // ── IPs ──
  function vIps() {
    const c = OP.d.canais;
    return `<h3>IPs dedicados <span class="h">3 canais por IP na incubadora · 1 por IP no VIP</span><span style="flex:1"></span><button class="b" onclick="opFormIp()">+ Novo IP</button></h3>
    <div class="g g3">${OP.d.ips.map(i => { const d = i.dados, cap = Number(d.capacidade || 0), nos = RG.canaisNoIP(i.id, c), au = RG.auditarIP(d);
      const dv = RG.diasAte(d.vence, RG.hojeBR());
      return `<div class="card" style="cursor:pointer" onclick="opFormIp(${q(i.id)})"><div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:16px">${esc(i.id)}</b>${pillIp(d.status)}</div>
      <div style="font-size:12px;color:var(--text2);margin-top:2px">${esc(d.finalidade || '')} · ${esc(d.local || '')}</div>
      <div class="slots">${Array.from({ length: Math.max(cap, nos.length) }, (_, k) => { const x = nos[k]; const res = x && x.dados.ip !== i.id; return `<div class="slot ${x ? (res ? 'res' : 'f') : ''}">${x ? esc(x.id) + (res ? ' (saindo)' : '') : 'livre'}</div>`; }).join('') || '<div class="slot">sem vagas</div>'}</div>
      <dl class="kv"><dt>Host</dt><dd class="mono">${esc(d.host || '—')}</dd><dt>ASN</dt><dd>${esc(d.asn_nome || '—')} ${d.asn_tipo ? '(' + esc(d.asn_tipo) + ')' : ''}</dd>
      <dt>Scamalytics</dt><dd>${d.scamalytics === '' || d.scamalytics == null ? '—' : esc(d.scamalytics)}</dd><dt>Auditoria</dt><dd style="color:${au.ok ? 'var(--green)' : au.reprovado ? 'var(--red)' : 'var(--yellow)'}">${esc(au.resumo)}</dd>
      <dt>Renova</dt><dd>${d.vence ? RG.fmtData(d.vence) + (dv != null ? ` (${dv < 0 ? 'venceu' : dv + 'd'})` : '') : '—'} ${d.autorenew ? '· auto' : ''}</dd><dt>Custo</dt><dd>${d.custo ? fmtMoeda(Number(d.custo)) : '—'}</dd></dl></div>`; }).join('')}</div>
    <div class="note"><b>Auditoria de IP novo</b> (no Perfil 00 - LAB TESTE IP, nunca logar Gmail): 1) ipinfo.io: ASN tem que ser <b>isp</b> · 2) Scamalytics: 0–15 aprova, 16–29 só se o Google não pedir CAPTCHA, 30+ reprova · 3) Whoer ≥ 90% e nenhum IP do Brasil (WebRTC/DNS) · 4) upload ≥ 20 Mbps e Google sem CAPTCHA. Preencha os 4 na ficha do IP: o painel diz se aprova.</div>`;
  }
  window.opFormIp = function (id) {
    const m = formGenerico('ip', id, id ? `IP ${id}` : 'Novo IP');
    const box = m.querySelector('#op-extra');
    const atualiza = () => { const f = lerForm(m), a = RG.auditarIP(f); box.innerHTML = `<div class="aud ${a.ok ? 'ok' : a.reprovado ? 'r' : 'y'}">${a.ok ? '✅ ' : a.reprovado ? '❌ ' : '… '}${esc(a.resumo)}${a.ok || a.reprovado ? ` <button class="b g" style="margin-left:8px" onclick="opAplicarAud(${a.ok ? 1 : 0})">Marcar como ${a.ok ? 'Aprovado - Em Uso' : 'Reprovado - Pedir Troca'}</button>` : ''}</div>`; };
    m.querySelectorAll('[data-k]').forEach(el => { el.addEventListener('input', atualiza); el.addEventListener('change', atualiza); });
    atualiza();
  };
  window.opAplicarAud = function (ok) { const s = document.querySelector('#op-modal [data-k="status"]'); if (s) { s.value = ok ? 'Aprovado - Em Uso' : 'Reprovado - Pedir Troca'; toast('Status trocado. Clique em Salvar.'); } };

  // ── CHIPS ──
  function vChips() {
    const hoje = RG.hojeBR();
    return `<h3>Chips SMS <span class="h">2 verificações do YouTube por chip por ano · recarga a cada ${RG.RECARGA_DIAS} dias</span><span style="flex:1"></span><button class="b" onclick="opFormChip()">+ Novo chip</button></h3>
    <div class="tw"><table><thead><tr><th>Chip</th><th>Operadora</th><th>Final</th><th>Com quem</th><th>Gmails criados</th><th>Verif. YouTube</th><th>Última recarga</th><th>Próxima</th><th></th></tr></thead><tbody>
    ${OP.d.chips.map(ch => { const d = ch.dados, cr = OP.d.canais.filter(c => c.dados.chip_criacao === ch.id).map(c => c.id), vf = OP.d.canais.filter(c => c.dados.chip_verif === ch.id).map(c => c.id);
      const prox = d.ultima_recarga ? RG.addDias(d.ultima_recarga, RG.RECARGA_DIAS) : '', dv = RG.diasAte(prox, hoje);
      return `<tr onclick="opFormChip(${q(ch.id)})"><td><b>${esc(ch.id)}</b></td><td>${esc(d.operadora || '—')}</td><td class="mono">${d.final ? '…' + esc(d.final) : '—'}</td><td>${esc(d.com_quem || '—')}</td><td>${cr.length} <span style="color:var(--muted);font-size:11px">${esc(cr.join(', '))}</span></td>
      <td><span class="op-pill ${vf.length > RG.LIMITE_YT_CHIP ? 'r' : vf.length === RG.LIMITE_YT_CHIP ? 'y' : 'g'}">${vf.length}/${RG.LIMITE_YT_CHIP}</span> <span style="color:var(--muted);font-size:11px">${esc(vf.join(', '))}</span></td>
      <td>${RG.fmtData(d.ultima_recarga)}</td><td style="color:${dv == null ? 'inherit' : dv < 0 ? 'var(--red)' : dv <= 7 ? 'var(--yellow)' : 'inherit'};font-weight:600">${prox ? RG.fmtData(prox) + ` (${dv < 0 ? 'atrasada' : dv + 'd'})` : '—'}</td>
      <td><button class="b g" onclick="event.stopPropagation();opRecarreguei(${q(ch.id)})">Recarreguei hoje</button></td></tr>`; }).join('') || '<tr><td colspan="9" class="vazio">Nenhum chip.</td></tr>'}
    </tbody></table></div>
    <div class="note">As verificações contam quantos canais usam o chip como "verificação do YouTube". Chip pré-pago sem recarga costuma ser cancelado entre 60 e 90 dias: o painel avisa 7 dias antes.</div>`;
  }
  window.opFormChip = id => formGenerico('chip', id, id ? `Chip ${id}` : 'Novo chip');
  window.opRecarreguei = async function (id) { const c = item('chip', id); if (await salvar('chip', id, { ...c.dados, ultima_recarga: RG.hojeBR() }, 'recarregou hoje')) toast(`${id}: próxima recarga em ${RG.fmtData(RG.addDias(RG.hojeBR(), RG.RECARGA_DIAS))}.`); };

  // ── CUSTOS ──
  function vCustos() {
    const cm = custoMes(), saldo = { Rayner: 0, Cadu: 0 };
    OP.d.custos.forEach(c => { const d = c.dados; if (d.ciclo === 'Único' || d.moeda === 'R$') return; const v = Number(d.valor || 0) * (d.ciclo === 'Anual' ? 1 / 12 : 1);
      if (d.divisao === 'Só de quem paga') return; if (d.pago_por === 'Rayner' || d.pago_por === 'Cadu') { saldo[d.pago_por] += v / 2; saldo[d.pago_por === 'Rayner' ? 'Cadu' : 'Rayner'] -= v / 2; } });
    const deve = saldo.Rayner > 0.005 ? `Cadu deve ${fmtMoeda(saldo.Rayner)} por mês ao Rayner` : saldo.Cadu > 0.005 ? `Rayner deve ${fmtMoeda(saldo.Cadu)} por mês ao Cadu` : 'Contas empatadas';
    const ipsUso = OP.d.ips.filter(i => i.dados.status === 'Aprovado - Em Uso');
    const proxReal = ipsUso.reduce((s, i) => s + Number(i.dados.custo || 0), 0);
    return `<div class="g g4"><div class="card kpi"><div class="l">Total por mês</div><div class="v">${fmtMoeda(cm.usd)}</div><div class="s">${cm.brl ? '+ ' + fmtMoeda(cm.brl, 'R$') : 'em dólar'}</div></div>
      <div class="card kpi"><div class="l">Cada sócio (50/50)</div><div class="v">${fmtMoeda(cm.usd / 2)}</div></div>
      <div class="card kpi"><div class="l">Acerto</div><div class="v" style="font-size:16px">${esc(deve)}</div><div class="s">pelo campo "quem paga hoje"</div></div>
      <div class="card kpi"><div class="l">IPs em uso × custo</div><div class="v">${fmtMoeda(proxReal)}</div><div class="s">${ipsUso.length} IP(s) aprovados · conferir com o item do proxy</div></div></div>
    <h3>Custos <span style="flex:1"></span><button class="b" onclick="opFormCusto()">+ Novo custo</button></h3>
    <div class="tw"><table><thead><tr><th>Item</th><th>Valor</th><th>Cobrança</th><th>Dia</th><th>Quem paga</th><th>Divisão</th><th>Obs.</th></tr></thead><tbody>
    ${OP.d.custos.map(c => { const d = c.dados; return `<tr onclick="opFormCusto(${q(c.id)})"><td><b>${esc(d.item || c.id)}</b></td><td>${fmtMoeda(Number(d.valor || 0), d.moeda)}</td><td>${esc(d.ciclo || '—')}</td><td>${esc(d.dia || '—')}</td><td>${esc(d.pago_por || '—')}</td><td>${esc(d.divisao || '50/50')}</td><td style="white-space:normal;font-size:12px;color:var(--text2)">${esc(d.obs || '')}</td></tr>`; }).join('') || '<tr><td colspan="7" class="vazio">Nenhum custo.</td></tr>'}
    </tbody></table></div>`;
  }
  window.opFormCusto = id => formGenerico('custo', id, id ? `Custo ${id}` : 'Novo custo');

  // ── ROTINA DO MÊS ──
  window.opRotina = function () {
    modal(`<h4>Rotina do mês</h4><div class="sub">Uma vez por mês (a partir do dia 1º). Leva uns 15 minutos.</div>
      ${RG.ROTINA.map(x => `<label class="ck stp"><input type="checkbox" class="op-ckd"> ${esc(x)}</label>`).join('')}
      <div class="ft"><button class="b g" onclick="opFechar()">Depois</button><button class="b" onclick="opRotinaOk()">Feito</button></div>`);
  };
  window.opRotinaOk = async function () {
    if ([...document.querySelectorAll('#op-modal .op-ckd')].some(x => !x.checked) && !confirm('Nem tudo foi marcado. Fechar a rotina mesmo assim?')) return;
    try { await api('config', { chave: 'rotina', valor: { mes: RG.hojeBR().slice(0, 7) } }); fecharModal(); await carregar(true); toast('Rotina do mês fechada.'); } catch (e) { toast(e.message, true); }
  };

  // ── HISTÓRICO ──
  function vHist() {
    return `<h3>Histórico <span class="h">últimas 150 mudanças · quem fez o quê</span></h3><div class="tw"><table><thead><tr><th>Quando</th><th>Quem</th><th>O quê</th><th>Ação</th><th>Detalhe</th></tr></thead><tbody>
    ${(OP.d.historico || []).map(h => `<tr style="cursor:default"><td>${hora(h.quando)}</td><td><b>${esc(h.quem)}</b></td><td>${esc(h.tipo)} ${esc(h.ref || '')}</td><td>${esc(h.acao)}</td><td style="white-space:normal;font-size:12px;color:var(--text2);max-width:520px">${esc(String(h.resumo || '').slice(0, 300))}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nada ainda.</td></tr>'}
    </tbody></table></div>`;
  }

  // ════════════════ COFRE ════════════════
  const ITER = 600000;
  const te = new TextEncoder(), td = new TextDecoder();
  const b64 = buf => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function derivar(frase, saltB64, iter) {
    const base = await crypto.subtle.importKey('raw', te.encode(frase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function cifrar(key, obj) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj))); return { iv: b64(iv), ct: b64(ct) }; }
  async function decifrar(key, iv, ct) { const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct)); return JSON.parse(td.decode(pt)); }
  async function totp(segredo) {
    const s = String(segredo || '').toUpperCase().replace(/[^A-Z2-7]/g, ''); if (!s) return null;
    const alf = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
    for (const ch of s) bits += alf.indexOf(ch).toString(2).padStart(5, '0');
    const bytes = new Uint8Array(Math.floor(bits.length / 8)); for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
    const cont = Math.floor(Date.now() / 30000), msg = new Uint8Array(8); let x = cont; for (let i = 7; i >= 0; i--) { msg[i] = x & 255; x = Math.floor(x / 256); }
    const k = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const h = new Uint8Array(await crypto.subtle.sign('HMAC', k, msg)); const o = h[h.length - 1] & 15;
    const n = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6;
    return { cod: String(n).padStart(6, '0'), resta: 30 - Math.floor(Date.now() / 1000) % 30 };
  }
  function armarAutoTranca() {
    clearTimeout(OP.cofre.timer);
    OP.cofre.timer = setTimeout(() => { trancar(); toast('Cofre trancado (15 min sem uso).'); }, 15 * 60e3);
  }
  function trancar() { OP.cofre.key = null; OP.cofre.ent = {}; clearTimeout(OP.cofre.timer); fecharModal(); if (OP.aba === 'cofre') desenhar(); }
  window.opTrancar = trancar;
  ['mousedown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { if (OP.cofre.key) armarAutoTranca(); }, true));

  function vCofre() {
    const cfg = OP.d.config.cofre;
    if (!cfg) return `<div class="card" style="max-width:560px"><h3 style="margin-top:0">🔒 Criar o Cofre</h3>
      <p style="font-size:13px;color:var(--text2);line-height:1.6">O Cofre guarda senhas, chave do 2FA (TOTP), backup codes e senha dos proxies. Tudo é embaralhado <b>aqui no navegador</b> com uma <b>frase-senha</b> que só vocês dois sabem. O servidor nunca vê o conteúdo.</p>
      <div class="note" style="margin:10px 0"><b>⚠️ Importante:</b> se a frase-senha for esquecida, o conteúdo do Cofre <b>não tem como ser recuperado</b> — nem por mim. Escrevam a frase num papel e cada sócio guarda o seu.</div>
      <div id="op-cf-form"><label style="font-size:11px;font-weight:700;color:var(--text2)">FRASE-SENHA (mínimo 12 letras; ex.: 4 palavras soltas)</label><input id="op-f1" type="password" style="width:100%;margin:4px 0 8px;padding:9px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text)">
      <label style="font-size:11px;font-weight:700;color:var(--text2)">REPETIR</label><input id="op-f2" type="password" style="width:100%;margin:4px 0 8px;padding:9px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text)">
      <label style="display:flex;gap:8px;font-size:13px;margin:6px 0 12px"><input type="checkbox" id="op-f3"> Anotei a frase-senha no papel</label>
      <button class="b" onclick="opCofreCriar()">Criar o Cofre</button></div></div>`;
    if (!OP.cofre.key) return `<div class="card" style="max-width:460px"><h3 style="margin-top:0">🔒 Cofre trancado</h3>
      <p style="font-size:13px;color:var(--text2);margin-bottom:10px">Digite a frase-senha do Cofre. Ele tranca sozinho depois de 15 min sem uso.</p>
      <input id="op-fx" type="password" onkeydown="if(event.key==='Enter')opCofreAbrir()" style="width:100%;margin-bottom:10px;padding:9px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text)">
      <button class="b" id="op-fx-b" onclick="opCofreAbrir()">Abrir</button></div>`;
    const lista = OP.d.cofre.map(f => ({ f, e: OP.cofre.ent[f.id] || { titulo: '(não abriu)', erro: 1 } })).sort((a, b) => String(a.f.vinculo || 'zz').localeCompare(String(b.f.vinculo || 'zz')) || String(a.e.titulo).localeCompare(String(b.e.titulo)));
    const cb = OP.d.config.cofre_backup;
    return `<h3>🔓 Cofre aberto <span class="h">${lista.length} ficha(s) · tranca sozinho em 15 min sem uso</span><span style="flex:1"></span>
      <button class="b g" onclick="opCofreBackup()">⬇ Cópia de segurança</button><button class="b g" onclick="opTrancar()">Trancar</button><button class="b" onclick="opCofreNova('')">+ Nova ficha</button></h3>
      <div class="tw"><table><thead><tr><th>Ficha</th><th>Ligada a</th><th>Campos</th><th>Última mudança</th></tr></thead><tbody>
      ${lista.map(({ f, e }) => `<tr onclick="opCofreVer(${q(f.id)})"><td><b>${esc(e.titulo)}</b></td><td>${esc(f.vinculo || '—')}</td><td style="font-size:12px;color:var(--text2)">${e.campos ? esc(e.campos.map(c => c.n).join(' · ')).slice(0, 90) : ''}</td><td style="font-size:12px">${esc(f.updated_by || '')} · ${hora(f.updated_at)}</td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhuma ficha. Comece pelo Gmail de um canal (botão + Nova ficha ou pela ficha do canal).</td></tr>'}
      </tbody></table></div>
      <div class="note"><b>Cópia de segurança:</b> ${cb ? `última por ${esc(cb.por)} em ${hora(cb.em)}` : 'nunca baixada'}. O arquivo continua embaralhado (só abre com a frase-senha). Guardar em <b>SanDisk › Canais YouTube › _PRODUTORA › 2 - Operacao</b>.</div>`;
  }
  window.opCofreCriar = async function () {
    const f1 = $('op-f1').value, f2 = $('op-f2').value;
    if (f1.length < 12) return toast('A frase precisa de pelo menos 12 letras.', true);
    if (f1 !== f2) return toast('As duas frases não batem.', true);
    if (!$('op-f3').checked) return toast('Anote a frase no papel antes (marque a caixinha).', true);
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    const key = await derivar(f1, salt, ITER), verif = await cifrar(key, { ok: 'operacao' });
    try { await api('cofre-criar', { salt, iter: ITER, verif }); OP.cofre.key = key; OP.cofre.ent = {}; await carregar(true); toast('Cofre criado e aberto.'); } catch (e) { toast(e.message, true); }
  };
  window.opCofreAbrir = async function () {
    const cfg = OP.d.config.cofre, fx = $('op-fx'), bt = $('op-fx-b'); if (!fx.value) return;
    bt.disabled = true; bt.textContent = 'Abrindo…';
    try {
      const key = await derivar(fx.value, cfg.salt, cfg.iter);
      const v = await decifrar(key, cfg.verif.iv, cfg.verif.ct); if (v.ok !== 'operacao') throw 0;
      OP.cofre.key = key; await abrirEntradas(); desenhar();
    } catch { toast('Frase-senha errada.', true); bt.disabled = false; bt.textContent = 'Abrir'; fx.select(); }
  };
  async function abrirEntradas() {
    OP.cofre.ent = {};
    for (const f of OP.d.cofre) { try { OP.cofre.ent[f.id] = await decifrar(OP.cofre.key, f.iv, f.ct); } catch { OP.cofre.ent[f.id] = { titulo: '(erro ao abrir)', campos: [] }; } }
  }
  const garantirAberto = () => { if (!OP.cofre.key) { fecharModal(); OP.aba = 'cofre'; desenhar(); toast('Abra o Cofre com a frase-senha primeiro.'); return false; } return true; };

  const MODELOS = {
    gmail: { titulo: 'Gmail do canal', campos: [['E-mail', 'texto'], ['Senha', 'senha'], ['Data de nascimento', 'texto'], ['Chave do 2FA (TOTP)', 'totp'], ['Backup codes (10)', 'codigos'], ['Recuperação (e-mail/telefone)', 'texto'], ['Cidade/rede de criação', 'texto'], ['Observação', 'nota']] },
    proxy: { titulo: 'Proxy', campos: [['Host', 'texto'], ['Porta', 'texto'], ['Usuário', 'texto'], ['Senha', 'senha'], ['Observação', 'nota']] },
    conta: { titulo: 'Conta', campos: [['Site', 'texto'], ['Login', 'texto'], ['Senha', 'senha'], ['Chave do 2FA (TOTP)', 'totp'], ['Backup codes', 'codigos'], ['Observação', 'nota']] },
    chip: { titulo: 'Chip', campos: [['Número completo', 'texto'], ['PIN / PUK', 'senha'], ['Titular', 'texto'], ['Observação', 'nota']] },
  };
  const TIPOS_CAMPO = [['texto', 'texto'], ['senha', 'senha (escondida)'], ['totp', 'chave 2FA (TOTP)'], ['codigos', 'backup codes'], ['nota', 'nota']];
  const contaCodigos = v => String(v || '').split('\n').map(l => l.trim()).filter(l => l && !/^x\s|^✓|^\(usado|usado$/i.test(l)).length;

  window.opCofreNova = function (vinculo) {
    if (!garantirAberto()) return;
    const ehIp = /^IP/i.test(vinculo || ''), ehChip = /^CHIP/i.test(vinculo || '');
    const mod = ehIp ? 'proxy' : ehChip ? 'chip' : vinculo ? 'gmail' : 'conta';
    editarFicha(null, { titulo: `${MODELOS[mod].titulo}${vinculo ? ' ' + vinculo : ''}`, campos: MODELOS[mod].campos.map(([n, t]) => ({ n, t, v: '' })) }, vinculo || '', mod);
  };
  function editarFicha(id, ent, vinculo, mod) {
    const opsV = [['', '— nenhum —'], ...OP.d.canais.map(c => [c.id, 'Canal ' + c.id]), ...OP.d.ips.map(i => [i.id, 'IP ' + i.id]), ...OP.d.chips.map(c => [c.id, 'Chip ' + c.id])];
    const m = modal(`<h4>${id ? 'Editar ficha' : 'Nova ficha'} do Cofre</h4><div class="sub">Tudo aqui é embaralhado no seu navegador antes de ir pro servidor.</div>
      ${id ? '' : `<div style="margin-bottom:10px">Modelo: ${Object.keys(MODELOS).map(k => `<button class="b ${k === mod ? '' : 'g'}" style="margin:2px" onclick="opCofreModelo(${q(k)},${q(vinculo)})">${esc(MODELOS[k].titulo)}</button>`).join('')}</div>`}
      <div class="fg"><div><label>Título</label><input type="text" id="op-cf-tit" value="${esc(ent.titulo)}"></div>
      <div><label>Ligada a</label><select id="op-cf-vin">${opsV.map(([v, l]) => `<option value="${esc(v)}" ${v === vinculo ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></div>
      <label style="margin-top:12px">Campos</label><div id="op-cf-campos">${(ent.campos || []).map(campoEd).join('')}</div>
      <button class="b g" onclick="opCampoMais()">+ campo</button>
      <div class="note">Backup codes: um por linha. Quando usar um, comece a linha com <b>x </b> (ex.: <span class="mono">x 1234 5678</span>). Se a ficha estiver ligada a um canal, o painel atualiza sozinho quantos restam.</div>
      <div class="ft"><div class="esq">${id ? `<button class="b g" onclick="opCofreApagar(${q(id)})">Apagar ficha</button>` : ''}</div><button class="b g" onclick="opFechar()">Cancelar</button><button class="b" id="op-cf-salvar">Salvar no Cofre</button></div>`);
    m.querySelector('#op-cf-salvar').onclick = () => salvarFicha(id, m);
  }
  function campoEd(c) {
    return `<div class="campo-ed"><input type="text" class="cn" value="${esc(c.n)}" placeholder="nome"><select class="ct">${TIPOS_CAMPO.map(([v, l]) => `<option value="${v}" ${v === c.t ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${c.t === 'codigos' || c.t === 'nota' ? `<textarea class="cv mono" style="min-height:${c.t === 'codigos' ? 140 : 60}px">${esc(c.v)}</textarea>` : `<input type="${c.t === 'senha' ? 'password' : 'text'}" class="cv mono" value="${esc(c.v)}" autocomplete="off" ${c.t === 'senha' ? 'onfocus="this.type=\'text\'" onblur="this.type=\'password\'"' : ''}>`}
      <button class="b g" title="tirar" onclick="this.parentNode.remove()">×</button></div>`;
  }
  window.opCampoMais = () => $('op-cf-campos').insertAdjacentHTML('beforeend', campoEd({ n: '', t: 'texto', v: '' }));
  window.opCofreModelo = (k, vin) => editarFicha(null, { titulo: MODELOS[k].titulo + (vin ? ' ' + vin : ''), campos: MODELOS[k].campos.map(([n, t]) => ({ n, t, v: '' })) }, vin, k);
  async function salvarFicha(id, m) {
    if (!garantirAberto()) return;
    const titulo = m.querySelector('#op-cf-tit').value.trim() || 'Sem título', vinculo = m.querySelector('#op-cf-vin').value;
    const campos = [...m.querySelectorAll('.campo-ed')].map(r => ({ n: r.querySelector('.cn').value.trim(), t: r.querySelector('.ct').value, v: r.querySelector('.cv').value })).filter(c => c.n || c.v);
    const nid = id || ('f-' + [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join(''));
    const ent = { titulo, campos, v: 1 };
    try {
      const { iv, ct } = await cifrar(OP.cofre.key, ent);
      await api('cofre-salvar', { id: nid, vinculo, iv, ct, titulo: '' });
      OP.cofre.ent[nid] = ent;
      const cod = campos.find(c => c.t === 'codigos' && c.v.trim());
      const canal = vinculo && item('canal', vinculo);
      if (cod && canal) { const n = contaCodigos(cod.v); if (Number(canal.dados.backup_restantes) !== n) await salvar('canal', vinculo, { ...canal.dados, backup_restantes: n }, `backup codes restantes: ${n} (pelo Cofre)`); }
      await carregar(true); opCofreVer(nid); toast('Salvo no Cofre.');
    } catch (e) { toast(e.message, true); }
  }
  window.opCofreApagar = async function (id) {
    if (!confirm('Apagar esta ficha do Cofre? (uma cópia embaralhada fica no Histórico)')) return;
    try { await api('cofre-apagar', { id }); delete OP.cofre.ent[id]; fecharModal(); await carregar(true); toast('Ficha apagada.'); } catch (e) { toast(e.message, true); }
  };
  window.opCofreVer = function (id) {
    if (!garantirAberto()) return;
    const f = OP.d.cofre.find(x => x.id === id), e = OP.cofre.ent[id]; if (!f || !e) return;
    const m = modal(`<h4>🔒 ${esc(e.titulo)}</h4><div class="sub">${f.vinculo ? 'Ligada a ' + esc(f.vinculo) + ' · ' : ''}última mudança ${esc(f.updated_by || '')} em ${hora(f.updated_at)}</div>
      ${(e.campos || []).map((c, i) => {
        let val;
        if (c.t === 'senha') val = `<span class="v" data-i="${i}">••••••••••</span><button class="b g" onclick="opMostrar(${i})">ver</button>`;
        else if (c.t === 'totp') val = `<span class="v"><span class="totp" data-totp="${i}">······</span> <span style="font-size:11px;color:var(--muted)" data-resta="${i}"></span></span><button class="b g" onclick="opCopiarTotp(${i})">copiar código</button>`;
        else if (c.t === 'codigos') val = `<span class="v" data-i="${i}" style="font-size:12px">${contaCodigos(c.v)} restante(s) · escondidos</span><button class="b g" onclick="opMostrar(${i})">ver</button>`;
        else val = `<span class="v">${esc(c.v)}</span>`;
        return `<div class="cf"><div class="n">${esc(c.n)}</div>${val}${c.v ? `<button class="b g" onclick="opCopiar(${i})">copiar${c.t === 'totp' ? ' chave' : ''}</button>` : ''}</div>`;
      }).join('')}
      <div class="ft"><button class="b g" onclick="opFechar()">Fechar</button><button class="b" onclick="opCofreEditar(${q(id)})">Editar</button></div>`);
    OP.cofre.aberto = id;
    const tem = (e.campos || []).some(c => c.t === 'totp' && c.v);
    if (tem) { const tick = async () => { for (const [i, c] of (e.campos || []).entries()) { if (c.t !== 'totp') continue; const el = m.querySelector(`[data-totp="${i}"]`), rs = m.querySelector(`[data-resta="${i}"]`); if (!el) continue; const r = await totp(c.v); el.textContent = r ? r.cod.slice(0, 3) + ' ' + r.cod.slice(3) : 'chave inválida'; rs.textContent = r ? `troca em ${r.resta}s` : ''; } }; tick(); OP.cofre.totpTimer = setInterval(tick, 1000); }
  };
  window.opCofreEditar = function (id) { const f = OP.d.cofre.find(x => x.id === id), e = OP.cofre.ent[id]; editarFicha(id, JSON.parse(JSON.stringify(e)), f.vinculo || '', null); };
  const campoAberto = i => (OP.cofre.ent[OP.cofre.aberto].campos || [])[i];
  window.opMostrar = function (i) { const el = document.querySelector(`#op-modal [data-i="${i}"]`), c = campoAberto(i); if (el && c) { el.textContent = c.v; el.style.whiteSpace = 'pre-wrap'; } };
  async function copiar(txt) { try { await navigator.clipboard.writeText(txt); toast('Copiado. A área de transferência é limpa em 30s.'); setTimeout(() => navigator.clipboard.writeText('').catch(() => {}), 30000); } catch { toast('Não deu pra copiar.', true); } }
  window.opCopiar = i => { const c = campoAberto(i); if (c) copiar(c.v); };
  window.opCopiarTotp = async i => { const c = campoAberto(i), r = c && await totp(c.v); if (r) copiar(r.cod); };
  window.opCofreBackup = async function () {
    if (!garantirAberto()) return;
    const pac = { tipo: 'cofre-operacao-youtube', versao: 1, gerado: new Date().toISOString(), por: OP.d.eu.nome, aviso: 'Embaralhado com a frase-senha do Cofre (PBKDF2-SHA256 + AES-GCM). Sem a frase não abre.', config: OP.d.config.cofre, fichas: OP.d.cofre };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(pac, null, 1)], { type: 'application/json' }));
    a.download = `cofre-operacao-${RG.hojeBR()}.json`; document.body.appendChild(a); a.click(); a.remove();
    try { await api('config', { chave: 'cofre_backup', valor: { fichas: OP.d.cofre.length } }); await carregar(true); } catch {}
    toast('Cópia baixada. Guarde no SanDisk.');
  };
  // se o Admin já abriu na Operação antes deste arquivo carregar (perfil só com 'operacao')
  try { if (typeof curProd !== 'undefined' && curProd === 'operacao') window.opAbrir(); } catch {}
})();
