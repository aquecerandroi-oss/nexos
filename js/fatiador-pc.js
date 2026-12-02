'use strict';
/* Nexos — peso e tempo de um arquivo que ainda NÃO foi fatiado (3MF de projeto, STL ou ZIP de STL), para o cadastro de produto, a peça sob
   encomenda do orçamento (cadLerFatiado, em views-cadastros.js) e a aba Otimizar (otimizador.js).
   - EXATO pelo "programa no PC" (Nexos Fatiador, pasta nexos-fatiador-pc): um servidor só deste computador, em http://127.0.0.1:47821, que fatia
     com o Bambu Studio instalado. GET /estado -> { ok, versao, versaoBambu, ocupado }; POST /fatiar (multipart: "arquivo" e "opcoes" em JSON, só
     para STL e ZIP) -> o tempo e os gramas de cada placa (porPlaca), o total, as partes de um ZIP e a versão do Bambu Studio. O arquivo vai só para
     o 127.0.0.1: nunca sai do computador. A CSP do index.html libera só esse endereço; o Chrome pede uma vez a permissão de "rede local".
   - Sem ele (celular, outro PC, desligado ou sem responder em 1 s): a ESTIMATIVA do motor do Otimizador (otmEstimar, no Web Worker do site, sem
     rede), sempre com o rótulo e a faixa de erro medida para aquele tipo de arquivo.
   Nada aqui roda sozinho ao abrir a página. O programa só é procurado sozinho (com um arquivo sem fatiar, no cadastro, no orçamento ou na aba
   Otimizar) depois que ele já respondeu neste navegador; antes disso, só pelo botão "Calcular no meu PC". Assim, no computador sem o programa,
   nada tenta falar com o 127.0.0.1 (nem erro no console, nem o pedido de permissão de "rede local" do Chrome no site publicado).
   Globais (prefixo fpc): fpcEstado, fpcFatiar, fpcEstimar, fpcPesoTempo, fpcLeituraDoPC, fpcLeituraDaEstimativa, fpcOpcoesDoDono,
   fpcRotuloPC, fpcRotuloEstimativa, fpcLembrado, fpcPodeTerPC, fpcTipoPeloNome. Os textos que vêm do arquivo e do programa são texto: na tela, por esc(). */
const FPC_URL = 'http://127.0.0.1:47821';
const FPC_ESPERA_ESTADO = 1000;            // ms: sem resposta em ~1 s, segue para a estimativa sem travar a tela
const FPC_ESPERA_PEDIDO = 20000;           // ms: pelo botão (a pessoa pediu), dá tempo de responder ao pedido de permissão de "rede local" do Chrome
const FPC_ESPERA_FATIAR = 25 * 60000;      // o programa desiste sozinho com 20 min por pedido (5 min por fatia)
const FPC_GUARDA = 'nexos.fatiadorPC';     // localStorage: o programa já respondeu neste navegador (daí em diante ele é procurado sozinho)
let fpcVisto = null;                       // o último /estado: { ligado, programa, versaoBambu, ocupado, erro, em }
let fpcFila = Promise.resolve();           // um arquivo por vez no programa (ele fatia um por vez e responde "ocupado" ao segundo)
let fpcNaFila = 0;                         // arquivos esperando ou fatiando no programa agora (desta aba)
// o botão não achou o programa (desligado, ou a permissão de "rede local" do Chrome negada: as duas dão a mesma recusa)
const FPC_SEM_RESPOSTA = 'O programa no PC não respondeu. Ligue o Nexos Fatiador neste computador (ele usa o Bambu Studio instalado) e tente de novo; se o Chrome perguntar ' +
  'sobre a rede local ("apps neste dispositivo"), clique em Permitir.';
let fpcMotor = null;                       // o motor (Web Worker) da estimativa, só desta parte

