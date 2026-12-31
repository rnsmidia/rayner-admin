// api/admin.js
const { createClient } = require('@supabase/supabase-js');
const { Resend } = require('resend');
const { pbkdf2Sync, randomBytes } = require('crypto');
const fs = require('fs');
const path = require('path');
const { renderEmail } = require('../emails/render');
const { sendEmail }   = require('../emails/send');
const { recalcularAcesso } = require('../lib/narrativa-conta');
const { chaveUnica, maisMeses, enviarEmailChave, cancelarAviso } = require('../lib/plugin-chaves');

function hashNarrativaPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = pbkdf2Sync(password, salt, 100_000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

function verifyNarrativaPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = pbkdf2Sync(password, salt, 100_000, 64, 'sha512').toString('hex');
  return derived === hash;
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// Caderno do Seu Zé (canal Ori) — o app tem banco PRÓPRIO (Supabase da conta do Ori,
// projeto okqgxotxawbvpbocznxn). O admin só LÊ: a fonte de verdade das vendas é o app,
// que recebe o webhook da Hotmart e manda o e-mail de acesso. Sem as env vars, o painel
// avisa que falta configurar em vez de quebrar o admin inteiro.
let _cadernoDb = null;
function cadernoDb() {
  if (_cadernoDb) return _cadernoDb;
  const url = process.env.CADERNO_SUPABASE_URL, key = process.env.CADERNO_SUPABASE_SERVICE_KEY;
  if (!url || !key) return null;
  _cadernoDb = createClient(url, key, { auth: { persistSession: false } });
  return _cadernoDb;
}

// ── MÚLTIPLOS ADMINS ─────────────────────────────────────────
// Para adicionar/remover admins, edite esta lista.
// Cada admin tem: nome, login e senha.
// Admins sem `permissions` têm acesso total.
// Admins com `permissions` têm acesso restrito conforme definido.
// Fallback de segurança (rede) — a fonte autoritativa agora é a tabela admin_acessos.
// Só é usado se o login NÃO existir no banco ou se o banco estiver indisponível.
const ADMINS = [
  { name: 'Rayner',     login: 'rnadmin', role: 'master', password: process.env.ADMIN_PASSWORD  || '' },
  // Marcos (mcadmin) EXCLUÍDO em 24/12/26 (pedido do Rayner): saiu do banco, desta lista, do yt-auth.js e da env ADMIN2_PASSWORD.
  // A entrega das vendas da conta Hotmart dele (HOTMART_HOTTOK_MC no webhook-hotmart.js) continua — é outra coisa.
  // Jaqueline (jnadmin) e Suporte01 EXCLUÍDOS em 05/10/26 (pedido do Rayner): saíram do banco,
  // desta lista e das env vars ADMIN3_PASSWORD/SUPORTE01_PASSWORD — senão o fallback ainda os deixava entrar.
];

// Actions bloqueadas para admins restritos (qualquer admin com campo `permissions`)
const RESTRICTED_DENIED = new Set([
  'create','toggle','regenkey','delete','update',
  'blast-count','blast-cenadrop','blast-test','email-templates',
  'narrativa-create','narrativa-toggle','narrativa-delete','narrativa-reset-password',
  'narrativa-plugins-cortesia','narrativa-plugins-revogar','narrativa-plugins-reenviar','narrativa-plugins-trocar-conta',
  'blast-narrativa-count','blast-narrativa',
  'blast-eda-count','blast-eda',
  'eda-resend-invite','eda-revoke','eda-reactivate','eda-delete','eda-add-manual',
  'nexus-list','nexus-resend','nexus-stats','nexus-toggle','nexus-visits',
  'monitor',
  'yt-monitor-stats','yt-monitor-log','yt-cache-clear',
  'yt-bot-status','yt-bot-triggers','yt-bot-add-trigger',
  'yt-bot-toggle-trigger','yt-bot-delete-trigger','yt-bot-replies','yt-bot-run',
  'lista-espera-stats','lista-espera-list','lista-espera-delete','lista-espera-update-status',
  'academy-list','academy-delete','academy-update-status','academy-funnel-stats',
  'equipe-list','equipe-create','equipe-update','equipe-delete',
  'contatos-stats','contatos-list','contatos-tags','contatos-export','contatos-update','contatos-delete','contatos-blast',
  'disparo-planejar','disparo-criar','disparo-list','disparo-executar-onda','disparo-excluir','disparo-teste','disparo-atualizar',
]);

function findAdmin(login, password) {
  return ADMINS.find(a => a.login === login && a.password === password);
}

function getAdminFromToken(token) {
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    const [login, ...rest] = decoded.split(':');
    const password = rest.join(':');
    return ADMINS.find(a => a.login === login && a.password === password) || null;
  } catch { return null; }
}

function isValidToken(token) {
  return !!getAdminFromToken(token);
}

function makeToken(login, password) {
  return Buffer.from(`${login}:${password}`).toString('base64');
}

// ── Resolução de admin: BANCO (admin_acessos) é autoritativo; código é fallback ──
// Retorna: objeto admin do banco (undefined = banco indisponível → usa fallback).
async function dbFindAdmin(login) {
  try {
    const { data, error } = await supabase
      .from('admin_acessos').select('*').eq('login', login).limit(1);
    if (error) return undefined;            // banco com problema → sinaliza fallback
    return (data && data[0]) ? data[0] : null; // null = definitivamente não existe no banco
  } catch { return undefined; }
}

// Valida login+senha. Retorna { name, login, role, permissions } ou null.
async function resolveAdmin(login, password) {
  const row = await dbFindAdmin(login);
  if (row === undefined) {                  // banco indisponível → fallback pro código
    return ADMINS.find(a => a.login === login && a.password && a.password === password) || null;
  }
  if (row) {                                // existe no banco → banco decide
    if (!row.active) return null;
    if (!verifyNarrativaPassword(password, row.password_hash)) return null;
    return { name: row.name, login: row.login, role: row.role || 'full', permissions: row.permissions || null };
  }
  // não existe no banco → fallback pro código
  return ADMINS.find(a => a.login === login && a.password && a.password === password) || null;
}

async function adminFromToken(token) {
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    if (i < 0) return null;
    return await resolveAdmin(decoded.slice(0, i), decoded.slice(i + 1));
  } catch { return null; }
}

// Mapeia uma action ao painel a que pertence (p/ gating de admin restrito).
function actionPanel(action) {
  const a = String(action || '');
  // 'list' NÃO entra aqui: devolve as licenças CenaDrop com e-mail — cai no default 'cenadrop'
  // (03/10/26: um perfil só-Caderno conseguia listar todas as licenças).
  if (['stats', 'overview', 'funnel-status', 'track-visit'].includes(a)) return null; // utilitário/dashboard (só contagens)
  if (a.startsWith('acessos')) return 'acessos';
  if (a.startsWith('blast-narrativa')) return 'narrativa';
  if (a.startsWith('blast-eda')) return 'academy';
  if (a.startsWith('narrativa')) return 'narrativa';
  if (a.startsWith('nexus')) return 'nexus';
  if (a.startsWith('caderno')) return 'caderno';
  if (a.startsWith('metaprompts')) return 'metaprompts';
  if (a.startsWith('equipe')) return 'equipe';
  if (a.startsWith('contatos') || a.startsWith('disparo')) return 'contatos';
  if (a.startsWith('academy') || a.startsWith('eda-') || a.startsWith('lista-espera') || a.startsWith('funnel')) return 'academy';
  if (a.startsWith('yt-') || a === 'monitor') return 'monitor';
  if (a === 'links' || a === 'discord-invites') return 'links';
  return 'cenadrop'; // default (chaves/licenças/alunos/blast cenadrop)
}

function generateKey() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `CD-${seg()}-${seg()}-${seg()}`;
}

