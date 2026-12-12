// api/webhook-hotmart.js — CenaDrop v7.0
// Eventos tratados:
//   COMPRA APROVADA  → gera chave + envia email
//   CANCELAMENTO     → desativa chave
//   CHARGEBACK       → desativa chave
//   RENOVAÇÃO        → mantém a chave, estende expires_at, sem reenviar e-mail
//   expires_at segue o PLANO (mensal/trimestral/anual) — ver calcExpiresAt()
//   EXPIRAÇÃO ANUAL  → desativa chave (Hotmart sinaliza via SUBSCRIPTION_CANCELLATION)
//   ?origem=COMBO    → Combo Narrativa IA + CenaDrop (produto 8736971, Black Friday 27/11):
//                      chave CenaDrop (source hotmart-COMBO) + conta Narrativa (origin 'combo');
//                      reembolso/cancelamento desfaz SÓ o que o Combo criou. Ver handleCombo().

const { createClient } = require('@supabase/supabase-js');
const { Resend } = require('resend');
const { renderEmail } = require('../emails/render');
const { sendEmail }   = require('../emails/send');
const { provisionarNarrativa, revogarNarrativa, criarContaSoPlugins, recalcularAcesso } = require('../lib/narrativa-conta');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

const resend = new Resend(process.env.RESEND_API_KEY);

// ─────────────────────────────────────────────────────────────
// ✅ PREENCHA QUANDO O DOMÍNIO ESTIVER VERIFICADO NO RESEND
// ─────────────────────────────────────────────────────────────
const EMAIL_FROM = 'CenaDrop <contato@cenadrop.com.br>';
// const EMAIL_FROM = 'CenaDrop <onboarding@resend.dev>'; // ← fallback temporário

// ─────────────────────────────────────────────────────────────
// ✅ HOTTOKS — um por conta Hotmart
// Rayner (RN): defina HOTMART_HOTTOK_RN nas env vars da Vercel
// Marcos (MC): defina HOTMART_HOTTOK_MC nas env vars da Vercel
// ─────────────────────────────────────────────────────────────
const HOTMART_HOTTOK_RN = process.env.HOTMART_HOTTOK_RN || process.env.HOTMART_HOTTOK || '';
const HOTMART_HOTTOK_MC = process.env.HOTMART_HOTTOK_MC || '';

// ─────────────────────────────────────────────────────────────
// Eventos de COMPRA APROVADA
// ─────────────────────────────────────────────────────────────
const APPROVED_EVENTS = [
  'PURCHASE_APPROVED',
  'PURCHASE_COMPLETE',
  'purchase.approved',
];

// ─────────────────────────────────────────────────────────────
// Eventos de CANCELAMENTO / CHARGEBACK / EXPIRAÇÃO
// ─────────────────────────────────────────────────────────────
const CANCEL_EVENTS = [
  'PURCHASE_CANCELED',  // grafia real da Hotmart v2 ("Compra cancelada") — a de baixo nunca chegava
  'PURCHASE_REFUNDED',
  'PURCHASE_CHARGEBACK',
  'PURCHASE_CANCELLED',
  'PURCHASE_PROTEST',
  'SUBSCRIPTION_CANCELLATION', // ← expiração anual sem renovação
];

// ─────────────────────────────────────────────────────────────
// Gerador de chave único
// ─────────────────────────────────────────────────────────────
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

