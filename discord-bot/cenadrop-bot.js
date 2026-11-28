/**
 * CenaDrop Bot — comunidade/suporte do CenaDrop (servidor separado do EDA)
 * - /ativar <chave>        → confere a licença, liga o Discord à chave e dá o cargo Cliente
 * - /minha-chave <e-mail>  → reenvia a chave ativa para o e-mail da compra
 * - Quem sai e volta recupera o cargo sozinho (pelo discord_id gravado na licença)
 * - A cada 30 min confere quem tem o cargo: chave desativada (reembolso, cancelamento,
 *   desativada no Admin) perde o cargo; chave reativada recebe de volta.
 *   `!conferir` no servidor Staff roda na hora.
 * - Versão nova no version.json → anúncio no #avisos (com @Cliente) + atualiza o fixado.
 *   `!aviso <texto>` no Staff publica no #avisos como Equipe CenaDrop.
 * - `!geral <texto>` e `!responder <link> <texto>` no Staff: a equipe fala no servidor sem aparecer.
 * - Botões 🔕 só suporte / 💬 comunidade: tiram/devolvem o cargo Comunidade (#geral e #dicas).
 * - Cargo @Multi (28/11/26): automático pela tabela multi_uso + botão 🖥️ "Também uso o Multi"; versão nova do Multi
 *   (versao.json do programa) → anúncio no #avisos só com @Multi. `!aviso multi <texto>` marca só o @Multi.
 * - Tudo fica registrado no #ativacoes do servidor Staff
 *
 * Env: CENADROP_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY, RESEND_API_KEY
 */

const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { createClient } = require('@supabase/supabase-js');

const APP_ID       = '1555368816140361778';
const GUILD_ID     = '1555365917578240130';
const STAFF_GUILD  = '1555367221541208105';
const ROLE_CLIENTE = '1555372672534454282';
const ROLE_COMUNIDADE = '1557134048491606147';
// A SALA (28/11/26): @Multi = quem USA o programa CenaDrop Multi. A chave CD- é a mesma do One, então o sinal vem da tabela
// multi_uso (o programa anota a chave ao conferir — api/admin.js 'multi-discord') ou do botão 🖥️ "Também uso o Multi".
// A conferência só DÁ o @Multi (não tira de quem marcou no botão); perder o cargo CenaDrop tira o @Multi junto.
const ROLE_MULTI = '1576262412397711441';
const MULTI_VERSAO_JSON = 'https://cenadrop-instalado-downloads.vercel.app/versao.json';
const MULTI_JA_ANUNCIADA = '1.0.2';   // versões até esta não são anunciadas (o @Multi nasceu depois delas)
const ROLE_NARRATIVA = '1576118645355061348';   // A SALA (28/11/26): quem também é cliente do Narrativa não perde a Comunidade // vê #geral e #dicas; quem escolhe "só suporte" fica sem
const CH = {
  geral:    '1555365918278684775',
  suporte:  '1555372720517283931',
  vitrine:  '1555372703131766795',
  ativacoes: '1555372746572177519', // servidor Staff
};
const PLANOS   = 'https://www.cenadrop.com.br/planos';
const TEMPLATE = 'https://www.cenadrop.com.br/emails/cenadrop/reenvio-chave.html';
const COR = 0x7C3AED;
const CONFERIR_A_CADA = 30 * 60 * 1000;
const AVISOS = '1555372692742340718';
const MSG_VERSAO_ATUAL = '1556739461893849099'; // embed fixado "Versão atual" no #avisos
const VERSION_JSON = 'https://darkflow-server.vercel.app/cenadrop/version.json';

// Linhas da tabela licenses que não são CenaDrop
const PRODUTOS_FORA = new Set(['nx_visit', 'nxsaude']);

const db = () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const ativa = (l) => l.active !== false && l.status !== 'inactive';
const ehCenaDrop = (l) => !PRODUTOS_FORA.has(l.product) && !/test postback/i.test(l.product || '');
// 13/10/26 — o aluno digita a chave sem hífen, com espaço ou minúscula (caso real: "CD7…D8JE" de uma chave
// CD-7D5F-V5V4-D8JE ativa → "chave inexistente" 2x). Aceita qualquer separador e monta o formato do banco.
const normalizarChave = (texto) => {
  const bruto = String(texto || '').trim().toUpperCase();
  const so = bruto.replace(/[^A-Z0-9]/g, '');
  if (/^CD[A-Z0-9]{12}$/.test(so)) return `CD-${so.slice(2, 6)}-${so.slice(6, 10)}-${so.slice(10)}`;
  if (/^RN\d{6}$/.test(so)) return `RN-${so.slice(2)}`;
  return bruto;
};
const mascarar = (k) => k.length > 8 ? `${k.slice(0, 3)}…${k.slice(-4)}` : '…';
const mascararEmail = (e) => e.replace(/^(.).*?(.)?@/, (_, a, b) => `${a}***${b || ''}@`);
// chaves (entre as dadas) que o programa CenaDrop Multi já conferiu
async function chavesDoMulti(chaves) {
  if (!chaves.length) return new Set();
  const { data, error } = await db().from('multi_uso').select('chave').in('chave', chaves);
  if (error) throw error;
  return new Set((data || []).map((r) => r.chave));
}

const client = new Client({ intents: [
  GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers,
  GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
] });

