'use strict';
/* Nexos — telas de Operação: Painel, Produção, Falhas e Manutenção.
   Tudo que é global neste arquivo começa com "op". Outros arquivos podem chamar
   opNovaOrdem(produtoId, clienteId, qtd) e opNovaFalha(produtoId, filamentoId).
   As contas ficam em calc.js; aqui só se monta a tela e se chama a regra certa. */

/* ---------- Ajudantes desta área ---------- */
/* opPl(3, 'peça', 'peças') devolve "3 peças". */
const opPl = (n, um, varios) => nf(n) + ' ' + (Math.round(num(n)) === 1 ? um : varios);
/* Botão pequeno de linha. O id vai em data-id e é lido com this.dataset: nunca entra no código do onclick.
   dica: texto que aparece ao parar o mouse em cima. */
const opBtn = (rotulo, fn, id, cls = 'ghost', dica = '') =>
  `<button type="button" class="btn ${cls} sm" data-id="${esc(id)}"${dica ? ` title="${esc(dica)}"` : ''} onclick="${fn}(this.dataset.id)">${rotulo}</button>`;
const opBtnNovaOrdem = '<button type="button" class="btn" onclick="opNovaOrdem()">+ Nova ordem</button>';
const opCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/* Mais recentes primeiro pelo campo de data; no empate, o que foi lançado por último. */
const opRecentes = (lista, campoData = 'data') => (lista || []).slice().sort((a, b) =>
  opCmp(String(b[campoData] || ''), String(a[campoData] || '')) || opCmp(String(b.criadoEm || ''), String(a.criadoEm || '')));
const opPorNome = lista => (lista || []).slice().sort((a, b) =>
  String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' }));
const opProduto = id => nomeDe('produtos', id, 'Produto excluído');                   // HTML, já com esc()
const opProdutoTxt = id => (byId('produtos', id) || {}).nome || 'Produto excluído';   // texto puro, para toast e confirmar
const opOrdemTxt = o => num(o.qtd) + '× ' + opProdutoTxt(o.produtoId);
/* Data e hora em palavras: "hoje às 18:09", "amanhã às 08:30", "ontem às 22:10" ou "qua, 25/11 12:33". */
function opQuandoHora(d) {
  d = new Date(d);
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }), dia = dataLocal(d);
  return dia === hoje() ? 'hoje às ' + hm : dia === addDias(hoje(), 1) ? 'amanhã às ' + hm : dia === addDias(hoje(), -1) ? 'ontem às ' + hm : dataHora(d);
}
const opQuandoCurto = d => opQuandoHora(d).replace(' às ', ' ');
/* Dia de um prazo: "hoje", "amanhã", "ontem" ou "25/11". */
const opDia = iso => (!iso ? '' : iso === hoje() ? 'hoje' : iso === addDias(hoje(), 1) ? 'amanhã' : iso === addDias(hoje(), -1) ? 'ontem' : dataCurta(iso));
/* Há quanto tempo: "agora", "há 5 min", "há 2 h" ou "há 3 dias". */
function opHa(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return !iso || isNaN(m) ? '' : m < 1 ? 'agora' : m < 60 ? 'há ' + m + ' min' : m < 1440 ? 'há ' + Math.floor(m / 60) + ' h' : 'há ' + opPl(Math.floor(m / 1440), 'dia', 'dias');
}
/* A marca de quem fez, pequena, onde o registro aparece: "iniciada por Elis, 14h10" ('' sem marca: sem pessoa ligada ao acesso de quem
   fez, ou registro antigo). A hora: "14h10" (hoje), "ontem 22h10" ou "25/11 14h10". */
function opHoraMarca(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const h = d.getHours() + 'h' + String(d.getMinutes()).padStart(2, '0'), dia = dataLocal(d);
  return dia === hoje() ? h : dia === addDias(hoje(), -1) ? 'ontem ' + h : dataCurta(dia) + ' ' + h;
}
const opMarca = (rot, m, em) => { const n = nomeDaMarca(m, em); return n ? `${rot} por ${esc(n)}, ${opHoraMarca(em)}` : ''; };
/* Redesenha a tela mantendo a rolagem lateral das tabelas (no celular os botões ficam no fim da linha). */
function opRender() {
  const pos = [];
  $$('#main .panel[id] .scroll').forEach(s => { if (s.scrollLeft) pos.push([s.closest('.panel').id, s.scrollLeft]); });
  render();
  pos.forEach(([id, x]) => { const p = document.getElementById(id), s = p && $('.scroll', p); if (s) s.scrollLeft = x; });
}
/* Prazo de uma ordem da fila com o selo do que preocupa. x é um item de filaProducao(). */
function opPrazo(x) {
  if (!x.o.prazo) return '<span class="muted">—</span>';
  const s = x.prazo === 'atrasada' ? selo('Atrasada', 'bad')
    : x.prazo === 'hoje' ? selo('Vence hoje', 'warn')
      : x.estouraPrazo ? selo('Passa do prazo', 'warn') : '';
  return `<span class="nowrap">${esc(dataBR(x.o.prazo))}</span>${s ? ' ' + s : ''}`;
}
/* Coluna de nome nas tabelas: no celular a tabela rola de lado, e o nome não fica espremido palavra por palavra. */
const opColNome = ' style="min-width:160px"';
// sem produto no catálogo a Nova ordem também abre (com "Outra peça (escrever)"), desde a versão 27
const opVazioFila = () => vazio('Nenhuma ordem na fila. Crie uma ordem para a impressora começar a trabalhar.', opBtnNovaOrdem);
/* Criar ordem de uma sugestão pela janela de sempre, já com a quantidade (no Buscar ou fazer: Produzir um produto abaixo do mínimo),
   e a ordem ganha código fixo (codigoSugestao): os dois aparelhos que criarem a ordem da mesma sugestão não criam duas. cod: o código
   como estava na tela quando o botão foi desenhado (se a ordem do outro aparelho chegou com a tela parada embaixo do mouse, a janela
   pergunta antes de criar outra). As listas do Painel e da Produção criam em 1 clique, com Desfazer (opCriarDaSugestao). */
function opCriarSugerida(id, qtd, cod) { opFormOrdem(null, id, '', num(qtd), cod || true); }
/* "Criar ordem" na lista do Painel (e o "+N" da faixa Produzir, na Produção): um clique cria a ordem da sugestão, com Desfazer. O código fixo (cod, o da sugestão como
   estava na tela) faz os dois aparelhos não criarem duas: se a ordem dela (ou uma ordem igual, feita à mão) já chegou do outro
   aparelho com a tela parada, a pergunta de ordem igual aparece antes, como na janela de sempre; se as duas saírem juntas, o
   banco grava a primeira e a outra volta com aviso. A sugestão é conferida de novo na hora: só cria se o produto ainda estiver
   abaixo do mínimo, com a quantidade de agora. */
function opCriarDaSugestao(id, qtd, cod) {
  const p = byId('produtos', id), q = Math.max(1, Math.round(num(qtd)));
  if (!p) return render();
  const codigo = codigoDaSugestao(id, cod), ja = byId('ordens', codigo);
  const criar = (idNovo, quantas) => {
    const marca = marcaDesfazer(), n = novaOrdem({ id: idNovo, produtoId: id, qtd: quantas });
    opRender();
    // com a fila pela data de entrega, o lugar de verdade (a ordem da sugestão não tem data: fica entre as sem data, no fim)
    avisoDesfazer('Ordem criada: ' + opOrdemTxt(n) + '. Ela entrou ' + (filaPelaEntrega() ? opLugarTxt(n.id) || 'no fim da fila' : 'no fim da fila') + '.', marca, () => {
      const a = byId('ordens', n.id);
      if (!a || a.status !== 'fila') return opJaMudou();
      excluirOrdem(a);
      opRender();
      toast('Desfeito: a ordem saiu da fila.');
    });
  };
  const igual = ja || ordemIgualRecente({ produtoId: id, qtd: q, clienteId: '' });
  if (igual) return opPerguntarIgual(igual, () => criar(ja ? codigoSugestao(id) : codigo, q));
  const s = sugestoesProducao().find(x => x.p.id === id);
  if (!s) { opRender(); return toast(`${p.nome} já não está abaixo do estoque mínimo (outra ordem entrou ou o estoque mudou). Nada foi criado.`, 'warn'); }
  criar(codigo, s.falta);
}
/* "Produzir" do aviso de estoque negativo (no Painel, versão 27): as ordens do que falta (faltaNoEstoque: o estoque negativo que as ordens abertas
   ainda não cobrem), ligadas aos pedidos que esperam a peça (pecasParaProduzir; a entrega mais cedo primeiro), cada uma com a entrega e o cliente do
   pedido e o código fixo 'pv-', como o Produzir dos detalhes do pedido, numa gravação só e com Desfazer. Sem pedido esperando (o estoque foi acertado
   à mão para menos de zero), a Nova ordem já com o produto e a quantidade. */
function opProduzirFalta(id) {
  const p = byId('produtos', id);
  if (!p || ehPecaEscrita(p)) return render();
  let falta = faltaNoEstoque(p);
  if (!(falta > 0)) { opRender(); return toast(`${p.nome}: as ordens abertas já cobrem o estoque negativo. Nada foi criado.`); }
  const dia = v => prazoDaFila({ prazo: v.entrega }) || '9999-12-31';
  const pedidos = S.vendas.map(v => ({ v, x: pecasParaProduzir(v).find(y => y.p.id === id) })).filter(y => y.x)
    .sort((a, b) => dia(a.v).localeCompare(dia(b.v)) || String(a.v.data || '').localeCompare(String(b.v.data || '')) || num(a.v.numero) - num(b.v.numero));
  if (!pedidos.length) return opNovaOrdem(id, '', Math.ceil(falta));
  const marca = marcaDesfazer(), ids = [], nums = [];
  pedidos.forEach((y, i) => {
    if (!(falta > 0)) return;
    const q = Math.ceil((i === pedidos.length - 1 ? falta : Math.min(y.x.qtd, falta)) - 1e-9), v = y.v;   // o que sobra fica com o último
    ids.push(novaOrdem({ id: codigoLivre('ordens', codigoDoPedido('pv-', v.id, '')), produtoId: id, qtd: q, prazo: prazoDaFila({ prazo: v.entrega }),
      clienteId: byId('clientes', v.clienteId) ? v.clienteId : '', vendaId: v.id }).id);
    nums.push(comTituloPedido(v).replace(/^Pedido /, ''));
    falta -= q;
  });
  opRender();
  const quem = nums.length === 1 ? 'o pedido ' + nums[0] : 'os pedidos ' + nums.slice(0, -1).join(', ') + ' e ' + nums[nums.length - 1];
  avisoDesfazer(`${ids.length === 1 ? 'Ordem criada' : nf(ids.length) + ' ordens criadas'} para ${quem}: ${comOndeNaFila(ids)}.`, marca, () => {
    const os = ids.map(x => byId('ordens', x)).filter(Boolean);
    if (os.length !== ids.length || os.some(o => o.status !== 'fila')) return opJaMudou();
    os.forEach(o => excluirOrdem(o));
    opRender();
    toast(os.length === 1 ? 'Desfeito: a ordem saiu da fila.' : 'Desfeito: as ordens saíram da fila.');
  });
}
/* "Produzir" do aviso "Pedido nº X sem ordem" (no Painel): as ordens do que o pedido ainda precisa (o Produzir dos detalhes do pedido, sem abrir os
   detalhes). */
function opProduzirPedido(id) { if (typeof comProduzirPedido === 'function') comProduzirPedido(id, true); }

/* ---------- Agora na impressora: Próxima > Na impressora > Em acabamento ----------
   Um bloco igual no Painel e na Produção, no caminho da peça. O botão vermelho diz o que vai acontecer. As contas são as de
   sempre (filaProducao, materialDaFila em calc.js); aqui só se monta o bloco. Os botões op-acao esperam 1 s quando quem mudou
   a tela foi o outro aparelho (ver "A tela mudou pelo outro aparelho", no fim deste arquivo). */
const opIc = {
  mais: '<g fill="currentColor" stroke="none"><circle cx="4.5" cy="12" r="2.1"/><circle cx="12" cy="12" r="2.1"/><circle cx="19.5" cy="12" r="2.1"/></g>',
  ok: '<path d="M4.5 12.5l5 5L20 6.5"/>', aviso: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/>', modelo: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  // os ícones das linhas da fila e das concluídas (Produção)
  frente: '<path d="M5 4h14M12 20V9M6.5 14 12 8.5 17.5 14"/>', subir: '<path d="M12 19V6M6 11.5 12 5.5l6 6"/>', descer: '<path d="M12 5v13M6 12.5l6 6 6-6"/>',
  editar: '<path d="M4 20h4L19 9l-4-4L4 16z"/>', excluir: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', reabrir: '<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v5"/>',
};
const opSvg = k => `<svg class="op-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${opIc[k] || ''}</svg>`;
let opAcabTodos = false;                 // Produção: "Mostrar as outras" no Em acabamento (vale até recarregar)
/* O que falta da impressão, pela previsão (só mostra: a conta da fila é a de sempre). */
function opAndamento(x) {
  const ini = Date.parse(x.o.inicio), tot = x.horas * 36e5, agora = Date.now();
  if (!(tot > 0) || !isFinite(ini)) return { semConta: true, pct: 0, falta: 0, passou: 0, prev: null };
  const prev = ini + tot;
  return { semConta: false, pct: Math.min(100, Math.max(0, (agora - ini) / tot * 100)), falta: Math.max(0, prev - agora), passou: Math.max(0, agora - prev), prev: new Date(prev) };
}
function opFoto(p, cls = '') {
  if (p && p.foto && p.foto.path) return `<img class="op-foto ${cls}" data-path="${esc(p.foto.path)}" alt="">`;
  const f = p && (p.materiais || []).map(m => byId('filamentos', m.filamentoId)).find(Boolean);
  return `<span class="op-foto vazia ${cls}" style="--c:${corSegura(f && f.cor)}">${icone('producao')}</span>`;
}
/* A peça aparece de baixo para cima, como sai da impressora: a parte já feita fica acesa. */
function opFotoViva(p, parte) {
  const f = p && (p.materiais || []).map(m => byId('filamentos', m.filamentoId)).find(Boolean);
  const miolo = p && p.foto && p.foto.path ? `<img data-path="${esc(p.foto.path)}" alt=""><img class="acesa" data-path="${esc(p.foto.path)}" alt="">`
    : `<span class="op-cubo" style="color:${corSegura(f && f.cor)}">${icone('producao')}</span>`;
  return `<div class="op-viva" style="--p:${Math.max(0, Math.min(100, parte)).toFixed(1)}%" aria-hidden="true">${miolo}${parte > 0 && parte < 100 ? '<i></i>' : ''}</div>`;
}
const opTemModelo = p => !!(p && p.arquivo && p.arquivo.path);
/* Botão do bloco e das listas do Painel (espera 1 s quando a tela mudou pelo outro aparelho). */
const opBtnAcao = (rotulo, fn, id, cls = 'ghost', extra = '') =>
  `<button type="button" class="btn op-acao ${cls}" data-id="${esc(id)}" ${extra} onclick="${fn}(this.dataset.id)">${rotulo}</button>`;
const opBtnMais = (tipo, id, cls = '') => `<button type="button" class="op-ic${cls ? ' ' + cls : ''}" data-id="${esc(id)}" data-i="${tipo}" title="Mais opções" aria-label="Mais opções" onclick="opMais(this.dataset.id, this.dataset.i)">${opSvg('mais')}</button>`;
const opFaltaFil = r => (r ? r.fils.filter(x => x.falta) : []);
/* Um filamento da ordem: o peso e um visto, ou "falta 15 g" (já descontando o que as ordens da frente vão gastar). O ponto da
   cor fica junto do nome (na fila estreita, o peso e o "falta" é que descem para a linha de baixo). Filamento excluído do
   cadastro: sem o visto (a conclusão não baixaria nada dele), como a prévia da ordem. */
const opFio = x => `<span class="op-fio${!x.f ? ' sem' : x.falta ? ' falta' : ''}"><span class="n">${x.f ? cor(x.f.cor) : '<span class="dot"></span>'}${x.f ? esc(x.f.nome) : 'Filamento excluído'}</span> <b>${gramas(x.g)}</b> ${!x.f ? '<em>confira o cadastro</em>' : x.f.medio ? '<em>escolha o filamento no produto</em>' : x.falta ? `<em>falta ${gramas(x.falta)}</em>` : opSvg('ok')}</span>`;
const opFioIns = x => `<span class="op-fio leve"><span class="n">${esc(x.i.nome)}</span> <b>falta ${nf(x.falta, 2)} ${esc(x.i.unidade || 'un')}</b></span>`;
function opFios(r) {
  const ins = r ? r.ins.filter(x => x.falta) : [];
  return r && (r.fils.length || ins.length) ? `<div class="op-fios">${r.fils.map(opFio).join('')}${ins.map(opFioIns).join('')}</div>` : '';
}
/* O pedido da ordem e o cliente, em texto: "pedido nº 12 · Elis" (o pedido pela ligação, ordens.vendaId: o número que o banco der; o cliente
   cadastrado da ordem, ou o nome escrito no pedido). '' sem os dois. A ordem de um orçamento continua com a observação dela ("Orçamento nº 7"). */
const opPedidoTxt = v => comTituloPedido(v).replace(/^Pedido/, 'pedido');
function opPedidoCliente(o) {
  const v = o.vendaId ? byId('vendas', o.vendaId) : null, c = byId('clientes', o.clienteId), cli = c ? c.nome : v ? nomeClienteVenda(v) : '';
  return [v ? opPedidoTxt(v) : '', cli].filter(Boolean).join(' · ');
}
/* O que acompanha o nome da ordem: o pedido dela e o cliente (opPedidoCliente) e a observação. HTML, já com esc(). */
const opSubOrdem = o => [esc(opPedidoCliente(o)), esc(o.obs)].filter(Boolean).join(' · ');
/* A ordem de um pedido que ficou pronta: "Pronta: 2× Troféu para Elis (pedido nº 12)." ('' sem pedido). */
function opProntaTxt(o) {
  const v = vendaDaOrdem(o), c = byId('clientes', o.clienteId), cli = c ? c.nome : v ? nomeClienteVenda(v) : '';
  return v ? `Pronta: ${opOrdemTxt(o)}${cli ? ' para ' + cli : ''} (${opPedidoTxt(v)}).` : '';
}
/* A peça escrita sem o tempo de impressão: a ordem mostra "sem tempo" (o Concluir pede o tempo e o filamento: opPedirConta). */
const opSemTempo = p => ehPecaEscrita(p) && !(num(p.horas) > 0);
const OP_SEM_TEMPO = '<span class="op-sem-tempo">sem tempo</span>';
const opSeloPrazo = x => (x.prazo === 'atrasada' ? selo('Atrasada', 'bad') : x.prazo === 'hoje' ? selo('Vence hoje', 'warn') : x.estouraPrazo ? selo('Passa do prazo', 'warn') : '');
/* A fila pela data de entrega (filaPelaEntrega, em calc.js): a ordem urgente ("Passar na frente", ou a que já tinha começado e voltou para a
   fila) leva o selo "Urgente" na linha da fila, no cartão do celular e na Próxima. Desligada a fila pela data, nada (a fila de sempre). */
const opSeloUrgente = o => (filaPelaEntrega() && urgenteNaFila(o) ? selo('Urgente', 'bad') : '');
/* A dica da seta que não troca (a vizinha é de outra data): a de subir manda passar na frente (só a que não é urgente tem a seta de subir apagada:
   a urgente tem em cima outra urgente, ou nenhuma); a de descer diz o que faz a ordem ir para trás: mudar a data, ou, na urgente, tirar a urgência. */
const OP_DICA_FAIXA = 'A fila segue a data de entrega. Para furar a fila, use Passar na frente.';
const OP_DICA_DESCER = 'A fila segue a data de entrega. Para ir para trás, mude a data em Editar a ordem.';
const OP_DICA_URGENTE = 'A fila segue a data de entrega. Para voltar ao lugar da data, use Tirar a urgência.';
const opDicaFaixa = (o, dir) => (dir < 0 ? OP_DICA_FAIXA : urgenteNaFila(o) ? OP_DICA_URGENTE : OP_DICA_DESCER);
/* O lugar da ordem na fila, em palavras: "no fim da fila" (a última, também quando é a única), "na frente da fila" ou "em 3º lugar na fila"
   ('' fora da fila). */
function opLugarTxt(id) {
  const naFila = filaProducao().filter(x => x.o.status === 'fila'), i = naFila.findIndex(x => x.o.id === id);
  return i < 0 ? '' : i === naFila.length - 1 ? 'no fim da fila' : !i ? 'na frente da fila' : `em ${i + 1}º lugar na fila`;
}
/* O mesmo, curto, para o aviso de 2 linhas: "no fim da fila", "é a próxima", "em 3º lugar" ou "na fila". */
function opLugarCurto(id) {
  const naFila = filaProducao().filter(x => x.o.status === 'fila'), i = naFila.findIndex(x => x.o.id === id);
  return i < 0 ? 'na fila' : i === naFila.length - 1 ? 'no fim da fila' : !i ? 'é a próxima' : `em ${i + 1}º lugar`;
}
const opLinhaSub = (sub, x) => (sub || x.o.prazo ? `<div class="op-sub op-linha-sub"><span>${[sub, x.o.prazo ? 'prazo ' + esc(opDia(x.o.prazo)) : ''].filter(Boolean).join(' · ')}</span>${x.o.prazo ? opSeloPrazo(x) : ''}</div>` : '');
const opSeloFalhou = o => { const n = falhasDaOrdem(o); return n > 0 ? selo('Falhou ' + (n === 1 ? '1 vez' : nf(n) + ' vezes'), 'warn') : ''; };
const opDestino = (p, q) => (!p ? 'o produto foi excluído' : p.acabamento ? (num(q) === 1 ? 'vai para o acabamento' : 'vão para o acabamento')
  : (num(q) === 1 ? '1 peça entra no estoque' : nf(q) + ' peças entram no estoque'));
/* O que o Concluir faz (no botão): a peça escrita sem o tempo ou o filamento pede os dois antes (opPedirConta). */
const opDestinoConcluir = (p, q) => (pecaSemConta(p) ? 'pede o tempo e o filamento' : opDestino(p, q));
const opNomeOrdem = (o, cls = '') => `<button type="button" class="op-nome${cls}" data-id="${esc(o.id)}" onclick="opEditarOrdem(this.dataset.id)" title="Editar a ordem">${nf(o.qtd)}× ${opProduto(o.produtoId)}</button>`;
/* Falta filamento: Comprei (a janela de compra de hoje, já com aquele filamento) e Escolher outra (outra ordem da fila passa
   para a frente). */
const opAlertaFalta = (quem, falta) => `<div class="op-alerta">${opSvg('aviso')}<div>${quem} precisa de mais ${falta.map(f => `<b>${gramas(f.falta)} de ${esc(f.f.nome)}</b>`).join(' e ')}.</div>
  <span class="op-alerta-b"><button type="button" class="btn ghost sm" data-id="${esc(falta[0].id)}" onclick="cadNovaCompra(this.dataset.id)">Comprei</button><button type="button" class="btn ghost sm" onclick="opEscolherOutra()">Escolher outra</button></span></div>`;
/* "Uma parte" (pronta ou com defeito), entre o Concluir e o Falhou da ordem que imprime, quando ela tem mais de uma peça. */
const opBtnParte = x => (x.p && num(x.o.qtd) > 1 ? opBtnAcao('Uma parte', 'opUmaParte', x.o.id, 'ghost', 'title="Saiu uma parte (pronta ou com defeito) e o resto continua"') : '');
function opTempo(a, x) {
  // a peça escrita sem tempo: o Concluir pede o tempo e o filamento (não há cadastro dela)
  if (a.semConta) return `<div class="op-tempo"><b>imprimindo</b> <span>${x.o.inicio ? 'iniciou ' + opQuandoHora(x.o.inicio) : ''}${x.horas > 0 ? '' : (x.o.inicio ? ' · ' : '') + (opSemTempo(x.p) ? 'sem tempo' : 'sem tempo no cadastro')}</span></div>`;
  if (a.passou) return `<div class="op-tempo passou"><b>passou ${horasFmt(a.passou / 36e5)}</b> <span>era ${opQuandoCurto(a.prev)}</span></div>`;
  return `<div class="op-tempo"><b>faltam ${horasFmt(Math.max(1 / 60, a.falta / 36e5))}</b> <span>termina ${opQuandoCurto(a.prev)}</span></div>`;
}
/* Com mais de uma impressora, cada cartão do bloco é uma impressora (k): o id do cartão da 1 continua op-imp (o do cartão da impressora
   única), o das outras é op-imp-2 e op-imp-3. Sem k: a impressora única, como sempre foi. */
const opIdImp = k => (!k || k === 1 ? 'op-imp' : 'op-imp-' + k);
/* Uma ordem imprimindo. Com a próxima e filamento para ela: "Concluir e iniciar a próxima"; senão, só Concluir. semAlerta: com mais de
   uma impressora, o aviso de que falta filamento para a próxima fica só no cartão da impressora que vai pegá-la. */
function opCardImpressora(x, prox, mat, k, semAlerta) {
  const a = opAndamento(x), o = x.o, p = x.p, faltaProx = prox ? opFaltaFil(mat.por.get(prox.o.id)) : [], segue = !!prox && !faltaProx.length;
  const principal = segue
    ? `<button type="button" class="btn op-btn op-acao" data-id="${esc(o.id)}" data-prox="${esc(prox.o.id)}" onclick="opConcluirEIniciar(this.dataset.id, this.dataset.prox)">Concluir e iniciar a próxima<small>${opDestinoConcluir(p, o.qtd)} · inicia ${nf(prox.o.qtd)}× ${opProduto(prox.o.produtoId)}</small></button>`
    : `<button type="button" class="btn op-btn op-acao" data-id="${esc(o.id)}" onclick="opConcluir(this.dataset.id)">Concluir<small>${opDestinoConcluir(p, o.qtd)}</small></button>`;
  const situacao = a.semConta ? selo('Imprimindo', 'info') : a.passou ? selo('Passou da hora', 'warn') : selo(Math.floor(a.pct) + '%', 'info');
  const marca = opMarca('iniciada', o.inicioPor, o.inicio);
  return `<article class="op-card foco" id="${opIdImp(k)}"><div class="op-top"><span class="op-rot">${k ? 'Impressora ' + k : 'Na impressora'}</span>${opSeloFalhou(o)}${situacao}${opBtnMais('imp', o.id)}</div>
    <div class="op-peca">${opFotoViva(p, a.semConta ? 100 : a.pct)}<div class="op-peca-t">${opNomeOrdem(o)}${opLinhaSub(opSubOrdem(o), x)}${marca ? `<div class="op-sub op-por">${marca}</div>` : ''}${opTempo(a, x)}
      ${a.semConta ? '' : medidor(a.pct, a.passou ? 'warn' : '')}${opFios(mat.por.get(o.id))}</div></div>
    <div class="op-acoes">${principal}<div class="op-sec">${segue ? opBtnAcao('Só concluir', 'opConcluir', o.id) : ''}${opBtnParte(x)}${opBtnAcao('Falhou', 'opFalhou', o.id)}</div>
      ${faltaProx.length && !semAlerta ? opAlertaFalta(`A próxima (${nf(prox.o.qtd)}× ${opProduto(prox.o.produtoId)})`, faltaProx) : ''}</div></article>`;
}
/* Duas (ou mais) imprimindo: cada uma com o seu Concluir e o seu Falhou. Com uma impressora, a previsão continua supondo uma. Com mais de
   uma (k), duas ordens na mesma impressora (os dois aparelhos iniciaram ao mesmo tempo) avisam e oferecem passar uma para a livre. */
function opCardVarias(imp, k) {
  const livre = k ? impressorasLivres()[0] : 0;
  const alerta = !k ? '' : `<div class="op-alerta op-dupla">${opSvg('aviso')}<div>${nf(imp.length)} ordens nesta impressora. ${livre ? `Passe uma para a impressora ${livre}.` : 'Uma delas não está imprimindo de verdade: volte-a para a fila pelo ⋯.'}</div></div>`;
  return `<article class="op-card foco" id="${opIdImp(k)}"><div class="op-top"><span class="op-rot">${k ? 'Impressora ' + k : 'Na impressora'}</span>${selo(nf(imp.length) + ' ordens imprimindo', k ? 'warn' : 'info')}</div>${alerta}<div class="op-var">${imp.map(x => {
    const a = opAndamento(x), o = x.o, marca = opMarca('iniciada', o.inicioPor, o.inicio);
    return `<div><div class="op-quem">${opFoto(x.p)}<div>${opNomeOrdem(o, ' menor')}<div class="op-sub">${a.semConta ? (o.inicio ? 'iniciou ' + opQuandoHora(o.inicio) : 'imprimindo') : a.passou ? 'já devia ter terminado' : 'termina ' + opQuandoHora(a.prev)}</div>${marca ? `<div class="op-sub op-por">${marca}</div>` : ''}</div>${opSeloFalhou(o)}${opBtnMais('imp', o.id)}</div>
      ${a.semConta ? '' : `<div class="op-tempo${a.passou ? ' passou' : ''}"><b>${a.passou ? 'passou ' + horasFmt(a.passou / 36e5) : 'faltam ' + horasFmt(Math.max(1 / 60, a.falta / 36e5))}</b></div>${medidor(a.pct, a.passou ? 'warn' : '')}`}
      <div class="op-sec">${opBtnAcao('Concluir', 'opConcluir', o.id, '')}${opBtnParte(x)}${opBtnAcao('Falhou', 'opFalhou', o.id)}</div>${livre ? `<div class="op-sec"><button type="button" class="btn op-acao ghost" data-id="${esc(o.id)}" data-imp="${livre}" onclick="opPassarImpressora(this.dataset.id, this.dataset.imp)">Passar para a impressora ${livre}</button></div>` : ''}</div>`;
  }).join('')}</div></article>`;
}
/* Nada imprimindo: a primeira da fila, pronta para iniciar (ou "Nenhuma ordem na fila"). Com mais de uma impressora (k), a impressora k
   está livre e o Iniciar inicia nela. */
