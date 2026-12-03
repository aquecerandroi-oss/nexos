'use strict';
/* Nexos — cadastros: telas de Produtos, Filamentos, Compras e Insumos, a lista O que comprar e o Acertar estoque.
   Outros arquivos chamam: cadEditarProduto(id) (sem id = produto novo), cadNovaCompra(filamentoId) e cadReporInsumo(id) (as
   janelas já preenchidas com a última compra; cadNovaCompra() sem filamento abre a de vários itens, cadNota), cadEditarFilamento(id)
   (sem id = o filamento novo, já com a primeira compra), cadListaComprar('painel' | 'compras'), cadAcertar('fil' | 'ins' | 'prod', id),
   cadAcertarEscolher() (escolher o item e acertar) e, nas Peças prontas, cadFiltroHTML, cadVerEstoque e cadNivel (a ordem do que acaba
   primeiro, o filtro e a barra). A calculadora da peça sob encomenda do orçamento (views-comercial.js) usa os mesmos campos, a mesma conta
   e o mesmo quadro do custo do produto (cadCamposCusto, cadPecaDaJanela e cadQuadroCusto) e o mesmo leitor do arquivo do fatiador.
   Tudo que é global neste arquivo começa com "cad". A matemática de custo, estoque e preço médio fica em calc.js.
   O peso e o tempo do arquivo do fatiador vêm de lerArquivoFatiado(file), de fatiador.js, quando ele está carregado; do arquivo sem fatiar
   (3MF de projeto, STL, ZIP de STL), de fpcPesoTempo(file), de fatiador-pc.js: o programa no PC ou a estimativa do motor. */

const cadTiposFilamento = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'Nylon', 'Outro'];
const CAD_MODELO_ACEITA = '.stl,.3mf,.obj,.step,.stp,.gcode,.gco,.zip';   // o Modelo 3D do produto (o .obj e o .step são guardados, mas não lidos)
const cadUnidades = ['un', 'par', 'm', 'g', 'ml', 'folha'];
let cadBusca = '';   // o que foi digitado na busca de produtos (continua valendo depois de um render)

/* ---------- Ajudantes ---------- */
const cadNorm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const cadPalavras = txt => cadNorm(txt).split(/\s+/).filter(Boolean);
const cadPorNome = lista => [...(lista || [])].sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' }));
const cadPlural = (n, um, varios) => nf(n) + ' ' + (num(n) === 1 ? um : varios);
/* R$ com até 4 casas decimais (insumo barato: R$ 0,035 por unidade). */
const cadCusto = v => num(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4 });
/* Bolinha de cor do filamento; só aceita cor no formato #rrggbb. */
const cadPonto = c => cor(/^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : '#888');
/* Botão de linha de tabela. O id vai em data-id, nunca dentro do código do onclick. */
const cadBtn = (rotulo, fn, id, cls = 'ghost', dica = '') =>
  `<button type="button" class="btn ${cls} sm" data-id="${esc(id)}"${dica ? ` title="${esc(dica)}"` : ''} onclick="${fn}(this.dataset.id)">${rotulo}</button>`;
/* Campos que também mudam sozinhos (estoque, preço médio): se a pessoa não mexeu no campo, vale o valor mais novo
   do registro — ele pode ter mudado em outro aparelho (uma venda, uma compra) enquanto a janela estava aberta. */
const cadValorAtual = (d, k, aoAbrir, atual) => (aoAbrir && atual && d[k] === num(aoAbrir[k]) ? num(atual[k]) : d[k]);
/* Link dentro de um formulário: fecha a janela (perguntando se pode descartar; com a calculadora da peça por cima do orçamento, as duas) e
   só então troca de tela (sairPara, em base.js). */
function cadSairPara(pg) { sairPara(pg); }

/* ---------- Produtos ----------
   Os produtos do catálogo (produtosDoCatalogo): a peça escrita de um pedido (o produto escondido, produtos.encomenda) fica fora, até alguém apertar
   "Guardar em Produtos" nos detalhes do pedido. */
VIEWS.produtos = function () {
  const novo = '<button class="btn" onclick="cadEditarProduto()">+ Novo produto</button>';
  const topo = head('Produtos', 'Custo de cada peça e lucro em cada canal de venda', novo), catalogo = produtosDoCatalogo();
  if (!catalogo.length) {
    return topo + '<div class="panel">' + (S.filamentos.length || filMedio()     // o preço médio da Configuração também serve (versão 32)
      ? vazio('Nenhum produto cadastrado. Cadastre o primeiro para ver quanto ele custa e quanto sobra em cada canal de venda.', novo)
      : vazio('Antes do primeiro produto, cadastre o filamento que ele usa: o custo da peça sai do preço por kg do filamento.', '<a class="btn" href="#filamentos">Cadastrar filamento</a>')) + '</div>';
  }
  const podeProduzir = typeof opNovaOrdem === 'function', podeVender = typeof comNovaVenda === 'function', podeOtimizar = typeof otmAbrirComProduto === 'function';
  const temFotos = catalogo.some(p => p.foto && p.foto.path);
  const termo = cadPalavras(cadBusca);
  let visiveis = 0;
  const linhas = cadPorNome(catalogo).map(p => {
    const c = custoProduto(p), est = num(p.estoque), minimo = num(p.estoqueMinimo);
    const canais = canaisDoProduto(p).filter(x => x.vende);
    const busca = cadNorm((p.nome || '') + ' ' + (p.categoria || '') + ' ' + (p.sku || ''));
    const mostra = termo.every(t => busca.includes(t));
    if (mostra) visiveis++;
    const foto = p.foto && p.foto.path
      ? `<img class="mini" data-path="${esc(p.foto.path)}" alt="" style="flex:none">`
      : (temFotos ? '<span class="mini" style="flex:none"></span>' : '');
    const pontos = c.itens.map(i => `<span title="${esc((i.fil ? i.fil.nome : 'Filamento excluído') + ' · ' + gramas(i.g))}">${cadPonto(i.fil && i.fil.cor)}</span>`).join('');
    /* uma linha por canal, em três colunas alinhadas: canal, preço e lucro. Com pouco espaço, o nome do canal
       e a margem quebram de linha em vez de a tabela ganhar rolagem. */
    const precos = canais.length
      ? `<div style="display:grid;grid-template-columns:minmax(5.2em,auto) auto auto;justify-content:start;align-items:baseline;gap:2px 10px">${canais.map(x =>
          `<span class="muted">${esc(x.canal.nome)}</span><b class="right num">${brl(x.preco)}</b><span class="txt-sm ${x.lucro < 0 ? 'neg' : 'pos'}"><span class="nowrap">lucro ${brl(x.lucro)}</span> <span class="nowrap">(${pct(x.margem)})</span></span>`).join('')}</div>`
      : selo('Sem preço', 'warn');
    /* botões em duas linhas (usar o produto em cima, cuidar do cadastro embaixo) para a tabela caber em telas menores */
    const usar = (podeProduzir ? cadBtn('Produzir', 'cadProduzir', p.id) : '') + (podeVender ? cadBtn('Vender', 'cadVender', p.id) : '') +
      (p.arquivo && p.arquivo.path ? cadBtn('Modelo', 'cadBaixarModelo', p.id, 'ghost', 'Baixar ' + (p.arquivo.nome || 'o modelo 3D')) : '') +
      /* o Otimizador de arquivos (otimizador.js) abre já com o Modelo 3D do projeto do Bambu Studio */
      (podeOtimizar && p.arquivo && p.arquivo.path && /\.3mf$/i.test(String(p.arquivo.nome || p.arquivo.path)) ? cadBtn('Otimizar', 'otmAbrirComProduto', p.id, 'ghost', 'Cópias para a A1 e a A1 mini') : '');
    const cuidar = cadBtn('Editar', 'cadEditarProduto', p.id) + cadBtn('Duplicar', 'cadDuplicarProduto', p.id) + cadBtn('Excluir', 'cadExcluirProduto', p.id, 'danger');
    const sub = [p.categoria ? esc(p.categoria) : '', p.sku ? 'SKU ' + esc(p.sku) : ''].filter(Boolean).join(' · ');
    const acabamento = p.acabamento ? `<span title="${esc(p.etapasAcabamento || 'Passa por acabamento depois de imprimir')}">${selo('Acabamento', 'info')}</span>` : '';
    /* estoque mínimo: "mín. N" embaixo do estoque e o selo quando está abaixo dele */
    const estMin = minimo > 0 ? `<small>mín. ${nf(minimo)}</small>${est < minimo ? selo('Abaixo do mínimo', 'warn') : ''}` : '';
    // no celular, um cartão por produto (o nome e o estoque no alto; os materiais, o custo e os canais embaixo; todos os botões à vista)
    return `<tr data-busca="${esc(busca)}"${mostra ? '' : ' hidden'}>
      <td class="k-t"><div class="comfoto">${foto}<div style="min-width:110px;max-width:240px"><b>${esc(p.nome)}</b>${sub ? `<small>${sub}</small>` : ''}${acabamento}</div></div></td>
      <td class="k-s"><span class="nowrap">${pontos}</span><small class="nowrap">${gramas(c.pesoG)} · ${horasFmt(c.horas)}<span class="k-cel-i"> · custo ${brl(c.custo)}</span></small>${c.semFilamento ? selo('Sem filamento', 'warn') : ''}${c.itens.some(i => i.fil && i.fil.medio) ? `<span title="Filamento que não está cadastrado: o custo usa o preço médio da Configuração">${selo('Preço médio', 'info')}</span>` : ''}</td>
      <td class="right num k-x">${brl(c.custo)}</td>
      <td class="k-s">${precos}</td>
      <td class="right num k-v${est < 0 ? ' neg' : ''}" data-l="Em estoque">${nf(est)}${estMin}</td>
      <td class="k-b"><div class="stack" style="gap:6px">${usar ? `<div class="rowbtns">${usar}</div>` : ''}<div class="rowbtns">${cuidar}</div></div></td>
    </tr>`;
  }).join('');
  const semFilamento = S.filamentos.length || filMedio() ? '' :
    '<div class="panel"><span class="aviso">Nenhum filamento cadastrado.</span> Sem filamento não dá para calcular o custo das peças. <a href="#filamentos">Cadastrar filamento</a></div>';
  return topo + semFilamento + `<div class="panel">
    <div class="filtros"><div class="espaco" style="max-width:380px">
      <label for="cadBuscaProd">Buscar produto</label>
      <input id="cadBuscaProd" type="search" autocomplete="off" placeholder="Nome, categoria ou SKU" value="${esc(cadBusca)}" oninput="cadFiltrarProdutos(this.value)">
    </div></div>
    ${tabela(['Produto', 'Materiais', { t: 'Custo', r: 1 }, 'Canais', { t: 'Estoque', r: 1 }, ''], linhas, 'cartoes')}
    <div id="cadSemBusca"${visiveis ? ' hidden' : ''}>${vazio('Nenhum produto encontrado com essa busca.')}</div>
  </div>`;
};
/* Filtra as linhas direto na tela, sem render(), para a busca não perder o foco. */
function cadFiltrarProdutos(txt) {
  cadBusca = String(txt ?? '');
  const termo = cadPalavras(cadBusca);
  let visiveis = 0;
  $$('#main tr[data-busca]').forEach(tr => {
    const mostra = termo.every(t => (tr.dataset.busca || '').includes(t));
    tr.hidden = !mostra;
    if (mostra) visiveis++;
  });
  const sem = $('#cadSemBusca');
  if (sem) sem.hidden = visiveis > 0;
}
function cadProduzir(id) { if (typeof opNovaOrdem === 'function') opNovaOrdem(id); }
function cadVender(id) { if (typeof comNovaVenda === 'function') comNovaVenda(id); }
function cadBaixarModelo(id) {
  const p = byId('produtos', id);
  if (p && p.arquivo && p.arquivo.path) baixarArquivo(p.arquivo.path, p.arquivo.nome);
}
/* Abre o formulário de produto. Sem id = produto novo. Também é chamado por outras telas. */
function cadEditarProduto(id) {
  if (!id) return cadFormProduto(null, null);
  const p = byId('produtos', id);
  if (!p) return toast('Este produto não existe mais.', 'bad');
  cadFormProduto(p, p);
}
function cadDuplicarProduto(id) {
  const p = byId('produtos', id);
  if (!p) return;
  /* o SKU não vai junto: cada código do marketplace liga um produto só */
  const copia = { ...p, nome: (p.nome || '') + ' (cópia)', foto: null, arquivo: null, arquivoA1: null, arquivoA1mini: null, otimizacao: null, estoque: 0, sku: '' };
  delete copia.id;
  cadFormProduto(null, copia);
}
function cadExcluirProduto(id) {
  const p = byId('produtos', id);
  if (!p) return;
  const abertas = S.ordens.filter(o => o.produtoId === id && ORDEM_ABERTA(o)).length;   // fila, impressora e acabamento
  const avisos = [];
  if (num(p.estoque) > 0) avisos.push('Há ' + cadPlural(p.estoque, 'peça pronta', 'peças prontas') + ' em estoque.');
  if (abertas) avisos.push('Há ' + cadPlural(abertas, 'ordem de produção em aberto', 'ordens de produção em aberto') + ' com este produto.');
  if (!confirmar(`Excluir o produto "${p.nome}"?` + (avisos.length ? '\n\nAtenção:\n' + avisos.join('\n') : '') + '\n\nAs vendas já registradas continuam nos relatórios.')) return;
  rm('produtos', id);
  removerArquivos([p.foto && p.foto.path, p.arquivo && p.arquivo.path, ...(typeof otmArquivosDoProduto === 'function' ? otmArquivosDoProduto(p) : [])]);   // as cópias do Otimizador
  render();
  toast('Produto excluído.');
}
/* Texto curto com o que o canal desconta, para a dica do campo de preço. */
function cadTaxasCanal(c) {
  const t = [];
  if (num(c.pct) > 0) t.push('comissão de ' + pct(c.pct));
  if (num(c.fixa) > 0) t.push('taxa fixa de ' + brl(c.fixa) + ' por unidade');
  if (num(c.frete) > 0) t.push('frete de ' + brl(c.frete) + ' por pedido');
  return t.length ? 'Descontos: ' + t.join(' + ') : 'Canal sem taxas';
}
/* Os campos do custo de UMA peça, os mesmos no produto e na peça sob encomenda do orçamento (a calculadora, em views-comercial.js): o quadro
   do arquivo do fatiador, o filamento, o tempo, os outros custos, os insumos e a mão de obra. base: os valores de agora (o filamento, o
   insumo ou a pessoa que foi excluído continua na lista, para nada ser trocado sem a pessoa ver). */
