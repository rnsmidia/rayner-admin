/**
 * CenaDrop Bot — suporte (fórum #suporte ↔ #chamados do Staff)
 *
 * 1. Cliente abre post no #suporte → o bot responde com até 2 respostas da base
 *    (base-conhecimento.json, gerada de PRODUTOS/CenaDrop Flow/suporte/base-conhecimento.md)
 *    + botões "✅ Resolveu" / "🙋 Ainda preciso de ajuda".
 * 2. "Ainda preciso" → entra na FILA: cartão no post do cliente com a posição (se atualiza
 *    sozinho) + chamado no #chamados do Staff com licença e diagnóstico D-XXXX.
 * 3. A equipe responde dentro do chamado no Staff → o bot repassa ao cliente como
 *    "Equipe CenaDrop". `//` no começo = nota interna (não vai). `!resolvido` fecha.
 * 4. O que o cliente escreve no post (com chamado aberto) aparece no chamado do Staff.
 * 6. FLUXO NOVO (19/10/26 — "um lugar só"): TODO post do #suporte vira chamado no Staff na hora.
 *    🤖 "Bot respondeu" = o bot deu a resposta da base e espera o aluno (você vê o que ele disse).
 *    Vai pra 🟡 Na fila sozinho quando: o aluno clica 🙋, OU escreve de novo no post, OU o post já
 *    chega com código D-XXXX (problema técnico: a base não resolve). Post antigo sem chamado e não
 *    resolvido (ficou "no limbo") é puxado pra fila ao ligar o bot.
 * 7. PASSO 2 (19/10/26): diagnóstico de aluno SEM Discord (ou que saiu do servidor) vira chamado 📧 no #chamados
 *    (chave `mail:<id do diagnóstico>`, sem post no #suporte). A resposta da equipe no chamado sai por E-MAIL.
 *    Mais de um diagnóstico do mesmo aluno entra no MESMO chamado 📧.
 * 5. Diagnóstico enviado sem chamado → o #diagnosticos chama abrirChamadoDoDiagnostico() e o bot
 *    abre o post no #suporte EM NOME do aluno (o dono real fica em `donoDe`, lido da menção do post).
 *    Assim toda resposta sai por um lugar só: o #suporte.
 *
 * Estado da fila mora no próprio Discord (rodapé do chamado + etiquetas) → sobrevive a reinício.
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const KB_ARQUIVO = require('./base-conhecimento.json');
const { enviarEmailDiag } = require('./cenadrop-email'); // reserva, se o banco não responder
const { porEmailDoDiscord } = require('./discord-por-email');

// F3 (26/10/26): o motor atende 2 produtos. Tudo que era do CenaDrop virou o PADRÃO do cfg (CenaDrop chama sem cfg
// e nada muda pra ele); o Narrativa passa o dele (narrativa-bot.js). Cada produto roda com o PRÓPRIO client do Discord.
const PADRAO = {
  produto: 'cenadrop',                     // filtra suporte_base (produto|'ambos') e marca suporte_casos
  guild: '1555365917578240130',
  staffGuild: '1555367221541208105',
  canais: {
    suporte: '1555372720517283931',        // fórum dos clientes
    chamados: '1555372737915134092',       // fórum do Staff
    fila: '1557072944176439318',           // #fila do Staff
    faq: '1557072936119308338',
    diag: '1557199153254105141',           // #diagnosticos do Staff
  },
  // A SALA Fase 3 (28/11/26): uma fila no Staff POR FERRAMENTA (o aprendizado e os TRIs não se misturam).
  // A chave é a etiqueta do #suporte. Quem não passa `filas` (Narrativa) tem uma fila só, montada de `canais`.
  filas: {
    One:   { nome: 'CenaDrop One',   chamados: '1555372737915134092', fila: '1557072944176439318', diag: '1557199153254105141' },
    Multi: { nome: 'CenaDrop Multi', chamados: '1576133388375429171', fila: '1576133390216995007', diag: '1576133392398033056' },
  },
  cor: 0x7C3AED,
  equipe: 'Equipe A Sala',                 // autor das respostas no post (o salvarCaso lê esse nome de volta; aceita os antigos)
  // A SALA (28/11/26): os 2 bots dividem o MESMO fórum #suporte. Cada um só atende post com a etiqueta da sua ferramenta.
  // O "roteador" (CenaDrop) também fica com post sem etiqueta de ferramenta: deduz pelo código (D-/M-/N-) ou pergunta.
  etiquetasProduto: ['One', 'Multi'],
  roteador: true,
  padraoDiag: /\bD-[A-Z2-9]{4}\b/,
  diag: true,                              // false = sem diagnóstico ligado ao suporte
  pedirDiag: true,                         // mostra o "Falta só uma coisa: o código" depois do 🙋
  kbArquivo: KB_ARQUIVO,                   // reserva se o banco não responder (Narrativa: [])
  assuntosNaoTecnicos: ['Licença e ativação', 'Planos e outros'],
  outroProduto: /\belo\b|elo ia|narrativa/i, // o D-XXXX é da extensão: Elo/Narrativa não têm esse diagnóstico
  etiquetasExtras: () => [],               // ex.: Narrativa marca "Elo IA" no chamado do Staff
  // conta do aluno no cabeçalho do chamado: { nome do campo, texto }
  contaDoDiscord: null,                    // null = licença do CenaDrop (licenses.discord_id)
  // E7 (05/11/26): de onde vem o diagnóstico. O Narrativa passa os dele (narrativa-diagnosticos.js → cfg).
  tabelaDiag: 'cenadrop_diagnosticos',
  camposDiag: 'codigo, criado, versao, plataforma, navegador, mensagem, resumo, n_linhas',
  camposAluno: 'chave',                    // como achar a conta do aluno a partir do diagnóstico
  textoDiag: null,                         // null = cartão da extensão (versão, plataforma, navegador)
  linhaCaso: (d) => `${d.codigo} · v${d.versao} · ${d.plataforma} · erros: ${d.resumo || 'nenhum'}${d.mensagem ? ` · recado: "${d.mensagem}"` : ''}`,
  contaDoDiag: null,                       // null = licença (dd.chave)
  tagDoDiag: (d, tags) => (/vids/i.test(d.plataforma || '') ? tags['Google Vids'] : tags['Google Flow']),
  diagRecente: null,                       // (discordId, db) → código recente do aluno, pra ir junto no chamado
  enviarEmail: enviarEmailDiag,
};

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const mascarar = (k) => (k && k.length > 8 ? `${k.slice(0, 3)}…${k.slice(-4)}` : '—');
const linkThread = (g, t) => `https://discord.com/channels/${g}/${t}`;
const haQuanto = (ms) => {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} dias`;
};

// ── busca na base ───────────────────────────────────────────────────────────
// A base mora no banco (tabela suporte_base) desde 07/10/26 — recarregada a cada 5 min
const prepararBase = (lista) => lista.map((e) => ({ ...e, _kw: (e.palavras || []).map(norm).filter((k) => k.length >= 3) }));

function procurarEm(KB_NORM, titulo, corpo, assunto) {
  const tt = norm(titulo), tc = norm(corpo);
  const notas = KB_NORM.map((e) => {
    let n = 0;
    for (const k of e._kw) {
      const peso = k.split(/\s+/).length; // frase pesa mais que palavra solta
      if (tt.includes(k)) n += peso * 3;   // o título resume o problema → vale mais
      else if (tc.includes(k)) n += peso;
    }
    if (n > 0 && assunto && e.tag === assunto) n += 2;
    return { e, n };
  }).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
  if (!notas.length) return [];
  const [a, b] = notas;
  return b && b.n >= a.n * 0.6 ? [a.e, b.e] : [a.e];
}

// 15/11/26: o CenaDrop tem 2 diagnósticos — D-XXXX (extensão) e M-XXXX (CenaDrop Multi, programa instalado).
// Cada código lê a SUA tabela. Quem passa só padraoDiag/tabelaDiag (o Narrativa, N-XXXX) continua com 1 fonte.
const FONTES_CENADROP = [
  { padrao: /\bD-[A-Z2-9]{4}\b/, tabela: 'cenadrop_diagnosticos', campos: 'codigo, criado, versao, plataforma, navegador, mensagem, resumo, n_linhas', selo: null },
  { padrao: /\bM-[A-Z2-9]{4}\b/, tabela: 'multi_diagnosticos', campos: 'codigo, criado, versao, plataforma, sistema, mensagem, resumo, n_linhas', selo: 'CenaDrop Multi' },
];

// 29/12/26: aluno que escreve no post de OUTRA pessoa (resolvido ou não) vira post PRÓPRIO dele no #suporte.
// Antes a mensagem caía num `return` calado (caso Sérgio, 25–28/12: 4 mensagens num post resolvido, nenhum chamado).
// Quem abre o post novo é só o roteador (CenaDrop Bot); o robô da ferramenta atende. Os robôs rodam no MESMO
// processo e carregam este arquivo uma vez só, então INSTANCIAS é compartilhado: é por ele que o roteador entrega
// o post novo e as mensagens seguintes ao robô dono do chamado.
const MOVIDO = '📮 **Abrimos este post só pra você**';   // começo da 1ª mensagem do post novo (o dono é a 1ª menção)
const SEGUIU = '📮 Mais uma mensagem de';                 // cópia de mensagem seguinte (conta como do dono)
const SUA_MSG = '**Sua mensagem:**\n';
const textoMovido = (c) => { const i = (c || '').indexOf(SUA_MSG); return i < 0 ? (c || '') : c.slice(i + SUA_MSG.length); };
const INSTANCIAS = [];

module.exports = function suporte(client, { db, logStaff, cfg: cfgDado = {} }) {
  const cfg = { ...PADRAO, ...cfgDado, canais: { ...PADRAO.canais, ...(cfgDado.canais || {}) } };
  const FONTES = cfgDado.fontesDiag || (cfg.produto === 'cenadrop' && !cfgDado.tabelaDiag ? FONTES_CENADROP
    : [{ padrao: cfg.padraoDiag, tabela: cfg.tabelaDiag, campos: cfg.camposDiag, selo: null }]);
  const fonteDe = (codigo) => FONTES.find((f) => f.padrao.test(codigo || '')) || FONTES[0];
  // a mesma consulta em cada tabela dos códigos, juntando o resultado: monta(query, fonte, códigosDessaFonte)
  async function porFonte(codigos, monta) {
    const grupos = new Map();
    for (const c of codigos || []) { const f = fonteDe(c); if (!grupos.has(f)) grupos.set(f, []); grupos.get(f).push(c); }
    const data = []; let error = null;
    for (const [f, cs] of grupos) { const r = await monta(db().from(f.tabela), f, cs); if (r?.error) error = r.error; data.push(...(r?.data || [])); }
    return { data, error };
  }
  // 16/11/26: de qual ferramenta é o caso (one / multi / narrativa) — separa o aprendizado (base, casos, descartes)
  const ferramentaDe = (codigos) => (cfg.produto !== 'cenadrop' ? cfg.produto
    : (codigos || []).some((c) => /^M-/.test(c)) ? 'multi' : 'one');
  const maisNovoPrimeiro = (lista) => lista.sort((a, b) => String(b.criado || '').localeCompare(String(a.criado || '')));
  const GUILD_ID = cfg.guild, STAFF_GUILD = cfg.staffGuild, COR = cfg.cor;
  const PADRAO_DIAG = FONTES.length === 1 ? FONTES[0].padrao : new RegExp(FONTES.map((f) => f.padrao.source).join('|'));
  const { suporte: SUPORTE, faq: FAQ } = cfg.canais;
  const FILAS = cfgDado.filas || (cfgDado.canais?.chamados
    ? { [cfg.etiquetasProduto[0]]: { nome: cfg.produto, chamados: cfg.canais.chamados, fila: cfg.canais.fila, diag: cfg.canais.diag } }
    : PADRAO.filas);
  const FILA_PADRAO = Object.keys(FILAS)[0];
  const FORUNS_CHAMADOS = new Set(Object.values(FILAS).map((f) => f.chamados));
  const TAG = cfg.produto === 'cenadrop' ? '[Suporte]' : `[Suporte ${cfg.produto}]`;
  // 17/12/26: 'Elo IA' também é ferramenta (quem atende é o Narrativa Bot, na fila do Narrativa)
  const PRODUTOS_TODOS = ['One', 'Multi', 'Narrativa', 'Elo IA'];
  const NOME_PRODUTO = { One: 'CenaDrop One', Multi: 'CenaDrop Multi', Narrativa: 'Narrativa IA', 'Elo IA': 'Elo IA' };
  const EQUIPES = [cfg.equipe, 'Equipe CenaDrop', 'Equipe Narrativa', 'Equipe A Sala'];   // nomes antigos: posts de antes d'A SALA
  let KB_NORM = prepararBase(cfg.kbArquivo || []);
  const procurar = (titulo, corpo, assunto) => procurarEm(KB_NORM, titulo, corpo, assunto);
  const ehTecnico = (assuntoTag, texto) => !cfg.assuntosNaoTecnicos.includes(assuntoTag) && !(cfg.outroProduto && cfg.outroProduto.test(texto));

  async function carregarBase() {
    try {
      // Narrativa (Fase B, 29/11/26): filtro único ferramenta='narrativa' — os 'ambos' são do CenaDrop (reembolso/planos de lá).
      const q = db().from('suporte_base')
        .select('id, pergunta, tag, palavras, resposta, aprender, links, escalar, ferramenta').eq('ativo', true);
      const { data, error } = await (cfg.produto === 'narrativa' ? q.eq('ferramenta', 'narrativa') : q.in('produto', [cfg.produto, 'ambos']));
      if (data?.length && cfg.produto === 'cenadrop') data.splice(0, data.length, ...data.filter((e) => !e.ferramenta || e.ferramenta !== 'multi'));
      if (error) throw error;
      if (data?.length) KB_NORM = prepararBase(data);
    } catch (err) {
      console.error(`${TAG} base do banco indisponível, sigo com a última carregada:`, err.message);
    }
  }

  // ── memória de atendimentos: cada chamado resolvido vira um caso (tabela suporte_casos) ──
  // TRI-010 (23/10/26): guarda também o que a equipe fez com cada sugestão da IA (enviada / editada / descartada /
  // reescrita) — é o par "sugestão errada → resposta certa" que a próxima sugestão usa — e os chamados 📧 (e-mail).
  async function sugestoesDoChamado(staffId) {
    const st = staffId ? await client.channels.fetch(staffId).catch(() => null) : null;
    if (!st) return { sugestoes: [], equipe: [] };
    const msgs = [...(await st.messages.fetch({ limit: 100 })).values()].reverse();
    const sugestoes = [], equipe = [];
    for (const m of msgs) {
      if (m.author.id === client.user.id) {
        const e = m.embeds[0];
        const t = e?.title || '';
        const situacao = t.startsWith('✅ Enviada ao aluno (editada)') ? 'editada' : t.startsWith('✅ Enviada ao aluno') ? 'enviada'
          : t.startsWith('🗑️ Descartada') ? 'descartada' : t.startsWith('↪️ Reescrita') ? 'reescrita' : null;
        if (situacao && e.description) sugestoes.push({ situacao, texto: e.description.slice(0, 3000) });
        continue;
      }
      if (m.author.bot || !m.content || m.content.startsWith('//') || m.content.startsWith('!')) continue;
      equipe.push({ quem: 'equipe', texto: m.content, quando: m.createdAt.toISOString() });
    }
    return { sugestoes, equipe };
  }

  async function salvarCasoEmail(cid, c, quem) {
    try {
      const { sugestoes, equipe } = await sugestoesDoChamado(c.staffId);
      const codigos = [...(codigosDe.get(cid) || [])];
      const { data: dd } = await porFonte(codigos, (q, f, cs) => q.select(f.campos).in('codigo', cs));
      const enviadas = sugestoes.filter((x) => x.situacao === 'enviada' || x.situacao === 'editada').map((x) => x.texto);
      await db().from('suporte_casos').upsert({
        thread_id: cid, staff_thread_id: c.staffId, canal: 'email', produto: cfg.produto, ferramenta: ferramentaDe(codigos),
        aberto_em: new Date(c.criado).toISOString(), resolvido_em: new Date().toISOString(), resolvido_por: quem === 'equipe' ? 'equipe' : quem,
        cliente_nome: c.cliente, titulo: c.titulo,
        problema: (dd || []).map((d) => d.mensagem).filter(Boolean).join(' / ') || null,
        conversa: [...equipe, ...enviadas.map((t) => ({ quem: 'equipe', texto: t }))],
        resposta_equipe: [...enviadas, ...equipe.map((x) => x.texto)].join('\n\n') || null,
        diag_codigos: codigos,
        diag_resumo: (dd || []).map(cfg.linhaCaso).join('\n') || null,
        sugestoes_ia: sugestoes,
      }, { onConflict: 'thread_id' });
    } catch (err) {
      console.error(`${TAG} não guardei o caso 📧:`, err.message);
    }
  }
  const idPorPergunta = (titulo) => KB_NORM.find((e) => `💡 ${e.pergunta}`.slice(0, 256) === titulo)?.id;
  async function salvarCaso(thread, { resolvidoPor, staffId = null }) {
    try {
      const msgs = [...(await thread.messages.fetch({ limit: 100 })).values()].reverse();
      const dono = await donoDe(thread);
      const inicial = await thread.fetchStarterMessage().catch(() => null);
      const conversa = [];
      const respostasBot = new Set();
      for (const m of msgs) {
        if (inicial && m.id === inicial.id) continue;
        if (m.author.id === client.user.id) {
          for (const e of m.embeds) {
            if (EQUIPES.includes(e.author?.name) && e.description) conversa.push({ quem: 'equipe', texto: e.description, quando: m.createdAt.toISOString() });
            const id = e.title && idPorPergunta(e.title);
            if (id) respostasBot.add(id);
          }
          continue;
        }
        if (m.author.bot) continue;
        conversa.push({ quem: m.author.id === dono ? 'cliente' : 'membro', texto: m.content || '(anexo)', quando: m.createdAt.toISOString() });
      }
      const textoTodo = [inicial?.content || '', ...conversa.map((c) => c.texto)].join('\n');
      const codigos = [...new Set([...(codigosDe.get(thread.id) || []), ...(textoTodo.match(new RegExp(PADRAO_DIAG.source, 'g')) || [])])];
      let diagResumo = null;
      if (codigos.length && cfg.diag) {
        const { data } = await porFonte(codigos, (q, f, cs) => q.select(f.campos).in('codigo', cs));
        diagResumo = (data || []).map(cfg.linhaCaso).join('\n') || null;
      }
      const owner = await client.users.fetch(dono).catch(() => null);
      const { sugestoes } = await sugestoesDoChamado(staffId);
      await db().from('suporte_casos').upsert({
        thread_id: thread.id, staff_thread_id: staffId, canal: 'discord', produto: cfg.produto, ferramenta: ferramentaDe(codigos), sugestoes_ia: sugestoes,
        aberto_em: thread.createdAt?.toISOString(), resolvido_em: new Date().toISOString(), resolvido_por: resolvidoPor,
        cliente_discord_id: dono, cliente_nome: owner?.username || null,
        assunto: assuntoDe(thread) || null,
        titulo: thread.name, problema: inicial?.content || null, conversa,
        resposta_equipe: conversa.filter((c) => c.quem === 'equipe').map((c) => c.texto).join('\n\n') || null,
        respostas_bot: [...respostasBot], diag_codigos: codigos, diag_resumo: diagResumo,
      }, { onConflict: 'thread_id' });
    } catch (err) {
      console.error(`${TAG} não guardei o caso:`, err.message);
    }
  }

  // Post aberto pelo bot a partir de um diagnóstico: o "dono" é o aluno marcado na 1ª mensagem, não o bot
  const donos = new Map(); // customerThreadId → discord id do aluno
  // 29/12/26: vale pra post aberto por QUALQUER robô da casa (o roteador abre o post do aluno e o Narrativa Bot atende);
  // antes só olhava a menção quando o post era DESTE robô. O dono de um post nunca muda: fica guardado.
  async function donoDe(th) {
    if (donos.has(th.id)) return donos.get(th.id);
    const ini = await th.fetchStarterMessage().catch(() => null);
    if (!ini) return th.ownerId;   // não deu pra ler agora: não guarda
    const id = ini.author?.bot ? (ini.content?.match(/<@!?(\d+)>/)?.[1] || th.ownerId) : th.ownerId;
    donos.set(th.id, id);
    return id;
  }

  // customerThreadId → { staffId, cardId, status: 'bot'|'fila'|'atendimento', criado, titulo, cliente }
  const chamados = new Map();
  const doStaff = new Map(); // staffThreadId → customerThreadId
  const cartaoTexto = new Map(); // cardId → último texto (evita editar à toa)
  const codigosDe = new Map(); // customerThreadId → Set de códigos D-XXXX citados no chamado
  const anotarCodigo = (cid, codigo) => { if (!codigo) return; if (!codigosDe.has(cid)) codigosDe.set(cid, new Set()); codigosDe.get(cid).add(codigo); };

  const tagsDe = (forum) => Object.fromEntries(forum.availableTags.map((t) => [t.name, t.id]));
  const nomeTag = (forum, id) => forum.availableTags.find((t) => t.id === id)?.name;
  const STATUS = ['Na fila', 'Em atendimento', 'Resolvido', 'Bot respondeu'];
  const NAO_ASSUNTO = [...STATUS, ...PRODUTOS_TODOS];
  // "Elo IA" é a escolha mais específica: marcada junto com outra ferramenta, vale ela (senão 2 bots atenderiam o mesmo post)
  const tagsProduto = (th) => {
    const t = th.appliedTags.map((id) => nomeTag(th.parent, id)).filter((n) => PRODUTOS_TODOS.includes(n));
    return t.includes('Elo IA') ? ['Elo IA'] : t;
  };
  const temStatus = (th, ...quais) => th.appliedTags.some((id) => quais.includes(nomeTag(th.parent, id)));
  // assunto do post; num post do Elo IA o assunto é o próprio Elo (é a etiqueta dele no Staff e na base)
  const assuntoDe = (th) => (tagsProduto(th).includes('Elo IA') ? 'Elo IA'
    : th.appliedTags.map((id) => nomeTag(th.parent, id)).find((n) => n && !NAO_ASSUNTO.includes(n)));
  // este post é deste bot? (com etiqueta de ferramenta: só a minha · sem etiqueta: só o roteador)
  const ehMeu = (th) => { const t = tagsProduto(th); return t.length ? t.some((n) => cfg.etiquetasProduto.includes(n)) : !!cfg.roteador; };
  const produtoDoCodigo = (codigo) => (cfg.produto === 'narrativa' ? 'Narrativa' : /^M-/.test(codigo || '') ? 'Multi' : 'One');
  // de qual fila do Staff é: pela etiqueta do post; sem etiqueta, pelo código (M- = Multi); senão a 1ª
  const filaDoCodigo = (codigo) => { const p = codigo ? produtoDoCodigo(codigo) : null; return FILAS[p] ? p : FILA_PADRAO; };
  const filaDoPost = (th, codigo = null) => tagsProduto(th).find((n) => FILAS[n]) || filaDoCodigo(codigo);

  async function marcarStatus(thread, status) {
    try {
      const ids = tagsDe(thread.parent);
      const assuntos = thread.appliedTags.filter((id) => !STATUS.includes(nomeTag(thread.parent, id)));
      const novas = [...assuntos, ids[status]].filter(Boolean).slice(0, 5);
      if (thread.archived) await thread.setArchived(false);
      await thread.setAppliedTags(novas);
    } catch (err) {
      console.error(`${TAG} etiqueta:`, err.message);
    }
  }

  // botões de link (vídeo da playlist / seção do manual) de cada resposta — 1 linha por resposta
  const linksDe = (achados) => achados.filter((e) => e.links?.length).map((e) => new ActionRowBuilder().addComponents(
    ...e.links.slice(0, 5).map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setEmoji(l.emoji).setURL(l.url)),
  ));

  const botoes = (soFila = false) => [new ActionRowBuilder().addComponents(
    ...(soFila ? [] : [new ButtonBuilder().setCustomId('sup:ok').setStyle(ButtonStyle.Success).setLabel('Resolveu').setEmoji('✅')]),
    new ButtonBuilder().setCustomId('sup:fila').setStyle(ButtonStyle.Primary).setLabel('Ainda preciso de ajuda').setEmoji('🙋'),
  )];

  // Só aparece DEPOIS do "🙋 Ainda preciso de ajuda" e só se o código ainda não veio
  const EMBED_DIAG = cfg.embedDiag || {
    title: '📋 Falta só uma coisa: o código do diagnóstico',
    description: 'O código mostra pra equipe exatamente o que aconteceu no seu CenaDrop. Sem ele, a gente teria que te pedir prints e a resposta demora mais.\n\n' +
      '**1.** Abra o Google Flow ou o Vids, no mesmo projeto onde deu o problema.\n' +
      '**2.** O problema aconteceu **nas últimas horas**? Vá pro passo 3. **Já faz mais tempo, ou você fechou o Flow/Vids?** Rode de novo a cena ou o lote até o erro aparecer.\n' +
      '**3.** Logo depois do erro, no painel do CenaDrop, clique em **Diagnóstico** (no rodapé do painel).\n' +
      '**4.** Escreva em uma frase o que aconteceu (ex.: *"parou na cena 10"*) e clique em **Enviar diagnóstico**.\n' +
      '**5.** Clique em **Copiar código** e **cole aqui neste post** (ex.: `D-4KJ9`).\n\n' +
      '✅ Você **não perde a sua posição na fila** enquanto faz isso.',
    color: 0x3B82F6,
  };

  // Conta do aluno no cabeçalho do chamado. Padrão = licença do CenaDrop (igual era); o Narrativa passa contaDoDiscord.
  async function contaDoAluno(discordId) {
    if (cfg.contaDoDiscord) return cfg.contaDoDiscord(discordId, db);
    let { data: lics } = await db().from('licenses')
      .select('key, active, status, source, product').eq('discord_id', discordId);
    let pelo = '';
    if (!lics?.length) {   // 29/12/26: Discord ligado só no Narrativa → as chaves do mesmo e-mail (sem outro Discord)
      lics = (await porEmailDoDiscord(db, { discordId, tabelaDoDiscord: 'narrativa_users', tabela: 'licenses', campos: 'key, active, status, source, product, discord_id' }))
        .filter((l) => !l.discord_id);
      if (lics.length) pelo = ' · achada pelo e-mail da conta do Narrativa';
    }
    const lic = (lics || []).find((l) => l.active !== false && l.status !== 'inactive') || (lics || [])[0];
    return { campo: 'Licença', texto: lic ? `${mascarar(lic.key)} · ${lic.source || '—'} · ${lic.active !== false && lic.status !== 'inactive' ? 'ativa ✅' : 'DESATIVADA ⛔'}${pelo}` : 'sem chave ligada' };
  }

  // ── 1. post novo no #suporte ──────────────────────────────────────────────
  client.on('threadCreate', async (thread, novo) => {
    if (!novo || thread.parentId !== SUPORTE) return;
    try {
      let inicial = null;
      for (let i = 0; i < 5 && !inicial; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        inicial = await thread.fetchStarterMessage().catch(() => null);
      }
      if (inicial?.author?.bot) return;
      if (!tagsProduto(thread).length) {
        if (!cfg.roteador) return;
        // sem etiqueta de ferramenta: deduz pelo código; senão pergunta (o bot da outra ferramenta pega no threadUpdate)
        const texto = `${thread.name} ${inicial?.content || ''}`;
        const deduzido = /\bN-[A-Z2-9]{4}\b/.test(texto) ? 'Narrativa' : /\bM-[A-Z2-9]{4}\b/.test(texto) ? 'Multi' : /\bD-[A-Z2-9]{4}\b/.test(texto) ? 'One' : null;
        if (deduzido) { await aplicarProduto(thread, deduzido); return; }   // o threadUpdate chama o novoPost do bot certo
        await perguntarProduto(thread);
        return;
      }
      if (!ehMeu(thread)) return;
      await novoPost(thread, inicial);
    } catch (err) {
      console.error(`${TAG} threadCreate:`, err);
    }
  });

  // etiqueta de ferramenta chegou depois (o aluno escolheu nos botões ou o roteador deduziu) → o bot dono atende
  client.on('threadUpdate', async (antes, depois) => {
    try {
      if (depois.parentId !== SUPORTE) return;
      const minhaAntes = tagsProduto(antes).some((n) => cfg.etiquetasProduto.includes(n));
      const minhaAgora = tagsProduto(depois).some((n) => cfg.etiquetasProduto.includes(n));
      // post que entrou na fila SEM ferramenta e agora ganhou uma → vai pra fila certa
      if (chamados.has(depois.id)) {
        const agora = tagsProduto(depois);
        if (cfg.roteador && agora.length && !tagsProduto(antes).length) await ferramentaChegouDepois(depois, agora);
        return;
      }
      if (minhaAntes || !minhaAgora) return;
      const msgs = await depois.messages.fetch({ limit: 30 });
      if (msgs.some((m) => m.author.id === client.user.id && !m.content.startsWith(PERGUNTA) && !m.content.startsWith('📮'))) return;   // já atendi
      const inicial = await depois.fetchStarterMessage().catch(() => null);
      const movido = inicial?.author?.bot && inicial.content.startsWith(MOVIDO);   // 29/12: post aberto pelo roteador
      if (!inicial || (inicial.author.bot && !movido)) return;
      if (temStatus(depois, 'Na fila', 'Em atendimento')) {   // já esperava na fila de outra ferramenta: não volta pro começo
        await abrirChamado(depois, await client.users.fetch(await donoDe(depois)));
      } else await novoPost(depois, movido ? { content: textoMovido(inicial.content) } : inicial, await respostasDoDono(depois));
      await repassarAnteriores(depois);
    } catch (err) {
      console.error(`${TAG} threadUpdate:`, err.message);
    }
  });

  const PERGUNTA = '🧭';
  async function aplicarProduto(thread, nome) {
    const tags = tagsDe(thread.parent);
    const id = tags[nome] || (nome === 'Elo IA' ? tags.Narrativa : null);
    if (!id) return;
    const atuais = thread.appliedTags.filter((t) => !PRODUTOS_TODOS.includes(nomeTag(thread.parent, t)));
    await thread.setAppliedTags([id, ...atuais].slice(0, 5));
  }

  // ── 17/12/26: o aluno pode responder por TEXTO em vez de clicar (antes ninguém lia e o post ficava parado) ──
  // Só decide quando UMA ferramenta é citada. "CenaDrop" sozinho não diz se é One ou Multi → null.
  function ferramentaNoTexto(texto) {
    const bruto = (texto || '').toUpperCase();
    const codigos = new Set([...bruto.matchAll(/\b([DMN])-[A-Z2-9]{4}\b/g)].map((m) => ({ D: 'One', M: 'Multi', N: 'Narrativa' }[m[1]])));
    if (codigos.size) return codigos.size === 1 ? [...codigos][0] : null;
    const t = norm(texto);
    const achou = new Set();
    if (/\belo\b|\beloia\b/.test(t)) achou.add('Elo IA');
    if (/\bnarrativa\b/.test(t)) achou.add('Narrativa');
    if (/\bmulti\b|\bmulti ?contas?\b/.test(t)) achou.add('Multi');
    if (/\bone\b|\bextensao\b/.test(t)) achou.add('One');
    if (!achou.has('One') && !achou.has('Multi') && /\bcena ?drop\b/.test(t)) achou.add('CenaDrop?');
    if (achou.has('Elo IA')) achou.delete('Narrativa');   // "o Elo IA do Narrativa" = Elo IA (a fila é a mesma)
    const unico = achou.size === 1 ? [...achou][0] : null;
    return unico === 'CenaDrop?' ? null : unico;
  }
  async function marcarPergunta(thread, nome) {   // a pergunta vira "Ferramenta: X ✅" e perde os botões
    const msgs = await thread.messages.fetch({ limit: 50 }).catch(() => null);
    const p = msgs?.find((m) => m.author.id === client.user.id && m.content.startsWith(PERGUNTA) && m.components?.length);
    if (p) await p.edit({ content: `${PERGUNTA} Ferramenta: **${NOME_PRODUTO[nome]}** ✅`, components: [] }).catch(() => {});
  }
  // o que o dono escreveu no post depois da 1ª mensagem (vai junto na busca da base e no chamado)
  async function mensagensDoDono(thread) {
    const dono = await donoDe(thread);
    const msgs = await thread.messages.fetch({ limit: 50 });
    const copia = (m) => m.author.bot && m.content.startsWith(`${SEGUIU} <@${dono}>`);   // o roteador pode ser outro bot
    return [...msgs.values()].filter((m) => (m.author.id === dono || copia(m)) && m.id !== thread.id).sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  }
  const respostasDoDono = async (thread) => (await mensagensDoDono(thread)).map((m) => m.content).filter(Boolean).join('\n');
  // o chamado nasce só com a 1ª mensagem: leva pro Staff o que o aluno escreveu/anexou antes de ele existir
  async function repassarAnteriores(thread) {
    const c = chamados.get(thread.id);
    if (!c) return;
    const antes = (await mensagensDoDono(thread)).filter((m) => m.createdTimestamp < (c.desde || 0)).slice(-10);
    if (!antes.length) return;
    const st = await client.channels.fetch(c.staffId);
    for (const m of antes) {
      await st.send({
        content: `**🙋 Cliente (antes do chamado):** ${m.content || ''}`.slice(0, 2000),
        files: [...m.attachments.values()].map((a) => ({ attachment: a.url, name: a.name })),
        allowedMentions: { parse: [] },
      });
    }
  }
  // Post que entrou na fila sem ferramenta e depois ganhou uma: sai da fila provisória sem avisar "resolvido" ao aluno
  async function ferramentaChegouDepois(thread, nomes) {
    const c = chamados.get(thread.id);
    const meu = nomes.find((n) => FILAS[n]);
    const st = await client.channels.fetch(c.staffId).catch(() => null);
    if (meu && meu === (c.fila || FILA_PADRAO)) { if (st) await st.send(`🧭 O aluno confirmou a ferramenta: **${NOME_PRODUTO[meu]}**.`); return; }
    chamados.delete(thread.id);
    doStaff.delete(c.staffId);
    const card = c.cardId ? await thread.messages.fetch(c.cardId).catch(() => null) : null;
    if (card) await card.delete().catch(() => {});
    if (st) {
      await marcarStatus(st, 'Resolvido');
      await st.send(`↪️ A ferramenta é **${NOME_PRODUTO[nomes[0]]}**: o caso continua na fila dela. Este chamado foi fechado sem avisar o aluno.`);
      await st.setArchived(true).catch(() => {});
    }
    if (meu) { await abrirChamado(thread, await client.users.fetch(await donoDe(thread))); await repassarAnteriores(thread); }
    await atualizarFila();   // ferramenta de outro bot: ele abre o chamado dele pelo threadUpdate
  }

  // Ninguém escolheu a ferramenta em 30 min: título/texto citam uma só → vai pra ela; senão → fila do One, com aviso ao Staff
  const PRAZO_FERRAMENTA = 30 * 60 * 1000;
  const SEM_FERRAMENTA_DESDE = Date.parse('2026-12-16T03:00:00Z');   // posts de antes não são puxados sozinhos
  let conferindo = false;
  async function semFerramenta() {
    if (!cfg.roteador || conferindo) return;
    conferindo = true;
    try {
      const forum = await client.channels.fetch(SUPORTE);
      const { threads } = await forum.threads.fetchActive();
      for (const th of threads.values()) {
        if (th.parentId !== SUPORTE || chamados.has(th.id) || tagsProduto(th).length || temStatus(th, 'Resolvido', 'Na fila', 'Em atendimento')) continue;
        if (th.createdTimestamp < SEM_FERRAMENTA_DESDE || Date.now() - th.createdTimestamp < PRAZO_FERRAMENTA) continue;
        try {
          const dono = await client.users.fetch(await donoDe(th));
          if (dono.bot) continue;
          const inicial = await th.fetchStarterMessage().catch(() => null);
          const nome = ferramentaNoTexto(`${th.name}\n${inicial?.content || ''}\n${await respostasDoDono(th)}`);
          if (nome) { await marcarPergunta(th, nome); await aplicarProduto(th, nome); continue; }
          await abrirChamado(th, dono, { ferramentaNaoEscolhida: true });
          await repassarAnteriores(th);
        } catch (err) { console.error(`${TAG} sem ferramenta (${th.id}):`, err.message); }
      }
    } catch (err) { console.error(`${TAG} sem ferramenta:`, err.message); }
    finally { conferindo = false; }
  }
  async function perguntarProduto(thread) {
    const donoId = await donoDe(thread);
    await thread.send({
      content: `${PERGUNTA} <@${donoId}>, de qual ferramenta é a sua dúvida? Toque no botão ou escreva o nome aqui.`,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('prod:One').setStyle(ButtonStyle.Secondary).setLabel('CenaDrop One (extensão)').setEmoji('🧩'),
        new ButtonBuilder().setCustomId('prod:Multi').setStyle(ButtonStyle.Secondary).setLabel('CenaDrop Multi (programa)').setEmoji('🖥️'),
        new ButtonBuilder().setCustomId('prod:Narrativa').setStyle(ButtonStyle.Secondary).setLabel('Narrativa IA').setEmoji('📝'),
        new ButtonBuilder().setCustomId('prod:Elo IA').setStyle(ButtonStyle.Secondary).setLabel('Elo IA').setEmoji('⚡'),
      )],
      allowedMentions: { users: [donoId] },
    });
  }
  client.on('interactionCreate', async (inter) => {
    if (!inter.isButton() || !inter.customId.startsWith('prod:')) return;
    try {
      const thread = inter.channel;
      if (inter.user.id !== await donoDe(thread)) {
        return inter.reply({ content: 'Só quem abriu este post escolhe a ferramenta. 🙂', flags: MessageFlags.Ephemeral });
      }
      const nome = inter.customId.slice(5);
      if (chamados.has(thread.id) && chamados.get(thread.id).status !== 'fila') {
        return inter.reply({ content: 'A equipe já está cuidando do seu caso. 💬', flags: MessageFlags.Ephemeral });
      }
      await inter.update({ content: `${PERGUNTA} Ferramenta: **${NOME_PRODUTO[nome]}** ✅`, components: [] });
      await aplicarProduto(thread, nome);   // o threadUpdate do bot dono faz o resto
    } catch (err) { console.error(`${TAG} escolher ferramenta:`, err.message); }
  });

  const atendidos = new Set();   // threadCreate e threadUpdate podem chegar juntos: só um atende
  async function novoPost(thread, inicial, extra = '') {
    if (atendidos.has(thread.id)) return;
    atendidos.add(thread.id);
    const corpo = `${inicial?.content || ''}\n${extra}`.trim();
    try {
      const dono = await client.users.fetch(await donoDe(thread));
      // já veio com o código do diagnóstico → é técnico, a base não resolve: direto pra fila
      if (cfg.diag && PADRAO_DIAG.test(`${thread.name} ${corpo}`)) {
        await abrirChamado(thread, dono);
        await logStaff(`📝 Post novo no #suporte com código → direto pra fila · "${thread.name}"`);
        return;
      }
      const assunto = assuntoDe(thread);
      const achados = procurar(thread.name, corpo, assunto);
      const embeds = achados.length
        ? achados.map((e) => ({
          title: `💡 ${e.pergunta}`.slice(0, 256), description: e.resposta.slice(0, 4000), color: COR,
          ...(e.aprender ? { fields: [{ name: '📚 Pra aprender mais', value: e.aprender.slice(0, 1024) }] } : {}),
        }))
        : [{ title: '🔎 Ainda não tenho uma resposta pronta pra isso', description: `Dá uma olhada no <#${FAQ}> (dá pra buscar). Se não achar, clique em **🙋 Ainda preciso de ajuda** ou escreva aqui mais detalhes, e você entra na fila da equipe.`, color: COR }];
      if (achados.length) embeds.push({ description: 'Não resolveu? Clique em **🙋 Ainda preciso de ajuda** ou escreva aqui o que aconteceu, e você entra na fila da equipe.', color: 0x6B7280 });

      await thread.send({
        content: `Oi <@${dono.id}>! ${achados.length ? 'Veja se isso resolve:' : ''}`,
        embeds: embeds.slice(0, 10),
        components: [...linksDe(achados), ...botoes(!achados.length)],
        allowedMentions: { users: [dono.id] },
      });
      const botResumo = achados.length
        ? achados.map((e) => `💡 **${e.pergunta}**\n${e.resposta.slice(0, 600)}`).join('\n\n')
        : '🔎 Não achou resposta pronta na base (mandou olhar o FAQ).';
      await abrirChamado(thread, dono, { modo: 'bot', botResumo });
      await logStaff(`📝 Post novo no #suporte · ${assunto || 'sem assunto'} · "${thread.name}" · ${achados.length ? `respondido com: ${achados.map((e) => e.id).join(', ')}` : 'sem resposta pronta'}`);
    } catch (err) {
      atendidos.delete(thread.id);
      console.error(`${TAG} novo post:`, err);
    }
  }

  // ── 2. botões ─────────────────────────────────────────────────────────────
  client.on('interactionCreate', async (inter) => {
    if (!inter.isButton() || !inter.customId.startsWith('sup:')) return;
    const thread = inter.channel;
    try {
      if (inter.customId === 'sup:resolver') { // botão no chamado do Staff
        const cid = doStaff.get(thread.id);
        if (!cid) return inter.reply({ content: 'Este chamado já está fechado.', flags: MessageFlags.Ephemeral });
        await inter.update({ components: [] });
        return resolver(cid, 'equipe');
      }
      if (inter.user.id !== await donoDe(thread)) {
        return inter.reply({ content: 'Só quem abriu este post pode usar esses botões. Se você tem um problema parecido, abra o seu próprio post no #suporte. 🙂', flags: MessageFlags.Ephemeral });
      }
      if (inter.customId === 'sup:ok') {
        await inter.update({ components: [] });
        if (chamados.has(thread.id)) await resolver(thread.id, 'cliente');
        else { await marcarStatus(thread, 'Resolvido'); await salvarCaso(thread, { resolvidoPor: 'bot' }); }
        await thread.send('✅ Que bom que resolveu! Marquei como **resolvido**. Se voltar a acontecer, é só escrever aqui.');
        await logStaff(`✅ Resolvido pela base (cliente clicou) · "${thread.name}"`);
        return;
      }
      if (inter.customId === 'sup:fila') {
        if (chamados.get(thread.id)?.status === 'bot') {
          await inter.update({ components: [] });
          return promover(thread.id, 'clicou em 🙋 Ainda preciso de ajuda');
        }
        if (chamados.has(thread.id)) {
          const pos = posicao(thread.id);
          return inter.reply({ content: pos ? `Você já está na fila: **nº ${pos}**.` : 'A equipe já está cuidando do seu caso. 💬', flags: MessageFlags.Ephemeral });
        }
        await inter.update({ components: [] });
        await abrirChamado(thread, inter.user);
      }
    } catch (err) {
      console.error(`${TAG} botão:`, err);
      try { await inter.reply({ content: '😕 Algo deu errado. Tente de novo em instantes.', flags: MessageFlags.Ephemeral }); } catch (_) {}
    }
  });

  // ── fila ──────────────────────────────────────────────────────────────────
  // cada ferramenta tem a SUA fila: a posição do aluno conta só os chamados da mesma ferramenta
  const naFila = (fila) => [...chamados.entries()].filter(([, c]) => c.status === 'fila' && (c.fila || FILA_PADRAO) === fila).sort((a, b) => a[1].criado - b[1].criado);
  const posicao = (id) => { const c = chamados.get(id); if (!c) return null; const i = naFila(c.fila || FILA_PADRAO).findIndex(([k]) => k === id); return i < 0 ? null : i + 1; };

  function cartao(status, pos) {
    if (status === 'fila') return { title: `🎫 Você é o nº ${pos} na fila`, description: 'A equipe responde **em ordem de chegada**. Este cartão se atualiza sozinho conforme a fila anda.', color: 0xEAB308 };
    if (status === 'atendimento') return { title: '💬 Em atendimento', description: 'A equipe está cuidando do seu caso. As respostas aparecem aqui embaixo. Pode responder normalmente neste post.', color: 0x3B82F6 };
    return { title: '✅ Resolvido', description: 'Este chamado foi encerrado. Se voltar a acontecer, é só escrever aqui.', color: 0x22C55E };
  }

  const PRAZO_BOT = 3 * 24 * 60 * 60 * 1000;
  async function atualizarFila() {
    for (const [cid, c] of [...chamados.entries()]) {
      if (c.status === 'bot' && Date.now() - c.criado > PRAZO_BOT) await resolver(cid, 'prazo');
    }
    for (const [cid, c] of chamados) {
      if (!c.cardId) continue;   // 🤖 bot respondeu: ainda sem cartão no post
      const pos = c.status === 'fila' ? posicao(cid) : null;
      const emb = cartao(c.status, pos);
      if (cartaoTexto.get(c.cardId) === emb.title) continue;
      try {
        const th = await client.channels.fetch(cid);
        const msg = await th.messages.fetch(c.cardId);
        await msg.edit({ embeds: [emb] });
        cartaoTexto.set(c.cardId, emb.title);
      } catch (err) {
        console.error(`${TAG} cartão:`, err.message);
      }
    }
    // painel do Staff: um por ferramenta
    for (const [nomeFila, f] of Object.entries(FILAS)) await painelDaFila(nomeFila, f);
  }

  async function painelDaFila(nomeFila, f) {
    try {
      const canal = await client.channels.fetch(f.fila);
      const daFila = [...chamados.entries()].filter(([, c]) => (c.fila || FILA_PADRAO) === nomeFila);
      const fila = naFila(nomeFila);
      const atend = daFila.filter(([, c]) => c.status === 'atendimento');
      const doBot = daFila.filter(([, c]) => c.status === 'bot');
      const linhas = [
        `**🟡 Na fila (${fila.length})**`,
        ...(fila.length ? fila.map(([, c], i) => `${i + 1}. <#${c.staffId}> · ${c.email ? '📧 ' : ''}${c.cliente} · esperando há ${haQuanto(c.criado)}`) : ['— ninguém esperando 🎉']),
        '',
        `**💬 Em atendimento (${atend.length})**`,
        ...(atend.length ? atend.map(([, c]) => `• <#${c.staffId}> · ${c.email ? '📧 ' : ''}${c.cliente} · aberto há ${haQuanto(c.criado)}`) : ['—']),
        '',
        `**🤖 Bot respondeu, esperando o aluno (${doBot.length})**`,
        ...(doBot.length ? doBot.map(([, c]) => `• <#${c.staffId}> · ${c.cliente} · há ${haQuanto(c.criado)}`) : ['—']),
        '-# se o aluno escrever de novo ou clicar 🙋, vai sozinho pra fila',
        '',
        `-# Atualizado <t:${Math.floor(Date.now() / 1000)}:R> · responda dentro do chamado · \`//\` = nota interna · ✅ no topo do chamado (ou \`!resolvido\`) fecha`,
      ];
      const embed = { title: Object.keys(FILAS).length > 1 ? `📋 Fila · ${f.nome}` : '📋 Fila de atendimento', description: linhas.join('\n').slice(0, 4000), color: COR };
      const ultimas = await canal.messages.fetch({ limit: 10 });
      const meu = ultimas.find((m) => m.author.id === client.user.id);
      if (meu) await meu.edit({ embeds: [embed] }); else await canal.send({ embeds: [embed] });
    } catch (err) {
      console.error(`${TAG} painel:`, err.message);
    }
  }

  async function diagnostico(codigo) {
    if (!codigo || !cfg.diag) return null;
    const f = fonteDe(codigo);
    const { data } = await db().from(f.tabela).select(f.campos).eq('codigo', codigo).maybeSingle();
    return data;
  }

  const textoDiag = cfg.textoDiag || ((d, codigo) => {
    if (!codigo) return '⚠️ Não mandou o código ainda';
    if (!d) return `\`${codigo}\` (não encontrado no Admin)`;
    const selo = fonteDe(d.codigo).selo;
    const nav = selo ? selo : (d.navegador || '').match(/(Edg|OPR|Brave|Chrome|Firefox|Safari)\/[\d.]+/)?.[0] || '?';
    const ambiente = d.sistema || d.navegador || '';
    const so = /Windows/.test(ambiente) ? 'Windows' : /Mac OS|Darwin/.test(ambiente) ? 'Mac' : '?';
    return [`${selo ? '🖥️ ' : ''}\`${d.codigo}\` · v${d.versao} · ${d.plataforma} · ${so} · ${nav} · ${d.n_linhas} linhas`,
      d.resumo ? `Erros: ${d.resumo}` : null, d.mensagem ? `Recado: "${d.mensagem}"` : null,
      'Abrir em Admin › CenaDrop › Diagnósticos'].filter(Boolean).join('\n').slice(0, 1000);
  });

  async function procurarCodigo(thread) {
    const msgs = await thread.messages.fetch({ limit: 50 });
    for (const m of msgs.values()) {
      if (m.author.bot) continue;
      const c = m.content.match(PADRAO_DIAG);
      if (c) return c[0];
    }
    return null;
  }

  async function abrirChamado(thread, user, { codigoDado = null, modo = 'fila', botResumo = null, ferramentaNaoEscolhida = false } = {}) {
    const ehBot = modo === 'bot';
    const filaNome = filaDoPost(thread, codigoDado || thread.name.match(PADRAO_DIAG)?.[0]);
    const card = ehBot ? null : await thread.send({ embeds: [cartao('fila', naFila(filaNome).length + 1)] });
    // diagnóstico só faz sentido em problema técnico — dúvida de licença/plano não precisa
    const assuntoTag = assuntoDe(thread);
    // o D-XXXX é da extensão CenaDrop: Elo IA e Narrativa não têm esse diagnóstico
    const inicialTxt = (await thread.fetchStarterMessage().catch(() => null))?.content || '';
    const tecnico = ehTecnico(assuntoTag, `${thread.name} ${inicialTxt}`);
    const jaTem = codigoDado || (cfg.diag ? await procurarCodigo(thread) || thread.name.match(PADRAO_DIAG)?.[0] || null : null);
    // o aluno abriu o post sem citar código, mas já tem diagnóstico recente (🛟 ou automático) → vai junto, sem pedir de novo
    const recente = !jaTem && cfg.diag && cfg.diagRecente ? await cfg.diagRecente(user.id, db).catch(() => null) : null;
    if (ehBot) { /* aluno ainda não pediu a equipe: nada de cartão/pedido de código no post */ }
    else if (jaTem && !codigoDado) await thread.send({ embeds: [{ description: `✅ Recebemos o seu diagnóstico **${jaTem}** — ele já vai junto pra equipe.`, color: 0x22C55E }] });
    else if (ferramentaNaoEscolhida) await thread.send({ embeds: [{ description: 'Seu post já está na fila da equipe. Se puder, diga de qual ferramenta é a dúvida (**CenaDrop One**, **CenaDrop Multi**, **Narrativa** ou **Elo IA**): ajuda a equipe a responder mais rápido.', color: 0x3B82F6 }] });
    else if (tecnico && !jaTem && !recente && cfg.diag && cfg.pedirDiag) await thread.send({ embeds: [EMBED_DIAG] });
    const criado = Date.now();
    const conta = await contaDoAluno(user.id);
    const codigo = jaTem || recente;
    const diag = await diagnostico(codigo);
    const inicial = await thread.fetchStarterMessage().catch(() => null);
    const descricao = codigoDado ? `🩺 Chamado aberto pelo bot a partir do diagnóstico ${codigoDado} (o aluno não abriu post).${diag?.mensagem ? `\n\n**Recado do aluno:** "${diag.mensagem}"` : ''}` : inicial?.content;
    const assunto = assuntoDe(thread);
    const anexos = inicial ? [...inicial.attachments.values()].map((a) => a.url) : [];

    const staffForum = await client.channels.fetch(FILAS[filaNome].chamados);
    const staffTags = tagsDe(staffForum);
    const staff = await staffForum.threads.create({
      name: `${thread.name}`.slice(0, 95),
      appliedTags: [staffTags[ehBot ? 'Bot respondeu' : 'Na fila'], ...cfg.etiquetasExtras(assunto).map((n) => staffTags[n])].filter(Boolean).slice(0, 5),
      message: {
        // texto solto = prévia que aparece na lista do fórum
        content: `${ehBot ? '🤖' : '🎫'} **${user.username}** · ${assunto || 'sem assunto'} · ${(descricao || '').replace(/\s+/g, ' ').slice(0, 140)}`,
        allowedMentions: { parse: [] },
        embeds: [{
          title: thread.name.slice(0, 256),
          url: linkThread(GUILD_ID, thread.id),
          description: (descricao || '(sem texto)').slice(0, 3500),
          color: 0xEAB308,
          fields: [
            ...(ferramentaNaoEscolhida ? [{ name: '🧭 Ferramenta não escolhida', value: 'O aluno não disse de qual ferramenta é. Pergunte aqui, ou coloque a etiqueta certa no post dele: o caso muda de fila sozinho.', inline: false }] : []),
            { name: 'Cliente', value: `**${user.username}** \`${user.id}\``, inline: true },
            { name: 'Assunto', value: assunto || '—', inline: true },
            { name: conta.campo, value: conta.texto, inline: false },
            ...(cfg.diag ? [{ name: 'Diagnóstico', value: textoDiag(diag, codigo), inline: false }] : []),
            ...(anexos.length ? [{ name: 'Anexos', value: anexos.slice(0, 5).join('\n').slice(0, 1000) }] : []),
            ...(botResumo ? [{ name: '🤖 O bot respondeu no post', value: botResumo.slice(0, 1024) }] : []),
          ],
          footer: { text: `ref:${thread.id}:${card ? card.id : 0}` },
        }],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('sup:resolver').setStyle(ButtonStyle.Success).setLabel('Marcar como resolvido').setEmoji('✅'),
        )],
      },
    });
    const cliente = user.username;
    donos.set(thread.id, user.id);
    chamados.set(thread.id, { staffId: staff.id, cardId: card ? card.id : null, status: ehBot ? 'bot' : 'fila', criado, titulo: thread.name, cliente, fila: filaNome, desde: Date.now() });
    anotarCodigo(thread.id, codigo);
    doStaff.set(staff.id, thread.id);
    if (codigo && cfg.diag) await ligarCartaoDiag(codigo, staff.id);
    if (ehBot) { await atualizarFila(); return; }
    await marcarStatus(thread, 'Na fila');
    await logStaff(`🎫 Novo chamado na fila ${FILAS[filaNome].nome} · **${cliente}** · "${thread.name}" · <#${staff.id}>`);
    await atualizarFila();
  }

  // 🤖 Bot respondeu → 🟡 Na fila (aluno clicou 🙋, escreveu de novo, ou voltou depois)
  async function promover(cid, motivo) {
    const c = chamados.get(cid);
    if (!c || c.status !== 'bot') return;
    c.status = 'fila';
    c.criado = Date.now();   // a ordem da fila conta a partir de quando ele pediu a equipe
    const th = await client.channels.fetch(cid);
    const card = await th.send({ embeds: [cartao('fila', posicao(cid))] });
    c.cardId = card.id;
    cartaoTexto.set(card.id, cartao('fila', posicao(cid)).title);
    // pede o código só se for técnico e ainda não veio
    const assuntoTag = assuntoDe(th);
    const inicialTxt = (await th.fetchStarterMessage().catch(() => null))?.content || '';
    const tecnico = ehTecnico(assuntoTag, `${th.name} ${inicialTxt}`);
    if (tecnico && cfg.diag && cfg.pedirDiag && !(codigosDe.get(cid)?.size) && !(await procurarCodigo(th))) await th.send({ embeds: [EMBED_DIAG] });
    await marcarStatus(th, 'Na fila');
    const st = await client.channels.fetch(c.staffId).catch(() => null);
    if (st) {
      await marcarStatus(st, 'Na fila');
      const ini = await st.fetchStarterMessage().catch(() => null);
      if (ini?.embeds?.[0]) await ini.edit({ embeds: [{ ...ini.embeds[0].toJSON(), color: 0xEAB308, footer: { text: `ref:${cid}:${card.id}` } }] });
      await st.send(`🟡 **Entrou na fila:** o aluno ${motivo}.`);
    }
    await logStaff(`🎫 Chamado foi pra fila (${motivo}) · **${c.cliente}** · "${c.titulo}" · <#${c.staffId}>`);
    await atualizarFila();
  }

  // Reposta o cartão da fila no fim da conversa (o antigo some) — pra posição não ficar escondida lá em cima
  async function descerCartao(th) {
    const c = chamados.get(th.id);
    if (!c || !c.cardId) return;
    try {
      const antigo = await th.messages.fetch(c.cardId).catch(() => null);
      const pos = c.status === 'fila' ? posicao(th.id) : null;
      const novo = await th.send({ embeds: [cartao(c.status, pos)] });
      if (antigo) await antigo.delete().catch(() => {});
      cartaoTexto.delete(c.cardId);
      c.cardId = novo.id;
      cartaoTexto.set(novo.id, cartao(c.status, pos).title);
      // atualiza o "endereço" no chamado do Staff (sobrevive a reinício)
      const st = await client.channels.fetch(c.staffId);
      const ini = await st.fetchStarterMessage().catch(() => null);
      if (ini?.embeds?.[0]) await ini.edit({ embeds: [{ ...ini.embeds[0].toJSON(), footer: { text: `ref:${th.id}:${novo.id}` } }] });
    } catch (err) {
      console.error(`${TAG} descer cartão:`, err.message);
    }
  }

  async function resolver(cid, quem) {
    const c = chamados.get(cid);
    if (!c) return;
    const ehEmail = cid.startsWith('mail:');
    const thCaso = ehEmail ? null : await client.channels.fetch(cid).catch(() => null);
    if (ehEmail) await salvarCasoEmail(cid, c, quem);
    if (thCaso) await salvarCaso(thCaso, { resolvidoPor: quem === 'equipe' ? 'equipe' : quem === 'prazo' ? 'bot' : 'cliente', staffId: c.staffId });
    // Fase B4 (30/11/26): o produto pode propor "virar resposta da base" com o caso já salvo (só o Narrativa usa; não trava o resolver)
    if (cfg.aoResolver) Promise.resolve().then(() => cfg.aoResolver({ cid, staffId: c.staffId, titulo: c.titulo, quem }))
      .catch((err) => console.error(`${TAG} aoResolver:`, err.message));
    // diagnóstico citado e que ninguém respondeu → fecha junto com o chamado
    const codigosChamado = [...(codigosDe.get(cid) || [])];
    if (codigosChamado.length && cfg.diag) {
      const { data: fechados } = await porFonte(codigosChamado, (q, f, cs) => q
        .update({ status: 'encerrado', respondido_em: new Date().toISOString(), respondido_por: quem, respondido_via: 'chamado-fechado' })
        .in('codigo', cs).or('status.is.null,status.not.in.(respondido,encerrado)').select('codigo, staff_msg_id'));
      await atualizarCartoesDiag(fechados, `chamado fechado (${quem === 'equipe' ? 'pela equipe' : 'pelo aluno'})`, 0x6B7280);
    }
    chamados.delete(cid);
    doStaff.delete(c.staffId);
    if (!ehEmail) try {
      const th = await client.channels.fetch(cid);
      const card = c.cardId ? await th.messages.fetch(c.cardId).catch(() => null) : null;
      if (card) await card.edit({ embeds: [cartao('resolvido')] });
      await marcarStatus(th, 'Resolvido');
      if (quem === 'equipe') await th.send({ embeds: [{ description: '✅ A equipe marcou este chamado como **resolvido**. Se voltar a acontecer, é só escrever aqui.', color: 0x22C55E }] });
      if (quem === 'prazo') await th.send({ embeds: [{ description: '✅ Como não tivemos retorno, marcamos como **resolvido**. Se ainda precisar, é só escrever aqui que você entra na fila.', color: 0x22C55E }] });
    } catch (err) { console.error(`${TAG} resolver/cliente:`, err.message); }
    try {
      const st = await client.channels.fetch(c.staffId);
      await marcarStatus(st, 'Resolvido');
      await st.send(quem === 'equipe' ? '✅ Fechado.' : quem === 'prazo' ? '✅ Fechado sozinho: o bot respondeu e o aluno não voltou em 3 dias.' : '✅ O cliente marcou como resolvido.');
      await st.setArchived(true);
    } catch (err) { console.error(`${TAG} resolver/staff:`, err.message); }
    await atualizarFila();
  }

  // Resposta da equipe → post do cliente (usado pelo relay do Staff e pelo #diagnosticos)
  async function enviarAoCliente(cid, txt, files = [], quem = 'equipe', { aprender = null, links = [] } = {}) {
    if (cid.startsWith('mail:')) return responderPorEmail(cid, txt, files, quem);
    const th = await client.channels.fetch(cid);
    if (th.archived) await th.setArchived(false);
    const dono = await donoDe(th);
    const enviada = await th.send({
      content: `<@${dono}>`, // marca o cliente: o servidor só notifica menções
      embeds: txt ? [{ author: { name: cfg.equipe, icon_url: client.user.displayAvatarURL() }, description: txt.slice(0, 4000), color: COR,
        ...(aprender ? { fields: [{ name: '📚 Pra aprender mais', value: aprender.slice(0, 1024) }] } : {}) }] : [],
      components: links.length ? [new ActionRowBuilder().addComponents(...links.slice(0, 5).map((l) =>
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url).setEmoji(l.emoji || '🔗')))] : [],
      files,
      allowedMentions: { users: [dono] },
    });
    try { await depoisDeEnviar(cid, th, txt, quem); }
    catch (err) { err.enviada = enviada.id; throw err; }   // já chegou ao aluno: quem chamou não pode mandar de novo
    return enviada;
  }

  async function depoisDeEnviar(cid, th, txt, quem) {
    const c = chamados.get(cid);
    if (c && (c.status === 'fila' || c.status === 'bot')) {
      c.status = 'atendimento';
      await marcarStatus(th, 'Em atendimento');
      const st = await client.channels.fetch(c.staffId).catch(() => null);
      if (st) await marcarStatus(st, 'Em atendimento');
      await atualizarFila();
    }
    // diagnósticos citados neste chamado passam a "respondido"
    const codigos = [...(codigosDe.get(cid) || [])];
    if (codigos.length && txt && cfg.diag) {
      const { data: marcados } = await porFonte(codigos, (q, f, cs) => q
        .update({ status: 'respondido', resposta: txt.slice(0, 4000), respondido_em: new Date().toISOString(), respondido_por: quem, respondido_via: 'chamado' })
        .in('codigo', cs).or('status.is.null,status.not.in.(respondido,encerrado)').select('codigo, staff_msg_id'));
      await atualizarCartoesDiag(marcados, `respondido 📌 no chamado por ${quem}`, 0x22C55E, txt);
    }
  }

  // cartão do diagnóstico no Staff: no #diagnosticos da ferramenta; os de antes da Fase 3 (28/11) ficaram todos no do One
  async function cartaoDoDiag(codigo, msgId) {
    const canais = [FILAS[filaDoCodigo(codigo)].diag, ...Object.values(FILAS).map((f) => f.diag)];
    for (const id of [...new Set(canais)]) {
      const canal = await client.channels.fetch(id).catch(() => null);
      const msg = canal ? await canal.messages.fetch(msgId).catch(() => null) : null;
      if (msg) return msg;
    }
    return null;
  }

  // O cartão do #diagnosticos acompanha o chamado: respondido ali (verde) ou fechado sem resposta da equipe (cinza)
  async function atualizarCartoesDiag(linhas, situacao, cor, resposta = null) {
    if (!linhas?.length) return;
    try {
      for (const d of linhas) {
        if (!d.staff_msg_id) continue;
        const msg = await cartaoDoDiag(d.codigo, d.staff_msg_id);
        if (!msg?.embeds?.[0]) continue;
        const e = msg.embeds[0].toJSON();
        const fields = (e.fields || []).filter((f) => !['A resposta vai por', 'Resposta'].includes(f.name));
        if (resposta) fields.push({ name: 'Resposta', value: resposta.slice(0, 1000) });
        await msg.edit({ embeds: [{ ...e, color: cor, title: `${cor === 0x22C55E ? '✅' : '✔️'} ${d.codigo} · ${situacao}`, fields }], components: [] });
      }
    } catch (err) {
      console.error(`${TAG} cartão do diagnóstico:`, err.message);
    }
  }

  // Cartão do #diagnosticos ganha o atalho pro chamado: a resposta passa a ser dada lá
  async function ligarCartaoDiag(codigo, staffId) {
    try {
      const { data: d } = await db().from(fonteDe(codigo).tabela).select('id, codigo, staff_msg_id, status').eq('codigo', codigo).maybeSingle();
      if (!d?.staff_msg_id || ['respondido', 'encerrado'].includes(d.status)) return;
      const msg = await cartaoDoDiag(codigo, d.staff_msg_id);
      if (!msg?.embeds?.[0]) return;
      const e = msg.embeds[0].toJSON();
      const fields = [...(e.fields || []).filter((f) => f.name !== 'A resposta vai por'), { name: 'A resposta vai por', value: `📌 responda no chamado <#${staffId}>` }];
      await msg.edit({ embeds: [{ ...e, color: 0x3B82F6, title: `📌 ${d.codigo} · ${e.title.replace(/^\S+ /, '').split(' · ')[1] || 'aluno'} · no chamado`, fields }],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Abrir o chamado').setEmoji('📌').setURL(linkThread(STAFF_GUILD, staffId)),
        )] });
    } catch (err) {
      console.error(`${TAG} ligar cartão do diagnóstico:`, err.message);
    }
  }

  // ── chamado 📧 (aluno sem Discord): resposta sai por e-mail ─────────────────
  async function dadosDoAlunoEmail(cid) {
    const codigos = [...(codigosDe.get(cid) || [])];
    const { data } = await porFonte(codigos, (q, f, cs) => q.select(`codigo, email, nome, criado, ${cfg.camposAluno}`).in('codigo', cs));
    const d = maisNovoPrimeiro(data || [])[0] || {};
    let email = d.email, nome = d.nome;
    if ((!email || !nome) && d.chave) {
      const { data: lic } = await db().from('licenses').select('email, name').eq('key', d.chave).maybeSingle();
      email = email || lic?.email; nome = nome || lic?.name;
    }
    return { email, nome, codigo: d.codigo || codigos[0], codigos };
  }

  async function responderPorEmail(cid, txt, files, quem) {
    const c = chamados.get(cid);
    const a = await dadosDoAlunoEmail(cid);
    const anexos = files.length ? `\n\n(anexos: ${files.map((f) => f.attachment).join(' ')})` : '';
    await cfg.enviarEmail({ para: a.email, nome: a.nome, codigo: a.codigos.join(', '), texto: `${txt || ''}${anexos}` });
    if (c && (c.status === 'fila' || c.status === 'bot')) {
      c.status = 'atendimento';
      const st = await client.channels.fetch(c.staffId).catch(() => null);
      if (st) await marcarStatus(st, 'Em atendimento');
      await atualizarFila();
    }
    const { data: marcados } = await porFonte(a.codigos, (q, f, cs) => q
      .update({ status: 'respondido', resposta: (txt || '').slice(0, 4000), respondido_em: new Date().toISOString(), respondido_por: quem, respondido_via: 'email' })
      .in('codigo', cs).or('status.is.null,status.not.in.(respondido,encerrado)').select('codigo, staff_msg_id'));
    await atualizarCartoesDiag(marcados, `respondido 📧 por e-mail por ${quem}`, 0x22C55E, txt);
    const st = await client.channels.fetch(c?.staffId).catch(() => null);
    if (st) await st.send(`📧 Enviado por e-mail pra ${(a.email || '').replace(/^(.).*?@/, '$1***@')}.`);
  }

  // ── 📧 → Discord (11/11/26): o aluno sem Discord ativou a chave no servidor DEPOIS do diagnóstico → o mesmo
  //    chamado passa a responder pelo post dele no #suporte (posição na fila e histórico mantidos). Roda a cada 2 min.
  const migracaoFalhou = new Set();
  async function emailParaDiscord() {
    if (cfg.produto !== 'cenadrop') return;   // usa licenses.discord_id (conta do CenaDrop); o Narrativa liga a conta por outro caminho
    for (const [cid, c] of [...chamados.entries()]) {
      if (!cid.startsWith('mail:') || migracaoFalhou.has(cid)) continue;
      try {
        const codigos = [...(codigosDe.get(cid) || [])];
        if (!codigos.length) continue;
        const { data: ddBruto } = await porFonte(codigos, (q, f, cs) => q.select('codigo, chave, plataforma, criado').in('codigo', cs));
        const dd = maisNovoPrimeiro(ddBruto || []);
        const chaves = [...new Set((dd || []).map((x) => x.chave).filter(Boolean))];
        if (!chaves.length) continue;
        const { data: lics } = await db().from('licenses').select('discord_id').in('key', chaves).not('discord_id', 'is', null);
        const discordId = lics?.[0]?.discord_id;
        if (!discordId) continue;
        const guild = await client.guilds.fetch(GUILD_ID);
        const membro = await guild.members.fetch(discordId).catch(() => null);
        if (!membro) continue;

        const jaRespondido = c.status === 'atendimento';
        const forum = await client.channels.fetch(SUPORTE);
        const tags = tagsDe(forum);
        const thread = await forum.threads.create({
          name: `🩺 Diagnóstico ${codigos.join(' · ')}`.slice(0, 95),
          appliedTags: [tags[produtoDoCodigo(codigos[0])], cfg.tagDoDiag(dd[0] || {}, tags)].filter(Boolean),
          message: {
            content: `<@${discordId}>, que bom te ver aqui! 🙂 O seu diagnóstico **${codigos.join(', ')}** estava com a equipe ` +
              (jaRespondido ? 'e já te respondemos por e-mail. Daqui pra frente a conversa segue **aqui**.' : 'e a resposta vai sair **aqui**, em ordem de chegada (o cartão abaixo mostra a sua posição).'),
            allowedMentions: { users: [discordId] },
          },
        });
        donos.set(thread.id, discordId);
        const pos = c.status === 'fila' ? posicao(cid) : null;
        const card = await thread.send({ embeds: [cartao(c.status, pos)] });
        cartaoTexto.set(card.id, cartao(c.status, pos).title);
        await marcarStatus(thread, c.status === 'fila' ? 'Na fila' : 'Em atendimento');

        // o mesmo chamado do Staff passa a apontar pro post (chave nova = id do post)
        chamados.delete(cid);
        chamados.set(thread.id, { ...c, cardId: card.id, email: null });
        doStaff.set(c.staffId, thread.id);
        codigosDe.set(thread.id, new Set(codigos));
        codigosDe.delete(cid);
        const st = await client.channels.fetch(c.staffId);
        if (st.archived) await st.setArchived(false);
        const ini = await st.fetchStarterMessage().catch(() => null);
        if (ini?.embeds?.[0]) {
          const e = ini.embeds[0].toJSON();
          const fields = (e.fields || []).map((f) => (f.name === 'Cliente' ? { ...f, value: `**${membro.user.username}** \`${discordId}\`` } : f));
          await ini.edit({ embeds: [{ ...e, title: (e.title || '').replace(/^📧 /, '💬 '), url: linkThread(GUILD_ID, thread.id),
            description: '**O aluno entrou no Discord:** a sua resposta aqui agora vai pelo post dele no #suporte (não mais por e-mail).',
            fields, footer: { text: `ref:${thread.id}:${card.id}` } }] });
        }
        await st.setName(st.name.replace(/^📧 /, '💬 ').slice(0, 100)).catch(() => {});
        await st.send(`🔁 **${membro.user.username} entrou no Discord.** A partir de agora o que você escrever aqui vai pro post dele: <#${thread.id}>${jaRespondido ? ' (a 1ª resposta já tinha ido por e-mail)' : ''}.`);
        await ligarCartaoDiag(codigos[0], c.staffId);
        await logStaff(`🔁 Chamado 📧 virou Discord · **${membro.user.username}** · ${codigos.join(', ')} · <#${c.staffId}>`);
        await atualizarFila();
      } catch (err) {
        migracaoFalhou.add(cid);
        console.error(`${TAG} 📧→Discord:`, err.message);
        await logStaff(`🔴 Não consegui passar o chamado 📧 pro Discord (${cid}): ${String(err.message).slice(0, 200)}`).catch(() => {});
      }
    }
  }

  async function abrirChamadoEmail(d) {
    const fonte = fonteDe(d.codigo);
    const { data: dd } = await db().from(fonte.tabela)
      .select(`id, email, nome, ${cfg.camposAluno}, ${fonte.campos}`).eq('codigo', d.codigo).maybeSingle();
    if (!dd) return null;
    let email = dd.email, lic = null;
    if (dd.chave) ({ data: lic } = await db().from('licenses').select('key, email, name, active, status, source').eq('key', dd.chave).maybeSingle());
    email = email || lic?.email;
    // mesmo aluno já tem chamado 📧 aberto NA MESMA FERRAMENTA → junta neste (One e Multi não se misturam)
    const filaNome = filaDoCodigo(dd.codigo);
    const mesmo = [...chamados.entries()].find(([, c]) => c.email && email && c.email === email.toLowerCase() && (c.fila || FILA_PADRAO) === filaNome);
    if (mesmo) {
      const [cid, c] = mesmo;
      anotarCodigo(cid, dd.codigo);
      const st = await client.channels.fetch(c.staffId).catch(() => null);
      if (st) { if (st.archived) await st.setArchived(false); await st.send({ embeds: [{ title: '🩺 Outro diagnóstico do mesmo aluno', description: textoDiag(dd, dd.codigo), color: 0x3B82F6 }] }); }
      await ligarCartaoDiag(dd.codigo, c.staffId);
      return cid;
    }
    const cid = `mail:${dd.id}`;
    const nome = dd.nome || lic?.name || 'aluno';
    const conta = cfg.contaDoDiag ? await cfg.contaDoDiag(dd, db)
      : { campo: 'Licença', texto: lic ? `${mascarar(lic.key)} · ${lic.source || '—'} · ${lic.active !== false && lic.status !== 'inactive' ? 'ativa ✅' : 'DESATIVADA ⛔'}` : 'chave não encontrada' };
    const staffForum = await client.channels.fetch(FILAS[filaNome].chamados);
    const staffTags = tagsDe(staffForum);
    const staff = await staffForum.threads.create({
      name: `📧 ${dd.codigo} · ${nome}`.slice(0, 95),
      appliedTags: [staffTags['Na fila']].filter(Boolean),
      message: {
        content: `📧 **${nome}** · sem Discord · ${(dd.mensagem || 'sem recado').replace(/\s+/g, ' ').slice(0, 140)}`,
        allowedMentions: { parse: [] },
        embeds: [{
          title: `📧 ${dd.codigo} · ${nome}`.slice(0, 256),
          description: `**Este aluno não está no Discord.** Responda aqui normalmente: **a sua mensagem vai por E-MAIL** pra ele.\n\`//\` no começo = nota interna (não vai).${dd.mensagem ? `\n\n**Recado do aluno:** "${dd.mensagem.slice(0, 1500)}"` : ''}`,
          color: 0xEAB308,
          fields: [
            { name: 'Cliente', value: `**${nome}** \`${(email || '').replace(/^(.).*?@/, '$1***@')}\``, inline: true },
            { name: conta.campo, value: conta.texto, inline: false },
            { name: 'Diagnóstico', value: textoDiag(dd, dd.codigo), inline: false },
          ],
          footer: { text: `ref:${cid}:0` },
        }],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('sup:resolver').setStyle(ButtonStyle.Success).setLabel('Marcar como resolvido').setEmoji('✅'),
        )],
      },
    });
    chamados.set(cid, { staffId: staff.id, cardId: null, status: 'fila', criado: Date.now(), titulo: staff.name, cliente: nome, email: (email || '').toLowerCase() || null, fila: filaNome });
    anotarCodigo(cid, dd.codigo);
    doStaff.set(staff.id, cid);
    await ligarCartaoDiag(dd.codigo, staff.id);
    await logStaff(`📧 Chamado por e-mail na fila · **${nome}** · ${dd.codigo} · <#${staff.id}>`);
    await atualizarFila();
    return cid;
  }

  // O aluno já citou o código num post do #suporte (mesmo sem ter entrado na fila)? → não abre outro
  async function postComCodigo(codigo) {
    const forum = await client.channels.fetch(SUPORTE);
    const { threads } = await forum.threads.fetchActive();
    for (const th of threads.values()) {
      if (th.parentId !== SUPORTE) continue;
      if (th.name.includes(codigo)) return th.id;
      const msgs = await th.messages.fetch({ limit: 50 }).catch(() => null);
      if (msgs?.some((m) => !m.author.bot && m.content.includes(codigo))) return th.id;
    }
    return null;
  }

  // Diagnóstico enviado e nenhum chamado em 10 min → o bot abre o post no #suporte em nome do aluno
  async function abrirChamadoDoDiagnostico(d, discordId) {
    const guild = await client.guilds.fetch(GUILD_ID);
    const membro = await guild.members.fetch(discordId).catch(() => null);
    if (!membro) return null; // saiu do servidor → vira chamado 📧
    // o mesmo aluno já tem chamado aberto → o diagnóstico novo entra nele (não abre 2º post)
    for (const [cid, c] of chamados) {
      if (cid.startsWith('mail:') || donos.get(cid) !== discordId) continue;
      if ((c.fila || FILA_PADRAO) !== filaDoCodigo(d.codigo)) continue;   // diagnóstico do Multi não entra no chamado do One (e vice-versa)
      anotarCodigo(cid, d.codigo);
      const st = await client.channels.fetch(c.staffId).catch(() => null);
      const { data: dd } = await db().from(fonteDe(d.codigo).tabela).select(fonteDe(d.codigo).campos).eq('codigo', d.codigo).maybeSingle();
      if (st) { if (st.archived) await st.setArchived(false); await st.send({ embeds: [{ title: '🩺 Outro diagnóstico do mesmo aluno', description: textoDiag(dd, d.codigo), color: 0x3B82F6 }] }); }
      await ligarCartaoDiag(d.codigo, c.staffId);
      return cid;
    }
    const jaPostou = await postComCodigo(d.codigo);
    if (jaPostou) return jaPostou; // está no post dele; quando pedir ajuda, o chamado leva o código
    const forum = await client.channels.fetch(SUPORTE);
    const tags = tagsDe(forum);
    const tag = cfg.tagDoDiag(d, tags);
    const thread = await forum.threads.create({
      name: `🩺 Diagnóstico ${d.codigo}`,
      appliedTags: [tags[produtoDoCodigo(d.codigo)], tag].filter(Boolean),
      message: {
        content: `<@${discordId}>, recebemos o seu diagnóstico **${d.codigo}** e abrimos este chamado pra você. 🙂\n` +
          'A equipe responde **aqui**, em ordem de chegada (o cartão abaixo mostra a sua posição). Se quiser, conte mais detalhes aqui embaixo.',
        allowedMentions: { users: [discordId] },
      },
    });
    donos.set(thread.id, discordId);
    await abrirChamado(thread, membro.user, { codigoDado: d.codigo });
    await logStaff(`🩺 Chamado aberto pelo bot a partir do diagnóstico ${d.codigo} · ${membro.user.username} · <#${chamados.get(thread.id)?.staffId}>`);
    return thread.id;
  }

  // Equipe escreveu num chamado que não está aberto: antes a mensagem sumia calada. `//` é nota e `!` é comando: sem aviso.
  async function avisarNaoEnviada(msg, txt) {
    if (txt.startsWith('//') || txt.startsWith('!') || msg.channel.ownerId !== client.user.id) return;
    if (!temStatus(msg.channel, 'Resolvido')) {
      await msg.reply({ content: '⚠️ **Esta mensagem não foi enviada ao aluno.** O bot ainda está ligando ou não achou o chamado aberto. Espere 1 minuto e mande de novo.', allowedMentions: { parse: [] } });
      return;
    }
    const ini = await msg.channel.fetchStarterMessage().catch(() => null);
    const post = ini?.embeds?.[0]?.footer?.text?.match(/^ref:(\d+):/)?.[1];
    await msg.reply({ content: `⚠️ **Chamado fechado: esta mensagem não foi enviada ao aluno.**${post ? ` Pra falar com ele, escreva direto no post: ${linkThread(GUILD_ID, post)}` : ''}`, allowedMentions: { parse: [] } });
  }

  // ── Rotina da aba DIAGNOSTICOS (19/12/26) ────────────────────────────────────
  // O script do Mac (triagem/responder.py) NÃO escreve mais no post do aluno: deixa um cartão de PEDIDO no chamado do Staff,
  // com o token do bot daquela fila, e este motor envia (enviarAoCliente) ou fecha (resolver). Assim fila, cartão, painel e
  // diagnóstico ficam certos. Rodapé do cartão: `rotina:responder|resolver:<post do aluno>:<última mensagem do aluno, ou 0>`.
  //   responder → descrição = texto pro aluno · resolver → descrição = a última mensagem INTEIRA do aluno, em que ele confirma que resolveu
  // Quem pode pedir: SÓ mensagem deste próprio bot, sem webhook e sem texto solto. O que o aluno escreve chega ao Staff sempre
  // como texto (`content`), nunca como rodapé de cartão. Resultado no rodapé: rotina:ok:<msg> · :recusado · :erro[:<msg>] · :fechando
  const PEDIDO = /^rotina:(responder|resolver):(\d+|mail:[0-9a-f-]+):(\d+)$/;
  const PEDIDO_VALE = 45 * 1000;             // bot religando não atende pedido velho: o script já avisou que não saiu
  const QUEM_ROTINA = 'rotina DIAGNOSTICOS';
  const pedidosVistos = new Set(), pedidoEmCurso = new Set();
  const pedidoDaRotina = (msg) => (msg.author?.id === client.user.id && !msg.webhookId && !msg.content && msg.embeds?.length === 1
    && FORUNS_CHAMADOS.has(msg.channel?.parentId) ? (msg.embeds[0].footer?.text || '').match(PEDIDO) : null);
  const umaLinha = (t) => norm(t).replace(/\s+/g, ' ').trim();

  // devolve o motivo da recusa, ou null se pode seguir
  async function motivoParaRecusar(msg, [, acao, cidPedido, ultimaLida], texto) {
    if (Date.now() - msg.createdTimestamp > PEDIDO_VALE) return 'o pedido passou dos 45 segundos';
    if (cidPedido.startsWith('mail:')) return 'chamado por e-mail: responda escrevendo no chamado';
    const cid = doStaff.get(msg.channel.id);
    if (!cid) return 'o chamado está fechado (ou o bot acabou de religar)';
    if (cid !== cidPedido) return 'o pedido é de outro post';
    if (!texto) return 'pedido sem texto';
    const th = await client.channels.fetch(cid);
    const dono = await donoDe(th);
    const msgs = [...(await th.messages.fetch({ limit: 100 })).values()];
    const maior = (lista) => lista.reduce((a, m) => (BigInt(m.id) > a ? BigInt(m.id) : a), 0n);
    const doAluno = msgs.filter((m) => m.author.id === dono);
    const aluno = maior(doAluno);
    const equipe = maior(msgs.filter((m) => m.author.id === client.user.id && m.embeds.some((e) => EQUIPES.includes(e.author?.name))));
    if (aluno !== BigInt(ultimaLida)) return 'o aluno escreveu depois da análise';
    if (equipe && equipe > aluno) return 'já respondido, e o aluno não escreveu depois';
    if (acao === 'resolver') {
      if (!equipe) return 'ninguém respondeu este chamado ainda';
      // a mensagem INTEIRA: com trecho, "deu certo" passaria num "não deu certo"
      const ultima = doAluno.find((m) => BigInt(m.id) === aluno);
      if (umaLinha(texto) !== umaLinha(ultima?.content)) return 'a confirmação tem que ser a última mensagem inteira do aluno';
    }
    return null;
  }

  async function atenderPedido(msg, pedido) {
    if (pedidosVistos.has(msg.id)) return;
    pedidosVistos.add(msg.id);
    const acao = pedido[1], canal = msg.channel.id;
    const texto = (msg.embeds[0].description || '').trim();
    const cartaoPedido = (title, rodape, color) => msg.edit({ embeds: [{ title, description: texto || '(sem texto)', color, footer: { text: rodape } }] })
      .catch((err) => console.error(`${TAG} cartão da rotina:`, err.message));
    if (pedidoEmCurso.has(canal)) return cartaoPedido('⛔ Pedido da rotina recusado: já há outro em andamento', 'rotina:recusado', 0x6B7280);
    pedidoEmCurso.add(canal);
    try {
      const motivo = await motivoParaRecusar(msg, pedido, texto);
      if (motivo) {
        await cartaoPedido(`⛔ Pedido da rotina recusado: ${motivo}`.slice(0, 256), 'rotina:recusado', 0x6B7280);
        return;
      }
      const cid = pedido[2], cliente = chamados.get(cid)?.cliente || 'aluno';
      if (acao === 'resolver') {   // o cartão muda ANTES: depois de fechado o chamado fica arquivado e não aceita edição
        await cartaoPedido('🔒 Fechado pela rotina: o aluno confirmou que resolveu', 'rotina:fechando', 0x22C55E);
        await resolver(cid, 'equipe');
        await logStaff(`🔒 Chamado fechado pela rotina (o aluno confirmou) · **${cliente}** · <#${canal}>`);
        return;
      }
      await cartaoPedido('📤 Enviando ao aluno…', 'rotina:enviando', 0x3B82F6);
      const enviada = await enviarAoCliente(cid, texto, [], QUEM_ROTINA);
      await cartaoPedido('📤 Resposta da rotina enviada ao aluno', `rotina:ok:${enviada.id}`, 0x22C55E);
      await encerrarSugestoes(msg.channel, texto);
      await logStaff(`📤 A rotina respondeu **${cliente}** · <#${canal}>`);
    } catch (err) {
      console.error(`${TAG} pedido da rotina:`, err);
      await cartaoPedido(err.enviada ? '🟠 Chegou ao aluno, mas a fila pode não ter atualizado' : `🔴 Erro no pedido da rotina: confira o post antes de repetir`,
        `rotina:erro${err.enviada ? `:${err.enviada}` : ''}`, 0xEF4444);
      await logStaff(`🔴 Erro no pedido da rotina · <#${canal}> · ${String(err.message || err).slice(0, 200)}`).catch(() => {});
    } finally { pedidoEmCurso.delete(canal); }
  }

  // Sugestão da IA que estava esperando clique: sai da frente SEM perder o texto dela (é o par "sugestão → resposta certa" do aprendizado)
  async function encerrarSugestoes(st, texto) {
    const msgs = await st.messages.fetch({ limit: 50 }).catch(() => null);
    for (const m of msgs?.values() || []) {
      const e = m.author.id === client.user.id ? m.embeds[0] : null;
      if (!e || !/^sug:\d+$/.test(e.footer?.text || '') || !(e.title || '').startsWith('🤖')) continue;
      const igual = umaLinha(e.description) === umaLinha(texto);
      await m.edit({ embeds: [{ ...e.toJSON(), color: igual ? 0x22C55E : 0x6B7280,
        title: igual ? '✅ Enviada ao aluno pela rotina' : '🗑️ Descartada — a rotina respondeu com outro texto' }], components: [] })
        .catch((err) => console.error(`${TAG} sugestão:`, err.message));
    }
  }

  // ── 3/4. repasse de mensagens ─────────────────────────────────────────────
  // ── 29/12/26: mensagem no post de OUTRA pessoa → post próprio de quem escreveu ──────────────────────────
  // Equipe fica de fora: conta pessoal do Rayner (integrante da A SALA desde 28/11), dono do servidor e moderador.
  const EQUIPE_IDS = new Set(['1478017709550862454']);
  const ehEquipe = (msg) => EQUIPE_IDS.has(msg.author.id) || msg.guild?.ownerId === msg.author.id
    || !!msg.member?.permissions?.has?.(PermissionFlagsBits.ManageThreads);
  const movidos = new Map();          // `${post original}:${aluno}` → { pronto: Promise<post novo|null>, ate }
  const SEGUE_MS = 30 * 60 * 1000;    // mensagens seguintes nesse prazo vão pro MESMO post novo
  const anexos = (m) => [...m.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));

  async function postProprio(msg) {
    const k = `${msg.channel.id}:${msg.author.id}`;
    const reg = movidos.get(k);
    if (reg && Date.now() < reg.ate) {
      reg.ate = Date.now() + SEGUE_MS;
      const novo = await reg.pronto;
      if (novo) await seguirNoNovo(novo, msg);
      return;
    }
    const r = { ate: Date.now() + SEGUE_MS, pronto: abrirPostProprio(msg).catch(async (err) => {
      console.error(`${TAG} post próprio:`, err);
      await logStaff(`🔴 Não consegui abrir o post próprio de ${msg.author.username} (escreveu em "${msg.channel.name}") · ${String(err.message || err).slice(0, 200)} · ${linkThread(GUILD_ID, msg.channel.id)}`);
      return null;
    }) };
    movidos.set(k, r);
    await r.pronto;
  }

  async function abrirPostProprio(msg) {
    const forum = await client.channels.fetch(SUPORTE);
    const orig = msg.channel;
    const nome = msg.member?.displayName || msg.author.globalName || msg.author.username;
    const texto = (msg.content || '').trim();
    const titulo = (texto.replace(/\s+/g, ' ').slice(0, 90) || `Dúvida de ${nome}`).slice(0, 100);
    const corpo = `${MOVIDO}, <@${msg.author.id}>! Você escreveu no post de outra pessoa (${linkThread(GUILD_ID, orig.id)}), `
      + `então trouxemos a sua mensagem pra cá. A equipe responde por aqui.\n\n${SUA_MSG}${texto || '(só anexo)'}`;
    const tags = tagsDe(forum);
    const ferramenta = ferramentaNoTexto(texto);
    const tagFerr = ferramenta ? (tags[ferramenta] || (ferramenta === 'Elo IA' ? tags.Narrativa : null)) : null;
    const criar = (appliedTags) => forum.threads.create({
      name: titulo, appliedTags,
      message: { content: corpo.slice(0, 2000), files: anexos(msg), allowedMentions: { users: [msg.author.id] } },
    });
    // o fórum exige etiqueta: sem ferramenta conhecida tenta sem nenhuma; se o Discord recusar, vai com "Planos e outros"
    let novo;
    if (tagFerr) novo = await criar([tagFerr]);
    else try { novo = await criar([]); } catch { novo = await criar([tags['Planos e outros']].filter(Boolean)); }
    donos.set(novo.id, msg.author.id);
    await msg.reply({
      content: `<@${msg.author.id}>, este post é de outra pessoa. Abrimos um post só seu com a sua mensagem: <#${novo.id}>. Continue por lá, que é onde a equipe te responde. 🙂`,
      allowedMentions: { users: [msg.author.id] },
    }).catch(() => {});
    await logStaff(`📮 Mensagem no post de outra pessoa virou post próprio · ${msg.author.username} · de "${orig.name}" → ${linkThread(GUILD_ID, novo.id)}`);
    if (tagFerr) {   // nasceu com a ferramenta: não há threadUpdate → entrega direto ao robô dela
      for (const inst of INSTANCIAS) if (await inst.atenderMovido(novo.id, texto)) break;
    } else await perguntarProduto(novo);
    return novo;
  }

  async function seguirNoNovo(novo, msg) {
    await novo.send({ content: `${SEGUIU} <@${msg.author.id}> (mandou no outro post):\n${msg.content || ''}`.slice(0, 2000), files: anexos(msg), allowedMentions: { parse: [] } });
    await msg.react('📮').catch(() => {});
    for (const inst of INSTANCIAS) await inst.repassar(novo.id, msg).catch((err) => console.error(`${TAG} repassar 📮:`, err.message));
  }

  INSTANCIAS.push({
    // o post novo é desta ferramenta? atende igual a um post novo (base de respostas → chamado)
    atenderMovido: async (id, texto) => {
      const th = await client.channels.fetch(id).catch(() => null);
      if (!th || !ehMeu(th)) return false;
      await novoPost(th, { content: texto });
      return true;
    },
    // mensagem seguinte chegou: se o chamado é deste robô, vai pro Staff
    repassar: async (id, msg) => {
      const c = chamados.get(id);
      if (!c || id.startsWith('mail:')) return;
      const st = await client.channels.fetch(c.staffId);
      if (st.archived) await st.setArchived(false);
      await st.send({ content: `**🙋 Cliente (escreveu no post de outra pessoa; copiado pro post dele):** ${msg.content || ''}`.slice(0, 2000), files: anexos(msg), allowedMentions: { parse: [] } });
    },
  });

  client.on('messageCreate', async (msg) => {
    const pedido = pedidoDaRotina(msg);
    if (pedido) return atenderPedido(msg, pedido);
    if (msg.author.bot || !msg.channel.isThread?.()) return;
    try {
      // Staff → cliente
      if (FORUNS_CHAMADOS.has(msg.channel.parentId)) {
        const cid = doStaff.get(msg.channel.id);
        const txt = msg.content.trim();
        if (!cid) return avisarNaoEnviada(msg, txt);
        if (txt.startsWith('//')) return msg.react('📝').catch(() => {});
        if (txt.toLowerCase() === '!resolvido') return resolver(cid, 'equipe');
        await enviarAoCliente(cid, txt, [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name })), msg.author.username);
        await msg.react('✅').catch(() => {});
        return;
      }
      // cliente → Staff
      if (msg.channel.parentId === SUPORTE) {
        // 29/12/26: escreveu no post de OUTRA pessoa → post próprio (antes: silêncio no resolvido, "👥 Outro membro" no aberto)
        if (msg.id !== msg.channel.id && !ehEquipe(msg)) {
          const donoPost = await donoDe(msg.channel);
          const donoEhRobo = (await client.users.fetch(donoPost).catch(() => null))?.bot;   // post de robô sem aluno marcado
          if (!donoEhRobo && msg.author.id !== donoPost) {
            if (cfg.roteador) await postProprio(msg);
            return;
          }
        }
        const c = chamados.get(msg.channel.id);
        // sem ferramenta ainda e o dono respondeu por texto → mesma coisa que clicar no botão
        if (cfg.roteador && msg.id !== msg.channel.id && (!c || c.status === 'fila') && !tagsProduto(msg.channel).length
          && !temStatus(msg.channel, 'Resolvido') && msg.author.id === await donoDe(msg.channel)) {
          const nome = ferramentaNoTexto(msg.content);
          if (nome) {
            await marcarPergunta(msg.channel, nome);
            await aplicarProduto(msg.channel, nome);
            if (!c || nome !== (c.fila || FILA_PADRAO)) return;   // a fila certa recebe esta mensagem pelo repassarAnteriores
          }
        }
        if (!c) {
          if (!ehMeu(msg.channel)) return;   // A SALA: post da outra ferramenta é do outro bot
          // post já resolvido e o dono voltou a escrever → oferece a fila de novo (uma vez)
          const resolvido = msg.channel.appliedTags.some((id) => nomeTag(msg.channel.parent, id) === 'Resolvido');
          if (resolvido && msg.author.id === await donoDe(msg.channel)) {
            await msg.channel.send({ content: 'Voltou a acontecer? Você entrou na fila da equipe de novo. 👇' });
            await abrirChamado(msg.channel, msg.author);
            const st = await client.channels.fetch(chamados.get(msg.channel.id)?.staffId).catch(() => null);
            if (st) await st.send({ content: `**🙋 Cliente (voltou a escrever num post resolvido):** ${msg.content || ''}`.slice(0, 2000), allowedMentions: { parse: [] } });
          }
          return;
        }
        const st = await client.channels.fetch(c.staffId);
        if (st.archived) await st.setArchived(false);
        const dono = await donoDe(msg.channel);
        const quem = msg.author.id === dono ? '🙋 Cliente' : `👥 Outro membro (${msg.author.username})`;
        if (c.status === 'bot' && msg.author.id === dono) await promover(msg.channel.id, 'escreveu de novo no post');
        await st.send({
          content: `**${quem}:** ${msg.content || ''}`.slice(0, 2000),
          files: [...msg.attachments.values()].map((a) => ({ attachment: a.url, name: a.name })),
          allowedMentions: { parse: [] },
        });
        const codigo = cfg.diag ? msg.content.match(PADRAO_DIAG)?.[0] : null;
        const novoCodigo = codigo && !codigosDe.get(msg.channel.id)?.has(codigo);
        anotarCodigo(msg.channel.id, codigo);
        if (novoCodigo) await ligarCartaoDiag(codigo, c.staffId);
        if (codigo) await msg.reply({ content: `✅ Recebemos o diagnóstico **${codigo}** — já está com a equipe.`, allowedMentions: { parse: [] } }).catch(() => {});
        if (msg.author.id === dono && c.status !== 'fila') await descerCartao(msg.channel);
        if (codigo) await st.send({ embeds: [{ title: '🧰 Diagnóstico enviado', description: textoDiag(await diagnostico(codigo), codigo), color: 0x3B82F6 }] });
      }
    } catch (err) {
      console.error(`${TAG} repasse:`, err);
      await logStaff(`🔴 Erro no repasse do suporte · ${String(err.message || err).slice(0, 300)}`);
    }
  });

  // ── reconstrói a fila a partir do Discord ao ligar ────────────────────────
  async function reconstruir() {
    for (const [nomeFila, f] of Object.entries(FILAS)) await reconstruirFila(nomeFila, f.chamados);
    console.log(`${TAG} fila reconstruída: ${chamados.size} chamado(s) abertos`);
    await puxarDoLimbo();
    await atualizarFila();
  }

  // 28/11/26: os códigos que entraram no chamado DEPOIS de aberto (cartões "🩺 Outro diagnóstico do mesmo aluno" e
  // "🧰 Diagnóstico enviado", sempre postados por este bot com o código no começo) também são do chamado. Antes, a reconstrução
  // só lia o campo "Diagnóstico" da 1ª mensagem: depois de um reinício o diagnóstico parecia órfão e o cartão era postado de
  // novo (D-45GK no chamado D-TFD6, 18:17 e 19:14 do mesmo dia). Só esses cartões contam: código citado pela equipe num texto
  // pode ser de outro aluno e não pode ligar o diagnóstico dele a este chamado.
  async function codigosQueChegaramDepois(st) {
    const codigos = new Set();
    let antes;
    for (let pagina = 0; pagina < 5; pagina++) {
      const msgs = await st.messages.fetch({ limit: 100, ...(antes ? { before: antes } : {}) }).catch(() => null);
      if (!msgs?.size) break;
      for (const m of msgs.values()) {
        const e = m.author?.id === client.user.id ? m.embeds?.[0] : null;
        if (!/^(🩺 Outro diagnóstico|🧰 Diagnóstico enviado)/.test(e?.title || '')) continue;
        const c = (e.description || '').match(PADRAO_DIAG)?.[0];
        if (c) codigos.add(c);
      }
      if (msgs.size < 100) break;
      antes = [...msgs.keys()].reduce((a, b) => (BigInt(a) < BigInt(b) ? a : b));
    }
    return codigos;
  }

  async function reconstruirFila(nomeFila, forumId) {
    const forum = await client.channels.fetch(forumId);
    const ativos = await forum.threads.fetchActive();
    const arquivados = await forum.threads.fetchArchived({ limit: 100 }).catch(() => ({ threads: new Map() }));
    const todos = [...ativos.threads.values(), ...arquivados.threads.values()];
    for (const st of todos) {
      const nomes = st.appliedTags.map((id) => nomeTag(forum, id));
      const status = nomes.includes('Em atendimento') ? 'atendimento' : nomes.includes('Na fila') ? 'fila' : nomes.includes('Bot respondeu') ? 'bot' : null;
      if (!status) continue;
      const ini = await st.fetchStarterMessage().catch(() => null);
      const ref = ini?.embeds?.[0]?.footer?.text?.match(/^ref:(\d+|mail:[0-9a-f-]+):(\d+)$/);
      if (!ref) continue;
      const cliente = ini.embeds[0].fields?.find((f) => f.name === 'Cliente')?.value?.match(/\*\*(.+?)\*\*/)?.[1] || '?';
      chamados.set(ref[1], { staffId: st.id, cardId: ref[2] === '0' ? null : ref[2], status, criado: st.createdTimestamp, titulo: st.name, cliente, fila: nomeFila });
      const idCliente = ini.embeds[0].fields?.find((f) => f.name === 'Cliente')?.value?.match(/`(\d+)`/)?.[1];
      if (idCliente) donos.set(ref[1], idCliente);
      if (ref[1].startsWith('mail:') && cfg.diag) {   // chamado 📧: guarda o e-mail pra juntar diagnósticos do mesmo aluno
        let dm = null;   // o id do chamado 📧 é o id do diagnóstico; não diz de qual tabela → procura nas fontes
        for (const f of FONTES) { if (!dm) ({ data: dm } = await db().from(f.tabela).select('email').eq('id', ref[1].slice(5)).maybeSingle()); }
        chamados.get(ref[1]).email = (dm?.email || '').toLowerCase() || null;
      }
      anotarCodigo(ref[1], ini.embeds[0].fields?.find((f) => f.name === 'Diagnóstico')?.value?.match(PADRAO_DIAG)?.[0]);
      if (cfg.diag) for (const c of await codigosQueChegaramDepois(st)) anotarCodigo(ref[1], c);
      doStaff.set(st.id, ref[1]);
    }
  }

  // Post do #suporte sem chamado e não resolvido (o aluno nunca clicou 🙋) = ficou invisível pra equipe → vai pra fila
  async function puxarDoLimbo() {
    try {
      const forum = await client.channels.fetch(SUPORTE);
      const ativos = await forum.threads.fetchActive();
      for (const th of ativos.threads.values()) {
        if (th.parentId !== SUPORTE || chamados.has(th.id) || !ehMeu(th)) continue;   // A SALA: só os posts da minha ferramenta
        if (!tagsProduto(th).length && th.createdTimestamp > Date.parse('2026-11-28T06:00:00Z')) continue;   // esperando o aluno escolher a ferramenta
        if (th.appliedTags.some((id) => nomeTag(forum, id) === 'Resolvido')) continue;
        const dono = await client.users.fetch(await donoDe(th)).catch(() => null);
        if (!dono) continue;
        await th.send({ content: `<@${dono.id}>, seu caso ainda estava sem resposta da equipe: você entrou na fila agora. Se já resolveu, é só escrever aqui avisando. 🙂`, allowedMentions: { users: [dono.id] } });
        await abrirChamado(th, dono);
        await logStaff(`🧲 Post parado no #suporte puxado pra fila · "${th.name}"`);
      }
    } catch (err) { console.error(`${TAG} limbo:`, err.message); }
  }

  client.once('clientReady', () => {
    setInterval(() => emailParaDiscord().catch((err) => console.error(`${TAG} 📧→Discord:`, err.message)), 2 * 60 * 1000);
    carregarBase();
    setInterval(carregarBase, 5 * 60 * 1000);
    reconstruir().catch((err) => console.error(`${TAG} reconstruir:`, err));
    if (cfg.roteador) setInterval(semFerramenta, 5 * 60 * 1000);
    setInterval(() => atualizarFila(), 10 * 60 * 1000); // "esperando há…" do painel
  });

  // usado pelo #diagnosticos: achar o chamado aberto que citou um código e responder nele
  return {
    chamadoComCodigo: (codigo) => [...codigosDe.entries()].find(([cid, set]) => set.has(codigo) && chamados.has(cid))?.[0] || null,
    enviarAoCliente,
    abrirChamadoDoDiagnostico,
    abrirChamadoEmail,
    ligarCartaoDiag,
    staffDe: (cid) => chamados.get(cid)?.staffId,
    cidDoStaff: (staffId) => doStaff.get(staffId) || null,
    semFerramenta, ferramentaNoTexto,   // testes
    carregarBase,   // Fase B4: resposta aprovada no #base-narrativa já vale sem esperar os 5 min
  };
};

// compat: busca na base do arquivo (sem banco) — ninguém usa hoje, mantido por segurança
module.exports.procurar = (titulo, corpo, assunto) => procurarEm(prepararBase(KB_ARQUIVO), titulo, corpo, assunto);