function opCardLivre(prox, mat, k) {
  const rot = k ? `Impressora ${k} livre` : 'Impressora livre';
  if (!prox) {
    return `<article class="op-card foco" id="${opIdImp(k)}"><div class="op-top"><span class="op-rot">${rot}</span></div><div class="op-peca"><p class="op-vazio">${k ? 'Nada na fila para ela.' : 'Nenhuma ordem na fila.'}</p></div>
      <div class="op-acoes"><button type="button" class="btn op-btn" onclick="opNovaOrdem()">+ Nova ordem</button></div></article>`;
  }
  const o = prox.o, falta = faltaParaIniciar(o);
  const ultima = S.ordens.filter(x => !k || impressoraDe(x) === k).map(x => x.fimImpressaoEm || '').sort().pop(), parada = ultima && Date.now() - Date.parse(ultima) < 7 * 864e5 ? opHa(ultima) : '';
  const iniciar = k ? `data-imp="${k}" onclick="opIniciar(this.dataset.id, 0, this.dataset.imp)"` : 'onclick="opIniciar(this.dataset.id)"';
  return `<article class="op-card foco" id="${opIdImp(k)}"><div class="op-top"><span class="op-rot">${rot}</span>${opSeloUrgente(o)}${opSeloFalhou(o)}${opBtnMais('fila', o.id)}</div>
    <div class="op-peca">${opFotoViva(prox.p, 0)}<div class="op-peca-t">${opNomeOrdem(o)}${opLinhaSub(opSubOrdem(o), prox)}
      <div class="op-tempo"><b>${parada === 'agora' ? 'livre agora' : parada ? 'parada ' + parada : 'pronta para iniciar'}</b> <span>${opSemTempo(prox.p) ? 'sem tempo' : prox.p ? horasFmt(prox.horas) : ''}</span></div>${medidor(0)}${opFios(mat.por.get(o.id))}</div></div>
    <div class="op-acoes"><button type="button" class="btn op-btn op-acao" data-id="${esc(o.id)}" ${iniciar}>Iniciar<small>${opSemTempo(prox.p) ? 'sem tempo: o Concluir pede' : 'termina ' + opQuandoHora(Date.now() + prox.horas * 36e5)}${falta.length ? ' · falta filamento' : ''}</small></button>
      ${opTemModelo(prox.p) ? `<div class="op-sec"><button type="button" class="btn ghost" data-id="${esc(prox.p.id)}" onclick="opModelo(this.dataset.id)">${opSvg('modelo')}Modelo</button></div>` : ''}
      ${falta.length ? opAlertaFalta(`Esta ordem (${nf(o.qtd)}× ${opProduto(o.produtoId)})`, falta) : ''}</div></article>`;
}
function opCardProxima(x, resto, mat, livre, total, rotulo) {
  const rot = rotulo || (livre ? 'Depois dela' : 'Próxima');
  if (!x) return `<article class="op-card" id="op-prox"><div class="op-top"><span class="op-rot">${rot}</span></div><p class="op-vazio">Nada na fila depois ${rot === 'Depois delas' ? 'destas' : 'desta'}.</p><div class="op-acoes fim"><button type="button" class="btn ghost" onclick="opNovaOrdem()">+ Nova ordem</button></div></article>`;
  const o = x.o, sub = opSubOrdem(o);
  const marca = y => { const f = opFaltaFil(mat.por.get(y.o.id))[0]; return f ? `<em class="neg">falta ${gramas(f.falta)}</em>` : y.prazo === 'atrasada' ? '<em class="neg">atrasada</em>' : y.prazo === 'hoje' ? '<em class="aviso">vence hoje</em>' : ''; };
  const ver = `<a class="op-ver" href="#producao">Ver a fila (${nf(total)})</a>`;
  const depois = resto.length ? `<ol class="op-depois">${resto.slice(0, 2).map(y => `<li><span>${nf(y.o.qtd)}× ${opProduto(y.o.produtoId)}</span>${marca(y)}</li>`).join('')}<li>${ver}</li></ol>` : '';
  // Trocar: outra ordem da fila passa para a frente (Qual vem agora?), sem procurar na fila nem subir de uma em uma. Ele abre a
  // escolha com a fila de agora, então não precisa esperar 1 s quando o outro aparelho muda a fila
  const trocar = resto.length || livre ? '<button type="button" class="btn ghost sm" onclick="opEscolherOutra()">Trocar</button>' : '';
  return `<article class="op-card${livre ? '' : ' ocupada'}" id="op-prox"><div class="op-top"><span class="op-rot">${rot}</span>${opSeloUrgente(o)}${o.prazo ? opSeloPrazo(x) : ''}${trocar}</div>
    <div class="op-quem">${opFoto(x.p)}<div>${opNomeOrdem(o)}<div class="op-sub">${(opSemTempo(x.p) ? ['sem tempo', o.prazo ? 'prazo ' + esc(opDia(o.prazo)) : ''] : [x.p ? horasFmt(x.horas) : '', o.prazo ? 'prazo ' + esc(opDia(o.prazo)) : 'termina ' + opQuandoCurto(x.fim)]).filter(Boolean).join(' · ')}</div>${sub ? `<div class="op-sub op-uma">${sub}</div>` : ''}</div></div>
    ${opFios(mat.por.get(o.id))}${falhasDaOrdem(o) ? `<div class="op-marcas">${opSeloFalhou(o)}</div>` : ''}${depois}
    <div class="op-acoes fim"><div class="op-sec">${opBtnAcao('Iniciar', 'opIniciar', o.id)}${opTemModelo(x.p) ? `<button type="button" class="btn ghost" data-id="${esc(x.p.id)}" title="${esc('Baixar ' + (x.p.arquivo.nome || 'o modelo'))}" onclick="opModelo(this.dataset.id)">${opSvg('modelo')}Modelo</button>` : ''}</div>${resto.length ? `<span class="op-ver-cel">${ver}</span>` : ''}</div></article>`;
}
/* Em acabamento: Pronto em cada ordem; Peças estragaram, Voltar para a fila, Editar e Excluir no "Mais opções". */
function opCardAcabamento(acab, onde) {
  const max = opAcabTodos ? 99 : onde === 'painel' ? 2 : 3, lista = acab.length === max + 1 && onde !== 'painel' ? acab : acab.slice(0, max);
  const li = o => {
    const p = byId('produtos', o.produtoId), pc = opPedidoCliente(o), st = statusPrazo(o), fez = nomeDaMarca(o.fimPor, o.fimImpressaoEm);
    const quem = [...new Set((p ? linhasMaoObra(p) : []).map(l => (byId('pessoas', l.pessoaId) || {}).nome).filter(Boolean))].map(esc).join(', ');
    // o pedido e o cliente (pela ligação; antes, só o cliente cadastrado)
    const sub = [p && p.etapasAcabamento ? esc(p.etapasAcabamento) : '', quem, o.fimImpressaoEm ? `<span class="nowrap">${fez ? 'impressa por ' + esc(fez) + ' ' : ''}${opHa(o.fimImpressaoEm)}</span>` : '', esc(pc),
      o.prazo && st === 'ok' ? `<span class="nowrap">prazo ${esc(opDia(o.prazo))}</span>` : ''].filter(Boolean).join(' · ');
    return `<li><div><b>${nf(o.qtd)}× ${opProduto(o.produtoId)}</b>${st === 'atrasada' ? ' ' + selo('Atrasada', 'bad') : st === 'hoje' ? ' ' + selo('Vence hoje', 'warn') : ''}${sub ? `<div class="op-sub">${sub}</div>` : ''}</div>
      <div class="op-bts">${opBtnAcao('Pronto', 'opAcabamentoPronto', o.id, 'ghost', 'title="As peças entram no estoque de prontas"')}${opBtnMais('acab', o.id)}</div></li>`;
  };
  const resto = acab.length - lista.length;
  return `<article class="op-card" id="op-emacab"><div class="op-top"><span class="op-rot">Em acabamento</span>${acab.length ? selo(opPl(soma(acab, 'qtd'), 'peça', 'peças')) : ''}</div>${acab.length
    ? `<ul class="op-ac">${lista.map(li).join('')}</ul>${resto > 0 ? (onde === 'painel' ? `<a class="op-ver" href="#producao">Ver ${resto === 1 ? 'a outra' : 'as outras ' + nf(resto)}</a>`
      : `<div class="op-acoes fim"><button type="button" class="btn ghost" onclick="opAcabTodos = true; opRenderDaqui()">Mostrar ${resto === 1 ? 'a outra' : 'as outras ' + nf(resto)}</button></div>`) : ''}`
    : '<p class="op-vazio">Nada esperando. Quando a impressão de um produto com acabamento termina, ele aparece aqui.</p>'}</article>`;
}
/* onde: 'painel' | 'producao'. Livre: no meio, a primeira da fila; à esquerda, a que vem depois dela. Com mais de uma impressora, um
   cartão por impressora (opBlocoVarias). */
function opBloco(onde) {
  if (numImpressoras() > 1) return opBlocoVarias(onde, numImpressoras());
  const fila = filaProducao(), imp = fila.filter(x => x.o.status === 'imprimindo'), naFila = fila.filter(x => x.o.status === 'fila'), mat = materialDaFila(), acab = ordensEmAcabamento();
  const livre = !imp.length, comAcab = acab.length > 0 || S.produtos.some(p => p.acabamento);
  const centro = livre ? opCardLivre(naFila[0], mat) : imp.length === 1 ? opCardImpressora(imp[0], naFila[0], mat) : opCardVarias(imp);
  const esq = livre && !naFila.length ? '' : livre ? opCardProxima(naFila[1], naFila.slice(2), mat, true, naFila.length) : opCardProxima(naFila[0], naFila.slice(1), mat, false, naFila.length);
  return `<section class="op-agora em-${onde}${comAcab ? '' : ' dois'}${esq ? '' : ' sem-prox'}${acab.length ? ' tem-acab' : ''}" id="op-agora" aria-label="Agora na impressora">${esq}${centro}${comAcab ? opCardAcabamento(acab, onde) : ''}</section>`;
}
/* Mais de uma impressora: em cima, um cartão por impressora (a que imprime, com Concluir, Uma parte e Falhou; a livre, com a ordem da fila
   que vai para ela e o Iniciar nela); embaixo, a próxima e o acabamento. As livres pegam as primeiras da fila, na ordem das impressoras
   (como na previsão: a próxima que fica livre pega a próxima ordem); o "Concluir e iniciar a próxima" das que imprimem inicia a primeira
   que sobra, na mesma impressora. */
function opBlocoVarias(onde, n) {
  const fila = filaProducao(), imp = fila.filter(x => x.o.status === 'imprimindo'), naFila = fila.filter(x => x.o.status === 'fila'), mat = materialDaFila(), acab = ordensEmAcabamento();
  const comAcab = acab.length > 0 || S.produtos.some(p => p.acabamento);
  const porImp = Array.from({ length: n }, (_, i) => imp.filter(x => (x.imp || impressoraDe(x.o)) === i + 1));
  const livres = porImp.map((xs, i) => (xs.length ? 0 : i + 1)).filter(Boolean), daLivre = new Map(livres.map((k, i) => [k, naFila[i]]));
  const resto = naFila.slice(livres.length), prox = resto[0];
  // o aviso de que falta filamento para a próxima aparece uma vez só: no cartão da impressora que vai pegá-la pela previsão (ou na
  // primeira que imprime)
  const kProx = prox && porImp[(prox.imp || 0) - 1] && porImp[prox.imp - 1].length === 1 ? prox.imp : porImp.findIndex(xs => xs.length === 1) + 1;
  const cards = porImp.map((xs, i) => (!xs.length ? opCardLivre(daLivre.get(i + 1), mat, i + 1) : xs.length === 1 ? opCardImpressora(xs[0], prox, mat, i + 1, i + 1 !== kProx) : opCardVarias(xs, i + 1))).join('');
  const esq = !naFila.length ? '' : opCardProxima(prox, resto.slice(1), mat, livres.length > 0, naFila.length, livres.length ? (livres.length > 1 ? 'Depois delas' : 'Depois dela') : 'Próxima');
  return `<section class="op-agora em-${onde} imps imps-${n}${comAcab ? '' : ' dois'}${esq ? '' : ' sem-prox'}${acab.length ? ' tem-acab' : ''}" id="op-agora" aria-label="Agora nas impressoras">${cards}${esq}${comAcab ? opCardAcabamento(acab, onde) : ''}</section>`;
}
/* Passar a ordem que imprime para outra impressora (livre): com Desfazer. */
function opPassarImpressora(id, k) {
  const o = byId('ordens', id);
  k = Math.round(num(k));
  if (!o || o.status !== 'imprimindo' || numImpressoras() < 2 || k < 1 || k > numImpressoras() || impressoraDe(o) === k) return render();
  if (!impressorasLivres([o.id]).includes(k)) { opRender(); return toast(`A impressora ${k} não está mais livre: nada mudou.`, 'warn'); }
  const antes = o.impressora, marca = marcaDesfazer();
  o.impressora = k;
  put('ordens', o);
  opRender();
  avisoDesfazer(`${opOrdemTxt(o)} passou para a impressora ${k}.`, marca, () => {
    const a = byId('ordens', id);
    if (!a || a.status !== 'imprimindo' || a.impressora !== k) return opJaMudou();
    if (antes === undefined) delete a.impressora; else a.impressora = antes;
    put('ordens', a);
    opRender();
    toast('Desfeito: a ordem voltou para a impressora de antes.');
  });
}
/* Duas ordens que ficaram na mesma impressora (os dois aparelhos iniciaram ao mesmo tempo, cada um na primeira livre que via, ou um
   aparelho ainda na versão 21 iniciou sem escolher a impressora: conta como a 1): avisa uma vez (o cartão da impressora continua
   mostrando, com o botão de passar uma para a livre). Chamado quando chega uma ordem do outro aparelho. */
let opDuplaAvisada = '';
function avisoImpressoraDupla() {
  const d = impressorasComDuas(), chave = d.map(x => x.k + ':' + x.ordens.map(o => o.id).sort().join(',')).join('|');
  if (!d.length || chave === opDuplaAvisada) { if (!d.length) opDuplaAvisada = ''; return; }
  opDuplaAvisada = chave;
  const x = d[0], livre = impressorasLivres()[0];
  toast(`A impressora ${x.k} ficou com ${nf(x.ordens.length)} ordens imprimindo (${x.ordens.map(opOrdemTxt).join(' e ')}): outro aparelho iniciou uma delas. ${livre ? `Passe uma para a impressora ${livre} no cartão da Impressora ${x.k}.` : 'Volte para a fila a que não está imprimindo de verdade.'}`, 'warn');
}
/* "Mais opções" (⋯) de uma ordem: o que hoje está na linha da tabela continua aqui, em botões grandes. tipo: 'imp' (a que imprime),
   'fila' (a primeira, no bloco), 'linha' (uma ordem da fila da Produção: passar na frente, subir, descer, editar, o modelo e excluir),
   'acab' (em acabamento) e 'feita' (concluída: reabrir, editar e excluir). O que não dá para fazer agora (subir a primeira) não
   aparece. */
function opMais(id, tipo) {
  const o = byId('ordens', id);
  if (!o) return render();
  const p = byId('produtos', o.produtoId), modelo = opTemModelo(p) ? [{ rotulo: 'Baixar o modelo 3D', fn: () => opModelo(p.id) }] : [];
  const editar = { rotulo: 'Editar a ordem', fn: () => opEditarOrdem(id) }, excluir = { rotulo: 'Excluir a ordem', cls: 'danger', fn: () => opExcluirOrdem(id) };
  // com a fila pela data de entrega: a ordem urgente que está na fila ganha "Tirar a urgência" (volta para o lugar da data dela), e a que não é
  // urgente pode passar na frente mesmo sendo a primeira (fica urgente: segura a vez, e uma ordem nova de entrega mais cedo não passa dela)
  const naData = filaPelaEntrega() && o.status === 'fila', tirar = naData && urgenteNaFila(o) ? [{ rotulo: 'Tirar a urgência', fn: () => opTirarUrgencia(id) }] : [];
  const frente = { rotulo: 'Passar na frente', fn: () => opFrente(id) };
  let itens, texto = 'O que fazer com esta ordem?';
  if (tipo === 'acab') itens = [{ rotulo: 'Peças estragaram: imprimir de novo', fn: () => opRefazer(id) }, { rotulo: 'Voltar para a fila (marquei por engano)', fn: () => opVoltarFila(id) }, editar, excluir];
  else if (tipo === 'linha') {
    const naFila = filaProducao().filter(x => x.o.status === 'fila'), i = naFila.findIndex(x => x.o.id === id);
    if (!filaPelaEntrega()) {
      itens = [...(i > 0 ? [frente, { rotulo: 'Subir uma posição', fn: () => opMover(id, -1) }] : []),
        ...(i >= 0 && i < naFila.length - 1 ? [{ rotulo: 'Descer uma posição', fn: () => opMover(id, 1) }] : []), editar, ...modelo, excluir];
    } else {
      // pela data: subir e descer só com a vizinha da mesma faixa (a mesma data, as urgentes, as sem data); quando a seta não serve por
      // causa da data, a pergunta diz o que fazer (passar na frente, mudar a data ou tirar a urgência)
      const ords = naFila.map(x => x.o), cima = podeMover(ords, i, -1), baixo = podeMover(ords, i, 1);
      itens = [...(i > 0 || (i === 0 && !urgenteNaFila(o)) ? [frente] : []), ...(cima === 'sim' ? [{ rotulo: 'Subir uma posição', fn: () => opMover(id, -1) }] : []),
        ...(baixo === 'sim' ? [{ rotulo: 'Descer uma posição', fn: () => opMover(id, 1) }] : []), ...tirar, editar, ...modelo, excluir];
      const dica = [cima === 'faixa' ? opDicaFaixa(o, -1) : '', baixo === 'faixa' ? opDicaFaixa(o, 1) : ''].filter(Boolean).join(' ').replace(/(\.) A fila segue a data de entrega\./, '$1');
      if (dica) texto += ` <span class="op-dica-faixa">${esc(dica)}</span>`;
    }
  } else if (tipo === 'feita') itens = [{ rotulo: o.passouAcabamento ? 'Reabrir (volta para o acabamento)' : 'Reabrir (volta a imprimir ou para a fila)', fn: () => opReabrir(id) }, editar, excluir];
  else if (tipo === 'fila') itens = [...(naData && !urgenteNaFila(o) ? [frente] : []), ...tirar, editar, ...modelo, excluir];
  else {
    // com mais de uma impressora, a que imprime pode passar para uma impressora livre
    const passar = numImpressoras() > 1 && o.status === 'imprimindo' ? impressorasLivres([o.id]).filter(k => k !== impressoraDe(o)).map(k => ({ rotulo: `Passar para a impressora ${k}`, fn: () => opPassarImpressora(id, k) })) : [];
    itens = [editar, ...modelo, ...passar, { rotulo: 'Voltar para a fila', fn: () => opVoltarFila(id) }, excluir];
  }
  perguntar(opOrdemTxt(o), texto, [...itens, { rotulo: 'Fechar' }]);
}
function opModelo(id) {
  const p = byId('produtos', id);
  if (!p || !opTemModelo(p)) return toast('Este produto não tem modelo 3D guardado.');
  cadBaixarModelo(id);
  toast('Baixando ' + (p.arquivo.nome || 'o modelo') + '.');
}
/* Escolher outra para vir agora (falta filamento para a próxima): as ordens da fila em botões grandes, com o filamento de cada
   uma se ela começasse agora; a escolhida passa para a frente (com Desfazer). */
function opEscolherOutra() {
  const fila = filaProducao(), naFila = fila.filter(x => x.o.status === 'fila'), imp = fila.find(x => x.o.status === 'imprimindo');
  if (naFila.length < 2) return toast('Não há outra ordem na fila.');
  const cores = x => (x && x.p ? (x.p.materiais || []).map(k => k.filamentoId).sort().join() : ''), atual = cores(imp);
  abrirModal(`<p class="pergunta-txt" style="margin-bottom:12px">${filaPelaEntrega() ? 'A escolhida passa para a frente da fila e fica urgente.' : 'A escolhida passa para a frente da fila.'}</p><div class="op-escolhas">${naFila.map((x, i) => `<button type="button" class="op-esc" data-id="${esc(x.o.id)}" data-i="${i}" onclick="opEscolher(this.dataset.id)">${opFoto(x.p, 'pq')}
    <span class="op-esc-t"><b>${nf(x.o.qtd)}× ${opProduto(x.o.produtoId)}</b><span class="op-sub">${[x.p ? horasFmt(x.horas) : '', x.o.prazo ? 'prazo ' + esc(opDia(x.o.prazo)) : ''].filter(Boolean).join(' · ')}</span>${opFios({ fils: gastoSeIniciar(x.o).fils, ins: [] })}</span>
    <span class="op-esc-selos">${i === 0 ? selo('É a próxima', 'info') : ''}${opSeloUrgente(x.o)}${x.prazo === 'atrasada' ? selo('Atrasada', 'bad') : x.prazo === 'hoje' ? selo('Vence hoje', 'warn') : ''}${atual && cores(x) === atual ? selo('Mesma cor da atual', 'ok') : ''}</span></button>`).join('')}</div>`, { title: 'Qual vem agora?' });
}
/* A escolhida saiu da fila com a janela aberta (o outro aparelho iniciou ou excluiu a ordem): avisa que a fila não mudou, em vez de
   fechar a janela calado (a pessoa acharia que escolheu a próxima). */
function opEscolher(id) {
  fecharModal();
  const o = byId('ordens', id);
  if (!o || o.status !== 'fila') {
    opRender();
    return toast(!o ? 'A ordem escolhida foi excluída no outro aparelho. A fila não mudou.'
      : `${opOrdemTxt(o)} ${o.status === 'imprimindo' ? 'começou a imprimir' : 'saiu da fila'} no outro aparelho. A fila não mudou.`, 'warn');
  }
  opFrente(id);
}

/* ---------- Tela: Painel ---------- */
/* Painel dentro de .cols: sem isto a tabela não rola de lado no celular e empurra a tela inteira. */
const opNaGrade = ' style="min-width:0"';
const opPassos = [
  ['config', 'Ajustar os custos', 'Energia, impressora, mão de obra, imposto e margem de lucro.'],
  ['filamentos', 'Cadastrar os filamentos', 'Preço por quilo e quanto você tem em estoque.'],
  ['produtos', 'Cadastrar os produtos', 'Peso, tempo de impressão e preço em cada canal de venda.'],
  ['producao', 'Criar as ordens de produção', 'Monte a fila da impressora e veja a previsão de término.'],
  ['vendas', 'Registrar as vendas', 'O estoque baixa sozinho e o lucro aparece aqui no Painel.'],
];
function opPainelPassos() {
  return `<div class="panel"><h2>Primeiros passos</h2>
    <ol class="lista">${opPassos.map(([pg, titulo, txt], i) => `<li><span class="selo s-info" style="min-width:26px;text-align:center">${i + 1}</span>
      <div><a href="#${pg}" style="text-decoration:underline"><b>${titulo}</b></a><div class="muted txt-sm">${txt}</div></div></li>`).join('')}</ol></div>`;
}
function opMeta(rotulo, atual, meta) {
  const p = atual / meta * 100;
  const resto = p >= 100 ? 'Meta batida' : `${pct(Math.max(0, p))} da meta · faltam ${brl(meta - atual)}`;
  return `<div class="meta"><div class="meta-top"><span>${rotulo}</span><span class="right" style="font-variant-numeric:tabular-nums">${brl(atual)} de ${brl(meta)}</span></div>
    ${medidor(p, p >= 100 ? 'ok' : '')}<div class="muted txt-sm" style="margin-top:5px">${resto}</div></div>`;
}
function opPainelMetas(rv) {
  const mf = num(S.config.metaFat), ml = num(S.config.metaLucro);
  const corpo = mf > 0 || ml > 0
    ? (mf > 0 ? opMeta('Faturamento', rv.bruto, mf) : '') + (ml > 0 ? opMeta('Lucro', rv.lucro, ml) : '')
    : '<p class="muted">Nenhuma meta definida. Escolha a meta de faturamento e a de lucro na <a href="#config">Configuração</a>.</p>';
  return `<div class="panel"${opNaGrade}><h2>Metas do mês</h2>${corpo}</div>`;
}
/* ---------- Painel: Precisa de atenção, Contas e O que comprar, com o botão que resolve ----------
   Os avisos são os de sempre (alertas(), em calc.js): os de ordem, manutenção, sugestão, estoque negativo, alíquota e valores do custo
   ficam em Precisa de atenção (mais os orçamentos aprovados sem ordens); os de conta, em Contas; os de filamento e insumo (o alerta de
   estoque e o mínimo), em O que comprar (cadListaComprar, em views-cadastros.js), que conta também a fila inteira. Cada linha tem
   o botão que resolve: Feito, Na frente, Pronto, Criar ordem, Produzir, Pagar, Receber, Comprei e Repor (Feito, Produzir, Pagar,
   Receber, Comprei e Repor abrem as janelas de sempre); o resto abre a tela do aviso. No celular as listas ficam embaixo do bloco,
   e três ícones no alto do Painel pulam até elas. */
const opListaAberta = {};                // "Ver mais" de cada lista (vale até recarregar)
const opNoCelular = () => matchMedia('(max-width:860px)').matches;
/* Mostra 5 (4 no celular); se só sobraria uma escondida, mostra todas. */
const opMaxLista = total => { const m = opNoCelular() ? 4 : 5; return total === m + 1 ? total : m; };
function opAlternarLista(k) { opListaAberta[k] = !opListaAberta[k]; opRenderDaqui(); }
/* Linha de uma lista: { tom: 'bad' | 'warn' | '', titulo (HTML), sub (HTML), b: { rotulo, fn, id, qtd, cod }, link: tela } */
function opLinhaLista(x) {
  const extra = x.b && x.b.qtd !== undefined ? ` data-qtd="${esc(x.b.qtd)}" data-cod="${esc(x.b.cod || '')}"` : '';
  const b = x.b ? `<button type="button" class="btn ghost sm op-acao" data-id="${esc(x.b.id)}"${extra} onclick="${x.b.fn}(this.dataset.id${extra ? ', this.dataset.qtd, this.dataset.cod' : ''})">${x.b.rotulo}</button>`
    : x.link ? `<a class="btn ghost sm" href="#${esc(x.link)}">Abrir</a>` : '';
  return `<li class="${x.tom || ''}"><div class="op-t"><b>${x.titulo}</b><small>${x.sub}</small></div>${b}</li>`;
}
/* "Ver mais" nunca fica onde aparece o botão da linha seguinte (o segundo toque cairia nele): no computador fica no alto da lista,
   à direita (o aviso fica no canto de baixo à esquerda); no celular, embaixo e à esquerda (o aviso fica no alto), em cima do
   texto da linha que aparece. */