/* Celular de verdade (toque e tela pequena): lá não há programa no PC, e a estimativa usa os limites do celular. */
function fpcPodeTerPC() {
  try { return !(matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 820); } catch (e) { return true; }
}
function fpcLembrado() { try { return localStorage.getItem(FPC_GUARDA) === '1'; } catch (e) { return false; } }
function fpcLembrar() { try { localStorage.setItem(FPC_GUARDA, '1'); } catch (e) { /* sem guardar: o botão continua */ } }
const fpcTipoPeloNome = nome => (/\.stl$/i.test(String(nome || '')) ? 'stl' : /\.zip$/i.test(String(nome || '')) ? 'zip' : '3mf');
const fpcTexto = (v, max = 600) => { const s = v == null ? '' : String(v); return s.length > max ? s.slice(0, max) + '…' : s; };

/* O programa está ligado? { ligado, programa (respondeu), versaoBambu, ocupado, erro }. Espera até ~1 s; a resposta vale 15 s (forcar: o botão;
   pergunta de novo e espera até 20 s, o tempo de a pessoa responder ao pedido de permissão do Chrome; desligado, a recusa vem na hora). */
async function fpcEstado(forcar) {
  if (!fpcPodeTerPC()) return { ligado: false, programa: false, celular: true };
  if (!forcar && fpcVisto && Date.now() - fpcVisto.em < 15000) return fpcVisto;
  let r = { ligado: false, programa: false };
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  let relogio = 0;
  try {
    const pedido = (async () => {
      const resp = await fetch(FPC_URL + '/estado', { cache: 'no-store', credentials: 'omit', signal: ctl ? ctl.signal : undefined });
      return resp.json();
    })();
    pedido.catch(() => {});
    const j = await Promise.race([pedido, new Promise((_, nao) => { relogio = setTimeout(() => { if (ctl) ctl.abort(); nao(new Error('tempo')); }, forcar ? FPC_ESPERA_PEDIDO : FPC_ESPERA_ESTADO); })]);
    if (j && typeof j === 'object') {
      r = { ligado: j.ok === true, programa: true, versaoBambu: fpcTexto(j.versaoBambu, 40), versao: fpcTexto(j.versao, 40), ocupado: !!j.ocupado,
        erro: j.ok === true ? '' : fpcTexto(j.erro || 'O programa no PC não achou o Bambu Studio.') };
    }
  } catch (e) { /* desligado, sem a permissão do navegador ou sem responder: segue para a estimativa */ }
  clearTimeout(relogio);
  r.em = Date.now();
  fpcVisto = r;
  if (r.ligado) fpcLembrar();
  return r;
}

/* Fatia no programa do PC, um arquivo por vez. arquivo: File ou Blob (ou bytes); opcoes: só para STL e ZIP ({ maquina, perfil, regras,
   filamento, partes }). Devolve a resposta do programa ({ ok: true, porPlaca, tempoSeg, gramasTotal, gramas, partes, avisos, versaoBambu... })
   ou { ok: false, erro, codigo }. */
