// Painel OPERAÇÃO (sociedade Rayner + Cadu) — canais, IPs, chips, aquecimento, custos, cofre.
// Criado 24/12/26. Acesso: master OU restrito com permissions.panels contendo 'operacao'.
// O COFRE chega aqui já cifrado no navegador (AES-GCM com a frase-senha); o servidor nunca vê o conteúdo.
// GET ?cron=1 (Vercel Cron, Bearer CRON_SECRET) → manda os alertas para o #alertas do Discord Staff.
const { createClient } = require('@supabase/supabase-js');
const { pbkdf2Sync, timingSafeEqual } = require('crypto');
const R = require('../admin/op-regras.js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const ALERTAS_CANAL = '1555372744839921776'; // #alertas do servidor Staff
const TIPOS = new Set(['canal', 'ip', 'chip', 'custo']);
const CONFIG_LIVRE = new Set(['rotina', 'cofre_backup']);
const ID_OK = /^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$/;

function verificaSenha(senha, guardado) {
  try {
    const [salt, hash] = String(guardado || '').split(':');
    if (!salt || !hash) return false;
    const h = pbkdf2Sync(senha, salt, 100_000, 64, 'sha512');
    const b = Buffer.from(hash, 'hex');
    return b.length === h.length && timingSafeEqual(b, h);
  } catch { return false; }
}

// Mesma regra do api/admin.js: o banco (admin_acessos) decide; o código só vale se o login não está no banco ou o banco caiu.
async function quemE(req) {
  const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!tok) return null;
  let login, senha;
  try { const s = Buffer.from(tok, 'base64').toString('utf8'); const i = s.indexOf(':'); if (i < 0) return null; login = s.slice(0, i); senha = s.slice(i + 1); } catch { return null; }
  const fallback = () => (login === 'rnadmin' && process.env.ADMIN_PASSWORD && senha === process.env.ADMIN_PASSWORD) ? { name: 'Rayner', login, role: 'master', permissions: null } : null;
  const { data, error } = await supabase.from('admin_acessos').select('name,login,role,permissions,active,password_hash').eq('login', login).limit(1);
  if (error) return fallback();
  const row = data && data[0];
  if (!row) return fallback();
  if (!row.active || !verificaSenha(senha, row.password_hash)) return null;
  return { name: row.name, login: row.login, role: row.role || 'full', permissions: row.permissions || null };
}
const podeOperacao = a => a && (a.role === 'master' || ((a.permissions && a.permissions.panels) || []).includes('operacao'));
const apelido = a => (a.name || a.login || '').split(/[\s(]/)[0] || 'alguém';

async function hist(quem, tipo, ref, acao, resumo) {
  await supabase.from('op_historico').insert({ quem, tipo, ref, acao, resumo: String(resumo || '').slice(0, 400) });
}

async function base() {
  const [it, cf, cfg] = await Promise.all([
    supabase.from('op_itens').select('*').order('tipo').order('id'),
    supabase.from('op_cofre').select('id,vinculo,iv,ct,updated_at,updated_by'),
    supabase.from('op_config').select('*'),
  ]);
  if (it.error) throw new Error(it.error.message);
  const por = t => (it.data || []).filter(x => x.tipo === t);
  const config = {}; (cfg.data || []).forEach(r => { config[r.chave] = r.valor; });
  return { canais: por('canal'), ips: por('ip'), chips: por('chip'), custos: por('custo'), cofre: cf.data || [], cofreQtd: (cf.data || []).length, config };
}

async function discord(texto) {
  const tok = process.env.CENADROP_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN;
  if (!tok) return { ok: false, erro: 'sem token de bot' };
  const r = await fetch(`https://discord.com/api/v10/channels/${ALERTAS_CANAL}/messages`, {
    method: 'POST', headers: { Authorization: `Bot ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: texto.slice(0, 1990), allowed_mentions: { parse: [] } }),
  });
  return { ok: r.ok, status: r.status };
}

async function rodarCron(forcar) {
  const b = await base();
  const al = R.alertas(b).filter(a => a.nivel !== 'b');
  if (!al.length && !forcar) return { ok: true, enviados: 0 };
  const ic = { r: '🔴', y: '🟡' };
  const linhas = al.slice(0, 15).map(a => `${ic[a.nivel]} **${a.titulo}** — ${a.texto}`);
  if (al.length > 15) linhas.push(`… e mais ${al.length - 15}.`);
  const texto = `🛰️ **Operação YouTube — ${R.fmtData(R.hojeBR())}**\n` + (linhas.length ? linhas.join('\n') : '✅ Nada pendente.') + '\nAbrir: https://www.cenadrop.com.br/admin → Operação';
  const d = await discord(texto);
  return { ok: d.ok, enviados: al.length, discord: d.status || d.erro };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const seg = process.env.CRON_SECRET;
      if (!seg || req.headers.authorization !== `Bearer ${seg}`) return res.status(401).json({ error: 'não autorizado' });
      return res.status(200).json(await rodarCron(req.query && req.query.teste === '1'));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'método' });
    const eu = await quemE(req);
    if (!eu) return res.status(401).json({ error: 'Faça login de novo.' });
    if (!podeOperacao(eu)) return res.status(403).json({ error: 'Sem acesso ao painel Operação.' });
    const quem = apelido(eu);
    const b = req.body || {};
    const action = String(b.action || '');

    if (action === 'listar') {
      const dados = await base();
      const { data: h } = await supabase.from('op_historico').select('*').order('quando', { ascending: false }).limit(150);
      return res.json({ ok: true, eu: { nome: quem, master: eu.role === 'master' }, ...dados, historico: h || [] });
    }

    if (action === 'salvar') {
      const { tipo, id, dados, antes, resumo } = b;
      if (!TIPOS.has(tipo) || !ID_OK.test(String(id || ''))) return res.status(400).json({ error: 'tipo ou código inválido' });
      if (!dados || typeof dados !== 'object' || JSON.stringify(dados).length > 60000) return res.status(400).json({ error: 'dados inválidos' });
      const { data: atual } = await supabase.from('op_itens').select('*').eq('tipo', tipo).eq('id', id).limit(1);
      const row = atual && atual[0];
      if (b.novo && row) return res.status(409).json({ error: `Já existe ${id}.` });
      if (!b.novo && antes && row && row.updated_at !== antes) {
        return res.status(409).json({ error: `${row.updated_by || 'Outra pessoa'} mexeu em ${id} agora há pouco. Recarreguei pra você ver a versão nova.`, atual: row });
      }
      const agora = new Date().toISOString();
      const { data: salvo, error } = await supabase.from('op_itens').upsert({ tipo, id, dados, updated_at: agora, updated_by: quem }).select().single();
      if (error) return res.status(500).json({ error: error.message });
      await hist(quem, tipo, id, row ? 'editou' : 'criou', resumo || '');
      return res.json({ ok: true, item: salvo });
    }

    if (action === 'apagar') {
      const { tipo, id } = b;
      if (!TIPOS.has(tipo) || !ID_OK.test(String(id || ''))) return res.status(400).json({ error: 'inválido' });
      const { data: atual } = await supabase.from('op_itens').select('dados').eq('tipo', tipo).eq('id', id).limit(1);
      if (!atual || !atual[0]) return res.json({ ok: true });
      await supabase.from('op_historico').insert({ quem, tipo, ref: id, acao: 'apagou', resumo: ('cópia: ' + JSON.stringify(atual[0].dados)).slice(0, 4000) });
      await supabase.from('op_itens').delete().eq('tipo', tipo).eq('id', id);
      return res.json({ ok: true });
    }

    if (action === 'registrar') {
      await hist(quem, String(b.tipo || '').slice(0, 20), String(b.ref || '').slice(0, 40), String(b.acao || 'nota').slice(0, 30), b.resumo);
      return res.json({ ok: true });
    }

    if (action === 'config') {
      if (!CONFIG_LIVRE.has(b.chave)) return res.status(400).json({ error: 'chave inválida' });
      const valor = { ...(b.valor || {}), por: quem, em: new Date().toISOString() };
      await supabase.from('op_config').upsert({ chave: b.chave, valor, updated_at: valor.em });
      if (b.chave === 'rotina') await hist(quem, 'rotina', valor.mes || '', 'concluiu', 'Rotina do mês feita');
      return res.json({ ok: true, valor });
    }

    // ── COFRE (só blobs cifrados) ──
    if (action === 'cofre-criar') {
      const { salt, iter, verif } = b;
      if (!salt || !iter || !verif || !verif.iv || !verif.ct) return res.status(400).json({ error: 'faltou dado' });
      const { data: ja } = await supabase.from('op_config').select('chave').eq('chave', 'cofre').limit(1);
      if (ja && ja[0]) return res.status(409).json({ error: 'O Cofre já foi criado.' });
      await supabase.from('op_config').insert({ chave: 'cofre', valor: { salt, iter, verif, criado_por: quem, em: new Date().toISOString() } });
      await hist(quem, 'cofre', '', 'criou', 'Cofre criado (frase-senha definida)');
      return res.json({ ok: true });
    }
    if (action === 'cofre-salvar') {
      const { id, vinculo, iv, ct, titulo } = b;
      if (!/^[a-z0-9-]{6,40}$/.test(String(id || '')) || !iv || !ct || String(ct).length > 200000) return res.status(400).json({ error: 'inválido' });
      const { data: ja } = await supabase.from('op_cofre').select('id').eq('id', id).limit(1);
      const { error } = await supabase.from('op_cofre').upsert({ id, vinculo: vinculo ? String(vinculo).slice(0, 40) : null, iv, ct, updated_at: new Date().toISOString(), updated_by: quem });
      if (error) return res.status(500).json({ error: error.message });
      await hist(quem, 'cofre', vinculo || '', ja && ja[0] ? 'editou' : 'criou', `Ficha do cofre${vinculo ? ' de ' + vinculo : ''}${titulo ? ': ' + String(titulo).slice(0, 60) : ''}`);
      return res.json({ ok: true });
    }
    if (action === 'cofre-apagar') {
      const { data: ja } = await supabase.from('op_cofre').select('*').eq('id', String(b.id || '')).limit(1);
      if (ja && ja[0]) {
        await supabase.from('op_historico').insert({ quem, tipo: 'cofre', ref: ja[0].vinculo || '', acao: 'apagou', resumo: 'cópia cifrada: ' + JSON.stringify({ id: ja[0].id, iv: ja[0].iv, ct: ja[0].ct }).slice(0, 200000) });
        await supabase.from('op_cofre').delete().eq('id', ja[0].id);
      }
      return res.json({ ok: true });
    }
    if (action === 'alertas-teste') {
      if (eu.role !== 'master') return res.status(403).json({ error: 'só o master' });
      return res.json(await rodarCron(true));
    }
    return res.status(400).json({ error: 'ação desconhecida' });
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) });
  }
};