function opBlocoLista(id, titulo, itens, k, vazioTxt, direita = '') {
  const max = opListaAberta[k] ? itens.length : opMaxLista(itens.length), graves = itens.some(x => x.tom === 'bad');
  const mais = cls => (itens.length > opMaxLista(itens.length) ? `<button type="button" class="${cls}" onclick="opAlternarLista('${k}')">${opListaAberta[k] ? 'Mostrar menos' : 'Ver mais ' + nf(itens.length - opMaxLista(itens.length))}</button>` : '');
  return `<section class="panel op-bloco" id="${id}"><div class="panel-head"><h2>${titulo}${itens.length ? ` <small class="${graves ? 'neg' : ''}">${nf(itens.length)}</small>` : ''}</h2>${direita || mais('op-mais-topo') ? `<div class="op-dir">${direita}${mais('op-mais-topo')}</div>` : ''}</div>${itens.length
    ? `<ul class="op-lista">${itens.slice(0, max).map(opLinhaLista).join('')}</ul>${mais('op-mais')}`
    : `<div class="op-certo">${opSvg('ok')}<span>${vazioTxt}</span></div>`}</section>`;
}
/* Ordem: o mais grave primeiro; no empate, a ordem destes tipos. */
const opPeso = { 'manut-vencida': 0, atrasada: 0.1, semordem: 0.15, negativo: 0.2, hoje: 1, orcamento: 1.1, estoura: 2, minimo: 4, 'manut-proxima': 5, aliquota: 6, custo: 7 };
function opItensAtencao() {
  const fila = filaProducao(), primeira = (fila.find(x => x.o.status === 'fila') || { o: {} }).o.id, sug = new Map(sugestoesProducao().map(s => [s.p.id, s])), r = [];
  alertas().forEach(a => {
    if (a.k === 'atrasada' || a.k === 'hoje' || a.k === 'estoura') {
      const o = byId('ordens', a.id);
      if (!o) return;
      // a que imprime e a primeira da fila já estão no bloco, acima: a linha leva à Produção
      const b = o.status === 'fila' && o.id !== primeira ? { rotulo: 'Na frente', fn: 'opFrente', id: o.id } : o.status === 'acabamento' ? { rotulo: 'Pronto', fn: 'opAcabamentoPronto', id: o.id } : null;
      const onde = o.status === 'acabamento' ? ' · em acabamento' : o.status === 'imprimindo' ? ' · imprimindo' : '';
      r.push({ k: a.k, tom: a.k === 'atrasada' ? 'bad' : 'warn', titulo: esc(opOrdemTxt(o)), b, link: a.pg,
        sub: esc((a.k === 'atrasada' ? 'atrasada · prazo ' + opDia(o.prazo) : a.k === 'hoje' ? 'vence hoje' : 'pela fila passa do prazo (' + opDia(o.prazo) + ')') + onde) });
    } else if (a.k === 'manut-vencida' || a.k === 'manut-proxima') {
      const i = byId('manutItens', a.id);
      if (!i) return;
      const s = statusManutencao(i);
      r.push({ k: a.k, tom: a.k === 'manut-vencida' ? 'bad' : '', titulo: esc(i.nome), b: { rotulo: 'Feito', fn: 'opFeito', id: i.id },
        sub: a.k === 'manut-vencida' ? `manutenção vencida · ${nf(s.usadoH)} h de ${nf(i.intervaloH)} h` : `manutenção daqui a ${nf(s.faltaH)} h` });
    } else if (a.k === 'minimo') {
      const s = sug.get(a.id);
      if (!s) return;
      r.push({ k: a.k, tom: '', titulo: esc(`${nf(s.falta)}× ${s.p.nome}`), b: { rotulo: 'Criar ordem', fn: 'opCriarDaSugestao', id: s.p.id, qtd: s.falta, cod: codigoSugestao(s.p.id) },
        sub: `produzir: tem ${nf(s.estoque)}, mínimo ${nf(s.minimo)}${s.emProducao ? `, ${nf(s.emProducao)} em produção` : ''}` });
    } else if (a.k === 'negativo') {
      // Produzir: as ordens do que falta (ligadas aos pedidos que esperam a peça, com a entrega deles; sem pedido, a Nova ordem)
      const p = byId('produtos', a.id), naProducao = p ? soma(S.ordens.filter(o => o.produtoId === p.id && ORDEM_ABERTA(o)), 'qtd') : 0;
      if (p) r.push({ k: a.k, tom: 'bad', titulo: esc(p.nome), sub: `estoque negativo (${nf(p.estoque)})${naProducao ? ` · ${nf(naProducao)} na produção` : ''}`, b: { rotulo: 'Produzir', fn: 'opProduzirFalta', id: p.id } });
    } else if (a.k === 'semordem') {
      // o pedido com peça escrita sem ordem (a ordem foi excluída, ou ficou com menos peças): Produzir cria a ordem dele
      const v = byId('vendas', a.id), falta = v ? pecasEscritasSemOrdem(v) : [], cli = v ? nomeClienteVenda(v) : '';
      if (falta.length) r.push({ k: a.k, tom: 'bad', titulo: esc(comTituloPedido(v) + (cli ? ' · ' + cli : '')), sub: esc('sem ordem: ' + falta.map(x => nf(x.qtd) + '× ' + x.p.nome).join(', ')), b: { rotulo: 'Produzir', fn: 'opProduzirPedido', id: v.id } });
    } else if (a.k === 'aliquota') r.push({ k: a.k, tom: '', titulo: 'Alíquota do Simples', sub: `confirme com o contador (hoje ${pct(S.config.imposto)})`, link: a.pg });
    // os valores da Configuração que entram no custo de cada peça ainda não foram conferidos (Abrir leva ao quadro "Conferir os valores do custo")
    else if (a.k === 'custo') r.push({ k: a.k, tom: '', titulo: 'Valores do custo', sub: custoDeExemplo() ? 'ainda são os de exemplo: confira na Configuração' : 'confira na Configuração', link: a.pg });
  });
  // orçamento aprovado que ainda não virou ordem (ninguém via): Produzir abre a janela de sempre. Contam os itens do catálogo, as peças calculadas e
  // os itens escritos (a janela pergunta quais vão para a impressora). Com a venda já registrada e nenhuma ordem criada, continua lembrando enquanto
  // houver peça calculada ou escrita, ou peça do catálogo que falta no estoque (antes sumia depois do "Registrar venda")
  if (typeof comStatusOrc === 'function') S.orcamentos.forEach(o => {
    if (comStatusOrc(o) !== 'aprovado' || o.ordensGeradas) return;
    const its = comParaProduzir(o), venda = S.vendas.find(v => v.orcamentoId === o.id);
    if (!its.length || (venda && !its.some(x => x.tipo !== 'cat') && !pecasParaProduzir(venda).length)) return;
    const cli = comClienteOrc(o);
    r.push({ k: 'orcamento', tom: 'warn', titulo: esc(`Orçamento nº ${o.numero}${cli ? ' · ' + cli : ''}`), sub: `aprovado, sem ordens · ${brl(totalOrcamento(o).total)}`, b: { rotulo: 'Produzir', fn: 'comProduzirOrcamento', id: o.id } });
  });
  return r.map((x, i) => [x, i]).sort((a, b) => opPeso[a[0].k] - opPeso[b[0].k] || a[1] - b[1]).map(x => x[0]);
}
/* Contas: a pagar vencidas, de hoje e dos próximos 7 dias; a receber atrasadas e de hoje. */
function opItensContas() {
  const lim = addDias(hoje(), 7), ordem = { vencida: 0, hoje: 1, aberta: 2 };
  return S.contas.filter(c => {
    if (c.pagoEm) return false;
    const st = situacaoConta(c);
    return c.tipo === 'pagar' ? st === 'vencida' || st === 'hoje' || (st === 'aberta' && !!c.vencimento && c.vencimento <= lim) : c.tipo === 'receber' && (st === 'vencida' || st === 'hoje');
  }).map(c => ({ c, st: situacaoConta(c) }))
    .sort((a, b) => ((a.st === 'aberta') - (b.st === 'aberta')) || ((a.c.tipo !== 'pagar') - (b.c.tipo !== 'pagar')) || ordem[a.st] - ordem[b.st] || opCmp(String(a.c.vencimento), String(b.c.vencimento)))
    .map(({ c, st }) => {
      const pagar = c.tipo === 'pagar', cli = byId('clientes', c.clienteId);
      const quando = st === 'vencida' ? (pagar ? 'venceu ' : 'atrasada, era ') + opDia(c.vencimento) : st === 'hoje' ? (pagar ? 'vence hoje' : 'para receber hoje') : 'vence ' + opDia(c.vencimento);
      return { tom: st === 'vencida' ? (pagar ? 'bad' : 'warn') : st === 'hoje' ? 'warn' : '', pagar, st, valor: num(c.valor), titulo: esc(c.descricao || 'Conta'),
        sub: `<span class="num${pagar ? '' : ' pos'}">${brl(c.valor)}</span> · ${esc(quando)}${cli ? ' · ' + esc(cli.nome) : ''}`, b: { rotulo: pagar ? 'Pagar' : 'Receber', fn: 'ctaPagar', id: c.id } };
    });
}
/* No celular as listas ficam embaixo do bloco: estes ícones pulam até elas. */
function opIrBloco(id) {
  const b = document.getElementById(id);
  if (b) window.scrollTo({ top: b.getBoundingClientRect().top + scrollY - 74, behavior: typeof visMovimento !== 'undefined' && visMovimento ? 'smooth' : 'auto' });
}
const opSalto = (id, ic, rotulo, n, grave) => (n ? `<button type="button" class="op-salto" aria-label="${rotulo}: ${n}" onclick="opIrBloco('${id}')">${icone(ic)}<em class="pill${grave ? '' : ' calma'}">${n > 99 ? '99' : n}</em></button>` : '');
/* Últimos pedidos: número, data, o que foi vendido, canal, total e lucro (já sem as devoluções). */
function opPainelVendas() {
  const ultimas = opRecentes(S.vendas).slice(0, 5);
  const linhas = ultimas.map(v => {
    const dev = num(v.devolvido);
    return `<tr>
      <td class="num">${v.numero ? esc(v.numero) : '—'}</td>
      <td class="num">${esc(dataBR(v.data))}</td>
      <td style="min-width:140px">${esc(resumoItensVenda(v))}<small>${opPl(v.qtd, 'peça', 'peças')}${dev > 0 ? ' · ' + opPl(dev, 'devolvida', 'devolvidas') : ''}</small></td>
      <td>${esc((byId('canais', v.canalId) || {}).nome || v.canalNome || 'Sem canal')}</td>
      <td class="right num">${brl(v.bruto)}</td>
      <td class="right num ${num(v.lucro) < 0 ? 'neg' : 'pos'}">${brl(v.lucro)}</td></tr>`;
  }).join('');
  const corpo = ultimas.length
    ? tabela(['Nº', 'Data', 'Pedido', 'Canal', { t: 'Total', r: 1 }, { t: 'Lucro', r: 1 }], linhas)
    : vazio('Nenhuma venda registrada ainda.', '<button type="button" class="btn" onclick="opAbrirVenda()">Registrar venda</button>');
  return `<div class="panel"${opNaGrade}><div class="panel-head"><h2>Últimas vendas</h2><a class="btn ghost sm" href="#vendas">Ver vendas</a></div>${corpo}</div>`;
}
/* O formulário de venda mora em views-comercial.js; se ele não estiver carregado, só abre a tela. */
function opAbrirVenda() {
  if (typeof comNovaVenda === 'function') comNovaVenda(); else ir('vendas');
}
/* Os 6 botões grandes do alto do Painel (só no computador; no celular, a barra de baixo e o + fazem o mesmo papel). Cada um abre a
   janela de sempre: Nova ordem; Vender (escolher o produto num toque e a venda de sempre, com o último canal deste aparelho);
   Registrar compra (a janela de hoje, sem filamento escolhido: ela se preenche ao escolher o filamento); Acertar estoque (escolher o
   item e a janela de um campo); Novo orçamento; Lançar gasto. */
const opAtalhos = [['ordem', 'Nova ordem', 'producao', 'opNovaOrdem()'], ['vender', 'Vender', 'vendas', 'comVender()'], ['comprei', 'Registrar compra', 'filamentos', 'cadNovaCompra()'],
  ['acertar', 'Acertar estoque', 'ajustar', 'cadAcertarEscolher()'], ['orcamento', 'Novo orçamento', 'orcamentos', 'comEditarOrcamento()'], ['gasto', 'Lançar gasto', 'gasto', "gesNovoLancamento('gasto')"]];
/* Painel: os números do mês pequenos no alto e os 6 botões grandes; a impressora na frente (o bloco); as listas com o botão que
   resolve, na ordem O que comprar, Precisa de atenção e Contas; e embaixo os 4 cartões, as metas e as últimas vendas. */
VIEWS.painel = function () {
  const mes = mesAtual(), rv = resumoVendas(vendasDoMes(mes)), fila = filaProducao(), meta = num(S.config.metaFat);
  const prontas = soma(S.produtos, p => Math.max(0, num(p.estoque))), comEstoque = S.produtos.filter(p => num(p.estoque) > 0).length;
  const atencao = opItensAtencao(), contas = opItensContas(), comprar = materiaisParaComprar().comprar;
  const aPagar = contas.filter(x => x.pagar && x.st !== 'aberta');
  const saltos = `<div class="op-saltos" role="group" aria-label="Ir para">${opSalto('op-material', 'filamentos', 'O que comprar', comprar.length, comprar.some(m => m.nivel === 'falta' || m.nivel === 'acabou'))}${opSalto('op-atencao', 'falhas', 'Precisa de atenção', atencao.length, atencao.some(x => x.tom === 'bad'))}${opSalto('op-contas', 'contas', 'Contas', contas.length, contas.some(x => x.tom === 'bad'))}</div>`;
  const dia = maiuscula(new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));
  const lucro = `<b class="num ${rv.lucro < 0 ? 'neg' : 'pos'}">${brl(rv.lucro)}</b>`;
  const nums = `<div class="op-mes"><a class="op-num" href="#relatorios"><span>Faturamento de ${esc(nomeMes(mes).split('/')[0])}</span><b class="num">${brl(rv.bruto)}</b></a><a class="op-num" href="#relatorios"><span>Lucro</span>${lucro}</a>${meta > 0
    ? `<a class="op-num" href="#config"><span>Meta</span><b class="num">${pct(Math.round(rv.bruto / meta * 100))}</b></a>` : ''}</div>`;
  return `<div class="head op-head"><div><h1>Painel</h1><p class="op-data">${esc(dia)}</p><p class="op-mes-txt">${esc(maiuscula(nomeMesLongo(mes).split(' ')[0]))}: <b class="num">${brl(rv.bruto)}</b> · lucro ${lucro}</p></div>${nums}<div class="head-acoes">${saltos}</div></div>` +
    (!S.filamentos.length && !S.produtos.length ? opPainelPassos() : '') +
    `<div class="op-atalhos" role="group" aria-label="Atalhos">${opAtalhos.map(([k, t, ic, fn]) => `<button type="button" class="op-atalho" data-atalho="${k}" onclick="${fn}">${icone(ic)}<span>${t}</span></button>`).join('')}</div>` +
    opFaixaFilaNova() + opBloco('painel') +
    // O que comprar na coluna larga, à esquerda (no celular, logo depois do bloco); Precisa de atenção e Contas na outra, nesta ordem
    `<div class="op-blocos"><div class="op-col">${cadListaComprar('painel')}</div><div class="op-col">${opBlocoLista('op-atencao', 'Precisa de atenção', atencao, 'atencao', 'Tudo em dia.')}${opBlocoLista('op-contas', 'Contas', contas, 'contas', 'Nada para pagar nos próximos 7 dias.',
      aPagar.length ? `<span class="txt-sm muted">até hoje: <b class="num">${brl(soma(aPagar, 'valor'))}</b></span>` : '<a class="link txt-sm" href="#contas">Ver todas</a>')}</div></div>
    <div class="cards">
      ${kpi('Faturamento do mês', brl(rv.bruto), opPl(rv.qtd, 'peça vendida', 'peças vendidas'))}
      ${kpi('Lucro do mês', brl(rv.lucro), 'margem ' + pct(rv.margem), rv.lucro > 0 ? 'pos' : rv.lucro < 0 ? 'neg' : '')}
      ${kpi('Na impressora e na fila', opPl(soma(fila, x => x.o.qtd), 'peça', 'peças'), fila.length ? 'termina ' + dataHora(Math.max(...fila.map(x => x.fim))) : 'fila vazia')}
      ${kpi('Peças prontas', nf(prontas), opPl(comEstoque, 'produto com estoque', 'produtos com estoque'), prontas < 0 ? 'neg' : '')}
    </div>
    <div class="cols">${opPainelMetas(rv)}${opPainelVendas()}</div>`;
};

/* ---------- Tela: Produção ----------
   Mais curta: a manutenção mais urgente e os produtos abaixo do mínimo em faixas (o "+N" cria a ordem em 1 clique, com Desfazer, como
   o Criar ordem do Painel), a fila com Passar na frente, Subir, Descer, Editar e Excluir em ícones (no celular e nas telas estreitas,
   no ⋯), e as 5 concluídas mais recentes (Mostrar mais), com Repetir. Tudo o que estava na linha continua: no ícone ou no ⋯ (opMais).
   O nome da ordem é só texto (Editar fica no ícone ou no ⋯). No celular a fila e as concluídas são cartões, sem tabela para arrastar (styles.css). Os botões
   novos esperam 1 s quando o outro aparelho mudou a fila (op-acao). */
let opFeitasTodas = false, opSugTodas = false;              // "Mostrar mais" das concluídas e "mais N" da faixa Produzir (até recarregar)
/* Botão só de ícone na linha: o rótulo aparece ao parar o mouse em cima e é o que o leitor de tela lê. extra: atributos (disabled). */
const opBtnIc = (ic, rotulo, fn, id, cls = '', extra = '') =>
  `<button type="button" class="op-ic leve op-acao ${cls}" data-id="${esc(id)}" title="${esc(rotulo)}" aria-label="${esc(rotulo)}" ${extra} onclick="${fn}(this.dataset.id)">${opSvg(ic)}</button>`;
/* Subir e descer na fila (o foco volta para a mesma seta depois: opMover procura data-mover). pode: true, false (sem vizinha: apagada) ou
   'faixa' (fila pela data de entrega, a vizinha é de outra data: apagada, com a dica no texto que aparece ao parar o mouse e no aviso que o
   toque mostra, em opMover; sem botão morto). */
const opSeta = (o, dir, pode) => {
  const txt = (dir < 0 ? 'Subir' : 'Descer') + ' na fila', dica = opDicaFaixa(o, dir);
  // (o 'faixa' a mais no onclick só muda a chave do botão: a seta que troca de papel, apagada ou que troca, porque o outro aparelho mudou uma
  // data, espera 1 s como os outros botões que mudaram; opMover não usa o terceiro valor)
  if (pode === 'faixa') return `<button type="button" class="op-ic leve op-acao fora" data-id="${esc(o.id)}" data-mover="${dir}" onclick="opMover(this.dataset.id, ${dir}, 'faixa')" title="${esc(dica)}" aria-label="${txt}: ${esc(dica)}" aria-disabled="true">${opSvg(dir < 0 ? 'subir' : 'descer')}</button>`;
  return `<button type="button" class="op-ic leve op-acao" data-id="${esc(o.id)}" data-mover="${dir}" onclick="opMover(this.dataset.id, ${dir})" title="${txt}" aria-label="${txt}"${pode ? '' : ' disabled'}>${opSvg(dir < 0 ? 'subir' : 'descer')}</button>`;
};
/* Uma ordem da fila (a que imprime fica no bloco, acima). destaque: Iniciar em vermelho na primeira da fila com a impressora
   livre. r: o que ela gasta de cada filamento, já descontando o que as ordens da frente (e a que imprime) vão usar
   (materialDaFila): um visto, ou "falta 15 g". Com a fila pela data de entrega, o selo "Urgente" e as setas só na mesma faixa (podeMover). */
function opLinhaFila(x, naFila, destaque, r) {
  const o = x.o, sub = opSubOrdem(o), i = naFila.indexOf(x);
  /* a ordem já tem falha registrada (aqui ou no outro aparelho): quem vai registrar outra vê antes */
  const seloFalhou = opSeloFalhou(o), falhou = seloFalhou ? `<div>${seloFalhou}</div>` : '';
  // a urgente: o selo e, no computador largo (onde o ⋯ da linha não aparece), o × que tira a urgência (no ⋯: "Tirar a urgência")
  const urgente = opSeloUrgente(o), seloUrgente = urgente ? `<div class="op-urg">${urgente}<button type="button" class="op-tirar-urg op-acao" data-id="${esc(o.id)}" title="Tirar a urgência" aria-label="Tirar a urgência" onclick="opTirarUrgencia(this.dataset.id)">×</button></div>` : '';
  const seta = dir => { if (!filaPelaEntrega()) return dir < 0 ? i > 0 : i >= 0 && i < naFila.length - 1; const p = podeMover(naFila.map(y => y.o), i, dir); return p === 'sim' || (p === 'faixa' ? 'faixa' : false); };
  // Passar na frente: com a fila pela data, também a primeira que não é urgente (fica urgente e segura a vez)
  const frente = i > 0 || (i === 0 && filaPelaEntrega() && !urgenteNaFila(o));
  const icones = `<span class="op-ics">${opBtnIc('frente', 'Passar na frente', 'opFrente', o.id, '', frente ? '' : 'disabled')}${opSeta(o, -1, seta(-1))}${opSeta(o, 1, seta(1))}` +
    `${opBtnIc('editar', 'Editar a ordem', 'opEditarOrdem', o.id)}${opBtnIc('excluir', 'Excluir a ordem', 'opExcluirOrdem', o.id, 'perigo')}</span>`;
  return `<tr data-ordem="${esc(o.id)}"${i === 0 ? ' class="op-prim"' : ''}>
    <td class="op-pos">${i + 1}</td>
    <td class="op-c-nome"><b class="op-nl"><span class="op-so-cel">${nf(o.qtd)}× </span>${opProduto(o.produtoId)}</b>${sub ? `<small>${sub}</small>` : ''}<small class="op-so-cel op-fim-cel">${opSemTempo(x.p) ? OP_SEM_TEMPO : `${x.p ? horasFmt(x.horas) + ' · ' : ''}termina ${opQuandoHora(x.fim)}`}</small>${seloUrgente}${falhou}</td>
    <td class="right num op-c-qtd">${nf(o.qtd)}</td>
    <td class="right num op-c-tempo">${opSemTempo(x.p) ? OP_SEM_TEMPO : x.p ? horasFmt(x.horas) : '—'}</td>
    <td class="op-mat">${opFios(r) || '<span class="muted">—</span>'}</td>
    <td class="num op-c-fim">${dataHora(x.fim)}${x.imp ? `<small>impressora ${x.imp}</small>` : ''}</td>
    <td class="op-c-prazo${o.prazo ? '' : ' nada'}">${opPrazo(x)}</td>
    <td class="op-c-ac"><div class="rowbtns">${opBtn('Iniciar', 'opIniciar', o.id, (destaque ? '' : 'ghost') + ' op-acao')}${icones}${opBtnMais('linha', o.id, 'op-mais-linha op-acao')}</div></td></tr>`;
}
/* Uma concluída: Repetir (a janela de nova ordem já com o produto, a quantidade e o cliente dela), e Reabrir, Editar e Excluir em
   ícones (no celular, no ⋯). Quem passou pelo acabamento volta para "Em acabamento" ao reabrir; as outras voltam a imprimir ou para
   a fila. */
function opLinhaFeita(o) {
  const fez = nomeDaMarca(o.fimPor, o.fimImpressaoEm);
  const sub = [o.passouAcabamento ? 'Passou pelo acabamento' : '', esc(o.obs), fez ? 'concluída por ' + esc(fez) : ''].filter(Boolean).join(' · ');
  const repetir = byId('produtos', o.produtoId) ? opBtnAcao('Repetir', 'opRepetir', o.id, 'ghost sm', 'title="Abre a nova ordem com o mesmo produto, a mesma quantidade e o mesmo cliente"') : '';
  const icones = `<span class="op-ics">${opBtnIc('reabrir', o.passouAcabamento ? 'Reabrir: volta para Em acabamento' : 'Reabrir: volta a imprimir ou para a fila', 'opReabrir', o.id)}` +
    `${opBtnIc('editar', 'Editar a ordem', 'opEditarOrdem', o.id)}${opBtnIc('excluir', 'Excluir a ordem', 'opExcluirOrdem', o.id, 'perigo')}</span>`;
  return `<tr>
    <td class="num op-c-data">${esc(dataBR(o.fim))}</td>
    <td class="op-c-nome"><b><span class="op-so-cel">${nf(o.qtd)}× </span>${opProduto(o.produtoId)}</b>${sub ? `<small>${sub}</small>` : ''}</td>
    <td class="right num op-c-x">${nf(o.qtd)}</td>
    <td class="right num op-c-x">${gramas(soma(o.consumo, 'g'))}</td>
    <td class="right num op-c-x">${brl(num(o.custoUnit) * num(o.qtd))}</td>
    <td class="op-c-x">${nomeDe('clientes', o.clienteId)}</td>
    <td class="op-c-ac"><div class="rowbtns">${repetir}${icones}${opBtnMais('feita', o.id, 'op-mais-linha op-acao')}</div></td></tr>`;
}
/* Mostrar mais das concluídas. O botão some ao mostrar todas: pelo teclado, o cursor vai para a primeira das que apareceram (sem
   isso ele cairia no começo da tela). */
function opMostrarFeitas() {
  const teclado = Date.now() - ultimoTeclado < 400;
  opFeitasTodas = true;
  opRenderDaqui();
  const tr = $$('#op-feitas tbody tr')[5];
  if (teclado && tr) focarDeNovo([...tr.querySelectorAll('button')].find(b => b.getClientRects().length));
}
/* Repetir uma ordem já feita: a janela de nova ordem com o mesmo produto, a mesma quantidade e o mesmo cliente (prazo e observação
   em branco, como numa ordem nova). Nada é gravado até Salvar. */
function opRepetir(id) {
  const o = byId('ordens', id);
  if (!o || !byId('produtos', o.produtoId)) { toast('O produto desta ordem não existe mais.', 'bad'); return render(); }
  opNovaOrdem(o.produtoId, o.clienteId, o.qtd);
}
/* A manutenção mais urgente (vencida ou perto de vencer) numa faixa, com Feito (a janela de sempre). */
function opFaixaManut() {
  const l = S.manutItens.map(i => ({ i, s: statusManutencao(i) })).filter(x => x.s.estado !== 'ok').sort((a, b) => b.s.pct - a.s.pct);
  if (!l.length) return '';
  const { i, s } = l[0], venc = s.estado === 'vencida';
  return `<div class="op-faixa op-faixa-manut${venc ? '' : ' perto'}" id="op-manut">${icone('manutencao')}<div class="espaco"><b>${esc(i.nome)}</b> <span class="${venc ? 'neg' : 'aviso'}">${venc ? `passou ${nf(s.usadoH - num(i.intervaloH))} h` : `faltam ${nf(s.faltaH)} h`}</span>${l.length > 1
    ? `<span class="muted" title="${esc(l.slice(1).map(y => y.i.nome).join(', '))}"> · mais ${nf(l.length - 1)}</span>` : ''}</div>${opBtnAcao('Feito', 'opFeito', i.id, 'ghost sm')}</div>`;
}
/* Os produtos abaixo do estoque mínimo (sugestoesProducao): "+12 Bola de Natal" cria a ordem em 1 clique, com Desfazer e o código
   fixo da sugestão (opCriarDaSugestao, o mesmo do Criar ordem do Painel). Mostra 3 (ou 4, se só sobraria um) e "mais N". */
function opFaixaSugestoes(sug) {
  if (!sug.length) return '';
  const l = opSugTodas || sug.length <= 4 ? sug : sug.slice(0, 3);
  // o nome inteiro também no texto que aparece ao parar o mouse (na faixa estreita ele é cortado com reticências)
  const bt = s => `<button type="button" class="btn ghost op-acao" data-id="${esc(s.p.id)}" data-qtd="${esc(s.falta)}" data-cod="${esc(codigoSugestao(s.p.id))}" title="${esc(`Criar ordem: ${nf(s.falta)}× ${s.p.nome}. Tem ${nf(s.estoque)}, mínimo ${nf(s.minimo)}, ${nf(s.emProducao)} em produção`)}"
    aria-label="${esc(`Criar ordem: ${nf(s.falta)}× ${s.p.nome}`)}" onclick="opCriarDaSugestao(this.dataset.id, this.dataset.qtd, this.dataset.cod)"><b>+${nf(s.falta)}</b><span>${esc(s.p.nome)}</span></button>`;
  return `<div class="op-faixa" id="op-sug"><span class="op-rot" title="Produtos abaixo do estoque mínimo: um clique cria a ordem">Produzir</span><div class="op-sug">${l.map(bt).join('')}${sug.length > l.length
    ? `<button type="button" class="btn ghost op-sug-mais" onclick="opSugTodas = true; opRenderDaqui()">mais ${nf(sug.length - l.length)}</button>` : ''}</div></div>`;
}
/* A fila agora segue a data de entrega: uma faixa curta, UMA vez por aparelho, na Produção e no Painel, desde o primeiro uso depois de atualizar
   (com a fila pela data ligada: filaPelaEntrega, em calc.js) até a pessoa apertar "Entendi", que guarda neste aparelho (localStorage
   'nexos-fila-entrega'; sem armazenamento a faixa aparece de novo na próxima vez que o sistema abrir). Ela não depende das ordens: não entra nem
   sai no meio do trabalho por causa do que chega do outro aparelho (só quando ele liga ou desliga a fila pela data, e então o "Entendi" que nasce
   embaixo do mouse espera 1 s, como os outros botões: op-acao). O link leva até a caixa da Configuração. Com a fila pela data desligada, nada. */
const OP_FILA_AVISO = 'nexos-fila-entrega';
let opFilaAvisoVisto = false;
function opFilaAvisoJaVisto() {
  if (opFilaAvisoVisto) return true;
  try { return localStorage.getItem(OP_FILA_AVISO) === '1'; } catch (e) { return false; }
}
function opFaixaFilaNova() {
  if (!filaPelaEntrega() || opFilaAvisoJaVisto()) return '';
  return `<div class="op-fila-nova" id="op-fila-nova" role="note">${icone('producao')}<p>A fila agora segue a data de entrega: a entrega mais cedo imprime primeiro e as ordens sem data ficam no fim. Para furar a fila, use Passar na frente. Dá para desligar em <a href="#config" onclick="opIrParaCaixaFila(event)">Configuração</a>.</p><button type="button" class="btn ghost sm op-acao" onclick="opFilaEntendi()">Entendi</button></div>`;
}
/* O link "Configuração" da faixa: abre a Configuração já na caixa "Fila pela data de entrega" (no painel Energia e impressora), com o cursor nela
   (sem isto a tela abria no alto, e a caixa ficava 3 telas abaixo no celular). */
function opIrParaCaixaFila(e) {
  if (e) e.preventDefault();
  const rolar = () => {
    const c = $('#main [name="filaPelaEntrega"]');
    if (!c) return;
    (c.closest('label') || c).scrollIntoView({ block: 'center' });
    try { c.focus({ preventScroll: true }); } catch (x) { /* sem foco: segue */ }
  };
  if (paginaAtual() === 'config') return rolar();
  addEventListener('hashchange', () => setTimeout(rolar, 0), { once: true });     // depois do desenho da tela (que volta ao alto)
  location.hash = 'config';
}
function opFilaEntendi() {
  opFilaAvisoVisto = true;
  try { localStorage.setItem(OP_FILA_AVISO, '1'); } catch (e) { /* sem armazenamento: aparece de novo na próxima vez */ }
  opRenderDaqui();
}
/* Produção: o bloco (o que imprime, a próxima e o acabamento, com os botões), as faixas, a fila com o filamento de cada ordem e as
   concluídas. No celular: o bloco, a fila, as faixas e as concluídas, nesta ordem (styles.css). */
