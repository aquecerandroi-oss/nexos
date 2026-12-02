/* Nexos — Otimizador de Arquivos: o lado da página que conversa com o Web Worker (motor/otimizador-worker.js).
   Roda na página (não no worker). Manda o arquivo uma vez, recebe o progresso, o cartão e as cópias em pedaços e
   junta os bytes de cada cópia. Cancelar e tempo-limite usam terminate(): o worker para na hora, mesmo no meio de
   uma conta longa, e o próximo pedido abre outro worker (o arquivo vai de novo, sem a pessoa escolher outra vez).
   O tempo-limite de cada pedido conta a partir de quando o worker começa aquele pedido (mensagem 'inicio'), não da
   espera na fila; quando um pedido passa do tempo, só ele termina com codigo 'tempo' e os que esperavam na fila vão
   para um worker novo, sem a pessoa pedir de novo.
   Nenhuma função lança: toda promessa termina com { ok: true, ... } ou { ok: false, erro, codigo? }, também com entrada
   estranha (um getter que lança, um Proxy revogado). Toda mensagem que chega (erro, avisos, riscos, perguntas, ofertas,
   o cartão) é texto puro e pode trazer nomes tirados do 3MF: na tela, sempre por textContent ou esc().
   O contrato completo está em API-PAGINA.md, ao lado da pasta motor.

   USO
     const cliente = otmCriarCliente(() => new Worker('js/otimizador-worker.js?v=N'), { tempoLimite: 180000 });
     const r = await cliente.otimizar(arquivo, escolhas, ensinados, regras, { aoProgresso, aoAnalise, aoCopia });
       r = { ok, analise, copias: [A1, A1 mini] (cada uma com bytes: Uint8Array ou null), original, avisos }
       arquivo fatiado ou de outra impressora: { ok: false, erro, codigo: 'fatiado' | 'impressora', analise } (o cartão
       chega também pelo aoAnalise)
     cliente.gerar(escolhas, ensinados, regras, ganchos)   refaz as cópias do mesmo arquivo (cada escolha refaz)
     cliente.analisar(arquivo, { celular, quando, ensinados }, ganchos)   só o cartão e o desenho da mesa
     cliente.ensinar(arquivo, opcoes, ganchos)             -> { ok, ensinado: { maquina, perfil, json, avisos } }
     cliente.lerFatiado(arquivo, { receita, regras })      -> { ok, resultado } (o otmLerFatiado; não troca o arquivo atual)
     cliente.compararDevolvido(copia, salvo)               -> { ok, resultado } (o otmCompararDevolvido; não troca o arquivo atual)
     cliente.estimar(arquivo, { celular, config, regras, ensinados, maquina, filamento, processo })
                                                         -> { ok, resultado } (o otmEstimar: peso e tempo sem fatiar de um 3MF, STL ou
                                                             ZIP de STL; o arquivo pode ser os bytes de uma cópia; não troca o arquivo atual)
     cliente.cancelar()                                    para tudo (terminate) e responde { ok: false, codigo: 'cancelado' }
     tempoLimite (ms): número maior que 0; acima de 2^31 − 1 (ou Infinity, "sem limite") vale 2^31 − 1 (uns 24 dias). */
'use strict';

