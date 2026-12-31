// api/meta-prompts.js — página raynern.com.br/meta-prompts
// Uma função só (o projeto já passa do teto de funções da Vercel), com estas ações:
//   GET  ?acesso=<token>         → { nome, textos: { <id do prompt>: <texto> } }   (só com cadastro)
//   GET  ?sair=<token>           → página "você saiu da lista" (link dos e-mails)
//   POST { acao:'cadastro', … }  → grava o cadastro, manda o e-mail de boas-vindas → { id, acesso, nome, novo }
//   POST { acao:'quali', … }     → guarda as 2 perguntas opcionais
//   POST { acao:'reenviar', … }  → manda o link de acesso de novo pro e-mail (resposta sempre igual)
//   GET  (sem nada)              → formato ANTIGO (aulas + textos) — só enquanto a página antiga está no ar.
//                                   ⚠️ Fase 4: ao publicar a página nova, trocar MODO_ANTIGO para false.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { Resend } = require('resend');

const MODO_ANTIGO = false;
const TABELA = 'meta_prompts_leads';
const SITE = 'https://raynern.com.br/meta-prompts/';
const REMETENTE = 'Rayner · Meta-Prompts <prompts@raynern.com.br>';
const RESPONDER_PARA = 'contato@cenadrop.com.br';
const LIMITE_POR_IP_HORA = 8;

// O texto do aceite mora AQUI (não confiamos no que o navegador manda). Mudou o texto → versão nova.
const CONSENTIMENTO = {
  v1: 'Quero receber os prompts e conteúdos sobre canais e ferramentas de IA do Rayner (CenaDrop e Narrativa 360) por e-mail e WhatsApp. Posso sair quando quiser: pelo link em todo e-mail ou respondendo SAIR no WhatsApp.',
};
const VERSAO_ATUAL = 'v1';
const FASES = ['sem_canal', 'sem_monetizar', 'monetizado'];
const FLOW = ['sim', 'nao'];

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

// ⚠️ O SDK do Resend não lança erro quando a API recusa: devolve { error }. Sempre conferir.
async function enviarEmail(opcoes) {
  if (process.env.MP_SEM_EMAIL === '1') return { id: 'sem-email-local' };
  const r = await new Resend(process.env.RESEND_API_KEY).emails.send(opcoes);
  if (r?.error) throw new Error(r.error.message || JSON.stringify(r.error));
  if (!r?.data?.id) throw new Error('resposta vazia do Resend');
  return r.data;
}

const token = () => crypto.randomBytes(18).toString('base64url');
const corta = (v, n) => (v == null ? null : String(v).slice(0, n) || null);
const soDigitos = v => String(v || '').replace(/\D/g, '');
const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
function zapOk(d) { return d.startsWith('55') ? (d.length === 12 || d.length === 13) : d.length >= 8 && d.length <= 15; }
function ipDe(req) { return corta(String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress, 60); }
const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function lerTemplate(nome, vars) {
  // Na Fase 4 o template vai pra emails/meta-prompts/ do servidor; aqui procura nos dois lugares.
  const locais = [path.join(__dirname, '..', 'emails', 'meta-prompts', nome + '.html')];
  const arq = locais.find(p => fs.existsSync(p));
  let html = fs.readFileSync(arq, 'utf8');
  for (const [k, v] of Object.entries(vars)) html = html.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), () => escHtml(v));
  return html;
}

