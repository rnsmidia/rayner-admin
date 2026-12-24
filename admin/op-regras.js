/* Operação YouTube (sociedade Rayner + Cadu) — REGRAS do painel.
 * Arquivo único usado no navegador (window.OpRegras) e no servidor (require, cron de alertas).
 * Fonte das regras: kit "Operação YouTube (Sociedade)" — SanDisk
 * /Volumes/Edicao/Canais YouTube/_PRODUTORA/2 - Operacao/Infraestrutura - AdsPower e Proxy/
 */
(function (root) {
  const R = {};

  R.STATUS_CANAL = ['Aguardando Criação', 'Em Aquecimento', 'Ativo - Publicando', 'Monetizado (VIP 1:1)', 'Pausado', 'Alerta / Revisão', 'Encerrado / Strike', 'Laboratório'];
  R.IDIOMAS = ['ES', 'EN', 'PT', 'DE', 'FR', 'IT', 'Outro'];
  R.TURNOS = {
    'Manhã': { ini: 8, fim: 11, rot: 'Manhã (08h–11h)' },
    'Tarde': { ini: 13, fim: 16, rot: 'Tarde (13h–16h)' },
    'Noite': { ini: 19, fim: 22, rot: 'Noite (19h–22h)' },
    'VIP': { ini: 0, fim: 24, rot: 'VIP dedicado (livre)' },
    'Livre': { ini: 0, fim: 24, rot: 'Livre (laboratório)' },
  };
  R.SOCIOS = ['Rayner', 'Cadu', 'Ambos'];
  R.FINALIDADES = ['Incubadora (3:1)', 'VIP Monetizado (1:1)', 'VIP ou Incubadora', 'Laboratório'];
  R.ASN_TIPOS = ['isp', 'hosting', 'business', '-'];
  R.STATUS_IP = ['Em Auditoria', 'Aprovado - Em Uso', 'Planejado / Reserva', 'Reprovado - Pedir Troca', 'Substituído'];
  R.OPERADORAS = ['Claro', 'TIM', 'Vivo', 'Outra', 'A definir'];
  R.INTERVALO_MIN = 45;      // minutos entre 2 canais do mesmo IP
  R.LIMITE_YT_CHIP = 2;      // verificações do YouTube por chip por ano
  R.RECARGA_DIAS = 60;
  R.BACKUP_MIN = 3;          // regerar backup codes quando restarem <= 3

  R.AQUEC = {
    '7': [
      { t: 'D1 · 4G + cookies (sem login)', c: ['Abrir o perfil no 4G do celular (ainda sem o proxy dos EUA)', 'Navegar 10–15 min em sites comuns, aceitar cookies', 'NÃO logar em nada', 'Fechar o perfil'] },
      { t: 'D2 · Login + newsletter', c: ['Trocar o proxy do perfil para o IP dos EUA', 'Criar/logar o Gmail do canal (chip de criação)', 'Assinar 1–2 newsletters', 'Ativar 2FA (TOTP) e guardar no Cofre'] },
      { t: 'D3 · Feed do nicho', c: ['Assistir 3–5 vídeos do nicho até o fim', 'Curtir 1–2, inscrever em 2 canais do nicho', 'Sem comentar ainda'] },
      { t: 'D4 · Criar o canal', c: ['Criar o canal (nome, @, foto, banner)', 'Descrição curta no idioma do canal', 'Não subir vídeo'] },
      { t: 'D5 · Studio + SMS', c: ['Abrir o YouTube Studio', 'Verificar por SMS com o chip de VERIFICAÇÃO (conta 1 das 2 do ano)', 'Conferir recursos intermediários liberados'] },
      { t: 'D6 · Uso leve', c: ['1–2 comentários naturais no nicho', 'Histórico: assistir 3 vídeos', 'Nada de upload'] },
      { t: 'D7 · 1º upload não listado', c: ['Subir o 1º vídeo como NÃO LISTADO', 'Conferir processamento e se não houve aviso', 'Pronto: liberado para publicar'] },
    ],
    '3': [
      { t: 'D1 · Migrar com calma', c: ['Abrir o perfil já no IP dos EUA', 'Logar o Gmail antigo e confirmar o alerta de "novo dispositivo"', 'Navegar 10–15 min, sem mexer em configuração'] },
      { t: 'D2 · Segurança', c: ['Conferir 2FA / gerar backup codes novos e guardar no Cofre', 'Assistir 3–5 vídeos do nicho'] },
      { t: 'D3 · Studio', c: ['Abrir o Studio, conferir avisos', 'Uso leve; liberado para publicar a partir de amanhã'] },
    ],
  };

  R.VIP_ETAPAS = [
    { t: 'Escolher IP dedicado novo (auditado, 1:1)' },
    { t: 'Fechar o perfil e deixar fechado 12–24h', esperaH: 12 },
    { t: 'Trocar SÓ o proxy no AdsPower e abrir' },
    { t: '48h sem mexer em nada', esperaH: 48 },
    { t: 'Formado: vaga antiga libera em 48–72h' },
  ];

  // ── datas (sempre horário de Brasília) ──
  R.hojeBR = function (agora) {
    const d = new Date((agora ? new Date(agora) : new Date()).getTime() - 3 * 3600e3);
    return d.toISOString().slice(0, 10);
  };
  R.horaBR = function (agora) { return new Date((agora ? new Date(agora) : new Date()).getTime() - 3 * 3600e3).getUTCHours(); };
  R.addDias = function (ymd, n) { if (!ymd) return ''; const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  R.diasAte = function (ymd, hoje) { if (!ymd) return null; return Math.round((new Date(ymd + 'T12:00:00Z') - new Date(hoje + 'T12:00:00Z')) / 864e5); };
  R.fmtData = function (ymd) { if (!ymd) return '—'; const [y, m, d] = ymd.slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
  const horas = (iso, agora) => (new Date(agora || Date.now()) - new Date(iso)) / 36e5;

  // ── auditoria do IP (4 testes) ──
  R.auditarIP = function (ip) {
    const d = ip || {}, motivos = [], faltam = [];
    if (!d.asn_tipo || d.asn_tipo === '-') faltam.push('tipo de ASN (ipinfo)');
    else if (d.asn_tipo !== 'isp') motivos.push(`ASN "${d.asn_tipo}" (precisa ser isp)`);
    const s = d.scamalytics === '' || d.scamalytics == null ? null : Number(d.scamalytics);
    if (s == null) faltam.push('Scamalytics');
    else if (s >= 30) motivos.push(`Scamalytics ${s} (30+ reprova)`);
    else if (s >= 16 && d.captcha) motivos.push(`Scamalytics ${s} com CAPTCHA no Google`);
    const w = d.whoer === '' || d.whoer == null ? null : Number(d.whoer);
    if (w == null) faltam.push('Whoer');
    else if (w < 90) motivos.push(`Whoer ${w}% (mínimo 90%)`);
    if (d.vaza_br) motivos.push('aparece IP do Brasil (WebRTC/DNS)');
    const u = d.upload === '' || d.upload == null ? null : Number(d.upload);
    if (u == null) faltam.push('teste de upload');
    else if (u < 20) motivos.push(`upload ${u} Mbps (mínimo 20)`);
    if (d.captcha && !(s != null && s >= 16)) motivos.push('Google pediu CAPTCHA');
    const ok = !motivos.length && !faltam.length;
    return { ok, reprovado: motivos.length > 0, motivos, faltam, resumo: ok ? 'Aprovado nos 4 testes' : motivos.length ? 'Reprovar: ' + motivos.join('; ') : 'Falta: ' + faltam.join(', ') };
  };

  const ativo = c => !['Encerrado / Strike', 'Laboratório'].includes(c.dados.status);

  // canais que ocupam a vaga de um IP (inclui a vaga antiga reservada na Formatura VIP)
  R.canaisNoIP = function (ipId, canais, agora) {
    return canais.filter(c => {
      if (!ativo(c)) return false;
      if (c.dados.ip === ipId) return true;
      const v = c.dados.vip;
      if (v && v.ip_antigo === ipId && v.etapa >= 3 && v.trocou && horas(v.trocou, agora) < 72) return true;
      return false;
    });
  };

  R.aquecInfo = function (c, agora) {
    const a = (c.dados.aquec) || {};
    const passos = R.AQUEC[a.roteiro || '7'];
    const feitos = a.feitos || {};
    let prox = 0;
    while (prox < passos.length && feitos[prox + 1]) prox++;
    const total = passos.length, concluido = prox;
    let liberaEm = null;
    if (prox < total && prox > 0) {
      const ult = feitos[prox];
      const h = horas(ult, agora);
      if (h < 24) liberaEm = new Date(new Date(ult).getTime() + 24 * 36e5).toISOString();
    }
    return { passos, total, concluido, prox: prox < total ? prox + 1 : null, liberaEm, pct: Math.round(concluido / total * 100) };
  };

  // ── alertas (tela + #alertas do Discord) ──
  R.alertas = function (base, agora) {
    const hoje = R.hojeBR(agora), out = [];
    const canais = base.canais || [], ips = base.ips || [], chips = base.chips || [];
    const add = (nivel, titulo, texto, tipo, ref) => out.push({ nivel, titulo, texto, tipo, ref });

    ips.forEach(ip => {
      const d = ip.dados, n = R.canaisNoIP(ip.id, canais, agora).length, cap = Number(d.capacidade || 0);
      if (d.status === 'Substituído') return;
      if (cap && n > cap) add('r', `${ip.id} lotado: ${n}/${cap}`, 'Mais canais que vagas. Mover 1 canal para outro IP.', 'ip', ip.id);
      if (n && d.status === 'Reprovado - Pedir Troca') add('r', `${ip.id} reprovado com ${n} canal(is)`, 'Pedir troca do IP e mover os canais.', 'ip', ip.id);
      else if (n && d.status !== 'Aprovado - Em Uso') add('y', `${ip.id} tem canal mas não foi aprovado`, 'Fazer a auditoria dos 4 testes no Perfil 00.', 'ip', ip.id);
      const dv = R.diasAte(d.vence, hoje);
      if (dv != null && d.status !== 'Planejado / Reserva') {
        if (dv < 0) add('r', `${ip.id} venceu em ${R.fmtData(d.vence)}`, d.autorenew ? 'Conferir se a renovação automática passou.' : 'Renovar no NodeMaven.', 'ip', ip.id);
        else if (dv <= 3) add(d.autorenew ? 'b' : 'y', `${ip.id} renova em ${dv === 0 ? 'hoje' : dv + ' dia(s)'}`, d.autorenew ? 'Renovação automática ligada; conferir saldo.' : 'Renovação automática DESLIGADA: renovar à mão.', 'ip', ip.id);
      }
    });

    chips.forEach(ch => {
      const d = ch.dados;
      const usados = canais.filter(c => c.dados.chip_verif === ch.id).length;
      if (usados > R.LIMITE_YT_CHIP) add('r', `${ch.id} passou da cota do YouTube (${usados}/${R.LIMITE_YT_CHIP})`, 'Trocar o chip de verificação de um dos canais.', 'chip', ch.id);
      const emUso = usados || canais.some(c => c.dados.chip_criacao === ch.id);
      if (!d.ultima_recarga) { if (emUso) add('y', `${ch.id} sem data de recarga`, 'Anotar a última recarga para o painel avisar antes de cancelar.', 'chip', ch.id); return; }
      const dv = R.diasAte(R.addDias(d.ultima_recarga, R.RECARGA_DIAS), hoje);
      if (dv < 0) add('r', `${ch.id} passou da recarga (${-dv} dia(s))`, 'Recarregar hoje: chip pré-pago some com 60–90 dias sem recarga.', 'chip', ch.id);
      else if (dv <= 7) add('y', `${ch.id} recarregar em ${dv === 0 ? 'hoje' : dv + ' dia(s)'}`, `${d.operadora || ''} final ${d.final || '—'} · com ${d.com_quem || '—'}`, 'chip', ch.id);
    });

    const porIpTurno = {};
    canais.forEach(c => {
      const d = c.dados;
      if (!ativo(c)) return;
      if (d.status === 'Alerta / Revisão') add('r', `${c.id} em Alerta / Revisão`, d.obs ? String(d.obs).slice(0, 120) : 'Ver a ficha do canal.', 'canal', c.id);
      if (d.backup_restantes !== '' && d.backup_restantes != null && Number(d.backup_restantes) <= R.BACKUP_MIN && d.status !== 'Aguardando Criação')
        add('y', `${c.id}: só ${d.backup_restantes} backup code(s)`, 'Gerar 10 novos no Google e guardar no Cofre.', 'canal', c.id);
      if (d.ip && d.turno && !['VIP', 'Livre'].includes(d.turno)) {
        const k = d.ip + '|' + d.turno; (porIpTurno[k] = porIpTurno[k] || []).push(c.id);
      }
    });
    Object.entries(porIpTurno).forEach(([k, ids]) => { if (ids.length > 1) { const [ip, t] = k.split('|'); add('r', `Colisão: ${ids.join(' e ')} no ${ip} turno ${t}`, 'Dois canais do mesmo IP no mesmo turno. Trocar o turno de um.', 'canal', ids[0]); } });

    const cb = base.config && base.config.cofre_backup;
    if ((base.cofreQtd || 0) > 0) {
      const dv = cb && cb.em ? -R.diasAte(cb.em.slice(0, 10), hoje) : null;
      if (dv == null || dv > 30) add('y', 'Cópia de segurança do Cofre', dv == null ? 'Nunca foi baixada. Baixar e guardar no SanDisk.' : `Última há ${dv} dias. Baixar uma nova.`, 'cofre', '');
    }
    const ordem = { r: 0, y: 1, b: 2 };
    return out.sort((a, b) => ordem[a.nivel] - ordem[b.nivel]);
  };

  // ── tarefas do dia ──
  R.tarefas = function (base, agora) {
    const out = [], canais = base.canais || [], hoje = R.hojeBR(agora);
    canais.forEach(c => {
      const d = c.dados;
      if (d.status === 'Em Aquecimento') {
        const a = R.aquecInfo(c, agora);
        if (a.prox) out.push({ quem: d.socio || 'Ambos', turno: d.turno, tipo: 'aquec', ref: c.id, titulo: `${c.id} · ${a.passos[a.prox - 1].t}`, texto: (d.nome || '') + (d.ip ? ' · ' + d.ip : ''), bloqueadoAte: a.liberaEm });
      }
      const v = d.vip;
      if (v && v.etapa != null && v.etapa < 4) {
        const et = R.VIP_ETAPAS[v.etapa];
        let bloq = null;
        if (v.etapa === 2 && v.fechado && horas(v.fechado, agora) < 12) bloq = new Date(new Date(v.fechado).getTime() + 12 * 36e5).toISOString();
        if (v.etapa === 3 && v.trocou && horas(v.trocou, agora) < 48) bloq = new Date(new Date(v.trocou).getTime() + 48 * 36e5).toISOString();
        out.push({ quem: d.socio || 'Ambos', turno: d.turno, tipo: 'vip', ref: c.id, titulo: `${c.id} · Formatura VIP: ${et.t}`, texto: d.nome || '', bloqueadoAte: bloq });
      }
    });
    const rot = base.config && base.config.rotina;
    if (!rot || rot.mes !== hoje.slice(0, 7)) out.push({ quem: 'Ambos', tipo: 'rotina', ref: '', titulo: 'Rotina do mês', texto: 'Renovação dos IPs, recarga dos chips, backup codes, cópia do Cofre e acerto dos custos.' });
    const ordemT = { 'Manhã': 1, 'Tarde': 2, 'Noite': 3 };
    return out.sort((a, b) => (ordemT[a.turno] || 9) - (ordemT[b.turno] || 9));
  };

  R.ROTINA = ['Conferir a renovação/saldo dos IPs no NodeMaven', 'Conferir a assinatura do AdsPower', 'Ver quais chips recarregam neste mês', 'Conferir os backup codes dos canais ativos', 'Baixar a cópia de segurança do Cofre e guardar no SanDisk', 'Acertar a divisão dos custos entre os sócios'];

  if (typeof module !== 'undefined' && module.exports) module.exports = R; else root.OpRegras = R;
})(typeof window !== 'undefined' ? window : this);
