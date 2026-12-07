// lib/plugin-chaves.js — chaves de plugin do Narrativa 360 (Espelho360 e os próximos), usadas pelo Admin › Narrativa › Plugins.
// O webhook (api/webhook-hotmart.js › handleEspelho360) tem a mesma geração de chave e os mesmos e-mails;
// mudou um, mudar o outro (mesmo alfabeto E360-XXXX-XXXX, sem 0/O/1/I).

const { Resend }      = require('resend');
const { renderEmail } = require('../emails/render');
const { sendEmail }   = require('../emails/send');

const FROM = 'Narrativa 360 <contato@cenadrop.com.br>';
const LINK_ACESSO = 'https://narrativaia.com.br';

function gerarChave(prefixo = 'E360') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `${prefixo}-${seg()}-${seg()}`;
}

async function chaveUnica(supabase, prefixo = 'E360') {
  for (let i = 0; i < 20; i++) {
    const k = gerarChave(prefixo);
    const { data } = await supabase.from('narrativa_plugin_chaves').select('id').eq('chave', k).maybeSingle();
    if (!data) return k;
  }
  throw new Error('não consegui gerar chave única');
}

const maisMeses = (base, meses) => { const d = new Date(base); d.setMonth(d.getMonth() + meses); return d; };
const dataBR = (d) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

// Manda o e-mail certo pro estado da chave: ligada a uma conta → "ativado"; sem conta → "pendente".
// (A senha da conta não é reenviada — fica guardada só como hash; quem esqueceu usa "Esqueci minha senha".)
async function enviarEmailChave(supabase, row) {
  const { data: u } = await supabase.from('narrativa_users').select('name').eq('email', row.email).maybeSingle();
  const vars = { PRIMEIRO_NOME: String(u?.name || '').split(' ')[0] || 'tudo bem', EMAIL: row.email, CHAVE: row.chave, VALIDADE: dataBR(row.validade), LINK_ACESSO };
  const ligada = row.user_id && row.status === 'ativa';
  const template = ligada ? 'espelho360/ativado' : 'espelho360/pendente';
  const assunto  = ligada ? '🪞 Espelho360 ativado na sua conta' : '🪞 Seu Espelho360 está garantido';
  await sendEmail(new Resend(process.env.RESEND_API_KEY), { from: FROM, to: row.email, subject: assunto, html: renderEmail(template, vars) });
  return template;
}

// Cancela o aviso de vencimento ainda não enviado (rodada mensal agenda no Resend) e limpa as colunas.
async function cancelarAviso(supabase, row) {
  if (!row?.aviso_resend_id) return;
  if (row.aviso_agendado_para && new Date(row.aviso_agendado_para).getTime() > Date.now()) {
    await fetch(`https://api.resend.com/emails/${row.aviso_resend_id}/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` } }).catch(() => {});
  }
  await supabase.from('narrativa_plugin_chaves').update({ aviso_resend_id: null, aviso_agendado_para: null }).eq('id', row.id);
}

module.exports = { chaveUnica, maisMeses, dataBR, enviarEmailChave, cancelarAviso };