// ─────────────────────────────────────────────────────────────
// Handler principal
// ─────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  // Rodada MENSAL do aviso de vencimento do Espelho360 (cron da Vercel, dia 1º). A Vercel manda
  // "Authorization: Bearer <CRON_SECRET>" sozinha; sem o segredo certo, não roda.
  if (req.method === 'GET' && req.query?.rotina === 'e360-avisos') {
    const auth = req.headers['authorization'] || '';
    if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).json({ error: 'Não autorizado' });
    try { return res.status(200).json({ ok: true, ...(await agendarAvisosE360()) }); }
    catch (e) { console.error('[Espelho360] rodada de avisos falhou:', e.message); return res.status(500).json({ ok: false, error: e.message }); }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Identifica a origem da chamada: ?origem=RN ou ?origem=MC
  // 01/12/26: aceita dígitos (ESPELHO360) — antes o [^A-Z] virava "ESPELHO" e a rota nunca casava.
  const origem = (req.query?.origem || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  // Validação do Hottok — aceita o token de qualquer uma das contas
  // O Combo pode estar na conta do Narrativa — aceita aquele hottok também, só pra ele.
  const validTokens = [HOTMART_HOTTOK_RN, HOTMART_HOTTOK_MC,
    // Espelho360 fica na conta Hotmart do Narrativa (Rayner, 01/12/26) → o hottok dela.
    ...(origem === 'COMBO' || origem === 'ESPELHO360' ? [process.env.HOTMART_HOTTOK_NARRATIVA] : [])].filter(Boolean);
  const hottok = req.headers['x-hotmart-hottok'] || req.query?.hottok || '';
  if (validTokens.length === 0 || !validTokens.includes(hottok)) {
    console.warn('[Hotmart] Hottok inválido:', hottok);
    return res.status(401).json({ error: 'Não autorizado' });
  }

  try {
    const body  = req.body;
    const event = body?.event || body?.type || '';
    const data  = body?.data  || body;

    console.log(`[Hotmart] Evento recebido: ${event}`);

    // ── COMPRA APROVADA ──────────────────────────────────────
    // ── COMBO (Narrativa IA + CenaDrop) — fluxo próprio ─────
    if (origem === 'COMBO') return await handleCombo(res, event, data);
    // ── ESPELHO360 (plugin pago do Narrativa 360) — fluxo próprio ─────
    if (origem === 'ESPELHO360') return await handleEspelho360(res, event, data);

    if (APPROVED_EVENTS.includes(event)) {
      const r = await aprovarCenadrop(data, origem);
      return res.status(r.status).json(r.body);
    }

    // ── CANCELAMENTO / CHARGEBACK / EXPIRAÇÃO ────────────────
    if (CANCEL_EVENTS.includes(event)) {
      const buyer = data?.buyer || data?.purchase?.buyer || data?.subscriber || data?.customer || {};
      const email = buyer.email || '';

      if (!email) {
        console.warn(`[Hotmart] Evento de cancelamento sem email: ${event}`);
        return res.status(200).json({ ok: true, message: 'Cancelamento sem email, ignorado' });
      }

      // Desativa as licenças ativas desse email — MAS NUNCA as do Elite (hotmart-EDA).
      // O Elite tem webhook próprio (eda-purchase.js); um reembolso/cancelamento do
      // CenaDrop avulso não pode derrubar a chave que veio do Elite (mesmo email).
      const { error } = await supabase
        .from('licenses')
        .update({
          status: 'inactive',
          active: false,
          notes: `Desativado automaticamente via Hotmart — evento: ${event} em ${new Date().toLocaleDateString('pt-BR')}`,
        })
        .eq('email', email)
        .eq('status', 'active')
        // nem a do Combo (hotmart-COMBO): ela só cai com o reembolso do próprio Combo.
        .not('source', 'in', '(hotmart-EDA,hotmart-COMBO)');

      if (error) {
        console.error(`[Hotmart] Erro ao desativar licença de ${email}:`, error);
        return res.status(500).json({ error: 'Erro ao desativar licença' });
      }

      console.log(`[Hotmart] Licença desativada para ${email} — evento: ${event}`);
      return res.status(200).json({ ok: true, message: `Licença desativada para ${email}` });
    }

    // ── EVENTO IGNORADO ──────────────────────────────────────
    console.log(`[Hotmart] Evento ignorado: ${event}`);
    return res.status(200).json({ ok: true, message: `Evento ${event} ignorado` });

  } catch (err) {
    console.error('[Hotmart] Erro interno:', err);
    return res.status(500).json({ error: 'Erro interno' });
  }
};


