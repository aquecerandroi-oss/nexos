/* Nexos — regras de negócio: custo, preço por canal, estoque, fila da impressora, pedidos, contas, caixa e relatórios.
   As telas chamam estas funções; nenhuma delas mexe em HTML. */
'use strict';

let _memo = { rev: -1 };
function memo(k, fn) {
  if (_memo.rev !== REV) _memo = { rev: REV };
  if (!(k in _memo)) _memo[k] = fn();
  return _memo[k];
}
/* Soma meses a uma data AAAA-MM-DD mantendo o dia (31/01 + 1 mês = 28/02). */
const addMesesData = (iso, n) => {
  const [a, m, d] = String(iso || hoje()).slice(0, 10).split('-').map(Number);
  const ultimo = new Date(a, m + n, 0).getDate();
  return dataLocal(new Date(a, m - 1 + n, Math.min(d || 1, ultimo)));
};

/* ---------- Situação das ordens ----------
   fila → imprimindo → acabamento (só produtos que passam por acabamento) → concluido */
const ORDEM_ATIVA = o => o.status === 'fila' || o.status === 'imprimindo';           // usam a impressora: entram na fila
const ORDEM_ABERTA = o => o.status !== 'concluido';                                  // ainda não viraram peça pronta
const ORDEM_IMPRESSA = o => o.status === 'concluido' || o.status === 'acabamento';   // já gastaram material e horas de máquina
const dataImpressao = o => o.fimImpressao || o.fim || '';

/* ---------- Falhas ---------- */
const DIAS_FALHA = 90, MIN_G_FALHA = 1000;
/* Taxa de falha usada no custo. Com "usar taxa real" ligado e pelo menos 1 kg produzido nos últimos
   90 dias, vale a taxa medida (gramas perdidos ÷ gramas de peças boas); senão vale a taxa fixa da Configuração. */
function taxaFalha() {
  return memo('falha', () => {
    const lim = addDias(hoje(), -DIAS_FALHA);
    let prodG = 0, falhaG = 0;
    S.ordens.forEach(o => { if (ORDEM_IMPRESSA(o) && dataImpressao(o) >= lim) prodG += soma(o.consumo, 'g'); });
    S.falhas.forEach(f => { if ((f.data || '') >= lim) falhaG += num(f.gramas); });
    const realPct = prodG > 0 ? falhaG / prodG * 100 : 0;
    const real = !!S.config.falhaAuto && prodG >= MIN_G_FALHA;
    return { pct: real ? realPct : num(S.config.falha), real, realPct, prodG, falhaG, dias: DIAS_FALHA, minG: MIN_G_FALHA };
  });
}

/* ---------- Mão de obra ---------- */
/* Valor da hora de uma pessoa. Sem pessoa (ou pessoa excluída) vale o valor geral da Configuração. */
function valorHora(pessoaId) {
  const p = byId('pessoas', pessoaId);
  return p && num(p.valorHora) > 0 ? num(p.valorHora) : num(S.config.maoObraHora);
}
/* Linhas de mão de obra de uma peça: [{ pessoaId, etapa, minutos }]. Produto cadastrado antes (só "minutos")
   vira uma linha sem pessoa, que usa o valor geral da hora. */
function linhasMaoObra(p) {
  if (Array.isArray(p.maoObra)) return p.maoObra.filter(l => l && typeof l === 'object');
  return num(p.maoObraMin) > 0 ? [{ pessoaId: '', etapa: '', minutos: num(p.maoObraMin) }] : [];
}

/* ---------- Custo e preço ---------- */
/* Custo de produção de UMA unidade do produto. */
function custoProduto(p) {
  const c = S.config, horas = num(p.horas);
  const itens = (p.materiais || []).map(m => {
    const fil = byId('filamentos', m.filamentoId), g = num(m.pesoG);
    return { fil, g, custo: fil ? g / 1000 * num(fil.precoKg) : 0 };
  });
  const filamento = soma(itens, 'custo'), pesoG = soma(itens, 'g');
  const energia = num(c.potencia) / 1000 * horas * num(c.kwh);
  const desgasteHora = num(c.vidaUtil) > 0 ? num(c.valorImpressora) / num(c.vidaUtil) : 0;
  const maquina = horas * (desgasteHora + num(c.manutencaoHora));
  const fixos = num(c.horasMes) > 0 ? horas * num(c.custosFixos) / num(c.horasMes) : 0;
  const tf = taxaFalha();
  const falhas = (filamento + energia + maquina) * tf.pct / 100;
  const mo = linhasMaoObra(p).map(l => {
    const vh = valorHora(l.pessoaId), minutos = num(l.minutos);
    return { pessoa: byId('pessoas', l.pessoaId), pessoaId: l.pessoaId || '', etapa: l.etapa || '', minutos, valorHora: vh, custo: minutos / 60 * vh };
  });
  const maoObra = soma(mo, 'custo');
  const ins = (p.insumos || []).map(x => {
    const insumo = byId('insumos', x.insumoId), qtd = num(x.qtd);
    return { insumo, qtd, custo: insumo ? qtd * num(insumo.custo) : 0 };
  });
  const insumos = soma(ins, 'custo'), extras = num(p.extras);
  return {
    itens, ins, mo, pesoG, horas, filamento, energia, maquina, fixos, falhas, falhaPct: tf.pct, falhaReal: tf.real,
    maoObra, maoObraMin: soma(mo, 'minutos'), insumos, extras,
    custo: filamento + energia + maquina + fixos + falhas + maoObra + insumos + extras,
    semFilamento: !itens.length || itens.some(i => !i.fil),
  };
}
/* Margem desejada de um canal: a do próprio canal ou, se ele não tem, a geral da Configuração. */
const margemDoCanal = canal => (canal && num(canal.margem) > 0 ? num(canal.margem) : num(S.config.margem));
/* Resultado de vender UMA unidade em um canal. preco: usa o preço cadastrado no produto para o canal,
   ou precoForcado quando informado. Taxa fixa é por unidade; frete é o que a Nexos paga por pedido. */
function precoNoCanal(p, canal, precoForcado, custoPronto) {
  const c = S.config;
  const custo = custoPronto != null ? num(custoPronto) : custoProduto(p).custo;
  const preco = precoForcado != null ? num(precoForcado) : num((p.precos || {})[canal.id]);
  const pctCanal = num(canal.pct), fixa = num(canal.fixa), freteCanal = num(canal.frete), imp = num(c.imposto);
  const margemAlvo = margemDoCanal(canal);
  const vende = preco > 0;
  const taxa = vende ? preco * pctCanal / 100 + fixa : 0;
  const frete = vende ? freteCanal : 0;
  const imposto = preco * imp / 100;
  const lucro = vende ? preco - custo - taxa - frete - imposto : 0;
  const den = 1 - (pctCanal + imp + margemAlvo) / 100;
  return {
    canal, custo, preco, vende, taxa, frete, imposto, lucro, margemAlvo,
    margem: vende ? lucro / preco * 100 : 0,
    sugerido: den > 0 ? (custo + fixa + freteCanal) / den : 0,
  };
}
const canaisDoProduto = p => { const custo = custoProduto(p).custo; return S.canais.map(c => precoNoCanal(p, c, null, custo)); };
/* Melhor resultado do produto entre os canais onde ele tem preço (ou null). */
function melhorCanal(p) {
  const v = canaisDoProduto(p).filter(x => x.vende);
  return v.length ? v.reduce((a, b) => (b.lucro > a.lucro ? b : a)) : null;
}

/* ---------- Produção ---------- */
function novaOrdem(d) {
  const o = {
    // id vindo de fora (ordem de um orçamento): o mesmo em qualquer aparelho, para a ordem nunca sair em dobro
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(),
    produtoId: d.produtoId, qtd: Math.max(1, Math.round(num(d.qtd))), data: d.data || hoje(), prazo: d.prazo || '',
    clienteId: d.clienteId || '', obs: d.obs || '', status: 'fila', criadoEm: agoraISO(),
    // posição na fila: sempre maior que todas as existentes, para ordens criadas juntas não empatarem; com a fila pela data de entrega,
    // a posição do lugar da data dela (ordemNoLugar: sem data, a mesma conta, o fim da fila)
    ordem: filaPelaEntrega() ? ordemNoLugar(d.prazo) : S.ordens.reduce((m, x) => Math.max(m, num(x.ordem) + 1), Date.now()),
  };
  if (d.orcamentoId) o.orcamentoId = String(d.orcamentoId);
  // a ordem que nasce de um pedido guarda a ligação com ele (o número aparece pela ligação: o banco pode trocar o número do pedido)
  if (d.vendaId) o.vendaId = String(d.vendaId);
  return put('ordens', o);
}
/* Inicia a ordem (com a marca de quem iniciou). Com mais de uma impressora, ela guarda em qual (imp, ou a primeira livre: ver
   impressorasLivres); com uma só, nada de impressora na ordem, como sempre foi. */
function iniciarOrdem(o, imp) {
  if (!ORDEM_ATIVA(o)) return;
  o.status = 'imprimindo'; o.inicio = agoraISO();
  if (numImpressoras() > 1) o.impressora = imp >= 1 && imp <= numImpressoras() ? Math.round(imp) : (impressorasLivres([o.id])[0] || 1);
  else delete o.impressora;
  poeMarca(o, 'inicioPor', o.inicio);
  put('ordens', o);
}
/* Tira do estoque o filamento e os insumos de uma ordem e guarda o que foi usado (acontece quando a impressão termina). */
function baixarMateriais(o, p) {
  const q = num(o.qtd);
  o.consumo = []; o.insumosUsados = []; o.horasTotal = 0; o.custoUnit = 0;
  if (!p) return;
  o.custoUnit = custoProduto(p).custo;
  (p.materiais || []).forEach(m => {
    const g = num(m.pesoG) * q;
    if (g <= 0) return;
    o.consumo.push({ filamentoId: m.filamentoId, g });
    const f = byId('filamentos', m.filamentoId);
    if (f) { f.estoqueG = arred(num(f.estoqueG) - g, 2); put('filamentos', f); }
  });
  (p.insumos || []).forEach(x => {
    const n = num(x.qtd) * q;
    if (n <= 0) return;
    o.insumosUsados.push({ insumoId: x.insumoId, qtd: n });
    const i = byId('insumos', x.insumoId);
    if (i) { i.estoque = arred(num(i.estoque) - n, 3); put('insumos', i); }
  });
  o.horasTotal = num(p.horas) * q;
}
/* Conclui a ordem: baixa filamento e insumos e soma as peças ao estoque de prontas.
   Produto que passa por acabamento: ao terminar a impressão a ordem vai para "Em acabamento" (o material já sai do
   estoque e a impressora fica livre) e só entra no estoque de prontas quando o acabamento termina.
   direto = true pula o acabamento (a peça vai direto para o estoque). */
function concluirOrdem(o, direto = false) {
  if (o.status === 'concluido') return;
  const p = byId('produtos', o.produtoId);
  if (o.status !== 'acabamento') {
    delete o.urgente; delete o.ordemAntes;                            // a impressão terminou: a urgência acaba junto (ver filaPelaEntrega)
    baixarMateriais(o, p);
    o.fimImpressao = hoje(); o.fimImpressaoEm = agoraISO();
    poeMarca(o, 'fimPor', o.fimImpressaoEm);                         // quem concluiu a impressão
    o.passouAcabamento = !!(p && p.acabamento && !direto);
    if (o.passouAcabamento) { o.status = 'acabamento'; put('ordens', o); return; }
  }
  if (p) { p.estoque = num(p.estoque) + num(o.qtd); put('produtos', p); }
  o.status = 'concluido'; o.fim = hoje(); o.fimEm = agoraISO();
  put('ordens', o);
}
/* Desfaz o que a ordem fez. status 'fila' ou 'imprimindo': devolve o material, tira as peças do estoque (se já tinham
   entrado) e a ordem volta para a fila ou para a impressão. status 'acabamento': só uma ordem concluída que passou pelo
   acabamento volta para ele (as peças saem do estoque e o material continua usado).
   urgente: a ordem que já tinha começado volta para a fila pelo caminho de quem trabalha (Falhou com "Voltar para a fila", o "Voltar
   para a fila", o Reabrir, o resto do "Uma parte"): com a fila pela data de entrega ela volta urgente, para continuar perto da frente,
   como sempre ficou (a posição dela é a de antes, ou uma logo antes das que não são urgentes, para uma aba ainda na versão 25 mostrar
   a mesma próxima: ordemNoLugarDela). O Desfazer de uma ação chama sem isto: volta só o que a ação mudou. */
function reabrirOrdem(o, status = 'fila', urgente = false) {
  const p = byId('produtos', o.produtoId);
  if (status === 'acabamento') {
    if (o.status !== 'concluido') return;
    if (p) { p.estoque = num(p.estoque) - num(o.qtd); put('produtos', p); }
    o.status = 'acabamento'; o.fim = ''; o.fimEm = ''; o.passouAcabamento = true;
    put('ordens', o);
    return;
  }
  if (ORDEM_IMPRESSA(o)) {
    (o.consumo || []).forEach(x => { const f = byId('filamentos', x.filamentoId); if (f) { f.estoqueG = arred(num(f.estoqueG) + num(x.g), 2); put('filamentos', f); } });
    (o.insumosUsados || []).forEach(x => { const i = byId('insumos', x.insumoId); if (i) { i.estoque = arred(num(i.estoque) + num(x.qtd), 3); put('insumos', i); } });
    if (o.status === 'concluido' && p) { p.estoque = num(p.estoque) - num(o.qtd); put('produtos', p); }
    o.consumo = []; o.insumosUsados = []; o.horasTotal = 0; o.custoUnit = 0;
    o.fim = ''; o.fimEm = ''; o.fimImpressao = ''; o.fimImpressaoEm = ''; o.passouAcabamento = false;
    delete o.fimPor;
  }
  o.status = status === 'imprimindo' ? 'imprimindo' : 'fila';
  o.inicio = o.status === 'imprimindo' ? (o.inicio || agoraISO()) : '';
  // voltou para a fila: saiu da impressora (a marca de quem iniciou e a impressora saem junto)
  if (o.status === 'fila') {
    delete o.inicioPor; delete o.impressora;
    if (urgente && filaPelaEntrega()) { o.urgente = true; o.ordem = ordemNoLugarDela(o); }
  }
  put('ordens', o);
}
/* Edita uma ordem. Se ela já tinha baixado material (concluída ou em acabamento) e o produto ou a quantidade mudaram,
   refaz a baixa e volta ao mesmo ponto. Devolve false (sem mudar nada) quando teria de refazer a baixa de um produto
   que não existe mais. */
function editarOrdem(o, d) {
  const q = Math.max(1, Math.round(num(d.qtd)));
  const estado = o.status;
  const mudou = ORDEM_IMPRESSA(o) && (d.produtoId !== o.produtoId || q !== num(o.qtd));
  if (mudou && !byId('produtos', d.produtoId)) return false;
  const fim = o.fim, fimEm = o.fimEm, fimImp = o.fimImpressao, fimImpEm = o.fimImpressaoEm, passou = o.passouAcabamento, fimPor = o.fimPor;
  if (mudou) reabrirOrdem(o, 'fila');
  Object.assign(o, { produtoId: d.produtoId, qtd: q, data: d.data || o.data, prazo: d.prazo || '', clienteId: d.clienteId || '', obs: d.obs || '' });
  if (mudou) {
    concluirOrdem(o, estado === 'concluido');
    // ordem da versão 13 não tinha a data da impressão: vale a da conclusão, para o consumo não mudar de mês
    o.fimImpressao = fimImp || fim || o.fimImpressao; o.fimImpressaoEm = fimImpEm || fimEm || o.fimImpressaoEm;
    if (o.status === 'concluido') { o.fim = fim || o.fim; o.fimEm = fimEm || o.fimEm; if (estado === 'concluido') o.passouAcabamento = !!passou; }
    // refazer a baixa não é concluir de novo: fica a marca de quem concluiu a impressão (ela vale para o carimbo de antes)
    if (fimPor && o.fimImpressaoEm === fimImpEm) o.fimPor = fimPor;
    else if (!o.fimPor || o.fimPor.em !== o.fimImpressaoEm) delete o.fimPor;
  }
  put('ordens', o);
}
function excluirOrdem(o) {
  if (ORDEM_IMPRESSA(o)) reabrirOrdem(o, 'fila');
  rm('ordens', o.id);
}
/* Peças que estragaram no acabamento: o filamento usado continua gasto e entra em Falhas (sem baixar de novo), as horas
   de máquina continuam no horímetro e a ordem volta para a fila para imprimir de novo (com a fila pela data de entrega, urgente:
   ela já tinha começado, ver reabrirOrdem). */