VIEWS.producao = function () {
  const fila = filaProducao(), naFila = fila.filter(x => x.o.status === 'fila'), mat = materialDaFila(), sug = sugestoesProducao();
  const feitas = opRecentes(S.ordens.filter(o => o.status === 'concluido'), 'fim'), n = opFeitasTodas ? 30 : 5;
  const resumo = naFila.length ? `${opPl(naFila.length, 'ordem', 'ordens')} · a fila toda termina ${dataHora(Math.max(...fila.map(x => x.fim)))}` : '';
  const proxima = naFila.length && naFila.length === fila.length ? naFila[0] : null;   // nada imprimindo: a primeira da fila é a próxima
  const manut = opFaixaManut(), produzir = opFaixaSugestoes(sug);
  const nImp = numImpressoras(), previsao = nImp > 1 ? `A previsão considera as ${nImp} impressoras rodando sem parar, cada uma com uma ordem por vez.` : 'A previsão considera a impressora rodando sem parar, uma ordem por vez.';
  // com a fila pela data de entrega, o alto diz como a fila anda
  return '<div class="op-producao">' + head('Produção', filaPelaEntrega() ? 'A fila segue a data de entrega. ' + previsao : previsao, opBtnNovaOrdem) +
    opFaixaFilaNova() + opBloco('producao') +
    (manut || produzir ? `<div class="op-faixas${manut && produzir ? ' duas' : ''}">${manut}${produzir}</div>` : '') +
    `<div class="panel" id="op-fila"><h2>Fila da impressora${resumo ? ` <small>${resumo}</small>` : ''}</h2>${naFila.length
      ? tabela(['', { t: 'Produto', nome: 1 }, { t: 'Qtd', r: 1 }, { t: 'Tempo', r: 1 }, 'Filamento', 'Termina', 'Prazo', ''], naFila.map(x => opLinhaFila(x, naFila, x === proxima, mat.por.get(x.o.id))).join(''))
      : fila.length ? '<p class="op-vazio">Nada na fila depois do que está imprimindo.</p>' : opVazioFila()}</div>` +
    `<div class="panel" id="op-feitas"><h2>Concluídas${feitas.length > n ? ` <small>as ${n} mais recentes de ${nf(feitas.length)}</small>` : ''}</h2>${feitas.length
      ? tabela(['Data', { t: 'Produto', nome: 1 }, { t: 'Qtd', r: 1 }, { t: 'Filamento usado', r: 1 }, { t: 'Custo', r: 1 }, 'Cliente', ''], feitas.slice(0, n).map(opLinhaFeita).join('')) +
        (feitas.length > n && !opFeitasTodas ? '<p class="op-mostrar"><button type="button" class="btn ghost sm" onclick="opMostrarFeitas()">Mostrar mais</button></p>' : '')
      : vazio('Nenhuma ordem concluída ainda. Quando a impressão terminar, clique em Concluir para as peças entrarem no estoque.')}</div></div>`;
};

/* ---------- Desfazer (8 s, no aviso) ----------
   Cada ação guarda a ordem como estava antes e como ficou; o Desfazer devolve o estoque com as funções de sempre
   (reabrirOrdem, excluirOrdem...) e põe de volta o que era cada campo mexido pela ação ou por essa volta (desfazer um Concluir
   mantém a hora de início). Se a ordem já não está como a ação deixou (aqui ou no outro aparelho), nada é desfeito. */
const opJaMudou = () => { opRender(); toast('Isto já mudou depois. Nada foi desfeito.', 'bad'); };
/* volta(a): devolve o estoque (reabrirOrdem). antes e depois: cópias da ordem antes e depois da ação. Se, nesse meio-tempo, o
   outro aparelho iniciou outra ordem ou usou as peças que a ação pôs no estoque, pergunta antes, como o Iniciar e o Reabrir. */
function opDesfazerOrdem(id, antes, depois, volta, msg, acerto) {
  const a = byId('ordens', id);
  if (!a || a.status !== depois.status) return opJaMudou();
  const avisos = opAvisosDesfazer(a, antes, depois, [id]);
  if (avisos.length && !confirmar(`${avisos.join('\n\n')}\n\nDesfazer mesmo assim?`)) return;
  opVoltarCampos(a, antes, depois, volta);
  opDesfazerAcerto(a, acerto);                      // o custo que a conclusão acertou no pedido volta também (versão 27)
  opRender();
  toast(msg);
}
/* O que pode surpreender ao desfazer: outra ordem imprimindo (fora as que esta volta mexe) ou peças já usadas do estoque. */
function opAvisosDesfazer(a, antes, depois, ids) {
  // com mais de uma impressora, só conta a outra ordem que imprime na mesma impressora
  const varias = numImpressoras() > 1, avisos = [], outra = antes.status === 'imprimindo' && S.ordens.find(x => x.status === 'imprimindo' && !ids.includes(x.id) && (!varias || impressoraDe(x) === impressoraDe(antes)));
  if (outra) avisos.push(varias ? `Já existe outra ordem imprimindo na impressora ${impressoraDe(antes)} (${opOrdemTxt(outra)}). Desfazendo, as duas ficam nela.`
    : `Já existe outra ordem imprimindo (${opOrdemTxt(outra)}). Desfazendo, as duas ficam imprimindo.`);
  if (depois.status === 'concluido' && antes.status !== 'concluido') { const neg = opAvisoNegativo(a).trim(); if (neg) avisos.push(neg); }
  return avisos;
}
/* Devolve o estoque (volta) e põe de volta cada campo que a ação mexeu (o que ninguém mexeu fica como está). */
function opVoltarCampos(a, antes, depois, volta) {
  const agora = copia(a);
  volta(a);
  const voltou = copia(a);
  new Set([...Object.keys(antes), ...Object.keys(depois), ...Object.keys(voltou)]).forEach(k => {
    if (k === 'id' || (iguais(antes[k], depois[k]) && iguais(agora[k], voltou[k]))) return;   // campo que ninguém mexeu fica como está
    if (k in antes) a[k] = copia(antes[k]); else delete a[k];
  });
  put('ordens', a);
}

/* Ações da fila */
/* Iniciar. Falta filamento (o estoque menos o que as que já imprimem vão gastar) ou a impressora está ocupada: pergunta antes,
   em botões grandes. passo: o que já foi respondido (1 = o filamento, 2 = a impressora ocupada). Na impressora ocupada, o cursor
   começa em "Deixar as duas imprimindo" (o OK de antes): concluir uma impressão pela metade só com um toque de propósito. */
function opIniciar(id, passo = 0, imp) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'fila') return render();
  if (passo < 1) {
    const falta = faltaParaIniciar(o);
    if (falta.length) {
      const partes = falta.map(x => `${gramas(x.falta)} de ${cor(x.f.cor)}<b>${esc(x.f.nome)}</b> (precisa ${gramas(x.g)})`);
      return perguntar('Falta filamento', `Para <b>${esc(opOrdemTxt(o))}</b> falta${falta.length > 1 ? 'm' : ''} ${partes.join(' e ')}.`, [
        { rotulo: 'Comprei ' + falta[0].f.nome, cls: '', fn: () => cadNovaCompra(falta[0].id) },
        { rotulo: 'Iniciar assim mesmo', fn: () => opIniciar(id, 1, imp) },
        { rotulo: 'Cancelar' }]);
    }
  }
  // mais de uma impressora: até N ordens imprimem juntas, sem a pergunta; a ordem vai para a impressora pedida (a do cartão da impressora
  // livre), se ela ainda estiver livre, ou para a primeira livre. Todas ocupadas: pergunta qual concluir antes
  const n = numImpressoras();
  let k = 0;
  if (n > 1) {
    const livres = impressorasLivres([o.id]), pedida = Math.round(num(imp));
    k = livres.includes(pedida) ? pedida : livres[0] || 0;
    if (!k) {
      const imps = filaProducao().filter(x => x.o.status === 'imprimindo' && x.o.id !== o.id).sort((a, b) => a.fim - b.fim).map(x => x.o);
      return perguntar('As impressoras estão ocupadas', `As ${nf(n)} impressoras estão imprimindo: ${imps.map(x => `<b>${esc(opOrdemTxt(x))}</b> (impressora ${impressoraDe(x)})`).join(', ')}.`, [
        ...imps.slice(0, 3).map((x, i) => ({ rotulo: `Concluir ${opOrdemTxt(x)} e iniciar esta`, ...(i ? {} : { cls: '' }), fn: () => opConcluirEIniciar(x.id, id) })),
        { rotulo: 'Cancelar', foco: true }]);
    }
  } else {
    const outra = passo < 2 && S.ordens.find(x => x.status === 'imprimindo' && x.id !== o.id);
    if (outra) {
      return perguntar('A impressora está ocupada', `<b>${esc(opOrdemTxt(outra))}</b> está imprimindo.`, [
        { rotulo: 'Concluir a atual e iniciar esta', cls: '', fn: () => opConcluirEIniciar(outra.id, id) },
        { rotulo: 'Deixar as duas imprimindo', fn: () => opIniciar(id, 2), foco: true },
        { rotulo: 'Cancelar' }]);
    }
  }
  const antes = copia(o), marca = marcaDesfazer();
  iniciarOrdem(o, k || undefined);
  const depois = copia(o);
  opRender();
  avisoDesfazer('Impressão iniciada: ' + opOrdemTxt(o) + (n > 1 ? ` (impressora ${impressoraDe(o)})` : '') + '.', marca,
    () => opDesfazerOrdem(id, antes, depois, a => reabrirOrdem(a, 'fila'), 'Desfeito: a ordem voltou para a fila.'));
}
/* Concluir uma ordem que iniciou há menos de 2 minutos quase sempre é toque errado: pergunta antes (devolve true se perguntou).
   Não pergunta quando a impressão inteira leva até 6 minutos ou o produto não tem tempo cadastrado. */
function opComecouAgora(o, seguir) {
  const ms = Date.now() - (Date.parse(o.inicio) || 0), p = byId('produtos', o.produtoId);
  if (o.status !== 'imprimindo' || !o.inicio || ms > 120000 || !(p && num(p.horas) * num(o.qtd) > 0.1)) return false;
  const ha = ms < 60000 ? 'há ' + opPl(Math.max(1, Math.round(ms / 1000)), 'segundo', 'segundos') : 'há 1 minuto';
  perguntar('Iniciou agora mesmo', `<b>${esc(opOrdemTxt(o))}</b> iniciou ${ha}. Já terminou mesmo?`,
    [{ rotulo: 'Não, foi engano', foco: true }, { rotulo: 'Sim, concluir', cls: '', fn: seguir }]);
  return true;
}
/* ---------- A peça escrita sem o tempo e o filamento (versão 27) ----------
   Antes de concluir a ordem de uma peça escrita que ainda não tem o tempo ou o filamento (pecaSemConta, em calc.js: o Concluir, o "Concluir e iniciar
   a próxima" e o "Uma parte"), esta janela pede o tempo e as gramas de UMA peça, ou o arquivo do fatiador (o mesmo quadro do produto, que divide pelas
   peças da placa). Eles ficam na peça, numa gravação à parte (viram o custo dela pelos valores da Configuração: custoProduto não muda), e então
   seguir() conclui como sempre. A prévia mostra o tempo e o filamento da ordem inteira, o custo e, na ordem de um pedido, o lucro que o pedido passa
   a ter. Nada é gravado até a pessoa confirmar; Cancelar volta sem concluir. o: { titulo, botao } ("Uma parte" usa Continuar). */
function opPedirConta(id, seguir, o = {}) {
  const ord = byId('ordens', id), p = ord && byId('produtos', ord.produtoId);
  if (!ord || !ORDEM_ATIVA(ord) || !p) return render();
  const pid = p.id, q = Math.max(1, Math.round(num(ord.qtd))), titulo = o.titulo || 'Concluir', mats = (Array.isArray(p.materiais) ? p.materiais : []).filter(m => m && m.filamentoId);
  if (typeof cadFatiadoAtual !== 'undefined') { cadFatiadoAtual = null; cadFatiadoSeq++; }   // leitura do fatiador de uma janela anterior não vale para esta
  const cc = cadCamposCusto(p, false), v0 = vendaDaOrdem(ord);
  openForm({
    title: `${titulo}: ${opOrdemTxt(ord)}`,
    registro: ['produtos', pid],
    saveLabel: o.botao || 'Concluir', foco: 'horas', fatiadoDe: 'desta peça',
    fields: [
      { type: 'html', html: `<p class="hint op-conta-txt">${v0 ? `Esta peça foi escrita no ${esc(opPedidoTxt(v0))}` : 'Esta peça foi escrita na ordem'} e ainda não tem o tempo e o filamento. Eles viram o custo dela.</p>` },
      ...cc.fatiado,
      cc.materiais,
      { ...cc.horas, label: 'Tempo de impressão de uma peça', hint: q > 1 ? `De uma peça: esta ordem tem ${nf(q)}. Pode digitar 2,5 ou 2h30` : 'Pode digitar 2,5 ou 2h30' },
    ],
    vals: { materiais: mats.map(m => ({ filamentoId: m.filamentoId, pesoG: num(m.pesoG) || '' })), horas: num(p.horas) > 0 ? num(p.horas) : '' },
    preview: d => opPreviaConta(d, id, pid, q),
    save: d => {
      const at = byId('ordens', id), pAt = byId('produtos', pid);
      if (!at || !ORDEM_ATIVA(at) || !pAt) { toast('Esta ordem mudou no outro aparelho enquanto a janela estava aberta (foi concluída, voltou ou saiu da fila). Nada foi gravado.', 'bad'); return; }
      const materiais = (d.materiais || []).filter(m => m.filamentoId && m.pesoG > 0).map(m => ({ filamentoId: m.filamentoId, pesoG: m.pesoG }));
      if (!(num(d.horas) > 0) || !materiais.length) { toast('Informe o tempo de impressão e o filamento de uma peça (ou leia o arquivo do fatiador).', 'bad'); return false; }
      pAt.materiais = materiais; pAt.horas = num(d.horas);
      put('produtos', pAt);
      setTimeout(seguir, 0);                                           // conclui depois de a janela fechar (a conclusão é outra gravação)
    },
  });
  if (FORM && FORM.form) { FORM.form.classList.add('op-conta-form'); tocarSeleciona(FORM.form); manterCursorNoCampo(FORM.form); }
}
/* A prévia da janela do tempo e do filamento: a ordem inteira (o tempo, o filamento e o custo) e, na ordem de um pedido, o lucro dele com o custo novo
   da peça (o que o acerto do custo vai pôr no pedido). */
function opPreviaConta(d, id, pid, q) {
  const p = byId('produtos', pid) || {}, peca = { ...p, materiais: (d.materiais || []).filter(m => m.filamentoId && m.pesoG > 0), horas: num(d.horas) }, c = custoProduto(peca);
  const v = vendaDaOrdem(byId('ordens', id)), linhas = v && Array.isArray(v.itens) ? v.itens.filter(i => i && i.produtoId === pid) : [];
  const lucro = linhas.length ? num(v.lucro) - soma(linhas, i => c.custo * num(i.qtd) - num(i.custo)) : null;
  return `<div class="calc op-conta-calc"><h4>${q > 1 ? `As ${nf(q)} peças desta ordem` : 'Esta peça'}</h4>
    <div><span>Tempo de impressão</span><b class="${peca.horas > 0 ? '' : 'aviso'}">${peca.horas > 0 ? horasFmt(peca.horas * q) : 'falta o tempo'}</b></div>
    <div><span>Filamento</span><b class="${c.pesoG > 0 ? '' : 'aviso'}">${c.pesoG > 0 ? gramas(c.pesoG * q) : 'falta o filamento'}</b></div>
    <div><span>Custo por peça</span><b>${brl(c.custo)}</b></div>${q > 1 ? `<div class="tot"><span>Custo da ordem</span><b>${brl(c.custo * q)}</b></div>` : ''}
    ${lucro !== null ? `<div class="tot"><span>Lucro do ${esc(opPedidoTxt(v))}</span><b class="${comSinal(lucro)}">${brl(lucro)}</b></div>` : ''}</div>${avisoConferirCusto()}`;
}
/* Depois da conclusão, numa gravação à parte (novoGrupo): o custo das peças escritas do pedido da ordem passa a ser o da produção
   (acertarCustoDoPedido, em calc.js; o produto do catálogo continua com o custo do dia da venda). Se essa gravação não entrar (o pedido mudou no outro
   aparelho), o aviso diz para usar "Usar o custo da produção" nos detalhes do pedido. Devolve o que mudou (o Desfazer da conclusão volta). */
function opAcertarPedido(o) {
  const v = vendaDaOrdem(o);
  if (!v || !ehPecaEscrita(byId('produtos', o.produtoId)) || !acertoDoPedido(v).length) return [];
  novoGrupo();
  const a = acertarCustoDoPedido(v), g = grupoAtual, vid = v.id, txt = opPedidoTxt(v);
  if (g && g.ops.size) g.explicar = () => {
    if (acertoDoPedido(byId('vendas', vid)).length) toast(`O custo do ${txt} não foi acertado: ele mudou no outro aparelho. Nos detalhes do pedido, use “Usar o custo da produção”.`, 'warn');
    return true;
  };
  novoGrupo();
  return a;
}
/* O Desfazer de uma conclusão volta também o custo que ela acertou no pedido (numa gravação à parte; se o pedido mudou depois, fica como está). */
function opDesfazerAcerto(o, ac) {
  if (!ac || !ac.a || !ac.a.length) return;
  const v = vendaDaOrdem(o);
  if (!v) return;
  novoGrupo();
  if (desfazerAcertoDoPedido(v, ac.a) && grupoAtual) grupoAtual.semAviso = true;   // não entrou: o pedido continua com o custo da produção
  novoGrupo();
}
/* Fim da impressão. Produto com acabamento: a ordem vai para "Em acabamento"; os outros: as peças entram no estoque. A peça escrita sem o tempo e o
   filamento pede os dois antes (opPedirConta); a ordem de um pedido que fica pronta avisa "Pronta: 2× Troféu para Elis (pedido nº 12)."; e o custo
   das peças escritas do pedido é acertado pela produção, numa gravação à parte (opAcertarPedido). */
function opConcluir(id, certeza, comConta) {
  const o = byId('ordens', id);
  if (!o || !ORDEM_ATIVA(o)) return render();      // já impressa (em outro aparelho, por exemplo): só redesenha
  if (certeza !== true && opComecouAgora(o, () => opConcluir(id, true))) return;
  if (comConta !== true && pecaSemConta(byId('produtos', o.produtoId))) return opPedirConta(id, () => opConcluir(id, true, true));
  const temProduto = !!byId('produtos', o.produtoId), antes = copia(o), marca = marcaDesfazer();
  concluirOrdem(o);
  const depois = copia(o), usado = gramas(soma(o.consumo, 'g'));
  opRender();
  const msg = !temProduto ? 'Ordem concluída. O produto foi excluído, por isso o estoque não mudou.'
    : o.status === 'acabamento' ? `Impressão terminada: a ordem foi para Em acabamento. Filamento usado: ${usado}.`
      : opProntaTxt(o) || `${opPl(o.qtd, 'peça entrou', 'peças entraram')} no estoque de prontas. Filamento usado: ${usado}.`;
  const ac = { a: [] };
  avisoDesfazer(msg, marca, () => opDesfazerOrdem(id, antes, depois, a => reabrirOrdem(a, antes.status === 'imprimindo' ? 'imprimindo' : 'fila'),
    antes.status === 'imprimindo' ? 'Desfeito: a ordem voltou a imprimir, com a mesma hora de início.' : 'Desfeito: a ordem voltou para a fila.', ac));
  ac.a = opAcertarPedido(o);                         // depois do aviso: a gravação do acerto não segue o Desfazer da conclusão
}
/* Concluir a que imprime e iniciar a próxima, em 1 clique: duas gravações separadas (se o outro aparelho já concluiu, o início
   da próxima entra assim mesmo). Desfazer volta as duas, conferindo antes se nada mudou. Na hora de fazer, confere de novo se
   outra ordem passou a imprimir (iniciada no outro aparelho com a pergunta ou a tela parada): então esta é concluída, como foi
   pedido, e a próxima pergunta antes (a impressora está ocupada). */
function opConcluirEIniciar(id, prox, certeza, comConta) {
  const o = byId('ordens', id), p = byId('ordens', prox);
  const jaConcluida = !!o && ORDEM_IMPRESSA(o);          // o outro aparelho concluiu antes (e a tela ainda não tinha mudado)
  if (!o || (o.status !== 'imprimindo' && !jaConcluida)) return render();
  if (!jaConcluida && certeza !== true && opComecouAgora(o, () => opConcluirEIniciar(id, prox, true))) return;
  // a peça escrita sem o tempo e o filamento: a janela pede os dois antes (versão 27)
  if (!jaConcluida && comConta !== true && pecaSemConta(byId('produtos', o.produtoId))) return opPedirConta(id, () => opConcluirEIniciar(id, prox, true, true));
  // com mais de uma impressora, a próxima vai para a impressora que acabou de ficar livre (a outra que imprime só atrapalha se for nela)
  const kImp = numImpressoras() > 1 ? impressoraDe(o) : 0;
  const outra = !!p && p.status === 'fila' && S.ordens.find(x => x.status === 'imprimindo' && x.id !== id && x.id !== prox && (!kImp || impressoraDe(x) === kImp));
  if (outra) {
    if (!jaConcluida) opConcluir(id, true);
    else { opRender(); toast(`A ordem de ${opOrdemTxt(o)} já tinha sido concluída em outro aparelho.`, 'warn'); }
    return opIniciar(prox, 1);
  }
  const temProduto = !!byId('produtos', o.produtoId), antesA = copia(o), marca = marcaDesfazer();
  if (!jaConcluida) concluirOrdem(o);
  const depoisA = copia(o);
  novoGrupo();
  const inicia = !!p && p.status === 'fila', antesB = inicia ? copia(p) : null;
  if (inicia) iniciarOrdem(p, kImp || undefined);
  const depoisB = inicia ? copia(p) : null;
  opRender();
  if (jaConcluida && !inicia) return;
  const txtA = opOrdemTxt(antesA), txtB = inicia ? opOrdemTxt(p) : '';
  const feito = jaConcluida ? 'A ordem já tinha sido concluída em outro aparelho.' : !temProduto ? 'Ordem concluída.'
    : o.status === 'acabamento' ? `${txtA} foi para Em acabamento.` : opProntaTxt(o) || `${opPl(o.qtd, 'peça entrou', 'peças entraram')} no estoque de prontas.`;
  const ac = { a: [] };
  avisoDesfazer(`${feito}${inicia ? ' Iniciou: ' + txtB + '.' : ''}`, marca, () => {
    const a = byId('ordens', id), b = inicia ? byId('ordens', prox) : null;
    if ((inicia && (!b || b.status !== 'imprimindo')) || (!jaConcluida && (!a || a.status !== depoisA.status))) return opJaMudou();
    const avisos = jaConcluida ? [] : opAvisosDesfazer(a, antesA, depoisA, [id, prox]);
    if (avisos.length && !confirmar(`${avisos.join('\n\n')}\n\nDesfazer mesmo assim?`)) return;
    // a próxima volta para a fila e a ordem volta a imprimir em gravações separadas: se a conclusão não valeu (o outro aparelho
    // já tinha concluído), a volta dela também não vale, e a da próxima vale assim mesmo
    if (b) { opVoltarCampos(b, antesB, depoisB, x => reabrirOrdem(x, 'fila')); novoGrupo(); }
    if (!jaConcluida) { opVoltarCampos(a, antesA, depoisA, x => reabrirOrdem(x, 'imprimindo')); opDesfazerAcerto(a, ac); }
    opRender();
    toast(jaConcluida ? 'Desfeito: a próxima voltou para a fila.' : `Desfeito: ${inicia ? 'a próxima voltou para a fila e ' : ''}a ordem voltou a imprimir, com a mesma hora de início.`);
  });
  // só uma das duas gravações não valeu (o outro aparelho mexeu antes): o aviso conta como as duas ordens ficaram, e o Desfazer
  // fica para a parte que entrou
  const gs = FILA.filter(g => g.n > marca), gA = gs.find(g => g.ops.has('ordens/' + id)), gB = gs.find(g => g.ops.has('ordens/' + prox));
  if (gA && gB) gA.explicar = gB.explicar = (recusas, naTela) => opExplicarConcluirEIniciar(recusas, naTela, { id, prox, gA, gB, txtA, txtB, feito, antesA, depoisA, antesB, depoisB });
  // o custo das peças escritas do pedido, numa terceira gravação (versão 27)
  if (!jaConcluida) ac.a = opAcertarPedido(o);
}
/* A ordem recusada é lida da cópia do banco (como o outro aparelho a deixou: na tela ela ainda pode estar com um Desfazer daqui que
   não vai valer); a outra, da tela (com o Desfazer daqui, se houve). */
function opExplicarConcluirEIniciar(recusas, naTela, x) {
  if (recusas.length !== 1) return false;                         // as duas não valeram: o aviso de sempre
  const doBanco = id => (BASE.get('ordens/' + id) || {}).d || null, deA = recusas[0].g === x.gA;
  const a = deA ? doBanco(x.id) : byId('ordens', x.id), b = deA ? byId('ordens', x.prox) : doBanco(x.prox);
  const imp = S.ordens.filter(o => o.id !== x.id && o.id !== x.prox && o.status === 'imprimindo').length + [a, b].filter(o => o && o.status === 'imprimindo').length;
  const duas = imp > numImpressoras() ? ` Agora há ${nf(imp)} ordens imprimindo: confira.` : '';
  if (deA) {
    // a conclusão não valeu; o início da próxima, sim (a não ser que já tenha sido desfeito)
    const situ = !a ? `Outro aparelho excluiu a ordem de ${x.txtA} pouco antes.` : ORDEM_IMPRESSA(a) ? `A ordem de ${x.txtA} já tinha sido concluída em outro aparelho.`
      : a.status === 'imprimindo' ? `Outro aparelho mexeu na ordem de ${x.txtA} pouco antes, e ela continua imprimindo.` : `Outro aparelho voltou a ordem de ${x.txtA} para a fila pouco antes.`;
    const iniciou = !!b && b.status === 'imprimindo' && b.inicio === x.depoisB.inicio;
    const msg = `${situ}${iniciou ? ` Iniciou: ${x.txtB}.` : b && b.status === 'fila' ? ` ${x.txtB} está na fila.` : ''}${duas}`;
    if (!iniciou || !naTela) { toast(msg, 'warn'); return true; }
    toast(msg, 'warn', { rotulo: 'Desfazer', grupos: [x.gB], fn: () => {
      const y = byId('ordens', x.prox);
      if (!y || y.status !== 'imprimindo') return opJaMudou();
      opVoltarCampos(y, x.antesB, x.depoisB, z => reabrirOrdem(z, 'fila'));
      opRender();
      toast('Desfeito: a próxima voltou para a fila.');
    } });
    return true;
  }
  // a conclusão valeu e o início da próxima não
  const msg = `${x.feito} ${x.txtB} não foi iniciada: outro aparelho mexeu nela pouco antes, e a tela já mostra como ela ficou.${duas}`;
  if (!a || a.status !== x.depoisA.status || !naTela) { toast(msg, 'warn'); return true; }
  toast(msg, 'warn', { rotulo: 'Desfazer', grupos: [x.gA], fn: () => opDesfazerOrdem(x.id, x.antesA, x.depoisA, z => reabrirOrdem(z, 'imprimindo'), 'Desfeito: a ordem voltou a imprimir, com a mesma hora de início.') });
  return true;
}
/* Passar na frente: a posição desta ordem fica menor que a de todas as que usam a impressora e, com a fila pela data de entrega, ela fica
   urgente até a impressão terminar (passarNaFrente, em calc.js). Os caminhos que passam por aqui também: Trocar na Próxima, Escolher outra e o
   "Na frente" do Painel. Desfazer devolve o lugar e a urgência de antes. */
function opFrente(id) {
  const o = byId('ordens', id), fila = filaProducao().filter(x => x.o.status === 'fila');
  // a primeira da fila: com a fila pela data, se ainda não é urgente, fica urgente (segura a vez: uma ordem nova de entrega mais cedo não passa dela)
  const primeira = !!fila.length && fila[0].o.id === id, segura = primeira && filaPelaEntrega() && !!o && !urgenteNaFila(o);
  if (!o || o.status !== 'fila' || !fila.length || (primeira && !segura)) return render();
  const antes = o.ordem, urgAntes = o.urgente, ordAntes = o.ordemAntes, marca = marcaDesfazer();
  passarNaFrente(o);
  opRender();
  // o aviso curto (2 linhas no celular de 360 px, como os de sempre)
  avisoDesfazer(!filaPelaEntrega() ? 'Passou para a frente: ' + opOrdemTxt(o) + '. É a próxima.' : `Urgente: ${opOrdemTxt(o)}. ${segura ? 'Continua a próxima.' : 'É a próxima.'}`, marca, () => {
    const a = byId('ordens', id);
    if (!a || a.status !== 'fila') return opJaMudou();
    a.ordem = antes;
    if (urgAntes === undefined) delete a.urgente; else a.urgente = urgAntes;
    if (ordAntes === undefined) delete a.ordemAntes; else a.ordemAntes = ordAntes;      // (a posição de antes da urgência, se já tinha)
    put('ordens', a);
    opRender();
    toast('Desfeito: a ordem voltou para o lugar de antes.');
  });
}
/* Tirar a urgência (no ⋯ da ordem urgente, com a fila pela data de entrega): ela volta para o lugar da data dela, com Desfazer. Com a fila pela
   data desligada no outro aparelho com o ⋯ aberto, só a marca sai (tirarUrgencia, em calc.js). */