async function logStaff(texto) {
  try {
    const ch = await client.channels.fetch(CH.ativacoes);
    await ch.send({ content: texto, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('[CenaDrop] falha ao registrar no Staff:', err.message);
  }
}

function botoesPreferencia() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('pref:suporte').setStyle(ButtonStyle.Secondary).setLabel('Só quero suporte e avisos').setEmoji('🔕'),
    new ButtonBuilder().setCustomId('pref:comunidade').setStyle(ButtonStyle.Secondary).setLabel('Quero participar da comunidade').setEmoji('💬'),
  )];
}

function botaoPlanos() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ver planos').setEmoji('🛒').setURL(PLANOS),
  )];
}

const comandos = [
  new SlashCommandBuilder()
    .setName('ativar')
    .setDescription('Libere a comunidade e o suporte com a sua chave do CenaDrop')
    .addStringOption((o) => o.setName('chave').setDescription('Sua chave (ex.: CD-XXXX-XXXX-XXXX)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('minha-chave')
    .setDescription('Reenvia a sua chave para o e-mail usado na compra')
    .addStringOption((o) => o.setName('email').setDescription('O e-mail da compra').setRequired(true)),
].map((c) => c.toJSON());

// ── /ativar ─────────────────────────────────────────────────────────────────
async function ativar(inter) {
  const chave = normalizarChave(inter.isModalSubmit() ? inter.fields.getTextInputValue('chave') : inter.options.getString('chave'));
  const user = inter.user;
  // A SALA (28/11/26): o aluno do Narrativa colou o código NV- no botão do CenaDrop → mostra o botão certo
  if (/^NV-?[A-Z2-9]{4}$/i.test(chave || '')) {
    return inter.editReply({ content: '📝 Esse é o código do **Narrativa IA**. Aqui no #ativar-acesso, use o botão **🔑 Ativar o Narrativa** (no bloco "Cliente do Narrativa IA? Ative aqui") e cole o código lá.' });
  }

  const { data: lic, error } = await db()
    .from('licenses')
    .select('key, email, name, active, status, source, product, discord_id')
    .eq('key', chave)
    .maybeSingle();
  if (error) throw error;

  if (!lic || !ehCenaDrop(lic)) {
    await logStaff(`❓ /ativar com chave inexistente · **${user.username}** \`${user.id}\` · \`${mascarar(chave)}\``);
    return inter.editReply({
      content: '❌ **Não encontrei essa chave.**\nConfira se copiou inteira, no formato `CD-XXXX-XXXX-XXXX`.\nNão tem a chave em mãos? Use `/minha-chave` com o e-mail da compra.',
    });
  }

  if (!ativa(lic)) {
    await logStaff(`⛔ /ativar com chave desativada · **${user.username}** \`${user.id}\` · ${mascararEmail(lic.email || '')} · ${lic.source || ''}`);
    return inter.editReply({
      content: '⛔ **Essa chave está desativada.** Isso acontece quando a assinatura foi cancelada ou reembolsada.\nPara voltar a usar o CenaDrop, escolha um plano:',
      components: botaoPlanos(),
    });
  }

  if (lic.discord_id && lic.discord_id !== user.id) {
    await logStaff(`⚠️ **Chave já ligada a outro Discord** · tentou: **${user.username}** \`${user.id}\` · dono atual: \`${lic.discord_id}\` · ${mascararEmail(lic.email || '')} · \`${mascarar(lic.key)}\``);
    return inter.editReply({
      content: '⚠️ **Essa chave já foi ativada por outra conta do Discord.**\nCada chave libera uma conta. Se a outra conta também é sua, entre por ela.\nAvisamos a equipe e, se for o caso, ela entra em contato.',
    });
  }

  if (!lic.discord_id) {
    const { error: upErr } = await db()
      .from('licenses')
      .update({ discord_id: user.id, discord_linked_at: new Date().toISOString() })
      .eq('key', lic.key);
    if (upErr) throw upErr;
  }

  const membro = await inter.guild.members.fetch(user.id);
  const usaMulti = (await chavesDoMulti([lic.key]).catch(() => new Set())).has(lic.key);
  await membro.roles.add([ROLE_CLIENTE, ROLE_COMUNIDADE, ...(usaMulti ? [ROLE_MULTI] : [])], 'Ativou com chave CenaDrop');

  const primeiro = (lic.name || '').split(' ')[0];
  await logStaff(`✅ Ativou · **${user.username}** \`${user.id}\` · ${lic.name || '—'} · ${mascararEmail(lic.email || '')} · ${lic.source || ''}${usaMulti ? ' · 🖥️ Multi' : ''}`);
  return inter.editReply({
    content:
      `✅ **Acesso liberado${primeiro ? `, ${primeiro}` : ''}!** Bem-vindo à A SALA.\n\n` +
      `💬 Apresente-se em <#${CH.geral}>\n` +
      `🛟 Dúvida ou problema? Abra um post em <#${CH.suporte}>\n` +
      `✨ Mostre suas melhores cenas na <#${CH.vitrine}>\n\n` +
      (usaMulti
        ? '🖥️ Vimos que você usa o **CenaDrop Multi**: você também recebe os avisos dele. Volte ao programa e clique em **Já ativei, conferir**.\n\n'
        : 'Usa o CenaDrop Multi? Volte ao programa e clique em **Já ativei, conferir** (os avisos do Multi chegam sozinhos depois disso).\n\n') +
      '-# Prefere só o essencial (suporte e avisos), sem a conversa da comunidade? Use o botão abaixo — dá pra voltar quando quiser.',
    components: botoesPreferencia(),
  });
}

// ── /minha-chave ────────────────────────────────────────────────────────────
const pedidos = new Map(); // userId → timestamps (limite de 3 por hora)

async function minhaChave(inter) {
  const email = (inter.isModalSubmit() ? inter.fields.getTextInputValue('email') : inter.options.getString('email')).trim().toLowerCase();
  const user = inter.user;
  const resposta = '📧 **Pronto.** Se esse e-mail tiver uma compra ativa do CenaDrop, a chave foi enviada para ele agora.\nConfira também a caixa de **spam** e a aba **Promoções**.';

  const agora = Date.now();
  const recentes = (pedidos.get(user.id) || []).filter((t) => agora - t < 3600e3);
  if (recentes.length >= 3) {
    return inter.editReply({ content: '⏳ Você já pediu o reenvio 3 vezes na última hora. Aguarde um pouco e confira o spam.' });
  }
  pedidos.set(user.id, [...recentes, agora]);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return inter.editReply({ content: '❌ Esse e-mail parece incompleto. Digite o e-mail inteiro usado na compra.' });
  }

  const { data: lista, error } = await db()
    .from('licenses')
    .select('key, email, name, active, status, source, product, created_at')
    .ilike('email', email)
    .order('created_at', { ascending: false });
  if (error) throw error;

  const lic = (lista || []).filter(ehCenaDrop).find(ativa);
  if (!lic) {
    const motivo = (lista || []).some(ehCenaDrop) ? 'só chave desativada' : 'e-mail sem compra';
    await logStaff(`📭 /minha-chave sem envio (${motivo}) · **${user.username}** \`${user.id}\` · ${mascararEmail(email)}`);
    return inter.editReply({ content: resposta });
  }

  const html = (await (await fetch(TEMPLATE)).text())
    .replace(/\{\{PRIMEIRO_NOME\}\}/g, (lic.name || 'Cliente').split(' ')[0])
    .replace(/\{\{CHAVE\}\}/g, lic.key)
    .replace(/\{\{LINK_DOWNLOAD\}\}/g, 'https://cenadrop.com.br/download');

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'CenaDrop <contato@cenadrop.com.br>',
      to: lic.email,
      subject: '🔑 Sua chave CenaDrop One',
      html,
    }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);

  await logStaff(`📧 Chave reenviada pelo /minha-chave · **${user.username}** \`${user.id}\` · ${mascararEmail(lic.email)}`);
  return inter.editReply({ content: resposta });
}