function refazerOrdem(o, motivo) {
  if (o.status !== 'acabamento') return false;
  (o.consumo || []).forEach(x => {
    const f = byId('filamentos', x.filamentoId), g = num(x.g), em = agoraISO(), falha = { id: uid(), data: hoje(), produtoId: o.produtoId, filamentoId: x.filamentoId, gramas: g,
      motivo: motivo || 'Estragou no acabamento', obs: 'Peças estragaram no acabamento', custo: f ? g / 1000 * num(f.precoKg) : 0, semBaixa: true, criadoEm: em };
    if (g <= 0) return;
    poeMarca(falha, 'criadoPor', em);
    put('falhas', falha);
  });
  // embalagem e outros insumos ainda não tinham sido usados nas peças que estragaram: voltam para o estoque
  (o.insumosUsados || []).forEach(x => { const i = byId('insumos', x.insumoId); if (i) { i.estoque = arred(num(i.estoque) + num(x.qtd), 3); put('insumos', i); } });
  o.horasPerdidas = num(o.horasPerdidas) + num(o.horasTotal);
  Object.assign(o, { consumo: [], insumosUsados: [], horasTotal: 0, custoUnit: 0, fimImpressao: '', fimImpressaoEm: '', passouAcabamento: false, status: 'fila', inicio: '' });
  delete o.inicioPor; delete o.fimPor; delete o.impressora;
  if (filaPelaEntrega()) { o.urgente = true; o.ordem = ordemNoLugarDela(o); }
  put('ordens', o);
  return true;
}
/* Uma parte da ordem que imprime saiu: d = { boas, ruins, resto, motivo, codigos ({ filamentoId: código da falha }), data, obs }.
   - As boas viram uma ordem nova, já concluída (o material delas sai como no Concluir; produto com acabamento: vão para Em
     acabamento), com o mesmo prazo, cliente e observação desta.
   - As com defeito (ruins) viram falha: o filamento delas sai como no Falhou (o peso do cadastro de cada peça), uma falha só mesmo com
     duas cores (as outras guardam o código da primeira em "evento"), com o código fixo de cada filamento; a contagem de falhas da ordem
     sobe junto com a mudança dela. Sem defeito, nenhuma falha (nada de falha de 0 g).
   - O que falta (as que não saíram boas, com as de defeito, que serão impressas de novo) continua nesta ordem, com o mesmo prazo e
     cliente (e a urgência, se ela tinha): resto 'agora' (continua na impressora: a contagem do tempo recomeça agora), 'fila' (volta para
     a fila; com a fila pela data de entrega, urgente: ela já tinha começado, ver reabrirOrdem) ou 'nao' (não vai ser feito: a ordem fica
     só com as boas e é concluída).
   Tudo entra no grupo de gravação aberto (quem chama não abre outro): a mudança desta ordem confere a versão dela, e se o outro aparelho
   a mudou, nada entra. Todas boas: é o Concluir. Devolve { nova (a ordem das boas, ou null), falhas (os códigos) }, ou null quando as
   quantidades não fecham (nada é gravado). */
function concluirParte(o, d) {
  const p = byId('produtos', o.produtoId), q = num(o.qtd), b = Math.round(num(d.boas)), r = Math.round(num(d.ruins));
  if (!p || o.status !== 'imprimindo' || b < 0 || r < 0 || b + r < 1 || b + r > q || (d.resto === 'nao' && b < 1)) return null;
  if (b === q) { concluirOrdem(o); return { nova: null, falhas: [] }; }
  const falhas = [], mats = new Map();
  if (r > 0) (p.materiais || []).forEach(m => { if (byId('filamentos', m.filamentoId) && num(m.pesoG) > 0) mats.set(m.filamentoId, num(mats.get(m.filamentoId)) + num(m.pesoG) * r); });
  if (mats.size) {
    o.falhas = falhasDaOrdem(o) + 1;
    mats.forEach((gramas, filamentoId) => falhas.push(registrarFalha({ id: (d.codigos || {})[filamentoId], data: d.data || hoje(), produtoId: p.id, filamentoId, gramas,
      motivo: d.motivo || 'Outro', obs: d.obs || '', ordemId: o.id, contada: true, evento: falhas[0] || '' }).id));
  }
  let nova = null;
  if (d.resto === 'nao') { o.qtd = b; concluirOrdem(o); }
  else {
    const imp = o.impressora;                                         // o resto continua na mesma impressora
    if (b > 0) {
      nova = novaOrdem({ produtoId: o.produtoId, qtd: b, data: o.data, prazo: o.prazo, clienteId: o.clienteId, obs: o.obs, orcamentoId: o.orcamentoId, vendaId: o.vendaId });
      nova.inicio = o.inicio || '';
      if (o.inicioPor && nova.inicio) nova.inicioPor = o.inicioPor;   // as boas foram iniciadas junto com a ordem
      if (imp !== undefined) nova.impressora = imp;
      concluirOrdem(nova);
    }
    o.qtd = q - b;
    reabrirOrdem(o, 'fila', d.resto === 'fila');
    if (d.resto === 'agora') iniciarOrdem(o, imp);
  }
  return { nova, falhas };
}
/* Troca a posição da ordem na fila (dir: -1 sobe, +1 desce). Com a fila pela data de entrega, só com a vizinha da mesma faixa
   (faixaDaFila: as urgentes, o mesmo dia de entrega ou as duas sem data): com uma de outra faixa a troca não mudaria a fila (a data é que
   manda) e nada é gravado. Devolve true quando trocou. */
function moverOrdem(o, dir) {
  const fila = filaProducao().filter(x => x.o.status === 'fila').map(x => x.o);
  const i = fila.findIndex(x => x.id === o.id), j = i + dir;
  if (podeMover(fila, i, dir) !== 'sim') return false;
  const a = fila[i], b = fila[j], t = num(a.ordem);
  a.ordem = num(b.ordem); b.ordem = t;
  if (a.ordem === b.ordem) {
    // empate: com a fila pela data, as duas podem ter a mesma posição quebrada (criadas ao mesmo tempo nos dois aparelhos, no mesmo lugar):
    // a que move vai para o meio entre a vizinha e a seguinte, e troca só com a vizinha (o ±1 de sempre passaria também da seguinte)
    const c = fila[j + dir], pc = c ? num(c.ordem) : NaN, meio = (a.ordem + pc) / 2;
    a.ordem = filaPelaEntrega() && c && (dir < 0 ? pc < meio && meio < a.ordem : a.ordem < meio && meio < pc) ? meio : a.ordem + dir;
  }
  put('ordens', a); put('ordens', b);
  return true;
}
/* A seta de subir (dir -1) ou descer (+1) da ordem i da fila (ordens, na ordem da fila): 'sim' (troca com a vizinha), 'faixa' (a vizinha é de
   outra faixa da fila pela data de entrega: a troca não muda nada) ou '' (não tem vizinha). Desligada a fila pela data, só 'sim' ou ''. */
function podeMover(ordens, i, dir) {
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ordens.length) return '';
  return !filaPelaEntrega() || faixaDaFila(ordens[i]) === faixaDaFila(ordens[j]) ? 'sim' : 'faixa';
}
/* 'atrasada' | 'hoje' | 'ok' | '' (sem prazo ou já concluída) */
function statusPrazo(o) {
  if (!o.prazo || o.status === 'concluido') return '';
  const h = hoje();
  return o.prazo < h ? 'atrasada' : o.prazo === h ? 'hoje' : 'ok';
}
/* ---------- A fila pela data de entrega (Configuração: "Fila pela data de entrega", config.filaPelaEntrega) ----------
   Ligada (o padrão desde a versão 26; vale para os dois aparelhos), a fila segue o dia de entrega (ordens.prazo): primeiro as que imprimem,
   como sempre; depois as urgentes (ordens.urgente: "Passar na frente", ou a ordem que já tinha começado e voltou para a fila), entre elas pela
   posição arrumada (a que passou na frente por último fica na frente); depois as com dia de entrega, da entrega mais cedo para a mais tarde
   (as atrasadas ficam naturalmente na frente) e, no mesmo dia, pela posição arrumada (ordens.ordem) e pela criação; por último as sem data
   (as de repor o estoque mínimo, as do Repetir, as que já estavam na fila sem prazo), pela posição e pela criação. A urgência vale até a
   impressão terminar (concluirOrdem). Desligada, a fila de sempre: só a posição arrumada (cmpFilaDeHoje), e nada disto é gravado. Uma aba
   ainda na versão 25 só olha a posição até recarregar: por isso "Passar na frente" continua mudando a posição e a ordem nova já entra com a
   posição do lugar da data dela (ordemNoLugar). A previsão continua contando a impressora 24 horas por dia. */
const filaPelaEntrega = () => !!S.config.filaPelaEntrega;
/* O dia de entrega que vale para a fila: o prazo quando ele começa por um dia de verdade (AAAA-MM-DD, o mesmo que a tela mostra), senão '' (sem
   data, como um prazo inválido). */
function prazoDaFila(o) {
  const t = String((o && o.prazo) ?? '').slice(0, 10), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? t : '';
}
const urgenteNaFila = o => !!o && o.urgente === true;
/* A faixa da ordem na fila pela data: as urgentes (entre elas manda a posição), cada dia de entrega ou as sem data. */
const faixaDaFila = o => (urgenteNaFila(o) ? 'urgente' : prazoDaFila(o) || 'sem data');
const pesoNaFila = o => (o.status === 'imprimindo' ? 0 : 1);
const cmpPosicao = (a, b) => num(a.ordem) - num(b.ordem) || String(a.criadoEm || '').localeCompare(String(b.criadoEm || ''));
/* A fila de sempre: as que imprimem, depois a posição arrumada e a criação. */
const cmpFilaDeHoje = (a, b) => pesoNaFila(a) - pesoNaFila(b) || cmpPosicao(a, b);
function cmpFilaPelaEntrega(a, b) {
  const pa = pesoNaFila(a), pb = pesoNaFila(b);
  if (pa !== pb) return pa - pb;
  if (pa) {
    const classe = o => (urgenteNaFila(o) ? 0 : prazoDaFila(o) ? 1 : 2), ka = classe(a), kb = classe(b);
    if (ka !== kb) return ka - kb;
    if (ka === 1) { const da = prazoDaFila(a), db = prazoDaFila(b); if (da !== db) return da < db ? -1 : 1; }
  }
  return cmpPosicao(a, b);
}
/* As ordens que usam a impressora (ativos) na ordem da fila, sem a previsão. */
const ordensDaFila = ativos => ativos.sort(filaPelaEntrega() ? cmpFilaPelaEntrega : cmpFilaDeHoje);
/* O fim da fila: uma posição maior que a de todas as ordens (a conta de sempre da ordem nova). */
const ordemDoFim = () => S.ordens.reduce((m, x) => Math.max(m, num(x.ordem) + 1), Date.now());
/* A posição (ordens.ordem) de uma ordem que entra na fila sem urgência, com a fila pela data: logo depois das que vêm antes dela (as urgentes,
   as de entrega mais cedo e as do mesmo dia: entre as do mesmo dia ela fica por último, na ordem em que entraram) e antes das que vêm depois,
   para uma aba ainda na versão 25 (que só olha a posição) ver quase a mesma fila. Pode ser um número quebrado. Sem data, ou sem nenhuma
   depois dela: o fim da fila, a conta de sempre. */
function ordemNoLugar(prazo) {
  const fim = ordemDoFim;
  const dia = prazoDaFila({ prazo });
  if (!dia) return fim();
  const fila = S.ordens.filter(x => x.status === 'fila').sort(cmpFilaPelaEntrega);
  let i = 0;
  while (i < fila.length && (urgenteNaFila(fila[i]) || (!!prazoDaFila(fila[i]) && prazoDaFila(fila[i]) <= dia))) i++;
  if (i >= fila.length) return fim();
  const depois = num(fila[i].ordem);
  if (!i) return depois - 1;
  const antes = num(fila[i - 1].ordem), meio = (antes + depois) / 2;
  // a fila de antes não estava na ordem da data (posições fora de ordem, ou sem espaço entre as duas): logo depois da de antes, que é o
  // que conta na fila pela data (entre as do mesmo dia)
  return antes < meio && meio < depois ? meio : antes + 1;
}
/* Passar na frente: a posição fica menor que a de todas as que usam a impressora (uma aba antiga vê a mesma próxima) e, com a fila pela data
   de entrega, a ordem fica urgente até a impressão terminar. Com a fila pela data, a posição de antes de passar na frente fica guardada
   (ordens.ordemAntes, só a da primeira vez enquanto ela é urgente): o Tirar a urgência devolve a ordem ao lugar de antes dela no dia. */
function passarNaFrente(o) {
  if (filaPelaEntrega() && o.ordemAntes === undefined) o.ordemAntes = num(o.ordem);
  o.ordem = Math.min(...S.ordens.filter(ORDEM_ATIVA).map(x => num(x.ordem))) - 1;
  if (filaPelaEntrega()) o.urgente = true;
  put('ordens', o);
}
/* Tirar a urgência: a marca sai e a ordem fica no lugar da data dela, entre as do mesmo dia pela posição arrumada: a de antes de passar na
   frente (ordemAntes; a que passou por engano volta para o lugar de antes no dia) ou, sem ela, a que a ordem já tem (a que voltou da impressora
   continua a primeira do dia, ou das sem data); ordemNoLugarDela acerta o número para a aba antiga ver o mesmo lugar. Com a fila pela data
   desligada (o ⋯ aberto quando o outro aparelho desligou), só a marca sai: a fila de sempre não muda. Devolve false sem mudar nada quando ela
   não está na fila ou não é urgente. */
function tirarUrgencia(o) {
  if (!o || o.status !== 'fila' || !urgenteNaFila(o)) return false;
  const antes = o.ordemAntes;
  delete o.urgente; delete o.ordemAntes;
  if (filaPelaEntrega()) {
    if (antes !== undefined && antes !== null && antes !== '' && Number.isFinite(Number(antes))) o.ordem = Number(antes);
    o.ordem = ordemNoLugarDela(o);
  }
  put('ordens', o);
  return true;
}
/* A posição que deixa a ordem o (já com a marca de urgente como vai ficar) no mesmo lugar na fila pela data e faz uma aba ainda na versão 25,
   que só olha a posição, ver o mesmo lugar: a de agora, quando ela já está depois das que vêm antes dela e antes das que vêm depois; senão um
   número entre elas (o lugar na fila pela data não muda: as do mesmo dia continuam antes e depois dela). Com as posições da fila fora da ordem
   da data (uma aba antiga mexeu), só as vizinhas; sem jeito, fica a de agora. Usada no Tirar a urgência e na ordem que volta urgente para a
   fila (reabrirOrdem, refazerOrdem). */
function ordemNoLugarDela(o) {
  const fila = S.ordens.filter(x => x.status === 'fila' && x.id !== o.id).concat([o]).sort(cmpFilaPelaEntrega), i = fila.indexOf(o), p = num(o.ordem);
  const pos = l => l.map(x => num(x.ordem)), antes = pos(fila.slice(0, i)), depois = pos(fila.slice(i + 1));
  const entre = (a, b) => { const m = (a + b) / 2; return a < m && m < b ? m : null; };
  if (!depois.length) return antes.length && p <= Math.max(...antes) ? ordemDoFim() : o.ordem;
  const ate = Math.min(...depois);
  if (!antes.length) return p < ate ? o.ordem : ate - 1;
  const de = Math.max(...antes);
  if (de < p && p < ate) return o.ordem;
  const m = entre(de, ate);
  if (m !== null) return m;
  const pa = num(fila[i - 1].ordem), pb = num(fila[i + 1].ordem);
  if (pa < p && p < pb) return o.ordem;
  const mv = entre(pa, pb);
  return mv !== null ? mv : o.ordem;
}
/* ---------- Mais de uma impressora (Configuração geral: Impressoras 1, 2 ou 3; o padrão é 1) ----------
   Com 1, tudo como sempre foi: a previsão de uma impressora, uma ordem imprimindo por vez e a pergunta "A impressora está ocupada"; a
   ordem não guarda impressora. Com 2 ou mais, até N ordens imprimem ao mesmo tempo, cada uma guarda em qual impressora está
   (ordens.impressora, no Iniciar) e a previsão divide a fila entre elas: a próxima que fica livre pega a próxima ordem da fila. A ordem
   sem impressora (todas as de antes da versão 22) ou com uma impressora que não existe mais conta como da impressora 1. */
const numImpressoras = () => Math.min(3, Math.max(1, Math.round(num(S.config.impressoras)) || 1));
const impressoraDe = o => { const n = numImpressoras(), k = Math.round(num(o && o.impressora)); return n > 1 && k >= 1 && k <= n ? k : 1; };
/* As impressoras sem ordem imprimindo agora, da 1 para a N (exceto: códigos de ordens que não contam). Com uma só: [1] ou []. */
function impressorasLivres(exceto = []) {
  const ocupadas = new Set(S.ordens.filter(o => o.status === 'imprimindo' && !exceto.includes(o.id)).map(impressoraDe));
  return Array.from({ length: numImpressoras() }, (_, i) => i + 1).filter(k => !ocupadas.has(k));
}
/* Fila da impressora com previsão. Com uma impressora (o padrão), ela rodando sem parar, uma ordem por vez: primeiro o que está
   imprimindo, depois a fila na ordem definida (pela data de entrega, ou só pela posição: ordensDaFila). Com mais de uma, cada ordem que
   imprime ocupa a sua impressora até a hora prevista, e cada ordem da fila, na ordem definida, vai para a impressora que fica livre primeiro
   (no empate, a de número menor). imp: a impressora (só com mais de uma). */
function filaProducao() { return previsaoDaFila(ordensDaFila(S.ordens.filter(ORDEM_ATIVA))); }
/* As horas de impressão de uma ordem na previsão: as do produto vezes a quantidade. */
const horasNaFila = (o, p) => num(p ? p.horas : 0) * num(o.qtd);
/* A previsão de uma lista de ordens já na ordem da fila. horasDe(o, p): as horas de cada uma (a ordem nova da janela, que ainda não existe:
   previsaoOrdemNova). */
function previsaoDaFila(ativos, horasDe = horasNaFila) {
  if (numImpressoras() > 1) return filaVariasImpressoras(ativos, horasDe);
  let t = Date.now();
  return ativos.map(o => {
    const p = byId('produtos', o.produtoId), horas = horasDe(o, p);
    let ini = t;
    if (o.status === 'imprimindo' && o.inicio) ini = Math.min(t, Date.parse(o.inicio) || t);
    const fim = Math.max(ini + horas * 36e5, o.status === 'imprimindo' ? Date.now() : ini);
    t = Math.max(t, fim);
    return { o, p, horas, inicio: new Date(ini), fim: new Date(fim), prazo: statusPrazo(o), estouraPrazo: !!o.prazo && dataLocal(new Date(fim)) > o.prazo };
  });
}
function filaVariasImpressoras(ativos, horasDe = horasNaFila) {
  const agora = Date.now(), n = numImpressoras(), livreEm = Array.from({ length: n + 1 }, () => agora);
  const item = (o, p, horas, ini, fim, imp) => ({ o, p, horas, imp, inicio: new Date(ini), fim: new Date(fim), prazo: statusPrazo(o), estouraPrazo: !!o.prazo && dataLocal(new Date(fim)) > o.prazo });
  return ativos.map(o => {
    const p = byId('produtos', o.produtoId), horas = horasDe(o, p);
    if (o.status === 'imprimindo') {
      const k = impressoraDe(o), ini = o.inicio ? Math.min(agora, Date.parse(o.inicio) || agora) : agora, fim = Math.max(ini + horas * 36e5, agora);
      livreEm[k] = Math.max(livreEm[k], fim);
      return item(o, p, horas, ini, fim, k);
    }
    let k = 1;
    for (let i = 2; i <= n; i++) if (livreEm[i] < livreEm[k]) k = i;
    const ini = livreEm[k], fim = ini + horas * 36e5;
    livreEm[k] = fim;
    return item(o, p, horas, ini, fim, k);
  });
}
/* Quando uma ordem nova (horas de impressão) ficaria pronta: no fim da fila ou, passando na frente (frente), logo depois do que imprime.
   Com uma impressora, a conta de sempre (depois de tudo); com mais, na que fica livre primeiro. Com a fila pela data de entrega, no lugar da
   data dela (prazo: o dia de entrega da janela; ordemNoLugar), com a previsão da fila com ela dentro. { ini, fim } em milissegundos, lugar
   (1 = a próxima, entre as da fila) e antes (as ordens que ficam na frente dela, com as que imprimem: o material que elas usam primeiro). */