function fpcFatiar(arquivo, nome, opcoes) {
  fpcNaFila++;
  const vez = fpcFila.then(() => fpcFatiarAgora(arquivo, nome, opcoes)).finally(() => { fpcNaFila--; });
  fpcFila = vez.catch(() => {});
  return vez;
}
async function fpcFatiarAgora(arquivo, nome, opcoes) {
  const n = fpcTexto(nome || (arquivo && arquivo.name) || 'arquivo', 200);
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const relogio = setTimeout(() => { if (ctl) ctl.abort(); }, FPC_ESPERA_FATIAR);
  try {
    const fd = new FormData();
    fd.append('arquivo', arquivo instanceof Blob ? arquivo : new Blob([arquivo]), n);
    if (opcoes && typeof opcoes === 'object' && Object.keys(opcoes).length) fd.append('opcoes', JSON.stringify(opcoes));
    const resp = await fetch(FPC_URL + '/fatiar', { method: 'POST', body: fd, headers: { 'X-Nexos-Nome': encodeURIComponent(n) }, cache: 'no-store', credentials: 'omit',
      signal: ctl ? ctl.signal : undefined });
    let j = null;
    try { j = await resp.json(); } catch (e) { j = null; }
    if (!j || typeof j !== 'object') return { ok: false, codigo: 'resposta', erro: 'O programa no PC respondeu algo que não entendi.' };
    if (!resp.ok || j.ok !== true || !Array.isArray(j.porPlaca) || !j.porPlaca.length) {
      return { ok: false, codigo: fpcTexto(j.codigo || resp.status, 40), erro: fpcTexto(j.erro || 'O programa no PC não conseguiu fatiar este arquivo.') };
    }
    return j;
  } catch (e) {
    fpcVisto = null;   // o próximo pedido pergunta de novo se ele está ligado
    return { ok: false, codigo: 'rede', erro: 'O programa no PC parou de responder.' };
  } finally { clearTimeout(relogio); }
}

/* A estimativa do motor (otmEstimar no Web Worker do site). opcoes: só para STL e ZIP ({ regras, ensinados, maquina, filamento }).
   Devolve o resultado do motor ({ ok: true, porPlaca, partes, gramasTotal, tempoSeg, faixa, texto, avisos... }) ou { ok: false, erro, codigo }. */
function fpcMotorAtual() {
  if (!fpcMotor && typeof otmCriarCliente === 'function' && typeof Worker === 'function') {
    fpcMotor = otmCriarCliente(() => new Worker('js/otimizador-worker.js?v=' + VERSAO), { tempoLimite: fpcPodeTerPC() ? 180000 : 300000 });
  }
  return fpcMotor;
}
async function fpcEstimar(arquivo, nome, opcoes) {
  const cli = fpcMotorAtual();
  if (!cli) return { ok: false, erro: 'Este navegador não consegue estimar aqui. Atualize o navegador.', codigo: '' };
  const r = await cli.estimar(arquivo, Object.assign({}, opcoes || {}, { nome: String(nome || (arquivo && arquivo.name) || ''), celular: !fpcPodeTerPC() }));
  if (r && r.ok && r.resultado && r.resultado.ok) return r.resultado;
  return { ok: false, erro: fpcTexto((r && r.erro) || 'Não consegui estimar este arquivo.'), codigo: (r && r.codigo) || '' };
}

/* As configurações do dono para STL e ZIP (o 3MF traz as dele): as regras da aba Ajustes do Otimizador e o perfil ensinado (o da A1; o da A1 mini
   quando só ela foi ensinada), com o material preferido quando ele está no perfil. { regras, ensinados: { A1, A1mini }, maquina, filamento } */
async function fpcOpcoesDoDono() {
  const r = { regras: {}, ensinados: {}, maquina: 'A1' };
  try { if (typeof otmRegras === 'function') r.regras = otmRegras(); } catch (e) { /* sem regras: os padrões do prompt */ }
  try {
    const E = typeof otmCarregarEnsinados === 'function' ? await otmCarregarEnsinados() : null;
    if (E && E.ensinados) for (const m of ['A1', 'A1mini']) if (typeof E.ensinados[m] === 'string' && E.ensinados[m]) r.ensinados[m] = E.ensinados[m];
  } catch (e) { /* sem perfil ensinado: valores comuns */ }
  if (!r.ensinados.A1 && r.ensinados.A1mini) r.maquina = 'A1mini';
  const pref = String((typeof S !== 'undefined' && S.config && S.config.otmMaterialPreferido) || '').trim();
  if (pref && r.ensinados[r.maquina]) {
    let nomes = [];
    try { const p = JSON.parse(r.ensinados[r.maquina]); nomes = (Array.isArray(p.filamentos) ? p.filamentos : []).map(f => (f && typeof f.nome === 'string' ? f.nome : '')); } catch (e) { nomes = []; }
    if (nomes.includes(pref)) r.filamento = pref;
  }
  return r;
}