// ─────────────────────────────────────────────────────────────
// Aprovação CenaDrop: gera a chave (ou estende a existente) + e-mail.
// Usada pelo fluxo normal e pelo Combo. Devolve { status, body }.
// ─────────────────────────────────────────────────────────────
async function aprovarCenadrop(data, origem, productNameFixo) {
  const buyer = data?.buyer || data?.purchase?.buyer || data?.customer || {};
  const name        = buyer.name || buyer.full_name || 'Cliente';
  const email       = buyer.email || '';
  const phone       = buyer.phone || buyer.checkout_phone || '';
  const productName = productNameFixo || data?.product?.name || 'CenaDrop Flow';

  if (!email) return { status: 400, body: { error: 'Email não encontrado no payload' } };

  // Verifica se já tem chave ativa para esse email
  const { data: existing } = await supabase
    .from('licenses')
    .select('key, status')
    .eq('email', email)
    .eq('status', 'active')
    .single();

  const purchasedAt = new Date();
  const expiresAt   = calcExpiresAt(data, purchasedAt);

  if (existing) {
    // Já tem chave — estende a validade (nunca encurta) e, se não for
    // cobrança recorrente, reenvia o e-mail. Renovação do mensal todo mês
    // não pode mandar "Seu acesso chegou!" de novo.
    const { data: atual } = await supabase
      .from('licenses').select('expires_at').eq('key', existing.key).single();
    const atualMs = atual?.expires_at ? new Date(atual.expires_at).getTime() : 0;
    if (expiresAt.getTime() > atualMs) {
      await supabase.from('licenses')
        .update({ expires_at: expiresAt.toISOString() })
        .eq('key', existing.key);
    }
    const recorrencia = Number(data?.purchase?.recurrence_number) || 0;
    if (recorrencia > 1) {
      console.log(`[Hotmart] Renovação nº ${recorrencia} de ${email}: validade até ${expiresAt.toISOString()}`);
      return { status: 200, body: { ok: true, message: 'Renovação registrada' } };
    }
    await sendWelcomeEmail({ name, email, key: existing.key, productName });
    console.log(`[Hotmart] Chave já existente para ${email}, email reenviado`);
    return { status: 200, body: { ok: true, message: 'Chave já existente, email reenviado' } };
  }

  // Gera nova chave
  const key = await generateUniqueKey();

  await supabase.from('licenses').insert({
    key,
    email,
    name,
    phone,
    status:      'active',
    active:      true,
    source:      origem ? `hotmart-${origem}` : 'hotmart',
    product:     productName,
    created_at:  purchasedAt.toISOString(),
    expires_at:  expiresAt.toISOString(),
    notes: `Compra automática via Hotmart${origem ? ` (${origem})` : ''} em ${purchasedAt.toLocaleDateString('pt-BR')}`,
  });

  await sendWelcomeEmail({ name, email, key, productName });

  console.log(`[Hotmart] Nova chave gerada para ${email}: ${key}`);
  return { status: 200, body: { ok: true, key, email } };
}

// ─────────────────────────────────────────────────────────────
// COMBO Narrativa IA + CenaDrop (?origem=COMBO)
// Aprovada/completa → chave CenaDrop (mesma lógica do avulso, source hotmart-COMBO)
//                     + conta Narrativa (lib/narrativa-conta, origin 'combo').
// Cancelada/reembolsada/chargeback/fim da assinatura → desfaz SÓ o que é do Combo.
// Pedido de reembolso (PURCHASE_PROTEST) e boleto expirado NÃO revogam: espera a decisão.
// Erro em qualquer parte → 500, pra Hotmart reenviar (as duas partes são idempotentes).
// ─────────────────────────────────────────────────────────────
const COMBO_REVOKE_EVENTS = [
  'PURCHASE_CANCELED', 'PURCHASE_CANCELLED', 'PURCHASE_REFUNDED',
  'PURCHASE_CHARGEBACK', 'SUBSCRIPTION_CANCELLATION',
];