function cadCamposCusto(base, temInsumos) {
  const b = base || {};
  const filOpts = cadPorNome(S.filamentos).map(f => [f.id, `${f.nome} — ${brl(f.precoKg)}/kg`]);
  // o filamento do preço médio da Configuração (FIL_MEDIO, em base.js): o último da lista, para quando o filamento do arquivo não está cadastrado
  const medio = filMedio();
  if (medio) filOpts.push([FIL_MEDIO, `${medio.nome} — ${brl(medio.precoKg)}/kg`]);
  const insOpts = cadPorNome(S.insumos).map(i => [i.id, `${i.nome} (${cadCusto(i.custo)} / ${i.unidade || 'un'})`]);
  /* quem faz cada etapa da mão de obra: vazio = valor geral da hora (Configuração) */
  const pesOpts = [['', `Valor geral (${brl(S.config.maoObraHora)}/h)`],
    ...cadPorNome(S.pessoas).map(p => [p.id, `${p.nome} (${brl(valorHora(p.id))}/h)`])];
  /* Se o produto cita um filamento, insumo ou pessoa que foi excluído, a opção continua na lista:
     assim nada é trocado sem a pessoa ver. */
  (b.materiais || []).forEach(m => { if (m.filamentoId && !filOpts.some(o => o[0] === m.filamentoId)) filOpts.push([m.filamentoId, m.filamentoId === FIL_MEDIO ? 'Filamento (preço médio) — sem preço na Configuração' : 'Filamento excluído — escolha outro']); });
  (b.insumos || []).forEach(x => { if (x.insumoId && !insOpts.some(o => o[0] === x.insumoId)) insOpts.push([x.insumoId, 'Insumo excluído — escolha outro']); });
  linhasMaoObra(b).forEach(l => { if (l.pessoaId && !pesOpts.some(o => o[0] === l.pessoaId)) pesOpts.push([l.pessoaId, 'Pessoa excluída (vale o valor geral)']); });
  const leFatiado = typeof lerArquivoFatiado === 'function';
  const insumos = temInsumos
    ? { k: 'insumos', type: 'rows', label: 'Insumos usados em uma peça', add: '+ Insumo',
        cols: [
          { k: 'insumoId', label: 'Insumo', type: 'select', options: insOpts, w: '2fr' },
          { k: 'qtd', label: 'Quantidade por peça', type: 'number' },
        ],
        novo: () => ({ insumoId: insOpts[0] ? insOpts[0][0] : '', qtd: 1 }) }
    : { type: 'html', html: `<label>Insumos usados em uma peça</label>
        <div class="hint" style="margin-top:0">Nenhum insumo cadastrado. Embalagens, ímãs e parafusos entram no custo da peça depois de cadastrados em
        <a href="#insumos" onclick="cadSairPara('insumos'); return false">Insumos</a>.</div>` };
  return {
    leFatiado,
    fatiado: leFatiado ? [{ type: 'html', html: cadBlocoFatiado() }] : [],
    // versão 32: a peça sob encomenda com a área "Solte o arquivo da peça aqui"; o produto com o botão (em "Mais detalhes") e o quadro (no alto) à parte
    fatiadoZona: leFatiado ? [{ type: 'html', html: cadBlocoFatiado('zona') }] : [],
    fatiadoBotao: leFatiado ? [{ type: 'html', html: cadBlocoFatiado('botao') }] : [],
    fatiadoQuadro: leFatiado ? [{ type: 'html', html: cadBlocoFatiado('quadro') }] : [],
    materiais: { k: 'materiais', type: 'rows', label: 'Filamento usado em uma peça', min: 1, add: '+ Outra cor ou material',
      cols: [
        { k: 'filamentoId', label: 'Filamento', type: 'select', options: filOpts, w: '2fr' },
        { k: 'pesoG', label: 'Peso (g)', type: 'number' },
      ],
      novo: () => ({ filamentoId: filOpts[0] ? filOpts[0][0] : '' }) },
    horas: { k: 'horas', type: 'number', tempo: 'h', label: 'Tempo de impressão', hint: 'Em horas. Pode digitar 2,5 ou 2h30' },
    extras: { k: 'extras', type: 'number', label: 'Outros custos por peça (R$)' },
    insumos,
    maoObra: { k: 'maoObra', type: 'rows', label: 'Mão de obra em uma peça', add: '+ Etapa',
      cols: [
        { k: 'etapa', label: 'Etapa', ph: 'Ex.: Acabamento', w: '1.3fr' },
        { k: 'pessoaId', label: 'Quem faz', type: 'select', options: pesOpts, w: '1.5fr' },
        { k: 'minutos', label: 'Minutos', type: 'number', tempo: 'min' },
      ],
      novo: () => ({ etapa: '', pessoaId: '', minutos: '' }),
      hint: 'Cada etapa usa o valor da hora de quem faz. As pessoas ficam na Configuração. Pode digitar 15 ou 1h30' },
  };
}
function cadCamposProduto(base, temInsumos) {
  const cc = cadCamposCusto(base, temInsumos);
  const camposPreco = S.canais.length
    ? S.canais.map(c => ({ k: 'preco_' + c.id, type: 'number', label: (c.nome || 'Canal') + ' (R$)', hint: cadTaxasCanal(c), ph: 'Vazio = não vende aqui' }))
    : [{ type: 'html', html: `<div class="hint" style="margin-top:0">Nenhum canal de venda cadastrado. Cadastre os canais em
        <a href="#config" onclick="cadSairPara('config'); return false">Configuração</a> para informar os preços.</div>` }];
  /* Versão 32, "menos campos na tela": no alto só o principal (o nome, o arquivo da peça e o preço); o resto vai para "Mais detalhes", fechado
     (cadFormProduto junta tudo o que fica entre as duas marcas; nada some, só muda de lugar). O Modelo 3D é a área "Solte o arquivo da peça
     aqui": o arquivo solto (ou escolhido) é guardado e lido (o tempo, as gramas de cada cor, o custo e, no produto sem preço, o preço sugerido),
     e o quadro do que foi lido fica logo embaixo dele. */
  return [
    { k: 'nome', label: 'Nome do produto', req: true, full: true },
    { k: 'arquivo', type: 'file', label: 'Modelo 3D (STL, 3MF…)', full: true, pasta: 'modelos', accept: CAD_MODELO_ACEITA,
      /* arquivo do fatiador, projeto ou STL: o peso e o tempo são lidos enquanto ele é enviado */
      ...(cc.leFatiado ? { hint: '3MF, STL ou fatiado: o tempo, as gramas de cada cor, o custo e o preço são preenchidos sozinhos, e o arquivo fica guardado como Modelo 3D.',
        aoEscolher: file => cadAoEscolherModelo(file) } : {}) },
    ...cc.fatiadoQuadro,
    { type: 'titulo', label: 'Preço de venda em cada canal' },
    ...camposPreco,
    { type: 'html', html: '<i class="cad-mais-ini" hidden></i>' },
    { k: 'categoria', label: 'Categoria', ph: 'Ex.: Decoração' },
    { k: 'foto', type: 'file', label: 'Foto do produto', imagem: true, pasta: 'produtos', accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp' },
    ...(typeof otmCamposDoProduto === 'function' ? otmCamposDoProduto(base) : []),   // as cópias A1 e A1 mini guardadas pelo Otimizador, com Baixar
    { type: 'titulo', label: 'Impressão' },
    ...cc.fatiadoBotao,
    cc.materiais,
    cc.horas,
    cc.extras,
    cc.insumos,
    { type: 'titulo', label: 'Mão de obra e acabamento' },
    cc.maoObra,
    { k: 'acabamento', type: 'check', label: 'Passa por acabamento depois de imprimir: lixar, pintar, montar…' },
    { k: 'etapasAcabamento', label: 'Etapas do acabamento', ph: 'Ex.: lixar, pintar e montar',
      hint: 'A ordem vai para "Em acabamento" quando a impressão termina e só entra no estoque quando o acabamento fica pronto' },
    { type: 'titulo', label: 'Estoque e marketplace' },
    { k: 'estoque', type: 'number', neg: true, label: 'Peças prontas em estoque', hint: 'Ajuste manual; a produção e as vendas mexem aqui sozinhas' },
    { k: 'estoqueMinimo', type: 'number', step: 1, label: 'Estoque mínimo de peças prontas', hint: '0 para produto sob encomenda. Abaixo do mínimo o sistema sugere a ordem de produção' },
    { k: 'sku', label: 'Código na Shopee / Mercado Livre (SKU)', full: true, hint: 'Liga as vendas que vierem do marketplace a este produto' },
    { type: 'html', html: '<i class="cad-mais-fim" hidden></i>' },
  ];
}
/* A peça da janela para a conta do custo: só as linhas preenchidas (insumosFixos: os insumos de antes, quando o campo de insumos não aparece
   porque não há insumo cadastrado). A mesma no produto e na peça sob encomenda do orçamento. */
function cadPecaDaJanela(d, insumosFixos) {
  return {
    materiais: (d.materiais || []).filter(m => m.pesoG > 0),
    horas: d.horas,
    maoObra: (d.maoObra || []).filter(l => l.minutos > 0),
    insumos: d.insumos ? d.insumos.filter(x => x.qtd > 0) : insumosFixos,
    extras: d.extras,
  };
}
/* O quadro "Custo de uma peça" (c: o custoProduto da peça), o mesmo no produto e na peça sob encomenda: filamento, energia, máquina, gastos
   fixos, reserva para falhas, a mão de obra etapa por etapa, insumos e outros; embaixo, enquanto ninguém conferiu os valores da
   Configuração, a linha discreta que leva até lá. */
function cadQuadroCusto(c) {
  const linha = (rotulo, valor, cls) => `<div${cls ? ` class="${cls}"` : ''}><span>${rotulo}</span><b>${brl(valor)}</b></div>`;
  /* uma linha por etapa: minutos × valor da hora de quem faz */
  const maoObra = c.mo.length
    ? c.mo.map(l => linha('Mão de obra' + (l.etapa ? ': ' + esc(l.etapa) : '') + (l.pessoa ? ' · ' + esc(l.pessoa.nome) : '') +
        ' (' + nf(l.minutos, 1) + ' min × ' + brl(l.valorHora) + '/h)', l.custo)).join('')
    : linha('Mão de obra (nenhuma etapa)', 0);
  return `<div class="calc"><h4>Custo de uma peça</h4>
    ${linha('Filamento (' + gramas(c.pesoG) + ')', c.filamento)}
    ${linha('Energia (' + horasFmt(c.horas) + ' de impressão)', c.energia)}
    ${linha('Desgaste e manutenção da máquina', c.maquina)}
    ${linha('Gastos fixos rateados', c.fixos)}
    ${linha('Reserva para falhas (' + pct(c.falhaPct) + (c.falhaReal ? ', taxa real' : '') + ')', c.falhas)}
    ${maoObra}
    ${linha('Insumos', c.insumos)}
    ${linha('Outros custos', c.extras)}
    ${linha('Custo de produção', c.custo, 'tot')}
  </div>${avisoConferirCusto()}`;
}
/* Prévia do formulário de produto: custo de uma peça e o resultado em cada canal, com o preço sugerido. */
function cadPreviaProduto(d, insumosFixos) {
  const tmp = cadPecaDaJanela(d, insumosFixos), c = custoProduto(tmp);
  let html = cadQuadroCusto(c);
  if (!tmp.materiais.length) return html + '<p class="hint" style="margin-top:10px">Informe o peso de pelo menos um filamento para ver o lucro e o preço sugerido em cada canal.</p>';
  if (c.semFilamento) html += '<p class="aviso txt-sm" style="margin-top:10px">Um dos filamentos foi excluído. Escolha outro para o custo ficar certo.</p>';
  if (!S.canais.length) return html;
  const linhas = S.canais.map(canal => {
    const x = precoNoCanal(tmp, canal, d['preco_' + canal.id], c.custo), cls = x.lucro < 0 ? 'neg' : 'pos';
    /* cada canal tem a sua margem desejada (sem margem própria, vale a geral da Configuração) */
    const sugerido = x.sugerido > 0
      ? `<div class="rowbtns" style="align-items:center"><div class="num">${brl(arredCentavo(x.sugerido))}<small>margem de ${pct(x.margemAlvo)}</small></div>
          <button type="button" class="btn ghost sm" data-campo="preco_${esc(canal.id)}" data-valor="${arredCentavo(x.sugerido)}" onclick="setCampo(this.dataset.campo, this.dataset.valor)">Usar</button></div>`
      : `<span class="muted txt-sm">As taxas e a margem de ${pct(x.margemAlvo)} passam de 100%</span>`;
    return `<tr><td class="nowrap">${esc(canal.nome)}</td>${x.vende
      ? `<td class="right num">${brl(x.preco)}</td><td class="right num">${brl(x.taxa)}</td><td class="right num">${brl(x.frete)}</td>
         <td class="right num">${brl(x.imposto)}</td><td class="right num ${cls}">${brl(x.lucro)}</td><td class="right num ${cls}">${pct(x.margem)}</td>`
      : '<td colspan="6" class="muted">Sem preço: o produto não é vendido neste canal</td>'}<td class="right">${sugerido}</td></tr>`;
  }).join('');
  return html + `<div class="calc"><h4>Resultado de uma peça em cada canal</h4>
    <section>${tabela(['Canal', { t: 'Preço', r: 1 }, { t: 'Taxa do canal', r: 1 }, { t: 'Frete', r: 1 }, { t: 'Imposto', r: 1 }, { t: 'Lucro', r: 1 }, { t: 'Margem', r: 1 },
      { t: 'Preço sugerido', r: 1 }], linhas)}</section>
    <p class="hint">O preço sugerido cobre o custo, a taxa do canal, o frete e o imposto, e ainda deixa a margem desejada de cada canal. Clique em Usar para preencher.</p>
  </div>`;
}
/* orig: produto em edição (ou null); base: valores iniciais (o próprio produto, uma cópia ou null). */
function cadFormProduto(orig, base) {
  // sem filamento cadastrado, o preço médio da Configuração serve (versão 32); sem os dois, como antes
  if (!S.filamentos.length && !filMedio()) { toast('Cadastre um filamento antes de cadastrar um produto.'); ir('filamentos'); return; }
  const temInsumos = S.insumos.length > 0;
  const aoAbrir = orig ? { ...orig } : null;
  const insumosFixos = ((base || {}).insumos || []).map(x => ({ ...x }));   // valem quando o campo de insumos não aparece
  const vals = base ? { ...base } : { estoque: 0, estoqueMinimo: 0 };
  /* mão de obra em linhas (produto antigo, só com minutos, vira uma linha no valor geral); produto novo começa com uma etapa */
  vals.maoObra = base
    ? linhasMaoObra(base).map(l => ({ etapa: l.etapa || '', pessoaId: l.pessoaId || '', minutos: num(l.minutos) }))
    : [{ etapa: 'Preparo e embalagem', pessoaId: '', minutos: 10 }];
  S.canais.forEach(c => { const v = num((vals.precos || {})[c.id]); vals['preco_' + c.id] = v > 0 ? v : ''; });
  cadFatiadoAtual = null; cadFatiadoSeq++;    // leitura do fatiador de uma janela anterior não vale para esta
  openForm({
    title: orig ? 'Editar produto' : base ? 'Novo produto (cópia)' : 'Novo produto',
    registro: orig ? ['produtos', orig.id] : null,
    reabrir: orig ? () => cadEditarProduto(orig.id) : null,     // gravação recusada (o outro aparelho mudou o estoque): volta com o digitado
    wide: true,
    // versão 32: o arquivo da peça preenche o nome vazio (nomeDoArquivo) e, no produto ainda sem preço, o preço sugerido (precoDoArquivo, com
    // a mesma conta da prévia: insumosFixos)
    nomeDoArquivo: 'nome',
    insumosFixos,
    precoDoArquivo: L => cadPrecoDoArquivo(L),
    fields: cadCamposProduto(base, temInsumos),
    vals,
    preview: (d, form) => { cadResumoMais(form, d); cadPrecoSegue(form, d); return cadPreviaProduto(d, insumosFixos); },
    save: d => {
      if (!d.nome) { toast('Informe o nome do produto.', 'bad'); return false; }
      const materiais = (d.materiais || []).filter(m => m.filamentoId && m.pesoG > 0).map(m => ({ filamentoId: m.filamentoId, pesoG: m.pesoG }));
      if (!materiais.length) { toast('Informe o peso de pelo menos um filamento.', 'bad'); cadAbrirMais('materiais'); return false; }
      /* o SKU liga as vendas do marketplace a um produto só: dois produtos com o mesmo código confundiriam a ligação */
      const sku = String(d.sku || '').trim();
      const outro = sku ? S.produtos.find(x => (!orig || x.id !== orig.id) && cadNorm(x.sku).trim() === cadNorm(sku)) : null;
      if (outro) { toast(`O código ${sku} já está no produto "${outro.nome}". Cada código só pode ligar um produto.`, 'bad'); cadAbrirMais('sku'); return false; }
      const maoObra = (d.maoObra || []).filter(l => l.minutos > 0).map(l => ({ etapa: l.etapa, pessoaId: l.pessoaId, minutos: l.minutos }));
      const atual = orig ? byId('produtos', orig.id) : null;
      const precos = {};
      S.canais.forEach(c => { const v = num(d['preco_' + c.id]); if (v > 0) precos[c.id] = v; });
      const rec = {
        ...(atual || {}),
        nome: d.nome, categoria: d.categoria, foto: d.foto || null, arquivo: d.arquivo || null,
        materiais, horas: d.horas, maoObra, maoObraMin: soma(maoObra, 'minutos'),
        insumos: d.insumos ? d.insumos.filter(x => x.insumoId && x.qtd > 0).map(x => ({ insumoId: x.insumoId, qtd: x.qtd })) : insumosFixos,
        extras: d.extras,
        acabamento: !!d.acabamento, etapasAcabamento: d.etapasAcabamento || '',
        estoque: Math.round(num(cadValorAtual(d, 'estoque', aoAbrir, atual))),
        estoqueMinimo: Math.max(0, Math.round(num(d.estoqueMinimo))),
        sku,
        precos,
      };
      if (orig) rec.id = orig.id;
      put('produtos', rec);
      toast(orig ? 'Produto atualizado.' : 'Produto cadastrado.');
    },
  });
  /* Sugere as categorias que já existem, para não criar duas com nomes parecidos. */
  const categorias = [...new Set(produtosDoCatalogo().map(p => String(p.categoria || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const elCategoria = categorias.length ? $('#modal form [name="categoria"]') : null;
  if (elCategoria) {
    elCategoria.setAttribute('list', 'cadCategorias');
    elCategoria.insertAdjacentHTML('afterend', `<datalist id="cadCategorias">${categorias.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>`);
  }
  // versão 32: "Mais detalhes" (fechado; aberto quando o produto cita um filamento que não existe mais, para a pessoa ver e trocar) e a área de
  // soltar o arquivo no Modelo 3D
  const F = FORM, form = F && F.form;
  if (!form) return;
  const semFil = !!base && (base.materiais || []).some(m => m && m.filamentoId) && custoProduto(base).semFilamento;
  cadMaisDetalhes(form, semFil);
  cadZonaDoModelo(form);
  cadResumoMais(form);
  // a janela que voltou com o que foi digitado (o banco recusou a gravação): o aviso diz o que mudou, e os campos podem estar em "Mais detalhes"
  queueMicrotask(() => { const det = FORM === F && $('details.cad-maisdet', form); if (det && $('.form-voltou', form)) det.open = true; });
}
/* "Mais detalhes": junta numa parte recolhida tudo o que fica entre as marcas .cad-mais-ini e .cad-mais-fim (os campos continuam no mesmo
   formulário: salvar, a janela que volta e o Desfazer não mudam). aberto: já abre aberta. Um campo de lá com erro ao salvar abre a parte. */
function cadMaisDetalhes(form, aberto) {
  const mIni = $('.cad-mais-ini', form), mFim = $('.cad-mais-fim', form), cIni = mIni && mIni.closest('.grid > div'), cFim = mFim && mFim.closest('.grid > div');
  if (!cIni || !cFim) return null;
  const det = document.createElement('details');
  det.className = 'full op-det cad-maisdet';
  det.innerHTML = '<summary><span>Mais detalhes</span><small class="cad-mais-res"></small></summary><div class="grid"></div>';
  cIni.before(det);
  for (let el = cIni.nextElementSibling; el && el !== cFim;) { const prox = el.nextElementSibling; det.lastElementChild.appendChild(el); el = prox; }
  cIni.remove(); cFim.remove();
  if (aberto) det.open = true;
  form.addEventListener('invalid', e => { const d = e.target && e.target.closest ? e.target.closest('details.cad-maisdet') : null; if (d) d.open = true; }, true);
  return det;
}
/* Abre "Mais detalhes" e leva até o campo (k: o nome dele, ou 'materiais' para o filamento da primeira linha). */
function cadAbrirMais(k) {
  const form = FORM && FORM.form, det = form && $('details.cad-maisdet', form);
  if (!det) return;
  det.open = true;
  const alvo = k === 'materiais' ? $('[data-rows="materiais"] [data-col="filamentoId"]', form) : campoDoForm(form, k);
  if (!alvo || !alvo.scrollIntoView) return;
  try { alvo.scrollIntoView({ block: 'center', behavior: cadSemMovimento() ? 'auto' : 'smooth' }); } catch (e) { /* sem rolagem: segue */ }
  if (!('ontouchstart' in window)) { try { alvo.focus({ preventScroll: true }); } catch (e) { /* sem foco: segue */ } }
}
/* O título de "Mais detalhes" diz o que está escondido: o tempo, o filamento e a mão de obra de uma peça (d: os campos; sem eles, lidos agora). */
function cadResumoMais(form, d) {
  const s = form && $('details.cad-maisdet .cad-mais-res', form);
  if (!s || !FORM || FORM.form !== form) return;
  const v = d || lerCampos(form, FORM.o.fields);
  const peso = soma((v.materiais || []).filter(m => m.pesoG > 0), 'pesoG'), mo = soma((v.maoObra || []).filter(l => l.minutos > 0), 'minutos');
  const partes = [num(v.horas) > 0 ? horasFmt(v.horas) : 'sem tempo', peso > 0 ? gramas(peso) : 'sem filamento'];
  if (mo > 0) partes.push('mão de obra ' + nf(mo) + ' min');
  s.textContent = partes.join(' · ');
}
/* O preço sugerido da venda direta (o canal "direta"; sem ele, o primeiro canal) no produto que ainda não tem preço em nenhum canal, depois que o
   arquivo da peça preencheu o tempo e os filamentos. O preço que a pessoa digitou não muda; o que esta leitura pôs acompanha as peças da placa.
   Devolve { canal, v } quando preencheu. */
function cadPrecoDoArquivo(L) {
  const F = FORM, form = F && F.form, canal = byId('canais', 'direta') || S.canais[0];
  if (!form || !canal || L.form !== F) return null;
  const el = campoDoForm(form, 'preco_' + canal.id);
  if (!el) return null;
  const vazios = S.canais.every(c => { const x = campoDoForm(form, 'preco_' + c.id); return !x || !x.value.trim(); });
  if (!vazios && !(L.precoAuto && L.precoAuto.k === canal.id && el.value === L.precoAuto.txt)) return null;
  const d = lerCampos(form, F.o.fields), peca = cadPecaDaJanela(d, F.o.insumosFixos || []);
  if (!peca.materiais.length) return null;
  const c = custoProduto(peca), x = precoNoCanal(peca, canal, null, c.custo), v = arredCentavo(x.sugerido);
  if (!(v > 0)) return null;
  el.value = paraCampo(v); validarNumero(el);
  L.precoAuto = { k: canal.id, txt: el.value };
  F.sujo = true; F.atualizar();
  return { canal, v };
}
/* O preço que a leitura pôs (cadPrecoDoArquivo) continua seguindo a sugestão enquanto a pessoa não digita outro: trocar o filamento, a mão de obra
   ou o tempo depois de soltar o arquivo refaz o preço com a conta de agora (sem isso, ficava o preço da conta de antes). Chamado pela prévia, a
   cada mudança; d: os campos da prévia (o preço novo vai nele também, para a tabela da prévia mostrar a conta com ele). */
function cadPrecoSegue(form, d) {
  const L = cadFatiadoAtual, F = FORM, a = L && L.precoAuto;
  if (!a || !F || F.form !== form || L.form !== F) return;
  const el = campoDoForm(form, 'preco_' + a.k), canal = byId('canais', a.k);
  if (!el || !canal || el.value !== a.txt) return;                // a pessoa digitou outro preço (ou apagou): fica o dela
  const peca = cadPecaDaJanela(d, F.o.insumosFixos || []);
  if (!peca.materiais.length) return;
  const c = custoProduto(peca), v = arredCentavo(precoNoCanal(peca, canal, null, c.custo).sugerido);
  if (!(v > 0) || paraCampo(v) === el.value) return;
  el.value = paraCampo(v); validarNumero(el);
  a.txt = el.value;
  d['preco_' + a.k] = v;
}

/* ---------- Arquivo do fatiador: peso e tempo de impressão ----------
   lerArquivoFatiado(file) fica em fatiador.js. Com uma placa, o tempo e os filamentos são preenchidos na hora; com
   várias, a pessoa escolhe a placa no quadro #cadFatiado. O que foi lido vale só para a janela que está aberta. */
let cadFatiadoAtual = null;   // { form, nome, origem, placas, avisos, escolhida, pecas, lig, rotulo, partes }
let cadFatiadoSeq = 0;        // cada leitura nova invalida a anterior que ainda não terminou
const cadCorParecida = 100;   // distância de cor (vai de 0 a 441) até onde duas cores contam como parecidas
const cadSemMovimento = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
/* O quadro serve ao produto e à peça sob encomenda do orçamento (a calculadora, por cima do orçamento): as partes dele são procuradas dentro
   da janela aberta, e o texto diz o que está sendo calculado (FORM.o.fatiadoDe: "desta peça"; sem ela, "deste produto"). */
const cadNaJanela = sel => $(sel, (FORM && FORM.form) || document);
const cadFatiadoDe = () => (FORM && FORM.o && FORM.o.fatiadoDe) || 'deste produto';
/* Botão, campo de arquivo escondido e quadro informativo, dentro do formulário. modo: nenhum (os dois, como sempre), 'zona' (os dois, com a área
   "Solte o arquivo da peça aqui": a peça sob encomenda), 'botao' (só o botão: o produto, em "Mais detalhes") ou 'quadro' (só o quadro: o produto,
   logo embaixo do Modelo 3D). */
function cadBlocoFatiado(modo) {
  const quadro = '<div id="cadFatiado" class="calc cad-fatiado" hidden aria-live="polite"></div>';
  if (modo === 'quadro') return quadro;
  const botao = `<div class="inline">
      <button type="button" class="btn ghost sm" onclick="cadEscolherFatiado()">Ler peso e tempo do arquivo do fatiador</button>
      <span class="hint" style="margin:0">Arquivo .3mf, .gcode, .stl ou .zip, fatiado ou não. O arquivo não sai deste computador.</span>
      <input type="file" id="cadFatiadoArq" hidden accept=".3mf,.gcode,.gco,.stl,.zip" onchange="event.stopPropagation(); cadArquivoFatiado(this)">
    </div>`;
  if (modo === 'botao') return botao;
  if (modo === 'zona') return `<div class="cad-solta" data-solta="peca"><b class="cad-solta-t">${cadTituloSolta()}</b>${botao}</div>${quadro}`;
  return botao + quadro;
}
function cadEscolherFatiado() { const el = cadNaJanela('#cadFatiadoArq'); if (el) el.click(); }
function cadArquivoFatiado(el) {
  const file = el.files && el.files[0];
  el.value = '';                                   // deixa escolher o mesmo arquivo de novo
  if (file) cadLerFatiado(file, true);
}
/* Modelo 3D escolhido (ou solto) no formulário (aoEscolher do campo): o nome vazio vem do arquivo e, se for arquivo do fatiador, projeto ou STL,
   o peso e o tempo são lidos. Versão 32: é o jeito principal de ler (a área no alto), então a leitura que não dá certo mostra o motivo no quadro,
   logo embaixo da área (o aviso de antes mandava usar o "Ler peso e tempo", que agora fica em "Mais detalhes"). */
function cadAoEscolherModelo(file) {
  cadNomeDoArquivo(file);
  if (file && /\.(3mf|gcode|gco|stl|zip)$/i.test(String(file.name || ''))) return cadLerFatiado(file, true);
}
/* O nome da peça a partir do nome do arquivo: sem a pasta, sem as extensões (Suporte_celular.gcode.3mf → "Suporte celular"). */
const cadNomeLimpo = nome => String(nome || '').replace(/^.*[\\/]/, '').replace(/(\.(gcode|gco|3mf|stl|zip|obj|step|stp))+$/i, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
/* A janela que pede (openForm com nomeDoArquivo: o nome do campo) recebe o nome do arquivo no campo do nome, só se ele estiver vazio. */
function cadNomeDoArquivo(file) {
  const F = FORM, k = F && F.o && F.o.nomeDoArquivo, el = k && F.form ? campoDoForm(F.form, k) : null;
  if (!el || el.value.trim()) return;
  const nome = cadNomeLimpo(file && file.name);
  if (!nome) return;
  el.value = nome;
  F.sujo = true; F.atualizar();
}

/* ---------- Soltar o arquivo da peça (versão 32) ----------
   O produto (o Modelo 3D), a peça sob encomenda (a calculadora) e o orçamento têm a área "Solte o arquivo da peça aqui" (data-solta) e o botão de
   escolher. Com uma janela dessas aberta, soltar o arquivo em qualquer lugar da janela vale (fora da área, o navegador abriria o arquivo e tiraria
   a pessoa do sistema). No produto, o arquivo vai para o Modelo 3D, como se tivesse sido escolhido (guardado e lido: cadAoEscolherModelo); na
   calculadora, é lido (cadLerFatiado); no orçamento, abre a calculadora já com ele (comCalcularPeca). Um arquivo por vez. */
const cadEhToque = () => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };
const cadTituloSolta = () => (cadEhToque() ? 'Arquivo da peça' : 'Solte o arquivo da peça aqui');
const cadZonaSolta = () => { const F = FORM; return F && F.form && !F.form.hidden && $('#modal.open') ? $('[data-solta]', F.form) : null; };
const cadTemArquivos = e => { try { return !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files')); } catch (x) { return false; } };
document.addEventListener('dragover', e => {
  const z = cadZonaSolta();
  if (!z || !cadTemArquivos(e)) return;
  e.preventDefault();
  try { e.dataTransfer.dropEffect = 'copy'; } catch (x) { /* sem efeito */ }
  z.classList.add('sobre');
});
document.addEventListener('dragleave', e => { const z = !e.relatedTarget && cadZonaSolta(); if (z) z.classList.remove('sobre'); });
document.addEventListener('drop', e => {
  const z = cadZonaSolta();
  if (!z || !cadTemArquivos(e)) return;
  e.preventDefault();
  z.classList.remove('sobre');
  cadSoltou(z, [...(e.dataTransfer.files || [])]);
});
/* O arquivo solto numa área (z: o elemento com data-solta = 'produto' | 'peca' | 'orcamento'). */
function cadSoltou(z, fs) {
  const file = fs[0], modo = z && z.dataset.solta;
  if (!file || !FORM || !FORM.form) return;
  if (fs.length > 1) toast(`Um arquivo por vez: usei o primeiro (${String(file.name).slice(0, 60)}).`, 'warn');
  const nome = String(file.name || ''), modelo = modo === 'produto';
  const aceita = modelo ? CAD_MODELO_ACEITA.split(',').some(x => nome.toLowerCase().endsWith(x)) : /\.(3mf|gcode|gco|stl|zip)$/i.test(nome);
  if (!aceita) { toast(`Este arquivo não é de impressão 3D. Use o 3MF, o STL (ou um ZIP de STL) ou o arquivo fatiado (.gcode).`, 'bad'); return; }
  if (modelo) { if (!cadPorNoCampoArquivo(FORM.form, 'arquivo', file)) cadLerFatiado(file, true); return; }
  if (modo === 'orcamento') { if (typeof comCalcularPeca === 'function') comCalcularPeca(null, file); return; }
  cadLerFatiado(file, true);
}
/* Põe o arquivo num campo de arquivo da janela (k), como se a pessoa o tivesse escolhido: o envio e o aoEscolher do campo seguem o caminho de
   sempre (openForm). false quando não deu (navegador sem DataTransfer). */
function cadPorNoCampoArquivo(form, k, file) {
  const inp = $(`.filebox[data-file="${k}"] input[type=file]`, form);
  if (!inp) return false;
  try { const dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files; } catch (e) { return false; }
  if (!inp.files || !inp.files.length) return false;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
/* A área no Modelo 3D do produto: o título "Solte o arquivo da peça aqui" e o campo (com Escolher/Trocar e Remover) dentro dela. */
function cadZonaDoModelo(form) {
  const box = $('.filebox[data-file="arquivo"]', form), cel = box && box.closest('.grid > div');
  if (!cel || typeof lerArquivoFatiado !== 'function') return;
  cel.classList.add('cad-solta'); cel.dataset.solta = 'produto';
  cel.insertAdjacentHTML('afterbegin', `<b class="cad-solta-t">${cadTituloSolta()}</b>`);
}
/* Lê o arquivo. manual: veio de um botão, da área de soltar ou do Modelo 3D (o motivo do erro fica no formulário, em vermelho); sem ele, o
   aviso é mais leve. pronto: a leitura já feita (o "Usar no produto" do Otimizador, com as peças de cada placa em placas[i].pecas). */
async function cadLerFatiado(file, manual, pronto) {
  if (typeof lerArquivoFatiado !== 'function' || !FORM) return;
  const meuForm = FORM, seq = ++cadFatiadoSeq;
  cadNomeDoArquivo(file);                                         // versão 32: o nome vazio vem do nome do arquivo (o produto e a peça sob encomenda)
  cadFatiadoPintar(`<p class="inline"><span class="spin"></span><span>Lendo ${esc(file.name)}…</span></p>`);
  let r;
  /* STL e ZIP de STL nunca vêm fatiados: vão direto para o programa no PC ou para a estimativa (js/fatiador-pc.js) */
  const semFatiar = !pronto && typeof fpcPesoTempo === 'function' && /\.(stl|zip)$/i.test(String(file.name || ''));
  try { r = pronto || (semFatiar ? { ok: false } : await lerArquivoFatiado(file)); }
  catch (e) { console.error(e); r = { ok: false, erro: 'Não foi possível ler este arquivo.' }; }
  if (FORM !== meuForm || seq !== cadFatiadoSeq) return;          // a janela fechou ou outra leitura começou
  /* o .3mf que não traz o resultado do fatiamento (o projeto), o STL e o ZIP: o número exato do programa no PC (Bambu Studio deste computador)
     quando ele está ligado; senão, a estimativa do motor, com o rótulo e a faixa. Arquivo fatiado que não deu para ler fica com o erro de antes. */
  if (!pronto && !(r && r.ok) && typeof fpcPesoTempo === 'function' && (semFatiar || /\.3mf$/i.test(String(file.name || '')))) {
    const p = await fpcPesoTempo(file, { aoEtapa: e => {
      if (FORM === meuForm && seq === cadFatiadoSeq) cadFatiadoPintar(`<p class="inline"><span class="spin"></span><span>${e === 'pc'
        ? `Fatiando ${esc(file.name)} no seu PC com o Bambu Studio… (pode levar alguns minutos)` : `Estimando ${esc(file.name)} sem fatiar…`}</span></p>`);
    } });
    if (FORM !== meuForm || seq !== cadFatiadoSeq) return;
    if (p.ok) r = p;
    else if (p.codigo !== 'fatiado' || !(r && r.erro)) r = { ok: false, erro: p.erro || (r && r.erro) };
  }
  /* só valem as placas que trazem o tempo ou o peso */
  const placas = r && r.ok && Array.isArray(r.placas)
    ? r.placas.filter(pl => pl && typeof pl === 'object' && (num(pl.horas) > 0 || cadFilamentosDaPlaca(pl).length > 0))
    : [];
  if (!placas.length) {
    const erro = r && !r.ok && r.erro ? String(r.erro) : 'O arquivo não traz o peso nem o tempo da impressão.';
    if (manual) {                                                  // o motivo fica no formulário, para dar tempo de ler
      cadFatiadoPintar(`<h4>Não deu para ler este arquivo</h4><p class="aviso txt-sm" style="margin:0">${esc(erro)}</p>`);
      toast('Não deu para ler o arquivo. O motivo está no formulário.', 'bad');
    } else {
      cadFatiadoRepintar();                                        // volta o que estava antes (ou esconde o quadro)
      toast('Este arquivo não traz o peso e o tempo. Para preencher sozinho, use "Ler peso e tempo do arquivo do fatiador" com o arquivo fatiado.');
    }
    return;
  }
  // o preço que a leitura anterior desta janela pôs (e a pessoa não mudou) passa para esta: o arquivo novo refaz o preço (cadPrecoDoArquivo)
  const precoAuto = cadFatiadoAtual && cadFatiadoAtual.form === meuForm && cadFatiadoAtual.precoAuto ? { ...cadFatiadoAtual.precoAuto } : undefined;
  cadFatiadoAtual = {
    form: meuForm, nome: String(file.name || 'arquivo'), origem: String(r.origem || ''), placas, precoAuto,
    avisos: (Array.isArray(r.avisos) ? r.avisos : []).map(a => String(a ?? '')).filter(Boolean), escolhida: -1, pecas: 1, lig: [],
    rotulo: String(r.rotulo || ''), partes: Array.isArray(r.partes) ? r.partes.filter(p => p && typeof p === 'object') : [],   // programa no PC ou estimativa
    podePC: !!r.podePC, arquivo: r.podePC ? file : null, manual: !!manual,   // estimativa no computador: o botão "Calcular no meu PC" lê de novo com o programa
  };
  if (placas.length === 1) cadUsarPlaca(0);
  else { cadFatiadoRepintar(); toast(`O arquivo tem ${placas.length} placas. Escolha a ${cadFatiadoDe()} no formulário.`); }
  const box = cadNaJanela('#cadFatiado');
  if (box && box.scrollIntoView) box.scrollIntoView({ block: 'nearest', behavior: cadSemMovimento() ? 'auto' : 'smooth' });
}
/* "Calcular no meu PC" (estimativa no computador): pergunta ao programa no PC (js/fatiador-pc.js; espera o pedido de permissão do Chrome) e,
   ligado, lê o mesmo arquivo de novo, agora com o número exato; desligado, avisa e a estimativa fica. */
async function cadFatiadoNoPC(bt) {
  const L = cadFatiadoAtual;
  if (!L || !FORM || L.form !== FORM || !L.arquivo || typeof fpcEstado !== 'function') return;
  if (bt) { bt.disabled = true; bt.textContent = 'Procurando o programa no PC…'; }
  const est = await fpcEstado(true);
  if (cadFatiadoAtual !== L || !FORM || L.form !== FORM) return;   // a janela fechou ou outra leitura começou
  if (!est.ligado) {
    if (bt && bt.isConnected) { bt.disabled = false; bt.textContent = 'Calcular no meu PC'; }
    toast(est.programa && est.erro ? est.erro : FPC_SEM_RESPOSTA, 'warn');
    return;
  }
  return cadLerFatiado(L.arquivo, L.manual);
}
/* Filamentos da placa que têm peso. Sem a divisão por filamento, o peso total da placa vale como um filamento só. */
function cadFilamentosDaPlaca(pl) {
  const todos = (Array.isArray(pl.filamentos) ? pl.filamentos : []).filter(f => f && typeof f === 'object');
  const comPeso = todos.filter(f => num(f.gramas) > 0);
  if (comPeso.length || !(num(pl.gramas) > 0)) return comPeso;
  const f0 = todos[0] || {};
  return [{ tipo: f0.tipo || '', cor: f0.cor || '', gramas: num(pl.gramas) }];
}
/* "#rgb", "#rrggbb" ou "#rrggbbaa" → [r, g, b]; qualquer outra coisa → null. */
function cadRGB(c) {
  let h = String(c ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3,4}$/i.test(h)) h = h.slice(0, 3).split('').map(x => x + x).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
}
/* Liga um filamento do arquivo a um filamento cadastrado (o "filamento escolhido sozinho", em toda leitura de arquivo): o do mesmo tipo (PLA,
   PETG…) com a cor mais parecida; sem nenhum do mesmo tipo, o do preço médio da Configuração (FIL_MEDIO, em base.js), quando ele existe (também
   quando o arquivo não diz o material, mesmo dizendo a cor: a cor sozinha podia ligar um filamento de outro tipo, ou quando não há filamento
   cadastrado); sem o preço médio, a cor mais parecida entre todos, como antes ("Confira"). atuais: filamentos já escolhidos no formulário, que
   desempatam quando o arquivo não diz a cor. A pessoa sempre pode trocar na linha.
   Devolve { alvo, incerto, porque: [motivos da dúvida], medio (o preço médio), nota (por que o preço médio) }. */
function cadLigarFilamento(f, atuais) {
  const todos = cadPorNome(S.filamentos);
  const tipo = cadNorm(f.tipo).trim();
  const mesmoTipo = tipo ? todos.filter(x => cadNorm(x.tipo).trim() === tipo) : [];
  const grupo = mesmoTipo.length ? mesmoTipo : todos;
  const rgb = cadRGB(f.cor), medio = filMedio();
  if (medio && !mesmoTipo.length) {
    const porque = tipo && !mesmoTipo.length ? `não há ${String(f.tipo).trim()} cadastrado` : !todos.length ? 'não há filamento cadastrado' : 'o arquivo não diz o material';
    return { alvo: medio, incerto: false, porque: [], medio: true, nota: `${porque}: vale o preço médio (${brl(medio.precoKg)}/kg)` };
  }
  let alvo = null, dist = Infinity;
  if (rgb) {
    grupo.forEach(x => {
      const c = cadRGB(x.cor), d = c ? Math.hypot(rgb[0] - c[0], rgb[1] - c[1], rgb[2] - c[2]) : Infinity;
      if (d < dist) { dist = d; alvo = x; }
    });
  }
  if (!alvo) alvo = grupo.find(x => (atuais || []).includes(x.id)) || grupo[0] || null;
  const porque = [];
  if (!tipo) porque.push('o arquivo não diz o material');
  else if (!mesmoTipo.length) porque.push(`não há ${String(f.tipo).trim()} cadastrado`);
  if (!rgb) porque.push('o arquivo não diz a cor');
  else if (dist > cadCorParecida) porque.push('a cor cadastrada mais parecida ainda é diferente');
  return { alvo, incerto: porque.length > 0, porque };
}
/* Escolhe uma placa: liga cada filamento do arquivo a um filamento cadastrado e preenche o formulário. */
function cadUsarPlaca(i) {
  const L = cadFatiadoAtual;
  if (!L || !FORM || L.form !== FORM) return;
  const k = Math.round(num(i)), pl = L.placas[k];
  if (!pl) return;
  const atuais = $$('[data-rows="materiais"] [data-col="filamentoId"]', FORM.form).map(el => el.value);
  L.lig = cadFilamentosDaPlaca(pl).map(f => ({ f, ...cadLigarFilamento(f, atuais) }));
  L.escolhida = k; L.pecas = Math.max(1, Math.round(num(pl.pecas)) || 1);   // as peças da placa, quando a leitura traz (o Otimizador)
  const preco = cadAplicarPlaca(false);
  const temTempo = num(pl.horas) > 0, temPeso = L.lig.some(x => x.alvo);
  const fonte = L.origem === 'estimativa' ? 'com a estimativa sem fatiar (costuma variar)' : L.origem === 'pc' ? 'com o Bambu Studio do seu PC' : 'com o arquivo do fatiador';
  // a peça sob encomenda (a calculadora): o preço já vem da sugestão; falta a pessoa conferir a mão de obra daquela peça
  const fim = FORM && FORM.o && FORM.o.lembrarMaoObra ? ' Confira a mão de obra desta peça.' : ' Confira antes de salvar.';
  toast(temTempo && temPeso ? `${preco ? 'Tempo, filamento e preço preenchidos' : 'Tempo e filamento preenchidos'} ${fonte}.${fim}`
    : temTempo ? `Tempo preenchido ${fonte}. O peso do filamento não veio no arquivo.`
      : temPeso ? `Filamento preenchido ${fonte}. O tempo não veio no arquivo.`
        : 'Não deu para ligar os filamentos do arquivo aos filamentos cadastrados.');
}
/* Quantas peças a placa tem: o tempo e o peso preenchidos são divididos por elas. */
function cadMudarPecas(v) {
  const L = cadFatiadoAtual;
  if (!L || !FORM || L.form !== FORM || !L.placas[L.escolhida]) return;
  L.pecas = Math.max(1, Math.round(num(v)) || 1);
  cadAplicarPlaca(true);
  const campoPecas = cadNaJanela('#cadFatiado [data-pecas]');
  if (campoPecas) campoPecas.focus();              // o quadro foi redesenhado: o foco continua no campo de peças
}
/* Volta para a lista de placas do arquivo (o formulário fica como está até escolher outra). */
function cadMostrarPlacas() {
  const L = cadFatiadoAtual;
  if (!L || !FORM || L.form !== FORM) return;
  L.escolhida = -1;
  cadFatiadoRepintar();
}
/* Preenche o tempo e os filamentos de UMA peça com a placa escolhida. manter: só mudou o número de peças; se as linhas
   de filamento continuam as mesmas, ficam os filamentos que a pessoa escolheu nelas. */
function cadAplicarPlaca(manter) {
  const L = cadFatiadoAtual, pl = L && L.placas[L.escolhida];
  if (!pl || !FORM || L.form !== FORM) return;
  const n = L.pecas, usados = L.lig.filter(x => x.alvo);
  const atuais = $$('[data-rows="materiais"] [data-col="filamentoId"]', FORM.form).map(el => el.value);
  if (manter && atuais.length === usados.length) {
    usados.forEach((x, j) => {
      const f = byId('filamentos', atuais[j]);
      if (f && f.id !== x.alvo.id) Object.assign(x, { alvo: f, incerto: false, porque: [], medio: !!f.medio, nota: '' });
    });
  }
  if (num(pl.horas) > 0) setCampo('horas', arred(num(pl.horas) / n, 2));
  if (usados.length) setLinhas('materiais', usados.map(x => ({ filamentoId: x.alvo.id, pesoG: arred(num(x.f.gramas) / n, 1) })));
  // versão 32: o produto ainda sem preço recebe o preço sugerido da venda direta (precoDoArquivo; o que esta leitura pôs acompanha as peças)
  const preco = FORM && typeof FORM.o.precoDoArquivo === 'function' ? FORM.o.precoDoArquivo(L) : null;
  cadFatiadoRepintar();
  return preco;
}
/* De onde veio o arquivo, em palavras que a pessoa entende. */
const cadOrigens = { 'bambu-3mf': 'arquivo fatiado do Bambu Studio / OrcaSlicer', 'gcode-bambu': 'G-code do Bambu Studio', 'gcode-orca': 'G-code do OrcaSlicer',
  'gcode-prusa': 'G-code do PrusaSlicer', 'gcode-cura': 'G-code do Cura', gcode: 'G-code' };
function cadFatiadoPintar(html) {
  const box = cadNaJanela('#cadFatiado');
  if (!box) return;
  box.innerHTML = html || '';
  box.hidden = !html;
}
/* Desenha o quadro: a lista de placas para escolher ou o que foi preenchido com a placa escolhida, com cada filamento
   do arquivo e o filamento cadastrado ligado a ele (e o aviso quando a escolha é incerta). */
function cadFatiadoRepintar() {
  const L = cadFatiadoAtual;
  if (!L || !FORM || L.form !== FORM) return cadFatiadoPintar('');
  const nomePlaca = (pl, i) => esc(pl.nome || 'Placa ' + (i + 1));
  /* nome do arquivo (e da placa escolhida, quando há várias) numa linha que quebra: nomes longos não estouram no celular */
  const escolhida = L.escolhida >= 0 && L.placas.length > 1 ? ' · ' + nomePlaca(L.placas[L.escolhida], L.escolhida) : '';
  /* arquivo sem fatiar (js/fatiador-pc.js): o título e o rótulo dizem de onde veio o número (o programa no PC ou a estimativa, com a faixa) */
  const est = L.origem === 'estimativa', til = est ? '~' : '';
  const titulo = `<h4>${est ? 'Estimado sem fatiar' : L.origem === 'pc' ? 'Fatiado no seu PC' : 'Lido do arquivo do fatiador'}</h4>
    <p class="muted txt-sm" style="margin:0 0 6px;overflow-wrap:anywhere">${esc(L.nome)}${cadOrigens[L.origem] ? ' · ' + esc(cadOrigens[L.origem]) : ''}${escolhida}</p>` +
    (L.rotulo ? `<p class="txt-sm${est ? ' aviso' : ''}" data-rotulo style="margin:0 0 6px">${esc(L.rotulo)}</p>` : '') +
    (est && L.podePC && L.arquivo ? '<p style="margin:0 0 6px"><button type="button" class="btn ghost sm" data-fpc onclick="cadFatiadoNoPC(this)">Calcular no meu PC</button></p>' : '');
  const avisos = L.avisos.map(a => `<p class="aviso txt-sm">${esc(a)}</p>`).join('');
  /* ZIP com várias partes: o peso (e o tempo) de cada uma sozinha */
  const partes = (L.partes || []).length > 1 ? `<p class="hint" style="margin:8px 0 0">Cada parte sozinha:</p><ul class="lista" data-partes>${L.partes.map(p => `<li>
      <div style="flex:1;min-width:0;overflow-wrap:anywhere"><b>${esc(p.nome || 'Parte')}</b>${p.erro ? `<div class="aviso txt-sm">${esc(p.erro)}</div>` : ''}</div>
      ${p.erro ? '' : `<span class="nowrap">${[num(p.gramas) > 0 ? til + gramas(p.gramas) : '', num(p.horas) > 0 ? til + horasFmt(p.horas) : ''].filter(Boolean).join(' · ')}</span>`}</li>`).join('')}</ul>` : '';
  if (L.escolhida < 0) {
    const itens = L.placas.map((pl, i) => {
      const resumo = [num(pl.horas) > 0 ? til + horasFmt(pl.horas) : '', num(pl.gramas) > 0 ? til + gramas(pl.gramas) : ''].filter(Boolean).join(' · ');
      return `<li><div style="flex:1;min-width:0"><b>${nomePlaca(pl, i)}</b>${resumo ? `<div class="muted txt-sm">${resumo}</div>` : ''}</div>
        <button type="button" class="btn ghost sm" data-i="${i}" onclick="cadUsarPlaca(this.dataset.i)">Usar esta</button></li>`;
    }).join('');
    return cadFatiadoPintar(`${titulo}<p class="hint" style="margin:0">O arquivo tem ${L.placas.length} placas. Escolha a ${cadFatiadoDe()}:</p>
      <ul class="lista">${itens}</ul>${partes}${avisos}`);
  }
  const pl = L.placas[L.escolhida], n = L.pecas, porPeca = n > 1 ? ' por peça' : '';
  const peso = soma(L.lig, x => num(x.f.gramas));
  const ligados = L.lig.map(x => `<li><div style="flex:1;min-width:0">
      <span class="nowrap">${cadRGB(x.f.cor) ? cor(x.f.cor) : ''}${esc(x.f.tipo || 'Filamento')} · ${til}${gramas(num(x.f.gramas) / n)}</span> →
      ${x.alvo ? `${cadPonto(x.alvo.cor)}<b>${esc(x.alvo.nome)}</b>` : '<span class="neg">nenhum filamento cadastrado</span>'}
      ${x.incerto ? `<div class="aviso txt-sm">Confira: ${esc(x.porque.join(' e '))}.</div>` : x.medio && x.nota ? `<div class="muted txt-sm" data-medio>${esc(x.nota.charAt(0).toUpperCase() + x.nota.slice(1))}.</div>` : ''}
    </div>${x.medio ? selo('Preço médio', 'info') : x.alvo && !x.incerto ? selo('Ok', 'ok') : selo('Confira', 'warn')}</li>`).join('');
  // o produto guarda os filamentos em "Mais detalhes" (fechado): o botão leva até eles, para trocar
  const trocar = ligados && cadNaJanela('details.cad-maisdet') ? '<button type="button" class="btn ghost sm" data-trocar-fil onclick="cadAbrirMais(\'materiais\')">Trocar o filamento</button>' : '';
  return cadFatiadoPintar(`${titulo}
    <div><span>Peças nesta placa</span><input data-pecas class="status" style="width:5.5em;text-align:right" type="text" inputmode="numeric" value="${n}" aria-label="Peças nesta placa" onchange="cadMudarPecas(this.value)" onkeydown="if (event.key === 'Enter') { event.preventDefault(); this.blur(); }"></div>
    <div><span>Tempo de impressão${porPeca}</span><b>${num(pl.horas) > 0 ? til + horasFmt(num(pl.horas) / n) : 'não veio no arquivo'}</b></div>
    <div><span>Filamento${porPeca}</span><b>${peso > 0 ? til + gramas(peso / n) : 'não veio no arquivo'}</b></div>
    ${ligados ? `<ul class="lista">${ligados}</ul>` : ''}${partes}
    <p class="hint">O tempo e os filamentos de uma peça já estão no formulário. Se a placa tem várias peças, escolha quantas: o sistema divide o tempo e o peso.</p>
    ${L.placas.length > 1 || trocar ? `<p class="mt rowbtns">${trocar}${L.placas.length > 1 ? '<button type="button" class="btn ghost sm" onclick="cadMostrarPlacas()">Usar outra placa</button>' : ''}</p>` : ''}
    ${avisos}`);
}

/* ---------- Filamentos ----------
   Pelo que acaba primeiro (ver "Filamentos, Insumos e Peças prontas pelo que acaba primeiro", mais abaixo): a barra do que tem contra
   o que a fila usa, o que sobra depois da fila, Comprei (Chegou, quando alguém marcou "Já pedi") e Acertar à vista na linha, e Já
   pedi, Editar e Excluir no ⋯. O número do estoque abre o Acertar no celular (no computador, o botão Acertar fica na linha, longe do
   aviso do canto de baixo à esquerda). O nome é texto, não botão: o aviso do computador fica em cima da coluna do nome, e nenhum
   botão pode ficar embaixo dele logo depois de uma ação (Editar está no ⋯). */
VIEWS.filamentos = function () {
  const novo = '<button class="btn" onclick="cadEditarFilamento()">+ Novo filamento</button>';
  const topo = head('Filamentos', 'Estoque e preço médio por kg de cada material',
    novo + '<button class="btn ghost" onclick="cadNovaCompra()">Registrar compra</button>');
  if (!S.filamentos.length) {
    return topo + `<div class="panel">${vazio('Nenhum filamento cadastrado. Cadastre os materiais que você usa: o custo de cada peça sai do preço por kg.', novo)}</div>`;
  }
  const alerta = num(S.config.alertaEstoque);
  const valorDe = f => Math.max(0, num(f.estoqueG)) / 1000 * num(f.precoKg);   // estoque negativo não vale dinheiro
  const baixos = S.filamentos.filter(f => num(f.estoqueG) <= alerta).length;
  const todos = S.filamentos.map(f => situacaoMaterial('fil', f)), faltaG = soma(todos, 'falta'), comFalta = todos.filter(m => m.falta).length;
  const lista = cadVerEstoque('fil', todos);
  const linhas = lista.map((m, i) => {
    const f = m.r, u = ultimaCompra(f.id), fo = u && byId('fornecedores', u.fornecedorId);
    return `<tr ${cadTrCartao(m)} ${cadLinhaBusca('fil', f.nome + ' ' + (f.tipo || ''))}>
      <td class="cad-c-nome"><span class="nowrap">${cadPonto(f.cor)}<b>${esc(f.nome)}</b></span><small>${esc(f.tipo || '—')}<span class="cad-so-cel"> · ${brl(f.precoKg)}/kg</span></small>${m.pedido ? `<small class="cad-pedido">${cadPedidoTxt(m.pedido)}</small>` : ''}</td>
      <td class="cad-c-est right num${NIVEL_MATERIAL[m.nivel] < 3 ? ' neg' : ''}">${cadNumEstoque('fil', f, gramas(m.tem))}${cadNivelMat(m)}</td>
      <td class="cad-c-x right num" data-l="A fila usa">${m.fila ? gramas(m.fila) : '<span class="muted">—</span>'}</td>
      <td class="cad-c-sobra">${cadSobraMat(m)}</td>
      <td class="cad-c-x right num" data-l="Preço médio / kg">${brl(f.precoKg)}<small>${brl(valorDe(f))} em estoque</small></td>
      <td class="cad-c-x num" data-l="Última compra">${u ? esc(dataBR(u.data)) + `<small class="cad-corta"${fo ? ` title="${esc(fo.nome)}"` : ''}>${brl(u.valor)}${fo ? ' · ' + esc(fo.nome) : ''}</small>` : '—'}</td>
      ${cadAcoesMat(m, i === 0 && NIVEL_MATERIAL[m.nivel] < 2 && !m.pedido)}</tr>`;
  }).join('');
  return '<div class="cad-ordem">' + topo + `<div class="cards">
      ${kpi('Em estoque', gramas(soma(S.filamentos, f => Math.max(0, num(f.estoqueG)))), cadPlural(S.filamentos.length, 'filamento', 'filamentos'))}
      ${kpi('Valor em estoque', brl(soma(S.filamentos, valorDe)), 'pelo preço médio de cada um')}
      ${kpi('Abaixo do alerta', nf(baixos), 'com ' + gramas(alerta) + ' ou menos', baixos ? 'neg' : '')}
      ${kpi('Falta para a fila', faltaG ? gramas(faltaG) : '0 g', comFalta ? 'em ' + cadPlural(comFalta, 'filamento', 'filamentos') : 'dá para a fila toda', faltaG ? 'neg' : 'pos')}
    </div>
    <div class="panel cad-tab cad-1" id="cad-tab-fil" data-lista="fil">${cadFiltroHTML('fil', todos, 'Buscar filamento')}${linhas
    ? tabela(['Filamento', { t: 'Estoque', r: 1 }, { t: 'A fila usa', r: 1 }, 'Sobra', { t: 'Preço médio / kg', r: 1 }, 'Última compra', ''], linhas) : vazio(cadNadaNoFiltro('fil'))}<div data-sem="fil" hidden>${vazio('Nenhum filamento com esse nome.')}</div></div></div>`;
};
/* Editar um filamento (sem id: o filamento novo, já com a primeira compra: cadNovoFilamento). */
function cadEditarFilamento(id) {
  if (!id) return cadNovoFilamento();
  const f = byId('filamentos', id);
  if (!f) return toast('Este filamento não existe mais.', 'bad');
  const aoAbrir = { ...f };
  const tipos = [...cadTiposFilamento];
  if (f.tipo && !tipos.includes(f.tipo)) tipos.push(f.tipo);
  openForm({
    title: 'Editar filamento',
    registro: ['filamentos', f.id],
    fields: [
      { k: 'nome', label: 'Nome', req: true, full: true, ph: 'Ex.: PLA Preto Fosco' },
      { k: 'tipo', label: 'Tipo', type: 'select', options: tipos.map(t => [t, t]) },
      { k: 'cor', label: 'Cor', type: 'color' },
      { k: 'precoKg', label: 'Preço por kg (R$)', type: 'number', hint: 'As compras registradas atualizam este valor pela média' },
      { k: 'estoqueG', label: 'Estoque atual (g)', type: 'number', neg: true, hint: 'O que você tem hoje. Compras novas entram por "Registrar compra"' },
    ],
    vals: f,
    save: d => {
      if (!d.nome) { toast('Informe o nome do filamento.', 'bad'); return false; }
      const atual = byId('filamentos', f.id);
      const rec = {
        ...(atual || {}), nome: d.nome, tipo: d.tipo, cor: d.cor,
        precoKg: cadValorAtual(d, 'precoKg', aoAbrir, atual), estoqueG: cadValorAtual(d, 'estoqueG', aoAbrir, atual),
      };
      rec.id = f.id;
      put('filamentos', rec);
      toast('Filamento atualizado.');
    },
  });
}
/* ---------- Filamento novo, já com a primeira compra ----------
   Tipo, cor e fornecedor em botões; o nome se monta sozinho pelo tipo e pela cor ("PLA Preto") e continua editável (escreveu, ele não
   muda mais). "Comprei agora" (o padrão) pede o peso (1 kg já marcado) e o valor pago e cria o filamento e a compra juntos, numa
   gravação só, com a conta de sempre (registrarCompra: o preço médio nasce do preço pago, e a compra guarda precoAntes, estAntes e
   precoDepois). "Já tinha aqui" cadastra sem compra, como sempre (preço por kg e estoque, fora de Compras e do caixa). O código do
   filamento é fixo pelo nome (codigoFilamento) e o da compra, o de sempre (codigoCompra): os dois aparelhos cadastrando o mesmo
   filamento ao mesmo tempo ficam com um só, e com uma compra só. */
const CAD_CORES = [['Preto', '#1b1b1b'], ['Branco', '#f2f2f2'], ['Cinza', '#8d8f94'], ['Prata', '#c3c7ce'], ['Vermelho', '#c2181f'], ['Laranja', '#e8711a'], ['Amarelo', '#f1c40f'], ['Dourado', '#c9a227'],
  ['Verde', '#157a3a'], ['Azul', '#1f58c7'], ['Azul-claro', '#5bb1e6'], ['Roxo', '#6c3aa8'], ['Rosa', '#e45c9c'], ['Marrom', '#7a4a24'], ['Madeira', '#a8794a'], ['Transparente', '#cfe6ee']];
let cadFilNovo = null;
function cadNovoFilamento() {
  const ult = maisRecenteDe(S.compras.filter(c => byId('fornecedores', c.fornecedorId)));
  cadFilNovo = { tipo: 'PLA', cor: '', corNome: '', nome: '', mexeu: false, modo: 'comprei', q: 1000, outro: false, qTxt: '', vTxt: '', precoTxt: '', estTxt: '',
    forn: ult ? ult.fornecedorId : '', vistos: codigosNaTela('filamentos'), vistosC: codigosNaTela('compras'), confirmou: false };
  openForm({
    title: 'Novo filamento', saveLabel: 'Salvar', foco: 'nome',
    fields: [{ type: 'html', html: `<div id="cadFilNovo" class="cad-fn">${cadFilNovoHTML()}</div>` }],
    change: el => cadFilNovoMudou(el),
    preview: () => {
      const n = cadFilNovo;
      if (!n) return '';
      const v = numTexto(n.vTxt), q = n.outro ? numTexto(n.qTxt) : n.q;
      if (n.modo !== 'comprei' || !(q > 0) || !isFinite(v) || v < 0 || !String(n.vTxt).trim()) return '';
      return `<div class="calc"><div class="tot"><span>Entra no estoque e em Compras</span><b>${gramas(q)} · ${brl(v / (q / 1000))}/kg</b></div></div>`;
    },
    save: (d, form) => cadFilNovoSalvar(form),
  });
  FORM.form.classList.add('cad-filnovo');
  tocarSeleciona(FORM.form);
  manterCursorNoCampo(FORM.form);
}
function cadFilNovoHTML() {
  const n = cadFilNovo, tipos = [...cadTiposFilamento], seg = (on, attrs, txt) => `<button type="button" class="${on ? 'on' : ''}" aria-pressed="${on}" ${attrs}>${txt}</button>`;
  const peso = `<div><div class="rotulo">Peso do rolo</div><div class="cad-seg" role="group" aria-label="Peso do rolo">${[500, 1000, 2000].map(p => seg(!n.outro && n.q === p, `data-g="${p}" data-i="g${p}" onclick="cadFilNovoPeso(this)"`, gramas(p))).join('')}${seg(n.outro, 'data-g="0" data-i="g0" onclick="cadFilNovoPeso(this)"', 'outro')}</div>` +
    (n.outro ? `<input class="cad-fn-outro" name="pesoOutro" type="text" inputmode="decimal" autocomplete="off" data-num="1" aria-label="Peso do rolo, em gramas" placeholder="Peso em gramas" value="${esc(n.qTxt)}">` : '') + '</div>';
  const compra = `<div class="cad-fn-compra">${peso}<div><label for="cadFnValor">Paguei (R$)</label><input id="cadFnValor" name="valor" type="text" inputmode="decimal" autocomplete="off" data-num="1" value="${esc(n.vTxt)}"></div></div>` +
    (S.fornecedores.length ? `<div><div class="rotulo">Fornecedor</div><div class="cad-fichas">${cadPorNome(S.fornecedores).map(f => `<button type="button" class="cad-ficha${n.forn === f.id ? ' on' : ''}" aria-pressed="${n.forn === f.id}" data-id="${esc(f.id)}" data-i="fo" onclick="cadFilNovoForn(this.dataset.id)">${esc(f.nome)}</button>`).join('')}</div></div>` : '');
  const tinha = `<div class="cad-fn-tinha"><div><label for="cadFnPreco">Preço por kg (R$)</label><input id="cadFnPreco" name="precoKg" type="text" inputmode="decimal" autocomplete="off" data-num="1" value="${esc(n.precoTxt)}"></div>` +
    `<div><label for="cadFnEst">Estoque atual (g)</label><input id="cadFnEst" name="estoqueG" type="text" inputmode="decimal" autocomplete="off" data-num="1" data-neg="1" value="${esc(n.estTxt)}"></div></div><p class="hint">Não entra em Compras nem no caixa.</p>`;
  return `<div><div class="rotulo">Tipo</div><div class="cad-fichas cad-fn-tipos">${tipos.map(t => `<button type="button" class="cad-ficha${n.tipo === t ? ' on' : ''}" aria-pressed="${n.tipo === t}" data-k="${esc(t)}" data-i="tipo" onclick="cadFilNovoTipo(this.dataset.k)">${esc(t)}</button>`).join('')}</div></div>
    <div><div class="rotulo">Cor${n.corNome ? ': <b>' + esc(n.corNome) + '</b>' : ''}</div><div class="cad-cores">${CAD_CORES.map(([nome, c]) => `<button type="button" class="cad-cor${n.cor === c ? ' on' : ''}" style="background:${c}" title="${nome}" aria-label="${nome}" aria-pressed="${n.cor === c}" data-c="${c}" data-k="${nome}" data-i="cor" onclick="cadFilNovoCor(this.dataset.c, this.dataset.k)"></button>`).join('')}` +
    `<label class="cad-cor outra${n.cor && !n.corNome ? ' on' : ''}" title="Outra cor"><input type="color" aria-label="Outra cor" value="${esc(corSegura(n.cor || '#888888'))}" onchange="cadFilNovoCor(this.value, '')"></label></div></div>
    <div><label for="cadFnNome">Nome</label><input id="cadFnNome" name="nome" autocomplete="off" required placeholder="Ex.: PLA Preto Fosco" value="${esc(n.nome)}"><div class="hint">${n.nome && !n.mexeu ? 'Montado pelo tipo e pela cor: mude se quiser'
      : n.cor && !n.corNome && !n.mexeu ? `Outra cor: escreva o nome (ex.: ${esc(n.tipo)} Rosa)` : 'Escolha o tipo e a cor e o nome se monta sozinho (dá para mudar)'}</div></div>
    <div><div class="rotulo">Este rolo</div><div class="cad-seg" role="group" aria-label="Este rolo">${seg(n.modo === 'comprei', 'data-m="comprei" data-i="m-comprei" onclick="cadFilNovoModo(this.dataset.m)"', 'Comprei agora')}${seg(n.modo === 'tinha', 'data-m="tinha" data-i="m-tinha" onclick="cadFilNovoModo(this.dataset.m)"', 'Já tinha aqui')}</div></div>
    ${n.modo === 'comprei' ? compra : tinha}`;
}
/* Desenha a janela de novo; o cursor fica onde estava (o campo, ou o botão apertado pelo teclado: trocarHTML) ou vai para focar. */
function cadFilNovoPintar(focar) {
  const box = $('#cadFilNovo');
  if (!box || !cadFilNovo) return;
  trocarHTML(box, cadFilNovoHTML());
  FORM.sujo = true;
  FORM.atualizar();
  if (focar && !('ontouchstart' in window)) { const el = campoDoForm(FORM.form, focar); if (el) { el.focus(); if (el.select) el.select(); } }
}
/* O nome que se monta sozinho ("PLA Preto"), enquanto a pessoa não escreve outro. */
const cadFilNovoNome = () => { const n = cadFilNovo; if (!n.mexeu && n.corNome) n.nome = n.tipo + ' ' + n.corNome; };
function cadFilNovoTipo(t) { if (!cadFilNovo) return; cadFilNovo.tipo = t; cadFilNovoNome(); cadFilNovoPintar(); }
/* Escolhida a cor (no computador), o cursor vai para o valor pago, se ainda está em branco. "Outra cor" (sem nome) apaga o nome que
   a janela montou com a cor de antes (nada de "PLA Preto" num rolo rosa) e o cursor vai para o nome. */
function cadFilNovoCor(c, nome) {
  const n = cadFilNovo;
  if (!n) return;
  n.cor = corSegura(c); n.corNome = nome;
  if (!nome && !n.mexeu) n.nome = '';
  cadFilNovoNome();
  cadFilNovoPintar(!nome && !n.mexeu ? 'nome' : n.modo === 'comprei' && !String(n.vTxt).trim() ? 'valor' : '');
}
function cadFilNovoModo(m) { if (!cadFilNovo) return; cadFilNovo.modo = m === 'tinha' ? 'tinha' : 'comprei'; cadFilNovoPintar(); }
function cadFilNovoPeso(el) { const n = cadFilNovo, g = Number(el.dataset.g); if (!n) return; if (g > 0) { n.q = g; n.outro = false; } else n.outro = true; cadFilNovoPintar(g > 0 ? '' : 'pesoOutro'); }
/* O fornecedor em botões: tocar no escolhido tira (sem fornecedor). Dois toques seguidos no mesmo (o toque repetido) não põem e tiram. */
function cadFilNovoForn(id) { const n = cadFilNovo; if (!n || cadTrocaRepetida('fo:' + id)) return; n.forn = n.forn === id ? '' : id; cadFilNovoPintar(); }
function cadFilNovoMudou(el) {
  const n = cadFilNovo;
  if (!n || !el) return;
  if (el.name === 'nome') { n.nome = el.value; n.mexeu = true; }
  else if (el.name === 'valor') n.vTxt = el.value;
  else if (el.name === 'pesoOutro') n.qTxt = el.value;
  else if (el.name === 'precoKg') n.precoTxt = el.value;
  else if (el.name === 'estoqueG') n.estTxt = el.value;
}
function cadFilNovoSalvar(form) {
  const n = cadFilNovo;
  if (!n) return false;
  const nome = String(n.nome || '').trim(), comprei = n.modo === 'comprei', q = comprei ? (n.outro ? numTexto(n.qTxt) : n.q) : 0, vTxt = String(n.vTxt || '').trim(), valor = numTexto(vTxt);
  if (!nome) { toast('Escolha a cor ou escreva o nome do filamento.', 'bad'); const el = campoDoForm(form, 'nome'); if (el) el.focus(); return false; }
  if (comprei && !(q > 0)) { toast('Informe o peso do rolo, em gramas.', 'bad'); return false; }
  if (comprei && (!vTxt || !isFinite(valor) || valor < 0)) { toast('Informe quanto pagou (0 se foi brinde).', 'bad'); const el = campoDoForm(form, 'valor'); if (el) el.focus(); return false; }
  const igual = S.filamentos.find(f => cadNorm(f.nome).trim() === cadNorm(nome));
  if (igual && !n.confirmou) {
    perguntar('Filamento com o mesmo nome', `Já existe <b>${esc(igual.nome)}</b>, com ${gramas(igual.estoqueG)}. Para registrar a compra nele, use o Comprei dele.`, [
      { rotulo: 'Cadastrar outro com o mesmo nome', fn: () => { n.confirmou = true; FORM.form.requestSubmit(); } },
      { rotulo: 'Não cadastrar', cls: '', foco: true, fn: () => { if (FORM) FORM.sujo = false; fecharForm(); } }]);
    return false;
  }
  const outro = n.confirmou;
  n.confirmou = false;
  // código fixo pelo nome (o contador pula só o que estava na tela ao abrir a janela): o mesmo filamento cadastrado nos dois aparelhos
  // ao mesmo tempo entra uma vez só, mesmo quando o do outro chega com esta janela aberta. Quem confirmou "Cadastrar outro com o mesmo
  // nome" quer outro filamento: o contador pula também o que está na tela agora (o do outro aparelho que chegou com a janela aberta)
  const id = codigoFilamento(nome, outro ? codigosNaTela('filamentos') : n.vistos);
  if (byId('filamentos', id)) { toast(`Outro aparelho já cadastrou ${byId('filamentos', id).nome} enquanto esta janela estava aberta. Nada foi gravado em dobro: confira em Filamentos.`, 'bad'); return; }
  put('filamentos', { id, nome, tipo: n.tipo, cor: corSegura(n.cor || '#888888'), precoKg: comprei ? 0 : Math.max(0, num(n.precoTxt)), estoqueG: comprei ? 0 : num(n.estTxt) });
  if (comprei) registrarCompra({ id: codigoCompra({ filamentoId: id, data: hoje(), pesoG: q, valor }, n.vistosC), data: hoje(), filamentoId: id, fornecedorId: byId('fornecedores', n.forn) ? n.forn : '', pesoG: q, valor });
  const g = cadGrupoAgora();
  if (g) g.explicar = recusas => {
    const x = recusas[0] || {};
    toast(`${x.motivo === 'existe' ? `Outro aparelho já tinha cadastrado ${nome}` : 'Outro aparelho mudou este cadastro'} pouco antes. Nada foi gravado em dobro${comprei ? ', nem a compra' : ''}: confira em Filamentos${comprei ? ' e registre a compra pelo Comprei dele, se ainda precisar' : ''}.`, 'bad');
    return true;
  };
  toast(comprei ? `${nome} cadastrado com a primeira compra (${gramas(q)} por ${brl(valor)}).` : `${nome} cadastrado.`);
  cadFilNovo = null;
}
/* Excluir filamento: os produtos do catálogo que usam o filamento barram (troque antes); as peças escritas de pedidos (fora de Produtos) não barram:
   ficam sem ele, como as ordens antigas, e a pergunta diz quantas são. */
function cadExcluirFilamento(id) {
  const f = byId('filamentos', id);
  if (!f) return;
  const usa = p => (p.materiais || []).some(m => m.filamentoId === id), usos = produtosDoCatalogo().filter(usa).length, escritas = S.produtos.filter(p => ehPecaEscrita(p) && usa(p)).length;
  if (usos) return toast(`Não dá para excluir: ${f.nome} é usado em ${cadPlural(usos, 'produto', 'produtos')}. Troque o filamento desses produtos antes.`, 'bad');
  const doPedido = escritas ? `\n\n${escritas === 1 ? 'Uma peça sob encomenda (de um pedido) usa este filamento: ela fica sem ele no custo.' : `${nf(escritas)} peças sob encomenda (de pedidos) usam este filamento: elas ficam sem ele no custo.`}` : '';
  if (!confirmar(`Excluir o filamento "${f.nome}"?\n\nAs compras e as falhas já registradas continuam no histórico.${doPedido}`)) return;
  rm('filamentos', id);
  render();
  toast('Filamento excluído.');
}

/* ---------- Compras e fornecedores ---------- */
VIEWS.compras = function () {
  const temFilamento = S.filamentos.length > 0;
  const nova = '<button class="btn" onclick="cadNovaCompra()">+ Nova compra</button>';
  const novoFornecedor = '<button class="btn ghost" onclick="cadEditarFornecedor()">+ Fornecedor</button>';
  const mes = mesAtual();
  const doMes = S.compras.filter(c => noPeriodo(c.data, mes, mes));
  const pago = soma(doMes, 'valor'), peso = soma(doMes, 'pesoG');

  const lista = [...S.compras].sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')) || String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')));
  // no celular cada compra é um cartão (k-t, k-v, k-s, k-x e k-b: ver tabela() em base.js), com Corrigir e Excluir à vista
  const linhas = lista.map(c => {
    const f = byId('filamentos', c.filamentoId), quem = nomeDaMarca(c.criadoPor, c.criadoEm), forn = byId('fornecedores', c.fornecedorId);
    const porKg = num(c.precoKg) || (num(c.pesoG) > 0 ? num(c.valor) / (num(c.pesoG) / 1000) : 0);
    return `<tr data-id="${esc(c.id)}">
      <td class="num k-x">${esc(dataBR(c.data))}</td>
      <td class="k-t"><span class="nowrap">${f ? cadPonto(f.cor) + esc(f.nome) : '<span class="muted">Filamento excluído</span>'}</span>${quem ? `<small class="cad-por">por ${esc(quem)}</small>` : ''}<small class="k-cel">${esc(dataBR(c.data))} · ${gramas(c.pesoG)} · ${brl(porKg)}/kg${forn ? ' · ' + esc(forn.nome) : ''}</small></td>
      <td class="k-x">${nomeDe('fornecedores', c.fornecedorId)}</td>
      <td class="right num k-x">${gramas(c.pesoG)}</td>
      <td class="right num k-v">${brl(c.valor)}</td>
      <td class="right num k-x">${brl(porKg)}</td>
      <td class="muted ${c.obs ? 'k-s' : 'k-x'}"${c.obs ? ' style="min-width:160px"' : ''}>${esc(c.obs)}</td>
      <td class="k-b"><div class="rowbtns">${f ? cadBtn('Corrigir', 'cadCorrigirCompra', c.id, 'ghost op-acao') : ''}${cadBtn('Excluir', 'cadExcluirCompra', c.id, 'danger')}</div></td>
    </tr>`;
  }).join('');
  const painelCompras = lista.length
    ? tabela(['Data', 'Filamento', 'Fornecedor', { t: 'Peso', r: 1 }, { t: 'Valor pago', r: 1 }, { t: 'R$/kg', r: 1 }, 'Observação', ''], linhas, 'cartoes cad-compras')
    : (temFilamento
      ? vazio('Nenhuma compra registrada. Registre cada compra de filamento: o peso entra no estoque e o preço médio por kg é atualizado.', nova)
      : vazio('Para registrar compras, cadastre primeiro um filamento.', '<a class="btn" href="#filamentos">Cadastrar filamento</a>'));

  const resumo = resumoFornecedores();                       // já vem do mais barato para o mais caro
  const comPreco = resumo.filter(x => x.precoKg > 0);
  const maisBarato = comPreco.length >= 2 && arred(comPreco[0].precoKg, 2) < arred(comPreco[1].precoKg, 2) ? comPreco[0].f.id : '';
  const linhasForn = resumo.map(x => `<tr>
      <td class="k-t" style="min-width:140px"${x.f.obs ? ` title="${esc(x.f.obs)}"` : ''}><b>${esc(x.f.nome)}</b>${x.f.contato ? `<small>${esc(x.f.contato)}</small>` : ''}<small class="k-cel">${x.compras ? `${cadPlural(x.compras, 'compra', 'compras')} · ${gramas(x.g)} · ${brl(x.valor)}${x.ultima ? ' · última ' + esc(dataBR(x.ultima)) : ''}` : 'nenhuma compra'}</small></td>
      <td class="right num k-x">${nf(x.compras)}</td>
      <td class="right num k-x">${x.compras ? gramas(x.g) : '—'}</td>
      <td class="right num k-x">${x.compras ? brl(x.valor) : '—'}</td>
      <td class="right num k-v">${x.f.id === maisBarato ? selo('Mais barato', 'ok') + ' ' : ''}${x.precoKg > 0 ? brl(x.precoKg) + '<span class="k-cel-i">/kg</span>' : '—'}</td>
      <td class="num k-x">${x.ultima ? esc(dataBR(x.ultima)) : '—'}</td>
      <td class="k-b"><div class="rowbtns">${cadBtn('Editar', 'cadEditarFornecedor', x.f.id)}${cadBtn('Excluir', 'cadExcluirFornecedor', x.f.id, 'danger')}</div></td>
    </tr>`).join('');
  const painelFornecedores = resumo.length
    ? tabela(['Fornecedor', { t: 'Compras', r: 1 }, { t: 'Total comprado', r: 1 }, { t: 'Total pago', r: 1 }, { t: 'Preço médio / kg', r: 1 }, 'Última compra', ''], linhasForn, 'cartoes')
    : vazio('Nenhum fornecedor cadastrado. Cadastre de quem você compra e escolha o fornecedor em cada compra: assim dá para comparar o preço por kg e ver quem vende mais barato.', novoFornecedor);

  return head('Compras', 'Cada compra entra no estoque e atualiza o preço médio do filamento', nova + novoFornecedor) + `
    <div class="cards">
      ${kpi('Comprado no mês', brl(pago), nomeMesLongo(mes))}
      ${kpi('Peso comprado no mês', gramas(peso), cadPlural(doMes.length, 'compra', 'compras'))}
      ${kpi('Preço médio por kg no mês', peso > 0 ? brl(pago / (peso / 1000)) : '—', 'valor pago ÷ peso comprado')}
    </div>
    ${S.filamentos.length || S.insumos.length ? cadListaComprar('compras') : ''}
    <div class="panel"><h2>Compras${lista.length ? `<small>${cadPlural(lista.length, 'registro', 'registros')}</small>` : ''}</h2>${painelCompras}</div>
    <div class="panel"><h2>Fornecedores</h2>${painelFornecedores}</div>`;
};
/* ---------- Comprei: a janela de sempre, já preenchida com a última compra ----------
   A compra (e a reposição de insumo) de um item vem com o fornecedor, o peso (a quantidade) e o valor da última compra
   (reposição) dele, marcados "igual à última"; o cursor fica no valor, selecionado, para conferir ou digitar por cima (no
   celular o teclado não abre sozinho: é só conferir e tocar em Registrar; tocar num número já preenchido seleciona o número
   inteiro). Mudou um campo: a marca dele vira "última: ...". Mudou o peso (a quantidade) e o valor ainda é o que a janela pôs: o
   valor acompanha, pelo preço da última (2 rolos de 1 kg a R$ 104,50 dão R$ 209,00), marcado "pelo preço da última"; nunca fica o
   valor de 1 rolo para 2. A última que ficou fora do comum (alguém confirmou um valor errado assim mesmo) não é repetida: o valor
   vem em branco, com um aviso. Trocou o filamento na janela: o que a pessoa ainda não mexeu passa a ser o da última compra do
   novo. Valor fora do comum (o dobro do preço médio ou mais, a metade ou menos, ou zero; ex.: 1045 no lugar de 104,50) aparece em
   vermelho e pergunta antes de gravar. O Enter que chega logo depois de a janela abrir não grava (esperaEnter). A conta é a de
   sempre (registrarCompra e reporInsumo, em calc.js). Sem Desfazer: excluir a compra não refaz o preço médio. */
const cadDin = v => num(v).toFixed(2).replace('.', ',');                 // dinheiro dentro de um campo: 104,50
/* "PLA Preto", "PLA Preto e Caixa", "PLA Preto, Caixa e Ímã" */
const cadJuntar = l => (l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' e ' + l[l.length - 1]);
/* A marca embaixo de cada campo preenchido: "igual à última (20/11)" enquanto a pessoa não mexe; "pelo preço da última: ..."
   (auto) quando a janela refez o valor para o peso de agora; um aviso (aviso); depois que a pessoa mexe, "última: ...". */
function cadMarcarIgual(form, campos) {
  campos.forEach(c => {
    const el = campoDoForm(form, c.k), caixa = el && el.parentElement;
    if (!caixa) return;
    el.classList.toggle('cad-igual', !!(c.igual || c.auto));
    const marca = c.igual ? `<span class="cad-igual-txt">Igual à última${c.quando ? ' (' + c.quando + ')' : ''}</span>` : c.auto ? `<span class="cad-igual-txt">${maiuscula(c.auto)}</span>`
      : c.aviso ? `<span class="aviso">${maiuscula(c.aviso)}</span>` : c.ultima ? 'última: ' + c.ultima : '';
    const partes = [marca, c.base || ''].filter(Boolean);
    let dica = $('.hint', caixa);
    if (!dica && partes.length) { dica = document.createElement('div'); dica.className = 'hint'; caixa.appendChild(dica); }
    if (dica) dica.innerHTML = partes.length ? maiuscula(partes.join(' · ')) : '';
  });
}
/* O valor pelo preço da última: o mesmo preço por kg (por unidade) para o peso (a quantidade) de agora. Ex.: a última foi 1000 g
   por R$ 104,50 e agora são 2000 g: R$ 209,00. '' quando não dá para saber. */
const cadValorPelaUltima = (uValor, uQtd, qtd) => (num(uQtd) > 0 && num(qtd) > 0 ? arred(num(uValor) * num(qtd) / num(uQtd), 2) : '');
/* No celular, tocar num número já preenchido destas janelas seleciona o número inteiro (tocarSeleciona, em base.js). */
/* Dinheiro no campo com os centavos (104,50), mantendo o texto selecionado quando o cursor estava nele. */
function cadValorNoCampo(form, k, v) {
  const el = campoDoForm(form, k);
  if (!el) return;
  const selecionado = document.activeElement === el;
  el.value = v === '' || v === null || v === undefined ? '' : cadDin(v);
  validarNumero(el);
  if (selecionado) el.select();
}
/* Quantas vezes o preço médio, em palavras: "10 vezes o preço médio" ou "29% do preço médio". */
const cadVezes = r => (r >= 2 ? `${nf(r, r < 10 ? 1 : 0)} vezes o preço médio` : `${pct(r * 100)} do preço médio`);
/* O preço fora do comum em palavras (r de precoForaDoComum): "R$ 1.045,00 por kg é 10 vezes o preço médio (R$ 104,43)" ou, sem
   custo, "R$ 0,00 por kg (sem custo) faz o preço médio cair (R$ 100,00)". */
const cadForaTxt = (r, unitTxt, medioTxt) => (r === 0 ? `${unitTxt} (sem custo) faz o preço médio cair (${medioTxt})` : `${unitTxt} é ${cadVezes(r)} (${medioTxt})`);
/* O aviso vermelho da prévia quando o preço desta compra está fora do comum (precoForaDoComum, em calc.js). */
function cadAvisoValor(unit, medio, fmt, un) {
  const r = precoForaDoComum(unit, medio);
  return r !== null ? `<div class="cad-conf" role="alert"><b>Confira o valor.</b> ${cadForaTxt(r, fmt(unit) + ' ' + un, fmt(medio))}.</div>` : '';
}
/* Valor fora do comum ao salvar: pergunta antes, com o cursor em "Corrigir o valor" (o Enter de quem nem olhou não grava). */
function cadConferirValor(texto, gravar) {
  perguntar('Confira o valor', texto + ' O valor está certo?', [
    { rotulo: 'Registrar assim mesmo', fn: gravar },
    { rotulo: 'Corrigir o valor', cls: '', foco: true, fn: () => { const v = FORM && campoDoForm(FORM.form, 'valor'); if (v) { v.focus(); v.select(); } } },
  ]);
}
/* Janela aberta pelo Chegou (com a marca do "Já pedi" que ela viu, em) cujo item saiu de A caminho: o outro aparelho registrou a
   chegada (a última compra é depois da marca) ou tirou a marca. Devolve null (o item continua a caminho, com a mesma marca) ou
   { txt, outra } para o aviso e a pergunta (outra: a chegada já foi registrada, e gravar aqui seria outra compra). */
function cadSaiuDoCaminho(t, id, em) {
  const r = byId(cadColDe(t), id);
  if (!em || !r || r.pedidoEm === em) return null;
  const u = t === 'ins' ? ultimaReposicao(r) : ultimaCompra(id);
  if (u && String(u.criadoEm || '') > String(em)) {
    return { outra: true, txt: `Outro aparelho já registrou a chegada de ${r.nome} (${t === 'ins' ? nf(u.qtd, 2) + ' ' + (r.unidade || 'un') : gramas(u.pesoG)}, ${brl(u.valor)}).` };
  }
  return { outra: false, txt: r.pedidoEm ? `${r.nome} foi marcado como pedido de novo no outro aparelho.` : `${r.nome} não está mais a caminho: o outro aparelho tirou a marca.` };
}
/* A janela do Chegou ia gravar a compra de um item que saiu de A caminho enquanto ela estava aberta: pergunta antes, com o cursor
   (e o Enter) em "Não registrar". Não registrar fecha a janela (no Chegou tudo, segue para a próxima). */
function cadPerguntarChegou(saiu, registrar, opc) {
  perguntar('Confira a chegada', esc(saiu.txt) + (saiu.outra ? ' Registrar outra compra?' : ' Registrar a compra assim mesmo?'), [
    { rotulo: saiu.outra ? 'Registrar outra' : 'Registrar assim mesmo', fn: registrar },
    { rotulo: 'Não registrar', cls: '', foco: true, fn: () => { if (FORM) FORM.sujo = false; fecharForm(); if (opc.chegou) cadProximoChegou(); } },
  ]);
}
/* ---------- Já pago ou Boleto ----------
   Na compra (e na reposição) de um item e na janela de vários itens. Boleto põe a conta a pagar (coleção contas: o valor da compra, o
   vencimento — 28 dias por padrão; 7, 14 e 28 dias num toque —, o fornecedor, a categoria Insumos e "já entra no caixa por outro
   caminho": a compra já está em Compras, e pagar o boleto não lança o gasto de novo) na mesma gravação da compra, com o código fixo da
   compra (codigoBoleto, em calc.js): os dois aparelhos que registram a mesma compra ficam com uma conta só. */
const CAD_VENC = [7, 14, 28];
/* pag: 'pago' | 'boleto'; venc: o vencimento; data: o dia da compra (os atalhos contam dele). */
function cadPagHTML(pag = 'pago', venc = addDias(hoje(), 28), data = hoje()) {
  const b = pag === 'boleto', seg = (k, t) => `<button type="button" class="${pag === k ? 'on' : ''}" aria-pressed="${pag === k}" data-pag="${k}" data-i="pag-${k}" onclick="cadPagar(this)">${t}</button>`;
  return `<div class="cad-pag"><div class="rotulo">Pagamento</div><div class="cad-seg" role="group" aria-label="Pagamento">${seg('pago', 'Já pago')}${seg('boleto', 'Boleto')}</div>
    <div class="cad-venc"${b ? '' : ' hidden'}><label for="cadVenc">Vence em</label><div class="cad-venc-l"><input id="cadVenc" name="vencimento" type="date" min="2000-01-01" max="2099-12-31" value="${esc(venc)}">` +
    `<span class="cad-fichas">${CAD_VENC.map(n => `<button type="button" class="cad-ficha${venc === addDias(data || hoje(), n) ? ' on' : ''}" data-dias="${n}" data-i="venc-${n}" onclick="cadVencEm(this)">${n} dias</button>`).join('')}</span></div>` +
    `<div class="hint">A conta fica em Contas a pagar. Pagar o boleto não lança o gasto de novo: a compra já entra agora.</div></div>
    <input type="hidden" name="pagamento" value="${b ? 'boleto' : 'pago'}"></div>`;
}
const cadPagLer = form => ({ boleto: (campoDoForm(form, 'pagamento') || {}).value === 'boleto', venc: (campoDoForm(form, 'vencimento') || {}).value || '' });
function cadPagar(el) {
  const form = el.closest('form'), cx = el.closest('.cad-pag'), pag = el.dataset.pag === 'boleto' ? 'boleto' : 'pago', h = form && campoDoForm(form, 'pagamento');
  if (!cx || !h) return;
  $$('.cad-seg button', cx).forEach(b => { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', String(b === el)); });
  h.value = pag;
  $('.cad-venc', cx).hidden = pag !== 'boleto';
  if (cadNotaEst && FORM && FORM.form === form) cadNotaEst.pag = pag;
  if (FORM) { FORM.sujo = true; FORM.atualizar(); }
}
function cadVencEm(el) {
  const form = el.closest('form'), v = form && campoDoForm(form, 'vencimento'), data = form && (campoDoForm(form, 'data') || {}).value;
  if (!v) return;
  v.value = addDias(EH_DATA.test(String(data || '')) ? data : hoje(), Number(el.dataset.dias));
  $$('.cad-venc .cad-ficha', form).forEach(b => b.classList.toggle('on', b === el));
  if (cadNotaEst && FORM && FORM.form === form) cadNotaEst.venc = v.value;
  if (FORM) { FORM.sujo = true; FORM.atualizar(); }
}
/* A linha do boleto na prévia. */
const cadPagPrevia = (form, valor) => { const p = cadPagLer(form); return p.boleto ? `<div><span>Fica em Contas a pagar</span><b class="aviso">${brl(valor)} · vence ${esc(dataCurta(p.venc)) || '—'}</b></div>` : ''; };
/* O boleto da compra, na mesma gravação dela. base: o código fixo da compra (ou da reposição). nomes: o que foi comprado. */
function cadContaDoBoleto(base, valor, venc, fornecedorId, nomes, obs = '') {
  const f = byId('fornecedores', fornecedorId);
  return criarConta({ id: codigoBoleto(base), tipo: 'pagar', descricao: `Boleto${f ? ' ' + f.nome : ''} (${nomes})`, valor, vencimento: venc, categoria: 'Insumos', fornecedorId: f ? f.id : '', jaNoCaixa: true, obs });
}
/* A compra (ou reposição) com boleto é uma gravação só: se o outro aparelho já tinha registrado esta mesma compra, nada entra, nem o
   boleto (o aviso diz isso). */
function cadExplicarBoleto(g, oQue) {
  if (!g) return;
  g.explicar = recusas => {
    const x = recusas[0] || {};
    toast(`${x.motivo === 'existe' ? `Outro aparelho já tinha registrado ${oQue}` : `Outro aparelho mudou ${descricaoRegistro(x.col, x.d)}`} pouco antes. Nada foi gravado em dobro, nem o boleto: confira em Compras e em Contas a pagar.`, 'bad');
    return true;
  };
}
/* "Veio mais alguma coisa na mesma nota": a janela de vários itens, já com este item (o que foi digitado vai junto: peso ou
   quantidade, valor, fornecedor, data, observação e o pagamento; o valor apagado continua em branco). A nota conta os códigos fixos
   com o que estava na tela quando a janela de um item abriu: a mesma compra que o outro aparelho registrou nesse meio-tempo é
   recusada com aviso, como seria na janela de um item, e não entra em dobro. */
function cadMaisNaNota() {
  const f = FORM && FORM.form, de = FORM && FORM.notaDe;
  if (!f || !de) return;
  const txt = k => (campoDoForm(f, k) || {}).value || '', p = cadPagLer(f), fil = de.t === 'fil';
  const it = { t: de.t, id: fil ? txt('filamentoId') : de.id, q: numTexto(txt(fil ? 'pesoG' : 'qtd')), vTxt: txt('valor'), em: de.em || '' };
  const opc = { forn: fil ? txt('fornecedorId') : undefined, data: txt('data'), obs: txt('obs'), pag: p.boleto ? 'boleto' : 'pago', venc: p.venc, mais: true,
    vistosC: de.vistosC, vistosL: de.vistosL };
  FORM.sujo = false;
  fecharModal();
  cadNota([it], opc);
}
/* O que a janela de compra traz do filamento: o fornecedor, o peso e o valor da última compra dele (sem compra: 1 kg e o valor
   em branco, como sempre foi). fora: a última ficou fora do comum quando foi registrada (o valor dela não é repetido). */
function cadPreCompra(filamentoId) {
  const u = ultimaCompra(filamentoId), fora = compraForaDoComum(u);
  return { u, fora, fornecedorId: u && byId('fornecedores', u.fornecedorId) ? u.fornecedorId : '', pesoG: u && num(u.pesoG) > 0 ? num(u.pesoG) : 1000, valor: u && !fora ? num(u.valor) : '' };
}
/* Abre o formulário de compra de filamento (o Comprei, o Chegou e o Comprei do aviso de falta), já com o filamento escolhido e
   preenchido com a última compra dele, o cursor no valor, selecionado. Também é chamado por outras telas. Sem filamento escolhido
   (Registrar compra do Painel, Compra da barra do celular, + Nova compra), abre a janela de vários itens (cadNota). Embaixo, Já pago
   ou Boleto (o boleto vira a conta a pagar, na mesma gravação) e "Veio mais alguma coisa na mesma nota" (passa para a janela de
   vários itens, com este). opc.chegou: "2 de 3" (Chegou tudo: uma compra de cada vez; ao registrar, abre a próxima). opc.em:
   aberta pelo Chegou, com a marca do "Já pedi" que a tela mostrava (se ela sumir com a janela aberta, pergunta antes de gravar). */
function cadNovaCompra(filamentoId, opc = {}) {
  // sem filamento escolhido (Registrar compra do Painel, Compra da barra do celular, + Nova compra): a janela de vários itens
  if (!byId('filamentos', filamentoId)) return cadNota([], opc);
  const filamentos = cadPorNome(S.filamentos), vistos = codigosNaTela('compras');   // as compras na tela ao abrir a janela
  const ini = filamentoId, aberta = Date.now(), mexeu = new Set();
  let pre = cadPreCompra(ini), valorConferido = false, outraConfirmada = false;
  const pesoDoCampo = form => numTexto((campoDoForm(form, 'pesoG') || {}).value);
  // o peso de agora é outro que o da última (e dá para saber o preço por kg dela)
  const outroPeso = form => { const u = pre.u, g = pesoDoCampo(form); return !!u && num(u.pesoG) > 0 && isFinite(g) && g > 0 && g !== num(u.pesoG); };
  // o valor que a janela põe enquanto a pessoa não mexe nele: o da última ou, com outro peso, pelo preço da última
  const valorAuto = form => (!pre.u || pre.fora ? '' : outroPeso(form) ? cadValorPelaUltima(pre.u.valor, pre.u.pesoG, pesoDoCampo(form)) : num(pre.u.valor));
  // o texto que a janela pôs no campo do valor: enquanto ele estiver lá, a pessoa não mexeu no valor
  let valorPosto = '';
  const porValor = (form, v) => { cadValorNoCampo(form, 'valor', v); valorPosto = (campoDoForm(form, 'valor') || {}).value; };
  const valorIntacto = form => !mexeu.has('valor') && (campoDoForm(form, 'valor') || {}).value === valorPosto;
  const marcar = form => {
    const u = pre.u, quando = u ? dataCurta(u.data) : '', auto = !!u && !pre.fora && valorIntacto(form);
    cadMarcarIgual(form, [
      { k: 'fornecedorId', igual: !!u && !!pre.fornecedorId && !mexeu.has('fornecedorId'), quando, ultima: u ? nomeDe('fornecedores', u.fornecedorId, 'sem fornecedor') : '' },
      { k: 'pesoG', igual: !!u && !mexeu.has('pesoG'), quando, ultima: u ? gramas(u.pesoG) : '', base: 'em gramas: 1 kg = 1000' },
      { k: 'valor', igual: auto && !outroPeso(form), auto: auto && outroPeso(form) ? `pelo preço da última: ${brl(num(u.valor) / (num(u.pesoG) / 1000))} o kg (${quando})` : '',
        aviso: u && pre.fora && valorIntacto(form) ? `a última (${brl(u.valor)}, ${quando}) ficou fora do comum: digite o valor` : '',
        quando, ultima: u ? `${brl(u.valor)} (${quando})` : '', base: 'inclua o frete' },
    ]);
  };
  openForm({
    title: 'Registrar compra de filamento' + (opc.chegou ? ` (${opc.chegou})` : ''),
    saveLabel: 'Registrar compra',
    foco: 'valor', esperaEnter: 500,
    fields: [
      { k: 'data', label: 'Data da compra', type: 'date' },
      { k: 'filamentoId', label: 'Filamento', type: 'select', req: true, options: filamentos.map(f => [f.id, f.nome]) },
      { k: 'fornecedorId', label: 'Fornecedor', type: 'select', options: [['', '— sem fornecedor —'], ...cadPorNome(S.fornecedores).map(f => [f.id, f.nome])] },
      { k: 'pesoG', label: 'Peso comprado (g)', type: 'number', req: true, hint: 'Em gramas: 1 kg = 1000' },
      { k: 'valor', label: 'Valor total pago (R$)', type: 'number', req: true, hint: 'Inclua o frete' },
      { k: 'obs', label: 'Observação' },
      { type: 'html', html: cadPagHTML() + (opc.chegou ? '' : '<button type="button" class="cad-ficha fraca cad-mais-nota" onclick="cadMaisNaNota()">+ Veio mais alguma coisa na mesma nota</button>') },
    ],
    vals: { data: hoje(), filamentoId: ini, fornecedorId: pre.fornecedorId, pesoG: pre.pesoG, valor: pre.valor },
    change: (el, form) => {
      if (el.name === 'filamentoId') {
        pre = cadPreCompra(el.value);
        if (!mexeu.has('fornecedorId')) campoDoForm(form, 'fornecedorId').value = pre.fornecedorId;
        if (!mexeu.has('pesoG')) { campoDoForm(form, 'pesoG').value = paraCampo(pre.pesoG); validarNumero(campoDoForm(form, 'pesoG')); }
        if (valorIntacto(form)) porValor(form, valorAuto(form));
      } else if (['fornecedorId', 'pesoG', 'valor'].includes(el.name)) {
        // o peso mudou e o valor ainda é o que a janela pôs: ele acompanha, pelo preço da última (nunca fica o valor de 1 rolo para 2)
        if (el.name === 'pesoG' && valorIntacto(form) && valorAuto(form) !== '') porValor(form, valorAuto(form));
        else if (!valorIntacto(form)) mexeu.add('valor');
        mexeu.add(el.name);
      }
      marcar(form);
    },
    preview: (d, form) => {
      const f = byId('filamentos', d.filamentoId), g = num(d.pesoG), valor = num(d.valor);
      if (!f) return '';
      /* campo de valor ainda em branco não é o mesmo que R$ 0,00 digitado (brinde): só calcula depois de preenchido */
      const semValor = !!(form && form.elements.valor && form.elements.valor.value.trim() === '');
      if (!(g > 0) || semValor) return '<p class="hint" style="margin-top:10px">Informe o peso e o valor pago para ver como ficam o estoque e o preço médio.</p>';
      /* mesma conta de registrarCompra (calc.js): média ponderada com o que já havia, sem contar estoque negativo */
      const est = num(f.estoqueG), base = Math.max(0, est);
      const novoPreco = arred((base / 1000 * num(f.precoKg) + valor) / ((base + g) / 1000), 2);
      const porKg = valor / (g / 1000), fila = situacaoMaterial('fil', f).fila, depois = arred(est + g - fila, 3);
      return cadAvisoValor(porKg, num(f.precoKg), brl, 'por kg') + `<div class="calc">
        <div><span>Preço por kg desta compra</span><b>${brl(porKg)}</b></div>
        <div><span>Estoque depois da compra (hoje: ${gramas(est)})</span><b>${gramas(arred(est + g))}</b></div>
        ${fila > 0 ? `<div><span>Depois da fila (ela usa ${gramas(fila)})</span><b class="${depois < 0 ? 'neg' : ''}">${depois >= 0 ? 'sobram ' + gramas(depois) : 'ainda faltam ' + gramas(-depois)}</b></div>` : ''}
        <div class="tot"><span>Novo preço médio por kg (hoje: ${brl(f.precoKg)})</span><b>${brl(novoPreco)}</b></div>${form ? cadPagPrevia(form, valor) : ''}
      </div>` + (g < 50 ? '<p class="aviso txt-sm" style="margin-top:10px">Confira o peso: ele é em gramas (1 kg = 1000).</p>' : '');
    },
    save: (d, form) => {
      if (opc.depois && Date.now() - aberta < 800) return false;       // Chegou tudo: o 2º toque (ou Enter) na anterior não grava esta
      if (!byId('filamentos', d.filamentoId)) { toast('Escolha o filamento comprado.', 'bad'); return false; }
      if (!(d.pesoG > 0)) { toast('Informe o peso comprado, em gramas.', 'bad'); return false; }
      if (!(d.valor >= 0)) { toast('O valor pago não pode ser negativo.', 'bad'); return false; }
      const pag = cadPagLer(form);
      if (pag.boleto && !(d.valor > 0)) { toast('No boleto, informe o valor.', 'bad'); return false; }
      if (pag.boleto && !EH_DATA.test(pag.venc)) { toast('Confira o vencimento do boleto.', 'bad'); return false; }
      // aberta pelo Chegou: o item saiu de A caminho com a janela aberta (o outro aparelho registrou a chegada ou tirou a marca)
      const saiu = opc.em && d.filamentoId === filamentoId && !outraConfirmada ? cadSaiuDoCaminho('fil', filamentoId, opc.em) : null;
      if (saiu) { cadPerguntarChegou(saiu, () => { outraConfirmada = true; FORM.form.requestSubmit(); }, opc); return false; }
      // código fixo (material, dia, peso, valor e um contador que pula só as compras que já estavam na tela ao abrir a janela):
      // a mesma compra salva nos dois aparelhos entra uma vez só, mesmo quando a do outro chega com esta janela aberta. Quem
      // confirmou "Registrar outra" grava outra compra: o contador pula também as que estão na tela agora
      const id = codigoCompra(d, outraConfirmada ? codigosNaTela('compras') : vistos), ja = byId('compras', id), f = byId('filamentos', d.filamentoId);
      if (ja) { toast(`Outro aparelho já registrou esta compra (${gramas(ja.pesoG)}${f ? ' de ' + f.nome : ''}, ${brl(ja.valor)}) enquanto esta janela estava aberta. Nada foi gravado em dobro: confira em Compras e registre de novo, se for outra.`, 'bad'); return; }
      // valor fora do comum: pergunta antes (depois de ver que a compra ainda não entrou: não pergunta à toa)
      const conferido = valorConferido, porKg = d.valor / (d.pesoG / 1000), r = precoForaDoComum(porKg, num(f.precoKg));
      valorConferido = false;
      if (r !== null && !conferido) {
        cadConferirValor(r === 0 ? `<b>${esc(f.nome)}</b> sem custo (${brl(0)}) faz o preço médio cair (${brl(f.precoKg)} por kg).`
          : `<b>${esc(f.nome)}</b> a <b>${brl(porKg)} por kg</b> é ${cadVezes(r)} (${brl(f.precoKg)}).`, () => { valorConferido = true; FORM.form.requestSubmit(); });
        return false;
      }
      registrarCompra({ ...d, id, ...(pag.boleto ? { boleto: codigoBoleto(id) } : {}) });
      if (pag.boleto) { cadContaDoBoleto(id, d.valor, pag.venc, d.fornecedorId, f.nome, d.obs); cadExplicarBoleto(cadGrupoAgora(), `esta compra (${gramas(d.pesoG)} de ${f.nome})`); }
      // no boleto, a frase do boleto no lugar da do preço: o aviso fica em 2 linhas no celular (no alto, sem tampar botão). Com Corrigir (a
      // compra lançada errada se acerta ali mesmo), menos no Chegou tudo, que abre a próxima compra em seguida
      const g = cadGrupoAgora(), msg = pag.boleto ? `Compra registrada. Boleto vence ${dataCurta(pag.venc)}.` : `Compra registrada. Preço médio: ${brl(f.precoKg)}.`;
      if (opc.chegou) { toast(msg); cadProximoChegou(); } else cadAvisoCorrigir(msg, id, g ? [g] : []);
    },
  });
  FORM.notaDe = { t: 'fil', em: opc.em || '', vistosC: vistos, vistosL: codigosNaTela('lancamentos') };   // "Veio mais": os códigos de quando esta janela abriu
  porValor(FORM.form, pre.valor);
  marcar(FORM.form);
  tocarSeleciona(FORM.form);
}
/* Excluir uma compra. A compra registrada no boleto (a conta a pagar nasceu com ela, com o código dela) pergunta se o boleto em aberto
   sai junto, numa gravação só: assim não sobra boleto de uma compra que não existe. O boleto de uma nota com vários itens leva os outros
   também: ele fica (a pergunta avisa). */
function cadExcluirCompra(id) {
  const c = byId('compras', id);
  if (!c) return;
  const f = byId('filamentos', c.filamentoId), conta = byId('contas', codigoBoleto(c.id));
  const oQue = `Excluir a compra de ${gramas(c.pesoG)}${f ? ' de ' + f.nome : ''} (${brl(c.valor)}) do dia ${dataBR(c.data)}?`, preco = 'O peso sai do estoque do filamento. O preço médio por kg não é recalculado: se precisar, ajuste em Filamentos.';
  const excluir = comBoleto => {
    if (!byId('compras', c.id)) return render();
    excluirCompra(c);
    if (comBoleto && byId('contas', conta.id)) excluirConta(conta);
    render();
    toast(comBoleto ? 'Compra excluída, e o boleto dela saiu de Contas a pagar.' : 'Compra excluída.');
  };
  if (conta && conta.tipo === 'pagar' && !conta.pagoEm) {
    const so = Math.abs(num(conta.valor) - num(c.valor)) < 0.005;     // o boleto é só desta compra
    return perguntar('Excluir a compra', `${esc(oQue)} ${preco}<br><br>${so ? `O boleto dela (<b>${brl(conta.valor)}</b>, vence ${esc(dataCurta(conta.vencimento))}) está em Contas a pagar.`
      : `O boleto da nota dela (<b>${brl(conta.valor)}</b>) leva também os outros itens: ele fica em Contas a pagar. Confira o valor lá.`}`, [
      ...(so ? [{ rotulo: 'Excluir a compra e o boleto', cls: '', fn: () => excluir(true) }, { rotulo: 'Excluir só a compra', fn: () => excluir(false) }]
        : [{ rotulo: 'Excluir a compra', cls: '', fn: () => excluir(false) }]),
      { rotulo: 'Cancelar', foco: true }]);
  }
  if (!confirmar(`${oQue}\n\n${preco}`)) return;
  excluir(false);
}
/* ---------- Corrigir uma compra lançada errada ----------
   O Corrigir da linha de Compras (e do aviso logo depois de registrar a compra de um rolo) abre o valor pago, o peso, o fornecedor e a data
   já preenchidos. Quando dá para ter certeza (compraRefaz, em calc.js: a última compra deste filamento, com o preço médio ainda o que ela
   deixou), o preço médio é refeito sozinho, como se a compra tivesse sido lançada assim (a partir do preço e do estoque de antes dela);
   nos outros casos (compra antiga, sem o preço de antes, ou já houve outra compra ou mudança de preço depois) a janela pede o preço médio de
   depois da correção, já preenchido com o de hoje. Tudo numa gravação só: o filamento recebe a diferença do peso como soma (o outro
   aparelho pode ter gastado filamento no meio tempo) e o preço novo, e o banco confere que o preço ainda é o que a janela mostrava (se o
   outro aparelho mudou o preço com a janela aberta, nada entra e a janela volta com o que foi digitado); a compra guarda o peso, o valor e
   o precoDepois novos; o boleto em aberto da compra acompanha (numa nota com vários itens, a diferença); o boleto já pago não muda (o aviso
   manda acertar em Contas). Sem Desfazer: corrigir de novo é o caminho. */
function cadCorrigirCompra(id) {
  const c = byId('compras', id), f = c && byId('filamentos', c.filamentoId);
  if (!c) { toast('Esta compra não existe mais.', 'bad'); return render(); }
  if (!f) return toast('O filamento desta compra foi excluído: não dá para refazer o estoque e o preço médio dele.', 'bad');
  const certo = compraRefaz(c), precoAberto = num(f.precoKg), conta = boletoDaCompra(c), quem = nomeDaMarca(c.criadoPor, c.criadoEm);
  let valorConferido = false;
  const preco = d => (certo ? precoRefeito(c, d.pesoG, d.valor) : arred(num(d.precoKg), 2));
  const porque = [c.precoAntes, c.estAntes, c.precoDepois].some(v => v === undefined || v === null || v === '') ? 'Compra antiga: confira o preço médio por kg que deve ficar.'
    : 'Houve outra compra ou mudança de preço depois desta: confira o preço médio por kg que deve ficar.';
  openForm({
    title: 'Corrigir compra', registro: ['compras', c.id], saveLabel: 'Salvar correção', foco: 'valor', reabrir: () => cadCorrigirCompra(id),
    // o preço médio de depois (quando a janela pede) era sobre o preço de antes: se o outro aparelho mudou o preço, ele volta com o de agora
    doEstado: ['precoKg'],
    fields: [
      { type: 'html', html: `<div class="cad-cab">${cadPonto(f.cor)}<b>${esc(f.nome)}</b><span>compra de ${esc(dataBR(c.data))}: ${gramas(c.pesoG)} por ${brl(c.valor)}${quem ? ' · por ' + esc(quem) : ''}</span></div>` },
      { k: 'valor', label: 'Valor total pago (R$)', type: 'number', req: true, hint: 'Inclua o frete' },
      { k: 'pesoG', label: 'Peso comprado (g)', type: 'number', req: true, hint: 'Em gramas: 1 kg = 1000' },
      ...(certo ? [] : [{ k: 'precoKg', label: 'Preço médio por kg depois da correção (R$)', type: 'number', req: true, full: true, hint: porque }]),
      { k: 'fornecedorId', label: 'Fornecedor', type: 'select', options: [['', '— sem fornecedor —'], ...cadPorNome(S.fornecedores).map(x => [x.id, x.nome])] },
      { k: 'data', label: 'Data da compra', type: 'date', req: true },
    ],
    vals: { valor: c.valor, pesoG: c.pesoG, precoKg: f.precoKg, fornecedorId: c.fornecedorId, data: c.data },
    preview: (d, form) => {
      const fa = byId('filamentos', c.filamentoId) || f, g = num(d.pesoG), semValor = !!(form && campoDoForm(form, 'valor') && !campoDoForm(form, 'valor').value.trim());
      if (!(g > 0) || semValor) return '<p class="hint" style="margin-top:10px">Informe o valor e o peso para ver como ficam o estoque e o preço médio.</p>';
      const est = num(fa.estoqueG), dif = arred(g - num(c.pesoG), 2), novo = preco(d), porKg = num(d.valor) / (g / 1000);
      const boleto = !conta || arred(num(d.valor) - num(c.valor), 2) === 0 ? '' : conta.pagoEm ? `<div><span>O boleto desta compra já foi pago</span><b class="aviso">acerte em Contas</b></div>`
        : `<div><span>Boleto em Contas a pagar</span><b><small>${brl(conta.valor)} →</small> ${brl(arred(num(conta.valor) + num(d.valor) - num(c.valor), 2))}</b></div>`;
      return (c.precoAntes > 0 ? cadAvisoValor(porKg, num(c.precoAntes), brl, 'por kg') : '') + `<div class="calc">
        <div><span>Preço por kg desta compra</span><b>${brl(porKg)}</b></div>
        <div><span>Estoque (hoje: ${gramas(est)})</span><b>${dif ? `<small>${gramas(est)} →</small> ${gramas(arred(est + dif, 2))}` : 'não muda'}</b></div>
        <div class="tot"><span>Preço médio por kg (hoje: ${brl(fa.precoKg)})</span><b>${brl(novo)}</b></div>${boleto}</div>` +
        (certo ? `<p class="hint">Refeito como se a compra tivesse sido lançada assim: antes dela, o preço médio era ${brl(c.precoAntes)} com ${gramas(c.estAntes)} em estoque.</p>` : '');
    },
    save: (d, form) => {
      const a = byId('compras', id), fa = a && byId('filamentos', a.filamentoId);
      if (!a || !fa) { toast('Esta compra (ou o filamento dela) foi excluída no outro aparelho. Nada foi gravado.', 'bad'); return; }
      if (!(d.pesoG > 0)) { toast('Informe o peso comprado, em gramas.', 'bad'); return false; }
      if (!(d.valor >= 0)) { toast('O valor pago não pode ser negativo.', 'bad'); return false; }
      if (!certo && !(d.precoKg >= 0)) { toast('Informe o preço médio de depois da correção.', 'bad'); return false; }
      // nada mudou na janela: nada é gravado (e o aviso não diz "corrigida")
      const fornOk = x => (byId('fornecedores', x) ? x : '');
      if (arred(d.valor, 2) === arred(num(a.valor), 2) && arred(d.pesoG, 2) === arred(num(a.pesoG), 2) && fornOk(d.fornecedorId) === fornOk(a.fornecedorId) &&
        (d.data || a.data) === a.data && (certo || arred(d.precoKg, 2) === arred(precoAberto, 2))) { toast('Nada mudou: a compra continua como estava.'); return; }
      // o preço do filamento mudou com a janela aberta (o outro aparelho comprou ou corrigiu): a conta da janela já não vale
      if (arred(fa.precoKg, 2) !== arred(precoAberto, 2) || (certo && !compraRefaz(a))) {
        return voltarComDigitado(`O preço médio de ${fa.nome} mudou no outro aparelho enquanto esta janela estava aberta. Nada foi gravado: a janela voltou com o que você digitou. Confira e salve de novo.`,
          `O preço médio de ${fa.nome} mudou no outro aparelho enquanto esta janela estava aberta. Nada foi gravado.`);
      }
      // o valor corrigido ainda fora do comum (contra o preço médio de antes da compra): pergunta antes, como no Comprei
      const porKg = d.valor / (d.pesoG / 1000), r = num(a.precoAntes) > 0 ? precoForaDoComum(porKg, num(a.precoAntes)) : null, conferido = valorConferido;
      valorConferido = false;
      if (r !== null && !conferido) {
        cadConferirValor(`<b>${esc(fa.nome)}</b> a <b>${brl(porKg)} por kg</b> é ${cadVezes(r)} de antes desta compra (${brl(a.precoAntes)}).`, () => { valorConferido = true; FORM.form.requestSubmit(); });
        return false;
      }
      const novo = preco(d), dif = arred(d.pesoG - num(a.pesoG), 2), difValor = arred(d.valor - num(a.valor), 2), b = boletoDaCompra(a);
      // uma gravação só: o filamento (a diferença do peso somada no banco e o preço novo, que só entra se o preço lá ainda for o que a janela
      // mostrava), a compra e o boleto em aberto
      put('filamentos', { ...fa, precoKg: novo, estoqueG: arred(num(fa.estoqueG) + dif, 2) }, { confere: { precoKg: precoAberto } });
      put('compras', { ...a, pesoG: d.pesoG, valor: d.valor, precoKg: d.valor / (d.pesoG / 1000), fornecedorId: byId('fornecedores', d.fornecedorId) ? d.fornecedorId : '', data: d.data || a.data, precoDepois: novo });
      let bol = '';
      if (b && difValor) {
        if (b.pagoEm) bol = ' O boleto dela já foi pago: acerte o valor em Contas, se precisar.';
        else {
          const v = arred(num(b.valor) + difValor, 2);
          if (v > 0) { put('contas', { ...b, valor: v }); bol = ` O boleto foi para ${brl(v)}.`; } else { excluirConta(b); bol = ' O boleto dela saiu de Contas a pagar.'; }
        }
      }
      cadFicaNoLugar('fil', fa.id);
      $$('#toasts .toast.com-acao').forEach(t => { const bt = $('button', t); if (bt && bt.textContent === 'Corrigir') t._sair(); });   // o Corrigir de antes já foi usado
      toast(`Compra corrigida. Preço médio de ${fa.nome}: ${brl(novo)}.${bol}`, b && b.pagoEm && difValor ? 'warn' : '');
    },
  });
  FORM.form.classList.add('cad-corrigir');
  const v = campoDoForm(FORM.form, 'valor');
  if (v) { v.value = cadDin(c.valor); validarNumero(v); if (document.activeElement === v) v.select(); }   // dinheiro com os centavos: 104,50
  tocarSeleciona(FORM.form);
}
/* O aviso logo depois de registrar a compra de um rolo, com Corrigir (abre a correção dela, que confere tudo de novo). */
const cadAvisoCorrigir = (msg, id, grupos) => toast(msg, '', { rotulo: 'Corrigir', fn: () => cadCorrigirCompra(id), grupos: grupos || [], semConferir: true });
function cadEditarFornecedor(id) {
  const f = id ? byId('fornecedores', id) : null;
  if (id && !f) return toast('Este fornecedor não existe mais.', 'bad');
  openForm({
    title: f ? 'Editar fornecedor' : 'Novo fornecedor',
    registro: f ? ['fornecedores', f.id] : null,
    fields: [
      { k: 'nome', label: 'Nome', req: true, full: true },
      { k: 'contato', label: 'Contato', full: true, ph: 'Site, WhatsApp…' },
      { k: 'obs', label: 'Observações', type: 'textarea' },
    ],
    vals: f || {},
    save: d => {
      if (!d.nome) { toast('Informe o nome do fornecedor.', 'bad'); return false; }
      const atual = f ? byId('fornecedores', f.id) : null;
      const rec = { ...(atual || {}), nome: d.nome, contato: d.contato, obs: d.obs };
      if (f) rec.id = f.id;
      put('fornecedores', rec);
      toast(f ? 'Fornecedor atualizado.' : 'Fornecedor cadastrado.');
    },
  });
}
function cadExcluirFornecedor(id) {
  const f = byId('fornecedores', id);
  if (!f) return;
  const n = S.compras.filter(c => c.fornecedorId === id).length;
  if (!confirmar(`Excluir o fornecedor "${f.nome}"?` +
    (n ? `\n\n${n === 1 ? 'A compra feita com ele continua' : 'As ' + nf(n) + ' compras feitas com ele continuam'} no histórico, mas sem o nome do fornecedor.` : ''))) return;
  rm('fornecedores', id);
  render();
  toast('Fornecedor excluído.');
}

/* ---------- Insumos ----------
   Pelo que acaba primeiro, como os filamentos: a barra do que tem contra o que a fila usa, o que sobra, Repor (Chegou, quando alguém
   marcou "Já pedi") e Acertar à vista na linha, e Já pedi, Editar e Excluir no ⋯. */
VIEWS.insumos = function () {
  const novo = '<button class="btn" onclick="cadEditarInsumo()">+ Novo insumo</button>';
  const topo = head('Insumos', 'Embalagens, ímãs, parafusos e outros itens usados nas peças. A baixa acontece quando a impressão termina.', novo);
  if (!S.insumos.length) {
    return topo + `<div class="panel">${vazio('Nenhum insumo cadastrado. Cadastre embalagens, ímãs, parafusos e outros itens para eles entrarem no custo das peças.', novo)}</div>`;
  }
  const usos = new Map(), escritas = new Map();   // insumo -> em quantos produtos do catálogo aparece (e em quantas peças sob encomenda)
  S.produtos.forEach(p => { const m = ehPecaEscrita(p) ? escritas : usos; new Set((p.insumos || []).map(x => x.insumoId)).forEach(id => m.set(id, (m.get(id) || 0) + 1)); });
  const todos = S.insumos.map(i => situacaoMaterial('ins', i)), lista = cadVerEstoque('ins', todos);
  const linhas = lista.map((m, k) => {
    const i = m.r, est = num(i.estoque), n = usos.get(i.id) || 0, ne = escritas.get(i.id) || 0, un = esc(i.unidade || 'un');
    return `<tr ${cadTrCartao(m)} ${cadLinhaBusca('ins', i.nome)}>
      <td class="cad-c-nome" style="min-width:150px"><b>${esc(i.nome)}</b><small class="cad-so-cel">${cadCusto(i.custo)} por ${un}</small>${m.pedido ? `<small class="cad-pedido">${cadPedidoTxt(m.pedido)}</small>` : ''}</td>
      <td class="cad-c-est right num${est < 0 || NIVEL_MATERIAL[m.nivel] < 3 ? ' neg' : ''}">${cadNumEstoque('ins', i, nf(est, 2) + ' ' + un)}${cadNivelMat(m)}</td>
      <td class="cad-c-x right num" data-l="A fila usa">${m.fila ? nf(m.fila, 2) : '<span class="muted">—</span>'}</td>
      <td class="cad-c-sobra">${cadSobraMat(m)}</td>
      <td class="cad-c-x right num" data-l="Mínimo">${m.minimo > 0 ? nf(m.minimo, 2) : '—'}</td>
      <td class="cad-c-x right num" data-l="Custo por unidade">${cadCusto(i.custo)}</td>
      <td class="cad-c-x" data-l="Usado em">${n ? cadPlural(n, 'produto', 'produtos') : '<span class="muted">Nenhum produto</span>'}${ne ? `<small>e ${cadPlural(ne, 'peça sob encomenda', 'peças sob encomenda')}</small>` : ''}</td>
      ${cadAcoesMat(m, k === 0 && NIVEL_MATERIAL[m.nivel] < 2 && !m.pedido)}</tr>`;
  }).join('');
  return '<div class="cad-ordem">' + topo + `<div class="panel cad-tab cad-1" id="cad-tab-ins" data-lista="ins">${cadFiltroHTML('ins', todos, 'Buscar insumo')}${linhas
    ? tabela(['Insumo', { t: 'Estoque', r: 1 }, { t: 'A fila usa', r: 1 }, 'Sobra', { t: 'Mínimo', r: 1 }, { t: 'Custo por unidade', r: 1 }, 'Usado em', ''], linhas) : vazio(cadNadaNoFiltro('ins'))}<div data-sem="ins" hidden>${vazio('Nenhum insumo com esse nome.')}</div></div></div>`;
};
function cadEditarInsumo(id) {
  const i = id ? byId('insumos', id) : null;
  if (id && !i) return toast('Este insumo não existe mais.', 'bad');
  const aoAbrir = i ? { ...i } : null;
  const unidades = [...cadUnidades];
  if (i && i.unidade && !unidades.includes(i.unidade)) unidades.push(i.unidade);
  openForm({
    title: i ? 'Editar insumo' : 'Novo insumo',
    registro: i ? ['insumos', i.id] : null,
    fields: [
      { k: 'nome', label: 'Nome', req: true, full: true, ph: 'Ex.: Caixa de papelão 10 × 10' },
      { k: 'unidade', label: 'Unidade', type: 'select', options: unidades.map(u => [u, u]) },
      { k: 'custo', label: 'Custo por unidade (R$)', type: 'number' },
      { k: 'estoque', label: 'Estoque atual', type: 'number', neg: true },
      { k: 'minimo', label: 'Avisar quando chegar em', type: 'number', hint: 'Deixe 0 para não avisar' },
    ],
    vals: i || { unidade: 'un', estoque: 0, minimo: 0 },
    save: d => {
      if (!d.nome) { toast('Informe o nome do insumo.', 'bad'); return false; }
      const atual = i ? byId('insumos', i.id) : null;
      const rec = {
        ...(atual || {}), nome: d.nome, unidade: d.unidade,
        custo: cadValorAtual(d, 'custo', aoAbrir, atual), estoque: cadValorAtual(d, 'estoque', aoAbrir, atual), minimo: d.minimo,
      };
      if (i) rec.id = i.id;
      put('insumos', rec);
      toast(i ? 'Insumo atualizado.' : 'Insumo cadastrado.');
    },
  });
}
/* Repor insumo: a janela de sempre, já preenchida com a quantidade e o valor da última reposição dele (lida do lançamento que a
   reposição grava no Financeiro: ultimaReposicao, em calc.js), como a compra de filamento: mudou a quantidade e o valor ainda é o
   que a janela pôs, ele acompanha pelo preço da última; a última que ficou fora do comum não é repetida. Sem reposição com valor,
   vem em branco, como sempre foi. Embaixo, Já pago ou Boleto e "Veio mais alguma coisa na mesma nota", como na compra de filamento.
   opc.chegou: "2 de 3" (Chegou tudo). opc.em: aberta pelo Chegou (ver cadNovaCompra). */
function cadReporInsumo(id, opc = {}) {
  const i = byId('insumos', id);
  if (!i) return;
  const vistos = codigosNaTela('lancamentos');                // os lançamentos na tela ao abrir a janela
  const u = ultimaReposicao(i), fora = reposicaoForaDoComum(u), un = i.unidade || 'un', aberta = Date.now(), mexeu = new Set();
  let valorConferido = false, outraConfirmada = false;
  const qtdDoCampo = form => numTexto((campoDoForm(form, 'qtd') || {}).value);
  const outraQtd = form => { const q = qtdDoCampo(form); return !!u && isFinite(q) && q > 0 && q !== u.qtd; };
  const valorAuto = form => (!u || fora ? '' : outraQtd(form) ? cadValorPelaUltima(u.valor, u.qtd, qtdDoCampo(form)) : u.valor);
  // o texto que a janela pôs no campo do valor: enquanto ele estiver lá, a pessoa não mexeu no valor
  let valorPosto = '';
  const porValor = (form, v) => { cadValorNoCampo(form, 'valor', v); valorPosto = (campoDoForm(form, 'valor') || {}).value; };
  const valorIntacto = form => !mexeu.has('valor') && (campoDoForm(form, 'valor') || {}).value === valorPosto;
  const marcar = form => {
    const quando = u ? dataCurta(u.data) : '', auto = !!u && !fora && valorIntacto(form);
    cadMarcarIgual(form, [
      { k: 'qtd', igual: !!u && !mexeu.has('qtd'), quando, ultima: u ? nf(u.qtd, 2) + ' ' + esc(un) : '' },
      { k: 'valor', igual: auto && !outraQtd(form), auto: auto && outraQtd(form) ? `pelo preço da última: ${cadCusto(u.valor / u.qtd)} por ${esc(un)} (${quando})` : '',
        aviso: u && fora && valorIntacto(form) ? `a última (${brl(u.valor)}, ${quando}) ficou fora do comum: digite o valor` : '',
        quando, ultima: u ? `${brl(u.valor)} (${quando})` : '', base: 'entra no Financeiro como gasto de Insumos e atualiza o custo médio' },
    ]);
  };
  openForm({
    title: 'Repor ' + i.nome + (opc.chegou ? ` (${opc.chegou})` : ''),
    saveLabel: 'Registrar reposição',
    foco: u ? 'valor' : 'qtd', esperaEnter: 500,
    fields: [
      { k: 'qtd', label: 'Quantidade comprada (' + un + ')', type: 'number', req: true },
      { k: 'valor', label: 'Valor total pago (R$)', type: 'number', hint: 'Entra no Financeiro como gasto de Insumos e atualiza o custo médio' },
      { k: 'data', label: 'Data', type: 'date' },
      { type: 'html', html: cadPagHTML() + (opc.chegou ? '' : '<button type="button" class="cad-ficha fraca cad-mais-nota" onclick="cadMaisNaNota()">+ Veio mais alguma coisa na mesma nota</button>') },
    ],
    vals: { data: hoje(), ...(u ? { qtd: u.qtd, valor: fora ? '' : u.valor } : {}) },
    change: (el, form) => {
      if (el.name !== 'qtd' && el.name !== 'valor') return;
      // a quantidade mudou e o valor ainda é o que a janela pôs: ele acompanha, pelo preço da última
      if (el.name === 'qtd' && valorIntacto(form) && valorAuto(form) !== '') porValor(form, valorAuto(form));
      else if (!valorIntacto(form)) mexeu.add('valor');
      mexeu.add(el.name);
      marcar(form);
    },
    preview: (d, form) => {
      const a = byId('insumos', id) || i, qtd = num(d.qtd), valor = num(d.valor), un = esc(a.unidade || 'un');
      if (!(qtd > 0)) return '';
      /* mesma conta de reporInsumo (calc.js): o custo médio só muda quando há valor pago */
      const base = Math.max(0, num(a.estoque));
      const novoCusto = valor > 0 ? arred((base * num(a.custo) + valor) / (base + qtd), 4) : num(a.custo);
      return (valor > 0 ? cadAvisoValor(valor / qtd, num(a.custo), cadCusto, 'por ' + un) : '') + `<div class="calc">
        ${valor > 0 ? `<div><span>Custo por unidade nesta compra</span><b>${cadCusto(valor / qtd)}</b></div>` : ''}
        <div><span>Estoque depois (hoje: ${nf(a.estoque, 2)} ${un})</span><b>${nf(arred(num(a.estoque) + qtd, 3), 2)} ${un}</b></div>
        <div class="tot"><span>Custo médio por unidade (hoje: ${cadCusto(a.custo)})</span><b>${cadCusto(novoCusto)}</b></div>${form ? cadPagPrevia(form, valor) : ''}
      </div>` + (valor > 0 ? '' : '<p class="hint" style="margin-top:10px">Sem valor pago, o custo médio não muda e nada entra no Financeiro.</p>');
    },
    save: (d, form) => {
      if (opc.depois && Date.now() - aberta < 800) return false;       // Chegou tudo: o 2º toque (ou Enter) na anterior não grava esta
      if (!(d.qtd > 0)) { toast('Informe a quantidade comprada.', 'bad'); return false; }
      const atual = byId('insumos', id);
      if (!atual) { toast('Este insumo não existe mais.', 'bad'); return false; }
      const pag = cadPagLer(form);
      if (pag.boleto && !(d.valor > 0)) { toast('No boleto, informe o valor.', 'bad'); return false; }
      if (pag.boleto && !EH_DATA.test(pag.venc)) { toast('Confira o vencimento do boleto.', 'bad'); return false; }
      // aberta pelo Chegou: o insumo saiu de A caminho com a janela aberta (o outro aparelho registrou a chegada ou tirou a marca)
      const saiu = opc.em && !outraConfirmada ? cadSaiuDoCaminho('ins', id, opc.em) : null;
      if (saiu) { cadPerguntarChegou(saiu, () => { outraConfirmada = true; FORM.form.requestSubmit(); }, opc); return false; }
      // código fixo no lançamento do gasto (o contador pula só os lançamentos que já estavam na tela ao abrir a janela): a mesma
      // reposição salva nos dois aparelhos entra uma vez só, mesmo quando a do outro chega com esta janela aberta (quem confirmou
      // "Registrar outra" grava outra: o contador pula também os que estão na tela agora)
      const cod = d.valor > 0 ? codigoReposicao(atual.id, d.qtd, d.valor, d.data, outraConfirmada ? codigosNaTela('lancamentos') : vistos) : '', ja = cod ? byId('lancamentos', cod) : null;
      if (ja) { toast(`Outro aparelho já registrou esta reposição (${nf(d.qtd, 2)} ${atual.unidade || 'un'} de ${atual.nome}, ${brl(ja.valor)}) enquanto esta janela estava aberta. Nada foi gravado em dobro: confira em Insumos e registre de novo, se for outra.`, 'bad'); return; }
      // valor fora do comum: pergunta antes (depois de ver que a reposição ainda não entrou). Sem valor pago o custo médio não muda
      const conferido = valorConferido, r = d.valor > 0 ? precoForaDoComum(d.valor / d.qtd, num(atual.custo)) : null;
      valorConferido = false;
      if (r !== null && !conferido) {
        cadConferirValor(`<b>${esc(atual.nome)}</b> a <b>${cadCusto(d.valor / d.qtd)} por ${esc(un)}</b> é ${cadVezes(r)} (${cadCusto(atual.custo)}).`, () => { valorConferido = true; FORM.form.requestSubmit(); });
        return false;
      }
      reporInsumo(atual, d.qtd, d.valor, d.data, cod);
      if (pag.boleto) { cadContaDoBoleto(cod, d.valor, pag.venc, '', atual.nome); cadExplicarBoleto(cadGrupoAgora(), `esta reposição (${nf(d.qtd, 2)} ${un} de ${atual.nome})`); }
      toast('Reposição registrada.' + (pag.boleto ? ` Boleto em Contas a pagar, vence ${dataCurta(pag.venc)}.` : ''));
      if (opc.chegou) cadProximoChegou();
    },
  });
  FORM.notaDe = { t: 'ins', id, em: opc.em || '', vistosC: codigosNaTela('compras'), vistosL: vistos };   // "Veio mais": os códigos de quando esta janela abriu
  porValor(FORM.form, u && !fora ? u.valor : '');
  marcar(FORM.form);
  tocarSeleciona(FORM.form);
}
/* Excluir insumo: como o filamento, só os produtos do catálogo barram; as peças sob encomenda ficam sem ele no custo, e a pergunta diz isso. */
function cadExcluirInsumo(id) {
  const i = byId('insumos', id);
  if (!i) return;
  const usa = p => (p.insumos || []).some(x => x.insumoId === id), usos = produtosDoCatalogo().filter(usa).length, escritas = S.produtos.filter(p => ehPecaEscrita(p) && usa(p)).length;
  if (usos) return toast(`Não dá para excluir: ${i.nome} é usado em ${cadPlural(usos, 'produto', 'produtos')}. Tire o insumo desses produtos antes.`, 'bad');
  const doPedido = escritas ? `\n\n${escritas === 1 ? 'Uma peça sob encomenda (de um pedido) usa este insumo: ela fica sem ele no custo.' : `${nf(escritas)} peças sob encomenda (de pedidos) usam este insumo: elas ficam sem ele no custo.`}` : '';
  if (!confirmar(`Excluir o insumo "${i.nome}"?${doPedido}`)) return;
  rm('insumos', id);
  render();
  toast('Insumo excluído.');
}

/* ---------- Registrar compra: tudo o que chega numa nota (rolos e insumos), à vista ou no boleto ----------
   Aberta pelo Registrar compra do Painel, pela Compra da barra do celular, pelo + Nova compra e por "Veio mais alguma coisa na mesma
   nota" (o Comprei, o Repor e o Chegou de uma linha continuam abrindo a janela de um item, já preenchida com a última compra dele, com
   o cursor no valor). No computador, os materiais ficam ao lado (o que acaba primeiro em cima, como no O que comprar; procurar pelo
   nome; um clique põe ou tira da nota); no celular, um toque escolhe e "+ veio mais alguma coisa" marca os outros. Cada linha vem com o
   peso (a quantidade) e o valor da última compra (ultimaCompra, ultimaReposicao); mudou o peso e o valor ainda é o que a janela pôs:
   ele acompanha, pelo preço da última. Embaixo: o fornecedor (o da última compra do primeiro rolo), Já pago ou Boleto e, em "mudar", a
   data, o frete da nota (repartido entre as linhas pelo valor de cada uma: comFreteDividido, em calc.js) e a observação. A conta de cada
   linha é a de sempre (registrarCompra e reporInsumo, com o valor da linha mais a parte dela do frete): o preço médio dá o mesmo de
   hoje, cada compra guarda precoAntes, estAntes e precoDepois, e o Já pedi de cada item sai sozinho. Valor fora do comum fica em
   vermelho, linha por linha, e pergunta antes de gravar. Cada linha tem o código fixo de sempre (codigoCompra, codigoReposicao; o frete
   repartido dá o mesmo valor em qualquer ordem das linhas) e o boleto, o menor código delas (codigoBoleto): os dois aparelhos
   registrando a mesma nota ficam com uma compra (reposição) por item e uma conta só. À vista, cada linha é uma gravação (um item que o
   outro aparelho já registrou fica de fora sozinho; o insumo sem valor, que não tem código, vai junto da linha com código de antes
   dele); no boleto, as linhas e a conta são uma gravação só (entra tudo ou nada). Sem Desfazer: excluir a compra não refaz o preço
   médio. */
let cadNotaEst = null, cadNotaMarcou = { k: '', t: 0 };
const cadNotaCel = () => opNoCelular();
/* O valor que a janela põe na linha enquanto a pessoa não mexe nele: o da última ou, com outro peso (quantidade), pelo preço da
   última; '' sem última (ou com a última fora do comum: o valor dela não é repetido). */
const cadNotaAuto = it => (!it.u || it.fora ? '' : it.uq > 0 && it.q !== it.uq ? cadValorPelaUltima(it.u.valor, it.uq, it.q) : num(it.u.valor));
const cadNotaAutoTxt = it => { const a = cadNotaAuto(it); return a === '' ? '' : cadDin(a); };
/* O valor da linha, ou null quando está em branco. */
const cadNotaValor = it => { const t = String(it.vTxt ?? '').trim(), v = numTexto(t); return t === '' || !isFinite(v) ? null : v; };
/* Uma linha da nota: o material, o peso (ou a quantidade) e o valor da última compra (reposição) dele. x: o que já vem (q, vTxt, em).
   O valor que veio em branco (apagado na janela de um item, "Veio mais alguma coisa") continua em branco: não volta o da última. */
function cadNotaItem(t, id, x = {}) {
  const fil = t === 'fil', r = byId(cadColDe(t), id);
  if (!r) return null;
  const u = fil ? ultimaCompra(id) : ultimaReposicao(r), fora = fil ? compraForaDoComum(u) : reposicaoForaDoComum(u), uq = u ? num(fil ? u.pesoG : u.qtd) : 0;
  const q = num(x.q) > 0 ? num(x.q) : uq > 0 ? uq : fil ? 1000 : sugestaoCompra(situacaoMaterial('ins', r)).q;
  const it = { t, id, q, u, uq, fora, em: x.em || '', outro: fil && ![500, 1000, 2000, uq].includes(q), mexeu: false, vTxt: '' };
  const veio = x.vTxt !== undefined && x.vTxt !== null, dado = veio ? String(x.vTxt).trim() : '', auto = cadNotaAutoTxt(it);
  if (veio && (dado === '' ? auto !== '' : numTexto(dado) !== numTexto(auto))) { it.vTxt = dado; it.mexeu = true; } else it.vTxt = auto;
  return it;
}
function cadNotaPor(t, id, x) {
  const e = cadNotaEst, it = cadNotaItem(t, id, x);
  if (!it) return null;
  e.itens.push(it);
  // o fornecedor da nota: o da última compra do primeiro rolo, enquanto a pessoa não escolhe
  if (t === 'fil' && !e.fornMexeu && !e.forn && it.u && byId('fornecedores', it.u.fornecedorId)) e.forn = it.u.fornecedorId;
  return it;
}
/* lista: [{ t, id, q, vTxt, em }] (o que já vem na nota). opc: { forn, data, obs, pag, venc, mais, vistosC, vistosL } (o que veio da
   janela de um item, com os códigos que estavam na tela quando ela abriu). */
function cadNota(lista = [], opc = {}) {
  if (!S.filamentos.length && !S.insumos.length) { toast('Cadastre um filamento antes de registrar uma compra.'); ir('filamentos'); return; }
  const usos = new Map(), data = EH_DATA.test(String(opc.data || '')) ? String(opc.data).slice(0, 10) : hoje();
  S.compras.forEach(c => usos.set(c.fornecedorId, (usos.get(c.fornecedorId) || 0) + 1));
  cadNotaEst = { itens: [], modo: '', forn: '', fornMexeu: false, fornNovo: null, pag: opc.pag === 'boleto' ? 'boleto' : 'pago', venc: EH_DATA.test(String(opc.venc || '')) ? opc.venc : addDias(data, 28),
    data, frete: '', obs: String(opc.obs || ''), det: !!opc.obs || data !== hoje(), vistosC: opc.vistosC || codigosNaTela('compras'), vistosL: opc.vistosL || codigosNaTela('lancamentos'),
    ordemForn: cadPorNome(S.fornecedores).sort((a, b) => (usos.get(b.id) || 0) - (usos.get(a.id) || 0)).map(f => f.id), outra: false, conferido: false, form: null };
  if (byId('fornecedores', opc.forn)) { cadNotaEst.forn = opc.forn; cadNotaEst.fornMexeu = true; }
  lista.forEach(x => cadNotaPor(x.t, x.id, x));
  if (opc.mais && cadNotaCel()) cadNotaEst.modo = 'escolher';
  openForm({
    title: 'Registrar compra', saveLabel: 'Registrar compra', esperaEnter: 500,
    // o total (e o boleto) também no rodapé preso, ao lado do Registrar: com muitos itens, a prévia fica fora da vista
    extra: '<div class="cad-n-rodape" id="cadNotaRodape" aria-live="polite"></div>',
    fields: [{ type: 'html', html: '<div id="cadNotaCorpo" class="cad-n-corpo"></div>' }],
    change: el => cadNotaMudou(el),
    preview: () => cadNotaPrevia(),
    save: () => cadNotaSalvar(),
  });
  cadNotaEst.form = FORM.form;
  FORM.form.classList.add('cad-nota');
  tocarSeleciona(FORM.form);
  manterCursorNoCampo(FORM.form);
  cadNotaPintar(true);
  FORM.sujo = cadNotaEst.itens.length > 0;
}
/* As linhas: o nome (e, na prévia, o estoque e o preço médio de antes e de depois), o peso em botões (500 g, 1 kg, 2 kg, o da última e
   outro) ou a quantidade, e o valor pago, com de onde ele veio ("igual à última"). */
const cadNotaOrigem = it => {
  const u = it.u, quando = u ? dataCurta(u.data) : '';
  // insumo sem valor pago (como na Repor de um item): o custo médio não muda e nada entra no Financeiro, nem no boleto
  const semValor = it.t === 'ins' && cadNotaValor(it) === null ? 'sem valor pago: o custo médio não muda e nada entra no Financeiro' : '';
  if (!u) return it.t === 'fil' ? 'primeira compra deste filamento' : semValor;
  if (it.fora && !it.mexeu) return `<span class="aviso">a última (${brl(u.valor)}, ${quando}) ficou fora do comum: digite o valor</span>`;
  if (it.mexeu) return [semValor, `última: ${brl(u.valor)} (${quando})`].filter(Boolean).join(' · ');
  return it.uq > 0 && it.q !== it.uq ? `pelo preço da última (${quando})` : `igual à última (${quando})`;
};
function cadNotaLinhaHTML(it, k) {
  const r = byId(cadColDe(it.t), it.id), fil = it.t === 'fil';
  if (!r) return '';
  const m = situacaoMaterial(it.t, r), pesos = [...new Set([500, 1000, 2000, ...(it.uq > 0 && fil ? [it.uq] : [])])].sort((a, b) => a - b);
  const qtd = fil
    ? `<div class="cad-n-peso"><span class="rotulo">Peso</span><div class="cad-seg" role="group" aria-label="Peso de ${esc(r.nome)}">${pesos.map(p => `<button type="button" class="${!it.outro && it.q === p ? 'on' : ''}" aria-pressed="${!it.outro && it.q === p}" data-k="${k}" data-g="${p}" data-i="p${k}-${p}" onclick="cadNotaPeso(this)">${gramas(p)}</button>`).join('')}` +
      `<button type="button" class="${it.outro ? 'on' : ''}" aria-pressed="${it.outro}" data-k="${k}" data-g="0" data-i="p${k}-0" onclick="cadNotaPeso(this)">outro</button></div>${it.outro
        ? `<input id="cadNQ${k}" class="cad-n-outro" type="text" inputmode="decimal" autocomplete="off" data-num="1" data-k="${k}" data-campo="q" aria-label="Peso de ${esc(r.nome)}, em gramas" placeholder="Peso em gramas" value="${esc(paraCampo(it.q))}">` : ''}</div>`
    : `<div class="cad-n-qtd"><label for="cadNQ${k}">Quantidade (${esc(r.unidade || 'un')})</label><input id="cadNQ${k}" type="text" inputmode="decimal" autocomplete="off" data-num="1" data-k="${k}" data-campo="q" aria-label="Quantidade de ${esc(r.nome)} (${esc(r.unidade || 'un')})" value="${esc(paraCampo(it.q))}"></div>`;
  return `<div class="cad-n-it" data-k="${k}"><div class="cad-n-nome"><span>${cadPontoMat(m)}<b>${esc(r.nome)}</b></span><small id="cadNI${k}"></small></div>${qtd}
    <div class="cad-n-valor"><label for="cadNV${k}">Paguei (R$)</label><input id="cadNV${k}" type="text" inputmode="decimal" autocomplete="off" data-num="1" data-k="${k}" data-campo="v" aria-label="Paguei por ${esc(r.nome)} (R$)"${!it.mexeu && it.u && !it.fora && it.vTxt ? ' class="cad-igual"' : ''} value="${esc(it.vTxt)}"><span class="cad-n-origem" id="cadNO${k}">${cadNotaOrigem(it)}</span></div>
    <button type="button" class="x cad-n-tira" data-k="${k}" data-i="tira-${k}" aria-label="Tirar ${esc(r.nome)} da nota" onclick="cadNotaTira(this.dataset.k)">✕</button></div>`;
}
/* Computador: os materiais ao lado, do que acaba primeiro para o resto (um clique põe ou tira da nota). Os botões "+ os N que estão
   acabando" e "+ filamento novo" ficam sempre no mesmo lugar (antes eles sumiam no meio da lista ao pôr um item, e a lista pulava
   embaixo do mouse); a lista é desenhada uma vez, e depois só a marca e os números mudam (cadNotaListaNoLugar). */
const cadNotaMats = () => { const { todos } = materiaisParaComprar(); return [...todos.filter(m => m.t === 'fil'), ...todos.filter(m => m.t === 'ins')]; };
const cadNotaMatHTML = m => `${cadPontoMat(m)}<span class="espaco">${esc(m.nome)}</span><b class="num">${esc(cadQtdTxt(m, m.tem))}</b>`;
/* Os que estão acabando e ainda não estão na nota (o "+ os N"). */
const cadNotaUrgFora = mats => { const dentro = new Set(cadNotaEst.itens.map(i => i.t + ':' + i.id)); return mats.filter(m => m.t === 'fil' && m.nivel !== 'ok' && !dentro.has('fil:' + m.id)); };
const cadNotaUrgTxt = n => (n > 1 ? `+ os ${nf(n)} que estão acabando` : n === 1 ? '+ o que está acabando' : 'Já estão todos na nota');
function cadNotaMateriaisHTML() {
  const e = cadNotaEst, dentro = new Set(e.itens.map(i => i.t + ':' + i.id)), mats = cadNotaMats();
  const fils = mats.filter(m => m.t === 'fil'), ins = mats.filter(m => m.t === 'ins'), urg = cadNotaUrgFora(mats).length;
  const bt = m => { const on = dentro.has(m.t + ':' + m.id); return `<button type="button" class="cad-n-mat n-${m.nivel}${on ? ' on' : ''}" data-t="${m.t}" data-id="${esc(m.id)}" data-i="${m.t}" aria-pressed="${on}" onclick="cadNotaMarcar(this.dataset.t, this.dataset.id)">${cadNotaMatHTML(m)}</button>`; };
  // "+ os N" existe quando há 2 ou mais acabando (contando os que já estão na nota): ele não some nem aparece ao pôr ou tirar um item
  const gF = `<div class="cad-n-grupo">Filamentos</div>${fils.filter(m => m.nivel !== 'ok').length > 1 ? `<button type="button" class="cad-n-mat cad-n-todos cad-n-urg" data-i="urg"${urg ? '' : ' disabled'} onclick="cadNotaUrgentes()"><span class="espaco">${cadNotaUrgTxt(urg)}</span></button>` : ''}${fils.map(bt).join('')}` +
    '<button type="button" class="cad-n-mat cad-n-todos" data-i="fil-novo" onclick="cadNotaFilamentoNovo()"><span class="espaco">+ filamento novo</span></button>';
  return `<div class="cad-n-mats"><input id="cadNotaQ" type="search" autocomplete="off" aria-label="O que chegou?" placeholder="O que chegou?" oninput="event.stopPropagation(); cadNotaBusca()" onkeydown="cadNotaTeclaBusca(event)">` +
    `<div class="cad-n-mats-l" data-pal>${gF}${ins.length ? `<div class="cad-n-grupo">Insumos</div>${ins.map(bt).join('')}` : ''}</div></div>`;
}
/* A lista ao lado fica parada embaixo do mouse: só a marca (✓), os números e o "+ os N" mudam. Devolve false quando a lista é outra (o
   outro aparelho cadastrou ou excluiu um material): aí ela é desenhada de novo. Redesenhar a lista a cada clique fazia ela pular e a
   trava do toque repetido barrar o clique seguinte, no vizinho. */
function cadNotaListaNoLugar(duo) {
  const l = $('.cad-n-mats-l', duo), mats = cadNotaMats(), bts = l ? $$('button.cad-n-mat[data-id]', l) : [];
  if (!l || bts.length !== mats.length || bts.some((b, i) => b.dataset.t !== mats[i].t || b.dataset.id !== mats[i].id)) return false;
  const dentro = new Set(cadNotaEst.itens.map(i => i.t + ':' + i.id)), urg = $('.cad-n-urg', l), fora = cadNotaUrgFora(mats).length;
  bts.forEach((b, i) => {
    const m = mats[i], on = dentro.has(m.t + ':' + m.id), cls = `cad-n-mat n-${m.nivel}${on ? ' on' : ''}`, h = cadNotaMatHTML(m);
    if (b.className !== cls) b.className = cls;
    b.setAttribute('aria-pressed', String(on));
    if (b.innerHTML !== h) b.innerHTML = h;
  });
  if (urg) { urg.disabled = !fora; $('.espaco', urg).textContent = cadNotaUrgTxt(fora); }
  return true;
}
/* Celular: escolher em fichas (um toque abre a nota com o item; em "veio mais alguma coisa", marca vários: aí só a marca muda). */
function cadNotaPaletaHTML() {
  const e = cadNotaEst, marcar = e.modo === 'escolher', dentro = new Set(e.itens.map(i => i.t + ':' + i.id));
  if (e.itens.length && !marcar) return '<button type="button" class="cad-ficha fraca cad-n-maiscoisa" onclick="cadNotaEscolher()">+ Veio mais alguma coisa na mesma nota</button>';
  const { todos } = materiaisParaComprar(), fils = todos.filter(m => m.t === 'fil'), ins = todos.filter(m => m.t === 'ins');
  const ficha = m => { const on = marcar && dentro.has(m.t + ':' + m.id); return `<button type="button" class="cad-n-ficha n-${m.nivel}${on ? ' on' : ''}" data-t="${m.t}" data-id="${esc(m.id)}" data-i="${m.t}"${marcar ? ` aria-pressed="${on}"` : ''} onclick="${marcar ? 'cadNotaMarcar' : 'cadNotaAdd'}(this.dataset.t, this.dataset.id)">${cadPontoMat(m)}<span>${esc(m.nome)} <small>${esc(cadQtdTxt(m, m.tem))}</small></span></button>`; };
  return `<div class="cad-n-pal" data-modo="${marcar ? 'escolher' : ''}"><label for="cadNotaQ">${marcar ? 'Marque tudo o que chegou' : 'O que chegou?'}</label><input id="cadNotaQ" type="search" autocomplete="off" placeholder="Toque abaixo ou escreva o nome" oninput="event.stopPropagation(); cadNotaBusca()" onkeydown="cadNotaTeclaBusca(event)">` +
    `<div class="rotulo">Filamentos</div><div class="cad-n-fichas" data-pal>${fils.map(ficha).join('')}${marcar ? '' : '<button type="button" class="cad-n-ficha fraca" onclick="cadNotaFilamentoNovo()">+ filamento novo</button>'}</div>` +
    (ins.length ? `<div class="rotulo">Insumos</div><div class="cad-n-fichas" data-pal>${ins.map(ficha).join('')}</div>` : '') + '</div>';
}
/* Embaixo das linhas: o fornecedor (com rolo na nota), Já pago ou Boleto, e a data, o frete e a observação. */
function cadNotaPeHTML() {
  const e = cadNotaEst, temFil = e.itens.some(i => i.t === 'fil');
  const forn = !temFil ? '' : `<div class="cad-n-forn"><div class="rotulo">Fornecedor</div><div class="cad-fichas">${e.ordemForn.map(id => byId('fornecedores', id)).filter(Boolean).map(f => { const on = e.forn === f.id && e.fornNovo === null;
    return `<button type="button" class="cad-ficha${on ? ' on' : ''}" aria-pressed="${on}" data-id="${esc(f.id)}" data-i="fo" onclick="cadNotaForn(this.dataset.id)">${esc(f.nome)}</button>`; }).join('')}${e.fornNovo === null
    ? '<button type="button" class="cad-ficha fraca" data-i="fo-novo" onclick="cadNotaFornNovo()">+ novo</button>' : `<input id="cadNotaFornNovo" class="cad-n-fornnovo" autocomplete="off" aria-label="Nome do fornecedor novo" placeholder="Nome do fornecedor novo" value="${esc(e.fornNovo)}">`}</div></div>`;
  const det = e.det ? `<div class="cad-n-det"><div><label for="cadNotaData">Data da compra</label><input id="cadNotaData" name="data" type="date" min="2000-01-01" max="2099-12-31" value="${esc(e.data)}"></div>` +
    `<div><label for="cadNotaFrete">Frete da nota (R$)</label><input id="cadNotaFrete" name="frete" type="text" inputmode="decimal" autocomplete="off" data-num="1" value="${esc(e.frete)}"></div>` +
    `<div><label for="cadNotaObs">Observação</label><input id="cadNotaObs" name="obs" autocomplete="off" value="${esc(e.obs)}"></div></div>`
    : `<button type="button" class="cad-n-mais" onclick="cadNotaDetalhes()">Data: <b>${e.data === hoje() ? 'hoje' : esc(dataBR(e.data))}</b> · frete e observação <u>mudar</u></button>`;
  return `<div class="cad-n-pe">${forn}${cadPagHTML(e.pag, e.venc, e.data)}${det}</div>`;
}
/* Desenha a janela de novo a partir do que está guardado (o que foi digitado fica em cadNotaEst). A lista ao lado (no celular, as
   fichas de "veio mais alguma coisa") fica parada: só a marca e os números mudam. O cursor fica onde estava (trocarHTML). foco: só ao
   abrir; no computador, o cursor vai para o valor da primeira linha (selecionado) ou para a busca. No celular o teclado não abre
   sozinho. */
function cadNotaPintar(foco) {
  const e = cadNotaEst, box = $('#cadNotaCorpo');
  if (!e || !box || !FORM || FORM.form !== e.form) return;
  const n = e.itens.length, cel = cadNotaCel(), escolhendo = cel && (!n || e.modo === 'escolher');
  const lista = $('.cad-n-mats-l', box), rol = lista ? lista.scrollTop : 0, busca = ($('#cadNotaQ', box) || {}).value || '';
  const itens = n ? `<div class="cad-n-itens">${cel ? '' : '<div class="cad-n-cab" aria-hidden="true"><span>O que chegou</span><span>Peso ou quantidade</span><span>Paguei (R$)</span><span></span></div>'}${e.itens.map(cadNotaLinhaHTML).join('')}</div>` : '';
  let tudo = true;
  if (!cel) {
    const dir = (n ? itens + cadNotaPeHTML() : '<div class="empty cad-n-vazio">Escolha ao lado o que chegou.<br>O peso, o valor e o fornecedor vêm da última compra de cada um.</div>') + '<div id="cadNotaPrevia"></div>';
    const duo = $('.cad-n-duo', box);
    if (duo && cadNotaListaNoLugar(duo)) { trocarHTML($('.cad-n-dir', duo), dir); tudo = false; }
    else {
      trocarHTML(box, `<div class="cad-n-duo">${cadNotaMateriaisHTML()}<div class="cad-n-dir">${dir}</div></div>`);
      const l = $('.cad-n-mats-l', box);
      if (l) l.scrollTop = rol;
    }
  } else if (escolhendo && e.modo === 'escolher' && cadNotaFichasNoLugar(box)) tudo = false;
  else trocarHTML(box, escolhendo ? cadNotaPaletaHTML() : itens + cadNotaPaletaHTML() + cadNotaPeHTML());
  FORM.form.classList.toggle('cad-n-larga', !cel);
  const bt = $('button[type=submit]', FORM.form), soIns = n > 0 && e.itens.every(i => i.t === 'ins');
  if (bt) { bt.disabled = !n; bt.textContent = cel && e.modo === 'escolher' ? `Continuar (${nf(n)})` : soIns ? 'Registrar reposição' : 'Registrar compra'; }
  const q = $('#cadNotaQ', box);
  if (tudo && busca && q) { q.value = busca; cadNotaBusca(); }
  FORM.atualizar();
  if (foco && !('ontouchstart' in window)) { const el = n ? $('#cadNV0', box) : q; if (el) { el.focus(); if (el.select) el.select(); } }
}
/* Celular, "veio mais alguma coisa": as fichas ficam paradas embaixo do dedo, só a marca muda (o toque seguinte, num vizinho, vale). */
function cadNotaFichasNoLugar(box) {
  const pal = $('.cad-n-pal', box);
  if (!pal || pal.dataset.modo !== 'escolher') return false;
  const dentro = new Set(cadNotaEst.itens.map(i => i.t + ':' + i.id));
  $$('button.cad-n-ficha[data-id]', pal).forEach(b => { const on = dentro.has(b.dataset.t + ':' + b.dataset.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  return true;
}
function cadNotaBusca() {
  const q = $('#cadNotaQ'), t = cadPalavras(q ? q.value : '');
  $$('#cadNotaCorpo [data-pal] button[data-id]').forEach(b => { b.hidden = !!t.length && !t.every(p => cadNorm(b.textContent).includes(p)); });
  $$('#cadNotaCorpo [data-pal] .cad-n-grupo, #cadNotaCorpo [data-pal] .cad-n-todos, #cadNotaCorpo [data-pal] .fraca').forEach(b => { b.hidden = !!t.length; });
}
/* Enter na busca: o primeiro que aparece e ainda não está na nota entra nela (o Enter nunca tira um item: tirar é no clique ou no ✕).
   Sem nada escrito, ou com todos os achados já na nota, o cursor vai para o valor da linha (a primeira, ou a do primeiro achado). */
function cadNotaTeclaBusca(ev) {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  if (ev.repeat) return;
  const q = $('#cadNotaQ'), e = cadNotaEst;
  if (!q || !q.value.trim()) { const v = $('#cadNV0'); if (v) { v.focus(); v.select(); } return; }
  const achados = $$('#cadNotaCorpo [data-pal] button[data-id]').filter(x => !x.hidden), naNota = b => !!e && e.itens.some(i => i.t === b.dataset.t && i.id === b.dataset.id);
  const b = achados.find(x => !naNota(x));
  if (!b) {
    const k = achados.length && e ? e.itens.findIndex(i => i.t === achados[0].dataset.t && i.id === achados[0].dataset.id) : -1, v = $('#cadNV' + k);
    if (v) { q.value = ''; cadNotaBusca(); v.focus(); v.select(); }
    return;
  }
  q.value = '';
  b.click();
}
/* Celular: um toque escolhe e abre a nota com o item. */
function cadNotaAdd(t, id) {
  const e = cadNotaEst;
  if (!e || !FORM || FORM.form !== e.form || e.itens.some(i => i.t === t && i.id === id)) return;
  if (!cadNotaPor(t, id)) return;
  FORM.sujo = true;
  cadNotaPintar();
  $('#modal').scrollTop = 0;
}
/* Botão que põe e tira (o item na nota, o fornecedor): o segundo toque no mesmo, logo em seguida (o toque repetido, o clique duplo), não
   desfaz o primeiro. Devolve true quando o toque deve ser ignorado. */
function cadTrocaRepetida(chave) {
  if (cadNotaMarcou.k === chave && Date.now() - cadNotaMarcou.t < 450) return true;
  cadNotaMarcou = { k: chave, t: Date.now() };
  return false;
}
/* Põe ou tira da nota. Dois cliques seguidos no mesmo (o toque repetido, o clique duplo) não põem e tiram na hora. */
function cadNotaMarcar(t, id) {
  const e = cadNotaEst, chave = t + ':' + id;
  if (!e || !FORM || FORM.form !== e.form || cadTrocaRepetida(chave)) return;
  const k = e.itens.findIndex(i => i.t + ':' + i.id === chave);
  if (k >= 0) e.itens.splice(k, 1); else if (!cadNotaPor(t, id)) return;
  FORM.sujo = true;
  cadNotaPintar();
  if (k < 0) cadNotaFocoValor();
}
/* Depois de pôr um item: o cursor vai para o primeiro valor em branco, ou para a busca (dá para continuar escolhendo). Sem rolar a
   janela: a lista ao lado fica parada embaixo do mouse (o valor que está fora da vista fica para quando a pessoa chegar nele; o
   cursor vai para a busca). */
function cadNotaFocoValor() {
  if ('ontouchstart' in window || cadNotaCel()) return;
  const v = $$('#cadNotaCorpo .cad-n-valor input').find(x => !x.value.trim()), q = $('#cadNotaQ'), m = $('#modal'), act = $('#modal form .actions');
  const naVista = el => { const r = el.getBoundingClientRect(), mr = m.getBoundingClientRect(), fundo = Math.min(mr.bottom, act ? act.getBoundingClientRect().top : mr.bottom); return r.top >= mr.top && r.bottom <= fundo; };
  const el = v && naVista(v) ? v : q;
  if (el) { try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); } }
}
function cadNotaUrgentes() {
  const e = cadNotaEst;
  if (!e) return;
  const dentro = new Set(e.itens.map(i => i.t + ':' + i.id));
  materiaisParaComprar().todos.filter(m => m.t === 'fil' && m.nivel !== 'ok' && !dentro.has('fil:' + m.id)).forEach(m => cadNotaPor('fil', m.id));
  FORM.sujo = true;
  cadNotaPintar();
  cadNotaFocoValor();
}
function cadNotaTira(k) {
  const e = cadNotaEst;
  if (!e || !e.itens[Number(k)]) return;
  e.itens.splice(Number(k), 1);
  FORM.sujo = true;
  cadNotaPintar();
}
function cadNotaEscolher() { const e = cadNotaEst; if (!e) return; e.modo = 'escolher'; cadNotaPintar(); $('#modal').scrollTop = 0; }
/* O peso em botões; "outro" abre o campo. Com o valor ainda o que a janela pôs, ele acompanha o peso, pelo preço da última. */
function cadNotaPeso(el) {
  const e = cadNotaEst, k = Number(el.dataset.k), it = e && e.itens[k], g = Number(el.dataset.g);
  if (!it) return;
  if (g > 0) { it.q = g; it.outro = false; } else it.outro = true;
  if (!it.mexeu) it.vTxt = cadNotaAutoTxt(it);
  FORM.sujo = true;
  cadNotaPintar();
  if (!g && !('ontouchstart' in window)) { const x = $('#cadNQ' + k); if (x) { x.focus(); x.select(); } }
}
function cadNotaForn(id) { const e = cadNotaEst; if (!e || cadTrocaRepetida('fo:' + id)) return; e.forn = e.forn === id && e.fornNovo === null ? '' : id; e.fornMexeu = true; e.fornNovo = null; FORM.sujo = true; cadNotaPintar(); }
function cadNotaFornNovo() { const e = cadNotaEst; if (!e) return; e.fornNovo = ''; e.fornMexeu = true; FORM.sujo = true; cadNotaPintar(); const x = $('#cadNotaFornNovo'); if (x) x.focus(); }
function cadNotaDetalhes() { const e = cadNotaEst; if (!e) return; e.det = true; cadNotaPintar(); const x = $('#cadNotaFrete'); if (x && !('ontouchstart' in window)) x.focus(); }
/* "+ filamento novo": troca esta janela pela do filamento novo. Com itens na nota, pergunta antes (eles sairiam sem gravar). */
function cadNotaFilamentoNovo() {
  const e = cadNotaEst, trocar = () => { if (FORM) FORM.sujo = false; fecharModal(); cadNovoFilamento(); };
  if (!e || !e.itens.length) return trocar();
  perguntar('Filamento novo', `Esta nota já tem ${cadPlural(e.itens.length, 'item', 'itens')}. Registre a nota antes: cadastrando o filamento novo agora, ela fecha sem gravar.`, [
    { rotulo: 'Cadastrar o filamento novo', fn: trocar }, { rotulo: 'Voltar à nota', cls: '', foco: true }]);
}
/* O que foi digitado vai para cadNotaEst (a janela é desenhada de novo a partir dele). */
function cadNotaMudou(el) {
  const e = cadNotaEst;
  if (!e || !el) return;
  const it = el.dataset && el.dataset.k !== undefined && el.dataset.campo ? e.itens[Number(el.dataset.k)] : null;
  if (it && el.dataset.campo === 'q') {
    it.q = num(el.value);
    if (!it.mexeu) { it.vTxt = cadNotaAutoTxt(it); const v = $('#cadNV' + el.dataset.k); if (v) { v.value = it.vTxt; validarNumero(v); } }
  } else if (it && el.dataset.campo === 'v') { it.vTxt = el.value; it.mexeu = numTexto(el.value) !== numTexto(cadNotaAutoTxt(it)) || !it.u; }
  else if (el.id === 'cadNotaFornNovo') e.fornNovo = el.value;
  else if (el.name === 'vencimento') e.venc = el.value;
  else if (el.name === 'data') e.data = el.value;
  else if (el.name === 'frete') e.frete = el.value;
  else if (el.name === 'obs') e.obs = el.value;
  e.itens.forEach((x, k) => {
    const o = $('#cadNO' + k), v = $('#cadNV' + k);
    if (o) o.innerHTML = cadNotaOrigem(x);
    if (v) v.classList.toggle('cad-igual', !x.mexeu && !!x.u && !x.fora && v.value.trim() !== '');
  });
}
/* A conta de cada linha, a mesma de registrarCompra e reporInsumo (média com o que já havia, sem contar estoque negativo), com o valor
   da linha mais a parte dela do frete (comFreteDividido: a mesma em qualquer ordem das linhas; os centavos que sobram ficam com a de
   maior valor, desempatada pelo código do material). Duas linhas do mesmo material: a segunda conta com o que a primeira deixou. fora:
   quantas vezes o preço médio (precoForaDoComum), ou null. Insumo sem valor: a conta de sempre (o custo médio não muda). */
function cadNotaConta() {
  const e = cadNotaEst, its = e.itens.filter(i => i.q > 0 && (cadNotaValor(i) !== null || i.t === 'ins') && byId(cadColDe(i.t), i.id));
  const vals = comFreteDividido(its.map(i => Math.max(0, num(cadNotaValor(i)))), e.frete, its.map(i => i.t + ':' + i.id)), est = new Map(), pr = new Map();
  return its.map((it, k) => {
    const r = byId(cadColDe(it.t), it.id), fil = it.t === 'fil', chave = it.t + ':' + it.id, v = vals[k];
    const e0 = est.has(chave) ? est.get(chave) : num(fil ? r.estoqueG : r.estoque), p0 = pr.has(chave) ? pr.get(chave) : num(fil ? r.precoKg : r.custo), base = Math.max(0, e0);
    const p1 = fil ? arred((base / 1000 * p0 + v) / ((base + it.q) / 1000), 2) : v > 0 ? arred((base * p0 + v) / (base + it.q), 4) : p0, e1 = arred(e0 + it.q, fil ? 2 : 3);
    est.set(chave, e1); pr.set(chave, p1);
    const unit = v / (it.q / (fil ? 1000 : 1));
    return { it, r, fil, v, unit, p0, p1, e0, e1, fora: fil || v > 0 ? precoForaDoComum(unit, p0) : null };
  });
}
/* A prévia: em cada linha, o estoque e o preço médio de antes e de depois; embaixo, o total (com o frete repartido), o boleto e os
   avisos (valor fora do comum, peso em gramas, linha sem valor). No computador, ao lado das linhas. */
function cadNotaPrevia() {
  const e = cadNotaEst;
  if (!e || !FORM || FORM.form !== e.form) return '';
  const cel = cadNotaCel(), alvo = cel ? null : $('#cadNotaPrevia'), rodape = $('#cadNotaRodape', e.form);
  let h = '';
  if (rodape) rodape.textContent = '';
  if (e.itens.length && !(cel && e.modo === 'escolher')) {
    const cs = cadNotaConta(), faltam = e.itens.filter(i => i.t === 'fil' && cadNotaValor(i) === null).length, pm = (x, v) => (x.fil ? brl(v) : cadCusto(v));
    e.itens.forEach((it, k) => {
      const el = $('#cadNI' + k), x = cs.find(y => y.it === it), r = byId(cadColDe(it.t), it.id);
      if (!el || !r) return;
      const m = situacaoMaterial(it.t, r);
      el.innerHTML = x ? `${esc(cadQtdTxt(m, x.e0))} → <b>${esc(cadQtdTxt(m, x.e1))}</b> · ${x.fil ? 'média' : 'custo'} ${pm(x, x.p0)} → <b>${pm(x, x.p1)}</b>${x.fora !== null ? ' · <span class="neg">confira o valor</span>' : ''}`
        : `tem ${esc(cadQtdTxt(m, m.tem))}${m.fila ? ' · a fila usa ' + esc(cadQtdTxt(m, m.fila)) : ''}${m.falta ? ` · <span class="neg">faltam ${esc(cadQtdTxt(m, m.falta))}</span>` : ''}`;
    });
    const total = arred(soma(cs, 'v'), 2), kg = soma(cs.filter(x => x.fil), x => x.it.q), fr = Math.max(0, arred(num(e.frete), 2));
    const avisos = cs.filter(x => x.fora !== null).map(x => `<div class="cad-conf" role="alert"><b>Confira o valor.</b> ${esc(x.r.nome)}: ${cadForaTxt(x.fora, x.fil ? brl(x.unit) + ' por kg' : cadCusto(x.unit) + ' por ' + esc(x.r.unidade || 'un'), pm(x, x.p0))}.</div>`).join('') +
      (cs.some(x => x.fil && x.it.q < 50) ? '<p class="aviso txt-sm" style="margin-top:10px">Confira o peso: ele é em gramas (1 kg = 1000).</p>' : '');
    h = avisos + (cs.length ? `<div class="calc cad-n-calc"><div class="tot"><span>Total: ${cadPlural(cs.length, 'item', 'itens')}${kg ? ' · ' + gramas(kg) + ' de filamento' : ''}${fr > 0 ? ` · com ${brl(fr)} de frete repartido` : ''}</span><b>${brl(total)}</b></div>` +
      (e.pag === 'boleto' ? `<div><span>Fica em Contas a pagar</span><b class="aviso">${brl(total)} · vence ${esc(dataCurta(e.venc)) || '—'}</b></div>` : '') + '</div>' : '') +
      (faltam ? `<p class="hint">Falta o valor de ${cadPlural(faltam, 'item', 'itens')}.</p>` : '');
    if (rodape && cs.length) rodape.textContent = `${cadPlural(cs.length, 'item', 'itens')} · ${brl(total)}${e.pag === 'boleto' ? ` · boleto vence ${dataCurta(e.venc) || '—'}` : ''}`;
  }
  if (alvo) { alvo.innerHTML = h; return ''; }
  return h;
}
/* O aviso do que não entrou: o outro aparelho registrou um item desta nota pouco antes (o banco recusou só aquele item, com a linha sem
   valor que ia junto dele; no boleto, a nota inteira). Conta as linhas de cada gravação recusada (g.notaLinhas). */
function cadExplicarNota(total, boleto) {
  return recusas => {
    const gs = [...new Set(recusas.map(x => x.g))], fora = soma(gs, g => (g && g.notaLinhas ? g.notaLinhas : 1)), juntos = gs.flatMap(g => (g && g.notaJuntos) || []);
    const nomes = cadJuntar(recusas.map(x => descricaoRegistro(x.col, x.d))), existe = recusas.every(x => x.motivo === 'existe');
    const porque = existe ? `outro aparelho já tinha registrado ${nomes} pouco antes (nada em dobro${juntos.length ? `; ${cadJuntar(juntos)} ${juntos.length === 1 ? 'ficou' : 'ficaram'} de fora junto` : ''})`
      : `outro aparelho mudou ou excluiu ${nomes} pouco antes`;
    toast(boleto ? `Nada desta compra foi gravado, nem o boleto: ${porque}. Confira em Compras e registre de novo o que faltar.`
      : `${fora >= total ? 'Nada desta compra foi gravado' : `${nf(total - fora)} de ${cadPlural(total, 'item', 'itens')} entraram`}: ${porque}.${existe ? '' : ' Confira e registre de novo, se ainda precisar.'}`, 'bad');
    return true;
  };
}
function cadNotaSalvar() {
  const e = cadNotaEst;
  if (!e || !FORM || FORM.form !== e.form) return false;
  if (e.modo === 'escolher' && cadNotaCel()) { e.modo = ''; cadNotaPintar(); $('#modal').scrollTop = 0; return false; }
  if (!e.itens.length) { toast('Escolha o que chegou.', 'bad'); return false; }
  const sumiu = e.itens.filter(i => !byId(cadColDe(i.t), i.id));
  if (sumiu.length) {                                                   // excluído no outro aparelho com a janela aberta
    e.itens = e.itens.filter(i => !sumiu.includes(i));
    cadNotaPintar();
    toast(`${sumiu.length === 1 ? 'Um item foi excluído' : nf(sumiu.length) + ' itens foram excluídos'} no outro aparelho e ${sumiu.length === 1 ? 'saiu' : 'saíram'} da compra: confira e registre de novo.`, 'bad');
    return false;
  }
  if (e.itens.some(i => !(i.q > 0))) { toast('Confira as quantidades.', 'bad'); return false; }
  const semValor = e.itens.findIndex(i => i.t === 'fil' && cadNotaValor(i) === null);
  if (semValor >= 0) { toast('Informe quanto pagou (0 se foi brinde).', 'bad'); const v = $('#cadNV' + semValor); if (v) v.focus(); return false; }
  if (e.itens.some(i => num(cadNotaValor(i)) < 0) || num(e.frete) < 0) { toast('O valor pago não pode ser negativo.', 'bad'); return false; }
  const data = EH_DATA.test(String(e.data || '')) ? String(e.data).slice(0, 10) : hoje(), cs = cadNotaConta(), total = arred(soma(cs, 'v'), 2), boleto = e.pag === 'boleto';
  if (boleto && !(total > 0)) { toast('No boleto, informe o valor.', 'bad'); return false; }
  if (boleto && !EH_DATA.test(String(e.venc || ''))) { toast('Confira o vencimento do boleto.', 'bad'); return false; }
  // aberta pelo Chegou: o item saiu de A caminho com a janela aberta (o outro aparelho registrou a chegada ou tirou a marca)
  const saidos = e.outra ? [] : e.itens.filter(i => i.em).map(i => cadSaiuDoCaminho(i.t, i.id, i.em)).filter(Boolean);
  if (saidos.length) {
    const outra = saidos.some(s => s.outra);
    perguntar('Confira a chegada', esc(saidos.map(s => s.txt).join(' ')) + (outra ? ' Registrar outra compra?' : ' Registrar a compra assim mesmo?'), [
      { rotulo: outra ? 'Registrar outra' : 'Registrar assim mesmo', fn: () => { e.outra = true; FORM.form.requestSubmit(); } },
      { rotulo: 'Não registrar', cls: '', foco: true, fn: () => { if (FORM) FORM.sujo = false; fecharForm(); } }]);
    return false;
  }
  // o código fixo de cada linha (o contador pula só o que estava na tela ao abrir a janela; quem confirmou "Registrar outra", também o
  // que está agora; duas linhas iguais na mesma nota ganham códigos seguidos): a mesma nota salva nos dois aparelhos entra uma vez só
  const vistosC = new Set(e.outra ? codigosNaTela('compras') : e.vistosC), vistosL = new Set(e.outra ? codigosNaTela('lancamentos') : e.vistosL);
  const cods = cs.map(x => {
    const c = x.fil ? codigoCompra({ filamentoId: x.it.id, data, pesoG: x.it.q, valor: x.v }, vistosC) : x.v > 0 ? codigoReposicao(x.it.id, x.it.q, x.v, data, vistosL) : '';
    if (c) (x.fil ? vistosC : vistosL).add(c);
    return c;
  });
  const ja = cs.filter((x, k) => cods[k] && byId(x.fil ? 'compras' : 'lancamentos', cods[k]));
  if (ja.length) {
    toast(`Outro aparelho já registrou ${cadJuntar(ja.map(x => x.r.nome))} enquanto esta janela estava aberta. Nada foi gravado em dobro: tire ${ja.length === 1 ? 'esse item' : 'esses itens'} e registre o resto.`, 'bad');
    return false;
  }
  // valor fora do comum: pergunta antes, com cada linha (depois de ver que nada entrou ainda: não pergunta à toa)
  const fora = cs.filter(x => x.fora !== null), conferido = e.conferido;
  e.conferido = false;
  if (fora.length && !conferido) {
    const linha = x => `<b>${esc(x.r.nome)}</b> ${x.fora === 0 ? `sem custo (${brl(0)}) faz o preço médio cair (${x.fil ? brl(x.p0) + ' por kg' : cadCusto(x.p0)})` : `a <b>${x.fil ? brl(x.unit) + ' por kg' : cadCusto(x.unit) + ' por ' + esc(x.r.unidade || 'un')}</b> é ${cadVezes(x.fora)} (${x.fil ? brl(x.p0) : cadCusto(x.p0)})`}`;
    perguntar('Confira o valor', fora.map(linha).join('; ') + '. O valor está certo?', [
      { rotulo: 'Registrar assim mesmo', fn: () => { e.conferido = true; FORM.form.requestSubmit(); } },
      { rotulo: 'Corrigir o valor', cls: '', foco: true, fn: () => { const v = $('#cadNV' + e.itens.indexOf(fora[0].it)); if (v) { v.focus(); v.select(); } } }]);
    return false;
  }
  // fornecedor novo (código fixo pelo nome: os dois aparelhos ficam com um só), numa gravação antes da compra
  let forn = e.fornNovo === null && byId('fornecedores', e.forn) ? e.forn : '';
  const nomeNovo = e.fornNovo === null ? '' : String(e.fornNovo).trim();
  if (nomeNovo && cs.some(x => x.fil)) {
    const igual = S.fornecedores.find(f => cadNorm(f.nome).trim() === cadNorm(nomeNovo));
    forn = igual ? igual.id : put('fornecedores', { id: codigoLivre('fornecedores', 'fo-' + (cadNorm(nomeNovo).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x') + '-'), nome: nomeNovo, contato: '', obs: '' }, { seExistir: 'ignorar' }).id;
    novoGrupo();
  }
  // à vista, cada linha entra (ou volta) sozinha, na ordem da nota; a linha sem código (insumo sem valor pago: nada vai para o
  // Financeiro) vai na gravação da linha com código de antes dela (ou da primeira, se vier antes de todas): a mesma nota salva nos dois
  // aparelhos não soma esse estoque duas vezes. No boleto, as linhas e a conta são uma gravação só (entra tudo ou nada)
  const marca = marcaDesfazer(), primeiraComCodigo = cods.findIndex(Boolean), blId = boleto ? codigoBoleto(cods.filter(Boolean).sort()[0]) : '';
  cs.forEach((x, k) => {
    if (!boleto && k && (primeiraComCodigo < 0 || (cods[k] && k !== primeiraComCodigo))) novoGrupo();
    // no boleto, cada compra guarda o código dele (o Corrigir de uma linha acerta o valor do boleto da nota pela diferença)
    if (x.fil) registrarCompra({ id: cods[k], data, filamentoId: x.it.id, fornecedorId: forn, pesoG: x.it.q, valor: x.v, obs: e.obs, ...(blId ? { boleto: blId } : {}) });
    else reporInsumo(byId('insumos', x.it.id), x.it.q, x.v, data, cods[k]);
    if (grupoAtual) {                                                   // as linhas de cada gravação (o aviso do que não entrou conta assim)
      grupoAtual.notaLinhas = (grupoAtual.notaLinhas || 0) + 1;
      if (!cods[k] && !boleto && primeiraComCodigo >= 0) grupoAtual.notaJuntos = [...(grupoAtual.notaJuntos || []), x.r.nome];
    }
    cadFicaNoLugar(x.it.t, x.it.id);
  });
  // o boleto leva o menor código das linhas: não depende da ordem em que elas foram escolhidas (os dois aparelhos chegam à mesma conta)
  if (boleto) cadContaDoBoleto(cods.filter(Boolean).sort()[0], total, e.venc, forn, cs.length === 1 ? cs[0].r.nome : cadPlural(cs.length, 'item', 'itens'), cs.map(x => `${x.r.nome}: ${x.fil ? gramas(x.it.q) : nf(x.it.q, 2) + ' ' + (x.r.unidade || 'un')}`).join('; '));
  const grupos = FILA.filter(g => g.n > marca && g.ops.size), explicar = cadExplicarNota(cs.length, boleto);
  grupos.forEach(g => { g.explicar = explicar; });
  const um = cs.length === 1 ? cs[0] : null;
  // no boleto, a frase do boleto no lugar da do estoque: o aviso fica em 2 linhas no celular (no alto, sem tampar botão). Ele acompanha
  // todas as gravações da nota: se uma delas for recusada, ele some (fica só o aviso do que não entrou). A compra de um rolo só tem
  // Corrigir no aviso, como o Comprei
  if (um && um.fil && cods[0]) cadAvisoCorrigir(`${um.r.nome}: agora tem ${gramas(um.e1)}.` + (boleto ? ` Boleto vence ${dataCurta(e.venc)}.` : ''), cods[0], grupos);
  else {
    const t = toast((um ? `${um.r.nome}: agora tem ${um.fil ? gramas(um.e1) : nf(um.e1, 2) + ' ' + (um.r.unidade || 'un')}.` : `Compra registrada: ${cadPlural(cs.length, 'item', 'itens')}, ${brl(total)}.${boleto ? '' : ' Estoque e preço médio atualizados.'}`) +
      (boleto ? ` Boleto em Contas a pagar, vence ${dataCurta(e.venc)}.` : ''));
    if (t && grupos.length) t._grupos = grupos;
  }
  cadNotaEst = null;
}

/* ---------- O que comprar (Painel e Compras) ----------
   Do mais urgente para o menos (materiaisParaComprar, em calc.js, que conta a fila inteira): "faltam 207 g · tem 165 g", com
   Comprei (filamento) ou Repor (insumo) e Já pedi em cada linha. Embaixo, A caminho: o que alguém já marcou como pedido (quando e
   por quem, mesmo esquecido há dias), com Chegou (a compra já preenchida) e, em Compras, Não veio. Copiar lista monta o texto para
   o WhatsApp e oferece "Marcar tudo como pedido". A linha recém-marcada fica no lugar até trocar de tela (não pula debaixo do dedo),
   com "desfazer". Lista longa: os mais urgentes e "Ver mais". Só o Já pedi (e o Não veio) grava; o resto só lê. Os botões são
   op-acao: esperam 1 s quando a lista mudou pelo outro aparelho (fim de views-operacao.js). */
const cadRecentes = new Map();         // 't:id' -> { em, tela, aviso }: marcado aqui como pedido, nesta visita à tela
const cadColDe = t => (t === 'ins' ? 'insumos' : 'filamentos');
const cadRecente = m => { const r = m.pedido && cadRecentes.get(m.t + ':' + m.id); return !!r && r.tela === paginaAtual() && r.em === m.pedido.em; };
const cadQtdMat = (m, v) => `<span class="nowrap">${m.t === 'fil' ? gramas(v) : nf(v, 2) + ' ' + esc(m.un)}</span>`;
const cadPontoMat = m => (m.t === 'fil' ? cadPonto(m.r.cor) : `<span class="cad-ico">${icone('insumos')}</span>`);
const cadBtnMat = (rotulo, fn, m, cls = 'ghost', em = '') =>
  `<button type="button" class="btn ${cls} sm op-acao" data-t="${m.t}" data-id="${esc(m.id)}"${em ? ` data-em="${esc(em)}"` : ''} onclick="${fn}(this.dataset.t, this.dataset.id${em ? ', this.dataset.em' : ''})">${rotulo}</button>`;
/* Chegou leva a marca do "Já pedi" que a tela mostra: se o item já saiu de A caminho quando o clique chega (o outro aparelho
   registrou a chegada e esta tela ainda não redesenhou), pergunta antes de abrir a compra. */
const cadBtnChegouMat = m => cadBtnMat('Chegou', 'cadComprei', m, 'ghost', m.pedido ? m.pedido.em : '');
/* Acertar na linha (Peças prontas): à vista no computador e no cartão do celular, onde o próprio número do estoque também abre o
   Acertar. Espera 1 s quando o outro aparelho mudou a lista (op-acao). */
const cadBtnAcertar = (t, id) => `<button type="button" class="btn ghost sm cad-acertar op-acao" data-t="${t}" data-id="${esc(id)}" onclick="cadAcertar(this.dataset.t, this.dataset.id)">Acertar</button>`;
/* "pedido hoje por Ana", "pedido há 2 dias por você" (HTML). Esquecido há uma semana ou mais: em amarelo. */
function cadPedidoTxt(p) {
  const em = String((p && p.em) || ''), dia = /T/.test(em) ? (isFinite(Date.parse(em)) ? dataLocal(new Date(em)) : '') : em.slice(0, 10);
  const d = EH_DATA.test(dia) ? Math.round((Date.parse(hoje() + 'T12:00:00') - Date.parse(dia + 'T12:00:00')) / 864e5) : NaN;
  const quando = !isFinite(d) ? '' : d <= 0 ? ' hoje' : d === 1 ? ' ontem' : ' há ' + d + ' dias';
  return `<span${d >= 7 ? ' class="aviso"' : ''}>pedido${quando}${p && p.por ? ' por ' + esc(p.por) : ''}</span>`;
}
/* A última compra (reposição) do material, para a lista de Compras. */
function cadUltimaTxt(m) {
  if (m.t === 'fil') { const u = ultimaCompra(m.id), fo = u && byId('fornecedores', u.fornecedorId); return u ? `última: ${brl(u.valor)}${fo ? ' na ' + esc(fo.nome) : ''} (${dataCurta(u.data)})` : ''; }
  const u = ultimaReposicao(m.r);
  return u ? `última: ${nf(u.qtd, 2)} ${esc(m.un)} por ${brl(u.valor)} (${dataCurta(u.data)})` : '';
}
/* O que diz a linha. completo (em Compras): também o que a fila usa e a última compra. */
function cadSubComprar(m, completo) {
  const q = v => cadQtdMat(m, v), limite = m.t === 'fil' ? 'aviso em ' + gramas(m.minimo) : m.minimo > 0 ? 'mínimo ' + nf(m.minimo, 2) : '';
  const usa = m.fila > 0 ? 'a fila usa ' + q(m.fila) : '';
  // no Painel, frase curta: o insumo mostra o mínimo; o filamento, o que a fila usa (ou, sem fila, onde o aviso começa)
  const curto = m.t === 'ins' && limite ? limite : usa || limite;
  const partes = m.nivel === 'falta' ? [`<span class="neg">faltam ${q(m.falta)}</span>`, 'tem ' + q(m.tem), completo ? usa : '']
    : m.nivel === 'acabou' ? ['<span class="neg">acabou</span>', limite]
      : m.nivel === 'acabando' ? [`<span class="aviso">tem ${q(m.tem)}</span>`, ...(completo ? [limite, usa] : [curto])]
        : [`<span class="info">vão sobrar ${q(m.sobra)}</span>`, 'tem ' + q(m.tem), completo ? usa : ''];
  if (completo) partes.push(cadUltimaTxt(m));
  return partes.filter(Boolean).join(' · ');
}
/* A linha recém-marcada: "pedido hoje por você", com Chegou e "desfazer" à direita, no lugar de Comprei e Já pedi (logo depois de
   uma ação, o aviso do computador fica no canto de baixo à esquerda: os botões da linha, à direita, nunca ficam embaixo dele). */
function cadLinhaComprar(m, completo) {
  const marcado = cadRecente(m), tom = marcado ? 'info' : m.nivel === 'falta' || m.nivel === 'acabou' ? 'bad' : m.nivel === 'acabando' ? 'warn' : 'info';
  const sub = marcado ? cadPedidoTxt(m.pedido) : cadSubComprar(m, completo);
  const bts = marcado ? cadBtnChegouMat(m) + cadBtnMat('desfazer', 'cadDesmarcar', m, 'ghost cad-fraco cad-desf')
    : cadBtnMat(m.t === 'fil' ? 'Comprei' : 'Repor', 'cadComprei', m) + cadBtnMat('Já pedi', 'cadPedi', m, 'ghost cad-fraco');
  return `<li class="${tom}"><div class="op-t"><b>${cadPontoMat(m)}${esc(m.nome)}</b><small>${sub}</small></div><div class="cad-bts">${bts}</div></li>`;
}
function cadLinhaCaminho(m, completo) {
  const sub = [cadPedidoTxt(m.pedido), 'tem ' + cadQtdMat(m, m.tem), m.falta ? `<span class="neg">faltam ${cadQtdMat(m, m.falta)}</span>` : ''].filter(Boolean).join(' · ');
  return `<li class="info"><div class="op-t"><b>${cadPontoMat(m)}${esc(m.nome)}</b><small>${sub}</small></div><div class="cad-bts">${cadBtnChegouMat(m)}${completo ? cadBtnMat('Não veio', 'cadNaoVeio', m, 'ghost cad-fraco') : ''}</div></li>`;
}
/* onde: 'painel' (no lugar da lista Material acabando da versão 18: #op-material, aonde o 3º ícone do celular leva) ou 'compras'
   (a lista completa, com o que a fila usa, a última compra e Não veio). No Painel, A caminho também mostra os primeiros e "Ver
   mais". "Tem material para a fila inteira" (com o visto) só quando nada falta, nem o que está a caminho; com tudo já pedido, a
   lista diz que falta chegar. */
function cadListaComprar(onde) {
  const completo = onde === 'compras', { todos, caminho: pedidos } = materiaisParaComprar();
  const comprar = todos.filter(m => (m.nivel !== 'ok' && !m.pedido) || cadRecente(m)), caminho = pedidos.filter(m => !cadRecente(m));
  const base = completo ? (opNoCelular() ? 6 : 10) : opNoCelular() ? 4 : 5, lim = comprar.length === base + 1 ? comprar.length : base;
  const max = opListaAberta.comprar ? comprar.length : lim, n = comprar.filter(m => !m.pedido).length;
  const graves = comprar.some(m => !m.pedido && (m.nivel === 'falta' || m.nivel === 'acabou'));
  const mais = cls => (comprar.length > lim ? `<button type="button" class="${cls}" onclick="opAlternarLista('comprar')">${opListaAberta.comprar ? 'Mostrar menos' : 'Ver mais ' + nf(comprar.length - lim)}</button>` : '');
  const baseC = opNoCelular() ? 4 : 5, limC = completo || caminho.length <= baseC + 1 ? caminho.length : baseC, maxC = opListaAberta.caminho ? caminho.length : limC;
  const maisC = cls => (caminho.length > limC ? `<button type="button" class="${cls}" onclick="opAlternarLista('caminho')">${opListaAberta.caminho ? 'Mostrar menos' : 'Ver mais ' + nf(caminho.length - limC)}</button>` : '');
  const copiar = n ? '<button type="button" class="link txt-sm cad-copiar" onclick="cadCopiarLista()">Copiar lista</button>' : '';
  const certo = caminho.some(m => m.nivel !== 'ok') ? '<div class="op-certo cad-espera"><span>Tudo já foi pedido. Falta chegar o que está em A caminho.</span></div>'
    : `<div class="op-certo">${opSvg('ok')}<span>Nada para comprar: tem material para a fila inteira.</span></div>`;
  const chegouTudo = caminho.length > 1 ? '<button type="button" class="btn ghost sm op-acao" onclick="cadChegouTudo()">Chegou tudo</button>' : '';
  const corpo = (comprar.length ? `<ul class="op-lista">${comprar.slice(0, max).map(m => cadLinhaComprar(m, completo)).join('')}</ul>${mais('op-mais')}` : certo) +
    (caminho.length ? `<div class="cad-grupo"><span>A caminho</span>${maisC('op-mais-topo') || chegouTudo ? `<div class="cad-grupo-dir">${maisC('op-mais-topo')}${chegouTudo}</div>` : ''}</div><ul class="op-lista">${caminho.slice(0, maxC).map(m => cadLinhaCaminho(m, completo)).join('')}</ul>${maisC('op-mais')}` : '');
  const dir = copiar + mais('op-mais-topo');
  return `<section class="panel op-bloco cad-comprar" id="${completo ? 'cad-comprar' : 'op-material'}"><div class="panel-head"><h2>O que comprar${n ? ` <small class="${graves ? 'neg' : ''}">${nf(n)}</small>` : ''}</h2>${dir ? `<div class="op-dir">${dir}</div>` : ''}</div>${corpo}</section>`;
}
/* Comprei, Repor e Chegou: a janela de sempre, já preenchida com a última compra (reposição). em: o Chegou, com a marca do "Já
   pedi" que a tela mostrava. Se o item já saiu de A caminho (o outro aparelho registrou a chegada e esta tela ainda não tinha
   redesenhado: o mouse parado em cima do botão segura o redesenho), pergunta antes, com o cursor em "Não registrar". */
function cadComprei(t, id, em) {
  if (!byId(cadColDe(t), id)) return opRenderDaqui();
  cadFicaNoLugar(t, id);                        // em Filamentos e Insumos, a linha fica no lugar depois de registrar
  const abrir = opc => (t === 'ins' ? cadReporInsumo(id, opc) : cadNovaCompra(id, opc));
  const saiu = em ? cadSaiuDoCaminho(t, id, em) : null;
  if (!saiu) return abrir(em ? { em } : {});
  opRenderDaqui();
  perguntar('Confira a chegada', esc(saiu.txt) + (saiu.outra ? ' Registrar outra compra?' : ' Registrar a compra assim mesmo?'), [
    { rotulo: saiu.outra ? 'Registrar outra' : 'Registrar assim mesmo', fn: () => abrir({}) },
    { rotulo: 'Não registrar', cls: '', foco: true },
  ]);
}
/* O banco não aceitou tirar a marca do "Já pedi" (Desfazer, Não veio): ela mudou no outro aparelho e o aviso ainda não tinha chegado
   aqui (o banco confere o número da marca). O aviso conta como ficou. total: quantas o mesmo toque tirou (o Desfazer do Marcar
   tudo); desfazer: foi um Desfazer. */
function cadExplicarTirar(desfazer, total = 1) {
  return recusas => {
    if (recusas.some(x => x.motivo !== 'mudou')) return false;                    // excluído no outro aparelho: o aviso de sempre
    const nomes = cadJuntar(recusas.map(x => (x.d && x.d.nome) || '?')), varios = recusas.length > 1, ok = total - recusas.length;
    const comMarca = recusas.filter(x => x.d && x.d.pedidoEm), quem = cadJuntar([...new Set(comMarca.map(x => x.d.pedidoPor || 'outra pessoa'))]);
    const como = comMarca.length === recusas.length ? `${nomes} continua${varios ? 'm' : ''} a caminho: ${quem} marcou como pedido pouco antes.`
      : `${nomes} já tinha${varios ? 'm' : ''} saído de A caminho no outro aparelho.`;
    const feito = ok > 0 ? `Desfeito: ${ok === 1 ? '1 item voltou' : nf(ok) + ' itens voltaram'} para a lista do que comprar. ` : '';
    toast(feito + como + (desfazer && ok <= 0 ? ' Nada foi desfeito.' : ''), 'warn');
    return true;
  };
}
const cadGrupoAgora = () => (grupoAtual && grupoAtual.ops.size ? grupoAtual : null);
/* Já pedi: 1 toque marca que foi pedido, por quem e quando (marcarPedido, em calc.js). A linha fica no lugar, com "desfazer",
   até trocar de tela; o aviso tem Desfazer por 8 s. */
function cadPedi(t, id) {
  const col = cadColDe(t), r = byId(col, id);
  if (!r) return opRenderDaqui();
  if (r.pedidoEm) { opRenderDaqui(); return toast(`${r.nome} já estava marcado como pedido.`); }
  const marca = marcaDesfazer(), em = marcarPedido(col, id, quemUsa());
  const aviso = avisoDesfazer(`Marcado como pedido: ${r.nome}.`, marca, () => cadDesmarcar(t, id, em));
  cadRecentes.set(t + ':' + id, { em, tela: paginaAtual(), aviso });
  opRenderDaqui();
}
/* Desfaz o Já pedi daqui: só se a marca ainda for a que este aparelho pôs (aqui e no banco: tirarPedido, em calc.js). */
function cadDesmarcar(t, id, em) {
  const col = cadColDe(t), r = byId(col, id), rec = cadRecentes.get(t + ':' + id), meu = em || (rec && rec.em);
  if (rec && rec.aviso && rec.aviso.isConnected && rec.aviso._sair) rec.aviso._sair();
  if (!r || !meu || r.pedidoEm !== meu) { opRenderDaqui(); return toast('Isto já mudou depois. Nada foi desfeito.', 'bad'); }
  tirarPedido(col, id, meu);
  const g = cadGrupoAgora();
  if (g) g.explicar = cadExplicarTirar(true);
  cadRecentes.delete(t + ':' + id);
  opRenderDaqui();
  toast(`Desfeito: ${r.nome} voltou para a lista do que comprar.`);
}
/* Não veio (Compras, em A caminho): tira a marca esquecida (só se no banco ela ainda for essa), com Desfazer. O Desfazer não
   devolve a marca se a compra (reposição) do item entrou depois, ou se o estoque mudou: aqui (o que já chegou) e no banco (o que o
   outro aparelho gravou e ainda não chegou aqui). */
function cadNaoVeio(t, id) {
  const col = cadColDe(t), r = byId(col, id);
  if (!r || !r.pedidoEm) return opRenderDaqui();
  const campo = t === 'ins' ? 'estoque' : 'estoqueG', ultimaDe = x => { const u = t === 'ins' ? ultimaReposicao(x) : ultimaCompra(id); return u ? u.id : ''; };
  const antes = { em: r.pedidoEm, por: r.pedidoPor || '', n: r.pedidoN, est: num(r[campo]), u: ultimaDe(r) }, marca = marcaDesfazer();
  tirarPedido(col, id, antes.em);
  const g = cadGrupoAgora();
  if (g) g.explicar = cadExplicarTirar(false);
  opRenderDaqui();
  avisoDesfazer(`${r.nome} voltou para a lista do que comprar.`, marca, () => {
    const b = byId(col, id);
    if (!b || b.pedidoEm || ultimaDe(b) !== antes.u || num(b[campo]) !== antes.est) return opJaMudou();
    b.pedidoEm = antes.em; b.pedidoPor = antes.por;
    if (typeof antes.n === 'number') b.pedidoN = antes.n;
    put(col, b, { confere: { pedidoN: null, [campo]: antes.est } });
    const gv = cadGrupoAgora();
    if (gv) gv.explicar = recusas => { if (recusas.some(x => x.motivo !== 'mudou')) return false; toast(`Isto já mudou no outro aparelho: ${b.nome} não voltou para A caminho.`, 'warn'); return true; };
    opRenderDaqui();
    toast(`Desfeito: ${b.nome} voltou para A caminho.`);
  });
}
/* Copiar lista: o texto para colar no WhatsApp do sócio ou do fornecedor (o que comprar, com a quantidade sugerida e a última
   compra). Depois oferece "Marcar tudo como pedido". */
function cadTextoLista(lista) {
  const linha = m => {
    const s = sugestaoCompra(m), fo = m.t === 'fil' && s.u ? byId('fornecedores', s.u.fornecedorId) : null;
    return `• ${m.nome}: ${m.t === 'fil' ? gramas(s.q) : nf(s.q, 2) + ' ' + m.un}${s.u ? ` (última: ${brl(s.u.valor)}${fo ? ', ' + fo.nome : ''})` : ''}`;
  };
  const fs = lista.filter(m => m.t === 'fil'), is = lista.filter(m => m.t === 'ins');
  return [`Lista de compras — ${S.perfil.empresa || 'Nexos'} (${dataBR(hoje())})`, fs.length ? 'Filamento\n' + fs.map(linha).join('\n') : '',
    is.length ? 'Insumos\n' + is.map(linha).join('\n') : ''].filter(Boolean).join('\n\n');
}
async function cadCopiarLista() {
  const lista = materiaisParaComprar().comprar.slice();
  if (!lista.length) return toast('Nada para comprar agora.');
  const txt = cadTextoLista(lista);
  if (!(await copiarTexto(txt, false))) return cadMostrarLista(txt);
  toast('Lista copiada. Cole no WhatsApp.', '', { rotulo: 'Marcar tudo como pedido', grupos: [], fn: () => cadMarcarTudo(lista) });
}
/* Sem área de transferência (navegador antigo ou bloqueado): o texto numa janela, para copiar à mão. */
function cadMostrarLista(txt) {
  abrirModal(`<p class="muted" style="margin-bottom:12px">Não deu para copiar sozinho. Copie o texto abaixo e cole no WhatsApp.</p>
    <textarea id="cadListaTxt" readonly rows="10" aria-label="Lista de compras">${esc(txt)}</textarea>
    <div class="actions"><button type="button" class="btn ghost" onclick="fecharModal()">Fechar</button><button type="button" class="btn" onclick="copiarTexto($('#cadListaTxt').value)">Copiar texto</button></div>`, { title: 'Lista de compras' });
}
/* Marcar tudo como pedido: cada marca numa gravação (um item que o outro aparelho excluiu fica de fora sozinho; os outros
   entram, e o aviso conta os dois). O Desfazer também tira uma de cada vez, cada uma só se ainda for a deste aparelho. */
function cadMarcarTudo(lista) {
  const marca = marcaDesfazer(), quem = quemUsa(), feitos = [];
  lista.forEach(m => { novoGrupo(); const em = marcarPedido(cadColDe(m.t), m.id, quem); if (em) feitos.push({ t: m.t, id: m.id, em }); });
  if (!feitos.length) { opRenderDaqui(); return toast('Já estava tudo marcado como pedido.'); }
  const grupos = FILA.filter(g => g.n > marca && g.ops.size);
  const desfazer = () => {
    const gs = [];
    let n = 0;
    feitos.forEach(x => {
      novoGrupo();
      if (!tirarPedido(cadColDe(x.t), x.id, x.em)) return;
      n++; cadRecentes.delete(x.t + ':' + x.id);
      const g = cadGrupoAgora();
      if (g) gs.push(g);
    });
    const explicar = cadExplicarTirar(true, n);
    gs.forEach(g => { g.explicar = explicar; });
    opRenderDaqui();
    toast(n ? `Desfeito: ${n === 1 ? '1 item voltou' : nf(n) + ' itens voltaram'} para a lista do que comprar.` : 'Isto já mudou depois. Nada foi desfeito.', n ? '' : 'bad');
  };
  const aviso = avisoDesfazer(`${feitos.length === 1 ? '1 item marcado' : nf(feitos.length) + ' itens marcados'} como pedido.`, marca, desfazer);
  // a marca de um item não entrou (o outro aparelho o excluiu pouco antes): o aviso diz quantos foram marcados e qual ficou de fora,
  // e o Desfazer continua para os que entraram
  const explicar = (recusas, naTela) => {
    const ok = feitos.length - recusas.length, nomes = cadJuntar(recusas.map(x => (x.d && x.d.nome) || '?')), varios = recusas.length > 1;
    const fora = `${nomes} ficou${varios ? 'aram' : ''} de fora: outro aparelho ${recusas.every(x => x.motivo === 'apagado') ? 'excluiu' : 'mudou'} pouco antes.`;
    if (ok <= 0) { toast(`Nada foi marcado como pedido. ${fora}`, 'warn'); return true; }
    const aceitos = grupos.filter(g => !recusas.some(x => x.g === g));
    toast(`${ok === 1 ? '1 item marcado' : nf(ok) + ' itens marcados'} como pedido. ${fora}`, 'warn', naTela ? { rotulo: 'Desfazer', grupos: aceitos, fn: desfazer } : undefined);
    return true;
  };
  grupos.forEach(g => { g.explicar = explicar; });
  feitos.forEach(x => cadRecentes.set(x.t + ':' + x.id, { em: x.em, tela: paginaAtual(), aviso }));
  opRenderDaqui();
}
/* Chegou tudo (mais de um a caminho): uma compra de cada vez, cada janela já preenchida com a última; registrar uma abre a
   próxima, e fechar a janela para por ali (o que faltou continua em A caminho). Abre só o que está em A caminho na tela (a linha
   marcada agora há pouco, que ainda está no alto da lista, fica de fora), com a marca de cada um no toque. */
let cadFilaChegou = [];
function cadChegouTudo() {
  const lista = materiaisParaComprar().caminho.filter(m => !cadRecente(m));
  cadFilaChegou = lista.map((m, i) => ({ t: m.t, id: m.id, em: m.pedido.em, n: i + 1, de: lista.length }));
  if (!cadFilaChegou.length) return opRenderDaqui();
  cadProximoChegou(false);
}
/* depois = true: a janela abre logo depois de registrar a anterior (o 2º toque ou Enter de quem registrou não grava esta). O que
   saiu de A caminho depois do toque em Chegou tudo (o outro aparelho registrou a chegada ou tirou a marca) fica de fora, com aviso:
   nada entra em dobro. */
function cadProximoChegou(depois = true) {
  for (let x = cadFilaChegou.shift(); x; x = cadFilaChegou.shift()) {
    if (!byId(cadColDe(x.t), x.id)) continue;
    const saiu = cadSaiuDoCaminho(x.t, x.id, x.em);
    if (saiu) { toast(`${saiu.txt} Esta compra ficou de fora, para não entrar em dobro.`, 'warn'); continue; }
    const opc = { chegou: x.n + ' de ' + x.de, depois, em: x.em };
    return x.t === 'ins' ? cadReporInsumo(x.id, opc) : cadNovaCompra(x.id, opc);
  }
}
// ao trocar de tela, a linha marcada agora há pouco vai para A caminho
DEPOIS_RENDER.push(trocou => { if (trocou) cadRecentes.clear(); });

/* ---------- Acertar estoque (rolo, insumo e peça pronta): janela de um campo ----------
   Um número grande (quanto tem de verdade), menos e mais e, no rolo, atalhos (acabou, ¼, ½, 1 e 2 rolos) e "pesei com o
   carretel" (desconta o carretel vazio, lembrado neste aparelho). Na peça pronta, 1 campo no lugar dos 19 da janela do produto.
   Usa a proteção da versão 16: o número digitado só vale se ninguém mexeu no estoque com a janela aberta (se mexeu, nada é
   gravado e o aviso explica). Desfazer por 8 s volta o número de antes, se o estoque ainda estiver como o acerto deixou. A janela
   lembra: perdeu na impressão é Falhou; chegou rolo é Comprei. */
const CAD_ROLOS = [[0, 'acabou'], [250, '¼ de rolo'], [500, '½ rolo'], [1000, '1 rolo'], [2000, '2 rolos']];
const cadAcerto = { passo: 1 };
const cadDoTipo = t => (t === 'fil' ? ['filamentos', 'estoqueG', 2] : t === 'ins' ? ['insumos', 'estoque', 3] : ['produtos', 'estoque', 0]);
const cadTxtEstoque = (t, r, v) => (t === 'fil' ? gramas(v) : t === 'ins' ? nf(v, 3) + ' ' + (r.unidade || 'un') : cadPlural(v, 'peça', 'peças'));
/* O número do estoque na linha da tabela. No celular é um botão que abre o Acertar estoque (fica à vista, sem arrastar a tabela);
   no computador é só o número, e o Acertar fica com os outros botões, à direita da linha: logo depois de salvar, o aviso aparece no
   canto de baixo à esquerda e não fica em cima de botão nenhum. Como o botão Acertar, espera 1 s quando o outro aparelho mudou a
   lista (op-acao): pelo que acaba primeiro, uma mudança de estoque lá muda a ordem das linhas aqui, e o toque iria para outro item. */
const cadNumEstoque = (t, r, txt) => `<span class="cad-num-txt">${txt}</span><button type="button" class="cad-num op-acao" data-t="${t}" data-id="${esc(r.id)}" title="Acertar o estoque" onclick="cadAcertar(this.dataset.t, this.dataset.id)">${txt}</button>`;
/* t: 'fil' | 'ins' | 'prod' */
function cadAcertar(t, id) {
  const [col, campo, casas] = cadDoTipo(t), r = byId(col, id);
  if (!r) { toast('Este item não existe mais.', 'bad'); return render(); }
  cadFicaNoLugar(t, id);                        // em Filamentos, Insumos e Peças prontas, a linha fica no lugar depois de salvar
  const atual = num(r[campo]), m = t === 'prod' ? null : situacaoMaterial(t, r), txt = v => cadTxtEstoque(t, r, v);
  cadAcerto.passo = t === 'fil' ? 50 : 1;
  const ponto = t === 'fil' ? cadPonto(r.cor) : `<span class="cad-ico">${icone(t === 'ins' ? 'insumos' : 'produtos')}</span>`;
  const pergunta = t === 'fil' ? 'Quanto tem de verdade, em gramas?' : t === 'ins' ? `Quanto tem de verdade (${esc(r.unidade || 'un')})?` : 'Quantas peças prontas tem de verdade?';
  const fichas = t === 'fil' ? `<div class="cad-fichas">${CAD_ROLOS.map(([v, l]) => `<button type="button" class="cad-ficha" onclick="setCampo('novo', ${v})">${l}</button>`).join('')}<button type="button" class="cad-ficha fraca" onclick="cadPesar()">pesei com o carretel</button></div><div id="cadBalanca" hidden></div>` : '';
  openForm({
    title: 'Acertar estoque', registro: [col, id], saveLabel: 'Salvar', foco: 'novo', reabrir: () => cadAcertar(t, id),
    semNotas: true,                    // a janela que volta já diz o estoque de agora ("no sistema" e o aviso)
    fields: [
      { type: 'html', html: `<div class="cad-cab">${ponto}<b>${esc(r.nome)}</b><span>no sistema: ${esc(txt(atual))}${m && m.fila ? ' · a fila usa ' + esc(txt(m.fila)) : ''}</span></div>` },
      { type: 'html', html: `<label class="cad-conta-rot" for="cadNovo">${pergunta}</label><div class="cad-conta"><button type="button" class="btn ghost" aria-label="Menos" onclick="cadPasso(-1)">−</button><input id="cadNovo" name="novo" type="text" inputmode="${t === 'prod' ? 'numeric' : 'decimal'}" autocomplete="off" data-num="1"${t === 'prod' ? ' data-int="1"' : ''} required value="${esc(paraCampo(atual))}"><button type="button" class="btn ghost" aria-label="Mais" onclick="cadPasso(1)">+</button></div>${fichas}` },
    ],
    preview: (d, form) => {
      const el = campoDoForm(form, 'novo'), v = numTexto(el ? el.value : ''), dif = isFinite(v) ? arred(v - atual, casas) : 0;
      const lembra = t === 'prod' ? 'Não é venda nem produção: só corrige a contagem.' : t === 'fil' ? 'Só corrige a contagem. Perdeu numa impressão? Use Falhou. Chegou rolo? Use Comprei.'
        : 'Só corrige a contagem. Chegou mais? Use Repor.';
      return `<p class="hint cad-dif">${dif ? `Diferença: <b>${dif > 0 ? '+' : '−'}${esc(txt(Math.abs(dif)))}</b>. ` : ''}${lembra}</p>`;
    },
    save: (d, form) => {
      const a = byId(col, id), el = campoDoForm(form, 'novo'), v = numTexto(el ? el.value : '');
      if (!a) { toast('Este item não existe mais.', 'bad'); return; }
      if (!isFinite(v) || v < 0) { toast('Informe quanto tem.', 'bad'); return false; }
      const novo = t === 'prod' ? Math.round(v) : arred(v, casas);
      // o estoque mudou com a janela aberta (o outro aparelho acertou, vendeu, comprou...): nada é gravado (e o banco confere de
      // novo, como na versão 16, o que ainda não chegou aqui)
      if (num(a[campo]) !== atual) {
        // a janela volta com o número digitado (e o "no sistema" de agora), para conferir e salvar de novo
        const oQue = `Outro aparelho mudou o estoque de ${a.nome} enquanto esta janela estava aberta (agora: ${txt(num(a[campo]))}). Nada foi gravado`;
        return voltarComDigitado(`${oQue}: a janela voltou com o que você digitou. Confira e salve de novo.`, `${oQue}: confira e acerte de novo, se ainda precisar.`);
      }
      if (novo === atual) { toast(`Nada mudou: ${a.nome} continua com ${txt(novo)}.`); return; }
      const marca = marcaDesfazer();
      put(col, { ...a, [campo]: novo });
      avisoDesfazer(`${a.nome}: agora tem ${txt(novo)}.`, marca, () => cadDesfazerAcerto(t, id, novo, atual));
    },
  });
  tocarSeleciona(FORM.form);
  // no celular o teclado numérico abre direto, com o número selecionado: é o único campo, e digitar troca o número (sem isso, o
  // toque punha o cursor no meio dos dígitos e "1275" virava "1287075")
  if ('ontouchstart' in window) { const el = campoDoForm(FORM.form, 'novo'); if (el) { el.focus(); el.select(); } }
}
function cadPasso(s) {
  const el = FORM && campoDoForm(FORM.form, 'novo');
  if (!el) return;
  const v = numTexto(el.value);
  setCampo('novo', Math.max(0, arred((isFinite(v) ? v : 0) + s * cadAcerto.passo, 3)));
}
/* Pesei com o carretel: o peso na balança menos o carretel vazio (o último usado fica lembrado neste aparelho). */
const cadCarretel = () => { try { const v = num(localStorage.getItem('nexos-carretel')); return v > 0 ? v : 200; } catch (e) { return 200; } };
function cadPesar() {
  const b = $('#cadBalanca');
  if (!b) return;
  b.hidden = false;
  b.innerHTML = `<div class="cad-balanca"><div><label for="cadB1">Na balança (g)</label><input id="cadB1" type="text" inputmode="decimal" autocomplete="off" data-num="1" oninput="cadPesou()"></div><span aria-hidden="true">−</span>
    <div><label for="cadB2">Carretel vazio (g)</label><input id="cadB2" type="text" inputmode="decimal" autocomplete="off" data-num="1" value="${esc(paraCampo(cadCarretel()))}" oninput="cadPesou()"></div><span aria-hidden="true">=</span>
    <div><span class="rotulo">Filamento</span><output id="cadB3">—</output></div></div>`;
  $('#cadB1').focus();
}
function cadPesou() {
  const a = num(($('#cadB1') || {}).value), c = num(($('#cadB2') || {}).value), g = Math.max(0, arred(a - c, 1));
  if (!(a > 0)) { $('#cadB3').textContent = '—'; return; }
  try { localStorage.setItem('nexos-carretel', String(c)); } catch (e) { /* sem armazenamento: vale só agora */ }
  $('#cadB3').textContent = gramas(g);
  setCampo('novo', g);
}
/* Desfazer do acerto: volta o número de antes, só se o estoque ainda estiver como o acerto deixou (aqui e no banco). */
function cadDesfazerAcerto(t, id, novo, antes) {
  const [col, campo] = cadDoTipo(t), b = byId(col, id);
  if (!b || num(b[campo]) !== novo) return opJaMudou();
  putConferindo(col, { ...b, [campo]: antes }, { [campo]: novo });
  render();
  toast(`Desfeito: ${b.nome} voltou para ${cadTxtEstoque(t, b, antes)}.`);
}

/* ---------- Acertar estoque sem estar na linha (o botão do Painel e o Buscar ou fazer) ----------
   Procurar (peça pronta, filamento ou insumo) e tocar: abre a janela de um campo de sempre (cadAcertar). O que precisa de atenção
   (o mais urgente do O que comprar) vem primeiro; Enter abre o primeiro da lista. */
let cadAcertarTipo = 'tudo';
function cadAcertarEscolher() {
  cadAcertarTipo = 'tudo';
  const aberta = Date.now();
  abrirModal(`<div class="ini-q">${icone('lupa')}<input id="cadAq" type="search" autocomplete="off" enterkeyhint="go" placeholder="Nome da peça, do filamento ou do insumo" aria-label="Procurar o que acertar"></div>
    <div class="cad-seg cad-seg-largo" role="group" aria-label="Mostrar">${[['tudo', 'Tudo'], ['fil', 'Filamentos'], ['prod', 'Peças'], ['ins', 'Insumos']].map(([k, l]) => `<button type="button" data-k="${k}" class="${k === 'tudo' ? 'on' : ''}" aria-pressed="${k === 'tudo'}" onclick="cadAcertarFiltro(this.dataset.k)">${l}</button>`).join('')}</div>
    <div class="cad-escolha" id="cadAl"></div>`, { title: 'Acertar estoque' });
  const q = $('#cadAq');
  q.oninput = cadAcertarLista;
  q.onkeydown = e => { if (e.key !== 'Enter') return; e.preventDefault(); if (e.repeat || Date.now() - aberta < 500) return; const b = $('#cadAl button'); if (b) cadAcertarAbrir(b.dataset.t, b.dataset.id); };
  cadAcertarLista();
  focarBusca(q);                    // aberta pelo teclado ou pelo mouse: o cursor no campo (com o dedo, não: base.js)
}
function cadAcertarFiltro(k) {
  cadAcertarTipo = k;
  $$('#modal .cad-seg button').forEach(b => { b.classList.toggle('on', b.dataset.k === k); b.setAttribute('aria-pressed', String(b.dataset.k === k)); });
  cadAcertarLista();
}
function cadAcertarLista() {
  const cx = $('#cadAl'), q = $('#cadAq');
  if (!cx || !q) return;
  const termos = cadPalavras(q.value), bate = n => termos.every(p => cadNorm(n).includes(p)), mats = materiaisParaComprar().todos;
  const deMat = m => ({ t: m.t, id: m.id, nome: m.nome, q: cadQtdTxt(m, m.tem), i: cadPontoMat(m), ruim: m.nivel === 'falta' || m.nivel === 'acabou' });
  const deProd = p => ({ t: 'prod', id: p.id, nome: p.nome, q: cadPlural(p.estoque, 'pronta', 'prontas'), i: `<span class="cad-ico">${icone('produtos')}</span>`, ruim: num(p.estoque) < 0 });
  const t = cadAcertarTipo, prods = cadPorNome([...produtosDoCatalogo(), ...pecasEscritasProntas()]).map(deProd);
  const itens = (t === 'fil' || t === 'ins' ? mats.filter(m => m.t === t).map(deMat) : t === 'prod' ? prods : [...mats.map(deMat), ...prods]).filter(x => bate(x.nome));
  cx.innerHTML = itens.map(x => `<button type="button" class="cad-escolha-item" data-t="${x.t}" data-id="${esc(x.id)}" onclick="cadAcertarAbrir(this.dataset.t, this.dataset.id)">${x.i}<span class="espaco">${esc(x.nome)}</span><b class="num${x.ruim ? ' neg' : ''}">${esc(x.q)}</b></button>`).join('') || vazio('Nada com esse nome.');
}
function cadAcertarAbrir(t, id) { fecharModal(); cadAcertar(t, id); }

/* ---------- Filamentos, Insumos e Peças prontas pelo que acaba primeiro ----------
   As mesmas telas, na ordem do que falta: primeiro o que não dá para a fila (a que para antes vem antes), depois o que acabou, o que
   está no limite do aviso (o alerta de estoque dos filamentos, 200 g por padrão, e o mínimo de cada insumo), o que vai ficar no limite
   depois da fila e, por fim, o resto. As contas são as da etapa 3 (situacaoMaterial e ordemMaterial, em calc.js, sobre
   materialDaFila): nenhuma conta da fila nem limite novo. Peças prontas: pelo estoque contra o mínimo de cada produto (views-comercial.js).
   O filtro mostra Todos, Acabando e A caminho; "Nome" volta à ordem por nome, e a escolha fica lembrada neste aparelho (sem
   armazenamento, vale até recarregar). No celular as linhas viram cartões (styles.css). */
const cadFiltroEstoque = { fil: { so: 'tudo', busca: '' }, ins: { so: 'tudo', busca: '' }, prod: { so: 'tudo', busca: '' } };
const CAD_TELA_ESTOQUE = { fil: 'filamentos', ins: 'insumos', prod: 'vendas' };
let cadOrdemSemGuardar = '';
/* 'acaba' (o que acaba primeiro, o padrão) ou 'nome' */
function cadOrdemEstoque() {
  try { const v = localStorage.getItem('nexos-ordem-estoque'); if (v === 'nome' || v === 'acaba') return v; } catch (e) { /* sem armazenamento */ }
  return cadOrdemSemGuardar === 'nome' ? 'nome' : 'acaba';
}
/* O filtro e a ordem redesenham a tela; pelo teclado, o cursor volta para o botão escolhido (sem isso o próximo Tab recomeça do alto). */
function cadOrdenarEstoque(o) {
  const teclado = Date.now() - ultimoTeclado < 400;
  cadOrdemSemGuardar = o === 'nome' ? 'nome' : 'acaba';
  try { localStorage.setItem('nexos-ordem-estoque', cadOrdemSemGuardar); } catch (e) { /* vale até recarregar */ }
  cadFixos.clear();
  opRenderDaqui();
  if (teclado) focarDeNovo($('#main .cad-seg-ordem button.on'));
}
function cadMostrarEstoque(t, so) {
  const teclado = Date.now() - ultimoTeclado < 400;
  if (cadFiltroEstoque[t]) cadFiltroEstoque[t].so = so;
  cadFixos.clear();
  opRenderDaqui();
  if (teclado) focarDeNovo($(`#main [data-lista="${t}"] .cad-filtro .cad-seg:not(.cad-seg-ordem) button.on`));
}
/* A busca filtra as linhas direto na tela, sem redesenhar (o campo não perde o foco). Com a busca valendo, a linha Total (peças
   prontas) sai: ela soma tudo, também o que a busca escondeu. */
function cadBuscarEstoque(t, txt) {
  const f = cadFiltroEstoque[t];
  if (!f) return;
  f.busca = String(txt ?? '');
  const termo = cadPalavras(f.busca);
  let n = 0;
  $$(`#main [data-lista="${t}"] tbody tr[data-busca]`).forEach(tr => { const ok = termo.every(p => tr.dataset.busca.includes(p)); tr.hidden = !ok; if (ok) n++; });
  $$(`#main [data-lista="${t}"] tbody tr.total`).forEach(tr => { tr.hidden = termo.length > 0; });
  const sem = $(`#main [data-sem="${t}"]`);
  if (sem) sem.hidden = n > 0 || !$(`#main [data-lista="${t}"] tbody tr[data-busca]`);
  cadLugaresAgora();
}
/* O texto que a busca procura numa linha (data-busca) e, com uma busca valendo ao redesenhar, a linha que não bate já vem escondida
   (os botões nascem no lugar certo e o que chega do outro aparelho não parece ter mudado tudo de lugar). */
function cadLinhaBusca(t, texto) {
  const n = cadNorm(texto), termo = cadPalavras((cadFiltroEstoque[t] || {}).busca || '');
  return `data-busca="${esc(n)}"${termo.length && !termo.every(p => n.includes(p)) ? ' hidden' : ''}`;
}
/* A linha mexida aqui fica no lugar até trocar de tela, como a linha do Já pedi no O que comprar: Comprei, Chegou, Repor, Acertar (e,
   nas peças prontas, Vender) mudam o estoque, e pelo que acaba primeiro a linha mudaria de lugar logo depois de salvar (o clique
   seguinte, no mesmo lugar, abriria a janela de outro item). A linha mostra o estoque novo no mesmo lugar; a ordem nova vale quando a
   pessoa volta à tela, troca o filtro ou a ordem. O que muda pelo outro aparelho continua mudando de lugar (com a espera de 1 s).
   cadFixos: 't:id' -> o lugar na lista mostrada; cadMostrada: os ids que cada lista mostrou por último, na ordem. */
const cadFixos = new Map(), cadMostrada = { fil: [], ins: [], prod: [] };
function cadFicaNoLugar(t, id) {
  if (!cadMostrada[t] || paginaAtual() !== CAD_TELA_ESTOQUE[t] || cadOrdemEstoque() !== 'acaba') return;
  const k = t + ':' + id, i = cadMostrada[t].indexOf(id);
  if (i >= 0 && !cadFixos.has(k)) cadFixos.set(k, i);
}
/* A lista que a tela mostra: o filtro (Todos, Acabando, A caminho) e a ordem (o que acaba primeiro, ou por nome). ordem: a comparação
   do que acaba primeiro (ordemMaterial nos materiais; na peça pronta, a de views-comercial.js). */
function cadVerEstoque(t, lista, ordem = ordemMaterial) {
  const f = cadFiltroEstoque[t], lugar = m => cadFixos.get(t + ':' + m.id);
  if (f.so === 'caminho' && !lista.some(m => m.pedido)) { f.so = 'tudo'; cadFixos.clear(); }      // o que estava a caminho chegou
  const l = lista.filter(m => lugar(m) !== undefined || (f.so === 'baixo' ? m.nivel !== 'ok' : f.so === 'caminho' ? !!m.pedido : true));
  if (cadOrdemEstoque() === 'nome') l.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
  else {
    l.sort(ordem);
    const fixas = l.filter(m => lugar(m) !== undefined).sort((a, b) => lugar(a) - lugar(b));
    fixas.forEach(m => l.splice(l.indexOf(m), 1));
    fixas.forEach(m => l.splice(Math.min(lugar(m), l.length), 0, m));
  }
  cadMostrada[t] = l.map(m => m.id);
  return l;
}
const cadNadaNoFiltro = t => (cadFiltroEstoque[t].so === 'caminho' ? 'Nada a caminho.' : 'Nada acabando: tem o bastante de tudo, contando a fila.');
/* A busca, o filtro e a ordem, no alto da tabela. comCaminho: false nas peças prontas (não há "Já pedi"). */
function cadFiltroHTML(t, lista, ph, comCaminho = true) {
  const f = cadFiltroEstoque[t], n = lista.filter(m => m.nivel !== 'ok').length, c = comCaminho ? lista.filter(m => m.pedido).length : 0, o = cadOrdemEstoque();
  const b = (k, l, q) => `<button type="button" class="${f.so === k ? 'on' : ''}" aria-pressed="${f.so === k}" data-k="${k}" onclick="cadMostrarEstoque('${t}', this.dataset.k)">${l} ${nf(q)}</button>`;
  const ord = (k, l) => `<button type="button" class="${o === k ? 'on' : ''}" aria-pressed="${o === k}" data-k="${k}" onclick="cadOrdenarEstoque(this.dataset.k)">${l}</button>`;
  return `<div class="cad-filtro"><input type="search" autocomplete="off" aria-label="${esc(ph)}" placeholder="${esc(ph)}" value="${esc(f.busca)}" oninput="cadBuscarEstoque('${t}', this.value)">
    <div class="cad-seg" role="group" aria-label="Mostrar">${b('tudo', 'Todos', lista.length)}${b('baixo', 'Acabando', n)}${c ? b('caminho', 'A caminho', c) : ''}</div><span class="espaco"></span>
    <div class="cad-seg cad-seg-ordem" role="group" aria-label="Ordem">${ord('acaba', 'Acaba primeiro')}${ord('nome', 'Nome')}</div></div>`;
}
/* Quanto, em texto: "165 g" ou "12 un" */
const cadQtdTxt = (m, v) => (m.t === 'fil' ? gramas(v) : nf(v, 2) + ' ' + m.un);
/* A barra do que tem contra o que a fila usa: a parte cheia é o estoque, o risco branco é até onde a fila vai e o tracejado vermelho o
   que falta para ela. cheio: o que enche a barra (1 rolo, ou o dobro do mínimo, ou mais, se tiver ou se a fila usar mais). */
function cadNivel(nivel, tem, marca, cheio, rotulo, falta = 0) {
  const p = v => Math.max(0, Math.min(100, v / cheio * 100)).toFixed(1);
  return `<div class="cad-nivel n-${nivel}" role="img" aria-label="${esc(rotulo)}"><i style="width:${p(tem)}%"></i>${falta ? `<u style="left:${p(Math.max(0, tem))}%;width:${(p(marca) - p(Math.max(0, tem))).toFixed(1)}%"></u>` : ''}${marca > 0 ? `<s style="left:calc(${p(marca)}% - 1px)"></s>` : ''}</div>`;
}
const cadNivelMat = m => cadNivel(m.nivel, m.tem, m.fila, Math.max(m.t === 'fil' ? 1000 : Math.max(m.minimo * 2, 1), m.tem, m.fila), `tem ${cadQtdTxt(m, m.tem)}${m.fila ? ', a fila usa ' + cadQtdTxt(m, m.fila) : ''}`, m.falta);
/* O selo da situação (como na lista O que comprar): faltam, acabou, acabando, vai acabar */
const cadSeloMat = m => (m.nivel === 'falta' ? selo('faltam ' + cadQtdTxt(m, m.falta), 'bad') : m.nivel === 'acabou' ? selo('acabou', 'bad') : m.nivel === 'acabando' ? selo('acabando', 'warn')
  : m.nivel === 'vai' ? selo('vai acabar', 'info') : '');
/* A coluna Sobra: no computador, o que sobra depois da fila e o selo (a caminho, quando foi pedido); no celular, a barra, o selo e o que
   a fila usa, numa linha do cartão. */
const cadSobraMat = m => `<span class="cad-so-pc">${!m.falta && m.fila ? `<span class="num">${esc(cadQtdTxt(m, m.sobra))}</span> ` : ''}${m.pedido ? selo('a caminho', 'info') : cadSeloMat(m)}</span>` +
  `<span class="cad-so-cel cad-sobra-cel">${cadNivelMat(m)}${cadSeloMat(m)} <span class="muted txt-sm">${m.fila ? 'a fila usa ' + esc(cadQtdTxt(m, m.fila)) + (m.falta ? '' : ', sobram ' + esc(cadQtdTxt(m, m.sobra))) : 'a fila não usa'}</span></span>`;
/* Os botões da linha: Comprei ou Repor (Chegou, quando foi pedido; o primeiro do que falta em vermelho), Acertar e o ⋯ (Já pedi ou Não
   veio, Editar e Excluir). Esperam 1 s quando o outro aparelho mudou a lista (op-acao): a ordem muda com o estoque. */
const cadAcoesMat = (m, primeira) => `<td class="cad-c-ac"><div class="rowbtns">${m.pedido ? cadBtnChegouMat(m) : cadBtnMat(m.t === 'fil' ? 'Comprei' : 'Repor', 'cadComprei', m, primeira ? '' : 'ghost')}` +
  `${cadBtnMat('Acertar', 'cadAcertar', m, 'ghost cad-acertar')}<button type="button" class="op-ic op-acao cad-mais" data-t="${m.t}" data-id="${esc(m.id)}" title="Mais opções" aria-label="Mais opções" onclick="cadMais(this.dataset.t, this.dataset.id)">${opSvg('mais')}</button></div></td>`;
/* No celular (cartões), como no exemplo, o que está bem fica fechado: o ok mostra o nome e o número, o "vai acabar" também a barra e o
   que sobra; um toque no cartão abre os botões (o número continua abrindo o Acertar). O que falta, acabou, está acabando ou foi pedido
   fica sempre aberto (Comprei, ou Chegou, à vista). No computador nada muda. Os abertos continuam abertos ao redesenhar a tela. */
const cadAbertos = new Set();
let cadAbriuEm = { k: '', t: 0 };
const cadFechavel = m => (m.nivel === 'ok' || m.nivel === 'vai') && !m.pedido;
const cadTrCartao = m => {
  const f = cadFechavel(m), k = m.t + ':' + m.id;
  return `class="n-${m.nivel}${f ? ' cad-fecha' + (cadAbertos.has(k) ? ' aberta' : '') : ''}" data-id="${esc(m.id)}"${f ? ` data-k="${esc(k)}" onclick="cadAbrirCartao(event, this)"` : ''}`;
};
function cadAbrirCartao(e, tr) {
  if (!matchMedia('(max-width: 860px)').matches || (e && e.target && e.target.closest && e.target.closest('button, a, input, select, label'))) return;
  const k = tr.dataset.k, agora = Date.now();
  if (!k || (cadAbriuEm.k === k && agora - cadAbriuEm.t < 700)) return;      // o toque repetido não abre e fecha na hora
  cadAbriuEm = { k, t: agora };
  const abre = !cadAbertos.has(k);
  if (abre) cadAbertos.add(k); else cadAbertos.delete(k);
  tr.classList.toggle('aberta', abre);
  cadLugaresAgora();
}
/* Abrir um cartão ou buscar na lista muda o lugar dos botões sem redesenhar a tela: o lugar de agora é o que a pessoa vê (a espera de
   1 s, em views-operacao.js, é só para o botão que o outro aparelho mudou). */
const cadLugaresAgora = () => { if (typeof opLugaresDosBotoes === 'function') opBotoesAntes = opLugaresDosBotoes(); };
/* O ⋯ de um filamento ou insumo: o que ficou fora da linha (Editar, Já pedi ou Não veio, Excluir), em botões grandes. */
function cadMais(t, id) {
  const col = cadColDe(t), r = byId(col, id);
  if (!r) return opRenderDaqui();
  const ins = t === 'ins';
  perguntar(r.nome, `O que fazer com este ${ins ? 'insumo' : 'filamento'}?`, [
    { rotulo: 'Editar', fn: () => (ins ? cadEditarInsumo(id) : cadEditarFilamento(id)) },
    r.pedidoEm ? { rotulo: 'Não veio (tira a marca de pedido)', fn: () => cadNaoVeio(t, id) } : { rotulo: 'Já pedi', fn: () => cadPedi(t, id) },
    { rotulo: 'Excluir', cls: 'danger', fn: () => (ins ? cadExcluirInsumo(id) : cadExcluirFilamento(id)) },
    { rotulo: 'Fechar' }]);
}
// ao sair da tela, o filtro e a busca voltam ao começo (e a linha mexida volta para a ordem de sempre); ao redesenhar a mesma tela, a
// busca continua valendo
DEPOIS_RENDER.push((trocou, pg) => {
  if (trocou) { cadAbertos.clear(); cadFixos.clear(); }
  Object.entries(cadFiltroEstoque).forEach(([t, f]) => {
    if (trocou && pg !== CAD_TELA_ESTOQUE[t]) { f.so = 'tudo'; f.busca = ''; }
    else if (f.busca && pg === CAD_TELA_ESTOQUE[t]) cadBuscarEstoque(t, f.busca);
  });
});