(function () {
  const MSG = {
    cancelado: 'Otimização cancelada.',
    tempo: 'A otimização passou do tempo-limite e foi parada. Tente de novo; com arquivo muito pesado, use o computador.',
    erro: 'Não consegui otimizar este arquivo agora. Tente de novo.',
    semWorker: 'Este navegador não consegue otimizar arquivos aqui. Atualize o navegador ou use o computador.',
    semArquivo: 'Nenhum arquivo foi escolhido.',
  };
  const MAX_ESPERA = 2147483647;   // o maior tempo que o setTimeout aceita: acima disso ele dispara na hora
  const chamar = (f, a, b) => { try { if (typeof f === 'function') f(a, b); } catch (e) { /* a tela não derruba o cliente */ } };
  // tempo-limite em ms vindo de fora (número positivo, até MAX_ESPERA; Infinity vira MAX_ESPERA; qualquer outra coisa, ou
  // um objeto que lança ao ser lido, fica o padrão)
  function tempoDe(o, padrao) {
    try { const t = o ? o.tempoLimite : undefined; return typeof t === 'number' && t > 0 ? Math.min(t, MAX_ESPERA) : padrao; } catch (e) { return padrao; }
  }
  // os ganchos copiados para um objeto simples (um getter que lança ou um Proxy revogado não chega a quem recebe as mensagens)
  function ganchosDe(g) {
    const r = {};
    try {
      if (g && typeof g === 'object') for (const k of ['aoProgresso', 'aoAnalise', 'aoCopia']) { const f = g[k]; if (typeof f === 'function') r[k] = f; }
    } catch (e) { /* fica sem ganchos */ }
    r.tempoLimite = tempoDe(g, 0);
    return r;
  }
  // as opções da análise copiadas (só o que o worker usa e o postMessage aceita)
  function opcoesAnalise(op) {
    const r = {};
    try {
      if (op && typeof op === 'object') {
        if (op.celular !== undefined) r.celular = !!op.celular;
        if (op.quando !== undefined && op.quando !== null && typeof op.quando !== 'function') r.quando = op.quando;
        const e = op.ensinados;
        if (e && typeof e === 'object') { r.ensinados = {}; for (const m of ['A1', 'A1mini']) if (e[m] != null) r.ensinados[m] = e[m]; }
        if (typeof op.nome === 'string') r.nome = op.nome;
      }
    } catch (e) { /* fica com o que deu para ler */ }
    return r;
  }
  // as opções da leitura de um fatiado: a receita da cópia e as regras (objetos simples, como o postMessage aceita)
  function opcoesFatiado(op) {
    const r = {};
    try {
      if (op && typeof op === 'object') {
        if (op.receita && typeof op.receita === 'object') r.receita = op.receita;
        if (op.regras && typeof op.regras === 'object') r.regras = op.regras;
      }
    } catch (e) { /* fica com o que deu para ler */ }
    return r;
  }

  // as opções da estimativa: o aparelho e a configuração de uma cópia (objeto simples ou texto JSON); para STL e ZIP, as regras,
  // os perfis ensinados, a máquina, o filamento e o processo
  function opcoesEstimar(op) {
    const r = {};
    try {
      if (op && typeof op === 'object') {
        if (op.celular !== undefined) r.celular = !!op.celular;
        if (typeof op.config === 'string' || (op.config && typeof op.config === 'object')) r.config = op.config;
        if (op.regras && typeof op.regras === 'object') r.regras = op.regras;
        const e = op.ensinados;
        if (e && typeof e === 'object') { r.ensinados = {}; for (const m of ['A1', 'A1mini']) if (e[m] != null) r.ensinados[m] = e[m]; }
        for (const k of ['maquina', 'filamento', 'processo']) if (typeof op[k] === 'string') r[k] = op[k];
      }
    } catch (e) { /* fica com o que deu para ler */ }
    return r;
  }

  function otmCriarCliente(criarWorker, opcoes) {
    const tempoPadrao = tempoDe(opcoes, 180000);
    let worker = null, temArquivo = false, arquivo = null, nome = '', seq = 0;
    const pendentes = new Map();

    function desligar() {
      if (worker) { try { worker.terminate(); } catch (e) { /* já parado */ } }
      worker = null;
      temArquivo = false;
    }
    function derrubar(resposta) {
      desligar();
      const lista = [...pendentes.values()];
      pendentes.clear();
      for (const p of lista) p.terminar(resposta);
    }
    // um pedido passou do tempo-limite: só ele termina; os que esperavam na fila vão para um worker novo
    function estourou(p) {
      desligar();
      const fila = [...pendentes.values()].filter(x => x !== p);
      p.terminar({ ok: false, erro: MSG.tempo, codigo: 'tempo', analise: p.analise });
      for (const q of fila) enviarPedido(q);
    }
    function ligar() {
      if (worker) return worker;
      try { worker = typeof criarWorker === 'function' ? criarWorker() : null; } catch (e) { worker = null; }
      if (!worker) return null;
      temArquivo = false;
      worker.onmessage = ev => receber(ev && ev.data);
      worker.onerror = () => derrubar({ ok: false, erro: MSG.erro });
      return worker;
    }
    function receber(d) {
      const p = d && pendentes.get(d.id);
      if (!p) return;
      if (d.tipo === 'inicio') {
        if (!p.relogio) p.relogio = setTimeout(() => estourou(p), p.ganchos.tempoLimite > 0 ? p.ganchos.tempoLimite : tempoPadrao);
      } else if (d.tipo === 'progresso') chamar(p.ganchos.aoProgresso, d.etapa, d.fracao);
      else if (d.tipo === 'analise') { p.analise = d.resultado; chamar(p.ganchos.aoAnalise, d.resultado); }
      else if (d.tipo === 'ensinado') p.ensinado = d.resultado;
      else if (d.tipo === 'lido' || d.tipo === 'estimado') p.resultado = d.resultado;
      else if (d.tipo === 'copia') {
        p.copias[d.indice] = Object.assign({}, d.copia, { bytes: null });
        p.pedacos[d.indice] = new Array(d.pedacos > 0 ? d.pedacos : 0);
        if (!(d.pedacos > 0)) chamar(p.ganchos.aoCopia, p.copias[d.indice]);
      } else if (d.tipo === 'bytes') {
        const l = p.pedacos[d.indice], c = p.copias[d.indice];
        if (!l || !c || !(d.parte >= 0 && d.parte < l.length)) return;
        l[d.parte] = d.dados;
        let total = 0, completo = true;
        for (let i = 0; i < l.length; i++) { if (!l[i]) { completo = false; break; } total += l[i].byteLength; }
        if (!completo) return;
        const bytes = new Uint8Array(total);
        let o = 0;
        for (const b of l) { bytes.set(new Uint8Array(b), o); o += b.byteLength; }
        c.bytes = bytes;
        p.pedacos[d.indice] = null;
        chamar(p.ganchos.aoCopia, c);
      } else if (d.tipo === 'fim') {
        const incompletas = p.pedacos.some(l => l && l.length);
        p.terminar(incompletas ? { ok: false, erro: MSG.erro } : { ok: d.ok !== false, analise: p.analise, copias: p.copias, original: d.original, avisos: d.avisos || [], ensinado: p.ensinado,
          resultado: p.resultado });
      } else if (d.tipo === 'erro') {
        if (d.codigo === 'tempo') { estourou(p); return; }
        p.terminar({ ok: false, erro: d.erro || MSG.erro, codigo: d.codigo || '', analise: p.analise });
      }
    }
    /* Manda (ou manda de novo, num worker novo) um pedido pendente; o relógio dele só começa no 'inicio'. */
    function enviarPedido(p) {
      const w = ligar();
      if (!w) { p.terminar({ ok: false, erro: MSG.semWorker }); return; }
      clearTimeout(p.relogio);
      p.relogio = null;
      p.analise = null; p.copias = []; p.pedacos = []; p.ensinado = null; p.resultado = null;
      const msg = Object.assign({ tipo: p.tipo, id: p.id }, p.dados);
      if (p.levarArquivo && !temArquivo) { msg.arquivo = arquivo; msg.nome = nome; }
      try { w.postMessage(msg); if (p.levarArquivo) temArquivo = true; } catch (e) { p.terminar({ ok: false, erro: MSG.erro }); }
    }
    function pedir(tipo, dados, ganchosDados, levarArquivo) {
      const ganchos = ganchosDe(ganchosDados);
      if (!ligar()) return Promise.resolve({ ok: false, erro: MSG.semWorker });
      const id = ++seq;
      return new Promise(resolver => {
        const p = { id, tipo, dados, levarArquivo, ganchos, copias: [], pedacos: [], analise: null, ensinado: null, resultado: null, relogio: null, terminar: null };
        p.terminar = r => { clearTimeout(p.relogio); pendentes.delete(id); resolver(r); };
        pendentes.set(id, p);
        enviarPedido(p);
      });
    }
    const nomeDe = (arq, op) => String((op && op.nome) || (arq && arq.name) || '');
    // nenhum método lança nem rejeita: entrada que lança ao ser lida (getter, Proxy revogado) vira { ok: false, erro }
    const seguro = f => function () {
      try { return Promise.resolve(f.apply(null, arguments)).catch(() => ({ ok: false, erro: MSG.erro })); } catch (e) { return Promise.resolve({ ok: false, erro: MSG.erro }); }
    };
    return {
      analisar: seguro((arq, op, ganchos) => {
        if (!arq) return { ok: false, erro: MSG.semArquivo };
        const n = nomeDe(arq, op);
        arquivo = arq; nome = n; temArquivo = false;
        return pedir('analisar', { opcoes: opcoesAnalise(op) }, ganchos, true);
      }),
      otimizar: seguro((arq, escolhas, ensinados, regras, ganchos) => {
        if (!arq) return { ok: false, erro: MSG.semArquivo };
        const n = nomeDe(arq, escolhas);
        arquivo = arq; nome = n; temArquivo = false;
        return pedir('otimizar', { escolhas: escolhas || {}, ensinados: ensinados || {}, regras: regras || {} }, ganchos, true);
      }),
      gerar: seguro((escolhas, ensinados, regras, ganchos) => {
        if (!arquivo) return { ok: false, erro: MSG.semArquivo };
        return pedir('gerar', { escolhas: escolhas || {}, ensinados: ensinados || {}, regras: regras || {} }, ganchos, true);
      }),
      ensinar: seguro((arq, op, ganchos) => {
        if (!arq) return { ok: false, erro: MSG.semArquivo };
        return pedir('ensinar', { arquivo: arq, nome: nomeDe(arq, op), opcoes: op || {} }, ganchos, false);
      }),
      lerFatiado: seguro((arq, op, ganchos) => {
        if (!arq) return { ok: false, erro: MSG.semArquivo };
        return pedir('lerFatiado', { arquivo: arq, nome: nomeDe(arq, op), opcoes: opcoesFatiado(op) }, ganchos, false);
      }),
      estimar: seguro((arq, op, ganchos) => {
        if (!arq) return { ok: false, erro: MSG.semArquivo };
        return pedir('estimar', { arquivo: arq, nome: nomeDe(arq, op), opcoes: opcoesEstimar(op) }, ganchos, false);
      }),
      compararDevolvido: seguro((entregue, devolvido, op, ganchos) => {
        if (!entregue || !devolvido) return { ok: false, erro: MSG.semArquivo };
        return pedir('compararDevolvido', { entregue, devolvido, opcoes: {} }, ganchos, false);
      }),
      cancelar() { derrubar({ ok: false, erro: MSG.cancelado, codigo: 'cancelado' }); },
      ocupado() { return pendentes.size > 0; },
    };
  }

  globalThis.otmCriarCliente = function () { try { return otmCriarCliente.apply(null, arguments); } catch (e) { return otmCriarCliente(null, null); } };
})();