/* Os rótulos de onde veio o número (sempre na tela, junto do número). */
const fpcRotuloPC = versao => 'Fatiado no seu PC pelo Bambu Studio' + (versao ? ' ' + fpcTexto(versao, 40) : '');
function fpcRotuloEstimativa(g, seg, faixa, nPlacas) {
  const f = faixa && typeof faixa === 'object' ? faixa : {};
  // com várias placas o número do rótulo é o total delas (cada placa tem o dela na lista)
  return 'Estimativa sem fatiar: ~' + gramas(g) + ' e ~' + horasFmt(num(seg) / 3600) + (nPlacas > 1 ? ' no total das ' + nPlacas + ' placas' : '') + ' (costuma variar até ' +
    nf(f.gramasPct) + '% no peso e ' + nf(f.tempoPct) + '% no tempo). Para o número exato, ligue o programa no PC ou envie o arquivo fatiado.';
}

/* A resposta do programa e a do motor no formato da leitura do cadLerFatiado: { ok: true, origem: 'pc' | 'estimativa', placas: [{ nome, horas, gramas,
   filamentos: [{ tipo, cor, gramas, nome }] }], partes: [{ nome, horas, gramas } | { nome, erro }], avisos, rotulo, faixa, gramasTotal, tempoSeg,
   versaoBambu }. Num ZIP, as partes são UM produto: as placas viram uma só ("Todas as partes"). */
function fpcFilamento(g) {
  const o = g && typeof g === 'object' ? g : {};
  return { tipo: fpcTexto(o.tipo, 40), cor: fpcTexto(o.cor, 20), gramas: num(o.gramas), nome: fpcTexto(o.perfil || o.nome, 120) };
}
function fpcLeituraDoPC(j, tipo) {
  let placas = j.porPlaca.map(p => ({ nome: 'Placa ' + num(p.placa), horas: num(p.tempoSeg) / 3600, gramas: num(p.gramasTotal),
    filamentos: (Array.isArray(p.gramas) ? p.gramas : []).map(fpcFilamento) }));
  if (tipo === 'zip') placas = [{ nome: 'Todas as partes', horas: num(j.tempoSeg) / 3600, gramas: num(j.gramasTotal), filamentos: (Array.isArray(j.gramas) ? j.gramas : []).map(fpcFilamento) }];
  const partes = (Array.isArray(j.partes) ? j.partes : []).filter(p => p && typeof p === 'object').map(p => (p.erro
    ? { nome: fpcTexto(p.nome, 200), erro: fpcTexto(p.erro) } : { nome: fpcTexto(p.nome, 200), horas: num(p.tempoSeg) / 3600, gramas: num(p.gramasTotal) }));
  const versao = fpcTexto(j.versaoBambu, 40);
  // um .gcode.3mf que chegou ao programa já fatiado: ele só lê o que está dentro (não fatia de novo)
  const rotulo = j.jaFatiado === true ? 'Lido pelo programa no PC do arquivo já fatiado' : fpcRotuloPC(versao);
  return { ok: true, origem: 'pc', placas, partes, avisos: (Array.isArray(j.avisos) ? j.avisos : []).map(a => fpcTexto(a)).slice(0, 30), rotulo,
    versaoBambu: versao, gramasTotal: num(j.gramasTotal), tempoSeg: num(j.tempoSeg) };
}
function fpcLeituraDaEstimativa(e, tipo) {
  const placas = (Array.isArray(e.porPlaca) ? e.porPlaca : []).map(p => ({ nome: tipo === 'zip' ? 'Todas as partes' : 'Placa ' + num(p.placa), horas: num(p.tempoSeg) / 3600,
    gramas: num(p.gramasTotal), filamentos: (Array.isArray(p.gramas) ? p.gramas : []).map(fpcFilamento) }));
  const partes = (Array.isArray(e.partes) ? e.partes : []).map(p => ({ nome: fpcTexto(p.nome, 200), horas: num(p.tempoSeg) / 3600, gramas: num(p.gramasTotal) }));
  return { ok: true, origem: 'estimativa', placas, partes, avisos: (Array.isArray(e.avisos) ? e.avisos : []).map(a => fpcTexto(a)).slice(0, 30),
    rotulo: fpcRotuloEstimativa(e.gramasTotal, e.tempoSeg, e.faixa, placas.length), faixa: e.faixa, gramasTotal: num(e.gramasTotal), tempoSeg: num(e.tempoSeg) };
}