// ── conferência de acesso (reembolso/cancelamento tira o cargo) ─────────────
let conferindo = false;
async function conferirAcessos() {
  if (conferindo) return { ignorado: true };
  conferindo = true;
  try {
    const { data, error } = await db()
      .from('licenses')
      .select('key, active, status, product, discord_id')
      .not('discord_id', 'is', null);
    if (error) throw error;

    // discord_id → tem alguma chave CenaDrop ativa?
    const ativo = new Map();
    for (const l of data.filter(ehCenaDrop)) {
      ativo.set(l.discord_id, ativo.get(l.discord_id) || ativa(l));
    }
    // discord_id com chave ATIVA que o programa Multi já conferiu → @Multi
    const ativasLigadas = data.filter((l) => ehCenaDrop(l) && ativa(l));
    // erro na multi_uso não pode travar a conferência de acessos → segue sem dar @Multi nesta rodada
    const doMulti = await chavesDoMulti(ativasLigadas.map((l) => l.key)).catch((e) => { console.error('[CenaDrop] multi_uso:', e.message); return new Set(); });
    const usaMulti = new Set(ativasLigadas.filter((l) => doMulti.has(l.key)).map((l) => l.discord_id));
    let multiDados = 0;

    const guild = await client.guilds.fetch(GUILD_ID);
    const membros = await guild.members.fetch();

    // Trava: banco devolveu vazio mas tem gente com cargo → algo errado, não remove ninguém
    const comCargo = membros.filter((m) => m.roles.cache.has(ROLE_CLIENTE)).size;
    if (ativo.size === 0 && comCargo > 0) {
      throw new Error(`banco devolveu 0 licenças ligadas mas ${comCargo} membros têm o cargo — conferência abortada`);
    }
    let removidos = 0, devolvidos = 0;

    for (const m of membros.values()) {
      if (m.user.bot) continue;
      const temCargo = m.roles.cache.has(ROLE_CLIENTE);

      if (temCargo && !ativo.get(m.id)) {
        const motivo = ativo.has(m.id) ? 'chave desativada' : 'sem chave ligada';
        await m.roles.remove([ROLE_CLIENTE, ROLE_MULTI, ...(m.roles.cache.has(ROLE_NARRATIVA) ? [] : [ROLE_COMUNIDADE])].filter((r) => m.roles.cache.has(r)), `Conferência: ${motivo}`);
        removidos++;
        await logStaff(`🚫 Perdeu o acesso · **${m.user.username}** \`${m.id}\` · ${motivo}`);
        if (motivo === 'chave desativada') {
          await m.send({
            content: '👋 Seu acesso à área de clientes do **CenaDrop** foi encerrado porque a sua chave foi desativada (assinatura cancelada ou reembolso).\nVocê continua no servidor e pode voltar quando quiser: é só escolher um plano e ativar a chave nova com `/ativar`.',
            components: botaoPlanos(),
          }).catch(() => {});
        }
      } else if (!temCargo && ativo.get(m.id)) {
        await m.roles.add(ROLE_CLIENTE, 'Conferência: chave ativa');
        devolvidos++;
        await logStaff(`♻️ Acesso devolvido (chave ativa de novo) · **${m.user.username}** \`${m.id}\``);
      }
      if (ativo.get(m.id) && usaMulti.has(m.id) && !m.roles.cache.has(ROLE_MULTI)) {
        await m.roles.add(ROLE_MULTI, 'Conferência: usa o CenaDrop Multi');
        multiDados++;
        await logStaff(`🖥️ Ganhou o @Multi (o programa conferiu a chave) · **${m.user.username}** \`${m.id}\``);
      }
    }
    console.log(`[CenaDrop] conferência: ${membros.size} membros · ${removidos} removidos · ${devolvidos} devolvidos · ${multiDados} @Multi`);
    return { membros: membros.size, removidos, devolvidos, multi: multiDados };
  } finally {
    conferindo = false;
  }
}