function previsaoOrdemNova(horas, frente, prazo) {
  if (!filaPelaEntrega()) {
    const fila = filaProducao(), base = frente ? fila.filter(x => x.o.status === 'imprimindo') : fila, agora = Date.now();
    const lugar = frente ? 1 : fila.filter(x => x.o.status === 'fila').length + 1, antes = base.map(x => x.o);
    if (numImpressoras() < 2) { const ini = Math.max(agora, ...base.map(x => +x.fim)); return { ini, fim: ini + horas * 36e5, lugar, antes }; }
    const livreEm = Array.from({ length: numImpressoras() + 1 }, () => agora);
    base.forEach(x => { const k = x.imp || impressoraDe(x.o); livreEm[k] = Math.max(livreEm[k], +x.fim); });
    const ini = Math.min(...livreEm.slice(1));
    return { ini, fim: ini + horas * 36e5, lugar, antes };
  }
  // pela data: a ordem nova (que ainda não existe) entra na fila no lugar dela; passando na frente, urgente e com a menor posição
  const ativas = S.ordens.filter(ORDEM_ATIVA), pos = ativas.map(x => num(x.ordem));
  const nova = { id: '', status: 'fila', prazo: String(prazo || ''), criadoEm: agoraISO(), ...(frente ? { urgente: true } : {}),
    ordem: frente ? (pos.length ? Math.min(...pos) : Date.now()) - 1 : ordemNoLugar(prazo) };
  const fila = previsaoDaFila(ordensDaFila([...ativas, nova]), (o, p) => (o === nova ? num(horas) : horasNaFila(o, p)));
  const i = fila.findIndex(x => x.o === nova), x = fila[i], frenteDela = fila.slice(0, i);
  return { ini: +x.inicio, fim: +x.fim, lugar: frenteDela.filter(y => y.o.status === 'fila').length + 1, antes: frenteDela.map(y => y.o) };
}
/* Quando ficam prontas várias ordens novas de uma vez, na ordem (o Produzir do orçamento: uma por item, todas com o mesmo dia de entrega): elas
   entram na fila como novaOrdem as poria (com a fila pela data de entrega, no lugar da data, uma depois da outra; sem data, ou com a fila pela
   data desligada, no fim), com a previsão de sempre (24 horas por dia, com 1, 2 ou 3 impressoras). horas: as horas de cada uma. { fim (a hora
   em que a última fica pronta), lugar (o da primeira, entre as da fila: 1 = a próxima) } */
function previsaoOrdensNovas(horas, prazo) {
  const ativas = S.ordens.filter(ORDEM_ATIVA), criadoEm = agoraISO(), ordem = filaPelaEntrega() ? ordemNoLugar(prazo) : ordemDoFim();
  // a mesma posição para todas, na ordem dos itens (a ordenação mantém a ordem das iguais): as posições seguidas que novaOrdem daria a elas
  const novas = (horas || []).map(h => ({ id: '', status: 'fila', prazo: String(prazo || ''), criadoEm, ordem, h: num(h) }));
  if (!novas.length) return { fim: Date.now(), lugar: 0 };
  const fila = previsaoDaFila(ordensDaFila([...ativas, ...novas]), (o, p) => (novas.includes(o) ? o.h : horasNaFila(o, p)));
  const delas = fila.filter(x => novas.includes(x.o)), naFila = fila.filter(x => x.o.status === 'fila');
  return { fim: Math.max(...delas.map(x => +x.fim)), lugar: naFila.indexOf(delas[0]) + 1 };
}
/* O que a ordem nova (produto p, qtd) gastaria no lugar dela na fila: o estoque menos o que as ordens da frente (antes, de previsaoOrdemNova)
   vão usar (como gastoNaFila na fila inteira). */
function gastoNoLugar(p, qtd, antes) {
  const fil = new Map(S.filamentos.map(f => [f.id, num(f.estoqueG)])), ins = new Map(S.insumos.map(i => [i.id, num(i.estoque)]));
  (antes || []).forEach(o => { const q = byId('produtos', o.produtoId); if (q) gastoNaFila(q, num(o.qtd), fil, ins); });
  return gastoNaFila(p, qtd, fil, ins);
}
/* Com mais de uma impressora: as que ficaram com mais de uma ordem imprimindo (ex.: dois aparelhos iniciaram ao mesmo tempo, cada um na
   primeira livre que via). [{ k, ordens }] */
function impressorasComDuas() {
  if (numImpressoras() < 2) return [];
  const m = new Map();
  S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { const k = impressoraDe(o); m.set(k, [...(m.get(k) || []), o]); });
  return [...m].filter(([, os]) => os.length > 1).map(([k, ordens]) => ({ k, ordens }));
}
/* O que a fila ainda vai gastar (só leitura: nenhuma conta de custo ou de estoque muda). Cada ordem que está imprimindo ou na
   fila, na ordem da fila, tira do estoque o peso cadastrado no produto: a de trás já vê o que as da frente vão usar.
   gastoNaFila(produto, qtd, fil, ins) tira de fil e ins (o estoque que ainda sobra) o que esta ordem usa e devolve
   { fils: [{ f, id, g, tem, falta }], ins: [{ i, id, q, tem, falta }] } (tem: o que sobrava antes dela; falta: o que não dá,
   em gramas inteiros para cima ou na unidade do insumo; 0 quando dá). */
function gastoNaFila(p, qtd, fil, ins) {
  const r = { fils: [], ins: [] }, f = new Map(), n = new Map();
  (p.materiais || []).forEach(m => f.set(m.filamentoId, num(f.get(m.filamentoId)) + num(m.pesoG) * num(qtd)));
  (p.insumos || []).forEach(x => n.set(x.insumoId, num(n.get(x.insumoId)) + num(x.qtd) * num(qtd)));
  f.forEach((g, id) => {
    const x = byId('filamentos', id);
    if (g <= 0) return;
    // o filamento do preço médio (FIL_MEDIO, em base.js) não tem estoque: a fila não diz que falta nem pede compra dele
    if (x && x.medio) { r.fils.push({ f: x, id, g, tem: 0, falta: 0, medio: true }); return; }
    const tem = x ? num(fil.get(id)) : 0;
    if (x) fil.set(id, tem - g);
    const falta = x ? g - Math.max(0, tem) : 0;
    r.fils.push({ f: x || null, id, g, tem, falta: falta >= 0.5 ? Math.ceil(falta - 1e-9) : 0 });
  });
  n.forEach((q, id) => {
    const x = byId('insumos', id);
    if (q <= 0 || !x) return;
    const tem = num(ins.get(id));
    ins.set(id, tem - q);
    const falta = q - Math.max(0, tem);
    r.ins.push({ i: x, id, q, tem, falta: falta >= 0.005 ? arred(falta, 3) : 0 });
  });
  return r;
}
/* A fila inteira, na ordem dela: { fil, ins (o que sobra depois da fila), usaF, usaI (o que a fila usa de cada material),
   por: ordemId -> gastoNaFila daquela ordem }. */
function materialDaFila() {
  return memo('material-fila', () => {
    const fil = new Map(S.filamentos.map(f => [f.id, num(f.estoqueG)])), ins = new Map(S.insumos.map(i => [i.id, num(i.estoque)]));
    const usaF = new Map(), usaI = new Map(), por = new Map();
    filaProducao().forEach(({ o, p }) => {
      const r = p ? gastoNaFila(p, num(o.qtd), fil, ins) : { fils: [], ins: [] };
      r.fils.forEach(x => usaF.set(x.id, num(usaF.get(x.id)) + x.g));
      r.ins.forEach(x => usaI.set(x.id, num(usaI.get(x.id)) + x.q));
      por.set(o.id, r);
    });
    return { fil, ins, usaF, usaI, por };
  });
}
/* Se esta ordem começasse agora: o estoque menos o que as ordens que já estão imprimindo ainda vão gastar (as da fila não
   contam: ela passaria na frente delas). faltaParaIniciar: só os filamentos que não dão. */
function gastoSeIniciar(o) {
  const p = byId('produtos', o.produtoId);
  if (!p) return { fils: [], ins: [] };
  const fil = new Map(S.filamentos.map(f => [f.id, num(f.estoqueG)])), ins = new Map(S.insumos.map(i => [i.id, num(i.estoque)]));
  S.ordens.filter(x => x.status === 'imprimindo' && x.id !== o.id).forEach(x => { const q = byId('produtos', x.produtoId); if (q) gastoNaFila(q, num(x.qtd), fil, ins); });
  return gastoNaFila(p, num(o.qtd), fil, ins);
}
const faltaParaIniciar = o => gastoSeIniciar(o).fils.filter(x => x.falta);
/* Ordens já impressas esperando o acabamento, as mais antigas primeiro. */
const ordensEmAcabamento = () => S.ordens.filter(o => o.status === 'acabamento')
  .sort((a, b) => String(a.fimImpressaoEm || '').localeCompare(String(b.fimImpressaoEm || '')));
/* Horímetro: horas iniciais informadas na Configuração + horas das ordens já impressas. */
const horimetro = () => memo('hor', () => num(S.config.horimetroInicial) + soma(S.ordens.filter(ORDEM_IMPRESSA), 'horasTotal') + soma(S.ordens, 'horasPerdidas'));
/* Produtos abaixo do estoque mínimo, contando as peças que já estão em produção (fila, impressora e acabamento).
   [{ p, minimo, estoque, emProducao, falta }] — falta é quanto produzir para voltar ao mínimo. */
function sugestoesProducao() {
  return memo('sugestoes', () => S.produtos.filter(p => num(p.estoqueMinimo) > 0).map(p => {
    const emProducao = soma(S.ordens.filter(o => o.produtoId === p.id && ORDEM_ABERTA(o)), 'qtd');
    const falta = Math.ceil(num(p.estoqueMinimo) - num(p.estoque) - emProducao);
    return falta > 0 ? { p, minimo: num(p.estoqueMinimo), estoque: num(p.estoque), emProducao, falta } : null;
  }).filter(Boolean).sort((a, b) => b.falta - a.falta));
}

/* ---------- Pedidos (vendas) e estoque de peças prontas ----------
   Cada venda é um pedido com um ou mais itens. Os itens guardam o que foi vendido e as contas do dia da venda;
   os totais do pedido (qtd, bruto, taxa, frete, imposto, custo, lucro) já descontam as devoluções.
   Taxa do canal: comissão sobre o valor + taxa fixa por unidade. Frete: uma vez por pedido, repartido entre os
   itens pelo valor de cada um (para o lucro por produto). */
const SEM_CANAL = { id: '', nome: 'Sem canal', pct: 0, fixa: 0, frete: 0 };
/* Conta de um pedido SEM gravar nada (a mesma usada ao registrar; serve para a prévia do formulário).
   d: { data, canalId, frete (opcional), itens: [{ produtoId, produtoNome, qtd, precoUnit, custoUnit (opcional) }] }
   ou, como antes, um produto só: { produtoId, qtd, precoUnit, custoUnit }. custoUnit: 0 para item fora do catálogo. */
function simularVenda(d) {
  const canal = byId('canais', d.canalId) || SEM_CANAL;
  const entrada = Array.isArray(d.itens) ? d.itens
    : [{ produtoId: d.produtoId, produtoNome: d.produtoNome, qtd: d.qtd, precoUnit: d.precoUnit, custoUnit: d.custoUnit }];
  const imp = num(S.config.imposto);
  const itens = entrada.map(i => {
    const p = byId('produtos', i.produtoId);
    const qtd = Math.max(1, Math.round(num(i.qtd))), precoUnit = num(i.precoUnit);
    const custoUnit = i.custoUnit != null && i.custoUnit !== '' ? num(i.custoUnit) : (p ? custoProduto(p).custo : 0);
    const bruto = precoUnit * qtd;
    return {
      p, produtoId: p ? p.id : '', produtoNome: p ? p.nome : String(i.produtoNome || i.descricao || ''), qtd, precoUnit, custoUnit, bruto,
      taxa: bruto * num(canal.pct) / 100 + num(canal.fixa) * qtd, imposto: bruto * imp / 100, custo: custoUnit * qtd,
    };
  });
  const bruto = soma(itens, 'bruto');
  const frete = d.frete === undefined || d.frete === null || d.frete === '' ? num(canal.frete) : num(d.frete);
  // taxa de verdade cobrada pelo marketplace (pedido importado): substitui a regra do canal, repartida pelo valor de cada item
  if (d.taxaTotal !== undefined && d.taxaTotal !== null && d.taxaTotal !== '') {
    const t = Math.max(0, num(d.taxaTotal));
    itens.forEach(i => { i.taxa = bruto > 0 ? t * i.bruto / bruto : t / itens.length; });
  }
  itens.forEach(i => {
    i.frete = itens.length ? (bruto > 0 ? frete * i.bruto / bruto : frete / itens.length) : 0;
    i.lucro = i.bruto - i.custo - i.taxa - i.frete - i.imposto;
  });
  const taxa = soma(itens, 'taxa'), imposto = soma(itens, 'imposto'), custo = soma(itens, 'custo'), qtd = soma(itens, 'qtd');
  const lucro = bruto - custo - taxa - frete - imposto;
  const um = itens.length === 1 ? itens[0] : null;      // com um item só, os campos antigos continuam valendo
  return {
    canal, itens, qtd, bruto, taxa, frete, imposto, custo, lucro, margem: bruto > 0 ? lucro / bruto * 100 : 0,
    p: um ? um.p : null, precoUnit: um ? um.precoUnit : 0, custoUnit: um ? um.custoUnit : 0,
  };
}
const proximoNumeroPedido = () => S.vendas.reduce((m, v) => Math.max(m, num(v.numero)), 0) + 1;
/* Registra o pedido: as peças do catálogo saem do estoque de prontas (a peça escrita também: o estoque dela fica negativo até a ordem dela
   terminar). Guarda as contas do dia da venda, para os relatórios não mudarem quando a configuração mudar. Desde a versão 27 o pedido guarda
   também o dia de entrega (vendas.entrega, AAAA-MM-DD, só quando é um dia de verdade: o prazo das ordens dele) e o nome do cliente que não
   está em Clientes (vendas.clienteNome: o cliente novo fica só no pedido). Devolve o registro gravado. */
function registrarVenda(d) {
  const s = simularVenda(d);
  s.itens.forEach(i => { if (i.p) { i.p.estoque = num(i.p.estoque) - i.qtd; put('produtos', i.p); } });
  const v = {
    // id vindo de fora (pedido importado da Shopee): o mesmo em qualquer aparelho, para o pedido nunca entrar duas vezes
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(),
    numero: proximoNumeroPedido(), data: d.data || hoje(), canalId: s.canal.id, canalNome: s.canal.nome,
    clienteId: d.clienteId || '', obs: d.obs || '', orcamentoId: d.orcamentoId || '',
    itens: s.itens.map(i => ({
      produtoId: i.produtoId, produtoNome: i.produtoNome, qtd: i.qtd, precoUnit: i.precoUnit, custoUnit: i.custoUnit,
      bruto: i.bruto, taxa: i.taxa, imposto: i.imposto, frete: i.frete, custo: i.custo, lucro: i.lucro,
    })),
    devolucoes: [], criadoEm: agoraISO(),
  };
  const entrega = prazoDaFila({ prazo: d.entrega }), nomeCli = v.clienteId ? '' : String(d.clienteNome ?? '').trim().slice(0, 120);
  if (entrega) v.entrega = entrega;
  if (nomeCli) v.clienteNome = nomeCli;
  if (d.shopeeOrderSn) v.shopeeOrderSn = String(d.shopeeOrderSn);
  poeMarca(v, 'criadoPor', v.criadoEm);                              // quem registrou o pedido
  recalcularVenda(v);
  return put('vendas', v);
}
/* Itens do pedido com os números que valem hoje (já descontadas as devoluções). Venda antiga (um produto) vira um item.
   Cada item: { ...o que foi vendido, qtdOriginal, devolvido, qtd (o que ficou vendido), bruto, taxa, imposto, frete,
   custo (de todas as peças feitas), custoExtra (gastos da devolução), perda, lucro }. */
