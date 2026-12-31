/* Meta-Prompts — página: biblioteca, gaveta do prompt, cadastro e movimento.
   Prévia (file:// ou ?previa): cadastro simulado, textos de previa/textos-previa.js (esse arquivo NUNCA vai pro ar).
   No servidor: cadastro, textos, perguntas e reenvio do link falam com /api/meta-prompts. */
(function () {
  "use strict";
  var C = window.MP_CATALOGO;
  if (!C) return;

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var G = window.gsap;
  var reduz = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var anima = !!G && !reduz;
  if (G && window.ScrollTrigger) G.registerPlugin(window.ScrollTrigger);

  var PREVIA = location.protocol === "file:" || /[?&]previa\b/.test(location.search);
  var CHAVE = "mp_acesso_v1";
  var PIXELS = ["1191264996664048", "1069447529502425"]; // CenaDrop · Narrativa 360 (o snippet do <head> só liga em raynern.com.br)
  var UTM = "utm_source=metaprompts&utm_medium=lead&utm_campaign=metaprompts&utm_content=";

  var estado = { acesso: ler(CHAVE), textos: {}, filtro: "todos", busca: "", aberto: null };
  if (estado.acesso && !estado.acesso.acesso && !PREVIA) estado.acesso = null;
  estado.textos[C.amostra.id] = C.amostra.texto;

  // número e grupo de cada prompt (ordem da biblioteca)
  var info = {}, n = 0;
  C.grupos.forEach(function (g) { g.prompts.forEach(function (id) { info[id] = { g: g, n: ++n }; }); });

  var PONTES = {
    cenadrop: { nome: "CenaDrop", marca: "C", arte: "assets/artes/ponte-cenadrop.jpg", ico: "assets/artes/ico-cenadrop.png", c: "#38d6ff", g: "linear-gradient(135deg,#2bb8f0,#5a7cff)",
      txt: "Importa o CSV e gera as cenas no Google Flow em lote, sem você clicar uma por uma.", url: "https://www.cenadrop.com.br/planos" },
    narrativa: { nome: "Narrativa 360", marca: "360", arte: "assets/artes/ponte-narrativa.jpg", ico: "assets/artes/ico-narrativa.png", c: "#e0479e", g: "linear-gradient(135deg,#7c5cf8,#e24fb4)",
      txt: "Do nicho ao vídeo pronto: roteiro cena a cena, prompts para o Veo, thumbnail e descrição no mesmo fluxo.", url: "https://narrativaia.com.br/planos" },
  };

  /* ───────── utilidades ───────── */
  function ler(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function gravar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function espera(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function carregarScript(src) {
    return new Promise(function (ok, falha) { var s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = falha; document.head.appendChild(s); });
  }
  var avisoT;
  function aviso(txt) {
    var el = $("#aviso"); el.textContent = txt; el.classList.add("on");
    clearTimeout(avisoT); avisoT = setTimeout(function () { el.classList.remove("on"); }, 3200);
  }
  function marcarColchetes(t) { return esc(t).replace(/\[[^\]\n]{1,90}\]/g, function (m) { return '<span class="marca-colchete">' + m + "</span>"; }); }
  function copiar(texto, botao) {
    var feito = function () {
      aviso("Copiado. Agora cole na IA e troque o que está entre [colchetes].");
      if (botao) { var h = botao.innerHTML; botao.classList.add("ok"); botao.innerHTML = '<i class="ico ico--check"></i>Copiado'; setTimeout(function () { botao.classList.remove("ok"); botao.innerHTML = h; }, 2200); }
    };
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(texto).then(feito, function () { copiarVelho(texto); feito(); }); }
    else { copiarVelho(texto); feito(); }
  }
  function copiarVelho(texto) {
    var t = document.createElement("textarea"); t.value = texto; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } catch (e) {} t.remove();
  }
  function liberado() { return !!estado.acesso; }

  /* ───────── servidor (no ar) · simulado na prévia (file:// ou ?previa) ───────── */
  var API = "/api/meta-prompts";
  function api(metodo, corpo, query) {
    return fetch(API + (query || ""), { method: metodo, headers: corpo ? { "Content-Type": "application/json" } : undefined, body: corpo ? JSON.stringify(corpo) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || "Não deu certo agora. Tente de novo em instantes."); e.status = r.status; throw e; } return j; }); },
        function () { throw new Error("Sem conexão agora. Confira a internet e tente de novo."); });
  }
  function carregarTextos() {
    if (PREVIA) {
      return carregarScript("previa/textos-previa.js").then(function () { Object.assign(estado.textos, window.MP_PREVIA_TEXTOS || {}); });
    }
    return api("GET", null, "?acesso=" + encodeURIComponent(estado.acesso.acesso)).then(function (j) {
      Object.assign(estado.textos, j.textos || {});
    }, function (e) {
      if (e.status === 404) { estado.acesso = null; try { localStorage.removeItem(CHAVE); } catch (x) {} aplicarEstado(); aviso("Seu acesso expirou neste navegador. Faça o cadastro de novo com o mesmo e-mail."); }
      else aviso(e.message);
    });
  }
  function cadastrar(d) {
    if (PREVIA) return espera(800).then(function () { return { id: "previa-" + Date.now(), acesso: "previa", nome: d.nome, novo: true }; });
    var o = Object.assign({}, ler(CHAVE + "_origem") || {}), fbp = cookie("_fbp"), fbc = cookie("_fbc");
    if (fbp) o.fbp = fbp;
    if (fbc) o.fbc = fbc; else if (o.fbclid) o.fbc = "fb.1." + (o.t || Date.now()) + "." + o.fbclid;
    delete o.t;
    return api("POST", { acao: "cadastro", nome: d.nome, email: d.email, whatsapp: d.whatsapp, aceite: d.aceite, site: d.site || "", origem: o });
  }
  function pedirLinkDeNovo(email) {
    if (PREVIA) return espera(700).then(function () { return {}; });
    return api("POST", { acao: "reenviar", email: email });
  }
  function enviarQualificacao(q) {
    gravar(CHAVE + "_quali", q);
    if (PREVIA || !estado.acesso) return;
    api("POST", { acao: "quali", acesso: estado.acesso.acesso, fase: q.fase, usa_flow: q.usa_flow }).catch(function () {});
    if (q.fase && q.usa_flow) pixel(function (f) { f("trackCustom", "Qualificacao", { fase: q.fase, usa_flow: q.usa_flow }); });
  }
  function cookie(n) { var m = document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")); return m ? decodeURIComponent(m[1]) : ""; }
  function pixel(fn) { if (typeof window.fbq === "function") try { fn(window.fbq); } catch (e) {} }
  function guardarOrigem() {
    // vale a ORIGEM DA 1ª VISITA: se a pessoa voltar depois por outro link, não troca
    if (ler(CHAVE + "_origem")) return;
    var q = new URLSearchParams(location.search), o = { t: Date.now() };
    ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "src", "sck", "fbclid", "gclid"].forEach(function (k) { var v = q.get(k); if (v) o[k] = v.slice(0, 400); });
    if (document.referrer && document.referrer.indexOf(location.origin) !== 0) o.referrer = document.referrer.slice(0, 400);
    q.delete("acesso"); o.entrada = (location.origin + location.pathname + (q.toString() ? "?" + q : "")).slice(0, 400);
    gravar(CHAVE + "_origem", o);
  }
  function entrarPeloLink() {
    // link do e-mail: ?acesso=<token> → confere no servidor e libera este navegador
    var q = new URLSearchParams(location.search), tk = q.get("acesso");
    if (!tk || PREVIA) return Promise.resolve(false);
    q.delete("acesso");
    history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
    return api("GET", null, "?acesso=" + encodeURIComponent(tk)).then(function (j) {
      estado.acesso = { acesso: tk, nome: j.nome, em: new Date().toISOString() }; gravar(CHAVE, estado.acesso);
      Object.assign(estado.textos, j.textos || {});
      return true;
    }, function (e) { aviso(e.message); return false; });
  }

  /* ───────── estado travado / liberado ───────── */
  function aplicarEstado() {
    var on = liberado();
    $$("[data-so-travado]").forEach(function (el) { el.hidden = on; });
    $$("[data-so-liberado]").forEach(function (el) { el.hidden = !on; });
    if (on) {
      var nome = (estado.acesso.nome || "").trim();
      $$(".js-ola").forEach(function (el) { el.textContent = nome ? "Olá, " + nome : "Liberado"; });
      $$(".js-nome").forEach(function (el) { el.textContent = nome ? ", " + nome : ""; });
      $("#form-volta").hidden = true;
    }
    renderGrupos();
  }

  /* ───────── cartão "Comece por aqui" ───────── */
  function arte(nome) { return "assets/artes/" + nome + ".webp"; }
  function blocoInfo(p, semServe) {
    return (semServe ? "" : '<p class="serve">' + esc(p.serve) + "</p>") +
      '<div class="fichas">' +
      '<div class="ficha"><h4>Quando usar</h4><p>' + esc(p.quando) + "</p></div>" +
      '<div class="ficha"><h4>Você vai precisar</h4><ul>' + p.precisa.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>" +
      '<div class="ficha"><h4>O que você recebe</h4><p>' + esc(p.recebe) + "</p></div>" +
      "</div>" +
      '<div><div class="ficha" style="background:none;border:0;padding:0"><h4>Como usar</h4></div><ol class="uso">' + p.passos.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ol></div>" +
      '<div class="ias">Funciona em ' + p.ias.map(function (x) { return "<b>" + esc(x) + "</b>"; }).join("") + "</div>";
  }
  function blocoTexto(id) {
    var t = estado.textos[id];
    if (t) {
      return '<div class="texto-prompt"><div class="texto-prompt__topo"><span><i class="ico ico--aberto"></i>Texto do prompt</span>' +
        '<button class="btn-copiar js-copiar" data-id="' + id + '"><i class="ico ico--copiar"></i>Copiar prompt</button></div>' +
        '<div class="texto-prompt__corpo"><pre>' + marcarColchetes(t) + "</pre></div></div>";
    }
    var linhas = ""; for (var i = 0; i < 9; i++) linhas += '<i style="width:' + (55 + ((i * 37) % 42)) + '%"></i>';
    return '<div class="texto-prompt"><div class="texto-prompt__topo"><span><i class="ico ico--cadeado"></i>Texto do prompt</span></div>' +
      '<div class="trava"><div class="trava__linhas">' + linhas + '</div><div class="trava__aviso"><i class="ico ico--cadeado"></i>' +
      "<p>Este prompt abre quando você libera a biblioteca. É grátis.</p>" +
      '<a class="btn btn--brilho btn--sm js-ir-liberar" href="#liberar">Liberar a biblioteca</a></div></div></div>';
  }
  function renderDestaque() {
    var id = C.amostra.id, p = C.prompts[id];
    $("#destaque").innerHTML = '<div class="destaque__capa" style="background-image:url(' + arte(p.arte) + ')">' +
      '<span class="selo-gratis">ABERTO PRA TESTAR</span><h3>' + esc(p.t) + '</h3><p class="serve">' + esc(p.serve) + "</p>" +
      '<div class="ias">Funciona em ' + p.ias.map(function (x) { return "<b>" + esc(x) + "</b>"; }).join("") + "</div></div>" +
      '<div class="destaque__corpo"><div class="destaque__info">' + blocoInfo(p, true).replace(/<div class="ias">[\s\S]*$/, "") + '</div><div class="destaque__texto">' + blocoTexto(id) + "</div></div>";
  }

  /* ───────── objetivos: bolas 3D ───────── */
  function renderOrbes() {
    $("#orbes").innerHTML = C.grupos.map(function (g) {
      return '<button class="orbe" data-ir="' + g.id + '" style="--c:' + g.cor + ";--c2:" + g.cor2 + '">' +
        (g.selo ? '<span class="orbe__selo">' + esc(g.selo) + "</span>" : "") +
        '<span class="placa"></span>' +
        '<span class="bola-w"><span class="bola"><img src="' + arte(g.arte) + '" alt="" loading="lazy"><span class="aro"></span><span class="som"></span><span class="bri"></span>' +
        '<span class="icone"><i class="ico ico--g-' + g.icone + '"></i></span></span><span class="sombra"></span></span>' +
        '<span class="orbe__txt"><b>' + esc(g.titulo) + "</b><span>" + esc(g.sub) + "</span></span></button>";
    }).join("");
  }
  function irParaGrupo(gid) {
    estado.filtro = gid;
    $$(".filtro").forEach(function (x) { x.setAttribute("aria-selected", x.getAttribute("data-f") === gid ? "true" : "false"); });
    filtrar(true);
    $("#biblioteca").scrollIntoView({ behavior: anima ? "smooth" : "auto" });
  }

  /* ───────── biblioteca ───────── */
  function renderFiltros() {
    var html = '<button class="filtro" role="tab" data-f="todos" aria-selected="true">Tudo</button>';
    C.grupos.forEach(function (g) {
      html += '<button class="filtro" role="tab" data-f="' + g.id + '" aria-selected="false" style="--c:' + g.cor + ";--c2:" + g.cor2 + '"><i class="ico ico--g-' + g.icone + '"></i>' + esc(g.curto || g.titulo) + "</button>";
    });
    $("#filtros").innerHTML = html;
  }
  function cartao(id) {
    var p = C.prompts[id], i = info[id], aberto = !!estado.textos[id], amostra = id === C.amostra.id;
    return '<button class="cartao' + (amostra ? " cartao--novo" : "") + '" data-id="' + id + '" style="--c:' + i.g.cor + ";--c2:" + i.g.cor2 + '">' +
      '<span class="cartao__capa" style="background-image:url(' + arte(p.arte) + ')">' +
      '<span class="cartao__selo' + (aberto ? " aberto" : "") + '"><i class="ico ico--' + (aberto ? "aberto" : "cadeado") + '"></i>' + (aberto ? "Aberto" : "Abre com o cadastro") + "</span></span>" +
      '<span class="cartao__corpo"><h4>' + esc(p.t) + "</h4><p>" + esc(p.serve) + "</p>" +
      '<span class="cartao__rod"><span class="cartao__precisa"><b>Precisa:</b>' + esc(p.precisa[0]) + "</span>" +
      '<span class="cartao__ver">Ver <span class="seta">→</span></span></span></span></button>';
  }
  function ponte(chave, conteudo, txt) {
    var x = PONTES[chave];
    return '<a class="ponte js-ponte" data-produto="' + chave + '" style="--c:' + x.c + ";--g:" + x.g + '" href="' + x.url + "?" + UTM + conteudo + '" target="_blank" rel="noopener">' +
      '<span class="ponte__arte" style="background-image:url(' + x.arte + ')"></span><span class="ponte__marca"><img src="' + x.ico + '" alt=""></span><span><h4>' + esc(x.nome) + "</h4><p>" + esc(txt || x.txt) + '</p></span><span class="ponte__ir">Conhecer →</span></a>';
  }
  function renderGrupos() {
    $("#grupos").innerHTML = C.grupos.map(function (g) {
      return '<section class="grupo" data-g="' + g.id + '" style="--c:' + g.cor + ";--c2:" + g.cor2 + '">' +
        '<div class="grupo__cabeca"><span class="grupo__mini"><img src="' + arte(g.arte) + '" alt="" loading="lazy"></span><div><h3>' + esc(g.titulo) + "</h3><p>" + esc(g.sub) + "</p></div></div>" +
        '<div class="cartoes">' + g.prompts.map(cartao).join("") + "</div>" +
        (g.pontes ? '<div class="pontes">' + g.pontes.map(function (k) { return ponte(k, g.id, g.ponteTxt && g.ponteTxt[k]); }).join("") + "</div>" : "") +
        "</section>";
    }).join("");
    $("#pontes").innerHTML = ponte("cenadrop", "alem") + ponte("narrativa", "alem");
    filtrar(false);
  }
  function textoBusca(id) {
    var p = C.prompts[id];
    return [p.t, p.serve, p.quando, p.recebe, p.nomeOriginal, info[id].g.titulo].concat(p.precisa).join(" ").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  function filtrar(animar) {
    var q = estado.busca.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    var visiveis = [], algum = false;
    $$(".grupo").forEach(function (sec) {
      var gid = sec.getAttribute("data-g");
      var grupoOk = estado.filtro === "todos" || estado.filtro === gid;
      var qtd = 0;
      $$(".cartao", sec).forEach(function (c) {
        var ok = grupoOk && (!q || textoBusca(c.getAttribute("data-id")).indexOf(q) >= 0);
        c.hidden = !ok; if (ok) { qtd++; visiveis.push(c); }
      });
      sec.hidden = qtd === 0; if (qtd) algum = true;
      var pts = $(".pontes", sec); if (pts) pts.hidden = !!q;
    });
    $("#vazio").hidden = algum;
    if (animar && anima && visiveis.length) G.fromTo(visiveis, { autoAlpha: 0, y: 16 }, { autoAlpha: 1, y: 0, duration: 0.45, stagger: 0.035, ease: "power3.out", overwrite: true });
  }

  /* ───────── gaveta ───────── */
  var ultimoFoco = null;
  function abrirGaveta(id) {
    var p = C.prompts[id]; if (!p) return;
    var g = info[id].g;
    estado.aberto = id; ultimoFoco = document.activeElement;
    var corpo = $("#g-corpo");
    corpo.style.setProperty("--c", g.cor);
    corpo.innerHTML = '<span class="gaveta__grupo"><i class="ico ico--g-' + g.icone + '"></i>' + esc(g.titulo) + "</span>" +
      '<h2 id="g-titulo">' + esc(p.t) + "</h2>" + blocoInfo(p) + blocoTexto(id) +
      (estado.textos[id] ? '<div class="gaveta__rodape"><button class="btn btn--brilho btn--cheio js-copiar" data-id="' + id + '"><i class="ico ico--copiar"></i>Copiar prompt</button></div>' : "");
    var gav = $("#gaveta"); gav.hidden = false; document.body.classList.add("travado-rolagem");
    var painel = $(".gaveta__painel"); painel.scrollTop = 0; corpo.scrollTop = 0;
    if (anima) {
      var mobile = window.matchMedia("(max-width: 640px)").matches;
      G.fromTo(".gaveta__fundo", { opacity: 0 }, { opacity: 1, duration: 0.3 });
      G.fromTo(painel, mobile ? { yPercent: 100 } : { xPercent: 100 }, { yPercent: 0, xPercent: 0, duration: 0.55, ease: "expo.out" });
      G.fromTo($$("#g-corpo > *"), { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.5, stagger: 0.05, delay: 0.12, ease: "power3.out" });
    }
    painel.focus();
    if (history.replaceState) history.replaceState(null, "", "#" + id);
  }
  function fecharGaveta() {
    var gav = $("#gaveta"); if (gav.hidden) return;
    var fim = function () { gav.hidden = true; document.body.classList.remove("travado-rolagem"); if (ultimoFoco) ultimoFoco.focus(); };
    if (history.replaceState) history.replaceState(null, "", location.pathname + location.search);
    estado.aberto = null;
    if (anima) {
      var mobile = window.matchMedia("(max-width: 640px)").matches;
      G.to(".gaveta__fundo", { opacity: 0, duration: 0.25 });
      G.to(".gaveta__painel", mobile ? { yPercent: 100, duration: 0.35, ease: "power3.in", onComplete: fim } : { xPercent: 100, duration: 0.35, ease: "power3.in", onComplete: fim });
    } else fim();
  }

  /* ───────── formulário ───────── */
  var DOMINIOS = { "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gamil.com": "gmail.com",
    "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com", "outlok.com": "outlook.com", "outloo.com": "outlook.com",
    "yahoo.com.b": "yahoo.com.br", "yaho.com.br": "yahoo.com.br", "icloud.co": "icloud.com" };
  function formatarZap(v) {
    var d = v.replace(/\D/g, "").slice(0, 15);
    if (!d) return "+";
    if (d.indexOf("55") === 0) {
      var r = d.slice(2), out = "+55";
      if (r.length) out += " (" + r.slice(0, 2);
      if (r.length >= 2) out += ")";
      if (r.length > 2) { var num = r.slice(2, 11); out += " " + (num.length > 5 ? num.slice(0, num.length - 4) + "-" + num.slice(-4) : num); }
      return out;
    }
    return "+" + d;
  }
  function zapValido(v) { var d = v.replace(/\D/g, ""); return d.indexOf("55") === 0 ? (d.length === 12 || d.length === 13) : d.length >= 8 && d.length <= 15; }
  function emailValido(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }
  function mostrarErro(el, txt) { el.textContent = txt; el.hidden = !txt; }

  function ligarFormulario() {
    var f = $("#form"), zap = f.whatsapp, email = f.email, dica = $("#dica-email");
    zap.addEventListener("input", function () { zap.value = formatarZap(zap.value); zap.classList.remove("invalido"); });
    zap.addEventListener("focus", function () { if (!zap.value.trim()) zap.value = "+55 "; });
    email.addEventListener("blur", function () {
      var v = email.value.trim().toLowerCase(), dom = v.split("@")[1], cert = dom && DOMINIOS[dom];
      if (cert) { var sug = v.split("@")[0] + "@" + cert; dica.innerHTML = 'Você quis dizer <button type="button">' + esc(sug) + "</button>?"; dica.hidden = false;
        $("button", dica).onclick = function () { email.value = sug; dica.hidden = true; }; }
      else dica.hidden = true;
    });
    $$("input", f).forEach(function (i) { i.addEventListener("input", function () { i.classList.remove("invalido"); mostrarErro($("#erro"), ""); }); });

    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var erro = $("#erro"), nome = f.nome.value.trim(), em = f.email.value.trim();
      if (nome.length < 2) { f.nome.classList.add("invalido"); f.nome.focus(); return mostrarErro(erro, "Escreva o seu primeiro nome."); }
      if (!emailValido(em)) { f.email.classList.add("invalido"); f.email.focus(); return mostrarErro(erro, "Confira o e-mail: parece que falta alguma parte."); }
      if (!zapValido(f.whatsapp.value)) { zap.classList.add("invalido"); zap.focus(); return mostrarErro(erro, "Confira o WhatsApp com DDD, por exemplo +55 (11) 91234-5678."); }
      if (!f.aceite.checked) { return mostrarErro(erro, "Para liberar, marque a caixa de aceite."); }
      var bt = $("#enviar"), txt = bt.innerHTML; bt.disabled = true; bt.innerHTML = "Liberando…";
      cadastrar({ nome: nome.split(/\s+/)[0], email: em, whatsapp: f.whatsapp.value, aceite: true, site: f.site.value })
        .then(function (r) {
          if (!r.acesso) throw new Error("Não deu certo agora. Tente de novo em instantes.");
          estado.acesso = { id: r.id, acesso: r.acesso, nome: r.nome, em: new Date().toISOString() };
          gravar(CHAVE, estado.acesso);
          // Lead só com o servidor confirmando um cadastro NOVO (quem já era cadastrado não conta de novo)
          if (r.novo) pixel(function (fbq) {
            var dados = { em: em.toLowerCase(), ph: f.whatsapp.value.replace(/\D/g, ""), fn: r.nome.toLowerCase() };
            PIXELS.forEach(function (id) { fbq("init", id, dados); });
            fbq("track", "Lead", { content_name: "Meta-Prompts" }, { eventID: r.id });
          });
          return carregarTextos();
        })
        .then(function () {
          aplicarEstado(); renderDestaque();
          if (anima) {
            G.fromTo("#liberado > *", { autoAlpha: 0, y: 18 }, { autoAlpha: 1, y: 0, duration: 0.6, stagger: 0.08, ease: "power3.out" });
            G.fromTo(".liberado__ok", { scale: 0.3, rotate: -40 }, { scale: 1, rotate: 0, duration: 0.8, ease: "back.out(2.2)" });
            G.fromTo(".cartao", { autoAlpha: 0.4 }, { autoAlpha: 1, duration: 0.6, stagger: 0.03 });
          }
          $(".cartao-form").scrollIntoView({ behavior: anima ? "smooth" : "auto", block: "center" });
        })
        .catch(function (err) { mostrarErro(erro, err.message || "Não deu certo agora. Tente de novo em instantes."); })
        .then(function () { bt.disabled = false; bt.innerHTML = txt; });
    });

    $("#ja-tenho").onclick = function () { f.hidden = true; $("#form-volta").hidden = false; $("#form-volta").email.focus(); };
    $("#volta-form").onclick = function () { $("#form-volta").hidden = true; f.hidden = false; };
    $("#form-volta").addEventListener("submit", function (e) {
      e.preventDefault();
      var fv = e.target, er = $("#erro-volta");
      if (!emailValido(fv.email.value.trim())) return mostrarErro(er, "Confira o e-mail.");
      mostrarErro(er, "");
      var bv = $("button[type=submit]", fv); bv.disabled = true;
      pedirLinkDeNovo(fv.email.value.trim()).then(function (j) { var ok = $("#ok-volta"); if (j && j.msg) ok.textContent = j.msg; ok.hidden = false; }, function (err) { mostrarErro(er, err.message); })
        .then(function () { bv.disabled = false; });
    });

    // perguntas opcionais
    var q = ler(CHAVE + "_quali") || {};
    $$(".quali__q").forEach(function (bloco) {
      var chave = bloco.getAttribute("data-q");
      $$("button", bloco).forEach(function (b) {
        if (q[chave] === b.getAttribute("data-v")) b.setAttribute("aria-pressed", "true");
        b.addEventListener("click", function () {
          $$("button", bloco).forEach(function (x) { x.setAttribute("aria-pressed", "false"); });
          b.setAttribute("aria-pressed", "true"); q[chave] = b.getAttribute("data-v"); enviarQualificacao(q);
          $("#quali-ok").hidden = !(q.fase && q.usa_flow);
        });
      });
    });
    $("#quali-ok").hidden = !(q.fase && q.usa_flow);
  }

  /* ───────── cliques gerais ───────── */
  function ligarCliques() {
    document.addEventListener("click", function (e) {
      var c = e.target.closest(".cartao"); if (c) { abrirGaveta(c.getAttribute("data-id")); return; }
      var ob = e.target.closest(".orbe"); if (ob) { irParaGrupo(ob.getAttribute("data-ir")); return; }
      var ab = e.target.closest(".aba"); if (ab) { irSlide(+ab.getAttribute("data-i"), true); return; }
      var pg = e.target.closest(".vit__prog button"); if (pg) { irSlide(+pg.getAttribute("data-i"), true); return; }
      var cp = e.target.closest(".js-copiar"); if (cp) { var t = estado.textos[cp.getAttribute("data-id")]; if (t) copiar(t, cp); return; }
      if (e.target.closest("[data-fechar]")) { fecharGaveta(); return; }
      var ir = e.target.closest(".js-ir-liberar"); if (ir) { e.preventDefault(); fecharGaveta(); setTimeout(function () { $("#liberar").scrollIntoView({ behavior: "smooth" }); setTimeout(function () { $("#form").nome.focus({ preventScroll: true }); }, 600); }, 200); return; }
      var fl = e.target.closest(".filtro"); if (fl) {
        estado.filtro = fl.getAttribute("data-f");
        $$(".filtro").forEach(function (x) { x.setAttribute("aria-selected", x === fl ? "true" : "false"); });
        filtrar(true); return;
      }
      if (PREVIA && e.target.closest(".js-politica")) { e.preventDefault(); aviso("Na prévia sem servidor a política não abre. Ela fica em raynern.com.br/privacidade."); return; }
      var pt = e.target.closest(".js-ponte"); if (pt) { var pr = pt.getAttribute("data-produto"); pixel(function (fbq) { fbq("trackCustom", "CliqueProduto", { produto: pr === "narrativa" ? "narrativa360" : "one" }); }); }
    });
    $("#busca").addEventListener("input", function (e) { estado.busca = e.target.value; filtrar(true); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") fecharGaveta(); });
    document.addEventListener("mouseout", function (e) { var ob = e.target.closest && e.target.closest(".orbe"); if (ob && !ob.contains(e.relatedTarget)) { var b = $(".bola", ob); b.style.transform = ""; b.style.removeProperty("--mx"); b.style.removeProperty("--my"); } });
    document.addEventListener("mousemove", function (e) {
      var ob = e.target.closest && e.target.closest(".orbe");
      if (ob) { var b = $(".bola", ob), rb = b.getBoundingClientRect(), x = (e.clientX - rb.left) / rb.width, y = (e.clientY - rb.top) / rb.height;
        b.style.setProperty("--mx", Math.max(10, Math.min(90, x * 100)) + "%"); b.style.setProperty("--my", Math.max(10, Math.min(90, y * 100)) + "%");
        b.style.transform = "rotateY(" + ((x - .5) * 16).toFixed(1) + "deg) rotateX(" + ((.5 - y) * 16).toFixed(1) + "deg)"; }
      var c = e.target.closest && e.target.closest(".cartao"); if (!c) return;
      var r = c.getBoundingClientRect(); c.style.setProperty("--mx", (e.clientX - r.left) + "px"); c.style.setProperty("--my", (e.clientY - r.top) + "px");
    });
  }

  /* ───────── vitrine: vídeos + resposta da IA ───────── */
  var M = "https://narrativa-midias.vercel.app/studio/";
  var SLIDES = [
    { g: "entender", aba: "Entender um canal", eb: "Grátis · entender um canal que dá certo", video: M + "novidades/novela_loop.mp4", poster: M + "novidades/novela_poster.jpg",
      prompt: "Análise rápida do dia a dia",
      linhas: [["NICHO", "história · civilizações perdidas"], ["FÓRMULA", "[lugar esquecido] + [segredo] + [o que mudou]"], ["TÍTULO", "A cidade que sumiu do mapa em uma única noite"], ["TÍTULO", "O segredo que os construtores levaram para o túmulo"], ["ORDEM", "Poste o 2, depois o 1 e o 3"]] },
    { g: "criar", aba: "Criar títulos", eb: "Grátis · títulos novos com a fórmula de quem já cresceu", video: M + "novidades/gta_loop.mp4", poster: M + "novidades/gta_poster.jpg",
      prompt: "Ideias novas dentro de um canal validado",
      linhas: [["GANCHO", "O que ninguém conta sobre o dia seguinte"], ["TÍTULO", "Ele voltou para a cidade e encontrou tudo diferente"], ["TÍTULO", "A última viagem antes de tudo mudar"], ["TÍTULO", "O plano perfeito que deu errado em 10 minutos"], ["EVITE", "Repetir a mesma palavra no começo de todos"]] },
    { g: "personagem", aba: "Personagem e voz", eb: "Grátis · o mesmo rosto em todas as cenas", video: M + "entrada/mary_loop.mp4", poster: M + "entrada/mary_capa.jpg",
      prompt: "Personagem em 6 ângulos",
      linhas: [["ROSTO", "mulher de uns 30 anos, cabelo castanho preso, olhar firme"], ["ÂNGULOS", "frente · perfil · três quartos · costas · close · corpo inteiro"], ["ROUPA", "a mesma em todas as cenas, sem trocar a cor"], ["VOZ", "feminina, grave, calma, ritmo pausado"], ["USO", "anexe a folha em cada cena do vídeo"]] },
  ];
  var KCOR = { NICHO: "#38d6ff", "FÓRMULA": "#ffc24d", "TÍTULO": "#ff9bd0", ORDEM: "#3ddc97", GANCHO: "#ffc24d", EVITE: "#ff6f91", ROSTO: "#ffc24d", "ÂNGULOS": "#38d6ff", ROUPA: "#c9b8ff", VOZ: "#ff9bd0", USO: "#3ddc97" };
  var vit = { i: -1, tl: null, prog: null, videos: [] };
  function grupoDe(id) { for (var k = 0; k < C.grupos.length; k++) if (C.grupos[k].id === id) return C.grupos[k]; return C.grupos[0]; }
  function montarVitrine() {
    var caixa = $(".vit__videos");
    $("#vit-abas").innerHTML = '<span class="selo-gratis">GRÁTIS</span>' + SLIDES.map(function (s, k) {
      var g = grupoDe(s.g);
      return '<button class="aba" data-i="' + k + '" style="--c:' + g.cor + ";--c2:" + g.cor2 + '"><i class="ico ico--g-' + g.icone + '"></i>' + esc(s.aba) + "</button>";
    }).join("");
    $("#vit-prog").innerHTML = SLIDES.map(function (s, k) { return '<button data-i="' + k + '" aria-label="' + esc(s.aba) + '"><b></b></button>'; }).join("");
    SLIDES.forEach(function (s, k) {
      var v;
      if (reduz) { v = document.createElement("img"); v.src = s.poster; v.alt = ""; }
      else { v = document.createElement("video"); v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.preload = k === 0 ? "auto" : "none"; v.poster = s.poster; v.src = s.video; }
      caixa.appendChild(v); vit.videos.push(v);
    });
    irSlide(0, false);
  }
  function irSlide(k, manual) {
    if (k === vit.i) return;
    vit.i = k; var s = SLIDES[k], g = grupoDe(s.g);
    vit.videos.forEach(function (v, j) {
      v.classList.toggle("on", j === k);
      if (v.tagName === "VIDEO") { if (j === k) { v.preload = "auto"; var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); } else v.pause(); }
    });
    $$(".aba").forEach(function (a, j) { a.classList.toggle("on", j === k); });
    $("#vit-eb").textContent = s.eb;
    $("#flut").style.setProperty("--c", g.cor);
    $("#flut-p").textContent = s.prompt;
    escreverResposta(s);
    // barra de progresso do slide
    $$(".vit__prog b").forEach(function (b, j) { b.style.width = j < k ? "100%" : "0"; });
    if (vit.prog) vit.prog.kill();
    var barra = $$(".vit__prog b")[k];
    if (anima) vit.prog = G.fromTo(barra, { width: "0%" }, { width: "100%", duration: 9, ease: "none", onComplete: function () { irSlide((vit.i + 1) % SLIDES.length); } });
    else barra.style.width = "100%";
  }
  function escreverResposta(s) {
    var caixa = $("#flut-l"), dig = $("#flut-dig");
    caixa.innerHTML = s.linhas.map(function (l) {
      return '<div class="fl" style="--kc:' + (KCOR[l[0]] || "#c9b8ff") + '"><span class="k">' + l[0] + '</span><span class="t" data-t="' + esc(l[1]) + '"></span></div>';
    }).join("");
    var linhas = $$(".fl", caixa);
    if (vit.tl) vit.tl.kill();
    if (!anima) { linhas.forEach(function (el) { var t = $(".t", el); t.textContent = t.getAttribute("data-t"); }); dig.style.visibility = "hidden"; return; }
    var tl = vit.tl = G.timeline();
    dig.style.visibility = "visible";
    tl.set(linhas, { autoAlpha: 0, y: 8 }).to({}, { duration: 0.7 });
    linhas.forEach(function (el, j) {
      var t = $(".t", el), txt = t.getAttribute("data-t"), o = { n: 0 };
      tl.to(el, { autoAlpha: 1, y: 0, duration: 0.3, ease: "power3.out" });
      tl.to(o, { n: txt.length, duration: Math.max(0.35, txt.length * 0.022), ease: "none",
        onStart: function () { t.classList.add("cursor"); }, onUpdate: function () { t.textContent = txt.slice(0, Math.round(o.n)); }, onComplete: function () { t.classList.remove("cursor"); } });
    });
    tl.add(function () { dig.style.visibility = "hidden"; });
  }

  function movimento() {
    if (!anima) return;
    G.fromTo("[data-r]", { autoAlpha: 0, y: 26 }, { autoAlpha: 1, y: 0, duration: 0.95, stagger: 0.09, ease: "power3.out", delay: 0.05 });
    if (window.ScrollTrigger) {
      G.set("[data-s]", { autoAlpha: 0, y: 34 });
      window.ScrollTrigger.batch("[data-s]", { start: "top 88%", once: true,
        onEnter: function (b) { G.to(b, { autoAlpha: 1, y: 0, duration: 0.85, stagger: 0.1, ease: "power3.out", overwrite: true }); } });
      window.ScrollTrigger.batch(".grupo", { start: "top 90%", once: true,
        onEnter: function (b) { b.forEach(function (g) { G.fromTo($$(".cartao, .ponte", g), { autoAlpha: 0, y: 22 }, { autoAlpha: 1, y: 0, duration: 0.6, stagger: 0.05, ease: "power3.out" }); }); } });
    }
    if (window.ScrollTrigger) {
      var tr = $(".trilha");
      G.fromTo(tr, { "--linha": 0 }, { "--linha": 1, duration: 1.4, ease: "power2.inOut", scrollTrigger: { trigger: tr, start: "top 80%", once: true } });
      G.from(".trilha__b", { scale: 0.4, autoAlpha: 0, duration: 0.6, stagger: 0.22, ease: "back.out(2)", scrollTrigger: { trigger: tr, start: "top 80%", once: true } });
      window.ScrollTrigger.batch(".orbe", { start: "top 92%", once: true, onEnter: function (b) { G.fromTo(b, { autoAlpha: 0, y: 26, scale: .96 }, { autoAlpha: 1, y: 0, scale: 1, duration: 0.7, stagger: 0.08, ease: "power3.out" }); } });
    }
    if (!window.matchMedia("(hover: none)").matches) {
      $$(".js-magnetico").forEach(function (b) {
        var x = G.quickTo(b, "x", { duration: 0.5, ease: "power3.out" }), y = G.quickTo(b, "y", { duration: 0.5, ease: "power3.out" });
        b.addEventListener("mousemove", function (e) { var r = b.getBoundingClientRect(); x((e.clientX - r.left - r.width / 2) * 0.25); y((e.clientY - r.top - r.height / 2) * 0.25); });
        b.addEventListener("mouseleave", function () { x(0); y(0); });
      });
    }
  }

  /* ───────── início ───────── */
  renderFiltros();
  renderOrbes();
  renderDestaque();
  aplicarEstado();
  ligarFormulario();
  ligarCliques();
  montarVitrine();
  movimento();
  guardarOrigem();
  entrarPeloLink().then(function (veioDoLink) {
    if (veioDoLink) { aplicarEstado(); renderDestaque(); aviso("Biblioteca liberada neste navegador."); abrirDoLink(); return; }
    if (liberado()) carregarTextos().then(function () { renderDestaque(); renderGrupos(); abrirDoLink(); });
    else abrirDoLink();
  });
  function abrirDoLink() {
    var h = decodeURIComponent(location.hash.slice(1)).toLowerCase();
    if (!h) return;
    // aceita o id inteiro (links antigos da página) ou só o começo dele
    var id = C.prompts[h] ? h : Object.keys(C.prompts).filter(function (k) { return h.length >= 6 && k.indexOf(h) === 0; })[0];
    if (id) setTimeout(function () { abrirGaveta(id); }, 400);
    // links antigos apontavam para um grupo (id de classe do banco): leva para a biblioteca
    else if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(h)) setTimeout(function () { var b = document.getElementById("biblioteca"); if (b) b.scrollIntoView(); }, 300);
  }
  if (PREVIA || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) window.MP_PREVIA_RESET = function () { localStorage.removeItem(CHAVE); localStorage.removeItem(CHAVE + "_quali"); localStorage.removeItem(CHAVE + "_origem"); location.reload(); };
})();
