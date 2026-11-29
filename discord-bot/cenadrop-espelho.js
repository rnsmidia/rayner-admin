/**
 * CenaDrop Bot — ESPELHO das abas públicas do servidor CenaDrop dentro do Staff (16/10/26)
 *
 * O Rayner nunca entra no servidor CenaDrop com a conta pessoal (regra). Pra ele VER a comunidade
 * como o aluno vê, cada mensagem das abas abaixo é copiada ao vivo pra categoria 📡 ESPELHO A SALA (ex-ESPELHO CENADROP)
 * do Staff, por webhook (sai com o nome e a foto de quem escreveu; vídeo/imagem anexados tocam ali).
 * Edição e exclusão acompanham (enquanto o bot estiver ligado desde a mensagem). Canais só leitura.
 * Ao ligar, recupera o que chegou com o bot desligado (depois da última cópia; espelho vazio = últimas 30).
 *
 * RESPONDER PELO ESPELHO (29/10/26): o que a equipe escreve em #espelho-geral, #espelho-dicas ou #espelho-vitrine
 * vai pra aba de verdade como "Equipe A Sala". Usou o "Responder" do Discord numa mensagem do espelho → sai como
 * resposta àquela mensagem lá (marca o aluno). `//` no começo = nota interna (não vai). ✅ = entregue.
 * #espelho-avisos e #espelho-aulas continuam só leitura (aviso é pelo !aviso).
 */

const GUILD = '1555365917578240130';
const AULAS = '1560389544917082123';            // fórum #aulas-e-lives
const PARES = {                                  // origem (CenaDrop) → espelho (Staff)
  '1555365918278684775': '1560645413785305248',  // #geral
  '1555372692742340718': '1560645416062816286',  // #avisos
  [AULAS]:               '1560645418730266634',  // #aulas-e-lives (mensagens dentro dos posts)
  '1555372703131766795': '1560645420773019829',  // #vitrine
  '1555372711763513364': '1560645422530429042',  // #dicas-e-prompts
};
const NOME_HOOK = 'Espelho CenaDrop';
const LIMITE_ANEXO = 9.5 * 1024 * 1024;          // acima disso vai como link
const HISTORICO = 30;
const RESPONDE = { '1560645413785305248': '1555365918278684775', '1560645422530429042': '1555372711763513364', '1560645420773019829': '1555372703131766795' };   // espelho → aba (geral, dicas, vitrine)
const SO_LEITURA = new Set(['1560645416062816286', '1560645418730266634']);   // avisos, aulas