async function handleCombo(res, event, data) {
  const buyer = data?.buyer || data?.purchase?.buyer || data?.subscriber || data?.customer || {};
  const email = (buyer.email || '').trim();
  if (!email) {
    console.warn(`[Combo] Evento ${event} sem e-mail`);
    return res.status(APPROVED_EVENTS.includes(event) ? 400 : 200).json({ ok: false, error: 'Email não encontrado no payload' });
  }

  if (APPROVED_EVENTS.includes(event)) {
    const out = { cenadrop: null, narrativa: null }, erros = [];
    try {
      const r = await aprovarCenadrop(data, 'COMBO', 'CenaDrop Flow');
      if (r.status !== 200) throw new Error(r.body?.error || `status ${r.status}`);
      out.cenadrop = r.body;
    } catch (e) { erros.push(`cenadrop: ${e.message}`); }

    try {
      const purchasedAt = new Date();
      out.narrativa = await provisionarNarrativa(supabase, {
        email: email.toLowerCase(),
        name:  buyer.name || buyer.full_name || '',
        phone: buyer.phone || buyer.checkout_phone || '',
        order: data?.purchase?.transaction || '',
        origin: 'combo',
        purchasedAt: purchasedAt.toISOString(),
        expiresAt:   calcExpiresAt(data, purchasedAt).toISOString(),
      });
    } catch (e) { erros.push(`narrativa: ${e.message}`); }

    if (erros.length) {
      console.error(`[Combo] Falha ao liberar ${email}:`, erros.join(' | '));
      return res.status(500).json({ ok: false, ...out, erros });
    }
    console.log(`[Combo] Liberado CenaDrop + Narrativa para ${email}`);
    return res.status(200).json({ ok: true, ...out });
  }

  if (COMBO_REVOKE_EVENTS.includes(event)) {
    const erros = [];
    let chaves = 0, contas = 0;
    try {
      const { data: off, error } = await supabase.from('licenses')
        .update({
          status: 'inactive', active: false,
          notes: `Desativado automaticamente via Hotmart (Combo) — evento: ${event} em ${new Date().toLocaleDateString('pt-BR')}`,
        })
        .eq('email', email).eq('status', 'active').eq('source', 'hotmart-COMBO')
        .select('key');
      if (error) throw new Error(error.message);
      chaves = (off || []).length;
    } catch (e) { erros.push(`cenadrop: ${e.message}`); }

    try { contas = await revogarNarrativa(supabase, email.toLowerCase(), { origin: 'combo' }); }
    catch (e) { erros.push(`narrativa: ${e.message}`); }

    if (erros.length) {
      console.error(`[Combo] Falha ao revogar ${email}:`, erros.join(' | '));
      return res.status(500).json({ ok: false, erros });
    }
    console.log(`[Combo] Revogado ${email} — ${event}: ${chaves} chave(s), ${contas} conta(s) Narrativa`);
    return res.status(200).json({ ok: true, revogado: { chaves, contas_narrativa: contas } });
  }

  console.log(`[Combo] Evento ignorado: ${event}`);
  return res.status(200).json({ ok: true, message: `Evento ${event} ignorado` });
}