function opTirarUrgencia(id) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'fila' || !urgenteNaFila(o)) return render();
  const antes = o.ordem, ordAntes = o.ordemAntes, marca = marcaDesfazer();
  tirarUrgencia(o);
  opRender();
  // o aviso curto (2 linhas no celular de 360 px)
  avisoDesfazer(`Sem urgência: ${opOrdemTxt(o)}, ${opLugarCurto(id)}.`, marca, () => {
    const a = byId('ordens', id);
    if (!a || a.status !== 'fila' || urgenteNaFila(a)) return opJaMudou();
    a.ordem = antes;
    if (ordAntes !== undefined) a.ordemAntes = ordAntes;                               // (e a posição de antes de passar na frente)
    a.urgente = true;
    put('ordens', a);
    opRender();
    toast('Desfeito: a ordem voltou a ser urgente.');
  });
}
/* Acabamento terminado: as peças entram no estoque de prontas (o material já tinha saído no fim da impressão). */
function opAcabamentoPronto(id) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'acabamento') return render();
  const temProduto = !!byId('produtos', o.produtoId), antes = copia(o), marca = marcaDesfazer();
  concluirOrdem(o);
  const depois = copia(o);
  opRender();
  // a ordem de um pedido: "Pronta: 2× Troféu para Elis (pedido nº 12)." (versão 27)
  avisoDesfazer(!temProduto ? 'Acabamento pronto. O produto foi excluído, por isso o estoque não mudou.' : opProntaTxt(o) || `Acabamento pronto: ${opPl(o.qtd, 'peça entrou', 'peças entraram')} no estoque de prontas.`,
    marca, () => opDesfazerOrdem(id, antes, depois, a => reabrirOrdem(a, 'acabamento'), 'Desfeito: a ordem voltou para Em acabamento.'));
  // o acerto do custo já entra no fim da impressão; aqui, só se ainda faltava (a impressão concluída numa aba antiga): a ordem continua impressa
  // depois do Desfazer, então o acerto fica
  opAcertarPedido(o);
}
/* Peças que estragaram no acabamento (na pintura, na colagem…): o filamento gasto entra em Falhas, as horas de máquina
   continuam contando e a ordem volta para a fila para imprimir de novo. */
function opRefazer(id) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'acabamento') return render();
  const g = soma(o.consumo, 'g');
  if (!confirmar(`As peças de ${opOrdemTxt(o)} estragaram no acabamento?\n\nO filamento usado (${gramas(g)}) continua gasto e entra em Falhas; as horas de impressão continuam no horímetro. A embalagem e os outros insumos voltam para o estoque.\n\nA ordem volta para a fila para imprimir de novo.`)) return;
  refazerOrdem(o);
  opRender();
  // com a fila pela data de entrega ela volta urgente (refazerOrdem): o aviso diz (o selo "Urgente" aparece na fila)
  toast(urgenteNaFila(o) ? `Registrado: ${gramas(g)} foram para Falhas e a ordem voltou urgente para a fila.` : `Registrado: ${gramas(g)} de filamento foram para Falhas e a ordem voltou para a fila.`);
}
/* Falhou em 3 toques (ordem imprimindo, de produto com filamento): o motivo em 8 botões, as gramas já calculadas pelo tempo
   impresso (à vista e dá para trocar: a estimativa pelo tempo pode não bater com a balança) e a saída no próprio botão:
   Imprimir de novo agora, Voltar para a fila ou Continua imprimindo. Cada filamento perdido vira uma falha com o código fixo
   da etapa de antes (codigoFalha: a ordem, o filamento e o n de quando a janela abriu, nCodigoFalha), e a perda dos dois
   filamentos de uma peça de duas cores conta como uma falha só. O cursor começa no primeiro motivo (no computador). Outra ordem,
   ou ordem sem filamento: a janela de sempre. */
const opMatsDaOrdem = (p, q) => {
  const m = new Map();
  (p.materiais || []).forEach(x => { if (byId('filamentos', x.filamentoId) && num(x.pesoG) > 0) m.set(x.filamentoId, num(m.get(x.filamentoId)) + num(x.pesoG) * q); });
  return [...m].map(([id, g]) => ({ f: byId('filamentos', id), id, g }));
};
function opFalhou(id, avulsaTambem) {
  const o = byId('ordens', id);
  if (!o) return render();
  const p = byId('produtos', o.produtoId), q = num(o.qtd), mats = p ? opMatsDaOrdem(p, q) : [];
  if (!mats.length || o.status !== 'imprimindo') { const m = p && (p.materiais || [])[0]; return opNovaFalha(o.produtoId, m ? m.filamentoId : '', o.id); }
  const x = filaProducao().find(y => y.o.id === id), a = opAndamento(x), fr = a.semConta ? 1 : Math.min(1, Math.max(0.02, a.pct / 100)), uma = opMatsDaOrdem(p, 1);
  // como a ordem estava ao abrir a janela: o código das falhas e a conferência de que nada mudou no outro aparelho
  const n0 = falhasDaOrdem(o), nCod = nCodigoFalha(o), vistos = codigosNaTela('falhas'), inicio0 = o.inicio;
  const mostra = f => mats.map(m => gramas(Math.round(m.g * f))).join(' + ');
  const ultima = S.falhas.filter(f => f.ordemId === o.id).sort((u, v) => String(v.criadoEm || '').localeCompare(String(u.criadoEm || '')))[0];
  const jaTem = !n0 ? '' : `<p class="aviso txt-sm" style="margin:0">Esta ordem já tem ${opPl(n0, 'falha registrada', 'falhas registradas')}${ultima
    ? `: a última, ${gramas(ultima.gramas)}${byId('filamentos', ultima.filamentoId) ? ' de ' + esc(byId('filamentos', ultima.filamentoId).nome) : ''}, ${opQuando(ultima)}${opPorFalha(ultima)}` : ''}. Registre de novo só se for outra.</p>`;
  const chip = (i, html, modo, on) => `<button type="button" class="op-chip${on ? ' on' : ''}" data-i="${i}" data-modo="${modo}" onclick="opChipPerda(this)">${html}</button>`;
  const perdas = `<div class="op-rot2">Quanto se perdeu</div><div class="op-chips tres">${a.semConta ? '' : chip('t', `${pct(Math.round(fr * 100))} já impresso<small>${mostra(fr)}</small>`, 'peloTempo', true)}${q > 1 ? chip('u', `1 peça<small>${uma.map(m => gramas(m.g)).join(' + ')}</small>`, 'uma', false) : ''}${chip('a', `${q > 1 ? 'A ordem toda' : 'A peça inteira'}<small>${mostra(1)}</small>`, 'tudo', a.semConta)}</div>
    <div class="op-perdas">${mats.map((m, i) => `<div class="op-perda"><span>${cor(m.f.cor)}${esc(m.f.nome)} <span class="muted txt-sm">tem ${gramas(m.f.estoqueG)}</span></span><span class="op-un" data-un="g"><input type="text" inputmode="decimal" autocomplete="off" name="g${i}" data-volta="g-${esc(m.id)}" data-num="1" data-perda="1" data-pelo-tempo="${m.g * fr}" data-uma="${(uma[i] || m).g}" data-tudo="${m.g}" aria-label="Gramas de ${esc(m.f.nome)}" value="${Math.round(m.g * fr)}"></span></div>`).join('')}</div>`;
  openForm({
    title: 'Falhou: ' + opOrdemTxt(o), saveLabel: 'Imprimir de novo agora', foco: 'op-motivo-1',
    // a janela voltou com o que foi digitado (voltarComDigitado): o motivo escolhido acende de novo. As gramas voltam pelo filamento
    // (data-volta): se o outro aparelho trocou o produto da ordem, as de um filamento não caem no campo de outro
    aoVoltar: form => { const v = (campoDoForm(form, 'motivo') || {}).value; $$('#op-motivos .op-chip', form).forEach(b => b.classList.toggle('on', !!v && b.dataset.v === v)); },
    extra: '<div class="op-rodape">E a ordem? Escolha e a falha já fica registrada.</div><button type="button" class="btn ghost op-manter" data-i="continua" onclick="opSaidaFalha(this.dataset.i)">Continua imprimindo</button><button type="button" class="btn ghost op-manter" data-i="fila" onclick="opSaidaFalha(this.dataset.i)">Voltar para a fila</button>',
    fields: [
      ...(avulsaTambem ? [{ type: 'html', html: '<div class="op-sub">Não foi esta? <button type="button" class="link" onclick="opFalhaAvulsa()">Registrar falha de outra peça</button></div>' }] : []),
      ...(jaTem ? [{ type: 'html', html: jaTem }] : []),
      { type: 'html', html: `<div class="op-rot2">O que aconteceu?</div><div class="op-chips" id="op-motivos">${opMotivos.map((m, i) => `<button type="button" class="op-chip"${i ? '' : ' name="op-motivo-1"'} data-i="m${i}" data-v="${esc(m)}" onclick="opChipMotivo(this)">${esc(m)}</button>`).join('')}</div>` },
      { type: 'html', html: perdas },
      { type: 'html', html: `<details class="op-det"><summary>Data e observação</summary><div class="grid"><div><label for="op-fdata">Data</label><input id="op-fdata" type="date" name="data" min="2000-01-01" max="2099-12-31" value="${hoje()}"></div><div><label for="op-fobs">Observação</label><input id="op-fobs" type="text" name="obs"></div></div></details><input type="hidden" name="motivo" value=""><input type="hidden" name="saida" value="denovo">` },
    ],
    save: (d, form) => {
      const el = form.elements, motivo = el.namedItem('motivo').value, saida = el.namedItem('saida').value || 'denovo';
      el.namedItem('saida').value = 'denovo';                         // o próximo Enter volta a ser o botão vermelho
      if (!motivo) { $('#op-motivos', form).classList.add('erro'); toast('Toque no que aconteceu.', 'bad'); return false; }
      const ls = mats.map((m, i) => ({ ...m, g: num(el.namedItem('g' + i).value) })).filter(m => m.g > 0);
      if (!ls.length) { toast('Informe quantos gramas se perderam.', 'bad'); return false; }
      // o outro aparelho já registrou esta mesma falha com a janela aberta: nada em dobro
      const codigos = ls.map(m => codigoFalha({ id }, m.id, nCod, vistos)), ja = codigos.map(c => byId('falhas', c)).find(Boolean);
      if (ja) {
        const f = byId('filamentos', ja.filamentoId);
        toast(`Outro aparelho já registrou esta falha (${gramas(ja.gramas)}${f ? ' de ' + f.nome : ''}) enquanto esta janela estava aberta. Nada foi gravado em dobro: confira em Falhas e registre de novo, se for outra.`, 'bad');
        return;
      }
      const at = byId('ordens', id);
      if (!at || at.status !== 'imprimindo' || at.inicio !== inicio0 || falhasDaOrdem(at) !== n0 || at.produtoId !== p.id || num(at.qtd) !== q) {
        // ainda imprimindo: a janela volta com o que foi digitado (o motivo e as gramas), com a ordem como está agora
        return voltarComDigitado('Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta. Nada foi gravado: a janela voltou com o que você digitou. Confira e registre de novo.',
          'Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta. Nada foi gravado: confira e registre de novo, se ainda precisar.',
          () => { const a = byId('ordens', id); if (a && a.status === 'imprimindo') opFalhou(id, avulsaTambem); });
      }
      const antes = copia(at), marca = marcaDesfazer();
      // a saída da ordem primeiro, já com a contagem de falhas, numa gravação que confere a versão que este aparelho conhece (se o
      // outro aparelho mexeu na ordem antes, só ela não vale); depois as falhas e a baixa do filamento, numa gravação sem a
      // ordem, que entram de qualquer jeito (o filamento se perdeu). Continua imprimindo: a contagem sozinha (putContagem).
      const muda = saida !== 'continua';
      // imprimir de novo: na mesma impressora (com mais de uma). Voltar para a fila: com a fila pela data de entrega, urgente (já tinha começado)
      if (muda) { const imp = at.impressora; reabrirOrdem(at, 'fila', saida === 'fila'); if (saida === 'denovo') iniciarOrdem(at, imp); at.falhas = n0 + 1; put('ordens', at); novoGrupo(); }
      const dados = { data: el.namedItem('data').value || hoje(), produtoId: p.id, motivo, obs: el.namedItem('obs').value.trim(), ordemId: id, contada: muda };
      const ids = [];
      ls.forEach((m, i) => ids.push(registrarFalha({ ...dados, id: codigos[i], filamentoId: m.id, gramas: m.g, evento: ids[0] || '' }).id));
      const depois = copia(byId('ordens', id) || at), feito = `Falha registrada (${gramas(soma(ls, 'g'))}, ${motivo}).`;
      // voltar para a fila: com a fila pela data de entrega ela volta urgente, e o aviso diz
      const volta = urgenteNaFila(depois) ? 'A ordem voltou urgente para a fila.' : 'A ordem voltou para a fila.';
      avisoDesfazer(`${feito} ${saida === 'denovo' ? 'A impressão recomeçou agora.' : saida === 'fila' ? volta : 'A ordem continua imprimindo.'}`,
        marca, () => opDesfazerFalha(id, ids, antes, depois));
      // a ordem tinha mudado no outro aparelho e este ainda não sabia: a falha entrou e só a saída da ordem não valeu. O aviso conta
      // isso (sem mandar repetir) e a falha que entrou continua com Desfazer
      const gs = FILA.filter(g => g.n > marca), gOrdem = muda ? gs.find(g => g.ops.has('ordens/' + id)) : null;
      const gFalha = gs.find(g => [...g.ops.keys()].some(k => k.startsWith('falhas/')));
      if (gOrdem && gFalha) gOrdem.explicar = gFalha.explicar = (recusas, naTela) => {
        if (recusas.length !== 1 || recusas[0].g !== gOrdem) return false;
        // a ordem como o outro aparelho a deixou (a cópia do banco); as falhas, como estão na tela (com o Desfazer daqui, se houve)
        const a = (BASE.get('ordens/' + id) || {}).d, vivas = ids.filter(n => byId('falhas', n));
        const ordem = !a ? 'Outro aparelho excluiu esta ordem pouco antes.' : `A ordem de ${opOrdemTxt(a)} não mudou: outro aparelho mexeu nela pouco antes, e a tela já mostra como ela ficou.`;
        if (!vivas.length) toast(`Desfeito: a falha saiu. ${ordem}`, 'warn');
        else if (!naTela) toast(`${feito} ${ordem}`, 'warn');
        else toast(`${feito} ${ordem}`, 'warn', { rotulo: 'Desfazer', grupos: [gFalha], fn: () => opDesfazerSoFalha(ids) });
        return true;
      };
    },
  });
  FORM.form.classList.add('op-falha');
}
function opChipMotivo(el) {
  const g = el.closest('.op-chips'), c = FORM && FORM.form && campoDoForm(FORM.form, 'motivo');
  $$('.op-chip', g).forEach(x => x.classList.toggle('on', x === el));
  g.classList.remove('erro');
  if (c) c.value = el.dataset.v;
  if (FORM) FORM.sujo = true;
}
function opChipPerda(el) {
  $$('.op-chip', el.closest('.op-chips')).forEach(x => x.classList.toggle('on', x === el));
  $$('[data-perda]', FORM.form).forEach(i => { i.value = paraCampo(Math.round(num(i.dataset[el.dataset.modo]))); validarNumero(i); });
  FORM.sujo = true;
}
/* A saída escolhida no rodapé: a falha já fica registrada com ela. */
function opSaidaFalha(saida) {
  const c = FORM && FORM.form && campoDoForm(FORM.form, 'saida');
  if (!c) return;
  c.value = saida;
  FORM.form.requestSubmit();
}
/* Desfazer o Falhou: as falhas saem (o filamento volta) e a ordem volta como estava, se nada mudou depois. As falhas e a ordem
   voltam em gravações separadas: se a saída da ordem não tinha valido (o outro aparelho mexeu nela antes), a volta dela também
   não vale (a ordem fica como o outro deixou), e a das falhas vale assim mesmo. */
function opDesfazerFalha(id, ids, antes, depois) {
  const b = byId('ordens', id);
  if (!b || b.status !== depois.status || b.inicio !== depois.inicio) return opJaMudou();
  ids.forEach(n => { const z = byId('falhas', n); if (z) excluirFalha(z); });
  novoGrupo();
  b.status = antes.status; b.inicio = antes.inicio;
  // e a marca de quem iniciou (e a urgência, que o "Voltar para a fila" põe com a fila pela data de entrega)
  // (e a posição, que a volta urgente pode ter acertado para a aba antiga: ordemNoLugarDela)
  ['falhas', 'inicioPor', 'impressora', 'urgente', 'ordem'].forEach(k => { if (k in antes) b[k] = copia(antes[k]); else delete b[k]; });
  put('ordens', b);
  opRender();
  toast('Desfeito: a falha saiu e a ordem voltou como estava.');
}
/* Desfazer só as falhas (a saída da ordem não tinha valido: ela ficou como o outro aparelho deixou). */
function opDesfazerSoFalha(ids) {
  const vivas = ids.map(n => byId('falhas', n)).filter(Boolean);
  if (!vivas.length) return opJaMudou();
  vivas.forEach(excluirFalha);
  opRender();
  toast('Desfeito: a falha saiu e o filamento voltou para o estoque.');
}
/* ---------- Uma parte pronta ou com defeito ----------
   Uma janela só, aberta da ordem que imprime (de mais de uma peça; o Concluir e o Falhou continuam): quantas saíram boas, quantas com
   defeito (com o motivo em botões, como no Falhou; "Outro" já vem marcado) e o que fazer com o que falta: continua na impressora, volta
   para a fila ou não vou fazer. A conta é a de concluirParte (calc.js): as boas entram no estoque (ou vão para o acabamento) numa ordem
   já concluída, as com defeito viram falha (o código fixo de cada filamento, uma falha só para as duas cores; sem defeito, nenhuma) e o
   que falta continua nesta ordem, com o mesmo prazo e cliente. Tudo numa gravação só, que confere a versão da ordem: se o outro
   aparelho mexeu nela com a janela aberta, nada entra e o aviso explica. O cursor começa em "Saíram boas" (no computador), e Desfazer
   por 8 s volta tudo como estava (também numa gravação só). */
const opRestos = [['agora', 'Continua na impressora'], ['fila', 'Volta para a fila'], ['nao', 'Não vou fazer']];
/* opParteQ: as peças da ordem; opParteBoas: a pessoa mexeu em "Saíram boas" (enquanto não mexeu, digitar em "Com defeito" tira o mesmo
   número das boas, como o + faz). */
let opParteQ = 0, opParteBoas = false;
const opParteLer = form => { const el = form.elements; return { b: Math.round(num(el.namedItem('boas').value)), r: Math.round(num(el.namedItem('ruins').value)), resto: el.namedItem('resto').value || 'agora' }; };
function opUmaParte(id, comConta) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'imprimindo') return render();
  const p = byId('produtos', o.produtoId), q = num(o.qtd);
  if (!p) { toast('O produto desta ordem foi excluído: use Concluir ou Falhou.', 'bad'); return render(); }
  if (q < 2) return opConcluir(id);
  // a peça escrita sem o tempo e o filamento: antes, a janela pede os dois (as boas são concluídas e as com defeito viram falha pelo peso) (versão 27)
  if (comConta !== true && pecaSemConta(p)) return opPedirConta(id, () => opUmaParte(id, true), { titulo: 'Uma parte', botao: 'Continuar' });
  // como a ordem estava ao abrir a janela: o código das falhas e a conferência de que nada mudou no outro aparelho
  const n0 = falhasDaOrdem(o), nCod = nCodigoFalha(o), vistos = codigosNaTela('falhas'), inicio0 = o.inicio;
  opParteQ = q; opParteBoas = false;
  const caixa = (nome, rot, v) => `<div class="op-q-${nome}" role="group" aria-label="${rot}"><label for="op-${nome}">${rot}</label><div class="op-passo"><button type="button" aria-label="Menos" data-i="${nome}-" onclick="opPartePasso('${nome}', -1)">−</button>` +
    `<input id="op-${nome}" name="${nome}" type="text" inputmode="numeric" autocomplete="off" data-num="1" data-int="1" value="${v}"><button type="button" aria-label="Mais" data-i="${nome}+" onclick="opPartePasso('${nome}', 1)">+</button></div></div>`;
  // o outro aparelho deixou a ordem com menos peças (talvez já tenha registrado esta parte) ou registrou uma falha dela desde que a janela
  // abriu: a janela não volta preenchida (salvar de novo lançaria em dobro); nada entra e o aviso diz o que mudou
  const outroRegistrou = a => (!a ? '' : num(a.qtd) < q ? `Agora a ordem tem ${opPl(a.qtd, 'peça', 'peças')}: talvez esta parte já tenha sido registrada lá.` : falhasDaOrdem(a) !== n0 ? 'Uma falha dela já foi registrada lá.' : '');
  openForm({
    title: 'Uma parte: ' + opOrdemTxt(o), saveLabel: 'Registrar', foco: 'boas',
    // o outro aparelho mexeu na ordem (a gravação voltou, ou a janela já sabe ao salvar): ela abre de novo com o que foi digitado, se a
    // ordem ainda estiver imprimindo e ninguém registrou uma parte ou uma falha dela no meio tempo
    reabrir: () => { const a = byId('ordens', id); if (a && a.status === 'imprimindo') opUmaParte(id); },
    podeVoltar: () => { const a = byId('ordens', id); return !!a && a.status === 'imprimindo' && !outroRegistrou(a); },
    voltouTexto: 'Nada foi gravado: nem as peças nem a falha. A janela voltou com o que você digitou: confira e registre de novo.',
    aoVoltar: () => opParteSincronizar(),
    fields: [
      { type: 'html', html: `<div class="op-duas">${caixa('boas', 'Saíram boas', q)}${caixa('ruins', 'Com defeito', 0)}</div>` },
      { type: 'html', html: `<div id="op-parte-motivo" hidden><div class="op-rot2">O que aconteceu com as de defeito?</div><div class="op-chips" id="op-parte-motivos">${opMotivos.map((m, i) => `<button type="button" class="op-chip${m === 'Outro' ? ' on' : ''}" data-i="m${i}" data-v="${esc(m)}" onclick="opChipMotivo(this)">${esc(m)}</button>`).join('')}</div></div>` },
      { type: 'html', html: `<div id="op-parte-resto"><div class="op-rot2">E o que falta?</div><div class="op-chips tres">${opRestos.map(([k, t]) => `<button type="button" class="op-chip${k === 'agora' ? ' on' : ''}" data-i="r-${k}" data-v="${k}" onclick="opParteResto(this)">${t}</button>`).join('')}</div></div>` +
        '<input type="hidden" name="motivo" value="Outro"><input type="hidden" name="resto" value="agora">' },
    ],
    change: (el, form) => {
      // digitar em "Com defeito" tira o mesmo número das boas (como o +), enquanto a pessoa não mexeu nas boas
      if (el && el.name === 'boas') opParteBoas = true;
      else if (el && el.name === 'ruins' && !opParteBoas) { const c = campoDoForm(form, 'boas'); c.value = String(Math.max(0, q - Math.max(0, Math.round(num(el.value))))); validarNumero(c); }
      opParteMostrar();
    },
    preview: (d, form) => {
      const { b, r, resto } = opParteLer(form), falta = q - b, mats = r > 0 ? opMatsDaOrdem(p, r) : [];
      if (b < 0 || r < 0 || b + r > q) return `<p class="neg op-parte-erro">São ${opPl(q, 'peça', 'peças')} nesta ordem: confira quantas saíram boas e com defeito.</p>`;
      if (b + r < 1) return '<p class="hint op-parte-erro">Informe quantas saíram boas ou com defeito.</p>';
      const li = (cls, ic, txt) => `<div class="${cls}">${opSvg(ic)}<span>${txt}</span></div>`;
      return `<div class="calc op-res">${b ? li('ok', 'ok', b === q ? `todas prontas: ${opDestino(p, b)} (é o Concluir)` : opDestino(p, b)) : ''}` +
        `${r ? li('bad', 'aviso', `${opPl(r, 'com defeito', 'com defeito')}: ${mats.length ? mats.map(m => gramas(m.g) + ' de ' + esc(m.f.nome)).join(' e ') + ' entram em Falhas' : 'o produto não tem filamento cadastrado'}`) : ''}` +
        `${falta > 0 ? li('info', 'reabrir', resto === 'nao' ? (falta - r > 0 ? `${opPl(falta - r, 'peça não vai ser feita', 'peças não vão ser feitas')}: a ordem fica com ${nf(b)}` : `as com defeito não vão ser refeitas: a ordem fica com ${nf(b)}`)
          : `${falta === 1 ? 'falta 1 peça' : 'faltam ' + nf(falta) + ' peças'}${r ? ' (com as de defeito)' : ''}, na mesma ordem, com o mesmo prazo e cliente: ${resto === 'agora' ? 'continua na impressora' : 'volta para a fila'}`) : ''}</div>`;
    },
    save: (d, form) => {
      const { b, r, resto } = opParteLer(form), motivo = form.elements.namedItem('motivo').value || 'Outro';
      if (b < 0 || r < 0 || b + r > q || b + r < 1) { toast(`São ${opPl(q, 'peça', 'peças')} nesta ordem: confira quantas saíram boas e com defeito.`, 'bad'); return false; }
      if (!b && resto === 'nao') { toast('Nenhuma saiu boa e o resto não vai ser feito: use Falhou e depois exclua a ordem.', 'bad'); return false; }
      // o produto foi excluído no outro aparelho com a janela aberta: as quantidades não têm o que corrigir (a janela fecha)
      if (!byId('produtos', p.id)) { toast('O produto desta ordem foi excluído no outro aparelho enquanto esta janela estava aberta. Nada foi gravado: use Concluir ou Falhou.', 'bad'); return; }
      const at = byId('ordens', id);
      if (!at || at.status !== 'imprimindo' || at.inicio !== inicio0 || falhasDaOrdem(at) !== n0 || at.produtoId !== p.id || num(at.qtd) !== q) {
        const det = outroRegistrou(at);
        return voltarComDigitado('Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta. Nada foi gravado: a janela voltou com o que você digitou. Confira e registre de novo.',
          `Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta. Nada foi gravado${det ? '. ' + det + ' Confira' : ': confira'} e registre de novo, se ainda precisar.`);
      }
      // a falha das com defeito: o código fixo de cada filamento (o mesmo do Falhou); se o outro aparelho já registrou, nada em dobro
      const codigos = {}, mats = r > 0 && b < q ? opMatsDaOrdem(p, r) : [];
      mats.forEach(m => { codigos[m.id] = codigoFalha({ id }, m.id, nCod, vistos); });
      const ja = Object.values(codigos).map(c => byId('falhas', c)).find(Boolean);
      if (ja) {
        const f = byId('filamentos', ja.filamentoId);
        toast(`Outro aparelho já registrou esta falha (${gramas(ja.gramas)}${f ? ' de ' + f.nome : ''}) enquanto esta janela estava aberta. Nada foi gravado em dobro: confira e registre de novo, se ainda precisar.`, 'bad');
        return;
      }
      const antes = copia(at), txt = opOrdemTxt(at), marca = marcaDesfazer();
      const res = concluirParte(at, { boas: b, ruins: r, resto, motivo, codigos, data: hoje(), obs: `${opPl(r, 'peça', 'peças')} com defeito (de ${txt})` });
      if (!res) { toast('Confira as quantidades: nada foi gravado.', 'bad'); return false; }
      const depois = copia(byId('ordens', id) || at), falta = q - b;
      opRender();
      // o aviso curto (2 linhas no celular de 360 px, como os de sempre: no alto, ele não tampa o botão de baixo dele); o resto que volta para a
      // fila fica urgente com a fila pela data de entrega, e o aviso diz
      const ond = p.acabamento ? 'no acabamento' : 'no estoque', naFila = urgenteNaFila(depois) ? 'na fila (urgente)' : 'na fila';
      const pronta = b === q && !p.acabamento ? opProntaTxt(byId('ordens', id) || at) : '';      // a ordem de um pedido que ficou pronta (versão 27)
      const msg = b === q ? pronta || (p.acabamento ? `Impressão terminada: ${nf(b)} ${ond}.` : `Ordem concluída: ${nf(b)} ${ond}.`)
        : [[b ? `${nf(b)} ${ond}` : '', r ? `${nf(r)} ${mats.length ? 'em Falhas' : 'com defeito'}` : ''].filter(Boolean).join(', '),
          resto === 'nao' ? (falta - r > 0 ? opPl(falta - r, 'não vai ser feita', 'não vão ser feitas') : '') : `${falta === 1 ? 'falta 1' : 'faltam ' + nf(falta)}, ${resto === 'agora' ? 'imprimindo' : naFila}`]
          .filter(Boolean).map(maiuscula).join('. ') + '.';
      const ac = { a: [] };
      avisoDesfazer(msg, marca, () => opDesfazerParte(id, res, antes, depois, ac));
      // uma gravação só: se o outro aparelho mexeu na ordem pouco antes (e este ainda não sabia), nada entrou. A janela volta com o que foi
      // digitado (o aviso fica dentro dela), menos quando o outro registrou uma parte ou uma falha desta ordem (podeVoltar): então este aviso
      FILA.filter(g => g.n > marca).forEach(g => { g.explicar = recusas => {
        const x = recusas[0] || {}, det = x.motivo === 'mudou' || x.motivo === 'depende' ? outroRegistrou(byId('ordens', id)) : '';
        const outro = x.motivo === 'existe' ? 'Outro aparelho já tinha registrado esta falha' : x.motivo === 'apagado' ? 'Outro aparelho excluiu esta ordem' : `Outro aparelho mexeu na ordem de ${txt}`;
        toast(`${outro} pouco antes. Nada foi gravado: nem as peças nem a falha.${det ? ' ' + det : ''} A tela já mostra como ficou: confira e registre de novo, se ainda precisar.`, 'bad');
        return true;
      }; });
      // o custo das peças escritas do pedido pelas que já imprimiram, numa gravação à parte (versão 27; o aviso dele é o próprio)
      if (b > 0) ac.a = opAcertarPedido(at);
    },
  });
  FORM.form.classList.add('op-parte');
  tocarSeleciona(FORM.form);                                        // celular: tocar no número seleciona (digitar troca)
  manterCursorNoCampo(FORM.form);
  opParteMostrar();
}
/* − e + das quantidades: boas e com defeito nunca passam do total da ordem (aumentar uma diminui a outra, se precisar). */
function opPartePasso(nome, dir) {
  const form = FORM && FORM.form, c = form && campoDoForm(form, nome), outro = form && campoDoForm(form, nome === 'boas' ? 'ruins' : 'boas');
  if (!c || !outro) return;
  if (nome === 'boas') opParteBoas = true;
  const v = Math.max(0, Math.min(opParteQ, Math.round(num(c.value)) + dir));
  c.value = String(v); validarNumero(c);
  if (num(outro.value) + v > opParteQ) { outro.value = String(opParteQ - v); validarNumero(outro); }
  FORM.sujo = true;
  opParteMostrar();
  FORM.atualizar();
}
function opParteResto(el) {
  const c = FORM && FORM.form && campoDoForm(FORM.form, 'resto');
  if (!c) return;
  $$('.op-chip', el.closest('.op-chips')).forEach(x => x.classList.toggle('on', x === el));
  c.value = el.dataset.v; FORM.sujo = true;
  FORM.atualizar();
}
/* A janela voltou com o que foi digitado: os botões do motivo e do que falta acendem pelo que está nos campos escondidos. */
function opParteSincronizar() {
  const form = FORM && FORM.form;
  if (!form) return;
  const motivo = (campoDoForm(form, 'motivo') || {}).value, resto = (campoDoForm(form, 'resto') || {}).value;
  $$('#op-parte-motivos .op-chip', form).forEach(b => b.classList.toggle('on', b.dataset.v === motivo));
  $$('#op-parte-resto .op-chip', form).forEach(b => b.classList.toggle('on', b.dataset.v === resto));
  opParteBoas = (campoDoForm(form, 'boas') || {}).value !== String(opParteQ);
  opParteMostrar();
}
/* O motivo só aparece com alguma peça com defeito; o que fazer com o que falta, só quando falta alguma. */
function opParteMostrar() {
  const form = FORM && FORM.form, m = form && $('#op-parte-motivo', form), r = form && $('#op-parte-resto', form);
  if (!m || !r) return;
  const { b, r: ruins } = opParteLer(form);
  m.hidden = !(ruins > 0);
  r.hidden = !(b < opParteQ);
}
/* Desfazer o Uma parte (uma gravação só): as falhas saem (o filamento volta), a ordem das boas sai (o material volta e as peças saem
   do estoque) e a ordem volta como estava, se nada mudou depois (aqui ou no outro aparelho). Como no Desfazer do Concluir, pergunta
   antes quando o outro aparelho já iniciou outra ordem (as duas ficariam imprimindo) ou já usou as peças que esta ação pôs no estoque
   (ele ficaria negativo). */
