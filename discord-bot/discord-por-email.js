/**
 * 29/12/26 — o mesmo aluno pode ter o Discord ligado em UMA ferramenta só: na chave do One/Multi (`licenses`)
 * ou na conta do Narrativa (`narrativa_users`). Ex.: entrou na A SALA pela chave do One e nunca usou o NV-XXXX.
 * Antes o chamado do Narrativa caía no e-mail mesmo com a pessoa no servidor (caso N-5CEX, 29/12).
 *
 * Aqui se acha o Discord pelo MESMO e-mail no outro cadastro. Só LÊ: nada é gravado na conta do aluno.
 * Trava: o e-mail com mais de um Discord diferente não decide (devolve null → segue como antes).
 */

// e-mail igual sem diferença de maiúscula; % e _ do e-mail não podem virar curinga no ILIKE
const padraoEmail = (email) => String(email || '').trim().replace(/[\\%_]/g, (c) => `\\${c}`);

async function discordsDoEmail(db, tabela, email) {
  if (!String(email || '').trim()) return [];
  const { data, error } = await db().from(tabela).select('discord_id').ilike('email', padraoEmail(email)).not('discord_id', 'is', null);
  if (error) { console.error(`[Discord por e-mail] ${tabela}:`, error.message); return []; }
  return [...new Set((data || []).map((r) => r.discord_id).filter(Boolean))];
}

/** o Discord do aluno: o do próprio cadastro; sem ele, o ÚNICO achado pelo mesmo e-mail na outra tabela */
async function discordDoAluno(db, { discordProprio, email, outraTabela }) {
  if (discordProprio) return { id: discordProprio, pelo: null };
  const achados = await discordsDoEmail(db, outraTabela, email);
  return achados.length === 1 ? { id: achados[0], pelo: outraTabela } : { id: null, pelo: null };
}

/** os e-mails ligados a um Discord numa tabela (pra achar a conta da outra ferramenta) */
async function emailsDoDiscord(db, tabela, discordId) {
  if (!discordId) return [];
  const { data, error } = await db().from(tabela).select('email').eq('discord_id', discordId);
  if (error) { console.error(`[Discord por e-mail] e-mails de ${tabela}:`, error.message); return []; }
  return [...new Set((data || []).map((r) => String(r.email || '').trim().toLowerCase()).filter(Boolean))];
}

/** linhas de `tabela` com o mesmo e-mail de quem tem esse Discord em `tabelaDoDiscord` (só se for 1 e-mail) */
async function porEmailDoDiscord(db, { discordId, tabelaDoDiscord, tabela, campos }) {
  const emails = await emailsDoDiscord(db, tabelaDoDiscord, discordId);
  if (emails.length !== 1) return [];
  const { data, error } = await db().from(tabela).select(campos).ilike('email', padraoEmail(emails[0]));
  if (error) { console.error(`[Discord por e-mail] ${tabela}:`, error.message); return []; }
  return data || [];
}

const ONDE = { licenses: 'pela chave do CenaDrop (mesmo e-mail)', narrativa_users: 'pela conta do Narrativa (mesmo e-mail)' };

module.exports = { discordDoAluno, porEmailDoDiscord, padraoEmail, ONDE };