function itensVenda(v) {
  const base = Array.isArray(v.itens) && v.itens.length ? v.itens : [{
    produtoId: v.produtoId, produtoNome: v.produtoNome, qtd: v.qtd, precoUnit: v.precoUnit, custoUnit: v.custoUnit,
    bruto: v.bruto, taxa: v.taxa, imposto: v.imposto, frete: v.frete, custo: num(v.custoUnit) * num(v.qtd),
  }];
  const devs = Array.isArray(v.devolucoes) ? v.devolucoes : [];
  return base.map((i, k) => {
    const meus = devs.filter(x => num(x.item) === k);
    const q = num(i.qtd), dev = Math.min(q, soma(meus, 'qtd')), fica = q > 0 ? (q - dev) / q : 0;
    const custo = i.custo != null ? num(i.custo) : num(i.custoUnit) * q, custoExtra = soma(meus, 'custoExtra');
    const bruto = num(i.bruto) * fica, taxa = num(i.taxa) * fica, imposto = num(i.imposto) * fica, frete = num(i.frete);
    return {
      ...i, qtdOriginal: q, devolvido: dev, qtd: q - dev, bruto, taxa, imposto, frete, custo, custoExtra,
      perda: (q > 0 ? custo * dev / q : 0) + custoExtra, lucro: bruto - custo - taxa - frete - imposto - custoExtra,
    };
  });
}
/* Refaz os totais do pedido a partir dos itens e das devoluções. */
function recalcularVenda(v) {
  const its = itensVenda(v);
  if (!Array.isArray(v.itens) || !v.itens.length) {
    // venda antiga: passa a guardar o produto como item, para as devoluções terem a que se referir
    v.itens = its.map(i => ({ produtoId: i.produtoId, produtoNome: i.produtoNome, qtd: i.qtdOriginal, precoUnit: i.precoUnit,
      custoUnit: i.custoUnit, bruto: num(v.bruto), taxa: num(v.taxa), imposto: num(v.imposto), frete: num(v.frete), custo: i.custo, lucro: num(v.lucro) }));
    delete v.produtoId; delete v.produtoNome; delete v.precoUnit; delete v.custoUnit;
  }
  v.qtd = soma(its, 'qtd'); v.bruto = soma(its, 'bruto'); v.taxa = soma(its, 'taxa'); v.frete = soma(its, 'frete');
  v.imposto = soma(its, 'imposto'); v.custo = soma(its, 'custo'); v.lucro = soma(its, 'lucro');
  v.devolvido = soma(its, 'devolvido'); v.perdaDevolucao = soma(its, 'perda'); v.custoDevolucao = soma(its, 'custoExtra');
  return v;
}
/* Nome curto do pedido: "Vaso" ou "Vaso + 2 itens". A mesma peça em mais de uma linha conta como um item só (o pedido de um orçamento com
   desconto separa numa linha própria as unidades que ficam com 1 centavo a mais: 3 Suportes eram "Suporte + 1 item"). */
function resumoItensVenda(v) {
  const its = itensVenda(v), nome = i => (byId('produtos', i.produtoId) || {}).nome || i.produtoNome || 'Produto excluído';
  if (!its.length) return 'Pedido vazio';
  const chave = i => (byId('produtos', i.produtoId) ? 'p:' + i.produtoId : 'n:' + String(nome(i)).trim().toLowerCase().replace(/\s+/g, ' '));
  const n = new Set(its.map(chave)).size;
  return n === 1 ? nome(its[0]) : `${nome(its[0])} + ${n - 1} ${n === 2 ? 'item' : 'itens'}`;
}
/* Devolução que vira perda: a venda dessas peças é desfeita (valor, taxa e imposto proporcionais saem da conta), a peça
   NÃO volta para o estoque e o custo dela fica como perda. custoExtra: frete de volta e outros gastos da devolução.
   d: { item (posição do item no pedido), qtd, motivo, custoExtra, data }. Devolve false se não havia o que devolver. */
function registrarDevolucao(v, d) {
  recalcularVenda(v);                                    // venda antiga ganha a lista de itens
  const its = itensVenda(v), k = Math.round(num(d.item)), it = its[k];
  if (!it) return false;
  const qtd = Math.min(Math.max(1, Math.round(num(d.qtd))), it.qtd);
  if (!(qtd > 0)) return false;
  const brutoAntes = num(v.bruto);
  const dev = { id: uid(), data: d.data || hoje(), item: k, qtd, motivo: d.motivo || '', custoExtra: Math.max(0, num(d.custoExtra)), criadoEm: agoraISO() };
  v.devolucoes = [...(Array.isArray(v.devolucoes) ? v.devolucoes : []), dev];
  recalcularVenda(v);
  // o cliente não deve mais o valor devolvido: abate das contas a receber deste pedido que ainda estão em aberto
  let abater = arred(brutoAntes - num(v.bruto), 2);
  const abatidas = [];
  S.contas.filter(c => c.tipo === 'receber' && c.origem === 'venda' && c.origemId === v.id && !c.pagoEm)
    .sort((a, b) => String(b.vencimento || '').localeCompare(String(a.vencimento || '')))
    .forEach(c => {
      if (abater <= 0) return;
      const tira = Math.min(abater, num(c.valor));
      abater = arred(abater - tira, 2);
      abatidas.push({ id: c.id, valor: tira });
      c.valor = arred(num(c.valor) - tira, 2);
      if (c.valor > 0) put('contas', c); else excluirConta(c);
    });
  if (abatidas.length) dev.abatidas = abatidas;
  put('vendas', v);
  return true;
}
/* Desfaz a devolução e devolve às contas a receber o que ela tinha abatido. */
function desfazerDevolucao(v, devId) {
  const lista = Array.isArray(v.devolucoes) ? v.devolucoes : [];
  const dev = lista.find(x => x.id === devId);
  v.devolucoes = lista.filter(x => x.id !== devId);
  recalcularVenda(v);
  put('vendas', v);
  ((dev && Array.isArray(dev.abatidas)) ? dev.abatidas : []).forEach(a => {
    const c = byId('contas', a.id);
    if (c && !c.pagoEm) { c.valor = arred(num(c.valor) + num(a.valor), 2); put('contas', c); }
    else criarConta({ tipo: 'receber', descricao: `Pedido nº ${v.numero || ''} (devolução desfeita)`, valor: a.valor, vencimento: hoje(),
      clienteId: v.clienteId, origem: 'venda', origemId: v.id, parte: 'saldo' });
  });
}
/* Exclui o pedido: as peças que continuavam vendidas voltam para o estoque (as devolvidas foram perdidas e não voltam)
   e as contas a receber ligadas a ele saem junto. */
function excluirVenda(v) {
  itensVenda(v).forEach(i => {
    const p = byId('produtos', i.produtoId);
    if (p && i.qtd) { p.estoque = num(p.estoque) + i.qtd; put('produtos', p); }
  });
  S.contas.filter(c => c.origem === 'venda' && c.origemId === v.id).forEach(c => excluirConta(c));
  rm('vendas', v.id);
}

/* ---------- O pedido com o produto escrito (versão 27) ----------
   No pedido o produto é escrito, e o sistema reconhece: o nome igual ao de um produto do catálogo (sem diferença de acento, maiúsculas ou
   espaços: chaveNome) usa esse produto, com o estoque, o preço e o custo dele; o nome novo vira uma peça sob encomenda só daquele pedido. A peça
   escrita que vai para a impressora é guardada como um produto escondido (produtos.encomenda = true): fora da lista de Produtos e das listas de
   escolher (produtosDoCatalogo), mas a produção a lê como lê qualquer produto (a fila, o material, o Concluir, o Falhou, Uma parte, o Repetir, o
   custo e as horas da impressora), também numa aba antiga, que a vê como um produto comum até recarregar. A peça escrita que sobrou pronta
   (o pedido saiu, ou a ordem de "Outra peça") aparece nas Peças prontas e no Vender, e o mesmo nome escrito de novo usa essa peça, sem criar
   outra. A ordem que nasce do pedido guarda a ligação com ele (ordens.vendaId; a do orçamento, ordens.orcamentoId). Nada muda no banco. */
/* O nome para comparar: sem acento, em minúsculas e com os espaços juntos ("Troféu  azul" = "trofeu azul"). */
const chaveNome = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ehPecaEscrita = p => !!p && p.encomenda === true;
/* Os produtos de Produtos (sem as peças escritas). As listas de escolher usam estes; a peça já escolhida numa janela continua na lista dela. */
const produtosDoCatalogo = () => S.produtos.filter(p => !ehPecaEscrita(p));
/* As peças escritas que sobraram prontas (estoque maior que zero): entram nas Peças prontas, no Vender e no reconhecimento pelo nome. */
const pecasEscritasProntas = () => S.produtos.filter(p => ehPecaEscrita(p) && num(p.estoque) > 0);
/* O produto que o nome escrito reconhece: o do catálogo com o mesmo nome ou a peça escrita que sobrou pronta com o mesmo nome; null quando o
   nome é novo (peça escrita). preferido: o código que a linha já tinha (o produto escolhido nas sugestões): vale enquanto o nome continua o dele
   (dois produtos com o mesmo nome no catálogo: fica o escolhido). */
function produtoPeloNome(nome, preferido) {
  const k = chaveNome(nome);
  if (!k) return null;
  const p = preferido ? byId('produtos', preferido) : null;
  if (p && chaveNome(p.nome) === k && (!ehPecaEscrita(p) || num(p.estoque) > 0)) return p;
  return produtosDoCatalogo().find(x => chaveNome(x.nome) === k) || pecasEscritasProntas().find(x => chaveNome(x.nome) === k) || null;
}
/* O cliente de Clientes com o nome escrito (sem diferença de acento, maiúsculas ou espaços), ou null: o nome escrito de um cliente cadastrado
   liga o pedido a ele. */
const clientePeloNome = nome => { const k = chaveNome(nome); return k ? S.clientes.find(c => chaveNome(c.nome) === k) || null : null; };
/* O nome do cliente do pedido: o de Clientes ou o escrito no pedido; '' sem cliente. */
const nomeClienteVenda = v => (v ? (byId('clientes', v.clienteId) || {}).nome || String(v.clienteNome || '') : '');
/* A peça escrita que vai para a impressora, como produto escondido: o nome, o filamento e o tempo de UMA peça (vazios na peça sem tempo e
   filamento: dá para salvar assim), a mão de obra, os insumos, os outros custos e o acabamento; estoque 0, sem mínimo e sem preço de canal.
   base: a conta da calculadora ({ materiais, horas, maoObra, insumos, extras }) ou os campos de uma janela, limpos como em contaDoItem (aqui
   sem exigir filamento); acab: { acabamento, etapas }. */
function pecaEscrita(id, nome, base, acab) {
  const b = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
  const lista = (v, f) => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object' && !Array.isArray(x)).map(f);
  const cod = v => (ID_OK.test(String(v ?? '')) ? String(v) : ''), pos = v => Math.max(0, num(v));
  const materiais = lista(b.materiais, m => ({ filamentoId: cod(m.filamentoId), pesoG: pos(m.pesoG) })).filter(m => m.filamentoId && m.pesoG > 0);
  const maoObra = lista(b.maoObra, l => ({ etapa: String(l.etapa ?? '').slice(0, 80), pessoaId: cod(l.pessoaId), minutos: pos(l.minutos) })).filter(l => l.minutos > 0);
  const insumos = lista(b.insumos, x => ({ insumoId: cod(x.insumoId), qtd: pos(x.qtd) })).filter(x => x.insumoId && x.qtd > 0);
  const comAcab = !!(acab && acab.acabamento);
  return { id, nome: String(nome ?? '').trim().slice(0, 120), categoria: '', foto: null, arquivo: null, materiais, horas: pos(b.horas), maoObra, maoObraMin: soma(maoObra, 'minutos'),
    insumos, extras: pos(b.extras), acabamento: comAcab, etapasAcabamento: comAcab ? String(acab.etapas ?? '').trim().slice(0, 120) : '', estoque: 0, estoqueMinimo: 0, sku: '',
    precos: {}, encomenda: true };
}
/* Os códigos fixos do que nasce de um pedido: 'pe-<pedido>-<n>' (a peça escrita) e 'pv-<pedido>-<n>' (a ordem), cortados para caber em 64
   letras (como o 'orc-' do orçamento: o pedido da Shopee tem código de até 64 letras). Os dois aparelhos que criam a mesma ordem de um pedido
   chegam ao mesmo código, e o banco grava uma só. */
const codigoDoPedido = (prefixo, vendaId, n) => (prefixo + String(vendaId || '')).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 58) + '-' + n;
/* As ordens do pedido: as ligadas a ele (vendaId) e, no pedido que veio de um orçamento, as do orçamento (orcamentoId). */
const ordensDoPedido = v => (v ? S.ordens.filter(o => (!!o.vendaId && o.vendaId === v.id) || (!!v.orcamentoId && o.orcamentoId === v.orcamentoId)) : []);
/* Quantas peças do produto faltam de verdade: o estoque negativo (vendeu mais do que tinha) que as ordens abertas dele ainda não cobrem. */
const faltaNoEstoque = p => Math.max(0, -num(p && p.estoque) - soma(S.ordens.filter(o => o.produtoId === (p && p.id) && ORDEM_ABERTA(o)), 'qtd'));
/* As peças de cada pedido que saíram sem estoque: o estoque negativo do produto, repartido dos pedidos mais novos para os mais velhos (quem deixou
   o estoque negativo foi a venda mais nova; o pedido antigo, que saiu do estoque, não fica "precisando de produção" por causa dela, nem recebe a
   ordem com a entrega dele, já passada). Map código do pedido -> quantidade. */
function semEstoquePorPedido(p) {
  const cache = memo('sem-estoque', () => new Map());
  if (cache.has(p.id)) return cache.get(p.id);
  const m = new Map(), qtdDe = v => soma(itensVenda(v).filter(i => i.produtoId === p.id), 'qtd');
  let falta = -num(p.estoque);
  if (falta > 0) {
    S.vendas.filter(v => qtdDe(v) > 0)
      .sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')) || String(b.data || '').localeCompare(String(a.data || '')) || num(b.numero) - num(a.numero))
      .forEach(v => { if (!(falta > 0)) return; const x = Math.min(qtdDe(v), falta); m.set(v.id, x); falta -= x; });
  }
  cache.set(p.id, m);
  return m;
}
/* O que o pedido ainda precisa produzir: as peças (do catálogo ou escritas) que saíram dele sem estoque (semEstoquePorPedido) e que as ordens
   abertas dele (e as outras ordens abertas do produto: faltaNoEstoque) ainda não cobrem (o mesmo produto em duas linhas soma). [{ p, qtd, k (a
   primeira linha dele) }]. O botão Produzir dos detalhes do pedido cria essas ordens. */
function pecasParaProduzir(v) {
  if (!v) return [];
  const m = new Map(), ords = ordensDoPedido(v);
  itensVenda(v).forEach((i, k) => {
    const p = byId('produtos', i.produtoId);
    if (!p || !(i.qtd > 0) || m.has(p.id)) return;
    m.set(p.id, { p, k });
  });
  return [...m.values()].map(x => {
    const abertas = soma(ords.filter(o => o.produtoId === x.p.id && ORDEM_ABERTA(o)), 'qtd');
    const falta = Math.min((semEstoquePorPedido(x.p).get(v.id) || 0) - abertas, faltaNoEstoque(x.p));
    return falta > 0 ? { p: x.p, qtd: Math.ceil(falta - 1e-9), k: x.k } : null;
  }).filter(Boolean);
}
/* Como está a produção do pedido: estado '' (sem ordem), 'fila', 'imprimindo', 'acabamento' ou 'pronta' (todas concluídas), e as ordens. Com
   ordens em situações diferentes, a que mais diz o que falta: imprimindo, depois na fila, depois em acabamento. */
function situacaoProducao(v) {
  const ordens = ordensDoPedido(v);
  if (!ordens.length) return { ordens, estado: '' };
  const tem = st => ordens.some(o => o.status === st);
  return { ordens, estado: ordens.every(o => o.status === 'concluido') ? 'pronta' : tem('imprimindo') ? 'imprimindo' : tem('fila') ? 'fila' : 'acabamento' };
}

/* ---------- A peça escrita na produção e o custo dela no pedido (versão 27, parte 2) ----------
   A peça escrita pode ir para a fila sem o tempo e sem o filamento (a ordem mostra "sem tempo"); o Concluir (e o "Concluir e iniciar a próxima" e o
   "Uma parte") pede os dois antes de concluir, e eles viram o custo da peça pelos valores da Configuração (custoProduto, que não muda). No pedido,
   só a peça escrita tem o custo acertado pela produção (o produto do catálogo continua com o custo do dia da venda): quando a ordem dela termina a
   impressão, o custo de cada peça escrita do pedido passa a ser o das ordens dele que já imprimiram (acertarCustoDoPedido), numa gravação à parte
   da conclusão (se ela não entrar, porque o pedido mudou no outro aparelho, os detalhes do pedido mostram "Usar o custo da produção"). O
   Financeiro não muda (caixaDoMes não usa o custo das peças: nada é contado duas vezes). */
/* A peça escrita ainda sem o tempo ou sem o filamento (o Concluir pede os dois). */
const pecaSemConta = p => ehPecaEscrita(p) && (!(num(p.horas) > 0) || !(Array.isArray(p.materiais) ? p.materiais : []).some(m => m && num(m.pesoG) > 0));
/* O pedido de uma ordem: o ligado a ela (vendaId) ou, na ordem de um orçamento, o pedido que veio dele; null sem pedido. */
const vendaDaOrdem = o => (!o ? null : o.vendaId ? byId('vendas', o.vendaId) || null : o.orcamentoId ? S.vendas.find(v => v.orcamentoId === o.orcamentoId) || null : null);
/* O custo de UMA peça do produto pela produção do pedido: a média, pelo número de peças, do custo das ordens dele que já imprimiram (o custo que a
   conclusão guardou em cada ordem); null quando nenhuma imprimiu. */
function custoDaProducao(v, produtoId) {
  const os = ordensDoPedido(v).filter(o => o.produtoId === produtoId && ORDEM_IMPRESSA(o)), q = soma(os, 'qtd');
  return q > 0 ? soma(os, o => num(o.custoUnit) * num(o.qtd)) / q : null;
}
/* O que o acerto mudaria no pedido: [{ k (a linha), de, para (o custo de uma peça) }], só nas linhas de peça escrita com ordem já impressa e com o
   custo diferente do da produção (meio centavo ou mais). Vazio: nada a acertar. */