// ─────────────────────────────────────────────────────────────
// ESPELHO360 (?origem=ESPELHO360) — plugin pago do Narrativa 360 (01/12/26).
// Pagamento único, 12 meses. 3 ofertas no mesmo produto, identificadas pelo código da oferta
// (data.purchase.offer.code) nas env vars HOTMART_E360_OFERTA_BUMP / _AVULSO / _RENOVACAO.
// Oferta desconhecida = avulso (e fica no log).
// Aprovada/completa:
//   renovação → estende a chave mais recente do e-mail: validade = max(validade, agora) + 12 meses (sem chave → cria)
//   bump/avulso → idempotente pela transação; gera chave E360-XXXX-XXXX (12 meses) e:
//     com conta → liga na conta (status ativa) + recalcularAcesso
//     sem conta (avulso OU bump) → cria conta "só plugins" (pacote_narrativa=false) e manda UM e-mail com login+senha+chave.
//       Bump também: desde 12/12/26 o bump aparece no checkout do CenaDrop, onde NÃO vem Narrativa junto (antes ficava
//       'pendente' esperando uma conta que nunca chegava). Quando vem no checkout do Narrativa, qualquer ordem dá certo:
//       Espelho antes → o provisionarNarrativa acha a conta só-plugins, liga o pacote e manda "liberado na conta";
//       Narrativa antes → o Espelho acha a conta e só ativa. Chegada simultânea → e-mail é UNIQUE, um insert falha,
//       500, a Hotmart reenvia e o reenvio cai no caminho de conta existente.
// Cancelada/reembolsada/chargeback → revoga SÓ a chave dessa transação e recalcula (não mexe no Narrativa360).
// Protesto (pedido de reembolso) e boleto expirado NÃO revogam.
// Erro → 500 pra Hotmart reenviar (tudo idempotente).
// ─────────────────────────────────────────────────────────────
const E360_REVOKE_EVENTS = ['PURCHASE_CANCELED', 'PURCHASE_CANCELLED', 'PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK'];
const E360_PLUGIN = 'espelho360';
const E360_FROM = 'Narrativa 360 <contato@cenadrop.com.br>';

function e360Oferta(data) {
  const cod = String(data?.purchase?.offer?.code || '').trim();
  const mapa = {
    [process.env.HOTMART_E360_OFERTA_BUMP || '__sem_bump__']: 'bump',
    [process.env.HOTMART_E360_OFERTA_AVULSO || '__sem_avulso__']: 'avulso',
    [process.env.HOTMART_E360_OFERTA_RENOVACAO || '__sem_renov__']: 'renovacao',
  };
  if (cod && mapa[cod]) return mapa[cod];
  console.warn(`[Espelho360] Oferta desconhecida "${cod || '(sem código)'}" — tratada como avulso`);
  return 'avulso';
}

function e360GerarChave() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sem 0/O/1/I
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `E360-${seg()}-${seg()}`;
}

async function e360ChaveUnica() {
  for (let i = 0; i < 20; i++) {
    const k = e360GerarChave();
    const { data } = await supabase.from('narrativa_plugin_chaves').select('id').eq('chave', k).maybeSingle();
    if (!data) return k;
  }
  throw new Error('não consegui gerar chave única');
}

const e360MaisDoze = (base) => { const d = new Date(base); d.setMonth(d.getMonth() + 12); return d; };
const e360Data = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

// E-mails do Espelho360 (templates em emails/espelho360/*.html — fase 3, com 1 teste pro Rayner antes de ligar).
// Template que ainda não existe → só registra no log; a liberação nunca depende do e-mail.
async function e360Email(template, para, assunto, vars) {
  let html;
  try { html = renderEmail(template, vars); }
  catch (e) { console.warn(`[Espelho360] template ${template} ainda não existe — e-mail NÃO enviado p/ ${para}`); return false; }
  await sendEmail(resend, { from: E360_FROM, to: para, subject: assunto, html });
  console.log(`[Espelho360] e-mail ${template} → ${para}`);
  return true;
}

// ── Aviso de vencimento: rodada MENSAL (ideia do Rayner, 02/12/26) ─────────────────────────────
// Não roda todo dia: a cada rodada pega as chaves em dia cujo aviso (vencimento − 15 dias) cai antes da
// PRÓXIMA rodada e agenda o e-mail de cada uma no Resend pra data exata (o Resend agenda até 30 dias).
// Quem já está a menos de 15 dias recebe em minutos. Quem está longe entra numa rodada seguinte.
// Renovou ou foi revogado antes do aviso → o agendamento é cancelado (e360CancelarAviso).
const E360_AVISO_DIAS = 15;
const E360_JANELA_DIAS = 29.5;   // teto do Resend é 30 dias; o que passar disso cai na rodada seguinte (no máximo ~1 dia de atraso)

