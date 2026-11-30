/**
 * Narrativa Bot — "📚 Virar resposta da base?" (Diagnóstico Narrativa Fase B4, 30/11/26).
 *
 * Chamado do Narrativa resolvido COM resposta da equipe → cartão no #base-narrativa (Staff, categoria 🛟 CHAMADOS NARRATIVA).
 * O Mac (rodada.py --reescritas, a cada 1 min) escreve o rascunho com a IA — pergunta, palavras-chave, resposta, etapa —
 * editando o cartão (token deste bot). Botões: ✅ Aprovar (grava em suporte_base, produto=ferramenta='narrativa',
 * origem='chamado') · ✏️ Editar (janela; não aprova) · 🗑️ Descartar. NADA entra na base sem o clique do Rayner.
 *
 * Estado no rodapé do cartão: "gerando · caso:<id>" → "rascunho · caso:<id>" (Mac) → "editado por X · caso:<id>"
 * → "aprovada por X · base:<id> · caso:<id>" ou "descartada por X · caso:<id>".
 * ⚠️ Cada resposta aprovada passa a ser usada pelo bot pra responder SOZINHO os posts novos que casarem com as palavras-chave.
 */

const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');

// nomes iguais aos de lib/diagEtapas.ts do Narrativa
const ETAPAS = {
  radar: 'Radar', ramifica: 'Ramifica', filtro: 'Filtro', canal: 'Canal', titulos: 'Títulos', roteiro: 'Roteiro',
  personagens: 'Personagens', cenas: 'Prompts das cenas', thumbnail: 'Thumbnail', descricao: 'Descrição e TAG',
  post: 'YouTube Post', voz: 'Voz', sync: 'Sync Longa', 'sync-curta': 'Sync Curta', shorts: 'Shorts',
  elo: 'Elo IA', conta: 'Conta e acesso', outro: 'Outro',
};
const COR = 0x8B5CF6;
const BOTOES = [{ type: 1, components: [
  { type: 2, style: 3, custom_id: 'nbase:ok', label: 'Aprovar', emoji: { name: '✅' } },
  { type: 2, style: 1, custom_id: 'nbase:editar', label: 'Editar', emoji: { name: '✏️' } },
  { type: 2, style: 4, custom_id: 'nbase:descartar', label: 'Descartar', emoji: { name: '🗑️' } },
] }];
const PENDENTE = /^(gerando|rascunho|editado|sem rascunho)/;

const campo = (e, nome) => (e?.fields || []).find((f) => f.name === nome)?.value || '';
const casoDe = (e) => (e?.footer?.text || '').match(/caso:(\S+)/)?.[1] || null;
const estadoDe = (e) => (e?.footer?.text || '').split(' · ')[0];
const textoEtapa = (id) => (id && ETAPAS[id] ? `\`${id}\` · ${ETAPAS[id]}` : '—');
// chamado aberto pelo bot a partir do diagnóstico: o "problema" guardado é a mensagem do bot, não o que o aluno disse
const ehAberturaDoBot = (s) => /recebemos o seu diagn[oó]stico|^<@\d+>/i.test(String(s || '').trim());
const slug = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// o rascunho que está no cartão (o Mac e o ✏️ Editar escrevem no mesmo formato)
function lerRascunho(e) {
  return {
    pergunta: campo(e, 'Pergunta').trim(),
    palavras: campo(e, 'Palavras-chave').split(',').map((s) => s.trim()).filter(Boolean),
    etapa: (campo(e, 'Etapa').match(/`([\w-]+)`/) || [])[1] || null,
    resposta: (e?.description || '').startsWith('⏳') ? '' : (e?.description || '').trim(),
  };
}

// cartão com rascunho: resposta na descrição (até 4000), o resto em campos; "De onde veio" e o contexto continuam
function comRascunho(e, r, rodape) {
  const contexto = (e.fields || []).filter((f) => ['Nota da IA', 'De onde veio', 'O aluno perguntou', 'A equipe respondeu'].includes(f.name));
  return {
    title: '📚 Virar resposta da base?', color: COR,
    description: (r.resposta || '_(sem resposta — escreva em ✏️ Editar)_').slice(0, 3000),
    fields: [
      { name: 'Pergunta', value: (r.pergunta || '—').slice(0, 256) },
      { name: 'Palavras-chave', value: (r.palavras.join(', ') || '—').slice(0, 1000) },
      { name: 'Etapa', value: textoEtapa(r.etapa), inline: true },
      ...contexto,
    ],
    footer: { text: rodape },
  };
}