function acertoDoPedido(v) {
  if (!v || !Array.isArray(v.itens)) return [];
  return v.itens.map((i, k) => {
    const p = i && byId('produtos', i.produtoId), c = ehPecaEscrita(p) ? custoDaProducao(v, p.id) : null;
    return c !== null && Math.abs(num(i.custoUnit) - c) >= 0.005 ? { k, de: num(i.custoUnit), para: c } : null;
  }).filter(Boolean);
}
/* Põe nas linhas o custo de uma peça (lista: [{ k, para }]) e refaz as contas do pedido (o custo de todas as peças feitas, o lucro). */
function custoNasLinhas(v, lista) {
  lista.forEach(x => {
    const i = v.itens[x.k];
    if (!i) return;
    i.custoUnit = x.para; i.custo = x.para * num(i.qtd); i.lucro = num(i.bruto) - i.custo - num(i.taxa) - num(i.frete) - num(i.imposto);
  });
  recalcularVenda(v);
}
/* Acerta o custo das peças escritas do pedido pela produção (acertoDoPedido) e grava. Quem chama abre a gravação à parte (novoGrupo). Devolve o que
   mudou (para o Desfazer), ou [] quando nada precisava mudar. */
function acertarCustoDoPedido(v) {
  const a = acertoDoPedido(v);
  if (!a.length) return [];
  custoNasLinhas(v, a);
  put('vendas', v);
  return a;
}
/* Volta o custo de antes do acerto (o Desfazer), só nas linhas que continuam com o custo que o acerto pôs. Devolve true quando mudou algo. */
function desfazerAcertoDoPedido(v, a) {
  const volta = (a || []).filter(x => v && Array.isArray(v.itens) && v.itens[x.k] && Math.abs(num(v.itens[x.k].custoUnit) - x.para) < 0.005).map(x => ({ k: x.k, para: x.de }));
  if (!volta.length) return false;
  custoNasLinhas(v, volta);
  put('vendas', v);
  return true;
}
/* O pedido com peça escrita que ainda não tem ordem nem peça pronta (a ordem dele foi excluída, ou ficou com menos peças): [{ p, qtd }]. */
const pecasEscritasSemOrdem = v => pecasParaProduzir(v).filter(x => ehPecaEscrita(x.p));

/* ---------- Nada em dobro nos dois aparelhos ----------
   Sugestão, falha, compra e reposição ganham código fixo (como as cópias de gastos fixos): os dois aparelhos que fazem a mesma
   coisa quase juntos chegam ao mesmo código, o banco grava o primeiro e recusa o segundo inteiro (com o aviso de que o outro
   aparelho já registrou e nada entrou em dobro). O contador no fim pula só os códigos que já estavam na tela quando a janela
   abriu (vistos: os códigos daquele momento): uma segunda compra igual de verdade, feita quando a primeira já apareceu, entra
   normalmente; e a do outro aparelho que chega com a janela aberta não muda o código desta (quem salva fica sabendo que ela
   já entrou, em vez de gravar outra). Sem vistos, pula os que estão na tela agora. */
function codigoLivre(col, raiz, vistos) {
  raiz = String(raiz).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  let n = 0;
  while (vistos ? vistos.has(raiz + n) : byId(col, raiz + n)) n++;
  return raiz + n;
}
/* Os códigos de uma coleção que estão na tela agora (ao abrir a janela). */
const codigosNaTela = col => new Set((S[col] || []).map(r => r.id));
const diaDoCodigo = data => String(EH_DATA.test(String(data || '')) ? data : hoje()).slice(0, 10).replace(/-/g, '');
/* Compra de filamento: o material, o dia, o peso e o valor (e o contador). */
const codigoCompra = (d, vistos) => codigoLivre('compras', `cp-${String(d.filamentoId || '').slice(-26)}-${diaDoCodigo(d.data)}-${Math.round(num(d.pesoG) * 100)}-${Math.round(num(d.valor) * 100)}-`, vistos);
/* Reposição de insumo: o código vai no lançamento do gasto (só existe quando há valor pago). */
const codigoReposicao = (insumoId, qtd, valor, data, vistos) => codigoLivre('lancamentos', `rp-${String(insumoId || '').slice(-26)}-${diaDoCodigo(data)}-${Math.round(num(qtd) * 1000)}-${Math.round(num(valor) * 100)}-`, vistos);
/* Boleto de uma compra (a conta a pagar): o código fixo da compra (ou reposição) dela; na nota com vários itens, o menor dos códigos
   das linhas (não depende da ordem em que elas foram escolhidas). Os dois aparelhos que registram a mesma nota chegam à mesma conta,
   e o banco grava uma só. */
const codigoBoleto = base => ('bl-' + String(base || '')).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
/* Um resumo curto (6 letras) de um texto: o mesmo texto dá sempre o mesmo resumo, e textos diferentes quase nunca coincidem. */
function resumoTexto(t) {
  let h = 2166136261;
  for (const c of String(t)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36).padStart(6, '0').slice(-6);
}
/* Filamento novo: o começo do nome sem acento, um resumo do nome inteiro e o contador ("fl-pla-preto-1x9k2q-0"). Os dois aparelhos que
   cadastram o mesmo filamento quase juntos chegam ao mesmo código, e o banco grava o primeiro e recusa o segundo inteiro (com a primeira
   compra dele, que vai junto). O código é curto (até 24 letras) para caber inteiro nos códigos da falha e da compra (codigoFalha e
   codigoCompra guardam só o fim do código do filamento): dois filamentos de nome comprido com o mesmo final ("PLA Preto Silk
   Brilhante Premium" e "PLA Branco Silk Brilhante Premium") não chegam ao mesmo código de falha ou de compra. */
function codigoFilamento(nome, vistos) {
  const s = String(nome || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
  return codigoLivre('filamentos', 'fl-' + s.slice(0, 10).replace(/-+$/, '') + '-' + resumoTexto(s) + '-', vistos);
}
/* Ordem criada por uma sugestão de produção: o produto e quantas ordens ele já teve (contadas ao abrir a janela). */
function codigoSugestao(produtoId) {
  const raiz = 'sg-' + String(produtoId || '').slice(-50) + '-';
  let n = S.ordens.filter(o => o.produtoId === produtoId).length;
  while (byId('ordens', raiz + n)) n++;
  return raiz + n;
}
/* O código que o botão "Criar ordem" levava (o da sugestão como estava na tela, mesmo que a tela tenha ficado parada embaixo
   do mouse enquanto chegava a ordem do outro aparelho) vale se for deste produto; senão, conta agora. */
const codigoDaSugestao = (produtoId, cod) => (typeof cod === 'string' && ID_OK.test(cod) && /-\d+$/.test(cod) &&
  cod.startsWith('sg-' + String(produtoId || '').slice(-50) + '-') ? cod : codigoSugestao(produtoId));
/* Quantas falhas a ordem já teve: a contagem dela (ordens.falhas) ou as falhas que apontam para ela, o que for maior. A perda de
   dois filamentos na mesma falha (peça de duas cores, registrada de uma vez no Falhou) é uma falha só: as outras guardam o
   código da primeira em "evento". */
const falhasDaOrdem = o => Math.max(0, Math.floor(num(o && o.falhas)), o ? new Set(S.falhas.filter(f => f.ordemId === o.id).map(f => f.evento || f.id)).size : 0);
/* O n do código da próxima falha de uma ordem: a contagem dela ou os registros de falha que apontam para ela, o que for maior
   (contando cada filamento perdido, como a versão 17 conta). Assim uma aba que ainda está na versão 17 chega ao mesmo código
   para a mesma falha, também depois de uma falha de duas cores, e ela não entra em dobro. */
const nCodigoFalha = o => Math.max(0, Math.floor(num(o && o.falhas)), o ? S.falhas.filter(f => f.ordemId === o.id).length : 0);
/* Falha de uma ordem: a ordem, o filamento perdido e o n de quando a janela abriu (nCodigoFalha). Os dois aparelhos que
   registram a mesma falha chegam ao mesmo código; a perda de outro filamento da mesma ordem é outra falha e entra também.
   vistos: os códigos de falha que estavam na tela ao abrir a janela (o contador pula esses). */
function codigoFalha(o, filamentoId, n, vistos) {
  const raiz = 'fa-' + String(o.id).slice(-24) + '-' + String(filamentoId || '').slice(-24) + '-';
  n = Math.max(0, Math.floor(num(n)));
  while (vistos ? vistos.has(raiz + n) : byId('falhas', raiz + n)) n++;
  return raiz + n;
}
/* Ordem ou pedido igual a um que acabou de entrar (mesmo produto, quantidade e cliente, criado há poucos minutos, aqui ou no
   outro aparelho): a tela pergunta antes de criar outro. Devolve o mais novo deles, ou null. */
const IGUAL_MINUTOS = 5;
const criadoHaPouco = r => { const t = Date.parse(r.criadoEm || ''); return isFinite(t) && Math.abs(Date.now() - t) < IGUAL_MINUTOS * 60000; };
const maisNovo = lista => lista.sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')))[0] || null;
/* A peça de uma ordem ou de um item para comparar: o produto do catálogo pelo código; a peça escrita (cada pedido tem a sua) e o item escrito,
   pelo nome normalizado (duas encomendas diferentes não parecem iguais, e a mesma encomenda salva duas vezes não passa sem aviso). O produto
   que não existe mais continua pelo código, como sempre. */
function chavePeca(i) {
  const p = byId('produtos', i.produtoId);
  if (p) return ehPecaEscrita(p) ? 'n:' + chaveNome(p.nome) : 'p:' + p.id;
  return i.produtoId ? 'p:' + i.produtoId : 'n:' + chaveNome(i.produtoNome || i.descricao || i.nome || '');
}
/* d: { produtoId, qtd, clienteId, nome (a peça escrita que ainda não existe: "Outra peça" da Nova ordem) } */
function ordemIgualRecente(d) {
  const q = Math.max(1, Math.round(num(d.qtd))), k = chavePeca({ produtoId: d.produtoId, nome: d.nome });
  return maisNovo(S.ordens.filter(o => chavePeca(o) === k && num(o.qtd) === q && (o.clienteId || '') === (d.clienteId || '') && criadoHaPouco(o)));
}
/* d: { clienteId, clienteNome, itens: [{ produtoId, produtoNome, qtd }] } — os mesmos produtos com as mesmas quantidades, em qualquer ordem, e o
   mesmo cliente (o cadastrado, ou o nome escrito no pedido). */
function pedidoIgualRecente(d) {
  const chave = itens => itens.map(i => chavePeca(i) + '×' + Math.max(1, Math.round(num(i.qtdOriginal ?? i.qtd)))).sort().join();
  const meus = chave(d.itens || []), cli = d.clienteId || '', nome = cli ? '' : chaveNome(d.clienteNome);
  return maisNovo(S.vendas.filter(v => (v.clienteId || '') === cli && (!!cli || chaveNome(v.clienteNome) === nome) && criadoHaPouco(v) && chave(itensVenda(v)) === meus));
}

/* ---------- Compras de filamento e insumos ---------- */
/* d: { data, filamentoId, fornecedorId, pesoG, valor (total pago, com frete), obs, id (código fixo, opcional) }.
   Soma ao estoque e recalcula o preço por kg pela média ponderada com o que já havia. A compra guarda também o preço médio e
   o estoque de antes dela e o preço médio que ela deixou (precoAntes, estAntes e precoDepois, como este aparelho via na hora):
   servem para corrigir depois uma compra lançada errada. Registrar a compra tira a marca do "Já pedi" do filamento. */
function registrarCompra(d) {
  const f = byId('filamentos', d.filamentoId), g = num(d.pesoG), valor = num(d.valor);
  const antes = f && g > 0 ? { precoAntes: num(f.precoKg), estAntes: num(f.estoqueG) } : {};
  if (f && g > 0) {
    const est = Math.max(0, num(f.estoqueG));
    f.precoKg = arred((est / 1000 * num(f.precoKg) + valor) / ((est + g) / 1000), 2);
    f.estoqueG = arred(num(f.estoqueG) + g, 2);
    if (f.pedidoEm || f.pedidoPor || f.pedidoN !== undefined) { delete f.pedidoEm; delete f.pedidoPor; delete f.pedidoN; }
    // no banco, a média é refeita com o estoque de lá (outro aparelho pode ter gasto ou comprado neste instante)
    put('filamentos', f, { media: { p: 'precoKg', q: 'estoqueG', n: g, v: valor, e: 1000, k: 2 } });
  }
  const compra = {
    // id vindo de fora (código fixo): a mesma compra feita nos dois aparelhos entra uma vez só
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(), data: d.data || hoje(), filamentoId: d.filamentoId || '', fornecedorId: d.fornecedorId || '',
    pesoG: g, valor, precoKg: g > 0 ? valor / (g / 1000) : 0, obs: d.obs || '', criadoEm: agoraISO(),
    ...(f && g > 0 ? { ...antes, precoDepois: num(f.precoKg) } : {}),
    // registrada no boleto: o código da conta a pagar (o Corrigir acerta o valor dela junto)
    ...(d.boleto && ID_OK.test(String(d.boleto)) ? { boleto: String(d.boleto) } : {}),
  };
  poeMarca(compra, 'criadoPor', compra.criadoEm);                    // quem registrou
  return put('compras', compra);
}
/* Frete de uma nota com vários itens (a janela Registrar compra): repartido pelo valor de cada item, como no exemplo (e como o frete dos
   pedidos); sem valor nenhum, em partes iguais. A soma dá o frete inteiro: os centavos que sobram (ou passam) do arredondamento ficam
   com a linha de maior valor (no empate, a de menor chave: o código do material), nunca com uma linha sem valor quando há linha com
   valor, e nenhuma linha fica negativa. Assim a mesma nota dá o mesmo valor em cada item em qualquer ordem em que as linhas forem
   escolhidas: os dois aparelhos que registram a mesma nota chegam aos mesmos códigos fixos (uma compra por item, uma conta só). Devolve
   o valor de cada item já com a parte dele do frete: é esse o valor pago de cada compra (registrarCompra) ou reposição (reporInsumo), e
   a conta do preço médio é a de sempre. chaves (opcional): o que desempata, uma por linha. */
function comFreteDividido(valores, frete, chaves = []) {
  const vs = (valores || []).map(v => num(v)), fr = Math.max(0, arred(num(frete), 2));
  if (!fr || !vs.length) return vs.map(v => arred(v, 2));
  const total = [...vs].sort((a, b) => a - b).reduce((s, v) => s + v, 0);       // somado sempre na mesma ordem
  const cents = vs.map(v => Math.round(arred(total > 0 ? fr * v / total : fr / vs.length, 2) * 100));
  const chave = k => String(chaves[k] ?? ''), menor = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // quem fica com a sobra: a de maior valor primeiro (no empate, a de menor chave); com alguma linha com valor, só as que têm valor
  const quem = vs.map((v, k) => k).filter(k => !(total > 0) || vs[k] > 0).sort((a, b) => (vs[b] - vs[a]) || menor(chave(a), chave(b)) || a - b);
  let sobra = Math.round(fr * 100) - cents.reduce((s, c) => s + c, 0);
  if (sobra > 0) cents[quem[0]] += sobra;
  while (sobra < 0) {                                                             // passou: tira 1 centavo de cada, sem ficar negativa
    let tirou = false;
    for (const k of quem) if (sobra < 0 && cents[k] > 0) { cents[k]--; sobra++; tirou = true; }
    if (!tirou) break;
  }
  return vs.map((v, k) => arred(v + cents[k] / 100, 2));
}
/* ---------- Corrigir uma compra lançada errada ----------
   Excluir a compra não refaz o preço médio (nem há Desfazer em compra): o Corrigir é o caminho. Dá para refazer a conta sozinho, com
   certeza, quando a compra guardou o preço médio e o estoque de antes dela (precoAntes e estAntes, desde a versão 19), é a última compra
   deste filamento e o preço médio de hoje ainda é o que ela deixou (precoDepois): então o preço médio é recalculado como se ela tivesse
   sido lançada certa, com a conta de sempre (a de registrarCompra). Nos outros casos (compra antiga, sem o preço de antes; outra compra ou
   mudança de preço depois dela), a pessoa confere o preço médio de depois da correção. */
function compraRefaz(c) {
  const f = c && byId('filamentos', c.filamentoId), tem = v => v !== undefined && v !== null && v !== '' && isFinite(Number(v));
  if (!f || !tem(c.precoAntes) || !tem(c.estAntes) || !tem(c.precoDepois)) return false;
  if (S.compras.some(x => x.id !== c.id && x.filamentoId === c.filamentoId && String(x.criadoEm || '') > String(c.criadoEm || ''))) return false;
  // 1 centavo de folga: as compras gravadas até a versão 21 guardaram o precoDepois com a conta em ponto flutuante deste aparelho, que às
  // vezes dava 1 centavo a menos que a do banco (132,76 no lugar de 132,77). Não é outra compra nem mudança de preço
  return Math.abs(arred(f.precoKg, 2) - arred(c.precoDepois, 2)) < 0.015;
}
/* O preço médio refeito: o de antes da compra com o estoque de antes, mais esta compra com o peso e o valor corrigidos. A mesma conta (e o
   mesmo arredondamento) do banco para a compra lançada certa: bancoMedia, de banco-local.js. */
const precoRefeito = (c, pesoG, valor) => { const g = num(pesoG); return g > 0 ? bancoMedia(Math.max(0, num(c.estAntes)), 1000, num(c.precoAntes), num(valor), g, 2) : num(c.precoDepois); };
/* O boleto da compra (a conta a pagar que nasceu com ela), ou null. Desde a versão 22 a compra registrada no boleto guarda o código dele
   (boleto). As de antes: a compra de um item tem o boleto com o código dela (codigoBoleto); na nota com vários itens, o boleto leva o menor
   código das linhas, o de outra compra da mesma nota (o mesmo dia e fornecedor, gravada no mesmo toque, de código menor; o boleto da nota
   lista as linhas na observação). */
function boletoDaCompra(c) {
  if (!c) return null;
  if (c.boleto) { const k = byId('contas', String(c.boleto)); return k && k.tipo === 'pagar' ? k : null; }
  const so = byId('contas', codigoBoleto(c.id));
  if (so && so.tipo === 'pagar') return so;
  const t = Date.parse(c.criadoEm || ''), perto = x => isFinite(t) && Math.abs(Date.parse((x && x.criadoEm) || '') - t) < 1500, f = byId('filamentos', c.filamentoId);
  if (!f) return null;
  return S.compras.filter(x => x.id < c.id && x.data === c.data && (x.fornecedorId || '') === (c.fornecedorId || '') && !x.boleto && perto(x)).map(x => byId('contas', codigoBoleto(x.id)))
    .find(k => k && k.tipo === 'pagar' && perto(k) && / itens\)$/.test(String(k.descricao || '')) && String(k.obs || '').split('; ').some(l => l.startsWith(f.nome + ':'))) || null;
}
/* Tira o peso do estoque; o preço médio do filamento não é recalculado. */
function excluirCompra(c) {
  const f = byId('filamentos', c.filamentoId);
  if (f) { f.estoqueG = arred(num(f.estoqueG) - num(c.pesoG), 2); put('filamentos', f); }
  rm('compras', c.id);
}
/* Repõe um insumo: soma ao estoque, recalcula o custo médio e lança o gasto no financeiro. id (opcional): código fixo do
   lançamento (a mesma reposição feita nos dois aparelhos entra uma vez só). O lançamento guarda também o insumo, a quantidade e o
   custo médio de antes (insumoId, qtd e custoAntes: a próxima reposição já vem preenchida com esta, a não ser que esta tenha
   ficado fora do comum). Repor tira a marca do "Já pedi" do insumo. */