async function agendarAvisosE360() {
  const agora = Date.now();
  const { data: rows, error } = await supabase.from('narrativa_plugin_chaves')
    .select('id, chave, email, validade, status, aviso_resend_id, aviso_agendado_para')
    .eq('plugin', E360_PLUGIN).in('status', ['ativa', 'pendente']).is('aviso_resend_id', null)
    .gt('validade', new Date(agora).toISOString());
  if (error) throw new Error(error.message);
  const agendados = [], depois = [];
  for (const r of rows || []) {
    const avisoEm = new Date(r.validade).getTime() - E360_AVISO_DIAS * 864e5;
    if (avisoEm > agora + E360_JANELA_DIAS * 864e5) { depois.push(r.chave); continue; }
    const quando = new Date(Math.max(avisoEm, agora + 5 * 60e3));   // já dentro dos 15 dias → em 5 minutos
    const { data: u } = await supabase.from('narrativa_users').select('name').eq('email', r.email).maybeSingle();
    const html = renderEmail('espelho360/aviso-vencimento', {
      PRIMEIRO_NOME: String(u?.name || '').split(' ')[0] || 'tudo bem',
      VALIDADE: e360Data(r.validade),
      LINK_RENOVACAO: process.env.HOTMART_E360_LINK_RENOVACAO || 'https://narrativaia.com.br',
    });
    // scheduled_at (snake): o SDK 3.5 repassa o objeto cru pra API — "scheduledAt" seria ignorado e o e-mail sairia NA HORA.
    const resp = await resend.emails.send({ from: E360_FROM, to: r.email, subject: `⏳ Seu Espelho360 vence em ${e360Data(r.validade)}`, html, scheduled_at: quando.toISOString() });
    if (resp?.error) { console.error(`[Espelho360] aviso ${r.chave} não agendado:`, resp.error.message); continue; }
    await supabase.from('narrativa_plugin_chaves').update({ aviso_resend_id: resp.data.id, aviso_agendado_para: quando.toISOString() }).eq('id', r.id);
    agendados.push({ chave: r.chave, quando: quando.toISOString() });
  }
  console.log(`[Espelho360] rodada de avisos: ${agendados.length} agendado(s), ${depois.length} pra próxima rodada`);
  return { agendados, proxima_rodada: depois.length };
}

