// lib/narrativa-conta.js — conta do Narrativa IA: criar/reativar, revogar e recalcular o acesso.
// Fonte única usada por:
//   /api/narrativa-access              (compra avulsa do Narrativa — sem origin)
//   /api/webhook-hotmart?origem=COMBO  (Combo Narrativa + CenaDrop — origin 'combo')
//   /api/webhook-hotmart?origem=ESPELHO360 (plugin pago — conta "só plugins")
// O `origin` marca DE ONDE veio a conta, pra que o reembolso de um produto não
// derrube a conta que veio de outro (mesmo problema da licença dupla do CenaDrop).
//
// PACOTES (01/12/26, plano Espelho360): uma conta só e pacotes que ligam/desligam com a venda.
//   pacote_narrativa = true  → Narrativa360 em dia (todas as ferramentas)
//   plugin em dia            → linha status='ativa' e validade > agora em narrativa_plugin_chaves
//   active (pode entrar)     = pacote_narrativa OU algum plugin em dia   → recalcularAcesso()
// O app também confere a validade do plugin no middleware: plugin é pagamento único e vence sem webhook.

const { Resend }                  = require('resend');
const { pbkdf2Sync, randomBytes } = require('crypto');
const { renderEmail }             = require('../emails/render');
const { sendEmail }               = require('../emails/send');

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = pbkdf2Sync(password, salt, 100_000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

// Algum plugin (Espelho360 etc.) ativo e dentro da validade nessa conta?
async function temPluginEmDia(supabase, userId) {
  if (!userId) return false;
  const { count, error } = await supabase
    .from('narrativa_plugin_chaves')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'ativa')
    .gt('validade', new Date().toISOString());
  if (error) throw new Error('narrativa_plugin_chaves: ' + error.message);
  return (count || 0) > 0;
}

// active = pacote_narrativa || plugin em dia. Grava só se mudou. Devolve o estado final.
async function recalcularAcesso(supabase, userId) {
  const { data: u, error } = await supabase
    .from('narrativa_users').select('id, email, active, pacote_narrativa').eq('id', userId).single();
  if (error || !u) throw new Error('conta não encontrada: ' + userId);
  const plugin = await temPluginEmDia(supabase, userId);
  const active = !!u.pacote_narrativa || plugin;
  if (active !== !!u.active) {
    const { error: e2 } = await supabase.from('narrativa_users').update({ active }).eq('id', userId);
    if (e2) throw new Error(e2.message);
    console.log(`🔁 Acesso recalculado ${u.email}: active ${u.active} → ${active} (pacote ${!!u.pacote_narrativa}, plugin ${plugin})`);
  }
  return { active, pacote: !!u.pacote_narrativa, plugin };
}

// Chaves de plugin compradas ANTES da conta existir (bump: o aviso do plugin pode chegar antes do do Narrativa)
// ficam 'pendente' com o e-mail. Quando a conta aparece, liga todas as do mesmo e-mail que ainda estão na validade.
// (O app do Narrativa também liga no 1º login — fazer aqui deixa robusto pros dois lados.) Devolve quantas ligou.
async function vincularChavesPendentes(supabase, email, userId) {
  const { data, error } = await supabase.from('narrativa_plugin_chaves')
    .update({ user_id: userId, status: 'ativa', ativado_em: new Date().toISOString() })
    .eq('email', String(email).toLowerCase()).eq('status', 'pendente').is('user_id', null)
    .gt('validade', new Date().toISOString())
    .select('chave');
  if (error) throw new Error('narrativa_plugin_chaves: ' + error.message);
  if ((data || []).length) console.log(`🔗 ${data.length} chave(s) de plugin pendente(s) ligada(s) à conta ${email}`);
  return (data || []).length;
}

// "O Narrativa 360 foi liberado na sua conta" — quem tinha só um plugin e comprou o Narrativa (já tem senha).
// Template criado na fase de e-mails; até lá só registra no log, sem derrubar a liberação.
async function enviarLiberadoNaConta({ email, name = '' }) {
  let html;
  try {
    html = renderEmail('narrativa/liberado-na-conta', { PRIMEIRO_NOME: name.split(' ')[0] || 'tudo bem', EMAIL: email, LINK_ACESSO: 'https://narrativaia.com.br' });
  } catch (e) {
    console.warn(`⚠️ [narrativa-conta] template narrativa/liberado-na-conta ainda não existe — e-mail NÃO enviado p/ ${email}`);
    return false;
  }
  await sendEmail(new Resend(process.env.RESEND_API_KEY), {
    from: 'Narrativa IA <contato@cenadrop.com.br>', to: email,
    subject: '✨ O Narrativa 360 foi liberado na sua conta', html,
  });
  return true;
}