function reporInsumo(i, qtd, valor, data, id) {
  qtd = num(qtd); valor = num(valor);
  if (qtd <= 0) return;
  const est = Math.max(0, num(i.estoque)), custoAntes = num(i.custo);
  if (valor > 0) i.custo = arred((est * num(i.custo) + valor) / (est + qtd), 4);
  i.estoque = arred(num(i.estoque) + qtd, 3);
  if (i.pedidoEm || i.pedidoPor || i.pedidoN !== undefined) { delete i.pedidoEm; delete i.pedidoPor; delete i.pedidoN; }
  put('insumos', i, valor > 0 ? { media: { p: 'custo', q: 'estoque', n: qtd, v: valor, e: 1, k: 4 } } : {});
  if (valor > 0) {
    put('lancamentos', { id: id && ID_OK.test(String(id)) ? String(id) : uid(), data: data || hoje(), tipo: 'gasto', categoria: 'Insumos', descricao: `Reposição: ${i.nome} (${nf(qtd, 2)} ${i.unidade || 'un'})`, valor, fixo: false, criadoEm: agoraISO(),
      insumoId: i.id, qtd, custoAntes });
  }
}
/* A mais recente de uma lista (pela data; no empate, a lançada por último), ou null. */
const maisRecenteDe = lista => lista.reduce((a, b) => (!a || String(b.data || '') > String(a.data || '') ||
  (String(b.data || '') === String(a.data || '') && String(b.criadoEm || '') > String(a.criadoEm || '')) ? b : a), null);