async function generateUniqueKey() {
  let key, exists = true;
  while (exists) {
    key = generateKey();
    const { data } = await supabase.from('licenses').select('key').eq('key', key).single();
    exists = !!data;
  }
  return key;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const body = req.body || {};
  const action = body.action || req.query?.action;

  // LOGIN
  if (action === 'login') {
    const admin = await resolveAdmin(body.login || '', body.password || '');
    if (admin) {
      const token = makeToken(admin.login, body.password || '');
      return res.status(200).json({
        ok: true, token, name: admin.name,
        role: admin.role || 'full',
        permissions: admin.permissions || null,
      });
    }
    return res.status(401).json({ error: 'Login ou senha incorretos' });
  }

  // CENADROP DIAGNÓSTICO — público (vem da extensão), validado pela CHAVE do aluno (05/10/26).
  // tipo 'botao' = o aluno clicou em "Enviar diagnóstico" (log completo + código D-XXXX pra citar no Discord);
  // tipo 'auto'  = só os códigos de erro, mandado sozinho pela extensão (junta na mesma linha por 30 min).
  // Não dá pra criar função nova na Vercel (12 = teto do plano) → mora aqui. verify.js NÃO é tocado (444).
  // 11/11/26 — DIAGNÓSTICO DO CENADROP MULTI (programa instalado, Mac/Windows). SEPARADO da extensão: tabela própria
  // multi_diagnosticos, código M-XXXX, sem bot/Discord (por ora só o Rayner e o Carlos testam). Público, validado pela chave.
  // 26/11/26 (Rayner) — CENADROP MULTI: a chave já foi ativada no Discord do CenaDrop? Público (o programa pergunta depois que
  // a chave passa no /verify). Responde SÓ { ligada: true|false } — nunca e-mail, nome ou id do Discord. Chave inexistente,
  // desativada ou de outro produto → false. Chave 'master' → true (a conta pessoal do Rayner nunca entra no servidor do CenaDrop).
  // Normaliza a chave igual ao bot (cenadrop-bot.js normalizarChave). Erro do banco → 500 (o Multi não bloqueia com erro).
  // Toda chave válida e ativa que passa aqui é anotada em multi_uso (cargo @Multi na A SALA).
  if (action === 'multi-discord') {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const bruto = String(body.key || '').trim().toUpperCase().slice(0, 60);
      const so = bruto.replace(/[^A-Z0-9]/g, '');
      const chave = /^CD[A-Z0-9]{12}$/.test(so) ? `CD-${so.slice(2, 6)}-${so.slice(6, 10)}-${so.slice(10)}`
        : /^RN\d{6}$/.test(so) ? `RN-${so.slice(2)}` : bruto;
      if (chave.length < 8) return res.status(200).json({ ligada: false });
      const { data: lic, error } = await supabase.from('licenses').select('active,status,source,product,discord_id').eq('key', chave).maybeSingle();
      if (error) return res.status(500).json({ error: 'erro interno' });
      const fora = !lic || ['nx_visit', 'nxsaude'].includes(lic.product) || /test postback/i.test(lic.product || '');
      if (fora || lic.active === false || lic.status === 'inactive') return res.status(200).json({ ligada: false });
      // 28/11/26 (A SALA) — a mesma chave CD- vale no One e no Multi; o único sinal de quem USA o Multi é o programa perguntando
      // aqui. Anota a chave em multi_uso → o CenaDrop Bot dá o cargo @Multi a quem tem essa chave ligada. Falha não muda a resposta.
      await supabase.from('multi_uso').upsert({ chave, ultimo: new Date().toISOString() }, { onConflict: 'chave' }).then(() => {}, () => {});
      if (String(lic.source || '').toLowerCase() === 'master') return res.status(200).json({ ligada: true });
      return res.status(200).json({ ligada: !!lic.discord_id });
    } catch (e) {
      return res.status(500).json({ error: 'erro interno' });
    }
  }

  if (action === 'multi-diag') {
    try {
      const chave = String(body.key || '').trim().toUpperCase().slice(0, 40);
      if (!chave) return res.status(400).json({ ok: false, error: 'sem chave' });
      const { data: lic } = await supabase.from('licenses').select('key,email,name').eq('key', chave).maybeSingle();
      if (!lic) return res.status(403).json({ ok: false, error: 'chave desconhecida' });
      // 13/11 (revisão): teto folgado por chave — endpoint público, banco no plano grátis
      const { count: recentes } = await supabase.from('multi_diagnosticos').select('id', { count: 'exact', head: true }).eq('chave', chave).gte('criado', new Date(Date.now() - 36e5).toISOString());
      if ((recentes || 0) >= 10) return res.status(429).json({ ok: false, error: 'muitos diagnósticos nesta hora — espere um pouco' });
      // jsonb recusa \u0000 e metade de emoji (o slice pode cortar um par ao meio) → limpar DEPOIS de cortar
      const limpa = (s) => String(s).replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
      const corta = (v, n) => limpa(String(v == null ? '' : v).slice(0, n));
      // nome do usuário do computador sai dos caminhos (a 0.1.1 manda o caminho cru)
      const semCasa = (s) => String(s).replace(/([A-Za-z]:\\Users\\|\/Users\/|\/home\/)[^\\\/'"]+/g, '$1~');
      // texto entre aspas com 40+ letras vira "[texto]". Uma expressão só: o par de aspas é consumido inteiro antes,
      // então a aspa de FECHAMENTO de um nome curto nunca vira começo de "texto sem fim" (apagava o motivo do erro).
      const redige = (v) => semCasa(String(v || '')).replace(/"(?:[^"\\]|\\.)*"|"[^"]{40,}$/g, (m) => (m.length > 1 && m.endsWith('"') ? (m.length - 2 >= 40 ? '"[texto]"' : m) : '"[texto]'));
      const linhas = (Array.isArray(body.linhas) ? body.linhas : []).slice(-4000)
        .map(l => ({ t: Number(l && l.t) || 0, o: corta(l && l.o, 8), x: corta(redige(l && l.x), 700) })).sort((a, b) => a.t - b.t);
      const jsonAte = (v, max) => { try { if (v == null) return null; const j = JSON.stringify(v, (k, x) => (typeof x === 'string' ? semCasa(limpa(x)) : x)); return j.length <= max ? JSON.parse(j) : null; } catch (e) { return null; } };
      const linha_tempo = Array.isArray(body.linha_tempo) ? jsonAte(body.linha_tempo.slice(-4000), 2500000) : null;
      const est = body.estado && typeof body.estado === 'object' ? body.estado : null;
      let estado = jsonAte(est, 600000);
      // grande demais: guarda o essencial (sem a sonda de envios e sem as cenas já baixadas) em vez de nada
      if (!estado && est) estado = jsonAte({ ...est, _cortado: true,
        contas: (Array.isArray(est.contas) ? est.contas : []).slice(0, 10).map(c => ({ ...c, envios: (Array.isArray(c && c.envios) ? c.envios : []).slice(-5) })),
        csv: est.csv && typeof est.csv === 'object' ? { ...est.csv, cenas: (Array.isArray(est.csv.cenas) ? est.csv.cenas : []).filter(c => c && c.s && c.s !== 'baixada').slice(0, 1500) } : null,
        lote: est.lote && typeof est.lote === 'object' ? { ...est.lote, cenas: undefined } : null }, 600000) || { _cortado: true };
      // resumo: o que salta aos olhos no registro — conta só a linha CANÔNICA de cada evento (a mesma recusa escreve 2-3 linhas)
      // 15/11 (M-TGDR): o registro traz DIAS de histórico — o resumo conta só o ÚLTIMO lote (desde o último "▶ lote:");
      // o que veio antes vira uma linha só ("antes disso: …") pra não parecer problema de agora.
      let iLote = -1; for (let i = linhas.length - 1; i >= 0; i--) if (/^▶ lote:/.test(String(linhas[i].x || ''))) { iLote = i; break; }
      const doLote = iLote >= 0 ? linhas.slice(iLote) : linhas, antes = iLote > 0 ? linhas.slice(0, iLote) : [];
      const conta = (re, ls = doLote) => ls.filter(l => re.test(l.x)).length;
      const r = [];
      const soma = (re, txt) => { const n = conta(re); if (n) r.push(n + txt); };
      soma(/🧩 cena \d+: a resposta do envio não chegou/, '× resposta do envio não chegou (seguiu pelo andamento)');
      soma(/🔬 envio (?!ogiZ0b ).*\d+ s e a resposta não terminou|🔬 envio ogiZ0b .*(?:[6-9]\d|\d{3}) s e a resposta não terminou/, '× envio demorou demais pra responder');   // imagem leva 20–40 s: só conta a partir de 60 s
      soma(/sem desfecho/, '× cena aceita sem desfecho');
      soma(/NÃO reenviada/, '× cena incerta (não reenviada)');
      soma(/pediu verificação|trava-tela/, '× Google pediu verificação');
      soma(/🛑 o Google travou esta conta/, '× conta travada pelo Google');
      { const n = new Set(doLote.filter(l => /a conta saiu|a sessão desta conta caiu/.test(l.x)).map(l => l.o)).size; if (n) r.push(n + ' conta(s) fora do login'); }   // a mesma queda escreve 2 linhas: conta por CONTA
      soma(/💳 sem créditos/, '× conta sem créditos');
      soma(/⛔ cena \d+ recusada no envio/, ' recusa(s) no envio');
      soma(/🚫 cena \d+ recusada pela política/, ' recusada(s) pela política');
      soma(/❌ cena \d+ falhou no Google/, ' falha(s) na geração');
      soma(/(?:⛔ cena \d+ recusada no envio|❌ cena \d+ falhou no Google): .*UNUSUAL_ACTIVITY/, '× atividade incomum (UNUSUAL_ACTIVITY)');
      soma(/❌ cena \d+ falhou \d+×/, ' cena(s) falharam de vez');
      soma(/↩️ cena \d+ falhou/, ' reenvio(s) por falha');
      soma(/não baixou/, '× download não baixou');
      soma(/🎛️|configuração (do Flow )?não (foi )?aplicada/, '× configuração/modelo do Flow');
      soma(/⚠️ personagem|saiu (?:SEM o|COM um) personagem|👤 .*(?:a cena vai pra outra conta|não existe em nenhuma conta)/, '× personagem');
      soma(/⚠️ projetos?(?::| ")|⚠️ excluir projeto/, '× erro em projetos');
      soma(/janela fechada sem login/, '× login não concluído');
      soma(/^✋ /, '× botão recusado pelo programa');
      soma(/atualização não terminou/, '× atualização não terminou');
      soma(/🚨|💥/, '× erro do programa');
      const AVISO = /⚠️|❌|🚨|🛑|💥|⛔|🚫|💳/;
      const avisos = conta(AVISO);
      if (!r.length && avisos) r.push(avisos + ' aviso(s) no registro — abrir "Só problemas"');   // antes do "último lote", senão nunca aparecia
      if (iLote >= 0) { if (r.length) r[0] = 'no último lote: ' + r[0]; else r.push('no último lote: nada fora do normal'); }
      const lt = estado && estado.lote && estado.lote.relatorio; if (lt && lt.resumo) r.push('resultado: ' + corta(lt.resumo, 300));
      // dia do 1º registro em horário de Brasília
      { const n = conta(AVISO, antes); if (n) { const d = new Date((Number(antes[0].t) || 0) - 3 * 3600000); r.push('antes disso: ' + n + ' aviso(s) no registro desde ' + (isNaN(d) ? '?' : String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0')) + ' (lotes anteriores)'); } }
      if (estado && estado._cortado) r.push('estado cortado (grande demais)');
      const ALF = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let codigo = null;
      for (let i = 0; i < 6 && !codigo; i++) {
        const c = 'M-' + Array.from({ length: 4 }, () => ALF[Math.floor(Math.random() * ALF.length)]).join('');
        const { data: ja } = await supabase.from('multi_diagnosticos').select('id').eq('codigo', c).maybeSingle();
        if (!ja) codigo = c;
      }
      if (!codigo) return res.status(503).json({ ok: false, error: 'não consegui gerar o código agora' });
      supabase.from('multi_diagnosticos').delete().lt('criado', new Date(Date.now() - 60 * 864e5).toISOString()).then(() => {}, () => {});
      const { error } = await supabase.from('multi_diagnosticos').insert({
        codigo, chave, email: lic.email || null, nome: lic.name || null, versao: corta(body.versao, 20), plataforma: corta(body.plataforma, 30),
        sistema: corta(body.sistema, 200), mensagem: corta(body.mensagem, 1000),
        resumo: r.join(' · ') || 'nada fora do normal no registro',
        linhas, n_linhas: linhas.length, linha_tempo, estado,
      });
      if (error) return res.status(500).json({ ok: false, error: error.message });
      return res.status(200).json({ ok: true, codigo });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  }

  if (action === 'cd-diag') {
    try {
      const chave = String(body.key || '').trim().toUpperCase().slice(0, 40);
      if (!chave) return res.status(400).json({ ok: false, error: 'sem chave' });
      const { data: lic } = await supabase.from('licenses').select('key,email,name').eq('key', chave).maybeSingle();
      if (!lic) return res.status(403).json({ ok: false, error: 'chave desconhecida' });
      const tipo = body.tipo === 'auto' ? 'auto' : 'botao';
      const corta = (v, n) => String(v == null ? '' : v).slice(0, n);
      const erros = (Array.isArray(body.erros) ? body.erros : []).slice(0, 40)
        .map(e => ({ codigo: corta(e && e.codigo, 80), n: Math.max(1, Math.min(9999, parseInt(e && e.n, 10) || 1)) }))
        .filter(e => e.codigo);
      // 2ª proteção do texto das cenas (a 1ª é no computador do aluno, cd_diag.js): string entre aspas ≥40 chars some
      const redige = (v) => String(v || '')
        .replace(/"(?:[^"\\]|\\.)*"/g, (m) => (m.length - 2 >= 40 ? '"[texto]"' : m))
        .replace(/"[^"]{40,}$/, '"[texto]').replace(/'[^']{40,}'/g, "'[texto]'");
      const linhas = tipo === 'botao' ? (Array.isArray(body.linhas) ? body.linhas : []).slice(-2500)
        .map(l => ({ t: Number(l && l.t) || 0, o: corta(l && l.o, 12), n: corta(l && l.n, 6), x: corta(redige(l && l.x), 700) }))
        .sort((a, b) => a.t - b.t) : [];
      let estado = null;
      try { if (body.estado && typeof body.estado === 'object') { const j = JSON.stringify(body.estado); if (j.length <= 12000) estado = body.estado; } } catch (e) {}
      // 09/10/26 — TRI-001: linha do tempo por lote/cena (só nº de cena, horas e códigos — sem texto), trechos preservados
      // (começo do lote, 1º erro de cada tipo, mudança de ritmo) e o desfecho do lote (enviadas/prontas/baixadas).
      const jsonAte = (v, max) => { try { if (v == null) return null; const j = JSON.stringify(v); return j.length <= max ? JSON.parse(j) : null; } catch (e) { return null; } };
      const linha_tempo = tipo === 'botao' && Array.isArray(body.linha_tempo) ? jsonAte(body.linha_tempo.slice(-6), 1500000) : null;
      let ancoras = null;
      if (tipo === 'botao' && Array.isArray(body.ancoras)) {
        let resta = 3000;
        ancoras = body.ancoras.slice(-40).map(a => {
          const ls = (Array.isArray(a && a.linhas) ? a.linhas : []).slice(0, Math.max(0, resta))
            .map(l => ({ t: Number(l && l.t) || 0, o: corta(l && l.o, 12), n: corta(l && l.n, 6), x: corta(redige(l && l.x), 700) }));
          resta -= ls.length;
          return { lote: a && a.lote != null ? Number(a.lote) || null : null, tipo: corta(a && a.tipo, 12), titulo: corta(a && a.titulo, 200), t: Number(a && a.t) || 0, linhas: ls };
        }).filter(a => a.linhas.length);
      }
      const desfecho = jsonAte(body.desfecho && typeof body.desfecho === 'object' ? body.desfecho : null, 4000) || (() => {
        // botão: o desfecho sai do último lote da linha do tempo (mesma conta do cd_diag.js)
        const l = linha_tempo && linha_tempo[linha_tempo.length - 1];
        if (!l || !l.c) return null;
        const r = { lote: l.id, ini: l.ini, fim: l.fim || null, fimMotivo: l.fimMotivo || '', plat: l.plat, modo: l.modo, total: l.total, enviadas: 0, prontas: 0, baixadas: 0, falhas: 0, esperando: 0, parado: l.parado || null };
        Object.values(l.c).forEach(c => { const env = c.e || c.e2; if (c.sc) r.soCaixa = (r.soCaixa || 0) + 1; if (env) r.enviadas++; if (c.p) r.prontas++; if (c.b) r.baixadas++; if (c.f && !c.p && !c.b) r.falhas++; if (env && !c.p && !c.b && !c.f) r.esperando++; });
        return r;
      })();
      const cdResumo = (lista) => {
        const tem = (re) => lista.some(e => re.test(e.codigo));
        const out = [];
        // 15/12/26 — agente do Flow ligado: o texto vira conversa e nenhum pedido normal sai. Versões até a 11.0.5 não têm o código
        // próprio, mas mandam o "Pensando…" que o Flow mostrou.
        // 18/12/26 (D-67N2): os erros contam o registro INTEIRO, sem data. Se a última linha do aviso é de ANTES do começo do
        // último lote, o problema já passou (não vale olhar só o desfecho: com o agente ligado o lote nem começa). Na dúvida, avisa.
        const antesDoLote = (re) => {
          const ini = desfecho && Number(desfecho.ini), t = linhas.reduce((m, l) => (l.t > m && re.test(l.x) ? l.t : m), 0);
          return ini && t && t < ini ? t : 0;
        };
        const agenteVisto = tem(/agente do Flow ligado|aviso do Flow: (Pensando|A pensar|Thinking)/i);
        const agenteAntigo = agenteVisto ? antesDoLote(/agente do Flow (est[aá] )?ligado|aviso do Flow:? .{0,3}(Pensando|A pensar|Thinking)/i) : 0;
        const agente = agenteVisto && !agenteAntigo;
        if (agente) out.push('Modo AGENTE do Flow ligado — não é bloqueio do Google. Pedir pra desligar: a chave do agente na caixa de texto do Flow; se ela não aparecer, engrenagem (embaixo, à esquerda) › Geral › "Usar o novo agente do Flow", e F5.');
        if (tem(/tutorial do Flow aberto/) && !antesDoLote(/tutorial do Flow/i)) out.push('O tutorial do Flow estava aberto por cima da página — terminar ou pular o tutorial e clicar em Iniciar.');
        // 06/10/26 — a extensão manda "Nome · userAgent". Brave/Edge/Opera… = causa comum de "atividade incomum" (caso Marcelo)
        const navNome = String(body.navegador || '').split(' · ')[0];
        if (navNome && !/^Google Chrome$|^Mozilla|^desconhecido$/.test(navNome)) out.push(`⚠️ Navegador: ${navNome} — NÃO é o Google Chrome. Causa comum de "atividade incomum": pedir pra usar o Chrome (ou, no Brave, desligar o escudo na aba).`);
        if (tem(/UNUSUAL_ACTIVITY/)) out.push('Bloqueio anti-automação do Google (reCAPTCHA). Checar nesta ordem: 1) navegador (tem que ser o Google Chrome — Brave/Edge/Opera causam isso); 2) antivírus/bloqueador; 3) rede/IP (teste no 4G do celular).');
        if (tem(/RESOURCE_EXHAUSTED|limite|429/i)) out.push('Limite/cota da conta Google atingido.');
        // AUDIO_FILTERED = áudio barrado pelo filtro do Google: falha técnica, sem custo, recuperável — NÃO é política (05/10/26)
        if (tem(/AUDIO_FILTERED/)) out.push('Áudio barrado pelo filtro do Google (falha técnica, sem custo — reenviar a cena costuma resolver; não é política).');
        if (lista.some(e => /REFUSED|POLICY|FILTER|SAFETY|pol[ií]tica/i.test(e.codigo) && !/AUDIO_FILTERED/.test(e.codigo))) out.push('Recusa por política: texto de alguma cena — corrigir a cena (não é bug).');
        if (!agente && tem(/editor|button|bot[aã]o|no editor/i)) out.push('Tela do Flow não estava pronta/mudou na hora do envio (F5 na aba; se repetir, olhar o log).');
        if (tem(/download/i)) out.push('Falha no download do arquivo pronto.');
        // 09/10/26 — TRI-001: fila do Google parada (nada fica pronto) — a extensão manda o desfecho do lote junto
        const df = desfecho || {};
        if (tem(/fila parada/) || (df.parado && df.parado.desde)) {
          const hm = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
          out.push(`Fila do Google parada: nenhuma cena pronta${df.parado && df.parado.desde ? ' desde ' + hm(df.parado.desde) : ''}${df.parado && df.parado.esperando ? ' com ' + df.parado.esperando + ' esperando' : ''} — não é a extensão travada; olhar a linha do tempo.`);
        }
        // 11/12/26 (D-KNSM): o envio contou só pela caixa vazia do Flow — nenhum pedido de geração saiu na rede
        if (!agente && (tem(/só a caixa esvaziou/) || df.soCaixa)) out.push(`O Flow aceitou o texto mas NÃO mandou o pedido pro Google${df.soCaixa ? ' em ' + df.soCaixa + ' envio(s) do lote #' + df.lote : ''} (só a caixa esvaziou) — pedir 1 teste à mão no Flow; se à mão também não sair, é o Google segurando os pedidos da conta.`);
        if (df.total) out.push(`Lote #${df.lote}: enviadas ${df.enviadas || 0}/${df.total} · prontas ${df.prontas || 0} · baixadas ${df.baixadas || 0} · falhas ${df.falhas || 0}${df.fim ? ' (' + (df.fimMotivo || 'fim') + ')' : ' (em andamento)'}.`);
        if (agenteAntigo) out.push(`(O agente do Flow esteve ligado antes, em ${new Date(agenteAntigo).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })} — no último lote não apareceu mais.)`);
        return out.join(' ');
      };
      const meta = {
        versao: corta(body.versao, 20), plataforma: corta(body.plataforma, 20),
        navegador: corta(body.navegador, 160), email: lic.email || null, nome: lic.name || null,
      };
      // limpeza: diagnósticos somem depois de 30 dias
      supabase.from('cenadrop_diagnosticos').delete().lt('criado', new Date(Date.now() - 30 * 864e5).toISOString()).then(() => {}, () => {});
      if (tipo === 'auto') {
        const desde = new Date(Date.now() - 30 * 60e3).toISOString();
        const { data: ant } = await supabase.from('cenadrop_diagnosticos').select('id,erros')
          .eq('chave', chave).eq('tipo', 'auto').gte('criado', desde).order('criado', { ascending: false }).limit(1);
        if (ant && ant[0]) {
          const mapa = {};
          [...(ant[0].erros || []), ...erros].forEach(e => { mapa[e.codigo] = (mapa[e.codigo] || 0) + e.n; });
          const junt = Object.keys(mapa).map(k => ({ codigo: k, n: mapa[k] }));
          await supabase.from('cenadrop_diagnosticos').update({ erros: junt, resumo: cdResumo(junt), criado: new Date().toISOString(), ...(desfecho ? { desfecho } : {}), ...meta }).eq('id', ant[0].id);
          return res.status(200).json({ ok: true, juntou: true });
        }
        await supabase.from('cenadrop_diagnosticos').insert({ tipo, chave, erros, resumo: cdResumo(erros), desfecho, ...meta });
        return res.status(200).json({ ok: true });
      }
      const ALF = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let codigo = null;
      for (let i = 0; i < 6 && !codigo; i++) {
        const c = 'D-' + Array.from({ length: 4 }, () => ALF[Math.floor(Math.random() * ALF.length)]).join('');
        const { data: ja } = await supabase.from('cenadrop_diagnosticos').select('id').eq('codigo', c).maybeSingle();
        if (!ja) codigo = c;
      }
      const { error } = await supabase.from('cenadrop_diagnosticos').insert({
        tipo, codigo, chave, erros, resumo: cdResumo(erros), mensagem: corta(body.mensagem, 1000),
        linhas, n_linhas: linhas.length, estado, linha_tempo, ancoras, desfecho, ...meta,
      });
      if (error) return res.status(500).json({ ok: false, error: error.message });
      return res.status(200).json({ ok: true, codigo });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  // TRACK VISIT — público, sem autenticação
  if (action === 'track-visit') {
    const raw   = String(body.video || 'direct');
    const video = raw.slice(0, 50).replace(/[^a-zA-Z0-9_\-]/g, '') || 'direct';
    await supabase.from('licenses').insert({
      key:     'VISIT-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      product: 'nx_visit',
      status:  'visit',
      source:  video,
      notes:   video
    });
    return res.status(200).json({ ok: true });
  }

  // FUNNEL STATUS — público, só leitura
  if (action === 'funnel-status') {
    const [evtStart, evtQual, evtDisqual, evtLead, evtWa, waitlistData, membersData] = await Promise.all([
      supabase.from('academyelite_funnel_events').select('session_id').eq('event', 'funnel_start').limit(10000),
      supabase.from('academyelite_funnel_events').select('session_id').eq('event', 'qualified').limit(10000),
      supabase.from('academyelite_funnel_events').select('session_id').eq('event', 'disqualified').limit(10000),
      supabase.from('academyelite_funnel_events').select('session_id').eq('event', 'lead_captured').limit(10000),
      supabase.from('academyelite_funnel_events').select('session_id').eq('event', 'whatsapp_click').limit(10000),
      supabase.from('academyelite_waitlist').select('*', { count: 'exact', head: true }),
      supabase.from('discord_invites').select('id, discord_user_id, revoked'),
    ]);
    const uniq = res => new Set((res.data || []).map(r => r.session_id)).size;
    const visits       = uniq(evtStart);
    const qualified    = uniq(evtQual);
    const disqualified = uniq(evtDisqual);
    const leads        = uniq(evtLead);
    const whatsapp     = uniq(evtWa);
    const members      = (membersData.data || []);
    const byEmail      = {};
    for (const m of members) {
      if (!byEmail[m.id] || m.discord_user_id) byEmail[m.id] = m;
    }
    const uniqueMembers = Object.values(byEmail);
    return res.status(200).json({
      funnel: {
        visits, qualified, disqualified, leads, whatsapp,
        rateQ: visits  > 0 ? Math.round(qualified / visits  * 100) : 0,
        rateL: qualified > 0 ? Math.round(leads / qualified * 100) : 0,
        rateW: leads   > 0 ? Math.round(whatsapp / leads   * 100) : 0,
      },
      waitlist: waitlistData.count || 0,
      members: {
        total:   uniqueMembers.length,
        joined:  uniqueMembers.filter(m => m.discord_user_id).length,
        revoked: uniqueMembers.filter(m => m.revoked).length,
      },
    });
  }

  // AUTH — banco autoritativo (admin_acessos), com fallback pro código
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.replace('Bearer ', '');
  let currentAdmin = await adminFromToken(token);
  if (!currentAdmin) {
    // legado: token/senha "pelada" de um admin do código (compat sessões antigas)
    const legacy = ADMINS.find(a => a.password && (a.password === token || a.password === body.password));
    if (legacy) currentAdmin = legacy;
  }
  if (!currentAdmin) {
    return res.status(401).json({ error: 'Não autorizado' });
  }

  // GESTÃO DE ACESSOS — só o admin master
  if (String(action).startsWith('acessos-') && currentAdmin.role !== 'master') {
    return res.status(403).json({ error: 'Apenas o admin master pode gerenciar acessos.' });
  }

  // BASE DE CONTATOS + DISPAROS — somente o admin master.
  // Reúne a base inteira de clientes e leads dos produtos e permite disparar
  // e-mail em massa em nome do domínio. É a coisa mais sensível do painel:
  // fica restrita a quem responde por ela, não a todo admin "full".
  if ((String(action).startsWith('contatos-') || String(action).startsWith('disparo-'))
      && currentAdmin.role !== 'master') {
    return res.status(403).json({ error: 'A base de contatos é restrita ao admin master.' });
  }

  // CADERNO DO SEU ZÉ — produto do canal Ori: master + perfis restritos com o painel
  // 'caderno' marcado no Acessos (03/10/26: liberado p/ caiottrindade@hotmail.com, o amigo
  // que começou o app). Admins "full" (Marcos) seguem SEM — decisão de 01/10/26.
  const cadernoLiberado = currentAdmin.role === 'master'
    || ((currentAdmin.permissions && currentAdmin.permissions.panels) || []).includes('caderno');
  if (String(action).startsWith('caderno-') && !cadernoLiberado) {
    return res.status(403).json({ error: 'O painel do Caderno é restrito ao admin master.' });
  }

  // META-PROMPTS — cadastros da página grátis (raynern.com.br/meta-prompts): nome, e-mail
  // e WhatsApp de visitantes. Mesmo nível da base de contatos: somente o admin master.
  if (String(action).startsWith('metaprompts-') && currentAdmin.role !== 'master') {
    return res.status(403).json({ error: 'Os cadastros do Meta-Prompts são restritos ao admin master.' });
  }

  // QUEM SOU EU — devolve role/permissões ATUAIS do token.
  // Existe porque o front restaurava as permissões do sessionStorage do navegador:
  // mudar o perfil de alguém no painel Acessos não surtia efeito enquanto a pessoa
  // não fechasse a aba. Agora o front pergunta ao servidor a cada carregamento.
  // Fica ANTES da checagem de painel — todo perfil precisa poder se identificar.
  if (action === 'me') {
    return res.status(200).json({
      ok: true,
      name: currentAdmin.name,
      login: currentAdmin.login,
      role: currentAdmin.role || 'full',
      permissions: currentAdmin.permissions || null,
    });
  }

  // PERMISSÕES do admin restrito — painel permitido + somente-leitura
  if (currentAdmin.permissions) {
    const perms   = currentAdmin.permissions;
    const panel   = actionPanel(action);
    const allowed = perms.panels || [];
    if (panel && panel !== 'acessos' && !allowed.includes(panel)) {
      return res.status(403).json({ error: 'Painel não autorizado para este perfil' });
    }
    if (perms.readOnly !== false && RESTRICTED_DENIED.has(action)) {
      return res.status(403).json({ error: 'Perfil somente-leitura' });
    }
  }

  // ── GESTÃO DE ACESSOS (admin master) ──────────────────────────────────────
  if (action === 'acessos-list') {
    const { data } = await supabase.from('admin_acessos')
      .select('id,name,login,role,permissions,active,created_at,updated_at')
      .order('created_at', { ascending: true });
    return res.status(200).json({ ok: true, admins: data || [] });
  }
  if (action === 'acessos-create') {
    const { name, login, password, role, permissions, active } = body;
    if (!name || !login || !password) return res.status(400).json({ error: 'Nome, login e senha obrigatórios' });
    const row = {
      name, login: String(login).toLowerCase().trim(),
      password_hash: hashNarrativaPassword(password),
      role: role || 'restrito',
      permissions: (role || 'restrito') === 'restrito' ? (permissions || { panels: [], readOnly: true }) : null,
      active: active !== false,
    };
    const { data, error } = await supabase.from('admin_acessos').insert(row).select('id,name,login,role,active').single();
    if (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Esse login já existe' });
      return res.status(500).json({ error: 'Erro ao criar acesso' });
    }
    return res.status(200).json({ ok: true, admin: data });
  }
  if (action === 'acessos-update') {
    const { id } = body;
    if (!id) return res.status(400).json({ error: 'id obrigatório' });
    const { data: cur } = await supabase.from('admin_acessos').select('login').eq('id', id).single();
    if (!cur) return res.status(404).json({ error: 'Acesso não encontrado' });
    const upd = { updated_at: new Date().toISOString() };
    if (body.name !== undefined)  upd.name  = body.name;
    if (body.login !== undefined) upd.login = String(body.login).toLowerCase().trim();
    if (body.password)            upd.password_hash = hashNarrativaPassword(body.password);
    if (body.role !== undefined) {
      upd.role = body.role;
      upd.permissions = body.role === 'restrito' ? (body.permissions || { panels: [], readOnly: true }) : null;
    } else if (body.permissions !== undefined) {
      upd.permissions = body.permissions;
    }
    if (body.active !== undefined) upd.active = !!body.active;
    // anti-lockout: o master rnadmin não pode ser rebaixado nem desativado
    if (cur.login === 'rnadmin') { delete upd.role; delete upd.permissions; if (upd.active === false) delete upd.active; }
    const { error } = await supabase.from('admin_acessos').update(upd).eq('id', id);
    if (error) { if (error.code === '23505') return res.status(409).json({ error: 'Esse login já existe' }); return res.status(500).json({ error: 'Erro ao atualizar' }); }
    return res.status(200).json({ ok: true });
  }
  if (action === 'acessos-delete') {
    const { id } = body;
    const { data: cur } = await supabase.from('admin_acessos').select('login').eq('id', id).single();
    if (cur && cur.login === 'rnadmin') return res.status(403).json({ error: 'Não é possível excluir o admin master' });
    await supabase.from('admin_acessos').delete().eq('id', id);
    return res.status(200).json({ ok: true });
  }

  // LIST — apenas licenças CenaDrop (exclui nxsaude)
  if (action === 'list' || (req.method === 'GET' && !action)) {
    const { data, error } = await supabase.from('licenses').select('*')
      .or('product.is.null,and(product.neq.nxsaude,product.neq.nx_visit)')
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ licenses: data });
  }

  // CREATE
  if (action === 'create') {
    const key = await generateUniqueKey();
    const { data, error } = await supabase.from('licenses').insert({
      key, email: body.email||null, name: body.name||null, phone: body.phone||null,
      notes: body.notes||null, status: 'active', active: true, source: 'manual', created_at: new Date().toISOString(),
      expires_at: body.expires_at || null
    }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, license: data });
  }

  // TOGGLE
  // 22/09/26: `status` (lido pelo painel) e `active` (lido pelo verify.js da extensão,
  // checado ANTES de status) são 2 campos independentes — esse toggle só escrevia
  // `status`, deixando `active` desincronizado sempre que uma chave desativada pelo
  // webhook da Hotmart (que escreve os 2 juntos) era reativada por aqui. Resultado:
  // painel mostra "Ativa" mas a extensão recusa como "Licença desativada". Mesmo
  // padrão que o `nexus-toggle` já usava certo — replicado aqui.
  if (action === 'toggle') {
    const { data: cur } = await supabase.from('licenses').select('status').eq('key', body.key).single();
    const newStatus = cur?.status === 'active' ? 'inactive' : 'active';
    await supabase.from('licenses').update({ status: newStatus, active: newStatus === 'active' }).eq('key', body.key);
    return res.status(200).json({ ok: true, status: newStatus });
  }

  // REGEN KEY
  if (action === 'regenkey') {
    const newKey = await generateUniqueKey();
    await supabase.from('licenses').update({ key: newKey }).eq('key', body.key);
    return res.status(200).json({ ok: true, newKey });
  }

  // DELETE
  if (action === 'delete') {
    await supabase.from('licenses').delete().eq('key', body.key);
    return res.status(200).json({ ok: true });
  }

  // UPDATE
  if (action === 'update') {
    const updates = {};
    if (body.name     !== undefined) updates.name     = body.name;
    if (body.email    !== undefined) updates.email    = body.email;
    if (body.phone    !== undefined) updates.phone    = body.phone;
    if (body.notes    !== undefined) updates.notes    = body.notes;
    if (body.expires_at !== undefined) updates.expires_at = body.expires_at || null;
    await supabase.from('licenses').update(updates).eq('key', body.key);
    return res.status(200).json({ ok: true });
  }

  // STATS
  if (action === 'stats') {
    const { data } = await supabase.from('licenses').select('status, source')
      .or('product.is.null,and(product.neq.nxsaude,product.neq.nx_visit)');
    const total     = (data||[]).length;
    const active    = (data||[]).filter(l => l.status === 'active').length;
    const inactive  = (data||[]).filter(l => l.status !== 'active').length;
    const hotmart   = (data||[]).filter(l => (l.source||'').startsWith('hotmart')).length;
    const hotmartRN = (data||[]).filter(l => l.source === 'hotmart-RN').length;
    const hotmartMC = (data||[]).filter(l => l.source === 'hotmart-MC').length;
    const hotmartRNSOLO = (data||[]).filter(l => l.source === 'hotmart-RNSOLO').length;
    const manual    = (data||[]).filter(l => l.source === 'manual').length;
    return res.status(200).json({ total, active, inactive, hotmart, hotmartRN, hotmartMC, hotmartRNSOLO, manual });
  }

  // RESEND EMAIL
  if (action === 'resend-email') {
    const { data: lic } = await supabase.from('licenses').select('*').eq('key', body.key).single();
    if (!lic) return res.status(404).json({ error: 'Licença não encontrada' });
    if (!lic.email) return res.status(400).json({ error: 'Licença sem email cadastrado' });
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const firstName = (lic.name || 'Cliente').split(' ')[0];
      await sendEmail(resend, {
        from: 'CenaDrop <contato@cenadrop.com.br>',
        to: lic.email,
        subject: '🔑 Sua chave CenaDrop One',
        html: renderEmail('cenadrop/reenvio-chave', {
          PRIMEIRO_NOME: firstName,
          CHAVE: lic.key,
          LINK_DOWNLOAD: 'https://cenadrop.com.br/download',
        }),
      });
      return res.status(200).json({ ok: true, message: `Email reenviado para ${lic.email}` });
    } catch (err) {
      return res.status(500).json({ error: 'Erro ao enviar email: ' + err.message });
    }
  }

  // ── NARRATIVA IA — PLUGINS (Espelho360 e próximos) — 02/12/26 ─────────────────
  // Chaves em narrativa_plugin_chaves. Escritas (cortesia/revogar/reenviar/trocar) ficam em RESTRICTED_DENIED.
  if (action === 'narrativa-plugins-list') {
    const { data, error } = await supabase.from('narrativa_plugin_chaves')
      .select('id,chave,plugin,email,user_id,origem,transacao,status,validade,criado_em,ativado_em,revogado_em,motivo,aviso_agendado_para')
      .order('criado_em', { ascending: false }).limit(5000);
    if (error) return res.status(500).json({ error: error.message });
    const ids = [...new Set((data || []).map(r => r.user_id).filter(Boolean))];
    const contas = {};
    if (ids.length) {
      const { data: us } = await supabase.from('narrativa_users').select('id,email,name,active,pacote_narrativa').in('id', ids);
      for (const u of us || []) contas[u.id] = u;
    }
    return res.status(200).json({ ok: true, chaves: (data || []).map(r => ({ ...r, conta: r.user_id ? contas[r.user_id] || null : null })) });
  }

  if (action === 'narrativa-plugins-cortesia') {
    const email = String(body.email || '').trim().toLowerCase();
    const meses = Math.min(Math.max(parseInt(body.meses, 10) || 12, 1), 36);
    if (!email.includes('@')) return res.status(400).json({ error: 'E-mail inválido' });
    const { data: conta } = await supabase.from('narrativa_users').select('id').eq('email', email).maybeSingle();
    const agora = new Date();
    const row = {
      chave: await chaveUnica(supabase), plugin: 'espelho360', email, origem: 'cortesia',
      user_id: conta ? conta.id : null, status: conta ? 'ativa' : 'pendente',
      validade: maisMeses(agora, meses).toISOString(), ativado_em: conta ? agora.toISOString() : null,
      motivo: `cortesia por ${currentAdmin.login}`,
    };
    const { data: criada, error } = await supabase.from('narrativa_plugin_chaves').insert(row).select('*').single();
    if (error) return res.status(500).json({ error: error.message });
    if (conta) await recalcularAcesso(supabase, conta.id);
    let email_enviado = null;
    if (body.enviar_email) { try { email_enviado = await enviarEmailChave(supabase, criada); } catch (e) { email_enviado = 'falhou: ' + e.message; } }
    return res.status(200).json({ ok: true, chave: criada.chave, status: criada.status, email_enviado });
  }

  if (action === 'narrativa-plugins-revogar') {
    const { data: r } = await supabase.from('narrativa_plugin_chaves').select('*').eq('id', body.id).single();
    if (!r) return res.status(404).json({ error: 'Chave não encontrada' });
    const motivo = `admin (${currentAdmin.login}): ${String(body.motivo || 'sem motivo').slice(0, 200)}`;
    const { error } = await supabase.from('narrativa_plugin_chaves').update({ status: 'revogada', revogado_em: new Date().toISOString(), motivo }).eq('id', r.id);
    if (error) return res.status(500).json({ error: error.message });
    await cancelarAviso(supabase, r);
    if (r.user_id) await recalcularAcesso(supabase, r.user_id);
    return res.status(200).json({ ok: true });
  }

  if (action === 'narrativa-plugins-reenviar') {
    const { data: r } = await supabase.from('narrativa_plugin_chaves').select('*').eq('id', body.id).single();
    if (!r) return res.status(404).json({ error: 'Chave não encontrada' });
    if (r.status === 'revogada') return res.status(400).json({ error: 'Chave revogada — não reenvio' });
    try { return res.status(200).json({ ok: true, email: await enviarEmailChave(supabase, r) }); }
    catch (e) { return res.status(500).json({ error: 'Falha no envio: ' + e.message }); }
  }

  if (action === 'narrativa-plugins-trocar-conta') {
    const novo = String(body.email || '').trim().toLowerCase();
    if (!novo.includes('@')) return res.status(400).json({ error: 'E-mail inválido' });
    const { data: r } = await supabase.from('narrativa_plugin_chaves').select('*').eq('id', body.id).single();
    if (!r) return res.status(404).json({ error: 'Chave não encontrada' });
    if (r.status === 'revogada') return res.status(400).json({ error: 'Chave revogada — não troco' });
    const { data: conta } = await supabase.from('narrativa_users').select('id').eq('email', novo).maybeSingle();
    const upd = {
      email: novo, user_id: conta ? conta.id : null, status: conta ? 'ativa' : 'pendente',
      ativado_em: conta ? new Date().toISOString() : null,
      motivo: `conta trocada por ${currentAdmin.login}: ${r.email} → ${novo}`,
    };
    const { error } = await supabase.from('narrativa_plugin_chaves').update(upd).eq('id', r.id);
    if (error) return res.status(500).json({ error: error.message });
    if (r.user_id && r.user_id !== upd.user_id) await recalcularAcesso(supabase, r.user_id);   // conta antiga perde o plugin
    if (upd.user_id) await recalcularAcesso(supabase, upd.user_id);                            // conta nova ganha
    return res.status(200).json({ ok: true, status: upd.status });
  }

  // ── NARRATIVA IA — USERS ──────────────────────────────────────
  if (action === 'narrativa-list') {
    let { data, error } = await supabase.from('narrativa_users').select('id,email,name,phone,active,created_at,origin,purchased_at,expires_at').order('created_at', { ascending: false });
    if (error) ({ data, error } = await supabase.from('narrativa_users').select('id,email,name,active,created_at').order('created_at', { ascending: false }));
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ users: data });
  }

  if (action === 'narrativa-create') {
    const { email, name, password, origin, purchased_at, expires_at } = body;
    if (!email || !name || !password) return res.status(400).json({ error: 'Email, nome e senha obrigatórios' });
    const password_hash = hashNarrativaPassword(password);
    const insertData = { email: email.toLowerCase(), name, password_hash, active: true, origin: origin || 'manual' };
    if (purchased_at) insertData.purchased_at = purchased_at;
    if (expires_at)   insertData.expires_at   = expires_at;
    const { data, error } = await supabase.from('narrativa_users').insert(insertData).select('id,email,name,phone,active,created_at,origin,purchased_at,expires_at').single();
    if (error) return res.status(error.code === '23505' ? 409 : 500).json({ error: error.message });
    // Email de boas-vindas
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const firstName = name.split(' ')[0];
      await sendEmail(resend, {
        from: 'Narrativa 360 <contato@cenadrop.com.br>',
        to: email.toLowerCase(),
        subject: '✨ Seu acesso ao Narrativa 360 está pronto',
        html: renderEmail('narrativa/boas-vindas', {
          PRIMEIRO_NOME: firstName,
          EMAIL: email.toLowerCase(),
          SENHA: password,
          LINK_ACESSO: 'https://narrativaia.com.br',
        }),
      });
    } catch (e) { console.error('Email error:', e); }
    return res.status(200).json({ ok: true, user: data });
  }

  if (action === 'narrativa-update') {
    const { id, name, email, password, origin, purchased_at, expires_at } = body;
    if (!id) return res.status(400).json({ error: 'ID obrigatório' });
    const updates = {};
    if (name)         updates.name         = name;
    if (email)        updates.email        = email.toLowerCase();
    if (password)     updates.password_hash = hashNarrativaPassword(password);
    if (origin)       updates.origin       = origin;
    if (purchased_at !== undefined) updates.purchased_at = purchased_at || null;
    if (expires_at   !== undefined) updates.expires_at   = expires_at   || null;
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'Nada para atualizar' });
    const { error } = await supabase.from('narrativa_users').update(updates).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'narrativa-resend') {
    const { id } = body;
    if (!id) return res.status(400).json({ error: 'ID obrigatório' });
    const { data: user, error: fe } = await supabase.from('narrativa_users').select('email,name').eq('id', id).single();
    if (fe || !user) return res.status(404).json({ error: 'Usuário não encontrado' });
    const newPassword = randomBytes(6).toString('hex'); // 12 chars hex
    const password_hash = hashNarrativaPassword(newPassword);
    await supabase.from('narrativa_users').update({ password_hash }).eq('id', id);
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const firstName = user.name.split(' ')[0];
      await sendEmail(resend, {
        from: 'Narrativa 360 <contato@cenadrop.com.br>',
        to: user.email,
        subject: '🔑 Seus novos dados de acesso — Narrativa 360',
        html: renderEmail('narrativa/reenvio-senha', {
          PRIMEIRO_NOME: firstName,
          EMAIL: user.email,
          SENHA: newPassword,
          LINK_ACESSO: 'https://narrativaia.com.br',
        }),
      });
    } catch (e) { console.error('Email error:', e); }
    return res.status(200).json({ ok: true });
  }

  if (action === 'narrativa-toggle') {
    const { id, force } = body;
    let active;
    if (typeof force === 'boolean') {
      active = force;
    } else {
      const { data: cur } = await supabase.from('narrativa_users').select('active').eq('id', id).single();
      active = !cur?.active;
    }
    await supabase.from('narrativa_users').update({ active }).eq('id', id);
    if (!active) {
      const { data: u } = await supabase.from('narrativa_users').select('email, origin').eq('id', id).single();
      if (u?.origin === 'elite') {
        const { data: inv } = await supabase.from('discord_invites')
          .select('discord_user_id').eq('email', u.email)
          .order('created_at', { ascending: false }).limit(1).single();
        if (inv?.discord_user_id) {
          await fetch(`https://discord.com/api/v10/guilds/1508895864540626986/members/${inv.discord_user_id}/roles/1508900115459477535`,
            { method: 'DELETE', headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` } }).catch(() => {});
        }
      }
    }
    return res.status(200).json({ ok: true, active });
  }

  if (action === 'narrativa-delete') {
    await supabase.from('narrativa_users').delete().eq('id', body.id);
    return res.status(200).json({ ok: true });
  }

  if (action === 'narrativa-stats') {
    const now      = new Date();
    const d7       = new Date(now - 7  * 86400000).toISOString();
    const d30      = new Date(now - 30 * 86400000).toISOString();
    const today    = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const { data } = await supabase.from('narrativa_users').select('active, created_at');
    const arr      = data || [];
    const total    = arr.length;
    const active   = arr.filter(u => u.active).length;
    const inactive = total - active;
    const new_today = arr.filter(u => u.created_at >= today).length;
    const new_7d    = arr.filter(u => u.created_at >= d7).length;
    const new_30d   = arr.filter(u => u.created_at >= d30).length;
    return res.status(200).json({ total, active, inactive, new_today, new_7d, new_30d });
  }

  // LOGIN PÚBLICO — usuários do Narrativa IA Studio
  if (action === 'narrativa-login') {
    const { email, password } = body;
    if (!email || !password)
      return res.status(400).json({ error: 'Email e senha obrigatórios' });
    const { data: rows } = await supabase
      .from('narrativa_users')
      .select('id, email, name, password_hash, active')
      .eq('email', email.toLowerCase())
      .limit(1);
    const user = (rows || [])[0];
    if (!user || !user.active || !verifyNarrativaPassword(password, user.password_hash))
      return res.status(401).json({ error: 'Email ou senha incorretos' });
    const NARRATIVA_APP = process.env.NARRATIVA_APP_URL || '';
    return res.status(200).json({ ok: true, name: user.name, redirect: NARRATIVA_APP });
  }

  // ── NEXUS SAÚDE — COMPRADORES ─────────────────────────────
  if (action === 'nexus-list') {
    const { data, error } = await supabase
      .from('licenses')
      .select('key, name, email, phone, status, created_at, notes')
      .eq('product', 'nxsaude')
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ buyers: data });
  }

  if (action === 'nexus-resend') {
    const { key } = body;
    const { data: buyer } = await supabase.from('licenses').select('*').eq('key', key).single();
    if (!buyer) return res.status(404).json({ error: 'Comprador não encontrado' });
    if (!buyer.email) return res.status(400).json({ error: 'Sem email cadastrado' });
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const firstName = (buyer.name || 'Aluno').split(' ')[0];
      const PLATFORM_URL = 'https://nxsaude.app.br';
      const SENHA_PADRAO = 'protocolo45+';
      const WHATSAPP_URL = 'https://chat.whatsapp.com/CtNvcyiWxT6FGS6iv0fmi0?mode=gi_t';
      await sendEmail(resend, {
        from: 'NX Saúde <ola@nxsaude.app.br>',
        to: buyer.email,
        subject: `Seus dados de acesso ao Protocolo de Jejum Após os 45, ${firstName}`,
        html: `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0a1628;font-family:'Segoe UI',Arial,sans-serif;">
<div style="max-width:580px;margin:0 auto;padding:32px 16px;">
<div style="background:#0D1B2A;border:1px solid rgba(20,184,166,.2);border-radius:16px;overflow:hidden;">
<div style="background:linear-gradient(135deg,#0F2A3D,#112236);padding:36px 40px;text-align:center;border-bottom:1px solid rgba(255,255,255,.06);">
  <div style="font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#14B8A6;margin-bottom:10px;">NX SAÚDE</div>
  <div style="font-family:Georgia,serif;font-size:22px;font-weight:700;color:#ffffff;line-height:1.3;">Guia Prático<br><span style="color:#14B8A6;">Protocolo Simples de Jejum Após os 45</span></div>
</div>
<div style="padding:40px;">
  <p style="font-size:18px;font-weight:700;color:#ffffff;margin:0 0 8px;">Olá, ${firstName}. Aqui estão seus dados de acesso.</p>
  <p style="font-size:15px;color:#94A3B8;line-height:1.7;margin:0 0 32px;">Conforme solicitado, seguem suas credenciais de acesso ao programa.</p>
  <div style="background:#112236;border:1px solid rgba(20,184,166,.2);border-radius:12px;padding:28px;margin-bottom:28px;">
    <div style="font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#14B8A6;margin-bottom:16px;">Seus dados de acesso</div>
    <div style="margin-bottom:14px;"><div style="font-size:12px;color:#64748B;margin-bottom:4px;">Plataforma</div><div style="font-size:15px;font-weight:600;color:#E2E8F0;">nxsaude.app.br</div></div>
    <div><div style="font-size:12px;color:#64748B;margin-bottom:4px;">Senha</div>
    <div style="display:inline-block;background:rgba(20,184,166,.12);border:1px solid rgba(20,184,166,.3);border-radius:8px;padding:8px 16px;font-size:17px;font-weight:700;color:#14B8A6;letter-spacing:1px;font-family:'Courier New',monospace;">${SENHA_PADRAO}</div></div>
  </div>
  <div style="text-align:center;margin-bottom:32px;">
    <a href="${PLATFORM_URL}" style="display:inline-block;background:#14B8A6;color:#0D1B2A;text-decoration:none;font-weight:700;font-size:16px;padding:16px 40px;border-radius:10px;">Acessar o Programa</a>
  </div>
  <div style="background:rgba(20,184,166,.06);border:1px solid rgba(20,184,166,.15);border-radius:12px;padding:24px;text-align:center;">
    <div style="font-size:15px;font-weight:700;color:#ffffff;margin-bottom:6px;">💬 Comunidade no WhatsApp</div>
    <a href="${WHATSAPP_URL}" style="display:inline-block;background:rgba(37,211,102,.15);border:1px solid rgba(37,211,102,.35);color:#25D366;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:8px;">Entrar no Grupo</a>
  </div>
</div>
<div style="padding:20px 40px;border-top:1px solid rgba(255,255,255,.06);text-align:center;">
  <p style="font-size:11px;color:#334155;margin:0;">© ${new Date().getFullYear()} NX Saúde · nxsaude.app.br</p>
</div>
</div></div></body></html>`,
      });
      return res.status(200).json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: 'Erro ao enviar: ' + err.message });
    }
  }

  if (action === 'nexus-stats') {
    const { data } = await supabase.from('licenses').select('status').eq('product', 'nxsaude');
    const total    = (data||[]).length;
    const active   = (data||[]).filter(l => l.status === 'active').length;
    const inactive = total - active;
    return res.status(200).json({ total, active, inactive });
  }

  if (action === 'nexus-toggle') {
    const { key } = body;
    const { data: cur } = await supabase.from('licenses').select('status').eq('key', key).single();
    const newStatus = cur?.status === 'active' ? 'inactive' : 'active';
    await supabase.from('licenses').update({ status: newStatus, active: newStatus === 'active' }).eq('key', key);
    return res.status(200).json({ ok: true, status: newStatus });
  }

  // CADERNO DO SEU ZÉ — devolve os acessos e o log da Hotmart do banco do app.
  // Só leitura. As contas (vendas, bumps, ativação, reembolso) são feitas no painel,
  // porque a base é pequena e assim o filtro de período/testes não volta ao servidor.
  if (action === 'caderno-dados') {
    const db = cadernoDb();
    if (!db) return res.status(200).json({ configurado: false });
    const desdeVisitas = new Date(Date.now() - 365 * 864e5).toISOString();
    const [ac, ev, vi, mr, mt] = await Promise.all([
      db.from('acessos')
        // codigo_hash fica de fora: é o código de login do comprador.
        .select('*')
        .order('criado_em', { ascending: false })
        .limit(5000),
      db.from('eventos_hotmart')
        .select('id, evento, transacao, email, produto, recebido_em')
        .order('recebido_em', { ascending: false })
        .limit(2000),
      // Medição por vídeo (?v= nos links). Tabela criada na migração 005; se ainda não existir, segue sem.
      db.from('visitas').select('video, pagina, criado_em').gte('criado_em', desdeVisitas).order('criado_em', { ascending: false }).limit(50000),
      // Teste do Mapa: SÓ o Orixá e a data — nunca o e-mail nem as respostas (dado sensível). Tabelas podem não existir ainda.
      db.from('mapa_resultados').select('principal, dupla, tambem, criado_em').limit(20000),
      db.from('mapa_trava').select('principal, dupla, criado_em').limit(20000),
    ]);
    if (ac.error) return res.status(500).json({ error: 'Banco do Caderno: ' + ac.error.message });
    if (ev.error) return res.status(500).json({ error: 'Banco do Caderno: ' + ev.error.message });
    // codigo_hash fica de fora: é o código de login do comprador (o select('*') pega as colunas novas, como origem).
    // progresso (jsonb) não sai inteiro: vira só "quantas noites a pessoa fez" (soma das listas *noites, inclusive as com prefixo do caderno).
    const noitesFeitas = (p) => { let n = 0; if (p && typeof p === 'object') for (const [k, v] of Object.entries(p)) if (/noites$/.test(k) && Array.isArray(v)) n += v.length; return n; };
    const acessos = (ac.data || []).map(({ codigo_hash, progresso, tentativas_login, ...resto }) => ({ ...resto, prog_noites: noitesFeitas(progresso) }));
    return res.status(200).json({
      configurado: true, acessos, eventos: ev.data || [], visitas: vi.error ? [] : (vi.data || []),
      mapa_resultados: mr.error ? [] : (mr.data || []), mapa_trava: mt.error ? [] : (mt.data || []),
      lido_em: new Date().toISOString(),
    });
  }

  // NEXUS VISITS — cliques na página de vendas por vídeo
  if (action === 'nexus-visits') {
    const days  = Math.min(parseInt(body.days || '30', 10), 365);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('licenses')
      .select('source, created_at')
      .eq('product', 'nx_visit')
      .gte('created_at', since)
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    const total    = (data || []).length;
    const byVideo  = {};
    for (const row of (data || [])) byVideo[row.source] = (byVideo[row.source] || 0) + 1;
    const breakdown = Object.entries(byVideo)
      .map(([video, count]) => ({ video, count }))
      .sort((a, b) => b.count - a.count);
    return res.status(200).json({ total, breakdown });
  }

  // MONITOR — uso dos serviços de infraestrutura
  // ── MONITOR — consumo e saúde das ferramentas do dev (reescrito 21/10/26) ──
  // Tudo REAL (antes: tamanho do banco = linhas × 2 KB, e-mails estimados por cadastro, limites inventados).
  // Cada fonte falha sozinha: devolve { ok:false, erro } e o card mostra o motivo, sem derrubar os outros.
  if (action === 'monitor') {
    const fonte = async (fn) => { try { return { ok: true, ...(await fn()) }; } catch (e) { return { ok: false, erro: String(e.message || e).slice(0, 200) }; } };
    const VTEAM = process.env.VERCEL_TEAM_ID, VTOK = process.env.VERCEL_TOKEN;
    const vget = async (path) => {
      const r = await fetch(`https://api.vercel.com${path}${path.includes('?') ? '&' : '?'}teamId=${VTEAM}`, { headers: { Authorization: `Bearer ${VTOK}` } });
      if (!r.ok) throw new Error(`Vercel ${r.status} em ${path.split('?')[0]}`);
      return r;
    };

    const [vercel, deploys, supa, github, servicos] = await Promise.all([
      // Vercel: /v1/billing/charges (FOCUS jsonl, o mesmo do `vercel usage`). O /v1/usage recusa qualquer intervalo.
      // Ciclo de cobrança = billing.period do time (dia 30 → dia 30), não o mês do calendário.
      fonte(async () => {
        const team = await (await vget(`/v1/teams/${VTEAM}`)).json();
        const per = team.billing?.period || {};
        const iso = (ms) => new Date(ms).toISOString();
        const txt = await (await vget(`/v1/billing/charges?from=${encodeURIComponent(iso(per.start))}&to=${encodeURIComponent(new Date().toISOString())}`)).text();
        const soma = {}, porProj = {};
        let excedente = 0;
        for (const l of txt.split('\n')) {
          if (!l.trim()) continue;
          const c = JSON.parse(l);
          const q = Number(c.ConsumedQuantity) || 0;
          soma[c.ServiceName] = (soma[c.ServiceName] || 0) + q;
          if (c.ServiceName === 'Fast Data Transfer') {
            const p = c.Tags?.ProjectName || '(sem projeto)';
            porProj[p] = (porProj[p] || 0) + q;
          }
          if (c.ServiceName !== 'Pro') excedente += Number(c.BilledCost) || 0;
        }
        return {
          plano: team.billing?.plan || '?', cicloIni: iso(per.start), cicloFim: iso(per.end),
          fdtGB: soma['Fast Data Transfer'] || 0, fdtLimiteGB: 1000,
          fotGB: soma['Fast Origin Transfer'] || 0,
          invocacoes: soma['Function Invocations'] || 0,
          requisicoes: soma['CDN Requests'] || 0,
          buildMin: soma['Build CPU Minutes'] || 0,
          cpuHoras: soma['Fluid Active CPU'] || 0,
          excedenteUSD: excedente,
          porProjeto: Object.entries(porProj).map(([nome, gb]) => ({ nome, gb })).sort((a, b) => b.gb - a.gb).slice(0, 8),
        };
      }),
      // Deploys do ciclo (paginado — antes contava só os 100 primeiros)
      fonte(async () => {
        const team = await (await vget(`/v1/teams/${VTEAM}`)).json();
        const desde = team.billing?.period?.start || Date.now() - 30 * 864e5;
        const porProj = {}; let total = 0, falhos = 0, ate = null;
        for (let i = 0; i < 30; i++) {
          const d = await (await vget(`/v6/deployments?limit=100&since=${desde}${ate ? `&until=${ate}` : ''}`)).json();
          for (const x of d.deployments || []) {
            total++; if (x.state === 'ERROR') falhos++;
            porProj[x.name] = (porProj[x.name] || 0) + 1;
          }
          ate = d.pagination?.next; if (!ate) break;
        }
        return { total, falhos, porProjeto: Object.entries(porProj).map(([nome, n]) => ({ nome, n })).sort((a, b) => b.n - a.n).slice(0, 6) };
      }),
      // Supabase: função public.monitor_dados() (só service_role) — tamanho real + e-mails do email_eventos
      fonte(async () => {
        const { data, error } = await supabase.rpc('monitor_dados');
        if (error) throw new Error(error.message);
        return data;
      }),
      // GitHub: repos do dono, tamanho no GitHub (compactado) + último envio
      fonte(async () => {
        const r = await fetch('https://api.github.com/user/repos?per_page=100&affiliation=owner&sort=pushed', {
          headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'rayner-admin' } });
        if (!r.ok) throw new Error(`GitHub ${r.status}`);
        const repos = await r.json();
        return { repos: repos.map(x => ({ nome: x.name, mb: x.size / 1024, privado: x.private, push: x.pushed_at }))
          .sort((a, b) => b.mb - a.mb).slice(0, 8), limiteAlertaMB: 700 };
      }),
      // Sites e bots no ar (status + tempo de resposta)
      fonte(async () => {
        const alvos = [
          ['Narrativa IA', 'https://narrativaia.com.br'],
          ['CenaDrop /planos', 'https://cenadrop.com.br/planos'],
          ['Admin', 'https://raynern.com.br/admin/'],
          ['Caderno Ori', 'https://oriforcadosorixas.com.br'],
          ['Downloads do Elo', 'https://elo-ia-downloads.vercel.app/'],
          ['Bots Discord (Railway)', 'https://rayner-admin-production.up.railway.app/saude'],
        ];
        const lista = await Promise.all(alvos.map(async ([nome, url]) => {
          const t0 = Date.now();
          try {
            const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
            return { nome, url, status: r.status, ms: Date.now() - t0 };
          } catch (e) { return { nome, url, status: 0, ms: Date.now() - t0, erro: e.name === 'TimeoutError' ? 'sem resposta em 8s' : e.message }; }
        }));
        return { lista };
      }),
    ]);

    return res.status(200).json({ geradoEm: new Date().toISOString(), vercel, deploys, supabase: supa, github, servicos });
  }

  // ── ACADEMY ELITE WAITLIST ────────────────────
  if (action === 'academy-stats') {
    const todayIso = new Date(new Date().setHours(0,0,0,0)).toISOString();
    const weekIso  = new Date(Date.now() - 7*24*60*60*1000).toISOString();
    const [total, today, week] = await Promise.all([
      supabase.from('academyelite_waitlist').select('*', { count: 'exact', head: true }),
      supabase.from('academyelite_waitlist').select('*', { count: 'exact', head: true }).gte('created_at', todayIso),
      supabase.from('academyelite_waitlist').select('*', { count: 'exact', head: true }).gte('created_at', weekIso),
    ]);
    return res.status(200).json({ total: total.count || 0, today: today.count || 0, week: week.count || 0 });
  }

  if (action === 'academy-list') {
    const { data, error } = await supabase
      .from('academyelite_waitlist')
      .select('id, nome, email, whatsapp, created_at')
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ waitlist: data || [] });
  }

  if (action === 'academy-delete') {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'ID obrigatório' });
    const { error } = await supabase.from('academyelite_waitlist').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'academy-update-status') {
    const { id, status } = req.body;
    const valid = ['em_analise', 'selecionado', 'descartado'];
    if (!id || !valid.includes(status)) return res.status(400).json({ error: 'Dados inválidos' });
    const { error } = await supabase.from('academyelite_waitlist').update({ status }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  // ── EDA MEMBERS — lista de compradores (discord_invites) ──────
  if (action === 'eda-members-list') {
    const { data, error } = await supabase
      .from('discord_invites')
      .select('id, email, name, invite_code, discord_user_id, used, revoked, revoked_reason, hotmart_order, created_at')
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });

    const members = data || [];
    if (!members.length) return res.status(200).json({ members });

    // Enriquecer com dados de licença (CenaDrop) e Narrativa IA por email
    const emails = [...new Set(members.map(m => m.email).filter(Boolean))];
    const [licData, narData, phoneData] = await Promise.all([
      supabase.from('licenses').select('email, key, status, expires_at').in('email', emails).eq('source', 'hotmart-EDA'),
      supabase.from('narrativa_users').select('email, active, expires_at').in('email', emails).eq('origin', 'elite'),
      // WhatsApp: pega de QUALQUER licença do email (compra CenaDrop avulsa também serve)
      supabase.from('licenses').select('email, phone').in('email', emails).not('phone', 'is', null),
    ]);
    const licMap = {};
    for (const l of (licData.data || [])) licMap[l.email] = l;
    const narMap = {};
    for (const n of (narData.data || [])) narMap[n.email] = n;
    const phoneMap = {};
    for (const p of (phoneData.data || [])) if (p.phone && !phoneMap[p.email]) phoneMap[p.email] = p.phone;

    const enriched = members.map(m => ({
      ...m,
      license:  licMap[m.email]  || null,
      narrativa: narMap[m.email] || null,
      phone: phoneMap[m.email] || null,
    }));

    return res.status(200).json({ members: enriched });
  }

  // ── EDA RESEND INVITE — gera novo convite e reenvia email ─────
  if (action === 'eda-resend-invite') {
    const { email, name } = body;
    if (!email) return res.status(400).json({ error: 'email obrigatório' });

    const WELCOME_CHANNEL_EDA = '1508898202294816778';
    const firstName = (name || email).split(' ')[0];

    const inviteRes = await fetch(
      `https://discord.com/api/v10/channels/${WELCOME_CHANNEL_EDA}/invites`,
      {
        method: 'POST',
        headers: {
          Authorization:  `Bot ${process.env.DISCORD_BOT_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ max_uses: 1, max_age: 86400, unique: true }),
      }
    );
    const invite = await inviteRes.json();
    if (!invite.code) return res.status(500).json({ error: 'Discord não retornou código' });
    const inviteUrl = `https://discord.gg/${invite.code}`;

    await supabase.from('discord_invites').insert({
      email: email.toLowerCase(),
      name:  name || '',
      invite_code:   invite.code,
      hotmart_order: 'resend-manual',
      used:    false,
      revoked: false,
    });

    // O convite já está gravado. Se o e-mail falhar, devolve o link mesmo
    // assim — assim dá para enviar na mão em vez de perder o convite.
    const resend = new Resend(process.env.RESEND_API_KEY);
    try {
      await sendEmail(resend, {
        from:    'Elite Dark Academy <noreply@raynern.com.br>',
        to:      email.toLowerCase(),
        subject: '💬 Novo convite para o Discord EDA',
        html: renderEmail('eda/reenvio-discord', {
          PRIMEIRO_NOME: firstName,
          LINK_DISCORD: inviteUrl,
        }),
      });
    } catch (e) {
      console.error('❌ [eda-resend-invite]', e.message);
      return res.status(200).json({
        ok: true, inviteUrl, emailFalhou: true,
        aviso: `Convite criado, mas o e-mail não saiu (${e.message}). Envie o link manualmente.`,
      });
    }

    return res.status(200).json({ ok: true, inviteUrl });
  }

  // ── EDA REVOKE ────────────────────────────────────────────────
  if (action === 'eda-revoke') {
    const { email } = body;
    if (!email) return res.status(400).json({ error: 'email obrigatório' });
    const { data: inv } = await supabase.from('discord_invites')
      .select('discord_user_id').eq('email', email.toLowerCase())
      .order('created_at', { ascending: false }).limit(1).single();
    if (inv?.discord_user_id) {
      await fetch(`https://discord.com/api/v10/guilds/1508895864540626986/members/${inv.discord_user_id}/roles/1508900115459477535`,
        { method: 'DELETE', headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` } }).catch(() => {});
    }
    await supabase.from('discord_invites').update({ revoked: true, revoked_reason: 'admin' }).eq('email', email.toLowerCase());
    await supabase.from('licenses').update({ status: 'inactive' }).eq('email', email.toLowerCase()).eq('source', 'hotmart-EDA');
    // 01/12/26 (Espelho360): desliga só o pacote do Narrativa — com plugin em dia a conta segue "só plugins".
    const { data: contasNar } = await supabase.from('narrativa_users').update({ pacote_narrativa: false }).eq('email', email.toLowerCase()).select('id');
    for (const { id } of contasNar || []) await recalcularAcesso(supabase, id);
    return res.status(200).json({ ok: true });
  }

  // ── EDA REACTIVATE ────────────────────────────────────────────
  if (action === 'eda-reactivate') {
    const { email } = body;
    if (!email) return res.status(400).json({ error: 'email obrigatório' });
    await supabase.from('discord_invites').update({ revoked: false, revoked_reason: null }).eq('email', email.toLowerCase());
    await supabase.from('licenses').update({ status: 'active' }).eq('email', email.toLowerCase()).eq('source', 'hotmart-EDA');
    await supabase.from('narrativa_users').update({ active: true, pacote_narrativa: true }).eq('email', email.toLowerCase());

    // Restaura cargo Discord se o usuário ainda estiver no servidor
    const { data: inv } = await supabase.from('discord_invites')
      .select('discord_user_id').eq('email', email.toLowerCase())
      .not('discord_user_id', 'is', null)
      .order('created_at', { ascending: false }).limit(1).single();
    if (inv?.discord_user_id) {
      await fetch(`https://discord.com/api/v10/guilds/1508895864540626986/members/${inv.discord_user_id}/roles/1508900115459477535`,
        { method: 'PUT', headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}` } }).catch(() => {});
    }
    return res.status(200).json({ ok: true });
  }

  // ── EDA DELETE ────────────────────────────────────────────────
  if (action === 'eda-delete') {
    const { email } = body;
    if (!email) return res.status(400).json({ error: 'email obrigatório' });
    await supabase.from('discord_invites').delete().eq('email', email.toLowerCase());
    return res.status(200).json({ ok: true });
  }

  // ── EDA ADD MANUAL — replica fluxo completo de aprovação ──────
  if (action === 'eda-add-manual') {
    const { nome, email, expires_at } = body;
    if (!email || !nome) return res.status(400).json({ error: 'nome e email obrigatórios' });

    const emailLow    = email.toLowerCase().trim();
    const name        = nome.trim();
    const firstName   = name.split(' ')[0];
    const purchasedAt = new Date().toISOString();
    const expiresAt   = expires_at
      ? new Date(expires_at).toISOString()
      : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

    const WELCOME_CHANNEL_EDA = '1508898202294816778';
    const GUILD_ID_EDA        = '1508895864540626986';
    const ROLE_ID_EDA         = '1508900115459477535';

    const results = { discord: null, cenadrop: null, narrativa: null };
    const errors  = [];

    // 1. Discord — convite único
    try {
      const inviteRes = await fetch(
        `https://discord.com/api/v10/channels/${WELCOME_CHANNEL_EDA}/invites`,
        {
          method: 'POST',
          headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ max_uses: 1, max_age: 604800, unique: true }),
        }
      );
      const invite = await inviteRes.json();
      if (!invite.code) throw new Error('Discord não retornou código de convite');

      await supabase.from('discord_invites').insert({
        email:         emailLow,
        name,
        invite_code:   invite.code,
        hotmart_order: 'manual-admin',
        used:          false,
        revoked:       false,
      });
      results.discord = `https://discord.gg/${invite.code}`;
    } catch (err) {
      errors.push({ service: 'discord', error: err.message });
    }

    // 2. CenaDrop — chave de licença
    try {
      const { data: existing } = await supabase
        .from('licenses').select('key, status')
        .eq('email', emailLow).eq('source', 'hotmart-EDA')
        .order('created_at', { ascending: false }).limit(1).single();

      if (existing) {
        if (existing.status !== 'active') {
          await supabase.from('licenses').update({ status: 'active', expires_at: expiresAt }).eq('key', existing.key);
        }
        results.cenadrop = existing.key;
      } else {
        const key = await generateUniqueKey();
        await supabase.from('licenses').insert({
          key, email: emailLow, name, status: 'active',
          source: 'hotmart-EDA',
          notes:  `Elite Dark Academy — adicionado manualmente pelo admin`,
          created_at: purchasedAt,
          expires_at: expiresAt,
        });
        results.cenadrop = key;
      }
    } catch (err) {
      errors.push({ service: 'cenadrop', error: err.message });
    }

    // 3. Narrativa IA — conta
    let narrativaPassword = null;
    try {
      const { data: existing } = await supabase
        .from('narrativa_users').select('id, active')
        .eq('email', emailLow).single();

      if (existing) {
        if (!existing.active) {
          await supabase.from('narrativa_users').update({ active: true, expires_at: expiresAt }).eq('id', existing.id);
        }
        results.narrativa = { existing: true };
      } else {
        narrativaPassword = randomBytes(6).toString('hex');
        const password_hash = hashNarrativaPassword(narrativaPassword);
        await supabase.from('narrativa_users').insert({
          email: emailLow, name, password_hash,
          active: true, origin: 'elite',
          purchased_at: purchasedAt,
          expires_at:   expiresAt,
        });
        results.narrativa = { password: narrativaPassword };
      }
    } catch (err) {
      errors.push({ service: 'narrativa', error: err.message });
    }

    // 4. Email premium de boas-vindas
    try {
      const resend = new Resend(process.env.RESEND_API_KEY);
      await sendEmail(resend, {
        from:    'Elite Dark Academy <noreply@raynern.com.br>',
        to:      emailLow,
        subject: `👑 Bem-vindo ao Elite Dark Academy, ${firstName}. Seus acessos estão aqui.`,
        html: renderEmail('eda/boas-vindas', {
          PRIMEIRO_NOME:          firstName,
          LINK_DISCORD:           results.discord || '#',
          CHAVE_CENADROP:         results.cenadrop || 'Erro ao gerar — contate o suporte',
          LINK_DOWNLOAD_CENADROP: 'https://cenadrop.com.br/download',
          EMAIL_NARRATIVA:        emailLow,
          SENHA_NARRATIVA:        narrativaPassword || 'use sua senha atual',
          LINK_NARRATIVA:         'https://narrativaia.com.br',
        }),
      });
    } catch (err) {
      errors.push({ service: 'email', error: err.message });
    }

    return res.status(200).json({ ok: true, results, errors });
  }

  // ── ACADEMY ELITE — FUNIL ANALYTICS ──────────────────────────
  if (action === 'academy-funnel-stats') {
    const { data } = await supabase
      .from('academyelite_funnel_events')
      .select('event, session_id');
    const rows = data || [];
    const uniq = evt => new Set(rows.filter(r => r.event === evt).map(r => r.session_id)).size;
    return res.status(200).json({
      visits:       uniq('funnel_start'),
      step1:        uniq('step_complete'),
      qualified:    uniq('qualified'),
      disqualified: uniq('disqualified'),
      formView:     uniq('form_view'),
      leads:        uniq('lead_captured'),
      whatsapp:     uniq('whatsapp_click'),
    });
  }

  // BLAST RECIPIENTS COUNT — conta por filtro
  // 30/09/26: o card de blast do CenaDrop mandava o assunto CRU ("{{VERSAO}}" literal),
  // repetia e-mail de quem tem 2+ licenças (29 pessoas na base) e enviava 1 por vez
  // (227 envios ≈ 90 s — risco de a função cair no meio). Agora: variáveis no assunto,
  // 1 e-mail por endereço (sem as chaves-lixo @example.com do teste da Hotmart) e batch de 100.
  const blastVars = (texto, vars = {}) => String(texto || '').replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (vars[k] ?? m));
  async function blastDestinatarios(recipients) {
    let q = supabase.from('licenses').select('email, name, status')
      .or('product.is.null,and(product.neq.nxsaude,product.neq.nx_visit)')
      .not('email', 'is', null).limit(10000);
    if (recipients === 'active')   q = q.eq('status', 'active');
    if (recipients === 'inactive') q = q.neq('status', 'active');
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const vistos = new Map();
    for (const l of data || []) {
      const e = String(l.email || '').trim().toLowerCase();
      if (!e.includes('@') || e.endsWith('@example.com')) continue;
      if (!vistos.has(e)) vistos.set(e, { email: e, name: l.name });
    }
    return { lista: [...vistos.values()], licencas: (data || []).length };
  }

  // DIAGNÓSTICOS DO CENADROP — lista (sem as linhas) e um aberto (com as linhas). Painel 'cenadrop'.
  if (action === 'diag-list') {
    let q = supabase.from('cenadrop_diagnosticos')
      .select('id,codigo,criado,tipo,chave,email,nome,versao,plataforma,erros,resumo,n_linhas,mensagem,desfecho')
      .order('criado', { ascending: false }).limit(300);
    if (body.tipo === 'botao' || body.tipo === 'auto') q = q.eq('tipo', body.tipo);
    if (body.plataforma) q = q.eq('plataforma', String(body.plataforma));
    const busca = String(body.busca || '').trim();
    if (busca) q = q.or(`codigo.ilike.%${busca.replace(/[,()%]/g, '')}%,chave.ilike.%${busca.replace(/[,()%]/g, '')}%,email.ilike.%${busca.replace(/[,()%]/g, '')}%`);
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, itens: data || [] });
  }
  // 11/11/26 — diagnósticos do CenaDrop MULTI (tabela própria; aba "🩺 Multi" no painel CenaDrop)
  if (action === 'mdiag-list') {
    let q = supabase.from('multi_diagnosticos').select('id,codigo,criado,chave,email,nome,versao,plataforma,sistema,resumo,n_linhas,mensagem,status')
      .order('criado', { ascending: false }).limit(300);
    const busca = String(body.busca || '').trim().replace(/[,()%]/g, '');
    if (busca) q = q.or(`codigo.ilike.%${busca}%,chave.ilike.%${busca}%,email.ilike.%${busca}%`);
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, itens: data || [] });
  }
  if (action === 'mdiag-get') {
    const { data, error } = await supabase.from('multi_diagnosticos').select('*').eq('id', String(body.id || '')).maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, item: data });
  }
  if (action === 'diag-get') {
    const { data, error } = await supabase.from('cenadrop_diagnosticos').select('*').eq('id', String(body.id || '')).maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, item: data });
  }

  if (action === 'blast-count') {
    const { recipients = 'all' } = body;
    try {
      const { lista, licencas } = await blastDestinatarios(recipients);
      return res.status(200).json({ ok: true, count: lista.length, licencas });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // EMAIL TEMPLATES — retorna manifest (filtrado por product se informado)
  if (action === 'email-templates') {
    try {
      const manifestPath = path.join(process.cwd(), 'emails', 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const product = body.product;
      const filtered = product ? manifest.filter(t => t.product === product) : manifest;
      return res.status(200).json({ ok: true, templates: filtered });
    } catch (e) {
      return res.status(500).json({ error: 'Erro ao ler manifest: ' + e.message });
    }
  }

  // BLAST TEST — envia para um único email
  if (action === 'blast-test') {
    const { template: templateId, testEmail, vars: templateVars = {} } = body;
    if (!templateId || !testEmail) return res.status(400).json({ error: 'template e testEmail obrigatórios' });
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      const tpl = manifest.find(t => t.id === templateId);
      if (!tpl) return res.status(404).json({ error: 'Template não encontrado' });
      const html = renderEmail(templateId, { PRIMEIRO_NOME: 'Você', ...templateVars });
      const resend = new Resend(process.env.RESEND_API_KEY);
      await sendEmail(resend, { from: tpl.from, to: testEmail, subject: blastVars(tpl.subject, templateVars), html });
      return res.status(200).json({ ok: true, sent: 1 });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  }

  // BLAST CENADROP — disparo em massa
  if (action === 'blast-cenadrop') {
    const { template: templateId, recipients = 'active', vars: templateVars = {} } = body;
    if (!templateId) return res.status(400).json({ error: 'template obrigatório' });

    let tpl;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      tpl = manifest.find(t => t.id === templateId);
      if (!tpl) return res.status(404).json({ error: 'Template não encontrado' });
    } catch (e) {
      return res.status(500).json({ error: 'Erro ao carregar manifest: ' + e.message });
    }

    let lista, licencas;
    try { ({ lista, licencas } = await blastDestinatarios(recipients)); }
    catch (e) { return res.status(500).json({ error: e.message }); }

    const resend = new Resend(process.env.RESEND_API_KEY);
    const subject = blastVars(tpl.subject, templateVars);
    let sent = 0, failed = 0;
    const errors = [];
    for (let k = 0; k < lista.length; k += 100) {
      const lote = lista.slice(k, k + 100);
      try {
        const r = await resend.batch.send(lote.map(l => ({
          from: tpl.from, to: l.email, subject,
          html: renderEmail(templateId, { PRIMEIRO_NOME: (l.name || 'Aluno').split(' ')[0], ...templateVars }),
        })));
        if (r?.error) throw new Error(r.error.message || JSON.stringify(r.error));
        sent += lote.length;
      } catch (err) {
        failed += lote.length;
        errors.push({ lote: k / 100 + 1, emails: lote.length, error: err.message });
      }
    }

    return res.status(200).json({ ok: true, sent, failed, skipped: licencas - lista.length, total: lista.length, licencas, errors });
  }

  // BLAST NARRATIVA — contagem de destinatários
  if (action === 'blast-narrativa-count') {
    const { recipients = 'all' } = body;
    let query = supabase.from('narrativa_users').select('email, active', { count: 'exact' }).not('email', 'is', null);
    if (recipients === 'active')   query = query.eq('active', true);
    if (recipients === 'inactive') query = query.eq('active', false);
    const { count, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, count });
  }

  // BLAST NARRATIVA — disparo em massa para usuários do Narrativa IA
  if (action === 'blast-narrativa') {
    const { template: templateId, recipients = 'active', testEmail, vars: templateVars = {} } = body;
    if (!templateId) return res.status(400).json({ error: 'template obrigatório' });

    let query = supabase.from('narrativa_users').select('email, name, active').not('email', 'is', null);
    if (recipients === 'active')   query = query.eq('active', true);
    if (recipients === 'inactive') query = query.eq('active', false);
    const { data: users, error } = await query;
    if (error) return res.status(500).json({ error: error.message });

    let tpl;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      tpl = manifest.find(t => t.id === templateId);
      if (!tpl) return res.status(404).json({ error: 'Template não encontrado' });
    } catch (e) {
      return res.status(500).json({ error: 'Erro ao carregar template: ' + e.message });
    }

    let targets;
    if (testEmail) {
      const { data: testUser } = await supabase.from('narrativa_users')
        .select('email, name').eq('email', testEmail.toLowerCase()).single();
      targets = [{ email: testEmail, name: testUser?.name || 'Usuário' }];
    } else {
      targets = users;
    }

    const resend = new Resend(process.env.RESEND_API_KEY);
    let sent = 0, failed = 0, skipped = 0;

    for (const u of targets) {
      if (!u.email || !u.email.includes('@')) { skipped++; continue; }
      const firstName = (u.name || 'Usuário').split(' ')[0];
      const html = renderEmail(templateId, {
        PRIMEIRO_NOME: firstName,
        EMAIL:         u.email,
        SENHA:         '••••••••',
        ...templateVars,
      });
      try {
        await sendEmail(resend, { from: tpl.from, to: u.email, subject: tpl.subject, html });
        sent++;
        await new Promise(r => setTimeout(r, 120));
      } catch (err) {
        failed++;
      }
    }
    return res.status(200).json({ ok: true, sent, failed, skipped, total: targets.length });
  }

  // BLAST EDA — contagem de destinatários
  if (action === 'blast-eda-count') {
    const { recipients = 'active' } = body;
    let query = supabase.from('discord_invites').select('email', { count: 'exact' }).not('email', 'is', null);
    if (recipients === 'active')  query = query.eq('revoked', false);
    if (recipients === 'revoked') query = query.eq('revoked', true);
    const { count, error } = await query;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, count });
  }

  // BLAST EDA — disparo em massa para membros EDA
  if (action === 'blast-eda') {
    const { template: templateId, recipients = 'active', vars: templateVars = {}, testEmail } = body;
    if (!templateId) return res.status(400).json({ error: 'template obrigatório' });

    let query = supabase.from('discord_invites').select('email, name').not('email', 'is', null);
    if (recipients === 'active')  query = query.eq('revoked', false);
    if (recipients === 'revoked') query = query.eq('revoked', true);
    const { data: members, error } = await query;
    if (error) return res.status(500).json({ error: error.message });

    let targets;
    if (testEmail) {
      const { data: testMember } = await supabase.from('discord_invites')
        .select('email, name').eq('email', testEmail.toLowerCase()).single();
      targets = [{ email: testEmail, name: testMember?.name || 'Aluno' }];
    } else {
      targets = members;
    }

    let tpl;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      tpl = manifest.find(t => t.id === templateId);
      if (!tpl) return res.status(404).json({ error: 'Template não encontrado' });
    } catch (e) {
      return res.status(500).json({ error: 'Erro ao carregar manifest: ' + e.message });
    }

    const resend = new Resend(process.env.RESEND_API_KEY);
    let sent = 0, failed = 0, skipped = 0;

    for (const m of targets) {
      if (!m.email || !m.email.includes('@')) { skipped++; continue; }
      const firstNameEda = (m.name || 'Aluno').split(' ')[0];
      try {
        const html = renderEmail(templateId, { PRIMEIRO_NOME: firstNameEda, ...templateVars });
        const subject = tpl.subject
          .replace(/\{\{DATA_ENCONTRO\}\}/g, () => templateVars.DATA_ENCONTRO || '')
          .replace(/\{\{HORA_ENCONTRO\}\}/g, () => templateVars.HORA_ENCONTRO || '');
        await sendEmail(resend, { from: tpl.from, to: m.email, subject, html });
        sent++;
        await new Promise(r => setTimeout(r, 120));
      } catch (err) {
        failed++;
      }
    }
    return res.status(200).json({ ok: true, sent, failed, skipped, total: targets.length });
  }


  // ══ CONTATOS — base unificada para decidir disparos ═══════════════════════
  // Junta compradores (licenses/narrativa), alunos da plataforma e leads do
  // funil numa tabela só. Os filtros abaixo são combináveis: cada um estreita
  // o público, e o total volta na resposta para o painel mostrar antes de enviar.
  function filtrarContatos(q, f = {}) {
    if (f.relacao === 'cliente') q = q.eq('cliente', true);
    if (f.relacao === 'aluno')   q = q.eq('aluno', true).eq('cliente', false);
    if (f.relacao === 'lead')    q = q.eq('lead', true).eq('cliente', false);
    if (f.produto)      q = q.contains('produtos', [f.produto]);
    if (f.engajamento)  q = q.eq('engajamento', f.engajamento);
    if (f.origem)       q = q.contains('origens', [f.origem]);
    if (f.contatavel === true)  q = q.eq('contatavel', true);
    if (f.contatavel === false) q = q.eq('contatavel', false);
    if (f.tag) q = q.contains('tags', [f.tag]);
    if (f.busca) q = q.or(`email.ilike.%${f.busca}%,nome.ilike.%${f.busca}%`);
    return q;
  }

  if (action === 'contatos-stats') {
    // Uma chamada só. Antes eram 11 counts em paralelo (~0,9s); a função
    // contatos_stats() faz tudo num SELECT com FILTER (~0,15s).
    const { data, error } = await supabase.rpc('contatos_stats');
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json(data || {});
  }

  if (action === 'contatos-tags') {
    const { data, error } = await supabase.rpc('contatos_tags');
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ tags: data || [] });
  }

  if (action === 'contatos-list') {
    // A tabela mostra 300 linhas — não faz sentido trazer 3.000 (327 KB) só
    // para descartar. O TOTAL do público vem do count exato, que é barato.
    const f = body.filtros || {};
    const limite = Math.min(Number(body.limite) || 300, 1000);
    let q = supabase.from('contatos')
      .select('id, email, nome, cliente, produtos, aluno, progresso, engajamento, lead, origens, contatavel', { count: 'exact' });
    q = filtrarContatos(q, f).order('cliente', { ascending: false }).order('engajamento').limit(limite);
    const { data, error, count } = await q;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ contatos: data || [], total: count || 0, exibindo: (data || []).length });
  }

  if (action === 'contatos-export') {
    // Só no clique de exportar. Aqui sim vale trazer tudo e com as colunas
    // extras (whatsapp, entrou_em) que a tabela não exibe.
    const f = body.filtros || {};
    let q = supabase.from('contatos')
      .select('email, nome, whatsapp, cliente, aluno, lead, produtos, engajamento, progresso, origens, contatavel, entrou_em');
    q = filtrarContatos(q, f).order('cliente', { ascending: false }).limit(5000);
    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ contatos: data || [] });
  }

  // ══ DISPAROS EM ONDAS ═════════════════════════════════════════════════════
  // Por que fatiar: 1.795 contatos da base nunca abriram o curso e muitos são
  // caixas mortas de 2025. Disparar tudo de uma vez gera rejeição em massa, e a
  // punição não fica no marketing — cai no DOMÍNIO. Aí a chave do CenaDrop e o
  // acesso do Elite passam a cair em spam. Mandar primeiro para os engajados
  // constrói reputação antes de a lista fria chegar.
  // O ASSUNTO também tem {{VARIAVEIS}} (ex.: "Encontro ao vivo {{DATA_ENCONTRO}}").
  // Sem isto, a pessoa vê as chaves na caixa de entrada.
  function aplicarVars(texto, vars = {}) {
    return String(texto || '').replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (vars[k] ?? '').toString().trim() || '');
  }

  // Toda onda passa por aqui ANTES de ir para a lista: o admin recebe o e-mail
  // exatamente como o cliente receberia, e só então libera o envio real.
  const EMAIL_VALIDACAO = process.env.EMAIL_VALIDACAO || 'rn.smidia@gmail.com';
  const ONDA_MAX = 500;        // teto por onda
  const AMOSTRA_FRIA = 400;    // 1ª leva de frios é menor: testa o terreno

  async function contarPorEngajamento(filtros) {
    const buckets = ['quente', 'morno', 'frio', null];
    const out = [];
    for (const eng of buckets) {
      let q = supabase.from('contatos').select('*', { count: 'exact', head: true }).eq('contatavel', true);
      q = filtrarContatos(q, filtros);
      q = eng ? q.eq('engajamento', eng) : q.is('engajamento', null);
      const { count } = await q;
      if (count) out.push({ engajamento: eng, total: count });
    }
    return out;
  }

  // Divide um total em N fatias EQUILIBRADAS em vez de encher até o teto e
  // deixar migalha (505 com teto 500 daria 500 + 5 — uma onda de 5 é inútil).
  function fatiar(total, teto) {
    const n = Math.max(1, Math.ceil(total / teto));
    const base = Math.floor(total / n), resto = total % n;
    return Array.from({ length: n }, (_, i) => base + (i < resto ? 1 : 0));
  }

  function montarOndas(porEngajamento) {
    const rotulos = { quente: '🟢 quentes', morno: '🟡 mornos', frio: '⚪ frios', null: '· sem dado' };
    const ondas = [];
    for (const { engajamento, total } of porEngajamento) {
      // Frios: a primeira leva é uma amostra menor — descobre o estrago barato,
      // antes de comprometer o resto da lista.
      const tamanhos = (engajamento === 'frio' && total > AMOSTRA_FRIA)
        ? [AMOSTRA_FRIA, ...fatiar(total - AMOSTRA_FRIA, ONDA_MAX)]
        : fatiar(total, ONDA_MAX);
      let desloc = 0;
      tamanhos.forEach((tamanho, i) => {
        ondas.push({
          ordem: ondas.length + 1,
          rotulo: rotulos[engajamento] + (engajamento === 'frio' && i === 0 && tamanhos.length > 1 ? ' (amostra)' : ''),
          engajamento, desloc, tamanho,
        });
        desloc += tamanho;
      });
    }
    return ondas;
  }

  if (action === 'disparo-planejar') {
    const filtros = body.filtros || {};
    const porEng = await contarPorEngajamento(filtros);
    const ondas = montarOndas(porEng);
    const total = porEng.reduce((a, b) => a + b.total, 0);
    return res.status(200).json({ total, porEngajamento: porEng, ondas });
  }

  if (action === 'disparo-criar') {
    const { nome, templateId, assunto, remetente, filtros, vars = {} } = body;
    if (!nome || !templateId) return res.status(400).json({ error: 'nome e templateId são obrigatórios' });

    // Assunto e remetente saem do manifest — os mesmos que os cards de blast
    // dos produtos usam. Só sobrescreve se o admin digitou algo.
    let tpl = null;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      tpl = manifest.find(t => t.id === templateId);
    } catch (_) {}
    if (!tpl) return res.status(400).json({ error: `Template "${templateId}" não está no manifest.` });

    // Variável declarada e não preenchida vira {{VAR}} literal no e-mail do cliente.
    const noAssunto = [...String(assunto || tpl.subject).matchAll(/\{\{([A-Z_]+)\}\}/g)].map(m => m[1]);
    const exigidas = [...new Set([...(tpl.vars || []), ...noAssunto])];
    const faltando = exigidas.filter(v => v !== 'PRIMEIRO_NOME' && !String(vars[v] || '').trim());
    if (faltando.length) return res.status(400).json({ error: 'Preencha: ' + faltando.join(', ') });

    const assuntoFinal = (assunto || '').trim() || tpl.subject;  // guardado cru; resolvido no envio
    const fromFinal    = (remetente || '').trim() || tpl.from;

    const porEng = await contarPorEngajamento(filtros || {});
    const ondas = montarOndas(porEng);
    if (!ondas.length) return res.status(400).json({ error: 'Nenhum contato nesse público.' });
    const total = porEng.reduce((a, b) => a + b.total, 0);

    const { data: disp, error: e1 } = await supabase.from('disparos')
      .insert({ nome, template_id: templateId, assunto: assuntoFinal, remetente: fromFinal,
                filtros: filtros || {}, vars, total, status: 'aprovado', criado_por: currentAdmin?.login || null })
      .select().single();
    if (e1) return res.status(500).json({ error: e1.message });

    const { error: e2 } = await supabase.from('disparo_ondas')
      .insert(ondas.map(o => ({ ...o, disparo_id: disp.id })));
    if (e2) return res.status(500).json({ error: e2.message });
    return res.status(200).json({ ok: true, disparo: disp, ondas: ondas.length });
  }

  if (action === 'disparo-teste') {
    const { templateId, assunto, remetente, vars = {}, email } = body;
    if (!templateId || !email) return res.status(400).json({ error: 'templateId e email obrigatórios' });
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      const tpl = manifest.find(t => t.id === templateId);
      if (!tpl) return res.status(404).json({ error: 'Template não encontrado' });
      const html = renderEmail(templateId, { PRIMEIRO_NOME: 'Você', ...vars });
      const resend = new Resend(process.env.RESEND_API_KEY);
      const assuntoCru = (assunto || '').trim() || tpl.subject;
      await sendEmail(resend, { from: (remetente || '').trim() || tpl.from, to: email,
                                subject: aplicarVars(assuntoCru, vars), html });
      return res.status(200).json({ ok: true });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  if (action === 'disparo-list') {
    const { data, error } = await supabase.from('disparos')
      .select('*, disparo_ondas(id, ordem, rotulo, engajamento, desloc, tamanho, status, enviados, falhas, erro, concluida_em, validada_em)')
      .order('created_at', { ascending: false }).limit(50);
    if (error) return res.status(500).json({ error: error.message });

    // Métricas de entrega (o que o webhook do Resend registrou). Duas funções
    // agregadas no banco em vez de uma contagem por disparo aqui — a tabela de
    // eventos cresce rápido e não dá para trazer linha a linha.
    const [{ data: mDisp }, { data: mOnda }] = await Promise.all([
      supabase.rpc('disparo_metricas'),
      supabase.rpc('onda_metricas'),
    ]);
    const porDisparo = Object.fromEntries((mDisp || []).map(m => [m.disparo_id, m]));
    const porOnda    = Object.fromEntries((mOnda || []).map(m => [m.onda_id, m]));
    const disparos = (data || []).map(d => ({
      ...d,
      metricas: porDisparo[d.id] || null,
      disparo_ondas: (d.disparo_ondas || []).map(o => ({ ...o, metricas: porOnda[o.id] || null })),
    }));
    return res.status(200).json({ disparos });
  }

  if (action === 'disparo-executar-onda') {
    // Envia UMA onda, em lotes de 100 (limite do batch do Resend). O painel
    // chama de novo enquanto "fim" for false — assim nunca estoura o tempo
    // da função, mesmo numa onda de 500.
    const { ondaId, loteOffset = 0 } = body;
    if (!ondaId) return res.status(400).json({ error: 'ondaId obrigatório' });

    const { data: onda, error: eo } = await supabase.from('disparo_ondas').select('*').eq('id', ondaId).single();
    if (eo || !onda) return res.status(404).json({ error: 'Onda não encontrada' });
    if (onda.status === 'concluida') return res.status(200).json({ ok: true, fim: true, jaConcluida: true });

    const { data: disp } = await supabase.from('disparos').select('*').eq('id', onda.disparo_id).single();
    if (!disp) return res.status(404).json({ error: 'Disparo não encontrado' });

    // ── ETAPA 1: validação ──────────────────────────────────────────────────
    // Primeiro clique não envia para ninguém da lista. Manda UMA cópia para o
    // admin e trava a onda aguardando confirmação. Foi a falta disto que deixou
    // 155 pessoas receberem e-mail com {{VARIAVEL}} em 11/08.
    if (!body.confirmado && !onda.validada_em) {
      try {
        const htmlV = renderEmail(disp.template_id, { PRIMEIRO_NOME: 'Você', ...(disp.vars || {}) });
        const resendV = new Resend(process.env.RESEND_API_KEY);
        await sendEmail(resendV, {
          from: disp.remetente || 'Elite Dark Academy <noreply@raynern.com.br>',
          to: EMAIL_VALIDACAO,
          subject: '[VALIDAR] ' + aplicarVars(disp.assunto, disp.vars || {}),
          html: htmlV,
        });
      } catch (e) {
        return res.status(500).json({ error: 'Não consegui enviar a cópia de validação: ' + e.message });
      }
      await supabase.from('disparo_ondas').update({ validada_em: new Date().toISOString() }).eq('id', ondaId);
      return res.status(200).json({ ok: true, validacao: true, enviadoPara: EMAIL_VALIDACAO, fim: true });
    }

    // ── ENVIO COM CLAIM ATÔMICO (à prova de duplicata) ──────────────────────
    // O bug antigo confiava no loteOffset vindo do navegador: se o loop
    // reiniciasse (2º clique, reconexão do remote-control), voltava do zero e
    // reenviava os mesmos 100. Agora o SERVIDOR é dono do progresso.
    //
    // Como funciona: antes de enviar, RESERVA cada e-mail na tabela
    // disparo_enviados (UNIQUE em disparo_id+email). O insert com
    // ignoreDuplicates só devolve os que ESTE processo conseguiu inserir —
    // se dois cliques correrem juntos, cada e-mail é reservado por um só.
    // Assim é IMPOSSÍVEL a mesma pessoa receber duas vezes, mesmo com o loop
    // reiniciando ou duas abas abertas.
    const LOTE = 100;

    // alvos desta onda (fatia da faixa de engajamento) — a lista COMPLETA dela
    let q = supabase.from('contatos').select('email, nome').eq('contatavel', true);
    q = filtrarContatos(q, disp.filtros || {});
    q = onda.engajamento ? q.eq('engajamento', onda.engajamento) : q.is('engajamento', null);
    const { data: alvosOnda, error: ea } = await q.order('email').range(onda.desloc, onda.desloc + onda.tamanho - 1);
    if (ea) return res.status(500).json({ error: ea.message });

    // quem desta onda JÁ recebeu (registrado no envio-log deste disparo)
    const emailsOnda = (alvosOnda || []).map(c => c.email);
    const { data: jaLog } = await supabase.from('disparo_enviados')
      .select('email').eq('disparo_id', disp.id).in('email', emailsOnda.length ? emailsOnda : ['—']);
    const jaEnviados = new Set((jaLog || []).map(r => r.email));
    const pendentes = (alvosOnda || []).filter(c => !jaEnviados.has(c.email));

    if (!pendentes.length) {
      const { count } = await supabase.from('disparo_enviados').select('*', { count: 'exact', head: true }).eq('onda_id', ondaId);
      await supabase.from('disparo_ondas').update({ status: 'concluida', enviados: count || onda.tamanho, concluida_em: new Date().toISOString() }).eq('id', ondaId);
      const { data: irmas } = await supabase.from('disparo_ondas').select('status').eq('disparo_id', disp.id);
      if ((irmas || []).every(o => o.status === 'concluida'))
        await supabase.from('disparos').update({ status: 'concluido', updated_at: new Date().toISOString() }).eq('id', disp.id);
      return res.status(200).json({ ok: true, enviados: 0, fim: true });
    }

    if (onda.status !== 'enviando') {
      await supabase.from('disparo_ondas').update({ status: 'enviando', iniciada_em: onda.iniciada_em || new Date().toISOString() }).eq('id', ondaId);
      await supabase.from('disparos').update({ status: 'em_andamento', updated_at: new Date().toISOString() }).eq('id', disp.id);
    }

    const lote = pendentes.slice(0, LOTE);

    // CLAIM: reserva atômica. Só quem foi de fato inserido é "meu" pra enviar.
    const { data: claimed, error: ec } = await supabase.from('disparo_enviados')
      .upsert(lote.map(c => ({ disparo_id: disp.id, onda_id: ondaId, email: c.email })),
              { onConflict: 'disparo_id,email', ignoreDuplicates: true })
      .select('email');
    if (ec) return res.status(500).json({ error: 'Falha ao reservar o lote: ' + ec.message });

    const claimSet = new Set((claimed || []).map(r => r.email));
    const enviar = lote.filter(c => claimSet.has(c.email));
    if (!enviar.length) {
      // outra chamada pegou este lote — nada a fazer, segue
      return res.status(200).json({ ok: true, enviados: 0, fim: false, proximoLote: 0 });
    }

    const html = renderEmail(disp.template_id, disp.vars || {});
    const from = disp.remetente || 'Elite Dark Academy <noreply@raynern.com.br>';
    const assuntoFinal = aplicarVars(disp.assunto, disp.vars || {});
    const resend = new Resend(process.env.RESEND_API_KEY);
    let enviados = 0, erro = null;
    try {
      // As tags viajam com o e-mail e voltam em TODO evento do webhook — é o que
      // permite dizer "esta abertura é da onda 4 do disparo X" sem consultar nada.
      const marcas = [{ name: 'disparo', value: disp.id }, { name: 'onda', value: ondaId }];
      const r = await resend.batch.send(enviar.map(c => ({
        from, to: c.email, subject: assuntoFinal,
        html: html.replace(/\{\{PRIMEIRO_NOME\}\}/g, () => (c.nome || '').split(' ')[0] || 'tudo bem'),
        tags: marcas,
      })));
      if (r?.error) throw new Error(r.error.message || JSON.stringify(r.error));
      const ids = r?.data?.data || [];
      enviados = ids.length || enviar.length;

      // Guarda o id que o Resend deu a cada e-mail. É a chave que liga o envio
      // ao evento de abertura/clique que chega depois. A resposta do batch vem
      // na MESMA ordem do payload — se o tamanho não bater, não dá pra confiar
      // no pareamento e é melhor não gravar nada do que gravar trocado.
      if (ids.length === enviar.length) {
        try {
          await supabase.from('disparo_enviados').upsert(
            enviar.map((c, i) => ({ disparo_id: disp.id, onda_id: ondaId, email: c.email, resend_id: ids[i]?.id || null })),
            { onConflict: 'disparo_id,email' }
          );
        } catch (e2) {
          // E-mail já saiu; perder o id só custa precisão na métrica (o webhook
          // ainda casa pelo endereço). Não é motivo para abortar a onda.
          console.error('[disparo] não gravei os ids do Resend:', e2.message);
        }
      }
    } catch (e) {
      erro = e.message;
      // Envio falhou → LIBERA a reserva (senão ficariam marcados sem receber)
      await supabase.from('disparo_enviados').delete().eq('disparo_id', disp.id).in('email', enviar.map(c => c.email));
      await supabase.from('disparo_ondas').update({ status: 'pendente', erro }).eq('id', ondaId);
      console.error('[disparo] onda', onda.ordem, 'falhou:', e.message);
      return res.status(200).json({ ok: false, abortado: true, erro, fim: true });
    }

    // progresso = quantos desta onda já estão no log
    const { count: totalOnda } = await supabase.from('disparo_enviados').select('*', { count: 'exact', head: true }).eq('onda_id', ondaId);
    const restantesDepois = pendentes.length - enviar.length;
    const fim = restantesDepois <= 0;
    await supabase.from('disparo_ondas').update({
      enviados: totalOnda || 0, erro: null,
      ...(fim ? { status: 'concluida', concluida_em: new Date().toISOString() } : {}),
    }).eq('id', ondaId);

    if (fim) {
      const { data: irmas } = await supabase.from('disparo_ondas').select('status').eq('disparo_id', disp.id);
      if ((irmas || []).every(o => o.status === 'concluida'))
        await supabase.from('disparos').update({ status: 'concluido', updated_at: new Date().toISOString() }).eq('id', disp.id);
    }
    return res.status(200).json({ ok: true, enviados, fim, restantes: restantesDepois });
  }

  if (action === 'disparo-atualizar') {
    // Editar depois de validar. Qualquer mudança de conteúdo ZERA a validação
    // das ondas ainda não enviadas — senão você confirmaria um e-mail que
    // não é o que conferiu. Ondas já enviadas não são afetadas (nem podem ser).
    const { id, nome, assunto, vars } = body;
    if (!id) return res.status(400).json({ error: 'id obrigatório' });

    const { data: disp } = await supabase.from('disparos').select('*').eq('id', id).single();
    if (!disp) return res.status(404).json({ error: 'Disparo não encontrado' });

    let tpl = null;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'emails', 'manifest.json'), 'utf8'));
      tpl = manifest.find(t => t.id === disp.template_id);
    } catch (_) {}
    const varsFinais = vars ?? disp.vars ?? {};
    const assuntoFinal = (assunto ?? disp.assunto ?? '').trim() || (tpl?.subject || '');
    const noAssunto = [...String(assuntoFinal).matchAll(/\{\{([A-Z_]+)\}\}/g)].map(m => m[1]);
    const exigidas = [...new Set([...(tpl?.vars || []), ...noAssunto])];
    const faltando = exigidas.filter(v => v !== 'PRIMEIRO_NOME' && !String(varsFinais[v] || '').trim());
    if (faltando.length) return res.status(400).json({ error: 'Preencha: ' + faltando.join(', ') });

    const { error } = await supabase.from('disparos').update({
      nome: (nome ?? disp.nome), assunto: assuntoFinal, vars: varsFinais,
      updated_at: new Date().toISOString(),
    }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });

    const { count } = await supabase.from('disparo_ondas')
      .update({ validada_em: null }, { count: 'exact' })
      .eq('disparo_id', id).eq('status', 'pendente');
    return res.status(200).json({ ok: true, ondasRevalidar: count || 0 });
  }

  if (action === 'disparo-excluir') {
    if (!body.id) return res.status(400).json({ error: 'id obrigatório' });
    const { error } = await supabase.from('disparos').delete().eq('id', body.id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'contatos-delete') {
    // Exclusão definitiva. Para "parar de receber" sem perder o histórico,
    // use contatos-update com contatavel:false — é o que o sino faz.
    const { id } = body;
    if (!id) return res.status(400).json({ error: 'id obrigatório' });
    const { error } = await supabase.from('contatos').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'contatos-update') {
    const { id, contatavel, observacao } = body;
    if (!id) return res.status(400).json({ error: 'id obrigatório' });
    const upd = { updated_at: new Date().toISOString() };
    if (typeof contatavel === 'boolean') upd.contatavel = contatavel;
    if (observacao !== undefined) upd.observacao = observacao;
    const { error } = await supabase.from('contatos').update(upd).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'contatos-blast') {
    // Disparo em FATIAS. 2.7k e-mails a 120ms cada levariam ~5min e estourariam
    // o limite da função; então o painel chama esta ação várias vezes, avançando
    // o offset. Cada chamada manda no máximo 100 (limite do batch do Resend).
    const { filtros = {}, templateId, assunto, remetente, offset = 0 } = body;
    if (!templateId || !assunto) return res.status(400).json({ error: 'templateId e assunto são obrigatórios' });

    const LOTE = 100;
    let q = supabase.from('contatos').select('email, nome', { count: 'exact' }).eq('contatavel', true);
    q = filtrarContatos(q, filtros).order('email').range(offset, offset + LOTE - 1);
    const { data, error, count } = await q;
    if (error) return res.status(500).json({ error: error.message });

    const total = count || 0;
    const fatia = data || [];
    if (!fatia.length) return res.status(200).json({ ok: true, total, offset, enviados: 0, falhas: 0, fim: true });

    let html;
    try { html = renderEmail(templateId, {}); }
    catch (e) { return res.status(400).json({ error: `Template "${templateId}" não encontrado: ${e.message}` }); }

    const resend = new Resend(process.env.RESEND_API_KEY);
    const from = remetente || 'Elite Dark Academy <noreply@raynern.com.br>';
    let enviados = 0, falhas = 0;
    const erros = [];
    try {
      const lote = fatia.map(c => ({
        from, to: c.email, subject: assunto,
        html: html.replace(/\{\{PRIMEIRO_NOME\}\}/g, () => (c.nome || '').split(' ')[0] || 'tudo bem'),
      }));
      const r = await resend.batch.send(lote);
      if (r?.error) throw new Error(r.error.message || JSON.stringify(r.error));
      enviados = r?.data?.data?.length ?? lote.length;
    } catch (e) {
      falhas = fatia.length;
      erros.push(e.message);
      console.error('[contatos-blast] lote falhou:', e.message);
    }

    const proximo = offset + fatia.length;
    return res.status(200).json({
      ok: true, total, offset, enviados, falhas, erros,
      proximoOffset: proximo, fim: proximo >= total,
    });
  }

  // ── LISTA ESPERA (desistência EDA) ───────────────────────────
  if (action === 'lista-espera-stats') {
    const todayIso = new Date(new Date().setHours(0,0,0,0)).toISOString();
    const weekIso  = new Date(Date.now() - 7*24*60*60*1000).toISOString();
    const [total, today, week] = await Promise.all([
      supabase.from('academyelite_lista_espera').select('*', { count: 'exact', head: true }),
      supabase.from('academyelite_lista_espera').select('*', { count: 'exact', head: true }).gte('created_at', todayIso),
      supabase.from('academyelite_lista_espera').select('*', { count: 'exact', head: true }).gte('created_at', weekIso),
    ]);
    return res.status(200).json({ total: total.count || 0, today: today.count || 0, week: week.count || 0 });
  }

  if (action === 'lista-espera-list') {
    const { data, error } = await supabase
      .from('academyelite_lista_espera')
      .select('id, nome, email, whatsapp, q1, q2, q3, status, created_at, classificacao, etapa_saida, preco_confirmado, preco_exibido, origem')
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ lista: data || [] });
  }

  if (action === 'lista-espera-delete') {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'ID obrigatório' });
    const { error } = await supabase.from('academyelite_lista_espera').delete().eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  if (action === 'lista-espera-update-status') {
    const { id, status } = req.body;
    const valid = ['pendente', 'contatado', 'confirmado', 'descartado'];
    if (!id || !valid.includes(status)) return res.status(400).json({ error: 'Dados inválidos' });
    const { error } = await supabase.from('academyelite_lista_espera').update({ status }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  // ── META-PROMPTS (cadastros da página grátis) ─────────────────
  // Lista tudo; números, filtros e planilha saem no navegador. Não devolve os
  // códigos de acesso/saída nem IP/navegador (não servem pro painel).
  if (action === 'metaprompts-leads') {
    const { data, error } = await supabase
      .from('meta_prompts_leads')
      .select('id, nome, email, whatsapp, fase, usa_flow, quali_em, utm_source, utm_medium, utm_campaign, utm_content, utm_term, src, sck, fbclid, gclid, referrer, boas_vindas_em, boas_vindas_erro, reenvios, descadastrado_em, teste, created_at')
      .order('created_at', { ascending: false })
      .limit(20000);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ leads: data || [] });
  }

  // Marca/desmarca um cadastro como teste (some dos números e da planilha).
  if (action === 'metaprompts-teste') {
    const { id, teste } = body;
    if (!id || typeof teste !== 'boolean') return res.status(400).json({ error: 'id e teste obrigatórios' });
    const { error } = await supabase.from('meta_prompts_leads').update({ teste }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  // NARRATIVA — redefinir senha (admin redefine sem enviar email)
  if (action === 'narrativa-reset-password') {
    const { id, password } = body;
    if (!id || !password) return res.status(400).json({ error: 'id e password obrigatórios' });
    const password_hash = hashNarrativaPassword(password);
    const { error } = await supabase.from('narrativa_users').update({ password_hash }).eq('id', id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  // ── YT MONITOR — stats de uso da YouTube API ──────────────────────────────
  if (action === 'yt-monitor-stats') {
    const now    = new Date();
    const today  = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();

    const [logData, cacheData] = await Promise.all([
      supabase.from('yt_api_log').select('key_index, units, cache_hit, created_at').gte('created_at', today),
      supabase.from('yt_cache').select('id, hits, expires_at'),
    ]);

    const logs   = logData.data  ?? [];
    const caches = cacheData.data ?? [];

    const apiCalls   = logs.filter(l => !l.cache_hit);
    const cacheCalls = logs.filter(l =>  l.cache_hit);

    const key1Units = apiCalls.filter(l => l.key_index === 1).reduce((s, l) => s + l.units, 0);
    const key2Units = apiCalls.filter(l => l.key_index === 2).reduce((s, l) => s + l.units, 0);
    const key3Units = apiCalls.filter(l => l.key_index === 3).reduce((s, l) => s + l.units, 0);

    const totalCalls  = logs.length;
    const cacheHits   = cacheCalls.length;
    const hitRate     = totalCalls ? Math.round((cacheHits / totalCalls) * 100) : 0;

    const activeCaches = caches.filter(c => new Date(c.expires_at) > now).length;
    const totalHits    = caches.reduce((s, c) => s + (c.hits ?? 0), 0);

    // Stats do bot para o card key3
    const { count: botRepliesTotal } = await supabase
      .from('yt_comment_replies').select('id', { count: 'exact', head: true });
    const { count: botRepliesToday } = await supabase
      .from('yt_comment_replies').select('id', { count: 'exact', head: true }).gte('replied_at', today);

    return res.status(200).json({
      key1: { units: key1Units, remaining: Math.max(0, 10000 - key1Units), limit: 10000 },
      key2: { units: key2Units, remaining: Math.max(0, 10000 - key2Units), limit: 10000 },
      key3: { units: key3Units, remaining: Math.max(0, 10000 - key3Units), limit: 10000,
              bot_replies_today: botRepliesToday ?? 0, bot_replies_total: botRepliesTotal ?? 0 },
      today: { totalCalls, apiCalls: apiCalls.length, cacheHits, hitRate },
      cache: { activeEntries: activeCaches, totalServed: totalHits },
    });
  }

  if (action === 'yt-monitor-log') {
    const { data } = await supabase
      .from('yt_api_log')
      .select('id, key_index, action, query, units, cache_hit, created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    return res.status(200).json({ log: data ?? [] });
  }

  if (action === 'yt-cache-clear') {
    await supabase.from('yt_cache').delete().lt('expires_at', new Date().toISOString());
    return res.status(200).json({ ok: true });
  }

  // ── YT COMMENT BOT ────────────────────────────────────────────────────────
  if (action === 'yt-bot-status') {
    const configured = !!process.env.YOUTUBE_COMMENT_BOT_REFRESH_TOKEN;
    const { count } = await supabase.from('yt_comment_triggers').select('id', { count: 'exact', head: true }).eq('active', true);
    return res.status(200).json({ configured, active_triggers: count ?? 0 });
  }

  if (action === 'yt-bot-triggers') {
    const { data: triggers } = await supabase
      .from('yt_comment_triggers')
      .select('*')
      .order('created_at', { ascending: false });

    const { data: replyCounts } = await supabase
      .from('yt_comment_replies')
      .select('trigger_id');

    const counts = {};
    (replyCounts || []).forEach(r => { counts[r.trigger_id] = (counts[r.trigger_id] || 0) + 1; });

    return res.status(200).json({
      triggers: (triggers || []).map(t => ({ ...t, reply_count: counts[t.id] || 0 })),
    });
  }

  if (action === 'yt-bot-add-trigger') {
    const { video_id, video_title, keyword, reply_message } = body;
    if (!video_id || !keyword || !reply_message) {
      return res.status(400).json({ error: 'video_id, keyword e reply_message são obrigatórios' });
    }
    // Extrai ID do vídeo se vier como URL
    const vid = video_id.includes('watch?v=')
      ? new URL(video_id).searchParams.get('v')
      : video_id.includes('youtu.be/')
        ? video_id.split('youtu.be/')[1].split('?')[0]
        : video_id.trim();

    const { data, error } = await supabase.from('yt_comment_triggers').insert({
      video_id: vid, video_title: video_title || '', keyword, reply_message, active: true,
    }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, trigger: data });
  }

  if (action === 'yt-bot-toggle-trigger') {
    const { id } = body;
    const { data: cur } = await supabase.from('yt_comment_triggers').select('active').eq('id', id).single();
    await supabase.from('yt_comment_triggers').update({ active: !cur?.active }).eq('id', id);
    return res.status(200).json({ ok: true, active: !cur?.active });
  }

  if (action === 'yt-bot-delete-trigger') {
    const { id } = body;
    await supabase.from('yt_comment_replies').delete().eq('trigger_id', id);
    await supabase.from('yt_comment_triggers').delete().eq('id', id);
    return res.status(200).json({ ok: true });
  }

  if (action === 'yt-bot-replies') {
    const { trigger_id, limit: lim = 50 } = body;
    let q = supabase.from('yt_comment_replies').select('*').order('replied_at', { ascending: false }).limit(lim);
    if (trigger_id) q = q.eq('trigger_id', trigger_id);
    const { data } = await q;
    return res.status(200).json({ replies: data || [] });
  }

  if (action === 'yt-bot-run') {
    if (!process.env.YOUTUBE_COMMENT_BOT_REFRESH_TOKEN) {
      return res.status(200).json({ ok: false, error: 'Bot não autorizado — conecte o YouTube primeiro' });
    }
    try {
      const { runBotCheck, getAccessToken } = require('./yt-comment-bot');
      const accessToken = await getAccessToken();
      const results     = await runBotCheck(supabase, accessToken);
      return res.status(200).json({ ok: true, results });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  // ── PAINEL EQUIPE — Demandas & Produtividade ────────────────
  // Tabela: equipe_tarefas. Status: a_fazer|em_andamento|aguardando|concluido.
  if (action === 'equipe-list') {
    const { data, error } = await supabase.from('equipe_tarefas').select('*')
      .order('ordem', { ascending: true })
      .order('created_at', { ascending: false });
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ tasks: data || [] });
  }

  if (action === 'equipe-create') {
    const nowIso = new Date().toISOString();
    const status = body.status || 'a_fazer';
    const row = {
      titulo:       String(body.titulo || '').trim(),
      descricao:    body.descricao ?? null,
      responsaveis: Array.isArray(body.responsaveis) ? body.responsaveis : [],
      status,
      prioridade:   body.prioridade || 'media',
      prazo:        body.prazo || null,
      area:         body.area ?? null,
      bloqueio:     body.bloqueio ?? null,
      criado_por:   currentAdmin?.name || null,
      ordem:        Number.isFinite(body.ordem) ? body.ordem : 0,
      created_at:   nowIso,
      updated_at:   nowIso,
      concluido_em: status === 'concluido' ? nowIso : null,
    };
    if (!row.titulo) return res.status(400).json({ error: 'Título obrigatório' });
    const { data, error } = await supabase.from('equipe_tarefas').insert(row).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, task: data });
  }

  if (action === 'equipe-update') {
    if (!body.id) return res.status(400).json({ error: 'id obrigatório' });
    const updates = { updated_at: new Date().toISOString() };
    if (body.titulo       !== undefined) updates.titulo       = String(body.titulo || '').trim();
    if (body.descricao    !== undefined) updates.descricao    = body.descricao;
    if (body.responsaveis !== undefined) updates.responsaveis = Array.isArray(body.responsaveis) ? body.responsaveis : [];
    if (body.prioridade   !== undefined) updates.prioridade   = body.prioridade;
    if (body.prazo        !== undefined) updates.prazo        = body.prazo || null;
    if (body.area         !== undefined) updates.area         = body.area;
    if (body.bloqueio     !== undefined) updates.bloqueio     = body.bloqueio;
    if (body.ordem        !== undefined) updates.ordem        = body.ordem;
    if (body.status       !== undefined) {
      updates.status = body.status;
      // marca/limpa a conclusão para alimentar o tempo médio do dashboard
      const { data: cur } = await supabase.from('equipe_tarefas').select('concluido_em').eq('id', body.id).single();
      if (body.status === 'concluido') updates.concluido_em = cur?.concluido_em || new Date().toISOString();
      else                             updates.concluido_em = null;
    }
    const { data, error } = await supabase.from('equipe_tarefas').update(updates).eq('id', body.id).select().single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true, task: data });
  }

  if (action === 'equipe-delete') {
    if (!body.id) return res.status(400).json({ error: 'id obrigatório' });
    const { error } = await supabase.from('equipe_tarefas').delete().eq('id', body.id);
    if (error) return res.status(500).json({ error: error.message });
    return res.status(200).json({ ok: true });
  }

  return res.status(400).json({ error: 'Ação desconhecida' });
};