module.exports = function espelho(client) {
  const hooks = new Map();     // canal do espelho → webhook
  const copias = new Map();    // id da mensagem original → { hook, id da cópia }
  const origemDaCopia = new Map();   // id da cópia (Staff) → { canal, id } da mensagem original

  const origemDe = (msg) => {
    if (msg.guildId !== GUILD) return null;
    if (PARES[msg.channelId]) return msg.channelId;
    if (msg.channel?.isThread?.() && msg.channel.parentId === AULAS) return AULAS;
    return null;
  };

  async function hookDe(espelhoId) {
    if (hooks.has(espelhoId)) return hooks.get(espelhoId);
    const canal = await client.channels.fetch(espelhoId);
    const todos = await canal.fetchWebhooks();
    const h = todos.find((w) => w.name === NOME_HOOK && w.owner?.id === client.user.id) || await canal.createWebhook({ name: NOME_HOOK });
    hooks.set(espelhoId, h);
    return h;
  }

  // menções do outro servidor viram texto (senão aparecem como "#desconhecido" / "@usuário-desconhecido")
  function textoLegivel(msg) {
    let t = msg.content || '';
    t = t.replace(/<@!?(\d+)>/g, (_, id) => `@${msg.mentions.users.get(id)?.displayName || msg.mentions.users.get(id)?.username || 'alguém'}`);
    t = t.replace(/<@&(\d+)>/g, (_, id) => `@${msg.guild?.roles.cache.get(id)?.name || 'cargo'}`);
    t = t.replace(/<#(\d+)>/g, (_, id) => `#${msg.guild?.channels.cache.get(id)?.name || 'canal'}`);
    return t;
  }

  async function montar(msg) {
    const partes = [];
    if (msg.channel?.isThread?.() && msg.channel.parentId === AULAS) partes.push(`📚 **${msg.channel.name}**`);
    if (msg.type === 7) partes.push(`👋 **${msg.member?.displayName || msg.author.username}** entrou no servidor`);
    if (msg.reference?.messageId) {
      const ref = await msg.fetchReference().catch(() => null);
      if (ref) partes.push(`-# ↪️ em resposta a **${ref.member?.displayName || ref.author.username}**: ${(ref.content || ref.embeds[0]?.description || '').replace(/\s+/g, ' ').slice(0, 80)}`);
    }
    const corpo = textoLegivel(msg);
    if (corpo) partes.push(corpo);
    if (msg.poll?.question?.text) {   // 29/11/26: enquete não tem texto nem anexo → sem isto a cópia sumia
      const fim = msg.poll.expiresTimestamp ? ` · termina <t:${Math.floor(msg.poll.expiresTimestamp / 1000)}:R>` : '';
      partes.push(`📊 **Enquete:** ${msg.poll.question.text}\n${[...msg.poll.answers.values()].map((a) => `• ${a.text || '—'}`).join('\n')}\n-# votos só lá no canal${fim}`);
    }
    const files = [];
    for (const a of msg.attachments.values()) {
      if (a.size <= LIMITE_ANEXO) files.push({ attachment: a.url, name: a.name });
      else partes.push(`📎 ${a.name}: ${a.url}`);
    }
    const embeds = msg.embeds.filter((e) => !e.data.type || e.data.type === 'rich').map((e) => e.toJSON()).slice(0, 10);
    const content = partes.join('\n').slice(0, 2000);
    if (!content && !embeds.length && !files.length) return null;
    const eBot = msg.author.id === client.user.id;
    return {
      username: (msg.type === 7 ? 'A SALA' : eBot ? 'Equipe A Sala' : (msg.member?.displayName || msg.author.globalName || msg.author.username)).slice(0, 80),
      avatarURL: eBot || msg.type === 7 ? client.user.displayAvatarURL() : (msg.member?.displayAvatarURL() || msg.author.displayAvatarURL()),
      content: content || undefined, embeds, files, allowedMentions: { parse: [] },
    };
  }

  async function copiar(msg) {
    const origem = origemDe(msg);
    if (!origem || ![0, 7, 19, 20, 23].includes(msg.type)) return;
    const dados = await montar(msg);
    if (!dados) return;
    const hook = await hookDe(PARES[origem]);
    const enviada = await hook.send(dados);
    copias.set(msg.id, { hook, id: enviada.id });
    origemDaCopia.set(enviada.id, { canal: msg.channelId, id: msg.id });
  }

  // a cópia é de antes do bot ligar (o mapa se perdeu) → acha a original pelo texto/anexos nas últimas 100 da aba
  async function acharOriginal(copia, canalOrigem) {
    if (origemDaCopia.has(copia.id)) return origemDaCopia.get(copia.id);
    const canal = await client.channels.fetch(canalOrigem);
    const recentes = await canal.messages.fetch({ limit: 100 });
    const anexos = [...copia.attachments.values()].map((a) => a.name).join('|');
    const achada = [...recentes.values()].find((m) => {
      const d = textoLegivel(m);
      const mesmoTexto = d && copia.content && copia.content.includes(d.slice(0, 200));
      const mesmosAnexos = anexos && [...m.attachments.values()].map((a) => a.name).join('|') === anexos;
      return mesmoTexto || mesmosAnexos;
    });
    return achada ? { canal: canalOrigem, id: achada.id } : null;
  }

  // enquete (poll) do Discord → formato de envio: mesma pergunta, mesmas opções, o tempo que ainda falta (1 h a 32 dias)
  function enqueteDe(msg) {
    const p = msg.poll;
    if (!p?.question?.text) return null;
    const falta = (p.expiresTimestamp || Date.now() + 24 * 3600 * 1000) - Date.now();
    return {
      question: { text: p.question.text.slice(0, 300) },
      answers: [...p.answers.values()].slice(0, 10).map((a) => ({ text: (a.text || '—').slice(0, 55), ...(a.emoji ? { emoji: a.emoji.id || a.emoji.name } : {}) })),
      duration: Math.min(768, Math.max(1, Math.round(falta / 3600000))),
      allowMultiselect: !!p.allowMultiselect,
    };
  }

  // a equipe responde pelo espelho → vai pra aba de verdade como "Equipe A Sala"
  async function responderPeloEspelho(msg) {
    if (msg.author.bot || msg.webhookId) return;
    if (SO_LEITURA.has(msg.channelId)) {
      return msg.reply('ℹ️ Este espelho é só pra ler. Pra publicar no #avisos use `!aviso <texto>`; pra falar com a turma, escreva no #espelho-geral.');
    }
    const destinoId = RESPONDE[msg.channelId];
    if (!destinoId) return;
    const txt = (msg.content || '').trim();
    if (txt.startsWith('//')) return msg.react('📝').catch(() => {});
    const files = [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
    const enquete = enqueteDe(msg);   // 29/11/26: enquete feita no espelho → a mesma enquete na aba (antes era ignorada calada)
    if (!txt && !files.length && !enquete) return;
    try {
      let alvo = null;
      if (msg.reference?.messageId) {
        const copia = await msg.fetchReference().catch(() => null);
        if (copia) alvo = await acharOriginal(copia, destinoId);
        if (!alvo) await msg.reply('⚠️ Não achei a mensagem original pra responder em cima — mandei solta no canal.').catch(() => {});
      }
      const destino = await client.channels.fetch(destinoId);
      const original = alvo ? await destino.messages.fetch(alvo.id).catch(() => null) : null;
      const quem = original && !original.author.bot ? original.author.id : null;
      const resposta = original ? { reply: { messageReference: original.id, failIfNotExists: false } } : {};
      if (txt || files.length) {
        await destino.send({
          content: quem ? `<@${quem}>` : undefined,
          embeds: txt ? [{ author: { name: 'Equipe A Sala', icon_url: client.user.displayAvatarURL() }, description: txt.slice(0, 4000), color: 0x7C3AED }] : [],
          files,
          ...resposta,
          allowedMentions: { users: quem ? [quem] : [], repliedUser: !!quem },
        });
      }
      if (enquete) {
        await destino.send({ poll: enquete, ...(txt || files.length ? {} : resposta), allowedMentions: { users: [], repliedUser: false } });
      }
      await msg.react('✅').catch(() => {});
    } catch (e) {
      console.error('[Espelho] responder:', e.message);
      await msg.reply(`🔴 Não consegui mandar: ${e.message}`).catch(() => {});
    }
  }

  client.on('messageCreate', (msg) => {
    if (RESPONDE[msg.channelId] || SO_LEITURA.has(msg.channelId)) return responderPeloEspelho(msg);
    copiar(msg).catch((e) => console.error('[Espelho] copiar:', e.message));
  });
  client.on('messageUpdate', async (_antes, depois) => {
    const c = copias.get(depois.id);
    if (!c) return;
    try {
      const d = await montar(depois.partial ? await depois.fetch() : depois);
      if (d) await c.hook.editMessage(c.id, { content: d.content ?? '', embeds: d.embeds, allowedMentions: { parse: [] } });
    } catch (e) { console.error('[Espelho] editar:', e.message); }
  });
  client.on('messageDelete', async (msg) => {
    const c = copias.get(msg.id);
    if (!c) return;
    copias.delete(msg.id);
    await c.hook.deleteMessage(c.id).catch((e) => console.error('[Espelho] apagar:', e.message));
  });

  // espelho vazio → traz as últimas mensagens da aba (1ª vez / canal limpo)
  let jaRodou = false;
  async function historico() {
    if (jaRodou) return;
    jaRodou = true;
    for (const [origem, destino] of Object.entries(PARES)) {
      try {
        // recupera o que chegou enquanto o bot estava desligado: tudo depois da última cópia (ou as últimas 30, se vazio)
        const alvo = await client.channels.fetch(destino);
        const ultima = [...(await alvo.messages.fetch({ limit: 30 })).values()].find((m) => m.webhookId);
        const desde = ultima ? ultima.createdTimestamp : 0;
        let msgs = [];
        if (origem === AULAS) {
          const forum = await client.channels.fetch(AULAS);
          const ativos = await forum.threads.fetchActive();
          for (const th of ativos.threads.values()) msgs.push(...(await th.messages.fetch({ limit: HISTORICO })).values());
        } else {
          const canal = await client.channels.fetch(origem);
          msgs = [...(await canal.messages.fetch({ limit: HISTORICO })).values()];
        }
        msgs = msgs.filter((m) => m.createdTimestamp > desde);
        msgs.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
        for (const m of msgs) await copiar(m).catch((e) => console.error('[Espelho] histórico:', e.message));
        console.log(`[Espelho] histórico de ${origem}: ${msgs.length} mensagem(ns)`);
      } catch (e) { console.error('[Espelho] histórico:', e.message); }
    }
  }

  client.once('clientReady', () => { setTimeout(() => historico(), 20 * 1000); });
  return { historico };
};