/* A última compra de um filamento, ou null. */
const ultimaCompra = filamentoId => memo('ultima-compra', () => {
  const m = new Map();
  S.compras.forEach(c => { if (c.filamentoId) m.set(c.filamentoId, maisRecenteDe([m.get(c.filamentoId), c].filter(Boolean))); });
  return m;
}).get(filamentoId) || null;
const textoEmRegex = s => String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* A última reposição de um insumo: { qtd, valor, data, id, criadoEm, custoAntes }, lida do lançamento que reporInsumo grava no
   Financeiro (pelo código do insumo guardado nele; nos de antes da versão 19, pela descrição inteira "Reposição: <nome>
   (<quantidade> <unidade>)": a de outro insumo cujo nome começa igual, como "Ímã (6x2 mm)" para o "Ímã", não conta), ou null. Só
   existe quando a reposição teve valor pago: sem valor, nada entra no Financeiro. */
function ultimaReposicao(i) {
  if (!i) return null;
  const exata = new RegExp('^Reposição: ' + textoEmRegex(i.nome) + ' \\(([\\d.,]+) [^()]+\\)$');
  const l = maisRecenteDe(S.lancamentos.filter(x => x.categoria === 'Insumos' && (x.insumoId ? x.insumoId === i.id : exata.test(String(x.descricao || '')))));
  if (!l) return null;
  const qtd = num(l.qtd) > 0 ? num(l.qtd) : num((exata.exec(String(l.descricao || '')) || [])[1]);
  return qtd > 0 ? { qtd, valor: num(l.valor), data: l.data || '', id: l.id, criadoEm: l.criadoEm || '', custoAntes: l.custoAntes } : null;
}
/* Preço fora do comum numa compra: o desta compra (por kg ou por unidade) chega ao dobro do preço médio de hoje ou fica na metade
   dele ou abaixo (ex.: 1045 digitado no lugar de 104,50; zero, de uma compra sem custo, também). Devolve quantas vezes o preço
   médio (0 na compra sem custo), ou null (normal, ou sem preço médio para comparar). */
const precoForaDoComum = (unit, medio) => {
  const u = num(unit), m = num(medio);
  return m > 0 && u >= 0 && (u >= m * 2 || u <= m / 2) ? u / m : null;
};
/* A compra (reposição) ficou fora do comum quando foi registrada? O preço dela contra o preço médio de antes dela (guardado nela
   desde a versão 19: precoAntes na compra, custoAntes no lançamento da reposição). Uma compra errada que alguém confirmou assim
   mesmo não vira o valor já preenchido da próxima. */
const compraForaDoComum = c => !!c && num(c.precoAntes) > 0 && num(c.pesoG) > 0 && precoForaDoComum(num(c.valor) / (num(c.pesoG) / 1000), c.precoAntes) !== null;
const reposicaoForaDoComum = u => !!u && num(u.custoAntes) > 0 && num(u.qtd) > 0 && precoForaDoComum(num(u.valor) / num(u.qtd), u.custoAntes) !== null;

/* ---------- O que comprar (só leitura: nenhuma conta de custo ou de estoque muda) ----------
   Cada filamento e insumo com o que tem, o que a fila inteira ainda vai usar e o que falta para ela. A falta é a soma do que
   falta ordem por ordem (materialDaFila: a mesma conta da coluna Filamento da fila). Níveis: 'falta' (a fila precisa de mais do
   que há), 'acabou', 'acabando' (no limite do aviso de hoje: o alerta de estoque dos filamentos, 200 g por padrão, e o mínimo de
   cada insumo), 'vai' (tem, mas depois da fila fica no limite) e 'ok'. O alerta e o mínimo continuam os de alertas(): a fila só
   entra na conta que é mostrada. pedido: a marca do "Já pedi" ({ em, por }) ou null. primeira: a posição na fila da primeira
   ordem que fica sem o material (o que falta antes é o mais urgente). */
const NIVEL_MATERIAL = { falta: 0, acabou: 1, acabando: 2, vai: 3, ok: 4 };
function situacaoMaterial(t, r) {
  const fil = t === 'fil', m = materialDaFila(), tem = num(fil ? r.estoqueG : r.estoque), fila = num((fil ? m.usaF : m.usaI).get(r.id));
  let falta = 0, primeira = Infinity, pos = 0;
  m.por.forEach(x => { (fil ? x.fils : x.ins).forEach(y => { if (y.id === r.id && y.falta > 0) { falta += y.falta; primeira = Math.min(primeira, pos); } }); pos++; });
  falta = fil ? falta : arred(falta, 3);
  const minimo = fil ? num(S.config.alertaEstoque) : num(r.minimo), avisa = fil || minimo > 0, sobra = arred(tem - fila, 3);
  const nivel = falta > 0 ? 'falta' : avisa && tem <= 0 ? 'acabou' : avisa && tem <= minimo ? 'acabando' : avisa && fila > 0 && sobra <= minimo ? 'vai' : 'ok';
  return { t, r, id: r.id, nome: String(r.nome || ''), un: fil ? 'g' : String(r.unidade || 'un'), tem, fila, sobra, falta, minimo, nivel, primeira,
    pedido: r.pedidoEm ? { em: String(r.pedidoEm), por: String(r.pedidoPor || '') } : null };
}
/* Do mais urgente para o menos: o nível; na falta, a que para a fila antes; filamento antes de insumo; o que sobra menos (em
   relação ao limite); o nome. */
const folgaMaterial = m => (m.minimo > 0 ? m.sobra / m.minimo : m.sobra > 0 ? 99 : 0);
const ordemMaterial = (a, b) => NIVEL_MATERIAL[a.nivel] - NIVEL_MATERIAL[b.nivel] || (a.nivel === 'falta' ? a.primeira - b.primeira : 0) ||
  (a.t === b.t ? 0 : a.t === 'fil' ? -1 : 1) || folgaMaterial(a) - folgaMaterial(b) || a.nome.localeCompare(b.nome, 'pt-BR');
/* { todos (em ordem), comprar (o que não está ok e não foi pedido), caminho (o que já foi pedido: "A caminho") } */
const materiaisParaComprar = () => memo('comprar', () => {
  const todos = [...S.filamentos.map(f => situacaoMaterial('fil', f)), ...S.insumos.map(i => situacaoMaterial('ins', i))].sort(ordemMaterial);
  return { todos, comprar: todos.filter(m => m.nivel !== 'ok' && !m.pedido), caminho: todos.filter(m => m.pedido) };
});
/* Quanto comprar (só sugestão: vai na lista copiada). Filamento: o peso da última compra (sem compra, 1 rolo de 1 kg), em rolos
   suficientes para o que falta à fila. Insumo: a quantidade da última reposição (ou o que falta à fila, se for mais); sem
   reposição, o que leva o estoque ao dobro do mínimo contando a fila. */
function sugestaoCompra(m) {
  if (m.t === 'fil') {
    const u = ultimaCompra(m.id), rolo = u && num(u.pesoG) > 0 ? num(u.pesoG) : 1000;
    return { q: Math.max(1, Math.ceil(m.falta / rolo)) * rolo, u };
  }
  const u = ultimaReposicao(m.r), alvo = Math.max(1, m.minimo * 2 + m.fila - m.tem);
  return { q: u ? Math.max(u.qtd, Math.ceil(m.falta)) : alvo >= 10 ? Math.ceil(alvo / 10) * 10 : Math.ceil(alvo), u };
}
/* "Já pedi": a marca no filamento ou no insumo de que ele foi pedido (pedidoEm: quando, com a hora; pedidoPor: o nome curto de
   quem pediu; pedidoN: um número só desta marca, que o banco sabe conferir). Registrar a compra ou a reposição tira a marca
   (registrarCompra, reporInsumo). É um campo do cadastro: os dois aparelhos marcando juntos deixam uma marca só. Devolve a marca
   gravada (pedidoEm), ou '' quando já estava marcado. */
function marcarPedido(col, id, por) {
  const r = byId(col, id);
  if (!r || r.pedidoEm) return '';
  r.pedidoEm = agoraISO(); r.pedidoPor = String(por || '').slice(0, 40); r.pedidoN = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  put(col, r);
  return r.pedidoEm;
}
/* Tira a marca. em (opcional): só se a marca ainda for essa, aqui e no banco: o Desfazer (e o Não veio) não apaga a marca que
   outra pessoa pôs por cima, nem quando o aviso dela ainda não chegou a este aparelho (o banco confere o número da marca; se ele
   mudou, nada é gravado). */
function tirarPedido(col, id, em) {
  const r = byId(col, id);
  if (!r || !r.pedidoEm || (em && r.pedidoEm !== em)) return false;
  const n = r.pedidoN;
  delete r.pedidoEm; delete r.pedidoPor; delete r.pedidoN;
  put(col, r, em && typeof n === 'number' ? { confere: { pedidoN: n } } : {});
  return true;
}
/* Comparação de fornecedores a partir das compras. */
function resumoFornecedores() {
  return S.fornecedores.map(f => {
    const cs = S.compras.filter(c => c.fornecedorId === f.id);
    const g = soma(cs, 'pesoG'), valor = soma(cs, 'valor');
    return { f, compras: cs.length, g, valor, precoKg: g > 0 ? valor / (g / 1000) : 0, ultima: cs.map(c => c.data || '').sort().pop() || '' };
  }).sort((a, b) => (a.precoKg || Infinity) - (b.precoKg || Infinity));
}

/* ---------- Falhas e manutenção ---------- */
/* d: { data, produtoId (opcional), filamentoId, gramas, motivo, obs, id, ordemId e evento (opcionais) } — baixa o filamento
   perdido. Falha de uma ordem: id fixo (codigoFalha) e a ordem que falhou. A contagem da ordem (ordens.falhas) sobe antes, num
   grupo só dela e sem conferir a versão da ordem (putContagem): se o outro aparelho mexeu na ordem (voltou para a fila, mudou
   a observação) ou até a excluiu, a falha e a baixa do filamento entram do mesmo jeito. evento: o código da primeira perda da
   mesma falha (o outro filamento de uma peça de duas cores): a contagem da ordem não sobe de novo. contada: quem chamou já
   subiu a contagem junto com a mudança da ordem (o Falhou que volta a ordem para a fila ou recomeça a impressão). */
function registrarFalha(d) {
  const f = byId('filamentos', d.filamentoId), g = num(d.gramas);
  const o = d.ordemId ? byId('ordens', d.ordemId) : null;
  if (o && !d.evento && !d.contada) { o.falhas = falhasDaOrdem(o) + 1; putContagem('ordens', o); }
  if (f && g > 0) { f.estoqueG = arred(num(f.estoqueG) - g, 2); put('filamentos', f); }
  const falha = {
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(), data: d.data || hoje(), produtoId: d.produtoId || '', filamentoId: d.filamentoId || '', gramas: g,
    motivo: d.motivo || '', obs: d.obs || '', custo: f ? g / 1000 * num(f.precoKg) : 0, criadoEm: agoraISO(), ...(d.ordemId ? { ordemId: String(d.ordemId) } : {}),
    ...(d.ordemId && d.evento && ID_OK.test(String(d.evento)) ? { evento: String(d.evento) } : {}),
  };
  poeMarca(falha, 'criadoPor', falha.criadoEm);                      // quem registrou
  return put('falhas', falha);
}
function excluirFalha(x) {
  const f = byId('filamentos', x.filamentoId);
  // falha de peça que estragou no acabamento não baixou filamento (a ordem já tinha baixado): excluir não devolve nada
  if (f && !x.semBaixa) { f.estoqueG = arred(num(f.estoqueG) + num(x.gramas), 2); put('filamentos', f); }
  rm('falhas', x.id);
}
/* Situação de um item de manutenção: { usadoH, faltaH, pct, estado: 'ok' | 'proxima' | 'vencida' } */
function statusManutencao(item) {
  const usadoH = Math.max(0, horimetro() - num(item.ultimaH)), intervalo = num(item.intervaloH);
  const p = intervalo > 0 ? usadoH / intervalo * 100 : 0;
  return { usadoH, faltaH: Math.max(0, intervalo - usadoH), pct: p, estado: intervalo <= 0 ? 'ok' : p >= 100 ? 'vencida' : p >= 85 ? 'proxima' : 'ok' };
}
/* d: { data, itemId (opcional), descricao, custo, id e feitos (opcionais) } — zera a contagem do item e guarda no
   histórico. id fixo (o item + quantos "Feito" ele tinha quando a janela abriu, em feitos): "Feito" no mesmo item nos
   dois aparelhos registra uma manutenção só. O item sempre muda (feitos + 1), e o próximo "Feito" ganha outro código. */
function registrarManutencao(d) {
  const item = byId('manutItens', d.itemId), h = horimetro();
  if (item) {
    item.ultimaH = h;
    item.feitos = Math.max(Math.floor(num(item.feitos)), Number.isInteger(d.feitos) ? d.feitos : 0) + 1;
    put('manutItens', item);
  }
  return put('manutHist', {
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(), data: d.data || hoje(), itemId: d.itemId || '', descricao: d.descricao || (item ? item.nome : 'Manutenção'),
    custo: num(d.custo), horimetro: h, criadoEm: agoraISO(),
  });
}
/* Custo real de manutenção por hora impressa, desde o início do registro. */
function manutencaoRealHora() {
  const horas = horimetro() - num(S.config.horimetroInicial), custo = soma(S.manutHist, 'custo');
  return { horas, custo, porHora: horas > 0 ? custo / horas : 0 };
}

/* ---------- Contas a pagar e a receber ----------
   { tipo: 'pagar' | 'receber', descricao, valor, vencimento, categoria, fornecedorId, clienteId,
     origem: '' | 'orcamento' | 'venda', origemId, parte: '' | 'sinal' | 'saldo', recorrente, obs,
     pagoEm, valorPago, lancamentoId } */
/* 'paga' | 'vencida' | 'hoje' | 'aberta' */
function situacaoConta(c) {
  if (c.pagoEm) return 'paga';
  if (!c.vencimento) return 'aberta';
  const h = hoje();
  return c.vencimento < h ? 'vencida' : c.vencimento === h ? 'hoje' : 'aberta';
}
const contasAbertas = tipo => S.contas.filter(c => c.tipo === tipo && !c.pagoEm);
/* opts (opcional) vai para put: { seExistir: 'ignorar' } para uma conta de código fixo que outro aparelho pode já ter criado. */
function criarConta(d, opts = {}) {
  const receber = d.tipo === 'receber';
  const vencimento = d.vencimento || hoje();
  return put('contas', {
    // id vindo de fora: a conta do mês seguinte de uma conta que repete tem id fixo, o mesmo em qualquer aparelho
    id: d.id && ID_OK.test(String(d.id)) ? String(d.id) : uid(),
    tipo: receber ? 'receber' : 'pagar', descricao: String(d.descricao || ''), valor: arred(d.valor, 2),
    vencimento, categoria: receber ? '' : (d.categoria || 'Outros'),
    fornecedorId: d.fornecedorId || '', clienteId: d.clienteId || '', origem: d.origem || '', origemId: d.origemId || '',
    parte: d.parte || '', recorrente: !receber && !!d.recorrente, obs: d.obs || '',
    serie: d.serie || '', diaVenc: num(d.diaVenc) || Number(String(vencimento).slice(8, 10)) || 0,
    jaNoCaixa: !receber && !!d.jaNoCaixa,                  // compra já registrada em Compras/insumos: pagar não lança o gasto de novo
    pagoEm: '', valorPago: 0, lancamentoId: '', criadoEm: agoraISO(),
  }, opts);
}
/* Marca a conta como paga (ou recebida). Conta a pagar vira um gasto no Financeiro, na data do pagamento (a não ser que
   já esteja no caixa por outro caminho). Conta a receber avulsa vira uma entrada; a de um pedido ou de um sinal de
   orçamento entra no caixa (caixaDoMes) na data em que é recebida. Conta a pagar que repete todo mês já deixa criada a
   do mês seguinte, no mesmo dia do mês.
   d: { data, valor, parcial }. parcial: pagou só uma parte, e o que falta continua em aberto numa conta nova.
   Valor menor sem parcial = desconto (não falta nada). Devolve a conta do mês seguinte, quando criou uma. */
function pagarConta(c, d = {}) {
  if (c.pagoEm) return null;
  const valorOriginal = num(c.valor);
  c.pagoEm = d.data || hoje();
  poeMarca(c, 'pagoPor', c.pagoEm);                                  // quem pagou (ou recebeu)
  c.valorPago = num(d.valor) > 0 ? arred(d.valor, 2) : valorOriginal;
  const resto = arred(valorOriginal - c.valorPago, 2);
  if (d.parcial && resto > 0) {
    c.valor = c.valorPago;                                  // esta fica com o que foi pago; o resto vira outra conta, em aberto
    criarConta({ tipo: c.tipo, descricao: String(c.descricao || 'Conta').replace(/ \(restante\)$/, '') + ' (restante)', valor: resto,
      vencimento: c.vencimento, categoria: c.categoria, fornecedorId: c.fornecedorId, clienteId: c.clienteId,
      origem: c.origem, origemId: c.origemId, parte: c.parte, obs: c.obs, jaNoCaixa: c.jaNoCaixa });
  }
  const lanc = c.tipo === 'pagar' ? (c.jaNoCaixa ? null : { tipo: 'gasto', categoria: c.categoria || 'Outros' })
    : !c.origemId ? { tipo: 'entrada', categoria: 'Outras entradas' } : null;
  if (lanc) {
    // id fixo: pagar a mesma conta em dois aparelhos grava o mesmo lançamento, nunca dois
    c.lancamentoId = put('lancamentos', {
      id: 'pg-' + c.id, data: c.pagoEm, ...lanc, descricao: c.descricao || 'Conta', valor: c.valorPago, fixo: false, contaId: c.id, criadoEm: agoraISO(),
    }).id;
  }
  put('contas', c);
  if (c.tipo === 'pagar' && c.recorrente) {
    const base = String(c.vencimento || c.pagoEm).slice(0, 10);
    const dia = num(c.diaVenc) || Number(base.slice(8, 10)) || 1;
    const venc = addMesesData(base.slice(0, 8) + String(dia).padStart(2, '0'), 1), mes = venc.slice(0, 7);
    const serie = c.serie || c.id, idProx = (serie + '-' + mes.replace('-', '')).slice(0, 64);
    const existe = byId('contas', idProx) || S.contas.some(x => x.id !== c.id && x.tipo === 'pagar' && x.recorrente &&
      x.descricao === c.descricao && String(x.vencimento || '').slice(0, 7) === mes);
    if (!existe) return criarConta({ ...c, id: idProx, serie, diaVenc: dia, vencimento: venc, valor: valorOriginal }, { seExistir: 'ignorar' });
  }
  return null;
}
/* Lançamentos do Financeiro criados pelo pagamento da conta (inclusive um que tenha ficado de outro aparelho). */
const lancamentosDaConta = c => S.lancamentos.filter(l => l.contaId === c.id || (c.lancamentoId && l.id === c.lancamentoId));
/* Volta a conta para "em aberto" e tira do Financeiro o lançamento que o pagamento criou. */
function desfazerPagamento(c) {
  lancamentosDaConta(c).forEach(l => rm('lancamentos', l.id));
  c.pagoEm = ''; c.valorPago = 0; c.lancamentoId = '';
  delete c.pagoPor;
  put('contas', c);
}
function excluirConta(c) {
  lancamentosDaConta(c).forEach(l => rm('lancamentos', l.id));
  rm('contas', c.id);
}
/* Totais para os cartões da tela de contas. */
function resumoContas() {
  return memo('contas', () => {
    const h = hoje(), mes = mesAtual(), r = { pagar: 0, pagarVencidas: 0, nPagarVencidas: 0, pagarMes: 0, receber: 0, receberAtrasado: 0, nReceberAtrasado: 0, pagoMes: 0, recebidoMes: 0 };
    S.contas.forEach(c => {
      const v = num(c.valor);
      if (c.pagoEm) {
        if (String(c.pagoEm).slice(0, 7) === mes) r[c.tipo === 'pagar' ? 'pagoMes' : 'recebidoMes'] += num(c.valorPago) || v;
        return;
      }
      if (c.tipo === 'pagar') {
        r.pagar += v;
        if (c.vencimento && c.vencimento < h) { r.pagarVencidas += v; r.nPagarVencidas++; }
        if (String(c.vencimento || '').slice(0, 7) <= mes) r.pagarMes += v;
      } else {
        r.receber += v;
        if (c.vencimento && c.vencimento < h) { r.receberAtrasado += v; r.nReceberAtrasado++; }
      }
    });
    return r;
  });
}
/* Quanto do pedido ainda está a receber (contas abertas ligadas a ele). */
const aReceberDaVenda = v => soma(S.contas.filter(c => c.tipo === 'receber' && c.origem === 'venda' && c.origemId === v.id && !c.pagoEm), 'valor');

/* ---------- Períodos, caixa e relatórios ---------- */
const noPeriodo = (data, ini, fim) => { const m = String(data || '').slice(0, 7); return m >= ini && m <= fim; };
const ultimosMeses = n => Array.from({ length: n }, (_, i) => addMeses(mesAtual(), i - n + 1));
function resumoVendas(lista) {
  const r = { n: lista.length, qtd: 0, bruto: 0, taxas: 0, frete: 0, imposto: 0, custo: 0, lucro: 0, devolvidas: 0, perda: 0, custoDevolucao: 0 };
  lista.forEach(v => {
    r.qtd += num(v.qtd); r.bruto += num(v.bruto); r.taxas += num(v.taxa); r.frete += num(v.frete); r.imposto += num(v.imposto);
    r.custo += v.custo != null ? num(v.custo) : num(v.custoUnit) * num(v.qtd); r.lucro += num(v.lucro);
    r.devolvidas += num(v.devolvido); r.perda += num(v.perdaDevolucao); r.custoDevolucao += num(v.custoDevolucao);
  });
  r.margem = r.bruto > 0 ? r.lucro / r.bruto * 100 : 0;
  return r;
}
const vendasDoMes = mes => S.vendas.filter(v => noPeriodo(v.data, mes, mes));
/* Conta a receber ligada a um pedido ou ao sinal de um orçamento: o dinheiro dela entra no caixa quando é recebido. */
const contaDeVenda = c => c.tipo === 'receber' && !!c.origemId && (c.origem === 'venda' || c.origem === 'orcamento');
/* Caixa do mês: o que entrou das vendas (e outras entradas) e tudo que saiu (inclusive compras de material e retiradas).
   Venda à vista conta no dia do pedido. A parte de um pedido que ficou em Contas a receber sai do mês do pedido e entra
   no mês em que o cliente paga (o sinal de orçamento também, mesmo que a venda nunca aconteça). */
function caixaDoMes(mes) {
  const vm = vendasDoMes(mes), v = resumoVendas(vm);
  const idsMes = new Set(vm.map(x => x.id)), orcMes = new Set(vm.map(x => x.orcamentoId).filter(Boolean));
  const prazoMes = S.contas.filter(c => contaDeVenda(c) && (c.origem === 'venda' ? idsMes.has(c.origemId) : orcMes.has(c.origemId)));
  const aPrazo = soma(prazoMes, 'valor'), aPrazoAberto = soma(prazoMes.filter(c => !c.pagoEm), 'valor');   // aberto: o que o cliente ainda não pagou
  const recebidoContas = soma(S.contas.filter(c => contaDeVenda(c) && c.pagoEm && noPeriodo(c.pagoEm, mes, mes)), c => num(c.valorPago) || num(c.valor));
  const lanc = S.lancamentos.filter(l => noPeriodo(l.data, mes, mes));
  const gastosLista = lanc.filter(l => l.tipo !== 'retirada' && l.tipo !== 'entrada');
  const retiradasLista = lanc.filter(l => l.tipo === 'retirada'), entradasLista = lanc.filter(l => l.tipo === 'entrada');
  const porCategoria = {};
  gastosLista.forEach(l => { const k = l.categoria || 'Outros'; porCategoria[k] = (porCategoria[k] || 0) + num(l.valor); });
  const compras = soma(S.compras.filter(c => noPeriodo(c.data, mes, mes)), 'valor');
  const manutencao = soma(S.manutHist.filter(m => noPeriodo(m.data, mes, mes)), 'custo');
  const gastos = soma(gastosLista, 'valor'), retiradas = soma(retiradasLista, 'valor'), entradas = soma(entradasLista, 'valor');
  const devolucoes = v.custoDevolucao;                    // frete de volta e outros gastos das devoluções
  const liquido = v.bruto - v.taxas - v.frete - aPrazo + recebidoContas;
  const resultado = liquido + entradas - v.imposto - compras - manutencao - gastos - devolucoes;
  return {
    mes, vendas: v, bruto: v.bruto, taxas: v.taxas, frete: v.frete, aPrazo, aPrazoAberto, recebidoContas, liquido, entradas, imposto: v.imposto,
    compras, manutencao, gastos, devolucoes, porCategoria, retiradas, resultado, saldo: resultado - retiradas,
    // gastos fixos (sugestão do rateio): os marcados "repete todo mês", pelo mês a que pertencem (a cópia de outro mês
    // paga neste não conta; a deste mês paga em outro conta), e os que vieram de uma conta a pagar que repete
    lancamentos: lanc,
    fixos: soma(gastosLista.filter(l => (l.fixo && [mes, ''].includes(mesDaCopiaFixo(l))) || (byId('contas', l.contaId) || {}).recorrente), 'valor')
      + soma(S.lancamentos.filter(l => l.fixo && l.tipo !== 'retirada' && l.tipo !== 'entrada' && mesDaCopiaFixo(l) === mes && !noPeriodo(l.data, mes, mes)), 'valor'),
  };
}
/* Série de um lançamento fixo: a do original (cópias) ou o próprio código (o original, feito à mão). Só letras,
   números, - e _ (uma série estranha, de backup adulterado, não derruba a cópia). */
const serieFixo = l => String(l.serie || l.id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
const idCopiaFixo = (l, mes) => ('fx-' + serieFixo(l) + '-' + mes.replace('-', '')).slice(0, 64);
/* Mês (AAAA-MM) a que uma cópia de fixo pertence, pelo código dela (fx-série-AAAAMM); '' quando não é cópia. A data é
   só o dia do pagamento: a cópia paga adiantada ou atrasada, em outro mês, continua sendo a do mês dela. */
const mesDaCopiaFixo = l => {
  const m = l && l.serie ? /-(\d{4})(\d{2})$/.exec(String(l.id)) : null, mes = m ? m[1] + '-' + m[2] : '';
  return mes && l.id === idCopiaFixo(l, mes) ? mes : '';
};
/* Lançamentos fixos que valem para o mês (AAAA-MM): as cópias feitas para ele (mesmo com a data em outro mês, como a
   internet de dezembro paga adiantada em 30/11 ou a de novembro paga atrasada em 02/12) e os outros fixos datados nele. */
const fixosDoMes = mes => S.lancamentos.filter(l => { if (!l.fixo) return false; const c = mesDaCopiaFixo(l); return c ? c === mes : noPeriodo(l.data, mes, mes); });
/* Copia para o mês os gastos marcados como fixos do mês anterior que ainda não existem nele. Devolve quantos copiou.
   Cada cópia tem código fixo (a série do lançamento + o mês): copiar nos dois aparelhos ao mesmo tempo não duplica.
   info (opcional) recebe iguais (descrições copiadas mais de uma vez: dois lançamentos iguais, no mesmo dia e com o
   mesmo valor) e fora (a cópia deste mês já existe, mas foi levada para outra data: [{ descricao, data }]). */
function copiarFixos(mes, info = {}) {
  const ant = addMeses(mes, -1);
  const chave = l => [l.descricao || '', l.categoria || '', l.tipo || '', l.socio || ''].join('|');   // a retirada de cada sócio é uma
  // o que o mês já tem: os lançamentos datados nele, menos a cópia de outro mês paga nele (a deste mês ainda falta)
  const jaTem = new Set(S.lancamentos.filter(l => noPeriodo(l.data, mes, mes) && [mes, ''].includes(mesDaCopiaFixo(l))).map(chave)), series = new Set();
  // a cópia feita para o mês anterior vem antes do original da mesma série: é ela que segue (valor e dia de agora)
  const fonte = fixosDoMes(ant).sort((a, b) => (mesDaCopiaFixo(b) === ant) - (mesDaCopiaFixo(a) === ant));
  const fixos = fonte.filter(l => {
    if (jaTem.has(chave(l))) return false;
    // uma cópia por série. Lançamento sem série (feito à mão, ou cópia de uma versão antiga) é uma série só dele: dois
    // iguais no mesmo dia e com o mesmo valor (duas parcelas, duas retiradas) são copiados os dois, nunca juntados
    const k = serieFixo(l);
    if (series.has(k)) return false;
    series.add(k);
    return true;
  });
  const ultimoDia = m => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
  // dia em que o fixo cai: o da data, ou o original (31) quando o mês curto o pôs no último dia (30 ou 28) e a data não
  // foi mudada à mão depois. Assim o gasto do dia 31 volta ao dia 31 em março, em vez de ficar no 28 para sempre. A
  // cópia do mês anterior paga em outro mês (adiantada ou atrasada) volta ao dia de sempre.
  const diaDe = l => {
    const d = Number(String(l.data || '').slice(8, 10)) || 1, f = Math.floor(num(l.diaFixo));
    if (!noPeriodo(l.data, ant, ant)) return f >= 1 && f <= 31 ? f : d;
    return f > d && f <= 31 && d === ultimoDia(ant) ? f : d;
  };
  const copiados = [], vistos = new Set();
  info.iguais = []; info.fora = [];
  fixos.forEach(l => {
    const dia = diaDe(l), serie = serieFixo(l), id = idCopiaFixo(l, mes), existente = byId('lancamentos', id);
    if (existente) {                                       // a cópia deste mês já existe (talvez editada): fica como está
      if (!noPeriodo(existente.data, mes, mes)) info.fora.push({ descricao: existente.descricao || '', data: existente.data || '' });
      return;
    }
    put('lancamentos', { ...l, id, serie, diaFixo: dia, data: mes + '-' + String(Math.min(dia, ultimoDia(mes))).padStart(2, '0'), criadoEm: agoraISO() },
      { seExistir: 'ignorar' });
    copiados.push(l);
  });
  // aviso dos iguais (só na primeira cópia deles: dali em diante cada um tem a sua série)
  copiados.filter(l => !l.serie).forEach(l => {
    const k = chave(l) + '|' + String(l.data || '').slice(8, 10) + '|' + num(l.valor);
    if (vistos.has(k) && !info.iguais.includes(l.descricao || '')) info.iguais.push(l.descricao || '');
    vistos.add(k);
  });
  return copiados.length;
}
/* Sócios da Configuração: [{ n: '1' | '2', nome, pct }] */
const socios = () => [1, 2].map(n => ({ n: String(n), nome: String(S.config['socio' + n + 'Nome'] || 'Sócio ' + n), pct: num(S.config['socio' + n + 'Pct']) }));
/* Divisão do resultado do caixa entre os sócios no período (meses AAAA-MM, inclusive), com o que cada um já retirou.
   { resultado, socios: [{ n, nome, pct, parte, retirado, saldo }], semSocio } — saldo negativo: retirou mais que a parte. */
function divisaoSocios(ini, fim) {
  let resultado = 0;
  for (let m = ini; m <= fim; m = addMeses(m, 1)) resultado += caixaDoMes(m).resultado;
  const ret = S.lancamentos.filter(l => l.tipo === 'retirada' && noPeriodo(l.data, ini, fim));
  const lista = socios().map(s => {
    const retirado = soma(ret.filter(l => String(l.socio || '') === s.n), 'valor'), parte = resultado * s.pct / 100;
    return { ...s, parte, retirado, saldo: parte - retirado };
  });
  return { resultado, socios: lista, semSocio: soma(ret.filter(l => !lista.some(s => s.n === String(l.socio || ''))), 'valor') };
}
/* Um ponto por mês: faturamento, custos (tudo que foi descontado), lucro e filamento consumido. */
function serieMensal(n) {
  return ultimosMeses(n).map(mes => {
    const v = resumoVendas(vendasDoMes(mes));
    let consumoG = 0;
    S.ordens.forEach(o => { if (ORDEM_IMPRESSA(o) && noPeriodo(dataImpressao(o), mes, mes)) consumoG += soma(o.consumo, 'g'); });
    S.falhas.forEach(f => { if (noPeriodo(f.data, mes, mes)) consumoG += num(f.gramas); });
    return { mes, rotulo: nomeMes(mes), fat: v.bruto, custos: v.bruto - v.lucro, lucro: v.lucro, margem: v.margem, qtd: v.qtd, n: v.n, consumoG };
  });
}
/* Os produtos mais vendidos no período. As peças escritas (cada pedido tem a sua) e os itens escritos com o mesmo nome somam numa linha só e
   não contam como produtos diferentes a mais. */
function rankingProdutos(ini, fim) {
  const m = new Map();
  S.vendas.filter(v => noPeriodo(v.data, ini, fim)).forEach(v => itensVenda(v).forEach(i => {
    const p = byId('produtos', i.produtoId), nome = (p || {}).nome || i.produtoNome || '';
    const k = (ehPecaEscrita(p) || (!p && !i.produtoId)) && chaveNome(nome) ? 'n:' + chaveNome(nome) : i.produtoId || i.produtoNome || '?';
    const r = m.get(k) || { produtoId: i.produtoId, nome: nome || 'Produto excluído', qtd: 0, fat: 0, lucro: 0, devolvidas: 0 };
    r.qtd += num(i.qtd); r.fat += num(i.bruto); r.lucro += num(i.lucro); r.devolvidas += num(i.devolvido);
    m.set(k, r);
  }));
  return [...m.values()].map(r => ({ ...r, margem: r.fat > 0 ? r.lucro / r.fat * 100 : 0 })).sort((a, b) => b.lucro - a.lucro);
}
function rankingCanais(ini, fim) {
  const m = new Map();
  S.vendas.filter(v => noPeriodo(v.data, ini, fim)).forEach(v => {
    const k = v.canalId || v.canalNome || '?';
    const r = m.get(k) || { canalId: v.canalId, nome: (byId('canais', v.canalId) || {}).nome || v.canalNome || 'Sem canal', n: 0, qtd: 0, fat: 0, taxas: 0, frete: 0, lucro: 0 };
    r.n++; r.qtd += num(v.qtd); r.fat += num(v.bruto); r.taxas += num(v.taxa); r.frete += num(v.frete); r.lucro += num(v.lucro);
    m.set(k, r);
  });
  return [...m.values()].map(r => ({ ...r, margem: r.fat > 0 ? r.lucro / r.fat * 100 : 0 })).sort((a, b) => b.lucro - a.lucro);
}
/* Filamento gasto por material no período (peças boas + falhas), com o custo ao preço atual. */
function consumoPorMaterial(ini, fim) {
  const m = new Map();
  const add = (id, g, falha) => {
    const f = byId('filamentos', id);
    const r = m.get(id || '?') || { filamentoId: id, nome: f ? f.nome : 'Filamento excluído', cor: f ? f.cor : '#888', g: 0, falhaG: 0, custo: 0 };
    r.g += g; if (falha) r.falhaG += g; r.custo += f ? g / 1000 * num(f.precoKg) : 0;
    m.set(id || '?', r);
  };
  S.ordens.forEach(o => { if (ORDEM_IMPRESSA(o) && noPeriodo(dataImpressao(o), ini, fim)) (o.consumo || []).forEach(x => add(x.filamentoId, num(x.g), false)); });
  S.falhas.forEach(f => { if (noPeriodo(f.data, ini, fim)) add(f.filamentoId, num(f.gramas), true); });
  return [...m.values()].sort((a, b) => b.g - a.g);
}

/* ---------- Clientes e orçamentos ---------- */
/* Total do orçamento, com o sinal (percentual do total) e o restante, em centavos exatos: a conta é feita em centavos inteiros (sem erro de
   ponto flutuante). O valor un. vale com 2 casas; o total de cada linha é a quantidade × o valor un., arredondado ao centavo; o subtotal é a
   soma das linhas já arredondadas; o desconto vale com 2 casas e no máximo o subtotal (o desconto maior que o subtotal mostrava "Subtotal
   R$ 100,00, Desconto −R$ 150,00, Total R$ 0,00"; a janela do orçamento avisa); o total é o subtotal − o desconto; o sinal é o total × o %,
   arredondado ao centavo; e o restante é o total − o sinal. Assim a soma das linhas mostradas bate com o subtotal, subtotal − desconto =
   total e sinal + restante = total, sempre (a prévia, o PDF, a impressão, o WhatsApp, o sinal em Contas e a venda usam esta conta), e um
   orçamento antigo guardado com o valor un. de mais casas aparece e soma já arredondado ao centavo em todos os lugares. linhas: o valor un.
   e o total de cada item, na ordem de o.itens. */
function totalOrcamento(o) {
  const ls = (o.itens || []).map(i => { const u = centavos(i.precoUnit); return { u, t: redondo(num(i.qtd) * u) }; });
  const sub = ls.reduce((s, l) => s + l.t, 0), desc = Math.min(centavos(o.desconto), sub), tot = Math.max(0, sub - desc);
  const sinalPct = Math.min(100, Math.max(0, num(o.sinalPct))), sinal = redondo(tot * sinalPct / 100);
  return { subtotal: sub / 100, desconto: desc / 100, total: tot / 100, sinalPct, sinal: sinal / 100, restante: (tot - sinal) / 100,
    linhas: ls.map(l => ({ unit: l.u / 100, total: l.t / 100 })) };
}
/* Reparte total (centavos inteiros) entre as linhas na proporção de pesos (os centavos de cada linha), em centavos inteiros que somam o total:
   cada linha fica com a sua parte arredondada, e os centavos que sobram (ou passam) do arredondamento ficam com a linha de maior peso (no
   empate, a que vem antes), como o frete das compras (comFreteDividido); nenhuma linha fica negativa. Sem peso nenhum, em partes iguais.
   Ex.: o total do orçamento, já com o desconto, repartido entre os itens do pedido (comItensParaVenda). */
function repartirCentavos(pesos, total) {
  const ps = (pesos || []).map(p => Math.max(0, Math.round(num(p)))), s0 = ps.reduce((s, p) => s + p, 0), alvo = Math.round(num(total));
  if (!ps.length) return [];
  const partes = ps.map(p => redondo(s0 > 0 ? alvo * p / s0 : alvo / ps.length));
  const quem = ps.map((p, k) => k).filter(k => !(s0 > 0) || ps[k] > 0).sort((a, b) => (ps[b] - ps[a]) || a - b);
  let sobra = alvo - partes.reduce((s, c) => s + c, 0);
  if (sobra > 0) partes[quem[0]] += sobra;
  while (sobra < 0) {                                                             // passou: tira 1 centavo de cada, sem ficar negativa
    let tirou = false;
    for (const k of quem) if (sobra < 0 && partes[k] > 0) { partes[k]--; sobra++; tirou = true; }
    if (!tirou) break;
  }
  return partes;
}
/* A conta de uma peça sob encomenda, guardada no item do orçamento (a calculadora do orçamento): { materiais: [{ filamentoId, pesoG }],
   horas, maoObra: [{ etapa, pessoaId, minutos }], insumos: [{ insumoId, qtd }], extras (outros custos), custo (de UMA peça, no dia da conta:
   o custoProduto de então, inteiro: com 4 casas, 9,154993 virava 9,155 e o orçamento mostrava R$ 9,16 onde a calculadora mostrou R$ 9,15)
   e em (o dia) }, tudo de uma peça. Serve para abrir a calculadora de novo com a mesma conta e para o custo do pedido. Aceita o objeto ou o
   texto JSON (a coluna escondida da linha). Devolve a conta limpa, ou null: item sem conta (ou com uma conta torta, ou sem filamento) é item
   avulso comum. A mesma conta limpa de novo dá a mesma conta, com as chaves sempre na mesma ordem (o texto da coluna escondida não muda
   quando o banco devolve as chaves em outra ordem, como o jsonb do Postgres). */
function contaDoItem(c) {
  if (typeof c === 'string') { if (!c.trim()) return null; try { c = JSON.parse(c); } catch (e) { return null; } }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const lista = (v, f) => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object' && !Array.isArray(x)).map(f);
  const cod = v => (ID_OK.test(String(v ?? '')) ? String(v) : ''), pos = v => Math.max(0, num(v));
  const materiais = lista(c.materiais, m => ({ filamentoId: cod(m.filamentoId), pesoG: pos(m.pesoG) })).filter(m => m.filamentoId && m.pesoG > 0);
  if (!materiais.length) return null;
  return {
    materiais, horas: pos(c.horas),
    maoObra: lista(c.maoObra, l => ({ etapa: String(l.etapa ?? '').slice(0, 80), pessoaId: cod(l.pessoaId), minutos: pos(l.minutos) })).filter(l => l.minutos > 0),
    insumos: lista(c.insumos, x => ({ insumoId: cod(x.insumoId), qtd: pos(x.qtd) })).filter(x => x.insumoId && x.qtd > 0),
    extras: pos(c.extras), custo: pos(c.custo), em: EH_DATA.test(String(c.em ?? '')) ? String(c.em).slice(0, 10) : '',
  };
}
/* O canal da venda direta (o de código "direta", quando existe), para o preço da peça sob encomenda; sem ele, nenhuma taxa e a margem geral. */
const canalDireto = () => byId('canais', 'direta') || SEM_CANAL;
/* O preço por peça da venda direta pela fórmula de sempre (precoNoCanal: margem sobre o preço), com o preço sugerido já em centavos exatos
   (sugeridoCentavo). preco: o valor por peça (sem ele, só a sugestão). */
function precoVendaDireta(peca, custo, preco) {
  const x = precoNoCanal(peca, canalDireto(), preco, custo);
  return { ...x, sugeridoCentavo: arredCentavo(x.sugerido) };
}
const proximoNumeroOrcamento = () => S.orcamentos.reduce((m, o) => Math.max(m, num(o.numero)), 0) + 1;
function historicoCliente(id) {
  const vendas = S.vendas.filter(v => v.clienteId === id).sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const orcamentos = S.orcamentos.filter(o => o.clienteId === id).sort((a, b) => num(b.numero) - num(a.numero));
  const ordens = S.ordens.filter(o => o.clienteId === id).sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const aReceber = soma(S.contas.filter(c => c.tipo === 'receber' && c.clienteId === id && !c.pagoEm), 'valor');
  return { vendas, orcamentos, ordens, aReceber, total: soma(vendas, 'bruto'), pecas: soma(vendas, 'qtd'), ultima: vendas[0] ? vendas[0].data : '' };
}

/* ---------- Os valores da Configuração que entram no custo ----------
   O custo de cada peça (custoProduto) usa estes números. Enquanto ninguém marca "Conferi os valores do custo" na Configuração
   (config.custoConferido), o sistema lembra de conferir; e, enquanto eles ainda são os de fábrica (CONFIG_PADRAO), diz que são os de exemplo.
   Mudar um valor depois não desmarca. Nada disto muda a conta do custo: só ajuda a pôr os números certos. */
const CAMPOS_CUSTO = ['kwh', 'potencia', 'valorImpressora', 'vidaUtil', 'manutencaoHora', 'maoObraHora', 'custosFixos', 'horasMes'];
const custoAConferir = () => !S.config.custoConferido;
const custoDeExemplo = () => CAMPOS_CUSTO.every(k => num(S.config[k]) === num(CONFIG_PADRAO[k]));
/* Horas de impressão das ordens impressas nos últimos 30 dias (a sugestão para "Horas de impressão por mês"). */
function horasImpressas30() {
  const lim = addDias(hoje(), -30);
  return soma(S.ordens.filter(o => ORDEM_IMPRESSA(o) && String(dataImpressao(o)).slice(0, 10) >= lim), 'horasTotal');
}
/* Há quantos dias foi impressa a primeira ordem do sistema (0 sem nenhuma, ou se foi hoje). Com menos de 30 dias, as horas dos últimos 30 dias
   não são as de um mês inteiro: o quadro da Configuração não as propõe como horas por mês (3 dias com 4 h viravam "4 h por mês", e os gastos
   fixos por hora iam de R$ 1,50 para R$ 75,00). */
function diasDeImpressao() {
  const datas = S.ordens.filter(ORDEM_IMPRESSA).map(o => String(dataImpressao(o)).slice(0, 10)).filter(d => EH_DATA.test(d)).sort();
  return datas.length ? Math.max(0, Math.round((new Date(hoje() + 'T12:00:00') - new Date(datas[0] + 'T12:00:00')) / 864e5)) : 0;
}

/* ---------- Avisos ---------- */
/* Lista do que precisa de atenção: [{ tipo: 'bad' | 'warn', texto, pg, k, id }]. k: o tipo do aviso e id: o registro dele (o
   Painel põe em cada linha o botão que resolve): 'atrasada', 'hoje', 'estoura' (ordens), 'manut-vencida', 'manut-proxima'
   (itens de manutenção), 'filamento', 'insumo', 'negativo' e 'minimo' (produtos), 'semordem' (o pedido com peça escrita sem ordem),
   'conta-vencida', 'conta-hoje', 'receber' (contas), 'aliquota' e 'custo' (os valores do custo ainda não conferidos). */
function alertas() {
  return memo('alertas' + new Date().toISOString().slice(0, 13), () => {   // refaz a cada hora, pois depende do relógio
    const a = [], c = S.config;
    S.ordens.filter(ORDEM_ABERTA).forEach(o => {
      const st = statusPrazo(o), nome = (byId('produtos', o.produtoId) || {}).nome || 'Produto excluído';
      if (st === 'atrasada') a.push({ tipo: 'bad', texto: `Atrasada: ${num(o.qtd)}× ${nome} (prazo ${dataBR(o.prazo)})`, pg: 'producao', k: 'atrasada', id: o.id });
      else if (st === 'hoje') a.push({ tipo: 'warn', texto: `Vence hoje: ${num(o.qtd)}× ${nome}`, pg: 'producao', k: 'hoje', id: o.id });
    });
    filaProducao().forEach(x => { if (x.estouraPrazo && x.prazo === 'ok') a.push({ tipo: 'warn', texto: `Pela fila, ${num(x.o.qtd)}× ${x.p ? x.p.nome : 'produto'} termina depois do prazo (${dataBR(x.o.prazo)})`, pg: 'producao', k: 'estoura', id: x.o.id }); });
    S.manutItens.forEach(i => {
      const s = statusManutencao(i);
      if (s.estado === 'vencida') a.push({ tipo: 'bad', texto: `Manutenção vencida: ${i.nome} (${nf(s.usadoH)} h de ${nf(i.intervaloH)} h)`, pg: 'manutencao', k: 'manut-vencida', id: i.id });
      else if (s.estado === 'proxima') a.push({ tipo: 'warn', texto: `Manutenção próxima: ${i.nome} (faltam ${nf(s.faltaH)} h)`, pg: 'manutencao', k: 'manut-proxima', id: i.id });
    });
    S.filamentos.forEach(f => { if (num(f.estoqueG) <= num(c.alertaEstoque)) a.push({ tipo: num(f.estoqueG) <= 0 ? 'bad' : 'warn', texto: `Filamento acabando: ${f.nome} (${gramas(f.estoqueG)})`, pg: 'filamentos', k: 'filamento', id: f.id }); });
    S.insumos.forEach(i => { if (num(i.minimo) > 0 && num(i.estoque) <= num(i.minimo)) a.push({ tipo: num(i.estoque) <= 0 ? 'bad' : 'warn', texto: `Insumo acabando: ${i.nome} (${nf(i.estoque, 2)} ${i.unidade || 'un'})`, pg: 'insumos', k: 'insumo', id: i.id }); });
    // estoque negativo: menos a peça escrita (o estoque dela fica negativo até a ordem do pedido terminar: o aviso dela é o "sem ordem", abaixo) e
    // menos o que já está em produção (as ordens abertas do produto, as de um pedido e as outras, cobrem as peças vendidas sem ter: faltaNoEstoque).
    // O Painel põe o botão Produzir (a Nova ordem com o que falta)
    S.produtos.forEach(p => { if (!ehPecaEscrita(p) && num(p.estoque) < 0 && faltaNoEstoque(p) > 0) a.push({ tipo: 'bad', texto: `Estoque negativo: ${p.nome} (${num(p.estoque)})`, pg: 'vendas', k: 'negativo', id: p.id }); });
    // pedido com peça escrita sem ordem e sem peça pronta (a ordem foi excluída, ou ficou com menos peças): o Painel põe o botão Produzir
    S.vendas.forEach(v => {
      if (!(v.itens || []).some(i => i && ehPecaEscrita(byId('produtos', i.produtoId)))) return;
      const falta = pecasEscritasSemOrdem(v);
      if (falta.length) a.push({ tipo: 'bad', texto: `Pedido nº ${v.numero} sem ordem: ${falta.map(x => nf(x.qtd) + '× ' + x.p.nome).join(', ')}`, pg: 'vendas', k: 'semordem', id: v.id });
    });
    sugestoesProducao().forEach(s => a.push({ tipo: 'warn', texto: `Abaixo do mínimo: ${s.p.nome} (${nf(s.estoque)} de ${nf(s.minimo)}) — produzir ${nf(s.falta)}`, pg: 'producao', k: 'minimo', id: s.p.id }));
    S.contas.forEach(x => {
      if (x.pagoEm) return;
      const st = situacaoConta(x), desc = x.descricao || 'Conta';
      if (x.tipo === 'pagar') {
        if (st === 'vencida') a.push({ tipo: 'bad', texto: `Conta vencida: ${desc} (${brl(x.valor)}, venceu ${dataBR(x.vencimento)})`, pg: 'contas', k: 'conta-vencida', id: x.id });
        else if (st === 'hoje') a.push({ tipo: 'warn', texto: `Conta vence hoje: ${desc} (${brl(x.valor)})`, pg: 'contas', k: 'conta-hoje', id: x.id });
      } else if (st === 'vencida') a.push({ tipo: 'warn', texto: `A receber atrasado: ${desc} (${brl(x.valor)}, desde ${dataBR(x.vencimento)})`, pg: 'contas', k: 'receber', id: x.id });
    });
    if (!c.impostoConfirmado) a.push({ tipo: 'warn', texto: `Confirme com o contador a alíquota do Simples (hoje ${pct(c.imposto)})`, pg: 'config', k: 'aliquota', id: '' });
    if (custoAConferir()) a.push({ tipo: 'warn', texto: custoDeExemplo() ? 'Confira os valores do custo: ainda são os de exemplo do sistema' : 'Confira os valores do custo na Configuração', pg: 'config', k: 'custo', id: '' });
    return a;
  });
}
/* Quantos avisos graves por tela, para a bolinha do menu. */
function contagemAvisos() {
  const n = {};
  alertas().forEach(a => { if (a.tipo === 'bad') n[a.pg] = (n[a.pg] || 0) + 1; });
  return n;
}