async function conferirComAviso() {
  try {
    return await conferirAcessos();
  } catch (err) {
    console.error('[CenaDrop] erro na conferência:', err);
    await logStaff(`🔴 Erro na conferência de acessos · ${String(err.message || err).slice(0, 300)}`);
    return { erro: err.message };
  }
}

// ── avisos: versão nova (lida do version.json) e !aviso do Staff ────────────
async function conferirVersao() {
  try {
    const info = await (await fetch(`${VERSION_JSON}?t=${Date.now()}`)).json();
    const v = info.version;
    const det = (info.versoes || []).find((x) => x.version === v) || {};
    if (!v || (det.status && det.status !== 'disponivel')) return;

    const canal = await client.channels.fetch(AVISOS);
    const fixada = await canal.messages.fetch(MSG_VERSAO_ATUAL);
    const tituloAtual = fixada.embeds[0]?.title || '';
    if (tituloAtual.includes(`: ${v}`)) return; // já anunciada

    const data = (det.date || info.date || '').split('-').reverse().join('/');
    const novidades = (det.novidades || []).map((n) => `• ${n}`).join('\n');
    const botoes = [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`Baixar a versão ${v}`).setEmoji('⬇️').setURL('https://www.cenadrop.com.br/download'),
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Como atualizar').setEmoji('📖').setURL('https://www.cenadrop.com.br/manual'),
    )];
    await canal.send({
      content: `<@&${ROLE_CLIENTE}>`,
      allowedMentions: { roles: [ROLE_CLIENTE] },
      embeds: [{
        title: `🚀 Nova versão ${v} disponível`,
        description: `${det.resumo ? `**${det.resumo}** · ` : ''}lançada em ${data}\n\n${novidades ? `**O que mudou:**\n${novidades}\n\n` : ''}Baixe pelo botão abaixo e troque a pasta da extensão (passo a passo no manual).`,
        color: COR, footer: { text: 'Equipe A Sala' },
      }],
      components: botoes,
    });
    await fixada.edit({
      embeds: [{ ...fixada.embeds[0].toJSON(), title: `📢 Versão atual: ${v}`,
        description: `**${det.resumo || 'CenaDrop'}** · lançada em ${data}\nClientes baixam em **cenadrop.com.br/download**.\n\nVersões novas e avisos de instabilidade do Google aparecem aqui automaticamente.` }],
      components: [new ActionRowBuilder().addComponents(botoes[0].components[0],
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ver o curso').setEmoji('▶️').setURL('https://www.youtube.com/playlist?list=PLcGnzq_yUExE'))],
    });
    await logStaff(`🚀 Versão ${v} anunciada no #avisos`);
  } catch (err) {
    console.error('[CenaDrop] erro ao conferir versão:', err.message);
  }
}

async function publicarAviso(texto, cargo = ROLE_CLIENTE) {
  const canal = await client.channels.fetch(AVISOS);
  const m = await canal.send({
    content: `<@&${cargo}>`,
    allowedMentions: { roles: [cargo] },
    embeds: [{ title: '📢 Aviso', description: texto.slice(0, 4000), color: COR, footer: { text: 'Equipe A Sala' }, timestamp: new Date().toISOString() }],
  });
  return m.url;
}

async function postarGeral(texto, files = []) {
  const canal = await client.channels.fetch(GERAL);
  const m = await canal.send({ embeds: texto ? [embedEquipe(texto)] : [], files, allowedMentions: { parse: [] } });
  return m.url;
}

const LINK_MSG = /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)/i;
async function responderPorLink(link, texto, files = []) {
  const r = link.match(LINK_MSG);
  if (!r) throw new Error('link de mensagem inválido. Botão direito na mensagem do aluno → **Copiar link da mensagem**.');
  const [, guild, canalId, msgId] = r;
  if (guild !== GUILD_ID) throw new Error('esse link não é do servidor CenaDrop.');
  const canal = await client.channels.fetch(canalId);
  const alvo = await canal.messages.fetch(msgId);
  const m = await alvo.reply({ embeds: texto ? [embedEquipe(texto)] : [], files, allowedMentions: { users: [alvo.author.id], repliedUser: true } });
  return m.url;
}