module.exports = function baseNarrativa(client, { db, logStaff, canal }) {
  let suporte = null;

  // chamado do Narrativa resolvido (gancho cfg.aoResolver do motor de suporte)
  async function propor({ cid, staffId, titulo }) {
    const { data: caso } = await db().from('suporte_casos')
      .select('thread_id, titulo, assunto, problema, resposta_equipe, diag_codigos').eq('thread_id', cid).maybeSingle();
    if (!caso?.resposta_equipe) return;   // sem resposta da equipe = nada a ensinar
    let pergunta = caso.problema;
    if (!pergunta || ehAberturaDoBot(pergunta)) {   // usa o recado que o aluno escreveu no 🛟
      const cods = (caso.diag_codigos || []).filter((c) => /^N-/.test(c));
      const { data: dd } = cods.length ? await db().from('narrativa_diagnosticos').select('codigo, mensagem').in('codigo', cods) : { data: [] };
      const recados = (dd || []).filter((d) => d.mensagem).map((d) => `${d.codigo}: "${d.mensagem}"`);
      pergunta = recados.length ? `(recado no diagnóstico) ${recados.join(' · ')}` : '(o aluno não escreveu: chamado aberto pelo bot a partir do diagnóstico)';
    }
    const ch = await client.channels.fetch(canal);
    // link normal: a menção <#thread> vira "#desconhecido" quando o chamado é fechado
    const linkChamado = staffId ? `[abrir o chamado](https://discord.com/channels/${ch.guildId}/${staffId})` : 'chamado 📧';
    const recentes = [...(await ch.messages.fetch({ limit: 50 })).values()];
    if (recentes.some((m) => m.author.id === client.user.id && casoDe(m.embeds[0]) === cid && PENDENTE.test(estadoDe(m.embeds[0])))) return;
    await ch.send({
      embeds: [{
        title: '📚 Virar resposta da base?', color: COR,
        description: '⏳ A IA está escrevendo o rascunho a partir deste chamado (1 a 3 min, com o Mac e o Elo IA ligados). Se preferir, escreva você mesmo em ✏️ Editar.',
        fields: [
          { name: 'De onde veio', value: `${linkChamado} · ${(caso.titulo || titulo || '—').slice(0, 200)}${caso.assunto ? ` · assunto: ${caso.assunto}` : ''}`.slice(0, 1024) },
          { name: 'O aluno perguntou', value: pergunta.slice(0, 600) },
          { name: 'A equipe respondeu', value: caso.resposta_equipe.slice(0, 1000) },
        ],
        footer: { text: `gerando · caso:${cid}` },
      }],
      components: BOTOES,
    });
    await logStaff(`📚 Chamado do Narrativa resolvido → cartão "Virar resposta da base?" no <#${canal}>`);
  }

  async function aprovar(inter, msg, e, quem) {
    const r = lerRascunho(e);
    if (!r.pergunta || !r.resposta || !r.palavras.length) {
      return inter.reply({ content: '✋ Falta pergunta, palavras-chave ou resposta. Complete em ✏️ Editar e aprove de novo.', flags: MessageFlags.Ephemeral });
    }
    await inter.deferUpdate();
    const cid = casoDe(e);
    const { data: caso } = cid ? await db().from('suporte_casos').select('assunto').eq('thread_id', cid).maybeSingle() : { data: null };
    const id = `narr-${r.etapa || 'geral'}-${slug(r.pergunta).slice(0, 40)}-${Date.now().toString(36).slice(-4)}`;
    const { error } = await db().from('suporte_base').insert({
      id, pergunta: r.pergunta, palavras: r.palavras, resposta: r.resposta, etapa: r.etapa, tag: caso?.assunto || null,
      produto: 'narrativa', ferramenta: 'narrativa', origem: 'chamado', ativo: true,
    });
    if (error) throw new Error(`não gravei na base: ${error.message}`);
    await msg.edit({ embeds: [{ ...comRascunho(e, r, `aprovada por ${quem} · base:${id} · caso:${cid}`), title: '✅ Entrou na base do Narrativa', color: 0x22C55E }], components: [] });
    await suporte?.carregarBase?.();   // o bot já usa a resposta nova (sem esperar os 5 min)
    await logStaff(`📚✅ Resposta nova na base do Narrativa (\`${id}\`) aprovada por ${quem} — o bot passa a responder sozinho quem perguntar isso`);
  }

  client.on('interactionCreate', async (inter) => {
    try {
      if (inter.isButton() && inter.customId.startsWith('nbase:')) {
        const msg = inter.message, e = msg.embeds[0];
        const quem = inter.member?.displayName || inter.user.username;
        if (!PENDENTE.test(estadoDe(e))) return inter.reply({ content: 'Esse cartão já foi decidido.', flags: MessageFlags.Ephemeral });
        if (inter.customId === 'nbase:descartar') {
          return inter.update({ embeds: [{ ...e.toJSON(), title: '🗑️ Descartada — não entrou na base', color: 0x6B7280, footer: { text: `descartada por ${quem} · caso:${casoDe(e)}` } }], components: [] });
        }
        if (inter.customId === 'nbase:ok') {
          if (estadoDe(e).startsWith('gerando')) return inter.reply({ content: '⏳ A IA ainda está escrevendo o rascunho. Espere 1 a 3 min ou escreva você mesmo em ✏️ Editar.', flags: MessageFlags.Ephemeral });
          return aprovar(inter, msg, e, quem);
        }
        if (inter.customId === 'nbase:editar') {
          const r = lerRascunho(e);
          const caixa = (id, rotulo, estilo, max, valor, dica) => {
            const t = new TextInputBuilder().setCustomId(id).setLabel(rotulo).setStyle(estilo).setMaxLength(max).setRequired(true);
            if (valor) t.setValue(valor.slice(0, max));
            if (dica) t.setPlaceholder(dica);
            return new ActionRowBuilder().addComponents(t);
          };
          return inter.showModal(new ModalBuilder().setCustomId(`nbase:m:${msg.id}`).setTitle('Resposta da base · Narrativa').addComponents(
            caixa('pergunta', 'Pergunta (como o aluno pergunta)', TextInputStyle.Short, 200, r.pergunta, 'Ex.: O render parou no meio, e agora?'),
            caixa('palavras', 'Palavras-chave (separe por vírgula)', TextInputStyle.Paragraph, 600, r.palavras.join(', '),
              'Frases de 2 a 4 palavras que o aluno escreve. Evite palavra solta (erro, vídeo).'),
            caixa('resposta', 'Resposta que o bot manda', TextInputStyle.Paragraph, 3000, r.resposta),
            caixa('etapa', 'Etapa (ex.: sync, roteiro, voz, elo)', TextInputStyle.Short, 20, r.etapa || '', Object.keys(ETAPAS).join(', ').slice(0, 100)),
          ));
        }
        return;
      }
      if (inter.isModalSubmit() && inter.customId.startsWith('nbase:m:')) {
        const msg = await inter.channel.messages.fetch(inter.customId.split(':')[2]);
        const e = msg.embeds[0];
        if (!PENDENTE.test(estadoDe(e))) return inter.reply({ content: 'Esse cartão já foi decidido.', flags: MessageFlags.Ephemeral });
        const v = (id) => inter.fields.getTextInputValue(id).trim();
        const etapa = v('etapa').toLowerCase();
        const r = { pergunta: v('pergunta'), palavras: v('palavras').split(',').map((s) => s.trim()).filter(Boolean), resposta: v('resposta'), etapa: ETAPAS[etapa] ? etapa : null };
        const quem = inter.member?.displayName || inter.user.username;
        await msg.edit({ embeds: [comRascunho(e, r, `editado por ${quem} · caso:${casoDe(e)}`)], components: BOTOES });
        return inter.reply({
          content: `✏️ Rascunho atualizado. Ainda **não** entrou na base: clique em ✅ Aprovar.${etapa && !ETAPAS[etapa] ? `\n⚠️ A etapa "${etapa}" não existe e ficou em branco. Use uma destas: ${Object.keys(ETAPAS).join(', ')}.` : ''}`,
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (err) {
      console.error('[Base Narrativa] erro:', err);
      const r = { content: `🔴 Não consegui: ${err.message}`, flags: MessageFlags.Ephemeral };
      try { inter.deferred || inter.replied ? await inter.followUp(r) : await inter.reply(r); } catch (_) {}
    }
  });

  return { propor, ligar: (s) => { suporte = s; } };
};

module.exports.ETAPAS = ETAPAS;