// Compra do Narrativa (avulso ou Combo): cria a conta (e manda o e-mail com a senha) ou liga o pacote na existente.
// SEMPRE grava pacote_narrativa = true — inclusive na conta que já existe e está ativa (quem tinha só o
// Espelho e comprou o Narrativa: antes o código não fazia nada nesse caso).
// Retorna { existing: true, liberado? } ou { created: true }. Lança em erro de banco ou de e-mail.
async function provisionarNarrativa(supabase, { email, name = '', phone = '', order = '', origin = null, purchasedAt = null, expiresAt = null }) {
  const { data: existing } = await supabase
    .from('narrativa_users')
    .select('id, active, origin, pacote_narrativa, name')
    .eq('email', email)
    .single();

  if (existing) {
    const tinhaSoPlugin = existing.pacote_narrativa === false;
    const upd = {};
    if (!existing.pacote_narrativa) upd.pacote_narrativa = true;
    if (!existing.active) upd.active = true;
    if (!existing.active || tinhaSoPlugin) {
      // Conta (re)ligada por um produto com origin passa a ser dele — o reembolso desse produto a desfaz.
      if (origin) {
        upd.origin = origin;
        if (purchasedAt) upd.purchased_at = purchasedAt;
        if (expiresAt)   upd.expires_at   = expiresAt;
      }
    } else if (origin && existing.origin === origin && expiresAt) {
      upd.expires_at = expiresAt;   // renovação do mesmo produto
    }
    if (phone) upd.phone = phone;   // backfill do WhatsApp em recompra
    if (Object.keys(upd).length) {
      const { error } = await supabase.from('narrativa_users').update(upd).eq('id', existing.id);
      if (error) throw new Error(error.message);
      console.log(`♻️ Usuário existente atualizado (${Object.keys(upd).join(',')}): ${email}`);
    } else {
      console.log(`ℹ️ Usuário já existe e ativo: ${email} — ordem ${order}`);
    }
    if (tinhaSoPlugin) await enviarLiberadoNaConta({ email, name: name || existing.name || '' });
    await vincularChavesPendentes(supabase, email, existing.id);
    return { existing: true, liberado: tinhaSoPlugin };
  }

  const password      = randomBytes(6).toString('hex');
  const password_hash = hashPassword(password);
  const row = { email, name, phone, password_hash, active: true, pacote_narrativa: true };
  if (origin) Object.assign(row, { origin, purchased_at: purchasedAt, expires_at: expiresAt });

  const { data: criada, error: insertError } = await supabase.from('narrativa_users').insert(row).select('id').single();
  if (insertError) throw new Error(insertError.message);
  await vincularChavesPendentes(supabase, email, criada.id);

  const resend    = new Resend(process.env.RESEND_API_KEY);
  const firstName = name.split(' ')[0];
  await sendEmail(resend, {
    from:    'Narrativa IA <contato@cenadrop.com.br>',
    to:      email,
    subject: '✨ Seu acesso ao Narrativa IA Studio está pronto',
    html:    renderEmail('narrativa/boas-vindas', {
      PRIMEIRO_NOME: firstName,
      EMAIL:         email,
      SENHA:         password,
      LINK_ACESSO:   'https://narrativaia.com.br',
    }),
  });

  console.log(`✅ Acesso Narrativa IA criado para ${email} — ordem ${order}`);
  return { created: true };
}

// Conta nova "só plugins" (comprou o Espelho360 avulso sem ter o Narrativa): pacote_narrativa=false, active=true.
// NÃO manda e-mail — quem chama (webhook do plugin) manda UM e-mail só, com login, senha e a chave já ativa.
// Retorna { id, password } da conta criada, ou { id, existing: true } se o e-mail já tinha conta.
async function criarContaSoPlugins(supabase, { email, name = '', phone = '', origin = 'plugin' }) {
  const { data: existing } = await supabase.from('narrativa_users').select('id').eq('email', email).maybeSingle();
  if (existing) return { id: existing.id, existing: true };
  const password = randomBytes(6).toString('hex');
  const { data, error } = await supabase.from('narrativa_users')
    .insert({ email, name, phone, password_hash: hashPassword(password), active: true, pacote_narrativa: false, origin, purchased_at: new Date().toISOString() })
    .select('id').single();
  if (error) throw new Error(error.message);
  console.log(`✅ Conta "só plugins" criada para ${email}`);
  return { id: data.id, password };
}

// Reembolso/cancelamento/chargeback do NARRATIVA: desliga só o pacote e recalcula o acesso —
// com plugin em dia a conta vira "só plugins" (continua entrando), sem plugin cai (active=false).
// Com `origin`, só a conta daquele produto (ex.: 'combo').
// Sem `origin` (compra avulsa), por e-mail mas NUNCA a conta do Combo (proteção mantida).
// Retorna quantas contas perderam o pacote do Narrativa.
async function revogarNarrativa(supabase, email, { origin = null } = {}) {
  let q = supabase.from('narrativa_users').update({ pacote_narrativa: false }).eq('email', email);
  q = origin ? q.eq('origin', origin) : q.or('origin.is.null,origin.neq.combo');
  const { data, error } = await q.select('id');
  if (error) throw new Error(error.message);
  for (const { id } of data || []) await recalcularAcesso(supabase, id);
  return (data || []).length;
}

module.exports = { provisionarNarrativa, revogarNarrativa, criarContaSoPlugins, temPluginEmDia, recalcularAcesso, vincularChavesPendentes };