// Cancela o aviso ainda não enviado (renovação ou revogação antes da data) e limpa as colunas.
async function e360CancelarAviso(row) {
  if (!row?.aviso_resend_id) return;
  if (row.aviso_agendado_para && new Date(row.aviso_agendado_para).getTime() > Date.now()) {
    const r = await fetch(`https://api.resend.com/emails/${row.aviso_resend_id}/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } });
    console.log(`[Espelho360] aviso ${row.aviso_resend_id} cancelado (${r.status})`);
  }
  await supabase.from('narrativa_plugin_chaves').update({ aviso_resend_id: null, aviso_agendado_para: null }).eq('id', row.id);
}

async function handleEspelho360(res, event, data) {
  const buyer = data?.buyer || data?.purchase?.buyer || data?.customer || {};
  const email = String(buyer.email || '').trim().toLowerCase();
  const nome = buyer.name || buyer.full_name || '';
  const primeiro = nome.split(' ')[0] || 'tudo bem';
  const transacao = String(data?.purchase?.transaction || '').trim() || null;

  if (!email) {
    console.warn(`[Espelho360] Evento ${event} sem e-mail`);
    return res.status(APPROVED_EVENTS.includes(event) ? 400 : 200).json({ ok: false, error: 'Email não encontrado no payload' });
  }

  try {
    if (APPROVED_EVENTS.includes(event)) {
      const oferta = e360Oferta(data);
      const agora = new Date();

      // Idempotente: a Hotmart reenvia o mesmo aviso (APPROVED + COMPLETE, retentativas).
      if (transacao) {
        const { data: ja } = await supabase.from('narrativa_plugin_chaves').select('chave').eq('transacao', transacao).limit(1);
        if (ja && ja.length) {
          console.log(`[Espelho360] Transação ${transacao} já processada (${ja[0].chave}) — nada a fazer`);
          return res.status(200).json({ ok: true, message: 'Transação já processada', chave: ja[0].chave });
        }
      }

      const { data: conta } = await supabase.from('narrativa_users').select('id, email, name').eq('email', email).maybeSingle();

      // ── renovação: estende a chave mais recente (em dia ou não) que não foi revogada
      if (oferta === 'renovacao') {
        const { data: anteriores } = await supabase.from('narrativa_plugin_chaves').select('*')
          .eq('email', email).eq('plugin', E360_PLUGIN).neq('status', 'revogada')
          .order('validade', { ascending: false }).limit(1);
        const ant = anteriores && anteriores[0];
        if (ant) {
          const base = new Date(Math.max(new Date(ant.validade).getTime(), agora.getTime()));
          const validade = e360MaisDoze(base);
          const upd = { validade: validade.toISOString(), transacao, motivo: `renovado ${e360Data(agora)} (antes: ${ant.transacao || '—'})` };
          if (conta && !ant.user_id) Object.assign(upd, { user_id: conta.id, status: 'ativa', ativado_em: agora.toISOString() });
          const { error } = await supabase.from('narrativa_plugin_chaves').update(upd).eq('id', ant.id);
          if (error) throw new Error(error.message);
          await e360CancelarAviso(ant);   // aviso de vencimento antigo não vale mais
          const uid = upd.user_id || ant.user_id;
          if (uid) await recalcularAcesso(supabase, uid);
          await e360Email('espelho360/renovado', email, `🪞 Espelho360 renovado até ${e360Data(validade)}`,
            { PRIMEIRO_NOME: primeiro, VALIDADE: e360Data(validade), CHAVE: ant.chave, LINK_ACESSO: 'https://narrativaia.com.br' });
          console.log(`[Espelho360] Renovação ${email}: ${ant.chave} até ${validade.toISOString()}`);
          return res.status(200).json({ ok: true, renovado: ant.chave, validade: validade.toISOString() });
        }
        console.log(`[Espelho360] Renovação de ${email} sem chave anterior — criando chave nova`);
      }

      // ── bump / avulso (ou renovação sem chave anterior): chave nova de 12 meses
      const chave = await e360ChaveUnica();
      const validade = e360MaisDoze(agora);
      const origemChave = oferta === 'renovacao' ? 'renovacao' : oferta;
      let userId = conta ? conta.id : null, status = conta ? 'ativa' : 'pendente', senha = null, caminho;

      if (!conta) {
        const nova = await criarContaSoPlugins(supabase, { email, name: nome, phone: buyer.phone || buyer.checkout_phone || '', origin: E360_PLUGIN });
        userId = nova.id; status = 'ativa'; senha = nova.password || null;
        caminho = 'conta-nova';
      } else {
        caminho = 'conta-existente';
      }

      const { error } = await supabase.from('narrativa_plugin_chaves').insert({
        chave, plugin: E360_PLUGIN, email, user_id: userId, origem: origemChave, transacao, status,
        validade: validade.toISOString(), ativado_em: status === 'ativa' ? agora.toISOString() : null,
      });
      if (error) throw new Error(error.message);
      if (userId) await recalcularAcesso(supabase, userId);

      const vars = { PRIMEIRO_NOME: primeiro, EMAIL: email, CHAVE: chave, VALIDADE: e360Data(validade), LINK_ACESSO: 'https://narrativaia.com.br' };
      if (caminho === 'conta-nova')
        await e360Email('espelho360/boas-vindas', email, '🪞 Seu Espelho360 está pronto — acesso ao Narrativa 360', { ...vars, SENHA: senha || '(use a sua senha atual)' });
      else
        await e360Email('espelho360/ativado', email, '🪞 Espelho360 ativado na sua conta', vars);

      console.log(`[Espelho360] ${origemChave} ${email}: ${chave} (${caminho}, ${status}) até ${validade.toISOString()}`);
      return res.status(200).json({ ok: true, chave, status, caminho, origem: origemChave });
    }

    if (E360_REVOKE_EVENTS.includes(event)) {
      if (!transacao) {
        console.warn(`[Espelho360] ${event} sem transação (${email}) — não revoguei nada`);
        return res.status(200).json({ ok: true, message: 'Sem transação: nada revogado' });
      }
      const { data: off, error } = await supabase.from('narrativa_plugin_chaves')
        .update({ status: 'revogada', revogado_em: new Date().toISOString(), motivo: event })
        .eq('transacao', transacao).neq('status', 'revogada').select('id, chave, user_id, aviso_resend_id, aviso_agendado_para');
      if (error) throw new Error(error.message);
      for (const r of off || []) { await e360CancelarAviso(r); if (r.user_id) await recalcularAcesso(supabase, r.user_id); }
      console.log(`[Espelho360] ${event} ${email} (${transacao}): ${(off || []).length} chave(s) revogada(s)`);
      return res.status(200).json({ ok: true, revogadas: (off || []).map(r => r.chave) });
    }

    console.log(`[Espelho360] Evento ignorado: ${event}`);
    return res.status(200).json({ ok: true, message: `Evento ${event} ignorado` });
  } catch (err) {
    console.error(`[Espelho360] Falha (${event}, ${email}):`, err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
}

// ─────────────────────────────────────────────────────────────
// Validade da chave conforme o plano da assinatura.
// É INFORMATIVA (painel/suporte): quem corta o acesso é o
// SUBSCRIPTION_CANCELLATION da Hotmart, não esta data.
// 1º a data da próxima cobrança que a Hotmart manda; senão, o nome
// do plano ("CenaDrop Flow — Mensal" etc.); sem pista, 1 ano (produto antigo).
// ─────────────────────────────────────────────────────────────
function calcExpiresAt(data, from) {
  const proxima = Number(data?.purchase?.date_next_charge);
  if (proxima > from.getTime()) return new Date(proxima);

  const plano = [
    data?.subscription?.plan?.name,
    data?.purchase?.offer?.name,
    data?.purchase?.offer?.description,
  ].filter(Boolean).join(' ').toLowerCase();

  const meses = /mensal/.test(plano)     ? 1
              : /trimestral/.test(plano) ? 3
              : /semestral/.test(plano)  ? 6
              : 12;
  const d = new Date(from);
  d.setMonth(d.getMonth() + meses);
  return d;
}

// ─────────────────────────────────────────────────────────────
// Email de boas-vindas com a chave
// ─────────────────────────────────────────────────────────────
async function sendWelcomeEmail({ name, email, key, productName }) {
  const firstName = (name || '').split(' ')[0] || 'tudo bem';
  // sendEmail (não resend.emails.send) — lança se o Resend recusar, senão o
  // comprador fica sem a chave e o log não registra nada.
  await sendEmail(resend, {
    from: EMAIL_FROM,
    to: email,
    subject: `🎬 Seu acesso ao ${String(productName).replace(/CenaDrop Flow/g, 'CenaDrop One')} chegou!`,   // 15/11/26: nome novo (v11); o produto gravado na licença segue igual
    // Template tonal (padrão Narrativa) em emails/cenadrop/boas-vindas.html —
    // 3 passos de instalação (com dica do manifest.json), link do manual e
    // suporte no WhatsApp. Fonte única; editar o .html, não HTML inline.
    html: renderEmail('cenadrop/boas-vindas', {
      PRIMEIRO_NOME: firstName,
      CHAVE: key,
      LINK_DOWNLOAD: 'https://cenadrop.com.br/download',
    }),
  });
}