function opDesfazerParte(id, res, antes, depois, acerto) {
  const a = byId('ordens', id), n = res.nova ? byId('ordens', res.nova.id) : null;
  if (!a || a.status !== depois.status || num(a.qtd) !== num(depois.qtd) || (res.nova && (!n || !ORDEM_IMPRESSA(n)))) return opJaMudou();
  const alertas = [...opAvisosDesfazer(a, antes, depois, [id]), n && n.status === 'concluido' ? opAvisoNegativo(n).trim() : ''].filter(Boolean);
  if (alertas.length && !confirmar(`${alertas.join('\n\n')}\n\nDesfazer mesmo assim?`)) return;
  res.falhas.forEach(c => { const f = byId('falhas', c); if (f) excluirFalha(f); });
  if (n) excluirOrdem(n);
  opVoltarCampos(a, antes, depois, x => { if (ORDEM_IMPRESSA(x)) reabrirOrdem(x, 'imprimindo'); });
  opDesfazerAcerto(a, acerto);                      // o custo que a parte acertou no pedido volta também (versão 27)
  opRender();
  toast(`Desfeito: a ordem voltou como estava (${opOrdemTxt(a)}, imprimindo).`);
}
/* Imprimindo: volta para a fila na hora. Em acabamento: pergunta antes, porque o material volta para o estoque
   e a ordem precisa ser impressa de novo. Com a fila pela data de entrega, ela volta urgente (já tinha começado: reabrirOrdem). */