// Mensagem direta pro aluno como Equipe CenaDrop (aceita id, @menção ou nome de usuário) — fica no #ativacoes
async function mandarDM(alvo, texto, quem) {
  const guild = await client.guilds.fetch(GUILD_ID);
  const limpo = alvo.trim().replace(/^<@!?(\d+)>$/, '$1').replace(/^@/, '');
  let membro = /^\d{15,}$/.test(limpo) ? await guild.members.fetch(limpo).catch(() => null) : null;
  if (!membro) {
    const achados = await guild.members.search({ query: limpo, limit: 5 });
    membro = achados.find((m) => m.user.username.toLowerCase() === limpo.toLowerCase()) || (achados.size === 1 ? achados.first() : null);
    if (!membro && achados.size > 1) throw new Error(`mais de um membro parecido com "${limpo}": ${achados.map((m) => m.user.username).join(', ')} — use o id`);
  }
  if (!membro) throw new Error(`não achei "${limpo}" no servidor CenaDrop (a pessoa precisa estar lá dentro)`);
  await membro.send({
    embeds: [{ author: { name: 'Equipe A Sala', icon_url: client.user.displayAvatarURL() }, description: texto.slice(0, 4000), color: COR,
      footer: { text: 'Precisa de ajuda? Abra um post no #suporte do servidor CenaDrop.' } }],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Abrir o #suporte').setEmoji('🛟').setURL(`https://discord.com/channels/${GUILD_ID}/${CH.suporte}`))],
  }).catch(() => { throw new Error(`${membro.user.username} não recebe mensagem direta (privacidade do Discord dele). Responda pelo post dele no #suporte.`); });
  await logStaff(`✉️ DM enviada por ${quem} pra **${membro.user.username}** \`${membro.id}\` · "${texto.replace(/\s+/g, ' ').slice(0, 160)}"`);
  return membro.user.username;
}

async function avisoDoStaff(msg) {
  let texto = msg.content.replace(/^!aviso\s*/i, '').trim();
  // `!aviso multi <texto>` → marca só o @Multi (quem usa o programa); sem "multi" → @CenaDrop (todos com chave)
  const soMulti = /^multi\b/i.test(texto);
  if (soMulti) texto = texto.replace(/^multi\s*/i, '');
  if (!texto) return msg.reply('Escreva o aviso depois do comando. Ex.: `!aviso O Google Flow está instável agora; se der erro, espere 1 hora e tente de novo.` (Só pra quem usa o Multi: `!aviso multi <texto>`.)');
  await msg.reply(`✅ Publicado no #avisos${soMulti ? ' (só @Multi)' : ''}: ${await publicarAviso(texto, soMulti ? ROLE_MULTI : ROLE_CLIENTE)}`);
}

// ── "só suporte" × "comunidade" (cargo Comunidade liga/desliga #geral e #dicas) ──
async function preferencia(inter) {
  try {
    const membro = await inter.guild.members.fetch(inter.user.id);
    if (!membro.roles.cache.has(ROLE_CLIENTE)) {
      return inter.reply({ content: '🔑 Primeiro ative seu acesso: digite `/ativar` com a sua chave no <#1555372696383262730>.', flags: MessageFlags.Ephemeral });
    }
    if (inter.customId === 'pref:suporte') {
      await membro.roles.remove(ROLE_COMUNIDADE, 'Escolheu só suporte e avisos');
      await logStaff(`🔕 Só suporte · **${inter.user.username}** \`${inter.user.id}\``);
      return inter.reply({ content: '🔕 Pronto! Você vê só o essencial: **#avisos**, **#suporte**, **#perguntas-frequentes** e a vitrine. O #geral e o #dicas saíram da sua lista.\nO Discord só vai te avisar de versão nova, instabilidade do Google e respostas no seu chamado.', flags: MessageFlags.Ephemeral });
    }
    await membro.roles.add(ROLE_COMUNIDADE, 'Quer participar da comunidade');
    return inter.reply({ content: '💬 Bem-vindo de volta à comunidade! O **#geral** e o **#dicas-e-prompts** voltaram pra sua lista.', flags: MessageFlags.Ephemeral });
  } catch (err) {
    console.error('[CenaDrop] preferência:', err.message);
    try { await inter.reply({ content: '😕 Algo deu errado. Tente de novo em instantes.', flags: MessageFlags.Ephemeral }); } catch (_) {}
  }
}

// ── 🖥️ "Também uso o Multi" (botão no #ativar-acesso): liga/desliga o @Multi de quem já tem o cargo CenaDrop ──
async function botaoMulti(inter) {
  try {
    const membro = await inter.guild.members.fetch(inter.user.id);
    if (!membro.roles.cache.has(ROLE_CLIENTE)) {
      return inter.reply({ content: '🔑 Primeiro ative seu acesso com a chave do CenaDrop: botão **🔑 Ativar meu acesso** aqui no <#1555372696383262730>. O Multi usa a mesma chave.', flags: MessageFlags.Ephemeral });
    }
    if (membro.roles.cache.has(ROLE_MULTI)) {
      await membro.roles.remove(ROLE_MULTI, 'Botão: não usa o Multi');
      await logStaff(`🖥️ Tirou o @Multi pelo botão · **${inter.user.username}** \`${inter.user.id}\``);
      return inter.reply({ content: '🖥️ Pronto, tirei o cargo **Multi**. Você não recebe mais os avisos do CenaDrop Multi (os do CenaDrop One continuam). Clique de novo quando quiser voltar.', flags: MessageFlags.Ephemeral });
    }
    await membro.roles.add(ROLE_MULTI, 'Botão: também usa o Multi');
    await logStaff(`🖥️ Ganhou o @Multi pelo botão · **${inter.user.username}** \`${inter.user.id}\``);
    return inter.reply({ content: '🖥️ Pronto! Agora você recebe os avisos do **CenaDrop Multi** (versão nova do programa e instabilidades). Dúvida no Multi? Abra um post no <#' + CH.suporte + '> com a etiqueta **Multi**.', flags: MessageFlags.Ephemeral });
  } catch (err) {
    console.error('[CenaDrop] botão Multi:', err.message);
    try { await inter.reply({ content: '😕 Algo deu errado. Tente de novo em instantes.', flags: MessageFlags.Ephemeral }); } catch (_) {}
  }
}