async function mandarAcesso(lead, motivo) {
  const link = SITE + '?acesso=' + encodeURIComponent(lead.acesso);
  const sair = SITE.replace(/meta-prompts\/$/, 'api/meta-prompts') + '?sair=' + encodeURIComponent(lead.sair_token);
  const html = lerTemplate('boas-vindas', { PRIMEIRO_NOME: lead.nome, LINK: link, SAIR: sair, MOTIVO: motivo === 'reenvio' ? 'Você pediu o link de novo. É só clicar:' : 'A biblioteca já está aberta pra você. Guarde este e-mail: o botão abaixo abre tudo de novo, em qualquer aparelho.' });
  return enviarEmail({
    from: REMETENTE,
    to: lead.email,
    reply_to: RESPONDER_PARA,
    subject: motivo === 'reenvio' ? 'Seu link dos Meta-Prompts' : `${lead.nome}, a biblioteca de prompts está liberada`,
    html,
    text: `Olá, ${lead.nome}!\n\nAbra a biblioteca de Meta-Prompts por este link:\n${link}\n\nCopie o prompt, troque o que está entre [colchetes] e cole na IA.\n\nPara não receber mais e-mails: ${sair}\n`,
    headers: { 'List-Unsubscribe': `<${sair}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    tags: [{ name: 'origem', value: 'meta-prompts' }, { name: 'tipo', value: motivo === 'reenvio' ? 'reenvio' : 'boas-vindas' }],
  });
}

async function lerCorpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  return {};
}

// ── ações ──────────────────────────────────────────────────────────────────────
async function cadastro(req, res, b) {
  if (b.site) return res.status(200).json({ ok: true }); // campo-isca: robô recebe "ok" e nada é gravado
  const nome = String(b.nome || '').trim().split(/\s+/)[0].slice(0, 60);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const zap = soDigitos(b.whatsapp).slice(0, 16);
  if (nome.length < 2) return res.status(400).json({ error: 'Escreva o seu primeiro nome.' });
  if (!emailOk(email)) return res.status(400).json({ error: 'Confira o e-mail: parece que falta alguma parte.' });
  if (!zapOk(zap)) return res.status(400).json({ error: 'Confira o WhatsApp com DDD, por exemplo +55 (11) 91234-5678.' });
  if (b.aceite !== true) return res.status(400).json({ error: 'Para liberar, marque a caixa de aceite.' });

  // Já cadastrado: libera de novo, sem mexer nos dados guardados e sem contar como cadastro novo.
  const { data: existente, error: e1 } = await supabase.from(TABELA).select('id, acesso, nome').ilike('email', email.replace(/[\\%_]/g, '\\$&')).limit(1).maybeSingle();
  if (e1) throw new Error(e1.message);
  if (existente) return res.status(200).json({ id: existente.id, acesso: existente.acesso, nome: existente.nome, novo: false });

  const ip = ipDe(req);
  if (ip) {
    const desde = new Date(Date.now() - 3600e3).toISOString();
    const { count } = await supabase.from(TABELA).select('id', { count: 'exact', head: true }).eq('ip', ip).gte('created_at', desde);
    if ((count || 0) >= LIMITE_POR_IP_HORA) return res.status(429).json({ error: 'Muitos cadastros saindo deste endereço agora. Tente de novo daqui a pouco.' });
  }

  const o = b.origem && typeof b.origem === 'object' ? b.origem : {};
  const agora = new Date().toISOString();
  const registro = {
    acesso: token(), sair_token: token(), nome, email, whatsapp: zap,
    consentimento_texto: CONSENTIMENTO[VERSAO_ATUAL], consentimento_versao: VERSAO_ATUAL, consentimento_em: agora,
    utm_source: corta(o.utm_source, 120) || 'direto', utm_medium: corta(o.utm_medium, 120), utm_campaign: corta(o.utm_campaign, 160),
    utm_content: corta(o.utm_content, 160), utm_term: corta(o.utm_term, 160), src: corta(o.src, 120), sck: corta(o.sck, 120),
    fbclid: corta(o.fbclid, 400), gclid: corta(o.gclid, 400), referrer: corta(o.referrer, 400), entrada: corta(o.entrada, 400),
    fbp: corta(o.fbp, 120), fbc: corta(o.fbc, 500), ip, navegador: corta(req.headers['user-agent'], 300),
  };
  const { data: novo, error: e2 } = await supabase.from(TABELA).insert(registro).select('id, acesso, nome, email, sair_token').single();
  if (e2) {
    // duas abas cadastrando o mesmo e-mail ao mesmo tempo: a 2ª esbarra no índice único
    if (/duplicate|unique/i.test(e2.message)) {
      const { data: d } = await supabase.from(TABELA).select('id, acesso, nome').ilike('email', email.replace(/[\\%_]/g, '\\$&')).limit(1).maybeSingle();
      if (d) return res.status(200).json({ id: d.id, acesso: d.acesso, nome: d.nome, novo: false });
    }
    throw new Error(e2.message);
  }

  // Daqui pra baixo nada derruba o cadastro: o e-mail falhar não pode esconder que deu certo.
  try {
    const env = await mandarAcesso(novo, 'boas-vindas');
    await supabase.from(TABELA).update({ boas_vindas_id: env.id, boas_vindas_em: new Date().toISOString() }).eq('id', novo.id);
  } catch (e) {
    console.error('[meta-prompts] e-mail de boas-vindas falhou:', e.message);
    await supabase.from(TABELA).update({ boas_vindas_erro: corta(e.message, 500) }).eq('id', novo.id);
  }
  return res.status(200).json({ id: novo.id, acesso: novo.acesso, nome: novo.nome, novo: true });
}

async function quali(req, res, b) {
  const acesso = corta(b.acesso, 60);
  const dados = {};
  if (FASES.includes(b.fase)) dados.fase = b.fase;
  if (FLOW.includes(b.usa_flow)) dados.usa_flow = b.usa_flow;
  if (!acesso || !Object.keys(dados).length) return res.status(400).json({ error: 'Resposta inválida.' });
  dados.quali_em = new Date().toISOString(); dados.updated_at = dados.quali_em;
  const { data, error } = await supabase.from(TABELA).update(dados).eq('acesso', acesso).select('id');
  if (error) throw new Error(error.message);
  return res.status(data && data.length ? 200 : 404).json({ ok: !!(data && data.length) });
}

async function reenviar(req, res, b) {
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const resposta = { ok: true, msg: 'Se esse e-mail estiver cadastrado, o link chega em alguns minutos. Olhe também o spam e a aba Promoções.' };
  if (!emailOk(email)) return res.status(400).json({ error: 'Confira o e-mail.' });
  const { data: lead } = await supabase.from(TABELA).select('id, acesso, nome, email, sair_token, reenvios, ultimo_reenvio_em').ilike('email', email.replace(/[\\%_]/g, '\\$&')).limit(1).maybeSingle();
  // Sem dizer se o e-mail existe; no máximo 1 envio a cada 10 minutos por cadastro.
  if (!lead) return res.status(200).json(resposta);
  if (lead.ultimo_reenvio_em && Date.now() - new Date(lead.ultimo_reenvio_em).getTime() < 10 * 60e3) return res.status(200).json(resposta);
  try {
    await mandarAcesso(lead, 'reenvio');
    await supabase.from(TABELA).update({ reenvios: (lead.reenvios || 0) + 1, ultimo_reenvio_em: new Date().toISOString() }).eq('id', lead.id);
  } catch (e) { console.error('[meta-prompts] reenvio falhou:', e.message); }
  return res.status(200).json(resposta);
}

async function textos(req, res, acesso) {
  res.setHeader('Cache-Control', 'private, no-store');
  const { data: lead, error } = await supabase.from(TABELA).select('id, nome').eq('acesso', String(acesso).slice(0, 60)).maybeSingle();
  if (error) throw new Error(error.message);
  if (!lead) return res.status(404).json({ error: 'Esse link de acesso não vale mais. Faça o cadastro de novo com o mesmo e-mail.' });
  const { data: prompts, error: e2 } = await supabase.from('meta_prompts').select('id, prompt_text');
  if (e2) throw new Error(e2.message);
  const mapa = {};
  (prompts || []).forEach(p => { mapa[p.id] = p.prompt_text; });
  return res.status(200).json({ nome: lead.nome, textos: mapa });
}

async function sair(req, res, tk) {
  // Mesmo texto se o link já tinha sido usado (a pessoa já está fora) ou se o token não existe.
  const { error } = await supabase.from(TABELA).update({ descadastrado_em: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('sair_token', String(tk).slice(0, 60)).is('descadastrado_em', null);
  if (error) throw new Error(error.message);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pronto</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#07070f;color:#ececf6;font-family:system-ui,sans-serif;text-align:center;padding:24px">
<div style="max-width:460px"><h1 style="font-size:26px;margin:0 0 12px">Pronto, você saiu da lista.</h1>
<p style="color:#a3a3c2;line-height:1.6;margin:0 0 22px">Não vamos mais mandar e-mails de conteúdo pra você. A biblioteca de prompts continua aberta no seu navegador.</p>
<a href="${SITE}" style="color:#c9b8ff">Voltar para os Meta-Prompts</a></div></body></html>`);
}

async function formatoAntigo(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  const { data: classes, error } = await supabase.from('meta_classes')
    .select('id, title, class_date, description, created_at, meta_prompts ( id, name, description, prompt_text, tags, order_index )')
    .order('class_date', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  classes.forEach(c => { c.meta_prompts = (c.meta_prompts || []).sort((a, b) => a.order_index - b.order_index); });
  return res.status(200).json(classes);
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    if (req.method === 'GET') {
      if (q.acesso) return await textos(req, res, q.acesso);
      if (q.sair) return await sair(req, res, q.sair);
      if (MODO_ANTIGO) return await formatoAntigo(req, res);
      return res.status(400).json({ error: 'Pedido inválido.' });
    }
    if (req.method === 'POST') {
      // "sair" de um clique pelo botão do Gmail (List-Unsubscribe-Post) chega como POST com ?sair=
      if (q.sair) return await sair(req, res, q.sair);
      const b = await lerCorpo(req);
      if (b.acao === 'cadastro') return await cadastro(req, res, b);
      if (b.acao === 'quali') return await quali(req, res, b);
      if (b.acao === 'reenviar') return await reenviar(req, res, b);
      return res.status(400).json({ error: 'Pedido inválido.' });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[meta-prompts]', e.message);
    return res.status(500).json({ error: 'Não deu certo agora. Tente de novo em instantes.' });
  }
};