/* Peso e tempo de um arquivo sem fatiar: o programa no PC (exato) quando ele está ligado; senão, ou quando ele não consegue, a estimativa (com o
   motivo nos avisos). O programa só é procurado aqui se já respondeu neste navegador (ou acabou de responder ao botão "Calcular no meu PC");
   ocupado com outro arquivo desta aba, fica a estimativa (sem esperar na fila). podePC na leitura: a tela pode oferecer o botão.
   op: { nome, tipo ('3mf' | 'stl' | 'zip'; sem ele, pelo nome), aoEtapa(etapa: 'pc' | 'estimando'), semPC }. Nunca lança. */
async function fpcPesoTempo(arquivo, op) {
  try {
    const o = op && typeof op === 'object' ? op : {};
    const nome = String(o.nome || (arquivo && arquivo.name) || 'arquivo');
    const tipo = o.tipo || fpcTipoPeloNome(nome), semConfig = tipo === 'stl' || tipo === 'zip';
    const etapa = e => { try { if (typeof o.aoEtapa === 'function') o.aoEtapa(e); } catch (x) { /* a tela cuida */ } };
    const dono = semConfig ? await fpcOpcoesDoDono() : null;
    const avisos = [];
    const procurar = !o.semPC && fpcPodeTerPC() && (fpcLembrado() || !!(fpcVisto && fpcVisto.ligado));
    const est = procurar ? await fpcEstado() : { ligado: false };
    const ocupado = !!est.ligado && fpcNaFila > 0;
    if (ocupado) avisos.push('O programa no PC está fatiando outro arquivo agora: ficou a estimativa. Para o número exato, use "Calcular no meu PC" daqui a pouco.');
    else if (est.ligado) {
      etapa('pc');
      const opPC = semConfig ? Object.assign({ maquina: dono.maquina, regras: dono.regras, partes: 'auto' }, dono.ensinados[dono.maquina] ? { perfil: dono.ensinados[dono.maquina] } : {},
        dono.filamento ? { filamento: dono.filamento } : {}) : null;
      const j = await fpcFatiar(arquivo, nome, opPC);
      if (j.ok) return fpcLeituraDoPC(j, tipo);
      avisos.push('O programa no PC não fatiou este arquivo (' + j.erro + '). Ficou a estimativa.');
    } else if (est.programa && est.erro) avisos.push(est.erro + ' Ficou a estimativa.');
    etapa('estimando');
    const e = await fpcEstimar(arquivo, nome, semConfig ? { regras: dono.regras, ensinados: dono.ensinados, maquina: dono.maquina, filamento: dono.filamento } : {});
    if (!e.ok) return { ok: false, erro: e.erro, codigo: e.codigo || '' };
    const L = fpcLeituraDaEstimativa(e, tipo);
    L.avisos = avisos.concat(L.avisos);
    L.podePC = fpcPodeTerPC() && (!est.ligado || ocupado);   // no computador, sem o número do programa: a tela oferece "Calcular no meu PC"
    return L;
  } catch (e) {
    console.error(e);
    return { ok: false, erro: 'Não consegui calcular o peso e o tempo deste arquivo.', codigo: '' };
  }
}