// ── versão nova do CenaDrop Multi (versao.json do programa) → #avisos só com @Multi ──
const maiorVersao = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
async function conferirVersaoMulti() {
  try {
    const info = await (await fetch(`${MULTI_VERSAO_JSON}?t=${Date.now()}`)).json();
    const v = String(info.versao || '');
    if (!/^\d+\.\d+\.\d+$/.test(v) || !maiorVersao(v, MULTI_JA_ANUNCIADA)) return;
    const canal = await client.channels.fetch(AVISOS);
    const recentes = await canal.messages.fetch({ limit: 50 });
    const titulo = `🖥️ CenaDrop Multi ${v} disponível`;
    if ([...recentes.values()].some((m) => m.author.id === client.user.id && m.embeds[0]?.title === titulo)) return; // já anunciada
    const data = String(info.data || '').split('-').reverse().join('/');
    const notas = (info.notas || []).slice(0, 4).map((n) => `• ${n}`).join('\n');
    await canal.send({
      content: `<@&${ROLE_MULTI}>`,
      allowedMentions: { roles: [ROLE_MULTI] },
      embeds: [{
        title: titulo,
        description: `Lançada em ${data}\n\n${notas ? `**O que mudou:**\n${notas}\n\n` : ''}O programa avisa sozinho quando abre. Se preferir, baixe de novo pelo botão abaixo.`,
        color: COR, footer: { text: 'Equipe A Sala' },
      }],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`Baixar o Multi ${v}`).setEmoji('⬇️').setURL('https://www.cenadrop.com.br/download#multi'))],
    });
    await logStaff(`🖥️ Versão ${v} do Multi anunciada no #avisos (@Multi)`);
  } catch (err) {
    console.error('[CenaDrop] erro ao conferir versão do Multi:', err.message);
  }
}

// ── !geral / !responder no Staff: a equipe fala no servidor sem aparecer ──
const GERAL = '1555365918278684775';
const embedEquipe = (texto) => ({ author: { name: 'Equipe A Sala', icon_url: client.user.displayAvatarURL() }, description: texto.slice(0, 4000), color: COR });

async function falarComoEquipe(msg) {
  const txt = msg.content.trim();
  const files = [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
  if (/^!geral\b/i.test(txt)) {
    const texto = txt.replace(/^!geral\s*/i, '');
    if (!texto && !files.length) return msg.reply('Escreva a mensagem depois do comando. Ex.: `!geral Bom dia, pessoal! Qual cena vocês geraram hoje?`');
    return msg.reply(`✅ Postado no #geral: ${await postarGeral(texto, files)}`);
  }
  // !responder <link da mensagem> <texto>
  const r = txt.match(/^!responder\s+https:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\s*([\s\S]*)$/i);
  if (!r) return msg.reply('Use assim: `!responder <link da mensagem> <sua resposta>`. Pra pegar o link: botão direito na mensagem do aluno → **Copiar link da mensagem**.');
  const [, guild, canalId, msgId, texto] = r;
  if (guild !== GUILD_ID) return msg.reply('Esse link não é do servidor CenaDrop.');
  if (!texto.trim() && !files.length) return msg.reply('Faltou o texto da resposta depois do link.');
  const canal = await client.channels.fetch(canalId);
  const alvo = await canal.messages.fetch(msgId);
  const m = await alvo.reply({ embeds: texto.trim() ? [embedEquipe(texto.trim())] : [], files, allowedMentions: { users: [alvo.author.id], repliedUser: true } });
  return msg.reply(`✅ Respondido: ${m.url}`);
}

// ── eventos ─────────────────────────────────────────────────────────────────
client.once('clientReady', async () => {
  console.log(`✅ CenaDrop Bot online: ${client.user.tag}`);
  try {
    await new REST().setToken(process.env.CENADROP_BOT_TOKEN)
      .put(Routes.applicationGuildCommands(APP_ID, GUILD_ID), { body: comandos });
    console.log('[CenaDrop] comandos /ativar e /minha-chave registrados');
  } catch (err) {
    console.error('[CenaDrop] erro ao registrar comandos:', err.message);
  }
  setTimeout(conferirComAviso, 60 * 1000);
  setInterval(conferirComAviso, CONFERIR_A_CADA);
  setTimeout(conferirVersao, 90 * 1000);
  setInterval(conferirVersao, CONFERIR_A_CADA);
  setTimeout(conferirVersaoMulti, 120 * 1000);
  setInterval(conferirVersaoMulti, CONFERIR_A_CADA);
});

// Botões "🔑 Ativar meu acesso" / "📧 Não sei minha chave" → caixinha (sem precisar digitar comando)
function caixa(id, titulo, campo, rotulo, exemplo, max) {
  return new ModalBuilder().setCustomId(id).setTitle(titulo).addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId(campo).setLabel(rotulo).setStyle(TextInputStyle.Short)
      .setPlaceholder(exemplo).setRequired(true).setMaxLength(max),
  ));
}