function opVoltarFila(id) {
  const o = byId('ordens', id);
  if (!o || (o.status !== 'imprimindo' && o.status !== 'acabamento')) return render();
  if (o.status === 'acabamento') {
    if (!confirmar(`Voltar a ordem de ${opOrdemTxt(o)} para a fila?\n\nUse só se marcou "Terminou a impressão" por engano. Se as peças estragaram, use "Peças estragaram".\n\n${opAvisoDesfazer(o)}\n\nA ordem vai precisar ser impressa de novo.`)) return;
    reabrirOrdem(o, 'fila', true);
    opRender();
    return toast(urgenteNaFila(o) ? 'A ordem voltou urgente para a fila e o material voltou para o estoque.' : 'A ordem voltou para a fila e o material voltou para o estoque.');
  }
  const antes = copia(o), marca = marcaDesfazer();
  reabrirOrdem(o, 'fila', true);
  const depois = copia(o);
  opRender();
  // com a fila pela data de entrega ela volta urgente (o selo aparece na fila): o aviso diz
  avisoDesfazer(urgenteNaFila(depois) ? 'A ordem voltou urgente para a fila.' : 'A ordem voltou para a fila.', marca,
    () => opDesfazerOrdem(id, antes, depois, a => reabrirOrdem(a, 'imprimindo'), 'Desfeito: a ordem voltou a imprimir, com a mesma hora de início.'));
}
function opMover(id, dir) {
  const o = byId('ordens', id);
  // fila pela data de entrega: a vizinha é de outra data (a seta apagada, ou a tela parada): nada muda, e o aviso explica o que serve para
  // aquela seta. Tocar de novo renova o mesmo aviso, sem empilhar outro igual
  const moveu = o ? moverOrdem(o, dir < 0 ? -1 : 1) : false;
  if (o && !moveu && filaPelaEntrega() && o.status === 'fila') {
    const fila = filaProducao().filter(x => x.o.status === 'fila').map(x => x.o), d = dir < 0 ? -1 : 1;
    if (podeMover(fila, fila.findIndex(x => x.id === id), d) === 'faixa') {
      const dica = opDicaFaixa(o, d);
      $$('#toasts .toast').forEach(t => { if (t.textContent === dica && t._sair) t._sair(); });
      return toast(dica);
    }
  }
  opRender();
  /* devolve o foco à seta da mesma ordem, para dar para continuar movendo pelo teclado */
  const botoes = $$('#main button[data-mover]').filter(b => b.dataset.id === id && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  const alvo = botoes.find(b => Number(b.dataset.mover) === dir) || botoes[0];
  if (alvo) alvo.focus();
}
/* Aviso de estoque negativo quando as peças da ordem saem do estoque de prontas. */
function opAvisoNegativo(o) {
  const p = byId('produtos', o.produtoId), q = num(o.qtd);
  return p && num(p.estoque) < q ? `\n\nAtenção: hoje há ${opPl(p.estoque, 'peça pronta', 'peças prontas')} deste produto, então o estoque vai ficar negativo.` : '';
}
/* Aviso comum a reabrir e a excluir uma ordem já impressa (concluída ou em acabamento). */
function opAvisoDesfazer(o) {
  if (o.status === 'acabamento') return 'O material usado volta para o estoque. As peças ainda não tinham entrado no estoque de prontas.';
  const q = num(o.qtd);
  return `O material usado volta para o estoque e ${q === 1 ? 'a peça sai' : 'as ' + nf(q) + ' peças saem'} do estoque de prontas.` + opAvisoNegativo(o);
}
/* Reabrir uma concluída, com duas saídas claras: Voltar a imprimir (guarda a hora em que ela iniciou: reabrirOrdem já faz isso)
   ou Voltar para a fila. A que passou pelo acabamento volta para ele (as peças saem do estoque e o material continua usado).
   Voltar a imprimir com outra ordem imprimindo (conferido na hora: o outro aparelho pode ter iniciado uma com a pergunta aberta)
   pergunta antes, como o Iniciar. */
function opReabrir(id) {
  const o = byId('ordens', id);
  if (!o || o.status !== 'concluido') return render();
  const texto = t => `<b>${esc(opOrdemTxt(o))}</b>: ${esc(t.replace(/\s*\n+\s*/g, ' '))}`;
  const volta = (st, msg, mesmoOcupada) => () => {
    const a = byId('ordens', id);
    if (!a || a.status !== 'concluido') { opRender(); return toast('Esta ordem mudou enquanto a pergunta estava aberta. Nada foi reaberto: confira a Produção.', 'bad'); }
    // com mais de uma impressora, volta para a impressora dela (ou a primeira livre); só pergunta com todas ocupadas
    const varias = numImpressoras() > 1, livres = varias ? impressorasLivres([id]) : [];
    if (varias && st === 'imprimindo' && livres.length) a.impressora = livres.includes(impressoraDe(a)) ? impressoraDe(a) : livres[0];
    const outra = st === 'imprimindo' && !mesmoOcupada && (!varias || !livres.length) && S.ordens.find(x => x.status === 'imprimindo' && x.id !== id);
    if (outra && varias) {
      return perguntar('As impressoras estão ocupadas', `As ${nf(numImpressoras())} impressoras estão imprimindo. A ordem pode voltar para a fila.`, [
        { rotulo: 'Voltar para a fila', cls: '', fn: volta('fila', 'Ordem reaberta. Ela voltou para a fila.') },
        { rotulo: 'Cancelar' }]);
    }
    if (outra) {
      return perguntar('A impressora está ocupada', `<b>${esc(opOrdemTxt(outra))}</b> está imprimindo.`, [
        { rotulo: 'Voltar para a fila', cls: '', fn: volta('fila', 'Ordem reaberta. Ela voltou para a fila.') },
        { rotulo: 'Deixar as duas imprimindo', fn: volta('imprimindo', msg, true) },
        { rotulo: 'Cancelar' }]);
    }
    reabrirOrdem(a, st, st === 'fila');                              // de volta para a fila: com a fila pela data, urgente (já tinha começado)
    opRender();
    toast(st === 'fila' && urgenteNaFila(a) ? 'Ordem reaberta. Ela voltou urgente para a fila.' : msg);
  };
  if (o.passouAcabamento) {
    const q = num(o.qtd);
    return perguntar('Reabrir a ordem', texto(`${q === 1 ? 'A peça sai' : 'As ' + nf(q) + ' peças saem'} do estoque de prontas. O material continua usado.` + opAvisoNegativo(o)), [
      { rotulo: 'Voltar para o acabamento', cls: '', fn: volta('acabamento', 'Ordem reaberta. Ela voltou para Em acabamento.') },
      { rotulo: 'Cancelar' }]);
  }
  perguntar('Reabrir a ordem', texto(opAvisoDesfazer(o)), [
    ...(o.inicio ? [{ rotulo: `Voltar a imprimir (iniciou ${opQuandoHora(o.inicio)})`, cls: '', fn: volta('imprimindo', 'Ordem reaberta. Ela voltou a imprimir, com a mesma hora de início.') }] : []),
    { rotulo: 'Voltar para a fila', ...(o.inicio ? {} : { cls: '' }), fn: volta('fila', 'Ordem reaberta. Ela voltou para a fila.') },
    { rotulo: 'Cancelar' }]);
}
function opExcluirOrdem(id) {
  const o = byId('ordens', id);
  if (!o) return render();
  const msg = o.status === 'concluido'
    ? `Excluir a ordem concluída de ${opOrdemTxt(o)}?\n\n${opAvisoDesfazer(o)}`
    : o.status === 'acabamento'
      ? `Excluir a ordem em acabamento de ${opOrdemTxt(o)}?\n\n${opAvisoDesfazer(o)}`
      : `Excluir a ordem de ${opOrdemTxt(o)}?`;
  if (!confirmar(msg)) return;
  excluirOrdem(o);
  opRender();
  toast('Ordem excluída.');
}

/* Formulário de ordem (nova ou edição). qtd (opcional): quantidade que já vem preenchida (ex.: sugestão de produção). */
function opNovaOrdem(produtoId, clienteId, qtd) { opFormOrdem(null, produtoId, clienteId, qtd); }
function opEditarOrdem(id) {
  const o = byId('ordens', id);
  if (!o) { toast('Esta ordem não existe mais.', 'bad'); return render(); }
  opFormOrdem(o);
}
function opFormOrdem(o, produtoId, clienteId, qtd, sugestao) {
  // sem produto no catálogo a Nova ordem abre do mesmo jeito: tem "Outra peça (escrever)" (versão 27)
  if (!o) return opFormNovaOrdem(produtoId, clienteId, qtd, sugestao);
  // os produtos do catálogo; a peça escrita da ordem (o produto escondido de um pedido) continua na lista dela
  const produtos = opPorNome(produtosDoCatalogo()), optsProd = produtos.map(p => [p.id, p.nome]), atualP = byId('produtos', o.produtoId);
  if (!atualP) optsProd.unshift([o.produtoId || '', 'Produto excluído']);
  else if (ehPecaEscrita(atualP)) optsProd.unshift([atualP.id, atualP.nome + ' (peça escrita)']);
  const optsCli = [['', '— sem cliente —']].concat(opPorNome(S.clientes).map(c => [c.id, c.nome]));
  /* Ordem já impressa (concluída ou em acabamento): o material já saiu do estoque. */
  const impressa = ORDEM_IMPRESSA(o), id = o.id;
  /* O que esta ordem já tirou do estoque (se já impressa) volta quando ela é refeita ao salvar. */
  const jaBaixado = { fil: new Map(), ins: new Map() };
  if (impressa) {
    (o.consumo || []).forEach(x => jaBaixado.fil.set(x.filamentoId, num(jaBaixado.fil.get(x.filamentoId)) + num(x.g)));
    (o.insumosUsados || []).forEach(x => jaBaixado.ins.set(x.insumoId, num(jaBaixado.ins.get(x.insumoId)) + num(x.qtd)));
  }
  /* A peça escrita da ordem, enquanto ela não foi impressa (na fila ou imprimindo): "Tempo e filamento da peça", recolhido no fim da janela (o
     arquivo do fatiador, o filamento e o tempo de uma peça e o acabamento). Ficam na peça, na mesma gravação da ordem, e só o que a pessoa mudou aqui
     (o resto fica como estiver no banco). Dá para deixar para depois: o Concluir pede o tempo e o filamento (versão 27). */
  const escrita = ehPecaEscrita(atualP) && ORDEM_ATIVA(o) ? copia(atualP) : null, contaIni = escrita ? opContaDaPeca(escrita) : null;
  const cc = escrita ? cadCamposCusto(escrita, false) : null;
  if (escrita && typeof cadFatiadoAtual !== 'undefined') { cadFatiadoAtual = null; cadFatiadoSeq++; }   // leitura de uma janela anterior não vale para esta
  openForm({
    title: 'Editar ordem de produção',
    registro: ['ordens', o.id],
    reabrir: () => opEditarOrdem(id),                // gravação recusada (o outro aparelho mudou a ordem): volta com o que foi digitado
    fatiadoDe: 'desta peça',
    fields: [
      { k: 'produtoId', label: 'Produto', type: 'select', options: optsProd, req: true, full: true },
      { k: 'qtd', label: 'Quantidade de peças', type: 'number', req: true },
      { k: 'data', label: 'Data da ordem', type: 'date', req: true },
      { k: 'prazo', label: 'Prazo (opcional)', type: 'date', hint: filaPelaEntrega() ? 'Data combinada de entrega: a fila segue esta data' : 'Data combinada de entrega' },
      { k: 'clienteId', label: 'Cliente', type: 'select', options: optsCli },
      { k: 'obs', label: 'Observações', type: 'textarea', rows: 2 },
      ...(escrita ? [{ type: 'html', html: '<span class="op-conta-ini" hidden></span>' }, ...cc.fatiado, cc.materiais, { ...cc.horas, label: 'Tempo de impressão de uma peça' },
        { k: 'acabamento', type: 'check', full: true, label: 'Passa por acabamento depois de imprimir: lixar, pintar, montar…' },
        { k: 'etapasAcabamento', label: 'Etapas do acabamento', full: true, ph: 'Ex.: lixar, pintar e montar' },
        { type: 'html', html: '<span class="op-conta-fim" hidden></span>' }] : []),
    ],
    vals: { produtoId: o.produtoId, qtd: o.qtd, data: o.data, prazo: o.prazo, clienteId: o.clienteId, obs: o.obs,
      ...(escrita ? { materiais: contaIni.materiais, horas: contaIni.horas || '', acabamento: contaIni.acabamento, etapasAcabamento: contaIni.etapasAcabamento } : {}) },
    change: (el, form) => { if (escrita && el.name === 'produtoId') { const det = $('.op-conta', form); if (det) det.hidden = el.value !== escrita.id; } },
    preview: d => opPreviaOrdem(d, jaBaixado, impressa ? o.status : '', escrita && d.produtoId === escrita.id ? opPecaDaJanela(byId('produtos', escrita.id) || escrita, d) : null),
    save: d => {
      const atual = byId('ordens', id);
      if (!atual) { toast('Esta ordem não existe mais.', 'bad'); return; }
      /* na edição vale manter o produto que a ordem já tinha, mesmo que ele tenha sido excluído */
      if (!byId('produtos', d.produtoId) && d.produtoId !== atual.produtoId) { toast('Escolha o produto.', 'bad'); return false; }
      if (!(d.qtd >= 1) || d.qtd !== Math.round(d.qtd)) { toast('Informe a quantidade em peças inteiras (1 ou mais).', 'bad'); return false; }
      const antes = atual.status;
      const refaz = ORDEM_IMPRESSA(atual) && (d.produtoId !== atual.produtoId || d.qtd !== num(atual.qtd));
      if (editarOrdem(atual, d) === false) {
        toast('O produto desta ordem foi excluído, então a baixa de estoque não pode ser refeita. Mantenha a quantidade ou escolha outro produto.', 'bad');
        return false;
      }
      // a peça escrita: o tempo, o filamento e o acabamento que a pessoa mudou aqui (só enquanto a ordem não foi impressa)
      const pAt = escrita && d.produtoId === escrita.id && ORDEM_ATIVA(atual) ? byId('produtos', escrita.id) : null, novo = pAt ? opContaDaPeca(opPecaDaJanela(pAt, d)) : null;
      const mudouPeca = pAt ? Object.keys(novo).filter(k => !iguais(novo[k], contaIni[k])) : [];
      if (mudouPeca.length) { mudouPeca.forEach(k => { pAt[k] = novo[k]; }); put('produtos', pAt); }
      /* ordem em acabamento trocada para um produto sem acabamento: as peças vão direto para o estoque */
      const direto = refaz && antes === 'acabamento' && atual.status === 'concluido';
      toast(refaz ? 'Ordem atualizada. A baixa de estoque foi refeita.' + (direto ? ' Como este produto não passa por acabamento, as peças entraram no estoque.' : '')
        : mudouPeca.length ? `Ordem atualizada, com o tempo e o filamento da peça${pecaSemConta(pAt) ? ' (ainda incompletos: o Concluir pede)' : ''}.` : 'Ordem atualizada.');
    },
  });
  if (escrita && FORM && FORM.form) { opRecolherConta(FORM.form, contaIni); tocarSeleciona(FORM.form); manterCursorNoCampo(FORM.form); }
}
/* O tempo, o filamento e o acabamento de uma peça, limpos como em pecaEscrita (calc.js): para comparar o que mudou e para gravar. */
const opContaDaPeca = p => ({
  materiais: (Array.isArray(p.materiais) ? p.materiais : []).filter(m => m && m.filamentoId && num(m.pesoG) > 0).map(m => ({ filamentoId: m.filamentoId, pesoG: num(m.pesoG) })),
  horas: Math.max(0, num(p.horas)), acabamento: !!p.acabamento, etapasAcabamento: p.acabamento ? String(p.etapasAcabamento ?? '').trim().slice(0, 120) : '' });
/* A peça com o que está na janela (o filamento, o tempo e o acabamento), para a prévia e para gravar. */
const opPecaDaJanela = (p, d) => ({ ...p, materiais: (d.materiais || []).filter(m => m.filamentoId && m.pesoG > 0), horas: d.horas, acabamento: !!d.acabamento, etapasAcabamento: d.etapasAcabamento || '' });
/* "Tempo e filamento da peça" recolhido no fim do Editar ordem (entre as marcas .op-conta-ini e .op-conta-fim), com o que a peça tem hoje no título
   ("sem tempo" ou "2h30 · 85 g"). */
function opRecolherConta(form, c) {
  const mIni = $('.op-conta-ini', form), mFim = $('.op-conta-fim', form), cIni = mIni && mIni.closest('.grid > div'), cFim = mFim && mFim.closest('.grid > div');
  if (!cIni || !cFim) return;
  const g = soma(c.materiais, 'pesoG'), det = document.createElement('details');
  det.className = 'full op-det op-conta';
  det.innerHTML = `<summary>Tempo e filamento da peça <small>(${c.horas > 0 ? horasFmt(c.horas) : 'sem tempo'}${g > 0 ? ' · ' + gramas(g) : ''})</small></summary><div class="grid"></div>`;
  cIni.before(det);
  for (let el = cIni.nextElementSibling; el && el !== cFim;) { const prox = el.nextElementSibling; det.lastElementChild.appendChild(el); el = prox; }
  cIni.remove(); cFim.remove();
}
/* ---------- Nova ordem que ajuda a decidir ----------
   Os produtos em botões (os abaixo do mínimo primeiro, com "faltam 3", pelas sugestões de sempre; depois os mais usados, com "9
   prontas"; todos continuam na lista), a quantidade e o prazo em atalhos, quando fica pronta (pela previsão de sempre, de uma
   impressora), o material contando a fila (materialDaFila: "falta X g" já antes de criar; passando na frente, só o que imprime conta,
   como no Iniciar: gastoSeIniciar) e Passar na frente na própria janela. Continuam: a pergunta de ordem igual de menos de 5 minutos (o
   cursor, o Enter e o botão vermelho em "Não criar") e o código fixo da ordem que nasce de uma sugestão. No celular, cliente, data e
   observações ficam recolhidos (um toque abre). Nada é gravado até Salvar.
   Desde a versão 27 ela abre também sem nenhum produto no catálogo e tem "Outra peça (escrever)": o nome da peça e, recolhidos (dá para deixar
   para depois: o Concluir pede o tempo e as gramas), os campos do custo de uma peça (os mesmos do produto: o arquivo do fatiador, o filamento, o
   tempo, os insumos e a mão de obra) e o acabamento. A peça vira uma peça escrita (o produto escondido: pecaEscrita, em calc.js), na mesma
   gravação da ordem. */
const opNova = { mexeuQtd: false, prazo: '' };
const OP_OUTRA = '__outra';                // "Outra peça (escrever)" na lista de produtos da Nova ordem
/* A quantidade que o botão do produto põe: o que falta para o mínimo (sugestão); senão a da última ordem dele; senão 1. */
function opQtdSugerida(id) {
  const s = sugestoesProducao().find(x => x.p.id === id);
  if (s) return s.falta;
  const u = opRecentes(S.ordens.filter(o => o.produtoId === id))[0];
  return u ? Math.max(1, Math.round(num(u.qtd))) : 1;
}
function opFormNovaOrdem(produtoId, clienteId, qtd, sugestao) {
  /* código da ordem da sugestão: o que o botão levava, ou contado ao abrir a janela (vale só se o produto continuar o da
     sugestão) */
  const codSug = sugestao && byId('produtos', produtoId) ? codigoDaSugestao(produtoId, sugestao) : '';
  let criarMesmoIgual = false;
  // os produtos do catálogo; a peça escrita que já vem escolhida (o Repetir de uma ordem dela) continua na lista
  const produtos = opPorNome(produtosDoCatalogo()), sug = sugestoesProducao(), uso = new Map(), pDado = byId('produtos', produtoId), escrita = ehPecaEscrita(pDado) ? pDado : null;
  const cc = cadCamposCusto(null, S.insumos.length > 0);
  // a ordem que nasce do botão "faltam N" (o produto da sugestão, com a quantidade dela) também leva o código fixo da sugestão, contado
  // ao abrir a janela (como o "+N" da faixa): os dois aparelhos que criam a ordem da mesma sugestão não criam duas
  const codsSug = new Map(sug.map(s => [s.p.id, { cod: codigoSugestao(s.p.id), falta: s.falta }]));
  /* com mais de um produto e nenhum indicado: a pessoa escolhe, nada vem marcado por engano; sem nenhum, "Outra peça (escrever)" */
  const prodIni = pDado ? produtoId : produtos.length === 1 ? produtos[0].id : !produtos.length ? OP_OUTRA : '';
  S.ordens.forEach(x => uso.set(x.produtoId, num(uso.get(x.produtoId)) + 1));
  let cand = [...sug.map(s => s.p), ...produtos.slice().sort((a, b) => num(uso.get(b.id)) - num(uso.get(a.id)))].filter((p, i, l) => l.indexOf(p) === i).slice(0, 6);
  // o produto que já vem escolhido fica entre os 4 primeiros botões (no celular só esses 4 aparecem: ele fica aceso à vista)
  const iIni = prodIni ? cand.findIndex(p => p.id === prodIni) : -1;
  if (prodIni && prodIni !== OP_OUTRA && (iIni < 0 || iIni > 3)) cand = [byId('produtos', prodIni), ...cand.filter(p => p.id !== prodIni)].slice(0, 6);
  const abertas = id => soma(S.ordens.filter(x => x.produtoId === id && ORDEM_ABERTA(x)), 'qtd');
  const rot = p => [opPl(p.estoque, 'pronta', 'prontas'), num(p.estoqueMinimo) ? 'mín. ' + nf(p.estoqueMinimo) : '', abertas(p.id) ? nf(abertas(p.id)) + ' na produção' : ''].filter(Boolean).join(' · ');
  const chip = p => { const s = sug.find(y => y.p.id === p.id); return `<button type="button" class="op-chip${p.id === prodIni ? ' on' : ''}" data-id="${esc(p.id)}" onclick="opNovaProduto(this.dataset.id)">${opFoto(p, 'pq')}<span><b>${esc(p.nome)}</b><small class="${s ? 'falta' : ''}">${s ? 'faltam ' + nf(s.falta) : opPl(p.estoque, 'pronta', 'prontas')}</small></span></button>`; };
  const temFila = S.ordens.some(x => x.status === 'fila');
  opNova.mexeuQtd = false; opNova.prazo = '';
  if (typeof cadFatiadoAtual !== 'undefined') { cadFatiadoAtual = null; cadFatiadoSeq++; }   // leitura do fatiador de uma janela anterior não vale para esta
  openForm({
    title: 'Nova ordem de produção', foco: 'qtd',
    fields: [
      { type: 'html', html: `<div class="op-rot2">Produto</div><div class="op-prod" id="op-prod">${cand.map(chip).join('')}</div>
        <button type="button" class="op-chip op-outra-b${prodIni === OP_OUTRA ? ' on' : ''}" data-id="${OP_OUTRA}" aria-pressed="${prodIni === OP_OUTRA}" onclick="opNovaProduto(this.dataset.id)">Outra peça (escrever)</button>` },
      { k: 'produtoId', label: 'Todos os produtos', type: 'select', req: true, full: true, options: [...(prodIni ? [] : [['', '— escolha o produto —']]),
        ...(escrita ? [[escrita.id, `${escrita.nome} (peça escrita)`]] : []), ...produtos.map(p => [p.id, `${p.nome} (${rot(p)})`]), [OP_OUTRA, 'Outra peça (escrever)']] },
      // "Outra peça (escrever)": o nome e, recolhidos, o custo de uma peça e o acabamento (só aparecem com ela escolhida)
      { k: 'nomePeca', label: 'Nome da peça', full: true, ph: 'Ex.: Troféu com o nome do time' },
      { type: 'html', html: '<span class="op-outra-ini" hidden></span>' },
      ...cc.fatiado, cc.materiais, cc.horas, cc.extras, cc.insumos, cc.maoObra,
      { k: 'acabamento', type: 'check', full: true, label: 'Passa por acabamento depois de imprimir: lixar, pintar, montar…' },
      { k: 'etapasAcabamento', label: 'Etapas do acabamento', full: true, ph: 'Ex.: lixar, pintar e montar' },
      { type: 'html', html: '<span class="op-outra-fim" hidden></span>' },
      { k: 'qtd', label: 'Quantidade de peças', type: 'number', req: true },
      { k: 'prazo', label: 'Prazo (opcional)', type: 'date' },
      { k: 'clienteId', label: 'Cliente', type: 'select', options: [['', '— sem cliente —']].concat(opPorNome(S.clientes).map(c => [c.id, c.nome])) },
      { k: 'data', label: 'Data da ordem', type: 'date', req: true },
      { k: 'obs', label: 'Observações', type: 'textarea', rows: 2 },
      ...(temFila ? [{ k: 'frente', label: 'Passar na frente da fila', type: 'check', full: true }] : []),
    ],
    vals: { produtoId: prodIni, qtd: Math.max(1, Math.round(num(qtd))), data: hoje(), prazo: '', clienteId: byId('clientes', clienteId) ? clienteId : '', obs: '', frente: false,
      nomePeca: '', materiais: [], horas: '', extras: '', insumos: [], maoObra: [{ etapa: 'Preparo e embalagem', pessoaId: '', minutos: 10 }], acabamento: false, etapasAcabamento: '' },
    fatiadoDe: 'desta peça',
    change: el => {
      if (el.name === 'produtoId') opNovaDepoisProduto(false);
      else if (el.name === 'qtd') { opNova.mexeuQtd = true; opNovaPintar(); }
      else if (el.name === 'prazo') { opNova.prazo = ''; opNovaPintar(); }
      else if (el.name === 'clienteId') opNovaResumo();
    },
    preview: d => opPreviaNovaOrdem(d),
    save: d => {
      if (d.produtoId === OP_OUTRA) return opSalvarOutraPeca(d, () => criarMesmoIgual, v => { criarMesmoIgual = v; });
      if (!byId('produtos', d.produtoId)) { toast('Escolha o produto.', 'bad'); return false; }
      if (!(d.qtd >= 1) || d.qtd !== Math.round(d.qtd)) { toast('Informe a quantidade em peças inteiras (1 ou mais).', 'bad'); return false; }
      // nada em dobro: ordem igual que acabou de entrar (ou a desta sugestão, criada no outro aparelho) pergunta antes
      const daSug = codSug && d.produtoId === produtoId, s0 = codsSug.get(d.produtoId);
      const cod = daSug ? codSug : s0 && s0.falta === d.qtd ? s0.cod : '', sugUsada = cod ? byId('ordens', cod) : null;
      const igual = criarMesmoIgual ? null : sugUsada || ordemIgualRecente(d);
      criarMesmoIgual = false;
      if (igual) { opPerguntarIgual(igual, () => { criarMesmoIgual = true; FORM.form.requestSubmit(); }); return false; }
      const marca = marcaDesfazer();
      const n = novaOrdem({ ...d, id: cod && !sugUsada ? cod : '' });
      // Passar na frente: a mesma conta do "Na frente" (menor que a posição de todas as que usam a impressora; com a fila pela data de
      // entrega, urgente, também com a fila vazia: segura a vez), na mesma gravação
      const frente = !!d.frente && (filaPelaEntrega() || S.ordens.some(x => x.status === 'fila' && x.id !== n.id));
      if (frente) passarNaFrente(n);
      // o aviso curto (2 linhas no celular de 360 px, como os de sempre); com a fila pela data de entrega, o lugar de verdade (e a urgência)
      const naFila = filaPelaEntrega() ? filaProducao().filter(x => x.o.status === 'fila') : [], i = naFila.findIndex(x => x.o.id === n.id);
      avisoDesfazer(frente ? (urgenteNaFila(n) ? 'Ordem criada na frente, urgente: é a próxima.' : 'Ordem criada na frente: é a próxima.') : i < 0 || i === naFila.length - 1 ? 'Ordem criada. Ela entrou no fim da fila.'
        : !i ? 'Ordem criada pela data: é a próxima.' : `Ordem criada pela data: ${i + 1}º lugar na fila.`, marca, () => {
        const a = byId('ordens', n.id);
        if (!a || a.status !== 'fila') return opJaMudou();
        excluirOrdem(a);
        opRender();
        toast('Desfeito: a ordem saiu da fila.');
      });
    },
  });
  const form = FORM.form, dono = k => { const c = campoDoForm(form, k); return c && c.closest('.grid > div'); };
  form.classList.add('op-nova');
  const q = dono('qtd'), pz = dono('prazo');
  if (q) q.insertAdjacentHTML('beforeend', '<div class="op-ganho" id="op-qtds"></div>');
  if (pz) pz.insertAdjacentHTML('beforeend', `<div class="op-ganho" id="op-prazos">${[['Hoje', 0], ['+3 dias', 3], ['+7 dias', 7], ['Sem prazo', -1]].map(([t, n]) => `<button type="button" class="op-chip" data-i="pz${n}" data-dias="${n}" onclick="opNovaPrazo(this)">${t}</button>`).join('')}</div>`);
  if (opNoCelular()) {                                              // celular: o essencial primeiro, o resto num toque
    const det = document.createElement('details');
    det.className = 'full op-det op-nova-mais'; det.innerHTML = '<summary>Cliente, data e observações</summary><div class="grid"></div>';
    const c = dono('clienteId');
    if (c) { c.before(det); ['clienteId', 'data', 'obs'].forEach(k => { const x = dono(k); if (x) det.lastElementChild.appendChild(x); }); }
    opNovaResumo();
  }
  // "Outra peça (escrever)": o custo de uma peça e o acabamento ficam recolhidos ("dá para deixar para depois"), embaixo do nome dela
  const mIni = $('.op-outra-ini', form), mFim = $('.op-outra-fim', form), cIni = mIni && mIni.closest('.grid > div'), cFim = mFim && mFim.closest('.grid > div');
  if (cIni && cFim) {
    const det = document.createElement('details');
    det.className = 'full op-det op-outra-custo'; det.innerHTML = '<summary>Tempo, filamento e acabamento da peça <small>(dá para deixar para depois)</small></summary><div class="grid"></div>';
    cIni.before(det);
    for (let el = cIni.nextElementSibling; el && el !== cFim;) { const prox = el.nextElementSibling; det.lastElementChild.appendChild(el); el = prox; }
    cIni.remove(); cFim.remove();
  }
  opNovaOutra();
  tocarSeleciona(form);                                             // celular: tocar na quantidade seleciona o número (digitar troca)
  manterCursorNoCampo(form);
  opNovaPintar();
  // sem produto no catálogo, a janela já começa em "Outra peça (escrever)", com o cursor no nome dela
  const nomePeca = campoDoForm(form, 'nomePeca');
  if (prodIni === OP_OUTRA && nomePeca && !('ontouchstart' in window)) nomePeca.focus();
  FORM.sujo = false;
}
/* "Outra peça (escrever)" escolhida (ou não): mostra o nome dela e o custo recolhido; o resto da janela continua igual. */
function opNovaOutra() {
  const form = FORM && FORM.form, s = form && campoDoForm(form, 'produtoId');
  if (!s) return;
  const outra = s.value === OP_OUTRA, nome = campoDoForm(form, 'nomePeca'), cel = nome && nome.closest('.grid > div'), det = $('.op-outra-custo', form);
  if (cel) cel.hidden = !outra;
  if (det) det.hidden = !outra;
}
/* Salvar a Nova ordem de "Outra peça (escrever)": a peça escrita (o produto escondido, com o que foi preenchido do custo dela e o acabamento) e a
   ordem, na mesma gravação, com a pergunta de ordem igual pelo nome da peça e o Desfazer (a ordem e a peça saem juntas). */
function opSalvarOutraPeca(d, mesmoIgual, poeMesmoIgual) {
  const nome = String(d.nomePeca || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!nome) { toast('Escreva o nome da peça.', 'bad'); return false; }
  if (!(d.qtd >= 1) || d.qtd !== Math.round(d.qtd)) { toast('Informe a quantidade em peças inteiras (1 ou mais).', 'bad'); return false; }
  const igual = mesmoIgual() ? null : ordemIgualRecente({ produtoId: '', nome, qtd: d.qtd, clienteId: d.clienteId });
  poeMesmoIgual(false);
  if (igual) { opPerguntarIgual(igual, () => { poeMesmoIgual(true); FORM.form.requestSubmit(); }); return false; }
  const marca = marcaDesfazer(), idOrdem = uid();
  const peca = put('produtos', pecaEscrita(('pe-' + idOrdem).slice(0, 64), nome, cadPecaDaJanela(d, []), { acabamento: d.acabamento, etapas: d.etapasAcabamento }));
  const n = novaOrdem({ produtoId: peca.id, qtd: d.qtd, data: d.data, prazo: d.prazo, clienteId: d.clienteId, obs: d.obs, id: idOrdem });
  const frente = !!d.frente && (filaPelaEntrega() || S.ordens.some(x => x.status === 'fila' && x.id !== n.id));
  if (frente) passarNaFrente(n);
  const naFila = filaPelaEntrega() ? filaProducao().filter(x => x.o.status === 'fila') : [], i = naFila.findIndex(x => x.o.id === n.id);
  avisoDesfazer(frente ? (urgenteNaFila(n) ? 'Ordem criada na frente, urgente: é a próxima.' : 'Ordem criada na frente: é a próxima.') : i < 0 || i === naFila.length - 1 ? 'Ordem criada. Ela entrou no fim da fila.'
    : !i ? 'Ordem criada pela data: é a próxima.' : `Ordem criada pela data: ${i + 1}º lugar na fila.`, marca, () => {
    const a = byId('ordens', n.id);
    if (!a || a.status !== 'fila') return opJaMudou();
    excluirOrdem(a);
    const p = byId('produtos', peca.id);
    if (ehPecaEscrita(p) && !num(p.estoque) && !S.ordens.some(o => o.produtoId === p.id)) rm('produtos', p.id);
    opRender();
    toast('Desfeito: a ordem saiu da fila.');
  });
}
/* Celular: o título da parte recolhida mostra o cliente que já vem (o Repetir de uma ordem com cliente), para ele não ficar escondido. */
function opNovaResumo() {
  const form = FORM && FORM.form, s = form && $('details.op-nova-mais > summary', form), c = form && campoDoForm(form, 'clienteId');
  if (!s || !c) return;
  const cli = byId('clientes', c.value);
  s.innerHTML = cli ? `Cliente: <b>${esc(cli.nome)}</b> · data e observações` : 'Cliente, data e observações';
}
/* Tocar no produto: escolhe na lista, põe a quantidade sugerida (se a pessoa ainda não mexeu nela) e leva o cursor para a quantidade,
   com o número selecionado (no computador; no celular o teclado não abre sozinho). */
function opNovaProduto(id) {
  const s = FORM && FORM.form && campoDoForm(FORM.form, 'produtoId');
  if (!s || (id !== OP_OUTRA && !byId('produtos', id))) return;
  if (![...s.options].some(x => x.value === id)) return;
  s.value = id;
  FORM.sujo = true;
  opNovaDepoisProduto(true);
}
function opNovaDepoisProduto(foco) {
  const form = FORM && FORM.form, id = form && campoDoForm(form, 'produtoId').value, c = form && campoDoForm(form, 'qtd');
  if (!form) return;
  if (id && !opNova.mexeuQtd) { c.value = paraCampo(opQtdSugerida(id)); validarNumero(c); }
  opNovaOutra();
  opNovaPintar();
  FORM.atualizar();
  const nome = id === OP_OUTRA ? campoDoForm(form, 'nomePeca') : null;
  if (foco && !('ontouchstart' in window)) { if (nome) nome.focus(); else if (c) { c.focus(); c.select(); } }
}
/* Os atalhos da quantidade (o que falta para o mínimo, 1, 2, 5 e 10) e do prazo, e o produto escolhido aceso nos botões. Os atalhos
   da quantidade só são desenhados de novo quando mudam (outro produto); senão só a marca muda: o clique de propósito no vizinho, logo
   em seguida, vale (a trava do toque repetido barrava), e o cursor fica no atalho apertado pelo teclado. */
function opNovaPintar() {
  const form = FORM && FORM.form;
  if (!form) return;
  const id = campoDoForm(form, 'produtoId').value, q = num(campoDoForm(form, 'qtd').value), s = sugestoesProducao().find(x => x.p.id === id);
  $$('#op-prod .op-chip, .op-outra-b', form).forEach(b => { b.classList.toggle('on', b.dataset.id === id); b.setAttribute('aria-pressed', String(b.dataset.id === id)); });
  const cx = $('#op-qtds', form), qs = [...(s ? [[s.falta, 'mínimo: ' + nf(s.falta)]] : []), ...[1, 2, 5, 10].filter(n => !s || n !== s.falta).map(n => [n, String(n)])];
  if (cx && $$('.op-chip', cx).map(b => b.dataset.n + ':' + b.textContent).join() === qs.map(([n, t]) => n + ':' + t).join()) $$('.op-chip', cx).forEach(b => b.classList.toggle('on', q === Number(b.dataset.n)));
  else if (cx) trocarHTML(cx, qs.map(([n, t]) => `<button type="button" class="op-chip${q === n ? ' on' : ''}" data-i="q${n}" data-n="${n}" onclick="opNovaQtd(this)">${t}</button>`).join(''));
  const pz = campoDoForm(form, 'prazo').value;
  $$('#op-prazos .op-chip', form).forEach(b => { const n = Number(b.dataset.dias), on = n < 0 ? !pz && opNova.prazo === 'sem' : !!pz && pz === addDias(hoje(), n); b.classList.toggle('on', on); });
}
function opNovaQtd(el) { opNova.mexeuQtd = true; setCampo('qtd', Number(el.dataset.n)); opNovaPintar(); }
function opNovaPrazo(el) { const n = Number(el.dataset.dias); opNova.prazo = n < 0 ? 'sem' : ''; setCampo('prazo', n < 0 ? '' : addDias(hoje(), n)); opNovaPintar(); }
/* Quando fica pronta (a previsão de sempre: a impressora rodando sem parar, uma ordem por vez; no fim da fila ou, passando na frente,
   logo depois do que imprime), o lugar na fila, o material contando a fila (uma linha por material: precisa, tem, o que a fila usa e
   "falta X g"), o custo e os avisos de sempre. */
function opPreviaNovaOrdem(d) {
  // "Outra peça (escrever)": a conta da peça como foi preenchida até agora (pode estar sem tempo e sem filamento)
  const outra = d.produtoId === OP_OUTRA;
  const p = outra ? { id: '', nome: d.nomePeca || 'Outra peça', ...cadPecaDaJanela(d, []), acabamento: !!d.acabamento, etapasAcabamento: d.etapasAcabamento || '' } : byId('produtos', d.produtoId);
  if (!p) return '<div class="calc"><p class="muted">Escolha o produto para ver quando fica pronta, o material (contando a fila) e o custo.</p></div>';
  const q = Math.max(1, Math.round(num(d.qtd))), c = custoProduto(p), horas = c.horas * q, fila = filaProducao(), naFila = fila.filter(x => x.o.status === 'fila');
  // quando fica pronta: a previsão de sempre (com mais de uma impressora, na que fica livre primeiro: previsaoOrdemNova, em calc.js); com a fila
  // pela data de entrega, no lugar da data dela (e o material conta só as ordens da frente)
  const frente = !!d.frente && naFila.length > 0, prev = previsaoOrdemNova(horas, frente, d.prazo), fim = prev.fim, passa = !!d.prazo && dataLocal(new Date(fim)) > d.prazo;
  const peloLugar = !frente && filaPelaEntrega() && prev.lugar <= naFila.length;
  const m = materialDaFila(), r = frente ? (outra ? gastoNoLugar(p, q, S.ordens.filter(x => x.status === 'imprimindo')) : gastoSeIniciar({ id: '', produtoId: p.id, qtd: q }))
    : peloLugar ? gastoNoLugar(p, q, prev.antes) : gastoNaFila(p, q, new Map(m.fil), new Map(m.ins));
  const usa = frente ? 'o que imprime usa ' : peloLugar ? 'as da frente usam ' : 'a fila usa ';
  const linha = (nome, precisa, tem, usa, falta) => `<div class="op-mat${falta ? ' falta' : ''}"><span>${nome}</span><b>${precisa}</b><small>${tem}${usa ? ' · ' + usa : ''}</small>${falta ? `<em>falta ${falta}</em>` : `<i>${opSvg('ok')}</i>`}</div>`;
  const fils = r.fils.map(x => (x.f && x.f.medio ? linha(esc(x.f.nome), gramas(x.g), 'sem estoque: escolha o filamento no produto', '', '')
    : x.f ? linha(cor(x.f.cor) + esc(x.f.nome), gramas(x.g), 'tem ' + gramas(x.f.estoqueG), num(x.f.estoqueG) - x.tem > 0.4 ? usa + gramas(num(x.f.estoqueG) - x.tem) : '', x.falta ? gramas(x.falta) : '')
    : linha('<span class="muted">Filamento não encontrado</span>', gramas(x.g), 'confira o cadastro do produto', '', ''))).join('');
  const ins = r.ins.map(x => linha(esc(x.i.nome), nf(x.q, 2) + ' ' + esc(x.i.unidade || 'un'), 'tem ' + nf(x.i.estoque, 2), num(x.i.estoque) - x.tem > 0.004 ? usa + nf(num(x.i.estoque) - x.tem, 2) : '', x.falta ? nf(x.falta, 2) + ' ' + esc(x.i.unidade || 'un') : '')).join('');
  const falta = r.fils.some(x => x.falta) || r.ins.some(x => x.falta);
  const lugar = frente ? '1ª (a próxima)' : peloLugar ? (prev.lugar === 1 ? '1ª (a próxima, pela entrega)' : nf(prev.lugar) + 'ª (pela entrega)') : nf(naFila.length + 1) + 'ª';
  return `<div class="calc op-nova-calc"><div><span>Fica pronta</span><b class="${passa ? 'aviso' : ''}">${opQuandoHora(fim)}${passa ? ' · passa do prazo' : ''}</b></div>
    <div><span>Tempo de impressão</span><b>${horasFmt(horas)}</b></div><div><span>Lugar na fila</span><b>${lugar}</b></div>
    ${fils || ins ? `<section class="op-mats">${fils}${ins}</section>` : ''}
    ${outra && !(num(p.horas) > 0) ? '<p class="hint" style="margin:6px 0">Sem o tempo, a peça ainda não entra na conta de quando fica pronta. O tempo e as gramas podem ficar para quando ela ficar pronta.</p>'
    : c.semFilamento && !outra ? '<p class="aviso txt-sm" style="margin:6px 0">Confira os filamentos no cadastro deste produto: o custo pode estar incompleto.</p>' : ''}
    <div><span>Custo por peça</span><b>${brl(c.custo)}</b></div><div class="tot"><span>Custo total</span><b>${brl(c.custo * q)}</b></div>
    ${falta ? `<p class="neg txt-sm" style="margin-top:8px">Falta material para esta ordem${frente ? '' : peloLugar ? ', contando as da frente' : ', contando a fila'}. Dá para salvar assim mesmo e repor antes de imprimir.</p>` : ''}
    ${p.acabamento ? `<p class="hint" style="margin-top:8px">${outra ? 'Esta peça' : 'Este produto'} passa por acabamento${p.etapasAcabamento ? ` (${esc(p.etapasAcabamento)})` : ''}: quando a impressão terminar, a ordem vai para Em acabamento.</p>` : ''}</div>`;
}
/* Ordem igual a uma que acabou de entrar (aqui ou no outro aparelho): pergunta com botões grandes antes de criar outra. O
   cursor (e o Enter) fica em "Não criar", o botão vermelho, embaixo, onde estava o Salvar no celular: nem o segundo Enter nem
   o segundo toque de quem apertou duas vezes no Salvar criam em dobro (escolha do dono, 27/11). Criar a repetida é de
   propósito: tocar em "Criar mais uma". Não criar avisa que nada entrou. */
function opPerguntarIgual(x, criar) {
  const min = Math.round((Date.now() - Date.parse(x.criadoEm || '')) / 60000);
  const quando = !(min >= 1) ? 'agora há pouco' : 'há ' + opPl(min, 'minuto', 'minutos');
  const situacao = { imprimindo: ' (já imprimindo)', acabamento: ' (já em acabamento)', concluido: ' (já concluída)' }[x.status] || '';
  perguntar('Ordem igual', `Acabou de entrar uma ordem igual: <b>${esc(opOrdemTxt(x))}</b>${x.clienteId ? ' para ' + nomeDe('clientes', x.clienteId) : ''}, criada ${quando}${situacao}. Criar mais uma?`, [
    { rotulo: 'Criar mais uma', fn: criar },
    { rotulo: 'Não criar', cls: '', foco: true, fn: () => { if (FORM) FORM.sujo = false; fecharForm(); toast('Nada foi criado. Fica só a ordem que já tinha entrado.'); } },
  ]);
}
/* O que a ordem precisa de cada material, comparado com o estoque. jaBaixado: o que esta mesma ordem
   já tirou do estoque (quando já foi impressa) e que volta se ela for refeita. */
function opNecessidade(p, qtd, jaBaixado) {
  const fils = new Map(), ins = new Map();
  (p.materiais || []).forEach(m => {
    const g = num(m.pesoG) * qtd;
    if (g <= 0) return;
    const r = fils.get(m.filamentoId) || { fil: byId('filamentos', m.filamentoId), precisa: 0 };
    r.precisa += g; fils.set(m.filamentoId, r);
  });
  (p.insumos || []).forEach(x => {
    const n = num(x.qtd) * qtd;
    if (n <= 0) return;
    const r = ins.get(x.insumoId) || { insumo: byId('insumos', x.insumoId), precisa: 0 };
    r.precisa += n; ins.set(x.insumoId, r);
  });
  return {
    fils: [...fils.entries()].map(([id, r]) => {
      const tem = r.fil ? num(r.fil.estoqueG) + num(jaBaixado.fil.get(id)) : 0, falta = r.precisa - tem;
      // o filamento do preço médio (FIL_MEDIO) não tem estoque: nada falta nele (a tabela mostra "—", como sem cadastro)
      return { fil: r.fil, precisa: r.precisa, tem, falta: r.fil && !r.fil.medio && falta >= 0.5 ? falta : 0, semEstoque: !!(r.fil && r.fil.medio) };
    }),
    ins: [...ins.entries()].map(([id, r]) => {
      const tem = r.insumo ? num(r.insumo.estoque) + num(jaBaixado.ins.get(id)) : 0, falta = r.precisa - tem;
      return { insumo: r.insumo, precisa: r.precisa, tem, falta: r.insumo && falta >= 0.005 ? falta : 0 };
    }),
  };
}
/* impressa: '' (ainda não impressa), 'acabamento' ou 'concluido' — a ordem já baixou o material. pFixo: a peça escrita com o tempo e o filamento
   que estão na janela ("Tempo e filamento da peça", versão 27). */
function opPreviaOrdem(d, jaBaixado, impressa, pFixo) {
  const p = pFixo || byId('produtos', d.produtoId);
  if (!p) {
    return `<div class="calc"><p class="muted">${d.produtoId
      ? 'Este produto não existe mais. Escolha outro para ver o tempo, o material e o custo.'
      : 'Escolha o produto para ver o tempo, o material e o custo desta ordem.'}</p></div>`;
  }
  const qtd = Math.max(1, Math.round(num(d.qtd))), c = custoProduto(p), n = opNecessidade(p, qtd, jaBaixado);
  const linha = (nome, precisa, tem, falta, existe) => `<tr><td>${nome}</td><td class="right num">${precisa}</td>
    <td class="right">${existe ? `<span class="num${falta ? ' neg' : ''}">${tem}</span>${falta ? `<small class="neg">em falta: ${falta}</small>` : ''}` : '<span class="muted">—</span>'}</td></tr>`;
  const linhas = n.fils.map(m => linha(m.fil ? cor(m.fil.cor) + esc(m.fil.nome) : '<span class="muted">Filamento não encontrado</span>',
    gramas(m.precisa), gramas(m.tem), m.falta ? gramas(Math.ceil(m.falta)) : '', !!m.fil && !m.semEstoque)).join('') +
    n.ins.map(i => {
      const un = ' ' + esc((i.insumo && i.insumo.unidade) || 'un');
      return linha(i.insumo ? esc(i.insumo.nome) : '<span class="muted">Insumo não encontrado</span>',
        nf(i.precisa, 2) + un, nf(i.tem, 2) + un, i.falta ? nf(i.falta, 2) + un : '', !!i.insumo);
    }).join('');
  const faltaAlgo = n.fils.some(m => m.falta) || n.ins.some(i => i.falta);
  // a peça escrita sem o tempo ou o filamento: dá para deixar para depois (o Concluir pede os dois)
  const escrita = ehPecaEscrita(p), semConta = pecaSemConta(p);
  return `<div class="calc"><h4>Para imprimir ${opPl(qtd, 'peça', 'peças')}</h4>
    <div><span>Tempo total de impressão</span><b>${opSemTempo(p) ? 'sem tempo' : horasFmt(c.horas * qtd)}</b></div>
    ${linhas ? `<section style="margin:6px 0">${tabela(['Material', { t: 'Precisa', r: 1 }, { t: 'Em estoque', r: 1 }], linhas)}</section>` : ''}
    ${semConta && !impressa ? '<p class="hint" style="margin:6px 0">A peça ainda está sem o tempo ou sem o filamento: dá para deixar para depois, o Concluir pede os dois.</p>'
    : c.semFilamento && !escrita ? '<p class="aviso txt-sm" style="margin:6px 0">Confira os filamentos no cadastro deste produto: o custo pode estar incompleto.</p>' : ''}
    <div><span>Custo por peça</span><b>${brl(c.custo)}</b></div>
    <div class="tot"><span>Custo total</span><b>${brl(c.custo * qtd)}</b></div>
    ${faltaAlgo ? `<p class="neg txt-sm" style="margin-top:8px">${impressa
    ? 'O estoque registrado não cobre esta ordem. Confira se falta lançar alguma compra.'
    : 'Falta material para esta ordem. Dá para salvar assim mesmo e repor antes de imprimir.'}</p>` : ''}
    ${impressa ? `<p class="muted txt-sm" style="margin-top:8px">${impressa === 'acabamento' ? 'Esta ordem já foi impressa' : 'Esta ordem já foi concluída'}: a coluna Em estoque mostra quanto havia sem a baixa dela. Se mudar o produto ou a quantidade, a baixa é refeita ao salvar.</p>` : ''}
    ${!impressa && p.acabamento ? `<p class="hint" style="margin-top:8px">${escrita ? 'Esta peça' : 'Este produto'} passa por acabamento${p.etapasAcabamento ? ` (${esc(p.etapasAcabamento)})` : ''}: quando a impressão terminar, a ordem vai para Em acabamento, e as peças entram no estoque quando o acabamento ficar pronto.</p>` : ''}
  </div>`;
}

/* ---------- Tela: Falhas ---------- */
const opMotivos = ['Descolou da mesa', 'Entupimento', 'Acabou o filamento', 'Queda de energia', 'Suporte falhou', 'Camadas deslocadas', 'Erro de fatiamento', 'Outro'];
VIEWS.falhas = function () {
  const tf = taxaFalha(), limite = addDias(hoje(), -tf.dias), mes = mesAtual();
  const recentes = S.falhas.filter(f => (f.data || '') >= limite);
  const doMes = S.falhas.filter(f => String(f.data || '').slice(0, 7) === mes);
  const botao = '<button type="button" class="btn" onclick="opRegistrarFalha()">+ Registrar falha</button>';
  const situacao = tf.real ? 'Hoje é ela que está valendo.'
    : !S.config.falhaAuto ? 'Hoje essa opção está desligada, por isso vale a taxa fixa.'
      : `Hoje falta produzir mais ${gramas(Math.max(0, tf.minG - tf.prodG))} para ela começar a valer.`;
  const porMotivo = new Map();
  S.falhas.forEach(f => {
    const k = f.motivo || 'Sem motivo', r = porMotivo.get(k) || { nome: k, valor: 0, n: 0 };
    r.valor += num(f.gramas); r.n++;
    porMotivo.set(k, r);
  });
  const rank = [...porMotivo.values()].sort((a, b) => b.valor - a.valor)
    .map(r => ({ nome: r.nome, valor: r.valor, detalhe: opPl(r.n, 'falha', 'falhas') }));
  const lista = opRecentes(S.falhas);
  // no celular, um cartão por falha: o produto e o que se perdeu no alto; o filamento, o motivo e quem registrou embaixo
  const linhas = lista.map(f => {
    const fil = byId('filamentos', f.filamentoId), quem = nomeDaMarca(f.criadoPor, f.criadoEm);
    return `<tr>
      <td class="num k-x">${esc(dataBR(f.data))}</td>
      <td class="k-t"${opColNome}>${f.produtoId ? opProduto(f.produtoId) : '<span class="muted">Avulsa</span>'}<small class="k-cel">${esc(dataBR(f.data))} · ${fil ? esc(fil.nome) : 'filamento excluído'} · ${brl(f.custo)}</small></td>
      <td class="k-x" style="min-width:140px">${fil ? cor(fil.cor) + esc(fil.nome) : '<span class="muted">Filamento excluído</span>'}</td>
      <td class="right num k-v">${gramas(f.gramas)}</td>
      <td class="right num k-x">${brl(f.custo)}</td>
      <td class="k-s" style="min-width:140px">${esc(f.motivo) || '<span class="muted">—</span>'}${quem ? `<small>por ${esc(quem)}</small>` : ''}</td>
      <td class="muted ${f.obs ? 'k-s' : 'k-x'}"${opColNome}>${esc(f.obs)}</td>
      <td class="k-b"><div class="rowbtns">${opBtn('Excluir', 'opExcluirFalha', f.id, 'danger')}</div></td></tr>`;
  }).join('') + (lista.length > 1
    ? `<tr class="total"><td colspan="3">Total</td><td class="right num">${gramas(soma(lista, 'gramas'))}</td><td class="right num">${brl(soma(lista, 'custo'))}</td><td colspan="3"></td></tr>` : '');
  return head('Falhas', 'Cada falha baixa o filamento perdido e ajusta a taxa usada no custo', botao) +
    `<div class="cards">
      ${kpi('Taxa em uso', pct(tf.pct), tf.real ? 'medida nos últimos ' + tf.dias + ' dias' : 'fixa da Configuração')}
      ${kpi('Taxa medida', pct(tf.realPct), gramas(tf.falhaG) + ' perdidos para ' + gramas(tf.prodG) + ' produzidos')}
      ${kpi('Perda em ' + tf.dias + ' dias', brl(soma(recentes, 'custo')), opPl(recentes.length, 'falha', 'falhas') + ' no período')}
      ${kpi('Falhas no mês', nf(doMes.length), gramas(soma(doMes, 'gramas')) + ' de filamento perdido')}
    </div>
    <p class="muted txt-sm" style="margin:-4px 0 18px">A taxa medida passa a valer sozinha quando houver pelo menos ${gramas(tf.minG)} produzido em ${tf.dias} dias e a opção estiver ligada na <a href="#config">Configuração</a>. ${situacao}</p>
    ${lista.length ? `<div class="panel"><h2>Onde mais se perde filamento <small>por motivo</small></h2>${barrasRank(rank, { fmt: gramas, vazio: 'Nenhuma falha registrada.' })}</div>` : ''}
    <div class="panel" id="op-falhas"><h2>Falhas registradas</h2>${lista.length
      ? tabela(['Data', 'Produto', 'Filamento', { t: 'Perdido', r: 1 }, { t: 'Custo', r: 1 }, 'Motivo', 'Observação', ''], linhas, 'cartoes')
      : vazio('Nenhuma falha registrada. Quando uma impressão der errado, registre aqui para baixar o filamento perdido do estoque.', botao)}</div>`;
};
/* " por Mateus" (quem registrou a falha), ou '' sem a marca. */
const opPorFalha = f => { const n = nomeDaMarca(f.criadoPor, f.criadoEm); return n ? ' por ' + esc(n) : ''; };
/* Quando um registro entrou, em palavras: "agora há pouco", "há 5 minutos", "há 2 horas" ou "em 20/11/2026". */
function opQuando(r) {
  const min = Math.round((Date.now() - Date.parse(r.criadoEm || '')) / 60000);
  if (!isFinite(min) || min >= 1440) return r.data ? 'em ' + dataBR(r.data) : 'há mais de um dia';
  return min < 1 ? 'agora há pouco' : min < 60 ? 'há ' + opPl(min, 'minuto', 'minutos') : 'há ' + opPl(Math.floor(min / 60), 'hora', 'horas');
}
/* "+ Registrar falha": com uma ordem imprimindo, já abre o Falhou dela (com o link para a falha de outra peça); com mais de uma,
   pergunta qual; sem nenhuma, a falha avulsa. */
function opRegistrarFalha() {
  if (!S.filamentos.length) { toast('Cadastre um filamento primeiro.'); ir('filamentos'); return; }
  const imp = S.ordens.filter(o => o.status === 'imprimindo');
  if (imp.length === 1) return opFalhou(imp[0].id, true);
  if (!imp.length) return opNovaFalha();
  perguntar('Qual falhou?', 'Há mais de uma ordem imprimindo.', [...imp.map(o => ({ rotulo: opOrdemTxt(o), fn: () => opFalhou(o.id) })), { rotulo: 'Outra peça', fn: () => opNovaFalha() }]);
}
function opFalhaAvulsa() { if (FORM) FORM.sujo = false; fecharForm(); opNovaFalha(); }
/* A janela de falha de sempre (avulsa, de um produto ou de uma ordem que não está imprimindo). Avulsa: nenhum filamento vem
   marcado por engano (a pessoa escolhe). */
function opNovaFalha(produtoId, filamentoId, ordemId) {
  if (!S.filamentos.length) { toast('Cadastre um filamento primeiro.'); ir('filamentos'); return; }
  const p = byId('produtos', produtoId), fils = opPorNome(S.filamentos);
  const doProduto = p ? (p.materiais || []).find(m => { const f = byId('filamentos', m.filamentoId); return f && !f.medio; }) : null;   // o do preço médio não está na lista
  const escolhido = byId('filamentos', filamentoId) ? filamentoId : doProduto ? doProduto.filamentoId : '';
  // falha de uma ordem: código fixo (a ordem, o filamento e o n de nCodigoFalha), contado ao abrir a janela
  const ordem = byId('ordens', ordemId), nFalhas = ordem ? falhasDaOrdem(ordem) : 0, nCod = ordem ? nCodigoFalha(ordem) : 0, vistos = ordem ? codigosNaTela('falhas') : null;
  // a ordem já tem falha registrada (aqui ou no outro aparelho): a janela mostra antes de registrar outra
  const ultima = ordem ? S.falhas.filter(x => x.ordemId === ordem.id).sort((a, b) => String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')))[0] : null;
  const jaTem = !nFalhas ? '' : `<p class="aviso txt-sm" style="margin:0">Esta ordem já tem ${opPl(nFalhas, 'falha registrada', 'falhas registradas')}${ultima
    ? `: a última, ${gramas(ultima.gramas)}${byId('filamentos', ultima.filamentoId) ? ' de ' + esc(byId('filamentos', ultima.filamentoId).nome) : ''}, ${opQuando(ultima)}${opPorFalha(ultima)}` : ''}. Registre de novo só se for outra.</p>`;
  openForm({
    title: 'Registrar falha',
    fields: [
      ...(jaTem ? [{ type: 'html', html: jaTem }] : []),
      { k: 'data', label: 'Data', type: 'date', req: true },
      // os produtos do catálogo (a peça escrita da ordem que falhou continua na lista)
      { k: 'produtoId', label: 'Produto', type: 'select', options: [['', '— não sei / avulsa —']].concat(opPorNome(produtosDoCatalogo()).map(x => [x.id, x.nome]), p && ehPecaEscrita(p) ? [[p.id, p.nome + ' (peça escrita)']] : []) },
      { k: 'filamentoId', label: 'Filamento perdido', type: 'select', req: true, options: (escolhido ? [] : [['', '— escolha o filamento —']]).concat(fils.map(f => [f.id, f.nome])) },
      { k: 'gramas', label: 'Quanto se perdeu (g)', type: 'number', req: true, hint: 'Peso aproximado do que foi para o lixo' },
      { k: 'motivo', label: 'Motivo', type: 'select', options: opMotivos.map(m => [m, m]), full: true },
      { k: 'obs', label: 'Observação', type: 'textarea', rows: 2 },
    ],
    vals: { data: hoje(), produtoId: p ? p.id : '', gramas: '', motivo: opMotivos[0], obs: '', filamentoId: escolhido },
    /* Ao trocar o produto, já escolhe o primeiro filamento dele. */
    change: el => {
      if (el.name !== 'produtoId') return;
      const prod = byId('produtos', el.value);
      const m = prod && (prod.materiais || []).find(x => byId('filamentos', x.filamentoId));
      if (m) setCampo('filamentoId', m.filamentoId);
    },
    preview: d => {
      const prod = byId('produtos', d.produtoId), f = byId('filamentos', d.filamentoId), frases = [];
      const g = prod ? soma((prod.materiais || []).filter(m => m.filamentoId === d.filamentoId), 'pesoG') : 0;
      if (g > 0) frases.push(`Uma peça inteira de ${esc(prod.nome)} usa ${gramas(g)} deste filamento.`);
      if (f) frases.push(`Em estoque hoje: ${gramas(f.estoqueG)}.`);
      return frases.length ? `<p class="hint" style="margin-top:12px">${frases.join(' ')}</p>` : '';
    },
    save: d => {
      if (!(d.gramas > 0)) { toast('Informe quantos gramas de filamento foram perdidos.', 'bad'); return false; }
      const f = byId('filamentos', d.filamentoId);
      if (!f) { toast('Escolha o filamento que foi perdido.', 'bad'); return false; }
      if (ordem) {
        // o código desta falha, com o filamento escolhido. Se ele entrou com a janela aberta (o outro aparelho registrou a
        // mesma falha), não registra em dobro
        const id = codigoFalha(ordem, d.filamentoId, nCod, vistos), ja = byId('falhas', id);
        if (ja) { toast(`Outro aparelho já registrou esta falha (${gramas(ja.gramas)} de ${f.nome}) enquanto esta janela estava aberta. Nada foi gravado em dobro: confira em Falhas e registre de novo, se for outra.`, 'bad'); return; }
        registrarFalha({ ...d, id, ordemId: ordem.id });
      } else registrarFalha(d);
      toast(`Falha registrada: baixa de ${gramas(d.gramas)} em ${f.nome}.`);
    },
  });
}
function opExcluirFalha(id) {
  const x = byId('falhas', id);
  if (!x) return render();
  const f = byId('filamentos', x.filamentoId);
  const volta = f ? `O filamento volta para o estoque de ${f.nome}.` : 'O filamento desta falha não existe mais, então nenhum estoque muda.';
  if (!confirmar(`Excluir esta falha de ${gramas(x.gramas)}?\n\n${volta}`)) return;
  excluirFalha(x);
  opRender();
  toast('Falha excluída.');
}

/* ---------- Tela: Manutenção ---------- */
const opSugeridos = [['Limpar e nivelar a mesa', 50], ['Lubrificar eixos e fusos', 200], ['Verificar correias', 300], ['Trocar o bico', 500]];
VIEWS.manutencao = function () {
  const h = horimetro(), real = manutencaoRealHora();
  const itens = S.manutItens.map(i => ({ i, s: statusManutencao(i) })).sort((a, b) => b.s.pct - a.s.pct);
  const vencidos = itens.filter(x => x.s.estado === 'vencida').length, proximos = itens.filter(x => x.s.estado === 'proxima').length;
  const linhasItens = itens.map(({ i, s }) => {
    const tipo = s.estado === 'vencida' ? 'bad' : s.estado === 'proxima' ? 'warn' : 'ok';
    const rotulo = s.estado === 'vencida' ? 'Vencida' : s.estado === 'proxima' ? 'Próxima' : 'Em dia';
    // no celular, um cartão por item (como o histórico): o nome e a situação no alto, o uso embaixo, Feito, Editar e Excluir à vista
    return `<tr>
      <td class="k-t"${opColNome}><b>${esc(i.nome)}</b><small class="k-cel">a cada ${nf(i.intervaloH)} h</small></td>
      <td class="num k-x">${nf(i.intervaloH)} h</td>
      <td class="k-s" style="min-width:140px">${medidor(s.pct, tipo)}<small style="margin-top:4px">${nf(s.usadoH, 1)} de ${nf(i.intervaloH)} h</small></td>
      <td class="k-v">${selo(rotulo, tipo)}</td>
      <td class="k-b"><div class="rowbtns">${opBtn('Feito', 'opFeito', i.id, s.estado === 'ok' ? 'ghost' : '')}${opBtn('Editar', 'opEditarItem', i.id)}${opBtn('Excluir', 'opExcluirItem', i.id, 'danger')}</div></td></tr>`;
  }).join('');
  const hist = opRecentes(S.manutHist);
  // no celular, um cartão por manutenção feita: o que foi feito e o custo no alto, a data e o horímetro embaixo
  const linhasHist = hist.map(m => `<tr>
      <td class="num k-x">${esc(dataBR(m.data))}</td>
      <td class="k-t"${opColNome}>${esc(m.descricao)}<small class="k-cel">${esc(dataBR(m.data))} · horímetro ${nf(m.horimetro, 1)} h</small></td>
      <td class="right num k-x">${nf(m.horimetro, 1)} h</td>
      <td class="right num k-v">${brl(m.custo)}</td>
      <td class="k-b"><div class="rowbtns">${opBtn('Excluir', 'opExcluirHist', m.id, 'danger')}</div></td></tr>`).join('');
  // "Manutenção feita": marcar uma ou várias (a mais urgente já vem marcada, se estiver vencida) e registrar juntas
  return head('Manutenção', 'Avisos por horas impressas e histórico de custos',
    (itens.length ? '<button type="button" class="btn" onclick="opFeito(\'\')">Manutenção feita</button>' : '') +
    `<button type="button" class="btn${itens.length ? ' ghost' : ''}" onclick="opEditarItem()">+ Novo item</button><button type="button" class="btn ghost" onclick="opManutAvulsa()">Registrar manutenção avulsa</button>`) +
    `<div class="cards">
      ${kpi('Horímetro', nf(h, 1) + ' h', 'horas impressas')}
      ${kpi('Gasto com manutenção', brl(soma(S.manutHist, 'custo')), opPl(S.manutHist.length, 'registro no histórico', 'registros no histórico'))}
      ${kpi('Custo real por hora', brl(real.porHora), 'na Configuração: ' + brl(S.config.manutencaoHora) + '/h')}
      ${kpi('Itens vencidos', nf(vencidos), proximos ? opPl(proximos, 'item perto de vencer', 'itens perto de vencer') : 'nenhum item perto de vencer', vencidos ? 'neg' : '')}
    </div>
    <p class="muted txt-sm" style="margin:-4px 0 18px">O horímetro soma as horas de impressão das ordens já impressas. Se a impressora já tinha horas de uso, informe o horímetro inicial na <a href="#config">Configuração</a>.</p>
    <div class="panel" id="op-itens"><h2>Itens de manutenção</h2>${itens.length
      ? tabela(['Item', 'A cada', 'Uso desde a última vez', 'Situação', ''], linhasItens, 'cartoes')
      : vazio('Nenhum item cadastrado. Cadastre o que precisa ser feito de tempos em tempos e o sistema avisa quando chegar a hora.',
        '<button type="button" class="btn" onclick="opAdicionarSugeridos()">Adicionar itens sugeridos</button>')}</div>
    <div class="panel" id="op-hist"><h2>Histórico</h2>${hist.length
      ? tabela(['Data', 'O que foi feito', { t: 'Horímetro', r: 1 }, { t: 'Custo', r: 1 }, ''], linhasHist, 'cartoes')
      : vazio('Nenhuma manutenção registrada ainda. Clique em Feito em um item ou registre uma manutenção avulsa.')}</div>`;
};
function opAdicionarSugeridos() {
  const h = horimetro();
  // código fixo por item sugerido: clicar nos dois aparelhos ao mesmo tempo não repete os itens
  opSugeridos.forEach(([nome, intervaloH]) => {
    const id = ('sug-' + nomeSeguro(nome).replace(/[.]/g, '-').toLowerCase()).slice(0, 64);
    if (!S.manutItens.some(i => i.nome === nome || i.id === id)) put('manutItens', { id, nome, intervaloH, ultimaH: h }, { seExistir: 'ignorar' });
  });
  render();
  toast('Itens sugeridos adicionados. Ajuste os intervalos como preferir.');
}
/* Formulário do item (sem id = novo). */
function opEditarItem(id) {
  const item = byId('manutItens', id), itemId = item ? item.id : '', h = arred(horimetro(), 1);
  // o horímetro da última vez como a janela mostrou ao abrir (o registro na tela muda se outro aparelho der "Feito")
  const ultimaMostrada = item ? arred(item.ultimaH, 1) : null;
  openForm({
    title: item ? 'Editar item de manutenção' : 'Novo item de manutenção',
    registro: item ? ['manutItens', item.id] : null,
    fields: [
      { k: 'nome', label: 'O que precisa ser feito', req: true, full: true, ph: 'Ex.: Trocar o bico' },
      { k: 'intervaloH', label: 'A cada quantas horas de impressão', type: 'number', req: true },
      { k: 'ultimaH', label: 'Horímetro na última vez que foi feito', type: 'number', hint: 'Hoje o horímetro marca ' + nf(h, 1) + ' h' },
    ],
    vals: item ? { nome: item.nome, intervaloH: item.intervaloH, ultimaH: ultimaMostrada } : { nome: '', intervaloH: '', ultimaH: h },
    save: d => {
      const agora = arred(horimetro(), 1);
      if (!d.nome) { toast('Dê um nome para o item.', 'bad'); return false; }
      if (!(d.intervaloH > 0)) { toast('Informe de quantas em quantas horas de impressão ele deve ser feito.', 'bad'); return false; }
      if (d.ultimaH > agora + 0.0001) { toast(`O horímetro está em ${nf(agora, 1)} h; a última vez não pode ser depois disso. Se a impressora já tinha horas de uso, informe o horímetro inicial na Configuração.`, 'bad'); return false; }
      /* a tela mostra o horímetro arredondado; sem mexer no campo, guarda o valor exato */
      if (!itemId) {
        put('manutItens', { id: uid(), nome: d.nome, intervaloH: d.intervaloH, ultimaH: d.ultimaH === agora ? horimetro() : d.ultimaH });
        toast('Item criado.');
        return;
      }
      const atual = byId('manutItens', itemId);
      if (!atual) { toast('Este item não existe mais.', 'bad'); return; }
      // campo como abriu: fica o valor de agora (exato, ou o "Feito" que outro aparelho deu com a janela aberta)
      const ultimaH = d.ultimaH === ultimaMostrada ? atual.ultimaH : d.ultimaH;
      put('manutItens', { ...atual, nome: d.nome, intervaloH: d.intervaloH, ultimaH });
      toast('Item atualizado.');
    },
  });
}
function opExcluirItem(id) {
  const item = byId('manutItens', id);
  if (!item) return render();
  if (!confirmar(`Excluir o item "${item.nome}"?\n\nO sistema para de avisar sobre ele. O histórico já registrado continua guardado.`)) return;
  rm('manutItens', item.id);
  opRender();
  toast('Item excluído.');
}
/* ---------- Manutenção feita: uma ou várias juntas ----------
   Os itens da lista, cada um com a caixa de marcar e o custo (só se gastou): o item tocado já vem marcado; sem item escolhido (o Buscar
   ou fazer, o + e o botão do alto da tela Manutenção), só o mais urgente, se estiver vencido (marcar outros fica por conta da pessoa:
   dois Enter seguidos não registram o que não foi feito); a data e o que foi feito (opcional) valem para todos. Registrar
   grava os marcados numa gravação só, cada um com o seu código fixo (o item e quantos "Feito" ele tinha quando a janela abriu: os dois
   aparelhos que registram a mesma manutenção chegam ao mesmo código, e nada entra em dobro), o seu "feitos" e o horímetro de agora
   (registrarManutencao, em calc.js). O custo do primeiro item se chama "custo" (como na janela de um item só). */
function opFeito(id) {
  if (id && !byId('manutItens', id)) { toast('Este item não existe mais.', 'bad'); return render(); }
  if (!S.manutItens.length) return opManutAvulsa();
  // o código de cada manutenção, contado ao abrir a janela (código já usado antes, como o de um item excluído e criado de novo com o
  // mesmo código, passa para o próximo livre)
  const itens = S.manutItens.map(i => ({ i, s: statusManutencao(i) })).sort((a, b) => (b.i.id === id) - (a.i.id === id) || b.s.pct - a.s.pct).map(x => {
    const raiz = ('mh-' + x.i.id).slice(0, 40) + '-';
    let feitos = Math.max(0, Math.floor(num(x.i.feitos)));
    while (byId('manutHist', raiz + feitos)) feitos++;
    return { ...x, feitos, cod: raiz + feitos };
  });
  const marcado = x => (id ? x.i.id === id : x === itens[0] && x.s.estado === 'vencida'), custo = k => (k ? 'custo' + k : 'custo');
  const situacao = x => (x.s.estado === 'vencida' ? `<small class="neg">vencida: ${nf(x.s.usadoH)} h de ${nf(x.i.intervaloH)} h</small>` : x.s.estado === 'proxima' ? `<small class="aviso">faltam ${nf(x.s.faltaH)} h</small>`
    : `<small>em dia: ${nf(x.s.usadoH)} h de ${nf(x.i.intervaloH)} h</small>`);
  const linha = (x, k) => `<div class="op-item${marcado(x) ? ' on' : ''}"><label class="check"><input type="checkbox" name="item${k}" data-id="${esc(x.i.id)}"${marcado(x) ? ' checked' : ''} onchange="opItensManut()"><span><b>${esc(x.i.nome)}</b>${situacao(x)}</span></label>` +
    `<span class="op-un op-rs" data-un="R$"><input type="text" inputmode="decimal" autocomplete="off" data-num="1" name="${custo(k)}" placeholder="0" aria-label="Quanto custou: ${esc(x.i.nome)}"></span></div>`;
  openForm({
    title: 'Manutenção feita', saveLabel: 'Registrar',
    fields: [
      { type: 'html', html: `<p class="hint op-manut-hint">O horímetro marca ${nf(horimetro(), 1)} h. Ao registrar, a contagem de cada item marcado volta a zero. O custo é só se gastou (peças e materiais).</p><div class="op-itens">${itens.map(linha).join('')}</div>` },
      { k: 'data', label: 'Feita em', type: 'date', req: true },
      { k: 'descricao', label: 'O que foi feito (opcional)', ph: 'Ex.: Troca do bico 0,4 mm' },
      { type: 'html', html: '<p class="op-sub op-manut-outra">Foi outra coisa, fora da lista? <button type="button" class="link" onclick="opManutAvulsaDaJanela()">Registrar manutenção avulsa</button></p>' },
    ],
    vals: { data: hoje(), descricao: '' },
    save: (d, form) => {
      const sel = itens.map((x, k) => ({ ...x, on: !!(campoDoForm(form, 'item' + k) || {}).checked, custo: num((campoDoForm(form, custo(k)) || {}).value) })).filter(x => x.on);
      if (!sel.length) { toast('Marque o que foi feito.', 'bad'); return false; }
      const nomes = l => cadJuntar(l.map(x => '“' + x.i.nome + '”'));
      // excluído no outro aparelho, ou registrado lá com esta janela aberta (o mesmo código): fica de fora, e nada entra em dobro
      const fora = sel.filter(x => !byId('manutItens', x.i.id)), ja = sel.filter(x => !fora.includes(x) && byId('manutHist', x.cod)), vale = sel.filter(x => !fora.includes(x) && !ja.includes(x));
      if (ja.length) toast(sel.length === 1 ? 'Esta manutenção já foi registrada em outro aparelho. Nada foi gravado em dobro.'
        : `${nomes(ja)} já ${ja.length === 1 ? 'foi registrada' : 'foram registradas'} em outro aparelho. Nada foi gravado em dobro.`, 'bad');
      if (fora.length) toast(`${nomes(fora)} não existe${fora.length === 1 ? '' : 'm'} mais: foi excluído no outro aparelho.`, 'bad');
      if (!vale.length) return;
      const descricao = x => (!d.descricao ? x.i.nome : vale.length === 1 ? d.descricao : x.i.nome + ': ' + d.descricao);
      vale.forEach(x => registrarManutencao({ id: x.cod, feitos: x.feitos, itemId: x.i.id, data: d.data, custo: x.custo, descricao: descricao(x) }));
      // uma gravação só: se o outro aparelho registrou uma delas (ou excluiu o item) pouco antes, nenhuma entra, e o aviso diz isso
      const g = grupoAtual && grupoAtual.ops.size ? grupoAtual : null;
      if (g && vale.length > 1) g.explicar = recusas => {
        const x = recusas[0] || {};
        toast(`${x.motivo === 'existe' ? 'Uma delas já tinha sido registrada em outro aparelho' : 'Outro aparelho mexeu num destes itens'} pouco antes. Nada foi gravado: confira em Manutenção e registre de novo o que faltar.`, 'bad');
        return true;
      };
      toast(vale.length === 1 ? 'Manutenção registrada. A contagem do item voltou a zero.' : `${nf(vale.length)} manutenções registradas. As contagens voltaram a zero.`);
    },
  });
  FORM.form.classList.add('op-manut-feita');
  opItensManut();
}
/* O botão Registrar diz quantas vão ser registradas (e não vale sem nenhuma marcada). */
function opItensManut() {
  const form = FORM && FORM.form;
  if (!form) return;
  const cs = $$('.op-item input[type=checkbox]', form), n = cs.filter(c => c.checked).length, b = $('button[type=submit]', form);
  cs.forEach(c => c.closest('.op-item').classList.toggle('on', c.checked));
  if (b) { b.textContent = n ? `Registrar ${opPl(n, 'manutenção', 'manutenções')}` : 'Marque o que foi feito'; b.disabled = !n; }
}
function opManutAvulsaDaJanela() { if (FORM) FORM.sujo = false; fecharForm(); opManutAvulsa(); }
/* Manutenção avulsa: consertos e trocas que não estão na lista de itens (não zera a contagem de nenhum item). */
function opManutAvulsa() {
  openForm({
    title: 'Registrar manutenção avulsa',
    fields: [
      { type: 'html', html: '<p class="hint" style="margin:0">Use para consertos e trocas que não estão na lista de itens. Não zera a contagem de nenhum item.</p>' },
      { k: 'data', label: 'Data', type: 'date', req: true },
      { k: 'custo', label: 'Quanto custou (R$)', type: 'number', hint: 'Peças e materiais. Deixe vazio se não gastou nada.' },
      { k: 'descricao', label: 'O que foi feito', req: true, full: true, ph: 'Ex.: Troca do bico 0,4 mm' },
    ],
    vals: { data: hoje(), custo: '', descricao: '' },
    save: d => {
      if (!d.descricao) { toast('Descreva o que foi feito.', 'bad'); return false; }
      registrarManutencao({ data: d.data, descricao: d.descricao, custo: d.custo });
      toast('Manutenção registrada.');
    },
  });
}
function opExcluirHist(id) {
  const m = byId('manutHist', id);
  if (!m) return render();
  if (!confirmar(`Excluir "${m.descricao || 'Manutenção'}" de ${dataBR(m.data)} do histórico?\n\nO custo sai das contas. A contagem de horas dos itens não muda.`)) return;
  rm('manutHist', m.id);
  opRender();
  toast('Registro excluído.');
}

/* ---------- A tela mudou pelo outro aparelho: os botões que mudaram esperam 1 s ----------
   Quando o que chega do outro aparelho muda um botão do bloco ou das listas do Painel (outra ordem imprimindo, outra próxima, uma
   linha a mais ou a menos; também a lista O que comprar, no Painel e em Compras: o que o outro marcou como pedido sai da lista)
   ou o tira do lugar, por 1 s ele não vale: o toque de quem ia apertar o botão de antes cai no vazio, em
   vez de fazer outra coisa (provado no estudo: 60 e 300 ms depois não valem, 1.300 ms vale). Vale também no desenho que acontece
   ao fechar uma janela (o que chegou com ela aberta, que a pessoa ainda não viu). Um botão igual e no mesmo lugar continua
   valendo. Não espera o desenho que este aparelho causou: uma ação (algo gravado aqui até 0,9 s antes), Ver mais, Mostrar as
   outras, a troca de tela. Pelo teclado nada muda. #main.op-espera: há botão esperando. */
let opBotoesAntes = new Map(), opEsperaAte = new Map(), opEsperaTimer = 0, opRedesenhoDaqui = false;
function opRenderDaqui() { opRedesenhoDaqui = true; try { render(); } finally { opRedesenhoDaqui = false; } }
function opMarcarEspera() {
  const agora = Date.now(), main = $('#main');
  if (!main) return;
  let fim = 0;
  $$('.op-acao', main).forEach(b => { const ate = opEsperaAte.get(b._opK) || 0; b.classList.toggle('op-espera', ate > agora); if (ate > agora) fim = Math.max(fim, ate); });
  main.classList.toggle('op-espera', fim > agora);
  opEsperaAte.forEach((ate, k) => { if (ate <= agora) opEsperaAte.delete(k); });
  clearTimeout(opEsperaTimer);
  if (fim) opEsperaTimer = setTimeout(opMarcarEspera, fim - agora + 20);
}
/* Cada botão op-acao à vista: a chave (o que ele faz, a ordem e quantas vezes ela já apareceu) e o lugar dentro da área de
   trabalho, pelo desenho da página (não muda com a rolagem nem com a animação de entrada dos cartões). O que está escondido (ex.:
   o Iniciar da Próxima no celular) não conta. */
function opLugaresDosBotoes() {
  const main = $('#main'), r = new Map(), vezes = new Map();
  if (!main) return r;
  $$('.op-acao', main).forEach(b => {
    const base = [b.getAttribute('onclick'), b.dataset.id, b.dataset.prox || ''].join('|'), n = (vezes.get(base) || 0) + 1;
    vezes.set(base, n);
    b._opK = base + '#' + n;
    if (!b.offsetParent) return;
    let x = 0, y = 0, e = b;
    while (e && e !== main && main.contains(e)) { x += e.offsetLeft; y += e.offsetTop; e = e.offsetParent; }
    r.set(b._opK, [x, y]);
  });
  return r;
}
DEPOIS_RENDER.push(trocou => {
  const daqui = trocou || opRedesenhoDaqui || Date.now() - ultimaAcao <= 900, agora = opLugaresDosBotoes();
  if (trocou) opEsperaAte.clear();
  if (!daqui) agora.forEach((lugar, k) => { const antes = opBotoesAntes.get(k); if (!antes || Math.abs(antes[0] - lugar[0]) > 3 || Math.abs(antes[1] - lugar[1]) > 3) opEsperaAte.set(k, Date.now() + 1000); });
  opBotoesAntes = agora;
  opMarcarEspera();
});
// a fonte terminou de carregar depois do desenho (o texto mudou de tamanho e os botões de lugar): o lugar de agora é o que vale
if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { opBotoesAntes = opLugaresDosBotoes(); });