// ── #painel do Staff: as ações da equipe em botão (os comandos ! continuam valendo) ──
async function painelStaff(inter) {
  const caixaLonga = (id, titulo, campos) => new ModalBuilder().setCustomId(id).setTitle(titulo).addComponents(
    ...campos.map(([cid, rotulo, estilo, exemplo, max]) => new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId(cid).setLabel(rotulo).setStyle(estilo).setPlaceholder(exemplo).setRequired(true).setMaxLength(max))));
  if (inter.isButton()) {
    if (inter.customId === 'staff:aviso') return inter.showModal(caixaLonga('staff:m-aviso', 'Publicar aviso no #avisos', [['texto', 'Aviso (vai com @Cliente CenaDrop)', TextInputStyle.Paragraph, 'O Google Flow está instável agora; se der erro, espere 1 hora e tente de novo.', 4000]]));
    if (inter.customId === 'staff:geral') return inter.showModal(caixaLonga('staff:m-geral', 'Postar no #geral', [['texto', 'Mensagem (sai como Equipe A Sala)', TextInputStyle.Paragraph, 'Bom dia, pessoal! Qual cena vocês geraram hoje?', 4000]]));
    if (inter.customId === 'staff:dm') return inter.showModal(caixaLonga('staff:m-dm', 'Mensagem direta pro aluno', [
      ['quem', 'Nome de usuário ou id do aluno', TextInputStyle.Short, 'Ex.: ademicio (como aparece no #ativacoes)', 100],
      ['texto', 'Mensagem (sai como Equipe A Sala)', TextInputStyle.Paragraph, 'Oi! Vimos que…', 4000]]));
    if (inter.customId === 'staff:responder') return inter.showModal(caixaLonga('staff:m-responder', 'Responder um aluno', [
      ['link', 'Link da mensagem do aluno', TextInputStyle.Short, 'Botão direito na mensagem → Copiar link da mensagem', 200],
      ['texto', 'Sua resposta (sai como Equipe A Sala)', TextInputStyle.Paragraph, 'Que cena linda! Qual estilo você usou?', 4000]]));
    if (inter.customId === 'staff:conferir') {
      await inter.deferReply({ flags: MessageFlags.Ephemeral });
      const r = await conferirComAviso();
      return inter.editReply(r.erro ? `🔴 Erro: ${r.erro}` : r.ignorado ? '⏳ Já tem uma conferência rodando.'
        : `🔎 Conferência feita · ${r.membros} membros · ${r.removidos} perderam o acesso · ${r.devolvidos} recuperaram`);
    }
    return;
  }
  await inter.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const texto = inter.fields.getTextInputValue('texto').trim();
    if (inter.customId === 'staff:m-aviso') return inter.editReply(`✅ Publicado no #avisos: ${await publicarAviso(texto)}`);
    if (inter.customId === 'staff:m-geral') return inter.editReply(`✅ Postado no #geral: ${await postarGeral(texto)}`);
    if (inter.customId === 'staff:m-responder') return inter.editReply(`✅ Respondido: ${await responderPorLink(inter.fields.getTextInputValue('link'), texto)}`);
    if (inter.customId === 'staff:m-dm') return inter.editReply(`✅ Mensagem enviada pra **${await mandarDM(inter.fields.getTextInputValue('quem'), texto, inter.user.username)}** (registrada no #ativacoes).`);
  } catch (err) {
    return inter.editReply(`🔴 Não consegui: ${err.message}`);
  }
}

client.on('interactionCreate', async (inter) => {
  if ((inter.isButton() || inter.isModalSubmit()) && inter.customId.startsWith('staff:')) {
    if (inter.guildId !== STAFF_GUILD) return;
    return painelStaff(inter).catch((err) => console.error('[CenaDrop] painel:', err));
  }
  if (inter.isButton() && inter.customId === 'acesso:ativar') {
    return inter.showModal(caixa('acesso:modal-ativar', 'Ativar meu acesso', 'chave', 'Cole aqui a sua chave do CenaDrop', 'CD-XXXX-XXXX-XXXX', 40)).catch(() => {});
  }
  if (inter.isButton() && inter.customId === 'acesso:chave') {
    return inter.showModal(caixa('acesso:modal-chave', 'Reenviar minha chave', 'email', 'E-mail usado na compra', 'seuemail@exemplo.com', 120)).catch(() => {});
  }
  if (inter.isModalSubmit() && (inter.customId === 'acesso:modal-ativar' || inter.customId === 'acesso:modal-chave')) {
    try {
      await inter.deferReply({ flags: MessageFlags.Ephemeral });
      if (inter.customId === 'acesso:modal-ativar') await ativar(inter); else await minhaChave(inter);
    } catch (err) {
      console.error('[CenaDrop] erro na caixa de acesso:', err);
      await logStaff(`🔴 Erro na caixa de acesso · **${inter.user.username}** \`${inter.user.id}\` · ${String(err.message || err).slice(0, 300)}`);
      try { await inter.editReply({ content: '😕 Algo deu errado do nosso lado. Tente de novo em alguns minutos — a equipe já foi avisada.' }); } catch (_) {}
    }
    return;
  }
  if (inter.isButton() && inter.customId.startsWith('pref:')) return preferencia(inter);
  if (inter.isButton() && inter.customId === 'multi:usar') return botaoMulti(inter);
  if (!inter.isChatInputCommand() || inter.guildId !== GUILD_ID) return;
  try {
    // Resposta sempre privada: chave e e-mail nunca aparecem pros outros
    await inter.deferReply({ flags: MessageFlags.Ephemeral });
    if (inter.commandName === 'ativar') await ativar(inter);
    else if (inter.commandName === 'minha-chave') await minhaChave(inter);
  } catch (err) {
    console.error(`[CenaDrop] erro no /${inter.commandName}:`, err);
    await logStaff(`🔴 Erro no /${inter.commandName} · **${inter.user.username}** \`${inter.user.id}\` · ${String(err.message || err).slice(0, 300)}`);
    const msg = { content: '😕 Algo deu errado do nosso lado. Tente de novo em alguns minutos — a equipe já foi avisada.' };
    try { inter.deferred ? await inter.editReply(msg) : await inter.reply({ ...msg, flags: MessageFlags.Ephemeral }); } catch (_) {}
  }
});

// Quem sai e volta: devolve o cargo se a chave ligada a ele ainda está ativa
client.on('guildMemberAdd', async (member) => {
  if (member.guild.id !== GUILD_ID) return;
  try {
    const { data } = await db()
      .from('licenses')
      .select('key, active, status, product')
      .eq('discord_id', member.id);
    const ativas = (data || []).filter(ehCenaDrop).filter(ativa);
    if (ativas.length) {
      const multi = (await chavesDoMulti(ativas.map((l) => l.key)).catch(() => new Set())).size > 0;
      await member.roles.add([ROLE_CLIENTE, ROLE_COMUNIDADE, ...(multi ? [ROLE_MULTI] : [])], 'Voltou ao servidor com chave ativa');
      await logStaff(`↩️ Voltou e recuperou o cargo · **${member.user.username}** \`${member.id}\``);
    }
  } catch (err) {
    console.error('[CenaDrop] erro no guildMemberAdd:', err.message);
  }
});

// Chave colada como mensagem comum (sem usar o comando) → apaga na hora
const PADRAO_CHAVE = /\bCD[\s-]?[A-Z0-9]{4}[\s-]?[A-Z0-9]{4}[\s-]?[A-Z0-9]{4}\b|\bRN-?\d{6}\b/i;  // com ou sem hífen (13/10)
client.on('messageCreate', async (msg) => {
  // `!conferir` no Staff roda a conferência na hora
  if (msg.guildId === STAFF_GUILD && !msg.author.bot && /^!(geral|responder)\b/i.test(msg.content.trim())) {
    return falarComoEquipe(msg).catch((err) => msg.reply(`🔴 Erro: ${err.message}`).catch(() => {}));
  }
  if (msg.guildId === STAFF_GUILD && !msg.author.bot && /^!dm\b/i.test(msg.content.trim())) {
    const m = msg.content.trim().match(/^!dm\s+(\S+)\s+([\s\S]+)$/i);
    if (!m) return msg.reply('Use assim: `!dm <id, @menção ou nome de usuário> <texto>`. Ex.: `!dm ademicio Oi! Sua chave já está ativa...`').catch(() => {});
    return mandarDM(m[1], m[2], msg.author.username).then((u) => msg.reply(`✅ Mensagem enviada pra **${u}** (registrada no #ativacoes).`))
      .catch((err) => msg.reply(`🔴 Não enviei: ${err.message}`)).catch(() => {});
  }
  if (msg.guildId === STAFF_GUILD && !msg.author.bot && /^!aviso\b/i.test(msg.content.trim())) {
    return avisoDoStaff(msg).catch((err) => msg.reply(`🔴 Erro: ${err.message}`).catch(() => {}));
  }
  if (msg.guildId === STAFF_GUILD && !msg.author.bot && msg.content.trim().toLowerCase() === '!conferir') {
    const r = await conferirComAviso();
    const txt = r.erro ? `🔴 Erro: ${r.erro}` : r.ignorado ? '⏳ Já tem uma conferência rodando.'
      : `🔎 Conferência feita · ${r.membros} membros · ${r.removidos} perderam o acesso · ${r.devolvidos} recuperaram`;
    return msg.reply(txt).catch(() => {});
  }
  if (msg.guildId !== GUILD_ID || msg.author.bot || !PADRAO_CHAVE.test(msg.content)) return;
  try {
    await msg.delete();
    const aviso = '🔒 Apagamos a sua mensagem porque ela tinha uma **chave do CenaDrop** — chave é pessoal e não deve ficar visível.\nPara ativar, digite `/ativar` e **clique na opção que aparece no menu**; aí a chave vai direto pro bot, sem ninguém ver.';
    try { await msg.author.send(aviso); }
    catch (_) {
      const r = await msg.channel.send({ content: `<@${msg.author.id}> ${aviso}` });
      setTimeout(() => r.delete().catch(() => {}), 30000);
    }
    await logStaff(`🔒 Chave apagada de mensagem pública · **${msg.author.username}** \`${msg.author.id}\` · #${msg.channel.name}`);
  } catch (err) {
    console.error('[CenaDrop] erro ao apagar chave exposta:', err.message);
  }
});

// Suporte: fórum #suporte, fila e repasse pro Staff (arquivo próprio)
const suporte = require('./cenadrop-suporte')(client, { db, logStaff });

// Diagnósticos da extensão → #diagnosticos do Staff (responder no chamado, DM ou e-mail)
require('./cenadrop-diagnosticos')(client, { db, logStaff, suporte });

// Sugestão de resposta da IA dentro do chamado (gerada no Mac pelo Elo IA) → ✅/✏️/🔁/🗑️
require('./cenadrop-sugestoes')(client, { suporte, logStaff });

// Rascunhos da IA (rodada da comunidade via Elo IA) → ✅/✏️/🗑️ no Staff
require('./cenadrop-rascunhos')(client, { logStaff });

// Espelho das abas públicas (#geral, #avisos, #aulas-e-lives, #vitrine, #dicas) na categoria 📡 ESPELHO CENADROP do Staff
require('./cenadrop-espelho')(client);

client.on('error', (err) => console.error('[CenaDrop] client error:', err.message));

if (process.env.CENADROP_BOT_TOKEN) {
  client.login(process.env.CENADROP_BOT_TOKEN);
} else {
  console.warn('[CenaDrop] CENADROP_BOT_TOKEN ausente — bot do CenaDrop não iniciado');
}

module.exports = client;
