/* Teste das regras de negócio do Nexos (custo, estoque, venda, fila, caixa, relatórios).
   Como rodar: na pasta do projeto, ligue um servidor local (python -m http.server 8768 --bind 127.0.0.1),
   abra http://localhost:8768/?demo=1 (modo demonstração, dados só no navegador; não existe no endereço público),
   abra o console do navegador (F12) e cole este arquivo inteiro. Ele limpa os dados de demonstração
   antes e depois, e imprime quantas verificações passaram. Não use fora do modo demonstração. */
(async () => {
  if (!DEMO) return console.error('Rode este teste só no modo demonstração (?demo=1).');
  localStorage.removeItem(DEMO_KEY); await carregarTudo();
  const R = [];
  const perto = (a, b, t = 0.006) => Math.abs(a - b) <= t;
  const ok = (nome, cond, info) => R.push((cond ? 'OK  ' : 'FALHOU ') + nome + (cond ? '' : ' -> ' + JSON.stringify(info)));

  // 1. filamento + compra (preço médio)
  const F = put('filamentos', { nome: 'PLA Teste', tipo: 'PLA', cor: '#e3182d', precoKg: 100, estoqueG: 500 });
  const forn = put('fornecedores', { nome: 'Fornecedor A' });
  const compra = registrarCompra({ data: hoje(), filamentoId: F.id, fornecedorId: forn.id, pesoG: 1000, valor: 80 });
  ok('compra: preço médio', perto(F.precoKg, 86.67), F.precoKg);
  ok('compra: estoque', F.estoqueG === 1500, F.estoqueG);
  ok('fornecedor: resumo', perto(resumoFornecedores()[0].precoKg, 80), resumoFornecedores()[0]);

  // 2. insumo + reposição
  const I = put('insumos', { nome: 'Caixa', unidade: 'un', custo: 0.5, estoque: 10, minimo: 5 });
  reporInsumo(I, 10, 8, hoje());
  ok('insumo: custo médio', perto(I.custo, 0.65, 0.0001), I.custo);
  ok('insumo: estoque', I.estoque === 20, I.estoque);
  ok('insumo: lançou gasto', S.lancamentos.length === 1 && S.lancamentos[0].valor === 8, S.lancamentos);

  // 3. produto e custo (config padrão: 0,95/kWh, 150 W, impressora 2500 em 5000 h, manutenção 0,30/h, mão de obra 20/h, falha 5%, imposto 6%, margem 40%)
  const P = put('produtos', { nome: 'Peça Teste', materiais: [{ filamentoId: F.id, pesoG: 100 }], horas: 2, maoObraMin: 15, insumos: [{ insumoId: I.id, qtd: 2 }], extras: 1, precos: { shopee: 60, direta: 50 }, estoque: 0 });
  const c = custoProduto(P);
  const base = 0.1 * 86.67 + 0.285 + 1.6;
  const custoEsperado = base + base * 0.05 + 5 + 1.3 + 1;
  ok('custo do produto', perto(c.custo, custoEsperado), [c.custo, custoEsperado]);
  const sh = precoNoCanal(P, byId('canais', 'shopee'));
  ok('shopee: taxa', perto(sh.taxa, 16), sh.taxa);
  ok('shopee: imposto', perto(sh.imposto, 3.6), sh.imposto);
  ok('shopee: lucro', perto(sh.lucro, 60 - custoEsperado - 16 - 3.6), sh.lucro);
  ok('shopee: sugerido dá a margem', perto(precoNoCanal(P, byId('canais', 'shopee'), sh.sugerido).margem, 40, 0.01), sh.sugerido);

  // 4. ordem: fila -> imprimindo -> concluída
  const O = novaOrdem({ produtoId: P.id, qtd: 3, prazo: addDias(hoje(), -1) });
  ok('ordem atrasada', statusPrazo(O) === 'atrasada', statusPrazo(O));
  iniciarOrdem(O);
  ok('ordem imprimindo', O.status === 'imprimindo' && !!O.inicio, O);
  concluirOrdem(O);
  ok('concluir: filamento', F.estoqueG === 1200, F.estoqueG);
  ok('concluir: insumo', I.estoque === 14, I.estoque);
  ok('concluir: peças', P.estoque === 3, P.estoque);
  ok('concluir: horímetro', horimetro() === 6, horimetro());
  ok('concluir: custo guardado', perto(O.custoUnit, custoEsperado), O.custoUnit);

  // 5. venda
  const V = registrarVenda({ produtoId: P.id, qtd: 2, canalId: 'shopee', precoUnit: 60 });
  ok('venda: bruto', V.bruto === 120, V.bruto);
  ok('venda: taxa', perto(V.taxa, 32), V.taxa);
  ok('venda: imposto', perto(V.imposto, 7.2), V.imposto);
  ok('venda: lucro', perto(V.lucro, 120 - 2 * custoEsperado - 32 - 7.2), V.lucro);
  ok('venda: estoque', P.estoque === 1, P.estoque);

  // 6. falha
  const FA = registrarFalha({ produtoId: P.id, filamentoId: F.id, gramas: 50, motivo: 'Entupimento' });
  ok('falha: estoque', F.estoqueG === 1150, F.estoqueG);
  ok('falha: custo', perto(FA.custo, 4.3335), FA.custo);
  const tf = taxaFalha();
  ok('taxa de falha: fixa enquanto há pouco dado', !tf.real && tf.pct === 5 && perto(tf.realPct, 50 / 300 * 100, 0.01), tf);

  // 7. reabrir e concluir de novo
  reabrirOrdem(O, 'fila');
  ok('reabrir: devolve tudo', F.estoqueG === 1450 && I.estoque === 20 && P.estoque === -2 && horimetro() === 0, [F.estoqueG, I.estoque, P.estoque, horimetro()]);
  // desde a versão 27 o aviso desconta o que já está em produção: a ordem reaberta, na fila, cobre as 2 peças que faltam (sem aviso); sem ela na
  // produção, o aviso aparece como sempre
  ok('alerta de estoque negativo', (() => { const st = O.status; O.status = 'concluido'; REV++; const tem = alertas().some(a => /Estoque negativo/.test(a.texto)); O.status = st; REV++;
    return tem && !alertas().some(a => /Estoque negativo/.test(a.texto)); })(), alertas());
  concluirOrdem(O);
  ok('concluir de novo', F.estoqueG === 1150 && I.estoque === 14 && P.estoque === 1, [F.estoqueG, I.estoque, P.estoque]);

  // 8. editar ordem concluída (3 -> 4 peças)
  editarOrdem(O, { produtoId: P.id, qtd: 4, data: O.data, prazo: O.prazo });
  ok('editar concluída', F.estoqueG === 1050 && I.estoque === 12 && P.estoque === 2 && O.horasTotal === 8 && O.status === 'concluido', [F.estoqueG, I.estoque, P.estoque, O.horasTotal, O.status]);

  // 9. excluir venda devolve estoque
  excluirVenda(V);
  ok('excluir venda', P.estoque === 4 && S.vendas.length === 0, P.estoque);
  const V2 = registrarVenda({ produtoId: P.id, qtd: 2, canalId: 'shopee', precoUnit: 60 });

  // 10. caixa do mês
  const cx = caixaDoMes(mesAtual());
  ok('caixa: líquido', perto(cx.liquido, 88), cx.liquido);
  ok('caixa: compras e gastos', cx.compras === 80 && cx.gastos === 8, [cx.compras, cx.gastos]);
  ok('caixa: resultado', perto(cx.resultado, 88 - 7.2 - 80 - 8), cx.resultado);
  put('lancamentos', { data: hoje(), tipo: 'retirada', categoria: 'Retirada', descricao: 'Pró-labore', valor: 10, fixo: false });
  ok('caixa: saldo com retirada', perto(caixaDoMes(mesAtual()).saldo, 88 - 7.2 - 80 - 8 - 10), caixaDoMes(mesAtual()).saldo);

  // 11. manutenção
  const MI = put('manutItens', { nome: 'Trocar bico', intervaloH: 5, ultimaH: 0 });
  ok('manutenção vencida', statusManutencao(MI).estado === 'vencida', statusManutencao(MI));
  registrarManutencao({ itemId: MI.id, custo: 25 });
  ok('manutenção feita', statusManutencao(MI).estado === 'ok' && MI.ultimaH === 8, MI);
  ok('manutenção: custo real por hora', perto(manutencaoRealHora().porHora, 25 / 8), manutencaoRealHora());
  ok('caixa: manutenção', caixaDoMes(mesAtual()).manutencao === 25, caixaDoMes(mesAtual()).manutencao);

  // 12. orçamento
  ok('orçamento: total', totalOrcamento({ itens: [{ qtd: 2, precoUnit: 50 }, { qtd: 1, precoUnit: 30 }], desconto: 10 }).total === 120, 0);

  // 13. fila e previsão (a fila de sempre, pela posição: desde a versão 26 com a fila pela data de entrega desligada; a fila pela data tem
  // as verificações dela na seção 40)
  S.config.filaPelaEntrega = false; saveMeta('config');
  const A = novaOrdem({ produtoId: P.id, qtd: 1 });
  await new Promise(r => setTimeout(r, 5));
  const B = novaOrdem({ produtoId: P.id, qtd: 2, prazo: hoje() });
  const h = x => (x.fim - Date.now()) / 36e5;
  let fila = filaProducao();
  ok('fila: ordem de chegada', fila[0].o.id === A.id && fila[1].o.id === B.id, fila.map(x => x.o.id));
  ok('fila: previsões', perto(h(fila[0]), 2, 0.01) && perto(h(fila[1]), 6, 0.01), fila.map(h));
  moverOrdem(B, -1); fila = filaProducao();
  ok('fila: subir', fila[0].o.id === B.id, fila.map(x => x.o.id));
  iniciarOrdem(A); fila = filaProducao();
  ok('fila: quem imprime vem primeiro', fila[0].o.id === A.id && perto(h(fila[1]), 6, 0.01), fila.map(x => [x.o.status, h(x)]));
  excluirOrdem(A); excluirOrdem(B);
  S.config.filaPelaEntrega = true; saveMeta('config');

  // 14. relatórios
  const sm = serieMensal(3), ult = sm[sm.length - 1];
  ok('série: faturamento, lucro e consumo', ult.fat === 120 && perto(ult.lucro, V2.lucro) && ult.consumoG === 450, ult);
  ok('ranking de produtos', rankingProdutos(mesAtual(), mesAtual())[0].qtd === 2, rankingProdutos(mesAtual(), mesAtual()));
  ok('ranking de canais', rankingCanais(mesAtual(), mesAtual())[0].nome === 'Shopee', rankingCanais(mesAtual(), mesAtual()));
  const cm = consumoPorMaterial(mesAtual(), mesAtual())[0];
  ok('consumo por material', cm.g === 450 && cm.falhaG === 50, cm);

  // 15. excluir compra e falha
  excluirCompra(compra);
  ok('excluir compra', F.estoqueG === 50, F.estoqueG);
  excluirFalha(FA);
  ok('excluir falha', F.estoqueG === 100, F.estoqueG);

  // 16. mão de obra por pessoa
  const ana = put('pessoas', { nome: 'Ana', valorHora: 30 });
  const PM = put('produtos', { nome: 'Peça Mão', materiais: [{ filamentoId: F.id, pesoG: 10 }], horas: 0,
    maoObra: [{ etapa: 'Acabamento', pessoaId: ana.id, minutos: 30 }, { etapa: 'Embalagem', pessoaId: '', minutos: 6 }], estoque: 0 });
  ok('mão de obra por pessoa', perto(custoProduto(PM).maoObra, 0.5 * 30 + 0.1 * 20), custoProduto(PM).maoObra);
  rm('pessoas', ana.id);
  ok('mão de obra: pessoa excluída usa o valor geral', perto(custoProduto(PM).maoObra, 0.5 * 20 + 0.1 * 20), custoProduto(PM).maoObra);

  // 17. margem por canal
  const CM = put('canais', { id: 'teste-margem', nome: 'Canal Teste', pct: 10, fixa: 0, frete: 0, margem: 25 });
  ok('margem por canal: sugerido dá a margem do canal', perto(precoNoCanal(P, CM, precoNoCanal(P, CM).sugerido).margem, 25, 0.01), precoNoCanal(P, CM));
  ok('margem por canal: sem margem usa a geral', margemDoCanal({ margem: 0 }) === num(S.config.margem), margemDoCanal({ margem: 0 }));
  rm('canais', CM.id);

  // 18. pedido com vários itens
  const P3 = put('produtos', { nome: 'Chaveiro', materiais: [{ filamentoId: F.id, pesoG: 5 }], horas: 0.5, maoObraMin: 0, precos: { shopee: 20 }, estoque: 10 });
  const estP = P.estoque, estP3 = P3.estoque;
  const PED = registrarVenda({ data: hoje(), canalId: 'shopee', frete: 10, itens: [{ produtoId: P.id, qtd: 1, precoUnit: 60 }, { produtoId: P3.id, qtd: 3, precoUnit: 20 }] });
  ok('pedido: total e peças', PED.bruto === 120 && PED.qtd === 4 && PED.itens.length === 2, [PED.bruto, PED.qtd]);
  ok('pedido: taxa por unidade', perto(PED.taxa, 120 * 0.2 + 4 * 4), PED.taxa);
  ok('pedido: frete uma vez só', PED.frete === 10, PED.frete);
  ok('pedido: estoque dos dois produtos', P.estoque === estP - 1 && P3.estoque === estP3 - 3, [P.estoque, P3.estoque]);
  ok('pedido: lucro dos itens fecha com o do pedido', perto(soma(itensVenda(PED), 'lucro'), PED.lucro), [soma(itensVenda(PED), 'lucro'), PED.lucro]);
  ok('pedido: frete repartido pelo valor', perto(itensVenda(PED)[0].frete, 5), itensVenda(PED)[0].frete);
  ok('pedido: número', PED.numero === Math.max(...S.vendas.map(v => num(v.numero))), PED.numero);
  ok('pedido: nome curto', resumoItensVenda(PED) === 'Peça Teste + 1 item', resumoItensVenda(PED));

  // 19. devolução vira perda
  const lucroAntes = PED.lucro, custoChaveiros = itensVenda(PED)[1].custo;
  registrarDevolucao(PED, { item: 1, qtd: 1, motivo: 'Defeito', custoExtra: 8 });
  ok('devolução: peça não volta ao estoque', P3.estoque === estP3 - 3, P3.estoque);
  ok('devolução: valor sai da venda', perto(PED.bruto, 100) && PED.qtd === 3 && PED.devolvido === 1, [PED.bruto, PED.qtd, PED.devolvido]);
  ok('devolução: lucro (valor − taxa − imposto devolvidos + gasto extra)', perto(PED.lucro, lucroAntes - (20 - 8 - 1.2) - 8), [PED.lucro, lucroAntes]);
  ok('devolução: perda = custo da peça + gasto extra', perto(PED.perdaDevolucao, custoChaveiros / 3 + 8), PED.perdaDevolucao);
  ok('devolução: gasto extra no caixa', perto(caixaDoMes(mesAtual()).devolucoes, 8), caixaDoMes(mesAtual()).devolucoes);
  desfazerDevolucao(PED, PED.devolucoes[0].id);
  ok('desfazer devolução', perto(PED.lucro, lucroAntes) && PED.qtd === 4 && PED.devolvido === 0, [PED.lucro, PED.qtd]);
  registrarDevolucao(PED, { item: 1, qtd: 1, custoExtra: 0 });
  excluirVenda(PED);
  ok('excluir pedido: as devolvidas não voltam', P3.estoque === estP3 - 1 && P.estoque === estP, [P3.estoque, P.estoque]);

  // 20. contas a pagar e a receber
  const conta = criarConta({ tipo: 'pagar', descricao: 'Aluguel', valor: 500, vencimento: addDias(hoje(), -2), categoria: 'Aluguel', recorrente: true });
  ok('conta vencida', situacaoConta(conta) === 'vencida', situacaoConta(conta));
  ok('aviso de conta vencida', alertas().some(a => a.tipo === 'bad' && /Conta vencida: Aluguel/.test(a.texto)), alertas());
  const gastosAntes = caixaDoMes(mesAtual()).gastos;
  const prox = pagarConta(conta, { data: hoje() });
  ok('pagar conta: vira gasto no caixa', perto(caixaDoMes(mesAtual()).gastos, gastosAntes + 500), caixaDoMes(mesAtual()).gastos);
  ok('pagar conta: a do mês seguinte já fica criada', !!prox && prox.vencimento === addMesesData(conta.vencimento, 1) && !prox.pagoEm && prox.recorrente, prox);
  desfazerPagamento(conta);
  ok('desfazer pagamento: sai do caixa', perto(caixaDoMes(mesAtual()).gastos, gastosAntes) && !conta.pagoEm, caixaDoMes(mesAtual()).gastos);
  excluirConta(conta); if (prox) excluirConta(prox);
  const rec = criarConta({ tipo: 'receber', descricao: 'Empréstimo', valor: 200, vencimento: hoje() });
  pagarConta(rec, { data: hoje() });
  ok('receber conta avulsa: vira entrada', perto(caixaDoMes(mesAtual()).entradas, 200), caixaDoMes(mesAtual()).entradas);
  excluirConta(rec);
  ok('excluir conta recebida: a entrada sai', perto(caixaDoMes(mesAtual()).entradas, 0) && !S.contas.length, caixaDoMes(mesAtual()).entradas);
  ok('31/01 + 1 mês = 28/02', addMesesData('2026-01-31', 1) === '2026-02-28', addMesesData('2026-01-31', 1));

  // 21. sócios
  const ret1 = put('lancamentos', { data: hoje(), tipo: 'retirada', categoria: 'Retirada', descricao: 'Retirada', valor: 30, socio: '1' });
  const dv = divisaoSocios(mesAtual(), mesAtual());
  ok('sócios: meio a meio', perto(dv.socios[0].parte, dv.resultado / 2) && perto(dv.socios[1].parte, dv.resultado / 2), dv);
  ok('sócios: retirada de cada um', perto(dv.socios[0].retirado, 30) && perto(dv.socios[1].retirado, 0) && perto(dv.semSocio, 10), dv);
  rm('lancamentos', ret1.id);

  // 22. acabamento
  const PA = put('produtos', { nome: 'Vaso pintado', materiais: [{ filamentoId: F.id, pesoG: 20 }], horas: 1, maoObraMin: 0, acabamento: true, estoque: 0 });
  const OA = novaOrdem({ produtoId: PA.id, qtd: 2 }), fAntes = F.estoqueG, hAntes = horimetro();
  iniciarOrdem(OA); concluirOrdem(OA);
  ok('acabamento: impressão terminada vai para Em acabamento', OA.status === 'acabamento' && PA.estoque === 0 && perto(F.estoqueG, fAntes - 40), [OA.status, PA.estoque, F.estoqueG]);
  ok('acabamento: sai da fila e conta no horímetro', !filaProducao().some(x => x.o.id === OA.id) && ordensEmAcabamento().some(o => o.id === OA.id) && perto(horimetro(), hAntes + 2), horimetro());
  concluirOrdem(OA);
  ok('acabamento pronto: peças no estoque', OA.status === 'concluido' && PA.estoque === 2, [OA.status, PA.estoque]);
  reabrirOrdem(OA, 'acabamento');
  ok('reabrir para o acabamento', OA.status === 'acabamento' && PA.estoque === 0 && perto(F.estoqueG, fAntes - 40), [OA.status, PA.estoque]);
  excluirOrdem(OA);
  ok('excluir ordem em acabamento devolve o material', perto(F.estoqueG, fAntes) && perto(horimetro(), hAntes), F.estoqueG);

  // 23. estoque mínimo
  PA.estoqueMinimo = 5; put('produtos', PA);
  let sg = sugestoesProducao().find(s => s.p.id === PA.id);
  ok('estoque mínimo: sugere produzir', !!sg && sg.falta === 5, sg);
  const OB = novaOrdem({ produtoId: PA.id, qtd: 3 });
  sg = sugestoesProducao().find(s => s.p.id === PA.id);
  ok('estoque mínimo: conta o que já está em produção', !!sg && sg.falta === 2, sg);
  ok('estoque mínimo: aviso', alertas().some(a => /Abaixo do mínimo: Vaso pintado/.test(a.texto)), 0);
  excluirOrdem(OB);

  // 24. sinal do orçamento e venda no formato antigo
  const tS = totalOrcamento({ itens: [{ qtd: 1, precoUnit: 200 }], desconto: 0, sinalPct: 50 });
  ok('orçamento: sinal e restante', tS.sinal === 100 && tS.restante === 100, tS);
  const antiga = put('vendas', { id: uid(), data: hoje(), produtoId: P3.id, produtoNome: P3.nome, qtd: 2, canalId: 'direta', canalNome: 'Instagram / WhatsApp',
    precoUnit: 25, custoUnit: 3, bruto: 50, taxa: 0, frete: 0, imposto: 3, lucro: 41, criadoEm: agoraISO() });
  ok('venda antiga: vira um item', itensVenda(antiga).length === 1 && itensVenda(antiga)[0].qtd === 2 && resumoVendas([antiga]).custo === 6, itensVenda(antiga));
  registrarDevolucao(antiga, { item: 0, qtd: 1, custoExtra: 0 });
  ok('venda antiga: devolução funciona', antiga.qtd === 1 && perto(antiga.bruto, 25) && Array.isArray(antiga.itens) && !('produtoId' in antiga), antiga);
  rm('vendas', antiga.id);

  // 25. venda a prazo: o caixa conta o que entrou; pagamento parcial e desconto
  const pedAPrazo = registrarVenda({ data: hoje(), canalId: 'direta', frete: 0, itens: [{ produtoId: P3.id, qtd: 1, precoUnit: 100 }] });
  const contaPed = criarConta({ tipo: 'receber', descricao: 'Pedido a prazo', valor: 100, vencimento: addDias(hoje(), 10), origem: 'venda', origemId: pedAPrazo.id, parte: 'saldo' });
  const cx0 = caixaDoMes(mesAtual());
  ok('a prazo: só entra no caixa quando o cliente paga', perto(cx0.aPrazo, 100) && perto(cx0.recebidoContas, 0), [cx0.aPrazo, cx0.recebidoContas]);
  pagarConta(contaPed, { data: hoje(), valor: 60, parcial: true });
  const restoPed = S.contas.find(c => c.origemId === pedAPrazo.id && !c.pagoEm);
  ok('pagamento parcial: o que falta continua em aberto', !!restoPed && perto(restoPed.valor, 40) && perto(contaPed.valor, 60), [restoPed, contaPed.valor]);
  ok('pagamento parcial: o caixa recebe só o que entrou', perto(caixaDoMes(mesAtual()).liquido - cx0.liquido, 60), caixaDoMes(mesAtual()).liquido - cx0.liquido);
  pagarConta(restoPed, { data: hoje(), valor: 30 });
  ok('desconto: a conta fecha e entra só o que foi pago', !contasAbertas('receber').some(c => c.origemId === pedAPrazo.id) && perto(caixaDoMes(mesAtual()).recebidoContas, 90), caixaDoMes(mesAtual()).recebidoContas);
  ok('a prazo: "ainda a receber" só conta o que o cliente não pagou', perto(cx0.aPrazoAberto, 100) && perto(caixaDoMes(mesAtual()).aPrazoAberto, 0), [cx0.aPrazoAberto, caixaDoMes(mesAtual()).aPrazoAberto]);
  const pedDev = registrarVenda({ data: hoje(), canalId: 'direta', frete: 0, itens: [{ produtoId: P3.id, qtd: 2, precoUnit: 50 }] });
  const contaDev = criarConta({ tipo: 'receber', descricao: 'Pedido com devolução', valor: 100, vencimento: hoje(), origem: 'venda', origemId: pedDev.id });
  registrarDevolucao(pedDev, { item: 0, qtd: 1 });
  ok('devolução abate o que o cliente deve', perto(byId('contas', contaDev.id).valor, 50), byId('contas', contaDev.id));
  desfazerDevolucao(pedDev, pedDev.devolucoes[0].id);
  ok('desfazer a devolução volta o valor para a conta', perto(byId('contas', contaDev.id).valor, 100), byId('contas', contaDev.id));
  excluirVenda(pedDev); excluirVenda(pedAPrazo);
  ok('excluir os pedidos leva as contas junto', !S.contas.some(c => c.origemId === pedDev.id || c.origemId === pedAPrazo.id), S.contas.length);

  // 26. conta que repete: mesmo dia do mês e ids fixos (dois aparelhos não duplicam)
  const aluguel = criarConta({ tipo: 'pagar', descricao: 'Aluguel 31', valor: 100, vencimento: '2026-01-31', recorrente: true });
  const fev = pagarConta(aluguel, { data: '2026-01-31' }), mar = pagarConta(fev, { data: '2026-02-28' });
  ok('conta que repete volta para o dia 31', fev.vencimento === '2026-02-28' && mar.vencimento === '2026-03-31', [fev.vencimento, mar.vencimento]);
  ok('conta que repete: ids fixos', fev.id === aluguel.id + '-202602' && !!byId('lancamentos', 'pg-' + aluguel.id), fev.id);
  const outroAparelho = { ...aluguel, pagoEm: '', valorPago: 0, lancamentoId: '' };
  const segunda = pagarConta(outroAparelho, { data: '2026-01-31' });
  ok('pagar a mesma conta em outro aparelho não duplica', segunda === null && S.lancamentos.filter(l => l.contaId === aluguel.id).length === 1 &&
    S.contas.filter(c => c.id === aluguel.id + '-202602').length === 1, [segunda, S.lancamentos.filter(l => l.contaId === aluguel.id).length]);
  S.contas.filter(c => c.id === aluguel.id || c.serie === aluguel.id).forEach(c => excluirConta(c));
  ok('excluir as contas tira os lançamentos', !S.lancamentos.some(l => String(l.contaId || '').startsWith(aluguel.id)), 0);

  // 27. peças que estragaram no acabamento
  const OR = novaOrdem({ produtoId: PA.id, qtd: 1 }), fR = F.estoqueG, hR = horimetro(), nFalhas = S.falhas.length;
  iniciarOrdem(OR); concluirOrdem(OR); refazerOrdem(OR);
  ok('estragou no acabamento: filamento continua gasto e vai para Falhas', perto(F.estoqueG, fR - 20) && S.falhas.length === nFalhas + 1 && OR.status === 'fila', [F.estoqueG, S.falhas.length, OR.status]);
  ok('estragou no acabamento: as horas continuam no horímetro', perto(horimetro(), hR + 1), horimetro());
  excluirFalha(S.falhas.find(x => x.semBaixa));
  ok('excluir essa falha não devolve filamento', perto(F.estoqueG, fR - 20), F.estoqueG);
  excluirOrdem(OR);

  // 28. copiar fixos: a retirada de cada sócio é uma
  const mesAnt = addMeses(mesAtual(), -1);
  put('lancamentos', { id: 'fx1', data: mesAnt + '-05', tipo: 'retirada', categoria: 'Retirada', descricao: 'Retirada do mês', valor: 10, socio: '1', fixo: true });
  put('lancamentos', { id: 'fx2', data: mesAnt + '-05', tipo: 'retirada', categoria: 'Retirada', descricao: 'Retirada do mês', valor: 10, socio: '2', fixo: true });
  put('lancamentos', { id: 'fx3', data: mesAtual() + '-05', tipo: 'retirada', categoria: 'Retirada', descricao: 'Retirada do mês', valor: 10, socio: '1', fixo: true });
  ok('copiar fixos: copia a retirada do outro sócio', copiarFixos(mesAtual()) === 1, 0);
  S.lancamentos.filter(l => l.descricao === 'Retirada do mês').map(l => l.id).forEach(id => rm('lancamentos', id));

  // 30. PDF do orçamento: arquivo de verdade, montado no navegador
  ok('pdf: tabelas de largura completas', pdfLarguras.F1.length === 224 && pdfLarguras.F2.length === 224, [pdfLarguras.F1.length, pdfLarguras.F2.length]);
  ok('pdf: acentos na WinAnsi', pdfCodificar('Orçamento nº 7 – São João') === 'Or\xe7amento n\xba 7 \x96 S\xe3o Jo\xe3o', pdfCodificar('Orçamento nº 7 – São João'));
  const semWinAnsi = 'ŭ ﬁ 中' + String.fromCharCode(0x200b);
  ok('pdf: fora da WinAnsi vira a letra simples ou ?', pdfCodificar(semWinAnsi) === 'u fi ?', pdfCodificar(semWinAnsi));
  ok('pdf: emoji some do texto', pdfCodificar('Natal🎄✨👍🏽🇧🇷❤️!') === 'Natal!' && pdfCodificar('© ® ™') === '\xa9 \xae \x99', [pdfCodificar('Natal🎄✨👍🏽🇧🇷❤️!'), pdfCodificar('© ® ™')]);
  ok('pdf: largura da Helvetica', perto(pdfMedir('Total', 'F2', 10), 23.89, 0.001) && perto(pdfMedir('R$ 1', 'F1', 10), 21.12, 0.001), [pdfMedir('Total', 'F2', 10), pdfMedir('R$ 1', 'F1', 10)]);
  const textoLongo = 'Peça personalizada com nome gravado em relevo e acabamento pintado à mão '.repeat(3) + 'Supercalifragilisticexpialidocious'.repeat(3);
  const quebradas = pdfQuebrar(textoLongo + '\n\nSegunda linha', 'F1', 10, 200);
  ok('pdf: quebra respeita a largura', quebradas.length > 4 && quebradas.every(l => pdfMedir(l, 'F1', 10) <= 200.001), quebradas);
  ok('pdf: quebra mantém as linhas digitadas', quebradas.slice(-2).join('|') === '|Segunda linha', quebradas.slice(-2));
  ok('pdf: nome do arquivo sem caractere proibido', pdfNomeArquivo('Orçamento 7 - A/B: "C" <D>?') === 'Orçamento 7 - A-B- -C- -D-.pdf', pdfNomeArquivo('Orçamento 7 - A/B: "C" <D>?'));
  const orcPdf = put('orcamentos', { id: 'orcpdf', numero: 99, data: hoje(), validade: addDias(hoje(), 7), clienteNome: 'Cliente (Teste) \\ PDF', prazo: '5 dias', pagamento: 'Pix', status: 'aberto', desconto: 5, sinalPct: 50,
    obs: 'Linha 1\nLinha 2', itens: Array.from({ length: 70 }, (_, i) => ({ produtoId: '', descricao: 'Item ' + (i + 1) + ' com descrição', qtd: 1, precoUnit: 10 })) });
  const dPdf = comDadosOrcamento(orcPdf);
  ok('pdf: dados do orçamento', dPdf.total === brl(695) && dPdf.desconto === brl(-5) && dPdf.itens.length === 70 && !!dPdf.sinal && dPdf.sinal.valor === brl(347.5), dPdf);
  const lerPdf = bytes => Array.from(bytes, b => String.fromCharCode(b)).join('');
  const conferirPdf = (txt, nome) => {
    const sx = Number((/startxref\n(\d+)\n%%EOF\n$/.exec(txt) || [])[1]);
    const pos = txt.slice(sx).split('\n').slice(3).filter(l => / n $/.test(l)).map(l => Number(l.slice(0, 10)));
    ok(nome + ': começo e fim do arquivo', txt.startsWith('%PDF-1.4\n') && txt.endsWith('%%EOF\n'), txt.slice(0, 12));
    ok(nome + ': startxref aponta para a tabela', txt.slice(sx, sx + 5) === 'xref\n', sx);
    ok(nome + ': cada objeto está onde a tabela diz', pos.length > 5 && pos.every((p, i) => txt.startsWith((i + 1) + ' 0 obj\n', p)), pos.slice(0, 6));
    ok(nome + ': tamanho de cada stream confere', [...txt.matchAll(/\/Length (\d+) >>\nstream\n/g)].every(m => txt.startsWith('\nendstream', m.index + m[0].length + Number(m[1]))), 0);
  };
  const semLogo = lerPdf(pdfOrcamento(dPdf, null));
  conferirPdf(semLogo, 'pdf sem logo');
  const nPaginas = Number((/\/Count (\d+)/.exec(semLogo) || [])[1]);
  ok('pdf: 70 itens viram mais de uma página', nPaginas >= 2 && (semLogo.match(/\/Type \/Page\b/g) || []).length === nPaginas && semLogo.includes('(P\xe1gina 2 de ' + nPaginas + ')'), nPaginas);
  ok('pdf: parênteses e barra escapados', semLogo.includes('(Cliente \\(Teste\\) \\\\ PDF)'), 0);
  const logoNexos = await pdfPrepararLogo('');
  ok('pdf: logo da Nexos vira JPEG', !!logoNexos && logoNexos.dados.startsWith('\xff\xd8') && logoNexos.alturaPt === 60 && logoNexos.larguraPt > 60, logoNexos && [logoNexos.w, logoNexos.h]);
  const telaLogo = document.createElement('canvas'); telaLogo.width = 400; telaLogo.height = 100;
  telaLogo.getContext('2d').fillRect(0, 0, 40, 40);
  const logoPropria = await pdfPrepararLogo(telaLogo.toDataURL('image/png'));
  ok('pdf: logo do perfil cabe na caixa', !!logoPropria && logoPropria.larguraPt <= 170.001 && logoPropria.alturaPt <= 64.001, logoPropria && [logoPropria.larguraPt, logoPropria.alturaPt]);
  const comLogo = lerPdf(pdfOrcamento(dPdf, logoNexos));
  conferirPdf(comLogo, 'pdf com logo');
  ok('pdf: logo entra como imagem JPEG', comLogo.includes('/Subtype /Image') && comLogo.includes('/DCTDecode') && comLogo.includes('/Im1 Do'), 0);
  ok('pdf: símbolos com equivalente legível', pdfCodificar('≈ → ≤ ≥ ✓ ★ ⅓') === '~ -> <= >= \x95 * 1/3' && pdfCodificar('200 μm ⌀ ☐ ↑↓ ▲') === '200 \xb5m \xd8 [ ] ^v \x95',
    [pdfCodificar('≈ → ≤ ≥ ✓ ★ ⅓'), pdfCodificar('200 μm ⌀ ☐ ↑↓ ▲')]);
  const recuadas = pdfQuebrar('Itens:\n   - primeiro\n\t- segundo', 'F1', 10, 300);
  ok('pdf: recuo das observações continua', recuadas.join('|') === 'Itens:|\xa0\xa0\xa0- primeiro|\xa0\xa0\xa0\xa0- segundo', recuadas);
  // desde a versão 25 (centavos exatos no orçamento), o valor un. aparece sempre com 2 casas, arredondado ao centavo como a conta do total
  // (a fração de centavo saiu de comPrecoTxt); a quantidade continua como foi digitada
  ok('pdf: quantidade e valor como digitados', comQtdTxt(0.335) === '0,335' && comPrecoTxt(99.9) === brl(99.9) &&
    comPrecoTxt(0.335) === brl(0.34) && comPrecoTxt(1.005) === brl(1.01), [comQtdTxt(0.335), comPrecoTxt(0.335), comPrecoTxt(1.005)]);
  ok('pdf: a logo fica pronta uma vez só', pdfPrepararLogo('') === pdfPrepararLogo(''), 0);
  // item maior que uma página: continua nas seguintes (nada some) e a tabela não fica sozinha no fim da página 1
  const itemGigante = 'COMECO-DO-ITEM ' + Array.from({ length: 160 }, (_, i) => 'Etapa ' + (i + 1) + ': modelagem, impressão e acabamento.').join(' ') + ' FIM-DO-ITEM';
  const dGigante = { ...dPdf, itens: [{ descricao: itemGigante, qtd: '1', unit: brl(10), total: brl(10) }], obs: '',
    rodape: Array.from({ length: 30 }, (_, i) => 'Contato número ' + (i + 1)).join(' · ') };
  const gigante = lerPdf(pdfOrcamento(dGigante, null));
  conferirPdf(gigante, 'pdf com item gigante');
  const conteudos = [...gigante.matchAll(/<< \/Length (\d+) >>\nstream\n/g)].map(m => gigante.substr(m.index + m[0].length, Number(m[1])));
  ok('pdf: item gigante começa na página 1 e sai inteiro', conteudos.length >= 3 && conteudos[0].includes('(COMECO-DO-ITEM') && gigante.includes('FIM-DO-ITEM)'), conteudos.length);
  ok('pdf: rodapé comprido termina em … sem ponto solto', gigante.includes(' \x85)') && !/\xb7\) Tj/.test(gigante), 0);
  rm('orcamentos', 'orcpdf');

  // 31. dois aparelhos: o "outro PC" grava direto no banco local da demonstração (mesmas regras da função gravar)
  const pausa = (ms = 150) => new Promise(r => setTimeout(r, ms));
  const outroPC = grupos => { const e = DBDemo._ler(); const r = bancoGravar(e, grupos, agoraISO()); localStorage.setItem(DEMO_KEY, JSON.stringify(e)); return r; };
  const noBanco = (c, i) => { const l = DBDemo._ler().linhas[c + '/' + i]; return l ? l.d : null; };
  await pausa();
  const X = put('produtos', { nome: 'Peça dois PCs', materiais: [{ filamentoId: F.id, pesoG: 10 }], horas: 1, estoque: 10, precos: { direta: 30 } });
  await pausa();
  outroPC([{ n: 1, ops: [{ c: 'produtos', i: X.id, t: 'mudar', p: [{ a: { estoque: 5 } }] }] }]);           // outro PC produziu 5
  registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: X.id, qtd: 3, precoUnit: 30 }] });  // este PC vende 3 sem saber
  ok('dois PCs: a tela mostra a venda na hora', byId('produtos', X.id).estoque === 7, byId('produtos', X.id).estoque);
  await pausa();
  ok('dois PCs: estoque somado no banco (10 + 5 − 3)', noBanco('produtos', X.id).estoque === 12, noBanco('produtos', X.id).estoque);
  ok('dois PCs: a tela fica igual ao banco depois da resposta', byId('produtos', X.id).estoque === 12, byId('produtos', X.id).estoque);
  const ordemX = novaOrdem({ produtoId: X.id, qtd: 2 });
  await pausa();
  const filAntes = byId('filamentos', F.id).estoqueG;
  outroPC([{ n: 2, ops: [{ c: 'ordens', i: ordemX.id, t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] }] }]);
  concluirOrdem(byId('ordens', ordemX.id));                                                                 // este PC conclui em cima da versão velha
  await pausa();
  ok('dois PCs: movimento em cima de versão velha volta inteiro', noBanco('ordens', ordemX.id).status === 'imprimindo' && byId('ordens', ordemX.id).status === 'imprimindo', [noBanco('ordens', ordemX.id).status, byId('ordens', ordemX.id).status]);
  ok('dois PCs: e o material que ele baixaria não sai', byId('filamentos', F.id).estoqueG === filAntes && noBanco('filamentos', F.id).estoqueG === filAntes, [filAntes, byId('filamentos', F.id).estoqueG]);
  ok('dois PCs: aviso explica o que houve', $$('#toasts .toast').some(t => /Outro aparelho mudou a ordem/.test(t.textContent)), $$('#toasts .toast').map(t => t.textContent).slice(-2));
  const nPrevisto = proximoNumeroPedido();
  outroPC([{ n: 3, ops: [{ c: 'vendas', i: 'vendaOutroPC', t: 'novo', d: { numero: nPrevisto, itens: [], devolucoes: [] } }] }]);
  const vMeu = registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: X.id, qtd: 1, precoUnit: 30 }] });
  criarConta({ tipo: 'receber', descricao: `Pedido nº ${vMeu.numero} — teste`, valor: 30, vencimento: hoje(), origem: 'venda', origemId: vMeu.id, parte: 'saldo' });
  await pausa(300);
  const contaMinha = S.contas.find(c => c.origemId === vMeu.id);
  ok('dois PCs: número repetido vira o próximo', byId('vendas', vMeu.id).numero === nPrevisto + 1 && noBanco('vendas', vMeu.id).numero === nPrevisto + 1, [nPrevisto, byId('vendas', vMeu.id).numero]);
  ok('dois PCs: a conta acompanha o número novo', contaMinha && contaMinha.descricao === `Pedido nº ${nPrevisto + 1} — teste` && noBanco('contas', contaMinha.id).descricao === contaMinha.descricao, contaMinha && contaMinha.descricao);
  const Y = put('produtos', { nome: 'Produto Y', categoria: 'A', materiais: [{ filamentoId: F.id, pesoG: 5 }], horas: 1, estoque: 4 });
  await pausa();
  cadEditarProduto(Y.id);
  outroPC([{ n: 4, ops: [{ c: 'produtos', i: Y.id, t: 'mudar', p: [{ s: { categoria: 'B' }, a: { estoque: -1 } }] }] }]);
  $('#modal [name="nome"]').value = 'Produto Y2';
  $('#modal form').requestSubmit();
  await pausa(300);
  ok('dois PCs: formulário grava só o que a pessoa mudou', noBanco('produtos', Y.id).nome === 'Produto Y2' && noBanco('produtos', Y.id).categoria === 'B' && noBanco('produtos', Y.id).estoque === 3, noBanco('produtos', Y.id));
  ok('dois PCs: e a tela fica com as duas mudanças', byId('produtos', Y.id).categoria === 'B' && byId('produtos', Y.id).nome === 'Produto Y2', byId('produtos', Y.id));
  outroPC([{ n: 5, ops: [{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { imposto: 9 } }] }] }]);
  S.config.kwh = 1.2; saveMeta('config');
  await pausa();
  ok('dois PCs: configuração grava só o campo mudado', noBanco('meta', 'config').imposto === 9 && noBanco('meta', 'config').kwh === 1.2 && S.config.imposto === 9, [noBanco('meta', 'config').imposto, S.config.imposto]);
  outroPC([{ n: 6, ops: [{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { imposto: 6 } }] }] }]);
  S.config.imposto = 6; saveMeta('config');
  const Z = put('clientes', { nome: 'Cliente Z' });
  await pausa();
  comEditarCliente(Z.id);
  outroPC([{ n: 7, ops: [{ c: 'clientes', i: Z.id, t: 'apagar' }] }]);
  $('#modal [name="nome"]').value = 'Cliente Z2';
  $('#modal form').requestSubmit();
  await pausa(300);
  ok('dois PCs: edição de algo excluído no outro PC não recria', !noBanco('clientes', Z.id) && !byId('clientes', Z.id), noBanco('clientes', Z.id));
  if ($('#modal.open')) fecharModal();
  const g1 = await DBDemo.gravarLote([{ n: 1, id: 'teste-repetido', ops: [{ c: 'produtos', i: X.id, t: 'mudar', p: [{ a: { estoque: 1 } }] }] }]);
  const g2 = await DBDemo.gravarLote([{ n: 1, id: 'teste-repetido', ops: [{ c: 'produtos', i: X.id, t: 'mudar', p: [{ a: { estoque: 1 } }] }] }]);
  ok('dois PCs: o mesmo grupo reenviado não grava duas vezes', g1[0].ok && g2[0].ja && noBanco('produtos', X.id).estoque === 12, [g2[0], noBanco('produtos', X.id).estoque]);
  ok('dois PCs: diferença de campo vira soma no estoque e o id nunca muda',
    iguais(diferenca('produtos', { id: 'a', estoque: 2, nome: 'x' }, { id: 'b', estoque: 5, nome: 'y' }, {}, null), { s: { nome: 'y' }, a: { estoque: 3 } }), 0);
  await carregarTudo();                                    // a gravação direta acima não passou pela tela: relê do banco
  // editar pela janela a quantidade de uma ordem já concluída: continua concluída e o estoque é refeito uma vez
  const W = put('produtos', { nome: 'Produto W', materiais: [{ filamentoId: F.id, pesoG: 10 }], horas: 1, estoque: 0 });
  const oW = novaOrdem({ produtoId: W.id, qtd: 2 });
  await pausa();
  concluirOrdem(byId('ordens', oW.id));
  await pausa();
  const filW = byId('filamentos', F.id).estoqueG;
  opEditarOrdem(oW.id);
  $('#modal [name="qtd"]').value = '3';
  $('#modal form').requestSubmit();
  await pausa(300);
  const oW2 = noBanco('ordens', oW.id);
  ok('editar ordem concluída pela janela: continua concluída, com custo e data', oW2.status === 'concluido' && oW2.qtd === 3 && oW2.custoUnit > 0 && !!oW2.fim && byId('ordens', oW.id).status === 'concluido', [oW2.status, oW2.custoUnit, oW2.fim]);
  ok('editar ordem concluída pela janela: estoque e filamento refeitos uma vez', noBanco('produtos', W.id).estoque === 3 && noBanco('filamentos', F.id).estoqueG === filW - 10, [noBanco('produtos', W.id).estoque, filW, noBanco('filamentos', F.id).estoqueG]);
  // estoque digitado no formulário com o banco já diferente do que a janela mostrava: não soma, volta com aviso
  cadEditarProduto(W.id);
  outroPC([{ n: 8, ops: [{ c: 'produtos', i: W.id, t: 'mudar', p: [{ a: { estoque: -1 } }] }] }]);   // outro PC vendeu 1
  $('#modal [name="estoque"]').value = '10';
  $('#modal form').requestSubmit();
  await pausa(300);
  ok('estoque digitado: outra mudança no meio faz a correção voltar (não soma)', noBanco('produtos', W.id).estoque === 2 && byId('produtos', W.id).estoque === 2, [noBanco('produtos', W.id).estoque, byId('produtos', W.id).estoque]);
  cadEditarProduto(W.id);
  $('#modal [name="estoque"]').value = '10';
  $('#modal form').requestSubmit();
  await pausa(300);
  ok('estoque digitado: sem mudança no meio, vale o número digitado', noBanco('produtos', W.id).estoque === 10, noBanco('produtos', W.id).estoque);
  // gastos fixos: o que se repete no mês em dias diferentes é copiado todo; dois iguais no mesmo dia e com o mesmo valor
  // (duas parcelas, duas retiradas) também, nunca juntados, com aviso só na primeira cópia
  const mesAntFix = addMeses(mesAtual(), -1);
  ['05', '20'].forEach((dia, n) => put('lancamentos', { id: 'quinz' + n, data: mesAntFix + '-' + dia, tipo: 'retirada', categoria: 'Retirada', descricao: 'Pró-labore quinzenal', valor: 1000, fixo: true, socio: '1', criadoEm: agoraISO() }));
  ['dup0', 'dup1'].forEach(id => put('lancamentos', { id, data: mesAntFix + '-10', tipo: 'gasto', categoria: 'Outros', descricao: 'Internet repetida', valor: 99, fixo: true, criadoEm: agoraISO() }));
  await pausa();
  const infoFix = {};
  copiarFixos(mesAtual(), infoFix);
  const doMes = S.lancamentos.filter(l => noPeriodo(l.data, mesAtual(), mesAtual()));
  ok('gastos fixos: quinzenal copiado duas vezes e dois iguais no mesmo dia também (nada some)', doMes.filter(l => l.descricao === 'Pró-labore quinzenal').length === 2 && doMes.filter(l => l.descricao === 'Internet repetida').length === 2,
    doMes.map(l => l.descricao));
  ok('gastos fixos: a cópia avisa dos iguais', iguais(infoFix.iguais, ['Internet repetida']), infoFix.iguais);
  // cópia de um mês levada para outra data (internet de março paga adiantada, em fevereiro): copiar março não repete e diz
  // onde ela está; abril copia de novo, no dia de sempre
  put('lancamentos', { id: 'movida', data: '2032-02-10', tipo: 'gasto', categoria: 'Outros', descricao: 'Internet movida', valor: 120, fixo: true, criadoEm: agoraISO() });
  await pausa();
  copiarFixos('2032-03');
  const copiaMar = byId('lancamentos', 'fx-movida-203203');
  put('lancamentos', { ...copiaMar, data: '2032-02-27' });
  await pausa();
  const infoMov = {}, nMov = copiarFixos('2032-03', infoMov);
  copiarFixos('2032-04');
  const movidas = S.lancamentos.filter(l => l.descricao === 'Internet movida').map(l => l.data).sort();
  ok('gastos fixos: cópia levada para outro mês não é repetida, o aviso diz onde está e o mês seguinte continua no dia de sempre',
    nMov === 0 && iguais(infoMov.fora, [{ descricao: 'Internet movida', data: '2032-02-27' }]) && iguais(movidas, ['2032-02-10', '2032-02-27', '2032-04-10']),
    [nMov, infoMov.fora, movidas]);
  // paga atrasada: a cópia de fevereiro levada para 02/03 antes de copiar março; março ainda ganha a sua (no dia 10), e
  // abril segue a de março, não a atrasada
  put('lancamentos', { id: 'atrasada', data: '2033-01-10', tipo: 'gasto', categoria: 'Outros', descricao: 'Aluguel atrasado', valor: 1000, fixo: true, criadoEm: agoraISO() });
  await pausa();
  copiarFixos('2033-02');
  put('lancamentos', { ...byId('lancamentos', 'fx-atrasada-203302'), data: '2033-03-02' });
  await pausa();
  const nAtr = copiarFixos('2033-03');
  copiarFixos('2033-04');
  const atrasadas = S.lancamentos.filter(l => l.descricao === 'Aluguel atrasado').map(l => l.data).sort();
  ok('gastos fixos: cópia paga atrasada no mês seguinte não impede a cópia desse mês, e a série segue no dia de sempre',
    nAtr === 1 && iguais(atrasadas, ['2033-01-10', '2033-03-02', '2033-03-10', '2033-04-10']), [nAtr, atrasadas]);
  ok('gastos fixos: a sugestão do rateio conta a cópia pelo mês dela, não pelo dia do pagamento',
    caixaDoMes('2033-02').fixos === 1000 && caixaDoMes('2033-03').fixos === 1000, [caixaDoMes('2033-02').fixos, caixaDoMes('2033-03').fixos]);
  // com o mês seguinte já copiado, a atrasada (paga com multa) não vira a fonte do outro mês: segue o valor de agora
  put('lancamentos', { id: 'multa', data: '2034-01-10', tipo: 'gasto', categoria: 'Outros', descricao: 'Internet com multa', valor: 100, fixo: true, criadoEm: agoraISO() });
  await pausa();
  copiarFixos('2034-02'); copiarFixos('2034-03');
  put('lancamentos', { ...byId('lancamentos', 'fx-multa-203402'), data: '2034-03-05', valor: 105 });
  await pausa();
  copiarFixos('2034-04');
  const abrilMulta = S.lancamentos.filter(l => l.descricao === 'Internet com multa' && noPeriodo(l.data, '2034-04', '2034-04')).map(l => [l.data, l.valor]);
  ok('gastos fixos: a cópia paga atrasada com multa não vira a fonte do mês seguinte', iguais(abrilMulta, [['2034-04-10', 100]]), abrilMulta);
  // fixos nos dias 30 e 31 de janeiro: em fevereiro os dois caem no dia 28 e continuam dois; em março voltam aos dias 30 e 31
  ['30', '31'].forEach((dia, n) => put('lancamentos', { id: 'diar' + n, data: '2031-01-' + dia, tipo: 'gasto', categoria: 'Outros', descricao: 'Diarista fim de mês', valor: 150, fixo: true, criadoEm: agoraISO() }));
  await pausa();
  const diarista = mes => S.lancamentos.filter(l => l.descricao === 'Diarista fim de mês' && noPeriodo(l.data, mes, mes)).map(l => l.data).sort();
  copiarFixos('2031-02'); copiarFixos('2031-03'); copiarFixos('2031-04');
  ok('gastos fixos: dois fixos que o mês curto junta no mesmo dia continuam dois nos meses seguintes',
    iguais(diarista('2031-02'), ['2031-02-28', '2031-02-28']) && iguais(diarista('2031-03'), ['2031-03-30', '2031-03-31']) && iguais(diarista('2031-04'), ['2031-04-30', '2031-04-30']),
    [diarista('2031-02'), diarista('2031-03'), diarista('2031-04')]);
  // "Feito" na mesma manutenção nos dois PCs, com as janelas abertas na mesma contagem do item: registra uma vez só
  const itM = put('manutItens', { nome: 'Item dois PCs', intervaloH: 100, ultimaH: 0 });
  await pausa();
  opFeito(itM.id);
  outroPC([{ n: 9, ops: [{ c: 'manutHist', i: ('mh-' + itM.id).slice(0, 40) + '-0', t: 'novo', d: { data: hoje(), itemId: itM.id, descricao: 'feito no outro PC', custo: 0 } },
    { c: 'manutItens', i: itM.id, t: 'mudar', p: [{ s: { feitos: 1 } }] }] }]);
  $('#modal form').requestSubmit();
  await pausa(300);
  const histBanco = Object.values(DBDemo._ler().linhas).filter(l => l.d.itemId === itM.id && /^mh-/.test(l.d.id));
  ok('manutenção feita nos dois PCs: o segundo não registra em dobro', histBanco.length === 1 && histBanco[0].d.descricao === 'feito no outro PC', histBanco.map(l => l.d.descricao));
  if ($('#modal.open')) fecharModal();
  await carregarTudo();
  // um PC só: dois "Feito" seguidos sem impressão no meio, apagar um registro errado e refazer, e o item excluído e
  // criado de novo com o mesmo código: todos registram
  const itN = put('manutItens', { id: 'item-feito-seguido', nome: 'Item feito seguido', intervaloH: 100, ultimaH: horimetro() });
  await pausa();
  const feito = async () => { opFeito(itN.id); $('#modal form').requestSubmit(); await pausa(200); if ($('#modal.open')) fecharModal(); };
  const doItem = () => Object.values(DBDemo._ler().linhas).filter(l => l.d.itemId === itN.id && /^mh-/.test(l.d.id)).map(l => l.d.id).sort();
  await feito(); await feito();
  ok('manutenção: dois "Feito" seguidos no mesmo item registram os dois', doItem().length === 2 && byId('manutItens', itN.id).feitos === 2, [doItem(), byId('manutItens', itN.id).feitos]);
  rm('manutHist', doItem()[1]);
  await pausa();
  await feito();
  ok('manutenção: apagar um registro errado e refazer registra de novo', doItem().length === 2, doItem());
  rm('manutItens', itN.id);
  await pausa();
  put('manutItens', { id: 'item-feito-seguido', nome: 'Item feito seguido', intervaloH: 100, ultimaH: horimetro() });
  await pausa();
  await feito();
  ok('manutenção: item excluído e criado de novo com o mesmo código também registra', doItem().length === 3, doItem());
  // editar o item com a janela aberta enquanto o outro PC dá "Feito": sem mexer no horímetro, o "Feito" dele continua
  const itE = put('manutItens', { id: 'item-editado', nome: 'Item editado', intervaloH: 100, ultimaH: 0.28 });
  await pausa();
  opEditarItem(itE.id);
  outroPC([{ n: 10, ops: [{ c: 'manutItens', i: itE.id, t: 'mudar', p: [{ s: { ultimaH: 50, feitos: 1 } }] }] }]);
  await carregarTudo(true);
  $('#modal [name="intervaloH"]').value = '120';
  $('#modal form').requestSubmit();
  await pausa(300);
  const itBanco = noBanco('manutItens', itE.id) || {};
  ok('manutenção: editar o item não desfaz o "Feito" que o outro PC deu com a janela aberta', itBanco.ultimaH === 50 && itBanco.intervaloH === 120 && itBanco.feitos === 1, itBanco);
  if ($('#modal.open')) fecharModal();
  // salvamento que grava o mesmo registro duas vezes (editar ordem já impressa): campo que a pessoa não mexeu não volta
  // ao valor de quando a janela abriu, e o que a primeira gravação mudou continua valendo
  const snapO = { id: 'o', obs: 'nº 3', status: 'concluido', qtd: 2 };
  ok('formulário: 1ª gravação do registro só leva o que a pessoa mexeu',
    iguais(diferenca('ordens', { id: 'o', obs: 'nº 4', status: 'concluido', qtd: 2 }, { id: 'o', obs: 'nº 3', status: 'fila', qtd: 2 }, {}, { snap: snapO }, undefined), { s: { status: 'fila' } }), 0);
  ok('formulário: na 2ª gravação a observação acertada fica, e status e quantidade entram',
    iguais(diferenca('ordens', { id: 'o', obs: 'nº 4', status: 'fila', qtd: 2 }, { id: 'o', obs: 'nº 3', status: 'concluido', qtd: 3 }, {}, { snap: snapO }, { t: 'mudar', p: [{ s: { status: 'fila' } }] }), { s: { status: 'concluido', qtd: 3 } }), 0);

  // 32. versão 17, etapa 1: nada em dobro (código fixo em sugestão, falha, compra e reposição; ordem e pedido iguais perguntam),
  // Desfazer, avisos e o cursor ao abrir a janela. O "outro PC" grava direto no banco local, como na seção 31.
  // tenta(nomes, fn): se o bloco der erro (ex.: função que o código antigo não tem), cada verificação dele que faltou conta como falha
  const tenta = async (nomes, fn) => {
    const ja = R.length;
    try { await fn(); } catch (e) {
      const feitos = R.slice(ja).map(x => x.replace(/^(OK {2}|FALHOU )/, '').split(' -> ')[0]);
      nomes.filter(n => !feitos.includes(n)).forEach(n => ok(n, false, 'erro: ' + String(e && e.message || e)));
    }
    if ($('#modal.open')) { if (FORM) FORM.sujo = false; fecharModal(); }
  };
  await carregarTudo();
  const dia32 = hoje().replace(/-/g, ''), linhas32 = filtro => Object.values(DBDemo._ler().linhas).filter(l => filtro(l.d));
  const bancoTexto = () => { const e = DBDemo._ler().linhas, o = {}; Object.keys(e).sort().forEach(k => { o[k] = e[k].d; }); return JSON.stringify(o); };
  const avisos32 = () => $$('#toasts .toast').map(t => t.textContent);
  put('filamentos', { id: 'fil-e1', nome: 'PLA Etapa Um', tipo: 'PLA', cor: '#123456', precoKg: 100, estoqueG: 1000 });
  put('insumos', { id: 'ins-e1', nome: 'Caixa Etapa Um', unidade: 'un', custo: 1, estoque: 10, minimo: 0 });
  put('produtos', { id: 'prod-e1', nome: 'Vaso Etapa Um', materiais: [{ filamentoId: 'fil-e1', pesoG: 10 }], horas: 1, estoque: 0, estoqueMinimo: 4, precos: { direta: 30 } });
  put('produtos', { id: 'prod-e1b', nome: 'Luminária Etapa Um', materiais: [{ filamentoId: 'fil-e1', pesoG: 20 }], horas: 1, estoque: 5, precos: { direta: 50 } });
  await pausa();
  const dCompra = { data: hoje(), filamentoId: 'fil-e1', fornecedorId: '', pesoG: 1000, valor: 104.5 };
  await tenta(['nada em dobro: o código da compra é o material, o dia, o peso, o valor e um contador', 'nada em dobro: registrarCompra aceita o código de fora',
    'nada em dobro: a mesma compra feita no outro PC entra uma vez (estoque +1 kg uma vez)', 'nada em dobro: o aviso diz que o outro aparelho já registrou e nada entrou em dobro',
    'nada em dobro: com a primeira já na tela, a segunda compra igual ganha outro código e entra'], async () => {
    const cod = codigoCompra(dCompra);
    ok('nada em dobro: o código da compra é o material, o dia, o peso, o valor e um contador', cod === `cp-fil-e1-${dia32}-100000-10450-0`, cod);
    outroPC([{ n: 11, ops: [{ c: 'compras', i: cod, t: 'novo', d: { ...dCompra, precoKg: 104.5, obs: '', criadoEm: agoraISO() } }, { c: 'filamentos', i: 'fil-e1', t: 'mudar', p: [{ a: { estoqueG: 1000 } }] }] }]);
    const c = registrarCompra({ ...dCompra, id: cod });                                   // este PC salva a mesma compra sem saber
    ok('nada em dobro: registrarCompra aceita o código de fora', c.id === cod, c.id);
    await pausa(300);
    ok('nada em dobro: a mesma compra feita no outro PC entra uma vez (estoque +1 kg uma vez)', noBanco('filamentos', 'fil-e1').estoqueG === 2000 && byId('filamentos', 'fil-e1').estoqueG === 2000 &&
      linhas32(d => /^cp-fil-e1-/.test(d.id)).length === 1, [noBanco('filamentos', 'fil-e1').estoqueG, byId('filamentos', 'fil-e1').estoqueG]);
    ok('nada em dobro: o aviso diz que o outro aparelho já registrou e nada entrou em dobro', avisos32().some(t => /Outro aparelho já tinha registrado a compra de 1 kg de PLA Etapa Um\. Nada foi gravado em dobro/.test(t)), avisos32().slice(-2));
    ok('nada em dobro: com a primeira já na tela, a segunda compra igual ganha outro código e entra', codigoCompra(dCompra) === `cp-fil-e1-${dia32}-100000-10450-1`, codigoCompra(dCompra));
  });
  await tenta(['nada em dobro: o código da reposição vai no lançamento do gasto', 'nada em dobro: a mesma reposição feita no outro PC entra uma vez (estoque 10 + 5)'], async () => {
    const cod = codigoReposicao('ins-e1', 5, 20, hoje());
    ok('nada em dobro: o código da reposição vai no lançamento do gasto', cod === `rp-ins-e1-${dia32}-5000-2000-0`, cod);
    outroPC([{ n: 12, ops: [{ c: 'lancamentos', i: cod, t: 'novo', d: { data: hoje(), tipo: 'gasto', categoria: 'Insumos', descricao: 'Reposição: Caixa Etapa Um (5 un)', valor: 20, fixo: false, criadoEm: agoraISO() } },
      { c: 'insumos', i: 'ins-e1', t: 'mudar', p: [{ a: { estoque: 5 } }] }] }]);
    reporInsumo(byId('insumos', 'ins-e1'), 5, 20, hoje(), cod);
    await pausa(300);
    ok('nada em dobro: a mesma reposição feita no outro PC entra uma vez (estoque 10 + 5)', noBanco('insumos', 'ins-e1').estoque === 15 && byId('insumos', 'ins-e1').estoque === 15 &&
      linhas32(d => /^rp-ins-e1-/.test(d.id)).length === 1, [noBanco('insumos', 'ins-e1').estoque, linhas32(d => /^rp-ins-e1-/.test(d.id)).length]);
  });
  await tenta(['nada em dobro: o código da ordem da sugestão é o produto e quantas ordens ele já teve', 'nada em dobro: a ordem da mesma sugestão criada nos dois PCs entra uma vez'], async () => {
    const cod = codigoSugestao('prod-e1');
    ok('nada em dobro: o código da ordem da sugestão é o produto e quantas ordens ele já teve', cod === 'sg-prod-e1-0', cod);
    outroPC([{ n: 13, ops: [{ c: 'ordens', i: cod, t: 'novo', d: { produtoId: 'prod-e1', qtd: 4, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: Date.now() + 1e6 } }] }]);
    opCriarSugerida('prod-e1', 4);                                                      // a janela de sempre, com a quantidade
    $('#modal form').requestSubmit();
    await pausa(300);
    ok('nada em dobro: a ordem da mesma sugestão criada nos dois PCs entra uma vez', linhas32(d => d.produtoId === 'prod-e1').length === 1 && S.ordens.filter(o => o.produtoId === 'prod-e1').length === 1,
      linhas32(d => d.produtoId === 'prod-e1').map(d => d.id));
  });
  let oF = null;
  await tenta(['falha da ordem: o código é a ordem, o filamento e quantas falhas ela já teve', 'falha da ordem: guarda a ordem, a ordem conta 1 falha e o filamento baixa', 'falha da ordem: a próxima falha dela ganha outro código',
    'nada em dobro: a mesma falha registrada nos dois PCs entra uma vez (o filamento baixa uma vez)'], async () => {
    oF = novaOrdem({ produtoId: 'prod-e1b', qtd: 2 }); iniciarOrdem(oF);
    await pausa();
    const n0 = falhasDaOrdem(byId('ordens', oF.id)), cod = codigoFalha(byId('ordens', oF.id), 'fil-e1', n0), fil0 = byId('filamentos', 'fil-e1').estoqueG;
    ok('falha da ordem: o código é a ordem, o filamento e quantas falhas ela já teve', cod === 'fa-' + oF.id + '-fil-e1-0' && n0 === 0, cod);
    registrarFalha({ id: cod, ordemId: oF.id, data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e1', gramas: 15, motivo: 'Entupimento' });
    await pausa();
    ok('falha da ordem: guarda a ordem, a ordem conta 1 falha e o filamento baixa', (noBanco('falhas', cod) || {}).ordemId === oF.id && noBanco('ordens', oF.id).falhas === 1 &&
      noBanco('ordens', oF.id).status === 'imprimindo' && noBanco('filamentos', 'fil-e1').estoqueG === fil0 - 15, [noBanco('falhas', cod), noBanco('ordens', oF.id).falhas]);
    const cod2 = codigoFalha(byId('ordens', oF.id), 'fil-e1', falhasDaOrdem(byId('ordens', oF.id)));
    ok('falha da ordem: a próxima falha dela ganha outro código', cod2 === 'fa-' + oF.id + '-fil-e1-1', cod2);
    outroPC([{ n: 14, ops: [{ c: 'filamentos', i: 'fil-e1', t: 'mudar', p: [{ a: { estoqueG: -15 } }] }, { c: 'falhas', i: cod2, t: 'novo', d: { data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e1', gramas: 15, motivo: 'Entupimento', ordemId: oF.id, custo: 1.5, criadoEm: agoraISO() } },
      { c: 'ordens', i: oF.id, t: 'mudar', p: [{ s: { falhas: 2 } }] }] }]);
    registrarFalha({ id: cod2, ordemId: oF.id, data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e1', gramas: 15, motivo: 'Entupimento' });
    await pausa(300);
    ok('nada em dobro: a mesma falha registrada nos dois PCs entra uma vez (o filamento baixa uma vez)', noBanco('filamentos', 'fil-e1').estoqueG === fil0 - 30 && linhas32(d => d.ordemId === oF.id).length === 2 &&
      noBanco('ordens', oF.id).falhas === 2 && byId('filamentos', 'fil-e1').estoqueG === fil0 - 30, [noBanco('filamentos', 'fil-e1').estoqueG, fil0, linhas32(d => d.ordemId === oF.id).length]);
  });
  // limpa os avisos da tela (para ler só os que a cena seguinte mostrar)
  const limparAvisos = () => $$('#toasts .toast').forEach(t => (t._sair ? t._sair() : t.remove()));
  await tenta(['falha da ordem: o outro aparelho mudou a ordem antes (voltou para a fila): a falha e a baixa do filamento entram do mesmo jeito, sem aviso',
    'falha da ordem: a perda de outro filamento da mesma ordem, registrada ao mesmo tempo no outro aparelho, entra também'], async () => {
    put('filamentos', { id: 'fil-e2', nome: 'PETG Etapa Um', tipo: 'PETG', cor: '#654321', precoKg: 120, estoqueG: 1000 });
    const o = novaOrdem({ produtoId: 'prod-e1b', qtd: 1 }); iniciarOrdem(o);
    await pausa();
    const fil0 = noBanco('filamentos', 'fil-e1').estoqueG, l = DBDemo._ler().linhas['ordens/' + o.id], n = falhasDaOrdem(byId('ordens', o.id));
    outroPC([{ n: 21, ops: [{ c: 'ordens', i: o.id, t: 'mudar', se: l.v, p: [{ s: { status: 'fila', inicio: '' } }] }] }]);   // este PC ainda não sabe
    limparAvisos();
    const cod = codigoFalha(byId('ordens', o.id), 'fil-e1', n);
    registrarFalha({ id: cod, ordemId: o.id, data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e1', gramas: 12, motivo: 'Entupimento' });
    await pausa(300);
    ok('falha da ordem: o outro aparelho mudou a ordem antes (voltou para a fila): a falha e a baixa do filamento entram do mesmo jeito, sem aviso',
      !!noBanco('falhas', cod) && noBanco('filamentos', 'fil-e1').estoqueG === fil0 - 12 && noBanco('ordens', o.id).status === 'fila' && noBanco('ordens', o.id).falhas === 1 &&
      byId('ordens', o.id).status === 'fila' && !avisos32().some(t => /Outro aparelho|não foi gravad/.test(t)), [!!noBanco('falhas', cod), noBanco('filamentos', 'fil-e1').estoqueG, fil0, noBanco('ordens', o.id), avisos32()]);
    const n2 = falhasDaOrdem(byId('ordens', o.id)), outro = codigoFalha(byId('ordens', o.id), 'fil-e2', n2), meu = codigoFalha(byId('ordens', o.id), 'fil-e1', n2);
    const pla0 = noBanco('filamentos', 'fil-e1').estoqueG, petg0 = noBanco('filamentos', 'fil-e2').estoqueG;
    outroPC([{ n: 22, ops: [{ c: 'filamentos', i: 'fil-e2', t: 'mudar', p: [{ a: { estoqueG: -40 } }] }, { c: 'falhas', i: outro, t: 'novo', d: { data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e2', gramas: 40, motivo: 'Entupimento', ordemId: o.id, custo: 4.8, criadoEm: agoraISO() } },
      { c: 'ordens', i: o.id, t: 'mudar', p: [{ s: { falhas: n2 + 1 } }] }] }]);
    registrarFalha({ id: meu, ordemId: o.id, data: hoje(), produtoId: 'prod-e1b', filamentoId: 'fil-e1', gramas: 30, motivo: 'Entupimento' });
    await pausa(300);
    ok('falha da ordem: a perda de outro filamento da mesma ordem, registrada ao mesmo tempo no outro aparelho, entra também', outro !== meu && !!noBanco('falhas', outro) && !!noBanco('falhas', meu) &&
      noBanco('filamentos', 'fil-e1').estoqueG === pla0 - 30 && noBanco('filamentos', 'fil-e2').estoqueG === petg0 - 40 && linhas32(d => d.ordemId === o.id).length === 3,
      [outro, meu, noBanco('filamentos', 'fil-e1').estoqueG, pla0, linhas32(d => d.ordemId === o.id).length]);
  });
  await tenta(['Produção: a ordem que já falhou mostra "Falhou 2 vezes" na fila', 'Falhou: a janela avisa que a ordem já tem falha registrada'], async () => {
    const x = filaProducao().find(y => y.o.id === oF.id);
    ok('Produção: a ordem que já falhou mostra "Falhou 2 vezes" na fila', !!x && /Falhou 2 vezes/.test(opLinhaFila(x, [], false)), x && opLinhaFila(x, [], false).slice(0, 300));
    opFalhou(oF.id);
    ok('Falhou: a janela avisa que a ordem já tem falha registrada', /Esta ordem já tem 2 falhas registradas: a última, 15 g de PLA Etapa Um, agora há pouco/.test(($('#modal form .aviso') || {}).textContent || ''), ($('#modal form .aviso') || {}).textContent);
  });
  await tenta(['nada em dobro: a compra do outro PC que chega com a janela aberta não entra de novo (o código é contado ao abrir a janela) e quem salva é avisado',
    'nada em dobro: a reposição do outro PC que chega com a janela aberta não entra de novo, e quem salva é avisado'], async () => {
    const est0 = noBanco('filamentos', 'fil-e1').estoqueG, n0 = linhas32(d => /^cp-fil-e1-/.test(d.id)).length;
    cadNovaCompra('fil-e1');                                        // a janela abre: os códigos que estão na tela são contados agora
    setCampo('pesoG', 500); setCampo('valor', 61);
    const cod = codigoCompra({ data: hoje(), filamentoId: 'fil-e1', pesoG: 500, valor: 61 });
    outroPC([{ n: 23, ops: [{ c: 'compras', i: cod, t: 'novo', d: { data: hoje(), filamentoId: 'fil-e1', fornecedorId: '', pesoG: 500, valor: 61, precoKg: 122, obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: 'fil-e1', t: 'mudar', p: [{ a: { estoqueG: 500 } }] }] }]);
    await carregarTudo(true);                                       // a compra do outro PC chega aqui com a janela aberta (a lista atrás não muda)
    limparAvisos();
    $('#modal form').requestSubmit();
    await pausa(300);
    ok('nada em dobro: a compra do outro PC que chega com a janela aberta não entra de novo (o código é contado ao abrir a janela) e quem salva é avisado',
      linhas32(d => /^cp-fil-e1-/.test(d.id)).length === n0 + 1 && noBanco('filamentos', 'fil-e1').estoqueG === est0 + 500 && !$('#modal.open') &&
      avisos32().some(t => /Outro aparelho já registrou esta compra \(500 g de PLA Etapa Um, R\$\s?61,00\) enquanto esta janela estava aberta\. Nada foi gravado em dobro/.test(t)),
      [linhas32(d => /^cp-fil-e1-/.test(d.id)).length, n0, noBanco('filamentos', 'fil-e1').estoqueG, est0, avisos32()]);
    const ins0 = noBanco('insumos', 'ins-e1').estoque, r0 = linhas32(d => /^rp-ins-e1-/.test(d.id)).length;
    cadReporInsumo('ins-e1');
    setCampo('qtd', 3); setCampo('valor', 9);
    const codR = codigoReposicao('ins-e1', 3, 9, hoje());
    outroPC([{ n: 24, ops: [{ c: 'lancamentos', i: codR, t: 'novo', d: { data: hoje(), tipo: 'gasto', categoria: 'Insumos', descricao: 'Reposição: Caixa Etapa Um (3 un)', valor: 9, fixo: false, criadoEm: agoraISO() } },
      { c: 'insumos', i: 'ins-e1', t: 'mudar', p: [{ a: { estoque: 3 } }] }] }]);
    await carregarTudo(true);
    limparAvisos();
    $('#modal form').requestSubmit();
    await pausa(300);
    ok('nada em dobro: a reposição do outro PC que chega com a janela aberta não entra de novo, e quem salva é avisado',
      linhas32(d => /^rp-ins-e1-/.test(d.id)).length === r0 + 1 && noBanco('insumos', 'ins-e1').estoque === ins0 + 3 && avisos32().some(t => /Outro aparelho já registrou esta reposição .*Nada foi gravado em dobro/.test(t)),
      [linhas32(d => /^rp-ins-e1-/.test(d.id)).length, r0, noBanco('insumos', 'ins-e1').estoque, ins0, avisos32()]);
  });
  await tenta(['nada em dobro: "Criar ordem" com a tela parada embaixo do mouse (a ordem da mesma sugestão chegou do outro PC, com outra quantidade) pergunta antes'], async () => {
    put('produtos', { id: 'prod-e1c', nome: 'Caixinha Etapa Um', materiais: [{ filamentoId: 'fil-e1', pesoG: 5 }], horas: 0.5, estoque: 0, estoqueMinimo: 3, precos: { direta: 10 } });
    await pausa();
    const m = /data-id="prod-e1c" data-qtd="(\d+)" data-cod="([^"]+)"/.exec(opFaixaSugestoes(sugestoesProducao()));   // o botão como estava na tela (desde a versão 20, na faixa Produzir da Produção)
    outroPC([{ n: 25, ops: [{ c: 'ordens', i: m[2], t: 'novo', d: { produtoId: 'prod-e1c', qtd: 8, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: Date.now() + 3e6 } }] }]);
    await carregarTudo(true);                                       // a ordem do outro PC chega; a tela ficou parada com o botão antigo
    opCriarSugerida('prod-e1c', m[1], m[2]);
    $('#modal form').requestSubmit();
    await pausa(100);
    const p = $('#modal .caixa.pergunta');
    ok('nada em dobro: "Criar ordem" com a tela parada embaixo do mouse (a ordem da mesma sugestão chegou do outro PC, com outra quantidade) pergunta antes',
      !!p && /8× Caixinha Etapa Um/.test(p.textContent) && S.ordens.filter(o => o.produtoId === 'prod-e1c').length === 1, [m && m[2], p && p.textContent]);
  });
  await tenta(['ordem igual: mesmo produto, quantidade e cliente, criada há pouco', 'ordem igual: quantidade diferente, outro cliente ou criada há mais tempo não contam'], async () => {
    ok('ordem igual: mesmo produto, quantidade e cliente, criada há pouco', (ordemIgualRecente({ produtoId: 'prod-e1', qtd: 4, clienteId: '' }) || {}).id === 'sg-prod-e1-0', ordemIgualRecente({ produtoId: 'prod-e1', qtd: 4, clienteId: '' }));
    put('ordens', { id: 'ord-velha-e1', produtoId: 'prod-e1', qtd: 9, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: new Date(Date.now() - 10 * 60000).toISOString(), ordem: Date.now() + 2e6 });
    ok('ordem igual: quantidade diferente, outro cliente ou criada há mais tempo não contam', !ordemIgualRecente({ produtoId: 'prod-e1', qtd: 5, clienteId: '' }) &&
      !ordemIgualRecente({ produtoId: 'prod-e1', qtd: 4, clienteId: 'outro' }) && !ordemIgualRecente({ produtoId: 'prod-e1', qtd: 9, clienteId: '' }), 0);
  });
  await tenta(['pedido igual: os mesmos produtos e quantidades, em qualquer ordem, e o mesmo cliente', 'pedido igual: outra quantidade não conta'], async () => {
    const v = registrarVenda({ data: hoje(), canalId: 'direta', clienteId: '', itens: [{ produtoId: 'prod-e1', qtd: 2, precoUnit: 30 }, { produtoId: 'prod-e1b', qtd: 1, precoUnit: 50 }] });
    ok('pedido igual: os mesmos produtos e quantidades, em qualquer ordem, e o mesmo cliente', (pedidoIgualRecente({ clienteId: '', itens: [{ produtoId: 'prod-e1b', qtd: 1 }, { produtoId: 'prod-e1', qtd: 2 }] }) || {}).id === v.id, 0);
    ok('pedido igual: outra quantidade não conta', !pedidoIgualRecente({ clienteId: '', itens: [{ produtoId: 'prod-e1b', qtd: 1 }, { produtoId: 'prod-e1', qtd: 3 }] }), 0);
    await pausa();
  });
  await tenta(['ordem igual: a janela pergunta com botões grandes, no lugar dela, antes de criar',
    'ordem igual: o cursor começa em "Não criar", o último botão (no celular, onde estava o Salvar): o Enter não cria em dobro',
    'ordem igual: fechar a pergunta volta para a janela como estava', 'ordem igual: "Não criar" fecha a janela e avisa que nada entrou', 'ordem igual: "Criar mais uma" cria'], async () => {
    opNovaOrdem('prod-e1', '', 4);
    $('#modal form').requestSubmit();
    await pausa(100);
    const p = $('#modal .caixa.pergunta'), bs = p ? $$('.pergunta-botoes .btn', p) : [];
    ok('ordem igual: a janela pergunta com botões grandes, no lugar dela, antes de criar', !!p && $('#modal form').hidden && bs.length === 2 && S.ordens.filter(o => o.produtoId === 'prod-e1' && num(o.qtd) === 4).length === 1, !!p);
    ok('ordem igual: o cursor começa em "Não criar", o último botão (no celular, onde estava o Salvar): o Enter não cria em dobro',
      document.activeElement === bs[1] && /Criar mais uma/.test(bs[0].textContent) && /Não criar/.test((bs[1] || {}).textContent || ''), [document.activeElement && document.activeElement.textContent, bs.map(b => b.textContent)]);
    responder(-1);
    ok('ordem igual: fechar a pergunta volta para a janela como estava', !$('#modal .caixa.pergunta') && !$('#modal form').hidden && $('#modal [name=qtd]').value === '4', 0);
    $('#modal form').requestSubmit();
    await pausa(100);
    limparAvisos();
    responder(1);                                                    // Não criar
    await pausa(100);
    ok('ordem igual: "Não criar" fecha a janela e avisa que nada entrou', !$('#modal.open') && S.ordens.filter(o => o.produtoId === 'prod-e1' && num(o.qtd) === 4).length === 1 &&
      avisos32().some(t => /^Nada foi criado\./.test(t)), avisos32());
    opNovaOrdem('prod-e1', '', 4);
    $('#modal form').requestSubmit();
    await pausa(100);
    responder(0);                                                    // Criar mais uma
    await pausa(300);
    ok('ordem igual: "Criar mais uma" cria', S.ordens.filter(o => o.produtoId === 'prod-e1' && num(o.qtd) === 4).length === 2 && linhas32(d => d.produtoId === 'prod-e1' && d.qtd === 4).length === 2, S.ordens.filter(o => o.produtoId === 'prod-e1').map(o => o.qtd));
  });
  const confirmarDeVerdade = window.confirm, perguntas32 = [];
  let respostaConfirmar = true;
  // a ordem começou a imprimir há 10 minutos (desde a etapa 2, Concluir uma ordem iniciada há menos de 2 minutos pergunta antes)
  const iniciadaHa10 = o => { iniciarOrdem(o); o.inicio = new Date(Date.now() - 10 * 60000).toISOString(); put('ordens', o); };
  window.confirm = m => { perguntas32.push(String(m)); return respostaConfirmar; };     // as perguntas do navegador nesta seção
  await tenta(['Desfazer: o Concluir mostra o botão Desfazer no aviso', 'Desfazer: com outra ordem imprimindo, pergunta antes de pôr as duas imprimindo (como o Iniciar)',
    'Desfazer: o banco volta exatamente ao que era, com a mesma hora de início',
    'Desfazer: se o outro aparelho mudou a ordem depois, nada é desfeito e o aviso explica', 'Desfazer: gravação recusada leva junto o aviso de sucesso e o Desfazer'], async () => {
    const o = novaOrdem({ produtoId: 'prod-e1b', qtd: 3 }); iniciadaHa10(o);
    await pausa();
    const antes = bancoTexto(), inicio = byId('ordens', o.id).inicio;
    opConcluir(o.id);
    await pausa();
    const b = $$('#toasts .toast.com-acao button').pop();
    ok('Desfazer: o Concluir mostra o botão Desfazer no aviso', !!b && /Desfazer/.test(b.textContent) && bancoTexto() !== antes, avisos32().slice(-1));
    perguntas32.length = 0;
    b.click();
    await pausa(300);
    ok('Desfazer: com outra ordem imprimindo, pergunta antes de pôr as duas imprimindo (como o Iniciar)', perguntas32.length === 1 &&
      /^Já existe outra ordem imprimindo \(.+\)\. Desfazendo, as duas ficam imprimindo\.\n\nDesfazer mesmo assim\?$/.test(perguntas32[0]), perguntas32);
    ok('Desfazer: o banco volta exatamente ao que era, com a mesma hora de início', bancoTexto() === antes && byId('ordens', o.id).status === 'imprimindo' && byId('ordens', o.id).inicio === inicio, byId('ordens', o.id).status);
    opConcluir(o.id);
    await pausa();
    const b2 = $$('#toasts .toast.com-acao button').pop(), l = DBDemo._ler().linhas['ordens/' + o.id];
    outroPC([{ n: 15, ops: [{ c: 'ordens', i: o.id, t: 'mudar', se: l.v, p: [{ s: { obs: 'mexida no outro PC' } }] }] }]);
    await carregarTudo(true);                                    // a mudança do outro PC chega aqui
    const antes2 = bancoTexto();
    b2.click();
    await pausa(300);
    ok('Desfazer: se o outro aparelho mudou a ordem depois, nada é desfeito e o aviso explica', bancoTexto() === antes2 && avisos32().some(t => /Isto já mudou depois\. Nada foi desfeito\./.test(t)), avisos32().slice(-2));
    const o3 = novaOrdem({ produtoId: 'prod-e1b', qtd: 1 }); iniciadaHa10(o3);
    await pausa();
    const l3 = DBDemo._ler().linhas['ordens/' + o3.id];
    outroPC([{ n: 16, ops: [{ c: 'ordens', i: o3.id, t: 'mudar', se: l3.v, p: [{ s: { status: 'concluido', fim: hoje() } }] }] }]);
    opConcluir(o3.id);                                           // este PC ainda não sabe
    const tinha = $$('#toasts .toast.com-acao').length;
    await pausa(300);
    ok('Desfazer: gravação recusada leva junto o aviso de sucesso e o Desfazer', tinha === 1 && !$$('#toasts .toast.com-acao').length && avisos32().some(t => /Outro aparelho mudou a ordem/.test(t)), tinha);
  });
  await tenta(['Desfazer: se o outro aparelho já vendeu as peças que o Concluir pôs no estoque, pergunta antes (o estoque ficaria negativo); "Cancelar" deixa tudo como está'], async () => {
    const o = novaOrdem({ produtoId: 'prod-e1b', qtd: 4 }); iniciadaHa10(o);
    await pausa();
    opConcluir(o.id);
    await pausa();
    const b = $$('#toasts .toast.com-acao button').pop(), est = noBanco('produtos', 'prod-e1b').estoque;
    outroPC([{ n: 26, ops: [{ c: 'produtos', i: 'prod-e1b', t: 'mudar', p: [{ a: { estoque: 1 - est } }] }] }]);   // o outro PC vende e sobra 1 peça
    await carregarTudo(true);
    const antes = bancoTexto();
    perguntas32.length = 0; respostaConfirmar = false;
    b.click();
    await pausa(300);
    respostaConfirmar = true;
    ok('Desfazer: se o outro aparelho já vendeu as peças que o Concluir pôs no estoque, pergunta antes (o estoque ficaria negativo); "Cancelar" deixa tudo como está',
      perguntas32.some(m => /Atenção: hoje há 1 peça pronta deste produto, então o estoque vai ficar negativo\.[\s\S]*Desfazer mesmo assim\?$/.test(m)) && bancoTexto() === antes &&
      byId('ordens', o.id).status === 'concluido', [perguntas32, byId('ordens', o.id).status]);
  });
  await tenta(['Desfazer clicado antes da resposta de uma ação que o outro aparelho já tinha feito: um aviso só (o de que o outro mudou), sem "dependia de outra"'], async () => {
    const o = novaOrdem({ produtoId: 'prod-e1b', qtd: 2 }); iniciadaHa10(o);
    await pausa();
    const l = DBDemo._ler().linhas['ordens/' + o.id];
    outroPC([{ n: 27, ops: [{ c: 'ordens', i: o.id, t: 'mudar', se: l.v, p: [{ s: { status: 'concluido', fim: hoje() } }] }] }]);
    limparAvisos();
    opConcluir(o.id);                                               // este PC ainda não sabe
    $$('#toasts .toast.com-acao button').pop().click();             // e desfaz antes da resposta do banco
    await pausa(400);
    const ruins = avisos32().filter(t => /Outro aparelho|não foi gravad|dependia/.test(t));
    ok('Desfazer clicado antes da resposta de uma ação que o outro aparelho já tinha feito: um aviso só (o de que o outro mudou), sem "dependia de outra"',
      ruins.length === 1 && /^Outro aparelho mudou a ordem de produção/.test(ruins[0]) && noBanco('ordens', o.id).status === 'concluido' && !avisos32().some(t => /^Desfeito/.test(t)), avisos32());
  });
  window.confirm = confirmarDeVerdade;
  await tenta(['celular: a coluna presa da tabela é a do nome (Compras: o filamento; Pedidos: os itens; Contas: a descrição), não a da data ou do número'], async () => {
    const preso = cols => (/class="scroll preso-(\d)"/.exec(tabela(cols, '')) || [])[1];
    const r = [preso(['Data', 'Filamento', 'Fornecedor']), preso(['Nº', 'Data', 'Itens', 'Canal']), preso(['Produto', { t: 'Qtd', r: 1 }]), preso(['Vencimento', 'Descrição', { t: 'Valor', r: 1 }, '']),
      preso(['Data', 'Tipo', 'Categoria ou sócio', { t: 'Descrição', nome: 1 }]), preso(['Mês', { t: 'Faturamento', r: 1 }])];
    ok('celular: a coluna presa da tabela é a do nome (Compras: o filamento; Pedidos: os itens; Contas: a descrição), não a da data ou do número', r.join() === '2,3,1,2,4,1', r);
  });
  await tenta(['janelas: o orçamento começa na lista Cliente (digitar já escolhe o cliente cadastrado), novo ou editado'], async () => {
    comEditarOrcamento();
    const a = document.activeElement;
    const novo = !!a && a.tagName === 'SELECT' && a.name === 'clienteId';
    if (FORM) FORM.sujo = false; fecharModal();
    const orc = S.orcamentos[0];
    if (orc) comEditarOrcamento(orc.id);
    const b = document.activeElement;
    ok('janelas: o orçamento começa na lista Cliente (digitar já escolhe o cliente cadastrado), novo ou editado', novo && (!orc || (b.tagName === 'SELECT' && b.name === 'clienteId')), [a && a.name, b && b.name, !!orc]);
  });
  await tenta(['avisos: tocar no texto do aviso só fecha o aviso (o toque não passa para o que está embaixo)', 'teclado: depois de uma ação feita pelo teclado, o cursor vai para o Desfazer'], async () => {
    const t = toast('Aviso para tocar.'), q = t.getBoundingClientRect(), e = document.elementFromPoint(q.left + 20, q.top + q.height / 2);
    const dentro = !!e && t.contains(e);
    e.click();
    ok('avisos: tocar no texto do aviso só fecha o aviso (o toque não passa para o que está embaixo)', dentro && !t.isConnected && getComputedStyle(t).pointerEvents !== 'none', [dentro, t.isConnected]);
    ultimoTeclado = Date.now();
    const t2 = toast('Feito.', '', { rotulo: 'Desfazer', fn: () => {}, grupos: [] });
    ok('teclado: depois de uma ação feita pelo teclado, o cursor vai para o Desfazer', document.activeElement === t2.querySelector('button'), document.activeElement && document.activeElement.outerHTML.slice(0, 80));
    t2._sair(); ultimoTeclado = 0;
  });
  await tenta(['avisos: ficam o tempo de ler (3,2 s; importantes até 16 s, com ✕; com Desfazer, 8 s)'], async () => {
    const t1 = toast('Pronto.'), t2 = toast('x'.repeat(300), 'bad'), t3 = toast('Feito.', '', { rotulo: 'Desfazer', fn: () => {}, grupos: [] });
    ok('avisos: ficam o tempo de ler (3,2 s; importantes até 16 s, com ✕; com Desfazer, 8 s)', t1.style.getPropertyValue('--tempo') === '3200ms' && !t1.querySelector('.x') &&
      t2.style.getPropertyValue('--tempo') === '16000ms' && !!t2.querySelector('.x') && t3.style.getPropertyValue('--tempo') === '8000ms', 0);
    [t1, t2, t3].forEach(t => t._sair());
  });
  await tenta(['janelas: ao abrir Vender o cursor vai para a quantidade, nunca para a data'], async () => {
    // o Vender abre a venda já com o produto escolhido (desde a versão 20); desde a versão 27 a venda vazia começa no Cliente, o primeiro campo
    comNovaVenda('prod-e1b');
    const a = document.activeElement;
    ok('janelas: ao abrir Vender o cursor vai para a quantidade, nunca para a data', !!a && a.type !== 'date' && a.dataset.col === 'qtd', [a && a.tagName, a && a.type, a && (a.name || a.dataset.col)]);
  });
  await carregarTudo();

  // 33. versão 18, etapa 2: a impressora na frente. O bloco Próxima > Na impressora > Em acabamento (Painel e Produção), a fila
  // que mostra o filamento, Falhou em 3 toques e as listas do Painel com o botão que resolve. Começa de um banco limpo; o
  // "outro PC" grava direto no banco local, como nas seções 31 e 32.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY); await carregarTudo(); render();
  // a fila de sempre, pela posição (desde a versão 26 com a fila pela data de entrega desligada; a fila pela data fica na seção 40)
  S.config.filaPelaEntrega = false; saveMeta('config');
  const perguntas33 = [];
  window.confirm = m => { perguntas33.push(String(m)); return true; };       // OK nas perguntas do navegador desta seção
  const ha = min => new Date(Date.now() - min * 60000).toISOString();
  const pergunta33 = () => { const c = $('#modal .caixa.pergunta'); return c ? { titulo: ($('h3', c) || {}).textContent || '', texto: ($('.pergunta-txt', c) || {}).textContent || '', botoes: $$('.pergunta-botoes .btn', c).map(b => b.textContent) } : null; };
  const resposta33 = rotulo => { const i = PERGUNTA ? PERGUNTA.botoes.findIndex(b => b.rotulo === rotulo) : -1; if (i < 0) throw new Error('a pergunta não tem "' + rotulo + '"'); responder(i); };
  const desfazer33 = () => { const b = $$('#toasts .toast.com-acao button').pop(); if (!b) throw new Error('sem Desfazer no aviso'); b.click(); };
  const st33 = id => (noBanco('ordens', id) || {}).status;
  put('filamentos', { id: 'e2-preto', nome: 'PLA Preto E2', tipo: 'PLA', cor: '#111111', precoKg: 100, estoqueG: 165 });
  put('filamentos', { id: 'e2-branco', nome: 'PLA Branco E2', tipo: 'PLA', cor: '#eeeeee', precoKg: 100, estoqueG: 2000 });
  put('filamentos', { id: 'e2-azul', nome: 'PLA Azul E2', tipo: 'PLA', cor: '#2255cc', precoKg: 100, estoqueG: 1275 });
  put('produtos', { id: 'e2-dragao', nome: 'Dragão E2', materiais: [{ filamentoId: 'e2-azul', pesoG: 88 }], horas: 3, estoque: 0, precos: { direta: 50 } });
  put('produtos', { id: 'e2-chave', nome: 'Chaveiro E2', materiais: [{ filamentoId: 'e2-preto', pesoG: 9 }, { filamentoId: 'e2-branco', pesoG: 3 }], horas: 0.6, estoque: 0, precos: { direta: 10 } });
  put('produtos', { id: 'e2-suporte', nome: 'Suporte E2', materiais: [{ filamentoId: 'e2-preto', pesoG: 48 }], horas: 2.4, estoque: 0, precos: { direta: 30 } });
  put('produtos', { id: 'e2-arvore', nome: 'Árvore E2', materiais: [{ filamentoId: 'e2-branco', pesoG: 95 }, { filamentoId: 'e2-azul', pesoG: 14 }], horas: 4.6, estoque: 0, precos: { direta: 69 } });
  put('produtos', { id: 'e2-noel', nome: 'Noel E2', materiais: [{ filamentoId: 'e2-branco', pesoG: 30 }], horas: 2, estoque: 0, acabamento: true, etapasAcabamento: 'lixar e pintar', precos: { direta: 59 } });
  const o1 = novaOrdem({ id: 'e2-o1', produtoId: 'e2-dragao', qtd: 2 }); iniciarOrdem(o1); o1.inicio = ha(240); put('ordens', o1);
  novaOrdem({ id: 'e2-o2', produtoId: 'e2-chave', qtd: 20 });
  novaOrdem({ id: 'e2-o3', produtoId: 'e2-suporte', qtd: 4 });
  novaOrdem({ id: 'e2-o4', produtoId: 'e2-dragao', qtd: 13 });
  await pausa();
  await tenta(['fila com filamento: cada ordem desconta o que as da frente (e a que imprime) vão gastar: falta 15 g e 192 g, 207 g na fila inteira',
    'fila com filamento: sozinha, cada ordem mostraria 15 g e 27 g (a conta de antes, que não vê a fila)',
    'fila com filamento: a linha da fila mostra cada filamento com o visto ou "falta 15 g"',
    'falta para iniciar agora: o estoque menos o que as que já imprimem vão gastar (as da fila na frente não contam)',
    'bloco: falta filamento para a próxima: o botão vermelho vira só Concluir, com Comprei (já com aquele filamento) e Escolher outra',
    'fila com filamento: só leitura (nenhum estoque, custo ou registro muda)'], async () => {
    const antes = bancoTexto(), est = S.filamentos.map(f => f.id + ':' + f.estoqueG + ':' + f.precoKg).join();
    const m = materialDaFila(), preto = id => m.por.get(id).fils.find(x => x.id === 'e2-preto');
    ok('fila com filamento: cada ordem desconta o que as da frente (e a que imprime) vão gastar: falta 15 g e 192 g, 207 g na fila inteira',
      preto('e2-o2').falta === 15 && preto('e2-o3').falta === 192 && preto('e2-o2').falta + preto('e2-o3').falta === 207, [preto('e2-o2'), preto('e2-o3')]);
    const sozinha = id => { const o = byId('ordens', id); return Math.ceil(opNecessidade(byId('produtos', o.produtoId), num(o.qtd), { fil: new Map(), ins: new Map() }).fils.find(x => x.fil.id === 'e2-preto').falta); };
    ok('fila com filamento: sozinha, cada ordem mostraria 15 g e 27 g (a conta de antes, que não vê a fila)', sozinha('e2-o2') === 15 && sozinha('e2-o3') === 27, [sozinha('e2-o2'), sozinha('e2-o3')]);
    const linha = opLinhaFila(filaProducao().find(x => x.o.id === 'e2-o2'), [], false, m.por.get('e2-o2'));
    ok('fila com filamento: a linha da fila mostra cada filamento com o visto ou "falta 15 g"', /PLA Preto E2<\/span>\s*<b>180 g<\/b>\s*<em>falta 15 g<\/em>/.test(linha) && /PLA Branco E2<\/span>\s*<b>60 g<\/b>\s*<svg/.test(linha), linha.slice(0, 700));
    const f3 = faltaParaIniciar(byId('ordens', 'e2-o3')), f4 = faltaParaIniciar(byId('ordens', 'e2-o4'));
    ok('falta para iniciar agora: o estoque menos o que as que já imprimem vão gastar (as da fila na frente não contam)',
      f3.length === 1 && f3[0].id === 'e2-preto' && f3[0].falta === 27 && f4.length === 1 && f4[0].id === 'e2-azul' && f4[0].falta === 45, [f3, f4]);
    const b = opBloco('painel');
    ok('bloco: falta filamento para a próxima: o botão vermelho vira só Concluir, com Comprei (já com aquele filamento) e Escolher outra',
      /class="btn op-btn op-acao" data-id="e2-o1" onclick="opConcluir\(this\.dataset\.id\)">Concluir<small>2 peças entram no estoque<\/small>/.test(b) && !/opConcluirEIniciar/.test(b) &&
      /A próxima \(20× Chaveiro E2\) precisa de mais <b>15 g de PLA Preto E2<\/b>/.test(b) && /data-id="e2-preto" onclick="cadNovaCompra\(this\.dataset\.id\)">Comprei<\/button>/.test(b) && /onclick="opEscolherOutra\(\)">Escolher outra/.test(b), b.slice(0, 600));
    VIEWS.painel(); VIEWS.producao();
    ok('fila com filamento: só leitura (nenhum estoque, custo ou registro muda)', bancoTexto() === antes && S.filamentos.map(f => f.id + ':' + f.estoqueG + ':' + f.precoKg).join() === est, 0);
  });
  // compra de preto (a próxima passa a ter filamento) e a ordem grande de azul sai da fila
  put('filamentos', { ...byId('filamentos', 'e2-preto'), estoqueG: 400 }); excluirOrdem(byId('ordens', 'e2-o4'));
  await pausa();
  await tenta(['bloco: o botão vermelho diz o que vai acontecer ("Concluir e iniciar a próxima": 2 peças entram no estoque, inicia 20× Chaveiro E2), com Só concluir e Falhou',
    'bloco: o mesmo bloco no Painel e na Produção, com Próxima, Na impressora e Em acabamento',
    'bloco: as 6 situações (imprimindo, passou da hora, duas imprimindo, livre, sem fila e falta filamento, esta acima)'], async () => {
    const b = opBloco('painel');
    ok('bloco: o botão vermelho diz o que vai acontecer ("Concluir e iniciar a próxima": 2 peças entram no estoque, inicia 20× Chaveiro E2), com Só concluir e Falhou',
      /data-id="e2-o1" data-prox="e2-o2" onclick="opConcluirEIniciar\(this\.dataset\.id, this\.dataset\.prox\)">Concluir e iniciar a próxima<small>2 peças entram no estoque · inicia 20× Chaveiro E2<\/small>/.test(b) &&
      /onclick="opConcluir\(this\.dataset\.id\)">Só concluir/.test(b) && /onclick="opFalhou\(this\.dataset\.id\)">Falhou/.test(b) && /faltam 2h/.test(b) && /66%/.test(b), b.slice(0, 900));
    const p = VIEWS.painel(), pr = VIEWS.producao(), ids = h => ['op-prox', 'op-imp', 'op-emacab'].map(i => h.includes(`id="${i}"`)).join();
    ok('bloco: o mesmo bloco no Painel e na Produção, com Próxima, Na impressora e Em acabamento', /id="op-agora"/.test(p) && /id="op-agora"/.test(pr) && ids(p) === 'true,true,true' && ids(pr) === 'true,true,true' &&
      /Próxima/.test(p) && /Na impressora/.test(p) && /Em acabamento/.test(p), [ids(p), ids(pr)]);
    const sit = {};
    const a1 = byId('ordens', 'e2-o1'), ini0 = a1.inicio;
    a1.inicio = ha(7 * 60); put('ordens', a1); sit.passou = opBloco('painel');
    a1.inicio = ini0; put('ordens', a1); iniciarOrdem(byId('ordens', 'e2-o3')); sit.duas = opBloco('painel');
    reabrirOrdem(byId('ordens', 'e2-o3'), 'fila'); reabrirOrdem(byId('ordens', 'e2-o1'), 'fila'); sit.livre = opBloco('producao');
    const ativas = S.ordens.filter(ORDEM_ATIVA).map(copia); ativas.forEach(o => rm('ordens', o.id)); sit.vazia = opBloco('painel');
    ativas.forEach(o => put('ordens', o)); const a2 = byId('ordens', 'e2-o1'); iniciarOrdem(a2); a2.inicio = ini0; put('ordens', a2);
    await pausa();
    const r = { passou: /Passou da hora/.test(sit.passou) && /passou 1h/.test(sit.passou), duas: /2 ordens imprimindo/.test(sit.duas) && (sit.duas.match(/onclick="opConcluir\(this\.dataset\.id\)">Concluir</g) || []).length === 2,
      livre: /Impressora livre/.test(sit.livre) && /onclick="opIniciar\(this\.dataset\.id\)">Iniciar<small>termina/.test(sit.livre) && /Depois dela/.test(sit.livre),
      vazia: /Impressora livre/.test(sit.vazia) && /Nenhuma ordem na fila\./.test(sit.vazia) && /onclick="opNovaOrdem\(\)">\+ Nova ordem/.test(sit.vazia) && /sem-prox/.test(sit.vazia), voltou: st33('e2-o1') === 'imprimindo' && byId('ordens', 'e2-o1').inicio === ini0 };
    ok('bloco: as 6 situações (imprimindo, passou da hora, duas imprimindo, livre, sem fila e falta filamento, esta acima)', Object.values(r).every(Boolean), r);
  });
  await tenta(['Concluir e iniciar a próxima: duas gravações separadas (a conclusão e o início)', 'Concluir e iniciar a próxima: as peças entram no estoque e a próxima começa agora',
    'Concluir e iniciar a próxima: Desfazer volta as duas (o banco fica igual ao de antes, com a mesma hora de início)',
    'Concluir e iniciar a próxima: Desfazer não desfaz nada se o outro aparelho mexeu na próxima depois'], async () => {
    const antes = bancoTexto(), ini = byId('ordens', 'e2-o1').inicio, marca = seqGrupo;
    opConcluirEIniciar('e2-o1', 'e2-o2');
    const gs = FILA.filter(g => g.n > marca), gA = gs.find(g => g.ops.has('ordens/e2-o1')), gB = gs.find(g => g.ops.has('ordens/e2-o2'));
    ok('Concluir e iniciar a próxima: duas gravações separadas (a conclusão e o início)', !!gA && !!gB && gA !== gB && !gA.ops.has('ordens/e2-o2') && !gB.ops.has('ordens/e2-o1'), gs.map(g => [...g.ops.keys()]));
    await pausa(300);
    ok('Concluir e iniciar a próxima: as peças entram no estoque e a próxima começa agora', st33('e2-o1') === 'concluido' && noBanco('produtos', 'e2-dragao').estoque === 2 && st33('e2-o2') === 'imprimindo' &&
      Date.now() - Date.parse(noBanco('ordens', 'e2-o2').inicio) < 60000 && avisos32().some(t => /^2 peças entraram no estoque de prontas\. Iniciou: 20× Chaveiro E2\./.test(t)), [st33('e2-o1'), st33('e2-o2'), avisos32().slice(-1)]);
    desfazer33();
    await pausa(300);
    ok('Concluir e iniciar a próxima: Desfazer volta as duas (o banco fica igual ao de antes, com a mesma hora de início)', bancoTexto() === antes && byId('ordens', 'e2-o1').inicio === ini && st33('e2-o2') === 'fila', [st33('e2-o1'), st33('e2-o2')]);
    opConcluirEIniciar('e2-o1', 'e2-o2');
    await pausa(300);
    const l = DBDemo._ler().linhas['ordens/e2-o2'];
    outroPC([{ n: 41, ops: [{ c: 'ordens', i: 'e2-o2', t: 'mudar', se: l.v, p: [{ s: { obs: 'mexida no outro PC' } }] }] }]);
    await carregarTudo(true);
    const antes2 = bancoTexto();
    $$('#toasts .toast:not(.com-acao)').forEach(t => (t._sair ? t._sair() : t.remove())); desfazer33();
    await pausa(300);
    ok('Concluir e iniciar a próxima: Desfazer não desfaz nada se o outro aparelho mexeu na próxima depois', bancoTexto() === antes2 && avisos32().some(t => /Isto já mudou depois\. Nada foi desfeito\./.test(t)), avisos32());
  });
  // de volta: e2-o1 imprimindo (iniciou há 4 h) e e2-o2 na fila
  reabrirOrdem(byId('ordens', 'e2-o2'), 'fila'); reabrirOrdem(byId('ordens', 'e2-o1'), 'imprimindo'); await pausa();
  await tenta(['Concluir e iniciar a próxima: o outro aparelho já tinha concluído a que imprimia: a próxima inicia assim mesmo, nada entra em dobro e o aviso diz isso (com Desfazer da próxima), sem mandar repetir'], async () => {
    const l = DBDemo._ler().linhas['ordens/e2-o1'], est0 = noBanco('produtos', 'e2-dragao').estoque, azul0 = noBanco('filamentos', 'e2-azul').estoqueG;
    outroPC([{ n: 42, ops: [{ c: 'ordens', i: 'e2-o1', t: 'mudar', se: l.v, p: [{ s: { status: 'concluido', fim: hoje(), fimEm: agoraISO() } }] }, { c: 'produtos', i: 'e2-dragao', t: 'mudar', p: [{ a: { estoque: 2 } }] },
      { c: 'filamentos', i: 'e2-azul', t: 'mudar', p: [{ a: { estoqueG: -176 } }] }] }]);
    limparAvisos();
    opConcluirEIniciar('e2-o1', 'e2-o2');                          // este PC ainda não sabe
    const tinha = $$('#toasts .toast.com-acao').length;
    await pausa(300);
    const desf = $$('#toasts .toast.com-acao').map(t => t.textContent);
    ok('Concluir e iniciar a próxima: o outro aparelho já tinha concluído a que imprimia: a próxima inicia assim mesmo, nada entra em dobro e o aviso diz isso (com Desfazer da próxima), sem mandar repetir',
      tinha === 1 && st33('e2-o2') === 'imprimindo' && st33('e2-o1') === 'concluido' && noBanco('produtos', 'e2-dragao').estoque === est0 + 2 && noBanco('filamentos', 'e2-azul').estoqueG === azul0 - 176 &&
      desf.length === 1 && /^A ordem de 2× Dragão E2 já tinha sido concluída em outro aparelho\. Iniciou: 20× Chaveiro E2\.Desfazer$/.test(desf[0]) && !avisos32().some(t => /não foi gravada|repita/.test(t)),
      [tinha, st33('e2-o1'), st33('e2-o2'), noBanco('produtos', 'e2-dragao').estoque, est0, avisos32()]);
  });
  await tenta(['Concluir uma ordem que iniciou há menos de 2 minutos pergunta antes, em botões grandes ("Não, foi engano" não conclui)', 'Concluir de uma ordem que iniciou há pouco: "Sim, concluir" conclui',
    'Concluir e iniciar a próxima também pergunta quando a que imprime iniciou há menos de 2 minutos'], async () => {
    perguntas33.length = 0;
    opConcluir('e2-o2');                                             // e2-o2 começou agora mesmo (o teste de cima)
    const p = pergunta33();
    resposta33('Não, foi engano');
    await pausa();
    ok('Concluir uma ordem que iniciou há menos de 2 minutos pergunta antes, em botões grandes ("Não, foi engano" não conclui)', !!p && p.titulo === 'Iniciou agora mesmo' && /^20× Chaveiro E2 iniciou há \d+ segundos?\. Já terminou mesmo\?$/.test(p.texto) &&
      p.botoes.join('|') === 'Não, foi engano|Sim, concluir' && st33('e2-o2') === 'imprimindo' && !perguntas33.length, [p, st33('e2-o2'), perguntas33]);
    opConcluir('e2-o2'); resposta33('Sim, concluir');
    await pausa(300);
    ok('Concluir de uma ordem que iniciou há pouco: "Sim, concluir" conclui', st33('e2-o2') === 'concluido', st33('e2-o2'));
    const a = novaOrdem({ id: 'e2-o5', produtoId: 'e2-suporte', qtd: 1 }); iniciarOrdem(a); novaOrdem({ id: 'e2-o6', produtoId: 'e2-chave', qtd: 2 });
    await pausa();
    opConcluirEIniciar('e2-o5', 'e2-o6');
    const p2 = pergunta33();
    resposta33('Não, foi engano');
    await pausa();
    ok('Concluir e iniciar a próxima também pergunta quando a que imprime iniciou há menos de 2 minutos', !!p2 && p2.titulo === 'Iniciou agora mesmo' && st33('e2-o5') === 'imprimindo' && st33('e2-o6') === 'fila', [p2, st33('e2-o5'), st33('e2-o6')]);
    reabrirOrdem(byId('ordens', 'e2-o5'), 'fila'); excluirOrdem(byId('ordens', 'e2-o5')); excluirOrdem(byId('ordens', 'e2-o6'));
    await pausa();
  });
  await tenta(['Iniciar sem filamento pergunta em botões grandes (Comprei, Iniciar assim mesmo, Cancelar), no lugar do OK do navegador', '"Comprei" abre a janela de compra de hoje já com aquele filamento',
    '"Iniciar assim mesmo" inicia', 'Iniciar com a impressora ocupada pergunta em botões grandes (Concluir a atual e iniciar esta, Deixar as duas imprimindo, Cancelar)',
    '"Deixar as duas imprimindo" inicia esta também', '"Concluir a atual e iniciar esta" conclui a que imprimia e inicia esta'], async () => {
    put('filamentos', { ...byId('filamentos', 'e2-preto'), estoqueG: 100 });
    novaOrdem({ id: 'e2-o7', produtoId: 'e2-suporte', qtd: 4 });                  // precisa de 192 g de preto
    await pausa();
    perguntas33.length = 0;
    opIniciar('e2-o7');
    const p = pergunta33();
    ok('Iniciar sem filamento pergunta em botões grandes (Comprei, Iniciar assim mesmo, Cancelar), no lugar do OK do navegador', !!p && p.titulo === 'Falta filamento' &&
      p.texto === 'Para 4× Suporte E2 falta 92 g de PLA Preto E2 (precisa 192 g).' && p.botoes.join('|') === 'Comprei PLA Preto E2|Iniciar assim mesmo|Cancelar' && !perguntas33.length && st33('e2-o7') === 'fila', [p, perguntas33]);
    resposta33('Comprei PLA Preto E2');
    ok('"Comprei" abre a janela de compra de hoje já com aquele filamento', ($('#modal h3') || {}).textContent === 'Registrar compra de filamento' && ($('#modal [name=filamentoId]') || {}).value === 'e2-preto', ($('#modal h3') || {}).textContent);
    if (FORM) FORM.sujo = false; fecharModal();
    opIniciar('e2-o7'); resposta33('Iniciar assim mesmo');
    await pausa(300);
    ok('"Iniciar assim mesmo" inicia', st33('e2-o7') === 'imprimindo', st33('e2-o7'));
    novaOrdem({ id: 'e2-o8', produtoId: 'e2-chave', qtd: 2 });
    put('filamentos', { ...byId('filamentos', 'e2-preto'), estoqueG: 500 });
    await pausa();
    opIniciar('e2-o8');
    const p2 = pergunta33();
    ok('Iniciar com a impressora ocupada pergunta em botões grandes (Concluir a atual e iniciar esta, Deixar as duas imprimindo, Cancelar)', !!p2 && p2.titulo === 'A impressora está ocupada' &&
      p2.texto === '4× Suporte E2 está imprimindo.' && p2.botoes.join('|') === 'Concluir a atual e iniciar esta|Deixar as duas imprimindo|Cancelar' && !perguntas33.length, [p2, perguntas33]);
    resposta33('Deixar as duas imprimindo');
    await pausa(300);
    ok('"Deixar as duas imprimindo" inicia esta também', st33('e2-o8') === 'imprimindo' && st33('e2-o7') === 'imprimindo', [st33('e2-o7'), st33('e2-o8')]);
    desfazer33();                                                    // e2-o8 volta para a fila
    await pausa(300);
    const o7 = byId('ordens', 'e2-o7'); o7.inicio = ha(30); put('ordens', o7); await pausa();
    opIniciar('e2-o8'); resposta33('Concluir a atual e iniciar esta');
    await pausa(300);
    ok('"Concluir a atual e iniciar esta" conclui a que imprimia e inicia esta', st33('e2-o7') === 'concluido' && st33('e2-o8') === 'imprimindo', [st33('e2-o7'), st33('e2-o8')]);
  });
  await tenta(['Reabrir: duas saídas claras (Voltar a imprimir, com a hora de início, ou Voltar para a fila), em botões grandes',
    'Reabrir: "Voltar a imprimir" com outra ordem imprimindo pergunta antes, como o Iniciar (A impressora está ocupada), e nada muda até a resposta',
    'Reabrir: "Voltar a imprimir" guarda a hora de início',
    'Reabrir: "Voltar para a fila" tira a hora de início', 'Reabrir uma que passou pelo acabamento: volta para o acabamento'], async () => {
    perguntas33.length = 0;
    const ini = noBanco('ordens', 'e2-o7').inicio;
    opReabrir('e2-o7');
    const p = pergunta33();
    ok('Reabrir: duas saídas claras (Voltar a imprimir, com a hora de início, ou Voltar para a fila), em botões grandes', !!p && p.titulo === 'Reabrir a ordem' && p.botoes.length === 3 &&
      /^Voltar a imprimir \(iniciou (hoje|ontem) às \d\d:\d\d\)$/.test(p.botoes[0]) && p.botoes[1] === 'Voltar para a fila' && p.botoes[2] === 'Cancelar' && !perguntas33.length, [p, perguntas33]);
    resposta33(p.botoes[0]);                                         // a 2× Chaveiro (e2-o8) está imprimindo
    await pausa(300);
    const pOc = pergunta33();
    ok('Reabrir: "Voltar a imprimir" com outra ordem imprimindo pergunta antes, como o Iniciar (A impressora está ocupada), e nada muda até a resposta', !!pOc && pOc.titulo === 'A impressora está ocupada' &&
      pOc.texto === '2× Chaveiro E2 está imprimindo.' && pOc.botoes.join('|') === 'Voltar para a fila|Deixar as duas imprimindo|Cancelar' && st33('e2-o7') === 'concluido' && st33('e2-o8') === 'imprimindo', [pOc, st33('e2-o7')]);
    if (pOc) resposta33('Deixar as duas imprimindo');
    await pausa(300);
    ok('Reabrir: "Voltar a imprimir" guarda a hora de início', st33('e2-o7') === 'imprimindo' && noBanco('ordens', 'e2-o7').inicio === ini, [st33('e2-o7'), noBanco('ordens', 'e2-o7').inicio, ini]);
    opConcluir('e2-o7'); await pausa(300);
    opReabrir('e2-o7'); resposta33('Voltar para a fila');
    await pausa(300);
    ok('Reabrir: "Voltar para a fila" tira a hora de início', st33('e2-o7') === 'fila' && !noBanco('ordens', 'e2-o7').inicio, noBanco('ordens', 'e2-o7'));
    const n = novaOrdem({ id: 'e2-o9', produtoId: 'e2-noel', qtd: 1 }); iniciarOrdem(n); n.inicio = ha(60); put('ordens', n); concluirOrdem(n); concluirOrdem(n);
    await pausa(300);
    opReabrir('e2-o9');
    const p2 = pergunta33();
    if (p2) resposta33('Voltar para o acabamento');
    await pausa(300);
    ok('Reabrir uma que passou pelo acabamento: volta para o acabamento', !!p2 && p2.botoes.join('|') === 'Voltar para o acabamento|Cancelar' && st33('e2-o9') === 'acabamento', [p2, st33('e2-o9')]);
  });
  await tenta(['Na frente: a ordem passa a ser a próxima', 'Na frente: Desfazer devolve o lugar (o banco fica igual ao de antes)'], async () => {
    const fila = () => filaProducao().filter(x => x.o.status === 'fila').map(x => x.o.id);
    const antes = bancoTexto(), ult = fila().pop();
    opFrente(ult);
    await pausa(300);
    ok('Na frente: a ordem passa a ser a próxima', fila()[0] === ult && avisos32().some(t => /^Passou para a frente: .+\. É a próxima\./.test(t)), fila());
    desfazer33();
    await pausa(300);
    ok('Na frente: Desfazer devolve o lugar (o banco fica igual ao de antes)', bancoTexto() === antes && fila().pop() === ult, fila());
  });
  // Falhou: a árvore (duas cores, 9h12 de impressão) imprimindo há 4h36 (metade)
  S.ordens.filter(o => o.status === 'imprimindo').forEach(o => reabrirOrdem(o, 'fila'));
  const oF2 = novaOrdem({ id: 'e2-of', produtoId: 'e2-arvore', qtd: 2 }); iniciarOrdem(oF2); oF2.inicio = ha(276); put('ordens', oF2);
  await pausa();
  const chip33 = txt => { const b = $$('#modal .op-chip').find(x => x.textContent.trim().startsWith(txt)); if (!b) throw new Error('sem o botão ' + txt); b.click(); };
  await tenta(['Falhou: o motivo em 8 botões e as gramas já calculadas pelo tempo impresso (50% = 95 g + 14 g), à vista para trocar',
    'Falhou: sem tocar no motivo, nada é gravado e a janela avisa', 'Falhou: "Voltar para a fila" registra uma falha por filamento, com o código fixo e a ordem, e a ordem volta para a fila',
    'Falhou: a perda dos dois filamentos de uma peça de duas cores conta como uma falha só ("Falhou 1 vez")', 'Falhou: Desfazer tira as falhas e a ordem volta como estava (o banco fica igual ao de antes)',
    'Falhou: "Imprimir de novo agora" registra e a impressão recomeça agora', 'Falhou: "Continua imprimindo" registra e a ordem continua com a mesma hora de início',
    'Falhou: a janela avisa quando a ordem já tem falha registrada'], async () => {
    const antes = bancoTexto(), branco0 = noBanco('filamentos', 'e2-branco').estoqueG, azul0 = noBanco('filamentos', 'e2-azul').estoqueG;
    opFalhou('e2-of');
    const f = $('#modal form.op-falha'), motivos = $$('#op-motivos .op-chip').map(b => b.textContent), g = i => (campoDoForm(f, 'g' + i) || {}).value;
    ok('Falhou: o motivo em 8 botões e as gramas já calculadas pelo tempo impresso (50% = 95 g + 14 g), à vista para trocar', !!f && motivos.length === 8 && motivos.join('|') === opMotivos.join('|') &&
      g(0) === '95' && g(1) === '14' && /^50% já impresso/.test(($('#modal .op-chip.on') || {}).textContent || '') && /Imprimir de novo agora/.test($('#modal button[type=submit]').textContent) &&
      $$('#modal .actions .op-manter').map(b => b.textContent).join('|') === 'Continua imprimindo|Voltar para a fila', [motivos, g(0), g(1)]);
    f.requestSubmit();
    await pausa(200);
    ok('Falhou: sem tocar no motivo, nada é gravado e a janela avisa', bancoTexto() === antes && !!$('#modal.open') && $('#op-motivos').classList.contains('erro') && avisos32().some(t => /Toque no que aconteceu/.test(t)), 0);
    chip33('Entupimento'); campoDoForm(f, 'g0').value = '100';
    opSaidaFalha('fila');
    await pausa(300);
    const cods = ['fa-e2-of-e2-branco-0', 'fa-e2-of-e2-azul-0'].map(c => noBanco('falhas', c));
    ok('Falhou: "Voltar para a fila" registra uma falha por filamento, com o código fixo e a ordem, e a ordem volta para a fila', !$('#modal.open') && cods.every(x => x && x.ordemId === 'e2-of' && x.motivo === 'Entupimento') &&
      cods[0].gramas === 100 && cods[1].gramas === 14 && noBanco('filamentos', 'e2-branco').estoqueG === branco0 - 100 && noBanco('filamentos', 'e2-azul').estoqueG === azul0 - 14 && st33('e2-of') === 'fila' && !noBanco('ordens', 'e2-of').inicio,
      [cods, st33('e2-of')]);
    const x = filaProducao().find(y => y.o.id === 'e2-of');
    ok('Falhou: a perda dos dois filamentos de uma peça de duas cores conta como uma falha só ("Falhou 1 vez")', falhasDaOrdem(byId('ordens', 'e2-of')) === 1 && cods[1].evento === cods[0].id &&
      /Falhou 1 vez/.test(opLinhaFila(x, [x], false)) && noBanco('ordens', 'e2-of').falhas === 1, [falhasDaOrdem(byId('ordens', 'e2-of')), cods[1]]);
    desfazer33();
    await pausa(300);
    ok('Falhou: Desfazer tira as falhas e a ordem volta como estava (o banco fica igual ao de antes)', bancoTexto() === antes && st33('e2-of') === 'imprimindo', st33('e2-of'));
    const ini0 = noBanco('ordens', 'e2-of').inicio;
    opFalhou('e2-of'); chip33('Suporte falhou'); $('#modal form').requestSubmit();
    await pausa(300);
    ok('Falhou: "Imprimir de novo agora" registra e a impressão recomeça agora', st33('e2-of') === 'imprimindo' && Date.now() - Date.parse(noBanco('ordens', 'e2-of').inicio) < 60000 && noBanco('ordens', 'e2-of').inicio !== ini0 &&
      !!noBanco('falhas', 'fa-e2-of-e2-branco-0') && avisos32().some(t => /^Falha registrada \(109 g, Suporte falhou\)\. A impressão recomeçou agora\./.test(t)), [st33('e2-of'), avisos32().slice(-1)]);
    const ini1 = noBanco('ordens', 'e2-of').inicio;
    opFalhou('e2-of');
    const aviso = ($('#modal form .aviso') || {}).textContent || '';
    chip33('Descolou da mesa'); opSaidaFalha('continua');
    await pausa(300);
    // o código da falha seguinte conta os registros (os 2 filamentos da falha de antes), como a versão 17: termina em -2
    ok('Falhou: "Continua imprimindo" registra e a ordem continua com a mesma hora de início', st33('e2-of') === 'imprimindo' && noBanco('ordens', 'e2-of').inicio === ini1 && !!noBanco('falhas', 'fa-e2-of-e2-branco-2') &&
      falhasDaOrdem(byId('ordens', 'e2-of')) === 2, [st33('e2-of'), falhasDaOrdem(byId('ordens', 'e2-of')), S.falhas.filter(f => f.ordemId === 'e2-of').map(f => f.id)]);
    ok('Falhou: a janela avisa quando a ordem já tem falha registrada', /^Esta ordem já tem 1 falha registrada: a última, \d+ g de PLA (Branco|Azul) E2, agora há pouco\. Registre de novo só se for outra\.$/.test(aviso), aviso);
  });
  await tenta(['Falhou: a mesma falha registrada no outro aparelho ao mesmo tempo entra uma vez só (o filamento baixa uma vez)',
    'Falhou: a mesma falha, que chegou do outro aparelho com a janela aberta, não entra de novo e quem salva é avisado',
    'Falhou: a ordem mudou no outro aparelho com a janela aberta: nada é gravado e aparece o aviso',
    'Falhou: a ordem mudou no outro aparelho e este ainda não sabia: a falha entra uma vez e a mudança da ordem não; o aviso diz que a falha foi registrada e que a ordem não mudou (com Desfazer), sem mandar repetir',
    'Falhou: o Desfazer desse aviso tira só a falha (o filamento volta) e a ordem fica como o outro aparelho deixou'], async () => {
    // o outro PC (também na versão 18) registra a mesma falha (os mesmos códigos: o n conta os registros, nCodigoFalha) direto no
    // banco; este PC ainda não sabe e salva a sua
    const nOutro = () => [nCodigoFalha(byId('ordens', 'e2-of')), falhasDaOrdem(byId('ordens', 'e2-of'))];
    let [n, nEv] = nOutro();
    const gravarOutro = (num, n1, ev1) => outroPC([{ n: num, ops: [{ c: 'filamentos', i: 'e2-branco', t: 'mudar', p: [{ a: { estoqueG: -95 } }] }, { c: 'filamentos', i: 'e2-azul', t: 'mudar', p: [{ a: { estoqueG: -14 } }] },
      { c: 'falhas', i: 'fa-e2-of-e2-branco-' + n1, t: 'novo', d: { data: hoje(), produtoId: 'e2-arvore', filamentoId: 'e2-branco', gramas: 95, motivo: 'Entupimento', ordemId: 'e2-of', custo: 9.5, criadoEm: agoraISO() } },
      { c: 'falhas', i: 'fa-e2-of-e2-azul-' + n1, t: 'novo', d: { data: hoje(), produtoId: 'e2-arvore', filamentoId: 'e2-azul', gramas: 14, motivo: 'Entupimento', ordemId: 'e2-of', evento: 'fa-e2-of-e2-branco-' + n1, custo: 1.4, criadoEm: agoraISO() } },
      { c: 'ordens', i: 'e2-of', t: 'mudar', p: [{ s: { falhas: ev1 + 1 } }] }] }]);
    let branco0 = noBanco('filamentos', 'e2-branco').estoqueG;
    opFalhou('e2-of'); campoDoForm($('#modal form'), 'g0').value = '95'; campoDoForm($('#modal form'), 'g1').value = '14';
    gravarOutro(51, n, nEv);
    limparAvisos(); chip33('Entupimento'); opSaidaFalha('continua');
    await pausa(400);
    ok('Falhou: a mesma falha registrada no outro aparelho ao mesmo tempo entra uma vez só (o filamento baixa uma vez)', linhas32(d => d.ordemId === 'e2-of').length === 2 * (nEv + 1) &&
      ['fa-e2-of-e2-branco-' + n, 'fa-e2-of-e2-azul-' + n].every(c => !!noBanco('falhas', c)) && noBanco('filamentos', 'e2-branco').estoqueG === branco0 - 95 && byId('filamentos', 'e2-branco').estoqueG === branco0 - 95 &&
      avisos32().some(t => /Outro aparelho já tinha registrado a falha de 95 g de PLA Branco E2\. Nada foi gravado em dobro/.test(t)), [noBanco('filamentos', 'e2-branco').estoqueG, branco0, avisos32()]);
    [n, nEv] = nOutro(); branco0 = noBanco('filamentos', 'e2-branco').estoqueG;
    opFalhou('e2-of'); campoDoForm($('#modal form'), 'g0').value = '95'; campoDoForm($('#modal form'), 'g1').value = '14';
    gravarOutro(52, n, nEv);
    await carregarTudo(true);                                         // chega aqui com a janela aberta
    const antes = bancoTexto();
    limparAvisos(); chip33('Entupimento'); opSaidaFalha('fila');
    await pausa(300);
    ok('Falhou: a mesma falha, que chegou do outro aparelho com a janela aberta, não entra de novo e quem salva é avisado', bancoTexto() === antes && !$('#modal.open') &&
      avisos32().some(t => /^Outro aparelho já registrou esta falha \(95 g de PLA Branco E2\) enquanto esta janela estava aberta\. Nada foi gravado em dobro/.test(t)), avisos32());
    opFalhou('e2-of');
    const l = DBDemo._ler().linhas['ordens/e2-of'];
    outroPC([{ n: 53, ops: [{ c: 'ordens', i: 'e2-of', t: 'mudar', se: l.v, p: [{ s: { status: 'fila', inicio: '' } }] }] }]);
    await carregarTudo(true);
    const antes2 = bancoTexto();
    limparAvisos(); chip33('Outro'); $('#modal form').requestSubmit();
    await pausa(300);
    ok('Falhou: a ordem mudou no outro aparelho com a janela aberta: nada é gravado e aparece o aviso', bancoTexto() === antes2 && avisos32().some(t => /^Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta\. Nada foi gravado/.test(t)), avisos32());
    const o = byId('ordens', 'e2-of'); iniciarOrdem(o); o.inicio = ha(276); put('ordens', o);
    await pausa();
    [n, nEv] = nOutro(); branco0 = noBanco('filamentos', 'e2-branco').estoqueG;
    opFalhou('e2-of');
    const l2 = DBDemo._ler().linhas['ordens/e2-of'];
    outroPC([{ n: 54, ops: [{ c: 'ordens', i: 'e2-of', t: 'mudar', se: l2.v, p: [{ s: { status: 'fila', inicio: '' } }] }] }]);   // este PC ainda não sabe
    limparAvisos(); chip33('Outro'); campoDoForm($('#modal form'), 'g0').value = '50'; campoDoForm($('#modal form'), 'g1').value = '0';
    $('#modal form').requestSubmit();                                // Imprimir de novo agora
    await pausa(400);
    const vistos = $$('#toasts .toast').map(t => t.textContent);
    ok('Falhou: a ordem mudou no outro aparelho e este ainda não sabia: a falha entra uma vez e a mudança da ordem não; o aviso diz que a falha foi registrada e que a ordem não mudou (com Desfazer), sem mandar repetir',
      !!noBanco('falhas', 'fa-e2-of-e2-branco-' + n) && noBanco('filamentos', 'e2-branco').estoqueG === branco0 - 50 && st33('e2-of') === 'fila' && !noBanco('ordens', 'e2-of').inicio &&
      falhasDaOrdem(byId('ordens', 'e2-of')) === nEv + 1 && vistos.length === 1 && $$('#toasts .toast.com-acao').length === 1 &&
      /^Falha registrada \(50 g, Outro\)\. A ordem de 2× Árvore E2 não mudou: outro aparelho mexeu nela pouco antes, e a tela já mostra como ela ficou\.Desfazer$/.test(vistos[0]) &&
      !avisos32().some(t => /não foi gravada|repita/.test(t)), [noBanco('ordens', 'e2-of'), noBanco('filamentos', 'e2-branco').estoqueG, branco0, vistos]);
    const antesDesf = bancoTexto();
    desfazer33();
    await pausa(300);
    ok('Falhou: o Desfazer desse aviso tira só a falha (o filamento volta) e a ordem fica como o outro aparelho deixou', !noBanco('falhas', 'fa-e2-of-e2-branco-' + n) && noBanco('filamentos', 'e2-branco').estoqueG === branco0 &&
      st33('e2-of') === 'fila' && !noBanco('ordens', 'e2-of').inicio && bancoTexto() !== antesDesf && avisos32().some(t => /^Desfeito: a falha saiu/.test(t)), [noBanco('filamentos', 'e2-branco').estoqueG, branco0, st33('e2-of'), avisos32().slice(-2)]);
  });
  await tenta(['+ Registrar falha: com uma ordem imprimindo, abre o Falhou dela, com o link para a falha de outra peça', 'falha avulsa: nenhum filamento vem marcado (a pessoa escolhe)'], async () => {
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => reabrirOrdem(o, 'fila'));
    const o = byId('ordens', 'e2-of'); iniciarOrdem(o); put('ordens', o);
    await pausa();
    opRegistrarFalha();
    ok('+ Registrar falha: com uma ordem imprimindo, abre o Falhou dela, com o link para a falha de outra peça', ($('#modal h3') || {}).textContent === 'Falhou: 2× Árvore E2' && /Registrar falha de outra peça/.test(($('#modal form') || {}).textContent || ''), ($('#modal h3') || {}).textContent);
    opFalhaAvulsa();
    const s = $('#modal [name=filamentoId]');
    ok('falha avulsa: nenhum filamento vem marcado (a pessoa escolhe)', ($('#modal h3') || {}).textContent === 'Registrar falha' && !!s && s.value === '' && s.options[0].textContent === '— escolha o filamento —', s && s.value);
  });
  // Painel: um aviso de cada tipo de hoje (os de ordem, manutenção, material, produto, conta e alíquota) e um orçamento aprovado
  // (os valores do custo já conferidos: o aviso de conferir, da versão 25, tem a verificação dele na seção 39)
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY); await carregarTudo();
  // (e a fila de sempre, pela posição: a p2-o0, sem data, continua a primeira; desde a versão 26 com a fila pela data de entrega desligada)
  Object.assign(S.config, { impostoConfirmado: false, alertaEstoque: 200, custoConferido: true, filaPelaEntrega: false }); saveMeta('config');
  put('filamentos', { id: 'p2-f1', nome: 'PLA Pouco', tipo: 'PLA', cor: '#aa0000', precoKg: 100, estoqueG: 150 });
  put('filamentos', { id: 'p2-f2', nome: 'PLA Zero', tipo: 'PLA', cor: '#00aa00', precoKg: 100, estoqueG: 0 });
  put('filamentos', { id: 'p2-f3', nome: 'PLA Muito', tipo: 'PLA', cor: '#0000aa', precoKg: 100, estoqueG: 5000 });
  put('insumos', { id: 'p2-i1', nome: 'Caixa Pouca', unidade: 'un', custo: 1, estoque: 3, minimo: 5 });
  put('insumos', { id: 'p2-i2', nome: 'Caixa Zero', unidade: 'un', custo: 1, estoque: 0, minimo: 5 });
  put('produtos', { id: 'p2-a', nome: 'Peça A', materiais: [{ filamentoId: 'p2-f3', pesoG: 50 }], horas: 60, estoque: 0, estoqueMinimo: 4, precos: { direta: 30 } });
  // (estoque -5: as 3 ordens dela na fila cobrem 3; desde a versão 27 o aviso de estoque negativo desconta o que já está em produção)
  put('produtos', { id: 'p2-b', nome: 'Peça B', materiais: [{ filamentoId: 'p2-f3', pesoG: 20 }], horas: 1, estoque: -5, precos: { direta: 30 } });
  put('produtos', { id: 'p2-c', nome: 'Peça C', materiais: [{ filamentoId: 'p2-f3', pesoG: 20 }], horas: 1, estoque: 0, acabamento: true, precos: { direta: 30 } });
  const o_ = (id, produtoId, ordem, extra = {}) => put('ordens', { id, produtoId, qtd: 1, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(120), ordem, ...extra });
  o_('p2-o0', 'p2-b', 101);                                                          // a primeira da fila (sem "Na frente")
  o_('p2-o1', 'p2-b', 102, { prazo: addDias(hoje(), -1) });                           // atrasada
  o_('p2-o2', 'p2-b', 103, { prazo: hoje() });                                         // vence hoje
  o_('p2-o3', 'p2-a', 104, { prazo: addDias(hoje(), 1) });                            // 60 h de impressão: pela fila passa do prazo
  o_('p2-o4', 'p2-c', 4000, { status: 'acabamento', prazo: addDias(hoje(), -1), fimImpressao: hoje(), fimImpressaoEm: ha(60), passouAcabamento: true, consumo: [], insumosUsados: [] });
  put('manutItens', { id: 'p2-m1', nome: 'Limpar a mesa', intervaloH: 1, ultimaH: horimetro() - 2 });   // vencida
  put('manutItens', { id: 'p2-m2', nome: 'Trocar o bico', intervaloH: 100, ultimaH: horimetro() - 90 });  // próxima
  put('clientes', { id: 'p2-c1', nome: 'Cliente Painel' });
  criarConta({ id: 'p2-ct1', tipo: 'pagar', descricao: 'Conta vencida', valor: 100, vencimento: addDias(hoje(), -1) });
  criarConta({ id: 'p2-ct2', tipo: 'pagar', descricao: 'Conta de hoje', valor: 50, vencimento: hoje() });
  criarConta({ id: 'p2-ct3', tipo: 'receber', descricao: 'A receber atrasada', valor: 80, vencimento: addDias(hoje(), -2), clienteId: 'p2-c1' });
  criarConta({ id: 'p2-ct4', tipo: 'pagar', descricao: 'Conta da semana', valor: 30, vencimento: addDias(hoje(), 3) });
  put('orcamentos', { id: 'p2-orc', numero: 7, data: hoje(), validade: addDias(hoje(), 7), clienteId: 'p2-c1', clienteNome: '', itens: [{ produtoId: 'p2-a', descricao: 'Peça A', qtd: 2, precoUnit: 30 }], desconto: 0, sinalPct: 0, status: 'aprovado', ordensGeradas: false });
  await pausa(300);
  // desde a versão 19 (etapa 3), os avisos de filamento e insumo ficam em O que comprar (#op-material, no lugar de Material
  // acabando), com Comprei e Repor no lugar do Abrir: as verificações abaixo conferem o mesmo, na lista nova
  await tenta(['Painel: os avisos de hoje continuam todos, cada um na sua lista (Precisa de atenção, Contas e O que comprar)',
    'Painel: cada linha tem o botão que resolve (Feito, Na frente, Pronto, Criar ordem com o código fixo, Produzir, Pagar, Receber, Comprei e Repor)',
    'Painel: no celular, três ícones no alto pulam até as listas'], async () => {
    ['atencao', 'contas', 'comprar'].forEach(k => { opListaAberta[k] = true; });          // "Ver mais" aberto nas três listas
    const av = alertas(), at = opItensAtencao(), ct = opItensContas(), mt = materiaisParaComprar().comprar, p = VIEWS.painel();
    ['atencao', 'contas', 'comprar'].forEach(k => { opListaAberta[k] = false; });
    const kinds = [...new Set(av.map(a => a.k + ':' + a.tipo))].sort();
    const nome = a => (a.k === 'filamento' ? byId('filamentos', a.id) : a.k === 'insumo' ? byId('insumos', a.id) : byId('produtos', a.id) || {}).nome;
    const naLista = a => (['conta-vencida', 'conta-hoje', 'receber'].includes(a.k) ? ct.some(x => x.b.id === a.id)
      : ['filamento', 'insumo'].includes(a.k) ? mt.some(m => m.id === a.id && m.t === (a.k === 'filamento' ? 'fil' : 'ins')) && p.includes(`data-id="${a.id}"`)
        : ['atrasada', 'hoje', 'estoura'].includes(a.k) ? at.some(x => x.k === a.k && x.titulo === esc(opOrdemTxt(byId('ordens', a.id))))
          : ['manut-vencida', 'manut-proxima', 'minimo'].includes(a.k) ? at.some(x => x.k === a.k && x.b && x.b.id === a.id)
            : a.k === 'negativo' ? at.some(x => x.k === a.k && x.titulo === esc(nome(a))) : a.k === 'aliquota' && at.some(x => x.k === 'aliquota'));
    ok('Painel: os avisos de hoje continuam todos, cada um na sua lista (Precisa de atenção, Contas e O que comprar)', av.length === 16 && kinds.length === 15 && av.every(naLista) &&
      at.length === 10 && ct.length === 4 && mt.length === 4 && /id="op-atencao"/.test(p) && /id="op-contas"/.test(p) && /id="op-material"/.test(p), { av: av.map(a => a.k + ':' + a.tipo), kinds, faltam: av.filter(a => !naLista(a)).map(a => a.texto), at: at.length, ct: ct.length, mt: mt.length });
    const tem = (fn, id, rot) => new RegExp(`data-id="${id}"[^>]*onclick="${fn}\\(this\\.dataset\\.id[^"]*\\)">${rot}<`).test(p);
    const botoes = { feito: tem('opFeito', 'p2-m1', 'Feito') && tem('opFeito', 'p2-m2', 'Feito'), frente: tem('opFrente', 'p2-o1', 'Na frente') && tem('opFrente', 'p2-o2', 'Na frente') && tem('opFrente', 'p2-o3', 'Na frente'),
      primeira: !/data-id="p2-o0"[^>]*onclick="opFrente/.test(p), pronto: tem('opAcabamentoPronto', 'p2-o4', 'Pronto'), produzir: tem('comProduzirOrcamento', 'p2-orc', 'Produzir'),
      criar: new RegExp(`data-id="p2-a" data-qtd="3" data-cod="${codigoSugestao('p2-a')}" onclick="opCriarDaSugestao\\(this\\.dataset\\.id, this\\.dataset\\.qtd, this\\.dataset\\.cod\\)">Criar ordem<`).test(p),
      pagar: tem('ctaPagar', 'p2-ct1', 'Pagar') && tem('ctaPagar', 'p2-ct2', 'Pagar') && tem('ctaPagar', 'p2-ct4', 'Pagar'), receber: tem('ctaPagar', 'p2-ct3', 'Receber'),
      // (desde a versão 27 o estoque negativo tem Produzir no lugar do Abrir da tela de vendas)
      abrir: tem('opProduzirFalta', 'p2-b', 'Produzir') && /href="#config">Abrir</.test(p),
      comprei: ['p2-f1', 'p2-f2'].every(id => new RegExp(`data-t="fil" data-id="${id}" onclick="cadComprei\\(this\\.dataset\\.t, this\\.dataset\\.id\\)">Comprei<`).test(p)),
      repor: ['p2-i1', 'p2-i2'].every(id => new RegExp(`data-t="ins" data-id="${id}" onclick="cadComprei\\(this\\.dataset\\.t, this\\.dataset\\.id\\)">Repor<`).test(p)) };
    ok('Painel: cada linha tem o botão que resolve (Feito, Na frente, Pronto, Criar ordem com o código fixo, Produzir, Pagar, Receber, Comprei e Repor)', Object.values(botoes).every(Boolean), botoes);
    const saltos = (/class="op-saltos"[\s\S]*?<\/div>/.exec(p) || [''])[0];
    ok('Painel: no celular, três ícones no alto pulam até as listas', (saltos.match(/class="op-salto"/g) || []).length === 3 && /aria-label="Precisa de atenção: 10"/.test(saltos) && /aria-label="Contas: 4"/.test(saltos) &&
      /aria-label="O que comprar: 4"/.test(saltos) && /opIrBloco\('op-atencao'\)/.test(saltos) && /opIrBloco\('op-contas'\)/.test(saltos) && /opIrBloco\('op-material'\)/.test(saltos), saltos.slice(0, 400));
  });
  await tenta(['Painel: Feito, Pagar e Receber abrem as janelas de sempre', 'Painel: Produzir faz a pergunta de sempre e cria as ordens do orçamento',
    'Painel: Criar ordem cria a ordem da sugestão em um clique, com o código fixo, e tem Desfazer', 'Painel: a mesma sugestão criada no outro aparelho ao mesmo tempo entra uma vez só',
    'Painel: Criar ordem com a tela parada (a ordem da sugestão já chegou do outro aparelho) pergunta antes', 'Painel: Na frente tem Desfazer'], async () => {
    // os botões das linhas do Painel desenhado (não as funções direto)
    ir('painel'); render();
    const janela = (linha, rot) => { const li = $$('#main .op-lista li').find(x => x.textContent.includes(linha)), bt = li && $$('button', li).find(x => x.textContent.trim() === rot);
      if (!bt) return 'sem o botão ' + rot; bt.click(); const t = ($('#modal h3') || {}).textContent; if (FORM) FORM.sujo = false; fecharModal(); return t; };
    const j1 = janela('Limpar a mesa', 'Feito'), j2 = janela('Conta vencida', 'Pagar'), j3 = janela('A receber atrasada', 'Receber');
    ok('Painel: Feito, Pagar e Receber abrem as janelas de sempre', j1 === 'Manutenção feita' && j2 === 'Pagar conta' && j3 === 'Receber conta', [j1, j2, j3]);
    perguntas33.length = 0;
    comProduzirOrcamento('p2-orc');
    // desde a versão 26 a pergunta é uma janela (a do navegador não deixava escolher a data de entrega, "Entregar até"): as ordens do orçamento
    // à vista, nada criado antes de confirmar; confirmada sem data, como antes
    const jan33 = ($('#modal.open h3') || {}).textContent || '', lista33 = ($('#modal.open .com-prod-itens') || {}).textContent || '', nada33 = !S.ordens.some(o => o.orcamentoId === 'p2-orc');
    if ($('#modal.open form')) $('#modal.open form').requestSubmit();
    await pausa(300);
    ok('Painel: Produzir faz a pergunta de sempre e cria as ordens do orçamento', jan33 === 'Produzir o orçamento nº 7' && /2× Peça A/.test(lista33) && nada33 && !perguntas33.length && S.ordens.filter(o => o.orcamentoId === 'p2-orc').length === 1 &&
      !opItensAtencao().some(x => x.k === 'orcamento'), { jan33, lista33, nada33, perguntas33 });
    const antes = bancoTexto(), cod = codigoSugestao('p2-a'), q = sugestoesProducao().find(s => s.p.id === 'p2-a').falta;
    opCriarDaSugestao('p2-a', q, cod);
    await pausa(300);
    ok('Painel: Criar ordem cria a ordem da sugestão em um clique, com o código fixo, e tem Desfazer', !$('#modal.open') && (noBanco('ordens', cod) || {}).qtd === q && noBanco('ordens', cod).status === 'fila' &&
      avisos32().some(t => /^Ordem criada: \d+× Peça A\. Ela entrou no fim da fila\.Desfazer$/.test(t)), [cod, noBanco('ordens', cod), avisos32().slice(-1)]);
    desfazer33();
    await pausa(300);
    const desfeito = bancoTexto() === antes;
    const cod2 = codigoSugestao('p2-a');
    outroPC([{ n: 61, ops: [{ c: 'ordens', i: cod2, t: 'novo', d: { produtoId: 'p2-a', qtd: q, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: Date.now() + 9e6 } }] }]);
    limparAvisos();
    opCriarDaSugestao('p2-a', q, cod2);                               // este PC ainda não sabe
    await pausa(300);
    ok('Painel: a mesma sugestão criada no outro aparelho ao mesmo tempo entra uma vez só', desfeito && linhas32(d => /^sg-p2-a-/.test(d.id)).length === 1 &&
      avisos32().some(t => /^Outro aparelho já tinha registrado a ordem de produção de \d+× Peça A\. Nada foi gravado em dobro/.test(t)), [desfeito, linhas32(d => d.produtoId === 'p2-a').map(d => d.id), avisos32()]);
    put('produtos', { ...byId('produtos', 'p2-a'), estoqueMinimo: 12 });
    await pausa(300);
    const cod3 = codigoSugestao('p2-a'), q3 = sugestoesProducao().find(s => s.p.id === 'p2-a').falta;
    outroPC([{ n: 62, ops: [{ c: 'ordens', i: cod3, t: 'novo', d: { produtoId: 'p2-a', qtd: 2, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: Date.now() + 9e6 } }] }]);
    await carregarTudo(true);                                         // chegou; a tela ficou parada com o botão antigo
    opCriarDaSugestao('p2-a', q3, cod3);
    const pg = pergunta33();
    if (pg) resposta33('Não criar');
    await pausa(300);
    ok('Painel: Criar ordem com a tela parada (a ordem da sugestão já chegou do outro aparelho) pergunta antes', !!pg && pg.titulo === 'Ordem igual' && /2× Peça A/.test(pg.texto) && linhas32(d => /^sg-p2-a-/.test(d.id)).length === 2, [pg, linhas32(d => d.produtoId === 'p2-a').map(d => d.id)]);
    const antes2 = bancoTexto();
    opFrente('p2-o2');
    await pausa(300);
    const primeira = filaProducao().find(x => x.o.status === 'fila').o.id;
    desfazer33();
    await pausa(300);
    ok('Painel: Na frente tem Desfazer', primeira === 'p2-o2' && bancoTexto() === antes2, primeira);
  });
  await tenta(['a tela mudou pelo outro aparelho: os botões do bloco e das listas esperam 1 s (e voltam a valer depois)', 'depois de uma ação deste aparelho, os botões não esperam'], async () => {
    ir('painel'); render();
    await pausa(1000);                                                // longe da última gravação daqui
    const b = BASE.get('ordens/p2-o2');
    aplicarRemoto({ tipo: 'UPSERT', colecao: 'ordens', id: 'p2-o2', dados: { ...b.d, status: 'imprimindo', inicio: agoraISO() }, versao: b.v + 50, atualizado_em: agoraISO() });
    await pausa(450);
    const esperando = $('#main').classList.contains('op-espera'), estilo = getComputedStyle($('#main .op-acao')).pointerEvents;
    await pausa(900);
    ok('a tela mudou pelo outro aparelho: os botões do bloco e das listas esperam 1 s (e voltam a valer depois)', esperando && estilo === 'none' && !$('#main').classList.contains('op-espera'), [esperando, estilo]);
    opFrente('p2-o3');
    await pausa(450);
    ok('depois de uma ação deste aparelho, os botões não esperam', !$('#main').classList.contains('op-espera'), 0);
  });

  // 33b. versão 18, correções da revisão da etapa 2 (cada verificação falha no código de antes delas). Banco limpo; o "outro PC"
  // grava direto no banco local, e o que ele fez chega aqui com carregarTudo(true) (ou nem chega: "este PC ainda não sabe").
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY); await carregarTudo(); ir('painel'); render();
  limparAvisos();
  put('filamentos', { id: 'r2-f1', nome: 'PLA R2', tipo: 'PLA', cor: '#cc2222', precoKg: 100, estoqueG: 5000 });
  put('filamentos', { id: 'r2-f2', nome: 'PETG R2', tipo: 'PETG', cor: '#2222cc', precoKg: 120, estoqueG: 5000 });
  put('produtos', { id: 'r2-vaso', nome: 'Vaso R2', materiais: [{ filamentoId: 'r2-f1', pesoG: 15 }, { filamentoId: 'r2-f2', pesoG: 5 }], horas: 1, estoque: 0, precos: { direta: 40 } });
  put('produtos', { id: 'r2-lum', nome: 'Luminária R2', materiais: [{ filamentoId: 'r2-f1', pesoG: 25 }], horas: 1.5, estoque: 0, precos: { direta: 70 } });
  const ordemR2 = (id, produtoId, qtd, ordem, extra = {}) => put('ordens', { id, produtoId, qtd, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(120), ordem, ...extra });
  const linhaR2 = id => DBDemo._ler().linhas['ordens/' + id];
  const imprimindoR2 = () => Object.values(DBDemo._ler().linhas).filter(l => l.d.status === 'imprimindo' && /^r2-/.test(l.d.id)).map(l => l.d.id).sort().join();
  const vistosR2 = () => $$('#toasts .toast').map(t => t.textContent);
  // o que o outro PC gravou chega aqui (a tela fica como estava: uma janela ou pergunta aberta continua aberta)
  const chegaR2 = async () => { for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100); for (let i = 0; i < 5 && (await carregarTudo(true)) === false; i++) await pausa(100); };
  // volta as ordens r2-a (imprimindo há 30 min) e r2-b (a próxima da fila) ao começo de cada cena, sem falhas
  const cenaR2 = async () => {
    await chegaR2();
    S.falhas.filter(f => /^r2-/.test(f.ordemId || '')).forEach(f => rm('falhas', f.id));
    S.ordens.filter(o => /^r2-/.test(o.id)).forEach(o => rm('ordens', o.id));
    ordemR2('r2-a', 'r2-vaso', 4, 1, { status: 'imprimindo', inicio: ha(30) }); ordemR2('r2-b', 'r2-lum', 2, 2);
    await pausa(300); for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
    limparAvisos();
  };
  await tenta(['impressora ocupada: o cursor começa em "Deixar as duas imprimindo" (o OK de antes): o Enter não conclui a impressão pela metade',
    'impressora ocupada: com a pergunta aberta, o outro aparelho concluiu a atual e iniciou outra: "Concluir a atual e iniciar esta" pergunta de novo, sem pôr duas imprimindo'], async () => {
    await cenaR2(); ordemR2('r2-c', 'r2-lum', 3, 3); await pausa();
    opIniciar('r2-c');
    const p = pergunta33(), foco = (document.activeElement || {}).textContent;
    ok('impressora ocupada: o cursor começa em "Deixar as duas imprimindo" (o OK de antes): o Enter não conclui a impressão pela metade', !!p && p.titulo === 'A impressora está ocupada' && foco === 'Deixar as duas imprimindo', [p, foco]);
    const la = linhaR2('r2-a'), lb = linhaR2('r2-b');
    outroPC([{ n: 71, ops: [{ c: 'ordens', i: 'r2-a', t: 'mudar', se: la.v, p: [{ s: { status: 'concluido', fim: hoje(), fimEm: agoraISO() } }] }] },
      { n: 72, ops: [{ c: 'ordens', i: 'r2-b', t: 'mudar', se: lb.v, p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] }] }]);
    await chegaR2();                                                  // chega aqui com a pergunta aberta
    resposta33('Concluir a atual e iniciar esta');
    await pausa(300);
    const p2 = pergunta33();
    ok('impressora ocupada: com a pergunta aberta, o outro aparelho concluiu a atual e iniciou outra: "Concluir a atual e iniciar esta" pergunta de novo, sem pôr duas imprimindo',
      !!p2 && p2.titulo === 'A impressora está ocupada' && p2.texto === '2× Luminária R2 está imprimindo.' && st33('r2-c') === 'fila' && imprimindoR2() === 'r2-b' &&
      avisos32().some(t => /^A ordem de 4× Vaso R2 já tinha sido concluída em outro aparelho\./.test(t)), [p2, st33('r2-c'), imprimindoR2(), avisos32()]);
    if (PERGUNTA) resposta33('Cancelar');
  });
  await tenta(['Concluir e iniciar a próxima: o outro aparelho recomeçou a que imprimia (não concluiu): o aviso diz que agora há duas imprimindo, com Desfazer da próxima',
    'Concluir e iniciar a próxima: esse Desfazer volta só a próxima para a fila'], async () => {
    await cenaR2();
    const la = linhaR2('r2-a');
    outroPC([{ n: 73, ops: [{ c: 'ordens', i: 'r2-a', t: 'mudar', se: la.v, p: [{ s: { inicio: agoraISO(), falhas: 1 } }] }] }]);   // Falhou "Imprimir de novo" no outro
    opConcluirEIniciar('r2-a', 'r2-b');                               // este PC ainda não sabe
    await pausa(400);
    const v = vistosR2();
    ok('Concluir e iniciar a próxima: o outro aparelho recomeçou a que imprimia (não concluiu): o aviso diz que agora há duas imprimindo, com Desfazer da próxima',
      imprimindoR2() === 'r2-a,r2-b' && v.length === 1 && $$('#toasts .toast.com-acao').length === 1 &&
      /^Outro aparelho mexeu na ordem de 4× Vaso R2 pouco antes, e ela continua imprimindo\. Iniciou: 2× Luminária R2\. Agora há 2 ordens imprimindo: confira\.Desfazer$/.test(v[0]), [imprimindoR2(), v]);
    desfazer33();
    await pausa(300);
    ok('Concluir e iniciar a próxima: esse Desfazer volta só a próxima para a fila', st33('r2-b') === 'fila' && !noBanco('ordens', 'r2-b').inicio && st33('r2-a') === 'imprimindo' && noBanco('ordens', 'r2-a').falhas === 1,
      [st33('r2-a'), st33('r2-b'), avisos32().slice(-1)]);
  });
  await tenta(['Concluir e iniciar a próxima: a conclusão valeu e o início da próxima não (o outro mexeu nela): o aviso diz isso, com Desfazer da conclusão'], async () => {
    await cenaR2();
    const lb = linhaR2('r2-b');
    outroPC([{ n: 74, ops: [{ c: 'ordens', i: 'r2-b', t: 'mudar', se: lb.v, p: [{ s: { obs: 'mexida no outro PC' } }] }] }]);
    opConcluirEIniciar('r2-a', 'r2-b');                               // este PC ainda não sabe
    await pausa(400);
    const v = vistosR2();
    ok('Concluir e iniciar a próxima: a conclusão valeu e o início da próxima não (o outro mexeu nela): o aviso diz isso, com Desfazer da conclusão', st33('r2-a') === 'concluido' && st33('r2-b') === 'fila' &&
      v.length === 1 && /^4 peças entraram no estoque de prontas\. 2× Luminária R2 não foi iniciada: outro aparelho mexeu nela pouco antes, e a tela já mostra como ela ficou\.Desfazer$/.test(v[0]), [st33('r2-a'), st33('r2-b'), v]);
  });
  await tenta(['Concluir e iniciar a próxima: Desfazer tocado antes da resposta, com a ordem já concluída no outro aparelho: a próxima volta para a fila e o aviso conta como ficou'], async () => {
    await cenaR2();
    const la = linhaR2('r2-a'), est0 = noBanco('produtos', 'r2-vaso').estoque;
    outroPC([{ n: 75, ops: [{ c: 'ordens', i: 'r2-a', t: 'mudar', se: la.v, p: [{ s: { status: 'concluido', fim: hoje(), fimEm: agoraISO() } }] }, { c: 'produtos', i: 'r2-vaso', t: 'mudar', p: [{ a: { estoque: 4 } }] }] }]);
    opConcluirEIniciar('r2-a', 'r2-b');                               // este PC ainda não sabe
    desfazer33();                                                     // e desfaz antes da resposta do banco
    await pausa(600);
    const v = vistosR2();
    ok('Concluir e iniciar a próxima: Desfazer tocado antes da resposta, com a ordem já concluída no outro aparelho: a próxima volta para a fila e o aviso conta como ficou',
      st33('r2-a') === 'concluido' && st33('r2-b') === 'fila' && noBanco('produtos', 'r2-vaso').estoque === est0 + 4 && byId('ordens', 'r2-b').status === 'fila' &&
      v.some(t => /^A ordem de 4× Vaso R2 já tinha sido concluída em outro aparelho\. 2× Luminária R2 está na fila\./.test(t)) && !v.some(t => /voltou a imprimir/.test(t)), [st33('r2-a'), st33('r2-b'), noBanco('produtos', 'r2-vaso').estoque, est0, v]);
  });
  await tenta(['Falhou: a saída da ordem não valeu e o aviso de sucesso já tinha saído (sem internet): o aviso diz que a falha foi registrada e que a ordem não mudou, sem Desfazer e sem mandar repetir'], async () => {
    await cenaR2();
    const la = linhaR2('r2-a');
    outroPC([{ n: 76, ops: [{ c: 'ordens', i: 'r2-a', t: 'mudar', se: la.v, p: [{ s: { status: 'fila', inicio: '' } }] }] }]);    // o outro voltou para a fila
    opFalhou('r2-a');                                                 // este PC ainda não sabe
    $$('#op-motivos .op-chip').find(b => b.textContent === 'Entupimento').click();
    opSaidaFalha('fila');
    $$('#toasts .toast.com-acao').forEach(t => t._sair());            // o aviso com o Desfazer já saiu (8 s sem internet)
    await pausa(400);
    const v = vistosR2();
    ok('Falhou: a saída da ordem não valeu e o aviso de sucesso já tinha saído (sem internet): o aviso diz que a falha foi registrada e que a ordem não mudou, sem Desfazer e sem mandar repetir',
      S.falhas.filter(f => f.ordemId === 'r2-a').length === 2 && st33('r2-a') === 'fila' && v.length === 1 && !$$('#toasts .toast.com-acao').length &&
      /^Falha registrada \(\d+ g, Entupimento\)\. A ordem de 4× Vaso R2 não mudou: outro aparelho mexeu nela pouco antes, e a tela já mostra como ela ficou\.✕?$/.test(v[0]) && !avisos32().some(t => /não foi gravada|repita/.test(t)), [st33('r2-a'), v]);
  });
  await tenta(['Falhou: no computador o cursor começa no primeiro motivo (não nas gramas)',
    'falha de uma peça de duas cores: o código da falha seguinte conta os registros, como a versão 17 (que ainda pode estar aberta noutra aba)',
    'aba antiga (versão 17) registra a mesma falha seguinte ao mesmo tempo: entra uma vez só (o filamento baixa uma vez)'], async () => {
    await cenaR2();
    opFalhou('r2-a');
    const a = document.activeElement;
    ok('Falhou: no computador o cursor começa no primeiro motivo (não nas gramas)', !!a && a === $('#op-motivos .op-chip') && a.textContent === opMotivos[0], [a && a.tagName, a && (a.name || a.textContent)]);
    $$('#op-motivos .op-chip').find(b => b.textContent === 'Entupimento').click();
    opSaidaFalha('continua');                                         // falha de duas cores: 2 registros, 1 falha
    await pausa(300);
    const o = byId('ordens', 'r2-a'), cod = codigoFalha(o, 'r2-f1', nCodigoFalha(o));
    const v17 = Math.max(num(o.falhas), S.falhas.filter(f => f.ordemId === 'r2-a').length);   // o n que a versão 17 usa
    ok('falha de uma peça de duas cores: o código da falha seguinte conta os registros, como a versão 17 (que ainda pode estar aberta noutra aba)', falhasDaOrdem(o) === 1 && cod === 'fa-r2-a-r2-f1-' + v17 && v17 === 2, [falhasDaOrdem(o), cod, v17]);
    const f10 = noBanco('filamentos', 'r2-f1').estoqueG;
    opFalhou('r2-a'); campoDoForm($('#modal form'), 'g0').value = '50'; campoDoForm($('#modal form'), 'g1').value = '0';
    // a aba antiga registra a mesma falha (50 g de PLA R2) com o código dela e a contagem dela (registros + 1); este PC ainda não sabe
    outroPC([{ n: 77, ops: [{ c: 'filamentos', i: 'r2-f1', t: 'mudar', p: [{ a: { estoqueG: -50 } }] }, { c: 'falhas', i: 'fa-r2-a-r2-f1-' + v17, t: 'novo', d: { data: hoje(), produtoId: 'r2-vaso', filamentoId: 'r2-f1', gramas: 50, motivo: 'Entupimento', ordemId: 'r2-a', custo: 5, criadoEm: agoraISO() } },
      { c: 'ordens', i: 'r2-a', t: 'mudar', p: [{ s: { falhas: v17 + 1 } }] }] }]);
    limparAvisos(); $$('#op-motivos .op-chip').find(b => b.textContent === 'Entupimento').click(); opSaidaFalha('continua');
    await pausa(400);
    ok('aba antiga (versão 17) registra a mesma falha seguinte ao mesmo tempo: entra uma vez só (o filamento baixa uma vez)', linhas32(d => d.ordemId === 'r2-a' && d.filamentoId === 'r2-f1').length === 2 &&
      noBanco('filamentos', 'r2-f1').estoqueG === f10 - 50 && avisos32().some(t => /Outro aparelho já tinha registrado a falha de 50 g de PLA R2\. Nada foi gravado em dobro/.test(t)),
      [linhas32(d => d.ordemId === 'r2-a').map(l => l.d.id), noBanco('filamentos', 'r2-f1').estoqueG, f10, avisos32()]);
  });
  await tenta(['fila com filamento: filamento excluído do cadastro aparece sem o visto (confira o cadastro)'], async () => {
    await cenaR2();
    put('produtos', { id: 'r2-sem', nome: 'Peça R2 sem filamento', materiais: [{ filamentoId: 'r2-f1', pesoG: 10 }, { filamentoId: 'r2-sumiu', pesoG: 20 }], horas: 1, estoque: 0, precos: { direta: 10 } });
    ordemR2('r2-s', 'r2-sem', 2, 9); await pausa();
    const h = opFios(materialDaFila().por.get('r2-s')), sumiu = h.split('<span class="op-fio').find(x => x.includes('Filamento excluído')) || '';
    ok('fila com filamento: filamento excluído do cadastro aparece sem o visto (confira o cadastro)', /Filamento excluído/.test(sumiu) && /confira o cadastro/.test(sumiu) && !/<svg/.test(sumiu), sumiu || h);
    excluirOrdem(byId('ordens', 'r2-s')); rm('produtos', 'r2-sem'); await pausa();
  });
  await tenta(['Precisa de atenção: a atrasada que está imprimindo e a primeira da fila que vence hoje têm o link para a Produção (Abrir)'], async () => {
    await cenaR2();
    const a = byId('ordens', 'r2-a'), b = byId('ordens', 'r2-b');
    a.prazo = addDias(hoje(), -1); put('ordens', a); b.prazo = hoje(); put('ordens', b); await pausa();
    const at = opItensAtencao(), la = at.find(x => x.titulo === esc(opOrdemTxt(a))), lb = at.find(x => x.titulo === esc(opOrdemTxt(b)));
    ok('Precisa de atenção: a atrasada que está imprimindo e a primeira da fila que vence hoje têm o link para a Produção (Abrir)', !!la && !!lb && !la.b && !lb.b &&
      /href="#producao">Abrir</.test(opLinhaLista(la)) && /href="#producao">Abrir</.test(opLinhaLista(lb)), [la, lb]);
  });
  await tenta(['Painel, Criar ordem com a tela parada: uma ordem igual feita à mão no outro aparelho (sem o código da sugestão) pergunta antes, como a janela de sempre',
    'Painel, Criar ordem: a sugestão é conferida de novo e a ordem sai com a quantidade de agora',
    'Painel, Criar ordem: o produto que já não está abaixo do mínimo não ganha outra ordem (e o aviso diz)'], async () => {
    await cenaR2();
    put('produtos', { id: 'r2-x', nome: 'Peça X R2', materiais: [{ filamentoId: 'r2-f1', pesoG: 5 }], horas: 0.5, estoque: 0, estoqueMinimo: 3, precos: { direta: 10 } });
    put('produtos', { id: 'r2-y', nome: 'Peça Y R2', materiais: [{ filamentoId: 'r2-f1', pesoG: 5 }], horas: 0.5, estoque: 0, estoqueMinimo: 3, precos: { direta: 10 } });
    put('produtos', { id: 'r2-z', nome: 'Peça Z R2', materiais: [{ filamentoId: 'r2-f1', pesoG: 5 }], horas: 0.5, estoque: 0, estoqueMinimo: 3, precos: { direta: 10 } });
    await pausa();
    const bt = id => (opItensAtencao().find(x => x.k === 'minimo' && x.b && x.b.id === id) || {}).b;   // o botão como estava na tela
    const [bx, by, bz] = ['r2-x', 'r2-y', 'r2-z'].map(bt);
    const manual = (n, id, produtoId, qtd, clienteId = '') => ({ n, ops: [{ c: 'ordens', i: id, t: 'novo', d: { produtoId, qtd, status: 'fila', data: hoje(), prazo: '', clienteId, obs: '', criadoEm: agoraISO(), ordem: Date.now() + n * 1e6 } }] });
    put('clientes', { id: 'r2-cli', nome: 'Cliente R2' }); await pausa();
    outroPC([manual(78, 'r2-manual-x', 'r2-x', 3), manual(79, 'r2-manual-y', 'r2-y', 2), manual(80, 'r2-manual-z', 'r2-z', 3, 'r2-cli')]);
    await chegaR2();                                                  // as ordens do outro chegam; a tela ficou parada com os botões antigos
    opCriarDaSugestao('r2-x', bx.qtd, bx.cod);
    const p = pergunta33();
    if (p) resposta33('Não criar');
    await pausa(300);
    ok('Painel, Criar ordem com a tela parada: uma ordem igual feita à mão no outro aparelho (sem o código da sugestão) pergunta antes, como a janela de sempre', !!p && p.titulo === 'Ordem igual' && /3× Peça X R2/.test(p.texto) &&
      linhas32(d => d.produtoId === 'r2-x').length === 1, [p, linhas32(d => d.produtoId === 'r2-x').map(l => l.d.id + ' ' + l.d.qtd)]);
    opCriarDaSugestao('r2-y', by.qtd, by.cod);
    await pausa(300);
    const ys = linhas32(d => d.produtoId === 'r2-y').map(l => l.d.qtd).sort().join();
    ok('Painel, Criar ordem: a sugestão é conferida de novo e a ordem sai com a quantidade de agora', by.qtd === 3 && ys === '1,2' && avisos32().some(t => /^Ordem criada: 1× Peça Y R2\./.test(t)), [by.qtd, ys, avisos32().slice(-1)]);
    limparAvisos();
    opCriarDaSugestao('r2-z', bz.qtd, bz.cod);
    await pausa(300);
    ok('Painel, Criar ordem: o produto que já não está abaixo do mínimo não ganha outra ordem (e o aviso diz)', linhas32(d => d.produtoId === 'r2-z').length === 1 &&
      avisos32().some(t => /^Peça Z R2 já não está abaixo do estoque mínimo .*Nada foi criado\./.test(t)), [linhas32(d => d.produtoId === 'r2-z').map(l => l.d.qtd), avisos32()]);
  });
  await tenta(['a tela mudou pelo outro aparelho só nas Contas: os botões do bloco que não mudaram nem saíram do lugar continuam valendo (só espera o que mudou)'], async () => {
    await cenaR2();
    criarConta({ id: 'r2-ct', tipo: 'pagar', descricao: 'Conta R2', valor: 10, vencimento: hoje() });
    ir('painel'); render();
    await pausa(1000);                                                // longe da última gravação daqui
    const b = BASE.get('contas/r2-ct');
    aplicarRemoto({ tipo: 'UPSERT', colecao: 'contas', id: 'r2-ct', dados: { ...b.d, pagoEm: hoje() }, versao: b.v + 50, atualizado_em: agoraISO() });
    await pausa(450);
    const so = $$('#op-imp .op-acao').find(x => /^Só concluir$/.test(x.textContent.trim())), pagar = $$('#op-contas button').filter(x => x.textContent.trim() === 'Pagar').length;
    ok('a tela mudou pelo outro aparelho só nas Contas: os botões do bloco que não mudaram nem saíram do lugar continuam valendo (só espera o que mudou)', !!so && !so.classList.contains('op-espera') && getComputedStyle(so).pointerEvents !== 'none' && !pagar,
      [!!so, so && getComputedStyle(so).pointerEvents, pagar]);
  });
  // 33c. versão 18, escolha do dono (27/11) na pergunta de pedido igual: só o pedido com cliente pergunta (a venda sem cliente,
  // a da feira, entra direto) e o cursor fica em "Não registrar"
  await tenta(['pedido igual: venda sem cliente (feira) repetida entra direto, sem pergunta',
    'pedido igual: com cliente, a segunda igual pergunta e o cursor começa em "Não registrar", o último botão: o Enter não registra em dobro',
    'pedido igual: "Não registrar" fecha a janela e avisa que nada entrou'], async () => {
    const pid = 'feira-e2', cid = 'feira-e2-cli';
    put('produtos', { id: pid, nome: 'Peça da feira', materiais: [], insumos: [], horas: 0, estoque: 20, estoqueMinimo: 0, precos: Object.fromEntries(S.canais.map(c => [c.id, 10])), maoObra: [] });
    put('clientes', { id: cid, nome: 'Cliente da feira', telefone: '', email: '', cidade: '', obs: '' });
    await pausa();
    const vendasDe = c => S.vendas.filter(v => (v.clienteId || '') === c && itensVenda(v).some(i => i.produtoId === pid)).length;
    const vender = async c => {
      comNovaVenda(pid); await pausa(100);
      if (c) { const s = $('#modal [name=clienteId]'); s.value = c; s.dispatchEvent(new Event('change', { bubbles: true })); }
      $('#modal form').requestSubmit(); await pausa(150);
    };
    await vender(''); await vender('');
    ok('pedido igual: venda sem cliente (feira) repetida entra direto, sem pergunta', vendasDe('') === 2 && !$('#modal .caixa.pergunta') && !$('#modal.open'), [vendasDe(''), !!$('#modal .caixa.pergunta')]);
    await vender(cid); await vender(cid);
    const p = $('#modal .caixa.pergunta'), bs = p ? $$('.pergunta-botoes .btn', p) : [];
    ok('pedido igual: com cliente, a segunda igual pergunta e o cursor começa em "Não registrar", o último botão: o Enter não registra em dobro',
      !!p && vendasDe(cid) === 1 && bs.length === 2 && /Registrar mais um/.test(bs[0].textContent) && /Não registrar/.test(bs[1].textContent) && document.activeElement === bs[1],
      [vendasDe(cid), document.activeElement && document.activeElement.textContent, bs.map(b => b.textContent)]);
    limparAvisos();
    if (p) responder(1);                                             // Não registrar
    await pausa(100);
    ok('pedido igual: "Não registrar" fecha a janela e avisa que nada entrou', !!p && !$('#modal.open') && vendasDe(cid) === 1 && avisos32().some(t => /^Nada foi registrado\./.test(t)), [vendasDe(cid), avisos32()]);
  });
  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 34. versão 19, etapa 3: compras e estoque. O que comprar contando a fila inteira (Painel e Compras), Comprei já preenchido com a
  // última compra (Repor com a última reposição), valor fora do comum, Já pedi, A caminho e Chegou, e Acertar estoque numa janela de
  // 1 campo. Banco limpo; o "outro PC" grava direto no banco local, como nas seções 31 a 33.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY); localStorage.removeItem('nexos-carretel'); await carregarTudo(); ir('painel'); render();
  limparAvisos();
  window.confirm = () => true;
  const dom34 = h => { const d = document.createElement('div'); d.innerHTML = h; return d; };
  const txt34 = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const secao34 = (h, id) => $('#' + id, dom34(h));
  const linhas34 = (h, id) => { const s = secao34(h, id); return s ? $$('li', s) : []; };
  // uma linha da lista O que comprar: "nome | o que diz | botões"
  const linha34 = li => [txt34($('.op-t b', li)), txt34($('.op-t small', li)), $$('.cad-bts button', li).map(txt34).join(' ')].join(' | ');
  const dica34 = el => txt34(el && el.parentElement && $('.hint', el.parentElement));
  const tiraAvisos34 = () => $$('#toasts .toast:not(.com-acao)').forEach(t => (t._sair ? t._sair() : t.remove()));
  const assenta34 = async () => { for (let i = 0; i < 80 && temPendencias(); i++) await pausa(50); };   // o que a cena de antes gravou já entrou
  put('fornecedores', { id: 'e3-fo1', nome: 'Voolt E3', contato: '', obs: '' });
  put('fornecedores', { id: 'e3-fo2', nome: 'Lab E3', contato: '', obs: '' });
  const fil34 = (id, nome, cor, precoKg, estoqueG) => put('filamentos', { id, nome, tipo: 'PLA', cor, precoKg, estoqueG });
  fil34('e3-preto', 'PLA Preto E3', '#111111', 104, 165); fil34('e3-branco', 'PLA Branco E3', '#eeeeee', 98, 2000); fil34('e3-dour', 'PLA Dourado E3', '#c9a227', 139, 118);
  fil34('e3-verde', 'PLA Verde E3', '#157a3a', 101, 410); fil34('e3-transl', 'PETG Translúcido E3', '#cfe6ee', 118, 0); fil34('e3-cinza', 'PLA Cinza E3', '#8d8f94', 97, 930);
  const ins34 = (id, nome, custo, estoque, minimo) => put('insumos', { id, nome, unidade: 'un', custo, estoque, minimo });
  ins34('e3-cx', 'Caixa E3', 2.1, 7, 15); ins34('e3-ima', 'Ímã E3', 0.75, 12, 30); ins34('e3-arg', 'Argola E3', 0.18, 5, 0); ins34('e3-etq', 'Etiqueta E3', 0.06, 410, 100);
  put('produtos', { id: 'e3-chave', nome: 'Chaveiro E3', materiais: [{ filamentoId: 'e3-preto', pesoG: 9 }, { filamentoId: 'e3-branco', pesoG: 3 }], insumos: [{ insumoId: 'e3-arg', qtd: 1 }], horas: 0.6, estoque: 0, precos: { direta: 14 } });
  put('produtos', { id: 'e3-suporte', nome: 'Suporte E3', materiais: [{ filamentoId: 'e3-preto', pesoG: 48 }], insumos: [], horas: 2.4, estoque: 0, precos: { direta: 29 } });
  put('produtos', { id: 'e3-arvore', nome: 'Árvore E3', materiais: [{ filamentoId: 'e3-verde', pesoG: 95 }, { filamentoId: 'e3-dour', pesoG: 14 }], insumos: [{ insumoId: 'e3-cx', qtd: 1 }], horas: 4.6, estoque: 0, precos: { direta: 69 } });
  put('produtos', { id: 'e3-cabos', nome: 'Organizador E3', materiais: [{ filamentoId: 'e3-cinza', pesoG: 16 }], insumos: [], horas: 0.9, estoque: 14, precos: { direta: 19 } });
  const ord34 = (id, produtoId, qtd, ordem) => put('ordens', { id, produtoId, qtd, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(120), ordem });
  ord34('e3-o1', 'e3-arvore', 4, 101); ord34('e3-o2', 'e3-chave', 20, 102); ord34('e3-o3', 'e3-suporte', 4, 103);
  const comp34 = (id, dd, f, fo, g, v) => put('compras', { id, data: addDias(hoje(), dd), filamentoId: f, fornecedorId: fo, pesoG: g, valor: v, precoKg: v / (g / 1000), obs: '', criadoEm: ha(6000 - dd) });
  comp34('e3-c1', -58, 'e3-preto', 'e3-fo2', 1000, 103.9); comp34('e3-c2', -21, 'e3-preto', 'e3-fo1', 1000, 104.5); comp34('e3-c3', -25, 'e3-dour', 'e3-fo2', 1000, 139);
  await pausa(300);
  await tenta(['O que comprar: os níveis (falta, acabou, acabando, vai e ok) e a falta da fila inteira (faltam 207 g e tem 165 g de preto; faltam 15 argolas)',
    'O que comprar: do mais urgente para o menos (falta, acabou, acabando, vai), filamento antes de insumo no empate',
    'O que comprar: a falta é a mesma conta da coluna Filamento da fila (a soma do que falta em cada ordem: 15 g + 192 g)',
    'O que comprar: o alerta de 200 g e o mínimo dos insumos continuam os de antes (todo aviso de filamento e insumo está na lista; o resto é a fila)',
    'O que comprar: só leitura (montar o Painel, Compras e a lista copiada não muda nada no banco)'], async () => {
    const sit = id => materiaisParaComprar().todos.find(m => m.id === id), p = sit('e3-preto'), a = sit('e3-arg');
    const niveis = ['e3-preto', 'e3-arg', 'e3-transl', 'e3-dour', 'e3-cx', 'e3-ima', 'e3-verde', 'e3-branco', 'e3-cinza', 'e3-etq'].map(id => id.slice(3) + ':' + sit(id).nivel).join();
    ok('O que comprar: os níveis (falta, acabou, acabando, vai e ok) e a falta da fila inteira (faltam 207 g e tem 165 g de preto; faltam 15 argolas)',
      niveis === 'preto:falta,arg:falta,transl:acabou,dour:acabando,cx:acabando,ima:acabando,verde:vai,branco:ok,cinza:ok,etq:ok' && p.falta === 207 && p.tem === 165 && p.fila === 372 &&
      a.falta === 15 && a.tem === 5 && a.fila === 20 && sit('e3-verde').sobra === 30, { niveis, p: [p.falta, p.tem, p.fila], a: [a.falta, a.tem, a.fila] });
    const ordem = materiaisParaComprar().comprar.map(m => m.id.slice(3)).join();
    ok('O que comprar: do mais urgente para o menos (falta, acabou, acabando, vai), filamento antes de insumo no empate', ordem === 'preto,arg,transl,dour,cx,ima,verde', ordem);
    const m = materialDaFila(), somaFalta = id => [...m.por.values()].reduce((s, r) => s + [...r.fils, ...r.ins].filter(x => x.id === id).reduce((t, x) => t + x.falta, 0), 0);
    ok('O que comprar: a falta é a mesma conta da coluna Filamento da fila (a soma do que falta em cada ordem: 15 g + 192 g)', somaFalta('e3-preto') === p.falta && somaFalta('e3-arg') === a.falta &&
      m.por.get('e3-o2').fils.find(x => x.id === 'e3-preto').falta === 15 && m.por.get('e3-o3').fils.find(x => x.id === 'e3-preto').falta === 192, [somaFalta('e3-preto'), somaFalta('e3-arg')]);
    const lista = materiaisParaComprar().comprar, ids = new Set(lista.map(x => x.id)), avisos = alertas().filter(x => x.k === 'filamento' || x.k === 'insumo').map(x => x.id);
    const sobra = lista.filter(x => x.nivel !== 'falta' && x.nivel !== 'vai' && !avisos.includes(x.id)).map(x => x.id);
    ok('O que comprar: o alerta de 200 g e o mínimo dos insumos continuam os de antes (todo aviso de filamento e insumo está na lista; o resto é a fila)', avisos.length === 5 && avisos.every(id => ids.has(id)) && !sobra.length &&
      lista.every(x => x.nivel !== 'ok'), { avisos, sobra });
    const antes = bancoTexto(), mats = JSON.stringify([S.filamentos, S.insumos]);
    VIEWS.painel(); VIEWS.compras(); cadListaComprar('painel'); cadTextoLista(lista);
    await pausa(200);
    ok('O que comprar: só leitura (montar o Painel, Compras e a lista copiada não muda nada no banco)', bancoTexto() === antes && JSON.stringify([S.filamentos, S.insumos]) === mats && !temPendencias(), 0);
  });
  await tenta(['Painel: O que comprar no lugar de Material acabando (#op-material), com Comprei ou Repor e Já pedi em cada linha e Copiar lista',
    'Painel: cada linha diz o que falta ou o que tem ("faltam 207 g · tem 165 g", "acabou", "vão sobrar 30 g") e o terceiro ícone do celular leva a O que comprar',
    'Painel: lista longa mostra os mais urgentes (5) e "Ver mais"', 'Compras: a lista completa, com o que a fila usa e a última compra'], async () => {
    const p = VIEWS.painel(), s = secao34(p, 'op-material'), li = linhas34(p, 'op-material'), b = (l, rot) => l && $$('button', l).find(x => x.textContent.trim() === rot);
    ok('Painel: O que comprar no lugar de Material acabando (#op-material), com Comprei ou Repor e Já pedi em cada linha e Copiar lista', !!s && s.classList.contains('op-bloco') && !/Material acabando/.test(p) &&
      txt34($('h2', s)) === 'O que comprar 7' && li.length === 5 && li.every(l => !!b(l, 'Já pedi') && (b(l, 'Comprei') || b(l, 'Repor'))) && b(li[0], 'Comprei').getAttribute('onclick') === 'cadComprei(this.dataset.t, this.dataset.id)' &&
      b(li[0], 'Comprei').dataset.id === 'e3-preto' && b(li[1], 'Repor').dataset.t === 'ins' && b(li[0], 'Já pedi').getAttribute('onclick') === 'cadPedi(this.dataset.t, this.dataset.id)' &&
      b(li[0], 'Comprei').classList.contains('op-acao') && !!$$('button', s).find(x => x.textContent === 'Copiar lista'), s && txt34(s).slice(0, 400));
    opListaAberta.comprar = true; const todas = linhas34(VIEWS.painel(), 'op-material').map(linha34); opListaAberta.comprar = false;
    ok('Painel: cada linha diz o que falta ou o que tem ("faltam 207 g · tem 165 g", "acabou", "vão sobrar 30 g") e o terceiro ícone do celular leva a O que comprar',
      todas.join(' / ') === 'PLA Preto E3 | faltam 207 g · tem 165 g | Comprei Já pedi / Argola E3 | faltam 15 un · tem 5 un | Repor Já pedi / PETG Translúcido E3 | acabou · aviso em 200 g | Comprei Já pedi / ' +
      'PLA Dourado E3 | tem 118 g · a fila usa 56 g | Comprei Já pedi / Caixa E3 | tem 7 un · mínimo 15 | Repor Já pedi / Ímã E3 | tem 12 un · mínimo 30 | Repor Já pedi / PLA Verde E3 | vão sobrar 30 g · tem 410 g | Comprei Já pedi' &&
      /aria-label="O que comprar: 7" onclick="opIrBloco\('op-material'\)"/.test(p), todas);
    ok('Painel: lista longa mostra os mais urgentes (5) e "Ver mais"', li.length === 5 && !!$$('button', s).find(x => x.textContent === 'Ver mais 2' && x.getAttribute('onclick') === "opAlternarLista('comprar')") && todas.length === 7, [li.length, todas.length]);
    const c = linhas34(VIEWS.compras(), 'cad-comprar').map(linha34);
    ok('Compras: a lista completa, com o que a fila usa e a última compra', c.length === 7 && /^PLA Preto E3 \| faltam 207 g · tem 165 g · a fila usa 372 g · última: R\$ 104,50 na Voolt E3 \(\d\d\/\d\d\) \| Comprei Já pedi$/.test(c[0]) &&
      /^PLA Dourado E3 \| tem 118 g · aviso em 200 g · a fila usa 56 g · última: R\$ 139,00 na Lab E3 \(\d\d\/\d\d\) \| Comprei Já pedi$/.test(c[3]), c);
  });
  await tenta(['Copiar lista: o texto para o WhatsApp tem o que comprar, em filamento e insumos, com a quantidade (rolos que cobrem o que falta) e a última compra',
    'Copiar lista: depois de copiar, o aviso oferece "Marcar tudo como pedido" (sem área de transferência, o texto abre numa janela para copiar à mão)',
    'Copiar lista: "Marcar tudo como pedido" marca tudo o que estava na lista, com Desfazer (o banco volta ao que era)'], async () => {
    await assenta34();
    const lista = materiaisParaComprar().comprar, t = cadTextoLista(lista);
    const esperado = `Lista de compras — Nexos (${dataBR(hoje())})\n\nFilamento\n• PLA Preto E3: 1 kg (última: ${brl(104.5)}, Voolt E3)\n• PETG Translúcido E3: 1 kg\n• PLA Dourado E3: 1 kg (última: ${brl(139)}, Lab E3)\n• PLA Verde E3: 1 kg` +
      '\n\nInsumos\n• Argola E3: 20 un\n• Caixa E3: 30 un\n• Ímã E3: 50 un';
    ok('Copiar lista: o texto para o WhatsApp tem o que comprar, em filamento e insumos, com a quantidade (rolos que cobrem o que falta) e a última compra', t === esperado, t);
    limparAvisos();
    await cadCopiarLista();
    const bt = $$('#toasts .toast.com-acao button').find(x => x.textContent === 'Marcar tudo como pedido'), janela = $('#cadListaTxt');
    ok('Copiar lista: depois de copiar, o aviso oferece "Marcar tudo como pedido" (sem área de transferência, o texto abre numa janela para copiar à mão)',
      (!!bt && avisos32().some(x => /^Lista copiada\. Cole no WhatsApp\./.test(x))) || (!!janela && janela.value === esperado), [!!bt, !!janela, avisos32()]);
    if ($('#modal.open')) fecharModal();
    $$('#toasts .toast').forEach(x => (x._sair ? x._sair() : x.remove()));
    const antes = bancoTexto();
    cadMarcarTudo(lista);
    await pausa(300);
    const marcados = lista.filter(m => !!(noBanco(m.t === 'fil' ? 'filamentos' : 'insumos', m.id) || {}).pedidoEm).length, aviso = avisos32().find(x => /^7 itens marcados como pedido\.Desfazer$/.test(x));
    const caminho = materiaisParaComprar().caminho.length;
    desfazer33();
    await pausa(300);
    ok('Copiar lista: "Marcar tudo como pedido" marca tudo o que estava na lista, com Desfazer (o banco volta ao que era)', marcados === 7 && caminho === 7 && !!aviso && bancoTexto() === antes &&
      avisos32().some(x => /^Desfeito: 7 itens voltaram para a lista do que comprar\./.test(x)), [marcados, caminho, avisos32()]);
  });
  await tenta(['Comprei: a janela de compra de hoje abre com o fornecedor, o peso e o valor da última compra, marcados "Igual à última", e o cursor no valor, selecionado',
    'Comprei: registrar sem mudar nada grava a compra igual à última e soma ao estoque',
    'Comprei: a compra guarda o preço médio e o estoque de antes e o preço médio que ficou depois',
    'Comprei: mudar um campo troca a marca dele para "Última: ..."; trocar o filamento na janela traz a última compra do novo (no que a pessoa não mexeu)',
    'Comprei: filamento sem compra anterior abre como sempre (1 kg, valor em branco, sem fornecedor)',
    'Comprei: Registrar compra sem filamento escolhido abre com o valor em branco (como sempre); escolher o filamento traz a última compra dele'], async () => {
    cadComprei('fil', 'e3-preto');
    const f = $('#modal form'), campo = k => campoDoForm(f, k), v = campo('valor');
    const selecionado = document.activeElement === v && v.selectionStart === 0 && v.selectionEnd === v.value.length;
    ok('Comprei: a janela de compra de hoje abre com o fornecedor, o peso e o valor da última compra, marcados "Igual à última", e o cursor no valor, selecionado',
      txt34($('#modal h3')) === 'Registrar compra de filamento' && campo('filamentoId').value === 'e3-preto' && campo('fornecedorId').value === 'e3-fo1' && campo('pesoG').value === '1000' && v.value === '104,50' &&
      ['fornecedorId', 'pesoG', 'valor'].every(k => /^Igual à última \(\d\d\/\d\d\)/.test(dica34(campo(k))) && campo(k).classList.contains('cad-igual')) && selecionado,
      { forn: campo('fornecedorId').value, peso: campo('pesoG').value, valor: v.value, dicas: ['fornecedorId', 'pesoG', 'valor'].map(k => dica34(campo(k))), ativo: document.activeElement && document.activeElement.name, selecionado });
    const est0 = noBanco('filamentos', 'e3-preto').estoqueG;
    f.requestSubmit();
    await pausa(300);
    const novas = linhas32(d => d.filamentoId === 'e3-preto' && /^cp-/.test(d.id)).map(l => l.d), c = novas[0] || {};
    ok('Comprei: registrar sem mudar nada grava a compra igual à última e soma ao estoque', !$('#modal.open') && novas.length === 1 && c.fornecedorId === 'e3-fo1' && c.pesoG === 1000 && c.valor === 104.5 &&
      c.data === hoje() && noBanco('filamentos', 'e3-preto').estoqueG === est0 + 1000, { novas, est: noBanco('filamentos', 'e3-preto').estoqueG, est0 });
    ok('Comprei: a compra guarda o preço médio e o estoque de antes e o preço médio que ficou depois', c.precoAntes === 104 && c.estAntes === 165 && c.precoDepois === arred((165 / 1000 * 104 + 104.5) / (1165 / 1000), 2) &&
      noBanco('filamentos', 'e3-preto').precoKg === c.precoDepois, c);
    cadComprei('fil', 'e3-preto');
    const f2 = $('#modal form'), c2 = k => campoDoForm(f2, k);
    c2('valor').value = '110'; c2('valor').dispatchEvent(new Event('input', { bubbles: true }));
    const marcaValor = dica34(c2('valor')), igualValor = c2('valor').classList.contains('cad-igual');
    c2('filamentoId').value = 'e3-dour'; c2('filamentoId').dispatchEvent(new Event('input', { bubbles: true }));
    ok('Comprei: mudar um campo troca a marca dele para "Última: ..."; trocar o filamento na janela traz a última compra do novo (no que a pessoa não mexeu)',
      /^Última: R\$\s104,50 \(\d\d\/\d\d\)/.test(marcaValor) && !igualValor && c2('valor').value === '110' && c2('fornecedorId').value === 'e3-fo2' && c2('pesoG').value === '1000' &&
      /^Igual à última/.test(dica34(c2('fornecedorId'))) && /^Última: R\$\s139,00/.test(dica34(c2('valor'))), { marcaValor, valor: c2('valor').value, forn: c2('fornecedorId').value, dicas: [dica34(c2('fornecedorId')), dica34(c2('valor'))] });
    if (FORM) FORM.sujo = false; fecharModal();
    cadComprei('fil', 'e3-cinza');
    const c3 = k => campoDoForm($('#modal form'), k);
    ok('Comprei: filamento sem compra anterior abre como sempre (1 kg, valor em branco, sem fornecedor)', c3('pesoG').value === '1000' && c3('valor').value === '' && c3('fornecedorId').value === '' &&
      !$$('#modal .cad-igual').length && document.activeElement === c3('valor'), [c3('pesoG').value, c3('valor').value, c3('fornecedorId').value]);
    if (FORM) FORM.sujo = false; fecharModal();
    // Registrar compra, sem filamento escolhido: desde a versão 21, a janela de vários itens (nada vem escolhido; escolher o filamento
    // traz a linha dele com a última compra)
    cadNovaCompra();
    const vazio = !$$('#modal .cad-n-it').length && !$$('#modal .cad-igual').length;
    cadNotaMarcar('fil', 'e3-preto');
    const v4 = $('#modal #cadNV0');
    ok('Comprei: Registrar compra sem filamento escolhido abre com o valor em branco (como sempre); escolher o filamento traz a última compra dele', vazio && !!v4 && v4.value === '104,50' &&
      cadNotaEst.forn === 'e3-fo1' && v4.classList.contains('cad-igual'), [vazio, v4 && v4.value, cadNotaEst && cadNotaEst.forn]);
  });
  await tenta(['Comprei: valor fora do comum (1045 no lugar de 104,50) aparece em vermelho antes de gravar ("10 vezes o preço médio")',
    'Comprei: valor fora do comum pergunta ao salvar, com o cursor em "Corrigir o valor"; nada é gravado até a resposta',
    'Comprei: "Corrigir o valor" volta para a janela com o valor selecionado; "Registrar assim mesmo" grava',
    'Repor: valor fora do comum também aparece em vermelho e pergunta (pelo custo por unidade)'], async () => {
    await assenta34();
    cadComprei('fil', 'e3-preto');
    const f = $('#modal form'), v = campoDoForm(f, 'valor');
    v.value = '1045'; v.dispatchEvent(new Event('input', { bubbles: true }));
    const conf = txt34($('#modal .cad-conf'));
    ok('Comprei: valor fora do comum (1045 no lugar de 104,50) aparece em vermelho antes de gravar ("10 vezes o preço médio")', /^Confira o valor\. R\$\s1\.045,00 por kg é 10 vezes o preço médio \(R\$\s104,43\)\.$/.test(conf), conf);
    const antes = bancoTexto();
    f.requestSubmit();
    await pausa(100);
    const pq = pergunta33(), bs = $$('#modal .pergunta-botoes .btn');
    ok('Comprei: valor fora do comum pergunta ao salvar, com o cursor em "Corrigir o valor"; nada é gravado até a resposta', !!pq && pq.titulo === 'Confira o valor' && /PLA Preto E3 a R\$\s1\.045,00 por kg é 10 vezes o preço médio/.test(pq.texto) &&
      pq.botoes.join('|') === 'Registrar assim mesmo|Corrigir o valor' && document.activeElement === bs[1] && bancoTexto() === antes, { pq, ativo: document.activeElement && document.activeElement.textContent });
    resposta33('Corrigir o valor');
    const volta = !$('#modal .caixa.pergunta') && !f.hidden && document.activeElement === v && v.selectionStart === 0 && v.selectionEnd === v.value.length;
    if (FORM) FORM.sujo = false; fecharModal();
    cadComprei('fil', 'e3-cinza');
    setCampo('valor', 970);
    $('#modal form').requestSubmit();
    await pausa(100);
    const pq2 = pergunta33();
    resposta33('Registrar assim mesmo');
    await pausa(300);
    ok('Comprei: "Corrigir o valor" volta para a janela com o valor selecionado; "Registrar assim mesmo" grava', volta && !!pq2 && linhas32(d => d.filamentoId === 'e3-cinza' && d.valor === 970).length === 1 && !$('#modal.open'),
      [volta, !!pq2, linhas32(d => d.filamentoId === 'e3-cinza').length]);
    cadComprei('ins', 'e3-ima');
    const fi = $('#modal form');
    campoDoForm(fi, 'qtd').value = '10'; campoDoForm(fi, 'valor').value = '50'; campoDoForm(fi, 'valor').dispatchEvent(new Event('input', { bubbles: true }));
    const confI = txt34($('#modal .cad-conf'));
    fi.requestSubmit();
    await pausa(100);
    const pi = pergunta33();
    ok('Repor: valor fora do comum também aparece em vermelho e pergunta (pelo custo por unidade)', /^Confira o valor\. R\$\s5,00 por un é 6,7 vezes o preço médio \(R\$\s0,75\)\.$/.test(confI) && !!pi && pi.titulo === 'Confira o valor' &&
      !linhas32(d => d.insumoId === 'e3-ima').length, [confI, pi]);
  });
  await tenta(['Repor: a reposição de hoje abre com a quantidade e o valor da última (lida do lançamento no Financeiro), marcados "Igual à última", e o cursor no valor',
    'Repor: o lançamento guarda o insumo e a quantidade (a próxima já vem com ela), e repor tira a marca do "Já pedi"',
    'Repor: lançamento de antes da versão 19 (sem o código do insumo) também vale, pela descrição'], async () => {
    put('lancamentos', { id: 'e3-l-antigo', data: addDias(hoje(), -10), tipo: 'gasto', categoria: 'Insumos', descricao: 'Reposição: Caixa E3 (1.250,5 un)', valor: 2100, fixo: false, criadoEm: ha(14400) });
    await pausa();
    const u = ultimaReposicao(byId('insumos', 'e3-cx'));
    ok('Repor: lançamento de antes da versão 19 (sem o código do insumo) também vale, pela descrição', !!u && u.qtd === 1250.5 && u.valor === 2100 && u.id === 'e3-l-antigo', u);
    cadComprei('ins', 'e3-cx');
    const f = $('#modal form'), q = campoDoForm(f, 'qtd'), v = campoDoForm(f, 'valor');
    ok('Repor: a reposição de hoje abre com a quantidade e o valor da última (lida do lançamento no Financeiro), marcados "Igual à última", e o cursor no valor',
      txt34($('#modal h3')) === 'Repor Caixa E3' && q.value === '1250,5' && v.value === '2100,00' && /^Igual à última \(\d\d\/\d\d\)/.test(dica34(q)) && /^Igual à última/.test(dica34(v)) && document.activeElement === v,
      [q.value, v.value, dica34(q), dica34(v)]);
    marcarPedido('insumos', 'e3-cx', 'Ana');
    q.value = '50'; v.value = '105'; q.dispatchEvent(new Event('input', { bubbles: true }));
    f.requestSubmit();
    await pausa(300);
    const l = linhas32(d => d.categoria === 'Insumos' && d.insumoId === 'e3-cx').map(x => x.d), ins = noBanco('insumos', 'e3-cx');
    ok('Repor: o lançamento guarda o insumo e a quantidade (a próxima já vem com ela), e repor tira a marca do "Já pedi"', l.length === 1 && l[0].qtd === 50 && l[0].valor === 105 && /^rp-e3-cx-/.test(l[0].id) &&
      !ins.pedidoEm && !ins.pedidoPor && ins.estoque === 57 && (ultimaReposicao(byId('insumos', 'e3-cx')) || {}).qtd === 50, { l, ins });
  });
  await tenta(['Comprei: o preço médio, o estoque e o preço por kg da compra são exatamente a conta da versão 18 (300 compras sorteadas)',
    'Repor: o custo médio, o estoque e o lançamento são exatamente a conta da versão 18 (300 reposições sorteadas)'], async () => {
    // a conta da versão 18 (registrarCompra e reporInsumo de calc.js no commit f417176), sem gravar nada
    const v18Compra = (f, d) => { const g = num(d.pesoG), valor = num(d.valor), r = { f: { ...f } };
      if (g > 0) { const est = Math.max(0, num(r.f.estoqueG)); r.f.precoKg = arred((est / 1000 * num(r.f.precoKg) + valor) / ((est + g) / 1000), 2); r.f.estoqueG = arred(num(r.f.estoqueG) + g, 2); r.media = { p: 'precoKg', q: 'estoqueG', n: g, v: valor, e: 1000, k: 2 }; }
      r.c = { pesoG: g, valor, precoKg: g > 0 ? valor / (g / 1000) : 0 };
      return r; };
    const v18Repor = (i, qtd, valor) => { qtd = num(qtd); valor = num(valor); const r = { i: { ...i } };
      if (qtd <= 0) return r;
      const est = Math.max(0, num(r.i.estoque));
      if (valor > 0) r.i.custo = arred((est * num(r.i.custo) + valor) / (est + qtd), 4);
      r.i.estoque = arred(num(r.i.estoque) + qtd, 3);
      r.media = valor > 0 ? { p: 'custo', q: 'estoque', n: qtd, v: valor, e: 1, k: 4 } : null;
      r.l = valor > 0 ? { valor, descricao: `Reposição: ${i.nome} (${nf(qtd, 2)} ${i.unidade || 'un'})` } : null;
      return r; };
    let semente = 34;
    const sorte = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648; };
    const putReal = put, gravados = [], certos = { compras: 0, reposicoes: 0 }, difs = [];
    try {
      put = (col, rec, opts = {}) => { gravados.push({ col, rec: copia(rec), opts: copia(opts) }); return rec; };   // nada vai para o banco
      for (let n = 0; n < 300; n++) {
        const f0 = { id: 'e3-sorteio-f', nome: 'Sorteio', precoKg: arred(sorte() * 300, sorte() < 0.5 ? 2 : 0), estoqueG: arred(sorte() * 4000 - 800, sorte() < 0.5 ? 2 : 0) }, f = { ...f0 };
        const d = { data: hoje(), filamentoId: f0.id, fornecedorId: '', pesoG: [250, 500, 1000, 2000, 750, arred(sorte() * 3000, 1), 0][Math.floor(sorte() * 7)], valor: arred(sorte() * 600, sorte() < 0.7 ? 2 : 0) };
        const e = v18Compra(f0, d);
        S.filamentos.push(f); gravados.length = 0;
        try { registrarCompra(d); } finally { S.filamentos.splice(S.filamentos.indexOf(f), 1); }
        const gf = gravados.find(x => x.col === 'filamentos'), gc = gravados.find(x => x.col === 'compras');
        const certoF = num(d.pesoG) > 0 ? !!gf && gf.rec.precoKg === e.f.precoKg && gf.rec.estoqueG === e.f.estoqueG && iguais(gf.opts.media, e.media) : !gf;
        if (certoF && !!gc && gc.rec.pesoG === e.c.pesoG && gc.rec.valor === e.c.valor && gc.rec.precoKg === e.c.precoKg) certos.compras++; else if (difs.length < 3) difs.push({ f0, d, gf, gc, e });
      }
      for (let n = 0; n < 300; n++) {
        const i0 = { id: 'e3-sorteio-i', nome: 'Sorteio', unidade: ['un', 'm', 'ml'][n % 3], custo: arred(sorte() * 5, 4), estoque: arred(sorte() * 300 - 50, sorte() < 0.5 ? 3 : 0), minimo: 0 }, i = { ...i0 };
        const qtd = [1, 10, 50, 0.5, arred(sorte() * 500, 2), 0][Math.floor(sorte() * 6)], valor = sorte() < 0.15 ? 0 : arred(sorte() * 300, 2);
        const e = v18Repor(i0, qtd, valor);
        S.insumos.push(i); gravados.length = 0;
        try { reporInsumo(i, qtd, valor, hoje(), 'e3-sorteio-l'); } finally { S.insumos.splice(S.insumos.indexOf(i), 1); }
        const gi = gravados.find(x => x.col === 'insumos'), gl = gravados.find(x => x.col === 'lancamentos');
        const certoI = num(qtd) > 0 ? !!gi && gi.rec.custo === e.i.custo && gi.rec.estoque === e.i.estoque && iguais(gi.opts.media || null, e.media) : !gi;
        if (certoI && (e.l ? !!gl && gl.rec.valor === e.l.valor && gl.rec.descricao === e.l.descricao && gl.rec.categoria === 'Insumos' && gl.rec.tipo === 'gasto' : !gl)) certos.reposicoes++;
        else if (difs.length < 3) difs.push({ i0, qtd, valor, gi, gl, e });
      }
    } finally { put = putReal; }
    ok('Comprei: o preço médio, o estoque e o preço por kg da compra são exatamente a conta da versão 18 (300 compras sorteadas)', certos.compras === 300, { certos, difs });
    ok('Repor: o custo médio, o estoque e o lançamento são exatamente a conta da versão 18 (300 reposições sorteadas)', certos.reposicoes === 300, { certos, difs });
  });
  await tenta(['Já pedi: 1 toque marca quem pediu e quando (no modo demonstração, "você")',
    'Já pedi: a linha fica no lugar (não pula debaixo do dedo), com "pedido hoje por você", Chegou e desfazer no lugar de Comprei e Já pedi',
    'Já pedi: o Desfazer do aviso tira a marca (o banco volta ao que era); o "desfazer" da linha também',
    'Já pedi: ao trocar de tela, a linha vai para A caminho, com Chegou ("Chegou tudo" quando há mais de um)',
    'Já pedi: Chegou abre a compra já preenchida com a última; registrar tira a marca sozinho'], async () => {
    // (desde a versão 22 o aviso de uma compra tem Corrigir, que não sai com um Desfazer novo: o aviso de uma compra de antes desta parte sai antes)
    ir('painel'); render(); await pausa(100); await assenta34(); limparAvisos();
    const antes = bancoTexto(), nomes0 = linhas34(VIEWS.painel(), 'op-material').map(l => txt34($('.op-t b', l))), n0 = materiaisParaComprar().comprar.length;
    cadPedi('fil', 'e3-dour');
    await pausa(300);
    const r = noBanco('filamentos', 'e3-dour') || {};
    ok('Já pedi: 1 toque marca quem pediu e quando (no modo demonstração, "você")', !!r.pedidoEm && Date.now() - Date.parse(r.pedidoEm) < 60000 && r.pedidoPor === 'você' && byId('filamentos', 'e3-dour').pedidoEm === r.pedidoEm, [r.pedidoEm, r.pedidoPor]);
    const lis = linhas34(VIEWS.painel(), 'op-material'), li = lis.map(linha34), s = secao34(VIEWS.painel(), 'op-material'), k = nomes0.indexOf('PLA Dourado E3');
    ok('Já pedi: a linha fica no lugar (não pula debaixo do dedo), com "pedido hoje por você", Chegou e desfazer no lugar de Comprei e Já pedi', k >= 0 && li[k] === 'PLA Dourado E3 | pedido hoje por você | Chegou desfazer' &&
      lis.map(l => txt34($('.op-t b', l))).join() === nomes0.join() && !/A caminho/.test(txt34(s)) && txt34($('h2', s)) === 'O que comprar ' + (n0 - 1), { nomes0, li });
    desfazer33();
    await pausa(300);
    const desfeito = bancoTexto() === antes && !byId('filamentos', 'e3-dour').pedidoEm && avisos32().some(t => /^Desfeito: PLA Dourado E3 voltou para a lista do que comprar\./.test(t));
    cadPedi('fil', 'e3-dour'); await pausa(300);
    cadDesmarcar('fil', 'e3-dour'); await pausa(300);
    ok('Já pedi: o Desfazer do aviso tira a marca (o banco volta ao que era); o "desfazer" da linha também', desfeito && bancoTexto() === antes && !$$('#toasts .toast.com-acao').length, [desfeito, avisos32().slice(-3)]);
    cadPedi('fil', 'e3-dour'); cadPedi('ins', 'e3-ima');
    await pausa(300);
    location.hash = 'compras'; await pausa(200); location.hash = 'painel'; await pausa(200);
    const s2 = secao34(VIEWS.painel(), 'op-material'), grupo = s2 && $('.cad-grupo', s2), caminho = s2 ? $$('.cad-grupo + .op-lista li', s2).map(linha34) : [];
    ok('Já pedi: ao trocar de tela, a linha vai para A caminho, com Chegou ("Chegou tudo" quando há mais de um)', !!grupo && txt34($('span', grupo)) === 'A caminho' && txt34($('button', grupo)) === 'Chegou tudo' &&
      caminho.join(' / ') === 'PLA Dourado E3 | pedido hoje por você · tem 118 g | Chegou / Ímã E3 | pedido hoje por você · tem 12 un | Chegou' &&
      !$$('#op-material .op-lista li', dom34(VIEWS.painel())).some(x => /Dourado/.test(x.textContent) && /Já pedi/.test(x.textContent)), caminho);
    cadComprei('fil', 'e3-dour');
    const f = $('#modal form'), pre = ['fornecedorId', 'pesoG', 'valor'].map(k => campoDoForm(f, k).value).join('|');
    f.requestSubmit();
    await pausa(300);
    const d2 = noBanco('filamentos', 'e3-dour') || {};
    ok('Já pedi: Chegou abre a compra já preenchida com a última; registrar tira a marca sozinho', pre === 'e3-fo2|1000|139,00' && !d2.pedidoEm && !d2.pedidoPor && d2.estoqueG === 1118 &&
      !materiaisParaComprar().caminho.some(m => m.id === 'e3-dour'), [pre, d2]);
  });
  await tenta(['Já pedi: os dois aparelhos marcando juntos deixam uma marca só (e a tela mostra uma linha em A caminho)',
    'Já pedi: o Desfazer não apaga a marca que outra pessoa pôs depois',
    'Já pedi: marca esquecida mostra "pedido há 9 dias por Ana" (em amarelo) e continua visível em A caminho, com Não veio em Compras',
    'Já pedi: Não veio (Compras) tira a marca esquecida, com Desfazer'], async () => {
    await assenta34();
    outroPC([{ n: 81, ops: [{ c: 'insumos', i: 'e3-arg', t: 'mudar', p: [{ s: { pedidoEm: agoraISO(), pedidoPor: 'Sócio' } }] }] }]);
    cadPedi('ins', 'e3-arg');                                        // este PC ainda não sabe
    await pausa(300);
    await carregarTudo(true);
    const b = noBanco('insumos', 'e3-arg') || {}, t = byId('insumos', 'e3-arg') || {};
    ok('Já pedi: os dois aparelhos marcando juntos deixam uma marca só (e a tela mostra uma linha em A caminho)', typeof b.pedidoEm === 'string' && !!b.pedidoEm && ['você', 'Sócio'].includes(b.pedidoPor) &&
      t.pedidoEm === b.pedidoEm && t.pedidoPor === b.pedidoPor && materiaisParaComprar().caminho.filter(m => m.id === 'e3-arg').length === 1, [b, t]);
    cadPedi('fil', 'e3-preto');
    await pausa(300);
    outroPC([{ n: 82, ops: [{ c: 'filamentos', i: 'e3-preto', t: 'mudar', p: [{ s: { pedidoEm: new Date(Date.now() + 1000).toISOString(), pedidoPor: 'Sócio' } }] }] }]);
    await carregarTudo(true);
    tiraAvisos34();
    desfazer33();
    await pausa(300);
    ok('Já pedi: o Desfazer não apaga a marca que outra pessoa pôs depois', (noBanco('filamentos', 'e3-preto') || {}).pedidoPor === 'Sócio' && avisos32().some(x => /Isto já mudou depois\. Nada foi desfeito\./.test(x)), [noBanco('filamentos', 'e3-preto'), avisos32()]);
    outroPC([{ n: 83, ops: [{ c: 'filamentos', i: 'e3-transl', t: 'mudar', p: [{ s: { pedidoEm: addDias(hoje(), -9), pedidoPor: 'Ana' } }] }] }]);
    await carregarTudo(true);
    const daTransl = (h, id) => $$('li', secao34(h, id) || document.createElement('div')).find(x => x.querySelector('[data-id="e3-transl"]'));
    const lp = daTransl(VIEWS.painel(), 'op-material'), lc = daTransl(VIEWS.compras(), 'cad-comprar');
    ok('Já pedi: marca esquecida mostra "pedido há 9 dias por Ana" (em amarelo) e continua visível em A caminho, com Não veio em Compras', !!lp && /pedido há 9 dias por Ana/.test(lp.textContent) && !!$('small .aviso', lp) &&
      /Chegou/.test(lp.textContent) && !/Não veio/.test(lp.textContent) && !!lc && /Não veio/.test(lc.textContent), [lp && txt34(lp), lc && txt34(lc)]);
    const antes = bancoTexto();
    cadNaoVeio('fil', 'e3-transl');
    await pausa(300);
    const tirou = !(noBanco('filamentos', 'e3-transl') || {}).pedidoEm && materiaisParaComprar().comprar.some(m => m.id === 'e3-transl');
    desfazer33();
    await pausa(300);
    ok('Já pedi: Não veio (Compras) tira a marca esquecida, com Desfazer', tirou && bancoTexto() === antes && (noBanco('filamentos', 'e3-transl') || {}).pedidoPor === 'Ana', [tirou, noBanco('filamentos', 'e3-transl')]);
  });
  await tenta(['Chegou tudo: com mais de um a caminho, uma compra de cada vez, cada janela já preenchida com a última ("1 de 3", "2 de 3"...)',
    'Chegou tudo: registrar uma abre a próxima; o segundo toque (ou Enter) logo depois não grava a próxima sem ela ser vista',
    'Chegou tudo: fechar a janela para por ali (o que faltou continua em A caminho)'], async () => {
    // a caminho, do mais urgente para o menos: o ímã (acabando), o preto e o dourado
    ['insumos/e3-arg', 'filamentos/e3-transl'].forEach(k => tirarPedido(...k.split('/')));
    marcarPedido('filamentos', 'e3-dour', 'Ana');
    await pausa(300);
    const titulo = () => txt34($('#modal.open h3'));
    const caminho = materiaisParaComprar().caminho.map(m => m.id).join();
    cadChegouTudo();
    const t1 = titulo();
    setCampo('qtd', 50); setCampo('valor', 37.5);
    $('#modal form').requestSubmit();
    await pausa(60);
    const t2 = titulo(), v2 = (campoDoForm($('#modal form'), 'valor') || {}).value, compras0 = linhas32(d => d.filamentoId === 'e3-preto' && /^cp-/.test(d.id)).length;
    ok('Chegou tudo: com mais de um a caminho, uma compra de cada vez, cada janela já preenchida com a última ("1 de 3", "2 de 3"...)', caminho === 'e3-ima,e3-preto,e3-dour' && t1 === 'Repor Ímã E3 (1 de 3)' &&
      t2 === 'Registrar compra de filamento (2 de 3)' && v2 === '104,50', [caminho, t1, t2, v2]);
    $('#modal form').requestSubmit();                                 // o segundo toque, logo em seguida
    await pausa(150);
    const ignorou = titulo() === t2 && linhas32(d => d.filamentoId === 'e3-preto' && /^cp-/.test(d.id)).length === compras0;
    await pausa(800);
    $('#modal form').requestSubmit();
    await pausa(300);
    const t3 = titulo(), entrou = linhas32(d => d.filamentoId === 'e3-preto' && /^cp-/.test(d.id)).length === compras0 + 1;
    ok('Chegou tudo: registrar uma abre a próxima; o segundo toque (ou Enter) logo depois não grava a próxima sem ela ser vista', ignorou && entrou && t3 === 'Registrar compra de filamento (3 de 3)' &&
      !(noBanco('insumos', 'e3-ima') || {}).pedidoEm && noBanco('insumos', 'e3-ima').estoque === 62 && !(noBanco('filamentos', 'e3-preto') || {}).pedidoEm, [ignorou, entrou, t3]);
    if (FORM) FORM.sujo = false;
    fecharForm();
    await pausa(300);
    ok('Chegou tudo: fechar a janela para por ali (o que faltou continua em A caminho)', !$('#modal.open') && materiaisParaComprar().caminho.map(m => m.id).join() === 'e3-dour', materiaisParaComprar().caminho.map(m => m.id));
    tirarPedido('filamentos', 'e3-dour');
  });
  await tenta(['Acertar estoque: peça pronta numa janela de 1 campo (no lugar dos 19 da janela do produto), com o número de hoje selecionado',
    'Acertar estoque: grava o número digitado ("agora tem 13 peças") e tem Desfazer, que volta ao número de antes',
    'Acertar estoque: rolo com atalhos (acabou, ¼, ½, 1 e 2 rolos), mais e menos e "pesei com o carretel" (desconta o carretel vazio)',
    'Acertar estoque: a janela lembra que perdeu na impressão é Falhou e chegou rolo é Comprei (no insumo, Repor)',
    'Acertar estoque: dois ajustes ao mesmo tempo nos dois aparelhos (13 e 12): o segundo é recusado com aviso (a proteção da versão 16)',
    'Acertar estoque: o estoque mudou no outro aparelho com a janela aberta (e chegou aqui): nada é gravado e o aviso explica',
    'Acertar estoque: o Desfazer não volta o número se o estoque mudou depois (aqui ou só no banco)'], async () => {
    await assenta34();
    cadAcertar('prod', 'e3-cabos');
    const f = $('#modal form'), campos = $$('input, select, textarea', f).filter(e => e.getClientRects().length && !['hidden', 'checkbox'].includes(e.type)), n = campoDoForm(f, 'novo');
    ok('Acertar estoque: peça pronta numa janela de 1 campo (no lugar dos 19 da janela do produto), com o número de hoje selecionado', campos.length === 1 && n === campos[0] && n.value === '14' &&
      document.activeElement === n && n.selectionStart === 0 && n.selectionEnd === 2 && txt34($('#modal h3')) === 'Acertar estoque' && /Organizador E3no sistema: 14 peças/.test(txt34($('#modal .cad-cab'))), [campos.length, n && n.value]);
    const antes = bancoTexto();
    n.value = '13'; n.dispatchEvent(new Event('input', { bubbles: true }));
    const dif = txt34($('#modal .cad-dif'));
    f.requestSubmit();
    await pausa(300);
    const agora = (noBanco('produtos', 'e3-cabos') || {}).estoque, aviso = avisos32().find(x => /^Organizador E3: agora tem 13 peças\.Desfazer$/.test(x));
    desfazer33();
    await pausa(300);
    ok('Acertar estoque: grava o número digitado ("agora tem 13 peças") e tem Desfazer, que volta ao número de antes', /^Diferença: −1 peça\. Não é venda nem produção: só corrige a contagem\.$/.test(dif) && agora === 13 && !!aviso &&
      bancoTexto() === antes && noBanco('produtos', 'e3-cabos').estoque === 14 && avisos32().some(x => /^Desfeito: Organizador E3 voltou para 14 peças\./.test(x)), [dif, agora, avisos32().slice(-2)]);
    const cinza = byId('filamentos', 'e3-cinza').estoqueG;
    cadAcertar('fil', 'e3-cinza');
    const chips = $$('#modal .cad-ficha').map(b => b.textContent), novo = () => campoDoForm($('#modal form'), 'novo').value;
    $$('#modal .cad-ficha').find(b => b.textContent === '½ rolo').click();
    const meio = novo();
    $('#modal [aria-label="Mais"]').click();
    const mais = novo();
    $$('#modal .cad-ficha').find(b => /carretel/.test(b.textContent)).click();
    $('#cadB2').value = '230'; $('#cadB1').value = '1.100'; $('#cadB1').dispatchEvent(new Event('input', { bubbles: true }));
    const pesou = novo(), lembraFil = txt34($('#modal .cad-dif'));
    ok('Acertar estoque: rolo com atalhos (acabou, ¼, ½, 1 e 2 rolos), mais e menos e "pesei com o carretel" (desconta o carretel vazio)', chips.join('|') === 'acabou|¼ de rolo|½ rolo|1 rolo|2 rolos|pesei com o carretel' &&
      meio === '500' && mais === '550' && pesou === '870' && txt34($('#cadB3')) === '870 g' && txt34($('#modal .cad-cab')) === 'PLA Cinza E3no sistema: ' + gramas(cinza), [chips, meio, mais, pesou, txt34($('#modal .cad-cab'))]);
    if (FORM) FORM.sujo = false; fecharModal();
    cadAcertar('ins', 'e3-etq');
    const lembraIns = txt34($('#modal .cad-dif'));
    if (FORM) FORM.sujo = false; fecharModal();
    ok('Acertar estoque: a janela lembra que perdeu na impressão é Falhou e chegou rolo é Comprei (no insumo, Repor)',
      lembraFil === `Diferença: −${gramas(cinza - 870)}. Só corrige a contagem. Perdeu numa impressão? Use Falhou. Chegou rolo? Use Comprei.`.replace(/\s+/g, ' ') &&
      /^Só corrige a contagem\. Chegou mais\? Use Repor\.$/.test(lembraIns), [lembraFil, lembraIns]);
    cadAcertar('prod', 'e3-cabos');                                   // as duas janelas abrem com 14
    outroPC([{ n: 91, ops: [{ c: 'produtos', i: 'e3-cabos', t: 'mudar', p: [{ e: { estoque: 14 }, s: { estoque: 13 } }] }] }]);   // o outro grava 13; este ainda não sabe
    campoDoForm($('#modal form'), 'novo').value = '12';
    limparAvisos();
    $('#modal form').requestSubmit();
    await pausa(400);
    // (desde a versão 22 a janela volta com o número digitado, e o aviso fica dentro dela)
    const avisoOuJanela34 = () => [...avisos32(), txt34($('#modal.open .form-voltou'))];
    ok('Acertar estoque: dois ajustes ao mesmo tempo nos dois aparelhos (13 e 12): o segundo é recusado com aviso (a proteção da versão 16)', noBanco('produtos', 'e3-cabos').estoque === 13 &&
      byId('produtos', 'e3-cabos').estoque === 13 && avisoOuJanela34().some(x => /^Outro aparelho mudou o produto “Organizador E3” pouco antes\. Esta alteração não foi gravada/.test(x)) && !$$('#toasts .toast.com-acao').length,
      [noBanco('produtos', 'e3-cabos').estoque, avisoOuJanela34()]);
    cadAcertar('prod', 'e3-cabos');                                   // 13
    outroPC([{ n: 92, ops: [{ c: 'produtos', i: 'e3-cabos', t: 'mudar', p: [{ a: { estoque: -1 } }] }] }]);   // o outro vendeu 1, e chega aqui
    await carregarTudo(true);
    campoDoForm($('#modal form'), 'novo').value = '10';
    limparAvisos();
    $('#modal form').requestSubmit();
    await pausa(300);
    // desde a versão 22 a janela volta aberta com o número digitado (antes ela fechava e o número se perdia)
    ok('Acertar estoque: o estoque mudou no outro aparelho com a janela aberta (e chegou aqui): nada é gravado e o aviso explica', noBanco('produtos', 'e3-cabos').estoque === 12 &&
      (!$('#modal.open') || campoDoForm($('#modal form'), 'novo').value === '10') &&
      avisoOuJanela34().some(x => /^Outro aparelho mudou o estoque de Organizador E3 enquanto esta janela estava aberta \(agora: 12 peças\)\. Nada foi gravado/.test(x)), [noBanco('produtos', 'e3-cabos').estoque, avisoOuJanela34()]);
    cadAcertar('prod', 'e3-cabos');                                   // 12
    campoDoForm($('#modal form'), 'novo').value = '15';
    $('#modal form').requestSubmit();
    await pausa(300);
    outroPC([{ n: 93, ops: [{ c: 'produtos', i: 'e3-cabos', t: 'mudar', p: [{ a: { estoque: -2 } }] }] }]);   // o outro vendeu 2, e chega aqui
    await carregarTudo(true);
    tiraAvisos34();
    desfazer33();
    await pausa(300);
    const aqui = noBanco('produtos', 'e3-cabos').estoque === 13 && avisos32().some(x => /Isto já mudou depois\. Nada foi desfeito\./.test(x));
    cadAcertar('prod', 'e3-cabos');                                   // 13
    campoDoForm($('#modal form'), 'novo').value = '11';
    $('#modal form').requestSubmit();
    await pausa(300);
    outroPC([{ n: 94, ops: [{ c: 'produtos', i: 'e3-cabos', t: 'mudar', p: [{ a: { estoque: -1 } }] }] }]);   // o outro vendeu 1; este ainda não sabe
    tiraAvisos34();
    desfazer33();
    await pausa(400);
    ok('Acertar estoque: o Desfazer não volta o número se o estoque mudou depois (aqui ou só no banco)', aqui && noBanco('produtos', 'e3-cabos').estoque === 10 && byId('produtos', 'e3-cabos').estoque === 10 &&
      avisos32().some(x => /^Outro aparelho mudou o produto “Organizador E3” pouco antes\. Esta alteração não foi gravada/.test(x)), [aqui, noBanco('produtos', 'e3-cabos').estoque, avisos32()]);
  });
  await tenta(['Filamentos, Insumos e Peças prontas: o estoque fica logo depois do nome e o próprio número abre o Acertar estoque; a linha tem Acertar e Comprei ou Repor (Chegou quando foi pedido)'], async () => {
    marcarPedido('filamentos', 'e3-verde', 'Ana');
    await pausa(200);
    const fil = dom34(VIEWS.filamentos()), ins = dom34(VIEWS.insumos()), ven = dom34(VIEWS.vendas()), th = d => $$('thead th', d).map(txt34);
    const num_ = (d, t, id) => { const b = $(`button.cad-num[data-t="${t}"][data-id="${id}"]`, d); return !!b && b.getAttribute('onclick') === 'cadAcertar(this.dataset.t, this.dataset.id)' && b.closest('td') === b.closest('tr').children[1]; };
    const bt = (d, id, rot) => !!$$(`tr button[data-id="${id}"]`, d).find(b => b.textContent.trim() === rot);
    const r = { fil: th(fil)[1] === 'Estoque' && num_(fil, 'fil', 'e3-cinza') && bt(fil, 'e3-cinza', 'Comprei') && bt(fil, 'e3-cinza', 'Acertar') && bt(fil, 'e3-verde', 'Chegou') && /pedido hoje por Ana/.test(txt34($$('tr', fil).find(x => /PLA Verde E3/.test(x.textContent)))),
      ins: th(ins)[1] === 'Estoque' && num_(ins, 'ins', 'e3-etq') && bt(ins, 'e3-etq', 'Repor') && bt(ins, 'e3-etq', 'Acertar') && txt34($('button.cad-num[data-id="e3-etq"]', ins)) === '410 un',
      ven: num_(ven, 'prod', 'e3-cabos') && bt(ven, 'e3-cabos', 'Acertar') && bt(ven, 'e3-cabos', 'Vender') };
    tirarPedido('filamentos', 'e3-verde');
    ok('Filamentos, Insumos e Peças prontas: o estoque fica logo depois do nome e o próprio número abre o Acertar estoque; a linha tem Acertar e Comprei ou Repor (Chegou quando foi pedido)', Object.values(r).every(Boolean), r);
  });
  window.confirm = confirmarDeVerdade;
  localStorage.removeItem('nexos-carretel');
  await carregarTudo();

  // 34b. versão 19, correções da revisão da etapa 3: o valor preenchido acompanha o peso (e a quantidade); o dobro, a metade e o zero
  // também avisam; a compra errada confirmada não vira o valor da próxima; a reposição antiga de outro insumo com nome parecido não
  // vale; o Desfazer do Já pedi, do Marcar tudo e o Não veio conferem a marca no banco; o Desfazer do Não veio não volta depois da
  // compra; Chegou tudo pula o que o outro aparelho registrou e pergunta antes de gravar; Chegou com a tela parada pergunta; Chegou
  // tudo abre só o que está em A caminho; Marcar tudo com um item excluído; "falta chegar"; A caminho com Ver mais; Acertar no fim
  // da linha. Banco limpo; o "outro PC" grava direto no banco local (outroPC), como nas seções 31 a 34.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY); await carregarTudo(); ir('painel'); render();
  limparAvisos();
  window.confirm = () => true;
  {
    const dias = n => addDias(hoje(), -n);
    const fecha34b = () => { if ($('#modal.open')) { if (FORM) FORM.sujo = false; fecharModal(); } };
    put('fornecedores', { id: 'r3-fo', nome: 'Voolt R3', contato: '', obs: '' });
    const filR3 = (id, nome, precoKg, estoqueG) => put('filamentos', { id, nome, tipo: 'PLA', cor: '#222222', precoKg, estoqueG });
    const compR3 = (id, f, g, v, dd) => put('compras', { id, data: dias(dd), filamentoId: f, fornecedorId: 'r3-fo', pesoG: g, valor: v, precoKg: v / (g / 1000), obs: '', criadoEm: ha(60 * 24 * dd + 30) });
    filR3('r3-pla', 'PLA Dois Rolos R3', 104, 165); compR3('r3-c1', 'r3-pla', 1000, 104.5, 7);
    filR3('r3-zero', 'PLA Zero R3', 100, 500); compR3('r3-c2', 'r3-zero', 1000, 100, 9);
    filR3('r3-erro', 'PLA Erro R3', 104, 165); compR3('r3-c3', 'r3-erro', 1000, 104.5, 8);
    const insR3 = (id, nome, custo, estoque, minimo) => put('insumos', { id, nome, unidade: 'un', custo, estoque, minimo });
    insR3('r3-arg', 'Argola R3', 2, 5, 10); insR3('r3-cola', 'Cola R3', 1, 10, 0);
    insR3('r3-ima', 'Ímã R3', 0.75, 12, 0); insR3('r3-ima6', 'Ímã R3 (6x2 mm)', 0.9, 40, 0); insR3('r3-cx', 'Caixa R3', 2, 7, 0); insR3('r3-cxg', 'Caixa R3 (grande)', 2, 3, 0);
    const lancR3 = (id, dd, descricao, valor, extra = {}) => put('lancamentos', { id, data: dias(dd), tipo: 'gasto', categoria: 'Insumos', descricao, valor, fixo: false, criadoEm: ha(60 * 24 * dd + 30), ...extra });
    lancR3('r3-l1', 6, 'Reposição: Argola R3 (10 un)', 20, { insumoId: 'r3-arg', qtd: 10 }); lancR3('r3-l2', 6, 'Reposição: Cola R3 (10 un)', 10, { insumoId: 'r3-cola', qtd: 10 });
    // lançamentos de antes da versão 19 (sem o código do insumo): o do "Ímã R3 (6x2 mm)" é mais novo que o do "Ímã R3"
    lancR3('r3-l3', 20, 'Reposição: Ímã R3 (20 un)', 30); lancR3('r3-l4', 3, 'Reposição: Ímã R3 (6x2 mm) (100 un)', 90);
    lancR3('r3-l5', 10, 'Reposição: Caixa R3 (50 un)', 100); lancR3('r3-l6', 2, 'Reposição: Caixa R3 (grande) (30 un)', 60);
    // o outro aparelho: marca o "Já pedi" (com o número da marca) ou registra a chegada de 1 kg (a marca sai e o estoque soma)
    const marcaOutro = (n, col, id, por, em) => outroPC([{ n, ops: [{ c: col, i: id, t: 'mudar', p: [{ s: { pedidoEm: em || new Date(Date.now() + 1000).toISOString(), pedidoPor: por, pedidoN: n } }] }] }]);
    const chegadaOutro = (n, id, cod, valor = 100) => outroPC([{ n, ops: [{ c: 'filamentos', i: id, t: 'mudar', p: [{ m: [{ p: 'precoKg', q: 'estoqueG', n: 1000, v: valor, e: 1000, k: 2 }], x: ['pedidoEm', 'pedidoPor', 'pedidoN'], a: { estoqueG: 1000 } }] },
      { c: 'compras', i: cod, t: 'novo', d: { data: hoje(), filamentoId: id, fornecedorId: 'r3-fo', pesoG: 1000, valor, precoKg: valor, obs: '', criadoEm: agoraISO() } }] }]);
    const semMarcas = () => [...S.filamentos.filter(r => r.pedidoEm).map(r => ['filamentos', r.id]), ...S.insumos.filter(r => r.pedidoEm).map(r => ['insumos', r.id])].forEach(([c, id]) => tirarPedido(c, id));
    await pausa(300); await assenta34();

    await tenta(['Comprei preenchido: mudar só o peso (2 rolos) faz o valor acompanhar pelo preço da última (R$ 209,00, "pelo preço da última"), e o preço médio não cai para a metade',
      'Repor preenchido: mudar só a quantidade (20 no lugar de 10) faz o valor acompanhar (R$ 40,00), e o custo médio fica o mesmo',
      'Comprei preenchido: o valor que a pessoa digitou não muda com o peso'], async () => {
      cadComprei('fil', 'r3-pla');
      const f = $('#modal form'), peso = campoDoForm(f, 'pesoG'), v = campoDoForm(f, 'valor');
      peso.value = '2000'; peso.dispatchEvent(new Event('input', { bubbles: true }));
      const valor = v.value, dica = dica34(v), tracejado = v.classList.contains('cad-igual');
      f.requestSubmit();
      await pausa(300);
      const c = linhas32(d => d.filamentoId === 'r3-pla' && /^cp-/.test(d.id)).map(l => l.d)[0] || {}, pm = (noBanco('filamentos', 'r3-pla') || {}).precoKg;
      ok('Comprei preenchido: mudar só o peso (2 rolos) faz o valor acompanhar pelo preço da última (R$ 209,00, "pelo preço da última"), e o preço médio não cai para a metade',
        valor === '209,00' && /^Pelo preço da última: R\$\s104,50 o kg \(\d\d\/\d\d\)/.test(dica) && tracejado && !$('#modal.open') && c.pesoG === 2000 && c.valor === 209 &&
        pm === arred((165 / 1000 * 104 + 209) / (2165 / 1000), 2), { valor, dica, tracejado, c, pm });
      cadComprei('ins', 'r3-arg');
      const fi = $('#modal form'), q = campoDoForm(fi, 'qtd'), vi = campoDoForm(fi, 'valor'), q0 = q.value, v0 = vi.value;
      q.value = '20'; q.dispatchEvent(new Event('input', { bubbles: true }));
      const vi1 = vi.value, dicaI = dica34(vi);
      fi.requestSubmit();
      await pausa(300);
      const l = linhas32(d => d.categoria === 'Insumos' && d.insumoId === 'r3-arg' && /^rp-/.test(d.id)).map(x => x.d)[0] || {}, ins = noBanco('insumos', 'r3-arg') || {};
      ok('Repor preenchido: mudar só a quantidade (20 no lugar de 10) faz o valor acompanhar (R$ 40,00), e o custo médio fica o mesmo', q0 === '10' && v0 === '20,00' && vi1 === '40,00' &&
        /^Pelo preço da última: R\$\s2,00 por un \(\d\d\/\d\d\)/.test(dicaI) && l.qtd === 20 && l.valor === 40 && ins.custo === 2 && ins.estoque === 25, { q0, v0, vi1, dicaI, l, ins });
      cadComprei('fil', 'r3-erro');
      const f3 = $('#modal form'), v3 = campoDoForm(f3, 'valor'), p3 = campoDoForm(f3, 'pesoG');
      v3.value = '150'; v3.dispatchEvent(new Event('input', { bubbles: true }));
      p3.value = '2000'; p3.dispatchEvent(new Event('input', { bubbles: true }));
      ok('Comprei preenchido: o valor que a pessoa digitou não muda com o peso', v3.value === '150' && /^Última: R\$\s104,50/.test(dica34(v3)) && !v3.classList.contains('cad-igual'), [v3.value, dica34(v3)]);
      fecha34b();
    });
    await tenta(['Valor fora do comum: o dobro e a metade exatos do preço médio também aparecem em vermelho',
      'Valor fora do comum: a compra sem custo (R$ 0,00) com preço médio também avisa em vermelho e pergunta antes de gravar (nada é gravado até a resposta)'], async () => {
      cadComprei('fil', 'r3-zero');                                      // preço médio R$ 100,00 por kg; a última foi 1 kg por R$ 100,00
      const conf = v => { setCampo('valor', v); return txt34($('#modal .cad-conf')); };
      const dobro = conf(200), metade = conf(50), perto = conf(150), zero = conf(0);
      ok('Valor fora do comum: o dobro e a metade exatos do preço médio também aparecem em vermelho', /^Confira o valor\. R\$\s200,00 por kg é 2 vezes o preço médio \(R\$\s100,00\)\.$/.test(dobro) &&
        /^Confira o valor\. R\$\s50,00 por kg é 50% do preço médio \(R\$\s100,00\)\.$/.test(metade) && perto === '', { dobro, metade, perto });
      const antes = bancoTexto();
      $('#modal form').requestSubmit();
      await pausa(150);
      const pq = pergunta33(), bs = $$('#modal .pergunta-botoes .btn');
      ok('Valor fora do comum: a compra sem custo (R$ 0,00) com preço médio também avisa em vermelho e pergunta antes de gravar (nada é gravado até a resposta)',
        /^Confira o valor\. R\$\s0,00 por kg \(sem custo\) faz o preço médio cair \(R\$\s100,00\)\.$/.test(zero) && !!pq && pq.titulo === 'Confira o valor' &&
        /^PLA Zero R3 sem custo \(R\$\s0,00\) faz o preço médio cair \(R\$\s100,00 por kg\)\. O valor está certo\?$/.test(pq.texto) && document.activeElement === bs[1] && bancoTexto() === antes, { zero, pq });
      fecha34b();
    });
    await tenta(['Comprei: a compra errada confirmada em "Registrar assim mesmo" não vira o valor da próxima (vem em branco, com o aviso "ficou fora do comum")',
      'Repor: a reposição errada confirmada assim mesmo também não vira o valor da próxima (o lançamento guarda o custo médio de antes)'], async () => {
      await assenta34();
      cadComprei('fil', 'r3-erro');
      setCampo('valor', 1045);
      $('#modal form').requestSubmit();
      await pausa(150);
      resposta33('Registrar assim mesmo');
      await pausa(300);
      const c = linhas32(d => d.filamentoId === 'r3-erro' && d.valor === 1045).length;
      cadComprei('fil', 'r3-erro');
      const v = campoDoForm($('#modal form'), 'valor'), dica = dica34(v);
      ok('Comprei: a compra errada confirmada em "Registrar assim mesmo" não vira o valor da próxima (vem em branco, com o aviso "ficou fora do comum")', c === 1 && v.value === '' &&
        /^A última \(R\$\s1\.045,00, \d\d\/\d\d\) ficou fora do comum: digite o valor/.test(dica) && !v.classList.contains('cad-igual') && document.activeElement === v, { c, valor: v.value, dica });
      fecha34b();
      cadComprei('ins', 'r3-cola');                                     // custo R$ 1,00; a última foi 10 un por R$ 10,00
      setCampo('valor', 100);
      $('#modal form').requestSubmit();
      await pausa(150);
      resposta33('Registrar assim mesmo');
      await pausa(300);
      const l = linhas32(d => d.insumoId === 'r3-cola' && d.valor === 100).map(x => x.d)[0] || {};
      cadComprei('ins', 'r3-cola');
      const vi = campoDoForm($('#modal form'), 'valor'), dicaI = dica34(vi);
      ok('Repor: a reposição errada confirmada assim mesmo também não vira o valor da próxima (o lançamento guarda o custo médio de antes)', l.custoAntes === 1 && vi.value === '' &&
        /^A última \(R\$\s100,00, \d\d\/\d\d\) ficou fora do comum: digite o valor/.test(dicaI), { l, valor: vi.value, dicaI });
      fecha34b();
    });
    await tenta(['Repor: o lançamento de antes da versão 19 de outro insumo cujo nome começa igual ("Ímã R3 (6x2 mm)") não vira a última reposição do "Ímã R3" (a descrição inteira precisa bater)'], async () => {
      const r = ['r3-ima', 'r3-ima6', 'r3-cx', 'r3-cxg'].map(id => { const u = ultimaReposicao(byId('insumos', id)); return u ? u.qtd + '/' + u.valor : '-'; }).join(' ');
      ok('Repor: o lançamento de antes da versão 19 de outro insumo cujo nome começa igual ("Ímã R3 (6x2 mm)") não vira a última reposição do "Ímã R3" (a descrição inteira precisa bater)', r === '20/30 100/90 50/100 30/60', r);
    });
    await tenta(['Já pedi: o Desfazer não apaga a marca que o outro aparelho pôs por cima no banco antes de o aviso dela chegar aqui (o banco confere o número da marca)',
      'Marcar tudo: o Desfazer tira as marcas deste aparelho e deixa a que o outro pôs por cima no banco (o aviso conta as duas coisas)',
      'Não veio: não tira a marca que o outro aparelho pôs de novo no banco (o aviso ainda não tinha chegado aqui)'], async () => {
      await assenta34(); limparAvisos();
      cadPedi('fil', 'r3-zero');
      await pausa(300); await assenta34();
      marcaOutro(201, 'filamentos', 'r3-zero', 'Bruno');                // este aparelho ainda não sabe
      desfazer33();
      await pausa(400); await assenta34();
      const b = noBanco('filamentos', 'r3-zero') || {}, t = byId('filamentos', 'r3-zero') || {};
      ok('Já pedi: o Desfazer não apaga a marca que o outro aparelho pôs por cima no banco antes de o aviso dela chegar aqui (o banco confere o número da marca)', b.pedidoPor === 'Bruno' && b.pedidoN === 201 &&
        t.pedidoPor === 'Bruno' && avisos32().some(x => /^PLA Zero R3 continua a caminho: Bruno marcou como pedido pouco antes\. Nada foi desfeito\./.test(x)), { b, t: [t.pedidoEm, t.pedidoPor], avisos: avisos32() });
      limparAvisos();
      cadMarcarTudo([{ t: 'fil', id: 'r3-pla' }, { t: 'fil', id: 'r3-erro' }, { t: 'ins', id: 'r3-arg' }]);
      await pausa(300); await assenta34();
      marcaOutro(202, 'filamentos', 'r3-erro', 'Bruno');                // este aparelho ainda não sabe
      desfazer33();
      await pausa(500); await assenta34();
      const m = [noBanco('filamentos', 'r3-pla'), noBanco('filamentos', 'r3-erro'), noBanco('insumos', 'r3-arg')].map(r => (r || {}).pedidoPor || '-').join();
      ok('Marcar tudo: o Desfazer tira as marcas deste aparelho e deixa a que o outro pôs por cima no banco (o aviso conta as duas coisas)', m === '-,Bruno,-' &&
        avisos32().some(x => /^Desfeito: 2 itens voltaram para a lista do que comprar\. PLA Erro R3 continua a caminho: Bruno marcou como pedido pouco antes\./.test(x)), { m, avisos: avisos32() });
      limparAvisos();
      marcaOutro(203, 'filamentos', 'r3-pla', 'Sócio', ha(60 * 48));
      await carregarTudo(true);
      marcaOutro(204, 'filamentos', 'r3-pla', 'Bruno');                 // este aparelho ainda não sabe
      cadNaoVeio('fil', 'r3-pla');
      await pausa(400); await assenta34();
      const nv = noBanco('filamentos', 'r3-pla') || {};
      ok('Não veio: não tira a marca que o outro aparelho pôs de novo no banco (o aviso ainda não tinha chegado aqui)', nv.pedidoPor === 'Bruno' && nv.pedidoN === 204 &&
        avisos32().some(x => /^PLA Dois Rolos R3 continua a caminho: Bruno marcou como pedido pouco antes\.✕$/.test(x)), { nv, avisos: avisos32() });
    });
    await tenta(['Não veio: o Desfazer não devolve a marca se a compra do item já entrou e chegou a este aparelho',
      'Não veio: o Desfazer não devolve a marca se a compra do item entrou no banco e ainda não chegou aqui (o banco confere o estoque)'], async () => {
      await assenta34(); limparAvisos();
      marcaOutro(211, 'filamentos', 'r3-zero', 'Sócio', ha(60 * 48));
      await carregarTudo(true);
      cadNaoVeio('fil', 'r3-zero');
      await pausa(300); await assenta34();
      chegadaOutro(212, 'r3-zero', 'r3-outro-c1');
      await carregarTudo(true);
      desfazer33();
      await pausa(300); await assenta34();
      const a = noBanco('filamentos', 'r3-zero') || {};
      ok('Não veio: o Desfazer não devolve a marca se a compra do item já entrou e chegou a este aparelho', !a.pedidoEm && !byId('filamentos', 'r3-zero').pedidoEm && avisos32().some(x => /^Isto já mudou depois\. Nada foi desfeito\./.test(x)), { a, avisos: avisos32() });
      limparAvisos();
      marcaOutro(213, 'filamentos', 'r3-zero', 'Sócio', ha(60 * 48));
      await carregarTudo(true);
      cadNaoVeio('fil', 'r3-zero');
      await pausa(300); await assenta34();
      chegadaOutro(214, 'r3-zero', 'r3-outro-c2');                      // este aparelho ainda não sabe
      desfazer33();
      await pausa(400); await assenta34();
      const b = noBanco('filamentos', 'r3-zero') || {};
      ok('Não veio: o Desfazer não devolve a marca se a compra do item entrou no banco e ainda não chegou aqui (o banco confere o estoque)', !b.pedidoEm && b.estoqueG === 2500 &&
        avisos32().some(x => /^Isto já mudou no outro aparelho: PLA Zero R3 não voltou para A caminho\./.test(x)), { b, avisos: avisos32() });
    });
    await tenta(['Chegou tudo: o que o outro aparelho registrou depois do toque fica de fora, com aviso (a compra dele não abre de novo)',
      'Chegou tudo: a chegada registrada no outro aparelho com a janela aberta pergunta antes de gravar, com o cursor em "Não registrar" (nada entra em dobro)'], async () => {
      await assenta34(); limparAvisos(); fecha34b();
      semMarcas();
      ['r3-ch1', 'r3-ch2', 'r3-ch3'].forEach((id, k) => { filR3(id, 'PLA Chegou ' + (k + 1) + ' R3', 100, 50 + k * 10); compR3(id + '-c0', id, 1000, 100, 12); });
      await pausa(300); await assenta34();
      ['r3-ch1', 'r3-ch2', 'r3-ch3'].forEach((id, k) => marcaOutro(221 + k, 'filamentos', id, 'Sócio', ha(60 * 50)));
      await carregarTudo(true);
      ir('compras'); render(); await pausa(200);
      const fila0 = materiaisParaComprar().caminho.map(m => m.id).join();
      cadChegouTudo();
      const j1 = txt34($('#modal.open h3')), f1 = (campoDoForm($('#modal form'), 'filamentoId') || {}).value;
      chegadaOutro(231, 'r3-ch2', 'r3-ch2-outro');                       // o outro registra a chegada do 2º, e o aviso chega aqui
      await carregarTudo(true);
      $('#modal form').requestSubmit();
      await pausa(150);
      const j2 = txt34($('#modal.open h3')), f2 = (campoDoForm($('#modal form'), 'filamentoId') || {}).value, compras2 = linhas32(d => d.filamentoId === 'r3-ch2').length;
      ok('Chegou tudo: o que o outro aparelho registrou depois do toque fica de fora, com aviso (a compra dele não abre de novo)', fila0 === 'r3-ch1,r3-ch2,r3-ch3' && j1 === 'Registrar compra de filamento (1 de 3)' &&
        f1 === 'r3-ch1' && j2 === 'Registrar compra de filamento (3 de 3)' && f2 === 'r3-ch3' && compras2 === 2 &&
        avisos32().some(x => /^Outro aparelho já registrou a chegada de PLA Chegou 2 R3 \(1 kg, R\$\s100,00\)\. Esta compra ficou de fora, para não entrar em dobro\./.test(x)), { fila0, j1, f1, j2, f2, compras2, avisos: avisos32() });
      chegadaOutro(232, 'r3-ch3', 'r3-ch3-outro', 95);                    // com a janela do 3º aberta
      await carregarTudo(true);
      await pausa(850);
      const antes = bancoTexto();
      $('#modal form').requestSubmit();
      await pausa(150);
      const pq = pergunta33(), ativo = document.activeElement && document.activeElement.textContent;
      resposta33('Não registrar');
      await pausa(300);
      ok('Chegou tudo: a chegada registrada no outro aparelho com a janela aberta pergunta antes de gravar, com o cursor em "Não registrar" (nada entra em dobro)', !!pq && pq.titulo === 'Confira a chegada' &&
        /^Outro aparelho já registrou a chegada de PLA Chegou 3 R3 \(1 kg, R\$\s95,00\)\. Registrar outra compra\?$/.test(pq.texto) && pq.botoes.join('|') === 'Registrar outra|Não registrar' &&
        ativo === 'Não registrar' && bancoTexto() === antes && !$('#modal.open') && linhas32(d => d.filamentoId === 'r3-ch3').length === 2, { pq, ativo, n: linhas32(d => d.filamentoId === 'r3-ch3').length });
    });
    await tenta(['Chegou com a tela parada: o item que o outro aparelho já registrou não abre a compra sem perguntar (o cursor em "Não registrar")'], async () => {
      await assenta34(); limparAvisos(); fecha34b();
      filR3('r3-par', 'PLA Parado R3', 100, 40); compR3('r3-par-c0', 'r3-par', 1000, 100, 12);
      await pausa(300); await assenta34();
      marcaOutro(241, 'filamentos', 'r3-par', 'Sócio', ha(60 * 50));
      await carregarTudo(true);
      ir('compras'); render(); await pausa(200);
      const bt = $$('#cad-comprar li button').find(b => b.textContent.trim() === 'Chegou' && b.dataset.id === 'r3-par');
      chegadaOutro(242, 'r3-par', 'r3-par-outro');                       // a tela daqui ainda não redesenhou: o botão continua ali
      await carregarTudo(true);
      const antes = linhas32(d => d.filamentoId === 'r3-par').length;
      if (bt) bt.click();
      await pausa(150);
      const pq = pergunta33(), form = !!$('#modal form'), ativo = document.activeElement && document.activeElement.textContent;
      if (pq) resposta33('Não registrar');
      await pausa(200);
      ok('Chegou com a tela parada: o item que o outro aparelho já registrou não abre a compra sem perguntar (o cursor em "Não registrar")', !!bt && !!pq && pq.titulo === 'Confira a chegada' &&
        /^Outro aparelho já registrou a chegada de PLA Parado R3 \(1 kg, R\$\s100,00\)\. Registrar outra compra\?$/.test(pq.texto) && !form && ativo === 'Não registrar' && !$('#modal.open') &&
        linhas32(d => d.filamentoId === 'r3-par').length === antes, { bt: !!bt, pq, form, ativo });
    });
    await tenta(['Chegou tudo abre só o que está em A caminho na tela: a linha marcada agora há pouco (no alto da lista, com desfazer) fica de fora'], async () => {
      await assenta34(); limparAvisos(); fecha34b();
      semMarcas();
      ['r3-cj1', 'r3-cj2', 'r3-cj3'].forEach((id, k) => { filR3(id, 'PLA Junto ' + (k + 1) + ' R3', 100, 30 + k); compR3(id + '-c0', id, 1000, 100, 12); });
      await pausa(300); await assenta34();
      marcaOutro(251, 'filamentos', 'r3-cj1', 'Sócio', ha(60 * 50)); marcaOutro(252, 'filamentos', 'r3-cj2', 'Sócio', ha(60 * 50));
      await carregarTudo(true);
      ir('painel'); render(); await pausa(200);
      cadPedi('fil', 'r3-cj3');
      await pausa(300);
      const caminhoNaTela = $$('#op-material .cad-grupo + .op-lista li', dom34(VIEWS.painel())).length;
      cadChegouTudo();
      const j = txt34($('#modal.open h3')), f = (campoDoForm($('#modal form'), 'filamentoId') || {}).value, resto = cadFilaChegou.map(x => x.id);
      ok('Chegou tudo abre só o que está em A caminho na tela: a linha marcada agora há pouco (no alto da lista, com desfazer) fica de fora', caminhoNaTela === 2 && j === 'Registrar compra de filamento (1 de 2)' &&
        ['r3-cj1', 'r3-cj2'].includes(f) && resto.length === 1 && !resto.includes('r3-cj3'), { caminhoNaTela, j, f, resto });
      fecha34b(); cadFilaChegou = [];
    });
    await tenta(['Marcar tudo: um item que o outro aparelho excluiu (o aviso ainda não chegou) fica de fora sozinho: os outros ficam marcados, e o aviso diz isso'], async () => {
      await assenta34(); limparAvisos(); fecha34b();
      filR3('r3-mt1', 'PLA Marcar 1 R3', 100, 20); filR3('r3-mt2', 'PLA Marcar 2 R3', 100, 21); insR3('r3-mt3', 'Fita Marcar R3', 1, 1, 5);
      await pausa(300); await assenta34();
      outroPC([{ n: 261, ops: [{ c: 'filamentos', i: 'r3-mt2', t: 'apagar', p: [] }] }]);   // este aparelho ainda não sabe
      cadMarcarTudo([{ t: 'fil', id: 'r3-mt1' }, { t: 'fil', id: 'r3-mt2' }, { t: 'ins', id: 'r3-mt3' }]);
      await pausa(500); await assenta34();
      const m = [noBanco('filamentos', 'r3-mt1'), noBanco('insumos', 'r3-mt3')].map(r => (r || {}).pedidoPor || '-').join();
      ok('Marcar tudo: um item que o outro aparelho excluiu (o aviso ainda não chegou) fica de fora sozinho: os outros ficam marcados, e o aviso diz isso', m === 'você,você' && !noBanco('filamentos', 'r3-mt2') &&
        avisos32().some(x => /^2 itens marcados como pedido\. PLA Marcar 2 R3 ficou de fora: outro aparelho excluiu pouco antes\.Desfazer$/.test(x)), { m, avisos: avisos32() });
    });
    await tenta(['O que comprar: com tudo já pedido, a lista diz que falta chegar (sem o visto de "tem material para a fila inteira")',
      'Painel: A caminho mostra os primeiros 5 e "Ver mais" (em Compras, todos)'], async () => {
      await assenta34(); limparAvisos(); fecha34b();
      for (let k = 1; k <= 7; k++) filR3('r3-v' + k, 'PLA Vários ' + k + ' R3', 100, 10 + k);
      await pausa(300); await assenta34();
      cadMarcarTudo(materiaisParaComprar().comprar.slice());
      await pausa(300); await assenta34();
      location.hash = 'compras'; await pausa(200); location.hash = 'painel'; await pausa(200);
      const s = $('#op-material', dom34(VIEWS.painel())), certo = s && $('.op-certo', s), n = materiaisParaComprar().caminho.length;
      ok('O que comprar: com tudo já pedido, a lista diz que falta chegar (sem o visto de "tem material para a fila inteira")', materiaisParaComprar().comprar.length === 0 && n > 0 && !!certo && !$('.op-i', certo) &&
        txt34(certo) === 'Tudo já foi pedido. Falta chegar o que está em A caminho.', { certo: certo && txt34(certo), n });
      const linhasP = s ? $$('.cad-grupo + .op-lista li', s).length : 0, verMais = s && $$('.cad-grupo button', s).find(b => b.getAttribute('onclick') === "opAlternarLista('caminho')");
      const linhasC = $$('#cad-comprar .cad-grupo + .op-lista li', dom34(VIEWS.compras())).length;
      opListaAberta.caminho = true; const abertas = $$('#op-material .cad-grupo + .op-lista li', dom34(VIEWS.painel())).length; opListaAberta.caminho = false;
      ok('Painel: A caminho mostra os primeiros 5 e "Ver mais" (em Compras, todos)', n >= 7 && linhasP === 5 && !!verMais && txt34(verMais) === 'Ver mais ' + (n - 5) && linhasC === n && abertas === n, { n, linhasP, linhasC, abertas, verMais: verMais && txt34(verMais) });
    });
    // desde a versão 20 (etapa 4), Filamentos e Insumos ficam pelo que acaba primeiro: na linha, Comprei (ou Repor, ou Chegou) e Acertar à
    // vista e, no ⋯, Editar, Já pedi (ou Não veio) e Excluir; nas peças prontas, Vender e Acertar como antes. O que esta verificação
    // confere continua o mesmo: Acertar na linha e nada do que estava nela some.
    await tenta(['Filamentos, Insumos e Peças prontas: Acertar na linha, e nada do que estava nela some (Editar e Excluir no ⋯ desde a versão 20; nas peças, Vender e Acertar)',
      'Filamentos e Insumos: o Chegou da linha leva a marca vista na tela, e "pedido há N dias por ..." pode quebrar a linha na coluna do nome'], async () => {
      put('produtos', { id: 'r3-peca', nome: 'Peça R3', materiais: [], insumos: [], horas: 1, estoque: 4, precos: { direta: 10 } });
      await pausa(200);
      const fil = dom34(VIEWS.filamentos()), ins = dom34(VIEWS.insumos()), ven = dom34(VIEWS.vendas());
      const comAcertar = d => $$('tr', d).filter(tr => $$('button', tr).some(b => b.textContent.trim() === 'Acertar'));
      const rotulos = tr => $$('.rowbtns button', tr).map(b => b.textContent.trim() || b.getAttribute('aria-label'));
      const menu = (t, id) => { cadMais(t, id); const r = $$('#modal .pergunta-botoes .btn').map(b => b.textContent.trim()); if ($('#modal.open')) fecharModal(); return r.join('|'); };
      const naLinha = (d, t) => comAcertar(d).length > 0 && comAcertar(d).every(tr => { const r = rotulos(tr), m = $('.rowbtns button.cad-mais', tr);
        return /^(Comprei|Repor|Chegou) Acertar Mais opções$/.test(r.join(' ')) && $$('.rowbtns button', tr)[1].classList.contains('cad-acertar') && !!m && m.getAttribute('onclick') === 'cadMais(this.dataset.t, this.dataset.id)' && m.dataset.t === t; });
      const peca = comAcertar(ven).find(tr => /Peça R3/.test(tr.textContent));
      const r = { fil: naLinha(fil, 'fil') && /^Editar\|(Já pedi|Não veio \(tira a marca de pedido\))\|Excluir\|Fechar$/.test(menu('fil', S.filamentos[0].id)),
        ins: naLinha(ins, 'ins') && /^Editar\|(Já pedi|Não veio \(tira a marca de pedido\))\|Excluir\|Fechar$/.test(menu('ins', S.insumos[0].id)),
        ven: !!peca && rotulos(peca).join(' ') === 'Vender Acertar' && $$('.rowbtns button', peca).pop().classList.contains('cad-acertar') };
      ok('Filamentos, Insumos e Peças prontas: Acertar na linha, e nada do que estava nela some (Editar e Excluir no ⋯ desde a versão 20; nas peças, Vender e Acertar)', Object.values(r).every(Boolean), { r, peca: peca && rotulos(peca) });
      const marcado = S.filamentos.find(f => f.pedidoEm), linha = marcado && $$('tr', fil).find(tr => tr.querySelector(`button[data-id="${marcado.id}"]`)), ch = linha && $$('button', linha).find(b => b.textContent.trim() === 'Chegou');
      const insM = S.insumos.find(i => i.pedidoEm), linhaI = insM && $$('tr', ins).find(tr => tr.querySelector(`button[data-id="${insM.id}"]`)), chI = linhaI && $$('button', linhaI).find(b => b.textContent.trim() === 'Chegou');
      ok('Filamentos e Insumos: o Chegou da linha leva a marca vista na tela, e "pedido há N dias por ..." pode quebrar a linha na coluna do nome', !!ch && ch.dataset.em === marcado.pedidoEm && ch.dataset.t === 'fil' &&
        ch.getAttribute('onclick') === 'cadComprei(this.dataset.t, this.dataset.id, this.dataset.em)' && !!$('small.cad-pedido', linha) && !!chI && chI.dataset.em === insM.pedidoEm && chI.dataset.t === 'ins' && !!$('small.cad-pedido', linhaI),
        { ch: ch && ch.outerHTML.slice(0, 300), chI: chI && chI.outerHTML.slice(0, 300) });
    });
  }
  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 35. versão 20, etapa 4: Painel e celular. Os 6 botões grandes do Painel, os números do mês no alto e a ordem das listas (O que
  // comprar, Precisa de atenção, Contas); a barra de baixo do celular e a escolha dela em Configuração (só neste aparelho, sem
  // armazenamento vale a padrão); Vender com o último canal deste aparelho; a Produção mais curta (ícones e o ⋯ com tudo o que estava
  // na linha, Repetir, a faixa Produzir em 1 clique com Desfazer, Trocar na Próxima); Filamentos, Insumos e Peças prontas pelo que
  // acaba primeiro (as contas da etapa 3, Nome lembrado no aparelho); escolher o que acertar; o Buscar ou fazer (acha e abre as
  // janelas de sempre, nunca grava nada sozinho; Ctrl K e / não atrapalham quem digita nem uma janela aberta); a parte da tela onde foi
  // o toque não pula. Banco limpo; as escolhas deste aparelho voltam ao que eram no fim.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  const chaves35 = ['nexos-barra', 'nexos-canal', 'nexos-ordem-estoque'], guardadas35 = chaves35.map(k => [k, localStorage.getItem(k)]);
  localStorage.removeItem(DEMO_KEY); chaves35.forEach(k => localStorage.removeItem(k));
  const tela35 = async pg => { ir(pg); render(); await pausa(60); };
  await carregarTudo(); await tela35('painel'); limparAvisos();
  // a fila de sempre, pela posição (desde a versão 26 com a fila pela data de entrega desligada; a fila pela data fica na seção 40)
  S.config.filaPelaEntrega = false; saveMeta('config');
  window.confirm = () => true;
  const dom35 = h => { const d = document.createElement('div'); d.innerHTML = h; return d; };
  const txt35 = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const titulo35 = () => txt35($('#modal.open h3'));
  const fechar35 = () => { if (FORM) FORM.sujo = false; if ($('#modal.open')) fecharModal(); };
  const assenta35 = async () => { for (let i = 0; i < 80 && temPendencias(); i++) await pausa(50); };
  put('fornecedores', { id: 'e4-fo', nome: 'Voolt E4', contato: '', obs: '' });
  const fil35 = (id, nome, tipo, cor, precoKg, estoqueG, extra = {}) => put('filamentos', { id, nome, tipo, cor, precoKg, estoqueG, ...extra });
  fil35('e4-preto', 'PLA Preto E4', 'PLA', '#111111', 104, 165); fil35('e4-branco', 'PLA Branco E4', 'PLA', '#eeeeee', 98, 2000); fil35('e4-tpu', 'TPU Preto E4', 'TPU', '#222222', 168, 560);
  fil35('e4-cinza', 'PLA Cinza E4', 'PLA', '#8d8f94', 97, 930); fil35('e4-transl', 'PETG Translúcido E4', 'PETG', '#cfe6ee', 118, 0, { pedidoEm: ha(2 * 1440), pedidoPor: 'Ana', pedidoN: 7 });
  const ins35 = (id, nome, custo, estoque, minimo) => put('insumos', { id, nome, unidade: 'un', custo, estoque, minimo });
  ins35('e4-cx', 'Caixa E4', 2.1, 7, 15); ins35('e4-arg', 'Argola E4', 0.18, 5, 0); ins35('e4-etq', 'Etiqueta E4', 0.06, 410, 100);
  const prod35 = (id, nome, estoque, estoqueMinimo, mats, ins, preco) => put('produtos', { id, nome, estoque, estoqueMinimo, materiais: mats.map(([filamentoId, pesoG]) => ({ filamentoId, pesoG })),
    insumos: ins.map(([insumoId, qtd]) => ({ insumoId, qtd })), horas: 1, maoObra: [], precos: { direta: preco, shopee: Math.round(preco * 1.35), ml: Math.round(preco * 1.3) } });
  prod35('e4-gnomo', 'Gnomo E4', 12, 5, [['e4-branco', 18]], [['e4-cx', 1]], 39); prod35('e4-chave', 'Chaveiro E4', 0, 0, [['e4-preto', 9], ['e4-branco', 3]], [['e4-arg', 1]], 14);
  prod35('e4-bola', 'Bola E4', 0, 12, [['e4-branco', 22]], [], 25); prod35('e4-rena', 'Rena E4', 6, 8, [['e4-cinza', 62]], [], 45); prod35('e4-neg', 'Vaso E4', -1, 0, [['e4-cinza', 40]], [], 30);
  prod35('e4-ok', 'Suporte E4', 5, 0, [['e4-cinza', 30]], [], 29);
  put('contas', { id: 'e4-ct', tipo: 'pagar', descricao: 'Conta de luz E4', valor: 100, vencimento: hoje(), categoria: 'Energia', obs: '', criadoEm: ha(100) });
  put('clientes', { id: 'e4-cli', nome: 'Marina E4', telefone: '', email: '', cidade: '', obs: '' });
  put('compras', { id: 'e4-c1', data: addDias(hoje(), -21), filamentoId: 'e4-preto', fornecedorId: 'e4-fo', pesoG: 1000, valor: 104.5, precoKg: 104.5, obs: '', criadoEm: ha(30000) });
  put('compras', { id: 'e4-c2', data: addDias(hoje(), -4), filamentoId: 'e4-tpu', fornecedorId: 'e4-fo', pesoG: 1000, valor: 168, precoKg: 168, obs: '', criadoEm: ha(6000) });
  const ord35 = (id, produtoId, qtd, ordem, extra = {}) => put('ordens', { id, produtoId, qtd, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(300), ordem, ...extra });
  ord35('e4-o1', 'e4-chave', 20, 101); ord35('e4-o2', 'e4-gnomo', 2, 102); ord35('e4-o3', 'e4-rena', 1, 103);
  for (let i = 1; i <= 7; i++) ord35('e4-f' + i, 'e4-gnomo', 3 + i, 0, { status: 'concluido', clienteId: i === 1 ? 'e4-cli' : '', fim: addDias(hoje(), -i) + 'T10:00:00.000Z', inicio: addDias(hoje(), -i) + 'T08:00:00.000Z', consumo: [], custoUnit: 5 });
  await pausa(300); await assenta35();
  const banco35 = () => bancoTexto();
  await tenta(['Painel: os 6 botões grandes no alto (Nova ordem, Vender, Registrar compra, Acertar estoque, Novo orçamento, Lançar gasto), cada um com a janela de sempre',
    'Painel: os números do mês pequenos no alto (faturamento e lucro); os 4 cartões, as Metas e as Últimas vendas continuam embaixo',
    'Painel: as listas na ordem do exemplo (O que comprar, Precisa de atenção, Contas), e os três ícones do celular na mesma ordem'], async () => {
    await tela35('painel');
    const d = $('#main'), at = $$('.op-atalhos .op-atalho', d);
    const fns = at.map(b => b.dataset.atalho + '=' + b.getAttribute('onclick') + '=' + txt35(b)).join(' | ');
    const janelas = [];
    for (const b of at) { b.click(); await pausa(80); janelas.push(titulo35()); fechar35(); }
    ok('Painel: os 6 botões grandes no alto (Nova ordem, Vender, Registrar compra, Acertar estoque, Novo orçamento, Lançar gasto), cada um com a janela de sempre',
      fns === "ordem=opNovaOrdem()=Nova ordem | vender=comVender()=Vender | comprei=cadNovaCompra()=Registrar compra | acertar=cadAcertarEscolher()=Acertar estoque | orcamento=comEditarOrcamento()=Novo orçamento | gasto=gesNovoLancamento('gasto')=Lançar gasto" &&
      // desde a versão 21, Registrar compra abre a janela de vários itens (cadNovaCompra() sem filamento)
      janelas.join(' | ') === 'Nova ordem de produção | Vender: o que saiu? | Registrar compra | Acertar estoque | Novo orçamento | Novo gasto' &&
      at[0].compareDocumentPosition($('#op-agora', d)) === Node.DOCUMENT_POSITION_FOLLOWING, { fns, janelas });
    const mes = txt35($('.op-head .op-mes', d)), rv = resumoVendas(vendasDoMes(mesAtual()));
    ok('Painel: os números do mês pequenos no alto (faturamento e lucro); os 4 cartões, as Metas e as Últimas vendas continuam embaixo',
      mes.includes('Faturamento de ' + nomeMes(mesAtual()).split('/')[0]) && mes.includes(brl(rv.bruto).replace(/\s/g, ' ')) && mes.includes('Lucro') && $$('.cards .kpi', d).length === 4 &&
      /Metas do mês/.test(txt35(d)) && /Últimas vendas/.test(txt35(d)) && $('.op-blocos', d).compareDocumentPosition($('.cards', d)) === Node.DOCUMENT_POSITION_FOLLOWING, mes);
    const listas = $$('.op-blocos .op-bloco', d).map(s => s.id).join(), saltos = $$('.op-saltos .op-salto', d).map(b => b.getAttribute('aria-label').replace(/: \d+$/, '') + '>' + /opIrBloco\('([^']+)'\)/.exec(b.getAttribute('onclick'))[1]).join(', ');
    ok('Painel: as listas na ordem do exemplo (O que comprar, Precisa de atenção, Contas), e os três ícones do celular na mesma ordem', listas === 'op-material,op-atencao,op-contas' &&
      saltos === 'O que comprar>op-material, Precisa de atenção>op-atencao, Contas>op-contas', { listas, saltos });
  });
  await tenta(['barra de baixo: Painel, Produção, o + no meio (Buscar ou fazer), Compra e Venda, a padrão sem nada guardado',
    'barra de baixo: as 4 opções da pergunta do estudo, lembradas neste aparelho (b: Filamentos e Vendas; c: Nova ordem; d: Falhou); um valor estranho vale a padrão',
    'barra de baixo: sem armazenamento (o aparelho não deixa guardar), vale a padrão e a escolha avisa',
    'Configuração: "Barra de baixo do celular (este aparelho)" com as 4 opções, a atual marcada, e a troca vale na hora',
    'barra de baixo: não aparece no computador e fica fora da área de trabalho (não rola com a tela)'], async () => {
    const seq = () => $$('#barra > *').map(x => (x.dataset.pg ? 'tela:' + x.dataset.pg : x.dataset.atalho) + (x.getAttribute('onclick') && !x.dataset.pg ? '=' + x.getAttribute('onclick') : '')).join(' ');
    await tela35('painel');
    const a = seq();
    ok('barra de baixo: Painel, Produção, o + no meio (Buscar ou fazer), Compra e Venda, a padrão sem nada guardado', iniBarraEscolhida() === 'a' &&
      a === 'tela:painel tela:producao buscar=iniBuscar() comprei=cadNovaCompra() vender=comVender()' && $$('#barra > *').map(txt35).join('|') === 'Painel|Produção||Compra|Venda' &&
      $('#barra .ini-meio').getAttribute('aria-label') === 'Buscar ou fazer' && $('#barra a.on').dataset.pg === 'painel', a);
    const seqs = {};
    for (const k of ['b', 'c', 'd', 'x']) { localStorage.setItem('nexos-barra', k); render(); seqs[k] = seq(); }
    localStorage.removeItem('nexos-barra'); render();
    ok('barra de baixo: as 4 opções da pergunta do estudo, lembradas neste aparelho (b: Filamentos e Vendas; c: Nova ordem; d: Falhou); um valor estranho vale a padrão',
      seqs.b === 'tela:painel tela:producao buscar=iniBuscar() tela:filamentos tela:vendas' && seqs.c === 'tela:painel ordem=opNovaOrdem() buscar=iniBuscar() comprei=cadNovaCompra() vender=comVender()' &&
      seqs.d === 'tela:painel tela:producao buscar=iniBuscar() falhou=opRegistrarFalha() comprei=cadNovaCompra()' && seqs.x === a, seqs);
    const g = Storage.prototype.getItem, s = Storage.prototype.setItem;
    let semGuardar;
    try {
      Storage.prototype.getItem = function () { throw new Error('bloqueado'); }; Storage.prototype.setItem = function () { throw new Error('bloqueado'); };
      limparAvisos();
      const guardou = iniGuardarBarra('b'), escolhida = iniBarraEscolhida();
      gesEscolherBarra('c');
      semGuardar = { guardou, escolhida, depois: iniBarraEscolhida(), aviso: $$('#toasts .toast').map(txt35).find(t => /não deixa guardar/.test(t)) || '' };
    } finally { Storage.prototype.getItem = g; Storage.prototype.setItem = s; }
    render();
    ok('barra de baixo: sem armazenamento (o aparelho não deixa guardar), vale a padrão e a escolha avisa', semGuardar.guardou === false && semGuardar.escolhida === 'a' && semGuardar.depois === 'a' &&
      /^Este aparelho não deixa guardar a escolha: a barra continua a padrão \(Painel, Produção, Compra e Venda\)\./.test(semGuardar.aviso), semGuardar);
    limparAvisos();
    const cfg = dom35(VIEWS.config()), op = $$('#ges-aparelho .ges-barra', cfg);
    const antes = op.map(b => b.dataset.k + ':' + b.getAttribute('aria-checked') + ':' + txt35(b.querySelector('b')) + ' ' + txt35(b.querySelector('span'))).join(' | ');
    gesEscolherBarra('d');
    const depois = [localStorage.getItem('nexos-barra'), seq(), $$('#toasts .toast').map(txt35).find(t => /^Barra de baixo deste aparelho/.test(t)) || ''];
    localStorage.removeItem('nexos-barra'); await tela35('painel'); limparAvisos();
    ok('Configuração: "Barra de baixo do celular (este aparelho)" com as 4 opções, a atual marcada, e a troca vale na hora', /Barra de baixo do celular \(este aparelho\)/.test(txt35($('#ges-aparelho', cfg))) &&
      antes === 'a:true:A Painel, Produção, Compra e Venda (padrão) | b:false:B Painel, Produção, Filamentos e Vendas | c:false:C Painel, Nova ordem, Compra e Venda | d:false:D Painel, Produção, Falhou e Compra' &&
      depois[0] === 'd' && /falhou=opRegistrarFalha\(\)/.test(depois[1]) && depois[2] === 'Barra de baixo deste aparelho: Painel, Produção, Falhou e Compra.', { antes, depois });
    ok('barra de baixo: não aparece no computador e fica fora da área de trabalho (não rola com a tela)', getComputedStyle($('#barra')).display === 'none' && !$('#main').contains($('#barra')) && $('#app').contains($('#barra')), getComputedStyle($('#barra')).display);
  });
  await tenta(['Vender: escolher o produto num toque (os que têm peça pronta primeiro) e a venda de sempre abre com ele',
    'Vender: o último canal fica lembrado neste aparelho (a segunda venda na Shopee já abre na Shopee, com o preço de lá)', 'Vender: quantidade de fora ("vender gnomo 2") e canal lembrado que não existe mais (vale o primeiro)'], async () => {
    comVender();
    const itens = $$('#modal .com-item').map(b => b.dataset.id), t1 = titulo35();
    $$('#modal .com-item').find(b => b.dataset.id === 'e4-gnomo').click();
    await pausa(80);
    const f = $('#modal form'), venda = f ? [titulo35(), $('[data-col=produtoId]', f).value, $('[data-col=qtd]', f).value, f.elements.canalId.value, $('[data-col=precoUnit]', f).value] : null;
    ok('Vender: escolher o produto num toque (os que têm peça pronta primeiro) e a venda de sempre abre com ele', t1 === 'Vender: o que saiu?' && itens.length === 6 &&
      itens.slice(0, 3).sort().join() === 'e4-gnomo,e4-ok,e4-rena' && !!venda && venda.join('|') === 'Novo pedido|e4-gnomo|1|direta|39', { t1, itens, venda });
    f.elements.canalId.value = 'shopee'; f.elements.canalId.dispatchEvent(new Event('input', { bubbles: true }));
    f.requestSubmit(); await pausa(250); await assenta35();
    const lembrado = localStorage.getItem('nexos-canal');
    comNovaVenda('e4-gnomo');
    const f2 = $('#modal form'), segunda = [f2.elements.canalId.value, $('[data-col=precoUnit]', f2).value];
    fechar35();
    ok('Vender: o último canal fica lembrado neste aparelho (a segunda venda na Shopee já abre na Shopee, com o preço de lá)', lembrado === 'shopee' && segunda.join('|') === 'shopee|53', { lembrado, segunda });
    comNovaVenda('e4-gnomo', 2);
    const q = $('#modal [data-col=qtd]').value;
    fechar35();
    localStorage.setItem('nexos-canal', 'canal-que-saiu');
    comNovaVenda('e4-gnomo');
    const c = $('#modal form').elements.canalId.value;
    fechar35(); localStorage.removeItem('nexos-canal');
    ok('Vender: quantidade de fora ("vender gnomo 2") e canal lembrado que não existe mais (vale o primeiro)', q === '2' && c === 'direta', { q, c });
  });
  await tenta(['Produção: a fila com Iniciar e os ícones (Passar na frente, Subir, Descer, Editar, Excluir) e o ⋯ com tudo o que estava na linha',
    'Produção: as concluídas mostram as 5 mais recentes (Mostrar mais), com Repetir, Reabrir, Editar e Excluir (e o ⋯)',
    'Produção: Repetir abre a nova ordem com o mesmo produto, a mesma quantidade e o mesmo cliente; nada é gravado antes de Salvar',
    'Produção: "+N" da faixa Produzir cria a ordem da sugestão em 1 clique, com o código fixo e Desfazer, igual ao Criar ordem do Painel',
    'Painel: Trocar na Próxima abre "Qual vem agora?" e a escolhida passa para a frente (2 cliques)'], async () => {
    await tela35('producao');
    const linhas = $$('#op-fila tbody tr'), rot = b => b.getAttribute('aria-label') || txt35(b);
    const desc = tr => $$('.rowbtns button', tr).map(b => rot(b) + (b.disabled ? '(off)' : '') + '=' + (b.getAttribute('onclick') || '').replace(/\(.*$/, '')).join(' ');
    const fila = linhas.map(desc), menus = linhas.map(tr => { opMais(tr.dataset.ordem, 'linha'); const r = $$('#modal .pergunta-botoes .btn').map(txt35).join('|'); fechar35(); return r; });
    ok('Produção: a fila com Iniciar e os ícones (Passar na frente, Subir, Descer, Editar, Excluir) e o ⋯ com tudo o que estava na linha', fila.length === 3 &&
      fila[0] === 'Iniciar=opIniciar Passar na frente(off)=opFrente Subir na fila(off)=opMover Descer na fila=opMover Editar a ordem=opEditarOrdem Excluir a ordem=opExcluirOrdem Mais opções=opMais' &&
      fila[2] === 'Iniciar=opIniciar Passar na frente=opFrente Subir na fila=opMover Descer na fila(off)=opMover Editar a ordem=opEditarOrdem Excluir a ordem=opExcluirOrdem Mais opções=opMais' &&
      menus[0] === 'Descer uma posição|Editar a ordem|Excluir a ordem|Fechar' && menus[1] === 'Passar na frente|Subir uma posição|Descer uma posição|Editar a ordem|Excluir a ordem|Fechar' &&
      menus[2] === 'Passar na frente|Subir uma posição|Editar a ordem|Excluir a ordem|Fechar', { fila, menus });
    const feitas = $$('#op-feitas tbody tr'), mais = $$('#op-feitas button').find(b => txt35(b) === 'Mostrar mais');
    opMais('e4-f1', 'feita'); const menuF = $$('#modal .pergunta-botoes .btn').map(txt35).join('|'); fechar35();
    ok('Produção: as concluídas mostram as 5 mais recentes (Mostrar mais), com Repetir, Reabrir, Editar e Excluir (e o ⋯)', feitas.length === 5 && !!mais && /as 5 mais recentes de 7/.test(txt35($('#op-feitas h2'))) &&
      desc(feitas[0]) === 'Repetir=opRepetir Reabrir: volta a imprimir ou para a fila=opReabrir Editar a ordem=opEditarOrdem Excluir a ordem=opExcluirOrdem Mais opções=opMais' &&
      menuF === 'Reabrir (volta a imprimir ou para a fila)|Editar a ordem|Excluir a ordem|Fechar', { feitas: feitas.map(desc), menuF });
    const antes = banco35();
    $$('#op-feitas tbody tr')[0].querySelector('button').click();             // Repetir (a mais recente: 4× Gnomo E4, da Marina E4)
    await pausa(80);
    const fr = $('#modal form'), rep = fr ? [titulo35(), campoDoForm(fr, 'produtoId').value, campoDoForm(fr, 'qtd').value, campoDoForm(fr, 'clienteId').value] : null, nadaAinda = banco35() === antes;
    if (fr) { fr.requestSubmit(); await pausa(250); await assenta35(); }
    const nova = S.ordens.filter(o => o.status === 'fila' && o.produtoId === 'e4-gnomo' && num(o.qtd) === 4 && o.clienteId === 'e4-cli');
    ok('Produção: Repetir abre a nova ordem com o mesmo produto, a mesma quantidade e o mesmo cliente; nada é gravado antes de Salvar', !!rep && rep.join('|') === 'Nova ordem de produção|e4-gnomo|4|e4-cli' && nadaAinda && nova.length === 1, { rep, nadaAinda, nova: nova.length });
    if (nova[0]) { excluirOrdem(nova[0]); await assenta35(); }
    limparAvisos(); await tela35('producao');
    const sug = $$('#op-sug button').find(b => b.dataset.id === 'e4-bola'), cod = codigoSugestao('e4-bola'), antes2 = banco35();
    const naLista = (dom35(VIEWS.painel()).querySelector('#op-atencao li button[data-id="e4-bola"]') || {}).getAttribute;
    const mesmoDoPainel = !!sug && !!naLista && dom35(VIEWS.painel()).querySelector('#op-atencao li button[data-id="e4-bola"]').getAttribute('onclick') === sug.getAttribute('onclick');
    sug.click(); await pausa(250); await assenta35();
    const criada = noBanco('ordens', cod), semJanela = !$('#modal.open'), aviso = $$('#toasts .toast.com-acao').map(txt35).find(t => /^Ordem criada: 12× Bola E4/.test(t)) || '';
    desfazer33(); await pausa(250); await assenta35();
    ok('Produção: "+N" da faixa Produzir cria a ordem da sugestão em 1 clique, com o código fixo e Desfazer, igual ao Criar ordem do Painel', !!sug && txt35(sug) === '+12Bola E4' && sug.dataset.qtd === '12' && sug.dataset.cod === cod &&
      sug.getAttribute('onclick') === 'opCriarDaSugestao(this.dataset.id, this.dataset.qtd, this.dataset.cod)' && mesmoDoPainel && !!criada && num(criada.qtd) === 12 && semJanela && !!aviso && banco35() === antes2,
      { sug: sug && sug.outerHTML.slice(0, 300), criada, semJanela, aviso, mesmoDoPainel });
    limparAvisos(); await tela35('painel');
    const trocar = $$('#op-prox button').find(b => txt35(b) === 'Trocar');
    if (trocar) trocar.click();
    const escolhas = $$('#modal .op-esc').map(b => b.dataset.id), titulo = titulo35();
    const rena = $$('#modal .op-esc').find(b => b.dataset.id === 'e4-o3');
    if (rena) rena.click();
    await pausa(250); await assenta35();
    const primeira = filaProducao().find(x => x.o.status === 'fila').o.id;
    if (primeira === 'e4-o3') { desfazer33(); await pausa(250); await assenta35(); }
    ok('Painel: Trocar na Próxima abre "Qual vem agora?" e a escolhida passa para a frente (2 cliques)', !!trocar && trocar.getAttribute('onclick') === 'opEscolherOutra()' && titulo === 'Qual vem agora?' &&
      escolhas.join() === 'e4-o1,e4-o2,e4-o3' && primeira === 'e4-o3', { trocar: !!trocar, titulo, escolhas, primeira });
  });
  await tenta(['Filamentos: pelo que acaba primeiro (a mesma ordem do O que comprar), com a barra do que tem contra o que a fila usa, Comprei (ou Chegou) e Acertar na linha e o resto no ⋯',
    'Filamentos: "Falta para a fila" e cada "faltam" são as contas da etapa 3 (situacaoMaterial), sem outra conta nem outro limite',
    'Filamentos e Insumos: o filtro Todos, Acabando e A caminho', 'Filamentos, Insumos e Peças prontas: Nome volta à ordem por nome, e a escolha fica lembrada neste aparelho (sem armazenamento, vale até recarregar)',
    'Insumos: pelo que acaba primeiro, com Repor e Acertar na linha', 'Peças prontas: pelo estoque contra o mínimo (o negativo e o que acabou primeiro), com a barra, Produzir, Vender e Acertar'], async () => {
    await tela35('filamentos');
    const ids = () => $$('#cad-tab-fil tbody tr').filter(tr => !tr.hidden).map(tr => tr.dataset.id);
    const urg = materiaisParaComprar().todos.filter(m => m.t === 'fil').map(m => m.id), linhaDe = id => $$('#cad-tab-fil tbody tr').find(tr => tr.dataset.id === id);
    const btns = id => $$('.rowbtns button', linhaDe(id)).map(b => (b.getAttribute('aria-label') || txt35(b)) + (b.classList.contains('btn') && !b.classList.contains('ghost') ? '*' : '')).join(' ');
    const r = { ordem: ids().join(), urg: urg.join(), preto: btns('e4-preto'), transl: btns('e4-transl'), chegou: (linhaDe('e4-transl').querySelector('button[data-em]') || {}).dataset,
      niveis: $$('#cad-tab-fil tbody tr').every(tr => tr.classList.contains('n-' + situacaoMaterial('fil', byId('filamentos', tr.dataset.id)).nivel)), barras: $$('#cad-tab-fil tbody tr .cad-c-est .cad-nivel').length };
    ok('Filamentos: pelo que acaba primeiro (a mesma ordem do O que comprar), com a barra do que tem contra o que a fila usa, Comprei (ou Chegou) e Acertar na linha e o resto no ⋯',
      r.ordem === r.urg && r.ordem.split(',')[0] === 'e4-preto' && r.preto === 'Comprei* Acertar Mais opções' && r.transl === 'Chegou Acertar Mais opções' && !!r.chegou && r.chegou.em === byId('filamentos', 'e4-transl').pedidoEm &&
      r.niveis && r.barras === 5, r);
    const kpis = $$('.kpi', dom35(VIEWS.filamentos())).map(txt35).find(t => /^Falta para a fila/.test(t)) || '', faltaG = soma(S.filamentos.map(f => situacaoMaterial('fil', f)), 'falta');
    const selos = $$('#cad-tab-fil tbody tr').map(tr => [tr.dataset.id, txt35(tr.querySelector('.cad-c-sobra .cad-so-pc .selo'))]).filter(x => /faltam/.test(x[1]));
    ok('Filamentos: "Falta para a fila" e cada "faltam" são as contas da etapa 3 (situacaoMaterial), sem outra conta nem outro limite', faltaG > 0 && kpis.includes(gramas(faltaG)) &&
      selos.every(([id, t]) => t === 'faltam ' + gramas(situacaoMaterial('fil', byId('filamentos', id)).falta)) && selos.length === S.filamentos.filter(f => situacaoMaterial('fil', f).falta).length, { kpis, faltaG, selos });
    cadMostrarEstoque('fil', 'baixo'); const baixo = ids(); cadMostrarEstoque('fil', 'caminho'); const caminho = ids(); cadMostrarEstoque('fil', 'tudo');
    const seg = $$('#cad-tab-fil .cad-filtro .cad-seg:not(.cad-seg-ordem) button').map(txt35).join('|');
    await tela35('insumos'); cadMostrarEstoque('ins', 'baixo'); const baixoI = $$('#cad-tab-ins tbody tr').map(tr => tr.dataset.id); cadMostrarEstoque('ins', 'tudo');
    ok('Filamentos e Insumos: o filtro Todos, Acabando e A caminho', seg === 'Todos 5|Acabando 2|A caminho 1' && baixo.join() === urg.filter(id => situacaoMaterial('fil', byId('filamentos', id)).nivel !== 'ok').join() &&
      caminho.join() === 'e4-transl' && baixoI.join() === materiaisParaComprar().todos.filter(m => m.t === 'ins' && m.nivel !== 'ok').map(m => m.id).join(), { seg, baixo, caminho, baixoI });
    await tela35('filamentos');
    cadOrdenarEstoque('nome');
    const porNome = ids(), guardou = localStorage.getItem('nexos-ordem-estoque');
    await tela35('insumos'); const insNome = $$('#cad-tab-ins tbody tr').map(tr => tr.dataset.id);
    await tela35('vendas'); const pecasNome = $$('#cad-tab-prod tbody tr[data-id]').map(tr => tr.dataset.id);
    cadOrdenarEstoque('acaba');
    const g = Storage.prototype.getItem, s = Storage.prototype.setItem;
    let sem;
    try {
      Storage.prototype.getItem = function () { throw new Error('bloqueado'); }; Storage.prototype.setItem = function () { throw new Error('bloqueado'); };
      const antes = cadOrdemEstoque(); cadOrdenarEstoque('nome'); sem = [antes, cadOrdemEstoque()];
    } finally { Storage.prototype.getItem = g; Storage.prototype.setItem = s; }
    cadOrdenarEstoque('acaba');
    const nomes = l => l.map(id => (byId('filamentos', id) || byId('insumos', id) || byId('produtos', id)).nome), emOrdem = l => nomes(l).every((n, i, a) => !i || a[i - 1].localeCompare(n, 'pt-BR', { sensitivity: 'base' }) <= 0);
    ok('Filamentos, Insumos e Peças prontas: Nome volta à ordem por nome, e a escolha fica lembrada neste aparelho (sem armazenamento, vale até recarregar)', emOrdem(porNome) && emOrdem(insNome) && emOrdem(pecasNome) && guardou === 'nome' &&
      sem[0] === 'acaba' && sem[1] === 'nome' && cadOrdemEstoque() === 'acaba' && localStorage.getItem('nexos-ordem-estoque') === 'acaba', { porNome: nomes(porNome), guardou, sem });
    await tela35('insumos');
    const ins = $$('#cad-tab-ins tbody tr').map(tr => tr.dataset.id), cx = $$('#cad-tab-ins tbody tr').find(tr => tr.dataset.id === 'e4-cx');
    ok('Insumos: pelo que acaba primeiro, com Repor e Acertar na linha', ins.join() === materiaisParaComprar().todos.filter(m => m.t === 'ins').map(m => m.id).join() && ins[0] === 'e4-arg' &&
      $$('.rowbtns button', cx).map(b => b.getAttribute('aria-label') || txt35(b)).join(' ') === 'Repor Acertar Mais opções', ins);
    await tela35('vendas');
    const pecas = $$('#cad-tab-prod tbody tr[data-id]').map(tr => tr.dataset.id), linhaP = id => $$('#cad-tab-prod tbody tr').find(tr => tr.dataset.id === id);
    const bp = id => $$('.rowbtns button', linhaP(id)).map(txt35).join(' ');
    ok('Peças prontas: pelo estoque contra o mínimo (o negativo e o que acabou primeiro), com a barra, Produzir, Vender e Acertar', pecas.join() === 'e4-neg,e4-bola,e4-rena,e4-gnomo,e4-ok' &&
      bp('e4-bola') === 'Produzir Vender Acertar' && bp('e4-ok') === 'Vender Acertar' && !!linhaP('e4-rena').querySelector('.cad-nivel.n-acabando') && linhaP('e4-neg').classList.contains('n-acabou') &&
      $$('#cad-tab-prod .cad-seg:not(.cad-seg-ordem) button').map(txt35).join('|') === 'Todos 5|Acabando 3', { pecas, bola: bp('e4-bola') });
  });
  await tenta(['Acertar estoque (botão do Painel): escolher o item (o mais urgente primeiro, ou procurar) e a janela de um campo de sempre'], async () => {
    cadAcertarEscolher();
    const lista = $$('#cadAl button').map(b => b.dataset.t + ':' + b.dataset.id), urg = materiaisParaComprar().todos.map(m => m.t + ':' + m.id);
    cadAcertarFiltro('prod'); const prods = $$('#cadAl button').map(b => b.dataset.t);
    cadAcertarFiltro('tudo'); const q = $('#cadAq'); q.value = 'cinza'; q.dispatchEvent(new Event('input', { bubbles: true }));
    const achou = $$('#cadAl button').map(b => b.dataset.id);
    $('#cadAl button').click(); await pausa(80);
    const abriu = [titulo35(), txt35($('#modal .cad-cab b'))];
    fechar35();
    ok('Acertar estoque (botão do Painel): escolher o item (o mais urgente primeiro, ou procurar) e a janela de um campo de sempre', lista.slice(0, urg.length).join() === urg.join() && lista.length === urg.length + S.produtos.length &&
      prods.length === S.produtos.length && prods.every(t => t === 'prod') && achou.join() === 'e4-cinza' && abriu.join('|') === 'Acertar estoque|PLA Cinza E4', { lista, achou, abriu });
  });
  await tenta(['Buscar ou fazer: "preto" mostra o rolo com Comprei, Acertar e Editar (e quanto tem, o que a fila usa e o que falta)', 'Buscar ou fazer: "vender gnomo 2" abre a venda já preenchida (o produto e 2 peças)',
    'Buscar ou fazer: "tpu" mostra quanto tem sem nenhum clique; acha cliente, produto, ordem, conta e tela', 'Buscar ou fazer: nunca grava nada sozinho (procurar e abrir cada resultado só abre as janelas e telas de sempre)',
    'Buscar ou fazer: Ctrl K e / abrem; não atrapalham quem digita num campo nem uma janela aberta'], async () => {
    await tela35('painel');
    const preto = iniProcurar('preto'), p0 = preto[0];
    ok('Buscar ou fazer: "preto" mostra o rolo com Comprei, Acertar e Editar (e quanto tem, o que a fila usa e o que falta)', !!p0 && p0.grupo === 'Filamentos' && p0.t === 'PLA Preto E4' && p0.a.map(x => x[0]).join() === 'Comprei,Acertar,Editar' &&
      /165 g/.test(p0.s) && /a fila usa/.test(p0.s) && /faltam/.test(p0.s) && preto.some(x => x.t === 'TPU Preto E4'), preto.map(x => x.grupo + ':' + x.t + ':' + x.a.map(y => y[0]).join('/')));
    const v = iniProcurar('vender gnomo 2')[0];
    if (v) v.a[0][1]();
    const fv = $('#modal form'), venda = fv ? [titulo35(), $('[data-col=produtoId]', fv).value, $('[data-col=qtd]', fv).value] : null;
    fechar35();
    ok('Buscar ou fazer: "vender gnomo 2" abre a venda já preenchida (o produto e 2 peças)', !!v && v.t === 'Gnomo E4' && v.a[0][0] === 'Vender 2' && !!venda && venda.join('|') === 'Novo pedido|e4-gnomo|2', { v: v && [v.t, v.a.map(x => x[0])], venda });
    const tpu = iniProcurar('tpu')[0], cli = iniProcurar('marina')[0], rel = iniProcurar('relat')[0], ordem = iniProcurar('chaveiro').find(x => x.grupo === 'Ordens na fila'), cx = iniProcurar('caixa')[0], acertar = iniProcurar('acertar cinza')[0];
    ok('Buscar ou fazer: "tpu" mostra quanto tem sem nenhum clique; acha cliente, produto, ordem, conta e tela', !!tpu && tpu.t === 'TPU Preto E4' && /560 g/.test(tpu.s) && !!cli && cli.grupo === 'Clientes' && cli.t === 'Marina E4' &&
      cli.a.map(x => x[0]).join() === 'Histórico,Vender,Editar' && !!rel && rel.t === 'Relatórios' && rel.grupo === 'Ir para' && !!ordem && /Chaveiro E4/.test(ordem.t) && ordem.a.map(x => x[0]).includes('Editar') &&
      !!cx && cx.t === 'Caixa E4' && cx.a.map(x => x[0]).join() === 'Repor,Acertar,Editar' && !!acertar && acertar.a[0][0] === 'Acertar', { tpu, cli: cli && [cli.grupo, cli.t], rel: rel && rel.t, ordem: ordem && ordem.t, cx: cx && cx.t, acertar: acertar && acertar.a.map(x => x[0]) });
    const antes = banco35(), gravou = [];
    for (const termo of ['preto', 'tpu', 'gnomo', 'vender gnomo 2', 'produzir bola', 'marina', 'caixa', 'acertar cinza', 'chaveiro', 'relat', 'nova ordem', 'gasto', 'feito', 'pagar', 'comprar']) {
      const lista = iniProcurar(termo);
      for (let i = 0; i < lista.length; i++) for (let k = 0; k < lista[i].a.length; k++) {
        const [rotulo, fn] = lista[i].a[k];
        if (rotulo === 'PDF' || lista[i].t === 'Copiar lista de compras') continue;
        try { fn(); } catch (e) { gravou.push(termo + ' ' + rotulo + ': erro ' + e.message); }
        await pausa(20);
        if (temPendencias() || banco35() !== antes) gravou.push(termo + ' → ' + lista[i].t + ' → ' + rotulo);
        fechar35(); if (paginaAtual() !== 'painel') await tela35('painel');
      }
    }
    ok('Buscar ou fazer: nunca grava nada sozinho (procurar e abrir cada resultado só abre as janelas e telas de sempre)', !gravou.length && banco35() === antes, gravou.slice(0, 6));
    await tela35('painel');
    const tecla = (alvo, k, ctrl) => alvo.dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: !!ctrl, bubbles: true, cancelable: true }));
    tecla(document.body, 'k', true); const ctrlK = !!$('#modal.open #iniQ'); fechar35();
    tecla(document.body, '/'); const barra = !!$('#modal.open #iniQ'); fechar35();
    await tela35('produtos'); const campo = $('#cadBuscaProd'); campo.focus(); tecla(campo, 'k', true); tecla(campo, '/'); const noCampo = !$('#modal.open');
    await tela35('painel'); comNovaVenda('e4-gnomo'); tecla(document.body, 'k', true); tecla(document.body, '/'); const comJanela = titulo35() === 'Novo pedido' && !$('#iniQ'); fechar35();
    ok('Buscar ou fazer: Ctrl K e / abrem; não atrapalham quem digita num campo nem uma janela aberta', ctrlK && barra && noCampo && comJanela, { ctrlK, barra, noCampo, comJanela });
  });
  await tenta(['a parte da tela onde foi o toque não pula: se o que fica acima dela cresce ou diminui no redesenho, ela fica no mesmo lugar'], async () => {
    await tela35('painel'); window.scrollTo(0, 0); await pausa(50);
    const topo = () => Math.round($('#op-material').getBoundingClientRect().top), orig = VIEWS.painel, t0 = topo();
    toqueNaTela = { id: 'op-material', t: Date.now() };
    VIEWS.painel = () => '<div style="height:120px"></div>' + orig();          // o que fica acima da lista cresce
    render(); const cresceu = [topo(), window.scrollY];
    VIEWS.painel = orig; toqueNaTela = { id: 'op-material', t: Date.now() };
    render(); const voltou = [topo(), window.scrollY];
    window.scrollTo(0, 0); await pausa(50);
    const t1 = topo();
    toqueNaTela = { id: '', t: 0 };
    VIEWS.painel = () => '<div style="height:90px"></div>' + orig(); render();   // sem toque recente: nada muda de lugar de propósito
    const t2 = topo();
    VIEWS.painel = orig; toqueNaTela = { id: 'op-material', t: Date.now() }; render();   // diminui no alto da página: a lista ganha folga
    const encolheu = [topo(), (folgaTela || {}).px || 0];
    await tela35('vendas'); await tela35('painel'); window.scrollTo(0, 0);
    ok('a parte da tela onde foi o toque não pula: se o que fica acima dela cresce ou diminui no redesenho, ela fica no mesmo lugar', cresceu[0] === t0 && cresceu[1] === 120 && voltou[0] === t0 && voltou[1] === 0 &&
      t2 === t1 + 90 && encolheu[0] === t2 && encolheu[1] === 90 && !folgaTela, { t0, cresceu, voltou, t1, t2, encolheu });
  });
  await tenta(['celular: o cartão do que está bem fica fechado (ok e vai acabar, sem pedido; o que falta, acabou, está acabando ou foi pedido fica aberto), o aberto continua aberto ao redesenhar e no computador tocar na linha não faz nada',
    'a busca de Filamentos já vale no desenho (a linha que não bate vem escondida) e buscar ou abrir um cartão guarda o lugar novo dos botões (a espera de 1 s é só para o que o outro aparelho mudou)'], async () => {
    cadAbertos.clear(); await tela35('filamentos');
    const linhas = () => $$('#cad-tab-fil tbody tr[data-id]');
    const certo = linhas().map(tr => { const x = situacaoMaterial('fil', byId('filamentos', tr.dataset.id)), f = (x.nivel === 'ok' || x.nivel === 'vai') && !x.pedido;
      return tr.classList.contains('cad-fecha') === f && !!tr.getAttribute('onclick') === f ? '' : tr.dataset.id + ':' + x.nivel; }).filter(Boolean);
    const tipos = new Set(linhas().map(tr => tr.classList.contains('cad-fecha')));
    const tr0 = linhas().find(tr => tr.classList.contains('cad-fecha')), k = tr0 ? tr0.dataset.k : '';
    if (tr0) cadAbrirCartao({ target: tr0 }, tr0);
    const noPc = !!tr0 && !tr0.classList.contains('aberta') && !cadAbertos.has(k);                   // esta página tem a largura do computador
    cadAbertos.add(k); render();
    const aberto = !!$(`#cad-tab-fil tr[data-k="${k}"].aberta`);
    await tela35('painel'); await tela35('filamentos');
    const saiu = !$(`#cad-tab-fil tr[data-k="${k}"].aberta`) && !cadAbertos.size;                    // ao trocar de tela, fecha de novo
    ok('celular: o cartão do que está bem fica fechado (ok e vai acabar, sem pedido; o que falta, acabou, está acabando ou foi pedido fica aberto), o aberto continua aberto ao redesenhar e no computador tocar na linha não faz nada',
      !certo.length && tipos.size === 2 && noPc && aberto && saiu, { certo, tipos: [...tipos], noPc, aberto, saiu });
    cadFiltroEstoque.fil.busca = 'preto';
    const html = dom35(VIEWS.filamentos()), vis = [...html.querySelectorAll('#cad-tab-fil tbody tr[data-id]')].filter(tr => !tr.hasAttribute('hidden')).map(tr => tr.dataset.id).sort().join();
    const esperado = S.filamentos.filter(f => cadNorm(f.nome + ' ' + (f.tipo || '')).includes('preto')).map(f => f.id).sort().join();
    cadFiltroEstoque.fil.busca = '';
    await tela35('filamentos');
    cadBuscarEstoque('fil', 'branco');
    const lugar = () => JSON.stringify([...opBotoesAntes].sort()), agora = JSON.stringify([...opLugaresDosBotoes()].sort());
    const guardou = lugar() === agora && $$('#cad-tab-fil tbody tr[data-id]').some(tr => tr.hidden);
    cadBuscarEstoque('fil', '');
    ok('a busca de Filamentos já vale no desenho (a linha que não bate vem escondida) e buscar ou abrir um cartão guarda o lugar novo dos botões (a espera de 1 s é só para o que o outro aparelho mudou)',
      !!esperado && vis === esperado && guardou, { vis, esperado, guardou });
    cadAbertos.clear(); await tela35('painel');
  });
  await tenta(['no computador, a coluna do nome da fila, de Filamentos e de Insumos não tem botão (o aviso nasce em cima dela; Editar fica no ícone ou no ⋯) e, com as faixas empilhadas (861 a 1180 px), Produzir vem antes da manutenção'], async () => {
    await tela35('producao');
    const fila = $$('#op-fila tbody td.op-c-nome'), fil = $$('td.cad-c-nome', dom35(VIEWS.filamentos())), ins = $$('td.cad-c-nome', dom35(VIEWS.insumos()));
    const comBotao = [...fila, ...fil, ...ins].filter(td => td.querySelector('button, a')).map(td => txt35(td).slice(0, 30));
    const regra = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules]; } catch (e) { return []; } })
      .some(r => r.media && /min-width: 861px/.test(r.media.mediaText) && /max-width: 1180px/.test(r.media.mediaText) && /#op-sug\s*\{\s*order:\s*-1/.test(r.cssText));
    ok('no computador, a coluna do nome da fila, de Filamentos e de Insumos não tem botão (o aviso nasce em cima dela; Editar fica no ícone ou no ⋯) e, com as faixas empilhadas (861 a 1180 px), Produzir vem antes da manutenção',
      fila.length > 0 && fil.length > 0 && ins.length > 0 && !comBotao.length && regra, { fila: fila.length, fil: fil.length, ins: ins.length, comBotao, regra });
    await tela35('painel');
  });
  chaves35.forEach(k => localStorage.removeItem(k));
  guardadas35.forEach(([k, v]) => { if (v !== null) localStorage.setItem(k, v); });
  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 35b. versão 20, correções da revisão da etapa 4 (cada verificação falha no código de antes delas). Banco limpo; o "outro PC"
  // grava no banco local da demonstração e a mudança chega aqui como pelo canal ao vivo (aplicarRemoto: o registro muda no lugar, como
  // no aparelho de verdade). As escolhas deste aparelho voltam ao que eram no fim.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  const guardadas35b = chaves35.map(k => [k, localStorage.getItem(k)]);
  localStorage.removeItem(DEMO_KEY); chaves35.forEach(k => localStorage.removeItem(k));
  await carregarTudo(); await tela35('painel'); limparAvisos();
  window.confirm = () => true;
  let n35b = 900;
  const chegar35b = (c, i) => {
    const e = DBDemo._ler(), l = e.linhas[c + '/' + i];
    if (l) aplicarRemoto({ tipo: 'UPSERT', colecao: c, id: i, dados: l.d, versao: l.v, atualizado_em: l.e });
    else aplicarRemoto({ tipo: 'DELETE', colecao: c, id: i, versao: (e.apagados[c + '/' + i] || {}).v });
  };
  const doOutro35b = ops => { outroPC([{ n: ++n35b, ops }]); ops.forEach(op => chegar35b(op.c, op.i)); };
  const janela35b = () => txt35($('#modal.open .modal-head h3'));
  const resTxt35b = () => (($('#iniR .ini-res .ini-t') || {}).innerText || '').replace(/\s+/g, ' ').trim();
  put('fornecedores', { id: 'e5-fo', nome: 'Voolt E5', contato: '', obs: '' });
  const fil35b = (id, nome, estoqueG, extra = {}) => put('filamentos', { id, nome, tipo: 'PLA', cor: '#333333', precoKg: 100, estoqueG, ...extra });
  fil35b('e5-preto', 'PLA Preto E5', 150, { pedidoEm: ha(30), pedidoPor: 'Bia', pedidoN: 4 }); fil35b('e5-abs', 'ABS Azul E5', 700, { precoKg: 90 });
  fil35b('e5-verm', 'PLA Vermelho E5', 60); fil35b('e5-tpu', 'TPU Preto E5', 560); fil35b('e5-cinza', 'PLA Cinza E5', 900); fil35b('e5-sai', 'PLA Some E5', 800);
  put('insumos', { id: 'e5-cx', nome: 'Caixa E5', unidade: 'un', custo: 2, estoque: 7, minimo: 15, pedidoEm: ha(30), pedidoPor: 'Bia', pedidoN: 5 });
  put('compras', { id: 'e5-c1', data: addDias(hoje(), -9), filamentoId: 'e5-abs', fornecedorId: 'e5-fo', pesoG: 500, valor: 45, precoKg: 90, obs: '', criadoEm: ha(13000) });
  put('compras', { id: 'e5-c2', data: addDias(hoje(), -9), filamentoId: 'e5-preto', fornecedorId: 'e5-fo', pesoG: 1000, valor: 100, precoKg: 100, obs: '', criadoEm: ha(13000) });
  const prod35b = (id, nome, estoque, estoqueMinimo = 0) => put('produtos', { id, nome, estoque, estoqueMinimo, materiais: [{ filamentoId: 'e5-cinza', pesoG: 20 }], insumos: [], horas: 1, maoObra: [], precos: { direta: 30 } });
  prod35b('e5-vaso', 'Vaso 15 cm E5', 20); prod35b('e5-gnomo', 'Gnomo E5', 12); prod35b('e5-bola', 'Bola de Natal personalizada E5', 0, 12);
  ['e5-o1', 'e5-o2', 'e5-o3', 'e5-o4'].forEach((id, i) => put('ordens', { id, produtoId: 'e5-gnomo', qtd: i + 1, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(300), ordem: 201 + i }));
  await pausa(300); await assenta35();
  await tenta(['Buscar ou fazer: o Chegou leva a marca que o resultado mostrava (filamento): o outro aparelho registrou a chegada com a janela aberta, e a compra pergunta antes (nada entra em dobro)',
    'Buscar ou fazer: o Chegou leva a marca que o resultado mostrava (insumo): o outro aparelho repôs com a janela aberta, e a reposição pergunta antes (nada entra em dobro)'], async () => {
    await tela35('painel');
    const usar = async (termo, nome, chegada) => {
      iniBuscar(termo);
      const i = iniLista.findIndex(x => x.t === nome), k = i >= 0 ? iniLista[i].a.findIndex(a => a[0] === 'Chegou') : -1;
      chegada();                                      // a chegada do outro aparelho entra aqui; a janela continua com o resultado de antes
      const antes = bancoTexto();
      if (k >= 0) iniUsar(i, k);
      await pausa(80);
      const r = { k, janela: janela35b(), pergunta: (pergunta33() || {}).texto || '', igual: bancoTexto() === antes };
      fechar35(); await pausa(250); fechar35();
      return r;
    };
    const fil = await usar('preto e5', 'PLA Preto E5', () => doOutro35b([
      { c: 'compras', i: 'e5-cB', t: 'novo', d: { data: hoje(), filamentoId: 'e5-preto', fornecedorId: 'e5-fo', pesoG: 1000, valor: 100, precoKg: 100, obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: 'e5-preto', t: 'mudar', p: [{ a: { estoqueG: 1000 }, x: ['pedidoEm', 'pedidoPor', 'pedidoN'] }] }]));
    ok('Buscar ou fazer: o Chegou leva a marca que o resultado mostrava (filamento): o outro aparelho registrou a chegada com a janela aberta, e a compra pergunta antes (nada entra em dobro)',
      fil.k >= 0 && fil.janela === 'Confira a chegada' && /^Outro aparelho já registrou a chegada de PLA Preto E5/.test(fil.pergunta) && fil.igual, fil);
    const ins = await usar('caixa e5', 'Caixa E5', () => doOutro35b([
      { c: 'lancamentos', i: 'e5-lB', t: 'novo', d: { data: hoje(), tipo: 'gasto', categoria: 'Insumos', descricao: 'Reposição: Caixa E5 (50 un)', valor: 100, fixo: false, criadoEm: agoraISO(), insumoId: 'e5-cx', qtd: 50, custoAntes: 2 } },
      { c: 'insumos', i: 'e5-cx', t: 'mudar', p: [{ a: { estoque: 50 }, x: ['pedidoEm', 'pedidoPor', 'pedidoN'] }] }]));
    ok('Buscar ou fazer: o Chegou leva a marca que o resultado mostrava (insumo): o outro aparelho repôs com a janela aberta, e a reposição pergunta antes (nada entra em dobro)',
      ins.k >= 0 && ins.janela === 'Confira a chegada' && /^Outro aparelho já registrou a chegada de Caixa E5/.test(ins.pergunta) && ins.igual, ins);
  });
  await tenta(['Buscar ou fazer: Comprei de um rolo que o outro aparelho excluiu com a janela aberta avisa e não abre a compra de outro rolo'], async () => {
    await tela35('painel'); limparAvisos();
    iniBuscar('some e5');
    const i = iniLista.findIndex(x => x.t === 'PLA Some E5'), k = i >= 0 ? iniLista[i].a.findIndex(a => a[0] === 'Comprei') : -1;
    doOutro35b([{ c: 'filamentos', i: 'e5-sai', t: 'apagar' }]);          // o outro aparelho exclui o rolo; a janela continua aberta
    const antes = bancoTexto();
    if (k >= 0) iniUsar(i, k);
    await pausa(80);
    const r = { i, k, janela: janela35b(), compra: !!$('#modal form [name=filamentoId]'), aviso: $$('#toasts .toast').map(txt35).find(t => /PLA Some E5 não existe mais/.test(t)) || '', igual: bancoTexto() === antes };
    fechar35(); limparAvisos();
    ok('Buscar ou fazer: Comprei de um rolo que o outro aparelho excluiu com a janela aberta avisa e não abre a compra de outro rolo', i >= 0 && k >= 0 && !r.compra && r.janela === 'Buscar ou fazer' && !!r.aviso && r.igual, r);
  });
  await tenta(['Buscar ou fazer: com a janela aberta, o que chega do outro aparelho refaz os resultados (quanto tem agora; Chegou com a marca nova) e os botões deles esperam 1 s'], async () => {
    await tela35('painel');
    iniBuscar('tpu e5');
    const antes = resTxt35b();
    doOutro35b([{ c: 'filamentos', i: 'e5-tpu', t: 'mudar', p: [{ a: { estoqueG: 1000 }, s: { pedidoEm: agoraISO(), pedidoPor: 'Bia', pedidoN: 9 } }] }]);
    await pausa(450);
    const depois = resTxt35b(), bts = $$('#iniR .ini-res .ini-acoes .btn').slice(0, 3).map(txt35).join(','), espera = $('#iniR').classList.contains('ini-espera');
    const pe = $('#iniR .ini-acoes .btn') ? getComputedStyle($('#iniR .ini-acoes .btn')).pointerEvents : '';
    await pausa(1100);
    const solta = !$('#iniR').classList.contains('ini-espera');
    fechar35();
    ok('Buscar ou fazer: com a janela aberta, o que chega do outro aparelho refaz os resultados (quanto tem agora; Chegou com a marca nova) e os botões deles esperam 1 s',
      /^TPU Preto E5 560 g/.test(antes) && /^TPU Preto E5 1,56 kg/.test(depois) && bts === 'Chegou,Acertar,Editar' && espera && pe === 'none' && solta, { antes, depois, bts, espera, pe, solta });
  });
  await tenta(['Buscar ou fazer: o número que faz parte do nome do produto não vira a quantidade ("vaso 15 cm": Vender, que abre com 1 peça; "vender vaso 15 cm 2": Vender 2)'], async () => {
    const acoes = termo => { const x = iniProcurar(termo).find(y => y.t === 'Vaso 15 cm E5'); return x ? x.a.map(a => a[0]).join(',') : ''; };
    const r = { a: acoes('vaso 15 cm'), b: acoes('vaso 15'), c: acoes('vender vaso 15 cm 2'), d: acoes('produzir vaso 15 4'), e: acoes('vaso 3') };
    const v = iniProcurar('vaso 15 cm').find(y => y.t === 'Vaso 15 cm E5'), vender = v && v.a.find(a => a[0] === 'Vender');
    if (vender) vender[1]();
    const qtd = $('#modal [data-col=qtd]') ? $('#modal [data-col=qtd]').value : '';
    fechar35();
    ok('Buscar ou fazer: o número que faz parte do nome do produto não vira a quantidade ("vaso 15 cm": Vender, que abre com 1 peça; "vender vaso 15 cm 2": Vender 2)',
      r.a === 'Vender,Produzir,Acertar,Editar' && r.b === r.a && r.c === 'Vender 2,Produzir 2,Acertar,Editar' && r.d === 'Produzir 4,Vender 4,Acertar,Editar' && r.e === 'Vender 3,Produzir 3,Acertar,Editar' && qtd === '1', { r, qtd });
  });
  await tenta(['Buscar ou fazer: o plural acha como o singular ("vendi 2 gnomos" traz a venda do Gnomo com 2; "caixas" e "bolas de natal" também acham)'], async () => {
    const g = iniProcurar('vendi 2 gnomos').find(y => y.t === 'Gnomo E5'), c = iniProcurar('caixas e5').find(y => y.t === 'Caixa E5'), b = iniProcurar('bolas de natal').find(y => /^Bola de Natal/.test(y.t));
    ok('Buscar ou fazer: o plural acha como o singular ("vendi 2 gnomos" traz a venda do Gnomo com 2; "caixas" e "bolas de natal" também acham)', !!g && g.a[0][0] === 'Vender 2' && !!c && !!b, { g: g && g.a.map(a => a[0]), c: !!c, b: !!b });
  });
  await tenta(['Produção: o "+N" da faixa Produzir diz o nome inteiro do produto ao parar o mouse (na faixa estreita o nome aparece cortado)'], async () => {
    const b = dom35(opFaixaSugestoes(sugestoesProducao())).querySelector('button[data-id="e5-bola"]');
    ok('Produção: o "+N" da faixa Produzir diz o nome inteiro do produto ao parar o mouse (na faixa estreita o nome aparece cortado)', !!b && /^Criar ordem: 12× Bola de Natal personalizada E5\./.test(b.title), b && b.title);
  });
  await tenta(['Registrar compra sem filamento escolhido: a lista começa em "escolha o filamento" (obrigatória, sem marcar o primeiro do alfabeto), e escolher qualquer um, até o primeiro, preenche a janela com a última compra dele'], async () => {
    // desde a versão 21, a janela de vários itens: nada vem marcado (nem o primeiro do alfabeto) e Registrar não vale sem escolher
    cadNovaCompra();
    const f = $('#modal form'), antes = { marcados: $$('#modal .cad-n-mat.on').length, linhas: $$('#modal .cad-n-it').length, bloqueado: !!($('button[type=submit]', f) || {}).disabled };
    const primeiro = cadPorNome(S.filamentos)[0].id;
    cadNotaMarcar('fil', primeiro);
    const it = (cadNotaEst && cadNotaEst.itens[0]) || {}, depois = { id: it.id, peso: it.q, valor: ($('#modal #cadNV0') || {}).value, forn: cadNotaEst && cadNotaEst.forn };
    fechar35();
    ok('Registrar compra sem filamento escolhido: a lista começa em "escolha o filamento" (obrigatória, sem marcar o primeiro do alfabeto), e escolher qualquer um, até o primeiro, preenche a janela com a última compra dele',
      antes.marcados === 0 && antes.linhas === 0 && antes.bloqueado && depois.id === 'e5-abs' && depois.peso === 500 && depois.valor === '45,00' && depois.forn === 'e5-fo', { antes, depois });
  });
  await tenta(['Peças prontas: com a busca valendo, a linha Total sai (ela somava também as peças escondidas pela busca)'], async () => {
    await tela35('vendas');
    const total = () => { const tr = $('#cad-tab-prod tbody tr.total'); return tr ? !tr.hidden : null; };
    const antes = total();
    cadBuscarEstoque('prod', 'gnomo');
    const busca = [total(), $$('#cad-tab-prod tbody tr[data-busca]').filter(tr => !tr.hidden).map(tr => tr.dataset.id).join()];
    render(); await pausa(60);
    const redesenho = total();
    cadBuscarEstoque('prod', ''); const volta = total();
    await tela35('painel');
    ok('Peças prontas: com a busca valendo, a linha Total sai (ela somava também as peças escondidas pela busca)', antes === true && busca[0] === false && busca[1] === 'e5-gnomo' && redesenho === false && volta === true, { antes, busca, redesenho, volta });
  });
  await tenta(['Produção: o Iniciar da fila espera 1 s quando o outro aparelho mudou a fila, como os outros botões da linha (e depois volta a valer)'], async () => {
    await tela35('producao');
    await pausa(1000);                                                // longe da última gravação daqui
    const ini = () => $$('#op-fila tbody tr').map(tr => [tr.dataset.ordem, [...tr.querySelectorAll('.rowbtns button')].find(b => txt35(b) === 'Iniciar')]);
    const classe = ini().every(([, b]) => !!b && b.classList.contains('op-acao'));
    doOutro35b([{ c: 'ordens', i: 'e5-o4', t: 'mudar', p: [{ s: { ordem: 100 } }] }]);   // o outro aparelho passa a 4ª para a frente
    await pausa(450);
    const agora = ini(), espera = agora.map(([id, b]) => id + ':' + !!(b && b.classList.contains('op-espera'))), pe = agora[2] && agora[2][1] ? getComputedStyle(agora[2][1]).pointerEvents : '';
    await pausa(900);
    const depois = ini().every(([, b]) => !!b && !b.classList.contains('op-espera'));
    ok('Produção: o Iniciar da fila espera 1 s quando o outro aparelho mudou a fila, como os outros botões da linha (e depois volta a valer)',
      classe && agora.map(x => x[0]).join() === 'e5-o4,e5-o1,e5-o2,e5-o3' && espera.every(t => t.endsWith(':true')) && pe === 'none' && depois, { classe, espera, pe, depois });
    await tela35('painel');
  });
  await tenta(['Filamentos, Insumos e Peças prontas: o número do estoque (que abre o Acertar no celular) espera 1 s quando o outro aparelho mudou a lista, como o botão Acertar (op-acao)'], async () => {
    const r = Object.fromEntries([['fil', VIEWS.filamentos()], ['ins', VIEWS.insumos()], ['prod', VIEWS.vendas()]].map(([t, h]) => { const bs = $$('button.cad-num', dom35(h)); return [t, bs.length > 0 && bs.every(b => b.classList.contains('op-acao'))]; }));
    ok('Filamentos, Insumos e Peças prontas: o número do estoque (que abre o Acertar no celular) espera 1 s quando o outro aparelho mudou a lista, como o botão Acertar (op-acao)', Object.values(r).every(Boolean), r);
  });
  await tenta(['Trocar (Qual vem agora?): a ordem que o outro aparelho excluiu ou iniciou com a janela aberta avisa que a fila não mudou'], async () => {
    await tela35('painel'); limparAvisos();
    const escolher = async (id, op) => {
      opEscolherOutra();
      const tinha = !!$(`#modal .op-esc[data-id="${id}"]`);
      doOutro35b([op]);
      await pausa(30);
      opEscolher(id);
      await pausa(200);
      const r = { tinha, aviso: $$('#toasts .toast').map(txt35).find(t => /A fila não mudou/.test(t)) || '', janela: !!$('#modal.open') };
      fechar35(); limparAvisos();
      return r;
    };
    const exc = await escolher('e5-o4', { c: 'ordens', i: 'e5-o4', t: 'apagar' });
    const ini = await escolher('e5-o3', { c: 'ordens', i: 'e5-o3', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] });
    ok('Trocar (Qual vem agora?): a ordem que o outro aparelho excluiu ou iniciou com a janela aberta avisa que a fila não mudou', exc.tinha && /^A ordem escolhida foi excluída no outro aparelho\. A fila não mudou\./.test(exc.aviso) &&
      ini.tinha && /^3× Gnomo E5 começou a imprimir no outro aparelho\. A fila não mudou\./.test(ini.aviso) && !exc.janela && !ini.janela, { exc, ini });
  });
  await tenta(['Filamentos (pelo que acaba primeiro): a linha do Comprei registrado aqui fica no mesmo lugar até trocar de tela (o clique seguinte no mesmo lugar não abre outro rolo); ao voltar, vale a ordem nova'], async () => {
    await tela35('filamentos');
    const ids = () => $$('#cad-tab-fil tbody tr[data-id]').map(tr => tr.dataset.id);
    const antes = ids(), i = antes.indexOf('e5-verm');
    $$('#cad-tab-fil tbody tr[data-id="e5-verm"] .rowbtns button').find(b => txt35(b) === 'Comprei').click(); await pausa(80);
    const f = $('#modal form');
    campoDoForm(f, 'valor').value = '100'; campoDoForm(f, 'valor').dispatchEvent(new Event('input', { bubbles: true }));
    f.requestSubmit(); await pausa(300); await assenta35();
    const depois = ids(), est = byId('filamentos', 'e5-verm').estoqueG, tr = $$('#cad-tab-fil tbody tr[data-id]')[i];
    const noLugar = !!tr && tr.dataset.id === 'e5-verm' && /1,06 kg/.test(txt35(tr.querySelector('.cad-c-est')));
    await tela35('painel'); await tela35('filamentos');
    const volta = ids();
    ok('Filamentos (pelo que acaba primeiro): a linha do Comprei registrado aqui fica no mesmo lugar até trocar de tela (o clique seguinte no mesmo lugar não abre outro rolo); ao voltar, vale a ordem nova',
      i === 0 && depois.join() === antes.join() && est === 1060 && noLugar && volta.indexOf('e5-verm') > 0 && volta.join() === materiaisParaComprar().todos.filter(m => m.t === 'fil').map(m => m.id).join(), { antes, depois, est, noLugar, volta });
    await tela35('painel');
  });
  await tenta(['a folga da parte tocada soma ao espaço de sempre (a fila fica no mesmo lugar, mesmo com a margem do CSS) e, no instante do toque, o que volta a crescer em cima sem toque novo (o Desfazer, o outro aparelho) come a folga em vez de empurrar a parte',
    'a folga da parte tocada sai sozinha logo depois (num redesenho): nada fica desalinhado nem vai descendo a cada mudança do outro aparelho'], async () => {
    await tela35('producao'); window.scrollTo(0, 0); await pausa(1000);
    const topo = () => Math.round($('#op-fila').getBoundingClientRect().top), t0 = topo(), cod = codigoSugestao('e5-bola');
    const criar = () => doOutro35b([{ c: 'ordens', i: cod, t: 'novo', d: { produtoId: 'e5-bola', qtd: 12, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: 300 } }]);
    const tirar = () => doOutro35b([{ c: 'ordens', i: cod, t: 'apagar' }]);
    toqueNaTela = { id: 'op-fila', t: Date.now() };                    // o toque no título da fila
    criar(); await pausa(450);                                          // a faixa Produzir some lá em cima (o outro aparelho criou a ordem)
    const t1 = topo(), folga1 = (folgaTela || {}).px || 0;
    toqueNaTela = { id: '', t: 0 };
    tirar(); await pausa(450);                                          // a faixa volta sem toque novo, ainda no instante do toque
    const t2 = topo(), folga2 = folgaTela ? folgaTela.px : 0;
    ok('a folga da parte tocada soma ao espaço de sempre (a fila fica no mesmo lugar, mesmo com a margem do CSS) e, no instante do toque, o que volta a crescer em cima sem toque novo (o Desfazer, o outro aparelho) come a folga em vez de empurrar a parte',
      t1 === t0 && folga1 > 0 && t2 === t0 && !folga2, { t0, t1, folga1, t2, folga2 });
    toqueNaTela = { id: 'op-fila', t: Date.now() };
    criar(); await pausa(450);
    const t3 = topo();
    toqueNaTela = { id: '', t: 0 };
    await pausa(2600);                                                  // passou o instante do toque
    const t4 = topo(), margem = $('#op-fila').style.marginTop, solta = !folgaTela;
    tirar(); await pausa(450);
    const t5 = topo();
    ok('a folga da parte tocada sai sozinha logo depois (num redesenho): nada fica desalinhado nem vai descendo a cada mudança do outro aparelho', t3 === t0 && solta && !margem && t4 < t0 && t5 === t0, { t0, t3, t4, margem, solta, t5 });
    await tela35('painel');
  });
  chaves35.forEach(k => localStorage.removeItem(k));
  guardadas35b.forEach(([k, v]) => { if (v !== null) localStorage.setItem(k, v); });
  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 36. versão 21, etapa 5: janelas que pedem menos. Uma parte pronta ou com defeito (uma gravação só, que confere a versão da ordem: as
  // boas no estoque, as com defeito em Falhas, o que falta na mesma ordem, com Desfazer); Registrar compra com vários itens, frete
  // repartido e Boleto (a conta a pagar na mesma gravação; o preço médio igual ao da versão 20 em 300 notas sorteadas; a mesma nota nos
  // dois aparelhos entra uma vez); o filamento novo já com a primeira compra (uma gravação só); a Nova ordem que ajuda a decidir
  // (produtos em botões, atalhos, quando fica pronta, o material contando a fila, Passar na frente) e as manutenções registradas juntas.
  // Banco limpo; o "outro PC" grava no banco local da demonstração (outroPC) e, quando a mudança "chega" aqui, entra como pelo canal ao
  // vivo (chegar35b). seqGrupo conta as gravações (grupos) que uma ação fez.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY);
  await carregarTudo(); await tela35('painel'); limparAvisos();
  // a fila de sempre, pela posição (desde a versão 26 com a fila pela data de entrega desligada; a fila pela data fica na seção 40)
  S.config.filaPelaEntrega = false; saveMeta('config');
  window.confirm = () => true;
  let n36 = 1300;
  const doOutro36 = (ops, chega = true) => { outroPC([{ n: ++n36, ops }]); if (chega) ops.forEach(op => chegar35b(op.c, op.i)); };
  const enviar36 = async () => { $('#modal form').requestSubmit(); await pausa(80); await assenta35(); await pausa(120); };
  const campo36 = (k, v) => { const el = campoDoForm($('#modal form'), k); el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  // o frete repartido como no exemplo (pelo valor de cada linha; sem valor nenhum, em partes iguais), com os centavos que sobram (ou
  // passam) do arredondamento na linha de maior valor, desempatada pela chave (o código do material), nunca numa linha sem valor e sem
  // deixar linha negativa: desde a correção da revisão, a mesma nota dá o mesmo valor em cada item em qualquer ordem das linhas
  const repartido36 = (vals, frete, chaves = []) => {
    if (!frete) return vals.map(v => arred(v, 2));
    const t = [...vals].sort((a, b) => a - b).reduce((a, b) => a + b, 0), c = vals.map(v => Math.round(arred(t > 0 ? frete * v / t : frete / vals.length, 2) * 100));
    const ch = k => String(chaves[k] ?? ''), quem = vals.map((v, k) => k).filter(k => !(t > 0) || vals[k] > 0).sort((a, b) => (vals[b] - vals[a]) || (ch(a) < ch(b) ? -1 : ch(a) > ch(b) ? 1 : 0) || a - b);
    let s = Math.round(frete * 100) - c.reduce((a, b) => a + b, 0);
    if (s > 0) c[quem[0]] += s;
    while (s < 0) { let tirou = false; for (const k of quem) if (s < 0 && c[k] > 0) { c[k]--; s++; tirou = true; } if (!tirou) break; }
    return vals.map((v, k) => arred(v + c[k] / 100, 2));
  };
  put('fornecedores', { id: 'e6-fo', nome: 'Voolt E6', contato: '', obs: '' }); put('fornecedores', { id: 'e6-fo2', nome: '3D Lab E6', contato: '', obs: '' });
  const fil36 = (id, nome, precoKg, estoqueG, extra = {}) => put('filamentos', { id, nome, tipo: 'PLA', cor: '#444444', precoKg, estoqueG, ...extra });
  fil36('e6-preto', 'PLA Preto E6', 104, 165); fil36('e6-branco', 'PLA Branco E6', 98, 1840); fil36('e6-verde', 'PLA Verde E6', 101, 1410);
  fil36('e6-dour', 'PLA Dourado E6', 139, 418, { pedidoEm: ha(60), pedidoPor: 'Ana', pedidoN: 9 }); fil36('e6-roxo', 'PLA Roxo E6', 120, 50);
  put('insumos', { id: 'e6-cx', nome: 'Caixa E6', unidade: 'un', custo: 2.1, estoque: 37, minimo: 15 });
  put('insumos', { id: 'e6-arg', nome: 'Argola E6', unidade: 'un', custo: 0.18, estoque: 140, minimo: 50 });
  const comp36 = (id, dias, f, fo, g, v) => put('compras', { id, data: addDias(hoje(), -dias), filamentoId: f, fornecedorId: fo, pesoG: g, valor: v, precoKg: v / (g / 1000), obs: '', criadoEm: ha(dias * 1440) });
  comp36('e6-c1', 21, 'e6-preto', 'e6-fo', 1000, 104.5); comp36('e6-c2', 16, 'e6-branco', 'e6-fo', 1000, 98); comp36('e6-c3', 40, 'e6-verde', 'e6-fo2', 1000, 101); comp36('e6-c4', 25, 'e6-dour', 'e6-fo2', 1000, 139);
  put('lancamentos', { id: 'e6-l1', data: addDias(hoje(), -12), tipo: 'gasto', categoria: 'Insumos', descricao: 'Reposição: Caixa E6 (50 un)', valor: 105, fixo: false, criadoEm: ha(12 * 1440), insumoId: 'e6-cx', qtd: 50, custoAntes: 2.1 });
  put('clientes', { id: 'e6-cli', nome: 'Padaria E6', telefone: '', email: '', cidade: '', obs: '' });
  const prod36 = (id, nome, estoque, estoqueMinimo, mats, ins, horas, extra = {}) => put('produtos', { id, nome, estoque, estoqueMinimo, materiais: mats.map(([filamentoId, pesoG]) => ({ filamentoId, pesoG })),
    insumos: ins.map(([insumoId, qtd]) => ({ insumoId, qtd })), horas, maoObra: [], precos: { direta: 30 }, ...extra });
  prod36('e6-chave', 'Chaveiro E6', 22, 0, [['e6-preto', 9], ['e6-branco', 3]], [['e6-arg', 1]], 0.6);
  prod36('e6-arv', 'Árvore E6', 3, 0, [['e6-verde', 95], ['e6-dour', 14]], [['e6-cx', 1]], 4.6);
  prod36('e6-noel', 'Noel E6', 9, 6, [['e6-branco', 26]], [], 4.1, { acabamento: true, etapasAcabamento: 'pintar' });
  prod36('e6-bola', 'Bola E6', 0, 12, [['e6-dour', 22]], [], 1.3);
  prod36('e6-lua', 'Lua E6', 2, 0, [['e6-roxo', 40]], [], 2);
  const ord36 = (id, produtoId, qtd, ordem, extra = {}) => put('ordens', { id, produtoId, qtd, status: 'fila', data: addDias(hoje(), -2), prazo: '', clienteId: '', obs: '', criadoEm: ha(120), ordem, ...extra });
  ord36('e6-o1', 'e6-chave', 20, 501, { status: 'imprimindo', inicio: ha(180), prazo: hoje(), clienteId: 'e6-cli', obs: 'logo da padaria' });
  ord36('e6-o2', 'e6-arv', 4, 502); ord36('e6-o3', 'e6-lua', 1, 503);
  for (let i = 1; i <= 3; i++) ord36('e6-h' + i, 'e6-noel', 2 + i, 0, { status: 'concluido', fim: addDias(hoje(), -i), consumo: [], custoUnit: 5 });
  put('manutItens', { id: 'e6-m1', nome: 'Limpar a mesa E6', intervaloH: 50, ultimaH: horimetro() - 57 });
  put('manutItens', { id: 'e6-m2', nome: 'Lubrificar E6', intervaloH: 200, ultimaH: horimetro() - 176 });
  put('manutItens', { id: 'e6-m3', nome: 'Correias E6', intervaloH: 300, ultimaH: horimetro() - 10 });
  await pausa(300); await assenta35();
  await tenta(['Uma parte: o botão fica na ordem que imprime (de mais de uma peça), entre o Concluir e o Falhou, e espera 1 s como os outros botões do bloco (op-acao)',
    'Uma parte: a janela abre com "Saíram boas" = todas (o cursor nela, no computador), "Com defeito" = 0 e o motivo escondido (sem defeito, nada de falha)',
    'Uma parte: o + de "Com defeito" tira uma das boas e mostra o motivo em botões, como no Falhou, com "Outro" já marcado'], async () => {
    await tela35('producao');
    const sec = $('#op-imp .op-sec'), bts = sec ? $$('button', sec) : [], rot = bts.map(txt35), parte = bts.find(b => txt35(b) === 'Uma parte');
    ok('Uma parte: o botão fica na ordem que imprime (de mais de uma peça), entre o Concluir e o Falhou, e espera 1 s como os outros botões do bloco (op-acao)',
      !!parte && rot.join('|') === 'Só concluir|Uma parte|Falhou' && parte.classList.contains('op-acao') && parte.getAttribute('onclick') === 'opUmaParte(this.dataset.id)' && parte.dataset.id === 'e6-o1', rot);
    opUmaParte('e6-o1');
    const f = $('#modal form'), boas = campoDoForm(f, 'boas'), ruins = campoDoForm(f, 'ruins'), mot = $('#op-parte-motivo', f);
    ok('Uma parte: a janela abre com "Saíram boas" = todas (o cursor nela, no computador), "Com defeito" = 0 e o motivo escondido (sem defeito, nada de falha)',
      titulo35() === 'Uma parte: 20× Chaveiro E6' && boas.value === '20' && ruins.value === '0' && !!mot && mot.hidden && document.activeElement === boas && boas.selectionEnd === 2,
      { t: titulo35(), boas: boas.value, ruins: ruins.value, ativo: document.activeElement && document.activeElement.name });
    opPartePasso('ruins', 1);
    const on = $$('.op-chip.on', mot).map(txt35);
    ok('Uma parte: o + de "Com defeito" tira uma das boas e mostra o motivo em botões, como no Falhou, com "Outro" já marcado',
      boas.value === '19' && ruins.value === '1' && !mot.hidden && $$('.op-chip', mot).length === opMotivos.length && on.join() === 'Outro' && campoDoForm(f, 'motivo').value === 'Outro', { boas: boas.value, ruins: ruins.value, on });
  });
  await tenta(['Uma parte: 5 de 20 prontas, numa gravação só: 5 peças no estoque (o material só delas, com a argola), e 15 continuam imprimindo na mesma ordem, com o mesmo prazo, cliente e observação',
    'Uma parte: sem defeito, nenhuma falha é gravada (nada de falha de 0 g)',
    'Uma parte: Desfazer volta tudo como estava (o banco fica igual ao de antes)'], async () => {
    await tela35('producao'); await assenta35();
    const antes = bancoTexto(), p0 = noBanco('produtos', 'e6-chave').estoque, preto0 = noBanco('filamentos', 'e6-preto').estoqueG, branco0 = noBanco('filamentos', 'e6-branco').estoqueG, arg0 = noBanco('insumos', 'e6-arg').estoque;
    const falhas0 = linhas32(d => 'gramas' in d && 'motivo' in d).length;
    opUmaParte('e6-o1');
    campo36('boas', 5);
    const s0 = seqGrupo;
    await enviar36();
    const grupos = seqGrupo - s0, o = noBanco('ordens', 'e6-o1') || {}, novas = linhas32(d => d.produtoId === 'e6-chave' && d.status === 'concluido' && d.id !== 'e6-o1').map(l => l.d);
    ok('Uma parte: 5 de 20 prontas, numa gravação só: 5 peças no estoque (o material só delas, com a argola), e 15 continuam imprimindo na mesma ordem, com o mesmo prazo, cliente e observação',
      grupos === 1 && !$('#modal.open') && noBanco('produtos', 'e6-chave').estoque === p0 + 5 && noBanco('filamentos', 'e6-preto').estoqueG === preto0 - 45 && noBanco('filamentos', 'e6-branco').estoqueG === branco0 - 15 &&
      noBanco('insumos', 'e6-arg').estoque === arg0 - 5 && o.qtd === 15 && o.status === 'imprimindo' && Date.now() - Date.parse(o.inicio) < 60000 && o.prazo === hoje() && o.clienteId === 'e6-cli' && o.obs === 'logo da padaria' &&
      novas.length === 1 && novas[0].qtd === 5 && novas[0].clienteId === 'e6-cli' && novas[0].prazo === hoje() && novas[0].obs === 'logo da padaria' && soma(novas[0].consumo, 'g') === 60,
      { grupos, o, novas, est: noBanco('produtos', 'e6-chave').estoque, p0 });
    ok('Uma parte: sem defeito, nenhuma falha é gravada (nada de falha de 0 g)', linhas32(d => 'gramas' in d && 'motivo' in d).length === falhas0 && !linhas32(d => d.ordemId === 'e6-o1').length,
      linhas32(d => d.ordemId === 'e6-o1').map(l => l.d));
    desfazer33();
    await pausa(300); await assenta35();
    ok('Uma parte: Desfazer volta tudo como estava (o banco fica igual ao de antes)', bancoTexto() === antes && avisos32().some(t => /^Desfeito: a ordem voltou como estava/.test(t)), avisos32());
  });
  await tenta(['Uma parte: 1 com defeito de 4 (2 cores) e o resto para a fila: 3 peças no estoque, uma falha só (os 2 filamentos, com o motivo escolhido e o código fixo de cada um), a contagem de falhas da ordem sobe 1 e 1 peça volta para a fila',
    'Uma parte: o material sai só das peças que saíram, como a regra de sempre conta (as boas pelo Concluir, com a caixa; a com defeito pela falha, só o filamento)'], async () => {
    // a Árvore (4 peças) passa a imprimir no lugar do Chaveiro
    concluirOrdem(byId('ordens', 'e6-o1')); novoGrupo(); iniciarOrdem(byId('ordens', 'e6-o2')); novoGrupo();
    await pausa(300); await assenta35(); await tela35('producao');
    const p0 = noBanco('produtos', 'e6-arv').estoque, verde0 = noBanco('filamentos', 'e6-verde').estoqueG, dour0 = noBanco('filamentos', 'e6-dour').estoqueG, cx0 = noBanco('insumos', 'e6-cx').estoque;
    opUmaParte('e6-o2');
    opPartePasso('ruins', 1);
    opChipMotivo($$('#op-parte-motivos .op-chip').find(b => b.dataset.v === 'Entupimento'));
    opParteResto($$('#op-parte-resto .op-chip').find(b => b.dataset.v === 'fila'));
    const s0 = seqGrupo;
    await enviar36();
    const fs = linhas32(d => d.ordemId === 'e6-o2').map(l => l.d).sort((a, b) => (a.evento ? 1 : 0) - (b.evento ? 1 : 0)), o = noBanco('ordens', 'e6-o2') || {};
    ok('Uma parte: 1 com defeito de 4 (2 cores) e o resto para a fila: 3 peças no estoque, uma falha só (os 2 filamentos, com o motivo escolhido e o código fixo de cada um), a contagem de falhas da ordem sobe 1 e 1 peça volta para a fila',
      seqGrupo - s0 === 1 && noBanco('produtos', 'e6-arv').estoque === p0 + 3 && fs.length === 2 && fs[0].filamentoId === 'e6-verde' && fs[0].gramas === 95 && fs[1].filamentoId === 'e6-dour' && fs[1].gramas === 14 &&
      fs.every(x => x.motivo === 'Entupimento' && x.data === hoje()) && !fs[0].evento && fs[1].evento === fs[0].id && fs[0].id === 'fa-e6-o2-e6-verde-0' && fs[1].id === 'fa-e6-o2-e6-dour-0' &&
      o.falhas === 1 && falhasDaOrdem(byId('ordens', 'e6-o2')) === 1 && o.qtd === 1 && o.status === 'fila' && !o.inicio, { grupos: seqGrupo - s0, fs, o });
    ok('Uma parte: o material sai só das peças que saíram, como a regra de sempre conta (as boas pelo Concluir, com a caixa; a com defeito pela falha, só o filamento)',
      noBanco('filamentos', 'e6-verde').estoqueG === verde0 - 95 * 4 && noBanco('filamentos', 'e6-dour').estoqueG === dour0 - 14 * 4 && noBanco('insumos', 'e6-cx').estoque === cx0 - 3,
      { verde: [verde0, noBanco('filamentos', 'e6-verde').estoqueG], dour: [dour0, noBanco('filamentos', 'e6-dour').estoqueG], cx: [cx0, noBanco('insumos', 'e6-cx').estoque] });
  });
  await tenta(['Uma parte: "Não vou fazer": a ordem fica só com as boas e é concluída (o que falta não é feito, e nenhuma ordem nova nasce)',
    'Uma parte: ordem gravada pela versão 15 (sem falhas, evento, consumo nem código) funciona sem erro e sem conta errada'], async () => {
    ord36('e6-o4', 'e6-chave', 10, 510, { status: 'imprimindo', inicio: ha(60) });
    await pausa(300); await assenta35(); await tela35('producao');
    const p0 = noBanco('produtos', 'e6-chave').estoque, preto0 = noBanco('filamentos', 'e6-preto').estoqueG, n0 = linhas32(d => d.produtoId === 'e6-chave').length;
    opUmaParte('e6-o4');
    campo36('boas', 6);
    opParteResto($$('#op-parte-resto .op-chip').find(b => b.dataset.v === 'nao'));
    await enviar36();
    const o = noBanco('ordens', 'e6-o4') || {};
    ok('Uma parte: "Não vou fazer": a ordem fica só com as boas e é concluída (o que falta não é feito, e nenhuma ordem nova nasce)',
      o.status === 'concluido' && o.qtd === 6 && noBanco('produtos', 'e6-chave').estoque === p0 + 6 && noBanco('filamentos', 'e6-preto').estoqueG === preto0 - 54 && linhas32(d => d.produtoId === 'e6-chave').length === n0 &&
      !linhas32(d => d.ordemId === 'e6-o4').length, { o, est: noBanco('produtos', 'e6-chave').estoque, p0 });
    // como a versão 15 gravava: sem falhas, evento, consumo nem código, e sem criadoEm
    put('ordens', { id: 'e6-v15', produtoId: 'e6-arv', qtd: 2, status: 'imprimindo', inicio: ha(30), data: hoje(), prazo: '', clienteId: '', obs: '', ordem: 520 });
    await pausa(300); await assenta35();
    const a0 = noBanco('produtos', 'e6-arv').estoque;
    opUmaParte('e6-v15');
    opPartePasso('ruins', 1);
    await enviar36();
    const v = noBanco('ordens', 'e6-v15') || {}, fv = linhas32(d => d.ordemId === 'e6-v15').map(l => l.d), txt = JSON.stringify([v, fv, noBanco('produtos', 'e6-arv')]);
    ok('Uma parte: ordem gravada pela versão 15 (sem falhas, evento, consumo nem código) funciona sem erro e sem conta errada',
      noBanco('produtos', 'e6-arv').estoque === a0 + 1 && v.qtd === 1 && v.status === 'imprimindo' && v.falhas === 1 && fv.length === 2 && soma(fv, 'gramas') === 109 && !/NaN|null/.test(txt), { v, fv });
  });
  await tenta(['Uma parte: o outro aparelho mexeu na ordem pouco antes (e este ainda não sabia): nada entra, nem as peças nem a falha, e o aviso explica',
    'Uma parte: a ordem mudou no outro aparelho com a janela aberta (e a mudança chegou aqui): nada é gravado e o aviso explica'], async () => {
    ord36('e6-o5', 'e6-arv', 4, 530, { status: 'imprimindo', inicio: ha(200) });
    await pausa(300); await assenta35(); await tela35('producao'); limparAvisos();
    opUmaParte('e6-o5');
    opPartePasso('ruins', 1);
    doOutro36([{ c: 'ordens', i: 'e6-o5', t: 'mudar', p: [{ s: { obs: 'mexida no outro aparelho' } }] }], false);        // não chegou aqui
    const antes = bancoTexto();
    await enviar36();
    // (desde a versão 22 a janela volta com o que foi digitado, e o aviso fica dentro dela)
    const avisos36v = [...avisos32(), txt35($('#modal.open .form-voltou'))];
    ok('Uma parte: o outro aparelho mexeu na ordem pouco antes (e este ainda não sabia): nada entra, nem as peças nem a falha, e o aviso explica',
      bancoTexto() === antes && !linhas32(d => d.ordemId === 'e6-o5').length && avisos36v.some(t => /pouco antes\. Nada foi gravado: nem as peças nem a falha\./.test(t)), avisos36v);
    await carregarTudo(); await tela35('producao'); limparAvisos();
    opUmaParte('e6-o5');
    campo36('boas', 2);
    doOutro36([{ c: 'ordens', i: 'e6-o5', t: 'mudar', p: [{ s: { qtd: 3 } }] }]);                                       // chegou com a janela aberta
    const antes2 = bancoTexto();
    await enviar36();
    ok('Uma parte: a ordem mudou no outro aparelho com a janela aberta (e a mudança chegou aqui): nada é gravado e o aviso explica',
      bancoTexto() === antes2 && avisos32().some(t => /Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta\. Nada foi gravado/.test(t)), avisos32());
  });
  await tenta(['Frete da nota: repartido pelo valor de cada item, e os centavos que sobram ficam com o de maior valor (a soma dá o frete inteiro); sem valor nenhum, em partes iguais'], async () => {
    const a = comFreteDividido([100, 50, 0], 15), b = comFreteDividido([33.33, 33.33, 33.34], 10), c = comFreteDividido([0, 0], 10), d = comFreteDividido([98, 101, 105], 15), e = comFreteDividido([12.5], 0);
    ok('Frete da nota: repartido pelo valor de cada item, e os centavos que sobram ficam com o de maior valor (a soma dá o frete inteiro); sem valor nenhum, em partes iguais',
      a.join() === '110,55,0' && arred(soma(b, x => x), 2) === 110 && b.join() === '36.66,36.66,36.68' && c.join() === '5,5' && d.join() === '102.84,105.98,110.18' && e.join() === '12.5', { a, b, c, d, e });
  });
  await tenta(['Registrar compra (Painel): uma janela para a nota inteira; cada rolo marcado vem com o peso e o valor da última compra dele, e o fornecedor é o da última compra do primeiro',
    'Registrar compra: 4 rolos "Já pago" entram com o preço médio e o estoque de sempre, cada compra com precoAntes, estAntes e precoDepois, e o Já pedi sai sozinho',
    'Registrar compra: à vista, cada linha é uma gravação (um item que o outro aparelho já registrou fica de fora sozinho)'], async () => {
    await tela35('painel'); await assenta35();
    const ids = ['e6-preto', 'e6-branco', 'e6-verde', 'e6-dour'], vs = [104.5, 98, 101, 139];
    cadNovaCompra();
    ids.forEach(id => cadNotaMarcar('fil', id));
    const valores = $$('#modal .cad-n-valor input').map(i => i.value), pesos = cadNotaEst.itens.map(i => i.q);
    ok('Registrar compra (Painel): uma janela para a nota inteira; cada rolo marcado vem com o peso e o valor da última compra dele, e o fornecedor é o da última compra do primeiro',
      titulo35() === 'Registrar compra' && valores.join('|') === '104,50|98,00|101,00|139,00' && pesos.join() === '1000,1000,1000,1000' && cadNotaEst.forn === 'e6-fo' && $$('#modal .cad-n-valor input.cad-igual').length === 4,
      { valores, pesos, forn: cadNotaEst.forn });
    const f0 = ids.map(id => noBanco('filamentos', id)), s0 = seqGrupo;
    await enviar36();
    const cs = linhas32(d => /^cp-/.test(d.id) && d.data === hoje()).map(l => l.d);
    const certo = ids.map((id, k) => {
      const c = cs.find(x => x.filamentoId === id), f = noBanco('filamentos', id), a = f0[k], base = Math.max(0, a.estoqueG), preco = arred((base / 1000 * a.precoKg + vs[k]) / ((base + 1000) / 1000), 2);
      return !!c && c.pesoG === 1000 && c.valor === vs[k] && c.fornecedorId === 'e6-fo' && c.precoAntes === a.precoKg && c.estAntes === a.estoqueG && c.precoDepois === preco && f.precoKg === preco && f.estoqueG === arred(a.estoqueG + 1000, 2);
    });
    ok('Registrar compra: 4 rolos "Já pago" entram com o preço médio e o estoque de sempre, cada compra com precoAntes, estAntes e precoDepois, e o Já pedi sai sozinho',
      !$('#modal.open') && cs.length === 4 && certo.every(Boolean) && !noBanco('filamentos', 'e6-dour').pedidoEm && !noBanco('filamentos', 'e6-dour').pedidoPor, { certo, cs });
    ok('Registrar compra: à vista, cada linha é uma gravação (um item que o outro aparelho já registrou fica de fora sozinho)', seqGrupo - s0 === 4, seqGrupo - s0);
  });
  await tenta(['Boleto (no Comprei de uma linha): a compra e a conta a pagar numa gravação só, a conta com o valor, o vencimento de 28 dias, o fornecedor, Insumos e "já entra no caixa"',
    'Boleto: o código da conta vem do código fixo da compra, e pagar a conta não lança o gasto de novo (a compra já entrou)'], async () => {
    await tela35('painel'); await assenta35();
    cadComprei('fil', 'e6-preto');
    const v0 = campoDoForm($('#modal form'), 'valor').value, sel = document.activeElement === campoDoForm($('#modal form'), 'valor');
    cadPagar($('#modal .cad-pag button[data-pag="boleto"]'));
    const s0 = seqGrupo, ct0 = linhas32(d => /^bl-/.test(d.id)).length;
    await enviar36();
    const c = linhas32(d => d.filamentoId === 'e6-preto' && /^cp-/.test(d.id)).map(l => l.d).sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))[0] || {};
    const contas = linhas32(d => /^bl-/.test(d.id)).map(l => l.d), conta = contas[contas.length - 1] || {};
    ok('Boleto (no Comprei de uma linha): a compra e a conta a pagar numa gravação só, a conta com o valor, o vencimento de 28 dias, o fornecedor, Insumos e "já entra no caixa"',
      v0 === '104,50' && sel && seqGrupo - s0 === 1 && contas.length === ct0 + 1 && conta.tipo === 'pagar' && conta.valor === 104.5 && conta.vencimento === addDias(hoje(), 28) && conta.fornecedorId === 'e6-fo' &&
      conta.categoria === 'Insumos' && conta.jaNoCaixa === true && !conta.pagoEm && /^Boleto Voolt E6 \(PLA Preto E6\)$/.test(conta.descricao), { v0, sel, grupos: seqGrupo - s0, conta });
    pagarConta(byId('contas', conta.id)); await pausa(300); await assenta35();
    ok('Boleto: o código da conta vem do código fixo da compra, e pagar a conta não lança o gasto de novo (a compra já entrou)',
      conta.id === codigoBoleto(c.id) && /^cp-e6-preto-/.test(c.id) && !!(noBanco('contas', conta.id) || {}).pagoEm && !noBanco('lancamentos', 'pg-' + conta.id), [conta.id, c.id]);
  });
  await tenta(['Registrar compra no boleto: 2 rolos e 1 insumo, com o frete repartido pelo valor de cada linha (o jeito do exemplo), entram com a conta numa gravação só, e a conta tem o total com o frete',
    'Registrar compra: o insumo da nota grava a reposição de sempre (o lançamento com o código fixo, a quantidade e o custo médio)'], async () => {
    await tela35('painel'); await assenta35();
    cadNovaCompra();
    cadNotaMarcar('fil', 'e6-branco'); cadNotaMarcar('fil', 'e6-verde'); cadNotaMarcar('ins', 'e6-cx');
    cadNotaDetalhes();
    const fr = $('#cadNotaFrete'); fr.value = '15'; fr.dispatchEvent(new Event('input', { bubbles: true }));
    cadPagar($('#modal .cad-pag button[data-pag="boleto"]'));
    const prev = txt35($('#cadNotaPrevia')), cx0 = noBanco('insumos', 'e6-cx'), s0 = seqGrupo;
    // o frete repartido como no exemplo (estComFrete): pelo valor de cada linha (os centavos que sobram, na de maior valor: repartido36)
    const exemplo = repartido36;
    const esp = exemplo([98, 101, 105], 15, ['fil:e6-branco', 'fil:e6-verde', 'ins:e6-cx']);
    await enviar36();
    const cB = linhas32(d => d.filamentoId === 'e6-branco' && d.data === hoje() && /^cp-/.test(d.id) && d.valor === esp[0]).map(l => l.d).pop() || {};
    const cV = linhas32(d => d.filamentoId === 'e6-verde' && d.data === hoje() && /^cp-/.test(d.id) && d.valor === esp[1]).map(l => l.d).pop() || {};
    const l = linhas32(d => d.insumoId === 'e6-cx' && /^rp-/.test(d.id)).map(x => x.d).pop() || {}, conta = linhas32(d => /^bl-/.test(d.id) && d.valor === 319).map(x => x.d).pop() || {};
    ok('Registrar compra no boleto: 2 rolos e 1 insumo, com o frete repartido pelo valor de cada linha (o jeito do exemplo), entram com a conta numa gravação só, e a conta tem o total com o frete',
      /com R\$\s15,00 de frete repartido/.test(prev) && seqGrupo - s0 === 1 && cB.valor === esp[0] && cV.valor === esp[1] && l.valor === esp[2] && conta.valor === 319 && conta.id === codigoBoleto(cB.id) && conta.jaNoCaixa === true,
      { prev, esp, cB: cB.valor, cV: cV.valor, l: l.valor, conta });
    const ins = noBanco('insumos', 'e6-cx');
    ok('Registrar compra: o insumo da nota grava a reposição de sempre (o lançamento com o código fixo, a quantidade e o custo médio)',
      l.qtd === 50 && l.custoAntes === cx0.custo && /^rp-e6-cx-/.test(l.id) && ins.estoque === cx0.estoque + 50 && ins.custo === arred((Math.max(0, cx0.estoque) * cx0.custo + esp[2]) / (Math.max(0, cx0.estoque) + 50), 4), { l, ins, cx0 });
  });
  await tenta(['Registrar compra: o preço médio, o estoque e o valor de cada compra e reposição são exatamente a conta da versão 20 em 300 notas sorteadas, com o frete repartido do jeito do exemplo'], async () => {
    // a conta da versão 20 (registrarCompra e reporInsumo de calc.js no commit 1a1f449, a mesma da versão 18), sem gravar nada
    const v20Compra = (f, g, valor) => { const r = { ...f }; if (g > 0) { const est = Math.max(0, num(r.estoqueG)); r.precoKg = arred((est / 1000 * num(r.precoKg) + valor) / ((est + g) / 1000), 2); r.estoqueG = arred(num(r.estoqueG) + g, 2); } return r; };
    const v20Repor = (i, qtd, valor) => { const r = { ...i }; if (qtd <= 0) return r; const est = Math.max(0, num(r.estoque)); if (valor > 0) r.custo = arred((est * num(r.custo) + valor) / (est + qtd), 4); r.estoque = arred(num(r.estoque) + qtd, 3); return r; };
    const exemplo = repartido36;
    let semente = 36;
    const sorte = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648; };
    const putReal = put, gravados = [], difs = [];
    let certas = 0;
    await tela35('config');
    try {
      put = (col, rec, opts = {}) => { gravados.push({ col, rec: copia(rec), opts: copia(opts) }); return rec; };   // nada vai para o banco
      for (let n = 0; n < 300; n++) {
        const nLinhas = 1 + Math.floor(sorte() * 4), linhas = [];
        for (let k = 0; k < nLinhas; k++) {
          const fil = sorte() < 0.65, id = 'e6-s' + k;
          const r = fil ? { id, nome: 'Sorteio ' + k, tipo: 'PLA', cor: '#777777', precoKg: arred(sorte() * 300, sorte() < 0.5 ? 2 : 0), estoqueG: arred(sorte() * 4000 - 800, sorte() < 0.5 ? 2 : 0) }
            : { id, nome: 'Sorteio ' + k, unidade: ['un', 'm', 'ml'][k % 3], custo: arred(sorte() * 5, 4), estoque: arred(sorte() * 300 - 50, sorte() < 0.5 ? 3 : 0), minimo: 0 };
          const q = fil ? [250, 500, 1000, 2000, 750, arred(1 + sorte() * 3000, 1)][Math.floor(sorte() * 6)] : [1, 10, 50, 0.5, arred(0.5 + sorte() * 500, 2)][Math.floor(sorte() * 5)];
          const valor = !fil && sorte() < 0.15 ? 0 : arred(sorte() * 600, sorte() < 0.7 ? 2 : 0);
          linhas.push({ t: fil ? 'fil' : 'ins', r, q, valor });
        }
        const frete = sorte() < 0.5 ? 0 : arred(sorte() * 60, 2);
        linhas.forEach(x => S[x.t === 'fil' ? 'filamentos' : 'insumos'].push(x.r));
        REV++;
        const esp = exemplo(linhas.map(x => x.valor), frete, linhas.map(x => x.t + ':' + x.r.id)), copias = linhas.map(x => ({ ...x.r }));
        try {
          gravados.length = 0;
          cadNota(linhas.map(x => ({ t: x.t, id: x.r.id, q: x.q, vTxt: paraCampo(x.valor) })));
          cadNotaEst.frete = paraCampo(frete); cadNotaEst.det = true; cadNotaEst.conferido = true;
          cadNotaPintar();
          $('#modal form').requestSubmit();
          await pausa(0);
          const certo = linhas.every((x, k) => {
            if (x.t === 'fil') {
              const e = v20Compra(copias[k], x.q, esp[k]), gf = gravados.find(y => y.col === 'filamentos' && y.rec.id === x.r.id), gc = gravados.find(y => y.col === 'compras' && y.rec.filamentoId === x.r.id);
              return !!gf && gf.rec.precoKg === e.precoKg && gf.rec.estoqueG === e.estoqueG && iguais(gf.opts.media, { p: 'precoKg', q: 'estoqueG', n: x.q, v: esp[k], e: 1000, k: 2 }) &&
                !!gc && gc.rec.valor === esp[k] && gc.rec.pesoG === x.q && gc.rec.precoKg === esp[k] / (x.q / 1000) && gc.rec.precoAntes === copias[k].precoKg && gc.rec.estAntes === copias[k].estoqueG && gc.rec.precoDepois === e.precoKg;
            }
            const e = v20Repor(copias[k], x.q, esp[k]), gi = gravados.find(y => y.col === 'insumos' && y.rec.id === x.r.id), gl = gravados.find(y => y.col === 'lancamentos' && y.rec.insumoId === x.r.id);
            return !!gi && gi.rec.custo === e.custo && gi.rec.estoque === e.estoque && (esp[k] > 0 ? !!gl && gl.rec.valor === esp[k] && gl.rec.qtd === x.q : !gl);
          });
          if (certo && !$('#modal.open')) certas++; else if (difs.length < 3) difs.push({ linhas, frete, esp, gravados: copia(gravados), aberta: !!$('#modal.open') });
        } finally {
          if ($('#modal.open')) { if (FORM) FORM.sujo = false; fecharModal(); }
          linhas.forEach(x => { const l = S[x.t === 'fil' ? 'filamentos' : 'insumos'], i = l.indexOf(x.r); if (i >= 0) l.splice(i, 1); });
          REV++;
          if (n % 25 === 0) limparAvisos();
        }
      }
    } finally { put = putReal; }
    limparAvisos();
    ok('Registrar compra: o preço médio, o estoque e o valor de cada compra e reposição são exatamente a conta da versão 20 em 300 notas sorteadas, com o frete repartido do jeito do exemplo', certas === 300, { certas, difs });
  });
  await tenta(['Registrar compra: a mesma nota nos dois aparelhos, à vista (o outro gravou um item antes): o item dele entra uma vez só e o outro desta nota entra; o aviso conta isso',
    'Registrar compra no boleto: a mesma nota nos dois aparelhos entra uma vez só, com uma conta só (o banco recusa a segunda inteira, e o aviso diz que nada desta compra foi gravado, nem o boleto)'], async () => {
    await carregarTudo(); await tela35('painel'); await assenta35(); limparAvisos();
    // à vista: Branco e Preto aqui; o outro aparelho já gravou o mesmo Branco (o mesmo código fixo) e o aviso ainda não chegou
    cadNovaCompra(); cadNotaMarcar('fil', 'e6-branco'); cadNotaMarcar('fil', 'e6-preto');
    // o mesmo Branco que a nota traz (o peso e o valor da última compra dele): o mesmo código fixo nos dois aparelhos
    const itB = cadNotaEst.itens[0], vB = cadNotaValor(itB), codB = codigoCompra({ filamentoId: 'e6-branco', data: hoje(), pesoG: itB.q, valor: vB });
    const b0 = noBanco('filamentos', 'e6-branco').estoqueG, p0 = noBanco('filamentos', 'e6-preto').estoqueG, doP0 = linhas32(d => d.filamentoId === 'e6-preto' && /^cp-/.test(d.id)).length;
    doOutro36([{ c: 'compras', i: codB, t: 'novo', d: { data: hoje(), filamentoId: 'e6-branco', fornecedorId: 'e6-fo', pesoG: itB.q, valor: vB, precoKg: vB / (itB.q / 1000), obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: 'e6-branco', t: 'mudar', p: [{ a: { estoqueG: itB.q } }] }], false);
    await enviar36();
    const doB = linhas32(d => d.id === codB), doP = linhas32(d => d.filamentoId === 'e6-preto' && /^cp-/.test(d.id)).length;
    ok('Registrar compra: a mesma nota nos dois aparelhos, à vista (o outro gravou um item antes): o item dele entra uma vez só e o outro desta nota entra; o aviso conta isso',
      doB.length === 1 && noBanco('filamentos', 'e6-branco').estoqueG === b0 + 1000 && noBanco('filamentos', 'e6-preto').estoqueG === p0 + 1000 && doP === doP0 + 1 &&
      avisos32().some(t => /^1 de 2 itens entraram: outro aparelho já tinha registrado a compra de 1 kg de PLA Branco E6 pouco antes \(nada em dobro\)\./.test(t)), { avisos: avisos32(), codB, vB });
    await carregarTudo(); await tela35('painel'); await assenta35(); limparAvisos();
    // no boleto: Verde e Dourado; o outro aparelho gravou a mesma nota no boleto antes (os mesmos códigos)
    cadNovaCompra(); cadNotaMarcar('fil', 'e6-verde'); cadNotaMarcar('fil', 'e6-dour');
    cadPagar($('#modal .cad-pag button[data-pag="boleto"]'));
    // os mesmos códigos que esta nota vai ter (o peso e o valor da última compra de cada rolo)
    const [itV, itD] = cadNotaEst.itens, vV = cadNotaValor(itV), vD = cadNotaValor(itD);
    const codV = codigoCompra({ filamentoId: 'e6-verde', data: hoje(), pesoG: itV.q, valor: vV }), codD = codigoCompra({ filamentoId: 'e6-dour', data: hoje(), pesoG: itD.q, valor: vD });
    const nova = (id, f, it, v) => ({ c: 'compras', i: id, t: 'novo', d: { data: hoje(), filamentoId: f, fornecedorId: 'e6-fo2', pesoG: it.q, valor: v, precoKg: v / (it.q / 1000), obs: '', criadoEm: agoraISO() } });
    doOutro36([nova(codV, 'e6-verde', itV, vV), nova(codD, 'e6-dour', itD, vD), { c: 'filamentos', i: 'e6-verde', t: 'mudar', p: [{ a: { estoqueG: itV.q } }] }, { c: 'filamentos', i: 'e6-dour', t: 'mudar', p: [{ a: { estoqueG: itD.q } }] },
      { c: 'contas', i: codigoBoleto(codV), t: 'novo', d: { tipo: 'pagar', descricao: 'Boleto 3D Lab E6 (2 itens)', valor: arred(vV + vD, 2), vencimento: addDias(hoje(), 28), categoria: 'Insumos', fornecedorId: 'e6-fo2', jaNoCaixa: true, pagoEm: '', criadoEm: agoraISO() } }], false);
    const antes = bancoTexto();
    await enviar36();
    ok('Registrar compra no boleto: a mesma nota nos dois aparelhos entra uma vez só, com uma conta só (o banco recusa a segunda inteira, e o aviso diz que nada desta compra foi gravado, nem o boleto)',
      bancoTexto() === antes && linhas32(d => d.id === codV || d.id === codD).length === 2 && linhas32(d => d.id === codigoBoleto(codV)).length === 1 &&
      avisos32().some(t => /^Nada desta compra foi gravado, nem o boleto: outro aparelho já tinha registrado/.test(t)), avisos32());
    await carregarTudo();
  });
  await tenta(['Registrar compra: valor fora do comum fica em vermelho na linha e na prévia e pergunta antes de gravar, com o cursor em "Corrigir o valor"; nada é gravado até a resposta',
    'Registrar compra: "Corrigir o valor" volta para a linha com o valor selecionado; "Registrar assim mesmo" grava'], async () => {
    await tela35('painel'); await assenta35(); limparAvisos();
    cadNovaCompra(); cadNotaMarcar('fil', 'e6-preto'); cadNotaMarcar('fil', 'e6-branco');
    const v = $('#cadNV0'); v.value = '1045'; v.dispatchEvent(new Event('input', { bubbles: true }));
    FORM.atualizar();
    const conf = txt35($('#modal .cad-conf')), linha = txt35($('#cadNI0')), antes = bancoTexto();
    $('#modal form').requestSubmit(); await pausa(100);
    const pq = pergunta33(), bs = $$('#modal .pergunta-botoes .btn');
    ok('Registrar compra: valor fora do comum fica em vermelho na linha e na prévia e pergunta antes de gravar, com o cursor em "Corrigir o valor"; nada é gravado até a resposta',
      /^Confira o valor\. PLA Preto E6: R\$\s1\.045,00 por kg é [\d,]+ vezes o preço médio/.test(conf) && /confira o valor/.test(linha) && !!pq && pq.titulo === 'Confira o valor' &&
      /PLA Preto E6 a R\$\s1\.045,00 por kg é/.test(pq.texto) && pq.botoes.join('|') === 'Registrar assim mesmo|Corrigir o valor' && document.activeElement === bs[1] && bancoTexto() === antes, { conf, linha, pq });
    resposta33('Corrigir o valor');
    const a = document.activeElement, volta = a === $('#cadNV0') && a.selectionStart === 0 && a.selectionEnd === a.value.length;
    $('#modal form').requestSubmit(); await pausa(100);
    resposta33('Registrar assim mesmo'); await pausa(300); await assenta35();
    ok('Registrar compra: "Corrigir o valor" volta para a linha com o valor selecionado; "Registrar assim mesmo" grava', volta && linhas32(d => d.filamentoId === 'e6-preto' && d.valor === 1045 && /^cp-/.test(d.id)).length === 1 && !$('#modal.open'),
      [volta, linhas32(d => d.filamentoId === 'e6-preto' && d.valor === 1045).length]);
  });
  await tenta(['Comprei de uma linha: "+ Veio mais alguma coisa na mesma nota" passa para a janela de vários itens com este item, e o que foi digitado vai junto (peso, valor e fornecedor)'], async () => {
    await tela35('painel'); await assenta35();
    cadComprei('fil', 'e6-verde');
    campo36('pesoG', 2000); campo36('valor', '230,00');
    const forn = campoDoForm($('#modal form'), 'fornecedorId').value;
    cadMaisNaNota();
    const it = (cadNotaEst && cadNotaEst.itens[0]) || {};
    ok('Comprei de uma linha: "+ Veio mais alguma coisa na mesma nota" passa para a janela de vários itens com este item, e o que foi digitado vai junto (peso, valor e fornecedor)',
      titulo35() === 'Registrar compra' && cadNotaEst.itens.length === 1 && it.id === 'e6-verde' && it.q === 2000 && ($('#cadNV0') || {}).value === '230,00' && cadNotaEst.forn === forn && forn === 'e6-fo2',
      { t: titulo35(), it, forn, nota: cadNotaEst && cadNotaEst.forn });
  });
  await tenta(['Filamento novo: tipo, cor e fornecedor em botões; o nome se monta sozinho ("PETG Vermelho") e continua editável (o que a pessoa escreveu não muda mais)',
    'Filamento novo com a primeira compra: o filamento e a compra numa gravação só, o preço médio nascendo do preço pago (a compra guarda precoAntes, estAntes e precoDepois)',
    'Filamento novo "Já tinha aqui": cadastra sem compra (com o preço por kg e o estoque digitados)',
    'Filamento novo: o mesmo nome de um que já existe pergunta antes, com o cursor em "Não cadastrar"',
    'Filamento novo nos dois aparelhos ao mesmo tempo: fica um filamento só, e uma compra só'], async () => {
    await tela35('filamentos'); await assenta35(); limparAvisos();
    // os códigos que os filamentos novos vão ter (fixos pelo nome; desde a correção da revisão, curtos, com um resumo do nome)
    const idPV = codigoFilamento('PETG Vermelho'), idAB = codigoFilamento('ABS Branco'), idPR = codigoFilamento('PLA Roxo');
    cadEditarFilamento();
    cadFilNovoTipo('PETG'); cadFilNovoCor('#c2181f', 'Vermelho');
    const nome1 = campoDoForm($('#modal form'), 'nome').value, ativo = document.activeElement && document.activeElement.name;
    campo36('nome', 'PETG Vermelho Fosco'); cadFilNovoCor('#1b1b1b', 'Preto');
    const nome2 = campoDoForm($('#modal form'), 'nome').value;
    campo36('nome', 'PETG Vermelho');
    cadFilNovoCor('#c2181f', 'Vermelho');
    ok('Filamento novo: tipo, cor e fornecedor em botões; o nome se monta sozinho ("PETG Vermelho") e continua editável (o que a pessoa escreveu não muda mais)',
      titulo35() === 'Novo filamento' && nome1 === 'PETG Vermelho' && ativo === 'valor' && nome2 === 'PETG Vermelho Fosco' && $$('#cadFilNovo .cad-cor').length >= 16 && $$('#cadFilNovo .cad-fn-tipos .cad-ficha').length === cadTiposFilamento.length,
      { nome1, ativo, nome2 });
    campo36('valor', '115');
    if (cadFilNovo.forn !== 'e6-fo') cadFilNovoForn('e6-fo');                 // o fornecedor em botão (já vem o da última compra)
    const s0 = seqGrupo;
    await enviar36();
    const f = noBanco('filamentos', idPV) || {}, c = linhas32(d => d.filamentoId === idPV).map(l => l.d)[0] || {};
    ok('Filamento novo com a primeira compra: o filamento e a compra numa gravação só, o preço médio nascendo do preço pago (a compra guarda precoAntes, estAntes e precoDepois)',
      seqGrupo - s0 === 1 && f.nome === 'PETG Vermelho' && f.tipo === 'PETG' && f.cor === '#c2181f' && f.precoKg === 115 && f.estoqueG === 1000 && c.pesoG === 1000 && c.valor === 115 && c.fornecedorId === 'e6-fo' &&
      c.precoAntes === 0 && c.estAntes === 0 && c.precoDepois === 115 && c.id.startsWith('cp-' + idPV + '-'), { grupos: seqGrupo - s0, f, c });
    cadEditarFilamento();
    cadFilNovoTipo('ABS'); cadFilNovoCor('#f2f2f2', 'Branco'); cadFilNovoModo('tinha');
    campo36('precoKg', '88,50'); campo36('estoqueG', '640');
    const ncomp = linhas32(d => /^cp-/.test(d.id)).length;
    await enviar36();
    const t = noBanco('filamentos', idAB) || {};
    ok('Filamento novo "Já tinha aqui": cadastra sem compra (com o preço por kg e o estoque digitados)', t.nome === 'ABS Branco' && t.precoKg === 88.5 && t.estoqueG === 640 && linhas32(d => /^cp-/.test(d.id)).length === ncomp, t);
    cadEditarFilamento();
    campo36('nome', 'PLA Preto E6'); campo36('valor', '100');
    $('#modal form').requestSubmit(); await pausa(100);
    const pq = pergunta33(), bs = $$('#modal .pergunta-botoes .btn');
    ok('Filamento novo: o mesmo nome de um que já existe pergunta antes, com o cursor em "Não cadastrar"', !!pq && pq.titulo === 'Filamento com o mesmo nome' && pq.botoes.join('|') === 'Cadastrar outro com o mesmo nome|Não cadastrar' &&
      document.activeElement === bs[1] && S.filamentos.filter(x => x.nome === 'PLA Preto E6').length === 1, pq);
    resposta33('Não cadastrar'); fechar35();
    // dois aparelhos: o outro cadastrou o mesmo filamento (o mesmo código) com a primeira compra pouco antes
    cadEditarFilamento();
    cadFilNovoTipo('PLA'); cadFilNovoCor('#6c3aa8', 'Roxo'); campo36('valor', '120');
    const codC = codigoCompra({ filamentoId: idPR, data: hoje(), pesoG: 1000, valor: 120 });
    doOutro36([{ c: 'filamentos', i: idPR, t: 'novo', d: { nome: 'PLA Roxo', tipo: 'PLA', cor: '#6c3aa8', precoKg: 120, estoqueG: 1000 } },
      { c: 'compras', i: codC, t: 'novo', d: { data: hoje(), filamentoId: idPR, fornecedorId: '', pesoG: 1000, valor: 120, precoKg: 120, obs: '', criadoEm: agoraISO() } }], false);
    await enviar36();
    ok('Filamento novo nos dois aparelhos ao mesmo tempo: fica um filamento só, e uma compra só', linhas32(d => d.nome === 'PLA Roxo').length === 1 && linhas32(d => d.filamentoId === idPR).length === 1 &&
      (noBanco('filamentos', idPR) || {}).estoqueG === 1000 && avisos32().some(t => /já tinha cadastrado PLA Roxo pouco antes\. Nada foi gravado em dobro, nem a compra/.test(t)), avisos32());
    await carregarTudo();
  });
  await tenta(['Nova ordem: os produtos em botões, os abaixo do mínimo primeiro ("faltam 12"), os outros com quantas prontas ("9 prontas"); todos continuam na lista',
    'Nova ordem: tocar no produto escolhe na lista e põe a quantidade sugerida (o que falta para o mínimo); os atalhos da quantidade e do prazo (+7 dias)',
    'Nova ordem: quando fica pronta pela previsão de sempre (no fim da fila), o lugar na fila e o material contando a fila ("falta 70 g" antes de criar)',
    'Nova ordem: Passar na frente na própria janela: a prévia conta só o que imprime (1ª, "falta 30 g") e a ordem nasce na frente da fila, numa gravação só',
    'Nova ordem: a pergunta de ordem igual continua (o cursor em "Não criar"), e a ordem que nasce da sugestão continua com o código fixo dela'], async () => {
    await tela35('producao'); await assenta35(); limparAvisos();
    opNovaOrdem();
    // (desde a versão 27 a lista termina com "Outra peça (escrever)", a peça escrita: ela fica fora da conta dos produtos)
    const chips = $$('#op-prod .op-chip').map(b => b.dataset.id + ':' + txt35($('small', b))), opts = $$('#modal [name=produtoId] option').map(o => o.value).filter(v => v && v !== '__outra');
    ok('Nova ordem: os produtos em botões, os abaixo do mínimo primeiro ("faltam 12"), os outros com quantas prontas ("9 prontas"); todos continuam na lista',
      chips[0] === 'e6-bola:faltam 12' && chips.includes('e6-noel:9 prontas') && chips.length <= 6 && opts.length === S.produtos.length && !campoDoForm($('#modal form'), 'produtoId').value, { chips, opts });
    opNovaProduto('e6-bola');
    const q1 = campoDoForm($('#modal form'), 'qtd').value, sel1 = campoDoForm($('#modal form'), 'produtoId').value, ativo = document.activeElement && document.activeElement.name;
    opNovaQtd($$('#op-qtds .op-chip').find(b => b.dataset.n === '5'));
    const q2 = campoDoForm($('#modal form'), 'qtd').value;
    opNovaPrazo($$('#op-prazos .op-chip').find(b => b.dataset.dias === '7'));
    const pz = campoDoForm($('#modal form'), 'prazo').value;
    ok('Nova ordem: tocar no produto escolhe na lista e põe a quantidade sugerida (o que falta para o mínimo); os atalhos da quantidade e do prazo (+7 dias)',
      sel1 === 'e6-bola' && q1 === '12' && ativo === 'qtd' && $$('#op-qtds .op-chip')[0].textContent === 'mínimo: 12' && q2 === '5' && pz === addDias(hoje(), 7) && !!$('#op-prazos .op-chip.on[data-dias="7"]'), { sel1, q1, ativo, q2, pz });
    fechar35();
    opNovaOrdem('e6-lua', '', 2);
    const prev = txt35($('#preview')), fila = filaProducao(), naFila = fila.filter(x => x.o.status === 'fila').length;
    const fim = ms => opQuandoHora(Math.max(ms, ...fila.map(x => +x.fim)) + 2 * 2 * 36e5);
    ok('Nova ordem: quando fica pronta pela previsão de sempre (no fim da fila), o lugar na fila e o material contando a fila ("falta 70 g" antes de criar)',
      (prev.includes('Fica pronta' + fim(Date.now())) || prev.includes('Fica pronta' + fim(Date.now() + 60000))) && prev.includes('Lugar na fila' + (naFila + 1) + 'ª') && /PLA Roxo E6\s*80 g.*falta 70 g/.test(prev), prev);
    const fr = campoDoForm($('#modal form'), 'frente'); fr.checked = true; fr.dispatchEvent(new Event('input', { bubbles: true }));
    const prev2 = txt35($('#preview')), s0 = seqGrupo;
    await enviar36();
    const nova = S.ordens.filter(o => o.produtoId === 'e6-lua' && num(o.qtd) === 2 && o.status === 'fila'), primeira = filaProducao().find(x => x.o.status === 'fila');
    ok('Nova ordem: Passar na frente na própria janela: a prévia conta só o que imprime (1ª, "falta 30 g") e a ordem nasce na frente da fila, numa gravação só',
      /Lugar na fila1ª/.test(prev2) && /falta 30 g/.test(prev2) && nova.length === 1 && !!primeira && primeira.o.id === nova[0].id && seqGrupo - s0 === 1 && !!noBanco('ordens', nova[0].id), { prev2, nova, primeira: primeira && primeira.o.id });
    opNovaOrdem('e6-lua', '', 2);
    $('#modal form').requestSubmit(); await pausa(100);
    const pq = pergunta33(), bs = $$('#modal .pergunta-botoes .btn');
    const igual = !!pq && pq.titulo === 'Ordem igual' && pq.botoes.join('|') === 'Criar mais uma|Não criar' && document.activeElement === bs[1];
    resposta33('Não criar'); await pausa(100);
    opCriarSugerida('e6-bola', 12, codigoSugestao('e6-bola'));
    const cod = codigoSugestao('e6-bola');
    await enviar36();
    ok('Nova ordem: a pergunta de ordem igual continua (o cursor em "Não criar"), e a ordem que nasce da sugestão continua com o código fixo dela',
      igual && S.ordens.filter(o => o.produtoId === 'e6-lua' && num(o.qtd) === 2 && o.status === 'fila').length === 1 && !!noBanco('ordens', cod) && noBanco('ordens', cod).qtd === 12, { igual, cod });
  });
  await tenta(['Manutenção feita: o item tocado já vem marcado; marcar outro registra os dois numa gravação só, cada um com o seu código fixo, o seu "feitos" e o horímetro de agora',
    'Manutenção feita pelo Buscar ou fazer e pelo botão da tela Manutenção: a mesma janela, com a vencida mais urgente já marcada',
    'Manutenção feita: a que o outro aparelho já registrou (e chegou aqui) com a janela aberta fica de fora, sem nada em dobro, e a outra entra'], async () => {
    await tela35('manutencao'); await assenta35(); limparAvisos();
    opFeito('e6-m2');
    const marcados = () => $$('#modal .op-item input[type=checkbox]').filter(c => c.checked).map(c => c.dataset.id), sub = () => txt35($('#modal button[type=submit]'));
    const m0 = marcados(), s0txt = sub();
    const cb = $$('#modal .op-item input[type=checkbox]').find(c => c.dataset.id === 'e6-m3'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true }));
    const s1txt = sub(), h = horimetro(), g0 = seqGrupo;
    await enviar36();
    const hs = linhas32(d => d.itemId === 'e6-m2' || d.itemId === 'e6-m3').map(l => l.d);
    ok('Manutenção feita: o item tocado já vem marcado; marcar outro registra os dois numa gravação só, cada um com o seu código fixo, o seu "feitos" e o horímetro de agora',
      m0.join() === 'e6-m2' && s0txt === 'Registrar 1 manutenção' && s1txt === 'Registrar 2 manutenções' && seqGrupo - g0 === 1 && hs.length === 2 && hs.some(x => x.id === 'mh-e6-m2-0' && x.descricao === 'Lubrificar E6') &&
      hs.some(x => x.id === 'mh-e6-m3-0') && hs.every(x => x.horimetro === h && x.data === hoje()) && noBanco('manutItens', 'e6-m2').feitos === 1 && noBanco('manutItens', 'e6-m3').feitos === 1 &&
      noBanco('manutItens', 'e6-m2').ultimaH === h, { m0, s0txt, s1txt, grupos: seqGrupo - g0, hs });
    iniManutencaoFeita();
    const pelaBusca = { t: titulo35(), m: marcados() };
    fechar35();
    await tela35('manutencao');
    const bt = $$('#main .head-acoes button').find(b => txt35(b) === 'Manutenção feita');
    if (bt) bt.click();
    const pelaTela = { t: titulo35(), m: marcados() };
    ok('Manutenção feita pelo Buscar ou fazer e pelo botão da tela Manutenção: a mesma janela, com a vencida mais urgente já marcada', pelaBusca.t === 'Manutenção feita' && pelaBusca.m.join() === 'e6-m1' && pelaTela.t === 'Manutenção feita' && pelaTela.m.join() === 'e6-m1',
      { pelaBusca, pelaTela });
    fechar35();
    opFeito('e6-m1');
    const cb2 = $$('#modal .op-item input[type=checkbox]').find(c => c.dataset.id === 'e6-m2'); cb2.checked = true; cb2.dispatchEvent(new Event('change', { bubbles: true }));
    doOutro36([{ c: 'manutHist', i: 'mh-e6-m1-0', t: 'novo', d: { data: hoje(), itemId: 'e6-m1', descricao: 'feito no outro aparelho', custo: 0, horimetro: horimetro(), criadoEm: agoraISO() } },
      { c: 'manutItens', i: 'e6-m1', t: 'mudar', p: [{ s: { feitos: 1, ultimaH: horimetro() } }] }]);
    await enviar36();
    const m1 = linhas32(d => d.itemId === 'e6-m1').map(l => l.d), m2 = linhas32(d => d.itemId === 'e6-m2').map(l => l.d);
    ok('Manutenção feita: a que o outro aparelho já registrou (e chegou aqui) com a janela aberta fica de fora, sem nada em dobro, e a outra entra',
      m1.length === 1 && m1[0].descricao === 'feito no outro aparelho' && m2.length === 2 && m2.some(x => x.id === 'mh-e6-m2-1') && avisos32().some(t => /“Limpar a mesa E6” já foi registrada em outro aparelho\. Nada foi gravado em dobro\./.test(t)),
      { m1, m2, avisos: avisos32() });
  });
  await tenta(['Sobras da etapa 4: cadBtnChegou (sem uso) saiu de views-cadastros.js'], async () => {
    ok('Sobras da etapa 4: cadBtnChegou (sem uso) saiu de views-cadastros.js', typeof cadBtnChegou === 'undefined', typeof cadBtnChegou);
  });
  // 36b. correções da revisão da etapa 5: a mesma nota com frete em outra ordem (o frete repartido não depende da ordem das linhas, e o
  // boleto leva o menor código delas), o centavo do frete nunca numa linha sem valor, o código curto do filamento novo (cada filamento
  // com o seu código de falha e de compra), "Veio mais alguma coisa" com os códigos de quando a janela de um item abriu (e com o valor
  // apagado em branco), Manutenção feita sem item com só a vencida mais urgente marcada, o Enter da busca da nota que não tira item, a
  // outra cor que apaga o nome montado, digitar em "Com defeito" tira das boas, o Desfazer do Uma parte que pergunta como o do
  // Concluir, a ordem do botão "faltam N" com o código fixo da sugestão, o insumo sem valor junto de uma linha com código, o aviso de
  // sucesso que some com uma linha recusada, o produto excluído com o Uma parte aberto, o boleto que sai junto com a compra excluída,
  // "Cadastrar outro com o mesmo nome", o aviso do insumo sem valor e o total no rodapé, o produto escolhido entre os 4 primeiros
  // botões, os atalhos da quantidade que não são desenhados de novo, a lista ao lado da nota que fica parada e o cursor que volta para
  // o botão apertado pelo teclado.
  await carregarTudo(); await tela35('painel'); await assenta35(); limparAvisos();
  fil36('e6b-p1', 'PLA Preto E6B', 100, 150); fil36('e6b-p2', 'PETG Preto E6B', 120, 1180); fil36('e6b-p3', 'PLA Azul E6B', 99, 900);
  comp36('e6b-c1', 10, 'e6b-p1', 'e6-fo', 1000, 100); comp36('e6b-c2', 9, 'e6b-p2', 'e6-fo', 1000, 120); comp36('e6b-c3', 8, 'e6b-p3', 'e6-fo', 1000, 99);
  put('insumos', { id: 'e6b-cx', nome: 'Saquinho E6B', unidade: 'un', custo: 0.5, estoque: 40, minimo: 0 });
  await pausa(300); await assenta35();
  const valorNaLinha36 = (k, v) => { const el = $('#cadNV' + k); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  await tenta(['Frete da nota: a mesma nota em outra ordem dá o mesmo valor em cada item (os centavos que sobram ficam com o de maior valor, desempatado pelo código), e o boleto leva o menor código das linhas'], async () => {
    const por = (vals, frete, chaves) => { const r = comFreteDividido(vals, frete, chaves); return Object.fromEntries(chaves.map((c, k) => [c, r[k]])); };
    const casos = [[[100, 100, 100], 10, ['fil:f1', 'fil:f2', 'fil:f3'], [2, 1, 0]], [[100, 100], 9.99, ['fil:f1', 'fil:f2'], [1, 0]], [[100, 120, 99], 10, ['fil:f1', 'fil:f2', 'fil:f3'], [2, 1, 0]],
      [[104.5, 139, 98, 101], 19, ['fil:a', 'fil:b', 'fil:c', 'fil:d'], [3, 1, 0, 2]]];
    const difs = casos.filter(([v, fr, ch, ord]) => !iguais(por(v, fr, ch), por(ord.map(i => v[i]), fr, ord.map(i => ch[i])))).map(c => [c, por(c[0], c[1], c[2])]);
    // a mesma nota no boleto (2 rolos de R$ 100, frete R$ 9,99) escolhida nas duas ordens: os mesmos códigos de compra e o mesmo boleto
    // (nada é gravado: put só anota)
    const putReal = put, gravados = [], copias = ['e6b-p1', 'e6b-p2'].map(id => copia(byId('filamentos', id)));
    const nota = async ordem => {
      gravados.length = 0;
      cadNota(ordem.map(id => ({ t: 'fil', id, q: 1000, vTxt: '100' })));
      cadNotaEst.frete = '9,99'; cadNotaEst.det = true; cadNotaEst.pag = 'boleto'; cadNotaEst.conferido = true;
      cadNotaPintar(); $('#modal form').requestSubmit(); await pausa(0);
      const r = gravados.filter(g => g.col === 'compras' || g.col === 'contas').map(g => g.rec.id).sort().join();
      fechar35();
      return r;
    };
    let a = '', b = '';
    try {
      put = (col, rec) => { gravados.push({ col, rec: copia(rec) }); return rec; };
      a = await nota(['e6b-p1', 'e6b-p2']); b = await nota(['e6b-p2', 'e6b-p1']);
    } finally { put = putReal; copias.forEach(c => igualar(byId('filamentos', c.id), c)); limparAvisos(); }
    ok('Frete da nota: a mesma nota em outra ordem dá o mesmo valor em cada item (os centavos que sobram ficam com o de maior valor, desempatado pelo código), e o boleto leva o menor código das linhas',
      !difs.length && !!a && a === b && a.split(',').length === 3 && /bl-cp-e6b-p1-/.test(a), { difs, a, b });
  });
  await tenta(['Frete da nota: o centavo que sobra nunca vai para uma linha sem valor (o insumo em branco não ganha custo e o brinde não fica negativo)',
    'Registrar compra: o insumo sem valor por último numa nota com frete não muda o custo médio nem entra no Financeiro'], async () => {
    const a = comFreteDividido([100, 100, 100, 0], 20, ['fil:a', 'fil:b', 'fil:c', 'fil:d']), b = comFreteDividido([104.5, 139, 98, 0], 19, ['fil:a', 'fil:b', 'fil:c', 'ins:d']);
    ok('Frete da nota: o centavo que sobra nunca vai para uma linha sem valor (o insumo em branco não ganha custo e o brinde não fica negativo)',
      a[3] === 0 && b[3] === 0 && arred(soma(a, x => x) - 300, 2) === 20 && arred(soma(b, x => x) - 341.5, 2) === 19 && a.every(x => x >= 0), { a, b });
    // pela janela: 3 rolos (R$ 104,50, R$ 139,00 e R$ 98,00) e o saquinho sem valor por último, frete de R$ 19,00
    const s0 = noBanco('insumos', 'e6b-cx'), l0 = linhas32(d => d.insumoId === 'e6b-cx').length;
    cadNovaCompra(); ['e6b-p1', 'e6b-p2', 'e6b-p3'].forEach(id => cadNotaMarcar('fil', id)); cadNotaMarcar('ins', 'e6b-cx');
    valorNaLinha36(0, '104,50'); valorNaLinha36(1, '139'); valorNaLinha36(2, '98');
    cadNotaDetalhes(); const fr = $('#cadNotaFrete'); fr.value = '19'; fr.dispatchEvent(new Event('input', { bubbles: true }));
    cadNotaEst.conferido = true;
    await enviar36();
    const s1 = noBanco('insumos', 'e6b-cx');
    ok('Registrar compra: o insumo sem valor por último numa nota com frete não muda o custo médio nem entra no Financeiro',
      !$('#modal.open') && s1.custo === s0.custo && s1.estoque > s0.estoque && linhas32(d => d.insumoId === 'e6b-cx').length === l0, { s0, s1 });
  });
  await tenta(['Filamento novo: dois nomes compridos com o mesmo final ganham códigos curtos e diferentes, e cada um tem o seu código de falha e de compra',
    'Uma parte: 1 com defeito num produto com os dois filamentos de nome comprido registra as duas perdas (uma falha de cada filamento, ligadas)'], async () => {
    await tela35('filamentos'); limparAvisos();
    const n1 = 'PLA Preto Silk Brilhante Premium', n2 = 'PLA Branco Silk Brilhante Premium', id1 = codigoFilamento(n1), id2 = codigoFilamento(n2);
    const criar = async (cor, nomeCor, nome) => { cadEditarFilamento(); cadFilNovoCor(cor, nomeCor); campo36('nome', nome); campo36('valor', '100'); await enviar36(); };
    await criar('#1b1b1b', 'Preto', n1); await criar('#f2f2f2', 'Branco', n2);
    const f1 = S.filamentos.find(f => f.nome === n1) || {}, f2 = S.filamentos.find(f => f.nome === n2) || {};
    const fa = fid => codigoFalha({ id: 'o-e6b' }, fid, 0), cp = fid => codigoCompra({ filamentoId: fid, data: hoje(), pesoG: 1000, valor: 100 });
    ok('Filamento novo: dois nomes compridos com o mesmo final ganham códigos curtos e diferentes, e cada um tem o seu código de falha e de compra',
      f1.id === id1 && f2.id === id2 && id1 !== id2 && id1.length <= 24 && id2.length <= 24 && fa(id1) !== fa(id2) && cp(id1) !== cp(id2), { id1, id2, fa: [fa(id1), fa(id2)], cp: [cp(id1), cp(id2)] });
    // o produto de duas cores com os dois, e a ordem de 3 imprimindo: 1 com defeito
    prod36('e6b-silk', 'Enfeite Silk E6B', 0, 0, [[f1.id, 10], [f2.id, 5]], [], 1);
    ord36('e6b-os', 'e6b-silk', 3, 600, { status: 'imprimindo', inicio: ha(90) });
    await pausa(300); await assenta35(); await tela35('producao');
    opUmaParte('e6b-os'); opPartePasso('ruins', 1);
    await enviar36();
    const fs = linhas32(d => d.ordemId === 'e6b-os').map(l => l.d), prim = fs.find(x => !x.evento) || {};
    ok('Uma parte: 1 com defeito num produto com os dois filamentos de nome comprido registra as duas perdas (uma falha de cada filamento, ligadas)',
      fs.length === 2 && fs.some(x => x.filamentoId === f1.id && x.gramas === 10) && fs.some(x => x.filamentoId === f2.id && x.gramas === 5) && fs.filter(x => x.evento === prim.id).length === 1, fs);
  });
  await tenta(['Comprei e "+ Veio mais alguma coisa na mesma nota": a mesma compra que o outro aparelho registrou com a janela aberta é recusada com aviso (nada em dobro)'], async () => {
    await tela35('painel'); limparAvisos();
    cadComprei('fil', 'e6b-p1');
    const v = numTexto(campoDoForm($('#modal form'), 'valor').value), codP = codigoCompra({ filamentoId: 'e6b-p1', data: hoje(), pesoG: 1000, valor: v }), e0 = noBanco('filamentos', 'e6b-p1').estoqueG;
    const iguais0 = linhas32(d => d.filamentoId === 'e6b-p1' && String(d.id).startsWith(codP.slice(0, -1))).length;
    // o outro aparelho registrou a mesma compra, e ela chegou com a janela de um item aberta
    doOutro36([{ c: 'compras', i: codP, t: 'novo', d: { data: hoje(), filamentoId: 'e6b-p1', fornecedorId: 'e6-fo', pesoG: 1000, valor: v, precoKg: v, obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: 'e6b-p1', t: 'mudar', p: [{ a: { estoqueG: 1000 } }] }]);
    cadMaisNaNota(); cadNotaMarcar('fil', 'e6b-p3');
    $('#modal form').requestSubmit(); await pausa(100); await assenta35();
    const cs = linhas32(d => d.filamentoId === 'e6b-p1' && String(d.id).startsWith(codP.slice(0, -1))).length;
    ok('Comprei e "+ Veio mais alguma coisa na mesma nota": a mesma compra que o outro aparelho registrou com a janela aberta é recusada com aviso (nada em dobro)',
      cs === iguais0 + 1 && noBanco('filamentos', 'e6b-p1').estoqueG === e0 + 1000 && avisos32().some(t => /Outro aparelho já registrou PLA Preto E6B enquanto esta janela estava aberta/.test(t)), { cs, iguais0, codP, avisos: avisos32() });
    fechar35();
  });
  await tenta(['Repor e "+ Veio mais alguma coisa na mesma nota": o valor apagado continua em branco na nota (não volta o da última)'], async () => {
    cadReporInsumo('e6-cx');
    const v0 = campoDoForm($('#modal form'), 'valor').value;
    campo36('valor', '');
    cadMaisNaNota();
    const it = (cadNotaEst && cadNotaEst.itens[0]) || {};
    ok('Repor e "+ Veio mais alguma coisa na mesma nota": o valor apagado continua em branco na nota (não volta o da última)',
      v0 !== '' && it.id === 'e6-cx' && it.vTxt === '' && ($('#cadNV0') || {}).value === '', { v0, vTxt: it.vTxt, mexeu: it.mexeu });
    fechar35();
  });
  await tenta(['Manutenção feita sem dizer qual (Buscar ou fazer, o + e o botão da tela): com duas vencidas, só a mais urgente vem marcada'], async () => {
    put('manutItens', { id: 'e6b-m1', nome: 'Bico E6B', intervaloH: 50, ultimaH: horimetro() - 60 });
    put('manutItens', { id: 'e6b-m2', nome: 'Correia E6B', intervaloH: 100, ultimaH: horimetro() - 110 });
    await pausa(200); await assenta35();
    iniManutencaoFeita();
    const marcados = $$('#modal .op-item input[type=checkbox]').filter(c => c.checked).map(c => c.dataset.id);
    const venc = S.manutItens.map(i => ({ i, s: statusManutencao(i) })).filter(x => x.s.estado === 'vencida').sort((a, b) => b.s.pct - a.s.pct).map(x => x.i.id);
    ok('Manutenção feita sem dizer qual (Buscar ou fazer, o + e o botão da tela): com duas vencidas, só a mais urgente vem marcada',
      venc.length >= 2 && marcados.length === 1 && marcados[0] === venc[0] && txt35($('#modal button[type=submit]')) === 'Registrar 1 manutenção', { marcados, venc });
    fechar35();
  });
  await tenta(['Registrar compra pelo teclado: buscar e dar Enter de novo põe o próximo achado e não tira o que já está na nota'], async () => {
    await tela35('painel');
    cadNovaCompra();
    const q = $('#cadNotaQ'), buscar = t => { q.value = t; q.dispatchEvent(new Event('input', { bubbles: true })); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); };
    buscar('preto e6b');
    const um = cadNotaEst.itens.map(i => i.id);
    buscar('preto e6b');
    const dois = cadNotaEst.itens.map(i => i.id);
    ok('Registrar compra pelo teclado: buscar e dar Enter de novo põe o próximo achado e não tira o que já está na nota', um.length === 1 && dois.length === 2 && dois.includes('e6b-p1') && dois.includes('e6b-p2'), { um, dois });
    fechar35();
  });
  await tenta(['Filamento novo: escolher uma cor e depois "Outra cor" apaga o nome montado com a cor de antes (nada de "PLA Preto" num rolo rosa)'], async () => {
    await tela35('filamentos');
    cadEditarFilamento(); cadFilNovoCor('#1b1b1b', 'Preto');
    const antes = campoDoForm($('#modal form'), 'nome').value;
    cadFilNovoCor('#ff3fa4', '');
    const depois = campoDoForm($('#modal form'), 'nome').value;
    ok('Filamento novo: escolher uma cor e depois "Outra cor" apaga o nome montado com a cor de antes (nada de "PLA Preto" num rolo rosa)',
      antes === 'PLA Preto' && depois === '' && /Outra cor: escreva o nome/.test(txt35($('#cadFilNovo'))), { antes, depois });
    fechar35();
  });
  await tenta(['Uma parte: digitar a quantidade em "Com defeito" tira o mesmo número de "Saíram boas" (como o +), enquanto as boas não foram mexidas'], async () => {
    ord36('e6b-o20', 'e6-chave', 20, 610, { status: 'imprimindo', inicio: ha(100) });
    await pausa(200); await assenta35(); await tela35('producao');
    opUmaParte('e6b-o20');
    campo36('ruins', 1);
    const b1 = campoDoForm($('#modal form'), 'boas').value;
    campo36('boas', 15); campo36('ruins', 2);
    const b2 = campoDoForm($('#modal form'), 'boas').value;
    ok('Uma parte: digitar a quantidade em "Com defeito" tira o mesmo número de "Saíram boas" (como o +), enquanto as boas não foram mexidas', b1 === '19' && b2 === '15', { b1, b2 });
    fechar35();
  });
  await tenta(['Uma parte: o Desfazer pergunta antes, como o do Concluir, quando o outro aparelho já usou as peças que ela pôs no estoque (ele ficaria negativo)',
    'Uma parte: o Desfazer pergunta antes quando o outro aparelho já iniciou outra ordem (as duas ficariam imprimindo)'], async () => {
    const conf = [], confAntes = window.confirm;
    try {
      window.confirm = m => { conf.push(String(m)); return false; };
      S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });   // só a ordem do teste imprime
      prod36('e6b-pf', 'Peça E6B', 2, 0, [['e6b-p3', 10]], [], 1);
      ord36('e6b-of', 'e6b-pf', 4, 620, { status: 'imprimindo', inicio: ha(100) });
      await pausa(300); await assenta35(); await tela35('producao'); limparAvisos();
      // as 4 boas (o estoque vai de 2 para 6); o outro aparelho usa 5 peças; Desfazer
      opUmaParte('e6b-of'); await enviar36();
      const est = noBanco('produtos', 'e6b-pf').estoque;
      doOutro36([{ c: 'produtos', i: 'e6b-pf', t: 'mudar', p: [{ a: { estoque: -5 } }] }]);
      conf.length = 0;
      const antes = bancoTexto();
      desfazer33(); await pausa(200); await assenta35();
      ok('Uma parte: o Desfazer pergunta antes, como o do Concluir, quando o outro aparelho já usou as peças que ela pôs no estoque (ele ficaria negativo)',
        est === 6 && conf.length === 1 && /Atenção: hoje há 1 peça pronta deste produto, então o estoque vai ficar negativo\./.test(conf[0]) && bancoTexto() === antes, { est, conf });
      // 2 boas de 4 e "Não vou fazer"; o outro aparelho inicia a ordem da fila; Desfazer
      ord36('e6b-og', 'e6b-pf', 4, 621, { status: 'imprimindo', inicio: ha(100) }); ord36('e6b-oh', 'e6b-pf', 1, 622);
      await pausa(300); await assenta35(); await tela35('producao'); limparAvisos();
      opUmaParte('e6b-og'); campo36('boas', 2); opParteResto($$('#op-parte-resto .op-chip').find(b => b.dataset.v === 'nao')); await enviar36();
      doOutro36([{ c: 'ordens', i: 'e6b-oh', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] }]);
      conf.length = 0;
      const antes2 = bancoTexto();
      desfazer33(); await pausa(200); await assenta35();
      ok('Uma parte: o Desfazer pergunta antes quando o outro aparelho já iniciou outra ordem (as duas ficariam imprimindo)',
        conf.length === 1 && /^Já existe outra ordem imprimindo \(1× Peça E6B\)\. Desfazendo, as duas ficam imprimindo\./.test(conf[0]) && bancoTexto() === antes2, conf);
    } finally { window.confirm = confAntes; }
  });
  await tenta(['Nova ordem: a ordem do botão "faltam N" (o produto da sugestão, com a quantidade dela) leva o código fixo da sugestão',
    'Nova ordem: o botão "faltam N" nos dois aparelhos ao mesmo tempo entra uma vez só (o banco recusa a segunda pelo código da sugestão)'], async () => {
    prod36('e6b-vaso', 'Vaso E6B', 0, 5, [['e6b-p3', 10]], [], 1); prod36('e6b-pote', 'Pote E6B', 0, 4, [['e6b-p3', 10]], [], 1);
    await pausa(200); await assenta35(); await tela35('producao'); limparAvisos();
    const cod = codigoSugestao('e6b-vaso');
    opNovaOrdem(); opNovaProduto('e6b-vaso');
    const q = campoDoForm($('#modal form'), 'qtd').value;
    await enviar36();
    ok('Nova ordem: a ordem do botão "faltam N" (o produto da sugestão, com a quantidade dela) leva o código fixo da sugestão', q === '5' && !!noBanco('ordens', cod) && noBanco('ordens', cod).qtd === 5,
      { q, cod, ordens: linhas32(d => d.produtoId === 'e6b-vaso').map(l => l.d.id) });
    // o outro aparelho criou a ordem da mesma sugestão (o "+4" da faixa) e ela ainda não chegou aqui
    const cod2 = codigoSugestao('e6b-pote');
    opNovaOrdem(); opNovaProduto('e6b-pote');
    doOutro36([{ c: 'ordens', i: cod2, t: 'novo', d: { produtoId: 'e6b-pote', qtd: 4, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: agoraISO(), ordem: 700 } }], false);
    await enviar36();
    ok('Nova ordem: o botão "faltam N" nos dois aparelhos ao mesmo tempo entra uma vez só (o banco recusa a segunda pelo código da sugestão)', linhas32(d => d.produtoId === 'e6b-pote').length === 1,
      linhas32(d => d.produtoId === 'e6b-pote').map(l => l.d));
    await carregarTudo();
  });
  await tenta(['Registrar compra à vista: a mesma nota com um insumo sem valor nos dois aparelhos soma esse estoque uma vez só (a linha sem valor vai na gravação de uma linha com código), e o aviso diz o que ficou de fora'], async () => {
    await tela35('painel'); limparAvisos();
    cadNovaCompra(); cadNotaMarcar('fil', 'e6b-p2'); cadNotaMarcar('ins', 'e6b-cx');
    const it = cadNotaEst.itens[0], v = cadNotaValor(it), q = cadNotaEst.itens[1].q, cod = codigoCompra({ filamentoId: 'e6b-p2', data: hoje(), pesoG: it.q, valor: v });
    const cx0 = noBanco('insumos', 'e6b-cx').estoque, p0 = noBanco('filamentos', 'e6b-p2').estoqueG;
    // o outro aparelho registrou a mesma nota pouco antes (o mesmo código do rolo, e o saquinho), e o aviso ainda não chegou
    doOutro36([{ c: 'compras', i: cod, t: 'novo', d: { data: hoje(), filamentoId: 'e6b-p2', fornecedorId: 'e6-fo', pesoG: it.q, valor: v, precoKg: v / (it.q / 1000), obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: 'e6b-p2', t: 'mudar', p: [{ a: { estoqueG: it.q } }] }, { c: 'insumos', i: 'e6b-cx', t: 'mudar', p: [{ a: { estoque: q } }] }], false);
    cadNotaEst.conferido = true;
    await enviar36();
    ok('Registrar compra à vista: a mesma nota com um insumo sem valor nos dois aparelhos soma esse estoque uma vez só (a linha sem valor vai na gravação de uma linha com código), e o aviso diz o que ficou de fora',
      q > 0 && noBanco('insumos', 'e6b-cx').estoque === cx0 + q && noBanco('filamentos', 'e6b-p2').estoqueG === p0 + it.q &&
      avisos32().some(t => /^Nada desta compra foi gravado: outro aparelho já tinha registrado a compra de 1 kg de PETG Preto E6B pouco antes \(nada em dobro; Saquinho E6B ficou de fora junto\)\./.test(t)),
      { cx: [cx0, noBanco('insumos', 'e6b-cx').estoque, q], avisos: avisos32() });
    await carregarTudo();
  });
  await tenta(['Registrar compra à vista com uma linha recusada no meio: o aviso de sucesso some e fica só o que conta o que entrou'], async () => {
    await tela35('painel'); limparAvisos();
    cadNovaCompra(); ['e6b-p1', 'e6b-p2', 'e6b-p3'].forEach(id => { cadNotaMarcou = { k: '', t: 0 }; cadNotaMarcar('fil', id); });
    const meio = cadNotaConta()[1], cod = codigoCompra({ filamentoId: meio.it.id, data: hoje(), pesoG: meio.it.q, valor: meio.v });
    doOutro36([{ c: 'compras', i: cod, t: 'novo', d: { data: hoje(), filamentoId: meio.it.id, fornecedorId: 'e6-fo', pesoG: meio.it.q, valor: meio.v, precoKg: meio.v / (meio.it.q / 1000), obs: '', criadoEm: agoraISO() } },
      { c: 'filamentos', i: meio.it.id, t: 'mudar', p: [{ a: { estoqueG: meio.it.q } }] }], false);
    cadNotaEst.conferido = true;
    await enviar36();
    const av = avisos32();
    ok('Registrar compra à vista com uma linha recusada no meio: o aviso de sucesso some e fica só o que conta o que entrou', meio.it.id === 'e6b-p2' && !av.some(t => /^Compra registrada: 3 itens/.test(t)) && av.some(t => /^2 de 3 itens entraram/.test(t)), av);
    await carregarTudo();
  });
  await tenta(['Uma parte: o produto excluído no outro aparelho com a janela aberta: o aviso diz isso e a janela fecha, sem gravar nada'], async () => {
    prod36('e6b-pz', 'Peça Z E6B', 1, 0, [['e6b-p3', 10]], [], 1);
    ord36('e6b-oz', 'e6b-pz', 4, 630, { status: 'imprimindo', inicio: ha(100) });
    await pausa(200); await assenta35(); await tela35('producao'); limparAvisos();
    opUmaParte('e6b-oz'); campo36('boas', 1); opPartePasso('ruins', 1);
    doOutro36([{ c: 'produtos', i: 'e6b-pz', t: 'apagar' }]);
    const antes = bancoTexto();
    await enviar36();
    ok('Uma parte: o produto excluído no outro aparelho com a janela aberta: o aviso diz isso e a janela fecha, sem gravar nada',
      !$('#modal.open') && bancoTexto() === antes && avisos32().some(t => /O produto desta ordem foi excluído no outro aparelho/.test(t)), avisos32());
    fechar35();
  });
  await tenta(['Excluir uma compra registrada no boleto: a pergunta fala do boleto, e "Excluir a compra e o boleto" tira os dois numa gravação só'], async () => {
    await tela35('painel'); limparAvisos();
    cadComprei('fil', 'e6b-p3'); cadPagar($('#modal .cad-pag button[data-pag="boleto"]')); await enviar36();
    const c = linhas32(d => d.filamentoId === 'e6b-p3' && /^cp-/.test(d.id)).map(l => l.d).sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))[0] || {};
    const conta = noBanco('contas', codigoBoleto(c.id)), g0 = seqGrupo;
    cadExcluirCompra(c.id); await pausa(100);
    const pq = pergunta33();
    if (pq) resposta33('Excluir a compra e o boleto');
    await pausa(200); await assenta35();
    ok('Excluir uma compra registrada no boleto: a pergunta fala do boleto, e "Excluir a compra e o boleto" tira os dois numa gravação só',
      !!conta && !!pq && pq.titulo === 'Excluir a compra' && /O boleto dela/.test(pq.texto) && !noBanco('compras', c.id) && !noBanco('contas', conta.id) && seqGrupo - g0 === 1, { conta: !!conta, pq, c: c.id, grupos: seqGrupo - g0 });
  });
  await tenta(['Filamento novo: "Cadastrar outro com o mesmo nome" depois de o do outro aparelho chegar com a janela aberta grava o filamento e a compra (com o próximo código)'], async () => {
    await tela35('filamentos'); limparAvisos();
    cadEditarFilamento(); cadFilNovoCor('#e45c9c', 'Rosa'); campo36('valor', '100');
    const id = codigoFilamento('PLA Rosa');
    doOutro36([{ c: 'filamentos', i: id, t: 'novo', d: { nome: 'PLA Rosa', tipo: 'PLA', cor: '#e45c9c', precoKg: 95, estoqueG: 300 } }]);
    $('#modal form').requestSubmit(); await pausa(100);
    const pq = pergunta33();
    if (pq) resposta33('Cadastrar outro com o mesmo nome');
    await pausa(150); await assenta35();
    const fs = linhas32(d => d.nome === 'PLA Rosa').map(l => l.d), outro = fs.find(f => f.id !== id) || {};
    ok('Filamento novo: "Cadastrar outro com o mesmo nome" depois de o do outro aparelho chegar com a janela aberta grava o filamento e a compra (com o próximo código)',
      !!pq && fs.length === 2 && outro.estoqueG === 1000 && outro.precoKg === 100 && linhas32(d => d.filamentoId === outro.id && /^cp-/.test(d.id)).length === 1, { pq: pq && pq.titulo, fs });
    fechar35();
  });
  await tenta(['Registrar compra: a linha de insumo sem valor avisa que o custo não muda e nada entra no Financeiro, e o total fica também no rodapé, ao lado do Registrar'], async () => {
    await tela35('painel');
    cadNovaCompra(); cadNotaMarcar('fil', 'e6b-p1'); cadNotaMarcou = { k: '', t: 0 }; cadNotaMarcar('ins', 'e6b-cx'); cadPagar($('#modal .cad-pag button[data-pag="boleto"]'));
    const origem = txt35($('#cadNO1')), rod = txt35($('#modal .actions #cadNotaRodape'));
    ok('Registrar compra: a linha de insumo sem valor avisa que o custo não muda e nada entra no Financeiro, e o total fica também no rodapé, ao lado do Registrar',
      /sem valor pago: o custo médio não muda e nada entra no Financeiro/.test(origem) && /^2 itens · R\$\s[\d.,]+ · boleto vence /.test(rod), { origem, rod });
    fechar35();
  });
  await tenta(['Nova ordem: o produto que já vem escolhido fica entre os 4 primeiros botões (no celular só esses aparecem), aceso'], async () => {
    await tela35('producao');
    opNovaOrdem(); const ids = $$('#op-prod .op-chip').map(b => b.dataset.id); fechar35();
    const alvo = ids[5] || ids[4];
    opNovaOrdem(alvo);
    const ids2 = $$('#op-prod .op-chip').map(b => b.dataset.id), on = $$('#op-prod .op-chip.on').map(b => b.dataset.id);
    ok('Nova ordem: o produto que já vem escolhido fica entre os 4 primeiros botões (no celular só esses aparecem), aceso', ids.length >= 5 && ids2.indexOf(alvo) >= 0 && ids2.indexOf(alvo) < 4 && on.join() === alvo, { ids, ids2, alvo });
    fechar35();
  });
  await tenta(['Nova ordem: os atalhos da quantidade não são desenhados de novo a cada clique (só a marca muda): o clique logo em seguida, no vizinho, vale'], async () => {
    opNovaOrdem('e6-lua');
    const b1 = $$('#op-qtds .op-chip').find(b => b.dataset.n === '1');
    opNovaQtd(b1);
    const b2 = $$('#op-qtds .op-chip').find(b => b.dataset.n === '2');
    ok('Nova ordem: os atalhos da quantidade não são desenhados de novo a cada clique (só a marca muda): o clique logo em seguida, no vizinho, vale',
      b1.isConnected && b1.classList.contains('on') && campoDoForm($('#modal form'), 'qtd').value === '1' && !!b2 && !b2.classList.contains('on'), { conectado: b1.isConnected });
    fechar35();
  });
  await tenta(['Registrar compra (computador): a lista ao lado fica parada ao pôr e tirar itens (os mesmos botões, no mesmo lugar, e "+ filamento novo" continua lá)'], async () => {
    await tela35('painel');
    cadNovaCompra();
    const bts = () => $$('#modal .cad-n-mats-l button'), pos = () => bts().map(b => b.offsetTop).join(), antes = bts(), p0 = pos();
    cadNotaMarcar('fil', 'e6b-p1'); cadNotaMarcar('fil', 'e6b-p2'); cadNotaMarcou = { k: '', t: 0 }; cadNotaMarcar('fil', 'e6b-p1');
    const depois = bts();
    ok('Registrar compra (computador): a lista ao lado fica parada ao pôr e tirar itens (os mesmos botões, no mesmo lugar, e "+ filamento novo" continua lá)',
      antes.length === depois.length && antes.every((b, i) => b === depois[i] && b.isConnected) && pos() === p0 && depois.some(b => /filamento novo/.test(b.textContent)) && cadNotaEst.itens.map(i => i.id).join() === 'e6b-p2',
      { n: [antes.length, depois.length], p: [p0, pos()] });
    fechar35();
  });
  await tenta(['Filamento novo e nota pelo teclado: o botão apertado continua com o cursor depois de a janela ser desenhada de novo (o Tab segue dali)'], async () => {
    await tela35('filamentos');
    cadEditarFilamento();
    const petg = $('#cadFilNovo .cad-fn-tipos .cad-ficha[data-k="PETG"]'); petg.focus(); petg.click();
    const a1 = document.activeElement, ok1 = !!a1 && a1.matches('#cadFilNovo .cad-ficha[data-k="PETG"]') && a1.classList.contains('on');
    fechar35();
    await tela35('painel');
    cadNovaCompra(); cadNotaMarcou = { k: '', t: 0 }; cadNotaMarcar('fil', 'e6b-p1');
    const kg2 = $('#modal .cad-n-peso button[data-g="2000"]'); kg2.focus(); kg2.click();
    const a2 = document.activeElement, ok2 = !!a2 && a2.matches('#modal .cad-n-peso button[data-g="2000"]') && a2.classList.contains('on');
    ok('Filamento novo e nota pelo teclado: o botão apertado continua com o cursor depois de a janela ser desenhada de novo (o Tab segue dali)', ok1 && ok2,
      { a1: a1 && a1.outerHTML.slice(0, 90), a2: a2 && a2.outerHTML.slice(0, 90) });
    fechar35();
  });
  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 37. versão 22, etapa 6: Corrigir uma compra lançada errada (o preço médio refeito sozinho quando dá para ter certeza, senão a janela pede
  // o preço; a diferença do peso como soma; o banco confere o preço que a janela mostrava; o boleto acompanha), a última marca de quem fez no
  // próprio registro (na mesma gravação; sem pessoa ligada ao acesso, nenhuma), o aviso com o nome do que chega do outro aparelho pelo canal
  // ao vivo, a janela que volta com o que foi digitado depois de uma recusa, as outras listas em cartões no celular (aqui a estrutura; o
  // tamanho fica para t-etapa6.mjs) e mais de uma impressora (com 1, a previsão igual à da versão 21 em 300 filas sorteadas). Banco limpo;
  // o "outro PC" grava no banco local (doOutro37); aoVivo37 faz a mudança chegar como pelo canal ao vivo. Elis é a pessoa ligada ao acesso
  // deste aparelho (no modo demonstração, EU.id = 'demo'); Mateus, a do outro.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY);
  await carregarTudo(); await tela35('painel'); limparAvisos();
  // a fila de sempre, pela posição (desde a versão 26 com a fila pela data de entrega desligada; a fila pela data fica na seção 40, com as
  // mesmas 300 filas sorteadas)
  S.config.filaPelaEntrega = false; saveMeta('config');
  window.confirm = () => true;
  let n37 = 1700;
  const doOutro37 = (ops, chega = true) => { outroPC([{ n: ++n37, ops }]); if (chega) ops.forEach(op => chegar35b(op.c, op.i)); };
  const aoVivo37 = (c, i) => { const e = DBDemo._ler(), l = e.linhas[c + '/' + i]; aplicarRemoto({ tipo: 'UPSERT', colecao: c, id: i, dados: l.d, versao: l.v, atualizado_em: l.e, aoVivo: true }); };
  const enviar37 = async () => { $('#modal form').requestSubmit(); await pausa(80); await assenta35(); await pausa(150); };
  const campo37 = (k, v) => { const el = campoDoForm($('#modal form'), k); el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const valor37 = k => { const el = $('#modal.open form') && campoDoForm($('#modal form'), k); return el ? el.value : null; };
  const botaoAviso37 = rot => $$('#toasts .toast.com-acao button').find(b => b.textContent === rot);
  const linhaNaTela37 = id => $$('#main tr').find(tr => tr.dataset.id === id);
  const valorNaLinha37 = (k, v) => { const el = $('#cadNV' + k); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const ultimaDe37 = f => linhas32(d => d.filamentoId === f && /^cp-/.test(String(d.id))).map(l => l.d).sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))[0] || {};
  const euAntes37 = EU.id;
  put('pessoas', { id: 'pe-elis', nome: 'Elis', valorHora: 0, acesso: EU.id });
  put('pessoas', { id: 'pe-mateus', nome: 'Mateus', valorHora: 0, acesso: 'acesso-do-mateus' });
  put('fornecedores', { id: 'e7-fo', nome: 'Voolt E7', contato: '', obs: '' });
  const fil37 = (id, nome, precoKg, estoqueG) => put('filamentos', { id, nome, tipo: 'PLA', cor: '#444444', precoKg, estoqueG });
  fil37('e7-preto', 'PLA Preto E7', 104, 165); fil37('e7-branco', 'PLA Branco E7', 98, 1840); fil37('e7-azul', 'PLA Azul E7', 99, 900); fil37('e7-cinza', 'PLA Cinza E7', 97, 930);
  const prod37 = (id, nome, estoque, mats, horas) => put('produtos', { id, nome, estoque, estoqueMinimo: 0, materiais: mats.map(([filamentoId, pesoG]) => ({ filamentoId, pesoG })), insumos: [], horas, maoObra: [], precos: { direta: 30 } });
  prod37('e7-chave', 'Chaveiro E7', 10, [['e7-preto', 9]], 0.5); prod37('e7-vaso', 'Vaso E7', 5, [['e7-azul', 50]], 2); prod37('e7-lua', 'Lua E7', 3, [['e7-cinza', 40]], 3);
  const ord37 = (id, produtoId, qtd, ordem, extra = {}) => put('ordens', { id, produtoId, qtd, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(300), ordem, ...extra });
  const conta37 = (id, descricao, valor) => put('contas', { id, tipo: 'pagar', descricao, valor, vencimento: hoje(), categoria: 'Energia', fornecedorId: '', clienteId: '', origem: '', origemId: '', parte: '', recorrente: false,
    obs: '', serie: '', diaVenc: 1, jaNoCaixa: false, pagoEm: '', valorPago: 0, lancamentoId: '', criadoEm: ha(5000) });
  conta37('e7-luz', 'Conta de luz E7', 312.4); conta37('e7-net', 'Internet E7', 99.9); conta37('e7-agua', 'Água E7', 80);
  await pausa(300); await assenta35();

  /* ---- Corrigir uma compra lançada errada ---- */
  await tenta(['Corrigir compra: o aviso logo depois de registrar a compra de um rolo tem Corrigir (e o preço médio novo no texto)',
    'Corrigir compra: a janela abre com o valor pago, o peso, o fornecedor e a data já preenchidos, o cursor no valor, e sem pedir o preço médio (a compra é a última e o preço ainda é o que ela deixou)',
    'Corrigir compra: refaz o preço médio como se a compra tivesse sido lançada certa (a conta do registrarCompra, a partir do preço e do estoque de antes dela), numa gravação só, e a compra guarda o valor e o precoDepois novos'], async () => {
    await tela35('painel'); limparAvisos();
    cadComprei('fil', 'e7-preto'); campo37('valor', '1045');
    $('#modal form').requestSubmit(); await pausa(100);
    if (pergunta33()) resposta33('Registrar assim mesmo');
    await assenta35(); await pausa(100);
    const f0 = noBanco('filamentos', 'e7-preto'), aviso = $$('#toasts .toast.com-acao').map(t => t.textContent).join(' | '), bt = botaoAviso37('Corrigir');
    ok('Corrigir compra: o aviso logo depois de registrar a compra de um rolo tem Corrigir (e o preço médio novo no texto)', !!bt && aviso.includes('Preço médio: ' + brl(f0.precoKg)), { aviso, preco: f0.precoKg });
    bt.click(); await pausa(100);
    const c = ultimaDe37('e7-preto'), form = $('#modal form');
    ok('Corrigir compra: a janela abre com o valor pago, o peso, o fornecedor e a data já preenchidos, o cursor no valor, e sem pedir o preço médio (a compra é a última e o preço ainda é o que ela deixou)',
      titulo35() === 'Corrigir compra' && c.valor === 1045 && valor37('valor') === '1045,00' && valor37('pesoG') === '1000' && valor37('fornecedorId') === (c.fornecedorId || '') && valor37('data') === c.data &&
      !campoDoForm(form, 'precoKg') && document.activeElement === campoDoForm(form, 'valor'), { t: titulo35(), v: valor37('valor'), p: valor37('pesoG'), d: valor37('data'), c });
    const s0 = seqGrupo, esperado = arred((Math.max(0, c.estAntes) / 1000 * c.precoAntes + 104.5) / ((c.estAntes + 1000) / 1000), 2);
    campo37('valor', '104,50');
    await enviar37();
    const f1 = noBanco('filamentos', 'e7-preto'), c1 = noBanco('compras', c.id) || {};
    ok('Corrigir compra: refaz o preço médio como se a compra tivesse sido lançada certa (a conta do registrarCompra, a partir do preço e do estoque de antes dela), numa gravação só, e a compra guarda o valor e o precoDepois novos',
      seqGrupo - s0 === 1 && esperado === 104.43 && f1.precoKg === esperado && f1.estoqueG === f0.estoqueG && c1.valor === 104.5 && c1.precoDepois === esperado && c1.precoAntes === 104 && c1.estAntes === 165 && !$('#modal.open'),
      { grupos: seqGrupo - s0, esperado, f1, c1 });
  });
  // (correção da revisão: compara com o que o banco grava pelo registrarCompra lançado certo, a média que ele manda ao banco aplicada pela regra do
  // banco; antes comparava com a conta de antes do put, que não é a que fica gravada)
  await tenta(['Corrigir compra: o preço refeito é igual ao que o banco grava pelo registrarCompra com o valor e o peso certos, em 300 compras sorteadas'], async () => {
    const putReal = put, difs = [];
    let media = null;
    try {
      put = (col, rec, opts = {}) => { if (col === 'filamentos') media = opts.media || null; return rec; };   // nada é gravado: só as contas
      for (let k = 0; k < 300; k++) {
        const est = [0, 165, 930, 2100, -40, 12.5][k % 6] + (k % 7) * 37, preco = 50 + (k * 37) % 160 + (k % 3) * 0.33, g = [250, 500, 1000, 2000, 750][k % 5], g2 = [250, 500, 1000, 2000, 1500][(k + 2) % 5];
        const certo = arred(20 + (k * 53) % 400 + (k % 4) * 0.25, 2), errado = arred(certo * [10, 0.1, 2, 0][k % 4] + 1, 2);
        const f = { id: 'e7-sim', nome: 'Sim', precoKg: preco, estoqueG: est };
        S.filamentos.push(f);
        media = null;
        registrarCompra({ id: 'e7-sim-a', filamentoId: 'e7-sim', pesoG: g2, valor: certo });
        const viaCerta = media ? bancoAplicarPassos({ precoKg: preco, estoqueG: est }, [{ m: [media] }]).precoKg : null;
        f.precoKg = preco; f.estoqueG = est;
        const c = registrarCompra({ id: 'e7-sim-b', filamentoId: 'e7-sim', pesoG: g, valor: errado });
        S.filamentos.splice(S.filamentos.indexOf(f), 1);
        const refeito = precoRefeito(c, g2, certo);
        if (refeito !== viaCerta) difs.push({ k, est, preco, g, g2, certo, errado, refeito, viaCerta });
      }
    } finally { put = putReal; }
    ok('Corrigir compra: o preço refeito é igual ao que o banco grava pelo registrarCompra com o valor e o peso certos, em 300 compras sorteadas', !difs.length, difs.slice(0, 3));
  });
  await tenta(['Corrigir compra: a compra antiga (sem o preço de antes, como as da versão 15) pede o preço médio de depois da correção, já preenchido com o de hoje, e grava o preço que a pessoa conferiu',
    'Corrigir compra: com outra compra do mesmo filamento depois dela (ou o preço mudado à mão), também pede o preço, e a linha de Compras tem Corrigir (a de um filamento excluído, não)'], async () => {
    put('compras', { id: 'e7-c-antiga', data: addDias(hoje(), -20), filamentoId: 'e7-branco', fornecedorId: 'e7-fo', pesoG: 1000, valor: 98, precoKg: 98, obs: '', criadoEm: ha(20 * 1440) });
    registrarCompra({ id: 'e7-c-az1', data: hoje(), filamentoId: 'e7-azul', fornecedorId: 'e7-fo', pesoG: 1000, valor: 99 }); novoGrupo();
    registrarCompra({ id: 'e7-c-az2', data: hoje(), filamentoId: 'e7-azul', fornecedorId: 'e7-fo', pesoG: 1000, valor: 101 }); novoGrupo();
    put('filamentos', { id: 'e7-some', nome: 'PLA Some E7', tipo: 'PLA', cor: '#999999', precoKg: 90, estoqueG: 500 });
    registrarCompra({ id: 'e7-c-some', data: hoje(), filamentoId: 'e7-some', fornecedorId: '', pesoG: 500, valor: 45 }); novoGrupo();
    rm('filamentos', 'e7-some');
    await pausa(200); await assenta35(); await tela35('compras');
    const corrigir = id => { const tr = linhaNaTela37(id); return tr && tr.querySelector('button[onclick^="cadCorrigirCompra"]'); };
    const temBotao = !!corrigir('e7-c-antiga') && !!corrigir('e7-c-az1') && !corrigir('e7-c-some');
    corrigir('e7-c-antiga').click(); await pausa(100);
    const p = campoDoForm($('#modal form'), 'precoKg'), hoje0 = noBanco('filamentos', 'e7-branco').precoKg, e0 = noBanco('filamentos', 'e7-branco').estoqueG;
    const pede = !!p && numTexto(p.value) === hoje0 && /Compra antiga: confira o preço médio por kg que deve ficar\./.test(txt35($('#modal form')));
    campo37('valor', '120'); campo37('precoKg', '99,5');
    await enviar37();
    const b1 = noBanco('filamentos', 'e7-branco');
    ok('Corrigir compra: a compra antiga (sem o preço de antes, como as da versão 15) pede o preço médio de depois da correção, já preenchido com o de hoje, e grava o preço que a pessoa conferiu',
      pede && b1.precoKg === 99.5 && b1.estoqueG === e0 && noBanco('compras', 'e7-c-antiga').valor === 120 && noBanco('compras', 'e7-c-antiga').precoDepois === 99.5, { pede, b1, hoje0 });
    cadCorrigirCompra('e7-c-az1');
    const depois = !!campoDoForm($('#modal form'), 'precoKg') && /Houve outra compra ou mudança de preço depois desta/.test(txt35($('#modal form')));
    fechar35();
    put('filamentos', { ...byId('filamentos', 'e7-azul'), precoKg: 102 });                  // o preço mudado à mão (Editar filamento)
    await pausa(150); await assenta35();
    cadCorrigirCompra('e7-c-az2');
    const mao = !!campoDoForm($('#modal form'), 'precoKg');
    fechar35();
    ok('Corrigir compra: com outra compra do mesmo filamento depois dela (ou o preço mudado à mão), também pede o preço, e a linha de Compras tem Corrigir (a de um filamento excluído, não)', temBotao && depois && mao, { temBotao, depois, mao });
  });
  await tenta(['Corrigir compra: a diferença do peso entra como soma no banco (o outro aparelho gastou filamento no meio tempo, e isso continua valendo)'], async () => {
    registrarCompra({ id: 'e7-c-cinza', data: hoje(), filamentoId: 'e7-cinza', fornecedorId: 'e7-fo', pesoG: 1000, valor: 97 }); novoGrupo();
    await pausa(200); await assenta35(); await tela35('compras');
    cadCorrigirCompra('e7-c-cinza');
    const e0 = noBanco('filamentos', 'e7-cinza').estoqueG;
    doOutro37([{ c: 'filamentos', i: 'e7-cinza', t: 'mudar', p: [{ a: { estoqueG: -100 } }] }], false);   // gastou 100 g e ainda não chegou aqui
    campo37('pesoG', '500'); campo37('valor', '48,50');
    await enviar37();
    const e1 = noBanco('filamentos', 'e7-cinza').estoqueG;
    ok('Corrigir compra: a diferença do peso entra como soma no banco (o outro aparelho gastou filamento no meio tempo, e isso continua valendo)',
      e1 === arred(e0 - 100 - 500, 2) && byId('filamentos', 'e7-cinza').estoqueG === e1 && noBanco('compras', 'e7-c-cinza').pesoG === 500, { e0, e1 });
  });
  await tenta(['Corrigir compra: o outro aparelho mudou o preço do filamento com a janela aberta (e isso ainda não tinha chegado): o banco confere o preço que a janela mostrava, nada entra, e a janela volta com o que foi digitado, agora pedindo o preço',
    'Corrigir compra: o preço mudou com a janela aberta e já chegou aqui: ao salvar, nada entra e a janela volta com o que foi digitado, pedindo o preço'], async () => {
    await tela35('compras'); limparAvisos();
    const c = ultimaDe37('e7-preto');
    cadCorrigirCompra(c.id);
    const certo0 = !campoDoForm($('#modal form'), 'precoKg');
    doOutro37([{ c: 'filamentos', i: 'e7-preto', t: 'mudar', p: [{ s: { precoKg: 110 } }] }], false);
    campo37('valor', '105');
    const antes = bancoTexto();
    await enviar37();
    const volta = { aberta: titulo35(), v: valor37('valor'), preco: valor37('precoKg'), nota: txt35($('#modal .form-voltou')), avisos: avisos32() };
    ok('Corrigir compra: o outro aparelho mudou o preço do filamento com a janela aberta (e isso ainda não tinha chegado): o banco confere o preço que a janela mostrava, nada entra, e a janela volta com o que foi digitado, agora pedindo o preço',
      certo0 && bancoTexto() === antes && volta.aberta === 'Corrigir compra' && volta.v === '105' && numTexto(volta.preco) === 110 &&
      /^Outro aparelho mudou o filamento “PLA Preto E7” pouco antes\. Esta alteração não foi gravada: a janela voltou com o que você digitou/.test(volta.nota), volta);
    fechar35(); limparAvisos();
    cadCorrigirCompra(c.id);
    campo37('valor', '106'); campo37('precoKg', '108');
    doOutro37([{ c: 'filamentos', i: 'e7-preto', t: 'mudar', p: [{ s: { precoKg: 111 } }] }]);       // chegou com a janela aberta
    const antes2 = bancoTexto();
    await enviar37();
    const volta2 = { aberta: titulo35(), v: valor37('valor'), preco: valor37('precoKg'), nota: txt35($('#modal .form-voltou')) };
    ok('Corrigir compra: o preço mudou com a janela aberta e já chegou aqui: ao salvar, nada entra e a janela volta com o que foi digitado, pedindo o preço',
      bancoTexto() === antes2 && volta2.aberta === 'Corrigir compra' && volta2.v === '106' && volta2.preco !== null && /^O preço médio de PLA Preto E7 mudou no outro aparelho enquanto esta janela estava aberta\. Nada foi gravado: a janela voltou/.test(volta2.nota), volta2);
    fechar35();
  });
  await tenta(['Corrigir compra: o boleto em aberto da compra acompanha a correção, na mesma gravação', 'Corrigir compra: numa nota com vários itens no boleto, o boleto muda só a diferença',
    'Corrigir compra: o boleto já pago não muda, e o aviso manda acertar em Contas'], async () => {
    await tela35('painel'); limparAvisos();
    cadComprei('fil', 'e7-azul'); campo37('valor', '99'); cadPagar($('#modal .cad-pag button[data-pag="boleto"]'));
    $('#modal form').requestSubmit(); await pausa(100); if (pergunta33()) resposta33('Registrar assim mesmo'); await assenta35(); await pausa(100);
    const c = ultimaDe37('e7-azul'), conta = noBanco('contas', codigoBoleto(c.id)) || {};
    cadCorrigirCompra(c.id); campo37('valor', '89'); if (campoDoForm($('#modal form'), 'precoKg')) campo37('precoKg', '98');
    const s0 = seqGrupo;
    await enviar37();
    if (pergunta33()) { resposta33('Registrar assim mesmo'); await assenta35(); }
    ok('Corrigir compra: o boleto em aberto da compra acompanha a correção, na mesma gravação', conta.valor === 99 && (noBanco('contas', conta.id) || {}).valor === 89 && seqGrupo - s0 === 1 && noBanco('compras', c.id).valor === 89,
      { conta, agora: noBanco('contas', conta.id), grupos: seqGrupo - s0 });
    // a nota com dois rolos no boleto: o boleto leva o menor código das linhas; corrigir a compra de código maior muda o boleto pela diferença
    limparAvisos();
    cadNovaCompra(); cadNotaMarcar('fil', 'e7-branco'); cadNotaMarcou = { k: '', t: 0 }; cadNotaMarcar('fil', 'e7-cinza');
    valorNaLinha37(0, '98'); valorNaLinha37(1, '97'); cadPagar($('#modal .cad-pag button[data-pag="boleto"]')); cadNotaEst.conferido = true;
    await enviar37();
    const cs = linhas32(d => /^cp-/.test(String(d.id)) && (d.filamentoId === 'e7-branco' || d.filamentoId === 'e7-cinza') && Date.now() - Date.parse(d.criadoEm) < 20000).map(l => l.d).sort((a, b) => (a.id < b.id ? -1 : 1));
    const bl = noBanco('contas', codigoBoleto(cs[0] && cs[0].id)) || {}, maior = cs[1] || {};
    cadCorrigirCompra(maior.id); campo37('valor', String(maior.valor + 10).replace('.', ','));
    if (campoDoForm($('#modal form'), 'precoKg')) campo37('precoKg', '100');
    await enviar37();
    if (pergunta33()) { resposta33('Registrar assim mesmo'); await assenta35(); }
    ok('Corrigir compra: numa nota com vários itens no boleto, o boleto muda só a diferença', cs.length === 2 && bl.valor === 195 && arred((noBanco('contas', bl.id) || {}).valor, 2) === 205, { cs: cs.map(x => [x.id, x.valor]), bl, agora: noBanco('contas', bl.id) });
    // o boleto pago não muda
    pagarConta(byId('contas', conta.id)); novoGrupo(); await pausa(150); await assenta35(); limparAvisos();
    cadCorrigirCompra(c.id); campo37('valor', '95'); if (campoDoForm($('#modal form'), 'precoKg')) campo37('precoKg', '98');
    await enviar37();
    if (pergunta33()) { resposta33('Registrar assim mesmo'); await assenta35(); }
    ok('Corrigir compra: o boleto já pago não muda, e o aviso manda acertar em Contas', (noBanco('contas', conta.id) || {}).valor === 89 && noBanco('compras', c.id).valor === 95 && avisos32().some(t => /O boleto dela já foi pago: acerte o valor em Contas/.test(t)),
      { conta: noBanco('contas', conta.id), avisos: avisos32() });
  });

  /* ---- A última marca de quem fez ---- */
  await tenta(['Marca de quem fez: iniciar, concluir, registrar a falha, a compra e o pedido e pagar a conta guardam a pessoa deste acesso e o carimbo da ação no próprio registro, na mesma gravação da ação (nenhum grupo a mais)',
    'Marca de quem fez: sem pessoa ligada ao acesso, nenhuma marca (nem campo vazio)',
    'Marca de quem fez: voltar a ordem para a fila e desfazer o pagamento tiram a marca; uma marca com outro carimbo (uma aba antiga refez a ação sem marcar) não mostra nome'], async () => {
    ord37('e7-o1', 'e7-chave', 4, 801); ord37('e7-o2', 'e7-chave', 2, 802);
    await pausa(200); await assenta35();
    const grupos = fn => { novoGrupo(); const s0 = seqGrupo; const r = fn(); novoGrupo(); return [seqGrupo - s0, r]; };
    const [gi] = grupos(() => iniciarOrdem(byId('ordens', 'e7-o1')));
    const oi = copia(byId('ordens', 'e7-o1'));
    const [gc] = grupos(() => concluirOrdem(byId('ordens', 'e7-o1')));
    const oc = copia(byId('ordens', 'e7-o1'));
    const [gf, fa] = grupos(() => registrarFalha({ produtoId: 'e7-chave', filamentoId: 'e7-preto', gramas: 12, motivo: 'Entupimento' }));
    const [gk, cp] = grupos(() => registrarCompra({ id: 'e7-c-marca', filamentoId: 'e7-preto', fornecedorId: 'e7-fo', pesoG: 1000, valor: 104 }));
    const [gv, ve] = grupos(() => registrarVenda({ canalId: 'direta', itens: [{ produtoId: 'e7-vaso', qtd: 2, precoUnit: 30 }] }));
    const [gp] = grupos(() => pagarConta(byId('contas', 'e7-luz')));
    await pausa(200); await assenta35();
    const m = (r, campo, em) => !!r && !!r[campo] && r[campo].p === 'pe-elis' && r[campo].em === em;
    const bOi = noBanco('ordens', 'e7-o1'), bFa = noBanco('falhas', fa.id), bCp = noBanco('compras', cp.id), bVe = noBanco('vendas', ve.id), bCt = noBanco('contas', 'e7-luz');
    ok('Marca de quem fez: iniciar, concluir, registrar a falha, a compra e o pedido e pagar a conta guardam a pessoa deste acesso e o carimbo da ação no próprio registro, na mesma gravação da ação (nenhum grupo a mais)',
      [gi, gc, gf, gk, gv, gp].every(n => n === 1) && m(oi, 'inicioPor', oi.inicio) && m(oc, 'fimPor', oc.fimImpressaoEm) && m(bOi, 'inicioPor', bOi.inicio) && m(bOi, 'fimPor', bOi.fimImpressaoEm) &&
      m(bFa, 'criadoPor', bFa.criadoEm) && m(bCp, 'criadoPor', bCp.criadoEm) && m(bVe, 'criadoPor', bVe.criadoEm) && m(bCt, 'pagoPor', bCt.pagoEm), { grupos: [gi, gc, gf, gk, gv, gp], oi: oi.inicioPor, bFa: bFa && bFa.criadoPor, bCt: bCt && bCt.pagoPor });
    EU.id = 'acesso-sem-pessoa';
    let sem = null;
    try {
      iniciarOrdem(byId('ordens', 'e7-o2')); novoGrupo();
      const f2 = registrarFalha({ produtoId: 'e7-chave', filamentoId: 'e7-preto', gramas: 5, motivo: 'Outro' }); novoGrupo();
      await pausa(200); await assenta35();
      sem = [noBanco('ordens', 'e7-o2'), noBanco('falhas', f2.id), quemUsaId()];
    } finally { EU.id = euAntes37; }
    ok('Marca de quem fez: sem pessoa ligada ao acesso, nenhuma marca (nem campo vazio)', !!sem && !('inicioPor' in sem[0]) && !('criadoPor' in sem[1]) && sem[0].status === 'imprimindo' && sem[2] === '' && quemUsaId() === 'pe-elis', sem);
    reabrirOrdem(byId('ordens', 'e7-o1'), 'fila'); novoGrupo();
    desfazerPagamento(byId('contas', 'e7-luz')); novoGrupo();
    await pausa(200); await assenta35();
    const r1 = noBanco('ordens', 'e7-o1'), r2 = noBanco('contas', 'e7-luz');
    ok('Marca de quem fez: voltar a ordem para a fila e desfazer o pagamento tiram a marca; uma marca com outro carimbo (uma aba antiga refez a ação sem marcar) não mostra nome',
      !('inicioPor' in r1) && !('fimPor' in r1) && !('pagoPor' in r2) && nomeDaMarca({ p: 'pe-elis', em: 'a' }, 'a') === 'Elis' && nomeDaMarca({ p: 'pe-elis', em: 'a' }, 'b') === '' && nomeDaMarca(null, 'a') === '' &&
      nomeDaMarca({ p: 'pe-sumida', em: 'a' }, 'a') === '', { r1, r2 });
  });
  await tenta(['Marca de quem fez na tela: "iniciada por Elis, 14h10" no bloco Na impressora, "concluída por" nas concluídas, "impressa por" no acabamento, "por Elis" na compra, na falha e no pedido, e "paga em ... por Elis" na conta',
    'Marca de quem fez na tela: o registro sem marca (antigo, ou de quem não tem pessoa ligada) não mostra nome nenhum'], async () => {
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    ord37('e7-o3', 'e7-chave', 3, 803);
    prod37('e7-noel', 'Noel E7', 2, [['e7-branco', 20]], 1); put('produtos', { ...byId('produtos', 'e7-noel'), acabamento: true, etapasAcabamento: 'pintar' });
    ord37('e7-o4', 'e7-noel', 1, 804);
    await pausa(200); await assenta35();
    iniciarOrdem(byId('ordens', 'e7-o4')); novoGrupo(); concluirOrdem(byId('ordens', 'e7-o4')); novoGrupo();     // vai para o acabamento
    iniciarOrdem(byId('ordens', 'e7-o3')); novoGrupo();
    pagarConta(byId('contas', 'e7-net')); novoGrupo();
    await pausa(200); await assenta35();
    await tela35('producao');
    const blocoTxt = txt35($('#op-imp .op-por')), acab = txt35($('#op-emacab')), feitas = txt35($('#op-feitas'));
    await tela35('compras'); const compra = txt35(linhaNaTela37('e7-c-marca'));
    await tela35('falhas'); const falhas = txt35($('#op-falhas'));
    await tela35('vendas'); const vendas = txt35($('#comPainelMes'));
    ctaAba = 'pagas'; await tela35('contas'); const contas = txt35($('#main .panel:last-child')); ctaAba = 'pagar';
    ok('Marca de quem fez na tela: "iniciada por Elis, 14h10" no bloco Na impressora, "concluída por" nas concluídas, "impressa por" no acabamento, "por Elis" na compra, na falha e no pedido, e "paga em ... por Elis" na conta',
      /^iniciada por Elis, \d{1,2}h\d{2}$/.test(blocoTxt) && /impressa por Elis/.test(acab) && /concluída por Elis/.test(feitas) && /por Elis/.test(compra) && /por Elis/.test(falhas) && /por Elis/.test(vendas) && /paga em \d\d\/\d\d\/\d{4} por Elis/.test(contas),
      { blocoTxt, acab: acab.slice(0, 160), compra, contas: contas.slice(0, 200) });
    // uma ordem antiga (sem marca) imprimindo, e uma compra sem marca
    concluirOrdem(byId('ordens', 'e7-o3')); novoGrupo();
    ord37('e7-o5', 'e7-chave', 1, 805, { status: 'imprimindo', inicio: ha(30) });
    put('compras', { id: 'e7-c-semmarca', data: hoje(), filamentoId: 'e7-preto', fornecedorId: 'e7-fo', pesoG: 1000, valor: 104, precoKg: 104, obs: '', criadoEm: ha(10) });
    await pausa(200); await assenta35();
    await tela35('producao'); const semBloco = !$('#op-imp .op-por') && !!$('#op-imp');
    await tela35('compras'); const semCompra = !/por /.test(txt35(linhaNaTela37('e7-c-semmarca')).replace(/\d+,\d+\/kg/g, ''));
    ok('Marca de quem fez na tela: o registro sem marca (antigo, ou de quem não tem pessoa ligada) não mostra nome nenhum', semBloco && semCompra && /^iniciada por Elis/.test(blocoTxt), { semBloco, semCompra });
    concluirOrdem(byId('ordens', 'e7-o5')); novoGrupo(); await pausa(150); await assenta35();
  });

  /* ---- O aviso do que chega do outro aparelho ---- */
  await tenta(['Aviso de chegada: o outro aparelho iniciou uma ordem (chegou pelo canal ao vivo): "Mateus iniciou 4× Chaveiro E7."',
    'Aviso de chegada: várias mudanças do outro aparelho que chegam juntas viram um aviso só ("Mateus concluiu ... e iniciou ...")',
    'Aviso de chegada: compra, venda, falha, conta paga e uma parte pronta do outro aparelho também avisam, com o nome',
    'Aviso de chegada: nada para o que chega na conferência (sem ser ao vivo), para registro sem marca (antigo, ou de quem não tem pessoa ligada), para marca de outro carimbo nem para o eco do que este aparelho gravou'], async () => {
    ord37('e7-m1', 'e7-chave', 4, 811); ord37('e7-m2', 'e7-vaso', 2, 812); ord37('e7-m3', 'e7-lua', 1, 813); ord37('e7-m4', 'e7-lua', 2, 814);
    await pausa(200); await assenta35(); await tela35('painel'); limparAvisos();
    const mateus = em => ({ p: 'pe-mateus', em });
    const chega = async (ops, espera = 950) => { doOutro37(ops, false); ops.forEach(op => aoVivo37(op.c, op.i)); await pausa(espera); };
    let em = agoraISO();
    await chega([{ c: 'ordens', i: 'e7-m1', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: em, inicioPor: mateus(em) } }] }]);
    const a1 = avisos32();
    ok('Aviso de chegada: o outro aparelho iniciou uma ordem (chegou pelo canal ao vivo): "Mateus iniciou 4× Chaveiro E7."', a1.includes('Mateus iniciou 4× Chaveiro E7.'), a1);
    limparAvisos();
    const em2 = agoraISO(), em3 = new Date(Date.now() + 1).toISOString();
    await chega([{ c: 'ordens', i: 'e7-m1', t: 'mudar', p: [{ s: { status: 'concluido', fimImpressao: hoje(), fimImpressaoEm: em2, fimPor: mateus(em2), fim: hoje(), fimEm: em2 } }] },
      { c: 'ordens', i: 'e7-m2', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: em3, inicioPor: mateus(em3) } }] }]);
    const a2 = avisos32();
    ok('Aviso de chegada: várias mudanças do outro aparelho que chegam juntas viram um aviso só ("Mateus concluiu ... e iniciou ...")', a2.length === 1 && a2[0] === 'Mateus concluiu 4× Chaveiro E7 e iniciou 2× Vaso E7.', a2);
    limparAvisos();
    const eventos = [];
    em = agoraISO();
    await chega([{ c: 'compras', i: 'e7-c-m', t: 'novo', d: { data: hoje(), filamentoId: 'e7-azul', fornecedorId: 'e7-fo', pesoG: 1000, valor: 99, precoKg: 99, obs: '', criadoEm: em, criadoPor: mateus(em) } }]);
    eventos.push(avisos32().join(' | ')); limparAvisos(); em = agoraISO();
    await chega([{ c: 'vendas', i: 'e7-v-m', t: 'novo', d: { numero: 900, data: hoje(), canalId: 'direta', canalNome: 'Instagram / WhatsApp', clienteId: '', obs: '', orcamentoId: '', itens: [{ produtoId: 'e7-vaso', produtoNome: 'Vaso E7', qtd: 2, precoUnit: 30, custoUnit: 5, bruto: 60, taxa: 0, imposto: 3.6, frete: 0, custo: 10, lucro: 46.4 }], devolucoes: [], qtd: 2, bruto: 60, lucro: 46.4, criadoEm: em, criadoPor: mateus(em) } }]);
    eventos.push(avisos32().join(' | ')); limparAvisos(); em = agoraISO();
    await chega([{ c: 'falhas', i: 'e7-f-m', t: 'novo', d: { data: hoje(), produtoId: 'e7-vaso', filamentoId: 'e7-azul', gramas: 95, motivo: 'Entupimento', obs: '', custo: 9.4, criadoEm: em, criadoPor: mateus(em) } }]);
    eventos.push(avisos32().join(' | ')); limparAvisos();
    await chega([{ c: 'contas', i: 'e7-agua', t: 'mudar', p: [{ s: { pagoEm: hoje(), valorPago: 80, pagoPor: mateus(hoje()) } }] }]);
    eventos.push(avisos32().join(' | ')); limparAvisos(); em = agoraISO();
    await chega([{ c: 'ordens', i: 'e7-parte-m', t: 'novo', d: { produtoId: 'e7-chave', qtd: 5, status: 'concluido', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: em, ordem: 9e12, inicio: ha(60), fimImpressao: hoje(), fimImpressaoEm: em, fimPor: mateus(em), fim: hoje(), fimEm: em, consumo: [] } }]);
    eventos.push(avisos32().join(' | ')); limparAvisos();
    ok('Aviso de chegada: compra, venda, falha, conta paga e uma parte pronta do outro aparelho também avisam, com o nome',
      eventos[0] === 'Mateus registrou a compra de 1 kg de PLA Azul E7.' && eventos[1] === 'Mateus vendeu 2× Vaso E7.' && eventos[2] === 'Mateus registrou uma falha: 95 g de PLA Azul E7.' &&
      eventos[3] === 'Mateus pagou Água E7.' && eventos[4] === 'Mateus registrou uma parte pronta: 5× Chaveiro E7.', eventos);
    // o que não avisa: a conferência (não ao vivo), sem marca, marca de outro carimbo e o eco do que este aparelho gravou
    em = agoraISO();
    doOutro37([{ c: 'ordens', i: 'e7-m3', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: em, inicioPor: mateus(em) } }] }]);   // chega pela conferência
    await chega([{ c: 'ordens', i: 'e7-m4', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] }], 200);          // sem marca
    await chega([{ c: 'contas', i: 'e7-net', t: 'mudar', p: [{ s: { obs: 'mexida' } }] }], 200);                                      // outra mudança, nada principal
    ord37('e7-m5', 'e7-chave', 1, 815); await pausa(150); await assenta35();
    await chega([{ c: 'ordens', i: 'e7-m5', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO(), inicioPor: mateus('outro-carimbo') } }] }], 200);   // outro carimbo
    ord37('e7-m6', 'e7-chave', 1, 816); await pausa(150); await assenta35();
    iniciarOrdem(byId('ordens', 'e7-m6')); novoGrupo(); await pausa(150); await assenta35();
    aoVivo37('ordens', 'e7-m6');                                                                                                           // o eco do que este aparelho gravou
    await pausa(950);
    const nenhum = avisos32().filter(t => /^(Mateus|Elis) /.test(t));
    em = agoraISO();
    ord37('e7-m7', 'e7-chave', 2, 817); await pausa(150); await assenta35();
    await chega([{ c: 'ordens', i: 'e7-m7', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: em, inicioPor: mateus(em) } }] }]);   // e este, sim
    const depois = avisos32().filter(t => /^(Mateus|Elis) /.test(t));
    ok('Aviso de chegada: nada para o que chega na conferência (sem ser ao vivo), para registro sem marca (antigo, ou de quem não tem pessoa ligada), para marca de outro carimbo nem para o eco do que este aparelho gravou',
      !nenhum.length && depois.length === 1 && depois[0] === 'Mateus iniciou 2× Chaveiro E7.', { nenhum, depois });
    limparAvisos();
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); }); await pausa(150); await assenta35();
  });

  /* ---- A janela volta com o que foi digitado ---- */
  await tenta(['Janela que volta: a ordem editada aqui e mudada no outro aparelho pouco antes (e este não sabia): nada entra, e a janela abre de novo com o que foi digitado por cima do que o outro mudou, com o aviso',
    'Janela que volta: salvando de novo, entra o que foi digitado aqui e continua o que o outro mudou (o campo que a pessoa não tocou não volta ao valor de antes)'], async () => {
    ord37('e7-j1', 'e7-vaso', 2, 821, { obs: 'antes' }); await pausa(200); await assenta35(); await tela35('producao'); limparAvisos();
    opEditarOrdem('e7-j1'); campo37('qtd', 3);
    doOutro37([{ c: 'ordens', i: 'e7-j1', t: 'mudar', p: [{ s: { obs: 'do outro', prazo: addDias(hoje(), 3) } }] }], false);
    const antes = bancoTexto();
    await enviar37();
    const r = { aberta: titulo35(), q: valor37('qtd'), obs: valor37('obs'), prazo: valor37('prazo'), nota: txt35($('#modal .form-voltou')), avisos: avisos32() };
    ok('Janela que volta: a ordem editada aqui e mudada no outro aparelho pouco antes (e este não sabia): nada entra, e a janela abre de novo com o que foi digitado por cima do que o outro mudou, com o aviso',
      bancoTexto() === antes && r.aberta === 'Editar ordem de produção' && r.q === '3' && r.obs === 'do outro' && r.prazo === addDias(hoje(), 3) &&
      /^Outro aparelho mudou a ordem de produção de 2× Vaso E7 pouco antes\. Esta alteração não foi gravada: a janela voltou com o que você digitou/.test(r.nota), r);
    await enviar37();
    const o = noBanco('ordens', 'e7-j1');
    ok('Janela que volta: salvando de novo, entra o que foi digitado aqui e continua o que o outro mudou (o campo que a pessoa não tocou não volta ao valor de antes)', o.qtd === 3 && o.obs === 'do outro' && o.prazo === addDias(hoje(), 3) && !$('#modal.open'), o);
  });
  await tenta(['Janela que volta: também a conta, o orçamento e a devolução de um pedido (janelas de editar), e o Acertar estoque recusado pelo banco (com o número digitado)'], async () => {
    limparAvisos();
    conta37('e7-j-ct', 'Aluguel E7', 650); put('orcamentos', { id: 'e7-j-orc', numero: 700, data: hoje(), validade: addDias(hoje(), 7), clienteId: '', clienteNome: 'Cliente E7', prazo: '', pagamento: '', itens: [{ produtoId: 'e7-vaso', descricao: 'Vaso E7', qtd: 2, precoUnit: 30 }], desconto: 0, sinalPct: 0, status: 'aberto', obs: '', ordensGeradas: false });
    const v = registrarVenda({ canalId: 'direta', itens: [{ produtoId: 'e7-lua', qtd: 3, precoUnit: 30 }] }); novoGrupo();
    await pausa(250); await assenta35(); await tela35('contas');
    const res = {};
    ctaEditar('e7-j-ct'); campo37('valor', '700');
    doOutro37([{ c: 'contas', i: 'e7-j-ct', t: 'mudar', p: [{ s: { vencimento: addDias(hoje(), 5) } }] }], false);
    await enviar37(); res.conta = [titulo35(), valor37('valor'), valor37('vencimento')]; fechar35();
    comEditarOrcamento('e7-j-orc'); campo37('desconto', '5');
    doOutro37([{ c: 'orcamentos', i: 'e7-j-orc', t: 'mudar', p: [{ s: { obs: 'mexido lá' } }] }], false);
    await enviar37(); res.orc = [titulo35(), valor37('desconto'), valor37('obs')]; fechar35();
    comNovaDevolucao(v.id); campo37('qtd', '2');
    doOutro37([{ c: 'vendas', i: v.id, t: 'mudar', p: [{ s: { obs: 'mexido lá' } }] }], false);
    await enviar37(); res.dev = [titulo35(), valor37('qtd')]; fechar35();
    await tela35('vendas');
    cadAcertar('prod', 'e7-vaso'); const n0 = noBanco('produtos', 'e7-vaso').estoque; campo37('novo', String(n0 + 4));
    doOutro37([{ c: 'produtos', i: 'e7-vaso', t: 'mudar', p: [{ a: { estoque: -1 } }] }], false);
    await enviar37(); res.acertar = [titulo35(), valor37('novo'), txt35($('#modal .cad-cab')), noBanco('produtos', 'e7-vaso').estoque === n0 - 1]; fechar35();
    ok('Janela que volta: também a conta, o orçamento e a devolução de um pedido (janelas de editar), e o Acertar estoque recusado pelo banco (com o número digitado)',
      res.conta[0] === 'Editar conta a pagar' && res.conta[1] === '700' && res.conta[2] === addDias(hoje(), 5) && res.orc[0] === 'Orçamento nº 700' && res.orc[1] === '5' && res.orc[2] === 'mexido lá' &&
      /^Devolução/.test(res.dev[0]) && res.dev[1] === '2' && res.acertar[0] === 'Acertar estoque' && res.acertar[1] === String(n0 + 4) && res.acertar[2].includes('no sistema: ' + cadPlural(n0 - 1, 'peça', 'peças')) && res.acertar[3], res);
  });
  // (correções da revisão: o aviso da janela que voltou fica dentro dela; com outra janela aberta, a de antes volta sozinha quando ela fecha,
  // em vez do botão Abrir de 8 s que se perdia)
  await tenta(['Janela que volta: o Uma parte recusado pelo banco (o outro mexeu na ordem) abre de novo com as quantidades digitadas, e o aviso diz que nada entrou e que a janela voltou',
    'Janela que volta: com outra janela aberta quando a recusa chega, ela não é fechada, e a de antes volta sozinha com o que foi digitado quando ela fecha'], async () => {
    ord37('e7-j2', 'e7-chave', 6, 822, { status: 'imprimindo', inicio: ha(100) }); await pausa(200); await assenta35(); await tela35('producao'); limparAvisos();
    opUmaParte('e7-j2'); campo37('boas', 2); opPartePasso('ruins', 1);
    doOutro37([{ c: 'ordens', i: 'e7-j2', t: 'mudar', p: [{ s: { obs: 'mexida no outro' } }] }], false);
    const antes = bancoTexto();
    await enviar37();
    const r = { aberta: titulo35(), b: valor37('boas'), ru: valor37('ruins'), motivo: !$('#op-parte-motivo').hidden, nota: txt35($('#modal .form-voltou')) };
    ok('Janela que volta: o Uma parte recusado pelo banco (o outro mexeu na ordem) abre de novo com as quantidades digitadas, e o aviso diz que nada entrou e que a janela voltou',
      bancoTexto() === antes && r.aberta === 'Uma parte: 6× Chaveiro E7' && r.b === '2' && r.ru === '1' && r.motivo && /pouco antes\. Nada foi gravado: nem as peças nem a falha\. A janela voltou com o que você digitou/.test(r.nota), r);
    fechar35(); limparAvisos();
    ord37('e7-j3', 'e7-vaso', 2, 823, { obs: 'antes' }); await pausa(200); await assenta35();
    opEditarOrdem('e7-j3'); campo37('obs', 'digitado aqui');
    doOutro37([{ c: 'ordens', i: 'e7-j3', t: 'mudar', p: [{ s: { qtd: 4 } }] }], false);
    $('#modal form').requestSubmit();
    cadEditarFornecedor('e7-fo');                                         // outra janela, aberta antes da resposta
    await pausa(80); await assenta35(); await pausa(150);
    const outra = titulo35(), espera = avisos32().some(t => /Quando você fechar esta janela, a outra volta com o que você digitou/.test(t));
    fechar35();
    await pausa(150);
    ok('Janela que volta: com outra janela aberta quando a recusa chega, ela não é fechada, e a de antes volta sozinha com o que foi digitado quando ela fecha',
      outra === 'Editar fornecedor' && espera && titulo35() === 'Editar ordem de produção' && valor37('obs') === 'digitado aqui' && valor37('qtd') === '4', { outra, espera, t: titulo35(), obs: valor37('obs') });
    fechar35(); limparAvisos();
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); }); await pausa(150); await assenta35();
  });

  /* ---- As outras listas em cartões no celular (a estrutura; o tamanho em 390 e 360 px fica para t-etapa6.mjs) ---- */
  await tenta(['As outras listas em cartões no celular: Produtos, Pedidos, Clientes, Orçamentos, Contas, Compras, Fornecedores, Falhas e a Manutenção usam a tabela que vira cartões, e no computador continuam tabelas, com o cabeçalho'], async () => {
    put('clientes', { id: 'e7-cli', nome: 'Padaria E7', telefone: '', email: '', cidade: '', obs: '' });
    put('manutItens', { id: 'e7-mi', nome: 'Bico E7', intervaloH: 100, ultimaH: horimetro() - 10 }); registrarManutencao({ itemId: 'e7-mi', data: hoje(), custo: 12 }); novoGrupo();
    await pausa(200); await assenta35();
    const telas = { produtos: 1, vendas: 1, clientes: 1, orcamentos: 1, contas: 1, compras: 2, falhas: 1, manutencao: 2 }, r = {};
    for (const [t, n] of Object.entries(telas)) {
      await tela35(t);
      const cs = $$('#main .scroll.cartoes');
      r[t] = cs.length >= n && cs.every(s => getComputedStyle(s.querySelector('table')).display === 'table' && getComputedStyle(s.querySelector('thead')).display !== 'none' && !!s.querySelector('tbody tr td.k-b'));
    }
    ok('As outras listas em cartões no celular: Produtos, Pedidos, Clientes, Orçamentos, Contas, Compras, Fornecedores, Falhas e a Manutenção usam a tabela que vira cartões, e no computador continuam tabelas, com o cabeçalho', Object.values(r).every(Boolean), r);
  });

  /* ---- Mais de uma impressora ---- */
  await tenta(['Impressoras: o padrão é 1 (Configuração geral), e com 1 a previsão da fila é igual à da versão 21 em 300 filas sorteadas (as que imprimem e as da fila, com e sem tempo, com o início no passado e no futuro)'], async () => {
    // a filaProducao da versão 21, copiada como era
    const filaV21 = () => {
      const ativos = S.ordens.filter(ORDEM_ATIVA);
      const peso = o => (o.status === 'imprimindo' ? 0 : 1);
      ativos.sort((a, b) => peso(a) - peso(b) || num(a.ordem) - num(b.ordem) || String(a.criadoEm || '').localeCompare(String(b.criadoEm || '')));
      let t = Date.now();
      return ativos.map(o => {
        const p = byId('produtos', o.produtoId), horas = num(p ? p.horas : 0) * num(o.qtd);
        let ini = t;
        if (o.status === 'imprimindo' && o.inicio) ini = Math.min(t, Date.parse(o.inicio) || t);
        const fim = Math.max(ini + horas * 36e5, o.status === 'imprimindo' ? Date.now() : ini);
        t = Math.max(t, fim);
        return { o, p, horas, inicio: new Date(ini), fim: new Date(fim), prazo: statusPrazo(o), estouraPrazo: !!o.prazo && dataLocal(new Date(fim)) > o.prazo };
      });
    };
    const ords0 = S.ordens, prods0 = S.produtos, agora0 = Date.now, T = Date.now(), difs = [];
    const padrao = CONFIG_PADRAO.impressoras === 1 && numImpressoras() === 1;
    try {
      Date.now = () => T;
      for (let k = 0; k < 300; k++) {
        S.produtos = Array.from({ length: 4 }, (_, i) => ({ id: 'rp' + i, nome: 'P' + i, horas: [0, 0.5, 2, 7.3][(k + i) % 4] * (1 + (k % 3)) }));
        S.ordens = Array.from({ length: 1 + k % 9 }, (_, i) => {
          const imp = i < k % 3;
          return { id: 'ro' + i, produtoId: 'rp' + ((k * 7 + i) % 5), qtd: 1 + (k + i) % 6, status: imp ? 'imprimindo' : i % 7 === 6 ? 'concluido' : 'fila', ordem: (k * 13 + i * 31) % 50,
            criadoEm: new Date(T - i * 1000).toISOString(), inicio: imp ? new Date(T - ((k + i) % 11) * 36e5 + (i === 2 ? 3600e3 : 0)).toISOString() : '', prazo: i % 3 ? addDias(hoje(), (k + i) % 5 - 1) : '',
            ...(k % 4 === 0 && imp ? { impressora: 1 + i % 2 } : {}) };
        });
        const a = JSON.stringify(filaV21().map(x => [x.o.id, +x.inicio, +x.fim, x.prazo, x.estouraPrazo])), b = JSON.stringify(filaProducao().map(x => [x.o.id, +x.inicio, +x.fim, x.prazo, x.estouraPrazo]));
        if (a !== b) difs.push({ k, a, b });
      }
    } finally { Date.now = agora0; S.ordens = ords0; S.produtos = prods0; }
    ok('Impressoras: o padrão é 1 (Configuração geral), e com 1 a previsão da fila é igual à da versão 21 em 300 filas sorteadas (as que imprimem e as da fila, com e sem tempo, com o início no passado e no futuro)', padrao && !difs.length, { padrao, difs: difs.slice(0, 2) });
  });
  await tenta(['Impressoras: a Configuração geral guarda o número (meta/config: vale para os dois aparelhos)',
    'Impressoras: com 2, a previsão divide a fila entre as impressoras (a próxima que fica livre pega a próxima ordem da fila), e a ordem sem impressora (todas as de antes) conta como da impressora 1',
    'Impressoras: com 2, o bloco Na impressora tem um cartão por impressora (no Painel e na Produção)',
    'Impressoras: com 2, a ordem inicia sem a pergunta na impressora livre, guardando qual é, e com as duas ocupadas pergunta "As impressoras estão ocupadas"',
    'Impressoras: com 2, "Concluir e iniciar a próxima" inicia a próxima na mesma impressora, e "Passar para a impressora 1" muda a ordem de impressora (com Desfazer)',
    'Impressoras: com 2, o Uma parte que continua e o Falhou que imprime de novo ficam na mesma impressora'], async () => {
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    await pausa(150); await assenta35();
    await tela35('config');
    const sel = $('#main form select[name="impressoras"]');
    sel.value = '2'; sel.dispatchEvent(new Event('input', { bubbles: true }));
    $('#main form').requestSubmit(); await pausa(150); await assenta35();
    const meta = noBanco('meta', 'config') || {};
    ok('Impressoras: a Configuração geral guarda o número (meta/config: vale para os dois aparelhos)', meta.impressoras === 2 && S.config.impressoras === 2 && numImpressoras() === 2, meta.impressoras);
    S.ordens.filter(o => ORDEM_ATIVA(o)).forEach(o => { rm('ordens', o.id); novoGrupo(); });
    ord37('e7-i0', 'e7-lua', 1, 830, { status: 'imprimindo', inicio: ha(60) });              // de antes: sem impressora (a 1); faltam 2 h
    ord37('e7-i1', 'e7-vaso', 1, 831); ord37('e7-i2', 'e7-chave', 4, 832); ord37('e7-i3', 'e7-lua', 1, 833);
    await pausa(200); await assenta35();
    const T = Date.now(), fila = filaProducao(), de = id => fila.find(x => x.o.id === id) || {}, perto = (x, h) => Math.abs(+x.fim - (T + h * 36e5)) < 5000;
    ok('Impressoras: com 2, a previsão divide a fila entre as impressoras (a próxima que fica livre pega a próxima ordem da fila), e a ordem sem impressora (todas as de antes) conta como da impressora 1',
      de('e7-i0').imp === 1 && perto(de('e7-i0'), 2) && de('e7-i1').imp === 2 && perto(de('e7-i1'), 2) && de('e7-i2').imp === 1 && perto(de('e7-i2'), 4) && de('e7-i3').imp === 2 && perto(de('e7-i3'), 5) && impressoraDe(byId('ordens', 'e7-i0')) === 1,
      fila.map(x => [x.o.id, x.imp, Math.round((+x.fim - T) / 36e5 * 100) / 100]));
    await tela35('painel'); const pPainel = [txt35($('#op-imp .op-rot')), txt35($('#op-imp-2 .op-rot'))];
    await tela35('producao'); const pProd = [txt35($('#op-imp .op-rot')), txt35($('#op-imp-2 .op-rot')), txt35($('#op-imp-2 .op-nome'))];
    ok('Impressoras: com 2, o bloco Na impressora tem um cartão por impressora (no Painel e na Produção)', pPainel.join('|') === 'Impressora 1|Impressora 2 livre' && pProd.join('|') === 'Impressora 1|Impressora 2 livre|1× Vaso E7', { pPainel, pProd });
    limparAvisos();
    $('#op-imp-2 .op-btn').click(); await pausa(150); await assenta35();
    const i1 = noBanco('ordens', 'e7-i1'), semPergunta = !pergunta33();
    opIniciar('e7-i2'); await pausa(100);
    const pq = pergunta33();
    if (pq) resposta33('Cancelar');
    ok('Impressoras: com 2, a ordem inicia sem a pergunta na impressora livre, guardando qual é, e com as duas ocupadas pergunta "As impressoras estão ocupadas"',
      semPergunta && i1.status === 'imprimindo' && i1.impressora === 2 && !!pq && pq.titulo === 'As impressoras estão ocupadas' && /^Concluir /.test(pq.botoes[0]) && pq.botoes[pq.botoes.length - 1] === 'Cancelar' && noBanco('ordens', 'e7-i2').status === 'fila', { i1, pq });
    opConcluirEIniciar('e7-i1', 'e7-i2', true); await pausa(150); await assenta35();
    const i2 = noBanco('ordens', 'e7-i2');
    concluirOrdem(byId('ordens', 'e7-i0')); novoGrupo(); await pausa(150); await assenta35(); limparAvisos();
    opPassarImpressora('e7-i2', 1); await pausa(150); await assenta35();
    const passou = noBanco('ordens', 'e7-i2').impressora;
    desfazer33(); await pausa(150); await assenta35();
    ok('Impressoras: com 2, "Concluir e iniciar a próxima" inicia a próxima na mesma impressora, e "Passar para a impressora 1" muda a ordem de impressora (com Desfazer)',
      noBanco('ordens', 'e7-i1').status === 'concluido' && i2.status === 'imprimindo' && i2.impressora === 2 && passou === 1 && noBanco('ordens', 'e7-i2').impressora === 2, { i2, passou, depois: noBanco('ordens', 'e7-i2').impressora });
    // Uma parte (o resto continua) e Falhou (imprime de novo): na impressora 2
    opUmaParte('e7-i2'); campo37('boas', 1);
    await enviar37();
    const parte = noBanco('ordens', 'e7-i2');
    opFalhou('e7-i2'); chip33('Entupimento');
    await enviar37();
    const falhou = noBanco('ordens', 'e7-i2');
    ok('Impressoras: com 2, o Uma parte que continua e o Falhou que imprime de novo ficam na mesma impressora', parte.status === 'imprimindo' && parte.qtd === 3 && parte.impressora === 2 && falhou.status === 'imprimindo' && falhou.impressora === 2 && falhou.inicio !== parte.inicio,
      { parte, falhou });
  });
  await tenta(['Impressoras: duas ordens que ficaram na mesma impressora (os dois aparelhos iniciaram ao mesmo tempo) avisam, e o cartão da impressora mostra as duas com "Passar para a impressora" livre'], async () => {
    S.config.impressoras = 3; saveMeta('config'); novoGrupo();
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    ord37('e7-d0', 'e7-lua', 1, 840, { status: 'imprimindo', inicio: ha(30), impressora: 1 }); ord37('e7-d1', 'e7-vaso', 1, 841); ord37('e7-d2', 'e7-vaso', 2, 842);
    await pausa(200); await assenta35(); await tela35('producao'); limparAvisos();
    opIniciar('e7-d1'); await pausa(150); await assenta35();                                     // aqui: a primeira livre, a 2
    const em = agoraISO();
    doOutro37([{ c: 'ordens', i: 'e7-d2', t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: em, impressora: 2, inicioPor: { p: 'pe-mateus', em } } }] }], false);
    aoVivo37('ordens', 'e7-d2'); await pausa(950);
    const av = avisos32(), card = $('#op-imp-2'), txt = txt35(card);
    ok('Impressoras: duas ordens que ficaram na mesma impressora (os dois aparelhos iniciaram ao mesmo tempo) avisam, e o cartão da impressora mostra as duas com "Passar para a impressora" livre',
      noBanco('ordens', 'e7-d1').impressora === 2 && av.some(t => /^A impressora 2 ficou com 2 ordens imprimindo .*Passe uma para a impressora 3/.test(t)) && !!card && !!$('.op-dupla', card) && /Passar para a impressora 3/.test(txt), { av, txt: txt.slice(0, 300) });
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    S.config.impressoras = 1; saveMeta('config'); novoGrupo();
    await pausa(200); await assenta35(); limparAvisos();
  });
  // 37b. correções da revisão da etapa 6: a lista que os dois mudaram volta como está agora (o item do outro não some), o campo que os dois
  // mudaram diz o que o outro pôs, o Corrigir que pede o preço volta com o preço de agora, Uma parte e devolução que o outro já registrou
  // não voltam preenchidas (nada em dobro), as gramas do Falhou voltam pelo filamento, a janela aberta sobre uma gravação daqui recusada
  // depois volta em vez de sumir, a janela que espera a outra fechar volta sozinha, o aviso fica dentro da janela (sem o vermelho por cima),
  // o aviso com o nome também quando chega com uma gravação daqui em voo, a média do preço exata como a do banco, o Corrigir não tira o
  // Desfazer de outra ação, os textos (impressora dupla, dica da compra antiga, manutenção com várias impressoras) e salvar o Corrigir sem
  // mudar nada não grava.
  fil37('e7b-fil', 'PLA Teste E7b', 100, 5000);
  prod37('e7b-prod', 'Peça E7b', 0, [['e7b-fil', 10]], 1);
  await pausa(200); await assenta35();
  let o37b = 950;
  const entra37b = (id, extra = {}) => ord37(id, 'e7b-prod', extra.qtd || 2, ++o37b, extra);

  await tenta(['Janela que volta (correção): a lista que os dois mudaram (os itens do orçamento) volta como está agora, com o aviso para refazer nela a mudança, e salvando de novo o item que o outro acrescentou fica'], async () => {
    put('orcamentos', { id: 'e7b-orc', numero: 771, data: hoje(), validade: addDias(hoje(), 7), clienteId: '', clienteNome: 'Ana E7b', prazo: '', pagamento: '', itens: [{ produtoId: 'e7-vaso', descricao: 'Vaso E7', qtd: 2, precoUnit: 30 }], desconto: 0, sinalPct: 0, status: 'aberto', obs: '', ordensGeradas: false });
    await pausa(150); await assenta35(); await tela35('orcamentos'); limparAvisos();
    comEditarOrcamento('e7b-orc');
    const pr = $('#modal [data-rows="itens"] .row [data-col="precoUnit"]'); pr.value = '33'; pr.dispatchEvent(new Event('input', { bubbles: true }));
    campo37('obs', 'digitado aqui');
    const b = noBanco('orcamentos', 'e7b-orc');
    doOutro37([{ c: 'orcamentos', i: 'e7b-orc', t: 'mudar', p: [{ s: { itens: [...b.itens, { produtoId: 'e7-chave', descricao: 'Chaveiro E7', qtd: 5, precoUnit: 12 }] } }] }], false);
    await enviar37();
    const r = { aberta: titulo35(), linhas: $$('#modal [data-rows="itens"] .row').map(x => $$('[data-col]', x).map(y => y.value).join('|')), obs: valor37('obs'), nota: txt35($('#modal .form-voltou')) };
    if (titulo35()) await enviar37();
    const fim = noBanco('orcamentos', 'e7b-orc');
    ok('Janela que volta (correção): a lista que os dois mudaram (os itens do orçamento) volta como está agora, com o aviso para refazer nela a mudança, e salvando de novo o item que o outro acrescentou fica',
      r.aberta === 'Orçamento nº 771' && r.linhas.length === 2 && r.linhas.some(l => /Chaveiro E7\|5\|12/.test(l)) && r.obs === 'digitado aqui' && /Itens: o outro aparelho também mudou, e a lista voltou como está agora\. Refaça nela a sua mudança\./.test(r.nota) &&
      fim.itens.length === 2 && fim.itens.some(i => i.descricao === 'Chaveiro E7') && fim.obs === 'digitado aqui', { r, fim });
  });
  await tenta(['Janela que volta (correção): no campo que os dois mudaram fica o que foi digitado aqui e o aviso diz o que o outro aparelho pôs ("Valor: o outro aparelho pôs R$ 401,90"); diz também o que mais ele mudou',
    'Janela que volta (correção): o aviso fica só dentro da janela, no alto (nenhum aviso vermelho por cima dela)'], async () => {
    conta37('e7b-ct', 'Conta de gás E7b', 312.4); await pausa(150); await assenta35(); await tela35('contas'); limparAvisos();
    ctaEditar('e7b-ct'); campo37('valor', '350');
    doOutro37([{ c: 'contas', i: 'e7b-ct', t: 'mudar', p: [{ s: { valor: 401.9, vencimento: addDias(hoje(), 4) } }] }], false);
    await enviar37();
    const r = { aberta: titulo35(), v: valor37('valor'), venc: valor37('vencimento'), nota: txt35($('#modal .form-voltou')), primeira: !!$('#modal .grid > .form-voltou:first-child'), avisos: avisos32() };
    fechar35();
    ok('Janela que volta (correção): no campo que os dois mudaram fica o que foi digitado aqui e o aviso diz o que o outro aparelho pôs ("Valor: o outro aparelho pôs R$ 401,90"); diz também o que mais ele mudou',
      r.aberta === 'Editar conta a pagar' && r.v === '350' && r.venc === addDias(hoje(), 4) && /Valor: o outro aparelho pôs R\$\s401,90; ficou o que você digitou\./.test(r.nota) && /O que mudou: Vencimento \(\d\d\/\d\d\/\d{4}\)\./.test(r.nota), r);
    ok('Janela que volta (correção): o aviso fica só dentro da janela, no alto (nenhum aviso vermelho por cima dela)',
      r.primeira && /^Outro aparelho mudou a conta “Conta de gás E7b” pouco antes\. Esta alteração não foi gravada: a janela voltou com o que você digitou\./.test(r.nota) && !r.avisos.some(t => /Esta alteração não foi gravada/.test(t)), r);
  });
  await tenta(['Corrigir compra (correção): na compra antiga, que pede o preço, o outro aparelho mudou o preço com a janela aberta: nada entra, e a janela volta com o valor digitado e o preço médio de agora (não o digitado sobre o preço de antes), dizendo isso'], async () => {
    put('compras', { id: 'e7b-c-antiga', data: addDias(hoje(), -15), filamentoId: 'e7b-fil', fornecedorId: 'e7-fo', pesoG: 1000, valor: 97, precoKg: 97, obs: '', criadoEm: ha(15 * 1440) });
    await pausa(150); await assenta35(); await tela35('compras'); limparAvisos();
    cadCorrigirCompra('e7b-c-antiga'); campo37('valor', '95'); campo37('precoKg', '96');
    doOutro37([{ c: 'filamentos', i: 'e7b-fil', t: 'mudar', p: [{ s: { precoKg: 125 } }] }], false);
    const antes = bancoTexto();
    await enviar37();
    const r = { aberta: titulo35(), v: valor37('valor'), preco: valor37('precoKg'), nota: txt35($('#modal .form-voltou')) };
    fechar35();
    ok('Corrigir compra (correção): na compra antiga, que pede o preço, o outro aparelho mudou o preço com a janela aberta: nada entra, e a janela volta com o valor digitado e o preço médio de agora (não o digitado sobre o preço de antes), dizendo isso',
      bancoTexto() === antes && r.aberta === 'Corrigir compra' && r.v === '95' && numTexto(r.preco || '') === 125 && /voltou com o de agora \(R\$\s125,00\), que mudou no outro aparelho/.test(r.nota), r);
  });
  await tenta(['Uma parte (correção): o outro aparelho registrou uma parte desta ordem com a janela aberta e isso já chegou: nada entra, a janela não volta preenchida e o aviso diz que o outro registrou uma parte',
    'Uma parte (correção): a mesma coisa sem ter chegado (o banco recusa): nada entra, a janela não volta e fica uma parte só'], async () => {
    const parteDoOutro = (id, chega) => {
      const em = agoraISO();
      doOutro37([{ c: 'ordens', i: id, t: 'mudar', p: [{ s: { qtd: 15 } }] },
        { c: 'ordens', i: id + '-b', t: 'novo', d: { produtoId: 'e7b-prod', qtd: 5, status: 'concluido', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: em, ordem: 9e12, inicio: ha(100), fimImpressao: hoje(), fimImpressaoEm: em, fim: hoje(), fimEm: em, consumo: [] } },
        { c: 'produtos', i: 'e7b-prod', t: 'mudar', p: [{ a: { estoque: 5 } }] }], chega);
    };
    const res = {};
    for (const [rot, chega] of [['vivo', true], ['recusa', false]]) {
      const id = 'e7b-p-' + rot;
      entra37b(id, { qtd: 20, status: 'imprimindo', inicio: ha(100) }); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
      const est0 = noBanco('produtos', 'e7b-prod').estoque;
      opUmaParte(id); campo37('boas', 5);
      parteDoOutro(id, chega);
      await enviar37();
      res[rot] = { aberta: titulo35(), qtd: noBanco('ordens', id).qtd, est: noBanco('produtos', 'e7b-prod').estoque - est0, avisos: avisos32() };
      fechar35();
    }
    const v = res.vivo, rc = res.recusa;
    ok('Uma parte (correção): o outro aparelho registrou uma parte desta ordem com a janela aberta e isso já chegou: nada entra, a janela não volta preenchida e o aviso diz que o outro registrou uma parte',
      !v.aberta && v.qtd === 15 && v.est === 5 && v.avisos.some(t => /^Outro aparelho mexeu nesta ordem enquanto esta janela estava aberta\. Nada foi gravado\. Agora a ordem tem 15 peças: talvez esta parte já tenha sido registrada lá\. Confira/.test(t)), v);
    ok('Uma parte (correção): a mesma coisa sem ter chegado (o banco recusa): nada entra, a janela não volta e fica uma parte só',
      !rc.aberta && rc.qtd === 15 && rc.est === 5 && rc.avisos.some(t => /^Outro aparelho mexeu na ordem de 20× Peça E7b pouco antes\. Nada foi gravado: nem as peças nem a falha\. Agora a ordem tem 15 peças: talvez esta parte já tenha sido registrada lá\. A tela já mostra como ficou/.test(t)), rc);
  });
  await tenta(['Devolução (correção): o outro aparelho registrou a devolução do mesmo item com a janela aberta: nada entra e a janela não volta preenchida (fica uma devolução só); a de outro item volta com o que foi digitado'], async () => {
    const v = registrarVenda({ canalId: 'direta', itens: [{ produtoId: 'e7-lua', qtd: 3, precoUnit: 30 }, { produtoId: 'e7-vaso', qtd: 1, precoUnit: 30 }] }); novoGrupo();
    await pausa(150); await assenta35(); await tela35('vendas'); limparAvisos();
    const devDoOutro = (n, item) => { const b = noBanco('vendas', v.id); doOutro37([{ c: 'vendas', i: v.id, t: 'mudar', p: [{ s: { devolucoes: [...(b.devolucoes || []), { id: 'e7b-dev-' + n, data: hoje(), item, qtd: 1, motivo: 'Defeito', custoExtra: 0, criadoEm: agoraISO() }] } }] }], false); };
    comNovaDevolucao(v.id); campo37('itemDevolvido', '0'); campo37('qtd', '1');
    devDoOutro(1, 0);
    await enviar37();
    const mesma = { aberta: titulo35(), devs: (noBanco('vendas', v.id).devolucoes || []).length };
    fechar35();
    comNovaDevolucao(v.id); campo37('itemDevolvido', '1'); campo37('qtd', '1');
    devDoOutro(2, 0);
    await enviar37();
    const outra = { aberta: titulo35(), item: valor37('itemDevolvido'), devs: (noBanco('vendas', v.id).devolucoes || []).length };
    fechar35();
    ok('Devolução (correção): o outro aparelho registrou a devolução do mesmo item com a janela aberta: nada entra e a janela não volta preenchida (fica uma devolução só); a de outro item volta com o que foi digitado',
      !/^Devolução/.test(mesma.aberta) && mesma.devs === 1 && /^Devolução/.test(outra.aberta) && outra.item === '1' && outra.devs === 2, { mesma, outra });
  });
  await tenta(['Falhou (correção): o outro aparelho trocou o produto da ordem (outro filamento) com a janela aberta: a janela volta, e as gramas digitadas não caem no campo do outro filamento (o aviso diz que elas não voltaram)'], async () => {
    entra37b('e7b-f1', { qtd: 4, status: 'imprimindo', inicio: ha(30) }); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opFalhou('e7b-f1'); chip33('Descolou');
    const g0 = $('#modal [name="g0"]'); g0.value = '30'; g0.dispatchEvent(new Event('input', { bubbles: true }));
    doOutro37([{ c: 'ordens', i: 'e7b-f1', t: 'mudar', p: [{ s: { produtoId: 'e7-vaso' } }] }]);
    await enviar37();
    const r = { aberta: titulo35(), campos: $$('#modal [data-perda]').map(i => [i.dataset.volta || i.name, i.value]), nota: txt35($('#modal .form-voltou')), falhas: linhas32(d => d.ordemId === 'e7b-f1').length };
    fechar35();
    ok('Falhou (correção): o outro aparelho trocou o produto da ordem (outro filamento) com a janela aberta: a janela volta, e as gramas digitadas não caem no campo do outro filamento (o aviso diz que elas não voltaram)',
      r.aberta === 'Falhou: 4× Vaso E7' && r.campos.length === 1 && r.campos[0][0] === 'g-e7-azul' && r.campos[0][1] !== '30' && /Parte do que você digitou não voltou/.test(r.nota) && !r.falhas, r);
  });
  await tenta(['Janela aberta sobre uma gravação daqui ainda sem resposta (Editar logo depois do Iniciar), recusada depois porque o outro aparelho mudou a ordem antes: salvando depois da recusa, ela volta com o que foi digitado (antes, sumia sem aviso)',
    'Janela aberta sobre uma gravação daqui ainda sem resposta: salvando antes da recusa, ela também volta com o que foi digitado'], async () => {
    const gravarReal = DBDemo.gravarLote, res = {};
    try {
      DBDemo.gravarLote = async function (g) { await pausa(500); return gravarReal.call(this, g); };
      for (const [rot, antesDaResposta] of [['depois', false], ['antes', true]]) {
        const id = 'e7b-s-' + rot;
        entra37b(id); await pausa(800); await assenta35(); await tela35('producao'); limparAvisos();
        doOutro37([{ c: 'ordens', i: id, t: 'mudar', p: [{ s: { status: 'imprimindo', inicio: agoraISO() } }] }], false);   // o outro iniciou (não chegou)
        opIniciar(id);
        if (pergunta33()) resposta33(pergunta33().botoes.find(b => /assim mesmo|as duas/.test(b)) || 'Cancelar');
        await pausa(90);                                                                                                       // o Iniciar em voo
        opEditarOrdem(id); campo37('obs', 'digitado com o Iniciar em voo');
        if (antesDaResposta) { $('#modal form').requestSubmit(); await pausa(1300); await assenta35(); await pausa(100); }
        else { await pausa(1000); await assenta35(); await enviar37(); }
        res[rot] = { aberta: titulo35(), obs: valor37('obs'), nota: txt35($('#modal .form-voltou')), banco: (noBanco('ordens', id) || {}).obs };
        fechar35();
      }
    } finally { DBDemo.gravarLote = gravarReal; }
    const certo = r => r.aberta === 'Editar ordem de produção' && r.obs === 'digitado com o Iniciar em voo' && r.banco === '' && /^Outro aparelho mudou a ordem de produção de 2× Peça E7b pouco antes\. Esta alteração não foi gravada: a janela voltou com o que você digitou/.test(r.nota);
    ok('Janela aberta sobre uma gravação daqui ainda sem resposta (Editar logo depois do Iniciar), recusada depois porque o outro aparelho mudou a ordem antes: salvando depois da recusa, ela volta com o que foi digitado (antes, sumia sem aviso)', certo(res.depois), res.depois);
    ok('Janela aberta sobre uma gravação daqui ainda sem resposta: salvando antes da recusa, ela também volta com o que foi digitado', certo(res.antes), res.antes);
  });
  await tenta(['Janela que volta (correção): com outra janela aberta quando a recusa chega, ela espera e volta sozinha quando a outra fecha (também depois de registrar uma compra nela, com o Corrigir no aviso), e o aviso diz isso'], async () => {
    entra37b('e7b-j3', { obs: 'antes' }); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opEditarOrdem('e7b-j3'); campo37('obs', 'digitado aqui');
    doOutro37([{ c: 'ordens', i: 'e7b-j3', t: 'mudar', p: [{ s: { qtd: 4 } }] }], false);
    $('#modal form').requestSubmit();
    cadComprei('fil', 'e7b-fil');                                                    // outra janela, aberta antes da resposta
    await pausa(80); await assenta35(); await pausa(150);
    const espera = { outra: titulo35(), aviso: avisos32().some(t => /Esta alteração não foi gravada\. Quando você fechar esta janela, a outra volta com o que você digitou\./.test(t)) };
    campo37('pesoG', '1000'); campo37('valor', '100');
    $('#modal form').requestSubmit(); await pausa(100); if (pergunta33()) resposta33('Registrar assim mesmo');
    await assenta35(); await pausa(150);
    const r = { aberta: titulo35(), obs: valor37('obs'), qtd: valor37('qtd'), corrigir: !!botaoAviso37('Corrigir'), esperaFoi: !avisos32().some(t => /Quando você fechar esta janela/.test(t)) };
    fechar35();
    ok('Janela que volta (correção): com outra janela aberta quando a recusa chega, ela espera e volta sozinha quando a outra fecha (também depois de registrar uma compra nela, com o Corrigir no aviso), e o aviso diz isso',
      !!espera.outra && espera.outra !== 'Editar ordem de produção' && espera.aviso && r.aberta === 'Editar ordem de produção' && r.obs === 'digitado aqui' && r.qtd === '4' && r.corrigir && r.esperaFoi, { espera, r });
  });
  await tenta(['Aviso de chegada (correção): a mudança do outro aparelho que chega com uma gravação daqui em voo no mesmo registro também avisa ("Mateus concluiu ..."), com a marca de aviso de chegada (no celular, até 2 linhas)'], async () => {
    entra37b('e7b-n1', { qtd: 4, status: 'imprimindo', inicio: ha(60) }); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    const gravarReal = DBDemo.gravarLote;
    try {
      DBDemo.gravarLote = async function (g) { await pausa(400); return gravarReal.call(this, g); };
      registrarFalha({ data: hoje(), produtoId: 'e7b-prod', filamentoId: 'e7b-fil', gramas: 5, motivo: 'Outro', obs: '', ordemId: 'e7b-n1' }); novoGrupo();   // a contagem de falhas em voo
      await pausa(120);
      const em = agoraISO();
      doOutro37([{ c: 'ordens', i: 'e7b-n1', t: 'mudar', p: [{ s: { status: 'concluido', fimImpressao: hoje(), fimImpressaoEm: em, fimPor: { p: 'pe-mateus', em }, fim: hoje(), fimEm: em } }] }], false);
      aoVivo37('ordens', 'e7b-n1');
      await pausa(600); await assenta35(); await pausa(900);
    } finally { DBDemo.gravarLote = gravarReal; }
    const av = avisos32().filter(t => /^(Mateus|Elis) /.test(t)), cls = $$('#toasts .toast.chegada').map(t => t.textContent);
    ok('Aviso de chegada (correção): a mudança do outro aparelho que chega com uma gravação daqui em voo no mesmo registro também avisa ("Mateus concluiu ..."), com a marca de aviso de chegada (no celular, até 2 linhas)',
      av.length === 1 && av[0] === 'Mateus concluiu 4× Peça E7b.' && cls.length === 1 && noBanco('ordens', 'e7b-n1').status === 'concluido', { av, cls, o: noBanco('ordens', 'e7b-n1') });
    limparAvisos();
  });
  await tenta(['Média do preço (correção): exata como a do banco de verdade (132,77, 525,96 e 125,24, onde a conta em ponto flutuante dava 1 centavo a menos), no banco do modo demonstração e no preço refeito do Corrigir; a compra gravada até a versão 21 com 1 centavo a menos ainda refaz sozinha'], async () => {
    const m = (est, preco, valor, g) => bancoAplicarPassos({ estoqueG: est, precoKg: preco }, [{ m: [{ p: 'precoKg', q: 'estoqueG', n: g, v: valor, e: 1000, k: 2 }] }]).precoKg;
    const casos = [[1000, 131.65, 133.88, 1000], [1000, 151.51, 900.4, 1000], [1000, 151.51, 98.96, 1000]];
    const banco = casos.map(c => m(...c)), refeito = casos.map(([e, p, v, g]) => precoRefeito({ estAntes: e, precoAntes: p, precoDepois: 0 }, g, v));
    fil37('e7b-leg', 'PLA Legado E7b', 525.96, 2000);
    put('compras', { id: 'e7b-c-leg', data: hoje(), filamentoId: 'e7b-leg', fornecedorId: 'e7-fo', pesoG: 1000, valor: 900.4, precoKg: 900.4, obs: '', criadoEm: agoraISO(), precoAntes: 151.51, estAntes: 1000, precoDepois: 525.95 });
    await pausa(150); await assenta35();
    const refaz = compraRefaz(byId('compras', 'e7b-c-leg'));
    ok('Média do preço (correção): exata como a do banco de verdade (132,77, 525,96 e 125,24, onde a conta em ponto flutuante dava 1 centavo a menos), no banco do modo demonstração e no preço refeito do Corrigir; a compra gravada até a versão 21 com 1 centavo a menos ainda refaz sozinha',
      iguais(banco, [132.77, 525.96, 125.24]) && iguais(refeito, [132.77, 525.96, 125.24]) && refaz, { banco, refeito, refaz });
  });
  await tenta(['Avisos (correção): registrar a compra (o aviso com Corrigir) logo depois de concluir uma ordem não tira o Desfazer do Concluir'], async () => {
    entra37b('e7b-d1', { qtd: 1, status: 'imprimindo', inicio: ha(30) }); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opConcluir('e7b-d1'); await pausa(100); if (pergunta33()) resposta33(pergunta33().botoes[0]);
    await assenta35();
    const antes = !!botaoAviso37('Desfazer');
    cadComprei('fil', 'e7b-fil'); campo37('pesoG', '1000'); campo37('valor', '100');
    $('#modal form').requestSubmit(); await pausa(100); if (pergunta33()) resposta33('Registrar assim mesmo');
    await assenta35(); await pausa(100);
    const r = { antes, desfazer: !!botaoAviso37('Desfazer'), corrigir: !!botaoAviso37('Corrigir'), avisos: avisos32() };
    ok('Avisos (correção): registrar a compra (o aviso com Corrigir) logo depois de concluir uma ordem não tira o Desfazer do Concluir', r.antes && r.desfazer && r.corrigir, r);
    limparAvisos();
  });
  await tenta(['Impressoras (correção): o aviso de duas ordens na mesma impressora diz onde passar ("no cartão da Impressora 2"), e a dica da Configuração avisa que a manutenção soma as horas de todas'], async () => {
    S.config.impressoras = 3; saveMeta('config'); novoGrupo();
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    entra37b('e7b-i1', { qtd: 1, status: 'imprimindo', inicio: ha(10), impressora: 2 }); entra37b('e7b-i2', { qtd: 2, status: 'imprimindo', inicio: ha(5), impressora: 2 });
    await pausa(150); await assenta35(); limparAvisos();
    opDuplaAvisada = '';
    avisoImpressoraDupla();
    const t = avisos32().find(x => /^A impressora 2 ficou com 2 ordens/.test(x)) || '';
    await tela35('config');
    const dica = txt35(($('#main form select[name="impressoras"]') || document.body).closest('div'));
    S.ordens.filter(o => o.status === 'imprimindo').forEach(o => { concluirOrdem(o); novoGrupo(); });
    S.config.impressoras = 1; saveMeta('config'); novoGrupo();
    await pausa(150); await assenta35(); limparAvisos();
    ok('Impressoras (correção): o aviso de duas ordens na mesma impressora diz onde passar ("no cartão da Impressora 2"), e a dica da Configuração avisa que a manutenção soma as horas de todas',
      /Passe uma para a impressora 1 no cartão da Impressora 2\./.test(t) && !/bloco Na impressora/.test(t) && /A manutenção continua somando as horas de todas\./.test(dica), { t, dica });
  });
  await tenta(['Corrigir compra (correção): salvar sem mudar nada não grava nada (e o aviso diz "Nada mudou", não "corrigida"), e a dica da compra antiga é curta'], async () => {
    await tela35('compras'); limparAvisos();
    cadCorrigirCompra('e7b-c-antiga');
    const dica = txt35($('#modal form')), s0 = seqGrupo, antes = bancoTexto();
    await enviar37();
    const r = { grupos: seqGrupo - s0, igual: bancoTexto() === antes, avisos: avisos32(), aberta: titulo35() };
    fechar35();
    ok('Corrigir compra (correção): salvar sem mudar nada não grava nada (e o aviso diz "Nada mudou", não "corrigida"), e a dica da compra antiga é curta',
      !r.grupos && r.igual && !r.aberta && r.avisos.some(t => /^Nada mudou: a compra continua como estava\./.test(t)) && !r.avisos.some(t => /Compra corrigida/.test(t)) && /Compra antiga: confira o preço médio por kg que deve ficar\./.test(dica), { r, dica: dica.slice(0, 200) });
  });
  // 38. segurança (checkup de 30/11/2026, versão 23): a unidade do insumo vai escapada nas saídas que montavam HTML com ela crua
  // (Registrar compra no computador e nas fichas do celular, os dois ramos da prévia da linha e coluna Sobra); a foto só aceita imagem
  // que o navegador redesenha e regrava (as boas sobem como JPG; nada sobe se ela não abrir); a Shopee só abre os endereços oficiais
  // em https (a função e o Conectar que a usa); trocar a senha confere a senha atual antes, num cliente à parte sem guardar sessão, e
  // manda current_password; e Sair de todos os aparelhos pergunta antes, encerra as sessões (scope global) e, com o servidor lento,
  // avisa que continua tentando em vez de dizer que falhou.
  await tenta(['Segurança: a unidade do insumo vai escapada no HTML da quantidade (lista do Registrar compra e coluna Sobra)',
    'Segurança: a janela Registrar compra com um insumo de unidade maliciosa não executa nada nem cria a tag (a unidade aparece como texto)',
    'Segurança: as fichas do O que chegou e a prévia da linha também mostram a unidade maliciosa como texto',
    'Segurança: a prévia da linha sem conta (quantidade apagada: "tem", "a fila usa" e "faltam") também mostra a unidade maliciosa como texto'], async () => {
    const mal = '<img src=x onerror=window.__xss38=1><b class=xss38>';
    const m = { t: 'ins', id: 'ins-xss38', nome: 'Insumo 38', un: mal, tem: 3, fila: 2, falta: 0, sobra: 1, minimo: 1, nivel: 'ok', pedido: false, cor: '' };
    const hs = [cadNotaMatHTML(m), cadSobraMat(m)];
    ok('Segurança: a unidade do insumo vai escapada no HTML da quantidade (lista do Registrar compra e coluna Sobra)',
      hs.every(h => !h.includes('<img') && !h.includes('<b class=xss38') && h.includes('&lt;img')), hs);
    window.__xss38 = undefined;
    put('insumos', { id: 'ins-xss38', nome: 'Insumo XSS 38', unidade: mal, custo: 2, estoque: 0, minimo: 5 });   // acabou: entra nas fichas
    await pausa(150); await assenta35(); limparAvisos();
    cadNovaCompra();
    await pausa(400);
    const pal = cadNotaPaletaHTML();
    const r = { aberta: !!$('#modal.open'), tag: !!document.querySelector('.xss38'), img: $$('#modal img').filter(i => i.getAttribute('src') === 'x').length,
      nome: $('#modal').innerHTML.includes('Insumo XSS 38'), texto: $('#modal').textContent.includes(mal), exec: window.__xss38 };
    // a ficha do insumo (cadNotaPaletaHTML) e, depois de pôr o insumo na nota, a prévia da linha (#cadNI0: "tem ... · a fila usa ...")
    const posto = !!cadNotaPor('ins', 'ins-xss38'); cadNotaPintar(); cadNotaPrevia(); await pausa(300);
    const linha = $('#modal #cadNI0');
    const f = { palNome: pal.includes('Insumo XSS 38'), palCru: pal.includes('<b class=xss38'), palEsc: pal.includes('&lt;img'), posto, linha: !!linha,
      previaTexto: !!linha && linha.textContent.includes(mal), previaEsc: !!linha && linha.innerHTML.includes('&lt;img'),
      tag: !!document.querySelector('.xss38'), exec: window.__xss38 };
    // o outro ramo da prévia (#cadNI0 sem conta): a quantidade apagada mostra "tem ..."; com um produto que usa o insumo numa ordem
    // da fila, também "a fila usa ..." e "faltam ..."
    put('produtos', { id: 'prod-xss38', nome: 'Peça XSS 38', materiais: [], insumos: [{ insumoId: 'ins-xss38', qtd: 2 }], horas: 1, estoque: 0, precos: { direta: 10 } });
    const o38 = novaOrdem({ produtoId: 'prod-xss38', qtd: 3 });
    await pausa(150); await assenta35();
    window.__xss38 = undefined;
    const q0 = $('#modal #cadNQ0'); if (q0) { q0.value = ''; q0.dispatchEvent(new Event('input', { bubbles: true })); }
    cadNotaPrevia(); await pausa(300);
    const l2 = $('#modal #cadNI0');
    const g = { txt: l2 && l2.textContent, q: cadNotaEst.itens[0] && cadNotaEst.itens[0].q, partes: !!l2 && /^tem .* · a fila usa .* · faltam /.test(l2.textContent),
      nMal: l2 ? l2.textContent.split(mal).length - 1 : 0, tag: !!document.querySelector('.xss38'), exec: window.__xss38 };
    fechar35();
    ok('Segurança: a janela Registrar compra com um insumo de unidade maliciosa não executa nada nem cria a tag (a unidade aparece como texto)',
      r.aberta && !r.tag && !r.img && r.nome && r.texto && r.exec === undefined, r);
    ok('Segurança: as fichas do O que chegou e a prévia da linha também mostram a unidade maliciosa como texto',
      f.palNome && !f.palCru && f.palEsc && f.posto && f.linha && f.previaTexto && f.previaEsc && !f.tag && f.exec === undefined, f);
    ok('Segurança: a prévia da linha sem conta (quantidade apagada: "tem", "a fila usa" e "faltam") também mostra a unidade maliciosa como texto',
      g.q === 0 && g.partes && g.nMal === 3 && !g.tag && g.exec === undefined, g);
    const ord38 = o38 && byId('ordens', o38.id); if (ord38) excluirOrdem(ord38);
    rm('produtos', 'prod-xss38'); rm('insumos', 'ins-xss38'); await pausa(100); await assenta35();
  });

  await tenta(['Segurança: a foto do produto só aceita imagem que o navegador redesenha (SVG recusado; arquivo renomeado que não abre não sobe)'], async () => {
    // espia o envio: nada recusado chega a DB.enviarArquivo, e PNG, JPG, WebP, GIF e BMP de verdade sobem como .jpg (image/jpeg, FF D8 FF)
    const subidos = [], dbEnviar = DB.enviarArquivo;
    DB.enviarArquivo = async (p, b, t) => { subidos.push({ p, t, tipo: b.type, cab: [...new Uint8Array(await b.slice(0, 3).arrayBuffer())].join(',') }); return dbEnviar.call(DB, p, b, t); };
    try {
      const tipo = async (t, conteudo = 'x') => { try { await enviarArquivo(new File([conteudo], 'foto', { type: t }), 'produtos', true); return 'enviou'; } catch (e) { return e.message; } };
      const svgTxt = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss38b=1</script></svg>';
      const svg = await tipo('image/svg+xml', svgTxt), pngFalso = await tipo('image/png', svgTxt), gifFalso = await tipo('image/gif');
      const recusadosSubiram = subidos.splice(0).length;
      const tela = t => new Promise(r => { const c = document.createElement('canvas'); c.width = 3; c.height = 2; c.getContext('2d').fillRect(0, 0, 3, 2); c.toBlob(r, t); });
      const bmp = new Uint8Array(58), v = new DataView(bmp.buffer);
      bmp[0] = 66; bmp[1] = 77; v.setUint32(2, 58, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true); v.setInt32(18, 1, true); v.setInt32(22, 1, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true); v.setUint32(34, 4, true);
      const validas = { png: await tela('image/png'), jpeg: await tela('image/jpeg'), webp: await tela('image/webp'),
        gif: Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), c => c.charCodeAt(0)), bmp };
      const boas = {};
      for (const [k, dados] of Object.entries(validas)) {
        try {
          const x = await enviarArquivo(new File([dados], 'foto.' + k, { type: 'image/' + k }), 'produtos', true), s = subidos.splice(0);
          boas[k] = (s.length === 1 && s[0].p === x.path && /\.jpg$/.test(x.path) && s[0].tipo === 'image/jpeg' && s[0].t === 'image/jpeg' && s[0].cab === '255,216,255') || s;
          removerArquivos([x.path]);
        } catch (e) { subidos.splice(0); boas[k] = e.message; }
      }
      const fonte = await (await fetch('js/views-cadastros.js?t=' + Date.now())).text();
      ok('Segurança: a foto do produto só aceita imagem que o navegador redesenha (SVG recusado; arquivo renomeado que não abre não sobe)',
        svg === 'Use uma foto JPG, PNG, WebP, GIF, AVIF ou BMP.' && pngFalso === 'Não consegui ler esta foto. Use outra (JPG, PNG ou WebP).'
        && gifFalso === 'Não consegui ler esta foto. Use outra (JPG, PNG ou WebP).' && !recusadosSubiram && Object.values(boas).every(b => b === true)
        && JSON.stringify(FOTO_TIPOS) === '["image/jpeg","image/png","image/webp","image/gif","image/avif","image/bmp"]'
        && fonte.includes("accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp' }"), { svg, pngFalso, gifFalso, recusadosSubiram, boas });
    } finally { DB.enviarArquivo = dbEnviar; }
  });

  await tenta(['Segurança: a conexão com a Shopee só abre os endereços oficiais da função de borda, em https'], async () => {
    const c = { boa: shpEnderecoOk('https://open.shopee.com.br/auth?auth_type=seller&partner_id=1'), teste: shpEnderecoOk('https://open.sandbox.test-stable.shopee.com/auth?x=1'),
      http: shpEnderecoOk('http://open.shopee.com.br/auth'), parecido: shpEnderecoOk('https://open.shopee.com.br.golpe.example/auth'),
      js: shpEnderecoOk('javascript:alert(1)'), vazio: shpEnderecoOk(''), lixo: shpEnderecoOk('não é endereço'), nulo: shpEnderecoOk(null),
      antigo: shpEnderecoOk('https://openplatform.shopee.com.br/api/v2/shop/auth_partner?x=1'), parceiro: shpEnderecoOk('https://partner.shopeemobile.com/api/v2/shop/auth_partner') };
    ok('Segurança: a conexão com a Shopee só abre os endereços oficiais da função de borda, em https',
      c.boa.startsWith('https://open.shopee.com.br/auth') && c.teste.startsWith('https://open.sandbox.test-stable.shopee.com/') && c.antigo.startsWith('https://openplatform.shopee.com.br/')
      && !c.parceiro && !c.http && !c.parecido && !c.js && !c.vazio && !c.lixo && !c.nulo, c);
  });

  await tenta(['Segurança: Conectar a loja da Shopee confere o endereço antes de abrir (fora da lista: avisa e fica na página)'], async () => {
    // 1º um endereço desta mesma página com outro # (se o shpConectar deixar de conferir, só o # muda e o teste não sai daqui);
    // 2º, só se o 1º passou, um endereço parecido com o oficial (em .invalid, que nunca resolve)
    const chamarReal = shpChamar, antes = location.href;
    const conecta = async url => { shpChamar = async () => ({ url, estado: 'e38' }); limparAvisos(); await shpConectar(); await pausa(30);
      return { url, avisos: avisos32(), saiu: location.href !== antes }; };
    try {
      const proprio = await conecta(antes.split('#')[0] + '#shp38');
      // o 2º só roda se o shpEnderecoOk recusar o endereço parecido (se ele aceitar, a verificação falha aqui sem sair da página)
      const urlParecida = 'https://open.shopee.com.br.golpe.invalid/auth?x=1';
      const parecido = proprio.saiu || shpEnderecoOk(urlParecida) ? null : await conecta(urlParecida);
      ok('Segurança: Conectar a loja da Shopee confere o endereço antes de abrir (fora da lista: avisa e fica na página)',
        [proprio, parecido].every(x => x && !x.saiu && x.avisos.some(t => /^A Shopee devolveu um endereço inesperado\. Nada foi aberto\./.test(t))), { proprio, parecido });
    } finally { shpChamar = chamarReal; if (location.href !== antes) { history.replaceState(null, '', antes); render(); } limparAvisos(); }
  });

  await tenta(['Segurança: a tela Minha conta pede a senha atual e tem Sair deste aparelho e Sair de todos os aparelhos',
    'Segurança: trocar a senha confere a senha atual antes (errada: não troca e avisa; igual à nova: avisa; certa: troca levando current_password)',
    'Segurança: Sair de todos os aparelhos pergunta antes (Sair de todos, Cancelar) e encerra as sessões no servidor com scope global',
    'Segurança: Sair de todos com o servidor lento avisa que continua tentando (sem dizer que falhou) e espera a resposta: com erro, avisa e libera a saída'], async () => {
    const auth = await (await fetch('js/auth.js?t=' + Date.now())).text();
    ok('Segurança: a tela Minha conta pede a senha atual e tem Sair deste aparelho e Sair de todos os aparelhos',
      auth.includes('name="atual" type="password" autocomplete="current-password" required') && auth.includes('onclick="sairDeTodos()">Sair de todos os aparelhos</button>')
      && auth.includes('onclick="sair()">Sair deste aparelho</button>'), 0);
    await assenta35();
    const form = document.createElement('form');
    form.innerHTML = '<input name="atual"><input name="nova"><input name="nova2"><button type="button">x</button><button>Trocar senha</button>';
    const botaoTrocar = form.querySelector('button:not([type=button])');
    const supaReal = window.supabase, sbReal = sb, chamadas = [];
    let opcoes = null;
    clienteConfere = null;
    // o cliente à parte da conferência: guarda as opções com que foi criado e se o botão Trocar senha estava travado na hora
    window.supabase = { ...supaReal, createClient: (u, k, o) => { opcoes = o; return { auth: {
      signInWithPassword: async ({ password }) => { chamadas.push(['conferiu', password, !!(o && o.auth && o.auth.persistSession === false), botaoTrocar.disabled]); return { error: password === 'certa-123' ? null : { message: 'Invalid login credentials' } }; },
      signOut: async a => { chamadas.push(['saiu-temporario', a && a.scope]); return {}; } } }; } };
    sb = { auth: {
      updateUser: async a => { chamadas.push(['trocou', a.password, a.current_password]); return { error: null }; },
      signOut: async a => { chamadas.push(['sair-todos', a && a.scope]); return { error: { message: 'sem rede (teste)' } }; } } };
    try {
      const enviar = async (a, n, n2) => { form.atual.value = a; form.nova.value = n; form.nova2.value = n2; limparAvisos(); await trocarSenha({ preventDefault() {}, target: form }); await pausa(30); return avisos32(); };
      const errada = await enviar('errada', 'nova-senha-1', 'nova-senha-1'), cErrada = chamadas.splice(0);
      const igual = await enviar('certa-123', 'certa-123', 'certa-123'), cIgual = chamadas.splice(0);
      const certa = await enviar('certa-123', 'nova-senha-1', 'nova-senha-1'), cCerta = chamadas.splice(0);
      const op = (opcoes && opcoes.auth) || {};
      ok('Segurança: trocar a senha confere a senha atual antes (errada: não troca e avisa; igual à nova: avisa; certa: troca levando current_password)',
        errada.some(t => /A senha atual não confere/.test(t)) && !cErrada.some(x => x[0] === 'trocou') && cErrada.some(x => x[0] === 'conferiu' && x[2] && x[3])
        && igual.some(t => /igual à atual/.test(t)) && !cIgual.length
        && certa.some(t => /^Senha alterada/.test(t)) && JSON.stringify(cCerta.find(x => x[0] === 'trocou')) === '["trocou","nova-senha-1","certa-123"]'
        && cCerta.some(x => x[0] === 'saiu-temporario' && x[1] === 'local')
        && op.persistSession === false && op.autoRefreshToken === false && op.storageKey === 'nexos-confere-senha' && !botaoTrocar.disabled,
        { errada, cErrada, igual, cIgual, certa, cCerta, opcoes: op, travadoNoFim: botaoTrocar.disabled });
      // o aviso de demora fica curto (40 ms): com a resposta na hora, ele não pode aparecer depois do erro
      limparAvisos(); sairTodosEsperaMs = 40; sairDeTodos(); await pausa(60);
      const botoes = $$('#modal .pergunta-botoes button').map(b => b.textContent.trim());
      responder(1); await pausa(60);                                 // Cancelar: nada acontece
      const cancelou = chamadas.splice(0);
      sairDeTodos(); await pausa(60); responder(0); await pausa(250);   // Sair de todos: o servidor de teste não responde, então avisa e não recarrega
      const saiu = chamadas.splice(0), av = avisos32();
      ok('Segurança: Sair de todos os aparelhos pergunta antes (Sair de todos, Cancelar) e encerra as sessões no servidor com scope global',
        JSON.stringify(botoes) === '["Sair de todos","Cancelar"]' && !cancelou.length && JSON.stringify(saiu) === '[["sair-todos","global"]]'
        && av.some(t => /Não foi possível sair dos outros aparelhos/.test(t)) && !av.some(t => /ainda não respondeu/.test(t)) && authSaindo === false,
        { botoes, cancelou, saiu, av });
      // servidor lento: passa do tempo de espera (encurtado aqui), avisa que continua tentando sem dizer que falhou, segue saindo
      // (authSaindo ligado) e espera a resposta de verdade; esta chega com erro, então avisa e libera a saída comum
      limparAvisos(); sairTodosEsperaMs = 40;
      sb.auth.signOut = a => new Promise(res => setTimeout(() => { chamadas.push(['sair-todos-lento', a && a.scope]); res({ error: { message: 'demorou e falhou (teste)' } }); }, 250));
      sairDeTodos(); await pausa(60);
      // só durante o clique, esperas de 1 s ou mais viram 100 ms: se a corrida antiga de 5 s voltar, ela vence a resposta de 250 ms
      // e a verificação pega o "falhou" antes da hora
      const esperaReal = window.setTimeout;
      window.setTimeout = (fn, ms, ...resto) => esperaReal(fn, ms >= 1000 ? 100 : ms, ...resto);
      try { responder(0); } finally { window.setTimeout = esperaReal; }
      await pausa(130);
      const durante = { av: avisos32(), saindo: authSaindo };
      await pausa(300);
      const depois = { av: avisos32(), saindo: authSaindo, ch: chamadas.splice(0) };
      ok('Segurança: Sair de todos com o servidor lento avisa que continua tentando (sem dizer que falhou) e espera a resposta: com erro, avisa e libera a saída',
        durante.saindo === true && durante.av.some(t => /ainda não respondeu/.test(t)) && !durante.av.some(t => /Não foi possível/.test(t))
        && depois.saindo === false && depois.av.some(t => /Não foi possível sair dos outros aparelhos \(demorou e falhou/.test(t))
        && !depois.av.some(t => /ainda não respondeu/.test(t)) && JSON.stringify(depois.ch) === '[["sair-todos-lento","global"]]', { durante, depois });
    } finally { window.supabase = supaReal; sb = sbReal; clienteConfere = null; sairTodosEsperaMs = 5000; authSaindo = false; limparAvisos(); }
  });

  // versão 24: a senha que o servidor recusa pelas regras do painel (vazada, curta, sem os tipos de caractere, longa demais) é explicada
  // em português, com o mínimo e os tipos que a mensagem do servidor traz; Minha conta e Criar conta barram a senha de mais de 72 bytes
  // antes de falar com o servidor; entrar com uma senha que não segue mais as regras abre o sistema com o aviso para trocar (também
  // depois do "Tentar de novo" de uma carga que falhou, e só para a própria conta); a função cadastro usa as mesmas frases
  // (tests/senha/testar.mjs roda as duas com as respostas do servidor e confere que dão o mesmo texto).
  await tenta(['Segurança: a senha recusada pelo servidor (vazada, curta, sem os tipos de caractere, longa demais) é explicada em português, com o mínimo e os tipos exigidos',
    'Segurança: Minha conta explica a senha recusada, a senha atual errada e o pedido de entrar de novo; a senha longa demais (72 bytes) não sai do aparelho, nem no Criar conta',
    'Segurança: entrar com uma senha que o servidor diz que não segue mais as regras abre o sistema com o aviso para trocar (uma vez, só para a própria conta)',
    'Segurança: a função cadastro explica a senha recusada com as mesmas frases do site e confere os 72 bytes antes de olhar os códigos'], async () => {
    // fim de linha do jeito que o git deixar no disco (core.autocrlf): as conferências por texto usam \n
    const texto = async f => (await (await fetch(f + '?t=' + Date.now())).text()).replace(/\r\n?/g, '\n');
    const auth = await texto('js/auth.js'), borda = await texto('supabase/functions/cadastro/index.ts');
    // respostas do servidor de login (supabase/auth): weak_password traz os motivos; o texto traz o mínimo e os conjuntos exigidos
    const fraca = (reasons, message) => ({ name: 'AuthWeakPasswordError', code: 'weak_password', status: 422, reasons, message });
    const FIM = '. Escolha outra, longa e que você não use em nenhum outro lugar.';
    const vazada = senhaRecusada(fraca(['pwned'], 'Password is known to be weak and easy to guess, please choose a different one.'));
    const curta = senhaRecusada(fraca(['length'], 'Password should be at least 12 characters.'));
    const tipos = senhaRecusada(fraca(['characters'], 'Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, ABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789.'));
    const letras = senhaRecusada(fraca(['characters'], 'Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789.'));
    const simbolo = senhaRecusada(fraca(['characters'], "Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, ABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789, !@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~."));
    const duas = senhaRecusada(fraca(['length', 'pwned'], 'Password should be at least 12 characters. Password is known to be weak and easy to guess, please choose a different one.'));
    const longa = senhaRecusada({ name: 'AuthApiError', code: 'validation_failed', status: 422, message: 'Password cannot be longer than 72 characters' });
    const outras = [senhaRecusada({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }),
      senhaRecusada({ name: 'AuthRetryableFetchError', status: 500, message: 'Unable to perform password strength check with HaveIBeenPwned.org.' }),
      senhaRecusada({ name: 'AuthApiError', code: 'same_password', status: 422, message: 'New password should be different from the old password.' }),
      senhaRecusada({ name: 'AuthApiError', code: 'current_password_invalid', status: 400, message: 'Current password required when setting new password.' }),
      senhaRecusada({ code: '42501', message: 'permission denied for table membros' }), senhaRecusada(null)];
    ok('Segurança: a senha recusada pelo servidor (vazada, curta, sem os tipos de caractere, longa demais) é explicada em português, com o mínimo e os tipos exigidos',
      vazada === 'O servidor recusou essa senha: ela já apareceu em vazamentos de senhas de outros sites' + FIM
      && curta === 'O servidor recusou essa senha: ela é mais curta do que o mínimo de 12 caracteres' + FIM
      && tipos === 'O servidor recusou essa senha: ela precisa ter pelo menos uma letra minúscula, uma letra maiúscula e um número' + FIM
      && letras === 'O servidor recusou essa senha: ela precisa ter pelo menos uma letra e um número' + FIM
      && simbolo === 'O servidor recusou essa senha: ela precisa ter pelo menos uma letra minúscula, uma letra maiúscula, um número e um símbolo (como ! @ # $)' + FIM
      && duas === 'O servidor recusou essa senha: ela já apareceu em vazamentos de senhas de outros sites e é mais curta do que o mínimo de 12 caracteres' + FIM
      && longa === SENHA_LONGA && /72/.test(SENHA_LONGA) && outras.every(x => x === ''),
      { vazada, curta, tipos, letras, simbolo, duas, longa, outras });

    // Minha conta: o servidor recusa a troca (respostas reais) ou a senha nova passa de 72 bytes; Criar conta com a mesma senha longa
    const FRASE72 = 'Não esqueço: a canção do sabiá às três da manhã é a minha senha!';   // 64 letras, 73 bytes
    await assenta35();
    const form = document.createElement('form');
    form.innerHTML = '<input name="atual"><input name="nova"><input name="nova2"><button type="button">x</button><button>Trocar senha</button>';
    const supaReal = window.supabase, sbReal = sb, fetchReal = window.fetch, chamadas = [];
    let resposta = null;
    clienteConfere = null;
    window.supabase = { ...supaReal, createClient: () => ({ auth: {
      signInWithPassword: async () => { chamadas.push('conferiu'); return { error: null }; }, signOut: async () => ({}) } }) };
    sb = { auth: { updateUser: async () => { chamadas.push('trocou'); return { error: resposta }; } } };
    const msgCad = document.createElement('div'), btnCad = document.createElement('button');
    msgCad.id = 'authMsg'; btnCad.id = 'authBtn'; btnCad.textContent = 'Criar conta';
    const botaoTrocar = form.querySelector('button:not([type=button])');
    let cad = null;
    try {
      // depois de cada recusa o botão Trocar senha volta a funcionar (a pessoa corrige a senha e tenta de novo)
      const enviar = async (erro, nova = 'nova-senha-1') => {
        resposta = erro; form.atual.value = 'certa-123'; form.nova.value = nova; form.nova2.value = nova; limparAvisos(); chamadas.length = 0;
        await trocarSenha({ preventDefault() {}, target: form }); await pausa(30);
        return { av: avisos32(), ch: chamadas.slice(), travado: botaoTrocar.disabled };
      };
      const tVazada = await enviar(fraca(['pwned'], 'Password is known to be weak and easy to guess, please choose a different one.'));
      const tAtual = await enviar({ name: 'AuthApiError', code: 'current_password_invalid', status: 400, message: 'Current password required when setting new password.' });
      const tSemAtual = await enviar({ name: 'AuthApiError', code: 'current_password_required', status: 400, message: 'Current password required when setting new password.' });
      const tReaut = await enviar({ name: 'AuthApiError', code: 'reauthentication_needed', status: 400, message: 'Password update requires reauthentication' });
      const tOutro = await enviar({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' });
      const tLonga = await enviar(null, FRASE72);
      // Criar conta com a senha longa: nada vai para a função cadastro (o fetch de teste responde sem rede e anota o pedido)
      const pedidos = [];
      window.fetch = async u => { pedidos.push(String(u)); return new Response('{"erro":"resposta de teste"}', { status: 400, headers: { 'Content-Type': 'application/json' } }); };
      document.body.appendChild(msgCad); document.body.appendChild(btnCad);
      const fc = document.createElement('form');
      fc.innerHTML = '<input name="email" value="convidado@exemplo.invalid"><input name="senha"><input name="senha2"><input name="codigo" value="ABCD-EFGH">';
      fc.senha.value = FRASE72; fc.senha2.value = FRASE72;
      await fazerCadastro({ preventDefault() {}, target: fc }); await pausa(30);
      cad = { msg: msgCad.textContent, pedidos, botao: [btnCad.disabled, btnCad.textContent] };
      ok('Segurança: Minha conta explica a senha recusada, a senha atual errada e o pedido de entrar de novo; a senha longa demais (72 bytes) não sai do aparelho, nem no Criar conta',
        tVazada.av.length === 1 && tVazada.av[0].startsWith(vazada) && !/Password|weak/i.test(tVazada.av[0])
        && [tAtual, tSemAtual].every(t => t.av.some(x => /^A senha atual não confere/.test(x)))
        && tReaut.av.some(x => /^Por segurança, o servidor só deixa trocar a senha logo depois de entrar\./.test(x))
        && tOutro.av.some(x => /^Não foi possível trocar a senha: Failed to fetch/.test(x))
        && tLonga.av.some(x => x.startsWith(SENHA_LONGA)) && !tLonga.ch.length
        && [tVazada, tAtual, tSemAtual, tReaut, tOutro, tLonga].every(t => !t.travado)
        && cad.msg === SENHA_LONGA && !cad.pedidos.length && cad.botao[0] === false && cad.botao[1] === 'Criar conta',
        { tVazada, tAtual, tSemAtual, tReaut, tOutro, tLonga, cad });
    } finally { window.fetch = fetchReal; window.supabase = supaReal; sb = sbReal; clienteConfere = null; msgCad.remove(); btnCad.remove(); limparAvisos(); }

    // o aviso de entrar com uma senha que não segue mais as regras: guardado por guardarAvisoDaSenha (memória e localStorage, que
    // sobrevive a recarregar, a uma aba nova e a reabrir o navegador quando a carga falha), mostrado por mostrarAvisoDaSenha
    let guardadoAntes = null;
    try { guardadoAntes = localStorage.getItem('nexos-aviso-senha'); } catch (e) { /* sem localStorage */ }
    const avisoAntes = avisoDaSenha, eu = { id: EU.id };
    const pwned = { reasons: ['pwned'], message: 'Password is known to be weak and easy to guess, please choose a different one.' };
    const lerGuardado = () => { try { return JSON.parse(localStorage.getItem('nexos-aviso-senha') || 'null'); } catch (e) { return 'erro'; } };
    let aviso = '', guardado = null, depoisBoa = null, t1 = [], t2 = [], t3 = [], tMem = [], tMem2 = [], restou = 'x';
    try {
      guardarAvisoDaSenha({ user: eu, session: {}, weakPassword: pwned });
      aviso = avisoDaSenha; guardado = lerGuardado();
      guardarAvisoDaSenha({ user: eu, session: {} });                 // a entrada seguinte, com senha boa, apaga o aviso velho
      depoisBoa = [avisoDaSenha, lerGuardado()];
      guardarAvisoDaSenha({ user: eu, session: {}, weakPassword: pwned });
      avisoDaSenha = '';                                              // a carga falhou e a página recarregou: a memória foi embora
      limparAvisos(); mostrarAvisoDaSenha(); t1 = avisos32();
      limparAvisos(); mostrarAvisoDaSenha(); t2 = avisos32();         // não repete
      // navegador sem armazenamento (dados do site bloqueados): o aviso vem só da memória, uma vez
      guardarAvisoDaSenha({ user: eu, session: {}, weakPassword: pwned });
      try { localStorage.removeItem('nexos-aviso-senha'); } catch (e) { /* já é o caso só na memória */ }
      limparAvisos(); mostrarAvisoDaSenha(); tMem = avisos32();
      limparAvisos(); mostrarAvisoDaSenha(); tMem2 = avisos32();
      guardarAvisoDaSenha({ user: { id: 'outra-conta-38' }, session: {}, weakPassword: pwned });
      avisoDaSenha = '';
      limparAvisos(); mostrarAvisoDaSenha(); t3 = avisos32(); restou = lerGuardado();   // aviso guardado de outra conta não aparece
    } finally {
      avisoDaSenha = avisoAntes; limparAvisos();
      try { if (guardadoAntes == null) localStorage.removeItem('nexos-aviso-senha'); else localStorage.setItem('nexos-aviso-senha', guardadoAntes); } catch (e) { /* sem localStorage */ }
    }
    // as âncoras começam na quebra de linha e no recuo: uma chamada comentada ("// guardarAvisoDaSenha") não passa
    const entradas = auth.split('\n    guardarAvisoDaSenha(data);\n    await aposLogin(data.session);').length - 1;
    const noFim = auth.includes('\n  carregarEquipe();\n  mostrarAvisoDaSenha();\n}');
    ok('Segurança: entrar com uma senha que o servidor diz que não segue mais as regras abre o sistema com o aviso para trocar (uma vez, só para a própria conta)',
      aviso === 'A sua senha já apareceu em vazamentos de senhas de outros sites. Troque agora em Perfil e equipe → Minha conta.'
      && guardado && guardado.id === EU.id && guardado.aviso === aviso && depoisBoa[0] === '' && depoisBoa[1] === null
      && t1.length === 1 && t1[0].startsWith(aviso) && !t2.length && tMem.length === 1 && tMem[0].startsWith(aviso) && !tMem2.length
      && !t3.length && restou === null && entradas === 2 && noFim,
      { aviso, guardado, depoisBoa, t1, t2, tMem, tMem2, t3, restou, entradas, noFim });

    // a função cadastro: as mesmas frases e regex do site, os 72 bytes antes dos códigos (nos dois caminhos) e o catch que explica antes
    // do erro genérico; as âncoras começam na quebra de linha e no recuo (linha comentada ou levada para dentro de outro bloco não passa)
    const iCatch = borda.indexOf('\n  } catch (e) {\n    const fraca = senhaFraca(e);'), i400 = borda.indexOf('\n    if (fraca) return json({ erro: fraca }, 400);');
    const i500 = borda.indexOf('\n    return json({ erro: "Não foi possível criar a conta agora. Tente de novo." }, 500);');
    const iTam = borda.indexOf('\n    if (password.length < 8 || password.length > 72)');
    const iBytes = borda.indexOf('\n    if (new TextEncoder().encode(password).length > 72) return json({ erro: SENHA_LONGA }, 400);');
    const iPrimeiro = borda.indexOf('\n    if (primeiro) {'), iCodigo = borda.indexOf('admin.rpc("confere_codigo"');
    const iguais = ['já apareceu em vazamentos de senhas de outros sites', 'é mais curta do que o mínimo de ', ' caracteres', 'é mais curta do que o mínimo definido',
      'precisa ter pelo menos ', 'não tem os tipos de caractere exigidos', 'uma letra minúscula', 'uma letra maiúscula', 'um número', 'um símbolo (como ! @ # $)',
      'O servidor recusou essa senha', FIM, SENHA_LONGA, '/weak|easy to guess|at least \\d+ char|should contain/i',
      '/known to be weak|easy to guess/i', '/cannot be longer than|exceeds 72 bytes/i', '/each:[\\s\\S]*[!@#$%^&*]/', '/at least (\\d+) char/i'];
    const faltam = iguais.filter(f => !borda.includes(f) || !auth.includes(f));
    ok('Segurança: a função cadastro explica a senha recusada com as mesmas frases do site e confere os 72 bytes antes de olhar os códigos',
      iCatch >= 0 && iCatch === borda.lastIndexOf('\n  } catch (e) {') && i400 > iCatch && i500 > i400
      && iTam >= 0 && iBytes > iTam && iPrimeiro > iBytes && iCodigo > iBytes && !faltam.length,
      { iCatch, i400, i500, iTam, iBytes, iPrimeiro, iCodigo, faltam });
  });

  window.confirm = confirmarDeVerdade;
  await carregarTudo();

  // 39. versão 25: orçamento com peça sob encomenda calculada, centavos exatos e conferência dos valores do custo. Centavos: o
  // arredondamento exato (centavos, arredCentavo), o total do orçamento feito em centavos inteiros (totalOrcamento, também em 300
  // orçamentos sorteados contra a mesma conta em números inteiros), o PDF, a impressão e o texto do WhatsApp batendo os totais, a venda
  // com o desconto repartido em centavos exatos (comItensParaVenda: os centavos que sobram na linha de maior valor e uma unidade numa linha
  // própria; em 300 sorteados, o total do pedido é o do orçamento) e o preço sugerido do produto e da peça arredondado ao centavo de forma
  // exata (onde toFixed erra). A peça sob encomenda: a conta guardada no item (contaDoItem), a prévia do orçamento (custo, tempo e
  // filamento; o aviso de avulso só para o item sem conta), a venda com o custo da conta, a conta perdida (aba da versão 24) que vira item
  // avulso, a calculadora por cima do orçamento (Cancelar, Usar, Mudar a conta, Cadastrar também como produto sem dobrar) e o orçamento
  // salvo que grava só o que mudou. A conferência dos valores do custo: o aviso em Precisa de atenção e no Painel, a linha discreta nas três
  // prévias, o quadro da Configuração (contas pequenas, botões e a caixa) e o salvar que grava só o que mudou.
  const confirma39 = window.confirm;
  window.confirm = () => true;
  const norm39 = s => String(s ?? '').replace(/\s+/g, ' ');
  const reais39 = t => numTexto(String(t ?? '').replace(/\*/g, ''));
  const cents39 = t => Math.round(reais39(t) * 100);
  const digita39 = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); return el; };
  const campo39 = (form, k) => campoDoForm(form, k);
  const naLinha39 = (row, k) => (row && row.querySelector(`[data-col="${k}"]`)) || { value: null };
  const linhas39 = form => $$('[data-rows="itens"] .row', form);
  const pecaNaCalc39 = (form, filId, g, horas) => {
    const pr = form.querySelector('[data-rows="materiais"] .row');
    naLinha39(pr, 'filamentoId').value = filId;
    digita39(naLinha39(pr, 'pesoG'), g);
    if (horas !== undefined) digita39(campo39(form, 'horas'), horas);
  };
  let semente39 = 25;
  const sorte39 = () => { semente39 = (semente39 * 1103515245 + 12345) % 2147483648; return semente39 / 2147483648; };
  const entre39 = (a, b) => a + Math.floor(sorte39() * (b - a + 1));
  const FABRICA39 = { kwh: 0.95, potencia: 150, valorImpressora: 2500, vidaUtil: 5000, manutencaoHora: 0.3, maoObraHora: 20, custosFixos: 0, horasMes: 200 };
  const direta39 = copia(byId('canais', 'direta')) || null;
  await pausa(300); fechar35(); limparAvisos();
  Object.assign(S.config, FABRICA39, { falha: 5, falhaAuto: false, imposto: 6, margem: 40, custoConferido: false, impressoras: 1 });
  saveMeta('config');
  put('canais', { id: 'direta', nome: 'Instagram / WhatsApp', pct: 0, fixa: 0, frete: 0 });
  put('filamentos', { id: 'v25-fil', nome: 'PLA 25', tipo: 'PLA', cor: '#cc2222', precoKg: 100, estoqueG: 5000 });
  put('produtos', { id: 'v25-prod', nome: 'Vaso 25', materiais: [{ filamentoId: 'v25-fil', pesoG: 50 }], horas: 1, estoque: 10, precos: { direta: 40 } });
  await pausa(150); await assenta35();

  await tenta(['Centavos: o arredondamento ao centavo é exato (1,005 → 1,01; 2,675 → 2,68; 51,665 → 51,67; −1,005 → −1,01), onde toFixed(2) erra'], async () => {
    const casos = [[1.005, 101], [2.675, 268], [51.665, 5167], [-1.005, -101], [0.285, 29], [1.345, 135], [10.005, 1001], [0.1 + 0.2, 30], [1234.565, 123457], [99.994999, 9999], [0, 0]];
    const errados = casos.map(([v, c]) => [v, centavos(v), c]).filter(x => x[1] !== x[2]);
    ok('Centavos: o arredondamento ao centavo é exato (1,005 → 1,01; 2,675 → 2,68; 51,665 → 51,67; −1,005 → −1,01), onde toFixed(2) erra',
      !errados.length && arredCentavo(1.005) === 1.01 && arredCentavo(2.675) === 2.68 && (1.005).toFixed(2) === '1.00' && (2.675).toFixed(2) === '2.67', errados);
  });

  await tenta(['Centavos: o total do orçamento é feito em centavos inteiros (valor un. com 2 casas, linha = quantidade × valor un. arredondada, subtotal = soma das linhas, desconto com 2 casas, sinal arredondado, restante = total − sinal)',
    'Centavos: em 300 orçamentos sorteados (quantidade quebrada, valor un. com mais casas, desconto e sinal), a conta é a mesma feita em números inteiros: a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total'], async () => {
    const t = totalOrcamento({ itens: [{ qtd: 1, precoUnit: 33.33 }, { qtd: 1, precoUnit: 33.333 }, { qtd: 1.5, precoUnit: 33.33 }], desconto: 10.005, sinalPct: 33.33 });
    // 33,33 + 33,33 (33,333 vale 33,33) + 1,5 × 33,33 = 49,995 → 50,00: subtotal 116,66; desconto 10,01; total 106,65; sinal 35,55 (35,546…); restante 71,10
    ok('Centavos: o total do orçamento é feito em centavos inteiros (valor un. com 2 casas, linha = quantidade × valor un. arredondada, subtotal = soma das linhas, desconto com 2 casas, sinal arredondado, restante = total − sinal)',
      iguais(t.linhas, [{ unit: 33.33, total: 33.33 }, { unit: 33.33, total: 33.33 }, { unit: 33.33, total: 50 }]) && t.subtotal === 116.66 && t.desconto === 10.01 &&
      t.total === 106.65 && t.sinal === 35.55 && t.restante === 71.1 && totalOrcamento({ itens: [{ qtd: 1, precoUnit: 10 }], desconto: 50 }).total === 0, t);
    const c = v => Math.round(v * 100), errados = [];
    for (let n = 0; n < 300; n++) {
      // P: o valor un. em décimos de milésimo de real (até 4 casas); qMil: a quantidade em milésimos (inteira em 40% dos itens)
      const itens = Array.from({ length: entre39(1, 5) }, () => { const qMil = sorte39() < 0.4 ? entre39(1, 12) * 1000 : entre39(1, 20000), P = entre39(1, 60000000); return { qMil, P, qtd: qMil / 1000, precoUnit: P / 10000 }; });
      const D3 = sorte39() < 0.3 ? 0 : entre39(0, 3000000), S100 = sorte39() < 0.3 ? 0 : entre39(0, 10000);
      const t = totalOrcamento({ itens, desconto: D3 / 1000, sinalPct: S100 / 100 });
      // a mesma conta em números inteiros (meio centavo para cima): o valor un., cada linha, o desconto e o sinal
      const ls = itens.map(i => { const u = Math.floor((i.P + 50) / 100); return { u, t: Math.floor((i.qMil * u + 500) / 1000) }; });
      // o desconto vale no máximo o subtotal (correção da revisão: subtotal − desconto = total também com o desconto maior que o subtotal)
      const sub = ls.reduce((s, l) => s + l.t, 0), desc = Math.min(Math.floor((D3 + 5) / 10), sub), tot = Math.max(0, sub - desc), sinal = Math.floor((tot * S100 + 5000) / 10000);
      const certo = ls.every((l, k) => c(t.linhas[k].unit) === l.u && c(t.linhas[k].total) === l.t) && c(t.subtotal) === sub && c(t.desconto) === desc && c(t.total) === tot &&
        c(t.sinal) === sinal && c(t.restante) === tot - sinal && [t.subtotal, t.desconto, t.total, t.sinal, t.restante, ...t.linhas.flatMap(l => [l.unit, l.total])].every(v => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6);
      if (!certo) errados.push({ itens: itens.map(i => [i.qtd, i.precoUnit]), desconto: D3 / 1000, sinalPct: S100 / 100, t, esperado: { ls, sub, desc, tot, sinal } });
    }
    ok('Centavos: em 300 orçamentos sorteados (quantidade quebrada, valor un. com mais casas, desconto e sinal), a conta é a mesma feita em números inteiros: a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total', !errados.length, errados.slice(0, 2));
  });

  await tenta(['Centavos: no PDF e na impressão do orçamento, a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total, e o valor un. aparece com 2 casas (o antigo de mais casas já arredondado)',
    'Centavos: o arquivo PDF mostra os valores certos (1,5 × R$ 33,33 = R$ 50,00 nas duas linhas, o valor un. antigo em R$ 10,33, subtotal R$ 210,32, total R$ 210,31, sinal R$ 70,10 e restante R$ 140,21)',
    'Centavos: no texto do WhatsApp, a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total, com o valor un. em 2 casas'], async () => {
    // três itens de R$ 33,33, duas quantidades quebradas (1,5 × 33,33 = 49,995) e um item antigo guardado com o valor un. de 4 casas
    const o = put('orcamentos', { id: 'v25-orc-doc', numero: 9925, data: hoje(), validade: addDias(hoje(), 7), clienteNome: 'Elis', prazo: '', pagamento: 'Pix', status: 'aberto', desconto: 0.005, sinalPct: 33.33, obs: '',
      itens: [{ produtoId: '', descricao: 'Peça A', qtd: 1, precoUnit: 33.33 }, { produtoId: '', descricao: 'Peça B', qtd: 1, precoUnit: 33.33 }, { produtoId: '', descricao: 'Peça C', qtd: 1, precoUnit: 33.33 },
        { produtoId: '', descricao: 'Modelagem', qtd: 1.5, precoUnit: 33.33 }, { produtoId: '', descricao: 'Ajuste', qtd: 1.5, precoUnit: 33.33 }, { produtoId: '', descricao: 'Item antigo', qtd: 1, precoUnit: 10.3333 }] });
    const d = comDadosOrcamento(o);
    const doc = { linhas: d.itens.reduce((s, i) => s + cents39(i.total), 0), sub: cents39(d.subtotal), desc: -cents39(d.desconto || 'R$ 0,00'), tot: cents39(d.total),
      sinal: cents39(d.sinal && d.sinal.valor), resto: cents39(d.sinal && d.sinal.restante), casas: d.itens.every(i => /^R\$\s\d{1,3}(\.\d{3})*,\d{2}$/.test(i.unit)) };
    const box = document.createElement('div');
    box.innerHTML = comOrcamentoHTML(d);
    const imp = { linhas: $$('tbody tr', box).reduce((s, tr) => s + cents39(tr.children[3].textContent), 0), unidades: $$('tbody tr', box).map(tr => tr.children[2].textContent),
      totais: $$('.doc-total > div', box).map(x => cents39(x.lastElementChild.textContent)) };
    // 99,99 + 50,00 + 50,00 + 10,33 = 210,32; desconto 0,01; total 210,31; sinal 70,10 (210,31 × 33,33% = 70,096…); restante 140,21
    ok('Centavos: no PDF e na impressão do orçamento, a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total, e o valor un. aparece com 2 casas (o antigo de mais casas já arredondado)',
      doc.linhas === doc.sub && doc.sub - doc.desc === doc.tot && doc.sinal + doc.resto === doc.tot && doc.casas && doc.tot === 21031 && doc.sinal === 7010 && d.itens[5].unit === brl(10.33) &&
      d.itens[3].total === brl(50) && imp.linhas === imp.totais[0] && imp.totais[0] + imp.totais[1] === imp.totais[2] && imp.totais[1] === -doc.desc && imp.totais[3] + imp.totais[4] === imp.totais[2] && iguais(imp.unidades, d.itens.map(i => i.unit)),
      { doc, imp, itens: d.itens });
    const pdf = Array.from(pdfOrcamento(d, null), b => String.fromCharCode(b)).join('');
    const noPdf = v => pdf.split('(' + pdfEscapar(pdfCodificar(v)) + ') Tj').length - 1;
    const quer = [[brl(50), 2], [brl(10.33), 2], [brl(210.32), 1], [brl(210.31), 1], [brl(70.1), 1], [brl(140.21), 1]], faltam = quer.filter(([v, n]) => noPdf(v) < n);
    ok('Centavos: o arquivo PDF mostra os valores certos (1,5 × R$ 33,33 = R$ 50,00 nas duas linhas, o valor un. antigo em R$ 10,33, subtotal R$ 210,32, total R$ 210,31, sinal R$ 70,10 e restante R$ 140,21)',
      !faltam.length && !pdf.includes(pdfCodificar('10,3333')) && pdf.startsWith('%PDF-1.4'), faltam);
    const txt = comTextoOrc(o).split('\n'), so = l => l.replace(/\*/g, '');
    const val = rot => { const l = txt.find(x => so(x).startsWith(rot)); return l ? cents39(so(l).split(': ').pop()) : NaN; };
    const itensW = txt.filter(l => l.startsWith('• '));
    const w = { linhas: itensW.reduce((s, l) => s + cents39(l.split(' = ').pop()), 0), sub: val('Subtotal'), desc: -val('Desconto'), tot: val('Total'), sinal: val('Sinal para iniciar'), resto: val('Restante na entrega'),
      casas: itensW.every(l => / — R\$\s\d{1,3}(\.\d{3})*,\d{2} cada = /.test(l)) };
    ok('Centavos: no texto do WhatsApp, a soma das linhas bate com o subtotal, subtotal − desconto = total e sinal + restante = total, com o valor un. em 2 casas',
      itensW.length === 6 && w.linhas === w.sub && w.sub - w.desc === w.tot && w.sinal + w.resto === w.tot && w.casas && w.tot === 21031, { w, txt });
    rm('orcamentos', 'v25-orc-doc');
  });

  await tenta(['Venda do orçamento: o desconto é repartido em centavos exatos (os centavos que sobram na linha de maior valor, desempate pela ordem; nenhuma fração de centavo no valor un.)',
    'Venda do orçamento: a linha cujos centavos não dividem pela quantidade ganha uma unidade numa linha própria (3 × R$ 33,34 − R$ 0,02 = 2 × R$ 33,33 e 1 × R$ 33,34); quantidade quebrada vira 1 unidade com o valor cheio',
    'Venda do orçamento: em 300 orçamentos sorteados, o total do pedido é o total do orçamento ao centavo, com cada valor un. em centavos e quantidades inteiras'], async () => {
    const pares = l => l.map(i => [i.descricao, i.qtd, i.precoUnit]);
    const sobra = comItensParaVenda({ itens: [{ descricao: 'A', qtd: 1, precoUnit: 10 }, { descricao: 'B', qtd: 1, precoUnit: 10 }, { descricao: 'C', qtd: 1, precoUnit: 10.01 }], desconto: 0.02 });
    const empate = comItensParaVenda({ itens: [{ descricao: 'A', qtd: 1, precoUnit: 0.02 }, { descricao: 'B', qtd: 1, precoUnit: 0.02 }, { descricao: 'C', qtd: 1, precoUnit: 0.02 }], desconto: 0.02 });
    ok('Venda do orçamento: o desconto é repartido em centavos exatos (os centavos que sobram na linha de maior valor, desempate pela ordem; nenhuma fração de centavo no valor un.)',
      iguais(pares(sobra), [['A', 1, 9.99], ['B', 1, 9.99], ['C', 1, 10.01]]) && iguais(pares(empate), [['A', 1, 0.02], ['B', 1, 0.01], ['C', 1, 0.01]]) &&
      iguais(repartirCentavos([100, 300, 200], 599), [100, 299, 200]) && iguais(repartirCentavos([2, 2, 2], 4), [2, 1, 1]), { sobra: pares(sobra), empate: pares(empate) });
    const kit = comItensParaVenda({ itens: [{ descricao: 'Kit', qtd: 3, precoUnit: 33.34 }], desconto: 0.02 });
    const quebrada = comItensParaVenda({ itens: [{ descricao: 'Modelagem', qtd: 1.5, precoUnit: 33.33 }, { descricao: 'Peças', qtd: 2, precoUnit: 10 }], desconto: 0 });
    ok('Venda do orçamento: a linha cujos centavos não dividem pela quantidade ganha uma unidade numa linha própria (3 × R$ 33,34 − R$ 0,02 = 2 × R$ 33,33 e 1 × R$ 33,34); quantidade quebrada vira 1 unidade com o valor cheio',
      iguais(pares(kit), [['Kit', 2, 33.33], ['Kit', 1, 33.34]]) && iguais(pares(quebrada), [['Modelagem', 1, 50], ['Peças', 2, 10]]), { kit: pares(kit), quebrada: pares(quebrada) });
    const errados = [];
    for (let n = 0; n < 300; n++) {
      const itens = Array.from({ length: entre39(1, 5) }, (_, k) => ({ descricao: 'Item ' + k, qtd: sorte39() < 0.6 ? entre39(1, 12) : entre39(1, 20000) / 1000, precoUnit: entre39(1, 60000000) / 10000 }));
      const o = { itens, desconto: sorte39() < 0.3 ? 0 : entre39(0, 3000000) / 1000, sinalPct: 0 };
      const pedido = comItensParaVenda(o), alvo = centavos(totalOrcamento({ ...o, itens: comItensOrc(itens) }).total);
      const soma = pedido.reduce((s, i) => s + i.qtd * Math.round(i.precoUnit * 100), 0);
      const certo = soma === alvo && pedido.every(i => Number.isInteger(i.qtd) && i.qtd >= 1 && Math.abs(i.precoUnit * 100 - Math.round(i.precoUnit * 100)) < 1e-6) && pedido.length <= 2 * itens.length;
      if (!certo) errados.push({ o, pedido: pares(pedido), soma, alvo });
    }
    ok('Venda do orçamento: em 300 orçamentos sorteados, o total do pedido é o total do orçamento ao centavo, com cada valor un. em centavos e quantidades inteiras', !errados.length, errados.slice(0, 2));
  });

  await tenta(['Preço sugerido exato: o Usar do cadastro de produto põe o preço arredondado ao centavo de forma exata (R$ 10,005 → R$ 10,01, onde toFixed dá 10,00)',
    'Preço sugerido exato: a calculadora da peça sob encomenda começa com o mesmo preço exato (R$ 10,01)'], async () => {
    // custo 5,4027 (10 g a R$ 100/kg + 5% de falhas + R$ 4,3527 de outros custos), venda direta sem taxa, imposto 6% e margem 40%: 5,4027 ÷ 0,54 = 10,005
    const peca = { materiais: [{ filamentoId: 'v25-fil', pesoG: 10 }], horas: 0, maoObra: [], insumos: [], extras: 4.3527 };
    const html = cadPreviaProduto(peca, []), c = custoProduto(peca), x = precoNoCanal(peca, byId('canais', 'direta'), null, c.custo);
    const m = html.match(/data-campo="preco_direta" data-valor="([^"]+)"/);
    ok('Preço sugerido exato: o Usar do cadastro de produto põe o preço arredondado ao centavo de forma exata (R$ 10,005 → R$ 10,01, onde toFixed dá 10,00)',
      x.sugerido.toFixed(2) === '10.00' && !!m && m[1] === '10.01' && precoVendaDireta(peca, c.custo).sugeridoCentavo === 10.01 && html.includes(brl(10.01)), { sugerido: x.sugerido, valor: m && m[1] });
    comEditarOrcamento(); await pausa(200);
    comCalcularPeca(); await pausa(150);
    const f = FORM.form;
    digita39(campo39(f, 'nome'), 'Teste do centavo');
    pecaNaCalc39(f, 'v25-fil', '10');
    digita39(campo39(f, 'extras'), '4,3527');
    const del = f.querySelector('[data-rows="maoObra"] [data-del-row]'); if (del) del.click();
    await pausa(50);
    const preco = campo39(f, 'precoUnit').value;
    fechar35();
    ok('Preço sugerido exato: a calculadora da peça sob encomenda começa com o mesmo preço exato (R$ 10,01)', preco === '10,01', preco);
  });

  const conta39 = { materiais: [{ filamentoId: 'v25-fil', pesoG: 200 }], horas: 2.5, maoObra: [{ etapa: 'Lixar', pessoaId: '', minutos: 20 }], insumos: [], extras: 1.5, custo: 30.123456, em: hoje() };
  await tenta(['Peça calculada: a conta guardada no item é limpa e conferida (contaDoItem: aceita o texto da coluna escondida; conta torta ou sem filamento não vale)',
    'Peça calculada: os itens do orçamento levam a conta da peça calculada e o valor un. com 2 casas; item sem conta (ou com conta torta) é avulso comum',
    'Peça calculada: a prévia do orçamento soma a peça calculada no custo estimado, no tempo de impressão e no filamento; o aviso de avulso fica só para o item sem conta',
    'Peça calculada: a venda do orçamento leva a peça calculada com o custo da conta (o avulso com 0 e o do catálogo com o custo do produto), e o lucro do pedido fica certo',
    'Peça calculada: o item que perdeu a conta (salvo por uma aba da versão 24) vira item avulso comum, sem erro (sem Mudar a conta, com o aviso de avulso e custo 0 na venda)'], async () => {
    const limpa = contaDoItem(conta39), deTexto = contaDoItem(JSON.stringify(conta39));
    ok('Peça calculada: a conta guardada no item é limpa e conferida (contaDoItem: aceita o texto da coluna escondida; conta torta ou sem filamento não vale)',
      !!limpa && limpa.custo === 30.123456 && iguais(limpa, deTexto) && iguais(contaDoItem(limpa), limpa) && iguais(limpa.maoObra, [{ etapa: 'Lixar', pessoaId: '', minutos: 20 }]) &&
      contaDoItem('') === null && contaDoItem('{lixo') === null && contaDoItem({ materiais: [], custo: 3 }) === null && contaDoItem([1]) === null && contaDoItem(null) === null &&
      contaDoItem({ materiais: [{ filamentoId: '<b>', pesoG: 5 }] }) === null && contaDoItem({ materiais: 'x' }) === null, { limpa, deTexto });
    const its = comItensOrc([{ produtoId: '', descricao: 'Peça calculada', qtd: 2, precoUnit: 51.666, conta: JSON.stringify(conta39) },
      { produtoId: '', descricao: 'Avulso', qtd: 1, precoUnit: 10, conta: '' }, { produtoId: '', descricao: 'Torto', qtd: 1, precoUnit: 5, conta: '{"materiais":3}' }]);
    ok('Peça calculada: os itens do orçamento levam a conta da peça calculada e o valor un. com 2 casas; item sem conta (ou com conta torta) é avulso comum',
      its.length === 3 && iguais(its[0].conta, limpa) && its[0].precoUnit === 51.67 && !('conta' in its[1]) && !('conta' in its[2]), its);
    const oCalc = put('orcamentos', { id: 'v25-orc-calc', numero: 9926, data: hoje(), validade: addDias(hoje(), 7), clienteNome: 'Mateus', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu', qtd: 3, precoUnit: 60, conta: limpa }, { produtoId: '', descricao: 'Frete', qtd: 1, precoUnit: 15 }] });
    await pausa(150);
    const previa = async id => { comEditarOrcamento(id); await pausa(200); const p = norm39($('#modal #preview').textContent), extras = $$('#modal .row-extra').length; fechar35(); return { p, extras }; };
    const p1 = await previa(oCalc.id), cp = custoProduto(byId('produtos', 'v25-prod'));
    put('orcamentos', { id: 'v25-orc-calc2', numero: 9927, data: hoje(), validade: addDias(hoje(), 7), clienteNome: 'Mateus', status: 'aberto', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu', qtd: 3, precoUnit: 60, conta: limpa }] });
    await pausa(100);
    const p2 = await previa('v25-orc-calc2');
    const avulso = 'Itens avulsos entram no total, mas não têm custo calculado.';
    ok('Peça calculada: a prévia do orçamento soma a peça calculada no custo estimado, no tempo de impressão e no filamento; o aviso de avulso fica só para o item sem conta',
      p1.p.includes(norm39('Custo estimado' + brl(cp.custo * 2 + limpa.custo * 3))) && p1.p.includes(norm39('Tempo total de impressão' + horasFmt(cp.horas * 2 + 2.5 * 3))) &&
      p1.p.includes(norm39('Filamento necessário' + gramas(cp.pesoG * 2 + 200 * 3))) && p1.p.includes(avulso) && p1.extras === 1 && !p2.p.includes(avulso) &&
      p2.p.includes(norm39('Custo estimado' + brl(cp.custo * 2 + limpa.custo * 3))), { p1, p2 });
    const pv = comItensParaVenda(byId('orcamentos', oCalc.id));
    comFaturarOrcamento(oCalc.id); await pausa(200);
    $('#modal form').requestSubmit(); await pausa(300); await assenta35();
    const v = S.vendas.find(x => x.orcamentoId === oCalc.id), it = n => v && v.itens.find(i => i.produtoNome === n);
    const lucroCerto = v && perto(v.lucro, v.bruto - (cp.custo * 2 + limpa.custo * 3) - v.taxa - v.frete - v.imposto, 0.0001);
    ok('Peça calculada: a venda do orçamento leva a peça calculada com o custo da conta (o avulso com 0 e o do catálogo com o custo do produto), e o lucro do pedido fica certo',
      pv.find(i => i.descricao === 'Troféu').custoUnit === limpa.custo && pv.find(i => i.descricao === 'Frete').custoUnit === 0 && !('custoUnit' in pv.find(i => i.descricao === 'Vaso 25')) &&
      !!v && it('Troféu').custoUnit === limpa.custo && perto(it('Troféu').custo, limpa.custo * 3, 0.0001) && it('Frete').custoUnit === 0 && perto(it('Vaso 25').custoUnit, cp.custo, 0.0001) &&
      lucroCerto && arredCentavo(v.bruto) === totalOrcamento(byId('orcamentos', oCalc.id)).total, { pv, v });
    // a aba da versão 24 regravou os itens com o comItensOrc dela, que descarta a conta: o Troféu vira um item avulso comum
    put('orcamentos', { id: 'v25-orc-v24', numero: 9928, data: hoje(), validade: addDias(hoje(), 7), clienteNome: 'Mateus', status: 'aberto', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu', qtd: 3, precoUnit: 60 }] });
    await pausa(100);
    const p3 = await previa('v25-orc-v24'), pv3 = comItensParaVenda(byId('orcamentos', 'v25-orc-v24'));
    ok('Peça calculada: o item que perdeu a conta (salvo por uma aba da versão 24) vira item avulso comum, sem erro (sem Mudar a conta, com o aviso de avulso e custo 0 na venda)',
      p3.extras === 0 && p3.p.includes(avulso) && p3.p.includes(norm39('Custo estimado' + brl(cp.custo * 2))) && pv3.find(i => i.descricao === 'Troféu').custoUnit === 0 && !comItensOrc(byId('orcamentos', 'v25-orc-v24').itens)[1].conta, { p3, pv3 });
    rm('orcamentos', 'v25-orc-calc2'); rm('orcamentos', 'v25-orc-v24'); await pausa(100); await assenta35();
  });

  await tenta(['Calculadora: abre por cima do orçamento novo (que fica inteiro, escondido) com os campos do custo do produto e o leitor do arquivo do fatiador',
    'Calculadora: o custo de uma peça é o custoProduto e o valor por peça começa no preço sugerido da venda direta (centavos exatos); o imposto, o lucro e o total da quantidade acompanham o valor digitado, que fica até "Usar" o sugerido',
    'Calculadora: Cancelar volta ao orçamento sem mudar nada',
    'Calculadora: Usar no orçamento volta com tudo o que estava digitado e o item novo preenchido (descrição, quantidade, valor un. e a conta guardada na linha)',
    'Calculadora: Mudar a conta reabre com a conta do item e recalcula a mesma linha',
    'Calculadora: Cadastrar também como produto cria o produto uma vez só (salvar duas vezes seguidas, reabrir e usar de novo), com o valor da venda direta, e o item passa a apontar para ele',
    'Calculadora: o orçamento salvo guarda a conta nos itens calculados e tudo o que foi digitado'], async () => {
    fechar35(); limparAvisos();
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form, direta = byId('canais', 'direta');
    digita39(campo39(fo, 'clienteNome'), 'Elis Festas');
    digita39(campo39(fo, 'prazo'), '10 dias');
    digita39(campo39(fo, 'desconto'), '5');
    digita39(campo39(fo, 'sinalPct'), '30');
    digita39(campo39(fo, 'obs'), 'Entregar embrulhado');
    digita39(campo39(fo, 'status'), 'aprovado');
    const r0 = linhas39(fo)[0];
    naLinha39(r0, 'descricao').value = 'Embalagem presente';
    digita39(naLinha39(r0, 'precoUnit'), '7,50');
    const antes = valoresDoForm(fo);
    comCalcularPeca(); await pausa(150);
    const fc0 = FORM.form;
    const abriu = { baixo: FORM.baixo && FORM.baixo.form === fo, escondido: fo.hidden, visivel: !fc0.hidden, titulo: ($('h3', fc0) || {}).textContent, forms: $$('#modal form').length,
      campos: ['nome', 'qtd', 'horas', 'extras', 'precoUnit', 'cadastrar'].filter(k => !campo39(fc0, k)), linhas: ['materiais', 'maoObra'].filter(k => !fc0.querySelector(`[data-rows="${k}"]`)),
      fatiador: !!fc0.querySelector('#cadFatiadoArq'), botao: $('button[type=submit]', fc0).textContent };
    ok('Calculadora: abre por cima do orçamento novo (que fica inteiro, escondido) com os campos do custo do produto e o leitor do arquivo do fatiador',
      abriu.baixo && abriu.escondido && abriu.visivel && abriu.titulo === 'Calcular peça sob encomenda' && abriu.forms === 2 && !abriu.campos.length && !abriu.linhas.length && abriu.fatiador && abriu.botao === 'Usar no orçamento', abriu);
    digita39(campo39(fc0, 'nome'), 'Rascunho');
    fecharForm(); await pausa(100);
    const cancelou = { form: !!FORM && FORM.form === fo, visivel: !fo.hidden, forms: $$('#modal form').length, mudou: Object.keys(antes).filter(k => !iguais(antes[k], valoresDoForm(fo)[k])) };
    ok('Calculadora: Cancelar volta ao orçamento sem mudar nada', cancelou.form && cancelou.visivel && cancelou.forms === 1 && !cancelou.mudou.length, cancelou);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Troféu do time');
    digita39(campo39(fc, 'qtd'), '4');
    pecaNaCalc39(fc, 'v25-fil', '200', '2h30');
    await pausa(50);
    const mo = [{ etapa: 'Preparo e embalagem', pessoaId: '', minutos: 10 }];
    const peca = { materiais: [{ filamentoId: 'v25-fil', pesoG: 200 }], horas: 2.5, maoObra: mo, insumos: [], extras: 0 }, custo = custoProduto(peca).custo;
    const sug = arredCentavo(precoNoCanal(peca, direta, null, custo).sugerido), preco = campo39(fc, 'precoUnit');
    const seguiu = preco.value === paraCampo(sug), prev1 = norm39($('#preview', fc).textContent);
    digita39(preco, '80');
    const x80 = precoNoCanal(peca, direta, 80, custo), prev2 = norm39($('#preview', fc).textContent);
    pecaNaCalc39(fc, 'v25-fil', '210');
    const ficou80 = preco.value === '80';
    comCalcUsarSugerido();
    const peca2 = { ...peca, materiais: [{ filamentoId: 'v25-fil', pesoG: 210 }] }, custo2 = custoProduto(peca2).custo, sug2 = arredCentavo(precoNoCanal(peca2, direta, null, custo2).sugerido);
    const voltou = preco.value === paraCampo(sug2);
    ok('Calculadora: o custo de uma peça é o custoProduto e o valor por peça começa no preço sugerido da venda direta (centavos exatos); o imposto, o lucro e o total da quantidade acompanham o valor digitado, que fica até "Usar" o sugerido',
      seguiu && prev1.includes(norm39('Custo de produção' + brl(custo))) && prev1.includes(norm39('Total (4 peças)' + brl(centavos(sug) * 4 / 100))) &&
      prev2.includes(norm39('Lucro por peça' + brl(x80.lucro))) && prev2.includes(norm39('Imposto (6%)' + comMenos(x80.imposto))) && prev2.includes(norm39('Total (4 peças)' + brl(320))) && ficou80 && voltou,
      { sug, preco: preco.value, seguiu, ficou80, voltou, prev1: prev1.slice(-420), prev2: prev2.slice(-420) });
    fc.requestSubmit(); await pausa(150);
    const depois = valoresDoForm(fo), linhas = linhas39(fo), nova = linhas[linhas.length - 1], contaNova = contaDoItem(naLinha39(nova, 'conta').value);
    const fora = Object.keys(antes).filter(k => k !== 'linhas:itens' && !iguais(antes[k], depois[k]));
    ok('Calculadora: Usar no orçamento volta com tudo o que estava digitado e o item novo preenchido (descrição, quantidade, valor un. e a conta guardada na linha)',
      !!FORM && FORM.form === fo && !fo.hidden && !FORM.baixo && $$('#modal form').length === 1 && !fora.length && depois['linhas:itens'].length === antes['linhas:itens'].length + 1 &&
      iguais(depois['linhas:itens'][0], antes['linhas:itens'][0]) && naLinha39(nova, 'descricao').value === 'Troféu do time' && naLinha39(nova, 'qtd').value === '4' &&
      naLinha39(nova, 'precoUnit').value === paraCampo(sug2) && naLinha39(nova, 'produtoId').value === '' && !!contaNova && iguais(contaNova.materiais, peca2.materiais) && contaNova.horas === 2.5 &&
      iguais(contaNova.maoObra, mo) && perto(contaNova.custo, custo2, 0.0001) && contaNova.em === hoje() && !!nova.querySelector('.row-extra button') && FORM.sujo,
      { fora, depois: depois['linhas:itens'], contaNova });
    comCalcularPeca(nova.querySelector('.row-extra button')); await pausa(150);
    const fr = FORM.form, reaberta = { titulo: ($('h3', fr) || {}).textContent, nome: campo39(fr, 'nome').value, qtd: campo39(fr, 'qtd').value, horas: campo39(fr, 'horas').value,
      peso: naLinha39(fr.querySelector('[data-rows="materiais"] .row'), 'pesoG').value, preco: campo39(fr, 'precoUnit').value };
    pecaNaCalc39(fr, 'v25-fil', '250');
    const peca3 = { ...peca, materiais: [{ filamentoId: 'v25-fil', pesoG: 250 }] }, sug3 = arredCentavo(precoNoCanal(peca3, direta, null, custoProduto(peca3).custo).sugerido);
    fr.requestSubmit(); await pausa(150);
    const linhas2 = linhas39(fo), conta3 = contaDoItem(naLinha39(linhas2[linhas2.length - 1], 'conta').value);
    ok('Calculadora: Mudar a conta reabre com a conta do item e recalcula a mesma linha',
      reaberta.titulo === 'Mudar a conta da peça' && reaberta.nome === 'Troféu do time' && reaberta.qtd === '4' && reaberta.horas === '2,5' && reaberta.peso === '210' && reaberta.preco === paraCampo(sug2) &&
      linhas2.length === linhas.length && !!conta3 && conta3.materiais[0].pesoG === 250 && naLinha39(linhas2[linhas2.length - 1], 'precoUnit').value === paraCampo(sug3), { reaberta, conta3 });
    const nProd = S.produtos.length;
    comCalcularPeca(); await pausa(150);
    const fp = FORM.form;
    digita39(campo39(fp, 'nome'), 'Chaveiro 25');
    digita39(campo39(fp, 'qtd'), '10');
    pecaNaCalc39(fp, 'v25-fil', '15', '0,5');
    campo39(fp, 'cadastrar').checked = true;
    const precoP = numTexto(campo39(fp, 'precoUnit').value);
    // o mesmo salvar duas vezes seguidas (clique duplo, Enter repetido): o segundo envio chega à janela que já fechou e não vale
    fp.requestSubmit(); fp.dispatchEvent(new Event('submit', { cancelable: true }));
    await pausa(200);
    const linhaP = linhas39(fo)[linhas39(fo).length - 1], prods = S.produtos.filter(p => p.nome === 'Chaveiro 25');
    comCalcularPeca(linhaP.querySelector('.row-extra button')); await pausa(150);
    const semCaixa = !campo39(FORM.form, 'cadastrar') && FORM.form.textContent.includes('Esta peça já está em Produtos');
    FORM.form.requestSubmit(); await pausa(200);
    ok('Calculadora: Cadastrar também como produto cria o produto uma vez só (salvar duas vezes seguidas, reabrir e usar de novo), com o valor da venda direta, e o item passa a apontar para ele',
      prods.length === 1 && S.produtos.filter(p => p.nome === 'Chaveiro 25').length === 1 && S.produtos.length === nProd + 1 && prods[0].precos.direta === precoP &&
      iguais(prods[0].materiais, [{ filamentoId: 'v25-fil', pesoG: 15 }]) && prods[0].horas === 0.5 && naLinha39(linhaP, 'produtoId').value === prods[0].id && semCaixa &&
      !!contaDoItem(naLinha39(linhaP, 'conta').value) && linhas39(fo).length === linhas2.length + 1, { prods, semCaixa, linha: naLinha39(linhaP, 'produtoId').value });
    fo.requestSubmit(); await pausa(300); await assenta35();
    const salvo = S.orcamentos.find(o => o.clienteNome === 'Elis Festas'), banco = salvo && noBanco('orcamentos', salvo.id);
    ok('Calculadora: o orçamento salvo guarda a conta nos itens calculados e tudo o que foi digitado',
      !!salvo && !$('#modal.open') && salvo.itens.length === 3 && salvo.itens.filter(i => i.conta).length === 2 && salvo.prazo === '10 dias' && salvo.obs === 'Entregar embrulhado' &&
      num(salvo.desconto) === 5 && num(salvo.sinalPct) === 30 && salvo.status === 'aprovado' && !!banco && iguais(banco.itens, salvo.itens) && salvo.itens[2].produtoId === prods[0].id, salvo);
  });

  await tenta(['Calculadora no orçamento salvo: o vai e volta mantém o que foi digitado e a janela do registro, e o salvar grava só o que a pessoa mexeu (os itens)'], async () => {
    const salvo = S.orcamentos.find(o => o.clienteNome === 'Elis Festas'), grupos = [], gravar0 = DB.gravarLote;
    let fora = ['?'], mesmo = false;
    DB.gravarLote = async g => { grupos.push(copia(g)); return gravar0.call(DB, g); };
    try {
      comEditarOrcamento(salvo.id); await pausa(200);
      const fo = FORM.form, reg = FORM.registro, snap = copia(reg.snap), antes = valoresDoForm(fo);
      const linha = linhas39(fo).find(r => r.querySelector('.row-extra') && !naLinha39(r, 'produtoId').value);
      comCalcularPeca(linha.querySelector('.row-extra button')); await pausa(150);
      digita39(campo39(FORM.form, 'nome'), 'Mudei e desisti'); fecharForm(); await pausa(80);
      comCalcularPeca(linha.querySelector('.row-extra button')); await pausa(150);
      pecaNaCalc39(FORM.form, 'v25-fil', '300');
      FORM.form.requestSubmit(); await pausa(150);
      const depois = valoresDoForm(fo);
      fora = Object.keys(antes).filter(k => k !== 'linhas:itens' && !iguais(antes[k], depois[k]));
      mesmo = FORM.form === fo && FORM.registro === reg && iguais(FORM.registro.snap, snap) && iguais(reg.pre, FORM.registro.pre);
      fo.requestSubmit(); await pausa(300); await assenta35();
    } finally { DB.gravarLote = gravar0; }
    const ops = grupos.flatMap(g => g.flatMap(x => x.ops)).filter(op => op.c === 'orcamentos' && op.i === salvo.id);
    const campos = ops.flatMap(op => (op.p || []).flatMap(p => Object.keys(p.s || {}))), atual = byId('orcamentos', salvo.id);
    ok('Calculadora no orçamento salvo: o vai e volta mantém o que foi digitado e a janela do registro, e o salvar grava só o que a pessoa mexeu (os itens)',
      !fora.length && mesmo && ops.length === 1 && iguais(campos, ['itens']) && typeof ops[0].se === 'number' && atual.itens.some(i => i.conta && i.conta.materiais[0].pesoG === 300) && atual.obs === 'Entregar embrulhado',
      { fora, mesmo, ops });
  });

  await tenta(['Conferir os valores do custo: a configuração nasce sem conferir e o aviso em Precisa de atenção diz que os valores ainda são os de exemplo (no Painel, a linha Valores do custo, com Abrir, por último)',
    'Conferir os valores do custo: com um valor mudado o aviso continua (sem dizer exemplo); depois de marcado o aviso some, e mudar um valor depois não desmarca',
    'Conferir os valores do custo: enquanto não conferido, a linha discreta com o link para a Configuração aparece na prévia do custo do produto, na calculadora e na prévia do orçamento; depois, não'], async () => {
    Object.assign(S.config, FABRICA39, { custoConferido: false }); saveMeta('config'); await pausa(80);
    opListaAberta.atencao = true;
    const av = alertas().filter(a => a.k === 'custo'), at = opItensAtencao(), linha = at.find(x => x.k === 'custo'), painel = VIEWS.painel();
    opListaAberta.atencao = false;
    ok('Conferir os valores do custo: a configuração nasce sem conferir e o aviso em Precisa de atenção diz que os valores ainda são os de exemplo (no Painel, a linha Valores do custo, com Abrir, por último)',
      CONFIG_PADRAO.custoConferido === false && av.length === 1 && /exemplo/.test(av[0].texto) && av[0].pg === 'config' && !!linha && linha.link === 'config' && /exemplo/.test(linha.sub) &&
      at[at.length - 1].k === 'custo' && painel.includes('Valores do custo') && /Valores do custo<\/b>.*?href="#config">Abrir</.test(painel.replace(/\n/g, ' ')), { av, linha });
    S.config.kwh = 1.1; saveMeta('config');
    const av2 = alertas().filter(a => a.k === 'custo');
    S.config.custoConferido = true; saveMeta('config');
    const av3 = alertas().filter(a => a.k === 'custo'), at3 = opItensAtencao().filter(x => x.k === 'custo');
    S.config.kwh = 1.2; saveMeta('config');
    const av4 = alertas().filter(a => a.k === 'custo');
    ok('Conferir os valores do custo: com um valor mudado o aviso continua (sem dizer exemplo); depois de marcado o aviso some, e mudar um valor depois não desmarca',
      av2.length === 1 && !/exemplo/.test(av2[0].texto) && !av3.length && !at3.length && !av4.length && S.config.custoConferido === true, { av2, av3, av4 });
    const tres = async () => {
      const prod = cadPreviaProduto({ materiais: [{ filamentoId: 'v25-fil', pesoG: 10 }], horas: 1, maoObra: [], insumos: [], extras: 0 }, []);
      comEditarOrcamento('v25-orc-calc'); await pausa(200);
      const orc = $('#preview', FORM.form).innerHTML, linha = linhas39(FORM.form).find(r => r.querySelector('.row-extra'));
      comCalcularPeca(linha.querySelector('.row-extra button')); await pausa(150);
      const calc = $('#preview', FORM.form).innerHTML;
      fechar35();
      return [prod, orc, calc];
    };
    Object.assign(S.config, FABRICA39, { custoConferido: false }); saveMeta('config');
    const com = await tres();
    S.config.custoConferido = true; saveMeta('config');
    const sem = await tres();
    ok('Conferir os valores do custo: enquanto não conferido, a linha discreta com o link para a Configuração aparece na prévia do custo do produto, na calculadora e na prévia do orçamento; depois, não',
      com.every(h => h.includes('O custo usa os valores de exemplo da Configuração.') && h.includes("sairPara('config')")) && sem.every(h => !h.includes('O custo usa')),
      { com: com.map(h => h.includes('O custo usa')), sem: sem.map(h => h.includes('O custo usa')) });
  });

  await tenta(['Conferir os valores do custo: o quadro no alto da Configuração mostra os 8 valores (os de exemplo marcados), as contas pequenas e a caixa; depois de conferido ele some e a caixa fica no painel Mão de obra e gastos fixos',
    'Conferir os valores do custo: as contas pequenas (conta de luz, tomada medidora, quanto quer ganhar) e os botões (custo real da manutenção, horas dos últimos 30 dias) põem o número no campo, que só vai ao banco ao salvar',
    'Conferir os valores do custo: salvar grava só o que mudou (os valores usados e a caixa marcada), e o quadro e o aviso somem'], async () => {
    Object.assign(S.config, FABRICA39, { custoConferido: false }); saveMeta('config');
    gesRascunho = null;
    ir('config'); await pausa(350); render();
    const q = $('#main #ges-conferir'), r1 = {
      q: !!q, primeiro: !!q && q === $('#main form .panel'), valores: q ? $$('[data-conf-novo]', q).map(e => e.dataset.confNovo) : [],
      exemplos: q ? $$('.ges-conf-hoje > small', q).filter(e => !e.hidden).length : 0, contas: q ? $$('.ges-conf-conta[data-conf]', q).map(e => e.dataset.conf) : [],
      caixa: !!(q && q.querySelector('[name="custoConferido"]')), texto: q ? norm39(q.textContent) : '' };
    S.config.custoConferido = true; saveMeta('config'); render();
    const caixas = $$('#main [name="custoConferido"]'), r2 = { q: !!$('#main #ges-conferir'), caixas: caixas.length, painel: caixas[0] ? (caixas[0].closest('.panel').querySelector('h2') || {}).textContent : '' };
    ok('Conferir os valores do custo: o quadro no alto da Configuração mostra os 8 valores (os de exemplo marcados), as contas pequenas e a caixa; depois de conferido ele some e a caixa fica no painel Mão de obra e gastos fixos',
      // desde a versão 32 o quadro tem também o preço médio do filamento (o 7º item, vazio de fábrica, sem "de exemplo"): os 8 continuam
      r1.q && r1.primeiro && iguais(r1.valores, ['kwh', 'potencia', 'valorImpressora', 'vidaUtil', 'manutencaoHora', 'maoObraHora', 'custosFixos', 'horasMes', 'precoMedioKg']) && r1.exemplos === 8 &&
      iguais(r1.contas, ['kwh', 'potencia', 'maoObraHora']) && r1.caixa && r1.texto.includes('ainda são os de exemplo') && !r2.q && r2.caixas === 1 && r2.painel === 'Mão de obra e gastos fixos', { r1, r2 });
    // a manutenção registrada com custo (o custo real por hora) e uma ordem impressa hoje (as horas dos últimos 30 dias)
    put('ordens', { id: 'v25-ord', produtoId: 'v25-prod', qtd: 1, status: 'concluido', data: hoje(), prazo: '', clienteId: '', obs: '', fimImpressao: hoje(), fim: hoje(), horasTotal: 7,
      consumo: [], insumosUsados: [], custoUnit: 0, criadoEm: agoraISO(), ordem: Date.now() });
    // e uma de 40 dias atrás: as horas dos últimos 30 dias só são propostas como horas por mês com 30 dias de impressões (correção da revisão)
    put('ordens', { id: 'v25-ord-velha', produtoId: 'v25-prod', qtd: 1, status: 'concluido', data: addDias(hoje(), -40), prazo: '', clienteId: '', obs: '', fimImpressao: addDias(hoje(), -40),
      fim: addDias(hoje(), -40), horasTotal: 3, consumo: [], insumosUsados: [], custoUnit: 0, criadoEm: agoraISO(), ordem: Date.now() - 1 });
    put('manutHist', { id: 'v25-mh', data: hoje(), itemId: '', descricao: 'Troca do bico (teste 25)', custo: 12, horimetro: horimetro(), criadoEm: agoraISO() });
    S.config.custoConferido = false; saveMeta('config'); gesRascunho = null; render(); await pausa(100);
    const por = (k, lado, v) => digita39($(`[data-conf-${lado}="${k}"]`), v);
    por('kwh', 'a', '312,45'); por('kwh', 'b', '350');
    const rk = $('[data-conf-r="kwh"]').textContent, uk = !$('[data-conf-usar="kwh"]').hidden;
    gesConfUsar('kwh');
    por('potencia', 'a', '2,4'); por('potencia', 'b', '20');
    const rp = $('[data-conf-r="potencia"]').textContent;
    gesConfUsar('potencia');
    por('maoObraHora', 'a', '3.000'); por('maoObraHora', 'b', '120');
    const rmo = $('[data-conf-r="maoObraHora"]').textContent;
    gesConfUsar('maoObraHora');
    const mr = manutencaoRealHora(), real = arredCentavo(mr.porHora), h30 = Math.round(horasImpressas30());
    const bManut = $('[data-conf-por="manutencaoHora"]'), bHoras = $('[data-conf-por="horasMes"]');
    if (bManut) bManut.click();
    if (bHoras) bHoras.click();
    const campos = ['kwh', 'potencia', 'maoObraHora', 'manutencaoHora', 'horasMes'].map(k => $(`#main form [name="${k}"]`).value), rasc = { ...(gesRascunho || {}) };
    const esperado = (k, v) => (v === num(S.config[k]) ? !(k in rasc) : rasc[k] === v);
    ok('Conferir os valores do custo: as contas pequenas (conta de luz, tomada medidora, quanto quer ganhar) e os botões (custo real da manutenção, horas dos últimos 30 dias) põem o número no campo, que só vai ao banco ao salvar',
      norm39(rk) === norm39('R$ 0,89 por kWh') && uk && rp === '120 W' && norm39(rmo) === norm39('R$ 25,00 por hora') && !!bManut && !!bHoras && h30 >= 7 &&
      iguais(campos, ['0,89', '120', '25', paraCampo(real), String(h30)]) && rasc.kwh === 0.89 && rasc.potencia === 120 && rasc.maoObraHora === 25 && esperado('manutencaoHora', real) &&
      esperado('horasMes', h30) && S.config.kwh === 0.95 && S.config.potencia === 150 && S.config.maoObraHora === 20 && !$('#main .ges-conferir [data-ges-rascunho]').hidden &&
      !$('[data-conf-novo="kwh"]').hidden && norm39($('[data-conf-novo="kwh"]').textContent) === norm39(' → R$ 0,89 por kWh (falta salvar)') && $('[data-conf-novo="vidaUtil"]').hidden,
      { rk, rp, rmo, campos, rasc, real, h30, novo: $('[data-conf-novo="kwh"]').textContent });
    const caixa = $('#main [name="custoConferido"]');
    caixa.click();
    const grupos = [], gravar0 = DB.gravarLote;
    DB.gravarLote = async g => { grupos.push(copia(g)); return gravar0.call(DB, g); };
    try { $('#main form').requestSubmit(); await pausa(250); await assenta35(); } finally { DB.gravarLote = gravar0; }
    const ops = grupos.flatMap(g => g.flatMap(x => x.ops)).filter(op => op.c === 'meta' && op.i === 'config');
    const gravados = [...new Set(ops.flatMap(op => (op.p || []).flatMap(p => Object.keys(p.s || {}))))].sort();
    const quer = ['custoConferido', 'kwh', 'maoObraHora', 'potencia', ...(real !== 0.3 ? ['manutencaoHora'] : []), ...(h30 !== 200 ? ['horasMes'] : [])].sort();
    render(); await pausa(80);
    ok('Conferir os valores do custo: salvar grava só o que mudou (os valores usados e a caixa marcada), e o quadro e o aviso somem',
      iguais(gravados, quer) && S.config.custoConferido === true && S.config.kwh === 0.89 && !!noBanco('meta', 'config') && noBanco('meta', 'config').custoConferido === true &&
      !$('#main #ges-conferir') && !alertas().some(a => a.k === 'custo'), { gravados, quer });
    rm('ordens', 'v25-ord'); rm('ordens', 'v25-ord-velha'); rm('manutHist', 'v25-mh');
  });

  // 39b. correções da revisão da versão 25: o valor por peça apagado para digitar outro (não volta sozinho para o sugerido nem gruda nele), o
  // Voltar do navegador e o link Conferir com a calculadora por cima do orçamento, as horas do mês só com 30 dias de impressões, a quantidade
  // quebrada no Mudar a conta, cada unidade da venda a no máximo 1 centavo das outras, o desconto maior que o subtotal, o custo da conta sem
  // arredondar duas vezes, as casas da quantidade e do sinal no PDF e no WhatsApp, as contas pequenas da Configuração, o "Conferir depois",
  // o nome de produto repetido, a conta sempre com as chaves na mesma ordem (o jsonb do banco de verdade), a peça calculada que ficou de fora
  // da lista que voltou e o orçamento excluído no outro aparelho depois de a calculadora cadastrar o produto.
  Object.assign(S.config, { custoConferido: false }); saveMeta('config'); gesRascunho = null;
  await pausa(80);
  await tenta(['Calculadora (revisão): apagar o valor por peça para digitar outro deixa o campo vazio enquanto o cursor está nele (a prévia segue o sugerido), e o valor digitado vale (45 → R$ 45,00 no item); saindo do campo vazio, ele volta para o sugerido',
    'Calculadora (revisão): no Mudar a conta de um item de R$ 60, apagar o valor e digitar 55 deixa o item com R$ 55,00 (antes ficava "32,4755" e o item ia com outro preço)'], async () => {
    fechar35(); limparAvisos();
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form;
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Suporte de celular');
    digita39(campo39(fc, 'qtd'), '2');
    pecaNaCalc39(fc, 'v25-fil', '60', '3');
    const preco = campo39(fc, 'precoUnit'), sug = preco.value;
    preco.focus();
    digita39(preco, '');                                         // Ctrl+A e Backspace (ou tocar e apagar, no celular)
    const vazio = preco.value, prevVazio = norm39($('#preview', fc).textContent);
    digita39(preco, '4'); digita39(preco, '45');
    const campo45 = preco.value, prev45 = norm39($('#preview', fc).textContent);
    digita39(preco, ''); preco.blur(); await pausa(30);          // apagou e saiu do campo vazio: volta o sugerido
    const voltou = preco.value;
    preco.focus(); digita39(preco, ''); digita39(preco, '45');
    fc.requestSubmit(); await pausa(150);
    const linha = linhas39(fo).find(r => naLinha39(r, 'descricao').value === 'Suporte de celular');
    const r1 = { sug, vazio, campo45, voltou, item: linha ? naLinha39(linha, 'precoUnit').value : null, prevVazio: prevVazio.slice(-260), prev45: prev45.slice(-260) };
    ok('Calculadora (revisão): apagar o valor por peça para digitar outro deixa o campo vazio enquanto o cursor está nele (a prévia segue o sugerido), e o valor digitado vale (45 → R$ 45,00 no item); saindo do campo vazio, ele volta para o sugerido',
      numTexto(sug) > 0 && vazio === '' && prevVazio.includes(norm39('Valor por peça' + brl(numTexto(sug)))) && campo45 === '45' && prev45.includes(norm39('Valor por peça' + brl(45))) &&
      voltou === sug && r1.item === '45', r1);
    // o item com o valor combinado de R$ 60 digitado na linha: Mudar a conta, apagar o valor e digitar 55
    digita39(naLinha39(linha, 'precoUnit'), '60');
    comCalcularPeca(linha.querySelector('.row-extra button')); await pausa(150);
    const fr = FORM.form, p2 = campo39(fr, 'precoUnit'), aoAbrir = p2.value;
    p2.focus(); digita39(p2, '');
    const vazio2 = p2.value;
    digita39(p2, '55');
    fr.requestSubmit(); await pausa(150);
    const r2 = { aoAbrir, vazio2, item: naLinha39(linha, 'precoUnit').value };
    ok('Calculadora (revisão): no Mudar a conta de um item de R$ 60, apagar o valor e digitar 55 deixa o item com R$ 55,00 (antes ficava "32,4755" e o item ia com outro preço)',
      aoAbrir === '60' && vazio2 === '' && r2.item === '55', r2);
    fechar35();
  });

  await tenta(['Calculadora (revisão): o Voltar do navegador com a calculadora por cima fecha só a calculadora, com a pergunta dela, e o orçamento continua aberto com o que foi digitado, na mesma tela'], async () => {
    fechar35(); limparAvisos();
    ir('orcamentos'); await pausa(300);
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form;
    digita39(campo39(fo, 'clienteNome'), 'Elis');
    digita39(campo39(fo, 'prazo'), '7 dias');
    const r0 = linhas39(fo)[0];
    naLinha39(r0, 'descricao').value = 'Taxa de arte'; digita39(naLinha39(r0, 'precoUnit'), '40');
    const antes = valoresDoForm(fo);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Peça do Voltar'); pecaNaCalc39(fc, 'v25-fil', '30', '1');
    const perguntas = [];
    window.confirm = m => { perguntas.push(m); return true; };
    try { location.hash = '#painel'; await pausa(250); } finally { window.confirm = () => true; }   // o Voltar troca o endereço da tela
    const r = { perguntas, pg: paginaAtual(), aberto: !!$('#modal.open'), baixo: !!FORM && FORM.form === fo && !fo.hidden && !FORM.baixo, forms: $$('#modal form').length,
      mudou: FORM && FORM.form === fo ? Object.keys(antes).filter(k => !iguais(antes[k], valoresDoForm(fo)[k])) : ['(fechou)'] };
    ok('Calculadora (revisão): o Voltar do navegador com a calculadora por cima fecha só a calculadora, com a pergunta dela, e o orçamento continua aberto com o que foi digitado, na mesma tela',
      r.perguntas.length === 1 && r.perguntas[0] === 'Descartar esta conta? O orçamento continua como estava.' && r.pg === 'orcamentos' && r.aberto && r.baixo && r.forms === 1 && !r.mudou.length, r);
    fechar35();
  });

  await tenta(['Calculadora (revisão): o link Conferir da linha discreta faz uma pergunta só, que diz que o orçamento e a conta vão ser descartados; com Cancelar as duas janelas continuam como estavam, e com OK abre a Configuração com as janelas fechadas'], async () => {
    fechar35(); limparAvisos();
    ir('orcamentos'); await pausa(300);
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form;
    digita39(campo39(fo, 'clienteNome'), 'Elis');
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Peça teste'); pecaNaCalc39(fc, 'v25-fil', '30', '1');
    const link = fc.querySelector('.aviso-custo a'), perguntas = [];
    let cancelou = null, foi = null;
    try {
      window.confirm = m => { perguntas.push(m); return false; };
      link.click(); await pausa(120);
      cancelou = { perguntas: [...perguntas], calc: !!FORM && FORM.form === fc && !fc.hidden && !!FORM.baixo && FORM.baixo.form === fo, nome: campo39(fc, 'nome').value, cliente: campo39(fo, 'clienteNome').value, pg: paginaAtual() };
      perguntas.length = 0;
      window.confirm = m => { perguntas.push(m); return true; };
      link.click(); await pausa(400);
      foi = { perguntas: [...perguntas], pg: paginaAtual(), aberto: !!$('#modal.open') };
    } finally { window.confirm = () => true; }
    ok('Calculadora (revisão): o link Conferir da linha discreta faz uma pergunta só, que diz que o orçamento e a conta vão ser descartados; com Cancelar as duas janelas continuam como estavam, e com OK abre a Configuração com as janelas fechadas',
      !!link && cancelou.perguntas.length === 1 && /^Abrir a tela Configuração\? O orçamento e esta conta ainda não foram salvos e vão ser descartados\.$/.test(cancelou.perguntas[0]) &&
      cancelou.calc && cancelou.nome === 'Peça teste' && cancelou.cliente === 'Elis' && cancelou.pg === 'orcamentos' && foi.perguntas.length === 1 && foi.pg === 'config' && !foi.aberto, { cancelou, foi });
  });

  await tenta(['Conferir os valores do custo (revisão): com menos de 30 dias de ordens impressas, o quadro diz quantas horas em quantos dias e não propõe as horas como horas por mês; com 30 dias ou mais, propõe'], async () => {
    gesConferirDepois = false;
    const ordens0 = S.ordens, cfg0 = S.config.custoConferido;
    let curto = '', longo = '', d1 = -1, d2 = -1;
    try {
      S.config.custoConferido = false;
      S.ordens = [{ id: 'v25-x1', produtoId: 'v25-prod', qtd: 1, status: 'concluido', fimImpressao: addDias(hoje(), -3), fim: addDias(hoje(), -3), horasTotal: 4 }];
      curto = norm39(gesQuadroConferir({ ...S.config })); d1 = diasDeImpressao();
      S.ordens = [...S.ordens, { id: 'v25-x2', produtoId: 'v25-prod', qtd: 1, status: 'concluido', fimImpressao: addDias(hoje(), -45), fim: addDias(hoje(), -45), horasTotal: 9 }];
      longo = norm39(gesQuadroConferir({ ...S.config })); d2 = diasDeImpressao();
    } finally { S.ordens = ordens0; S.config.custoConferido = cfg0; }
    ok('Conferir os valores do custo (revisão): com menos de 30 dias de ordens impressas, o quadro diz quantas horas em quantos dias e não propõe as horas como horas por mês; com 30 dias ou mais, propõe',
      d1 === 3 && !curto.includes('data-conf-por="horasMes"') && curto.includes('Até agora a impressora imprimiu 4 h, em 3 dias.') && !curto.includes('Nos últimos 30 dias') &&
      d2 === 45 && longo.includes('data-conf-por="horasMes"') && longo.includes('Usar 4 h por mês') && longo.includes('Nos últimos 30 dias, a impressora imprimiu 4 h.'), { d1, d2, curto: curto.slice(-700), longo: longo.slice(-500) });
  });

  await tenta(['Calculadora (revisão): Mudar a conta de uma linha com quantidade quebrada (1,5) abre com 1,5, e o Usar sem mexer não muda a quantidade nem o total do orçamento'], async () => {
    fechar35(); limparAvisos();
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form;
    comCalcularPeca(); await pausa(150);
    let fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Placa quebrada'); pecaNaCalc39(fc, 'v25-fil', '40', '2');
    fc.requestSubmit(); await pausa(150);
    const linha = linhas39(fo).find(r => naLinha39(r, 'descricao').value === 'Placa quebrada');
    digita39(naLinha39(linha, 'qtd'), '1,5'); digita39(naLinha39(linha, 'precoUnit'), '80');
    const total = () => totalOrcamento({ itens: comItensOrc(lerCampos(fo, FORM.o.fields).itens) }).total, t0 = total();
    comCalcularPeca(linha.querySelector('.row-extra button')); await pausa(150);
    fc = FORM.form;
    const naCalc = campo39(fc, 'qtd').value, valida = validarNumero(campo39(fc, 'qtd'));
    fc.requestSubmit(); await pausa(150);
    const r = { t0, naCalc, valida, depois: naLinha39(linha, 'qtd').value, t1: FORM && FORM.form === fo ? total() : null, preco: naLinha39(linha, 'precoUnit').value };
    ok('Calculadora (revisão): Mudar a conta de uma linha com quantidade quebrada (1,5) abre com 1,5, e o Usar sem mexer não muda a quantidade nem o total do orçamento',
      t0 === 120 && naCalc === '1,5' && valida && r.depois === '1,5' && r.t1 === 120 && r.preco === '80', r);
    fechar35();
  });

  await tenta(['Venda do orçamento (revisão): nenhuma unidade fica a mais de 1 centavo das outras do mesmo item (100 × R$ 4,50 − R$ 0,30 = 30 × R$ 4,49 e 70 × R$ 4,50; 1.000 × R$ 1,00 − R$ 0,01 = 1 × R$ 0,99 e 999 × R$ 1,00), também em 300 sorteados, com o total do orçamento'], async () => {
    const pares = l => l.map(i => [i.descricao, i.qtd, i.precoUnit]);
    const a = comItensParaVenda({ itens: [{ descricao: 'Chaveiro', qtd: 100, precoUnit: 4.5 }], desconto: 0.3 });
    const b = comItensParaVenda({ itens: [{ descricao: 'Chaveiro', qtd: 1000, precoUnit: 1 }], desconto: 0.01 });
    const errados = [];
    for (let n = 0; n < 300; n++) {
      const itens = Array.from({ length: entre39(1, 4) }, (_, k) => ({ descricao: 'Item ' + k, qtd: entre39(1, 400), precoUnit: entre39(1, 2000000) / 10000 }));
      const o = { itens, desconto: sorte39() < 0.3 ? 0 : entre39(0, 300000) / 1000, sinalPct: 0 };
      const pedido = comItensParaVenda(o), alvo = centavos(totalOrcamento({ ...o, itens: comItensOrc(itens) }).total);
      const soma = pedido.reduce((s, i) => s + i.qtd * Math.round(i.precoUnit * 100), 0);
      const abre = itens.map(it => { const us = pedido.filter(p => p.descricao === it.descricao).map(p => Math.round(p.precoUnit * 100)); return us.length ? Math.max(...us) - Math.min(...us) : 0; });
      if (soma !== alvo || abre.some(x => x > 1)) errados.push({ o, pedido: pares(pedido), soma, alvo, abre });
    }
    ok('Venda do orçamento (revisão): nenhuma unidade fica a mais de 1 centavo das outras do mesmo item (100 × R$ 4,50 − R$ 0,30 = 30 × R$ 4,49 e 70 × R$ 4,50; 1.000 × R$ 1,00 − R$ 0,01 = 1 × R$ 0,99 e 999 × R$ 1,00), também em 300 sorteados, com o total do orçamento',
      iguais(pares(a), [['Chaveiro', 30, 4.49], ['Chaveiro', 70, 4.5]]) && iguais(pares(b), [['Chaveiro', 1, 0.99], ['Chaveiro', 999, 1]]) && !errados.length, { a: pares(a), b: pares(b), errados: errados.slice(0, 2) });
  });

  await tenta(['Centavos (revisão): o desconto maior que o subtotal vale o subtotal (o PDF, a impressão e o WhatsApp mostram subtotal − desconto = total) e a janela do orçamento avisa'], async () => {
    fechar35(); limparAvisos();
    const o = { id: 'v25-desc', numero: 9930, data: hoje(), validade: hoje(), clienteNome: 'Elis', prazo: '', pagamento: '', status: 'aberto', obs: '', desconto: 150, sinalPct: 0,
      itens: [{ produtoId: '', descricao: 'Peça', qtd: 2, precoUnit: 50 }] };
    const t = totalOrcamento(o), d = comDadosOrcamento(o), w = comTextoOrc(o).split('\n');
    const box = document.createElement('div');
    box.innerHTML = comOrcamentoHTML(d);
    const imp = $$('.doc-total > div', box).map(x => cents39(x.lastElementChild.textContent));
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form, r0 = linhas39(fo)[0];
    naLinha39(r0, 'descricao').value = 'Peça'; digita39(naLinha39(r0, 'qtd'), '2'); digita39(naLinha39(r0, 'precoUnit'), '50');
    digita39(campo39(fo, 'desconto'), '150');
    const prev = norm39($('#preview', fo).textContent);
    fechar35();
    ok('Centavos (revisão): o desconto maior que o subtotal vale o subtotal (o PDF, a impressão e o WhatsApp mostram subtotal − desconto = total) e a janela do orçamento avisa',
      t.subtotal === 100 && t.desconto === 100 && t.total === 0 && d.desconto === brl(-100) && d.total === brl(0) && imp[0] + imp[1] === imp[2] && imp[1] === -10000 &&
      w.includes('Desconto: ' + brl(-100)) && prev.includes(norm39('O desconto passa do subtotal. No orçamento ele fica em ' + brl(100) + '.')), { t, d: { desconto: d.desconto, total: d.total }, imp, w, prev: prev.slice(-300) });
  });

  await tenta(['Peça calculada (revisão): o custo guardado na conta é o da calculadora, sem arredondar duas vezes (9,154993 aparece como R$ 9,15 na calculadora e na faixa da peça, e não R$ 9,16)'], async () => {
    const conta = contaDoItem({ materiais: [{ filamentoId: 'v25-fil', pesoG: 5 }], horas: 0, custo: 9.154993, em: hoje() }), faixa = norm39(comExtraConta({ conta }));
    ok('Peça calculada (revisão): o custo guardado na conta é o da calculadora, sem arredondar duas vezes (9,154993 aparece como R$ 9,15 na calculadora e na faixa da peça, e não R$ 9,16)',
      !!conta && conta.custo === 9.154993 && brl(9.154993) === brl(9.15) && faixa.includes(norm39('custo de ' + brl(9.15) + ' por peça')), { conta, faixa });
  });

  await tenta(['Centavos (revisão): no PDF, na impressão e no WhatsApp a quantidade e o % do sinal aparecem com as casas que entram na conta (0,3333 × R$ 90,00 = R$ 30,00; sinal de 33,33% sobre R$ 1.000,00 = R$ 333,30)'], async () => {
    const o = { numero: 9931, data: hoje(), clienteNome: 'Elis', itens: [{ descricao: 'Modelagem', qtd: 0.3333, precoUnit: 90 }, { descricao: 'Ajuste', qtd: 1.0004, precoUnit: 100 }], desconto: 0, sinalPct: 0 };
    const s = { numero: 9932, data: hoje(), clienteNome: 'Elis', itens: [{ descricao: 'Peça', qtd: 1, precoUnit: 1000 }], desconto: 0, sinalPct: 33.33 };
    const d = comDadosOrcamento(o), w = comTextoOrc(o), ds = comDadosOrcamento(s), ws = comTextoOrc(s);
    ok('Centavos (revisão): no PDF, na impressão e no WhatsApp a quantidade e o % do sinal aparecem com as casas que entram na conta (0,3333 × R$ 90,00 = R$ 30,00; sinal de 33,33% sobre R$ 1.000,00 = R$ 333,30)',
      d.itens[0].qtd === '0,3333' && d.itens[0].total === brl(30) && d.itens[1].qtd === '1,0004' && w.includes('• 0,3333× Modelagem') && !!ds.sinal && ds.sinal.rotulo === 'Sinal para iniciar (33,33%)' &&
      ds.sinal.valor === brl(333.3) && ws.includes('Sinal para iniciar (33,33%): ' + brl(333.3)), { d: d.itens, sinal: ds.sinal, w });
  });

  await tenta(['Conferir os valores do custo (revisão): as contas pequenas aceitam a unidade junto ("R$ 312,45", "350 kWh", "120 h"), leem "2.405" da tomada medidora como 2,405 kWh (120 W) e, para um número que não entendem ou um resultado fora do possível (120.000 W), dizem por quê e não oferecem Usar'], async () => {
    gesConferirDepois = false;
    Object.assign(S.config, { custoConferido: false }); saveMeta('config'); gesRascunho = null;
    ir('config'); await pausa(350); render(); await pausa(80);
    const por = (k, lado, v) => digita39($(`[data-conf-${lado}="${k}"]`), v);
    const ler = k => { const m = $(`[data-conf-msg="${k}"]`); return { r: norm39($(`[data-conf-r="${k}"]`).textContent), usar: !$(`[data-conf-usar="${k}"]`).hidden, msg: m && !m.hidden ? m.textContent : '' }; };
    por('potencia', 'a', '2.405'); por('potencia', 'b', '20'); const p1 = ler('potencia');
    por('potencia', 'a', '2400'); const p2 = ler('potencia');
    por('potencia', 'a', '2,4'); por('potencia', 'b', '20 h'); const p3 = ler('potencia');
    por('kwh', 'a', 'R$ 312,45'); por('kwh', 'b', '350 kWh'); const k1 = ler('kwh');
    por('kwh', 'b', 'trezentos'); const k2 = ler('kwh');
    por('maoObraHora', 'a', '3.000'); por('maoObraHora', 'b', '120 h'); const m1 = ler('maoObraHora');
    gesRascunho = null; render();
    ok('Conferir os valores do custo (revisão): as contas pequenas aceitam a unidade junto ("R$ 312,45", "350 kWh", "120 h"), leem "2.405" da tomada medidora como 2,405 kWh (120 W) e, para um número que não entendem ou um resultado fora do possível (120.000 W), dizem por quê e não oferecem Usar',
      p1.r === '120 W' && p1.usar && !p1.msg && p2.r === '—' && !p2.usar && /3\.000 W/.test(p2.msg) && p3.r === '120 W' && p3.usar && !p3.msg && k1.r === norm39('R$ 0,89 por kWh') && k1.usar &&
      k2.r === '—' && !k2.usar && /Digite só os números/.test(k2.msg) && m1.r === norm39('R$ 25,00 por hora') && m1.usar, { p1, p2, p3, k1, k2, m1 });
  });

  await tenta(['Conferir os valores do custo (revisão): "Conferir depois" recolhe o quadro numa linha (sem marcar como conferido; o aviso de Precisa de atenção continua) e "Conferir agora" mostra o quadro de novo'], async () => {
    gesConferirDepois = false;
    Object.assign(S.config, { custoConferido: false }); saveMeta('config'); gesRascunho = null;
    ir('config'); await pausa(350); render(); await pausa(80);
    const antes = !!$('#main #ges-conferir'), b1 = $$('#main #ges-conferir button').find(b => b.textContent.trim() === 'Conferir depois');
    if (b1) b1.click();
    await pausa(80);
    const recolhido = { q: !!$('#main #ges-conferir'), mini: !!$('#main #ges-conferir-mini'), conferido: S.config.custoConferido, aviso: alertas().some(a => a.k === 'custo') };
    const b2 = $$('#main #ges-conferir-mini button').find(b => b.textContent.trim() === 'Conferir agora');
    if (b2) b2.click();
    await pausa(80);
    const deNovo = !!$('#main #ges-conferir') && !$('#main #ges-conferir-mini');
    ok('Conferir os valores do custo (revisão): "Conferir depois" recolhe o quadro numa linha (sem marcar como conferido; o aviso de Precisa de atenção continua) e "Conferir agora" mostra o quadro de novo',
      antes && !!b1 && !recolhido.q && recolhido.mini && recolhido.conferido === false && recolhido.aviso && !!b2 && deNovo, { antes, recolhido, deNovo });
  });

  // (2ª revisão: a pergunta passou a ser a do sistema, com os botões grandes: "Não cadastrar" no lugar do Cancelar e "Cadastrar outro com o
  // mesmo nome" no lugar do OK; o que esta verificação confere não mudou)
  await tenta(['Calculadora (revisão): Cadastrar também como produto com um nome que já está em Produtos pergunta antes; "Não cadastrar" volta para a calculadora sem cadastrar, e "Cadastrar outro com o mesmo nome" cadastra'], async () => {
    fechar35(); limparAvisos();
    comEditarOrcamento(); await pausa(200);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Vaso 25'); pecaNaCalc39(fc, 'v25-fil', '30', '1');
    campo39(fc, 'cadastrar').checked = true;
    const quantos = () => S.produtos.filter(p => p.nome === 'Vaso 25').length, n0 = quantos();
    fc.requestSubmit(); await pausa(150);
    const pq1 = pergunta33();
    if (pq1) resposta33('Não cadastrar');
    await pausa(80);
    const r1 = { aberta: !!FORM && FORM.form === fc && !fc.hidden, n: quantos() };
    campo39(fc, 'cadastrar').checked = true;
    fc.requestSubmit(); await pausa(150);
    const pq2 = pergunta33();
    if (pq2) resposta33('Cadastrar outro com o mesmo nome');
    await pausa(200);
    const n2 = quantos();
    const novo = S.produtos.find(p => p.nome === 'Vaso 25' && p.id !== 'v25-prod');
    fechar35();
    if (novo) rm('produtos', novo.id);
    await pausa(100); await assenta35();
    ok('Calculadora (revisão): Cadastrar também como produto com um nome que já está em Produtos pergunta antes; "Não cadastrar" volta para a calculadora sem cadastrar, e "Cadastrar outro com o mesmo nome" cadastra',
      n0 === 1 && !!pq1 && /^Já existe o produto Vaso 25 em Produtos\./.test(pq1.texto) && r1.aberta && r1.n === 1 && !!pq2 && n2 === 2, { n0, pq1, r1, pq2, n2 });
  });

  await tenta(['Peça calculada (revisão): a conta vai para a coluna escondida sempre com as chaves na mesma ordem: com o registro como o banco de verdade devolve (as chaves do jsonb em outra ordem), a janela que volta não acha que o outro aparelho mudou os itens e mantém a quantidade digitada'], async () => {
    fechar35(); limparAvisos();
    // a conta como o Postgres devolve (jsonb: as chaves pelo tamanho e depois pelos bytes)
    const jsonb = { em: hoje(), custo: 15.5, horas: 3, extras: 0, insumos: [], maoObra: [{ etapa: 'Preparo', minutos: 10, pessoaId: '' }], materiais: [{ pesoG: 80, filamentoId: 'v25-fil' }] };
    put('orcamentos', { id: 'v25-orc-jsonb', numero: 9933, data: hoje(), validade: hoje(), clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aberto', obs: '', desconto: 0, sinalPct: 0, ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu', qtd: 3, precoUnit: 42.9, conta: contaDoItem(jsonb) }] });
    await pausa(150); await assenta35();
    comEditarOrcamento('v25-orc-jsonb'); await pausa(200);
    const F = FORM;
    digita39(naLinha39(linhas39(F.form)[0], 'qtd'), '4');
    const v = { reabrir: F.o.reabrir, valores: valoresDoForm(F.form), mexidos: mexidosDoForm(F), inicial: F.inicial, grupos: [], feito: true, aviso: 'Outro aparelho mudou o orçamento nº 9933 pouco antes.' };
    F.sujo = false; fecharModal();
    // o outro aparelho mudou só a observação, e o registro chega como o banco de verdade devolve (as chaves da conta em outra ordem)
    const rec = byId('orcamentos', 'v25-orc-jsonb');
    igualar(rec, { ...copia(rec), obs: 'Embrulhar para presente', itens: [copia(rec.itens[0]), { produtoId: '', descricao: 'Troféu', qtd: 3, precoUnit: 42.9, conta: jsonb }] });
    const abriu = abrirDeNovo(v), fo = FORM && FORM.form;
    const r = { abriu, aviso: norm39(($('#modal .form-voltou') || {}).textContent || ''), qtd: fo ? naLinha39(linhas39(fo)[0], 'qtd').value : null,
      texto: fo ? naLinha39(linhas39(fo)[1], 'conta').value : null, canon: JSON.stringify(contaDoItem(jsonb)) };
    fechar35(); rm('orcamentos', 'v25-orc-jsonb'); await pausa(100); await assenta35();
    ok('Peça calculada (revisão): a conta vai para a coluna escondida sempre com as chaves na mesma ordem: com o registro como o banco de verdade devolve (as chaves do jsonb em outra ordem), a janela que volta não acha que o outro aparelho mudou os itens e mantém a quantidade digitada',
      r.abriu && r.qtd === '4' && r.texto === r.canon && /O que mudou: Observações/.test(r.aviso) && !/Itens/.test(r.aviso) && JSON.stringify(jsonb) !== r.canon, r);
  });

  await tenta(['Peça calculada (revisão): a janela que volta com a lista de itens como está agora (o outro aparelho também mudou os itens) mostra embaixo da lista a peça calculada que ficou de fora, já cadastrada em Produtos, e "Pôr na lista" a põe de volta com a conta e o produto, sem cadastrar de novo'], async () => {
    fechar35(); limparAvisos();
    put('orcamentos', { id: 'v25-orc-fora', numero: 9934, data: hoje(), validade: hoje(), clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aberto', obs: '', desconto: 0, sinalPct: 0, ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }] });
    await pausa(150); await assenta35();
    comEditarOrcamento('v25-orc-fora'); await pausa(200);
    const F = FORM;
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Troféu do campeonato'); digita39(campo39(fc, 'qtd'), '2'); pecaNaCalc39(fc, 'v25-fil', '85', '3');
    campo39(fc, 'cadastrar').checked = true;
    fc.requestSubmit(); await pausa(200);
    const prod = S.produtos.find(p => p.nome === 'Troféu do campeonato'), nProd = S.produtos.filter(p => p.nome === 'Troféu do campeonato').length;
    const v = { reabrir: F.o.reabrir, valores: valoresDoForm(F.form), mexidos: mexidosDoForm(F), inicial: F.inicial, grupos: [], feito: true, aviso: 'Outro aparelho mudou o orçamento nº 9934 pouco antes.' };
    F.sujo = false; fecharModal();
    // o outro aparelho mudou a quantidade do Vaso (a lista de itens) e gravou antes
    const rec = byId('orcamentos', 'v25-orc-fora');
    igualar(rec, { ...copia(rec), itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 3, precoUnit: 40 }] });
    const abriu = abrirDeNovo(v), fo = FORM && FORM.form;
    const aviso = norm39(($('#modal .form-voltou') || {}).textContent || ''), fora = fo ? $$('.com-fora [data-fora]', fo).map(x => norm39(x.textContent)) : [];
    const itens0 = fo ? linhas39(fo).map(x => naLinha39(x, 'descricao').value) : [];
    const b = fo && fo.querySelector('.com-fora button');
    if (b) b.click();
    await pausa(100);
    const linhas = fo ? linhas39(fo) : [], t = linhas.find(x => naLinha39(x, 'descricao').value === 'Troféu do campeonato');
    const r = { abriu, aviso, fora, itens0, depois: linhas.map(x => naLinha39(x, 'descricao').value), produto: t ? naLinha39(t, 'produtoId').value : null,
      conta: t ? contaDoItem(naLinha39(t, 'conta').value) : null, sobrou: fo ? !!fo.querySelector('.com-fora') : true, nProd2: S.produtos.filter(p => p.nome === 'Troféu do campeonato').length };
    fechar35();
    if (prod) rm('produtos', prod.id);
    rm('orcamentos', 'v25-orc-fora'); await pausa(100); await assenta35();
    ok('Peça calculada (revisão): a janela que volta com a lista de itens como está agora (o outro aparelho também mudou os itens) mostra embaixo da lista a peça calculada que ficou de fora, já cadastrada em Produtos, e "Pôr na lista" a põe de volta com a conta e o produto, sem cadastrar de novo',
      !!prod && nProd === 1 && r.abriu && /Itens: o outro aparelho também mudou/.test(aviso) && aviso.includes('A peça calculada “Troféu do campeonato” ficou logo abaixo da lista') && aviso.includes('Ela já está em Produtos.') &&
      fora.length === 1 && fora[0].includes('Troféu do campeonato') && fora[0].includes('já está em Produtos') && iguais(itens0, ['Vaso 25']) && iguais(r.depois, ['Vaso 25', 'Troféu do campeonato']) &&
      r.produto === prod.id && !!r.conta && r.conta.materiais[0].pesoG === 85 && !r.sobrou && r.nProd2 === 1, r);
  });

  await tenta(['Peça calculada (revisão): o nome da peça que ficou de fora da lista aparece como texto, embaixo da lista e no aviso (nada do que foi digitado vira HTML)'], async () => {
    const box = document.createElement('form'), mal = '<img src=x onerror="window.__inj39=1">';
    box.innerHTML = '<div data-rows="itens"><div class="rows-body"></div></div>';
    const aviso = comPecasDeFora([{ produtoId: '', descricao: mal, qtd: '1', precoUnit: '10', conta: JSON.stringify(contaDoItem({ materiais: [{ filamentoId: 'v25-fil', pesoG: 5 }], custo: 2 })) }], box);
    const voltou = document.createElement('div');
    voltou.innerHTML = `<p>${esc(aviso)}</p>`;                    // o aviso entra na janela que voltou com esc(), como os outros (abrirDeNovo)
    await pausa(50);
    const fora = box.querySelector('.com-fora');
    ok('Peça calculada (revisão): o nome da peça que ficou de fora da lista aparece como texto, embaixo da lista e no aviso (nada do que foi digitado vira HTML)',
      !!fora && !fora.querySelector('img') && fora.textContent.includes(mal) && !voltou.querySelector('img') && voltou.textContent.includes(mal) && !window.__inj39, { html: fora && fora.innerHTML.slice(0, 300) });
  });

  await tenta(['Peça calculada (revisão): o orçamento excluído no outro aparelho depois de a calculadora cadastrar o produto: nada do orçamento é gravado, e o aviso diz que o produto continua em Produtos (e não "Nada foi gravado")'], async () => {
    fechar35(); limparAvisos();
    put('orcamentos', { id: 'v25-orc-exc', numero: 9935, data: hoje(), validade: hoje(), clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aberto', obs: '', desconto: 0, sinalPct: 0, ordensGeradas: false,
      itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 1, precoUnit: 40 }] });
    await pausa(150); await assenta35();
    comEditarOrcamento('v25-orc-exc'); await pausa(200);
    const fo = FORM.form;
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Porta-retrato 25'); pecaNaCalc39(fc, 'v25-fil', '60', '2');
    campo39(fc, 'cadastrar').checked = true;
    fc.requestSubmit(); await pausa(200);
    // a exclusão do orçamento (a do outro aparelho) já chegou aqui
    novoGrupo(); rm('orcamentos', 'v25-orc-exc'); novoGrupo(); await pausa(150); await assenta35();
    limparAvisos();
    fo.requestSubmit(); await pausa(250);
    const avisos = $$('#toasts .toast').map(x => norm39(x.textContent)), prod = S.produtos.find(p => p.nome === 'Porta-retrato 25');
    const r = { avisos, aberto: !!$('#modal.open'), prod: !!prod, orc: !!byId('orcamentos', 'v25-orc-exc') };
    fechar35(); limparAvisos();
    if (prod) rm('produtos', prod.id);
    await pausa(100); await assenta35();
    ok('Peça calculada (revisão): o orçamento excluído no outro aparelho depois de a calculadora cadastrar o produto: nada do orçamento é gravado, e o aviso diz que o produto continua em Produtos (e não "Nada foi gravado")',
      r.prod && !r.orc && !r.aberto && avisos.some(a => a.includes('Outro aparelho excluiu o orçamento nº 9935 enquanto ele estava aberto aqui. O orçamento não foi gravado, mas o produto “Porta-retrato 25” já tinha entrado em Produtos e continua lá.')) &&
      !avisos.some(a => a.includes('Nada foi gravado')), r);
  });

  // 39c. correções da 2ª revisão da versão 25: na janela do orçamento que volta, só ficam de fora as peças postas ou recalculadas aqui, e a que
  // a lista de agora já tem (o mesmo nome) vem com "Trocar na lista" (a peça não fica duas vezes nem com o total errado); os produtos que a
  // calculadora cadastrou voltam com a janela; o % do sinal com as casas na venda; o nome igual sem acento e com espaço duplo; a pergunta do
  // nome igual com os botões grandes (o Enter em "Não cadastrar"); "Conferir depois" com a caixa já marcada; o link Conferir que continua o
  // mesmo ao sair do valor vazio; o valor un. com fração de centavo; a mesma peça em duas linhas do pedido; o lucro que fecha com as linhas
  // mostradas; a Configuração que não pula quando o quadro some ou volta pelo outro aparelho.
  fechar35(); limparAvisos();
  const conta39c = (g, em = hoje()) => contaDoItem({ materiais: [{ filamentoId: 'v25-fil', pesoG: g }], horas: 3, maoObra: [{ etapa: 'Preparo e embalagem', pessoaId: '', minutos: 10 }], insumos: [], extras: 0, custo: 17.01, em });
  const orc39c = (id, numero, itens) => put('orcamentos', { id, numero, data: hoje(), validade: hoje(), clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aberto', obs: '', desconto: 0, sinalPct: 0, ordensGeradas: false, itens });
  const linhasTxt39c = fo => linhas39(fo).map(x => { const c = contaDoItem(naLinha39(x, 'conta').value); return { d: naLinha39(x, 'descricao').value, q: naLinha39(x, 'qtd').value, p: naLinha39(x, 'precoUnit').value, g: c ? c.materiais[0].pesoG : 0 }; });
  const totalJanela39c = fo => totalOrcamento({ itens: comItensOrc(lerCampos(fo, FORM.o.fields).itens) }).total;
  const trofeus39c = l => l.filter(x => x.d === 'Troféu');
  // O orçamento com o Vaso 25 (2 × R$ 40) e a peça calculada Troféu (2 × R$ 45, 85 g). A janela daqui faz aqui(F); o outro aparelho muda o
  // registro com outro(r) e grava antes (chega aqui); a janela volta como na recusa (abrirDeNovo). Devolve o aviso, o que ficou de fora, os
  // rótulos dos botões e as linhas antes e depois de tocar no primeiro botão.
  const volta39c = async ({ id, numero, emConta = hoje(), aqui, outro }) => {
    fechar35(); limparAvisos();
    orc39c(id, numero, [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu', qtd: 2, precoUnit: 45, conta: conta39c(85, emConta) }]);
    await pausa(150); await assenta35();
    comEditarOrcamento(id); await pausa(200);
    const F = FORM;
    await aqui(F);
    const v = { reabrir: F.o.reabrir, valores: valoresDoForm(F.form), mexidos: mexidosDoForm(F), inicial: F.inicial, grupos: [], feito: true, aviso: `Outro aparelho mudou o orçamento nº ${numero} pouco antes.` };
    F.sujo = false; fecharModal();
    const rec = byId('orcamentos', id);
    igualar(rec, outro(copia(rec)));
    const abriu = abrirDeNovo(v), fo = FORM && FORM.form;
    const r = { abriu, aviso: norm39(($('#modal .form-voltou') || {}).textContent || ''), fora: fo ? $$('.com-fora [data-fora]', fo).map(x => norm39(x.textContent).trim()) : [],
      botoes: fo ? $$('.com-fora button', fo).map(b => b.textContent.trim()) : [], antes: fo ? linhasTxt39c(fo) : [] };
    const b = fo && fo.querySelector('.com-fora button');
    if (b) b.click();
    await pausa(100);
    r.depois = fo ? linhasTxt39c(fo) : []; r.total = fo ? totalJanela39c(fo) : null;
    fechar35(); rm('orcamentos', id); await pausa(100); await assenta35();
    return r;
  };
  // "Mudar a conta" do Troféu (a 2ª linha) na janela F: muda o peso e/ou o valor por peça e usa
  const mudarTrofeu39c = async (F, { g, preco }) => {
    comCalcularPeca(linhas39(F.form)[1].querySelector('.row-extra button')); await pausa(150);
    const fc = FORM.form;
    if (g !== undefined) digita39(naLinha39(fc.querySelector('[data-rows="materiais"] .row'), 'pesoG'), String(g));
    if (preco !== undefined) digita39(campo39(fc, 'precoUnit'), String(preco));
    fc.requestSubmit(); await pausa(150);
  };
  const qtdVaso39c = r => ({ ...r, itens: [{ ...r.itens[0], qtd: 3 }, ...r.itens.slice(1)] });
  const semConta39c = r => ({ ...r, itens: r.itens.map(i => { const x = { ...i }; delete x.conta; return x; }) });     // uma aba na versão 24 regravou a lista
  const vaso4_39c = async F => { digita39(naLinha39(linhas39(F.form)[0], 'qtd'), '4'); };

  await tenta(['Peça calculada (revisão 2): a conta recalculada aqui de uma peça que a lista que voltou já tem (o mesmo nome) vem com "Trocar na lista", que troca aquela linha no mesmo lugar: a peça fica uma vez só e o total é o certo (o outro aparelho mudou o Vaso; ou os dois recalcularam a peça)',
    'Peça calculada (revisão 2): também "Trocar na lista" com a conta de ontem em que só o valor por peça mudou (45 → 50) e com a lista que uma aba da versão 24 regravou sem a conta: a peça fica uma vez só'], async () => {
    const r1 = await volta39c({ id: 'v25-orc-tr1', numero: 9936, aqui: F => mudarTrofeu39c(F, { g: 100 }), outro: qtdVaso39c });
    const r2 = await volta39c({ id: 'v25-orc-tr2', numero: 9937, aqui: F => mudarTrofeu39c(F, { g: 100 }), outro: r => ({ ...r, itens: [r.itens[0], { ...r.itens[1], conta: conta39c(120) }] }) });
    const certo = r => r.abriu && r.fora.length === 1 && iguais(r.botoes, ['Trocar na lista']) && r.fora[0].includes('A lista já tem uma linha com este nome') &&
      r.aviso.includes('o botão Trocar na lista põe a sua conta no lugar dela') && !r.aviso.includes('com o botão Pôr na lista') && trofeus39c(r.depois).length === 1 &&
      !!r.depois[1] && r.depois[1].d === 'Troféu' && r.depois[1].g === 100 && r.depois[1].p === '45';
    ok('Peça calculada (revisão 2): a conta recalculada aqui de uma peça que a lista que voltou já tem (o mesmo nome) vem com "Trocar na lista", que troca aquela linha no mesmo lugar: a peça fica uma vez só e o total é o certo (o outro aparelho mudou o Vaso; ou os dois recalcularam a peça)',
      certo(r1) && r1.depois[0].q === '3' && r1.total === 3 * 40 + 2 * 45 && certo(r2) && r2.total === 2 * 40 + 2 * 45, { r1, r2 });
    const r3 = await volta39c({ id: 'v25-orc-tr3', numero: 9938, emConta: addDias(hoje(), -1), aqui: F => mudarTrofeu39c(F, { preco: 50 }), outro: qtdVaso39c });
    const r4 = await volta39c({ id: 'v25-orc-tr4', numero: 9939, aqui: F => mudarTrofeu39c(F, { g: 100 }), outro: r => ({ ...semConta39c(r), obs: 'Entregar na escola' }) });
    ok('Peça calculada (revisão 2): também "Trocar na lista" com a conta de ontem em que só o valor por peça mudou (45 → 50) e com a lista que uma aba da versão 24 regravou sem a conta: a peça fica uma vez só',
      r3.abriu && iguais(r3.botoes, ['Trocar na lista']) && trofeus39c(r3.depois).length === 1 && r3.depois[1].p === '50' && r3.depois[1].g === 85 && r3.total === 3 * 40 + 2 * 50 &&
      r4.abriu && iguais(r4.botoes, ['Trocar na lista']) && trofeus39c(r4.depois).length === 1 && r4.depois[1].g === 100 && r4.total === 2 * 40 + 2 * 45, { r3, r4 });
  });

  await tenta(['Peça calculada (revisão 2): a peça que a janela não mexeu não volta oferecida como "de fora": nem a que o outro aparelho tirou da lista (pôr de volta desfazia a exclusão dele), nem a que ele recalculou, nem a que uma aba da versão 24 regravou sem a conta'], async () => {
    const s1 = await volta39c({ id: 'v25-orc-nm1', numero: 9940, aqui: vaso4_39c, outro: r => ({ ...r, itens: [r.itens[0]] }) });
    const s2 = await volta39c({ id: 'v25-orc-nm2', numero: 9941, aqui: vaso4_39c, outro: r => ({ ...r, itens: [r.itens[0], { ...r.itens[1], conta: conta39c(120) }] }) });
    const s3 = await volta39c({ id: 'v25-orc-nm3', numero: 9942, aqui: vaso4_39c, outro: r => ({ ...semConta39c(r), obs: 'Ligar antes' }) });
    const nada = r => r.abriu && !r.fora.length && !/logo abaixo da lista/.test(r.aviso) && /a lista voltou como está agora/.test(r.aviso);
    ok('Peça calculada (revisão 2): a peça que a janela não mexeu não volta oferecida como "de fora": nem a que o outro aparelho tirou da lista (pôr de volta desfazia a exclusão dele), nem a que ele recalculou, nem a que uma aba da versão 24 regravou sem a conta',
      nada(s1) && iguais(s1.depois.map(x => x.d), ['Vaso 25']) && nada(s2) && trofeus39c(s2.depois).length === 1 && s2.depois[1].g === 120 && nada(s3) && trofeus39c(s3.depois).length === 1, { s1, s2, s3 });
  });

  // controle (passa também antes da correção): a peça nova com o nome de um item que continua na lista entra numa linha nova
  await tenta(['Peça calculada (revisão 2): a peça nova com o nome de um item que a janela manteve na lista vem com "Pôr na lista" e entra numa linha nova (o item que estava fica)'], async () => {
    const r = await volta39c({ id: 'v25-orc-nova', numero: 9943, outro: qtdVaso39c, aqui: async () => {
      comCalcularPeca(); await pausa(150);
      const fc = FORM.form;
      digita39(campo39(fc, 'nome'), 'Vaso 25'); pecaNaCalc39(fc, 'v25-fil', '30', '1');
      fc.requestSubmit(); await pausa(150);
    } });
    ok('Peça calculada (revisão 2): a peça nova com o nome de um item que a janela manteve na lista vem com "Pôr na lista" e entra numa linha nova (o item que estava fica)',
      r.abriu && iguais(r.botoes, ['Pôr na lista']) && r.depois.filter(x => x.d === 'Vaso 25').length === 2 && r.depois[0].q === '3' && r.depois.some(x => x.d === 'Vaso 25' && x.g === 30) && trofeus39c(r.depois).length === 1, r);
  });

  await tenta(['Peça calculada (revisão 2): depois de a janela do orçamento voltar uma vez, o orçamento excluído no outro aparelho ainda avisa que o produto cadastrado pela calculadora continua em Produtos (e não "Nada foi gravado")'], async () => {
    fechar35(); limparAvisos();
    orc39c('v25-orc-leva', 9945, [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 1, precoUnit: 40 }]);
    await pausa(150); await assenta35();
    comEditarOrcamento('v25-orc-leva'); await pausa(200);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Porta-retrato 25c'); pecaNaCalc39(fc, 'v25-fil', '60', '2');
    campo39(fc, 'cadastrar').checked = true;
    fc.requestSubmit(); await pausa(200); await assenta35();
    // o outro aparelho muda só a observação e grava antes (ainda não chegou aqui): o salvar daqui volta recusado e a janela volta (de verdade)
    doOutro37([{ c: 'orcamentos', i: 'v25-orc-leva', t: 'mudar', p: [{ s: { obs: 'Embrulhar para presente' } }] }], false);
    await enviar37();
    const voltou = { aberta: titulo35(), nota: txt35($('#modal .form-voltou')) };
    // depois o outro aparelho exclui o orçamento (a exclusão chega aqui), e esta janela salva de novo
    doOutro37([{ c: 'orcamentos', i: 'v25-orc-leva', t: 'apagar', p: [] }]);
    await pausa(100); limparAvisos();
    if ($('#modal.open form')) { $('#modal form').requestSubmit(); await pausa(250); }
    const avisos = $$('#toasts .toast').map(t => norm39(t.textContent)), prod = S.produtos.find(p => p.nome === 'Porta-retrato 25c');
    fechar35(); limparAvisos();
    if (prod) rm('produtos', prod.id);
    await pausa(100); await assenta35();
    ok('Peça calculada (revisão 2): depois de a janela do orçamento voltar uma vez, o orçamento excluído no outro aparelho ainda avisa que o produto cadastrado pela calculadora continua em Produtos (e não "Nada foi gravado")',
      voltou.aberta === 'Orçamento nº 9945' && /a janela voltou com o que você digitou/.test(voltou.nota) && !!prod && !byId('orcamentos', 'v25-orc-leva') &&
      avisos.some(a => a.includes('O orçamento não foi gravado, mas o produto “Porta-retrato 25c” já tinha entrado em Produtos e continua lá.')) && !avisos.some(a => a.includes('Nada foi gravado')), { voltou, avisos });
  });

  await tenta(['Registrar a venda do orçamento (revisão 2): o % do sinal combinado aparece com as casas que entram na conta (33,33%), como no PDF e no WhatsApp'], async () => {
    fechar35(); limparAvisos();
    put('orcamentos', { id: 'v25-orc-sinal', numero: 9944, data: hoje(), validade: hoje(), clienteNome: 'Elis', prazo: '', pagamento: '', status: 'aprovado', obs: '', desconto: 0, sinalPct: 33.33, ordensGeradas: false,
      itens: [{ produtoId: '', descricao: 'Peça grande', qtd: 1, precoUnit: 1000 }] });
    await pausa(150); await assenta35();
    comFaturarOrcamento('v25-orc-sinal'); await pausa(200);
    const prev = norm39(($('#modal.open #preview') || {}).textContent || '');
    fechar35(); rm('orcamentos', 'v25-orc-sinal'); await pausa(100); await assenta35();
    ok('Registrar a venda do orçamento (revisão 2): o % do sinal combinado aparece com as casas que entram na conta (33,33%), como no PDF e no WhatsApp',
      prev.includes('Sinal combinado (33,33%)') && prev.includes(norm39(brl(333.3))) && !prev.includes('(33,3%)'), { prev: prev.slice(-400) });
  });

  await tenta(['Calculadora (revisão 2): o nome igual ao de um produto sem o acento, com espaço duplo ou em maiúsculas pergunta antes de cadastrar (nas listas os dois apareciam iguais)',
    'Calculadora (revisão 2): a pergunta do nome igual é a do sistema, com o cursor em "Não cadastrar" (o 2º Enter de quem apertou duas vezes no Usar não cadastra), e não a do navegador: "Não cadastrar" desmarca a caixa e volta para a conta; "Cadastrar outro com o mesmo nome" cadastra uma vez e a linha aponta para ele'], async () => {
    fechar35(); limparAvisos();
    put('produtos', { id: 'v25-lua', nome: 'Luminária lua 25', materiais: [{ filamentoId: 'v25-fil', pesoG: 40 }], horas: 2, estoque: 0, precos: { direta: 60 } });
    await pausa(150); await assenta35();
    const nativas = [], conf0 = window.confirm, res = {};
    window.confirm = m => { nativas.push(m); return true; };
    try {
      for (const nome of ['Luminaria lua 25', 'Luminária  lua 25', 'LUMINÁRIA LUA 25']) {
        comEditarOrcamento(); await pausa(200);
        comCalcularPeca(); await pausa(150);
        const fc = FORM.form, n0 = S.produtos.length;
        digita39(campo39(fc, 'nome'), nome); pecaNaCalc39(fc, 'v25-fil', '40', '2');
        campo39(fc, 'cadastrar').checked = true;
        fc.requestSubmit(); await pausa(150);
        const pq = pergunta33();
        res[nome] = { pq, foco: document.activeElement ? document.activeElement.textContent : '', n: S.produtos.length - n0 };
        if (nome === 'Luminaria lua 25' && pq) {
          resposta33('Não cadastrar'); await pausa(80);
          res.nao = { calc: !!FORM && FORM.form === fc && !fc.hidden && !!FORM.baixo, caixa: campo39(fc, 'cadastrar').checked, n: S.produtos.length - n0 };
          campo39(fc, 'cadastrar').checked = true;
          fc.requestSubmit(); await pausa(150);
          if (pergunta33()) resposta33('Cadastrar outro com o mesmo nome');
          await pausa(200);
          const novos = S.produtos.filter(p => p.nome === 'Luminaria lua 25');
          res.sim = { n: novos.length, item: !!FORM && !!FORM.form && !!novos[0] && linhas39(FORM.form).some(x => naLinha39(x, 'produtoId').value === novos[0].id) };
          novos.forEach(p => rm('produtos', p.id));
        }
        S.produtos.filter(p => p.id !== 'v25-lua' && /^lumin/i.test(p.nome)).forEach(p => rm('produtos', p.id));     // (o código de antes cadastrava)
        fechar35();
      }
    } finally { window.confirm = conf0; }
    rm('produtos', 'v25-lua'); await pausa(100); await assenta35();
    const perguntou = nome => !!res[nome] && !!res[nome].pq && res[nome].pq.titulo === 'Produto com o mesmo nome' && res[nome].n === 0;
    ok('Calculadora (revisão 2): o nome igual ao de um produto sem o acento, com espaço duplo ou em maiúsculas pergunta antes de cadastrar (nas listas os dois apareciam iguais)',
      perguntou('Luminaria lua 25') && perguntou('Luminária  lua 25') && perguntou('LUMINÁRIA LUA 25'), res);
    const a = res['Luminaria lua 25'] || {};
    ok('Calculadora (revisão 2): a pergunta do nome igual é a do sistema, com o cursor em "Não cadastrar" (o 2º Enter de quem apertou duas vezes no Usar não cadastra), e não a do navegador: "Não cadastrar" desmarca a caixa e volta para a conta; "Cadastrar outro com o mesmo nome" cadastra uma vez e a linha aponta para ele',
      !nativas.length && !!a.pq && a.pq.botoes.join('|') === 'Cadastrar outro com o mesmo nome|Não cadastrar' && a.foco === 'Não cadastrar' && !!res.nao && res.nao.calc && res.nao.caixa === false &&
      res.nao.n === 0 && !!res.sim && res.sim.n === 1 && res.sim.item, { nativas, res });
  });

  await tenta(['Conferir os valores do custo (revisão 2): "Conferir depois" com a caixa "Conferi" já marcada deixa a caixa à vista na linha recolhida, e o Salvar grava a marca (não diz "Nada mudou")'], async () => {
    fechar35(); limparAvisos();
    gesConferirDepois = false; gesRascunho = null;
    Object.assign(S.config, { custoConferido: false }); saveMeta('config'); await pausa(100); await assenta35();
    ir('config'); await pausa(350); render(); await pausa(80);
    $('#main #ges-conferir [name="custoConferido"]').click();
    const b1 = $$('#main #ges-conferir button').find(b => b.textContent.trim() === 'Conferir depois');
    b1.click(); await pausa(80);
    const mini = $('#main #ges-conferir-mini'), caixa = mini && mini.querySelector('[name="custoConferido"]');
    const r1 = { mini: !!mini, caixa: !!caixa && caixa.checked, aviso: !$('#main form > .actions [data-ges-rascunho]').hidden };
    limparAvisos();
    $('#main form').requestSubmit(); await pausa(250); await assenta35();
    const avisos = $$('#toasts .toast').map(t => t.textContent), r2 = { conferido: S.config.custoConferido, banco: (noBanco('meta', 'config') || {}).custoConferido, avisos };
    gesConferirDepois = false; gesRascunho = null; Object.assign(S.config, { custoConferido: false }); saveMeta('config'); render();
    await pausa(100); await assenta35();
    ok('Conferir os valores do custo (revisão 2): "Conferir depois" com a caixa "Conferi" já marcada deixa a caixa à vista na linha recolhida, e o Salvar grava a marca (não diz "Nada mudou")',
      r1.mini && r1.caixa && r1.aviso && r2.conferido === true && r2.banco === true && avisos.some(t => t.startsWith('Configuração salva.')) && !avisos.some(t => t.startsWith('Nada mudou')), { r1, r2 });
  });

  await tenta(['Calculadora (revisão 2): sair do valor por peça vazio põe a sugestão só no campo; o link "Conferir" da prévia continua o mesmo (antes a prévia era redesenhada no meio do clique e o 1º toque nele se perdia)'], async () => {
    fechar35(); limparAvisos();
    Object.assign(S.config, { custoConferido: false }); saveMeta('config'); await pausa(80);
    comEditarOrcamento(); await pausa(200);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form;
    digita39(campo39(fc, 'nome'), 'Suporte'); digita39(campo39(fc, 'qtd'), '2'); pecaNaCalc39(fc, 'v25-fil', '60', '3');
    const preco = campo39(fc, 'precoUnit'), sug = preco.value;
    preco.focus(); digita39(preco, '');
    const link = fc.querySelector('#preview .aviso-custo a');
    preco.blur(); await pausa(30);
    const r = { sug, link: !!link, mesmo: !!link && link.isConnected && fc.querySelector('#preview .aviso-custo a') === link, campo: preco.value };
    fechar35();
    ok('Calculadora (revisão 2): sair do valor por peça vazio põe a sugestão só no campo; o link "Conferir" da prévia continua o mesmo (antes a prévia era redesenhada no meio do clique e o 1º toque nele se perdia)',
      numTexto(sug) > 0 && r.link && r.mesmo && r.campo === sug, r);
  });

  await tenta(['Centavos (revisão 2): o valor un. com fração de centavo (0,035) fica no campo como entra na conta (0,04) quando o cursor sai dele, e a prévia avisa enquanto se digita; o preço do catálogo com 3 casas entra em centavos (1,26)'], async () => {
    fechar35(); limparAvisos();
    put('produtos', { id: 'v25-quebrado', nome: 'Etiqueta 25', materiais: [{ filamentoId: 'v25-fil', pesoG: 1 }], horas: 0.1, estoque: 0, precos: { direta: 1.255 } });
    await pausa(150); await assenta35();
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form, r0 = linhas39(fo)[0];
    naLinha39(r0, 'descricao').value = 'Etiqueta adesiva'; digita39(naLinha39(r0, 'qtd'), '2000');
    const pu = naLinha39(r0, 'precoUnit');
    pu.focus(); digita39(pu, '0,035');
    const prev = norm39($('#preview', fo).textContent), campoAntes = pu.value;
    pu.blur(); await pausa(30);
    const campoDepois = pu.value;
    $('[data-add-row="itens"]', fo).click(); await pausa(50);
    const r1 = linhas39(fo)[1], sel = naLinha39(r1, 'produtoId');
    sel.value = 'v25-quebrado'; sel.dispatchEvent(new Event('input', { bubbles: true })); await pausa(30);
    const catalogo = naLinha39(r1, 'precoUnit').value, total = totalJanela39c(fo);
    fechar35(); rm('produtos', 'v25-quebrado'); await pausa(100); await assenta35();
    ok('Centavos (revisão 2): o valor un. com fração de centavo (0,035) fica no campo como entra na conta (0,04) quando o cursor sai dele, e a prévia avisa enquanto se digita; o preço do catálogo com 3 casas entra em centavos (1,26)',
      campoAntes === '0,035' && prev.includes(norm39('O valor un. vale só com centavos: Etiqueta adesiva fica em ' + brl(0.04) + '.')) && campoDepois === '0,04' && catalogo === '1,26' && total === 81.26,
      { prev: prev.slice(-300), campoAntes, campoDepois, catalogo, total });
  });

  await tenta(['Pedido do orçamento (revisão 2): a mesma peça em duas linhas do pedido (uma com 1 centavo a menos) conta como um item só no nome curto, e a devolução diz o valor un. de cada linha e onde estão as outras peças'], async () => {
    fechar35(); limparAvisos();
    const itens = comItensParaVenda({ itens: [{ produtoId: 'v25-prod', descricao: 'Vaso 25', qtd: 3, precoUnit: 40 }], desconto: 0.01 });
    const v = registrarVenda({ data: hoje(), canalId: 'direta', frete: 0, itens: itens.map(i => ({ produtoId: i.produtoId, produtoNome: i.descricao, qtd: i.qtd, precoUnit: i.precoUnit })) });
    const resumo = resumoItensVenda(v), resumo2 = resumoItensVenda({ itens: [...v.itens, { produtoId: '', produtoNome: 'Caixa de presente', qtd: 1, precoUnit: 5 }] });
    await pausa(100); await assenta35();
    comNovaDevolucao(v.id); await pausa(150);
    const fo = FORM && FORM.form, sel = fo && campoDoForm(fo, 'itemDevolvido'), opcoes = sel ? [...sel.options].map(o => o.textContent) : [];
    let aviso = '';
    if (sel) { sel.value = sel.options[1].value; sel.dispatchEvent(new Event('input', { bubbles: true })); digita39(campoDoForm(fo, 'qtd'), '3'); aviso = norm39($('#preview', fo).textContent); }
    fechar35();
    excluirVenda(byId('vendas', v.id)); await pausa(100); await assenta35();
    ok('Pedido do orçamento (revisão 2): a mesma peça em duas linhas do pedido (uma com 1 centavo a menos) conta como um item só no nome curto, e a devolução diz o valor un. de cada linha e onde estão as outras peças',
      iguais(itens.map(i => [i.qtd, i.precoUnit]), [[1, 39.99], [2, 40]]) && resumo === 'Vaso 25' && resumo2 === 'Vaso 25 + 1 item' &&
      iguais(opcoes, ['— escolha o item —', 'Vaso 25 (1 vendida a ' + brl(39.99) + ')', 'Vaso 25 (2 vendidas a ' + brl(40) + ')']) &&
      aviso.includes('Informe quantas peças voltaram: de 1 a 1. As outras 2 de Vaso 25 estão em outra linha do pedido'), { itens, resumo, resumo2, opcoes, aviso });
  });

  await tenta(['Lucro (revisão 2): na calculadora, valor por peça − imposto − custo de uma peça = lucro por peça com os centavos mostrados, em 150 contas sorteadas (antes errava 1 centavo em cerca de 1 de cada 4)',
    'Lucro (revisão 2): na prévia do orçamento, total − custo estimado − imposto = lucro estimado com os centavos mostrados, em 150 orçamentos sorteados; o custo estimado continua o exato (o do pedido)'], async () => {
    fechar35(); limparAvisos();
    const cts = t => Math.round(reais39(t) * 100);
    const linhas = box => (box ? $$('div', box) : []).filter(d => d.querySelector(':scope > span') && d.querySelector(':scope > b')).map(d => [norm39(d.querySelector(':scope > span').textContent).trim(), d.querySelector(':scope > b').textContent]);
    comEditarOrcamento(); await pausa(200);
    comCalcularPeca(); await pausa(150);
    const fc = FORM.form, errosC = [];
    digita39(campo39(fc, 'nome'), 'Peça sorteada');
    for (let n = 0; n < 150; n++) {
      pecaNaCalc39(fc, 'v25-fil', paraCampo(entre39(1, 4000) / 10), paraCampo(entre39(1, 120) / 10));
      if (sorte39() < 0.5) digita39(campo39(fc, 'precoUnit'), paraCampo(entre39(100, 50000) / 100)); else comCalcUsarSugerido();
      const L = linhas($('#preview .com-calc-preco', fc)), iv = L.findIndex(x => x[0] === 'Valor por peça'), il = L.findIndex(x => x[0] === 'Lucro por peça');
      if (iv < 0 || il < 0) { errosC.push({ n, L }); continue; }
      const soma = L.slice(iv, il).reduce((s, x) => s + cts(x[1]), 0), lucro = cts(L[il][1].split('·')[0]);
      if (soma !== lucro) errosC.push({ n, L });
    }
    fechar35();
    comEditarOrcamento(); await pausa(200);
    const fo = FORM.form, r0 = linhas39(fo)[0], sel = naLinha39(r0, 'produtoId'), p = byId('produtos', 'v25-prod'), custo1 = custoProduto(p).custo, errosO = [];
    sel.value = 'v25-prod'; sel.dispatchEvent(new Event('input', { bubbles: true }));
    for (let n = 0; n < 150; n++) {
      const q = entre39(1, 30);
      digita39(naLinha39(r0, 'qtd'), String(q)); digita39(naLinha39(r0, 'precoUnit'), paraCampo(entre39(500, 30000) / 100));
      const L = Object.fromEntries(linhas($('#preview .calc', fo))), lk = Object.keys(L).find(k => k.startsWith('Lucro estimado')), ik = Object.keys(L).find(k => k.startsWith('Imposto'));
      const certo = !!lk && !!ik && cts(L['Total do orçamento']) - cts(L['Custo estimado']) - cts(L[ik]) === cts(L[lk]) && L['Custo estimado'] === brl(custo1 * q);
      if (!certo) errosO.push({ q, L });
    }
    fechar35();
    ok('Lucro (revisão 2): na calculadora, valor por peça − imposto − custo de uma peça = lucro por peça com os centavos mostrados, em 150 contas sorteadas (antes errava 1 centavo em cerca de 1 de cada 4)',
      !errosC.length, { quantos: errosC.length, exemplos: errosC.slice(0, 2) });
    ok('Lucro (revisão 2): na prévia do orçamento, total − custo estimado − imposto = lucro estimado com os centavos mostrados, em 150 orçamentos sorteados; o custo estimado continua o exato (o do pedido)',
      !errosO.length, { quantos: errosO.length, exemplos: errosO.slice(0, 2) });
  });

  await tenta(['Conferir os valores do custo (revisão 2): quando o outro aparelho marca "Conferi" (o quadro some) e depois desmarca (o quadro volta), o painel que estava à vista na Configuração fica no mesmo lugar da tela'], async () => {
    fechar35(); limparAvisos();
    gesConferirDepois = false; gesRascunho = null;
    Object.assign(S.config, { custoConferido: false }); saveMeta('config'); await pausa(100); await assenta35();
    ir('config'); await pausa(350); render(); await pausa(80);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const energia = () => $$('#main .panel h2').find(x => /Energia e impressora/.test(x.textContent));
    const topo = () => { const h = energia(); return h ? Math.round(h.getBoundingClientRect().top) : null; };
    window.scrollTo(0, energia().getBoundingClientRect().top + scrollY - 80); await pausa(80);
    const antes = topo(), q0 = !!$('#main #ges-conferir');
    doOutro37([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { custoConferido: true } }] }]);
    await pausa(700);
    const depois = topo(), q1 = !!$('#main #ges-conferir');
    doOutro37([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { custoConferido: false } }] }]);
    await pausa(700);
    const volta = topo(), q2 = !!$('#main #ges-conferir');
    window.scrollTo(0, 0);
    ok('Conferir os valores do custo (revisão 2): quando o outro aparelho marca "Conferi" (o quadro some) e depois desmarca (o quadro volta), o painel que estava à vista na Configuração fica no mesmo lugar da tela',
      q0 && !q1 && q2 && antes !== null && depois !== null && volta !== null && Math.abs(depois - antes) <= 2 && Math.abs(volta - antes) <= 2, { antes, depois, volta, q0, q1, q2 });
  });

  fechar35(); limparAvisos();
  if (direta39) put('canais', direta39);
  await pausa(150); await assenta35();
  window.confirm = confirma39;
  await carregarTudo();

  // 40. versão 26: a fila da produção segue a data de entrega (Configuração: "Fila pela data de entrega", config.filaPelaEntrega, ligada no
  // padrão e a mesma para os dois aparelhos). O comparador em todos os casos (as que imprimem, as urgentes, a data, as sem data e as de data
  // inválida); desligada, a fila exatamente igual à de sempre (uma cópia da filaProducao da versão 25) em 300 filas sorteadas com 1, 2 e 3
  // impressoras e, ligada, a mesma conta de uma cópia da regra; "Passar na frente" que marca urgente (e os caminhos que passam por ele), com o
  // Desfazer; o selo; Tirar a urgência; as setas só na mesma faixa; a ordem que já tinha começado e volta para a fila urgente; a posição da
  // ordem nova no lugar da data (para a aba antiga, que só olha a posição); a previsão e o lugar da Nova ordem com 1, 2 e 3 impressoras; o
  // Produzir do orçamento com "Entregar até"; o aviso de uma vez. Banco limpo; o aviso guardado neste aparelho volta ao que era no fim.
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  const avisoGuardado40 = (() => { try { return localStorage.getItem('nexos-fila-entrega'); } catch (e) { return null; } })();
  try { localStorage.removeItem('nexos-fila-entrega'); } catch (e) { /* sem armazenamento */ }
  localStorage.removeItem(DEMO_KEY);
  await carregarTudo(); await tela35('painel'); fechar35(); limparAvisos();
  const confirma40 = window.confirm;
  window.confirm = () => true;
  const DICA40 = 'A fila segue a data de entrega. Para furar a fila, use Passar na frente.';
  // a dica da seta de descer (desde as correções da revisão: o que faz a ordem ir para trás) e a da urgente
  const DESCER40 = 'A fila segue a data de entrega. Para ir para trás, mude a data em Editar a ordem.';
  const URGENTE40 = 'A fila segue a data de entrega. Para voltar ao lugar da data, use Tirar a urgência.';
  const fila40 = () => filaProducao().filter(x => x.o.status === 'fila').map(x => x.o.id);
  const ord40 = (id, produtoId, ordem, extra = {}) => put('ordens', { id, produtoId, qtd: 1, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(300), ordem, ...extra });
  const dia40 = n => addDias(hoje(), n);
  const limpar40 = async () => { fechar35(); limparAvisos(); S.ordens.slice().forEach(o => rm('ordens', o.id)); novoGrupo(); await pausa(120); await assenta35(); };
  const liga40 = async v => { S.config.filaPelaEntrega = v; saveMeta('config'); novoGrupo(); await pausa(80); await assenta35(); };
  // a fila de sempre (versão 25), pela posição: a próxima que uma aba antiga mostraria
  const velha40 = () => S.ordens.filter(o => o.status === 'fila').sort((a, b) => num(a.ordem) - num(b.ordem) || String(a.criadoEm || '').localeCompare(String(b.criadoEm || ''))).map(o => o.id);
  // a ordem g-* de sempre: imprimindo a Lua (3 h, há 30 min); na fila Vaso (2 h) com entrega amanhã e daqui a 3 dias, Chaveiro (1 h) sem data e o
  // Vaso atrasado da cliente
  const fixa40 = async () => {
    await limpar40();
    ord40('g-imp', 'v26-c', 1, { status: 'imprimindo', inicio: ha(30) });
    ord40('g-d1', 'v26-a', 10, { prazo: dia40(1) }); ord40('g-d2', 'v26-a', 11, { prazo: dia40(3) });
    ord40('g-s1', 'v26-b', 12); ord40('g-s2', 'v26-b', 13); ord40('g-atr', 'v26-a', 14, { prazo: dia40(-1), clienteId: 'v26-cli' });
    await pausa(150); await assenta35();
  };
  put('filamentos', { id: 'v26-f', nome: 'PLA 26', tipo: 'PLA', cor: '#cc2222', precoKg: 100, estoqueG: 20000 });
  put('filamentos', { id: 'v26-pouco', nome: 'PLA Pouco 26', tipo: 'PLA', cor: '#22aa22', precoKg: 100, estoqueG: 100 });
  const prod40 = (id, nome, horas, fil = 'v26-f', g = 10, extra = {}) => put('produtos', { id, nome, materiais: [{ filamentoId: fil, pesoG: g }], insumos: [], horas, estoque: 0, estoqueMinimo: 0, maoObra: [], precos: { direta: 30 }, ...extra });
  prod40('v26-a', 'Vaso 26', 2); prod40('v26-b', 'Chaveiro 26', 1); prod40('v26-c', 'Lua 26', 3); prod40('v26-m', 'Bola 26', 1, 'v26-pouco', 60); prod40('v26-m2', 'Estrela 26', 1, 'v26-pouco', 30);
  prod40('v26-k', 'Noel 26', 1, 'v26-f', 10, { acabamento: true, etapasAcabamento: 'pintar' });
  put('clientes', { id: 'v26-cli', nome: 'Elis 26', telefone: '', email: '', cidade: '', obs: '' });
  await pausa(200); await assenta35();

  await tenta(['Fila pela data: a Configuração tem a caixa "Fila pela data de entrega" (no painel Energia e impressora), que começa ligada (CONFIG_PADRAO) e vale para os dois aparelhos (meta/config); o salvar grava só ela'], async () => {
    await tela35('config');
    const cx = $('#main form [name="filaPelaEntrega"]'), painel = cx && cx.closest('.panel'), cfg0 = { ...(noBanco('meta', 'config') || {}) };
    const comeca = CONFIG_PADRAO.filaPelaEntrega === true && S.config.filaPelaEntrega === true && !!cx && cx.checked && !!painel && /Energia e impressora/.test(txt35($('h2', painel)));
    cx.checked = false; cx.dispatchEvent(new Event('input', { bubbles: true }));
    $('#main form').requestSubmit(); await pausa(150); await assenta35();
    const cfg1 = { ...(noBanco('meta', 'config') || {}) }, mudou = Object.keys({ ...cfg0, ...cfg1 }).filter(k => JSON.stringify(cfg0[k]) !== JSON.stringify(cfg1[k]));
    const desligou = cfg1.filaPelaEntrega === false && S.config.filaPelaEntrega === false && mudou.join() === 'filaPelaEntrega';
    await tela35('config');
    const cx2 = $('#main form [name="filaPelaEntrega"]'), desmarcada = !!cx2 && !cx2.checked;
    cx2.checked = true; cx2.dispatchEvent(new Event('input', { bubbles: true }));
    $('#main form').requestSubmit(); await pausa(150); await assenta35();
    ok('Fila pela data: a Configuração tem a caixa "Fila pela data de entrega" (no painel Energia e impressora), que começa ligada (CONFIG_PADRAO) e vale para os dois aparelhos (meta/config); o salvar grava só ela',
      comeca && desligou && desmarcada && (noBanco('meta', 'config') || {}).filaPelaEntrega === true && S.config.filaPelaEntrega === true, { comeca, desligou, mudou, desmarcada, cfg1 });
    await tela35('painel');
  });

  await tenta(['Fila pela data: o comparador em todos os casos: as que imprimem primeiro (pela posição), depois as urgentes (a que passou na frente por último na frente), depois pela data de entrega (as atrasadas na frente; no mesmo dia, pela posição e pela criação) e por último as sem data ou com data inválida (pela posição e pela criação)'], async () => {
    const ords0 = S.ordens, cfg0 = S.config.filaPelaEntrega, T = Date.now(), ia = s => new Date(T - s * 1000).toISOString();
    const o = (id, status, ordem, extra = {}) => ({ id, produtoId: 'v26-a', qtd: 1, status, ordem, criadoEm: ia(100), prazo: '', ...extra });
    let r = '';
    try {
      S.config.filaPelaEntrega = true;
      S.ordens = [o('s1', 'fila', 7, { criadoEm: ia(10) }), o('d3', 'fila', 90, { prazo: hoje(), criadoEm: ia(5) }), o('x2', 'fila', 8, { prazo: '2026-02-30' }),
        o('i1', 'imprimindo', 50, { inicio: ia(60) }), o('u1', 'fila', 5, { urgente: true, prazo: dia40(9) }), o('d4', 'fila', 1, { prazo: dia40(5) }),
        o('fim', 'concluido', 0, { prazo: dia40(-9) }), o('d1', 'fila', 100, { prazo: dia40(-1) }), o('x1', 'fila', 2, { prazo: 'amanhã' }),
        o('u2', 'fila', 3, { urgente: true }), o('s2', 'fila', 7, { criadoEm: ia(20) }), o('d2', 'fila', 90, { prazo: hoje(), criadoEm: ia(50) }),
        o('i2', 'imprimindo', 10, { inicio: ia(30), urgente: true }), o('ac', 'acabamento', 0, { urgente: true }), o('uf', 'fila', 4, { urgente: 'sim' })];
      r = filaProducao().map(x => x.o.id).join(' ');
    } finally { S.ordens = ords0; S.config.filaPelaEntrega = cfg0; }
    ok('Fila pela data: o comparador em todos os casos: as que imprimem primeiro (pela posição), depois as urgentes (a que passou na frente por último na frente), depois pela data de entrega (as atrasadas na frente; no mesmo dia, pela posição e pela criação) e por último as sem data ou com data inválida (pela posição e pela criação)',
      r === 'i2 i1 u2 u1 d1 d2 d3 d4 x1 uf s2 s1 x2', r);
  });

  await tenta(['Fila pela data: desligada, a fila e a previsão são exatamente as de sempre (uma cópia da filaProducao da versão 25) em 300 filas sorteadas, com 1, 2 e 3 impressoras, urgentes, datas válidas e inválidas e posições quebradas; ligada, a mesma conta de uma cópia da regra pela data'], async () => {
    // a previsão da versão 25 (uma impressora, ou mais de uma), copiada como era, para uma lista já ordenada
    const prever25 = ativos => {
      if (numImpressoras() > 1) {
        const agora = Date.now(), n = numImpressoras(), livreEm = Array.from({ length: n + 1 }, () => agora);
        const item = (o, p, horas, ini, fim, imp) => ({ o, p, horas, imp, inicio: new Date(ini), fim: new Date(fim), prazo: statusPrazo(o), estouraPrazo: !!o.prazo && dataLocal(new Date(fim)) > o.prazo });
        return ativos.map(o => {
          const p = byId('produtos', o.produtoId), horas = num(p ? p.horas : 0) * num(o.qtd);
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
      let t = Date.now();
      return ativos.map(o => {
        const p = byId('produtos', o.produtoId), horas = num(p ? p.horas : 0) * num(o.qtd);
        let ini = t;
        if (o.status === 'imprimindo' && o.inicio) ini = Math.min(t, Date.parse(o.inicio) || t);
        const fim = Math.max(ini + horas * 36e5, o.status === 'imprimindo' ? Date.now() : ini);
        t = Math.max(t, fim);
        return { o, p, horas, inicio: new Date(ini), fim: new Date(fim), prazo: statusPrazo(o), estouraPrazo: !!o.prazo && dataLocal(new Date(fim)) > o.prazo };
      });
    };
    const peso = o => (o.status === 'imprimindo' ? 0 : 1);
    const filaV25 = () => prever25(S.ordens.filter(ORDEM_ATIVA).sort((a, b) => peso(a) - peso(b) || num(a.ordem) - num(b.ordem) || String(a.criadoEm || '').localeCompare(String(b.criadoEm || ''))));
    // a regra pela data, escrita de outro jeito: uma chave por ordem
    const diaRef = p => { const t = String(p ?? '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return ''; const d = new Date(t + 'T12:00:00'); return !isNaN(d) && dataLocal(d) === t ? t : ''; };
    const chave = o => { const imp = o.status === 'imprimindo', urg = !imp && o.urgente === true, dia = imp || urg ? '' : diaRef(o.prazo); return [imp ? 0 : 1, imp ? 0 : urg ? 0 : dia ? 1 : 2, dia]; };
    const cmpRef = (a, b) => { const x = chave(a), y = chave(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return num(a.ordem) - num(b.ordem) || String(a.criadoEm || '').localeCompare(String(b.criadoEm || '')); };
    const filaRef = () => prever25(S.ordens.filter(ORDEM_ATIVA).sort(cmpRef));
    const sig = l => JSON.stringify(l.map(x => [x.o.id, +x.inicio, +x.fim, x.prazo, x.estouraPrazo, x.imp || 0]));
    const ords0 = S.ordens, prods0 = S.produtos, agora0 = Date.now, imp0 = S.config.impressoras, cfg0 = S.config.filaPelaEntrega, T = Date.now(), difsOff = [], difsOn = [];
    let mudou = 0;
    try {
      Date.now = () => T;
      for (let k = 0; k < 300; k++) {
        S.config.impressoras = 1 + (k % 3);
        S.produtos = Array.from({ length: 4 }, (_, i) => ({ id: 'rp' + i, nome: 'P' + i, horas: [0, 0.5, 2, 7.3][(k + i) % 4] * (1 + (k % 3)) }));
        S.ordens = Array.from({ length: 1 + k % 11 }, (_, i) => {
          const imp = i < k % 3;
          return { id: 'ro' + i, produtoId: 'rp' + ((k * 7 + i) % 5), qtd: 1 + (k + i) % 6, status: imp ? 'imprimindo' : i % 7 === 6 ? 'concluido' : 'fila',
            ordem: (k * 13 + i * 31) % 50 + (i % 4 === 3 ? 0.5 : 0), criadoEm: new Date(T - ((k + i * 3) % 7) * 1000).toISOString(),
            inicio: imp ? new Date(T - ((k + i) % 11) * 36e5 + (i === 2 ? 3600e3 : 0)).toISOString() : '',
            prazo: ['', dia40((k + i) % 5 - 1), 'amanhã', dia40((k * i) % 3), '2026-02-30'][(k + i) % 5],
            ...((k + i) % 5 === 2 || (k * i) % 7 === 3 ? { urgente: true } : {}), ...(k % 4 === 0 && imp ? { impressora: 1 + i % 3 } : {}) };
        });
        S.config.filaPelaEntrega = false;
        const a = sig(filaV25()), b = sig(filaProducao());
        if (a !== b) difsOff.push({ k, a, b });
        S.config.filaPelaEntrega = true;
        const c = sig(filaRef()), d = sig(filaProducao());
        if (c !== d) difsOn.push({ k, c, d });
        if (a !== d) mudou++;
      }
    } finally { Date.now = agora0; S.ordens = ords0; S.produtos = prods0; S.config.impressoras = imp0; S.config.filaPelaEntrega = cfg0; }
    ok('Fila pela data: desligada, a fila e a previsão são exatamente as de sempre (uma cópia da filaProducao da versão 25) em 300 filas sorteadas, com 1, 2 e 3 impressoras, urgentes, datas válidas e inválidas e posições quebradas; ligada, a mesma conta de uma cópia da regra pela data',
      !difsOff.length && !difsOn.length && mudou > 50, { difsOff: difsOff.slice(0, 2), difsOn: difsOn.slice(0, 2), mudou });
  });

  await tenta(['Fila pela data: na tela e na conta, a atrasada primeiro, depois pela data de entrega e as sem data no fim; a Próxima é a atrasada',
    'Urgente: "Passar na frente" marca a ordem como urgente e ainda muda a posição como antes (uma aba antiga, que só olha a posição, mostra a mesma próxima): ela passa até da atrasada, e o aviso diz que ela fica urgente',
    'Urgente: o Desfazer do "Passar na frente" volta a posição e a urgência (o banco fica igual ao de antes)'], async () => {
    await fixa40(); await tela35('producao');
    const f0 = fila40().join(), linhas = $$('#op-fila tbody tr').map(tr => tr.dataset.ordem).join(), prox = txt35($('#op-prox .op-nome'));
    ok('Fila pela data: na tela e na conta, a atrasada primeiro, depois pela data de entrega e as sem data no fim; a Próxima é a atrasada',
      f0 === 'g-atr,g-d1,g-d2,g-s1,g-s2' && linhas === f0 && prox === '1× Vaso 26' && /Elis 26/.test(txt35($('#op-prox'))), { f0, linhas, prox });
    const antes = bancoTexto();
    limparAvisos(); opFrente('g-s2'); await pausa(150); await assenta35();
    const o = noBanco('ordens', 'g-s2') || {}, av = avisos32().find(t => /^Urgente:/.test(t)) || '';
    // (o aviso curto desde as correções da revisão: "Urgente: ... É a próxima.", 2 linhas no celular de 360 px)
    ok('Urgente: "Passar na frente" marca a ordem como urgente e ainda muda a posição como antes (uma aba antiga, que só olha a posição, mostra a mesma próxima): ela passa até da atrasada, e o aviso diz que ela fica urgente',
      o.urgente === true && o.ordem === 0 && fila40()[0] === 'g-s2' && velha40()[0] === 'g-s2' && /^Urgente: 1× Chaveiro 26\. É a próxima\./.test(av), { o, f: fila40(), velha: velha40(), av });
    desfazer33(); await pausa(200); await assenta35();
    ok('Urgente: o Desfazer do "Passar na frente" volta a posição e a urgência (o banco fica igual ao de antes)', o.urgente === true && bancoTexto() === antes && fila40().join() === f0 && !('urgente' in (noBanco('ordens', 'g-s2') || {})), { urgenteAntes: o.urgente, f: fila40() });
  });

  await tenta(['Urgente: os caminhos que passam pelo "Passar na frente" também marcam urgente: Trocar e Escolher outra (Qual vem agora?), o "Na frente" do Painel e a caixa "Passar na frente da fila" da Nova ordem'], async () => {
    await fixa40(); await tela35('producao'); limparAvisos();
    opEscolherOutra();
    const tinha = !!$('#modal .op-esc[data-id="g-s1"]') && /^A escolhida passa para a frente da fila e fica urgente\.$/.test(txt35($('#modal .pergunta-txt')));
    opEscolher('g-s1'); await pausa(150); await assenta35();
    const escolhida = (noBanco('ordens', 'g-s1') || {}).urgente === true && fila40()[0] === 'g-s1';
    await tela35('painel'); limparAvisos();
    const li = $$('#op-atencao li').find(x => /1× Vaso 26/.test(x.textContent) && /atrasada/.test(x.textContent)), bt = li && $$('button', li).find(b => b.textContent.trim() === 'Na frente');
    if (bt) bt.click();
    await pausa(150); await assenta35();
    const painel = !!bt && (noBanco('ordens', 'g-atr') || {}).urgente === true && fila40()[0] === 'g-atr';
    limparAvisos();
    opNovaOrdem('v26-b', '', 3);
    const fr = campoDoForm($('#modal form'), 'frente');
    fr.checked = true; fr.dispatchEvent(new Event('input', { bubbles: true }));
    await enviar37();
    const nova = S.ordens.find(o => o.produtoId === 'v26-b' && num(o.qtd) === 3 && o.status === 'fila');
    const caixa = !!nova && nova.urgente === true && (noBanco('ordens', nova.id) || {}).urgente === true && fila40()[0] === nova.id;
    ok('Urgente: os caminhos que passam pelo "Passar na frente" também marcam urgente: Trocar e Escolher outra (Qual vem agora?), o "Na frente" do Painel e a caixa "Passar na frente da fila" da Nova ordem',
      tinha && escolhida && painel && caixa, { tinha, escolhida, painel, bt: !!bt, caixa, f: fila40() });
  });

  await tenta(['Urgente: o selo "Urgente" na linha da fila (a mesma linha vira o cartão do celular), com o × que tira a urgência no computador largo, na Próxima e no cartão da impressora livre; a que não é urgente fica sem selo; desligada a fila pela data, nenhum selo'], async () => {
    await fixa40(); opFrente('g-s2'); await pausa(150); await assenta35(); limparAvisos();
    await tela35('producao');
    const sl = id => txt35($(`#op-fila tr[data-ordem="${id}"] .op-urg .selo`));
    // no computador largo, o × ao lado do selo tira a urgência (no ⋯ da linha: "Tirar a urgência")
    const x = $('#op-fila tr[data-ordem="g-s2"] .op-urg .op-tirar-urg');
    const prox = txt35($('#op-prox .op-top')), r = { s2: sl('g-s2'), s1: sl('g-s1'), prox, x: !!x && x.getAttribute('onclick') === 'opTirarUrgencia(this.dataset.id)' && x.title === 'Tirar a urgência' };
    concluirOrdem(byId('ordens', 'g-imp')); novoGrupo(); await pausa(150); await assenta35(); await tela35('producao');
    r.livre = txt35($('#op-imp .op-top'));
    await liga40(false); await tela35('producao');
    r.desligada = $$('#main .selo').filter(s => s.textContent === 'Urgente').length;
    await liga40(true);
    ok('Urgente: o selo "Urgente" na linha da fila (a mesma linha vira o cartão do celular), com o × que tira a urgência no computador largo, na Próxima e no cartão da impressora livre; a que não é urgente fica sem selo; desligada a fila pela data, nenhum selo',
      r.s2 === 'Urgente' && r.x && r.s1 === '' && /Urgente/.test(r.prox) && /Impressora livre.*Urgente/.test(r.livre) && r.desligada === 0, r);
  });

  await tenta(['Urgente: a marca continua enquanto a ordem imprime e sai quando a impressão termina (Concluir); o Desfazer do Concluir devolve a ordem imprimindo e urgente'], async () => {
    await fixa40(); opFrente('g-d2'); await pausa(150); await assenta35();
    concluirOrdem(byId('ordens', 'g-imp')); novoGrupo(); await pausa(150); await assenta35();
    iniciarOrdem(byId('ordens', 'g-d2')); novoGrupo(); await pausa(150); await assenta35();
    const imp = { ...(noBanco('ordens', 'g-d2') || {}) };
    limparAvisos(); opConcluir('g-d2', true); await pausa(150); await assenta35();
    const fim = { ...(noBanco('ordens', 'g-d2') || {}) };
    desfazer33(); await pausa(200); await assenta35();
    const volta = noBanco('ordens', 'g-d2') || {};
    ok('Urgente: a marca continua enquanto a ordem imprime e sai quando a impressão termina (Concluir); o Desfazer do Concluir devolve a ordem imprimindo e urgente',
      imp.status === 'imprimindo' && imp.urgente === true && fim.status === 'concluido' && !('urgente' in fim) && volta.status === 'imprimindo' && volta.urgente === true,
      { imp: [imp.status, imp.urgente], fim: [fim.status, fim.urgente], volta: [volta.status, volta.urgente] });
  });

  await tenta(['Tirar a urgência: só no ⋯ da ordem urgente que está na fila (e só com a fila pela data); ela volta para o lugar da data dela (a posição entre as vizinhas, para a aba antiga) e o aviso diz o lugar',
    'Tirar a urgência: o Desfazer volta a urgência e a posição (o banco fica igual ao de antes)'], async () => {
    await fixa40(); opFrente('g-d2'); await pausa(150); await assenta35(); limparAvisos();
    opMais('g-d2', 'linha'); const p1 = pergunta33() || { botoes: [] }; fechar35();
    opMais('g-d1', 'linha'); const p2 = pergunta33() || { botoes: [] }; fechar35();
    opMais('g-d2', 'fila'); const p4 = pergunta33() || { botoes: [] }; fechar35();
    await liga40(false); opMais('g-d2', 'linha'); const p3 = pergunta33() || { botoes: [] }; fechar35(); await liga40(true);
    const antes = bancoTexto();
    opMais('g-d2', 'linha'); resposta33('Tirar a urgência'); await pausa(150); await assenta35();
    const o = noBanco('ordens', 'g-d2') || {}, f = fila40().join(), av = avisos32().find(t => /^Sem urgência/.test(t)) || '';
    // (o aviso curto desde as correções da revisão: "Sem urgência: ..., em 3º lugar.")
    ok('Tirar a urgência: só no ⋯ da ordem urgente que está na fila (e só com a fila pela data); ela volta para o lugar da data dela (a posição entre as vizinhas, para a aba antiga) e o aviso diz o lugar',
      p1.botoes.includes('Tirar a urgência') && p4.botoes.includes('Tirar a urgência') && !p2.botoes.includes('Tirar a urgência') && !p3.botoes.includes('Tirar a urgência') && !('urgente' in o) &&
      f === 'g-atr,g-d1,g-d2,g-s1,g-s2' && o.ordem === 11 && /^Sem urgência: 1× Vaso 26, em 3º lugar\./.test(av), { p1: p1.botoes, p2: p2.botoes, p3: p3.botoes, p4: p4.botoes, o, f, av });
    desfazer33(); await pausa(200); await assenta35();
    ok('Tirar a urgência: o Desfazer volta a urgência e a posição (o banco fica igual ao de antes)', bancoTexto() === antes && fila40()[0] === 'g-d2', fila40());
  });

  await tenta(['Setas: só trocam ordens da mesma faixa (o mesmo dia de entrega, as urgentes entre elas, as sem data entre elas); com a vizinha de outra data nada é gravado',
    'Setas: na linha, a seta com a vizinha de outra data fica apagada e explica (no texto ao parar o mouse e no aviso ao tocar), sem mudar nada; a seta com a vizinha do mesmo dia troca; no ⋯, só as que trocam, com a dica; desligada a fila pela data, as setas de sempre'], async () => {
    await fixa40(); ord40('g-d1b', 'v26-b', 20, { prazo: dia40(1) }); await pausa(120); await assenta35();
    const f0 = fila40().join();
    const m1 = moverOrdem(byId('ordens', 'g-d1b'), -1); novoGrupo(); await pausa(120); await assenta35();
    const f1 = fila40().join(), b1 = bancoTexto(), s1 = seqGrupo;
    const m2 = moverOrdem(byId('ordens', 'g-d2'), -1); await pausa(120); await assenta35();
    const nada = bancoTexto() === b1 && seqGrupo === s1 && fila40().join() === f1;
    const m3 = moverOrdem(byId('ordens', 'g-s2'), -1); novoGrupo(); await pausa(120); await assenta35();
    const f3 = fila40().join();
    opFrente('g-s1'); await pausa(120); await assenta35(); opFrente('g-d2'); await pausa(120); await assenta35(); limparAvisos();
    const m4 = moverOrdem(byId('ordens', 'g-s1'), -1); novoGrupo(); await pausa(120); await assenta35();
    const f4 = fila40().join();
    ok('Setas: só trocam ordens da mesma faixa (o mesmo dia de entrega, as urgentes entre elas, as sem data entre elas); com a vizinha de outra data nada é gravado',
      f0 === 'g-atr,g-d1,g-d1b,g-d2,g-s1,g-s2' && m1 === true && f1 === 'g-atr,g-d1b,g-d1,g-d2,g-s1,g-s2' && m2 === false && nada && m3 === true && f3 === 'g-atr,g-d1b,g-d1,g-d2,g-s2,g-s1' &&
      m4 === true && f4.startsWith('g-s1,g-d2,'), { f0, m1, f1, m2, nada, m3, f3, m4, f4 });
    // na tela
    await fixa40(); ord40('g-d1b', 'v26-b', 20, { prazo: dia40(1) }); await pausa(120); await assenta35();
    await tela35('producao'); limparAvisos();
    const seta = (id, dir) => $(`#op-fila tr[data-ordem="${id}"] button[data-mover="${dir}"]`);
    // a dica da seta apagada: a de subir manda passar na frente, a de descer diz como ir para trás (desde as correções da revisão)
    const est = b => (!b ? 'sem' : b.disabled ? 'off' : b.classList.contains('fora') && b.getAttribute('aria-disabled') === 'true' && b.title === (b.dataset.mover === '-1' ? DICA40 : DESCER40) ? 'dica' : b.classList.contains('fora') ? 'fora?' : 'troca');
    const r = { atr: [est(seta('g-atr', -1)), est(seta('g-atr', 1))], d1: [est(seta('g-d1', -1)), est(seta('g-d1', 1))], d1b: [est(seta('g-d1b', -1)), est(seta('g-d1b', 1))], s2: [est(seta('g-s2', -1)), est(seta('g-s2', 1))] };
    const b0 = bancoTexto();
    seta('g-d2', -1).click(); await pausa(150); await assenta35();
    r.dicaAoTocar = avisos32().some(t => t.startsWith(DICA40)) && bancoTexto() === b0 && fila40().join() === 'g-atr,g-d1,g-d1b,g-d2,g-s1,g-s2';
    limparAvisos();
    seta('g-d1b', -1).click(); await pausa(150); await assenta35();
    r.troca = fila40().join() === 'g-atr,g-d1b,g-d1,g-d2,g-s1,g-s2';
    opMais('g-d2', 'linha'); const p1 = pergunta33() || { botoes: [], texto: '' }; fechar35();
    opMais('g-d1', 'linha'); const p2 = pergunta33() || { botoes: [], texto: '' }; fechar35();
    // (a g-d1, depois da troca, só tem a seta de descer apagada: a dica dela é a de ir para trás)
    r.mais = { d2: p1.botoes.filter(b => /posição/.test(b)), d2dica: p1.texto.includes(DICA40), d1: p2.botoes.filter(b => /posição/.test(b)), d1dica: p2.texto.includes(DESCER40) };
    await liga40(false); await tela35('producao');
    r.desligada = [est(seta('g-d2', -1)), est(seta('g-d2', 1)), $$('#main .op-ic.fora').length];
    opMais('g-d2', 'linha'); const p3 = pergunta33() || { botoes: [], texto: '' }; fechar35();
    r.desligadaMais = p3.botoes.filter(b => /posição|frente/.test(b)).join('|') + (p3.texto.includes(DICA40) ? ' (dica)' : '');
    await liga40(true);
    ok('Setas: na linha, a seta com a vizinha de outra data fica apagada e explica (no texto ao parar o mouse e no aviso ao tocar), sem mudar nada; a seta com a vizinha do mesmo dia troca; no ⋯, só as que trocam, com a dica; desligada a fila pela data, as setas de sempre',
      r.atr.join() === 'off,dica' && r.d1.join() === 'dica,troca' && r.d1b.join() === 'troca,dica' && r.s2.join() === 'troca,off' && r.dicaAoTocar && r.troca &&
      !r.mais.d2.length && r.mais.d2dica && r.mais.d1.join() === 'Subir uma posição' && r.mais.d1dica && r.desligada.join() === 'troca,troca,0' && r.desligadaMais === 'Passar na frente|Subir uma posição|Descer uma posição', r);
  });

  await tenta(['Volta urgente: com a fila pela data, a ordem que já tinha começado e volta para a fila fica urgente (continua perto da frente, como sempre ficou): Falhou com "Voltar para a fila" e o "Voltar para a fila" da que imprime, e o Desfazer deles tira a urgência que puseram'], async () => {
    const r = {};
    await fixa40(); await tela35('producao'); limparAvisos();
    opFalhou('g-imp'); chip33('Entupimento'); opSaidaFalha('fila'); await pausa(200); await assenta35();
    r.falhou = [(noBanco('ordens', 'g-imp') || {}).status, (noBanco('ordens', 'g-imp') || {}).urgente, fila40()[0]].join();
    desfazer33(); await pausa(250); await assenta35();
    r.falhouDesfeito = [(noBanco('ordens', 'g-imp') || {}).status, 'urgente' in (noBanco('ordens', 'g-imp') || {})].join();
    await fixa40(); limparAvisos();
    opVoltarFila('g-imp'); await pausa(200); await assenta35();
    r.voltar = [(noBanco('ordens', 'g-imp') || {}).status, (noBanco('ordens', 'g-imp') || {}).urgente, fila40()[0]].join();
    desfazer33(); await pausa(250); await assenta35();
    r.voltarDesfeito = [(noBanco('ordens', 'g-imp') || {}).status, 'urgente' in (noBanco('ordens', 'g-imp') || {})].join();
    ok('Volta urgente: com a fila pela data, a ordem que já tinha começado e volta para a fila fica urgente (continua perto da frente, como sempre ficou): Falhou com "Voltar para a fila" e o "Voltar para a fila" da que imprime, e o Desfazer deles tira a urgência que puseram',
      r.falhou === 'fila,true,g-imp' && r.falhouDesfeito === 'imprimindo,false' && r.voltar === 'fila,true,g-imp' && r.voltarDesfeito === 'imprimindo,false', r);
  });

  await tenta(['Volta urgente: também o "Voltar para a fila" e o "Peças estragaram" da que está em acabamento, o resto do "Uma parte" que volta para a fila e o Reabrir para a fila; o Falhou "Imprimir de novo agora" não põe urgência, o Uma parte que continua imprimindo leva a marca que a ordem tinha e, com a fila pela data desligada, nada fica urgente'], async () => {
    const r = {}, st = id => { const o = noBanco('ordens', id) || {}; return [o.status, o.urgente === true].join(); };
    const impressa = (id, produtoId, status, extra = {}) => ord40(id, produtoId, 30, { status, inicio: ha(200), fimImpressao: hoje(), fimImpressaoEm: ha(60), passouAcabamento: status !== 'concluido' || !!extra.passou,
      consumo: [{ filamentoId: 'v26-f', g: 10 }], insumosUsados: [], horasTotal: 1, custoUnit: 1, ...(status === 'concluido' ? { fim: hoje(), fimEm: ha(50) } : {}), ...extra });
    await limpar40();
    impressa('v-ac1', 'v26-k', 'acabamento'); impressa('v-ac2', 'v26-k', 'acabamento'); impressa('v-feita', 'v26-a', 'concluido', { passouAcabamento: false });
    ord40('v-p1', 'v26-a', 31, { qtd: 4, status: 'imprimindo', inicio: ha(30) }); ord40('v-s', 'v26-b', 40); ord40('v-d', 'v26-b', 41, { prazo: dia40(1) });
    await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opVoltarFila('v-ac1'); await pausa(150); await assenta35(); r.acabVoltar = st('v-ac1');
    opRefazer('v-ac2'); await pausa(150); await assenta35(); r.estragaram = st('v-ac2');
    opReabrir('v-feita'); resposta33('Voltar para a fila'); await pausa(150); await assenta35(); r.reabrir = st('v-feita');
    opUmaParte('v-p1'); campo37('boas', 1); opParteResto($$('#op-parte-resto .op-chip').find(b => b.dataset.v === 'fila')); await enviar37();
    r.parteFila = st('v-p1') + ',' + (noBanco('ordens', 'v-p1') || {}).qtd;
    // a que continua imprimindo: urgente continua urgente; sem marca continua sem
    ord40('v-p2', 'v26-a', 32, { qtd: 4, status: 'imprimindo', inicio: ha(20), urgente: true }); ord40('v-p3', 'v26-a', 33, { qtd: 4, status: 'imprimindo', inicio: ha(20) });
    await pausa(150); await assenta35(); limparAvisos();
    opUmaParte('v-p2'); campo37('boas', 1); await enviar37(); r.parteContinuaUrgente = st('v-p2');
    opUmaParte('v-p3'); campo37('boas', 1); await enviar37(); r.parteContinua = st('v-p3');
    // Falhou "Imprimir de novo agora": continua imprimindo, sem urgência
    ord40('v-p4', 'v26-a', 34, { status: 'imprimindo', inicio: ha(20) }); await pausa(120); await assenta35(); limparAvisos();
    opFalhou('v-p4'); chip33('Descolou da mesa'); $('#modal form').requestSubmit(); await pausa(200); await assenta35(); r.denovo = st('v-p4');
    // desligada: o "Voltar para a fila" não põe urgência
    await liga40(false);
    ord40('v-p5', 'v26-a', 35, { status: 'imprimindo', inicio: ha(20) }); await pausa(120); await assenta35(); limparAvisos();
    opVoltarFila('v-p5'); await pausa(150); await assenta35(); r.desligada = st('v-p5');
    await liga40(true);
    ok('Volta urgente: também o "Voltar para a fila" e o "Peças estragaram" da que está em acabamento, o resto do "Uma parte" que volta para a fila e o Reabrir para a fila; o Falhou "Imprimir de novo agora" não põe urgência, o Uma parte que continua imprimindo leva a marca que a ordem tinha e, com a fila pela data desligada, nada fica urgente',
      r.acabVoltar === 'fila,true' && r.estragaram === 'fila,true' && r.reabrir === 'fila,true' && r.parteFila === 'fila,true,3' && r.parteContinuaUrgente === 'imprimindo,true' &&
      r.parteContinua === 'imprimindo,false' && r.denovo === 'imprimindo,false' && r.desligada === 'fila,false', r);
  });

  await tenta(['Ordem nova: com a fila pela data, entra com a posição no lugar da data dela (entre as vizinhas, número quebrado se precisar): a do mesmo dia depois das que já estavam, a de entrega mais cedo de todas na frente e a sem data no fim; a aba antiga, que só olha a posição, vê a mesma fila',
    'Ordem nova: quando a fila de antes não está na ordem da data, a nova ainda fica no lugar certo pela data; desligada a fila pela data, ela entra no fim, como antes'], async () => {
    await limpar40();
    ord40('n-atr', 'v26-a', 10, { prazo: dia40(-1) }); ord40('n-d1', 'v26-a', 20, { prazo: dia40(1) }); ord40('n-d3', 'v26-a', 30, { prazo: dia40(3) }); ord40('n-s1', 'v26-b', 40); ord40('n-s2', 'v26-b', 50);
    await pausa(120); await assenta35();
    const a = novaOrdem({ produtoId: 'v26-b', qtd: 1, prazo: dia40(2) }); novoGrupo();
    const b = novaOrdem({ produtoId: 'v26-b', qtd: 2, prazo: dia40(1) }); novoGrupo();
    const c = novaOrdem({ produtoId: 'v26-b', qtd: 3 }); novoGrupo();
    const d = novaOrdem({ produtoId: 'v26-b', qtd: 4, prazo: dia40(-5) }); novoGrupo();
    await pausa(150); await assenta35();
    const pos = id => (noBanco('ordens', id) || {}).ordem, f = fila40().join(), esperado = [d.id, 'n-atr', 'n-d1', b.id, a.id, 'n-d3', 'n-s1', 'n-s2', c.id].join();
    ok('Ordem nova: com a fila pela data, entra com a posição no lugar da data dela (entre as vizinhas, número quebrado se precisar): a do mesmo dia depois das que já estavam, a de entrega mais cedo de todas na frente e a sem data no fim; a aba antiga, que só olha a posição, vê a mesma fila',
      f === esperado && velha40().join() === esperado && pos(a.id) === 25 && pos(b.id) === 22.5 && pos(d.id) === 9 && pos(c.id) > 1e12, { f, esperado, velha: velha40(), pos: [pos(a.id), pos(b.id), pos(c.id), pos(d.id)] });
    await limpar40();
    ord40('m-d1', 'v26-a', 50, { prazo: dia40(1) }); ord40('m-d3', 'v26-a', 10, { prazo: dia40(3) }); ord40('m-s', 'v26-b', 30);
    await pausa(120); await assenta35();
    const e = novaOrdem({ produtoId: 'v26-b', qtd: 1, prazo: dia40(2) }); novoGrupo();
    const g = novaOrdem({ produtoId: 'v26-b', qtd: 2, prazo: dia40(1) }); novoGrupo();
    await pausa(120); await assenta35();
    const fm = fila40().join();
    await liga40(false);
    const h = novaOrdem({ produtoId: 'v26-b', qtd: 3, prazo: dia40(-3) }); novoGrupo(); await pausa(120); await assenta35();
    const fd = fila40(), ph = pos(h.id);
    await liga40(true);
    ok('Ordem nova: quando a fila de antes não está na ordem da data, a nova ainda fica no lugar certo pela data; desligada a fila pela data, ela entra no fim, como antes',
      fm === ['m-d1', g.id, e.id, 'm-d3', 'm-s'].join() && pos(e.id) === 51 && pos(g.id) === 50.5 && fd[fd.length - 1] === h.id && ph > 1e12 && fila40()[0] === h.id, { fm, pos: [pos(e.id), pos(g.id), ph], fd });
  });

  await tenta(['Previsão: com 1, 2 e 3 impressoras, "Fica pronta" e o lugar na fila de uma ordem nova (previsaoOrdemNova) são os da fila com ela criada no lugar da data, contando as impressoras 24 horas por dia; passando na frente, a 1ª'], async () => {
    const r = {};
    for (const n of [1, 2, 3]) {
      await limpar40(); S.config.impressoras = n; saveMeta('config'); novoGrupo();
      ord40('p-imp', 'v26-c', 1, { status: 'imprimindo', inicio: ha(30) });
      ord40('p-atr', 'v26-a', 10, { prazo: dia40(-1) }); ord40('p-d1', 'v26-a', 11, { prazo: dia40(1) }); ord40('p-d4', 'v26-c', 12, { prazo: dia40(4) }); ord40('p-s', 'v26-a', 13);
      await pausa(150); await assenta35();
      const T = Date.now(), prev = previsaoOrdemNova(2, false, dia40(2)), frente = previsaoOrdemNova(2, true, '');
      const o = novaOrdem({ produtoId: 'v26-a', qtd: 1, prazo: dia40(2) }); novoGrupo(); await pausa(120); await assenta35();
      const fila = filaProducao(), i = fila.filter(x => x.o.status === 'fila').findIndex(x => x.o.id === o.id), x = fila.find(y => y.o.id === o.id);
      r[n] = { lugar: prev.lugar, naFila: i + 1, dif: Math.round(Math.abs(prev.fim - +x.fim) / 1000), horas: Math.round((prev.fim - T) / 36e5 * 100) / 100, frente: frente.lugar, antes: prev.antes.map(y => y.id).join() };
    }
    S.config.impressoras = 1; saveMeta('config'); novoGrupo(); await pausa(100); await assenta35();
    // à mão: a Lua (3 h) termina em 2,5 h; com 1 impressora a nova (2 h) vem depois da atrasada e da de amanhã: 2,5 + 2 + 2 + 2 = 8,5 h; com 2,
    // a 2ª pega a atrasada e a de amanhã (0 a 4 h) e a nova vai para a 1ª, livre em 2,5 h: 4,5 h; com 3, a 2ª e a 3ª pegam as duas e a nova
    // vai para a 2ª (livre em 2 h, empate com a 3ª: a de número menor): 4 h
    ok('Previsão: com 1, 2 e 3 impressoras, "Fica pronta" e o lugar na fila de uma ordem nova (previsaoOrdemNova) são os da fila com ela criada no lugar da data, contando as impressoras 24 horas por dia; passando na frente, a 1ª',
      [1, 2, 3].every(n => r[n].lugar === 3 && r[n].naFila === 3 && r[n].dif < 5 && r[n].frente === 1 && r[n].antes === 'p-imp,p-atr,p-d1') && Math.abs(r[1].horas - 8.5) < 0.02 && Math.abs(r[2].horas - 4.5) < 0.02 && Math.abs(r[3].horas - 4) < 0.02, r);
  });

  await tenta(['Nova ordem: a janela mostra o lugar pela data ("2ª (pela entrega)"), "Fica pronta" nesse lugar e o material só das ordens da frente ("as da frente usam"); o aviso depois de salvar diz o lugar de verdade; desligada a fila pela data, a conta de sempre (no fim, contando a fila inteira)'], async () => {
    await limpar40();
    ord40('q-d1', 'v26-m', 10, { prazo: dia40(1) }); ord40('q-s1', 'v26-m', 11); ord40('q-s2', 'v26-m', 12);
    await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    const abre = () => { opNovaOrdem('v26-m2'); campo37('prazo', dia40(2)); return txt35($('#preview')); };
    const prev = abre(), p = previsaoOrdemNova(1, false, dia40(2));
    await enviar37();
    const av = avisos32().find(t => /^Ordem criada/.test(t)) || '', nova = S.ordens.find(o => o.produtoId === 'v26-m2');
    const lugar = nova ? fila40().indexOf(nova.id) + 1 : 0;
    if (nova) { rm('ordens', nova.id); novoGrupo(); await pausa(120); await assenta35(); }
    await liga40(false); limparAvisos();
    const prevD = abre(); fechar35();
    await liga40(true);
    ok('Nova ordem: a janela mostra o lugar pela data ("2ª (pela entrega)"), "Fica pronta" nesse lugar e o material só das ordens da frente ("as da frente usam"); o aviso depois de salvar diz o lugar de verdade; desligada a fila pela data, a conta de sempre (no fim, contando a fila inteira)',
      prev.includes('Lugar na fila2ª (pela entrega)') && (prev.includes('Fica pronta' + opQuandoHora(p.fim)) || prev.includes('Fica pronta' + opQuandoHora(p.fim - 60000))) && /PLA Pouco 26\s*30 g.*as da frente usam 60 g/.test(prev) && !/falta/.test(prev) && lugar === 2 &&
      /^Ordem criada pela data: 2º lugar na fila\./.test(av) && prevD.includes('Lugar na fila4ª') && /a fila usa 180 g/.test(prevD) && /falta 30 g/.test(prevD), { prev, av, lugar, prevD });
  });

  await tenta(['Produzir: a janela pergunta "Entregar até" (Hoje, +3 dias, +7 dias e Sem data, como a Nova ordem), mostra o prazo combinado no orçamento só como lembrete (nenhuma data tirada do texto) e grava o dia escolhido no prazo de cada ordem, com o código fixo de sempre; nada é criado antes de confirmar',
    'Produzir: a prévia e o aviso dizem onde as ordens entram na fila (pela data de entrega, no lugar da data; sem data, no fim)'], async () => {
    await limpar40();
    ord40('o-atr', 'v26-a', 10, { prazo: dia40(-1) }); ord40('o-d5', 'v26-a', 11, { prazo: dia40(5) }); ord40('o-s', 'v26-a', 12);
    const orc = (id, numero, itens) => put('orcamentos', { id, numero, data: hoje(), validade: dia40(7), clienteId: 'v26-cli', clienteNome: '', prazo: '5 dias úteis após a aprovação', pagamento: 'Pix', status: 'aprovado',
      desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false, itens });
    orc('v26-orc', 26, [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 2, precoUnit: 30 }, { produtoId: '', descricao: 'Modelagem', qtd: 1, precoUnit: 50 }, { produtoId: 'v26-b', descricao: 'Chaveiro 26', qtd: 5, precoUnit: 10 }]);
    orc('v26-orc2', 27, [{ produtoId: 'v26-c', descricao: 'Lua 26', qtd: 1, precoUnit: 90 }]);
    await pausa(150); await assenta35(); await tela35('orcamentos'); limparAvisos();
    comProduzirOrcamento('v26-orc');
    const f = $('#modal.open form'), titulo = txt35($('#modal.open h3')), lista = txt35($('.com-prod-itens', f)), lembrete = txt35($('.com-prod-lembrete', f));
    const chips = $$('#com-prod-prazos .op-chip', f).map(b => b.textContent), c0 = campoDoForm(f, 'prazo'), prazo0 = c0.value, tipo = c0.type, salvar = txt35($('button[type=submit]', f));
    $$('#com-prod-prazos .op-chip', f).find(b => b.dataset.dias === '3').click();
    const prazo3 = campoDoForm(f, 'prazo').value, aceso = !!$('#com-prod-prazos .op-chip.on[data-dias="3"]', f), prev3 = txt35($('#preview', f)), nada = !S.ordens.some(o => o.orcamentoId === 'v26-orc');
    f.requestSubmit(); await pausa(150); await assenta35();
    const o0 = noBanco('ordens', 'orc-v26-orc-0') || {}, o1 = noBanco('ordens', 'orc-v26-orc-1') || {}, feito = noBanco('orcamentos', 'v26-orc') || {}, av = avisos32().find(t => /ordens criadas/.test(t)) || '';
    ok('Produzir: a janela pergunta "Entregar até" (Hoje, +3 dias, +7 dias e Sem data, como a Nova ordem), mostra o prazo combinado no orçamento só como lembrete (nenhuma data tirada do texto) e grava o dia escolhido no prazo de cada ordem, com o código fixo de sempre; nada é criado antes de confirmar',
      titulo === 'Produzir o orçamento nº 26' && /2× Vaso 26/.test(lista) && /5× Chaveiro 26/.test(lista) && !/Modelagem/.test(lista) && /5 dias úteis após a aprovação/.test(lembrete) && chips.join('|') === 'Hoje|+3 dias|+7 dias|Sem data' &&
      tipo === 'date' && prazo0 === '' && salvar === 'Criar 2 ordens' && prazo3 === dia40(3) && aceso && nada && o0.prazo === dia40(3) && o1.prazo === dia40(3) && o0.produtoId === 'v26-a' && o1.produtoId === 'v26-b' &&
      o0.orcamentoId === 'v26-orc' && o0.obs === 'Orçamento nº 26' && feito.ordensGeradas === true, { titulo, lista, lembrete, chips, prazo0, tipo, salvar, prazo3, aceso, nada, o0, o1, feito: feito.ordensGeradas });
    const f1 = fila40().join();
    limparAvisos();
    comProduzirOrcamento('v26-orc2');
    const g = $('#modal.open form');
    $$('#com-prod-prazos .op-chip', g).find(b => b.dataset.dias === '-1').click();
    const prevSem = txt35($('#preview', g)), semAceso = !!$('#com-prod-prazos .op-chip.on[data-dias="-1"]', g);
    g.requestSubmit(); await pausa(150); await assenta35();
    const o2 = noBanco('ordens', 'orc-v26-orc2-0') || {}, av2 = avisos32().find(t => /ordem criada/.test(t)) || '';
    ok('Produzir: a prévia e o aviso dizem onde as ordens entram na fila (pela data de entrega, no lugar da data; sem data, no fim)',
      /Pela data de entrega, elas entram a partir do 2º lugar na fila\./.test(prev3) && f1 === 'o-atr,orc-v26-orc-0,orc-v26-orc-1,o-d5,o-s' && /^2 ordens criadas: entraram em 2º e 3º lugar na fila\./.test(av) &&
      semAceso && /Sem data, ela entra no fim da fila\./.test(prevSem) && o2.prazo === '' && fila40().pop() === 'orc-v26-orc2-0' && /^1 ordem criada: entrou no fim da fila\./.test(av2), { prev3, f1, av, prevSem, semAceso, o2: o2.prazo, av2 });
  });

  await tenta(['Produzir: com o orçamento produzido no outro aparelho enquanto a janela estava aberta (este ainda sem saber, ou já sabendo), nada entra em dobro: o código fixo e a marca do orçamento seguram, e o aviso explica'], async () => {
    await limpar40();
    const orc = (id, numero) => put('orcamentos', { id, numero, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false,
      itens: [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 3, precoUnit: 30 }] });
    orc('v26-orc3', 28); orc('v26-orc4', 29);
    await pausa(150); await assenta35(); limparAvisos();
    let n40 = 2600;
    const doOutro = id => { const l = DBDemo._ler().linhas['orcamentos/' + id]; outroPC([{ n: ++n40, ops: [{ c: 'ordens', i: 'orc-' + id + '-0', t: 'novo', d: { produtoId: 'v26-a', qtd: 3, status: 'fila', data: hoje(), prazo: dia40(4), clienteId: '', obs: 'Orçamento', criadoEm: agoraISO(), ordem: 1, orcamentoId: id } },
      { c: 'orcamentos', i: id, t: 'mudar', se: l.v, p: [{ s: { ordensGeradas: true } }] }] }]); };
    // 1: este aparelho ainda não sabe (a gravação daqui volta recusada)
    comProduzirOrcamento('v26-orc3');
    $$('#com-prod-prazos .op-chip').find(b => b.dataset.dias === '0').click();
    doOutro('v26-orc3');
    $('#modal.open form').requestSubmit(); await pausa(500); await assenta35(); await pausa(300);
    const n3 = linhas32(d => d.orcamentoId === 'v26-orc3').length, prazo3 = (noBanco('ordens', 'orc-v26-orc3-0') || {}).prazo, av3 = avisos32().filter(t => /Outro aparelho|já/.test(t));
    // 2: já chegou (a janela confere ao salvar)
    limparAvisos();
    comProduzirOrcamento('v26-orc4');
    doOutro('v26-orc4'); chegar35b('ordens', 'orc-v26-orc4-0'); chegar35b('orcamentos', 'v26-orc4');
    $('#modal.open form').requestSubmit(); await pausa(300); await assenta35();
    // (desde as correções da revisão o aviso diz a data de entrega que ficou valendo, a do outro aparelho)
    const n4 = linhas32(d => d.orcamentoId === 'v26-orc4').length, av4 = avisos32().find(t => /já foram criadas em outro aparelho, com entrega .*\. Nada foi criado em dobro/.test(t)) || '';
    ok('Produzir: com o orçamento produzido no outro aparelho enquanto a janela estava aberta (este ainda sem saber, ou já sabendo), nada entra em dobro: o código fixo e a marca do orçamento seguram, e o aviso explica',
      n3 === 1 && prazo3 === dia40(4) && av3.length >= 1 && n4 === 1 && !!av4 && !$('#modal.open'), { n3, prazo3, av3, n4, av4 });
  });

  // (desde as correções da revisão a faixa aparece desde o primeiro uso, e não só quando a fila pela data deixa a fila diferente da posição: a própria
  // versão 26 grava a ordem nova no lugar da data, e com isso a faixa quase nunca aparecia, nem com os dados de verdade)
  await tenta(['Aviso de uma vez: no primeiro uso com a fila pela data, a faixa curta aparece na Produção e no Painel, com "Entendi"; depois de "Entendi" ela não volta (fica guardado neste aparelho)',
    'Aviso de uma vez: aparece desde o primeiro uso (com a fila vazia, só com ordens sem data ou com as posições já na ordem das datas), e não com a fila pela data desligada'], async () => {
    await limpar40();
    opFilaAvisoVisto = false;
    try { localStorage.removeItem('nexos-fila-entrega'); } catch (e) { /* sem armazenamento */ }
    await tela35('producao'); const vazia = !!$('#op-fila-nova');
    ord40('b-s', 'v26-a', 10); ord40('b-s2', 'v26-a', 11); await pausa(120); await assenta35();
    await tela35('producao'); const semData = !!$('#op-fila-nova');
    ord40('b-d0', 'v26-a', 5, { prazo: dia40(1) }); await pausa(120); await assenta35();
    await tela35('producao'); const emOrdem = !!$('#op-fila-nova');
    await liga40(false); ord40('b-d', 'v26-a', 12, { prazo: dia40(1) }); await pausa(120); await assenta35();
    await tela35('producao'); const desligada = !$('#op-fila-nova');
    await liga40(true); await tela35('producao');
    const prod = txt35($('#op-fila-nova')), antesDoBloco = !!$('#op-fila-nova') && !!$('#op-agora') && !!($('#op-fila-nova').compareDocumentPosition($('#op-agora')) & Node.DOCUMENT_POSITION_FOLLOWING);
    await tela35('painel'); const painel = !!$('#main #op-fila-nova');
    const bt = $$('#op-fila-nova button').find(b => b.textContent.trim() === 'Entendi');
    if (bt) bt.click();
    await pausa(150);
    let guardado = null; try { guardado = localStorage.getItem('nexos-fila-entrega'); } catch (e) { /* sem armazenamento */ }
    const sumiu = !$('#op-fila-nova');
    await tela35('producao'); const naoVolta = !$('#op-fila-nova');
    ok('Aviso de uma vez: no primeiro uso com a fila pela data, a faixa curta aparece na Produção e no Painel, com "Entendi"; depois de "Entendi" ela não volta (fica guardado neste aparelho)',
      /^A fila agora segue a data de entrega: a entrega mais cedo imprime primeiro e as ordens sem data ficam no fim\. Para furar a fila, use Passar na frente\. Dá para desligar em Configuração\.\s*Entendi$/.test(prod) &&
      antesDoBloco && painel && !!bt && guardado === '1' && sumiu && naoVolta, { prod, antesDoBloco, painel, bt: !!bt, guardado, sumiu, naoVolta });
    // (com os mesmos dados, ligada de novo, ela aparece: prod)
    ok('Aviso de uma vez: aparece desde o primeiro uso (com a fila vazia, só com ordens sem data ou com as posições já na ordem das datas), e não com a fila pela data desligada', vazia && semData && emOrdem && desligada && !!prod,
      { vazia, semData, emOrdem, desligada, apareceLigada: !!prod });
  });

  // 40b. versão 26, correções da revisão (cada verificação falha com o código de antes delas): o Produzir cria só o que a janela mostra e diz a
  // data que valeu quando o outro aparelho produziu antes, e a prévia dele diz quando as ordens ficam prontas; Tirar a urgência com a fila pela
  // data desligada só tira a marca e, ligada, deixa a ordem no lugar do dia dela pela posição que ela já tinha; a ordem que volta urgente fica na
  // frente das que não são urgentes também para a aba antiga; as setas com posições iguais trocam só com a vizinha; a primeira da fila pode ficar
  // urgente; a dica de cada seta serve para ela e não empilha; os avisos dizem a urgência; ligar de novo a fila pela data avisa as urgentes; e a
  // faixa de uma vez não depende das ordens (o "Entendi" espera 1 s como os outros botões). O "outro aparelho" grava direto no banco local.
  let n40b = 2700;
  const doOutro40b = (ops, chega = true) => { outroPC([{ n: ++n40b, ops }]); if (chega) ops.forEach(op => chegar35b(op.c, op.i)); };
  const orc40b = (id, numero, itens) => put('orcamentos', { id, numero, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Mateus', prazo: '', pagamento: '', status: 'aprovado',
    desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false, itens });
  const impressa40b = (id, produtoId, status, extra = {}) => ord40(id, produtoId, 30, { status, inicio: ha(200), fimImpressao: hoje(), fimImpressaoEm: ha(60), passouAcabamento: status !== 'concluido' || !!extra.passou,
    consumo: [{ filamentoId: 'v26-f', g: 10 }], insumosUsados: [], horasTotal: 1, custoUnit: 1, ...(status === 'concluido' ? { fim: hoje(), fimEm: ha(50) } : {}), ...extra });

  await tenta(['Produzir (correção): só cria o que a janela mostra: com os itens mudados no outro aparelho com ela aberta (a mudança já chegou), nada entra e o aviso explica; com a situação mudada para Recusado, também',
    'Produzir (correção): a prévia conta as ordens que a janela mostra, mesmo depois de o outro aparelho mudar o orçamento com ela aberta'], async () => {
    await limpar40();
    orc40b('b-orc1', 2641, [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 5, precoUnit: 30 }, { produtoId: 'v26-b', descricao: 'Chaveiro 26', qtd: 10, precoUnit: 10 }]);
    orc40b('b-orc2', 2642, [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 2, precoUnit: 30 }]);
    await pausa(150); await assenta35(); limparAvisos();
    comProduzirOrcamento('b-orc1');
    const lista = txt35($('#modal.open .com-prod-itens')), salvar = txt35($('#modal.open button[type=submit]'));
    let l = DBDemo._ler().linhas['orcamentos/b-orc1'];
    doOutro40b([{ c: 'orcamentos', i: 'b-orc1', t: 'mudar', se: l.v, p: [{ s: { itens: [{ produtoId: 'v26-c', descricao: 'Lua 26', qtd: 2, precoUnit: 90 }] } }] }]);
    await pausa(100);
    campo37('prazo', dia40(3));
    const prev = txt35($('#modal.open #preview')), aindaMostra = txt35($('#modal.open .com-prod-itens'));
    $('#modal.open form').requestSubmit(); await pausa(250); await assenta35();
    const n1 = linhas32(d => d.orcamentoId === 'b-orc1').length, g1 = (noBanco('orcamentos', 'b-orc1') || {}).ordensGeradas === true, av1 = avisos32().find(t => /orçamento nº 2641/.test(t)) || '', fechou1 = !$('#modal.open');
    limparAvisos();
    comProduzirOrcamento('b-orc2');
    l = DBDemo._ler().linhas['orcamentos/b-orc2'];
    doOutro40b([{ c: 'orcamentos', i: 'b-orc2', t: 'mudar', se: l.v, p: [{ s: { status: 'recusado' } }] }]);
    await pausa(100);
    $('#modal.open form').requestSubmit(); await pausa(250); await assenta35();
    const n2 = linhas32(d => d.orcamentoId === 'b-orc2').length, g2 = (noBanco('orcamentos', 'b-orc2') || {}).ordensGeradas === true, av2 = avisos32().find(t => /orçamento nº 2642/.test(t)) || '';
    ok('Produzir (correção): só cria o que a janela mostra: com os itens mudados no outro aparelho com ela aberta (a mudança já chegou), nada entra e o aviso explica; com a situação mudada para Recusado, também',
      /5× Vaso 26/.test(lista) && /10× Chaveiro 26/.test(lista) && salvar === 'Criar 2 ordens' && aindaMostra === lista && n1 === 0 && !g1 && fechou1 &&
      /^Outro aparelho mudou os itens do orçamento nº 2641 com a janela aberta\. Nada foi criado: confira e produza de novo\./.test(av1) &&
      n2 === 0 && !g2 && /^Outro aparelho mudou a situação do orçamento nº 2642 para Recusado com a janela aberta\. Nada foi criado\./.test(av2), { lista, salvar, aindaMostra, n1, g1, fechou1, av1, n2, g2, av2 });
    ok('Produzir (correção): a prévia conta as ordens que a janela mostra, mesmo depois de o outro aparelho mudar o orçamento com ela aberta', /Ficam prontas/.test(prev) && /elas entram/.test(prev), prev);
  });

  await tenta(['Produzir (correção): quando o outro aparelho já produziu o orçamento com outra data de entrega, o aviso diz a data das ordens que ficaram (já chegadas na tela, ou recusadas pelo banco na hora de gravar) e nada entra em dobro; com a mesma data, o aviso de sempre'], async () => {
    await limpar40();
    ['b-orc3', 'b-orc4', 'b-orc5'].forEach((id, k) => orc40b(id, 2643 + k, [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 3, precoUnit: 30 }]));
    await pausa(150); await assenta35(); limparAvisos();
    const produziu = (id, prazo, chega) => {
      const l = DBDemo._ler().linhas['orcamentos/' + id];
      doOutro40b([{ c: 'ordens', i: 'orc-' + id + '-0', t: 'novo', d: { produtoId: 'v26-a', qtd: 3, status: 'fila', data: hoje(), prazo, clienteId: '', obs: 'Orçamento', criadoEm: agoraISO(), ordem: 1, orcamentoId: id } },
        { c: 'orcamentos', i: id, t: 'mudar', se: l.v, p: [{ s: { ordensGeradas: true } }] }], chega);
    };
    const chip = n => $$('#com-prod-prazos .op-chip').find(b => b.dataset.dias === String(n)).click();
    // 1: o banco recusa (este aparelho ainda não sabia): o outro escolheu +7 dias, este escolhe Hoje
    comProduzirOrcamento('b-orc3'); chip(0); produziu('b-orc3', dia40(7), false);
    $('#modal.open form').requestSubmit(); await pausa(500); await assenta35(); await pausa(300);
    const av1 = avisos32().filter(t => /orçamento|ordem de produção/.test(t)), n1 = linhas32(d => d.orcamentoId === 'b-orc3').length;
    // 2: já chegou (a janela confere ao salvar): o outro deixou sem data, este escolhe +3 dias
    limparAvisos();
    comProduzirOrcamento('b-orc4'); chip(3); produziu('b-orc4', '', true);
    $('#modal.open form').requestSubmit(); await pausa(300); await assenta35();
    const av2 = avisos32().filter(t => /orçamento/.test(t)), n2 = linhas32(d => d.orcamentoId === 'b-orc4').length;
    // 3: a mesma data nos dois
    limparAvisos();
    comProduzirOrcamento('b-orc5'); chip(7); produziu('b-orc5', dia40(7), true);
    $('#modal.open form').requestSubmit(); await pausa(300); await assenta35();
    const av3 = avisos32().filter(t => /orçamento/.test(t));
    const sete = 'em ' + dataCurta(dia40(7)), fim = ' Nada foi criado em dobro: para mudar, edite as ordens na Produção.';
    ok('Produzir (correção): quando o outro aparelho já produziu o orçamento com outra data de entrega, o aviso diz a data das ordens que ficaram (já chegadas na tela, ou recusadas pelo banco na hora de gravar) e nada entra em dobro; com a mesma data, o aviso de sempre',
      av1.length === 1 && av1[0].startsWith(`As ordens deste orçamento já foram criadas em outro aparelho, com entrega ${sete}.${fim}`) && n1 === 1 &&
      av2.length === 1 && av2[0].startsWith(`As ordens deste orçamento já foram criadas em outro aparelho, sem data de entrega.${fim}`) && n2 === 1 &&
      av3.length === 1 && av3[0].startsWith('As ordens deste orçamento já foram criadas em outro aparelho. Nada foi criado em dobro.'), { av1, n1, av2, n2, av3, sete });
  });

  await tenta(['Produzir (correção): a prévia diz quando as ordens ficam prontas pela fila (a mesma conta da Nova ordem, 24 horas por dia) e marca "passa do prazo" quando o dia escolhido não dá tempo ou já passou; com tempo, sem a marca'], async () => {
    await limpar40();
    ord40('u-imp', 'v26-c', 1, { status: 'imprimindo', inicio: ha(30) }); ord40('u-d1', 'v26-a', 10, { prazo: dia40(1) });
    orc40b('b-orc6', 2646, [{ produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 30, precoUnit: 30 }]);
    orc40b('b-orc7', 2647, [{ produtoId: 'v26-b', descricao: 'Chaveiro 26', qtd: 1, precoUnit: 10 }, { produtoId: 'v26-a', descricao: 'Vaso 26', qtd: 1, precoUnit: 30 }]);
    await pausa(150); await assenta35(); limparAvisos();
    comProduzirOrcamento('b-orc6');
    campo37('prazo', dia40(1)); const nao = txt35($('#modal.open #preview'));
    campo37('prazo', dia40(-30)); const passada = txt35($('#modal.open #preview'));
    campo37('prazo', dia40(30)); const folga = txt35($('#modal.open #preview'));
    $('#modal.open form').requestSubmit(); await pausa(250); await assenta35();
    const x = filaProducao().find(y => y.o.id === 'orc-b-orc6-0'), pronta = x ? [opQuandoHora(+x.fim), opQuandoHora(+x.fim - 60000)] : ['?'];
    comProduzirOrcamento('b-orc7'); campo37('prazo', dia40(3)); const duas = txt35($('#modal.open #preview')); fechar35();
    ok('Produzir (correção): a prévia diz quando as ordens ficam prontas pela fila (a mesma conta da Nova ordem, 24 horas por dia) e marca "passa do prazo" quando o dia escolhido não dá tempo ou já passou; com tempo, sem a marca',
      /Fica pronta.*· passa do prazo/.test(nao) && /Fica pronta.*· passa do prazo/.test(passada) && !/passa do prazo/.test(folga) && pronta.some(t => folga.includes('Fica pronta' + t)) && /Ficam prontas/.test(duas),
      { nao, passada, folga, pronta, duas });
  });

  await tenta(['Tirar a urgência (correção): com a fila pela data desligada (o ⋯ aberto quando ela foi desligada), só a marca sai: a posição e a fila de sempre não mudam'], async () => {
    await fixa40(); opFrente('g-s2'); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opMais('g-s2', 'linha');
    await liga40(false);
    const antes = (noBanco('ordens', 'g-s2') || {}).ordem, f0 = fila40().join();
    resposta33('Tirar a urgência'); await pausa(150); await assenta35();
    const o = noBanco('ordens', 'g-s2') || {}, f1 = fila40().join();
    await liga40(true);
    ok('Tirar a urgência (correção): com a fila pela data desligada (o ⋯ aberto quando ela foi desligada), só a marca sai: a posição e a fila de sempre não mudam',
      !('urgente' in o) && o.ordem === antes && f1 === f0 && f0.startsWith('g-s2,'), { antes, o: [o.ordem, o.urgente], f0, f1 });
  });

  await tenta(['Tirar a urgência (correção): a ordem que voltou da impressora continua a primeira do dia dela (e a das sem data, a primeira das sem data): a posição arrumada fica e a aba antiga vê o mesmo lugar; a de entrega mais cedo que entrou enquanto ela era urgente continua na frente dela'], async () => {
    await limpar40();
    ord40('r-imp', 'v26-a', 100, { status: 'imprimindo', inicio: ha(30), prazo: dia40(2) });
    ord40('r-a', 'v26-b', 101, { prazo: dia40(2) }); ord40('r-b', 'v26-b', 102, { prazo: dia40(2) }); ord40('r-c', 'v26-b', 103, { prazo: dia40(5) });
    await pausa(150); await assenta35(); limparAvisos();
    opVoltarFila('r-imp'); await pausa(150); await assenta35();
    const voltou = fila40().join();
    opTirarUrgencia('r-imp'); await pausa(150); await assenta35();
    const dia = fila40().join(), pos = (noBanco('ordens', 'r-imp') || {}).ordem, velha = velha40().join(), av = avisos32().find(t => /^Sem urgência/.test(t)) || '';
    await limpar40();
    ord40('s-imp', 'v26-a', 100, { status: 'imprimindo', inicio: ha(30) }); ord40('s-2', 'v26-b', 101); ord40('s-3', 'v26-b', 102); ord40('s-4', 'v26-b', 103);
    await pausa(150); await assenta35();
    opVoltarFila('s-imp'); await pausa(150); await assenta35(); opTirarUrgencia('s-imp'); await pausa(150); await assenta35();
    const semData = fila40().join();
    await limpar40();
    ord40('t-imp', 'v26-a', 100, { status: 'imprimindo', inicio: ha(30), prazo: dia40(2) }); ord40('t-a', 'v26-b', 101, { prazo: dia40(2) });
    await pausa(150); await assenta35();
    opVoltarFila('t-imp'); await pausa(150); await assenta35();
    const n = novaOrdem({ produtoId: 'v26-b', qtd: 1, prazo: dia40(1) }); novoGrupo(); await pausa(150); await assenta35();
    opTirarUrgencia('t-imp'); await pausa(150); await assenta35();
    const cedo = fila40().join(), cedoVelha = velha40().join();
    ok('Tirar a urgência (correção): a ordem que voltou da impressora continua a primeira do dia dela (e a das sem data, a primeira das sem data): a posição arrumada fica e a aba antiga vê o mesmo lugar; a de entrega mais cedo que entrou enquanto ela era urgente continua na frente dela',
      voltou === 'r-imp,r-a,r-b,r-c' && dia === 'r-imp,r-a,r-b,r-c' && pos === 100 && velha === dia && /^Sem urgência: 1× Vaso 26, é a próxima\./.test(av) && semData === 's-imp,s-2,s-3,s-4' &&
      cedo === [n.id, 't-imp', 't-a'].join() && cedoVelha === cedo, { voltou, dia, pos, velha, av, semData, cedo, cedoVelha });
  });

  await tenta(['Tirar a urgência (correção): a que passou na frente (por engano) volta para o lugar de antes dela no dia (e entre as sem data), mesmo com outra do mesmo dia criada enquanto ela era urgente; a aba antiga vê o mesmo, e o Desfazer devolve a urgência e a posição guardada'], async () => {
    await limpar40();
    ord40('c-a', 'v26-a', 10, { prazo: dia40(2) }); ord40('c-b', 'v26-a', 11, { prazo: dia40(2) }); ord40('c-c', 'v26-a', 12, { prazo: dia40(2) });
    ord40('c-s1', 'v26-b', 13); ord40('c-s2', 'v26-b', 14);
    await pausa(150); await assenta35(); limparAvisos();
    opFrente('c-b'); await pausa(150); await assenta35();
    const n = novaOrdem({ produtoId: 'v26-b', qtd: 2, prazo: dia40(2) }); novoGrupo(); await pausa(150); await assenta35();
    const antes = bancoTexto();
    opTirarUrgencia('c-b'); await pausa(150); await assenta35();
    const dia = fila40().join(), velha = velha40().join(), guardada = 'ordemAntes' in (noBanco('ordens', 'c-b') || {});
    desfazer33(); await pausa(200); await assenta35();
    const desfeito = bancoTexto() === antes && fila40()[0] === 'c-b';
    opTirarUrgencia('c-b'); await pausa(150); await assenta35();
    opFrente('c-s1'); await pausa(150); await assenta35(); opTirarUrgencia('c-s1'); await pausa(150); await assenta35();
    const sem = fila40().join(), esperado = ['c-a', 'c-b', 'c-c', n.id, 'c-s1', 'c-s2'].join();
    ok('Tirar a urgência (correção): a que passou na frente (por engano) volta para o lugar de antes dela no dia (e entre as sem data), mesmo com outra do mesmo dia criada enquanto ela era urgente; a aba antiga vê o mesmo, e o Desfazer devolve a urgência e a posição guardada',
      dia === esperado && velha === dia && !guardada && desfeito && sem === esperado, { dia, velha, esperado, guardada, desfeito, sem });
  });

  await tenta(['Volta urgente (correção): a ordem que volta para a fila fica na frente das que não são urgentes também pela posição (a de entrega mais cedo criada enquanto ela imprimia ficou com uma posição menor): a aba antiga mostra a mesma próxima, e o Desfazer devolve tudo'], async () => {
    await limpar40();
    ord40('v3-imp', 'v26-a', 100, { status: 'imprimindo', inicio: ha(30), prazo: dia40(2) });
    ord40('v3-o2', 'v26-b', 100.5, { prazo: dia40(3) }); ord40('v3-o3', 'v26-b', 101, { prazo: dia40(4) });
    await pausa(150); await assenta35(); limparAvisos();
    const n = novaOrdem({ produtoId: 'v26-b', qtd: 5, prazo: dia40(1) }); novoGrupo(); await pausa(150); await assenta35();
    const posN = (noBanco('ordens', n.id) || {}).ordem, antes = bancoTexto();
    opVoltarFila('v3-imp'); await pausa(150); await assenta35();
    const f = fila40(), v = velha40(), o = { ...(noBanco('ordens', 'v3-imp') || {}) };
    desfazer33(); await pausa(250); await assenta35();
    const desfeito = bancoTexto() === antes;
    ok('Volta urgente (correção): a ordem que volta para a fila fica na frente das que não são urgentes também pela posição (a de entrega mais cedo criada enquanto ela imprimia ficou com uma posição menor): a aba antiga mostra a mesma próxima, e o Desfazer devolve tudo',
      posN === 99.5 && f[0] === 'v3-imp' && v[0] === 'v3-imp' && o.urgente === true && o.ordem < posN && desfeito, { posN, f, v, o: [o.ordem, o.urgente], desfeito });
  });

  await tenta(['Setas (correção): duas ordens do mesmo dia com a mesma posição quebrada (criadas ao mesmo tempo nos dois aparelhos): Subir troca só com a vizinha, e a aba antiga vê o mesmo'], async () => {
    await limpar40();
    ord40('e-a', 'v26-a', 100, { prazo: dia40(2) }); ord40('e-n1', 'v26-b', 100.5, { prazo: dia40(2), criadoEm: ha(200) }); ord40('e-n2', 'v26-b', 100.5, { prazo: dia40(2), criadoEm: ha(100) });
    ord40('e-b', 'v26-a', 101, { prazo: dia40(3) });
    await pausa(150); await assenta35();
    const f0 = fila40().join(), m = moverOrdem(byId('ordens', 'e-n2'), -1); novoGrupo(); await pausa(150); await assenta35();
    const f1 = fila40().join(), v1 = velha40().join();
    ok('Setas (correção): duas ordens do mesmo dia com a mesma posição quebrada (criadas ao mesmo tempo nos dois aparelhos): Subir troca só com a vizinha, e a aba antiga vê o mesmo',
      f0 === 'e-a,e-n1,e-n2,e-b' && m === true && f1 === 'e-a,e-n2,e-n1,e-b' && v1 === f1, { f0, m, f1, v1 });
  });

  await tenta(['Passar na frente (correção): com a fila pela data, a primeira da fila que não é urgente também pode ficar urgente (o ícone da linha, o ⋯ e a escolha dela no "Qual vem agora?"): ela segura a vez e uma ordem nova de entrega mais cedo não passa dela; a que já é urgente e é a primeira, e a primeira com a fila desligada, como antes'], async () => {
    await limpar40();
    ord40('f-1', 'v26-a', 10, { prazo: dia40(2) }); ord40('f-2', 'v26-a', 11, { prazo: dia40(4) });
    await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    const ic = $('#op-fila tr[data-ordem="f-1"] button[aria-label="Passar na frente"]'), icAtivo = !!ic && !ic.disabled;
    opMais('f-1', 'linha'); const p = pergunta33() || { botoes: [] }; fechar35();
    opEscolherOutra(); opEscolher('f-1'); await pausa(150); await assenta35();
    const o = noBanco('ordens', 'f-1') || {}, av = avisos32().find(t => /^Urgente/.test(t)) || '';
    const n = novaOrdem({ produtoId: 'v26-b', qtd: 1, prazo: dia40(1) }); novoGrupo(); await pausa(150); await assenta35();
    const f = fila40().join();
    await tela35('producao');
    const ic2 = $('#op-fila tr[data-ordem="f-1"] button[aria-label="Passar na frente"]'), ic2Off = !!ic2 && ic2.disabled;
    opMais('f-1', 'linha'); const p2 = pergunta33() || { botoes: [] }; fechar35();
    await liga40(false); await tela35('producao');
    const ic3 = $(`#op-fila tr[data-ordem="${fila40()[0]}"] button[aria-label="Passar na frente"]`), ic3Off = !!ic3 && ic3.disabled;
    await liga40(true);
    ok('Passar na frente (correção): com a fila pela data, a primeira da fila que não é urgente também pode ficar urgente (o ícone da linha, o ⋯ e a escolha dela no "Qual vem agora?"): ela segura a vez e uma ordem nova de entrega mais cedo não passa dela; a que já é urgente e é a primeira, e a primeira com a fila desligada, como antes',
      icAtivo && p.botoes.includes('Passar na frente') && o.urgente === true && /^Urgente: 1× Vaso 26\. Continua a próxima\./.test(av) && f === ['f-1', n.id, 'f-2'].join() && ic2Off &&
      !p2.botoes.includes('Passar na frente') && p2.botoes.includes('Tirar a urgência') && ic3Off, { icAtivo, p: p.botoes, o: o.urgente, av, f, ic2Off, p2: p2.botoes, ic3Off });
  });

  await tenta(['Setas (correção): a dica da seta apagada serve para ela: a de subir manda passar na frente; a de descer manda mudar a data (Editar a ordem) e, na urgente, tirar a urgência; no ⋯, a dica de cada seta que não troca, com "Passar na frente" na lista quando a dica fala dele'], async () => {
    await fixa40(); opFrente('g-s2'); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    const t = (id, dir) => ($(`#op-fila tr[data-ordem="${id}"] button[data-mover="${dir}"]`) || {}).title || '';
    const r = { urgDescer: t('g-s2', 1), atrSubir: t('g-atr', -1), atrDescer: t('g-atr', 1) };
    opMais('g-s2', 'linha'); const pu = pergunta33() || { botoes: [], texto: '' }; fechar35();
    opMais('g-atr', 'linha'); const pa = pergunta33() || { botoes: [], texto: '' }; fechar35();
    $('#op-fila tr[data-ordem="g-s2"] button[data-mover="1"]').click(); await pausa(80);
    r.toque = avisos32().includes(URGENTE40);
    opTirarUrgencia('g-s2'); await pausa(150); await assenta35(); limparAvisos();
    opMais('g-atr', 'linha'); const p1 = pergunta33() || { botoes: [], texto: '' }; fechar35();
    ok('Setas (correção): a dica da seta apagada serve para ela: a de subir manda passar na frente; a de descer manda mudar a data (Editar a ordem) e, na urgente, tirar a urgência; no ⋯, a dica de cada seta que não troca, com "Passar na frente" na lista quando a dica fala dele',
      r.urgDescer === URGENTE40 && r.atrSubir === DICA40 && r.atrDescer === DESCER40 && r.toque && pu.texto.includes(URGENTE40) && !pu.texto.includes('Para furar a fila') && pu.botoes.includes('Tirar a urgência') &&
      pa.texto.includes(DICA40) && pa.texto.includes('Para ir para trás, mude a data em Editar a ordem.') && pa.botoes.includes('Passar na frente') && pa.botoes.includes('Editar a ordem') &&
      p1.botoes.includes('Passar na frente') && p1.texto.includes(DESCER40) && !p1.texto.includes('Para furar a fila'), { r, pu, pa, p1 });
  });

  await tenta(['Setas (correção): tocar de novo na seta apagada renova o mesmo aviso, sem empilhar outro igual'], async () => {
    await fixa40(); await tela35('producao'); limparAvisos();
    for (let k = 0; k < 4; k++) { const b = $('#op-fila tr[data-ordem="g-d2"] button[data-mover="-1"]'); if (b) b.click(); await pausa(60); }
    const iguais = avisos32().filter(x => x === DICA40).length;
    ok('Setas (correção): tocar de novo na seta apagada renova o mesmo aviso, sem empilhar outro igual', iguais === 1, { iguais, avisos: avisos32() });
  });

  await tenta(['Volta urgente (correção): o aviso diz que a ordem voltou urgente (Voltar para a fila da que imprime e da que está em acabamento, Peças estragaram, Reabrir, Falhou com "Voltar para a fila", o resto do "Uma parte" e a Nova ordem com "Passar na frente da fila"); desligada a fila pela data, o aviso de sempre'], async () => {
    const r = {}, av = re => avisos32().find(x => re.test(x)) || '';
    await limpar40();
    impressa40b('w-ac1', 'v26-k', 'acabamento'); impressa40b('w-ac2', 'v26-k', 'acabamento'); impressa40b('w-feita', 'v26-a', 'concluido', { passouAcabamento: false });
    ord40('w-p1', 'v26-a', 31, { status: 'imprimindo', inicio: ha(30) }); ord40('w-s', 'v26-b', 40);
    await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opVoltarFila('w-p1'); await pausa(150); await assenta35(); r.voltar = av(/^A ordem voltou/); limparAvisos();
    opVoltarFila('w-ac1'); await pausa(150); await assenta35(); r.acab = av(/^A ordem voltou/); limparAvisos();
    opRefazer('w-ac2'); await pausa(150); await assenta35(); r.estragaram = av(/^Registrado/); limparAvisos();
    opReabrir('w-feita'); resposta33('Voltar para a fila'); await pausa(150); await assenta35(); r.reabrir = av(/^Ordem reaberta/); limparAvisos();
    ord40('w-p2', 'v26-a', 32, { status: 'imprimindo', inicio: ha(20) }); await pausa(120); await assenta35(); limparAvisos();
    opFalhou('w-p2'); chip33('Entupimento'); opSaidaFalha('fila'); await pausa(200); await assenta35(); r.falhou = av(/^Falha registrada/); limparAvisos();
    ord40('w-p3', 'v26-a', 33, { qtd: 4, status: 'imprimindo', inicio: ha(20) }); await pausa(120); await assenta35(); limparAvisos();
    opUmaParte('w-p3'); campo37('boas', 1); opParteResto($$('#op-parte-resto .op-chip').find(b => b.dataset.v === 'fila')); await enviar37(); r.parte = av(/no estoque/); limparAvisos();
    opNovaOrdem('v26-b', '', 7); const fr = campoDoForm($('#modal form'), 'frente'); fr.checked = true; fr.dispatchEvent(new Event('input', { bubbles: true })); await enviar37();
    r.nova = av(/^Ordem criada/); limparAvisos();
    await liga40(false);
    ord40('w-p4', 'v26-a', 34, { status: 'imprimindo', inicio: ha(20) }); await pausa(120); await assenta35(); limparAvisos();
    opVoltarFila('w-p4'); await pausa(150); await assenta35(); r.desligada = av(/^A ordem voltou/);
    await liga40(true);
    ok('Volta urgente (correção): o aviso diz que a ordem voltou urgente (Voltar para a fila da que imprime e da que está em acabamento, Peças estragaram, Reabrir, Falhou com "Voltar para a fila", o resto do "Uma parte" e a Nova ordem com "Passar na frente da fila"); desligada a fila pela data, o aviso de sempre',
      r.voltar.startsWith('A ordem voltou urgente para a fila.') && r.acab.startsWith('A ordem voltou urgente para a fila e o material voltou para o estoque.') &&
      /^Registrado: .* foram para Falhas e a ordem voltou urgente para a fila\./.test(r.estragaram) && r.reabrir.startsWith('Ordem reaberta. Ela voltou urgente para a fila.') &&
      /A ordem voltou urgente para a fila\./.test(r.falhou) && /Faltam 3, na fila \(urgente\)\./.test(r.parte) && r.nova.startsWith('Ordem criada na frente, urgente: é a próxima.') &&
      r.desligada.startsWith('A ordem voltou para a fila.') && !r.desligada.includes('urgente'), r);
  });

  await tenta(['Configuração (correção): ligar de novo a fila pela data avisa quais ordens continuam urgentes (a marca de antes de desligar volta a valer); sem urgente, o aviso de sempre'], async () => {
    await fixa40(); opFrente('g-d2'); await pausa(150); await assenta35();
    const salvar = async v => {
      await tela35('config'); limparAvisos();
      const cx = $('#main form [name="filaPelaEntrega"]'); cx.checked = v; cx.dispatchEvent(new Event('input', { bubbles: true }));
      cx.closest('form').requestSubmit(); await pausa(150); await assenta35();
      return avisos32().find(x => /^Configuração salva/.test(x)) || '';
    };
    const desl = await salvar(false), lig = await salvar(true);
    opTirarUrgencia('g-d2'); await pausa(150); await assenta35();
    await salvar(false); const lig2 = await salvar(true);
    await tela35('painel');
    ok('Configuração (correção): ligar de novo a fila pela data avisa quais ordens continuam urgentes (a marca de antes de desligar volta a valer); sem urgente, o aviso de sempre',
      desl === 'Configuração salva.' && lig.startsWith('Configuração salva. Continua urgente, na frente da fila: 1× Vaso 26. Para tirar, use Tirar a urgência.') && lig2 === 'Configuração salva.', { desl, lig, lig2 });
  });

  await tenta(['Aviso de uma vez (correção): a faixa não entra nem sai no meio do trabalho por causa de uma ordem mudada no outro aparelho, e o "Entendi" que aparece por causa do outro aparelho (ele ligou de novo a fila pela data) espera 1 s, como os outros botões'], async () => {
    await limpar40();
    opFilaAvisoVisto = false;
    try { localStorage.removeItem('nexos-fila-entrega'); } catch (e) { /* sem armazenamento */ }
    ord40('h-1', 'v26-a', 10, { prazo: dia40(1) }); ord40('h-2', 'v26-a', 11, { prazo: dia40(2) });
    await pausa(150); await assenta35(); await tela35('producao');
    const antes = !!$('#op-fila-nova');
    await pausa(1000);
    let l = DBDemo._ler().linhas['ordens/h-2'];
    doOutro40b([{ c: 'ordens', i: 'h-2', t: 'mudar', se: l.v, p: [{ s: { prazo: dia40(-1) } }] }]); await pausa(250);
    const durante = !!$('#op-fila-nova') && fila40()[0] === 'h-2';
    l = DBDemo._ler().linhas['ordens/h-2'];
    doOutro40b([{ c: 'ordens', i: 'h-2', t: 'mudar', se: l.v, p: [{ s: { prazo: dia40(2) } }] }]); await pausa(250);
    const depois = !!$('#op-fila-nova');
    doOutro40b([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { filaPelaEntrega: false } }] }]); await pausa(250);
    const sumiu = !$('#op-fila-nova');
    await pausa(1100);
    doOutro40b([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { filaPelaEntrega: true } }] }]); await pausa(200);
    const bt = $$('#op-fila-nova button').find(b => b.textContent.trim() === 'Entendi'), espera = !!bt && bt.classList.contains('op-acao') && bt.classList.contains('op-espera');
    await liga40(true);
    ok('Aviso de uma vez (correção): a faixa não entra nem sai no meio do trabalho por causa de uma ordem mudada no outro aparelho, e o "Entendi" que aparece por causa do outro aparelho (ele ligou de novo a fila pela data) espera 1 s, como os outros botões',
      antes && durante && depois && sumiu && espera, { antes, durante, depois, sumiu, bt: !!bt, espera, cls: bt && bt.className });
  });

  await tenta(['Setas (correção): a seta que muda de papel (a apagada com a dica vira a que troca) porque o outro aparelho mudou uma data espera 1 s, como os outros botões que mudaram'], async () => {
    await limpar40();
    ord40('k-1', 'v26-a', 10, { prazo: dia40(1) }); ord40('k-2', 'v26-a', 11, { prazo: dia40(2) });
    await pausa(150); await assenta35(); await tela35('producao');
    const b0 = $('#op-fila tr[data-ordem="k-1"] button[data-mover="1"]'), apagada = !!b0 && b0.classList.contains('fora');
    await pausa(1000);
    const l = DBDemo._ler().linhas['ordens/k-2'];
    doOutro40b([{ c: 'ordens', i: 'k-2', t: 'mudar', se: l.v, p: [{ s: { prazo: dia40(1) } }] }]); await pausa(200);
    const b1 = $('#op-fila tr[data-ordem="k-1"] button[data-mover="1"]'), troca = !!b1 && !b1.classList.contains('fora'), espera = !!b1 && b1.classList.contains('op-espera');
    ok('Setas (correção): a seta que muda de papel (a apagada com a dica vira a que troca) porque o outro aparelho mudou uma data espera 1 s, como os outros botões que mudaram', apagada && troca && espera, { apagada, troca, espera });
  });

  fechar35(); limparAvisos();
  await limpar40();
  S.config.impressoras = 1; S.config.filaPelaEntrega = true; saveMeta('config'); novoGrupo();
  await pausa(150); await assenta35();
  try { if (avisoGuardado40 === null) localStorage.removeItem('nexos-fila-entrega'); else localStorage.setItem('nexos-fila-entrega', avisoGuardado40); } catch (e) { /* sem armazenamento */ }
  try { opFilaAvisoVisto = false; } catch (e) { /* código de antes da versão 26 */ }
  window.confirm = confirma40;
  await carregarTudo();

  // 41. versão 27 (parte 1): o pedido com o produto escrito, a data de entrega e a ordem de produção que nasce sozinha. Os dados novos (a peça
  // escrita guardada como produto escondido, produtos.encomenda; vendas.entrega e vendas.clienteNome; ordens.vendaId), o reconhecimento pelo nome
  // (chaveNome, produtoPeloNome), as listas de escolher só com o catálogo (produtosDoCatalogo; a peça escrita que sobrou entra no Vender, nas Peças
  // prontas e no Acertar), as contagens ao excluir, o Novo pedido inteiro (Cliente escrito, o produto escrito com sugestões, Qtd, Preço, Entregar
  // até, "Não vai para a impressora", Acabamento, a calculadora com o preço pelo canal do pedido), a prévia, o salvar num grupo só (as ordens 'pv-'),
  // "Produzir as que faltam" / "Registrar sem produzir", o lembrete da data, o Desfazer, a Situação da lista, os detalhes (Entrega, Produção, Mudar a
  // entrega, Produzir, Guardar em Produtos), o excluir com ordens, a venda e o Produzir do orçamento com o cliente escrito, a entrega e os itens
  // escritos, rankingProdutos, pedido igual e ordem igual pelo nome, o estoque negativo e a Nova ordem sem catálogo com "Outra peça (escrever)".
  // Banco limpo (com a fila pela data ligada).
  for (let i = 0; i < 40 && temPendencias(); i++) await pausa(100);
  localStorage.removeItem(DEMO_KEY);
  await carregarTudo(); await tela35('painel'); fechar35(); limparAvisos();
  const confirma41 = window.confirm;
  window.confirm = () => true;
  Object.assign(S.config, { filaPelaEntrega: true, impressoras: 1, imposto: 6, margem: 40, falha: 5, falhaAuto: false }); saveMeta('config');
  put('filamentos', { id: 'v27-f', nome: 'PLA 27', tipo: 'PLA', cor: '#cc2222', precoKg: 100, estoqueG: 20000 });
  put('filamentos', { id: 'v27-f2', nome: 'PLA Só da Encomenda 27', tipo: 'PLA', cor: '#22cc22', precoKg: 90, estoqueG: 1000 });
  put('insumos', { id: 'v27-i', nome: 'Caixa 27', unidade: 'un', custo: 1, estoque: 50, minimo: 0 });
  put('pessoas', { id: 'v27-pe', nome: 'Elis 27', valorHora: 30 });
  const prod41 = (id, nome, estoque, horas, precos = { direta: 40 }, extra = {}) => put('produtos', { id, nome, materiais: [{ filamentoId: 'v27-f', pesoG: 20 }], insumos: [], horas, estoque, estoqueMinimo: 0,
    maoObra: [], precos, categoria: '', sku: '', ...extra });
  prod41('v27-vaso', 'Vaso Grande 27', 5, 2, { direta: 40, shopee: 55 });
  prod41('v27-chav', 'Chaveiro 27', 0, 0.5, { direta: 12 });
  prod41('v27-gnomo', 'Gnomo de Natal 27', 9, 1, { direta: 39 });
  put('clientes', { id: 'v27-cli', nome: 'Mateus Já Cadastrado 27', telefone: '', email: '', cidade: '', obs: '' });
  await pausa(200); await assenta35();
  const esc41 = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); return el; };
  const linha41 = n => $$('[data-rows="itens"] .row', FORM.form)[n];
  const col41 = (n, k) => linha41(n).querySelector(`[data-col="${k}"]`);
  const nomeLinha41 = (n, v) => esc41(col41(n, 'produtoNome'), v);
  const faixa41 = n => txt35($('.row-extra', linha41(n)));
  const previa41 = () => txt35($('#modal.open #preview'));
  const pergunta41 = () => { const c = $('#modal .caixa.pergunta'); return c ? { titulo: txt35($('h3', c)), texto: txt35($('.pergunta-txt', c)), botoes: $$('.pergunta-botoes .btn', c).map(b => txt35(b)) } : null; };
  const responde41 = rot => { const b = $$('#modal .pergunta-botoes .btn').find(x => txt35(x) === rot); if (b) b.click(); return !!b; };
  const novaDe41 = antes => S.vendas.filter(v => !antes.has(v.id));
  const idsVendas41 = () => new Set(S.vendas.map(v => v.id));
  const limpaTudo41 = async () => { fechar35(); limparAvisos(); S.ordens.slice().forEach(o => rm('ordens', o.id)); S.vendas.slice().forEach(v => rm('vendas', v.id)); S.orcamentos.slice().forEach(o => rm('orcamentos', o.id));
    S.contas.slice().forEach(c => rm('contas', c.id)); S.produtos.filter(p => p.encomenda === true).forEach(p => rm('produtos', p.id)); novoGrupo(); await pausa(150); await assenta35();
    put('produtos', { ...byId('produtos', 'v27-vaso'), estoque: 5 }); put('produtos', { ...byId('produtos', 'v27-chav'), estoque: 0 }); put('produtos', { ...byId('produtos', 'v27-gnomo'), estoque: 9 }); novoGrupo(); await pausa(150); await assenta35(); };

  await tenta(['Pedido escrito (dados): o nome é comparado sem acento, maiúsculas e espaços (chaveNome) e o nome escrito reconhece o produto do catálogo (o escolhido, com dois de mesmo nome), a peça escrita que sobrou pronta (só com estoque) ou nenhum (peça nova); as listas de escolher usam só o catálogo (produtosDoCatalogo) e as peças que sobraram (pecasEscritasProntas)'], async () => {
    put('produtos', { id: 'v27-dup1', nome: 'Copo 27', materiais: [], insumos: [], horas: 1, estoque: 0, precos: {}, maoObra: [] });
    put('produtos', { id: 'v27-dup2', nome: 'copo  27', materiais: [], insumos: [], horas: 1, estoque: 0, precos: {}, maoObra: [] });
    put('produtos', pecaEscrita('v27-esc0', 'Troféu Zero 27', null, null));
    put('produtos', { ...pecaEscrita('v27-esc2', 'Troféu Sobra 27', null, null), estoque: 2 });
    await pausa(100);
    const r = { chave: chaveNome('  Troféu   AZUL ') === 'trofeu azul', cat: (produtoPeloNome('vaso grande 27') || {}).id, acento: (produtoPeloNome('VÁSO  grande 27') || {}).id,
      escolhido: (produtoPeloNome('COPO 27', 'v27-dup2') || {}).id, primeiro: (produtoPeloNome('copo 27') || {}).id, zero: produtoPeloNome('Troféu Zero 27'), sobra: (produtoPeloNome('trofeu sobra 27') || {}).id,
      novo: produtoPeloNome('Troféu do time 27'), vazio: produtoPeloNome('  '),
      catalogo: produtosDoCatalogo().map(p => p.id).filter(id => /^v27-/.test(id)).sort().join(), prontas: pecasEscritasProntas().map(p => p.id).join() };
    rm('produtos', 'v27-dup1'); rm('produtos', 'v27-dup2'); rm('produtos', 'v27-esc0'); rm('produtos', 'v27-esc2'); novoGrupo(); await pausa(100); await assenta35();
    ok('Pedido escrito (dados): o nome é comparado sem acento, maiúsculas e espaços (chaveNome) e o nome escrito reconhece o produto do catálogo (o escolhido, com dois de mesmo nome), a peça escrita que sobrou pronta (só com estoque) ou nenhum (peça nova); as listas de escolher usam só o catálogo (produtosDoCatalogo) e as peças que sobraram (pecasEscritasProntas)',
      r.chave && r.cat === 'v27-vaso' && r.acento === 'v27-vaso' && r.escolhido === 'v27-dup2' && r.primeiro === 'v27-dup1' && r.zero === null && r.sobra === 'v27-esc2' && r.novo === null && r.vazio === null &&
      r.catalogo === 'v27-chav,v27-dup1,v27-dup2,v27-gnomo,v27-vaso' && r.prontas === 'v27-esc2', r);
  });

  await tenta(['Pedido escrito (dados): a peça escrita é um produto escondido (encomenda) com o que a produção lê (sem tempo e sem filamento também vale; as listas tortas saem limpas); o pedido guarda a entrega (só um dia de verdade) e o cliente escrito (só sem cliente cadastrado); a ordem guarda o pedido (vendaId), e o "Uma parte" passa a ligação para a ordem das boas; o código "pv-" cabe em 64 letras com o código de um pedido da Shopee'], async () => {
    const vazia = pecaEscrita('v27-pz', ' Troféu sem tempo ', null, { acabamento: true, etapas: ' pintar ' });
    const cheia = pecaEscrita('v27-pc', 'Troféu 27', { materiais: [{ filamentoId: 'v27-f', pesoG: 30 }, { filamentoId: '<x>', pesoG: 5 }, 'torto', { filamentoId: 'v27-f', pesoG: -1 }], horas: 2.5,
      maoObra: [{ etapa: 'Pintura', pessoaId: 'v27-pe', minutos: 20 }, { minutos: 0 }], insumos: [{ insumoId: 'v27-i', qtd: 1 }], extras: 3 }, null);
    const v1 = registrarVenda({ data: hoje(), canalId: 'direta', clienteNome: '  Elis Pedido Escrito  ', entrega: dia40(3), itens: [{ produtoId: '', produtoNome: 'Modelagem', qtd: 1, precoUnit: 50, custoUnit: 0 }] });
    const v2 = registrarVenda({ data: hoje(), canalId: 'direta', clienteId: 'v27-cli', clienteNome: 'Outro nome', entrega: 'amanhã', itens: [{ produtoId: '', produtoNome: 'Frete', qtd: 1, precoUnit: 10, custoUnit: 0 }] });
    const o = novaOrdem({ produtoId: 'v27-vaso', qtd: 4, vendaId: v1.id, prazo: dia40(3) }); iniciarOrdem(o);
    const parte = concluirParte(o, { boas: 1, ruins: 0, resto: 'agora' });
    const longo = 'shp-' + '9'.repeat(60), cod = codigoDoPedido('pv-', longo, 12);
    await pausa(150); await assenta35();
    const r = { vazia: [vazia.encomenda, vazia.nome, vazia.materiais.length, vazia.horas, vazia.estoque, vazia.estoqueMinimo, JSON.stringify(vazia.precos), vazia.acabamento, vazia.etapasAcabamento].join('|'),
      cheia: [JSON.stringify(cheia.materiais), cheia.horas, cheia.maoObra.length, cheia.maoObraMin, cheia.insumos.length, cheia.extras, cheia.acabamento].join('|'),
      v1: [noBanco('vendas', v1.id).entrega, noBanco('vendas', v1.id).clienteNome].join('|'), v2: ['entrega' in noBanco('vendas', v2.id), 'clienteNome' in noBanco('vendas', v2.id)].join('|'),
      ordem: (noBanco('ordens', o.id) || {}).vendaId === v1.id, boas: parte && parte.nova && (noBanco('ordens', parte.nova.id) || {}).vendaId === v1.id, cod, codOk: ID_OK.test(cod) && cod.length <= 64 && cod.startsWith('pv-shp-') && cod.endsWith('-12') };
    ok('Pedido escrito (dados): a peça escrita é um produto escondido (encomenda) com o que a produção lê (sem tempo e sem filamento também vale; as listas tortas saem limpas); o pedido guarda a entrega (só um dia de verdade) e o cliente escrito (só sem cliente cadastrado); a ordem guarda o pedido (vendaId), e o "Uma parte" passa a ligação para a ordem das boas; o código "pv-" cabe em 64 letras com o código de um pedido da Shopee',
      r.vazia === 'true|Troféu sem tempo|0|0|0|0|{}|true|pintar' && r.cheia === `${JSON.stringify([{ filamentoId: 'v27-f', pesoG: 30 }])}|2.5|1|20|1|3|false` && r.v1 === `${dia40(3)}|Elis Pedido Escrito` && r.v2 === 'false|false' &&
      r.ordem && r.boas && r.codOk, r);
    await limpaTudo41();
  });

  await tenta(['Pedido escrito (regras): o que o pedido ainda precisa produzir (pecasParaProduzir: a peça escrita sem ordem, a do catálogo que falta no estoque e as ordens dele não cobrem) e como está a produção dele (na fila, imprimindo, em acabamento, pronta)'], async () => {
    const pe = put('produtos', pecaEscrita('v27-pp', 'Placa 27', null, null));
    const v = registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: 'v27-pp', qtd: 2, precoUnit: 30, custoUnit: 0 }, { produtoId: 'v27-chav', qtd: 3, precoUnit: 12 }, { produtoId: 'v27-vaso', qtd: 1, precoUnit: 40 }] });
    const antes = pecasParaProduzir(v).map(x => x.p.id + ':' + x.qtd).join(), sem = situacaoProducao(v).estado;
    const o1 = novaOrdem({ produtoId: 'v27-pp', qtd: 2, vendaId: v.id }), o2 = novaOrdem({ produtoId: 'v27-chav', qtd: 3, vendaId: v.id });
    const depois = pecasParaProduzir(v).map(x => x.p.id + ':' + x.qtd).join(), fila = situacaoProducao(v).estado;
    iniciarOrdem(o1); const imp = situacaoProducao(v).estado;
    concluirOrdem(o1); iniciarOrdem(o2); concluirOrdem(o2); const pronta = situacaoProducao(v).estado, estoques = [byId('produtos', 'v27-pp').estoque, byId('produtos', 'v27-chav').estoque].join();
    put('produtos', { ...byId('produtos', 'v27-pp'), acabamento: true }); const o3 = novaOrdem({ produtoId: 'v27-pp', qtd: 1, vendaId: v.id }); iniciarOrdem(o3); concluirOrdem(o3); const acab = situacaoProducao(v).estado;
    await pausa(150); await assenta35();
    ok('Pedido escrito (regras): o que o pedido ainda precisa produzir (pecasParaProduzir: a peça escrita sem ordem, a do catálogo que falta no estoque e as ordens dele não cobrem) e como está a produção dele (na fila, imprimindo, em acabamento, pronta)',
      !!pe && antes === 'v27-pp:2,v27-chav:3' && sem === '' && depois === '' && fila === 'fila' && imp === 'imprimindo' && pronta === 'pronta' && estoques === '0,0' && acab === 'acabamento', { antes, sem, depois, fila, imp, pronta, estoques, acab });
    await limpaTudo41();
  });

  await tenta(['Pedido escrito (regras): nos Relatórios, as peças escritas com o mesmo nome (cada pedido tem a sua) somam numa linha só, junto com o item escrito do mesmo nome; o produto do catálogo continua na linha dele',
    'Pedido escrito (regras): pedido igual compara a peça escrita pelo nome e o cliente escrito pelo nome (a mesma encomenda pergunta; outro nome ou outro cliente, não); ordem igual compara a peça escrita pelo nome'], async () => {
    const a = put('produtos', pecaEscrita('v27-ra', 'Troféu Ranking 27', null, null)), b = put('produtos', pecaEscrita('v27-rb', 'troféu  ranking 27', null, null));
    const v1 = registrarVenda({ data: hoje(), canalId: 'direta', clienteNome: 'Elis 27', itens: [{ produtoId: a.id, qtd: 2, precoUnit: 50, custoUnit: 0 }] });
    registrarVenda({ data: hoje(), canalId: 'direta', clienteNome: 'Mateus 27', itens: [{ produtoId: b.id, qtd: 3, precoUnit: 50, custoUnit: 0 }, { produtoId: 'v27-vaso', qtd: 1, precoUnit: 40 }] });
    registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: '', produtoNome: 'TROFÉU RANKING 27', qtd: 1, precoUnit: 50, custoUnit: 0 }] });
    const rk = rankingProdutos(mesAtual(), mesAtual()), linhaT = rk.filter(x => chaveNome(x.nome) === 'trofeu ranking 27'), linhaV = rk.filter(x => x.produtoId === 'v27-vaso');
    ok('Pedido escrito (regras): nos Relatórios, as peças escritas com o mesmo nome (cada pedido tem a sua) somam numa linha só, junto com o item escrito do mesmo nome; o produto do catálogo continua na linha dele',
      linhaT.length === 1 && linhaT[0].qtd === 6 && linhaT[0].fat === 300 && linhaV.length === 1 && linhaV[0].qtd === 1, { rk: rk.map(x => [x.nome, x.qtd, x.fat]) });
    const igual = pedidoIgualRecente({ clienteId: '', clienteNome: 'elis  27', itens: [{ produtoId: '', produtoNome: 'TROFÉU RANKING 27', qtd: 2 }] });
    const outroNome = pedidoIgualRecente({ clienteId: '', clienteNome: 'Elis 27', itens: [{ produtoId: '', produtoNome: 'Troféu do campeonato 27', qtd: 2 }] });
    const outroCli = pedidoIgualRecente({ clienteId: '', clienteNome: 'Ana 27', itens: [{ produtoId: '', produtoNome: 'Troféu Ranking 27', qtd: 2 }] });
    const cat = registrarVenda({ data: hoje(), canalId: 'direta', clienteId: 'v27-cli', itens: [{ produtoId: 'v27-gnomo', qtd: 1, precoUnit: 39 }] });
    const igualCat = pedidoIgualRecente({ clienteId: 'v27-cli', itens: [{ produtoId: 'v27-gnomo', qtd: 1 }] });
    const oa = novaOrdem({ produtoId: a.id, qtd: 2 });
    const oIgual = ordemIgualRecente({ produtoId: '', nome: 'Troféu  RANKING 27', qtd: 2, clienteId: '' }), oIgual2 = ordemIgualRecente({ produtoId: b.id, qtd: 2, clienteId: '' });
    const oOutra = ordemIgualRecente({ produtoId: '', nome: 'Placa 27', qtd: 2, clienteId: '' }), oCat = ordemIgualRecente({ produtoId: 'v27-vaso', qtd: 2, clienteId: '' });
    ok('Pedido escrito (regras): pedido igual compara a peça escrita pelo nome e o cliente escrito pelo nome (a mesma encomenda pergunta; outro nome ou outro cliente, não); ordem igual compara a peça escrita pelo nome',
      !!igual && igual.id === v1.id && !outroNome && !outroCli && !!igualCat && igualCat.id === cat.id && !!oIgual && oIgual.id === oa.id && !!oIgual2 && oIgual2.id === oa.id && !oOutra && !oCat,
      { igual: igual && igual.id, outroNome: !!outroNome, outroCli: !!outroCli, igualCat: !!igualCat, oIgual: !!oIgual, oIgual2: !!oIgual2, oOutra: !!oOutra, oCat: !!oCat });
    await pausa(150); await assenta35();
    await limpaTudo41();
  });

  await tenta(['Pedido escrito (regras): o aviso "Estoque negativo" ignora a peça escrita (o estoque dela fica negativo até a ordem do pedido terminar) e desconta o que já está em produção (as ordens abertas do produto, de pedido ou não); o que elas não cobrem continua avisando'], async () => {
    const pe = put('produtos', { ...pecaEscrita('v27-neg', 'Peça Negativa 27', null, null), estoque: -3 });
    put('produtos', { ...byId('produtos', 'v27-chav'), estoque: -2 }); put('produtos', { ...byId('produtos', 'v27-gnomo'), estoque: -2 });
    const v = registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: 'v27-chav', qtd: 1, precoUnit: 12 }] });
    put('produtos', { ...byId('produtos', 'v27-chav'), estoque: -2 });
    novaOrdem({ produtoId: 'v27-chav', qtd: 2, vendaId: v.id }); novaOrdem({ produtoId: 'v27-gnomo', qtd: 1 });
    const neg = alertas().filter(a => a.k === 'negativo').map(a => a.id).sort().join();
    ok('Pedido escrito (regras): o aviso "Estoque negativo" ignora a peça escrita (o estoque dela fica negativo até a ordem do pedido terminar) e desconta o que já está em produção (as ordens abertas do produto, de pedido ou não); o que elas não cobrem continua avisando',
      !!pe && neg === 'v27-gnomo', neg);
    await limpaTudo41();
  });

  await tenta(['Novo pedido: abre mesmo sem nenhum produto no catálogo (saiu a trava "cadastre um produto primeiro"), na ordem do dono: Cliente, Itens (Produto escrito, Qtd, Preço) e Entregar até com os atalhos Hoje, +3 dias, +7 dias e Sem data; o canal, a data, o frete, o pagamento e a observação continuam; o cursor começa no Cliente (com a peça pronta escolhida, na quantidade)'], async () => {
    const guardados = S.produtos.filter(p => !ehPecaEscrita(p)).map(p => copia(p));
    guardados.forEach(p => rm('produtos', p.id)); novoGrupo(); await pausa(100);
    comNovaVenda();
    const f = FORM && FORM.form, abriu = !!f && titulo35() === 'Novo pedido';
    const rotulos = f ? $$('.grid > div > label, .grid > div > .rotulo', f).map(x => txt35(x)).filter(Boolean) : [];
    const cols = f ? $$('[data-rows="itens"] .row:first-child > div > label', f).map(x => txt35(x)) : [];
    const atalhos = f ? $$('#com-at-entrega .op-chip', f).map(b => txt35(b)).join('|') : '', foco = document.activeElement && (document.activeElement.name || document.activeElement.dataset.col);
    const escondidos = f ? ['produtoId', 'conta', 'acab', 'etapas', 'fora'].every(k => { const el = $(`[data-rows="itens"] .row [data-col="${k}"]`, f); return !!el && el.type === 'hidden'; }) && campoDoForm(f, 'clienteId').type === 'hidden' : false;
    fechar35();
    guardados.forEach(p => put('produtos', p)); novoGrupo(); await pausa(150); await assenta35();
    comNovaVenda('v27-gnomo');
    const focoPronta = document.activeElement && document.activeElement.dataset.col;
    fechar35();
    ok('Novo pedido: abre mesmo sem nenhum produto no catálogo (saiu a trava "cadastre um produto primeiro"), na ordem do dono: Cliente, Itens (Produto escrito, Qtd, Preço) e Entregar até com os atalhos Hoje, +3 dias, +7 dias e Sem data; o canal, a data, o frete, o pagamento e a observação continuam; o cursor começa no Cliente (com a peça pronta escolhida, na quantidade)',
      abriu && rotulos.slice(0, 3).join('|') === 'Cliente|Itens do pedido|Entregar até' && ['Canal de venda', 'Data', 'Pagamento', 'Observação'].every(r => rotulos.includes(r)) && rotulos.some(r => /^Frete/.test(r)) &&
      cols.join('|') === 'Produto|Qtd|Preço un. (R$)' && atalhos === 'Hoje|+3 dias|+7 dias|Sem data' && escondidos && foco === 'clienteNome' && focoPronta === 'qtd', { abriu, rotulos, cols, atalhos, escondidos, foco, focoPronta });
  });

  await tenta(['Novo pedido: o produto escrito é reconhecido (o nome do catálogo, sem diferença de acento ou maiúsculas, usa o produto e o preço dele no canal; outro nome vira peça escrita e o preço que tinha vindo do produto sai); as sugestões ficam em botões embaixo da linha, com a mesma busca do Vender ("gnomos" acha o Gnomo), e tocar numa põe o produto, o nome e o preço',
    'Novo pedido: o Cliente escrito liga o pedido ao cadastrado com o mesmo nome (sem diferença de acento ou maiúsculas) e mostra os cadastrados parecidos em botões; o nome novo diz que fica só no pedido'], async () => {
    comNovaVenda();
    const f = FORM.form;
    nomeLinha41(0, 'váso GRANDE 27');
    const rec = [col41(0, 'produtoId').value, col41(0, 'precoUnit').value, faixa41(0)];
    nomeLinha41(0, 'Vaso Grande 27 azul');
    const escrito = [col41(0, 'produtoId').value, col41(0, 'precoUnit').value, faixa41(0)];
    nomeLinha41(0, 'gnomos');
    const sug = $$('.com-pv-sug', linha41(0)).map(b => b.dataset.id);
    $$('.com-pv-sug', linha41(0)).find(b => b.dataset.id === 'v27-gnomo').click();
    const tocou = [col41(0, 'produtoNome').value, col41(0, 'produtoId').value, col41(0, 'precoUnit').value, !$('.row-extra', linha41(0))];
    esc41(col41(0, 'precoUnit'), '45'); nomeLinha41(0, 'Gnomo de Natal 27 grande'); const digitado = col41(0, 'precoUnit').value;
    ok('Novo pedido: o produto escrito é reconhecido (o nome do catálogo, sem diferença de acento ou maiúsculas, usa o produto e o preço dele no canal; outro nome vira peça escrita e o preço que tinha vindo do produto sai); as sugestões ficam em botões embaixo da linha, com a mesma busca do Vender ("gnomos" acha o Gnomo), e tocar numa põe o produto, o nome e o preço',
      rec[0] === 'v27-vaso' && rec[1] === '40' && rec[2] === '' && escrito[0] === '' && escrito[1] === '' && /Peça escrita/.test(escrito[2]) && /Calcular/.test(escrito[2]) && /Acabamento/.test(escrito[2]) &&
      /Não vai para a impressora/.test(escrito[2]) && sug.includes('v27-gnomo') && tocou.join('|') === 'Gnomo de Natal 27|v27-gnomo|39|true' && digitado === '45', { rec, escrito, sug, tocou, digitado });
    const cn = campoDoForm(f, 'clienteNome'), cid = campoDoForm(f, 'clienteId');
    esc41(cn, 'MATEUS ja cadastrado  27'); const ligou = [cid.value, txt35($('#com-pv-cli .op-chip.on', f))];
    esc41(cn, 'Elis Nova 27'); const novo = [cid.value, txt35($('#com-pv-cli', f))];
    esc41(cn, 'mate'); const parecidos = $$('#com-pv-cli .op-chip', f).map(b => b.dataset.id);
    $$('#com-pv-cli .op-chip', f).find(b => b.dataset.id === 'v27-cli').click(); const tocouCli = [cn.value, cid.value];
    fechar35();
    ok('Novo pedido: o Cliente escrito liga o pedido ao cadastrado com o mesmo nome (sem diferença de acento ou maiúsculas) e mostra os cadastrados parecidos em botões; o nome novo diz que fica só no pedido',
      ligou[0] === 'v27-cli' && ligou[1] === 'Mateus Já Cadastrado 27' && novo[0] === '' && novo[1] === 'Cliente novo: o nome fica só neste pedido.' && parecidos.includes('v27-cli') && tocouCli.join('|') === 'Mateus Já Cadastrado 27|v27-cli',
      { ligou, novo, parecidos, tocouCli });
  });

  await tenta(['Novo pedido: a prévia diz de cada linha se é do catálogo (quantas há e quantas faltam, com as já na fila do produto) ou peça escrita ("custo a lançar"), ou se não vai para a impressora; "Vai para a fila" mostra o que vai, o lugar pela entrega e quando fica pronto (a previsão de sempre), com "passa da entrega" quando não dá tempo'], async () => {
    novaOrdem({ id: 'v27-repor', produtoId: 'v27-chav', qtd: 2 });
    novaOrdem({ id: 'v27-d1', produtoId: 'v27-vaso', qtd: 1, prazo: dia40(1) }); novaOrdem({ id: 'v27-d9', produtoId: 'v27-vaso', qtd: 1, prazo: dia40(9) });
    await pausa(100); await assenta35();
    comNovaVenda();
    nomeLinha41(0, 'Troféu Prévia 27'); esc41(col41(0, 'precoUnit'), '80');
    FORM.form.querySelector('[data-add-row]').click(); nomeLinha41(1, 'Chaveiro 27'); esc41(col41(1, 'qtd'), '3');
    FORM.form.querySelector('[data-add-row]').click(); nomeLinha41(2, 'Modelagem 27'); esc41(col41(2, 'precoUnit'), '30');
    $('.com-pv-esc [data-k="fora"]', linha41(2)).click();
    campo37('entrega', dia40(3));
    const p = previa41();
    campo37('entrega', dia40(-5)); const passou = previa41();
    fechar35();
    ok('Novo pedido: a prévia diz de cada linha se é do catálogo (quantas há e quantas faltam, com as já na fila do produto) ou peça escrita ("custo a lançar"), ou se não vai para a impressora; "Vai para a fila" mostra o que vai, o lugar pela entrega e quando fica pronto (a previsão de sempre), com "passa da entrega" quando não dá tempo',
      /1× Troféu Prévia 27 · R\$ 80,00 cadapeça escrita · custo a lançar/.test(p) && /3× Chaveiro 27 · R\$ 12,00 cadado catálogo · 0 em estoque · faltam 3 \(2 já na fila do produto\)/.test(p) &&
      /1× Modelagem 27 · R\$ 30,00 cadanão vai para a impressora/.test(p) && /Custo das peças \(sem o da peça escrita, a lançar\)/.test(p) && /Vai para a fila 1× Troféu Prévia 27sem tempo3× Chaveiro 27 \(as que faltam\)1h30/.test(p) &&
      /Lugar na fila2º lugar/.test(p) && /Ficam prontas/.test(p) && /passa da entrega/.test(passou) && !/passa da entrega/.test(p) && /A peça escrita sem tempo ainda não entra na conta/.test(p), { p, passou });
    await limpaTudo41();
  });

  await tenta(['Novo pedido: salvar a peça escrita grava num grupo só a peça (o produto escondido, fora de Produtos e do Vender), o pedido (com a entrega e o cliente escrito) e a ordem com o código fixo "pv-<pedido>-0", ligada ao pedido e com o prazo = a entrega; o item escrito que não vai para a impressora fica só no pedido, sem ordem e sem produto; Acabamento vai para a peça',
    'Novo pedido: o aviso diz o número do pedido e o lugar da ordem na fila, com Desfazer, que tira o pedido, a ordem (ainda na fila) e a peça escrita, e devolve o estoque'], async () => {
    comNovaVenda();
    const f = FORM.form, antes = idsVendas41();
    esc41(campoDoForm(f, 'clienteNome'), 'Elis Nova 27');
    nomeLinha41(0, 'Troféu do Time 27'); esc41(col41(0, 'qtd'), '2'); esc41(col41(0, 'precoUnit'), '80');
    $('.com-pv-esc [data-k="acab"]', linha41(0)).click(); esc41($('.com-pv-etapas', linha41(0)), 'lixar e pintar');
    f.querySelector('[data-add-row]').click(); nomeLinha41(1, 'Frete 27'); esc41(col41(1, 'precoUnit'), '15'); $('.com-pv-esc [data-k="fora"]', linha41(1)).click();
    f.querySelector('[data-add-row]').click(); nomeLinha41(2, 'Gnomo de Natal 27');
    $$('#com-at-entrega .op-chip', f).find(b => b.dataset.dias === '3').click();
    const n0 = seqGrupo;
    f.requestSubmit();
    const grupos = FILA.filter(g => g.n > n0 && g.ops.size), chaves = grupos.length === 1 ? [...grupos[0].ops.keys()].map(k => k.replace(/\/.*/, '')).sort().join() : '';
    await pausa(200); await assenta35();
    const v = novaDe41(antes)[0] || {}, b = noBanco('vendas', v.id) || {}, it = (b.itens || [])[0] || {}, pe = noBanco('produtos', it.produtoId) || {};
    const ord = noBanco('ordens', 'pv-' + v.id + '-0') || {}, outras = S.ordens.filter(o => o.vendaId === v.id).length;
    const fora = (b.itens || [])[1] || {}, gn = (b.itens || [])[2] || {};
    const naLista = { produtos: (() => { ir('produtos'); render(); return $('#main').innerHTML.includes('Troféu do Time 27'); })(), vender: (() => { comVender(); const t = txt35($('#modal .com-escolha')); fecharModal(); return t.includes('Troféu do Time 27'); })() };
    const aviso = avisos32().find(t => /^Pedido nº \d+ registrado\./.test(t)) || '';
    ok('Novo pedido: salvar a peça escrita grava num grupo só a peça (o produto escondido, fora de Produtos e do Vender), o pedido (com a entrega e o cliente escrito) e a ordem com o código fixo "pv-<pedido>-0", ligada ao pedido e com o prazo = a entrega; o item escrito que não vai para a impressora fica só no pedido, sem ordem e sem produto; Acabamento vai para a peça',
      grupos.length === 1 && /ordens/.test(chaves) && /produtos/.test(chaves) && /vendas/.test(chaves) && b.entrega === dia40(3) && b.clienteNome === 'Elis Nova 27' && !b.clienteId &&
      pe.encomenda === true && pe.nome === 'Troféu do Time 27' && pe.estoque === -2 && pe.acabamento === true && pe.etapasAcabamento === 'lixar e pintar' && it.produtoNome === 'Troféu do Time 27' && it.custoUnit === 0 &&
      ord.produtoId === pe.id && ord.vendaId === v.id && ord.prazo === dia40(3) && ord.qtd === 2 && outras === 1 && fora.produtoId === '' && fora.produtoNome === 'Frete 27' && gn.produtoId === 'v27-gnomo' &&
      !naLista.produtos && !naLista.vender, { grupos: grupos.length, chaves, b: { entrega: b.entrega, clienteNome: b.clienteNome }, pe, it, ord, outras, fora, gn, naLista });
    const desfazer = botaoAviso37('Desfazer');
    if (desfazer) desfazer.click();
    await pausa(200); await assenta35();
    ok('Novo pedido: o aviso diz o número do pedido e o lugar da ordem na fila, com Desfazer, que tira o pedido, a ordem (ainda na fila) e a peça escrita, e devolve o estoque',
      /^Pedido nº \d+ registrado\. Ordem na fila: (é a próxima|no fim|\d+º lugar)\./.test(aviso) && !!desfazer && !noBanco('vendas', v.id) && !noBanco('ordens', 'pv-' + v.id + '-0') && !noBanco('produtos', pe.id) &&
      noBanco('produtos', 'v27-gnomo').estoque === 9 && avisos32().some(t => /^Desfeito: o pedido nº \d+ saiu, e a ordem dele também\./.test(t)), { aviso, desfazer: !!desfazer, ainda: !!noBanco('vendas', v.id), gnomo: noBanco('produtos', 'v27-gnomo').estoque });
    await limpaTudo41();
  });

  await tenta(['Novo pedido: o produto do catálogo sem peça pronta suficiente pergunta "Produzir as que faltam" / "Registrar sem produzir" (com as já na fila do produto): produzir cria a ordem do que falta (a quantidade − o estoque), ligada ao pedido, com a entrega; sem produzir, nenhuma ordem',
    'Novo pedido: com peça para fazer e sem data, o salvar lembra uma vez que ela vai para o fim da fila ("Salvar sem data" grava; o atalho Sem data já responde; com a fila pela data desligada, não lembra)'], async () => {
    put('produtos', { ...byId('produtos', 'v27-chav'), estoque: 1 }); novaOrdem({ id: 'v27-repor2', produtoId: 'v27-chav', qtd: 2 });
    await pausa(100); await assenta35();
    let antes = idsVendas41();
    comNovaVenda('v27-chav', 4); campo37('entrega', dia40(2));
    FORM.form.requestSubmit(); await pausa(80);
    const q1 = pergunta41();
    responde41('Produzir as que faltam'); await pausa(200); await assenta35();
    const v1 = novaDe41(antes)[0] || {}, o1 = S.ordens.filter(o => o.vendaId === v1.id).map(o => [o.id === 'pv-' + v1.id + '-0', o.produtoId, o.qtd, o.prazo].join(':'));
    put('produtos', { ...byId('produtos', 'v27-chav'), estoque: 0 }); await pausa(100);
    antes = idsVendas41();
    comNovaVenda('v27-chav', 2); FORM.form.requestSubmit(); await pausa(80);
    responde41('Registrar sem produzir'); await pausa(200); await assenta35();
    const v2 = novaDe41(antes)[0] || {}, o2 = S.ordens.filter(o => o.vendaId === v2.id).length;
    ok('Novo pedido: o produto do catálogo sem peça pronta suficiente pergunta "Produzir as que faltam" / "Registrar sem produzir" (com as já na fila do produto): produzir cria a ordem do que falta (a quantidade − o estoque), ligada ao pedido, com a entrega; sem produzir, nenhuma ordem',
      !!q1 && q1.titulo === 'Faltam peças prontas' && /Chaveiro 27: há 1 pronta e o pedido tem 4\. Faltam 3 \(2 já na fila do produto\)\./.test(q1.texto) && q1.botoes.join('|') === 'Registrar sem produzir|Produzir as que faltam' &&
      o1.join() === `true:v27-chav:3:${dia40(2)}` && !!v2.id && o2 === 0, { q1, o1, v2: v2.id, o2 });
    // o lembrete da data (uma vez)
    antes = idsVendas41();
    comNovaVenda(undefined, undefined, { nome: 'Troféu Sem Data 27' }); esc41(col41(0, 'precoUnit'), '50');
    FORM.form.requestSubmit(); await pausa(80);
    const lembrou = pergunta41();
    responde41('Escolher a data'); await pausa(60);
    const voltou = !!FORM && !FORM.form.hidden && !pergunta41();
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const gravou1 = novaDe41(antes).length === 1 && !pergunta41();
    antes = idsVendas41();
    comNovaVenda(undefined, undefined, { nome: 'Troféu Sem Data B 27' }); esc41(col41(0, 'precoUnit'), '50');
    $$('#com-at-entrega .op-chip', FORM.form).find(b => b.dataset.dias === '-1').click();
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const semData = novaDe41(antes).length === 1 && !pergunta41();
    await liga40(false);
    antes = idsVendas41();
    comNovaVenda(undefined, undefined, { nome: 'Troféu Sem Data C 27' }); esc41(col41(0, 'precoUnit'), '50');
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const desligada = novaDe41(antes).length === 1 && !pergunta41();
    await liga40(true);
    ok('Novo pedido: com peça para fazer e sem data, o salvar lembra uma vez que ela vai para o fim da fila ("Salvar sem data" grava; o atalho Sem data já responde; com a fila pela data desligada, não lembra)',
      !!lembrou && lembrou.titulo === 'Sem data de entrega' && lembrou.botoes.join('|') === 'Escolher a data|Salvar sem data' && voltou && gravou1 && semData && desligada, { lembrou, voltou, gravou1, semData, desligada });
    await limpaTudo41();
  });

  await tenta(['Novo pedido: o pedido igual com o cliente escrito (a mesma encomenda salva de novo) pergunta antes, e "Não registrar" não grava nada'], async () => {
    const fazer = async () => { comNovaVenda(undefined, undefined, { nome: 'Troféu Igual 27' }); esc41(campoDoForm(FORM.form, 'clienteNome'), 'Mateus Igual 27'); esc41(col41(0, 'precoUnit'), '50'); campo37('entrega', dia40(4)); FORM.form.requestSubmit(); await pausa(200); await assenta35(); };
    const antes = idsVendas41();
    await fazer(); await fazer();
    const p = pergunta41();
    if (p) responde41('Não registrar');
    await pausa(150); await assenta35();
    ok('Novo pedido: o pedido igual com o cliente escrito (a mesma encomenda salva de novo) pergunta antes, e "Não registrar" não grava nada',
      !!p && p.titulo === 'Pedido igual' && /para Mateus Igual 27/.test(p.texto) && novaDe41(antes).length === 1 && S.ordens.filter(o => (byId('produtos', o.produtoId) || {}).nome === 'Troféu Igual 27').length === 1, { p, n: novaDe41(antes).length });
    await limpaTudo41();
  });

  await tenta(['Novo pedido: a calculadora da peça abre por cima do pedido na linha da peça escrita (com o nome e a quantidade dela), sugere o preço pelo canal do pedido (com as taxas dele: precoNoCanal) e "Usar no pedido" põe o preço e a conta naquela linha, com o acabamento; a checagem de nome igual ignora as peças escritas'], async () => {
    put('produtos', pecaEscrita('v27-calc-esc', 'Troféu Calc 27', null, null)); await pausa(100);
    comNovaVenda();
    const f = FORM.form;
    f.elements.canalId.value = 'shopee'; f.elements.canalId.dispatchEvent(new Event('input', { bubbles: true }));
    nomeLinha41(0, 'Troféu Calc 27'); esc41(col41(0, 'qtd'), '3');
    $('.com-pv-esc [data-k="calc"]', linha41(0)).click();
    const C = FORM, sobre = !!C.baixo && C.o.saveLabel === 'Usar no pedido', nome0 = campoDoForm(C.form, 'nome').value, qtd0 = campoDoForm(C.form, 'qtd').value;
    const pr = C.form.querySelector('[data-rows="materiais"] .row'); naLinha39(pr, 'filamentoId').value = 'v27-f'; digita39(naLinha39(pr, 'pesoG'), '50'); digita39(campoDoForm(C.form, 'horas'), '2');
    const ac = campoDoForm(C.form, 'acabamento'); ac.checked = true; ac.dispatchEvent(new Event('input', { bubbles: true })); digita39(campoDoForm(C.form, 'etapasAcabamento'), 'pintar');
    const peca = { materiais: [{ filamentoId: 'v27-f', pesoG: 50 }], horas: 2, maoObra: [{ etapa: 'Preparo e embalagem', pessoaId: '', minutos: 10 }], insumos: [], extras: 0 };
    const esperado = arredCentavo(precoNoCanal(peca, byId('canais', 'shopee'), null, custoProduto(peca).custo).sugerido), sug = numTexto(campoDoForm(C.form, 'precoUnit').value);
    const titulo = txt35($('.com-calc-preco h4', C.form)), temCad = !!campoDoForm(C.form, 'cadastrar');
    const cad = campoDoForm(C.form, 'cadastrar'); cad.checked = true; cad.dispatchEvent(new Event('input', { bubbles: true }));
    C.form.requestSubmit(); await pausa(100);
    const semPergunta = !pergunta41(), voltou = FORM && FORM.o.pedido && !FORM.baixo;
    const linha = { nome: col41(0, 'produtoNome').value, qtd: col41(0, 'qtd').value, preco: numTexto(col41(0, 'precoUnit').value), conta: contaDoItem(col41(0, 'conta').value), acab: col41(0, 'acab').value, etapas: col41(0, 'etapas').value, pid: col41(0, 'produtoId').value };
    const cadastrado = produtosDoCatalogo().find(p => p.nome === 'Troféu Calc 27');
    fechar35();
    ok('Novo pedido: a calculadora da peça abre por cima do pedido na linha da peça escrita (com o nome e a quantidade dela), sugere o preço pelo canal do pedido (com as taxas dele: precoNoCanal) e "Usar no pedido" põe o preço e a conta naquela linha, com o acabamento; a checagem de nome igual ignora as peças escritas',
      sobre && nome0 === 'Troféu Calc 27' && qtd0 === '3' && esperado > 0 && sug === esperado && titulo === 'Preço em Shopee' && temCad && semPergunta && voltou &&
      linha.nome === 'Troféu Calc 27' && linha.qtd === '3' && linha.preco === esperado && !!linha.conta && linha.conta.horas === 2 && linha.acab === '1' && linha.etapas === 'pintar' &&
      !!cadastrado && linha.pid === cadastrado.id && cadastrado.acabamento === true && num((cadastrado.precos || {}).shopee) === esperado, { sobre, nome0, qtd0, esperado, sug, titulo, temCad, semPergunta, voltou, linha, cadastrado: cadastrado && cadastrado.precos });
    if (cadastrado) rm('produtos', cadastrado.id);
    rm('produtos', 'v27-calc-esc'); novoGrupo(); await pausa(100); await assenta35();
  });

  await tenta(['Vender: a peça escrita que sobrou pronta aparece ("peça escrita") e a escondida sem estoque não; o nome escrito que não está na lista vira \'Vender “…”\', que abre a venda com o produto escrito; o mesmo nome de uma peça que sobrou usa essa peça (nenhuma peça nova)'], async () => {
    put('produtos', { ...pecaEscrita('v27-sobra', 'Troféu Sobrou 27', null, null), estoque: 2 }); put('produtos', pecaEscrita('v27-oculta', 'Troféu Oculto 27', null, null));
    await pausa(100); await assenta35();
    comVender();
    const lista = $$('#modal .com-item').map(b => b.dataset.id), sub = txt35($('#modal .com-item[data-id="v27-sobra"] small'));
    const q = $('#comVq'); q.value = 'Medalha Escrita 27'; q.oninput();
    const botao = $('#comVescrito'), mostra = !!botao && !botao.hidden, rot = txt35(botao);
    q.value = 'troféu sobrou 27'; q.oninput(); const igualEsconde = $('#comVescrito').hidden;
    q.value = 'Medalha Escrita 27'; q.oninput();
    comVenderEscrito();
    const abriu = FORM && FORM.o.pedido ? [col41(0, 'produtoNome').value, col41(0, 'produtoId').value, document.activeElement && document.activeElement.dataset.col] : null;
    fechar35();
    const antesP = S.produtos.length, antes = idsVendas41();
    comNovaVenda(); nomeLinha41(0, 'TROFÉU sobrou 27'); esc41(col41(0, 'precoUnit'), '60');
    const reconhece = col41(0, 'produtoId').value;
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const v = novaDe41(antes)[0] || {}, usou = ((v.itens || [])[0] || {}).produtoId;
    ok('Vender: a peça escrita que sobrou pronta aparece ("peça escrita") e a escondida sem estoque não; o nome escrito que não está na lista vira \'Vender “…”\', que abre a venda com o produto escrito; o mesmo nome de uma peça que sobrou usa essa peça (nenhuma peça nova)',
      lista.includes('v27-sobra') && !lista.includes('v27-oculta') && /peça escrita/.test(sub) && mostra && rot.startsWith('Vender “Medalha Escrita 27”') && igualEsconde &&
      !!abriu && abriu[0] === 'Medalha Escrita 27' && abriu[1] === '' && abriu[2] === 'precoUnit' && reconhece === 'v27-sobra' && usou === 'v27-sobra' && S.produtos.length === antesP && byId('produtos', 'v27-sobra').estoque === 1,
      { lista, sub, mostra, rot, igualEsconde, abriu, reconhece, usou, n: [S.produtos.length, antesP] });
    await limpaTudo41(); rm('produtos', 'v27-sobra'); novoGrupo(); await pausa(100); await assenta35();
  });

  await tenta(['Pedidos: a coluna Situação mostra como está a ordem (Na fila, Imprimindo, Pronta) e a entrega ("Entrega" com o dia; passou do dia e não ficou pronta: "Entrega atrasada"); a coluna Cliente mostra o cliente escrito',
    'Detalhes do pedido: a Entrega e a Produção (as ordens e como estão); "Mudar a entrega" muda o pedido e as ordens abertas de uma vez; "Produzir" cria as ordens do que falta (código fixo, ligadas ao pedido, com a entrega); "Guardar em Produtos" põe a peça escrita no catálogo'], async () => {
    const pe = put('produtos', pecaEscrita('v27-det', 'Placa Detalhe 27', null, null));
    const v = registrarVenda({ data: hoje(), canalId: 'direta', clienteNome: 'Elis Detalhe 27', entrega: dia40(-1), itens: [{ produtoId: pe.id, qtd: 1, precoUnit: 30, custoUnit: 0 }, { produtoId: 'v27-chav', qtd: 2, precoUnit: 12 }] });
    const o = novaOrdem({ id: codigoDoPedido('pv-', v.id, 0), produtoId: pe.id, qtd: 1, vendaId: v.id, prazo: dia40(-1) });
    await pausa(150); await assenta35();
    comIrParaMes(hoje()); await tela35('vendas');
    const tr = $$('#comPainelMes tbody tr').find(x => x.textContent.includes('Placa Detalhe 27')), sit = tr ? txt35(tr.children[10]) : '', cli = tr ? txt35(tr.children[4]) : '';
    ok('Pedidos: a coluna Situação mostra como está a ordem (Na fila, Imprimindo, Pronta) e a entrega ("Entrega" com o dia; passou do dia e não ficou pronta: "Entrega atrasada"); a coluna Cliente mostra o cliente escrito',
      /Na fila/.test(sit) && new RegExp('Entrega atrasada ' + opDia(dia40(-1))).test(sit) && cli === 'Elis Detalhe 27', { sit, cli });
    comDetalhesVenda(v.id);
    const det = txt35($('#modal .caixa')), temProduzir = /Falta produzir: 2× Chaveiro 27\./.test(det);
    // Mudar a entrega: o pedido e a ordem aberta
    $$('#modal .com-ent button').find(b => /Mudar a entrega/.test(b.textContent)).click();
    const mudar = titulo35(), n0 = seqGrupo;
    campo37('entrega', dia40(6)); FORM.form.requestSubmit();
    const umGrupo = FILA.filter(g => g.n > n0 && g.ops.size).length === 1;
    await pausa(200); await assenta35();
    const ent = [(noBanco('vendas', v.id) || {}).entrega, (noBanco('ordens', o.id) || {}).prazo].join('|'), voltouDet = /Pedido nº/.test(titulo35());
    // Produzir o que falta
    const bp = $$('#modal .com-falta button').find(b => b.textContent === 'Produzir'); if (bp) bp.click();
    await pausa(200); await assenta35();
    const nova = noBanco('ordens', codigoDoPedido('pv-', v.id, 1)) || {};
    // Guardar em Produtos
    const bg = $$('#modal .com-guardar').find(b => b.dataset.p === pe.id); if (bg) bg.click();
    await pausa(200); await assenta35();
    const guardado = noBanco('produtos', pe.id) || {}, naLista = produtosDoCatalogo().some(p => p.id === pe.id);
    fechar35();
    ok('Detalhes do pedido: a Entrega e a Produção (as ordens e como estão); "Mudar a entrega" muda o pedido e as ordens abertas de uma vez; "Produzir" cria as ordens do que falta (código fixo, ligadas ao pedido, com a entrega); "Guardar em Produtos" põe a peça escrita no catálogo',
      /Entregar até/.test(det) && /Produção1× Placa Detalhe 27/.test(det) && /Na fila/.test(det) && temProduzir && /^Mudar a entrega/.test(mudar) && umGrupo && ent === `${dia40(6)}|${dia40(6)}` && voltouDet &&
      nova.produtoId === 'v27-chav' && nova.qtd === 2 && nova.vendaId === v.id && nova.prazo === dia40(6) && !('encomenda' in guardado) && naLista, { det: det.slice(0, 300), mudar, umGrupo, ent, voltouDet, nova, guardado: guardado.encomenda, naLista });
    await limpaTudo41(); rm('produtos', pe.id); novoGrupo(); await pausa(100); await assenta35();
  });

  await tenta(['Excluir pedido: com ordens dele que ainda não começaram, pergunta se elas saem da fila; "Excluir e tirar da fila" tira as da fila e a peça escrita que só ele usava; a que já imprime fica; sem ordens, a pergunta de sempre'], async () => {
    const pe = put('produtos', pecaEscrita('v27-exc', 'Placa Excluir 27', null, null)), pe2 = put('produtos', pecaEscrita('v27-exc2', 'Placa Imprime 27', null, null));
    const v = registrarVenda({ data: hoje(), canalId: 'direta', itens: [{ produtoId: pe.id, qtd: 1, precoUnit: 30, custoUnit: 0 }, { produtoId: pe2.id, qtd: 1, precoUnit: 30, custoUnit: 0 }] });
    const a = novaOrdem({ id: codigoDoPedido('pv-', v.id, 0), produtoId: pe.id, qtd: 1, vendaId: v.id }), b = novaOrdem({ id: codigoDoPedido('pv-', v.id, 1), produtoId: pe2.id, qtd: 1, vendaId: v.id }); iniciarOrdem(b);
    await pausa(150); await assenta35(); limparAvisos();
    comExcluirVenda(v.id);
    const p = pergunta41();
    responde41('Excluir e tirar da fila'); await pausa(200); await assenta35();
    ok('Excluir pedido: com ordens dele que ainda não começaram, pergunta se elas saem da fila; "Excluir e tirar da fila" tira as da fila e a peça escrita que só ele usava; a que já imprime fica; sem ordens, a pergunta de sempre',
      !!p && p.titulo === 'Excluir o pedido' && /A ordem dele que já começou continua na Produção\./.test(p.texto) && /A ordem dele que ainda não começou pode sair da fila junto\./.test(p.texto) &&
      p.botoes.join('|') === 'Excluir e tirar da fila|Excluir e deixar na fila|Cancelar' && !noBanco('vendas', v.id) && !noBanco('ordens', a.id) && !!noBanco('ordens', b.id) && !noBanco('produtos', pe.id) && !!noBanco('produtos', pe2.id) &&
      avisos32().some(t => /^Pedido excluído\..*A ordem saiu da fila\./.test(t)), { p, v: !!noBanco('vendas', v.id), a: !!noBanco('ordens', a.id), b: !!noBanco('ordens', b.id), pe: !!noBanco('produtos', pe.id), avisos: avisos32() });
    await limpaTudo41(); rm('produtos', pe2.id); novoGrupo(); await pausa(100); await assenta35();
  });

  await tenta(['Orçamento: o Produzir cria também as ordens das peças calculadas (a peça escrita com a conta) e pergunta quais itens escritos sem conta vão para a impressora (nada vem marcado; o marcado vira peça escrita sem tempo); os códigos do catálogo são os de sempre; só itens escritos sem nenhum marcado: o orçamento fica marcado e o Painel para de lembrar',
    'Orçamento: o lembrete do Painel "aprovado, sem ordens" conta as peças calculadas e os itens escritos, e continua depois do "Registrar venda" quando nenhuma ordem foi criada'], async () => {
    const conta = contaDoItem({ materiais: [{ filamentoId: 'v27-f', pesoG: 40 }], horas: 3, maoObra: [], insumos: [], extras: 0, custo: 9.5, em: hoje() });
    const orc = (id, numero, itens, extra = {}) => put('orcamentos', { id, numero, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Elis Orç 27', prazo: '', pagamento: '', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false, itens, ...extra });
    orc('v27-orc', 2701, [{ produtoId: 'v27-vaso', descricao: 'Vaso Grande 27', qtd: 2, precoUnit: 40 }, { produtoId: '', descricao: 'Troféu Calc Orç 27', qtd: 1, precoUnit: 90, conta }, { produtoId: '', descricao: 'Modelagem', qtd: 1, precoUnit: 50 }, { produtoId: '', descricao: 'Placa Escrita Orç 27', qtd: 3, precoUnit: 20 }]);
    orc('v27-orc2', 2702, [{ produtoId: '', descricao: 'Frete Orç 27', qtd: 1, precoUnit: 25 }]);
    orc('v27-orc3', 2703, [{ produtoId: '', descricao: 'Troféu Lembrete 27', qtd: 1, precoUnit: 40 }]);
    await pausa(150); await assenta35(); await tela35('painel');
    const lembra = opItensAtencao().filter(x => x.k === 'orcamento').map(x => x.b.id).sort().join();
    comFaturarOrcamento('v27-orc3'); campo37('entrega', dia40(5)); FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const depoisVenda = opItensAtencao().some(x => x.k === 'orcamento' && x.b.id === 'v27-orc3');
    ok('Orçamento: o lembrete do Painel "aprovado, sem ordens" conta as peças calculadas e os itens escritos, e continua depois do "Registrar venda" quando nenhuma ordem foi criada',
      lembra === 'v27-orc,v27-orc2,v27-orc3' && depoisVenda, { lembra, depoisVenda });
    await tela35('orcamentos'); limparAvisos();
    comProduzirOrcamento('v27-orc');
    const f = FORM.form, lista = txt35($('.com-prod-itens', f)), esc = $$('.com-prod-esc input[data-k]', f).map(c => [txt35(c.parentElement), c.checked]), salvar0 = txt35($('button[type=submit]', f));
    const marcar = $$('.com-prod-esc input[data-k]', f).find(c => /Placa Escrita Orç 27/.test(c.parentElement.textContent)); marcar.checked = true; marcar.dispatchEvent(new Event('input', { bubbles: true }));
    const salvar1 = txt35($('button[type=submit]', f));
    $$('#com-prod-prazos .op-chip', f).find(b => b.dataset.dias === '7').click();
    f.requestSubmit(); await pausa(200); await assenta35();
    const cat = noBanco('ordens', 'orc-v27-orc-0') || {}, kCalc = 1, kEsc = 3;
    const pCalc = noBanco('produtos', codigoDoPedido('pe-o', 'v27-orc', kCalc)) || {}, oCalc = noBanco('ordens', codigoDoPedido('orc-', 'v27-orc', 'e' + kCalc)) || {};
    const pEsc = noBanco('produtos', codigoDoPedido('pe-o', 'v27-orc', kEsc)) || {}, oEsc = noBanco('ordens', codigoDoPedido('orc-', 'v27-orc', 'e' + kEsc)) || {};
    const modelagem = S.produtos.some(p => p.nome === 'Modelagem'), marcado = (noBanco('orcamentos', 'v27-orc') || {}).ordensGeradas === true;
    comProduzirOrcamento('v27-orc2');
    const salvarNada = txt35($('#modal.open button[type=submit]'));
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const o2 = noBanco('orcamentos', 'v27-orc2') || {}, semLembrar = !opItensAtencao().some(x => x.k === 'orcamento' && x.b.id === 'v27-orc2'), ordens2 = S.ordens.filter(x => x.orcamentoId === 'v27-orc2').length;
    ok('Orçamento: o Produzir cria também as ordens das peças calculadas (a peça escrita com a conta) e pergunta quais itens escritos sem conta vão para a impressora (nada vem marcado; o marcado vira peça escrita sem tempo); os códigos do catálogo são os de sempre; só itens escritos sem nenhum marcado: o orçamento fica marcado e o Painel para de lembrar',
      /2× Vaso Grande 27/.test(lista) && /1× Troféu Calc Orç 27 \(peça calculada\)/.test(lista) && esc.map(x => x[0] + ':' + x[1]).join('|') === '1× Modelagem:false|3× Placa Escrita Orç 27:false' && salvar0 === 'Criar 2 ordens' && salvar1 === 'Criar 3 ordens' &&
      cat.produtoId === 'v27-vaso' && cat.prazo === dia40(7) && pCalc.encomenda === true && JSON.stringify(pCalc.materiais) === JSON.stringify(conta.materiais) && pCalc.horas === 3 && oCalc.produtoId === pCalc.id && oCalc.orcamentoId === 'v27-orc' && oCalc.prazo === dia40(7) &&
      pEsc.encomenda === true && pEsc.horas === 0 && pEsc.materiais.length === 0 && oEsc.produtoId === pEsc.id && oEsc.qtd === 3 && !modelagem && marcado &&
      salvarNada === 'Nada vai para a impressora' && o2.ordensGeradas === true && o2.semProducao === true && semLembrar && ordens2 === 0,
      { lista, esc, salvar0, salvar1, cat, pCalc, oCalc, pEsc, oEsc, modelagem, marcado, salvarNada, o2, semLembrar, ordens2 });
    await limpaTudo41();
  });

  await tenta(['Orçamento: a venda leva o cliente escrito (vendas.clienteNome) e a entrega (o dia das ordens do orçamento; sem ordens, a janela pergunta "Entregar até"); o item que o Produzir mandou para a impressora sai do estoque da peça escrita dele; o Produzir depois da venda liga o item escrito da venda à peça nova'], async () => {
    const orc = (id, numero, itens) => put('orcamentos', { id, numero, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Mateus Orç 27', prazo: '', pagamento: '', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false, itens });
    orc('v27-fat', 2711, [{ produtoId: '', descricao: 'Placa Fat 27', qtd: 2, precoUnit: 20 }]);
    orc('v27-fat2', 2712, [{ produtoId: '', descricao: 'Placa Depois 27', qtd: 1, precoUnit: 20 }]);
    await pausa(150); await assenta35(); await tela35('orcamentos');
    comProduzirOrcamento('v27-fat'); const c = $('#modal.open .com-prod-esc input[data-k]'); c.checked = true; c.dispatchEvent(new Event('input', { bubbles: true }));
    campo37('prazo', dia40(4)); FORM.form.requestSubmit(); await pausa(200); await assenta35();
    comFaturarOrcamento('v27-fat');
    const semCampo = !campoDoForm(FORM.form, 'entrega'), previa = previa41();
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const v = S.vendas.find(x => x.orcamentoId === 'v27-fat') || {}, pe = byId('produtos', codigoDoPedido('pe-o', 'v27-fat', 0)) || {};
    // sem ordens: a janela pergunta a entrega; o Produzir depois liga o item escrito à peça nova
    comFaturarOrcamento('v27-fat2');
    const temCampo = !!campoDoForm(FORM.form, 'entrega');
    $$('#com-at-entrega .op-chip', FORM.form).find(b => b.dataset.dias === '3').click();
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const v2 = S.vendas.find(x => x.orcamentoId === 'v27-fat2') || {}, avulso = ((v2.itens || [])[0] || {}).produtoId;
    comProduzirOrcamento('v27-fat2'); const c2 = $('#modal.open .com-prod-esc input[data-k]'); c2.checked = true; c2.dispatchEvent(new Event('input', { bubbles: true }));
    FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const pe2 = byId('produtos', codigoDoPedido('pe-o', 'v27-fat2', 0)) || {}, ligado = ((noBanco('vendas', v2.id) || {}).itens || [])[0] || {};
    ok('Orçamento: a venda leva o cliente escrito (vendas.clienteNome) e a entrega (o dia das ordens do orçamento; sem ordens, a janela pergunta "Entregar até"); o item que o Produzir mandou para a impressora sai do estoque da peça escrita dele; o Produzir depois da venda liga o item escrito da venda à peça nova',
      semCampo && new RegExp('Entregar até \\(o dia das ordens\\)' + dataBR(dia40(4)).replace(/\//g, '\\/')).test(previa) && v.clienteNome === 'Mateus Orç 27' && !v.clienteId && v.entrega === dia40(4) &&
      ((v.itens || [])[0] || {}).produtoId === pe.id && pe.estoque === -2 && temCampo && v2.entrega === dia40(3) && avulso === '' && ligado.produtoId === pe2.id && pe2.estoque === -1,
      { semCampo, previa, v: { clienteNome: v.clienteNome, entrega: v.entrega, item: (v.itens || [])[0] }, pe: pe.estoque, temCampo, v2: v2.entrega, avulso, ligado, pe2: pe2.estoque });
    await limpaTudo41();
  });

  await tenta(['Nova ordem: abre sem nenhum produto no catálogo, já em "Outra peça (escrever)", com o nome da peça e, recolhidos, o tempo, o filamento e o acabamento; salvar só com o nome cria a peça escrita (sem tempo) e a ordem na mesma gravação, com Desfazer; a mesma peça de novo pergunta (ordem igual pelo nome)',
    'Nova ordem: com catálogo, "Outra peça (escrever)" mostra o nome e o custo recolhido, a prévia conta o tempo preenchido e o acabamento vai para a peça; editar a ordem de uma peça escrita mantém a peça na lista'], async () => {
    const guardados = S.produtos.filter(p => !ehPecaEscrita(p)).map(p => copia(p));
    guardados.forEach(p => rm('produtos', p.id)); novoGrupo(); await pausa(100); await assenta35(); await tela35('producao');
    const vazio = txt35($('#main'));
    opNovaOrdem();
    const f = FORM.form, sel = campoDoForm(f, 'produtoId').value, nome = campoDoForm(f, 'nomePeca'), nomeVisivel = !!nome && !nome.closest('.grid > div').hidden, det = $('.op-outra-custo', f), foco = document.activeElement === nome;
    const recolhido = !!det && !det.hidden && !det.open && !!det.querySelector('[data-rows="materiais"]') && !!det.querySelector('[name="horas"]') && !!det.querySelector('[name="acabamento"]');
    esc41(nome, 'Chaveiro Escrito 27'); esc41(campoDoForm(f, 'qtd'), '5');
    const n0 = seqGrupo;
    f.requestSubmit();
    const umGrupo = FILA.filter(g => g.n > n0 && g.ops.size).length === 1;
    await pausa(200); await assenta35();
    const o = S.ordens.find(x => (byId('produtos', x.produtoId) || {}).nome === 'Chaveiro Escrito 27') || {}, p = byId('produtos', o.produtoId) || {};
    opNovaOrdem(); esc41(campoDoForm(FORM.form, 'nomePeca'), 'chaveiro  escrito 27'); esc41(campoDoForm(FORM.form, 'qtd'), '5'); FORM.form.requestSubmit(); await pausa(120);
    const igual = pergunta41(); if (igual) responde41('Não criar'); await pausa(100);
    guardados.forEach(x => put('produtos', x)); novoGrupo(); await pausa(150); await assenta35();
    ok('Nova ordem: abre sem nenhum produto no catálogo, já em "Outra peça (escrever)", com o nome da peça e, recolhidos, o tempo, o filamento e o acabamento; salvar só com o nome cria a peça escrita (sem tempo) e a ordem na mesma gravação, com Desfazer; a mesma peça de novo pergunta (ordem igual pelo nome)',
      /Nenhuma ordem na fila/.test(vazio) && !/cadastre primeiro um produto/.test(vazio) && sel === '__outra' && nomeVisivel && recolhido && foco && umGrupo && p.encomenda === true && p.horas === 0 && p.materiais.length === 0 &&
      o.qtd === 5 && !!igual && igual.titulo === 'Ordem igual' && S.ordens.filter(x => (byId('produtos', x.produtoId) || {}).nome === 'Chaveiro Escrito 27').length === 1,
      { vazio: vazio.slice(0, 120), sel, nomeVisivel, recolhido, foco, umGrupo, p, o: o.qtd, igual });
    // com catálogo: Outra peça, a prévia com o tempo e o acabamento
    opNovaOrdem();
    const g = FORM.form, escondido = campoDoForm(g, 'nomePeca').closest('.grid > div').hidden && $('.op-outra-custo', g).hidden;
    $('.op-outra-b', g).click();
    const mostrou = !campoDoForm(g, 'nomePeca').closest('.grid > div').hidden && !$('.op-outra-custo', g).hidden;
    esc41(campoDoForm(g, 'nomePeca'), 'Luminária Escrita 27');
    const pr = g.querySelector('[data-rows="materiais"] .row'); naLinha39(pr, 'filamentoId').value = 'v27-f'; digita39(naLinha39(pr, 'pesoG'), '80'); digita39(campoDoForm(g, 'horas'), '3');
    const ac = campoDoForm(g, 'acabamento'); ac.checked = true; ac.dispatchEvent(new Event('input', { bubbles: true })); digita39(campoDoForm(g, 'etapasAcabamento'), 'montar');
    const prev = previa41();
    g.requestSubmit(); await pausa(200); await assenta35();
    const o2 = S.ordens.find(x => (byId('produtos', x.produtoId) || {}).nome === 'Luminária Escrita 27') || {}, p2 = byId('produtos', o2.produtoId) || {};
    opEditarOrdem(o2.id);
    const opcoes = [...campoDoForm(FORM.form, 'produtoId').options].map(x => x.value + ':' + x.textContent), valor = campoDoForm(FORM.form, 'produtoId').value;
    fechar35();
    ok('Nova ordem: com catálogo, "Outra peça (escrever)" mostra o nome e o custo recolhido, a prévia conta o tempo preenchido e o acabamento vai para a peça; editar a ordem de uma peça escrita mantém a peça na lista',
      escondido && mostrou && /Tempo de impressão3h/.test(prev) && /Esta peça passa por acabamento \(montar\)/.test(prev) && p2.encomenda === true && p2.horas === 3 && JSON.stringify(p2.materiais) === JSON.stringify([{ filamentoId: 'v27-f', pesoG: 80 }]) &&
      p2.acabamento === true && p2.etapasAcabamento === 'montar' && valor === p2.id && opcoes.some(x => x === p2.id + ':Luminária Escrita 27 (peça escrita)') && !opcoes.some(x => /Chaveiro Escrito 27/.test(x)),
      { escondido, mostrou, prev: prev.slice(0, 300), p2, valor, opcoes: opcoes.slice(0, 4) });
    await limpaTudo41();
  });

  await tenta(['Listas de escolher: Produtos, a lista de produtos do orçamento, o Buscar ou fazer, a falha avulsa e o Acertar estoque mostram só o catálogo (o Acertar e as Peças prontas, também a peça escrita que sobrou); a peça escrita escolhida numa janela continua na lista dela',
    'Excluir: a contagem do filamento, do insumo, da pessoa e do canal separa as peças sob encomenda (só o catálogo barra o filamento e o insumo; a pergunta diz as peças sob encomenda); a ordem mostra o pedido e o cliente (pela ligação)'], async () => {
    const pe = put('produtos', pecaEscrita('v27-lst', 'Peça Lista Oculta 27', { materiais: [{ filamentoId: 'v27-f2', pesoG: 10 }], maoObra: [{ etapa: 'x', pessoaId: 'v27-pe', minutos: 5 }], insumos: [{ insumoId: 'v27-i', qtd: 1 }] }, null));
    const sobra = put('produtos', { ...pecaEscrita('v27-lst2', 'Peça Lista Sobra 27', null, null), estoque: 3 });
    put('canais', { ...byId('canais', 'ml') }); put('produtos', { ...pe, precos: { ml: 10 } });
    await pausa(150); await assenta35();
    await tela35('produtos'); const produtos = $('#main').textContent;
    comEditarOrcamento(); const orc = [...$('[data-rows="itens"] [data-col="produtoId"]', FORM.form).options].map(x => x.value); fechar35();
    const busca = iniProcurar('peça lista').map(x => x.t);
    opNovaFalha(); const falha = [...campoDoForm(FORM.form, 'produtoId').options].map(x => x.value); fechar35();
    opNovaFalha(pe.id); const falhaDela = [...campoDoForm(FORM.form, 'produtoId').options].map(x => x.value); fechar35();
    cadAcertarEscolher(); cadAcertarFiltro('prod'); const acertar = $$('#cadAl button').map(b => b.dataset.id); fechar35();
    comIrParaMes(hoje()); await tela35('vendas'); const prontas = $$('#cad-tab-prod tbody tr').map(tr => tr.textContent).join(' ');
    ok('Listas de escolher: Produtos, a lista de produtos do orçamento, o Buscar ou fazer, a falha avulsa e o Acertar estoque mostram só o catálogo (o Acertar e as Peças prontas, também a peça escrita que sobrou); a peça escrita escolhida numa janela continua na lista dela',
      !produtos.includes('Peça Lista Oculta 27') && !produtos.includes('Peça Lista Sobra 27') && !orc.includes(pe.id) && !orc.includes(sobra.id) && orc.includes('v27-vaso') && !busca.some(t => /Peça Lista/.test(t)) &&
      !falha.includes(pe.id) && falha.includes('v27-vaso') && falhaDela.includes(pe.id) && !acertar.includes(pe.id) && acertar.includes(sobra.id) && prontas.includes('Peça Lista Sobra 27') && !prontas.includes('Peça Lista Oculta 27'),
      { produtos: produtos.includes('Peça Lista'), orc, busca, falha: falha.includes(pe.id), falhaDela: falhaDela.includes(pe.id), acertar, prontas: prontas.includes('Sobra'), oculta: prontas.includes('Oculta') });
    // as contagens ao excluir
    const msgs = [];
    window.confirm = m => { msgs.push(m); return false; };
    cadExcluirFilamento('v27-f2'); cadExcluirInsumo('v27-i'); gesExcluirPessoa('v27-pe'); gesExcluirCanal('ml');
    window.confirm = () => true;
    put('produtos', { ...byId('produtos', 'v27-gnomo'), materiais: [{ filamentoId: 'v27-f2', pesoG: 5 }] }); await pausa(80); limparAvisos();
    cadExcluirFilamento('v27-f2');
    const barrou = avisos32().find(t => /^Não dá para excluir: PLA Só da Encomenda 27 é usado em 1 produto\./.test(t)) || '';
    put('produtos', { ...byId('produtos', 'v27-gnomo'), materiais: [{ filamentoId: 'v27-f', pesoG: 20 }] });
    const v = registrarVenda({ data: hoje(), canalId: 'direta', clienteNome: 'Elis Sub 27', itens: [{ produtoId: pe.id, qtd: 1, precoUnit: 10, custoUnit: 0 }] });
    const o = novaOrdem({ produtoId: pe.id, qtd: 1, vendaId: v.id });
    const sub = opSubOrdem(o);
    ok('Excluir: a contagem do filamento, do insumo, da pessoa e do canal separa as peças sob encomenda (só o catálogo barra o filamento e o insumo; a pergunta diz as peças sob encomenda); a ordem mostra o pedido e o cliente (pela ligação)',
      msgs.length === 4 && /Uma peça sob encomenda \(de um pedido\) usa este filamento: ela fica sem ele no custo\./.test(msgs[0]) && /Uma peça sob encomenda \(de um pedido\) usa este insumo/.test(msgs[1]) &&
      /aparece na mão de obra de 1 peça sob encomenda\./.test(msgs[2]) && !/produto têm preço/.test(msgs[3]) && !!barrou && sub === `pedido nº ${v.numero} · Elis Sub 27`, { msgs, barrou, sub });
    await pausa(150); await assenta35();
    await limpaTudo41(); rm('produtos', sobra.id); novoGrupo(); await pausa(100); await assenta35();
  });

  // 41d. versão 27 (parte 2): a peça escrita na produção. A peça escrita sem o tempo e o filamento (a ordem mostra "sem tempo"), o "Tempo e
  // filamento da peça" no Editar ordem (até ela ser impressa), o Concluir que pede o tempo e as gramas de uma peça (também o "Concluir e iniciar a
  // próxima" e o "Uma parte"), o custo da peça escrita acertado no pedido numa gravação à parte da conclusão (o Desfazer volta; recusado porque o
  // pedido mudou no outro aparelho, "Usar o custo da produção" nos detalhes), o aviso "Pronta: …" e o produto do catálogo com o custo do dia da
  // venda. O "outro aparelho" grava direto no banco local. Banco da seção 41.
  fechar35(); limparAvisos();
  await limpaTudo41();
  // as gravações que saem para o banco (os registros de cada grupo), para conferir o que vai junto e o que vai à parte
  const espia41d = () => { const orig = DB.gravarLote, lotes = []; DB.gravarLote = function (gs) { gs.forEach(g => lotes.push(g.ops.map(op => op.c + '/' + op.i).sort())); return orig.apply(this, arguments); };
    return { lotes, fim: () => { DB.gravarLote = orig; } }; };
  const contaNaJanela41d = (horas, pesoG) => { const f = FORM.form, row = f.querySelector('[data-rows="materiais"] .row'); naLinha39(row, 'filamentoId').value = 'v27-f'; digita39(naLinha39(row, 'pesoG'), String(pesoG)); digita39(campoDoForm(f, 'horas'), String(horas)); };
  const pedidoEscrito41d = (id, nome, qtd, outros = []) => {
    const pe = put('produtos', pecaEscrita(codigoDoPedido('pe-', id, 0), nome, null, null));
    const v = registrarVenda({ id, data: hoje(), canalId: 'direta', clienteNome: 'Elis Conta 27', entrega: dia40(2), itens: [{ produtoId: pe.id, qtd, precoUnit: 50, custoUnit: 0 }, ...outros] });
    const o = novaOrdem({ id: codigoDoPedido('pv-', v.id, 0), produtoId: pe.id, qtd, prazo: dia40(2), vendaId: v.id });
    return { pe, v, o };
  };
  const desfazer41d = re => { const t = $$('#toasts .toast').find(x => re.test(x.textContent)), b = t && $$('button', t).find(x => txt35(x) === 'Desfazer'); if (b) b.click(); return !!b; };

  await tenta(['Peça escrita sem tempo: a ordem mostra "sem tempo" na fila (também na linha do celular), no cartão da impressora livre (o Iniciar diz que o Concluir pede), na Próxima e na impressora (o Concluir diz que pede o tempo e o filamento); os detalhes do pedido também; a prévia do Editar ordem diz que dá para deixar para depois'], async () => {
    const { v, o } = pedidoEscrito41d('v27d-v1', 'Troféu Sem Tempo 27', 2);
    put('ordens', { id: 'v27d-cat', produtoId: 'v27-vaso', qtd: 1, status: 'fila', data: hoje(), prazo: dia40(5), clienteId: '', obs: '', criadoEm: ha(5), ordem: Date.now() + 99 });
    await pausa(150); await assenta35(); await tela35('producao');
    const fila = [txt35($(`#op-fila tr[data-ordem="${o.id}"] .op-c-tempo`)), txt35($(`#op-fila tr[data-ordem="${o.id}"] .op-fim-cel`))].join('|'), livre = txt35($('#op-imp'));
    iniciarOrdem(byId('ordens', 'v27d-cat')); novoGrupo(); await pausa(100); await assenta35(); await tela35('producao');
    const prox = txt35($('#op-prox'));
    reabrirOrdem(byId('ordens', 'v27d-cat'), 'fila'); iniciarOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(100); await assenta35(); await tela35('producao');
    const imp = txt35($('#op-imp'));
    reabrirOrdem(byId('ordens', o.id), 'fila'); novoGrupo(); await pausa(100); await assenta35();
    comDetalhesVenda(v.id); const det = txt35($('#modal .caixa')); fechar35();
    opEditarOrdem(o.id); const previa = txt35($('#modal.open #preview')); fechar35();
    ok('Peça escrita sem tempo: a ordem mostra "sem tempo" na fila (também na linha do celular), no cartão da impressora livre (o Iniciar diz que o Concluir pede), na Próxima e na impressora (o Concluir diz que pede o tempo e o filamento); os detalhes do pedido também; a prévia do Editar ordem diz que dá para deixar para depois',
      fila === 'sem tempo|sem tempo' && /Troféu Sem Tempo 27.* sem tempo.*Iniciarsem tempo: o Concluir pede/.test(livre) &&
      /2× Troféu Sem Tempo 27sem tempo · prazo/.test(prox) && /Concluir e iniciar a próximapede o tempo e o filamento · inicia 1× Vaso Grande 27/.test(imp) && /iniciou .* · sem tempo/.test(imp) &&
      /2× Troféu Sem Tempo 27\dº na fila · sem tempo/.test(det) && /Tempo total de impressãosem tempo/.test(previa) && /dá para deixar para depois, o Concluir pede os dois/.test(previa),
      { fila, livre: livre.slice(0, 200), prox: prox.slice(0, 200), imp: imp.slice(0, 260), det: det.slice(0, 400), previa: previa.slice(0, 300) });
    await limpaTudo41();
  });

  await tenta(['Editar ordem: a peça escrita que ainda não foi impressa tem "Tempo e filamento da peça" recolhido no fim (com "sem tempo" no título): o arquivo do fatiador, o filamento e o tempo de uma peça e o acabamento; a prévia conta o que foi digitado; salvar grava na peça na mesma gravação da ordem',
    'Editar ordem: só o que a pessoa mudou em "Tempo e filamento da peça" vai para a peça (o que o outro aparelho mudou nela com a janela aberta fica); a ordem do catálogo e a ordem já impressa não têm o quadro'], async () => {
    const { pe, o } = pedidoEscrito41d('v27d-v2', 'Placa Editar 27', 2);
    put('ordens', { id: 'v27d-cat2', produtoId: 'v27-vaso', qtd: 1, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(5), ordem: Date.now() + 99 });
    await pausa(150); await assenta35();
    opEditarOrdem(o.id);
    const f = FORM.form, det = $('.op-conta', f), titulo = det ? txt35($('summary', det)) : '';
    const tem = !!det && !det.open && !!det.querySelector('[data-rows="materiais"]') && !!det.querySelector('[name="horas"]') && !!det.querySelector('[name="acabamento"]') && !!det.querySelector('[name="etapasAcabamento"]') && !!det.querySelector('#cadFatiadoArq');
    contaNaJanela41d('1,5', 25); digita39(campoDoForm(f, 'obs'), 'junto com a peça');
    const ac = campoDoForm(f, 'acabamento'); ac.checked = true; ac.dispatchEvent(new Event('input', { bubbles: true })); digita39(campoDoForm(f, 'etapasAcabamento'), 'pintar');
    const previa = txt35($('#preview', f));
    const esp = espia41d();
    try { f.requestSubmit(); await pausa(200); await assenta35(); } finally { esp.fim(); }
    const p1 = noBanco('produtos', pe.id) || {}, junto = esp.lotes.some(ks => ks.includes('ordens/' + o.id) && ks.includes('produtos/' + pe.id));
    ok('Editar ordem: a peça escrita que ainda não foi impressa tem "Tempo e filamento da peça" recolhido no fim (com "sem tempo" no título): o arquivo do fatiador, o filamento e o tempo de uma peça e o acabamento; a prévia conta o que foi digitado; salvar grava na peça na mesma gravação da ordem',
      titulo === 'Tempo e filamento da peça (sem tempo)' && tem && /Tempo total de impressão3h/.test(previa) && /Esta peça passa por acabamento \(pintar\)/.test(previa) && junto &&
      JSON.stringify(p1.materiais) === JSON.stringify([{ filamentoId: 'v27-f', pesoG: 25 }]) && p1.horas === 1.5 && p1.acabamento === true && p1.etapasAcabamento === 'pintar' && p1.encomenda === true,
      { titulo, tem, previa: previa.slice(0, 300), lotes: esp.lotes, p1 });
    // só o que mudou: o outro aparelho põe 4 h na peça com a janela aberta; aqui muda só a observação
    opEditarOrdem(o.id);
    const titulo2 = txt35($('.op-conta summary', FORM.form));
    doOutro40b([{ c: 'produtos', i: pe.id, t: 'mudar', p: [{ s: { horas: 4 } }] }]); await pausa(100);
    digita39(campoDoForm(FORM.form, 'obs'), 'cor azul');
    const esp2 = espia41d();
    try { FORM.form.requestSubmit(); await pausa(200); await assenta35(); } finally { esp2.fim(); }
    const p2 = noBanco('produtos', pe.id) || {}, so = esp2.lotes.flat();
    opEditarOrdem('v27d-cat2'); const cat = !$('.op-conta', FORM.form); fechar35();
    const oi = byId('ordens', o.id); iniciarOrdem(oi); novoGrupo(); concluirOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(150); await assenta35();
    opEditarOrdem(o.id); const impressa = !$('.op-conta', FORM.form); fechar35();
    ok('Editar ordem: só o que a pessoa mudou em "Tempo e filamento da peça" vai para a peça (o que o outro aparelho mudou nela com a janela aberta fica); a ordem do catálogo e a ordem já impressa não têm o quadro',
      titulo2 === 'Tempo e filamento da peça (1h30 · 25 g)' && p2.horas === 4 && (noBanco('ordens', o.id) || {}).obs === 'cor azul' && !so.includes('produtos/' + pe.id) && cat && impressa,
      { titulo2, horas: p2.horas, so, cat, impressa });
    await limpaTudo41();
  });

  await tenta(['Concluir: a peça escrita sem o tempo e o filamento abre antes a janela que pede o tempo e as gramas de uma peça (com o arquivo do fatiador, o pedido no texto e a prévia da ordem e do lucro do pedido); sem eles não conclui; Cancelar não muda nada',
    'Concluir: com o tempo e as gramas, a peça fica com eles (numa gravação), a ordem é concluída com o custo da peça pelos valores da Configuração (outra gravação), o aviso diz "Pronta: 2× … para … (pedido nº …)" e o custo da peça escrita no pedido passa a ser o da produção numa terceira gravação (o lucro muda; o Financeiro não)',
    'Concluir: o Desfazer volta a ordem a imprimir e o custo do pedido ao de antes (a peça continua com o tempo e o filamento, para o próximo Concluir)',
    'Concluir: o pedido mudado no outro aparelho recusa só a gravação do acerto (a conclusão entra): o aviso manda usar "Usar o custo da produção", que aparece nos detalhes do pedido com o custo pela produção e acerta, com Desfazer'], async () => {
    const { pe, v, o } = pedidoEscrito41d('v27d-v3', 'Troféu Conta 27', 2);
    iniciarOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(150); await assenta35(); await tela35('producao'); limparAvisos();
    opConcluir(o.id);
    const f = FORM.form, titulo = txt35($('h3', f)), botao = txt35($('button[type=submit]', f)), texto = txt35($('.op-conta-txt', f));
    const campos = !!f.querySelector('#cadFatiadoArq') && !!f.querySelector('[data-rows="materiais"]') && !!f.querySelector('[name="horas"]');
    f.requestSubmit(); await pausa(150);
    const barrou = !!$('#modal.open form') && avisos32().some(t => /^Informe o tempo de impressão e o filamento de uma peça/.test(t)) && byId('ordens', o.id).status === 'imprimindo';
    fechar35(); await pausa(100);
    const cancelou = byId('ordens', o.id).status === 'imprimindo' && !(noBanco('produtos', pe.id) || {}).horas;
    ok('Concluir: a peça escrita sem o tempo e o filamento abre antes a janela que pede o tempo e as gramas de uma peça (com o arquivo do fatiador, o pedido no texto e a prévia da ordem e do lucro do pedido); sem eles não conclui; Cancelar não muda nada',
      titulo === 'Concluir: 2× Troféu Conta 27' && botao === 'Concluir' && texto === `Esta peça foi escrita no pedido nº ${v.numero} e ainda não tem o tempo e o filamento. Eles viram o custo dela.` && campos && barrou && cancelou,
      { titulo, botao, texto, campos, barrou, cancelou });
    // com o tempo e as gramas
    const caixa41d = () => { const c = caixaDoMes(mesAtual()); return JSON.stringify([c.bruto, c.liquido, c.resultado, c.saldo, c.imposto, c.gastos, c.compras]); }, caixa0 = caixa41d();   // o caixa (o resumo das vendas dentro dele tem o lucro)
    opConcluir(o.id); limparAvisos();
    contaNaJanela41d('2', 30);
    const previa = txt35($('#preview', FORM.form));
    const esp = espia41d();
    try { FORM.form.requestSubmit(); await pausa(300); await assenta35(); } finally { esp.fim(); }
    const oB = noBanco('ordens', o.id) || {}, pB = noBanco('produtos', pe.id) || {}, vB = noBanco('vendas', v.id) || {}, it = (vB.itens || [])[0] || {}, cEsp = custoProduto(byId('produtos', pe.id)).custo;
    const lotesTxt = esp.lotes.map(ks => ks.join('+')), iConta = esp.lotes.findIndex(ks => ks.join() === 'produtos/' + pe.id), iConc = esp.lotes.findIndex(ks => ks.includes('ordens/' + o.id)), iAcerto = esp.lotes.findIndex(ks => ks.join() === 'vendas/' + v.id);
    const pronta = avisos32().find(t => /^Pronta:/.test(t)) || '';
    ok('Concluir: com o tempo e as gramas, a peça fica com eles (numa gravação), a ordem é concluída com o custo da peça pelos valores da Configuração (outra gravação), o aviso diz "Pronta: 2× … para … (pedido nº …)" e o custo da peça escrita no pedido passa a ser o da produção numa terceira gravação (o lucro muda; o Financeiro não)',
      /Tempo de impressão4h/.test(previa) && /Filamento60 g/.test(previa) && new RegExp(`Lucro do pedido nº ${v.numero}`).test(previa) &&
      JSON.stringify(pB.materiais) === JSON.stringify([{ filamentoId: 'v27-f', pesoG: 30 }]) && pB.horas === 2 && oB.status === 'concluido' && cEsp > 0 && Math.abs(oB.custoUnit - cEsp) < 1e-9 &&
      iConta >= 0 && iConc > iConta && iAcerto > iConc && !esp.lotes[iConc].includes('vendas/' + v.id) &&
      Math.abs(it.custoUnit - cEsp) < 1e-9 && Math.abs(it.custo - 2 * cEsp) < 1e-9 && Math.abs(vB.lucro - (100 - 2 * cEsp - num(vB.imposto) - num(vB.taxa) - num(vB.frete))) < 1e-6 &&
      caixa41d() === caixa0 && pronta.startsWith(`Pronta: 2× Troféu Conta 27 para Elis Conta 27 (pedido nº ${v.numero}).`),
      { previa: previa.slice(0, 300), pB, oB: [oB.status, oB.custoUnit], cEsp, lotesTxt, it: [it.custoUnit, it.custo], lucro: vB.lucro, pronta });
    // o Desfazer
    const clicou = desfazer41d(/^Pronta:/); await pausa(200); await assenta35();
    const oD = noBanco('ordens', o.id) || {}, itD = ((noBanco('vendas', v.id) || {}).itens || [])[0] || {}, pD = noBanco('produtos', pe.id) || {};
    ok('Concluir: o Desfazer volta a ordem a imprimir e o custo do pedido ao de antes (a peça continua com o tempo e o filamento, para o próximo Concluir)',
      clicou && oD.status === 'imprimindo' && !oD.custoUnit && itD.custoUnit === 0 && itD.custo === 0 && pD.horas === 2 && avisos32().some(t => /^Desfeito: a ordem voltou a imprimir/.test(t)),
      { clicou, oD: [oD.status, oD.custoUnit], itD: [itD.custoUnit, itD.custo], pD: pD.horas, avisos: avisos32() });
    // o pedido muda no outro aparelho (e ainda não chegou aqui): a conclusão entra e o acerto, não
    limparAvisos();
    const l = DBDemo._ler().linhas['vendas/' + v.id];
    doOutro40b([{ c: 'vendas', i: v.id, t: 'mudar', se: l.v, p: [{ s: { obs: 'Mudado no outro 27' } }] }], false);
    opConcluir(o.id, true); await pausa(300); await assenta35();
    const oR = noBanco('ordens', o.id) || {}, vR = noBanco('vendas', v.id) || {}, aviso = avisos32().find(t => /não foi acertado/.test(t)) || '';
    comDetalhesVenda(v.id);
    const det = txt35($('#modal .caixa')), b = $('#modal .com-acerto button');
    if (b) b.click();
    await pausa(200); await assenta35();
    const vU = noBanco('vendas', v.id) || {}, itU = (vU.itens || [])[0] || {}, cU = custoProduto(byId('produtos', pe.id)).custo, avU = avisos32().find(t => /^Custo da produção no pedido/.test(t)) || '';
    const desfez = desfazer41d(/^Custo da produção no pedido/); await pausa(200); await assenta35();
    const itV = ((noBanco('vendas', v.id) || {}).itens || [])[0] || {};
    ok('Concluir: o pedido mudado no outro aparelho recusa só a gravação do acerto (a conclusão entra): o aviso manda usar "Usar o custo da produção", que aparece nos detalhes do pedido com o custo pela produção e acerta, com Desfazer',
      oR.status === 'concluido' && vR.obs === 'Mudado no outro 27' && ((vR.itens || [])[0] || {}).custoUnit === 0 &&
      aviso.startsWith(`O custo do pedido nº ${v.numero} não foi acertado: ele mudou no outro aparelho. Nos detalhes do pedido, use “Usar o custo da produção”.`) &&
      det.includes(`Custo pela produção: Troféu Conta 27, ${brl(cU)} por peça (no pedido: ${brl(0)}).`.replace(/\s+/g, ' ')) && !!b &&
      Math.abs(itU.custoUnit - cU) < 1e-9 && vU.obs === 'Mudado no outro 27' && avU.startsWith(`Custo da produção no pedido nº ${v.numero}: lucro de`) && desfez && itV.custoUnit === 0,
      { oR: oR.status, vR: [vR.obs, ((vR.itens || [])[0] || {}).custoUnit], aviso, det: det.slice(0, 500), b: !!b, itU: itU.custoUnit, cU, avU, desfez, itV: itV.custoUnit });
    await limpaTudo41();
  });

  await tenta(['Concluir e iniciar a próxima e Uma parte: a peça escrita sem o tempo e o filamento também pede os dois antes (Cancelar não muda nada; no "Uma parte", "Continuar" e depois a janela de sempre); as boas acertam o custo da peça escrita no pedido, e o produto do catálogo do mesmo pedido continua com o custo do dia da venda'], async () => {
    const { pe, v, o } = pedidoEscrito41d('v27d-v4', 'Medalha Parte 27', 3, [{ produtoId: 'v27-vaso', qtd: 1, precoUnit: 40 }]);
    put('ordens', { id: 'v27d-prox', produtoId: 'v27-vaso', qtd: 1, status: 'fila', data: hoje(), prazo: dia40(6), clienteId: '', obs: '', criadoEm: ha(5), ordem: Date.now() + 99 });
    iniciarOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(150); await assenta35();
    const custoVaso = ((noBanco('vendas', v.id) || {}).itens || [])[1].custoUnit;
    put('produtos', { ...byId('produtos', 'v27-vaso'), horas: 5 }); novoGrupo(); await pausa(100); await assenta35();   // o custo do vaso muda depois da venda
    opConcluirEIniciar(o.id, 'v27d-prox', true);
    const t1 = txt35($('#modal.open form h3')); fechar35(); await pausa(80);
    const nada = byId('ordens', o.id).status === 'imprimindo' && byId('ordens', 'v27d-prox').status === 'fila';
    opUmaParte(o.id);
    const t2 = txt35($('#modal.open form h3')), b2 = txt35($('#modal.open form button[type=submit]'));
    contaNaJanela41d('1', 10); FORM.form.requestSubmit(); await pausa(250);
    const t3 = txt35($('#modal.open form h3')), b3 = txt35($('#modal.open form button[type=submit]'));
    const boas = campoDoForm(FORM.form, 'boas'); boas.value = '1'; boas.dispatchEvent(new Event('input', { bubbles: true }));
    FORM.form.requestSubmit(); await pausa(300); await assenta35();
    const vB = noBanco('vendas', v.id) || {}, cPe = custoProduto(byId('produtos', pe.id)).custo, nova = S.ordens.find(x => x.produtoId === pe.id && x.id !== o.id) || {};
    ok('Concluir e iniciar a próxima e Uma parte: a peça escrita sem o tempo e o filamento também pede os dois antes (Cancelar não muda nada; no "Uma parte", "Continuar" e depois a janela de sempre); as boas acertam o custo da peça escrita no pedido, e o produto do catálogo do mesmo pedido continua com o custo do dia da venda',
      t1 === 'Concluir: 3× Medalha Parte 27' && nada && t2 === 'Uma parte: 3× Medalha Parte 27' && b2 === 'Continuar' && t3 === 'Uma parte: 3× Medalha Parte 27' && b3 === 'Registrar' &&
      nova.status === 'concluido' && nova.qtd === 1 && nova.vendaId === v.id && byId('ordens', o.id).qtd === 2 && Math.abs(vB.itens[0].custoUnit - cPe) < 1e-9 && cPe > 0 && vB.itens[1].custoUnit === custoVaso,
      { t1, nada, t2, b2, t3, b3, nova: [nova.status, nova.qtd, nova.vendaId], itens: (vB.itens || []).map(i => i.custoUnit), cPe, custoVaso });
    put('produtos', { ...byId('produtos', 'v27-vaso'), horas: 2 }); novoGrupo();
    await limpaTudo41();
  });

  // 41e. versão 27 (parte 2): os avisos do Painel. "Estoque negativo" desconta o que já está em produção (as ordens abertas do produto) e tem Produzir
  // (as ordens ligadas aos pedidos que esperam a peça; sem pedido, a Nova ordem); "Pedido nº X sem ordem" (a peça escrita sem ordem nem peça pronta)
  // com Produzir; a venda do orçamento cuja peça escrita já imprimiu nasce com o custo da produção; o Em acabamento mostra o pedido e o cliente.
  await tenta(['Painel: "Estoque negativo" desconta o que já está em produção (as ordens abertas do produto, de pedido ou não) e tem Produzir: as ordens do que falta, ligadas aos pedidos que esperam a peça (com a entrega deles e o código "pv-"), numa gravação só e com Desfazer; sem pedido esperando, a Nova ordem com o produto e o que falta'], async () => {
    const v = registrarVenda({ id: 'v27e-v1', data: hoje(), canalId: 'direta', clienteNome: 'Mateus Neg 27', entrega: dia40(4), itens: [{ produtoId: 'v27-chav', qtd: 3, precoUnit: 12 }] });
    put('ordens', { id: 'v27e-solta', produtoId: 'v27-chav', qtd: 1, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(5), ordem: Date.now() + 99 });
    put('produtos', { ...byId('produtos', 'v27-gnomo'), estoque: -2 }); put('ordens', { id: 'v27e-gn', produtoId: 'v27-gnomo', qtd: 2, status: 'fila', data: hoje(), prazo: '', clienteId: '', obs: '', criadoEm: ha(5), ordem: Date.now() + 98 });
    await pausa(150); await assenta35(); await tela35('painel'); limparAvisos();
    const negs = alertas().filter(a => a.k === 'negativo').map(a => a.id).join(), linha = opItensAtencao().find(x => x.k === 'negativo') || {};
    const btn = $$('#main .op-lista li').map(li => $$('button', li).find(b => txt35(b) === 'Produzir' && b.dataset.id === 'v27-chav')).find(Boolean);
    const esp = espia41d();
    try { if (btn) btn.click(); await pausa(200); await assenta35(); } finally { esp.fim(); }
    const nova = S.ordens.find(o => o.vendaId === v.id) || {}, aviso = avisos32().find(t => /^Ordem criada para o pedido/.test(t)) || '', sumiu = !alertas().some(a => a.k === 'negativo' && a.id === 'v27-chav');
    const desfez = desfazer41d(/^Ordem criada para o pedido/); await pausa(200); await assenta35();
    const voltou = !S.ordens.some(o => o.vendaId === v.id) && alertas().some(a => a.k === 'negativo' && a.id === 'v27-chav');
    put('ordens', { ...byId('ordens', 'v27e-gn'), qtd: 1 }); put('produtos', { ...byId('produtos', 'v27-chav'), estoque: 0 }); novoGrupo(); await pausa(150); await assenta35();
    opProduzirFalta('v27-gnomo');
    const janela = FORM && FORM.form ? [txt35($('h3', FORM.form)), campoDoForm(FORM.form, 'produtoId').value, campoDoForm(FORM.form, 'qtd').value].join('|') : '';
    fechar35();
    ok('Painel: "Estoque negativo" desconta o que já está em produção (as ordens abertas do produto, de pedido ou não) e tem Produzir: as ordens do que falta, ligadas aos pedidos que esperam a peça (com a entrega deles e o código "pv-"), numa gravação só e com Desfazer; sem pedido esperando, a Nova ordem com o produto e o que falta',
      negs === 'v27-chav' && linha.sub === 'estoque negativo (-3) · 1 na produção' && !!btn && nova.qtd === 2 && nova.prazo === dia40(4) && nova.id.startsWith('pv-' + v.id + '-') && nova.produtoId === 'v27-chav' &&
      esp.lotes.length === 1 && sumiu && new RegExp(`^Ordem criada para o pedido nº ${v.numero}: `).test(aviso) && desfez && voltou && janela === 'Nova ordem de produção|v27-gnomo|1',
      { negs, linha, btn: !!btn, nova: [nova.id, nova.qtd, nova.prazo], lotes: esp.lotes, sumiu, aviso, desfez, voltou, janela });
    await limpaTudo41();
  });

  await tenta(['Painel: "Pedido nº X sem ordem" quando a peça escrita do pedido não tem ordem nem peça pronta (a ordem foi excluída); Produzir cria a ordem ligada ao pedido, sem abrir os detalhes, com Desfazer; com a ordem, nenhum aviso (nem o de estoque negativo da peça escrita)'], async () => {
    const { pe, v, o } = pedidoEscrito41d('v27e-v2', 'Placa Sem Ordem 27', 1);
    await pausa(150); await assenta35();
    const comOrdem = !alertas().some(a => (a.k === 'semordem' && a.id === v.id) || (a.k === 'negativo' && a.id === pe.id));
    excluirOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(150); await assenta35(); await tela35('painel'); limparAvisos();
    const al = alertas().find(a => a.k === 'semordem') || {}, linha = opItensAtencao().find(x => x.k === 'semordem') || {};
    const btn = $$('#main .op-lista li').map(li => $$('button', li).find(b => txt35(b) === 'Produzir' && b.dataset.id === v.id)).find(Boolean);
    if (btn) btn.click(); await pausa(200); await assenta35();
    const nova = S.ordens.find(x => x.vendaId === v.id) || {}, semModal = !$('#modal.open'), sumiu = !alertas().some(a => a.k === 'semordem');
    ok('Painel: "Pedido nº X sem ordem" quando a peça escrita do pedido não tem ordem nem peça pronta (a ordem foi excluída); Produzir cria a ordem ligada ao pedido, sem abrir os detalhes, com Desfazer; com a ordem, nenhum aviso (nem o de estoque negativo da peça escrita)',
      comOrdem && al.texto === `Pedido nº ${v.numero} sem ordem: 1× Placa Sem Ordem 27` && al.tipo === 'bad' && linha.titulo === esc(`Pedido nº ${v.numero} · Elis Conta 27`) && linha.sub === 'sem ordem: 1× Placa Sem Ordem 27' &&
      !!btn && nova.produtoId === pe.id && nova.qtd === 1 && nova.prazo === dia40(2) && semModal && sumiu && avisos32().some(t => /^Ordem criada: /.test(t) && /Desfazer/.test(t)),
      { comOrdem, al, linha, btn: !!btn, nova: [nova.produtoId, nova.qtd, nova.prazo], semModal, sumiu, avisos: avisos32() });
    await limpaTudo41();
  });

  await tenta(['Orçamento e acabamento: a venda do orçamento cuja peça escrita já imprimiu nasce com o custo da produção (na mesma gravação); a ordem do pedido em acabamento mostra o pedido e o cliente, e o Pronto dela avisa "Pronta: … (pedido nº …)"'], async () => {
    const pe = put('produtos', pecaEscrita(codigoDoPedido('pe-o', 'v27e-orc', 0), 'Troféu Orç Pronto 27', { materiais: [{ filamentoId: 'v27-f', pesoG: 50 }], horas: 3 }, null));
    put('orcamentos', { id: 'v27e-orc', numero: 2771, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Mateus Orç 27', prazo: '', pagamento: '', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: true,
      itens: [{ produtoId: '', descricao: 'Troféu Orç Pronto 27', qtd: 1, precoUnit: 90 }] });
    const oo = novaOrdem({ id: codigoDoPedido('orc-', 'v27e-orc', 'e0'), produtoId: pe.id, qtd: 1, prazo: dia40(3), orcamentoId: 'v27e-orc' });
    iniciarOrdem(oo); concluirOrdem(byId('ordens', oo.id)); novoGrupo(); await pausa(150); await assenta35();
    const custoO = (noBanco('ordens', oo.id) || {}).custoUnit;
    comFaturarOrcamento('v27e-orc'); FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const vf = S.vendas.find(x => x.orcamentoId === 'v27e-orc') || {}, vB = noBanco('vendas', vf.id) || {}, it = (vB.itens || [])[0] || {};
    // a ordem de um pedido em acabamento
    const { v, o } = pedidoEscrito41d('v27e-v3', 'Brasão Acabamento 27', 1);
    put('produtos', { ...byId('produtos', codigoDoPedido('pe-', 'v27e-v3', 0)), materiais: [{ filamentoId: 'v27-f', pesoG: 20 }], horas: 1, acabamento: true, etapasAcabamento: 'pintar' });
    iniciarOrdem(byId('ordens', o.id)); novoGrupo(); await pausa(100); limparAvisos();
    opConcluir(o.id, true); await pausa(200); await assenta35(); await tela35('producao');
    const acab = txt35($('#op-emacab'));
    opAcabamentoPronto(o.id); await pausa(200); await assenta35();
    const pronta = avisos32().find(t => /^Pronta:/.test(t)) || '';
    ok('Orçamento e acabamento: a venda do orçamento cuja peça escrita já imprimiu nasce com o custo da produção (na mesma gravação); a ordem do pedido em acabamento mostra o pedido e o cliente, e o Pronto dela avisa "Pronta: … (pedido nº …)"',
      custoO > 0 && it.produtoId === pe.id && Math.abs(it.custoUnit - custoO) < 1e-9 && Math.abs(num(vB.custo) - custoO) < 1e-9 &&
      new RegExp(`1× Brasão Acabamento 27.*pedido nº ${v.numero} · Elis Conta 27`).test(acab) && pronta.startsWith(`Pronta: 1× Brasão Acabamento 27 para Elis Conta 27 (pedido nº ${v.numero}).`),
      { custoO, it: [it.produtoId, it.custoUnit], custo: vB.custo, acab: acab.slice(0, 300), pronta });
    await limpaTudo41();
  });

  // 41f. versão 27 (revisão): quem precisa de produção quando o estoque fica negativo (as vendas mais novas, não o pedido antigo que saiu do estoque) e
  // a entrega passada de uma venda do estoque; o Produzir do orçamento com a venda já registrada e dois itens escritos com o mesmo nome.
  await tenta(['Revisão: o pedido antigo, que saiu do estoque, não fica "precisando de produção" por causa de uma venda nova (o estoque negativo é das vendas mais novas): o Produzir do estoque negativo liga a ordem ao pedido novo, com a entrega dele; a venda do estoque com a entrega já passada não aparece como "Entrega atrasada"'], async () => {
    const velho = registrarVenda({ id: 'v27r-velho', data: dia40(-12), canalId: 'direta', clienteNome: 'Elis Antiga 27', entrega: dia40(-10), itens: [{ produtoId: 'v27-gnomo', qtd: 3, precoUnit: 39 }] });
    put('vendas', { ...byId('vendas', velho.id), criadoEm: new Date(Date.now() - 12 * 864e5).toISOString() }); novoGrupo();
    const novo = registrarVenda({ id: 'v27r-novo', data: hoje(), canalId: 'direta', clienteNome: 'Mateus Novo 27', entrega: dia40(5), itens: [{ produtoId: 'v27-gnomo', qtd: 8, precoUnit: 39 }] });
    novoGrupo(); await pausa(150); await assenta35();
    const est = byId('produtos', 'v27-gnomo').estoque, faltaVelho = pecasParaProduzir(byId('vendas', velho.id)).length, faltaNovo = pecasParaProduzir(byId('vendas', novo.id)).map(x => x.qtd).join();
    const selo = comSelosPedido(byId('vendas', velho.id)).join(' ');
    opProduzirFalta('v27-gnomo'); await pausa(200); await assenta35();
    const ords = S.ordens.filter(o => o.produtoId === 'v27-gnomo' && o.vendaId).map(o => [o.vendaId, o.qtd, o.prazo].join('|')).join();
    ok('Revisão: o pedido antigo, que saiu do estoque, não fica "precisando de produção" por causa de uma venda nova (o estoque negativo é das vendas mais novas): o Produzir do estoque negativo liga a ordem ao pedido novo, com a entrega dele; a venda do estoque com a entrega já passada não aparece como "Entrega atrasada"',
      est === -2 && faltaVelho === 0 && faltaNovo === '2' && /Entrega /.test(selo) && !/atrasada/.test(selo) && ords === `${novo.id}|2|${dia40(5)}`, { est, faltaVelho, faltaNovo, selo, ords });
    await limpaTudo41();
  });

  await tenta(['Revisão: o Produzir do orçamento com a venda já registrada liga cada linha do pedido à peça do item de onde ela veio (dois itens escritos com o mesmo nome são duas peças): depois das ordens, nenhuma peça sobra e nenhum aviso de "sem ordem"'], async () => {
    put('orcamentos', { id: 'v27r-orc', numero: 2781, data: hoje(), validade: dia40(7), clienteId: '', clienteNome: 'Mateus Dois 27', prazo: '', pagamento: '', status: 'aprovado', desconto: 0, sinalPct: 0, obs: '', ordensGeradas: false,
      itens: [{ produtoId: '', descricao: 'Chaveiro do Time 27', qtd: 2, precoUnit: 15 }, { produtoId: '', descricao: 'Chaveiro do Time 27', qtd: 3, precoUnit: 15 }] });
    novoGrupo(); await pausa(150); await assenta35();
    comFaturarOrcamento('v27r-orc'); campo37('entrega', dia40(4)); FORM.form.requestSubmit(); await pausa(200); await assenta35();
    comProduzirOrcamento('v27r-orc');
    $$('#modal.open .com-prod-esc input[data-k]').forEach(c => { c.checked = true; c.dispatchEvent(new Event('input', { bubbles: true })); });
    campo37('prazo', dia40(4)); FORM.form.requestSubmit(); await pausa(200); await assenta35();
    const v = S.vendas.find(x => x.orcamentoId === 'v27r-orc') || {}, p0 = codigoDoPedido('pe-o', 'v27r-orc', 0), p1 = codigoDoPedido('pe-o', 'v27r-orc', 1);
    const ligadas = ((noBanco('vendas', v.id) || {}).itens || []).map(i => i.produtoId).join(), est = [p0, p1].map(id => (noBanco('produtos', id) || {}).estoque).join();
    S.ordens.filter(o => o.orcamentoId === 'v27r-orc').forEach(o => { iniciarOrdem(byId('ordens', o.id)); novoGrupo(); concluirOrdem(byId('ordens', o.id)); novoGrupo(); });
    await pausa(200); await assenta35();
    const depois = [p0, p1].map(id => (noBanco('produtos', id) || {}).estoque).join(), semOrdem = alertas().some(a => a.k === 'semordem' && a.id === v.id), sobra = pecasEscritasProntas().some(p => p.id === p0 || p.id === p1);
    ok('Revisão: o Produzir do orçamento com a venda já registrada liga cada linha do pedido à peça do item de onde ela veio (dois itens escritos com o mesmo nome são duas peças): depois das ordens, nenhuma peça sobra e nenhum aviso de "sem ordem"',
      !!v.id && ligadas === `${p0},${p1}` && est === '-2,-3' && depois === '0,0' && !semOrdem && !sobra, { ligadas, est, depois, semOrdem, sobra });
    await limpaTudo41();
  });

  fechar35(); limparAvisos();
  await limpaTudo41();
  window.confirm = confirma41;
  await carregarTudo();

  // 42. versão 28: a página "Otimizador de arquivos" (parte 1). O menu (grupo Operação, logo depois de Produção) e o Buscar ou fazer, as regras
  // do prompt na Configuração (os mesmos padrões do motor), as abas Otimizar, Comparar e Ajustes com a aba no endereço, o motor sem rede, e a aba
  // Otimizar com 3MF SINTÉTICOS montados aqui mesmo (nenhum arquivo de verdade, nenhum perfil da Bambu): as duas cópias (a da A1 com o perfil
  // do próprio arquivo e a da A1 mini esperando o ensinar), Baixar, a escada e "não está pronto para imprimir", o desenho da mesa, a peça que não
  // cabe, a pergunta do motor e a resposta que refaz as cópias, as escolhas, o Cancelar, os limites de tamanho, o arquivo fatiado, o Modelo 3D
  // de um produto, arrastar e soltar, o perfil ensinado lido do bucket e o texto do 3MF sempre como texto.
  const MB42 = 1048576;
  const x42 = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const TAB42 = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; TAB42[n] = c; }
  const crc42 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = TAB42[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  // ZIP com as partes guardadas (sem compactar): o .3mf aceita, e o motor lê igual
  const zip42 = entradas => {
    const enc = new TextEncoder(), partes = [], centrais = [];
    const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    let pos = 0;
    for (const [nome, texto] of entradas) {
      const n = enc.encode(nome), d = enc.encode(texto), c = crc42(d);
      const lh = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(n.length), ...u16(0)]);
      partes.push(lh, n, d);
      centrais.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(n.length),
        ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(pos)]), n);
      pos += lh.length + n.length + d.length;
    }
    const tam = centrais.reduce((s, b) => s + b.length, 0);
    return [...partes, ...centrais, new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entradas.length), ...u16(entradas.length), ...u32(tam), ...u32(pos), ...u16(0)])];
  };
  // Projeto sintético da A1 (bico 0,4): um cubo de "lado" mm no centro da mesa, com os metadados e a configuração mínimos que o motor lê.
  // grade: uma malha de grade × grade pontos no lugar do cubo (um arquivo mais pesado, para o Cancelar pegar o motor trabalhando)
  // preenchimento: o objeto com preenchimento próprio (o motor oferece aplicar a regra global também nele)
  // maquina: 'A1mini' (mesa de 180 mm) ou 'P2S' (mesa de 256 mm; só como origem; bico: o da P2S); versao: a do Bambu Studio que salvou;
  // processo e difs (different_settings_to_system): para os projetos de ensinar
  const projeto42 = ({ lado = 20, mesa = 'Textured PEI Plate', filamento = 'Generic PLA @BBL A1', tipo = 'PLA', fria = '35', nome = 'Cubo teste', titulo = 'Cubo de teste',
    arquivo = 'cubo42.3mf', grade = 0, preenchimento = '', maquina = 'A1', versao = '02.08.02.61', processo = '', difs = null, bico = '0.4' } = {}) => {
    const mini = maquina === 'A1mini', p2s = maquina === 'P2S', M = mini ? 180 : 256;
    let v, t;
    if (grade) {
      v = []; t = [];
      for (let i = 0; i < grade; i++) for (let j = 0; j < grade; j++) v.push([i * 0.2 - grade * 0.1, j * 0.2 - grade * 0.1, ((i * 7 + j * 13) % 10) / 10]);
      for (let i = 0; i < grade - 1; i++) for (let j = 0; j < grade - 1; j++) { const a = i * grade + j; t.push([a, a + grade, a + 1], [a + 1, a + grade, a + grade + 1]); }
    } else {
      const h = lado / 2;
      v = [[-h, -h, 0], [h, -h, 0], [h, h, 0], [-h, h, 0], [-h, -h, lado], [h, -h, lado], [h, h, lado], [-h, h, lado]];
      t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    }
    const modelo = '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">\n' +
      ' <metadata name="Application">BambuStudio-' + versao + '</metadata>\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <metadata name="Title">' + x42(titulo) + '</metadata>\n' +
      ' <metadata name="Designer">Elis</metadata>\n <metadata name="License">CC BY-NC</metadata>\n <resources>\n  <object id="2" type="model">\n   <mesh>\n    <vertices>\n' +
      v.map(p => '     <vertex x="' + p[0] + '" y="' + p[1] + '" z="' + p[2] + '"/>\n').join('') + '    </vertices>\n    <triangles>\n' +
      t.map(p => '     <triangle v1="' + p[0] + '" v2="' + p[1] + '" v3="' + p[2] + '"/>\n').join('') + '    </triangles>\n   </mesh>\n  </object>\n </resources>\n' +
      ' <build>\n  <item objectid="2" transform="1 0 0 0 1 0 0 0 1 ' + M / 2 + ' ' + M / 2 + ' 0" printable="1"/>\n </build>\n</model>\n';
    const cfg = { brim_type: 'outer_only', brim_width: '5', curr_bed_type: mesa, different_settings_to_system: difs || ['', '', ''], enable_support: '0',
      filament_colour: ['#FFFFFF'], filament_settings_id: [filamento], filament_type: [tipo], cool_plate_temp: [fria], cool_plate_temp_initial_layer: [fria],
      textured_plate_temp: ['60'], textured_plate_temp_initial_layer: ['60'], hot_plate_temp: ['60'], hot_plate_temp_initial_layer: ['60'], eng_plate_temp: ['60'], eng_plate_temp_initial_layer: ['60'],
      from: 'project', inherits_group: ['', '', ''], layer_height: '0.2', name: 'project_settings', nozzle_diameter: [p2s ? bico : '0.4'], printable_area: ['0x0', M + 'x0', M + 'x' + M, '0x' + M],
      printable_height: String(M), printer_model: mini ? 'Bambu Lab A1 mini' : p2s ? 'Bambu Lab P2S' : 'Bambu Lab A1',
      printer_settings_id: mini ? 'Bambu Lab A1 mini 0.4 nozzle' : p2s ? 'Bambu Lab P2S ' + bico + ' nozzle' : 'Bambu Lab A1 0.4 nozzle',
      print_settings_id: processo || (mini ? '0.20mm Standard @BBL A1M' : p2s ? '0.20mm Standard @BBL P2S' : '0.20mm Standard @BBL A1'), support_type: 'tree(auto)', support_style: 'default',
      sparse_infill_density: '15%', sparse_infill_pattern: 'grid', wall_loops: '3', top_shell_layers: '5', bottom_shell_layers: '3', version: versao };
    const ordenado = Object.keys(cfg).sort().reduce((r, k) => (r[k] = cfg[k], r), {});
    const ms = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <object id="2">\n    <metadata key="name" value="' + x42(nome) + '"/>\n    <metadata key="extruder" value="1"/>\n' +
      (preenchimento ? '    <metadata key="sparse_infill_density" value="' + x42(preenchimento) + '"/>\n' : '') + '    <part id="1" subtype="normal_part">\n      <metadata key="name" value="' + x42(nome) + '"/>\n      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n    </part>\n  </object>\n' +
      '  <plate>\n    <metadata key="plater_id" value="1"/>\n    <metadata key="plater_name" value=""/>\n    <metadata key="locked" value="false"/>\n    <model_instance>\n' +
      '      <metadata key="object_id" value="2"/>\n      <metadata key="instance_id" value="0"/>\n      <metadata key="identify_id" value="100"/>\n    </model_instance>\n  </plate>\n</config>\n';
    return new File(zip42([
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n</Types>'],
      ['3D/3dmodel.model', modelo], ['Metadata/project_settings.config', JSON.stringify(ordenado, null, 4) + '\n'], ['Metadata/model_settings.config', ms],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n</Relationships>\n'],
    ]), arquivo, { type: 'application/octet-stream' });
  };
  // espera o motor terminar (a primeira leitura, o Modelo 3D do produto e o refazer) e redesenha
  const fim42 = async (ms = 60000) => { const t0 = Date.now(); await pausa(30); while (Date.now() - t0 < ms && (otmAtual.trabalhando || otmAtual.pendente || ['lendo', 'baixando'].includes(otmAtual.fase))) await pausa(40); render(); await pausa(60); };
  const txt42 = s => { const e = $(s); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
  const copia42 = m => otmAtual.copias.find(c => c.maquina === m) || {};
  const limpa42 = () => {
    if (typeof otmParar === 'function') { otmParar(); otmAtual = otmNovo(); otmAba = 'otimizar'; }
    if (typeof otmEnsino !== 'undefined') { otmEnsino = { trabalhando: false, nome: '', resultados: [] }; otmRascunho = null; }
    if (typeof otmComp !== 'undefined') { otmComp = [null, null]; otmDev = { copia: null, salvo: null, trabalhando: false, resultado: null, erro: '' }; otmAcaoProduto = null; }
  };
  // 2ª entrega: um arquivo FATIADO sintético (.gcode.3mf, ou .3mf para o "Conferir o que o Bambu Studio desfez"): a configuração do projeto
  // (a máquina, o material e a receita), o slice_info (tempo, peso, peças, outside e support_used de cada placa) e o G-code de cada placa
  const RECEITA42 = { layer_height: '0.28', initial_layer_print_height: '0.2', wall_loops: '2', sparse_infill_pattern: 'gyroid', sparse_infill_density: '3%', top_shell_layers: '3',
    bottom_shell_layers: '2', top_shell_thickness: '0.8', bottom_shell_thickness: '0', reduce_crossing_wall: '1', max_travel_detour_distance: '0', z_hop: ['0.6'], z_hop_types: ['Normal Lift'] };
  const fatiado42 = ({ nome = 'cubo42.gcode.3mf', maquina = 'A1', tipo = 'PLA', tray = 'GFL99', filamento = 'Generic PLA @BBL A1', placas = [{}], receita = {}, gcode = true } = {}) => {
    const mini = maquina === 'A1mini', p2s = maquina === 'P2S', M = mini ? 180 : 256;
    const cfg = Object.assign({ printer_model: mini ? 'Bambu Lab A1 mini' : p2s ? 'Bambu Lab P2S' : 'Bambu Lab A1',
      printer_settings_id: mini ? 'Bambu Lab A1 mini 0.4 nozzle' : p2s ? 'Bambu Lab P2S 0.4 nozzle' : 'Bambu Lab A1 0.4 nozzle',
      nozzle_diameter: ['0.4'], print_settings_id: mini ? '0.20mm Standard @BBL A1M' : p2s ? '0.20mm Standard @BBL P2S' : '0.20mm Standard @BBL A1', filament_settings_id: [filamento], filament_type: [tipo],
      printable_area: ['0x0', M + 'x0', M + 'x' + M, '0x' + M], printable_height: String(M), version: '02.08.02.61', layer_height: '0.2', enable_support: '0' }, receita);
    const objs = p => p.objetos || ['Cubo_1'];
    const si = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <header>\n    <header_item key="X-BBL-Client-Version" value="02.08.02.61"/>\n  </header>\n' +
      placas.map((p, i) => '  <plate>\n    <metadata key="index" value="' + (i + 1) + '"/>\n    <metadata key="prediction" value="' + (p.segundos || 3600) + '"/>\n    <metadata key="weight" value="' + (p.gramas || 10) + '"/>\n' +
        '    <metadata key="outside" value="' + (p.fora ? 'true' : 'false') + '"/>\n    <metadata key="support_used" value="' + (p.suporte ? 'true' : 'false') + '"/>\n' +
        objs(p).map((o, j) => '    <object identify_id="' + (10 + j) + '" name="' + x42(o) + '" skipped="false" />\n').join('') +
        '    <filament id="1" tray_info_idx="' + tray + '" type="' + tipo + '" color="#FFFFFF" used_m="1.5" used_g="' + (p.gramas || 10) + '" used_for_object="true" used_for_support="false"/>\n  </plate>\n').join('') + '</config>\n';
    const ms = '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n' + placas.map((p, i) => '  <plate>\n    <metadata key="plater_id" value="' + (i + 1) + '"/>\n    <metadata key="plater_name" value=""/>\n' +
      objs(p).map((o, j) => '    <model_instance>\n      <metadata key="object_id" value="2"/>\n      <metadata key="instance_id" value="' + j + '"/>\n    </model_instance>\n').join('') + '  </plate>\n').join('') + '</config>\n';
    return new File(zip42([['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
      ['3D/3dmodel.model', '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <metadata name="Application">BambuStudio-02.08.02.61</metadata>\n <resources/>\n <build/>\n</model>\n'],
      ['Metadata/project_settings.config', JSON.stringify(cfg, null, 4) + '\n'], ['Metadata/model_settings.config', ms], ['Metadata/slice_info.config', si],
      ...(gcode ? placas.map((p, i) => ['Metadata/plate_' + (i + 1) + '.gcode', '; HEADER_BLOCK_START\n; HEADER_BLOCK_END\nG28\n']) : [])]), nome, { type: 'application/octet-stream' });
  };
  // espera os dois lugares da aba Comparar terminarem de ler (e o "Conferir o que o Bambu Studio desfez") e redesenha
  const fimComp42 = async (ms = 30000) => { const t0 = Date.now(); await pausa(30); while (Date.now() - t0 < ms && (otmComp.some(L => L && L.lendo) || otmDev.trabalhando || otmGuardando)) await pausa(40); render(); await pausa(80); };
  // o que a janela do produto tem agora: o tempo, o peso de cada filamento e as peças da placa (o quadro do arquivo do fatiador)
  const janela42 = () => { const f = $('#modal form'); return f ? { horas: (campoDoForm(f, 'horas') || {}).value, pesos: $$('[data-rows="materiais"] [data-col="pesoG"]', f).map(x => x.value),
    pecas: ($('#cadFatiado [data-pecas]') || {}).value, quadro: txt42('#cadFatiado') } : null; };
  const fechaJanela42 = () => { if (typeof FORM !== 'undefined' && FORM) FORM.sujo = false; if ($('#modal.open')) fecharModal(); };
  const arquivosV28 = new Set();   // os arquivos que a seção guarda no bucket da demonstração (apagados no fim)
  // a aba Ajustes: um campo do formulário (como quem digita), o que o motor reconheceu e os arquivos de perfil guardados na seção (apagados no fim)
  const campo42 = (form, k, v) => { const el = campoDoForm($(form), k); if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const fimEnsino42 = async (ms = 60000) => { const t0 = Date.now(); await pausa(30); while (Date.now() - t0 < ms && otmEnsino.trabalhando) await pausa(40); await pausa(120); await assenta35(); };
  const perfis42 = new Set();
  const guardaPerfis42 = () => ['otmPerfilA1', 'otmPerfilA1mini'].forEach(k => { if (S.config[k]) perfis42.add(S.config[k]); });
  const ensinar42 = (o = {}) => projeto42(Object.assign({ filamento: 'PETG Teste', tipo: 'PETG', processo: '0.28mm Extra Draft @BBL A1', arquivo: 'ensinar-A1.3mf' }, o));
  const ensinarMini42 = (o = {}) => projeto42(Object.assign({ maquina: 'A1mini', filamento: 'PETG Teste', tipo: 'PETG', processo: '0.28mm Extra Draft @BBL A1M', arquivo: 'ensinar-A1mini.3mf' }, o));
  const config42 = { ...S.config };
  fechar35(); limparAvisos();
  ir('painel'); await pausa(150);

  const N42 = {
    menu: 'Otimizador (v28): no menu, no grupo Operação logo depois de Produção, com o rótulo "Otimizador de arquivos" e o desenho próprio (17 telas)',
    busca: 'Otimizador (v28): o Buscar ou fazer acha a página por "otimizador", "3mf", "a1 mini", "bambu" e "economia"',
    pdf: 'Otimizador (v28): as regras do prompt estão no CONFIG_PADRAO com os padrões do PDF (0,28; 0,20; 2 paredes; giroide 3%; 3 em cima e 2 embaixo; Z-hop 0,6 Normal Lift; desviar das paredes; árvore slim; PETG Teste), a tabela de suporte do PLA e do PETG vazia e os perfis ensinados sem caminho',
    motor: 'Otimizador (v28): os padrões do CONFIG_PADRAO são os do motor (OTM_REGRAS_PADRAO, em js/otimizador-worker.js), chave por chave, sem faltar nem sobrar',
    rede: 'Otimizador (v28): o motor (js/otimizador-worker.js, aberto como Web Worker do próprio site) não tem fetch, XMLHttpRequest, importScripts, import(, eval, Function(, WebAssembly, WebSocket, EventSource, sendBeacon nem DOMParser',
    sinc: 'Otimizador (v28): as regras vão para o motor sem os perfis ensinados; mudar uma regra grava só ela (meta/config, mesclar) e a do outro aparelho chega',
    abas: 'Otimizador (v28): abas Otimizar, Comparar e Ajustes numa tela só (padrão de Contas), com a aba no endereço (#otimizador?aba=ajustes) e aberta pelo endereço',
    entrada: 'Otimizador (v28): sem máquina ensinada, a entrada diz o que falta (Ensinar em Ajustes) e tem o botão grande, o Modelo 3D de um produto e os limites de tamanho',
    roda: 'Otimizador (v28): a página roda (o motor responde)',
    comeca: 'Otimizador (v28): começa sozinha ao escolher o arquivo, com o andamento e o Cancelar à vista',
    duas: 'Otimizador (v28): um 3MF da A1 sai em duas cópias: a A1 com o perfil do próprio arquivo e Baixar, com a máquina e a versão no nome; a A1 mini esperando o ensinar, com o motivo e o caminho para Ajustes',
    cartao: 'Otimizador (v28): o cartão "O que tem no arquivo" mostra impressora, bico, processo, materiais, versão, placas, peças, medidas, suporte e a licença com "confira se permite vender"',
    escada: 'Otimizador (v28): cada cópia mostra a escada (estrutura conferida → aberto → fatiado → impresso), "Não está pronto para imprimir", o que muda, o benefício no condicional e os riscos',
    mesa: 'Otimizador (v28): o desenho da mesa da cópia A1 (o contorno que o motor manda) mostra a mesa de 256 mm com a peça, a faixa do brim (a folga obrigatória) e a distância até a borda',
    baixar: 'Otimizador (v28): Baixar entrega um arquivo novo (.3mf em ZIP, o mesmo da cópia), um por botão, com o nome da cópia, e o arquivo escolhido não muda',
    camada: 'Otimizador (v28): "camada desta vez" refaz as duas cópias (a 0,20 fica como no arquivo) e, enquanto refaz, as cópias de antes ficam apagadas e sem Baixar',
    giro: 'Otimizador (v28): desmarcar "Girar sobre a mesa" refaz as cópias sem giro (escolhas.girar = false)',
    naoCabe: 'Otimizador (v28): a peça que não cabe sai "Não cabe como está: arrume no Bambu Studio", nunca como pronta (selo vermelho e "Baixar para arrumar")',
    objeto: 'Otimizador (v28): objeto com preenchimento próprio: a oferta do motor vira a caixa "Aplicar a regra global também no objeto…", e marcar refaz as cópias com o objeto a 3%',
    pergunta: 'Otimizador (v28): a pergunta do motor (PETG na Cool Plate) aparece com as opções dele; a resposta refaz as cópias e a pergunta some',
    naoGerar: 'Otimizador (v28): "Não gerar a cópia" vale só para ela ("Não gerada"), e "Gerar esta cópia" desfaz a escolha e pergunta de novo',
    cancelar: 'Otimizador (v28): Cancelar para na hora (também com o motor trabalhando); o arquivo continua escolhido e "Otimizar de novo" refaz sem escolher de novo',
    limites: 'Otimizador (v28): os limites de tamanho (API-PAGINA.md): no celular, acima de 30 MB, "use o computador"; no computador, acima de 150 MB (sem chamar o motor); e o que não é .3mf',
    pesado: 'Otimizador (v28): o aviso de arquivo pesado (a página segue): no celular acima de 15 MB, "pode demorar"; no computador acima de 50 MB, "não dá para guardar no produto"',
    fatiado: 'Otimizador (v28): o arquivo fatiado (.gcode.3mf) não vai para o motor: a página explica e oferece escolher o projeto; a aba Comparar só diz "Em breve", sem botão',
    produto: 'Otimizador (v28): "Usar o Modelo 3D de um produto" lista só os produtos com .3mf e otimiza o arquivo guardado no produto, sem baixar e subir',
    deProdutos: 'Otimizador (v28): de outra tela, otmAbrirComProduto(id) (o "Otimizar" de Produtos) abre a página já com o Modelo 3D do produto',
    arrastar: 'Otimizador (v28): arrastar e soltar o arquivo em qualquer lugar da página começa a otimização (e soltar não abre o arquivo no navegador)',
    escape: 'Otimizador (v28): o texto de dentro do 3MF (título do modelo, nome do objeto) aparece como texto, nunca como HTML',
    perfil: 'Otimizador (v28): o perfil ensinado (caminho na Configuração, arquivo no bucket) é lido e vai para o motor, que confere; caminho fora de otimizador/ não é lido e a página avisa',
    ajustes: 'Otimizador (v28): a aba Ajustes mostra as máquinas (ainda não ensinadas), o formulário das regras com os valores de agora e "Suporte não ajustado" no PLA e no PETG enquanto a tabela está vazia',
    campos: 'Otimizador (v28): os campos das regras e do suporte têm as mesmas opções e os mesmos limites que o motor aceita (lidos do js/otimizador-worker.js)',
    regras: 'Otimizador (v28): salvar as regras grava só o que mudou (meta/config, mesclar), valor fora do limite não grava e diz o limite, e o que foi digitado fica no rascunho quando a tela é redesenhada',
    padrao: 'Otimizador (v28): "Voltar ao padrão do prompt" volta as regras aos padrões (o suporte fica) e o Desfazer traz as de antes',
    suporte: 'Otimizador (v28): a tabela de suporte: preencher o PETG grava e vai para o motor (só o PETG fica "Ajustado"), valor fora do limite não grava e campo vazio volta a "Suporte não ajustado"',
    ensinar: 'Otimizador (v28): ensinar as duas máquinas de uma vez (dois 3MF sintéticos de ensinar): o motor confere e a tela mostra o que reconheceu (impressora, mesa, bico, filamento da posição 1, versão)',
    guardar: 'Otimizador (v28): o perfil ensinado vai para o bucket (pasta otimizador/, com a máquina, a versão e a data no nome) e a Configuração guarda só o caminho, a impressão digital e a data',
    usar: 'Otimizador (v28): com as duas máquinas ensinadas, as duas cópias saem com o perfil ensinado (sem "falta ensinar") e o material ensinado (PETG Teste) aparece para escolher',
    recusa: 'Otimizador (v28): projeto que não serve para ensinar (impressora com mudanças, outra impressora, fatiado) é recusado com o motivo do motor e nada muda na Configuração',
    juntar: 'Otimizador (v28): ensinar de novo a mesma máquina (mesma versão) junta os materiais e tira do bucket o perfil de antes',
    caminho: 'Otimizador (v28): o caminho do perfil de antes que sai da pasta otimizador/ (../, de um backup ou do outro aparelho) não é lido nem apagado ao ensinar de novo',
    deNovo: 'Otimizador (v28): arquivo de uma versão mais nova do Bambu Studio que a do perfil ensinado: o cartão diz "Ensine de novo" e o botão leva para Ajustes',
    outroPC: 'Otimizador (v28): ensinar num computador vale no outro: o caminho que chega do outro aparelho aparece em Ajustes e o perfil é lido do bucket para as cópias',
    soltarEnsinar: 'Otimizador (v28): soltar os projetos de ensinar na aba Ajustes ensina as máquinas (não vai para a aba Otimizar)',
    nomes: 'Otimizador (v28): os nomes globais da página não repetem os do motor (o lado da página do motor é só o otmCriarCliente)',
    // 2ª entrega
    compVazio: 'Otimizador (v28, 2ª entrega): a aba Comparar tem os dois lugares para arquivos fatiados e diz quando comparar (mesma máquina, material e peças) e o que serve para o produto',
    compLe: 'Otimizador (v28, 2ª entrega): cada arquivo fatiado mostra a máquina (printer_model), o material (tipo + tray_info_idx), o tempo e o filamento (previsão do Bambu Studio), as peças por placa, o suporte e a peça fora da mesa',
    compDif: 'Otimizador (v28, 2ª entrega): a mesma máquina, material e quantidade mostram a diferença com o rótulo "previsão do Bambu Studio"; menos de 1 min e 0,5 g aparece como "igual"',
    compCusto: 'Otimizador (v28, 2ª entrega): o custo de cada arquivo pelo custoProduto (filamento ligado ao cadastrado), com o aviso enquanto o custo não foi conferido',
    compRecusa: 'Otimizador (v28, 2ª entrega): recusa comparar com outra máquina, outro material ou outra quantidade de peças, e diz por quê',
    compReceita: 'Otimizador (v28, 2ª entrega): confere se a receita ficou no fatiado (pela cópia desta página ou pelas regras) e avisa o que o Bambu Studio desfez',
    compEscape: 'Otimizador (v28, 2ª entrega): o nome dos objetos de dentro do fatiado aparece como texto, nunca como HTML',
    compRuim: 'Otimizador (v28, 2ª entrega): projeto sem fatiar e arquivo que não é .3mf não entram na comparação e o motivo aparece',
    compSoltar: 'Otimizador (v28, 2ª entrega): soltar dois arquivos fatiados na aba Comparar põe um em cada lugar; o fatiado da aba Otimizar vai para a Comparar pelo botão',
    usarUm: 'Otimizador (v28, 2ª entrega): "Usar no produto" abre a janela do produto já com o tempo e o filamento de UMA peça (as peças da placa lidas do arquivo e corrigíveis); salvar continua com a pessoa',
    usarMaior: 'Otimizador (v28, 2ª entrega): com a A1 e a A1 mini fatiadas, o tempo que vai para o produto é o MAIOR dos dois',
    usarPecas: 'Otimizador (v28, 2ª entrega): placa com objetos diferentes: a página pergunta quantas peças do produto ela imprime, e a resposta vale na janela do produto',
    guardar: 'Otimizador (v28, 2ª entrega): "Guardar no produto" põe as duas cópias no bucket (pasta otimizados/) e grava só arquivoA1, arquivoA1mini e o resumo pequeno no produto',
    guardarDeNovo: 'Otimizador (v28, 2ª entrega): guardar de novo troca as cópias do produto e tira as de antes do bucket',
    guardarGrande: 'Otimizador (v28, 2ª entrega): cópia acima de 50 MB não é guardada (avisa e fica só Baixar)',
    produtoMostra: 'Otimizador (v28, 2ª entrega): a janela do produto mostra as duas cópias guardadas com Baixar (o arquivo do bucket)',
    produtoOtimizar: 'Otimizador (v28, 2ª entrega): a lista de Produtos tem "Otimizar" no produto com Modelo 3D em .3mf, que abre a página com ele',
    duplicar: 'Otimizador (v28, 2ª entrega): Duplicar o produto não copia as cópias otimizadas nem o resumo',
    excluir: 'Otimizador (v28, 2ª entrega): Excluir o produto apaga as cópias otimizadas do bucket',
    devolvido: 'Otimizador (v28, 2ª entrega): "Conferir o que o Bambu Studio desfez" lista, em palavras, as regras da receita que voltaram no arquivo salvo',
    devolvidoOk: 'Otimizador (v28, 2ª entrega): arquivo salvo sem mudanças da receita: "Nada da receita voltou", com a máquina e as peças',
    excluirSo: 'Otimizador (v28, revisão da 2ª entrega): Excluir o produto só apaga as cópias da pasta otimizados/ que nenhum outro produto usa (o Duplicar de uma aba na 27 copia os campos; um caminho torto aponta para outro arquivo)',
    guardarFoto: 'Otimizador (v28, revisão da 2ª entrega): o resumo guardado no produto diz as escolhas das cópias que subiram, mesmo se a escolha muda durante o envio',
    // P2S (bico 0,4) como origem
    p2sOtimizar: 'Otimizador (P2S): um 3MF da P2S com bico 0,4 é aceito: o cartão diz "Arquivo da P2S: as cópias saem para a A1 e a A1 mini" e as duas cópias saem com o perfil ensinado e Baixar',
    p2sProcesso: 'Otimizador (P2S): processo da P2S sem irmão de mesmo nome (0.16mm Standard): o motor escolhe o mais parecido (0.16mm Optimal) sem perguntar e cada cópia diz qual escolheu',
    p2sMesa: 'Otimizador (P2S): PLA sem ensinar na Engineering Plate: a cópia A1 pergunta a mesa (a A1 mini, a pergunta de sempre) e a resposta refaz a cópia na Textured PEI',
    p2sOutra: 'Otimizador (P2S): a P2S com bico de 0,6 continua fora da lista, com o motivo que cita a A1, a A1 mini e a P2S com bico de 0,4',
    p2sComparar: 'Otimizador (P2S): na aba Comparar, o original da P2S compara com a cópia A1, com o rótulo "Máquinas diferentes: original na P2S, cópia na A1", e para o produto vai a cópia',
    p2sRecusa: 'Otimizador (P2S): a aba Comparar continua recusando a P2S contra um arquivo da A1 que não é cópia, e material diferente mesmo com a cópia',
    p2sPPA: 'Otimizador (P2S, revisão): PPA numa posição usada: as duas cópias perguntam com o motivo (bico de aço endurecido, impressora fechada), sem "Manter como está"',
    p2sTexto: 'Otimizador (P2S, revisão): nomes de um 3MF da P2S com HTML (filamento, peça, título e processo) aparecem como texto no cartão e nas cópias',
    p2sReferencia: 'Otimizador (P2S, revisão): o original da P2S contra a cópia de referência A1 (sem a receita): o rótulo de máquinas diferentes e "a diferença é só a da troca de máquina"',
  };

  await tenta([N42.menu, N42.busca, N42.pdf, N42.motor, N42.rede, N42.sinc], async () => {
    ok(N42.menu, NAV[0][0] === 'Operação' && NAV[0][1][1][0] === 'producao' && JSON.stringify(NAV[0][1][2]) === '["otimizador","Otimizador de arquivos"]' && NAV.flatMap(g => g[1]).length === 17 &&
      !!IC.otimizador && IC.otimizador !== IC.producao && typeof VIEWS.otimizador === 'function' && !!$('#nav a[href="#otimizador"] svg path'), NAV[0]);
    const acha = q => iniProcurar(q).some(r => r.ic === 'otimizador' && r.t === 'Otimizador de arquivos');
    const termos = ['otimizador', '3mf', 'a1 mini', 'bambu', 'economia'];
    ok(N42.busca, termos.every(acha), termos.map(q => [q, acha(q)]));
    const PDF = { otmCamada: 0.28, otmPrimeiraCamada: 0.2, otmParedes: 2, otmPreenchimento: 3, otmPadrao: 'gyroid', otmTopo: 3, otmBase: 2, otmEspessuraTopo: 0.8, otmEspessuraBase: 0,
      otmElevacao: 0.6, otmElevacaoTipo: 'Normal Lift', otmDesvioParedes: true, otmDesvioMaximo: 0, otmSuporteEstilo: 'tree_slim', otmMaterialPreferido: '' };
    const SUP = ['PLA', 'PETG'].flatMap(m => ['TopoZ', 'FundoZ', 'FolgaXY', 'InterfaceTopo', 'InterfaceFundo', 'EspacoInterface'].map(k => 'otmSuporte' + m + k));
    ok(N42.pdf, Object.keys(PDF).every(k => CONFIG_PADRAO[k] === PDF[k]) && SUP.every(k => CONFIG_PADRAO[k] === '') &&
      ['otmPerfilA1', 'otmPerfilA1Digital', 'otmPerfilA1Em', 'otmPerfilA1mini', 'otmPerfilA1miniDigital', 'otmPerfilA1miniEm'].every(k => CONFIG_PADRAO[k] === ''),
      Object.keys(PDF).filter(k => CONFIG_PADRAO[k] !== PDF[k]));
    const resp = await fetch('js/otimizador-worker.js?v=' + VERSAO, { cache: 'no-store' });
    const worker = resp.ok ? await resp.text() : '';
    const bloco = (/const OTM_REGRAS_PADRAO = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(worker) || [])[1] || '';
    const doMotor = {};
    for (const m of bloco.matchAll(/(otm[A-Za-z]+):\s*('([^']*)'|true|false|-?\d+(?:\.\d+)?)/g)) doMotor[m[1]] = m[3] !== undefined ? m[3] : m[2] === 'true' ? true : m[2] === 'false' ? false : Number(m[2]);
    const chavesCfg = Object.keys(CONFIG_PADRAO).filter(k => /^otm/.test(k) && !/^otmPerfil/.test(k));
    ok(N42.motor, Object.keys(doMotor).length >= 27 && chavesCfg.length === Object.keys(doMotor).length && chavesCfg.every(k => doMotor[k] === CONFIG_PADRAO[k]),
      { motor: Object.keys(doMotor).length, cfg: chavesCfg.length, dif: chavesCfg.filter(k => doMotor[k] !== CONFIG_PADRAO[k]) });
    const PROIBIDOS = ['fetch', 'XMLHttpRequest', 'importScripts', 'import(', 'eval', 'Function(', 'WebAssembly', 'WebSocket', 'EventSource', 'sendBeacon', 'DOMParser'];
    ok(N42.rede, resp.ok && /otmGerar/.test(worker) && /addEventListener\('message'/.test(worker) && PROIBIDOS.every(p => !worker.includes(p)),
      PROIBIDOS.filter(p => worker.includes(p)).concat(resp.ok ? [] : ['status ' + resp.status]));
    const regras = otmRegras();
    novoGrupo();
    S.config.otmParedes = 3; saveMeta('config');
    const op = grupoAtual && grupoAtual.ops.get('meta/config'), passo = op ? JSON.stringify(op.p) : '';
    S.config.otmParedes = 2; saveMeta('config'); novoGrupo();
    await pausa(150); await assenta35();
    doOutro37([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { otmTopo: 4 } }] }]);
    await pausa(150);
    const chegou = S.config.otmTopo === 4 && otmRegras().otmTopo === 4;
    doOutro37([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { otmTopo: 3 } }] }]);
    await pausa(150);
    ok(N42.sinc, chavesCfg.every(k => k in regras) && !Object.keys(regras).some(k => /^otmPerfil/.test(k)) && passo === '[{"s":{"otmParedes":3}}]' && chegou && S.config.otmTopo === 3, { passo, chegou });
  });

  await tenta([N42.abas, N42.entrada], async () => {
    limpa42();
    ir('otimizador'); await pausa(200);
    const abas = $$('#main .otm-abas button').map(b => b.textContent.trim());
    otmTrocarAba('ajustes'); await pausa(80);
    const naAjustes = location.hash === '#otimizador?aba=ajustes' && !!$('#otm-regras') && !!$('#otm-maquinas') && $('[data-otm-aba="ajustes"]').getAttribute('aria-pressed') === 'true';
    location.hash = 'otimizador?aba=comparar'; await pausa(200);
    const naComparar = otmAba === 'comparar' && !!$('#otm-comparar') && paginaAtual() === 'otimizador' && $('#nav a[href="#otimizador"]').classList.contains('on');
    otmAba = 'otimizar'; ir('painel'); await pausa(120); location.hash = 'otimizador'; await pausa(200);
    ok(N42.abas, JSON.stringify(abas) === '["Otimizar","Comparar","Ajustes"]' && naAjustes && naComparar && location.hash === '#otimizador?aba=otimizar' && !!$('#otm-entrada'),
      { abas, naAjustes, naComparar, hash: location.hash });
    ok(N42.entrada, /Nenhuma máquina ensinada/.test(txt42('#otm-falta-ensinar')) && /Ensinar em Ajustes/.test(txt42('#otm-falta-ensinar')) && /Escolher o projeto \.3mf/.test(txt42('#otm-entrada .otm-grande')) &&
      /Usar o Modelo 3D de um produto/.test(txt42('#otm-entrada')) && /150 MB/.test(txt42('#otm-entrada')) && /30 MB/.test(txt42('#otm-entrada')) && /original nunca muda/.test(txt42('#otm-entrada')),
      txt42('#otm-entrada'));
  });

  // as duas cópias de um projeto sintético da A1, sem máquina ensinada
  await tenta([N42.roda, N42.comeca, N42.duas, N42.cartao, N42.escada, N42.mesa, N42.baixar, N42.camada, N42.giro], async () => {
    limpa42(); ir('otimizador'); await pausa(120);
    const cubo = projeto42({}), antes = new Uint8Array(await cubo.arrayBuffer());
    otmComecar(cubo, { tipo: 'arquivo' });
    const lendo = otmAtual.fase === 'lendo' && !!$('#otm-trabalho .otm-barra') && /Cancelar/.test(txt42('#otm-trabalho'));
    await fim42();
    ok(N42.roda, otmAtual.fase === 'pronto' && otmAtual.copias.length === 2, { fase: otmAtual.fase, erro: otmAtual.erro });
    ok(N42.comeca, lendo, 0);
    const a1 = copia42('A1'), mini = copia42('A1mini');
    ok(N42.duas, a1.estado === 'gerada' && a1.bytes && a1.bytes.length > 100 && /^cubo42-A1-0\.4-otimizado-\d{8}-\d{4}\.3mf$/.test(a1.nome) && /^cubo42-A1mini-0\.4-otimizado-\d{8}-\d{4}\.3mf$/.test(mini.nome) &&
      a1.impressora && a1.impressora.fonte === 'arquivo' && mini.estado === 'esperaEnsinar' && !!$('#otm-copia-A1 .otm-bt-baixar') && txt42('#otm-copia-A1 .otm-nomearq').includes(a1.nome) &&
      /Ensine a máquina/.test(txt42('#otm-copia-A1mini')) && /Ensinar a A1 mini em Ajustes/.test(txt42('#otm-copia-A1mini')) && !$('#otm-copia-A1mini .otm-bt-baixar') &&
      /o que veio no arquivo/.test(txt42('#otm-copia-A1')), { a1: [a1.estado, a1.nome], mini: [mini.estado, mini.nome] });
    const cartao = txt42('#otm-cartao');
    ok(N42.cartao, ['Bambu Lab A1 0.4 nozzle', '0,4 mm', '0.20mm Standard @BBL A1', 'Generic PLA @BBL A1', 'Bambu Studio 02.08.02.61', '1 placa', '1 peça', 'Maior peça: 20 × 20 × 20 mm', 'Desligado',
      'CC BY-NC', 'Cubo de teste', 'Elis'].every(t => cartao.includes(t)) && /confira se a licença permite vender/i.test(cartao), cartao.slice(0, 900));
    const degraus = $$('#otm-copia-A1 .otm-escada li');
    ok(N42.escada, degraus.length === 4 && degraus[0].classList.contains('feito') && degraus.slice(1).every(li => !li.classList.contains('feito')) &&
      /Estrutura conferida.*Aberto no Bambu Studio.*Fatiado.*Impresso/.test(txt42('#otm-copia-A1 .otm-escada')) && /Não está pronto para imprimir/.test(txt42('#otm-copia-A1')) &&
      /Não está pronto para imprimir/.test(txt42('#otm-copia-A1mini')) && /O que muda nesta cópia/.test(txt42('#otm-copia-A1')) && /Altura da camada: 0,2 → 0,28/.test(txt42('#otm-copia-A1')) &&
      /Benefício esperado: Costuma/.test(txt42('#otm-copia-A1 .otm-beneficio')) && /Riscos/.test(txt42('#otm-copia-A1')) && a1.riscos.length > 0, txt42('#otm-copia-A1').slice(0, 600));
    const svg = $('#otm-copia-A1 svg[data-mesa]');
    ok(N42.mesa, !!svg && svg.dataset.mesa === '256' && !!svg.querySelector('.otm-m-peca') && !!svg.querySelector('.otm-m-brim') && /Da peça até a borda: \d+ mm; o brim precisa de [\d,]+ mm/.test(txt42('#otm-copia-A1 figcaption')),
      svg ? txt42('#otm-copia-A1 figcaption') : 'sem desenho');
    // Baixar: um arquivo por botão, com o nome da cópia; o original não muda
    const baixados = [], criar = URL.createObjectURL, clicar = HTMLAnchorElement.prototype.click, blobs = new Map();
    URL.createObjectURL = b => { const u = criar.call(URL, b); blobs.set(u, b); return u; };
    HTMLAnchorElement.prototype.click = function () { if (this.download) baixados.push({ nome: this.download, blob: blobs.get(this.href) }); else clicar.call(this); };
    try { $('#otm-copia-A1 .otm-bt-baixar').click(); } finally { URL.createObjectURL = criar; HTMLAnchorElement.prototype.click = clicar; }
    const b = baixados[0] && baixados[0].blob ? new Uint8Array(await baixados[0].blob.arrayBuffer()) : null;
    const depois = new Uint8Array(await cubo.arrayBuffer());
    ok(N42.baixar, baixados.length === 1 && baixados[0].nome === a1.nome && !!b && b.length === a1.bytes.length && b[0] === 0x50 && b[1] === 0x4b &&
      depois.length === antes.length && depois.every((x, i) => x === antes[i]) && avisos32().some(t => t.startsWith('Cópia A1 baixada')), { n: baixados.length, nome: baixados[0] && baixados[0].nome });
    // cada escolha refaz as duas cópias; durante o refazer, as de antes ficam apagadas e sem Baixar
    const antigas = otmAtual.copias;
    $$('#otm-plano .otm-seg button').find(x => x.dataset.v === '0.20').click();
    const apagadas = !!$('#main .otm-copias.otm-velhas') && $('#otm-copia-A1 .otm-bt-baixar').disabled;
    await fim42();
    const a1b = copia42('A1');
    ok(N42.camada, otmAtual.copias !== antigas && otmAtual.escolhas.camada === '0.20' && a1b.estado === 'gerada' && !otmLista(a1b.mudou).some(x => x.chave === 'layer_height') && apagadas &&
      $$('#otm-plano .otm-seg button.on').map(x => x.dataset.v).join() === '0.20', { camada: otmAtual.escolhas.camada, apagadas, mudou: otmLista(a1b.mudou).map(x => x.chave) });
    const antigas2 = otmAtual.copias;
    $('#otm-plano .otm-escolhas input[type=checkbox]').click();
    await fim42();
    ok(N42.giro, otmAtual.escolhas.girar === false && otmAtual.copias !== antigas2 && !$('#otm-plano .otm-escolhas input[type=checkbox]').checked, otmAtual.escolhas);
  });

  await tenta([N42.naoCabe], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    otmComecar(projeto42({ lado: 300, arquivo: 'grande42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const g = copia42('A1');
    ok(N42.naoCabe, g.estado === 'naoCabe' && g.semPendencia === false && txt42('#otm-copia-A1 .otm-nao-cabe') === 'Não cabe como está: arrume no Bambu Studio.' &&
      /Não cabe como está/.test(txt42('#otm-copia-A1 .selo')) && !/Cópia gerada/.test(txt42('#otm-copia-A1')) && /Baixar para arrumar/.test(txt42('#otm-copia-A1 .otm-bt-baixar')) &&
      !!$('#otm-copia-A1 .otm-m-peca.fora'), { estado: g.estado, selo: txt42('#otm-copia-A1 .selo') });
  });

  // objeto com preenchimento próprio (a regra global não vale nele até a pessoa marcar)
  await tenta([N42.objeto], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    otmComecar(projeto42({ preenchimento: '20%', arquivo: 'objeto42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const caixa = () => $$('#otm-plano .otm-escolhas label.check').find(l => /Aplicar a regra global também no objeto "Cubo teste" \(preenchimento\)/.test(l.textContent));
    const c0 = copia42('A1'), achou = !!caixa(), avisou = otmLista(c0.avisos).concat(otmLista(c0.riscos)).some(t => /tem ajuste próprio de preenchimento/.test(t));
    const antes = otmLista(c0.mudou).some(x => /Objeto "Cubo teste"/.test(x.texto));
    if (achou) caixa().querySelector('input').click();
    await fim42();
    ok(N42.objeto, achou && avisou && !antes && JSON.stringify(otmAtual.escolhas.aplicarEmObjetos) === '[2]' &&
      otmLista(copia42('A1').mudou).some(x => /Objeto "Cubo teste": Preenchimento 20% → 3%/.test(x.texto)) && !!caixa() && caixa().querySelector('input').checked,
      { achou, avisou, antes, escolhas: otmAtual.escolhas.aplicarEmObjetos });
  });

  // a pergunta do motor: PETG na Cool Plate (o Bambu Studio não fatia com a mesa a 0 °C)
  await tenta([N42.pergunta, N42.naoGerar], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    const petg = () => projeto42({ mesa: 'Cool Plate', filamento: 'Generic PETG @BBL A1', tipo: 'PETG', fria: '0', arquivo: 'petg42.3mf' });
    otmComecar(petg(), { tipo: 'arquivo' });
    await fim42();
    const q = copia42('A1');
    const botoes = $$('#otm-copia-A1 .otm-pergunta .otm-chip').map(x => x.textContent.trim());
    const perguntou = q.estado === 'pergunta' && /Cool Plate/.test(txt42('#otm-copia-A1 .otm-pergunta')) && botoes.length === 3 && /Textured PEI/.test(botoes[0]) && /Não gerar a cópia A1/.test(botoes[2]) &&
      /Falta responder/.test(txt42('#otm-copia-A1 .selo')) && !$('#otm-copia-A1 .otm-bt-baixar');
    $$('#otm-copia-A1 .otm-pergunta .otm-chip')[0].click();
    await fim42();
    const r = copia42('A1');
    ok(N42.pergunta, perguntou && otmAtual.escolhas.respostas['mesa-A1'] === 'texturizada' && r.estado === 'gerada' && !$('#otm-copia-A1 .otm-pergunta') &&
      otmLista(r.mudou).some(x => /Mesa: Cool Plate → Textured PEI/.test(x.texto)), { perguntou, botoes, estado: r.estado });
    otmComecar(petg(), { tipo: 'arquivo' });
    await fim42();
    $$('#otm-copia-A1 .otm-pergunta .otm-chip')[2].click();
    await fim42();
    const sem = copia42('A1').estado === 'semCopia' && /Você escolheu não gerar a cópia A1/.test(txt42('#otm-copia-A1')) && /Não gerada/.test(txt42('#otm-copia-A1 .selo'));
    $$('#otm-copia-A1 button').find(x => /Gerar esta cópia/.test(x.textContent)).click();
    await fim42();
    ok(N42.naoGerar, sem && copia42('A1').estado === 'pergunta' && !Object.values(otmAtual.escolhas.respostas).includes('naoGerar'), { sem, estado: copia42('A1').estado });
  });

  // Cancelar: logo ao começar (a página nem chega a chamar o motor) e com o motor trabalhando num arquivo mais pesado
  await tenta([N42.cancelar], async () => {
    limpa42(); ir('otimizador'); await pausa(80); limparAvisos();
    otmComecar(projeto42({}), { tipo: 'arquivo' });
    otmCancelar();
    await pausa(300); render(); await pausa(50);
    const cancelou = otmAtual.fase === 'cancelado' && /Otimização cancelada/.test(txt42('#otm-cancelado')) && avisos32().some(t => t.startsWith('Otimização cancelada.')) && !otmAtual.copias.length;
    const pesado = projeto42({ grade: 260, arquivo: 'pesado42.3mf' });
    otmComecar(pesado, { tipo: 'arquivo' });
    let ocupado = false;
    for (let i = 0; i < 400 && !ocupado && otmAtual.trabalhando; i++) { ocupado = !!(otmCliente && otmCliente.ocupado()); if (!ocupado) await pausa(5); }
    otmCancelar();
    await pausa(200);
    const parou = otmAtual.fase === 'cancelado' && !otmCliente.ocupado() && !otmAtual.trabalhando;
    $$('#otm-cancelado button').find(x => /Otimizar de novo/.test(x.textContent)).click();
    await fim42();
    ok(N42.cancelar, cancelou && ocupado && parou && otmAtual.fase === 'pronto' && otmAtual.arquivo === pesado && copia42('A1').estado === 'gerada', { cancelou, ocupado, parou, fase: otmAtual.fase });
  });

  // limites de tamanho e o arquivo errado
  await tenta([N42.limites], async () => {
    limpa42(); ir('otimizador'); await pausa(80); limparAvisos();
    otmComecar({ name: 'enorme42.3mf', size: 160 * MB42 }, { tipo: 'arquivo' });
    await pausa(80);
    ok(N42.limites, /31 MB: pesado demais para otimizar no celular \(até 30 MB\)\. Use o computador\./.test(otmProblemaDoArquivo({ name: 'a.3mf', size: 31 * MB42 }, true)) &&
      otmProblemaDoArquivo({ name: 'a.3mf', size: 29 * MB42 }, true) === '' && otmProblemaDoArquivo({ name: 'a.3mf', size: 140 * MB42 }, false) === '' &&
      /mais do que a página otimiza \(até 150 MB\)/.test(otmProblemaDoArquivo({ name: 'a.3mf', size: 151 * MB42 }, false)) &&
      /\.3mf/.test(otmProblemaDoArquivo({ name: 'peca.stl', size: 10 }, false)) && /vazio/.test(otmProblemaDoArquivo({ name: 'a.3mf', size: 0 }, false)) &&
      otmAtual.fase === 'vazio' && avisos32().some(t => /160 MB, mais do que a página otimiza \(até 150 MB\)/.test(t)), avisos32());
  });
  await tenta([N42.pesado], async () => {
    ok(N42.pesado, /no celular pode demorar e pesar\. Se a página travar, use o computador/.test(otmAvisoDoArquivo({ name: 'a.3mf', size: 16 * MB42 }, true)) &&
      otmAvisoDoArquivo({ name: 'a.3mf', size: 14 * MB42 }, true) === '' && /não dá para guardar no produto; só baixar/.test(otmAvisoDoArquivo({ name: 'a.3mf', size: 51 * MB42 }, false)) &&
      otmAvisoDoArquivo({ name: 'a.3mf', size: 49 * MB42 }, false) === '', 0);
  });

  // o arquivo fatiado vai para a aba Comparar, sem passar pelo motor
  await tenta([N42.fatiado], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    const fatiado = new File([new Uint8Array([0x50, 0x4b, 5, 6])], 'peca42.gcode.3mf');
    otmComecar(fatiado, { tipo: 'arquivo' });
    await pausa(60);
    const viu = otmAtual.fase === 'fatiado' && /já está fatiado/.test(txt42('#otm-fatiado')) && /peca42\.gcode\.3mf/.test(txt42('#otm-fatiado')) && otmFatiado === fatiado && !otmAtual.trabalhando &&
      /serve para comparar o tempo e o filamento/.test(txt42('#otm-fatiado')) && $$('#otm-fatiado button').map(x => x.textContent.trim()).join('|') === 'Escolher o projeto .3mf|Comparar este arquivo';
    $('#otm-para-comparar').click(); await fimComp42();
    // o arquivo de 4 bytes vai para o 1º lugar da aba Comparar, e o motor diz que ele não serve
    ok(N42.fatiado, viu && otmAba === 'comparar' && otmComp[0] && otmComp[0].arquivo === fatiado && !otmComp[0].lendo && !!otmComp[0].erro && $('#otm-lugar-0').dataset.estado === 'erro' &&
      !!$('#otm-lugar-0 .neg') && !otmAtual.trabalhando, { viu, aba: otmAba, lugar: txt42('#otm-lugar-0') });
    otmTrocarAba('otimizar'); await pausa(60);
  });

  // o Modelo 3D de um produto (na demonstração, o banco do navegador guarda o próprio arquivo)
  await tenta([N42.produto, N42.deProdutos], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    const blob = projeto42({ arquivo: 'produto42.3mf' });
    await DB.enviarArquivo('modelos/v28-produto42.3mf', blob, 'application/octet-stream');
    put('produtos', { id: 'v28-prod', nome: 'Cubo do produto', materiais: [], horas: 1, estoque: 0, arquivo: { path: 'modelos/v28-produto42.3mf', nome: 'produto42.3mf', tamanho: blob.size } });
    put('produtos', { id: 'v28-stl', nome: 'Peça em STL', materiais: [], horas: 1, estoque: 0, arquivo: { path: 'modelos/v28-peca.stl', nome: 'peca.stl', tamanho: 100 } });
    await pausa(120); await assenta35();
    const guardado = await DB.lerArquivo('modelos/v28-produto42.3mf');
    otmEscolherProduto(); await pausa(80);
    const lista = $$('#modal .otm-prod').map(li => li.textContent.replace(/\s+/g, ' ').trim());
    $$('#modal .otm-prod button').find(x => x.dataset.id === 'v28-prod').click();
    await fim42();
    ok(N42.produto, guardado === blob && lista.some(t => /Cubo do produto/.test(t) && /produto42\.3mf/.test(t)) && !lista.some(t => /Peça em STL/.test(t)) && otmAtual.fase === 'pronto' &&
      otmAtual.origem && otmAtual.origem.produtoId === 'v28-prod' && /Modelo 3D do produto Cubo do produto/.test(txt42('#otm-entrada')) && copia42('A1').estado === 'gerada' &&
      /^produto42-A1-0\.4-otimizado-/.test(copia42('A1').nome), { lista, fase: otmAtual.fase });
    limpa42();
    ir('produtos'); await pausa(150);
    otmAbrirComProduto('v28-prod');
    await pausa(250); await fim42();
    ok(N42.deProdutos, paginaAtual() === 'otimizador' && otmAba === 'otimizar' && otmAtual.origem && otmAtual.origem.produtoId === 'v28-prod' && otmAtual.fase === 'pronto' && !otmProdutoId,
      { pg: paginaAtual(), fase: otmAtual.fase });
  });

  // arrastar e soltar em qualquer lugar da página
  await tenta([N42.arrastar], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    const solto = projeto42({ arquivo: 'solto42.3mf' }), dt = new DataTransfer();
    dt.items.add(solto);
    const sobre = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#main .head').dispatchEvent(sobre);
    const marcou = $('#otm-entrada').classList.contains('sobre');
    const soltar = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#main .head').dispatchEvent(soltar);
    await fim42();
    ok(N42.arrastar, sobre.defaultPrevented && soltar.defaultPrevented && marcou && otmAtual.arquivo === solto && otmAtual.fase === 'pronto' && !$('#otm-entrada').classList.contains('sobre'),
      { d: sobre.defaultPrevented, s: soltar.defaultPrevented, marcou, fase: otmAtual.fase });
  });

  // o texto de dentro do 3MF é dado: aparece como texto, nunca como HTML
  await tenta([N42.escape], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    window.__otm42 = 0;
    otmComecar(projeto42({ nome: '<img src=x onerror="window.__otm42=1">', titulo: '<b id="otm42b">Título</b>', arquivo: 'armadilha42.3mf' }), { tipo: 'arquivo' });
    await fim42(); await pausa(150);
    ok(N42.escape, otmAtual.fase === 'pronto' && !$('#otm42b') && !$('#main img[src="x"]') && window.__otm42 === 0 && txt42('#otm-cartao').includes('<b id="otm42b">Título</b>'),
      { fase: otmAtual.fase, x: window.__otm42 });
  });

  // o perfil ensinado: o caminho guardado na Configuração é lido do bucket e vai para o motor (um perfil estragado o motor recusa e avisa);
  // caminho fora da pasta otimizador/ não é lido
  await tenta([N42.perfil], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    await DB.enviarArquivo('otimizador/v28-a1.json', new Blob(['{"formato":"estragado"}'], { type: 'application/json' }));
    Object.assign(S.config, { otmPerfilA1: 'otimizador/v28-a1.json', otmPerfilA1mini: 'modelos/v28-produto42.3mf' }); saveMeta('config');
    await pausa(120); await assenta35();
    otmComecar(projeto42({}), { tipo: 'arquivo' });
    await fim42();
    const avisos = otmLista(otmAtual.avisos).concat(otmAtual.avisosPerfis);
    ok(N42.perfil, avisos.some(t => /perfil ensinado da A1 está estragado/.test(t)) && avisos.some(t => /Não consegui ler o perfil ensinado da A1 mini/.test(t)) &&
      copia42('A1').estado === 'gerada' && copia42('A1mini').estado === 'esperaEnsinar' && /estragado/.test(txt42('#main')), avisos);
    Object.assign(S.config, { otmPerfilA1: '', otmPerfilA1mini: '' }); saveMeta('config');
    await pausa(120); await assenta35();
  });

  await tenta([N42.ajustes, N42.nomes], async () => {
    limpa42(); ir('otimizador'); await pausa(80);
    otmTrocarAba('ajustes'); await pausa(80);
    const maq = txt42('#otm-maquinas'), fr = $('#otm-regras'), sup = txt42('#otm-suporte'), cf = k => (campoDoForm(fr, k) || {});
    ok(N42.ajustes, (maq.match(/Ainda não ensinada/g) || []).length === 2 && /Escolher os projetos de ensinar/.test(maq) && /ensinar-A1\.3mf e ensinar-A1mini\.3mf/.test(maq) &&
      !!fr && fr.tagName === 'FORM' && cf('otmCamada').value === '0,28' && cf('otmPrimeiraCamada').value === '0,2' && cf('otmParedes').value === '2' && cf('otmPreenchimento').value === '3' &&
      cf('otmPadrao').value === 'gyroid' && cf('otmElevacaoTipo').value === 'Normal Lift' && cf('otmSuporteEstilo').value === 'tree_slim' && cf('otmDesvioParedes').checked === true &&
      cf('otmMaterialPreferido').value === '' && /Voltar ao padrão do prompt/.test(txt42('#otm-regras')) && (sup.match(/Suporte não ajustado/g) || []).length === 2 &&
      !!$('#otm-suporte fieldset[data-mat="PLA"]') && !!$('#otm-suporte fieldset[data-mat="PETG"]'), { maq: maq.slice(0, 300), sup: sup.slice(0, 200) });
    const MOTOR = ['otmAnalisar', 'otmGerar', 'otmEnsinar', 'otmSha256', 'otmLerEnsinado', 'otmLerProjeto', 'otmGravarProjeto', 'otmNormalizarRegras', 'otmMontarConfig', 'otmRegrasPadrao',
      'otmNomeSaida', 'otmGrupoDaChave', 'otmCompararVersao', 'otmAnalisarPacote', 'otmGerarCopia', 'otmAbrirZip', 'otmLerParte', 'otmLerTexto', 'otmLerBinario', 'otmPercorrerParte',
      'otmEscreverZip', 'otmLerMalha', 'otmLerConfigModelo', 'otmEditarPlacas', 'otmMesaDoProjeto', 'otmFolgasDoProjeto', 'otmPlanejarPosicoes', 'otmMontarBuild', 'otmTipoPacote',
      'otmPlanejarLimpeza', 'otmCrc32', 'otmNumeroTexto', 'otmColunasPlacas', 'otmOrigemPlaca', 'otmPlacaDaCaixa', 'otmBinario', 'otmBytesDeBinario', 'otmTextoDeBinario', 'otmBinarioDeTexto',
      'otmLerFatiado', 'otmCompararDevolvido'];
    ok(N42.nomes, typeof otmCriarCliente === 'function' && MOTOR.every(n => !(n in window)) && typeof otmComecar === 'function', MOTOR.filter(n => n in window));
  });

  // os campos da aba Ajustes contra o motor: as opções (PADROES_PREENCHIMENTO, ESTILOS_SUPORTE, TIPOS_ELEVACAO) e os limites (REGRAS_VALIDAS e
  // SUPORTE_CAMPOS), lidos do texto do worker (sem eval)
  await tenta([N42.campos], async () => {
    const resp = await fetch('js/otimizador-worker.js?v=' + VERSAO, { cache: 'no-store' }), worker = resp.ok ? await resp.text() : '';
    const conj = nome => {
      const m = new RegExp('const ' + nome + ' = new Set\\(([\\s\\S]*?)\\);').exec(worker);
      if (!m) return [];
      const lits = [...m[1].matchAll(/'([^']*)'/g)].map(x => x[1]);
      return /^nomes\(/.test(m[1].trim()) ? lits.join('').trim().split(/\s+/) : lits;
    };
    const SETS = { PADROES_PREENCHIMENTO: conj('PADROES_PREENCHIMENTO'), ESTILOS_SUPORTE: conj('ESTILOS_SUPORTE'), TIPOS_ELEVACAO: conj('TIPOS_ELEVACAO') };
    const blocoR = (/const REGRAS_VALIDAS = \{([\s\S]*?)\};/.exec(worker) || [])[1] || '', motorR = {};
    for (const x of blocoR.matchAll(/(otm[A-Za-z]+): \['(num|int|sim|texto|um)'(?:, ([^\]]+))?\]/g)) motorR[x[1]] = { t: x[2], resto: (x[3] || '').trim() };
    const difR = OTM_CAMPOS_REGRAS.filter(f => {
      const m = motorR[f.k];
      if (!m || m.t !== f.t) return true;
      if (f.t === 'num' || f.t === 'int') { const [a, b] = m.resto.split(',').map(Number); return a !== f.min || b !== f.max; }
      if (f.t === 'um') { const s = SETS[m.resto] || []; return s.length !== f.op.length || !s.every(v => f.op.some(([x]) => x === v)); }
      return false;
    }).map(f => f.k);
    const blocoS = (/const SUPORTE_CAMPOS = \[([\s\S]*?)\];/.exec(worker) || [])[1] || '';
    const motorS = [...blocoS.matchAll(/\['(\w+)', '[a-z_]+', '(num|int)', (-?[\d.]+), (-?[\d.]+)\]/g)].map(x => x.slice(1, 5).join('|'));
    const paginaS = OTM_CAMPOS_SUPORTE.map(c => [c[0], c[2], c[3], c[4]].join('|'));
    ok(N42.campos, Object.keys(motorR).length === 15 && OTM_CAMPOS_REGRAS.length === 15 && !difR.length && motorS.length === 6 && JSON.stringify(motorS) === JSON.stringify(paginaS) &&
      SETS.PADROES_PREENCHIMENTO.length === 20 && SETS.ESTILOS_SUPORTE.length === 7 && SETS.TIPOS_ELEVACAO.length === 4 && JSON.stringify(OTM_MATERIAIS_SUPORTE) === '["PLA","PETG"]',
      { difR, motorS, paginaS, sets: Object.values(SETS).map(s => s.length), motorR: Object.keys(motorR).length });
  });

  // as regras do prompt: o limite, o rascunho, salvar só o que mudou, "Voltar ao padrão do prompt" e o Desfazer
  await tenta([N42.regras, N42.padrao], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const fr = () => $('#otm-regras'), cf = k => campoDoForm(fr(), k);
    campo42('#otm-regras', 'otmParedes', '0');
    fr().requestSubmit(); await pausa(60);
    const recusou = S.config.otmParedes === 2 && avisos32().some(t => /Paredes: use um número de 1 a 50\./.test(t)) && document.activeElement === cf('otmParedes');
    campo42('#otm-regras', 'otmParedes', '3');
    campo42('#otm-regras', 'otmCamada', '0,24');
    cf('otmParedes').blur(); render(); await pausa(40);
    const ficou = cf('otmParedes').value === '3' && cf('otmCamada').value === '0,24' && !$('[data-otm-rascunho="regras"]').hidden && $('[data-otm-rascunho="suporte"]').hidden;
    novoGrupo();
    fr().requestSubmit();
    const op = grupoAtual && grupoAtual.ops.get('meta/config'), passo = op && op.p.length === 1 ? Object.keys(op.p[0].s || {}).sort().join() : '';
    await pausa(60); await assenta35();
    ok(N42.regras, recusou && ficou && S.config.otmParedes === 3 && S.config.otmCamada === 0.24 && passo === 'otmCamada,otmParedes' && otmRegras().otmCamada === 0.24 && !otmRascunho &&
      $('[data-otm-rascunho="regras"]').hidden && cf('otmCamada').value === '0,24' && avisos32().some(t => /Regras salvas/.test(t)), { recusou, ficou, passo, cfg: [S.config.otmParedes, S.config.otmCamada] });
    limparAvisos();
    $('#otm-bt-padrao').click(); await pausa(60);
    const voltou = S.config.otmCamada === 0.28 && S.config.otmParedes === 2 && cf('otmCamada').value === '0,28' && avisos32().some(t => /Regras de volta ao padrão do prompt \(2 regras mudaram\)/.test(t));
    const desfazer = $$('#toasts .toast.com-acao button').find(b => b.textContent === 'Desfazer');
    if (desfazer) desfazer.click();
    await pausa(80); await assenta35();
    const desfez = S.config.otmCamada === 0.24 && S.config.otmParedes === 3 && cf('otmParedes').value === '3';
    S.config.otmSuportePLATopoZ = 0.2; saveMeta('config'); await assenta35();
    $('#otm-bt-padrao').click(); await pausa(60); await assenta35();
    ok(N42.padrao, voltou && !!desfazer && desfez && S.config.otmCamada === 0.28 && S.config.otmParedes === 2 && S.config.otmSuportePLATopoZ === 0.2, { voltou, desfazer: !!desfazer, desfez });
    S.config.otmSuportePLATopoZ = ''; saveMeta('config'); await assenta35();
    limparAvisos();
  });

  // a tabela de suporte por material
  await tenta([N42.suporte], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    campo42('#otm-suporte', 'otmSuportePETGTopoZ', '6');
    $('#otm-suporte').requestSubmit(); await pausa(40);
    const recusou = S.config.otmSuportePETGTopoZ === '' && avisos32().some(t => /Distância Z em cima \(mm\): use um número de 0 a 5\./.test(t));
    campo42('#otm-suporte', 'otmSuportePETGTopoZ', '0,2');
    campo42('#otm-suporte', 'otmSuportePETGInterfaceFundo', '-1');
    $('#otm-suporte').requestSubmit(); await pausa(60); await assenta35();
    const leg = m => txt42(`#otm-suporte fieldset[data-mat="${m}"] legend`);
    const gravou = S.config.otmSuportePETGTopoZ === 0.2 && S.config.otmSuportePETGInterfaceFundo === -1 && /Ajustado: 2 valores/.test(leg('PETG')) && /Suporte não ajustado/.test(leg('PLA')) &&
      otmRegras().otmSuportePETGTopoZ === 0.2 && otmRegras().otmSuportePLATopoZ === '' && avisos32().some(t => /Suporte por material salvo/.test(t));
    campo42('#otm-suporte', 'otmSuportePETGTopoZ', '');
    campo42('#otm-suporte', 'otmSuportePETGInterfaceFundo', '');
    $('#otm-suporte').requestSubmit(); await pausa(60); await assenta35();
    ok(N42.suporte, recusou && gravou && S.config.otmSuportePETGTopoZ === '' && S.config.otmSuportePETGInterfaceFundo === '' && (txt42('#otm-suporte').match(/Suporte não ajustado/g) || []).length === 2,
      { recusou, gravou, cfg: [S.config.otmSuportePETGTopoZ, S.config.otmSuportePETGInterfaceFundo], pla: leg('PLA'), petg: leg('PETG') });
    limparAvisos();
  });

  // ensinar as duas máquinas (3MF sintéticos de ensinar), o que fica guardado e as cópias com o perfil ensinado
  await tenta([N42.ensinar, N42.guardar, N42.usar], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const t0 = Date.now();
    otmEnsinarArquivos([ensinar42(), ensinarMini42()]);
    // logo ao começar (antes do motor responder): o primeiro arquivo sendo lido e o botão travado
    const lendo = otmEnsino.trabalhando && /Lendo ensinar-A1\.3mf/.test(txt42('#otm-ensinando')) && !!$('#otm-bt-ensinar') && $('#otm-bt-ensinar').disabled;
    await fimEnsino42(); guardaPerfis42();
    const rec = $$('#otm-maquinas .otm-reconhecido[data-ok="1"]').map(x => x.textContent.replace(/\s+/g, ' ').trim()), t1 = rec[0] || '', t2 = rec[1] || '';
    ok(N42.ensinar, lendo && rec.length === 2 && /^ensinar-A1\.3mf: reconheci a A1\./.test(t1) && /Bambu Lab A1 0\.4 nozzle \(Bambu Lab A1\)/.test(t1) && /256 × 256 mm, altura 256 mm/.test(t1) &&
      /Bico ?0,4 mm/.test(t1) && /Processo e impressora sem mudanças/.test(t1) && /Filamento na posição 1 ?PETG Teste/.test(t1) && /Bambu Studio ?02\.08\.02\.61/.test(t1) &&
      /^ensinar-A1mini\.3mf: reconheci a A1 mini\./.test(t2) && /180 × 180 mm, altura 180 mm/.test(t2) && /0\.28mm Extra Draft @BBL A1M/.test(t2) &&
      avisos32().some(t => /Máquinas ensinadas: A1 e A1 mini\./.test(t)) && (txt42('#otm-maquinas').match(/Ensinada em \d{2}\/\d{2}\/\d{4}/g) || []).length === 2 &&
      /Materiais: PETG Teste/.test(txt42('#otm-maquinas li[data-maquina="A1mini"]')) && !otmClienteEnsino.ocupado(), { lendo, t1: t1.slice(0, 500), t2: t2.slice(0, 300) });
    const pA1 = S.config.otmPerfilA1, pMini = S.config.otmPerfilA1mini, dA1 = otmDigital('A1') || {}, dMini = otmDigital('A1mini') || {};
    const bA1 = await DB.lerArquivo(pA1), jA1 = bA1 ? JSON.parse(await bA1.text()) : {};
    const emOk = k => { const t = Date.parse(S.config[k]); return t >= t0 - 1000 && t <= Date.now() + 1000; };
    ok(N42.guardar, /^otimizador\/[a-z0-9]+-perfil-A1-02\.08\.02\.61-\d{8}-\d{4}\.json$/.test(pA1) && /^otimizador\/[a-z0-9]+-perfil-A1mini-02\.08\.02\.61-\d{8}-\d{4}\.json$/.test(pMini) &&
      dA1.impressora === 'Bambu Lab A1 0.4 nozzle' && dA1.modelo === 'Bambu Lab A1' && dA1.mesa === 256 && dA1.bico === '0.4' && dA1.semMudancas === true && dA1.filamento1 === 'PETG Teste' &&
      dA1.versao === '02.08.02.61' && dMini.mesa === 180 && dMini.impressora === 'Bambu Lab A1 mini 0.4 nozzle' && emOk('otmPerfilA1Em') && emOk('otmPerfilA1miniEm') &&
      jA1.formato === 'nexos-otimizador-perfil' && jA1.maquina === 'A1' && jA1.filamentos[0].nome === 'PETG Teste' &&
      Object.keys(S.config).filter(k => /^otm/.test(k)).every(k => String(S.config[k]).length < 400), { pA1, pMini, dA1, dMini });
    otmTrocarAba('otimizar'); await pausa(60);
    const semFalta = !$('#otm-falta-ensinar') && !!$('#otm-entrada .otm-grande');
    S.config.otmMaterialPreferido = 'PETG Teste'; // o dono escolhe o preferido em Ajustes (o padrão é vazio)
    otmComecar(projeto42({}), { tipo: 'arquivo' });
    await fim42();
    const a1 = copia42('A1'), mini = copia42('A1mini'), chips = $$('#otm-plano .otm-chip').map(b => b.textContent.trim());
    const petg = $$('#otm-plano .otm-chip').find(b => /PETG Teste/.test(b.textContent));
    if (petg) petg.click();
    await fim42();
    ok(N42.usar, semFalta && a1.estado === 'gerada' && mini.estado === 'gerada' && a1.impressora.fonte === 'ensinado' && mini.impressora.fonte === 'ensinado' &&
      !/Falta ensinar/.test(txt42('#main .otm-copias')) && chips.join('|') === 'O do arquivo|PETG Teste preferido' && otmAtual.escolhas.material === 'PETG Teste' &&
      otmLista(copia42('A1').mudou).some(x => /PETG Teste/.test(x.texto)), { semFalta, a1: a1.estado, mini: mini.estado, chips, mudou: otmLista(copia42('A1').mudou).map(x => x.texto).slice(0, 6) });
  });

  // o que não serve para ensinar: recusado com o motivo do motor (ou da página, no fatiado) e nada muda
  await tenta([N42.recusa], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const foto = () => JSON.stringify(Object.keys(S.config).filter(k => /^otmPerfil/.test(k)).map(k => [k, S.config[k]]));
    const antes = foto();
    otmEnsinarArquivos([ensinar42({ difs: ['', '', 'z_hop'], arquivo: 'mexida42.3mf' }), ensinar42({ difs: ['wall_loops', '', 'z_hop'], arquivo: 'duas42.3mf' }),
      new File([new Uint8Array([0x50, 0x4b, 5, 6])], 'fatiado42.gcode.3mf')]);
    await fimEnsino42();
    const ruins = $$('#otm-maquinas .otm-reconhecido[data-ok="0"]').map(x => x.textContent.replace(/\s+/g, ' ').trim());
    ok(N42.recusa, ruins.length === 3 && /^mexida42\.3mf: não deu para ensinar\. A impressora deste projeto tem mudanças em relação ao perfil oficial/.test(ruins[0]) &&
      /^duas42\.3mf: não deu para ensinar\. O processo e a impressora deste projeto têm mudanças/.test(ruins[1]) &&
      /^fatiado42\.gcode\.3mf: não deu para ensinar\. Para ensinar a máquina, envie o projeto \(\.3mf\)/.test(ruins[2]) && foto() === antes && avisos32().some(t => /Nenhum projeto serviu para ensinar/.test(t)),
      { ruins, igual: foto() === antes });
    limparAvisos();
  });

  // ensinar de novo a A1 com outro filamento na posição 1 (mesma versão): o motor junta, e o perfil de antes sai do bucket
  await tenta([N42.juntar], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const velho = S.config.otmPerfilA1;
    otmEnsinarArquivos([ensinar42({ filamento: 'PLA Teste', tipo: 'PLA', arquivo: 'ensinar-pla42.3mf' })]);
    await fimEnsino42(); guardaPerfis42();
    const novo = S.config.otmPerfilA1, c = otmEnsinadosCache.A1 || {}, velhoSumiu = !(await DB.lerArquivo(velho)), rec = txt42('#otm-maquinas .otm-reconhecido[data-ok="1"]');
    ok(N42.juntar, !!novo && novo !== velho && velhoSumiu && c.path === novo && JSON.stringify(c.nomes) === '["PLA Teste","PETG Teste"]' && /Juntado ao perfil já ensinado: 1 processo e 2 filamentos\./.test(rec) &&
      /Materiais: PLA Teste, PETG Teste/.test(txt42('#otm-maquinas li[data-maquina="A1"]')) && (otmDigital('A1') || {}).filamento1 === 'PLA Teste',
      { novo, velho, velhoSumiu, nomes: c.nomes, rec: rec.slice(0, 300) });
    limparAvisos();
  });

  // o caminho do perfil de antes vem da Configuração (o outro aparelho, um backup): com ../ ou só pontos ele não é lido nem apagado
  await tenta([N42.caminho], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const apagados = [], lidos = [], apagar = DB.removerArquivos, ler = DB.lerArquivo;
    DB.removerArquivos = async ps => { apagados.push(...ps); return apagar.call(DB, ps); };
    DB.lerArquivo = async (p, n) => { lidos.push(p); return ler.call(DB, p, n); };
    try {
      for (const torto of ['otimizador/../modelos/v28-produto42.3mf', 'otimizador/..']) {
        S.config.otmPerfilA1 = torto; otmEnsinadosCache.A1 = null;
        otmEnsinarArquivos([ensinar42({ arquivo: 'caminho42.3mf' })]);
        await fimEnsino42(); guardaPerfis42();
      }
    } finally { DB.removerArquivos = apagar; DB.lerArquivo = ler; }
    ok(N42.caminho, !apagados.some(p => /\.\./.test(p)) && !lidos.some(p => /\.\./.test(p)) && /^otimizador\/[A-Za-z0-9._-]+$/.test(S.config.otmPerfilA1) &&
      otmEnsino.resultados.length === 1 && otmEnsino.resultados[0].ok, { apagados, lidos, path: S.config.otmPerfilA1 });
    limparAvisos();
  });

  // arquivo de uma versão mais nova do Bambu Studio que a do perfil ensinado
  await tenta([N42.deNovo], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({ versao: '02.09.00.70', arquivo: 'novo42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const cartao = txt42('#otm-cartao'), bt = $('#otm-ensinar-de-novo');
    if (bt) bt.click();
    await pausa(80);
    ok(N42.deNovo, /versão mais nova do Bambu Studio \(02\.09\.00\.70\) que a do perfil ensinado da A1 \(02\.08\.02\.61\)\. Ensine de novo\./.test(cartao) && !!bt && otmAba === 'ajustes' && !!$('#otm-maquinas'),
      { cartao: cartao.slice(0, 500), bt: !!bt, aba: otmAba });
    otmTrocarAba('otimizar'); await pausa(40);
  });

  // ensinar num computador vale no outro: o caminho do perfil chega pela Configuração e o arquivo é lido do bucket
  await tenta([N42.outroPC], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80);
    const base = JSON.parse(otmEnsinadosCache.A1mini ? otmEnsinadosCache.A1mini.json : await (await DB.lerArquivo(S.config.otmPerfilA1mini)).text());
    base.filamentos.push(Object.assign({}, base.filamentos[0], { nome: 'PETG do outro PC' }));
    const path = 'otimizador/v28-outro-pc-perfil-A1mini.json';
    await DB.enviarArquivo(path, new Blob([JSON.stringify(base)], { type: 'application/json' }), 'application/json');
    perfis42.add(path);
    doOutro37([{ c: 'meta', i: 'config', t: 'mesclar', p: [{ s: { otmPerfilA1mini: path, otmPerfilA1miniEm: '2026-12-01T12:00:00.000Z', otmPerfilA1miniDigital: S.config.otmPerfilA1miniDigital } }] }]);
    await pausa(300); render(); await pausa(250);
    const linha = txt42('#otm-maquinas li[data-maquina="A1mini"]');
    otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({}), { tipo: 'arquivo' });
    await fim42();
    const chips = $$('#otm-plano .otm-chip').map(b => b.textContent.trim());
    ok(N42.outroPC, S.config.otmPerfilA1mini === path && /Ensinada em 01\/12\/2026/.test(linha) && /PETG do outro PC/.test(linha) && (otmEnsinadosCache.A1mini || {}).path === path &&
      copia42('A1mini').estado === 'gerada' && chips.some(t => /PETG do outro PC/.test(t)), { linha, chips, estado: copia42('A1mini').estado });
  });

  // soltar os projetos de ensinar na aba Ajustes
  await tenta([N42.soltarEnsinar], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80); limparAvisos();
    const dt = new DataTransfer();
    dt.items.add(ensinarMini42({ arquivo: 'solto-mini42.3mf' }));
    const sobre = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#main .head').dispatchEvent(sobre);
    const marcou = $('#otm-maquinas').classList.contains('sobre');
    const soltar = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#main .head').dispatchEvent(soltar);
    await fimEnsino42(); guardaPerfis42();
    ok(N42.soltarEnsinar, sobre.defaultPrevented && soltar.defaultPrevented && marcou && otmAba === 'ajustes' && otmAtual.fase === 'vazio' && otmEnsino.resultados.length === 1 &&
      otmEnsino.resultados[0].ok && otmEnsino.resultados[0].maquina === 'A1mini' && /solto-mini42\.3mf: reconheci a A1 mini/.test(txt42('#otm-maquinas')) && !$('#otm-maquinas').classList.contains('sobre'),
      { marcou, aba: otmAba, r: otmEnsino.resultados.map(r => [r.nome, r.ok, r.erro]) });
    limparAvisos();
  });

  // ---------- 2ª entrega: a aba Comparar, Usar no produto, Guardar no produto e "Conferir o que o Bambu Studio desfez" (arquivos SINTÉTICOS) ----------
  const confirma42 = window.confirm;
  put('filamentos', { id: 'v28-fil', nome: 'PLA Branco 42', tipo: 'PLA', cor: '#ffffff', precoKg: 100, estoqueG: 1000 });
  put('produtos', { id: 'v28-p2', nome: 'Cubo comparado', materiais: [{ filamentoId: 'v28-fil', pesoG: 1 }], horas: 1, estoque: 0 });
  await pausa(120); await assenta35();

  await tenta([N42.compVazio, N42.compLe, N42.compDif, N42.compCusto, N42.compEscape], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80);
    const vazio = $$('#otm-comparar .otm-lugar').length === 2 && $$('#otm-comparar .otm-lugar button').map(b => b.textContent.trim()).join('|') === 'Escolher o arquivo fatiado|Escolher o arquivo fatiado' &&
      /o original e a cópia, fatiados na mesma máquina, com o mesmo material e as mesmas peças/.test(txt42('#otm-comparar')) && /cópias da A1 e da A1 mini/.test(txt42('#otm-comparar')) && !$('#otm-dif');
    ok(N42.compVazio, vazio, txt42('#otm-comparar'));
    otmCompLer(0, fatiado42({ nome: 'orig42.gcode.3mf', placas: [{ segundos: 7200, gramas: 20, suporte: true, objetos: ['<b id="otm42c">Cubo</b>_1'] }] }));
    otmCompLer(1, fatiado42({ nome: 'Cubo42-A1-0.4-otimizado-20261202-1200.gcode.3mf', placas: [{ segundos: 6000, gramas: 19.8, fora: true, objetos: ['<b id="otm42c">Cubo</b>_1'] }], receita: RECEITA42 }));
    await fimComp42();
    const l0 = txt42('#otm-lugar-0'), l1 = txt42('#otm-lugar-1');
    ok(N42.compLe, /Máquina ?A1 · Bambu Lab A1 0\.4 nozzle/.test(l0) && /Material ?PLA GFL99 \(Generic PLA @BBL A1\)/.test(l0) && /2h · 20 g · previsão do Bambu Studio/.test(l0) &&
      /1 peça em 1 placa/.test(l0) && /Suporte ?Usado/.test(l0) && /Suporte ?Não usado/.test(l1) && /peça fora da mesa/.test(l1) && /1h40 · 19,8 g/.test(l1), { l0, l1 });
    ok(N42.compEscape, !$('#otm42c') && l0.includes('<b id="otm42c">Cubo</b> ×1'), l0);
    const dif = txt42('#otm-dif'), linhas = $$('#otm-dif tbody tr').map(tr => [...tr.cells].map(td => td.textContent.replace(/\s+/g, ' ').trim()).join(' '));
    ok(N42.compDif, /Diferença previsão do Bambu Studio/.test(dif) && linhas[0] === 'Tempo 2h 1h40 −20 min' && linhas[1] === 'Filamento 20 g 19,8 g igual' && /Menos de 1 min e 0,5 g aparece como igual/.test(dif),
      { linhas, dif: dif.slice(0, 400) });
    const c1 = custoProduto({ materiais: [{ filamentoId: 'v28-fil', pesoG: 20 }], horas: 2 }).custo, c2 = custoProduto({ materiais: [{ filamentoId: 'v28-fil', pesoG: 19.8 }], horas: 6000 / 3600 }).custo;
    ok(N42.compCusto, linhas[2] === ('Custo ' + brl(c1) + ' ' + brl(c2) + ' −' + brl(c1 - c2)).replace(/\s+/g, ' ') && (!custoAConferir() || !!$('#otm-dif .aviso-custo')), { linhas, c1, c2 });
  });

  await tenta([N42.compRecusa, N42.compReceita], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80);
    otmCompLer(0, fatiado42({ nome: 'pla42.gcode.3mf' }));
    otmCompLer(1, fatiado42({ nome: 'petg42.gcode.3mf', maquina: 'A1mini', tipo: 'PETG', tray: 'GFG99', filamento: 'PETG Teste', placas: [{ objetos: ['Cubo_1', 'Cubo_2'] }] }));
    await fimComp42();
    const motivos = $$('#otm-nao-compara li').map(li => li.textContent.trim());
    ok(N42.compRecusa, motivos.length === 3 && motivos[0] === 'As máquinas são diferentes: o 1º é da A1 e o 2º é da A1 mini.' && motivos[1] === 'Os materiais são diferentes: PLA GFL99 no 1º e PETG GFG99 no 2º.' &&
      motivos[2] === 'A quantidade de peças é diferente: 1 peça no 1º e 2 peças no 2º.' && !$('#otm-dif'), motivos);
    // a receita: pelas regras (cópia pelo nome), o que o Bambu Studio desfez, e pela cópia desta página (o copia.receita)
    otmCompLer(0, fatiado42({ nome: 'Cubo42-A1-0.4-otimizado-20261202-1200.gcode.3mf', receita: RECEITA42 }));
    otmCompLer(1, fatiado42({ nome: 'Cubo42-A1-0.4-otimizado-20261202-1201.gcode.3mf', receita: Object.assign({}, RECEITA42, { sparse_infill_density: '15%' }) }));
    await fimComp42();
    const ficou = /A receita ficou no fatiado\. Conferida pelas regras de agora\./.test(txt42('#otm-lugar-0'));
    const desfez = /O Bambu Studio desfez parte da receita/.test(txt42('#otm-lugar-1')) && $$('#otm-lugar-1 .otm-desfeitas li').map(li => li.textContent).join('|') === 'Preenchimento: 15% no fatiado (a receita pede até 3%).';
    otmAtual.copias = [{ maquina: 'A1', nome: 'Pela42-A1-0.4-otimizado-20261202-1300.3mf', receita: { sparse_infill_density: '3%', wall_loops: '2' } }];
    otmCompLer(0, fatiado42({ nome: 'Pela42-A1-0.4-otimizado-20261202-1300 (1).gcode.3mf', receita: { sparse_infill_density: '5%', wall_loops: '2' } }));
    await fimComp42();
    const pelaCopia = /conferida pela cópia desta página/.test(txt42('#otm-lugar-0')) && txt42('#otm-lugar-0 .otm-desfeitas') === 'Preenchimento: na cópia 3%, no fatiado 5%.';
    ok(N42.compReceita, ficou && desfez && pelaCopia, { ficou, desfez, pelaCopia, l0: txt42('#otm-lugar-0').slice(-300), l1: txt42('#otm-lugar-1').slice(-300) });
  });

  await tenta([N42.compRuim, N42.compSoltar], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80); limparAvisos();
    otmCompLer(0, fatiado42({ nome: 'sem-fatiar42.3mf', gcode: false }));
    otmCompLer(1, new File(['G28'], 'peca42.gcode'));
    await fimComp42();
    const ruim = /Este arquivo não está fatiado/.test(txt42('#otm-lugar-0 .neg')) && !otmComp[1] && avisos32().some(t => /\.gcode\.3mf\) ou o projeto salvo depois de fatiar/.test(t));
    ok(N42.compRuim, ruim, { l0: txt42('#otm-lugar-0'), avisos: avisos32() });
    const dt = new DataTransfer();
    dt.items.add(fatiado42({ nome: 'solto-a42.gcode.3mf' })); dt.items.add(fatiado42({ nome: 'solto-b42.gcode.3mf' }));
    const soltar = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    $('#main .head').dispatchEvent(soltar);
    await fimComp42();
    ok(N42.compSoltar, soltar.defaultPrevented && otmAba === 'comparar' && otmComp[0].nome === 'solto-a42.gcode.3mf' && otmComp[1].nome === 'solto-b42.gcode.3mf' && !!$('#otm-dif'),
      otmComp.map(L => L && [L.nome, L.erro]));
    limparAvisos();
  });

  await tenta([N42.usarUm, N42.usarMaior, N42.usarPecas], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80);
    otmCompLer(0, fatiado42({ nome: 'dois42.gcode.3mf', placas: [{ segundos: 7200, gramas: 30, objetos: ['Cubo_1', 'Cubo_2'] }] }));
    await fimComp42();
    const explica = txt42('#otm-usar');
    otmUsarNoProduto('v28-p2'); await pausa(200);
    const j1 = janela42();
    fechaJanela42(); await pausa(60);
    ok(N42.usarUm, /Vai o tempo e o filamento de dois42\.gcode\.3mf: 1h e 15 g por peça \(2 peças na placa\)/.test(explica) && !!j1 && j1.horas === '1' && j1.pesos.join() === '15' && j1.pecas === '2' &&
      /Peças nesta placa/.test(j1.quadro) && byId('produtos', 'v28-p2').horas === 1, { explica, j1 });
    // a A1 e a A1 mini: vale o maior tempo por peça (1h15 da A1 mini contra 1h da A1)
    otmCompLer(0, fatiado42({ nome: 'a1-42.gcode.3mf', placas: [{ segundos: 3600, gramas: 10 }] }));
    otmCompLer(1, fatiado42({ nome: 'mini-42.gcode.3mf', maquina: 'A1mini', filamento: 'Generic PLA @BBL A1M', placas: [{ segundos: 4500, gramas: 11 }] }));
    await fimComp42();
    const maior = txt42('#otm-usar');
    otmUsarNoProduto('v28-p2'); await pausa(200);
    const j2 = janela42();
    fechaJanela42(); await pausa(60);
    ok(N42.usarMaior, /Vai o maior tempo das duas máquinas: 1h15 por peça, da A1 mini \(a A1 leva 1h\)\./.test(maior) && !!j2 && j2.horas === '1,25' && j2.pesos.join() === '11' &&
      /A A1 e a A1 mini servem juntas para o produto/.test(txt42('#otm-nao-compara')), { maior, j2 });
    // objetos diferentes na placa: a pergunta das peças, e a resposta vai para a janela
    otmComp = [null, null];
    otmCompLer(0, fatiado42({ nome: 'kit42.gcode.3mf', placas: [{ segundos: 3600, gramas: 12, objetos: ['Cubo_1', 'Tampa_1', 'Tampa_2'] }] }));
    await fimComp42();
    const perg = txt42('#otm-lugar-0 .otm-pecas label'), campo = $('#otm-lugar-0 .otm-pecas input'), antes = campo && campo.value;
    if (campo) { campo.value = '1'; campo.dispatchEvent(new Event('input', { bubbles: true })); }
    otmUsarNoProduto('v28-p2'); await pausa(200);
    const j3 = janela42();
    fechaJanela42(); await pausa(60);
    ok(N42.usarPecas, /Placa 1: objetos diferentes \(Cubo ×1, Tampa ×2\)\. Quantas peças do produto ela imprime\?/.test(perg) && antes === '3' && !!j3 && j3.pecas === '1' && j3.horas === '1' && j3.pesos.join() === '12',
      { perg, antes, j3 });
  });

  await tenta([N42.produtoOtimizar, N42.guardar, N42.guardarDeNovo, N42.guardarGrande, N42.produtoMostra, N42.duplicar, N42.excluir], async () => {
    limpa42(); ir('otimizador'); await pausa(60);
    const blob = projeto42({ arquivo: 'guardar42.3mf' });
    await DB.enviarArquivo('modelos/v28-guardar42.3mf', blob, 'application/octet-stream');
    put('produtos', { id: 'v28-g', nome: 'Cubo guardado', materiais: [{ filamentoId: 'v28-fil', pesoG: 5 }], horas: 1, estoque: 0, arquivo: { path: 'modelos/v28-guardar42.3mf', nome: 'guardar42.3mf', tamanho: blob.size } });
    await pausa(120); await assenta35();
    ir('produtos'); await pausa(150);
    const btOt = $$('#main tr[data-busca] button').find(b => b.textContent === 'Otimizar' && b.dataset.id === 'v28-g'), semOt = !$$('#main tr[data-busca] button').some(b => b.textContent === 'Otimizar' && b.dataset.id === 'v28-p2');
    if (btOt) btOt.click();
    await pausa(250); await fim42();
    ok(N42.produtoOtimizar, !!btOt && semOt && /otmAbrirComProduto\(this\.dataset\.id\)/.test(btOt.getAttribute('onclick')) && paginaAtual() === 'otimizador' && otmAtual.origem && otmAtual.origem.produtoId === 'v28-g' &&
      otmAtual.fase === 'pronto', { bt: !!btOt, semOt, fase: otmAtual.fase });
    const geradas = otmAtual.copias.filter(c => c.estado === 'gerada' && c.bytes), btG = $('#otm-bt-guardar');
    const putAntes = put; let op = null;
    put = (col, rec, o) => { const r = putAntes(col, rec, o); if (col === 'produtos' && rec.id === 'v28-g') op = grupoAtual && grupoAtual.ops.get('produtos/v28-g'); return r; };
    try { if (btG) btG.click(); await fimComp42(); } finally { put = putAntes; }
    await pausa(120); await assenta35();
    const p1 = byId('produtos', 'v28-g') || {}, m1 = geradas.map(c => p1['arquivo' + c.maquina] || {});
    OTM_MAQUINAS.forEach(m => { if (p1['arquivo' + m]) arquivosV28.add(p1['arquivo' + m].path); });
    const blobs = await Promise.all(m1.map(a => (a.path ? DB.lerArquivo(a.path) : null)));
    const passo = op && op.p && op.p.length === 1 ? Object.keys(op.p[0].s || {}).sort().join() : '';
    const res = p1.otimizacao || {}, rc = otmLista(res.copias);
    ok(N42.guardar, !!btG && /Guardar no produto Cubo guardado/.test(btG.textContent) && geradas.length >= 1 && m1.every((a, i) => /^otimizados\/[a-z0-9]+-guardar42-A1(mini)?-0\.4-otimizado-\d{8}-\d{4}\.3mf$/.test(a.path || '') &&
      a.tamanho === geradas[i].bytes.length && blobs[i] && blobs[i].size === geradas[i].bytes.length) && passo === ['arquivoA1', 'arquivoA1mini', 'otimizacao'].filter(k => k === 'otimizacao' || geradas.some(c => 'arquivo' + c.maquina === k)).join() &&
      res.versao === 1 && rc.length === geradas.length && rc.every(c => c.receita && c.receita.layer_height === '0.28' && Array.isArray(c.mudou)) && JSON.stringify(res).length < 8000 &&
      p1.nome === 'Cubo guardado' && p1.horas === 1 && avisos32().some(t => /Guardado no produto Cubo guardado/.test(t)), { passo, m1, tam: JSON.stringify(res).length, rc: rc.map(c => c.maquina) });
    // guardar de novo: as cópias novas entram e as de antes saem do bucket
    const velhos = m1.map(a => a.path);
    otmPedirRefazer(); await fim42();
    if ($('#otm-bt-guardar')) $('#otm-bt-guardar').click();
    await fimComp42(); await pausa(120); await assenta35();
    const p2 = byId('produtos', 'v28-g') || {};
    OTM_MAQUINAS.forEach(m => { if (p2['arquivo' + m]) arquivosV28.add(p2['arquivo' + m].path); });
    const sumiram = await Promise.all(velhos.map(async v => !(await DB.lerArquivo(v))));
    ok(N42.guardarDeNovo, geradas.every(c => p2['arquivo' + c.maquina] && !velhos.includes(p2['arquivo' + c.maquina].path)) && sumiram.every(Boolean), { velhos, sumiram });
    // acima de 50 MB: avisa e não guarda (as cópias de mentira só para a tela)
    const verdadeiras = otmAtual.copias;
    otmAtual.copias = verdadeiras.map((c, i) => Object.assign({}, c, { bytes: { length: (i ? 30 : 60) * MB42 } }));
    render(); await pausa(60);
    const g1 = txt42('#otm-guardar');
    otmAtual.copias = verdadeiras.map(c => Object.assign({}, c, { bytes: { length: 70 * MB42 } }));
    render(); await pausa(60);
    const g2 = txt42('#otm-guardar'), semBt = !$('#otm-bt-guardar');
    otmAtual.copias = verdadeiras; render(); await pausa(60);
    ok(N42.guardarGrande, /A cópia A1 tem 60 MB: passa de 50 MB e não dá para guardar no produto\. Use Baixar\./.test(g1) && /Guarda a cópia A1 mini/.test(g1) && semBt && /A cópia A1 mini tem 70 MB/.test(g2),
      { g1: g1.slice(0, 300), g2: g2.slice(0, 300), semBt });
    // a janela do produto mostra as duas com Baixar (o arquivo do bucket)
    cadEditarProduto('v28-g'); await pausa(150);
    const bloco = txt42('#otm-guardadas'), bts = $$('#otm-guardadas button').map(b => b.dataset.m);
    const baixar0 = baixarArquivo; let pedido = null;
    baixarArquivo = (p, n) => { pedido = [p, n]; };
    try { const b = $('#otm-guardadas button[data-m="' + (geradas[0] || {}).maquina + '"]'); if (b) b.click(); } finally { baixarArquivo = baixar0; }
    fechaJanela42(); await pausa(60);
    const a0 = p2['arquivo' + (geradas[0] || {}).maquina] || {};
    ok(N42.produtoMostra, /Cópias otimizadas/.test(bloco) && /guardada em \d{2}\/\d{2}\/\d{4}/.test(bloco) && /Última otimização em/.test(bloco) && bts.length === geradas.length && !!pedido && pedido[0] === a0.path && pedido[1] === a0.nome,
      { bloco: bloco.slice(0, 300), bts, pedido });
    // Duplicar não copia as cópias nem o resumo
    cadDuplicarProduto('v28-g'); await pausa(150);
    const semBloco = !$('#otm-guardadas');
    $('#modal form').requestSubmit(); await pausa(200); await assenta35();
    const dup = S.produtos.find(x => x.nome === 'Cubo guardado (cópia)');
    ok(N42.duplicar, semBloco && !!dup && !dup.arquivoA1 && !dup.arquivoA1mini && !dup.otimizacao && !dup.arquivo, dup && Object.keys(dup));
    if (dup) rm('produtos', dup.id);
    // Excluir o produto apaga as cópias do bucket
    const caminhos = OTM_MAQUINAS.map(m => p2['arquivo' + m] && p2['arquivo' + m].path).filter(Boolean);
    window.confirm = () => true;
    try { cadExcluirProduto('v28-g'); } finally { window.confirm = confirma42; }
    await pausa(120); await assenta35();
    const apagados = await Promise.all(caminhos.map(async c => !(await DB.lerArquivo(c))));
    ok(N42.excluir, !byId('produtos', 'v28-g') && caminhos.length >= 1 && apagados.every(Boolean), { caminhos, apagados });
  });

  await tenta([N42.devolvido, N42.devolvidoOk], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('ajustes'); await pausa(80);
    const escolher = (k, f) => { const el = $('#otm-dev-' + k), dt = new DataTransfer(); dt.items.add(f); el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true })); };
    const painel = /Conferir o que o Bambu Studio desfez/.test(txt42('#otm-devolvido')) && $$('#otm-devolvido .otm-dev-arq button').length === 2;
    escolher('copia', fatiado42({ nome: 'copia42.3mf', receita: RECEITA42, gcode: false }));
    escolher('salvo', fatiado42({ nome: 'salvo42.3mf', receita: Object.assign({}, RECEITA42, { sparse_infill_density: '15%', top_shell_layers: '3.0', version: '02.09.00.70' }), gcode: false }));
    await fimComp42();
    const r = txt42('#otm-dev-res'), voltou = $$('#otm-dev-res .otm-lista li').map(li => li.textContent.trim());
    ok(N42.devolvido, painel && $('#otm-dev-res').dataset.passou === '0' && /O Bambu Studio desfez parte da cópia: 1 regra da receita voltou\./.test(r) && voltou[0] === 'Preenchimento: 3% na cópia → 15% no arquivo salvo.' &&
      /Outras mudanças do Bambu Studio \(1; mais 1 só de formato\)/.test(r), { r: r.slice(0, 500), voltou });
    escolher('salvo', fatiado42({ nome: 'igual42.3mf', receita: RECEITA42, gcode: false }));
    await fimComp42();
    ok(N42.devolvidoOk, $('#otm-dev-res').dataset.passou === '1' && /Nada da receita voltou\. A máquina continua a A1, com 1 peça nas placas\./.test(txt42('#otm-dev-res')), txt42('#otm-dev-res').slice(0, 300));
  });

  await tenta([N42.excluirSo, N42.guardarFoto], async () => {
    limpa42(); ir('otimizador'); await pausa(60);
    // um caminho torto (o Modelo 3D de outro produto) e o mesmo arquivo em dois produtos (o Duplicar da 27): Excluir não apaga o que outro usa
    await DB.enviarArquivo('modelos/v28-outro42.3mf', new Blob(['modelo']), 'application/octet-stream');
    await DB.enviarArquivo('otimizados/v28-junto42-A1.3mf', new Blob(['copia']), 'model/3mf');
    await DB.enviarArquivo('otimizados/v28-so42-A1mini.3mf', new Blob(['copia']), 'model/3mf');
    arquivosV28.add('otimizados/v28-junto42-A1.3mf'); arquivosV28.add('otimizados/v28-so42-A1mini.3mf');
    const prod42 = (id, nome, extra) => put('produtos', Object.assign({ id, nome, materiais: [{ filamentoId: 'v28-fil', pesoG: 1 }], horas: 1, estoque: 0 }, extra));
    prod42('v28-outro', 'Outro 42', { arquivo: { path: 'modelos/v28-outro42.3mf', nome: 'outro42.3mf', tamanho: 6 } });
    prod42('v28-orig', 'Original 42', { arquivoA1: { path: 'otimizados/v28-junto42-A1.3mf', nome: 'junto42.3mf', tamanho: 5 } });
    prod42('v28-dup', 'Original 42 (cópia)', { arquivoA1: { path: 'otimizados/v28-junto42-A1.3mf', nome: 'junto42.3mf', tamanho: 5 }, arquivoA1mini: { path: 'otimizados/v28-so42-A1mini.3mf', nome: 'so42.3mf', tamanho: 5 } });
    prod42('v28-torto', 'Torto 42', { arquivoA1: { path: 'modelos/v28-outro42.3mf', nome: 'x.3mf', tamanho: 6 } });
    await pausa(120); await assenta35();
    window.confirm = () => true;
    try { cadExcluirProduto('v28-dup'); cadExcluirProduto('v28-torto'); } finally { window.confirm = confirma42; }
    await pausa(150); await assenta35();
    const fica = { junto: !!(await DB.lerArquivo('otimizados/v28-junto42-A1.3mf')), modelo: !!(await DB.lerArquivo('modelos/v28-outro42.3mf')), saiu: !(await DB.lerArquivo('otimizados/v28-so42-A1mini.3mf')) };
    ok(N42.excluirSo, fica.junto && fica.modelo && fica.saiu && !byId('produtos', 'v28-dup') && !byId('produtos', 'v28-torto'), fica);
    // guardar com o envio lento e a camada mudando no meio: o resumo diz a camada das cópias que subiram (a da regra), não a nova
    otmComecar(projeto42({ arquivo: 'foto42.3mf' }), { tipo: 'arquivo' }); await fim42();
    const env = DB.enviarArquivo, antes = otmAtual.escolhas.camada;
    DB.enviarArquivo = async (...a) => { await pausa(250); return env.apply(DB, a); };
    try { const guardando = otmGuardarEm('v28-orig'); await pausa(60); otmEscolherCamada('0.20'); await guardando; } finally { DB.enviarArquivo = env; }
    await fim42(); await pausa(120); await assenta35();
    const p = byId('produtos', 'v28-orig') || {}, res = p.otimizacao || {};
    OTM_MAQUINAS.forEach(m => { if (p['arquivo' + m]) arquivosV28.add(p['arquivo' + m].path); });
    ok(N42.guardarFoto, antes === '' && otmAtual.escolhas.camada === '0.20' && !!res.escolhas && res.escolhas.camada === '' && !!res.original && /foto42/.test(res.original.nome || '') &&
      !!p.arquivoA1 && /^foto42-A1-/.test(p.arquivoA1.nome || ''), { antes, agora: otmAtual.escolhas.camada, escolhas: res.escolhas, original: res.original, a1: p.arquivoA1 });
  });

  // ---------- P2S (bico 0,4) como origem (pedido do dono em 02/12/2026): o projeto dela vira as duas cópias, A1 e A1 mini. 3MF e fatiados
  // SINTÉTICOS, como os de cima, com as duas máquinas já ensinadas (nenhum projeto de verdade, nenhum perfil da Bambu) ----------
  await tenta([N42.p2sOtimizar, N42.p2sProcesso], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({ maquina: 'P2S', filamento: 'Generic PLA @BBL P2S', processo: '0.16mm Standard @BBL P2S', arquivo: 'p2s42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const a = otmAtual.analise || {}, a1 = copia42('A1'), mini = copia42('A1mini'), origem = txt42('#otm-origem');
    ok(N42.p2sOtimizar, a.maquina === 'P2S' && a.suportada === true && !$('#otm-outra') && origem === 'Arquivo da P2S: as cópias saem para a A1 e a A1 mini.' &&
      /Bambu Lab P2S 0\.4 nozzle/.test(txt42('#otm-cartao')) && a1.estado === 'gerada' && mini.estado === 'gerada' && (a1.impressora || {}).fonte === 'ensinado' &&
      (mini.impressora || {}).fonte === 'ensinado' && /^p2s42-A1-0\.4-otimizado-\d{8}-\d{4}\.3mf$/.test(a1.nome || '') && /^p2s42-A1mini-0\.4-otimizado-\d{8}-\d{4}\.3mf$/.test(mini.nome || '') &&
      !!$('#otm-copia-A1 .otm-bt-baixar') && !!$('#otm-copia-A1mini .otm-bt-baixar'), { maquina: a.maquina, origem, a1: [a1.estado, a1.nome], mini: [mini.estado, mini.nome] });
    const e1 = txt42('#otm-copia-A1 [data-escolhido]'), e2 = txt42('#otm-copia-A1mini [data-escolhido]');
    ok(N42.p2sProcesso, !otmLista(a1.perguntas).length && !otmLista(mini.perguntas).length &&
      e1 === 'Processo escolhido pela página: 0.16mm Optimal @BBL A1, o mais parecido da mesma camada (o 0.16mm Standard @BBL P2S do arquivo não tem irmão de mesmo nome na A1).' &&
      /^Processo escolhido pela página: 0\.16mm Optimal @BBL A1M, .* na A1 mini\)\.$/.test(e2) &&
      otmLista(a1.avisos).some(t => /a página escolheu o 0\.16mm Optimal @BBL A1, o mais parecido da mesma camada \(outra opção, para trocar no Bambu Studio: 0\.16mm High Quality @BBL A1\)/.test(t)),
      { e1, e2, avisos: otmLista(a1.avisos).slice(0, 3) });
  });

  await tenta([N42.p2sMesa], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({ maquina: 'P2S', filamento: 'Generic PLA @BBL P2S', mesa: 'Engineering Plate', arquivo: 'p2s-eng42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const q = otmLista(copia42('A1').perguntas)[0] || {}, qm = otmLista(copia42('A1mini').perguntas)[0] || {};
    const pergunta = txt42('#otm-copia-A1 .otm-pergunta'), chips = $$('#otm-copia-A1 .otm-pergunta .otm-chip').map(b => b.textContent.trim());
    const bt = $$('#otm-copia-A1 .otm-pergunta .otm-chip').find(b => /^Textured PEI/.test(b.textContent.trim()));
    if (bt) bt.click();
    await fim42();
    const a1 = copia42('A1'), mudouMesa = otmLista(a1.mudou).find(x => x && x.chave === 'curr_bed_type');
    ok(N42.p2sMesa, q.id === 'mesa-A1' && /A mesa do arquivo é a Engineering Plate e o filamento 1 \("Generic PLA @BBL A1"\) não foi ensinado/.test(pergunta) &&
      chips.join('|') === 'Textured PEI (a padrão da A1 e da A1 mini)|Smooth PEI (High Temp Plate)|Não gerar a cópia A1' && qm.id === 'mesa-A1mini' && /que a A1 mini não aceita/.test(qm.texto) &&
      !!bt && a1.estado === 'gerada' && !otmLista(a1.perguntas).length && otmAtual.escolhas.respostas['mesa-A1'] === 'texturizada' && !!mudouMesa && mudouMesa.depois === 'Textured PEI Plate' &&
      /oficial da A1 para o filamento/.test(mudouMesa.texto) && copia42('A1mini').estado === 'pergunta', { pergunta, chips, qm: qm.texto, estado: a1.estado, mudou: mudouMesa });
  });

  await tenta([N42.p2sOutra], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({ maquina: 'P2S', bico: '0.6', filamento: 'Generic PLA @BBL P2S', arquivo: 'p2s-06-42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const outra = txt42('#otm-outra');
    ok(N42.p2sOutra, !!otmAtual.analise && otmAtual.analise.suportada === false && /Impressora fora da lista/.test(outra) &&
      /Este projeto é para a Bambu Lab P2S com bico de 0,6 mm\. Por enquanto a página só otimiza projetos da A1, da A1 mini ou da P2S com bico de 0,4 mm\./.test(outra) &&
      !$('#otm-origem') && !$('#otm-copia-A1'), outra);
  });

  await tenta([N42.p2sComparar, N42.p2sRecusa], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80);
    otmCompLer(0, fatiado42({ nome: 'p2s42.gcode.3mf', maquina: 'P2S', filamento: 'Generic PLA @BBL P2S', placas: [{ segundos: 3600, gramas: 27.3 }] }));
    otmCompLer(1, fatiado42({ nome: 'p2s42-A1-0.4-otimizado-20261202-1600.gcode.3mf', placas: [{ segundos: 2880, gramas: 15.3 }], receita: RECEITA42 }));
    await fimComp42();
    const l0 = txt42('#otm-lugar-0'), rotulo = txt42('#otm-dif-maquinas'), dif = txt42('#otm-dif'), usar = txt42('#otm-usar');
    const linhas = $$('#otm-dif tbody tr').map(tr => [...tr.cells].map(td => td.textContent.replace(/\s+/g, ' ').trim()).join(' '));
    ok(N42.p2sComparar, /Máquina ?P2S · Bambu Lab P2S 0\.4 nozzle/.test(l0) && !$('#otm-nao-compara') && rotulo === 'Máquinas diferentes: original na P2S (o 1º), cópia na A1 (o 2º).' &&
      linhas[0] === 'Tempo 1h 48 min −12 min' && linhas[1] === 'Filamento 27,3 g 15,3 g −12 g' && /a diferença junta a troca de máquina e a receita de economia/.test(dif) &&
      /Vai o tempo e o filamento de p2s42-A1-0\.4-otimizado-20261202-1600\.gcode\.3mf/.test(usar), { l0: l0.slice(0, 200), rotulo, linhas, usar });
    // continua recusando: a P2S contra um arquivo da A1 que não é cópia; e o material diferente mesmo com a cópia (a máquina não entra nos motivos)
    otmCompLer(1, fatiado42({ nome: 'outro-a1-42.gcode.3mf', placas: [{ segundos: 2880, gramas: 15.3 }] }));
    await fimComp42();
    const m1 = $$('#otm-nao-compara li').map(li => li.textContent.trim());
    otmCompLer(1, fatiado42({ nome: 'p2s42-A1mini-0.4-otimizado-20261202-1600.gcode.3mf', maquina: 'A1mini', tipo: 'PETG', tray: 'GFG99', filamento: 'PETG Teste' }));
    await fimComp42();
    const m2 = $$('#otm-nao-compara li').map(li => li.textContent.trim());
    ok(N42.p2sRecusa, m1.length === 1 && m1[0] === 'As máquinas são diferentes: o 1º é da P2S e o 2º é da A1.' && m2.length === 1 &&
      m2[0] === 'Os materiais são diferentes: PLA GFL99 no 1º e PETG GFG99 no 2º.' && !$('#otm-dif'), { m1, m2 });
  });

  // PPA (sem irmão na A1 e na A1 mini; pede bico de aço endurecido e impressora fechada): a cópia não sai com ele como está (revisão de 02/12/2026)
  await tenta([N42.p2sPPA], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    otmComecar(projeto42({ maquina: 'P2S', filamento: 'Bambu PPA-CF @BBL P2S', tipo: 'PPA-CF', arquivo: 'p2s-ppa42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    const q1 = otmLista(copia42('A1').perguntas)[0] || {}, q2 = otmLista(copia42('A1mini').perguntas)[0] || {};
    const pergunta = txt42('#otm-copia-A1 .otm-pergunta'), chips = $$('#otm-copia-A1 .otm-pergunta .otm-chip').map(b => b.textContent.trim());
    ok(N42.p2sPPA, copia42('A1').estado === 'pergunta' && copia42('A1mini').estado === 'pergunta' && q1.id === 'filamento-A1-1' && q2.id === 'filamento-A1mini-1' &&
      /^O filamento 1 \("Bambu PPA-CF @BBL P2S"\) é PPA: pede bico de aço endurecido e impressora fechada, e a A1 \(aberta, com bico de aço inox\) não tem perfil para ele\. A cópia A1 não sai com esse filamento\./.test(pergunta) &&
      chips.length >= 1 && !chips.some(t => /^Manter/.test(t)) && chips[chips.length - 1] === 'Não gerar a cópia A1' && !otmLista(q2.opcoes).some(o => o.valor === 'manter') &&
      /é PPA: .* a A1 mini \(aberta, com bico de aço inox\)/.test(q2.texto || ''), { pergunta, chips, q2: q2.texto });
  });

  // nomes vindos do 3MF da P2S nunca viram HTML (o cartão, a pergunta, os riscos e os avisos das cópias passam por esc())
  await tenta([N42.p2sTexto], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
    const h = n => '<img src=x data-p2s42="' + n + '">';
    otmComecar(projeto42({ maquina: 'P2S', filamento: 'Meu PLA ' + h(1), nome: 'Peça ' + h(2), titulo: 'Título ' + h(3), processo: 'Meu processo ' + h(4), arquivo: 'p2s-texto42.3mf' }), { tipo: 'arquivo' });
    await fim42();
    $$('#main details').forEach(d => { d.open = true; });
    await pausa(60);
    const cartao = txt42('#otm-cartao'), copias = txt42('#otm-copia-A1') + ' ' + txt42('#otm-copia-A1mini');
    ok(N42.p2sTexto, (otmAtual.analise || {}).maquina === 'P2S' && !$$('#main [data-p2s42]').length && cartao.includes('Meu PLA <img src=x data-p2s42="1">') &&
      cartao.includes('Título <img src=x data-p2s42="3">') && cartao.includes('Meu processo <img src=x data-p2s42="4">') && copias.includes('Meu processo <img src=x data-p2s42="4">'),
      { injetados: $$('#main [data-p2s42]').length, cartao: cartao.slice(0, 400), copias: copias.slice(0, 400) });
  });

  // o original da P2S contra a cópia de REFERÊNCIA A1 (só o perfil da máquina, sem a receita): compara, e a frase diz que a diferença é só a da máquina
  await tenta([N42.p2sReferencia], async () => {
    limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('comparar'); await pausa(80);
    otmCompLer(0, fatiado42({ nome: 'p2s42.gcode.3mf', maquina: 'P2S', filamento: 'Generic PLA @BBL P2S', placas: [{ segundos: 3600, gramas: 27.3 }] }));
    otmCompLer(1, fatiado42({ nome: 'p2s42-A1-0.4-referencia-20261202-1600.gcode.3mf', placas: [{ segundos: 3900, gramas: 27.5 }] }));
    await fimComp42();
    const rotulo = txt42('#otm-dif-maquinas'), dif = txt42('#otm-dif');
    ok(N42.p2sReferencia, !$('#otm-nao-compara') && rotulo === 'Máquinas diferentes: original na P2S (o 1º), cópia na A1 (o 2º).' &&
      /a cópia é a de referência \(sem a receita de economia\): a diferença é só a da troca de máquina\./.test(dif) && !/junta a troca de máquina e a receita/.test(dif),
      { rotulo, dif: dif.slice(0, 400) });
  });

  // Peso e tempo do arquivo SEM fatiar (js/fatiador-pc.js, 02/12/2026): o cadastro de produto e a peça sob encomenda (cadLerFatiado) e a aba Otimizar.
  // Arquivos SINTÉTICOS (o 3MF de projeto de cima, STL binário e de texto, ZIP de STL) e o programa no PC de mentira (fpcEstado e fpcFatiar trocados
  // aqui e devolvidos no fim): nenhum pedido de rede de verdade.
  const N42p = {
    csp: 'Peso e tempo sem fatiar: a CSP libera só http://127.0.0.1:47821 a mais no connect-src e o js/fatiador-pc.js carrega com o mesmo ?v= dos outros',
    nada: 'Peso e tempo sem fatiar: abrir as telas e gerar as cópias não procura o programa no PC (só um arquivo sem fatiar, o botão ou o programa já visto ligado procuram)',
    projeto: 'Peso e tempo sem fatiar: o .3mf de projeto vira a estimativa no cadastro, com o título "Estimado sem fatiar", o rótulo "Estimativa sem fatiar: ~X g e ~Y (costuma variar até N% no peso e M% no tempo). Para o número exato, ligue o programa no PC ou envie o arquivo fatiado." e o tempo e o filamento preenchidos',
    stl: 'Peso e tempo sem fatiar: STL binário e de texto estimam com as regras de Ajustes (o aviso diz de onde vieram as configurações), sem passar pelo leitor do fatiado',
    zip: 'Peso e tempo sem fatiar: ZIP de STL preenche o total e mostra o peso e o tempo de cada parte',
    pc: 'Peso e tempo sem fatiar: com o programa no PC ligado, o número exato com o título "Fatiado no seu PC" e o rótulo "Fatiado no seu PC pelo Bambu Studio 02.09.02.62" (o STL leva a máquina, as regras e partes "auto"; o 3MF vai como está)',
    pcZip: 'Peso e tempo sem fatiar: o ZIP fatiado no PC em duas placas vira uma só ("Todas as partes", o total) com o peso de cada parte; nomes e avisos do programa aparecem como texto',
    pcFalha: 'Peso e tempo sem fatiar: o programa no PC que não fatia, ou que não acha o Bambu Studio, cai na estimativa com o motivo nos avisos',
    orcamento: 'Peso e tempo sem fatiar: a peça sob encomenda do orçamento ("Calcular peça sob encomenda") aceita .stl e .zip e estima do mesmo jeito',
    otm: 'Peso e tempo sem fatiar: a aba Otimizar mostra o filamento e o tempo do original e de cada cópia (estimativa com a faixa) e "Calcular no meu PC" troca pelo número exato do programa no PC',
    otmDesligado: 'Peso e tempo sem fatiar: "Calcular no meu PC" com o programa desligado avisa e deixa a estimativa',
    // revisão de 02/12: no computador sem o programa nada tenta falar com o 127.0.0.1 (console e o pedido de "rede local" do Chrome)
    naoVisto: 'Peso e tempo sem fatiar: com o programa nunca visto neste navegador, o arquivo sem fatiar NÃO procura o programa (estimativa com o botão "Calcular no meu PC")',
    botao: 'Peso e tempo sem fatiar: o botão "Calcular no meu PC" do cadastro pergunta ao programa (pedido forçado) e troca a estimativa pelo número exato; desligado, avisa e a estimativa fica',
    ocupado: 'Peso e tempo sem fatiar: com o programa ocupado com outro arquivo desta aba, o cadastro não espera na fila: estimativa com o aviso e o botão',
    til: 'Peso e tempo sem fatiar: a estimativa de várias placas tem "~" na lista das placas e no filamento ligado, e o rótulo diz que o número é o total das placas',
  };
  const cubo42 = lado => ({ v: [[-lado / 2, -lado / 2, 0], [lado / 2, -lado / 2, 0], [lado / 2, lado / 2, 0], [-lado / 2, lado / 2, 0], [-lado / 2, -lado / 2, lado], [lado / 2, -lado / 2, lado], [lado / 2, lado / 2, lado], [-lado / 2, lado / 2, lado]],
    t: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]] });
  const stlBin42 = (lado, nome) => {
    const c = cubo42(lado), b = new DataView(new ArrayBuffer(84 + 50 * c.t.length));
    b.setUint32(80, c.t.length, true);
    c.t.forEach((tri, i) => tri.forEach((k, j) => c.v[k].forEach((x, e) => b.setFloat32(84 + 50 * i + 12 + 12 * j + 4 * e, x, true))));
    return new File([b.buffer], nome, { type: 'application/octet-stream' });
  };
  const stlTxt42 = (lado, nome) => { const c = cubo42(lado); return 'solid ' + nome + '\n' + c.t.map(tri => ' facet normal 0 0 0\n  outer loop\n' + tri.map(k => '   vertex ' + c.v[k].join(' ') + '\n').join('') + '  endloop\n endfacet\n').join('') + 'endsolid ' + nome + '\n'; };
  const pcOrig42 = { estado: fpcEstado, fatiar: fpcFatiar };
  let pedidosPC42 = [], estados42 = 0;
  // lembrado: o programa já respondeu neste navegador (só assim o arquivo sem fatiar procura o programa sozinho; sem isso, só o botão)
  let forcados42 = 0;
  const pcFalso42 = (resposta, estado, lembrado = true) => {
    pedidosPC42 = []; estados42 = 0; forcados42 = 0; fpcVisto = null;
    try { if (lembrado) localStorage.setItem('nexos.fatiadorPC', '1'); else localStorage.removeItem('nexos.fatiadorPC'); } catch (e) { /* sem guardar */ }
    // como o de verdade, a resposta fica em fpcVisto (ligado há pouco = procurado sozinho)
    fpcEstado = async forcar => { estados42++; if (forcar) forcados42++; fpcVisto = Object.assign({ ligado: true, programa: true, versaoBambu: '02.09.02.62', ocupado: false, erro: '' }, estado || {}, { em: Date.now() }); return fpcVisto; };
    fpcFatiar = async (arq, nome, op) => { pedidosPC42.push({ nome, op, tam: arq && arq.size }); return typeof resposta === 'function' ? resposta(arq, nome, op) : resposta; };
  };
  const pcVolta42 = () => { fpcEstado = pcOrig42.estado; fpcFatiar = pcOrig42.fatiar; fpcVisto = null; try { localStorage.removeItem('nexos.fatiadorPC'); } catch (e) { /* sem guardar */ } };
  const respPC42 = (g, s, extra) => Object.assign({ ok: true, tipoArquivo: 'stl', porPlaca: [{ placa: 1, tempoSeg: s, gramas: [{ posicao: 1, tipo: 'PLA', cor: '#FFFFFF', gramas: g, perfil: 'Generic PLA @BBL A1' }], gramasTotal: g }],
    tempoSeg: s, gramasTotal: g, gramas: [{ posicao: 1, tipo: 'PLA', cor: '#FFFFFF', gramas: g }], avisos: [], base: 'fatiado no seu PC pelo Bambu Studio 02.09.02.62', versaoBambu: '02.09.02.62' }, extra || {});
  const ROTULO_EST42 = /^Estimativa sem fatiar: ~\d+ g e ~(\d+ min|\d+h(\d\d)?) \(costuma variar até \d+% no peso e \d+% no tempo\)\. Para o número exato, ligue o programa no PC ou envie o arquivo fatiado\.$/;
  const lerNoProduto42 = async arq => { cadFormProduto(null, null); await pausa(120); await cadLerFatiado(arq, true); await pausa(60);
    return Object.assign(janela42() || {}, { titulo: txt42('#cadFatiado h4'), rotulo: txt42('#cadFatiado [data-rotulo]'), partes: $$('#cadFatiado [data-partes] li').map(li => li.textContent.replace(/\s+/g, ' ').trim()) }); };

  await tenta([N42p.csp, N42p.nada], async () => {
    const csp = ($('meta[http-equiv="Content-Security-Policy"]') || {}).content || '', conn = (/connect-src ([^;]*)/.exec(csp) || [])[1] || '';
    const idx = await (await fetch('index.html', { cache: 'no-store' })).text();
    ok(N42p.csp, conn.trim().split(/\s+/).join(' ') === "'self' https://teicmxlyydfisbuvpahg.supabase.co wss://teicmxlyydfisbuvpahg.supabase.co http://127.0.0.1:47821" &&
      /<script src="js\/fatiador-pc\.js\?v=(\d+)"><\/script>/.test(idx) && (/fatiador-pc\.js\?v=(\d+)/.exec(idx) || [])[1] === String(VERSAO) && typeof fpcPesoTempo === 'function', conn);
    try {
      pcFalso42(respPC42(1, 60)); fpcVisto = null; localStorage.removeItem('nexos.fatiadorPC');
      limpa42(); ir('produtos'); await pausa(80); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
      otmComecar(projeto42({ arquivo: 'peso42.3mf' }), { tipo: 'arquivo' });
      await fim42();
      for (let i = 0; i < 100 && $('#otm-peso .spin'); i++) await pausa(50);
      ok(N42p.nada, estados42 === 0 && pedidosPC42.length === 0 && !!$('#otm-peso'), { estados42, pedidos: pedidosPC42.length });
    } finally { pcVolta42(); }
  });

  await tenta([N42p.projeto, N42p.stl, N42p.zip], async () => {
    try {
      pcFalso42(null, { ligado: false, programa: false });
      limpa42(); ir('produtos'); await pausa(80);
      const j1 = await lerNoProduto42(projeto42({ arquivo: 'projeto42.3mf' }));
      fechaJanela42(); await pausa(60);
      ok(N42p.projeto, j1.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(j1.rotulo) && /projeto42\.3mf/.test(j1.quadro) && num(j1.horas) > 0 && j1.pesos.length === 1 &&
        num(j1.pesos[0]) > 0 && estados42 === 1 && pedidosPC42.length === 0, j1);
      const lerOrig = lerArquivoFatiado;
      let lidas = 0;
      lerArquivoFatiado = f => { lidas++; return lerOrig(f); };
      let jb, jt;
      try {
        jb = await lerNoProduto42(stlBin42(20, 'cubo42.stl'));
        fechaJanela42(); await pausa(60);
        jt = await lerNoProduto42(new File([stlTxt42(20, 'cubo')], 'cubo42-texto.stl'));
        fechaJanela42(); await pausa(60);
      } finally { lerArquivoFatiado = lerOrig; }
      ok(N42p.stl, lidas === 0 && jb.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(jb.rotulo) && /STL não traz as configurações do Bambu Studio: usei as regras do Otimizador \(Ajustes\)/.test(jb.quadro) &&
        num(jb.horas) > 0 && jb.pesos.length === 1 && jt.rotulo === jb.rotulo && jt.horas === jb.horas && JSON.stringify(jt.pesos) === JSON.stringify(jb.pesos), { lidas, jb, jt });
      const jz = await lerNoProduto42(new File(zip42([['pecas/cubo20.stl', stlTxt42(20, 'c20')], ['pecas/cubo10.stl', stlTxt42(10, 'c10')], ['leia-me.txt', 'duas partes']]), 'pecas42.zip'));
      fechaJanela42(); await pausa(60);
      ok(N42p.zip, jz.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(jz.rotulo) && jz.partes.length === 2 && /^cubo20 ~\d+ g · ~\d+ min$/.test(jz.partes[0]) && /^cubo10 ~\d+ g · ~\d+ min$/.test(jz.partes[1]) &&
        /Cada parte sozinha/.test(jz.quadro) && num(jz.horas) > 0 && jz.pesos.length === 1, jz);
    } finally { pcVolta42(); fechaJanela42(); }
  });

  await tenta([N42p.pc, N42p.pcZip, N42p.pcFalha], async () => {
    try {
      limpa42(); ir('produtos'); await pausa(80);
      pcFalso42(respPC42(12.34, 2520));
      const js = await lerNoProduto42(stlBin42(20, 'cubo42.stl'));
      fechaJanela42(); await pausa(60);
      const opS = (pedidosPC42[0] || {}).op || {};
      pcFalso42(respPC42(30.5, 5400, { tipoArquivo: '3mf' }));
      const j3 = await lerNoProduto42(projeto42({ arquivo: 'pc42.3mf' }));
      fechaJanela42(); await pausa(60);
      ok(N42p.pc, js.titulo === 'Fatiado no seu PC' && js.rotulo === 'Fatiado no seu PC pelo Bambu Studio 02.09.02.62' && js.horas === '0,7' && JSON.stringify(js.pesos) === '["12,3"]' &&
        ['A1', 'A1mini'].includes(opS.maquina) && opS.partes === 'auto' && !!opS.regras && opS.regras.otmCamada !== undefined && (pedidosPC42.length === 1) &&
        j3.titulo === 'Fatiado no seu PC' && j3.horas === '1,5' && JSON.stringify(j3.pesos) === '["30,5"]' && pedidosPC42[0].op === null && pedidosPC42[0].nome === 'pc42.3mf', { js, opS, j3, pedidos: pedidosPC42 });
      const h = n => 'Parte <img src=x data-pc42="' + n + '">';
      pcFalso42(Object.assign(respPC42(20, 3600, { tipoArquivo: 'zip' }), {
        porPlaca: [{ placa: 1, tempoSeg: 2000, gramas: [{ posicao: 1, tipo: 'PLA', cor: '#FFFFFF', gramas: 12 }], gramasTotal: 12 }, { placa: 2, tempoSeg: 1600, gramas: [{ posicao: 1, tipo: 'PLA', cor: '#FFFFFF', gramas: 8 }], gramasTotal: 8 }],
        partes: [{ nome: h(1), tempoSeg: 2000, gramasTotal: 12, gramas: [] }, { nome: h(2), erro: 'Não deu tempo de fatiar esta parte sozinha.' }], avisos: ['Aviso do Bambu Studio: <b data-pc42="3">x</b>'] }));
      const jz = await lerNoProduto42(new File(zip42([['a.stl', stlTxt42(20, 'a')], ['b.stl', stlTxt42(10, 'b')]]), 'pc42.zip'));
      const injetado = $$('#cadFatiado [data-pc42]').length;
      fechaJanela42(); await pausa(60);
      ok(N42p.pcZip, jz.titulo === 'Fatiado no seu PC' && jz.horas === '1' && JSON.stringify(jz.pesos) === '["20"]' && !/Escolha a/.test(jz.quadro) && jz.partes.length === 2 &&
        jz.partes[0] === h(1) + ' 12 g · 33 min' && jz.partes[1].replace(/\s+/g, '') === (h(2) + 'Não deu tempo de fatiar esta parte sozinha.').replace(/\s+/g, '') &&
        jz.quadro.includes('Aviso do Bambu Studio: <b data-pc42="3">x</b>') && injetado === 0, { jz, injetado });
      pcFalso42({ ok: false, codigo: 'nao-cabe', erro: 'A peça não cabe na mesa da A1 (256 x 256 mm), nem girando.' });
      const jf = await lerNoProduto42(stlBin42(20, 'falha42.stl'));
      fechaJanela42(); await pausa(60);
      pcFalso42(null, { ligado: false, programa: true, erro: 'O fatiador está ligado, mas não achou o Bambu Studio neste PC.' });
      const jsb = await lerNoProduto42(stlBin42(20, 'sem-bambu42.stl'));
      fechaJanela42(); await pausa(60);
      ok(N42p.pcFalha, jf.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(jf.rotulo) && jf.quadro.includes('O programa no PC não fatiou este arquivo (A peça não cabe na mesa da A1 (256 x 256 mm), nem girando.). Ficou a estimativa.') &&
        jsb.titulo === 'Estimado sem fatiar' && jsb.quadro.includes('O fatiador está ligado, mas não achou o Bambu Studio neste PC. Ficou a estimativa.') && pedidosPC42.length === 0, { jf, jsb });
    } finally { pcVolta42(); fechaJanela42(); }
  });

  await tenta([N42p.orcamento], async () => {
    try {
      pcFalso42(null, { ligado: false, programa: false });
      limpa42(); ir('orcamentos'); await pausa(80);
      comEditarOrcamento(); await pausa(200);
      comCalcularPeca(); await pausa(150);
      // a calculadora abre por cima do orçamento: os campos dela ficam no FORM de agora (o primeiro form da janela é o do orçamento)
      const fc = FORM && FORM.form, aceita = ((fc && fc.querySelector('#cadFatiadoArq')) || {}).accept || '';
      await cadLerFatiado(stlBin42(20, 'peca42.stl'), true); await pausa(60);
      const j = fc ? { horas: (campoDoForm(fc, 'horas') || {}).value, pesos: $$('[data-rows="materiais"] [data-col="pesoG"]', fc).map(x => x.value), quadro: txt42('#cadFatiado') } : {};
      ok(N42p.orcamento, /\.stl/.test(aceita) && /\.zip/.test(aceita) && txt42('#cadFatiado h4') === 'Estimado sem fatiar' && ROTULO_EST42.test(txt42('#cadFatiado [data-rotulo]')) &&
        num(j.horas) > 0 && j.pesos.length === 1 && /desta peça|Peças nesta placa/.test(j.quadro), { aceita, j });
    } finally { pcVolta42(); fechar35(); await pausa(80); fechar35(); await pausa(80); }
  });

  await tenta([N42p.otm, N42p.otmDesligado], async () => {
    try {
      pcFalso42(null, { ligado: false, programa: false }, false);
      limpa42(); ir('otimizador'); await pausa(60); otmTrocarAba('otimizar'); await pausa(40);
      otmComecar(projeto42({ arquivo: 'otm-peso42.3mf' }), { tipo: 'arquivo' });
      await fim42();
      for (let i = 0; i < 200 && (!$('#otm-peso') || $('#otm-peso .spin')); i++) await pausa(50);
      const linhas = () => $$('#otm-peso li').map(li => ({ k: li.dataset.k, origem: li.dataset.origem, t: li.textContent.replace(/\s+/g, ' ').trim() }));
      const antes = linhas(), alvos = otmPesoAlvos().length;
      $('#otm-peso-pc').click();
      for (let i = 0; i < 40 && otmPesoPC; i++) await pausa(50);
      await pausa(80);
      const avisoDesligado = $$('#toasts .toast').map(t => t.textContent).some(t => /O programa no PC não respondeu/.test(t));
      ok(N42p.otmDesligado, avisoDesligado && linhas().every(l => l.origem === 'estimativa') && pedidosPC42.length === 0, { avisoDesligado, linhas: linhas() });
      pcFalso42(respPC42(9.87, 1500, { tipoArquivo: '3mf' }));
      $('#otm-peso-pc').click();
      for (let i = 0; i < 100 && otmPesoPC; i++) await pausa(50);
      await pausa(80);
      const depois = linhas();
      ok(N42p.otm, alvos >= 2 && antes.length === alvos && antes[0].k === 'original' && antes.some(l => l.k === 'A1') &&
        antes.every(l => l.origem === 'estimativa' && /Estimativa sem fatiar \(costuma variar até \d+% no peso e \d+% no tempo\)~\d+ g · ~(\d+ min|\d+h(\d\d)?)$/.test(l.t)) &&
        depois.length === alvos && depois.every(l => l.origem === 'pc' && /Fatiado no seu PC pelo Bambu Studio 02\.09\.02\.62 ?10 g · 25 min$/.test(l.t)) && pedidosPC42.length === alvos &&
        pedidosPC42.every(p => p.op === null) && !$('#otm-peso-pc') && /Números do Bambu Studio deste computador/.test(txt42('#otm-peso')), { antes, depois, pedidos: pedidosPC42 });
    } finally { pcVolta42(); }
  });

  await tenta([N42p.naoVisto, N42p.botao, N42p.ocupado, N42p.til], async () => {
    try {
      limpa42(); ir('produtos'); await pausa(80);
      // nunca visto neste navegador: o programa (de mentira, ligado) não é procurado; a estimativa vem com o botão
      pcFalso42(respPC42(12.34, 2520), null, false);
      cadFormProduto(null, null); await pausa(120);
      await cadLerFatiado(stlBin42(20, 'nao-visto42.stl'), true); await pausa(60);
      const nv = { titulo: txt42('#cadFatiado h4'), rotulo: txt42('#cadFatiado [data-rotulo]'), botao: !!$('#cadFatiado [data-fpc]'), estados: estados42, pedidos: pedidosPC42.length };
      ok(N42p.naoVisto, nv.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(nv.rotulo) && nv.botao && nv.estados === 0 && nv.pedidos === 0, nv);
      // o botão com o programa desligado: avisa; a estimativa e o botão ficam
      const pcLigado42 = fpcEstado;
      fpcEstado = async forcar => { estados42++; if (forcar) forcados42++; fpcVisto = { ligado: false, programa: false, em: Date.now() }; return fpcVisto; };
      $$('#toasts .toast').forEach(t => t.remove());   // o aviso da aba Otimizar, de antes, não conta
      $('#cadFatiado [data-fpc]').click();
      for (let i = 0; i < 40 && (!$('#cadFatiado [data-fpc]') || $('#cadFatiado [data-fpc]').disabled); i++) await pausa(25);
      await pausa(60);
      const desl = { titulo: txt42('#cadFatiado h4'), botao: !!$('#cadFatiado [data-fpc]') && !$('#cadFatiado [data-fpc]').disabled, forcados: forcados42, pedidos: pedidosPC42.length,
        aviso: $$('#toasts .toast').map(t => t.textContent).some(t => /O programa no PC não respondeu/.test(t)) };
      // o botão com o programa ligado: o número exato no lugar da estimativa
      fpcEstado = pcLigado42; forcados42 = 0;
      $('#cadFatiado [data-fpc]').click();
      for (let i = 0; i < 80 && txt42('#cadFatiado h4') !== 'Fatiado no seu PC'; i++) await pausa(25);
      await pausa(60);
      const lig = Object.assign(janela42() || {}, { titulo: txt42('#cadFatiado h4'), rotulo: txt42('#cadFatiado [data-rotulo]'), botao: !!$('#cadFatiado [data-fpc]'), forcados: forcados42, pedidos: pedidosPC42.length });
      fechaJanela42(); await pausa(60);
      ok(N42p.botao, desl.titulo === 'Estimado sem fatiar' && desl.botao && desl.aviso && desl.forcados === 1 && desl.pedidos === 0 && lig.titulo === 'Fatiado no seu PC' &&
        lig.rotulo === 'Fatiado no seu PC pelo Bambu Studio 02.09.02.62' && !lig.botao && lig.forcados === 1 && lig.pedidos === 1 && lig.horas === '0,7', { desl, lig });
      // ocupado: ligado e lembrado, mas com outro arquivo desta aba no programa: estimativa com o aviso e o botão, sem esperar na fila
      pcFalso42(respPC42(12.34, 2520));
      const filaAntes42 = fpcNaFila;
      let oc;
      fpcNaFila = 1;
      try { oc = await lerNoProduto42(stlBin42(20, 'ocupado42.stl')); oc.botao = !!$('#cadFatiado [data-fpc]'); } finally { fpcNaFila = filaAntes42; }
      fechaJanela42(); await pausa(60);
      ok(N42p.ocupado, oc.titulo === 'Estimado sem fatiar' && ROTULO_EST42.test(oc.rotulo) && /O programa no PC está fatiando outro arquivo agora/.test(oc.quadro) && oc.botao && pedidosPC42.length === 0, oc);
      // várias placas na estimativa: "~" na lista e no filamento ligado; o rótulo diz que o número é o total das placas
      cadFormProduto(null, null); await pausa(120);
      const fil42 = g => ({ tipo: 'PLA', cor: '#FFFFFF', gramas: g });
      cadFatiadoAtual = { form: FORM, nome: 'duas42.3mf', origem: 'estimativa', placas: [{ nome: 'Placa 1', horas: 0.5, gramas: 10, filamentos: [fil42(10)] }, { nome: 'Placa 2', horas: 0.25, gramas: 5, filamentos: [fil42(5)] }],
        avisos: [], escolhida: -1, pecas: 1, lig: [], rotulo: fpcRotuloEstimativa(15, 2700, { gramasPct: 10, tempoPct: 20 }, 2), partes: [], podePC: false, arquivo: null, manual: true };
      cadFatiadoRepintar();
      const lista = $$('#cadFatiado .lista li').map(li => li.textContent.replace(/\s+/g, ' ').trim()), rot = txt42('#cadFatiado [data-rotulo]');
      cadUsarPlaca(1); await pausa(60);
      const lig2 = $$('#cadFatiado .lista li').map(li => li.textContent.replace(/\s+/g, ' ').trim());
      fechaJanela42(); await pausa(60);
      ok(N42p.til, lista.length === 2 && lista.every(l => /~\d+ min · ~\d+ g/.test(l)) && /^Estimativa sem fatiar: ~15 g e ~45 min no total das 2 placas \(costuma variar até 10% no peso e 20% no tempo\)\./.test(rot) &&
        lig2.length === 1 && /PLA · ~5 g/.test(lig2[0]), { lista, rot, lig2 });
    } finally { pcVolta42(); fechaJanela42(); }
  });

  // limpeza: o produto, os arquivos e as regras de antes da seção
  limpa42();
  window.confirm = confirma42;
  ['v28-p2', 'v28-g', 'v28-outro', 'v28-orig', 'v28-dup', 'v28-torto'].forEach(id => { if (byId('produtos', id)) rm('produtos', id); });
  if (byId('filamentos', 'v28-fil')) rm('filamentos', 'v28-fil');
  removerArquivos(['modelos/v28-guardar42.3mf', 'modelos/v28-outro42.3mf', ...[...arquivosV28].filter(p => /^otimizados\//.test(String(p)))]);
  if (byId('produtos', 'v28-prod')) rm('produtos', 'v28-prod');
  if (byId('produtos', 'v28-stl')) rm('produtos', 'v28-stl');
  guardaPerfis42();
  removerArquivos(['modelos/v28-produto42.3mf', 'otimizador/v28-a1.json', ...[...perfis42].filter(p => /^otimizador\//.test(String(p)))]);
  if (typeof otmEnsinadosCache !== 'undefined') { otmEnsinadosCache.A1 = null; otmEnsinadosCache.A1mini = null; otmPerfisPedidos.clear(); }
  const volta42 = {};
  Object.keys(CONFIG_PADRAO).filter(k => /^otm/.test(k)).forEach(k => { if (S.config[k] !== config42[k]) volta42[k] = config42[k]; });
  if (Object.keys(volta42).length) { Object.assign(S.config, volta42); saveMeta('config'); }
  fechar35(); limparAvisos();
  ir('painel'); await pausa(150); await assenta35();

  // 43. versão 32: "arquivo → preço" no orçamento e no cadastro de produto (pedido do dono em 02/12/2026). Configuração: "Preço médio do
  // filamento (R$ por kg)" (precoMedioKg, vazio no padrão) no painel e no quadro "Conferir os valores do custo"; o filamento do preço médio
  // (FIL_MEDIO: byId o devolve, put não grava, sem estoque); o filamento escolhido sozinho em toda leitura (cadLigarFilamento); o produto com o
  // principal no alto (o nome, o arquivo e o preço) e o resto em "Mais detalhes"; soltar o arquivo no produto (o Modelo 3D: guardado e lido, com o
  // nome, o tempo, as gramas, o custo e o preço sugerido), na peça sob encomenda e no orçamento (abre a calculadora já preenchida). Arquivos
  // SINTÉTICOS (fatiado42 e stlBin42, da seção 42). O tipo "PCTG" faz o papel do filamento que não está cadastrado. Nada fica: os registros e a
  // configuração voltam no fim.
  const N43 = {
    config: 'v32: "Preço médio do filamento" na Configuração: vazio no padrão (sem o filamento do preço médio), o campo no painel Mão de obra e gastos fixos e o 7º item do quadro "Conferir os valores do custo" (hoje "vazio", sem "de exemplo", com "Usar" a média dos cadastrados); salvar grava o número e apagar grava vazio',
    medio: 'v32: o filamento do preço médio (FIL_MEDIO) sai do byId com o preço da Configuração, não entra em S.filamentos, put não o grava, nenhum aviso fala dele e ele não entra em O que comprar',
    custo: 'v32: o custo da peça com o preço médio é o do custoProduto de sempre com um filamento cadastrado de R$ 110/kg (custoProduto não muda)',
    ligar: 'v32: filamento escolhido sozinho: o do mesmo tipo e da cor mais parecida; sem nenhum do mesmo tipo (ou sem o material no arquivo), o preço médio, com o motivo',
    semMedio: 'v32: sem o preço médio, a leitura liga como antes (a cor mais parecida entre todos, "Confira") e o filamento do preço médio não aparece na lista do produto',
    topo: 'v32: produto com menos campos: no alto o nome, o arquivo da peça (a área "Solte o arquivo da peça aqui" no Modelo 3D), o quadro da leitura e os preços; o resto em "Mais detalhes", fechado, com todos os campos de antes',
    abre: 'v32: "Mais detalhes" abre quando o produto cita um filamento que não existe mais e quando um campo de lá tem erro ao salvar (nada é gravado)',
    soltar: 'v32: soltar o arquivo em qualquer lugar da janela do produto: guarda como Modelo 3D, preenche o nome vazio, o tempo, as gramas com o preço médio (sem o tipo cadastrado) e o preço sugerido da venda direta; o quadro diz "Preço médio" e por quê',
    trocar: 'v32: "Trocar o filamento" no quadro abre "Mais detalhes" e leva ao filamento; o título de "Mais detalhes" diz o tempo, as gramas e a mão de obra',
    salvar: 'v32: o produto salvo tem o filamento do preço médio, o custo por ele, o Modelo 3D e o preço que acompanhou as peças da placa; nenhum filamento novo no banco',
    naoTroca: 'v32: o preço que o arquivo pôs acompanha as peças da placa; o nome digitado e o preço já posto não mudam com outro arquivo (o filamento do mesmo tipo é o ligado)',
    recusa: 'v32: arquivo que não é de impressão 3D é recusado com o aviso, sem mudar nada',
    orcamento: 'v32: soltar o arquivo no orçamento abre a "Calcular peça sob encomenda" por cima, já com o nome do arquivo, o tempo e as gramas (lidos pelo caminho de hoje, com o rótulo da estimativa) e o preço sugerido da venda direta; o aviso lembra da mão de obra; "Usar no orçamento" põe a peça com a conta',
    calc: 'v32: a calculadora tem a área de soltar (com o botão "Ler peso e tempo" de sempre) e lê o arquivo solto nela; o orçamento tem o botão "Escolher o arquivo da peça"',
    fila: 'v32: a ordem do produto com o preço médio: a fila não diz que falta nem pede compra, o Concluir guarda o consumo e o custo sem gravar filamento novo',
    segue: 'v32 (revisão): o preço que a leitura pôs segue a conta enquanto ninguém o digita: trocar o filamento e soltar outro arquivo refazem o preço; o preço digitado fica',
    ordem: 'v32 (revisão): dois arquivos soltos seguidos no produto: o Modelo 3D é o último, mesmo com o envio do primeiro terminando depois',
    semMaterial: 'v32 (revisão): com o preço médio, o arquivo que diz a cor mas não o material vai para o preço médio (a cor sozinha não liga filamento de outro tipo)',
    motivo: 'v32 (revisão): o arquivo que não deu para ler no Modelo 3D diz o motivo no quadro (sem mandar usar o botão que fica em "Mais detalhes")',
  };
  const cfg43 = { precoMedioKg: S.config.precoMedioKg, custoConferido: S.config.custoConferido }, confirma43 = window.confirm;
  window.confirm = () => true;
  fechar35(); limparAvisos();
  put('filamentos', { id: 'v32-azul', nome: 'PLA V32 Azul', tipo: 'PLA', cor: '#1A2B3C', precoKg: 90, estoqueG: 1000 });
  await assenta35();
  const medio43 = v => { S.config.precoMedioKg = v; REV++; };
  const solta43 = (alvo, arq) => {
    const dt = new DataTransfer(); dt.items.add(arq);
    const ov = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }), dr = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    alvo.dispatchEvent(ov);
    const z = FORM && FORM.form && $('[data-solta]', FORM.form), sobre = !!z && z.classList.contains('sobre');
    alvo.dispatchEvent(dr);
    return { sobre, impedido: ov.defaultPrevented && dr.defaultPrevented };
  };
  const lido43 = async () => { for (let i = 0; i < 160 && !(cadFatiadoAtual && cadFatiadoAtual.escolhida >= 0 && FORM && !FORM.enviando); i++) await pausa(40); await pausa(100); };
  const linhasMat43 = f => $$('[data-rows="materiais"] .row', f).map(r => [$('[data-col="filamentoId"]', r).value, $('[data-col="pesoG"]', r).value]);
  const canal43 = () => byId('canais', 'direta') || S.canais[0];
  const sugerido43 = f => { const d = lerCampos(f, FORM.o.fields), peca = cadPecaDaJanela(d, []); return arredCentavo(precoNoCanal(peca, canal43(), null, custoProduto(peca).custo).sugerido); };

  await tenta([N43.config], async () => {
    medio43('');
    const padrao = CONFIG_PADRAO.precoMedioKg === '' && !filMedio() && !byId('filamentos', FIL_MEDIO);
    S.config.custoConferido = false; gesConferirDepois = false; gesRascunho = null;
    ir('config'); await pausa(150);
    const campo = $('#main form [name="precoMedioKg"]'), painel = campo && campo.closest('.panel');
    const q = $('#main #ges-conferir'), itens = q ? $$('.ges-conf-lista > li', q) : [];
    const item = itens.find(li => /Preço médio do filamento/.test(li.textContent)), media = gesMediaFilamentos();
    const hoje = item ? txt42('#ges-conferir li:last-child .ges-conf-hoje > b') : '', exemplo = item ? $('.ges-conf-hoje > small', item).hidden : false;
    const usar = item && $('[data-conf-por="precoMedioKg"]', item);
    if (usar) usar.click();
    const pelaMedia = campo ? campo.value : '';
    campo.value = '110'; campo.dispatchEvent(new Event('input', { bubbles: true }));
    $('#main form').requestSubmit(); await pausa(150);
    const salvo = S.config.precoMedioKg, comMedio = !!filMedio() && filMedio().precoKg === 110;
    const campo2 = $('#main form [name="precoMedioKg"]');
    campo2.value = ''; campo2.dispatchEvent(new Event('input', { bubbles: true }));
    $('#main form').requestSubmit(); await pausa(150);
    const apagado = S.config.precoMedioKg;
    ok(N43.config, padrao && !!campo && !!painel && painel.id === 'ges-p-fixos' && itens.length === 7 && itens[6] === item && hoje === 'vazio' && exemplo === true && media > 0 && !!usar &&
      pelaMedia === paraCampo(media) && salvo === 110 && comMedio && apagado === '' && !filMedio(), { padrao, painel: painel && painel.id, itens: itens.length, hoje, exemplo, media, pelaMedia, salvo, apagado });
  });

  await tenta([N43.medio, N43.custo], async () => {
    medio43(110);
    const m = byId('filamentos', FIL_MEDIO), m2 = byId('filamentos', FIL_MEDIO), fora = !S.filamentos.some(f => f.id === FIL_MEDIO);
    m.estoqueG = -50; put('filamentos', m); await assenta35();
    const semBanco = !noBanco('filamentos', FIL_MEDIO) && byId('filamentos', FIL_MEDIO).estoqueG === 0 && m !== m2;
    REV++;
    const avisos = !alertas().some(a => a.id === FIL_MEDIO || /preço médio/i.test(a.texto)), naLista = !materiaisParaComprar().todos.some(x => x.id === FIL_MEDIO);
    ok(N43.medio, !!m && m.precoKg === 110 && m.medio === true && m.nome === 'Filamento (preço médio)' && fora && semBanco && avisos && naLista, { m, fora, semBanco, avisos, naLista });
    put('filamentos', { id: 'v32-110', nome: 'PLA V32 110', tipo: 'PLA', cor: '#7A7A7A', precoKg: 110, estoqueG: 0 });
    const base = { horas: 1.5, maoObra: [{ minutos: 10 }], insumos: [], extras: 0 };
    const cM = custoProduto({ ...base, materiais: [{ filamentoId: FIL_MEDIO, pesoG: 45 }] }), cR = custoProduto({ ...base, materiais: [{ filamentoId: 'v32-110', pesoG: 45 }] });
    rm('filamentos', 'v32-110'); await assenta35();
    ok(N43.custo, perto(cM.custo, cR.custo, 1e-9) && perto(cM.filamento, 45 / 1000 * 110, 1e-9) && !cM.semFilamento, { cM: cM.custo, cR: cR.custo });
  });

  await tenta([N43.ligar, N43.semMedio], async () => {
    medio43(110);
    const a = cadLigarFilamento({ tipo: 'PLA', cor: '#1A2B3C', gramas: 5 }, []), b = cadLigarFilamento({ tipo: 'PCTG', cor: '#FFFFFF', gramas: 5 }, []), c = cadLigarFilamento({ tipo: '', cor: '', gramas: 5 }, []);
    ok(N43.ligar, !!a.alvo && a.alvo.id === 'v32-azul' && !a.incerto && !a.medio && b.medio && b.alvo.id === FIL_MEDIO && !b.incerto && /^não há PCTG cadastrado: vale o preço médio \(R\$\s110,00\/kg\)$/.test(b.nota) &&
      c.medio && /^o arquivo não diz o material/.test(c.nota), { a, b, c });
    medio43('');
    const d = cadLigarFilamento({ tipo: 'PCTG', cor: '#1A2B3C', gramas: 5 }, []);
    ir('produtos'); await pausa(80);
    cadFormProduto(null, null); await pausa(120);
    const opcoes = $$('#modal [data-rows="materiais"] [data-col="filamentoId"] option').map(o => o.value);
    fechar35();
    ok(N43.semMedio, !!d.alvo && d.alvo.id === 'v32-azul' && d.incerto && /não há PCTG cadastrado/.test(d.porque.join(' ')) && !d.medio && opcoes.length > 0 && !opcoes.includes(FIL_MEDIO), { d, opcoes });
  });

  await tenta([N43.topo, N43.abre], async () => {
    medio43(110);
    ir('produtos'); await pausa(80);
    cadFormProduto(null, null); await pausa(120);
    const f = $('#modal form'), det = $('details.cad-maisdet', f), fora = el => !!el && !!det && !det.contains(el), dentro = el => !!el && !!det && det.contains(el);
    const z = $('[data-solta="produto"]', f);
    const topo = fora(campoDoForm(f, 'nome')) && fora(z) && !!$('.filebox[data-file="arquivo"]', z) && /^(Solte o arquivo da peça aqui|Arquivo da peça)/.test(z.textContent.trim()) &&
      fora($('#cadFatiado', f)) && S.canais.length > 0 && S.canais.every(c => fora(campoDoForm(f, 'preco_' + c.id))) && $('.grid > div', f) === campoDoForm(f, 'nome').closest('.grid > div');
    const resto = ['categoria', 'horas', 'extras', 'acabamento', 'etapasAcabamento', 'estoque', 'estoqueMinimo', 'sku'].every(k => dentro(campoDoForm(f, k))) && dentro($('[data-rows="materiais"]', f)) &&
      dentro($('[data-rows="maoObra"]', f)) && dentro($('.filebox[data-file="foto"]', f)) && dentro($('#cadFatiadoArq', f));
    const fechado = !!det && !det.open && /^Mais detalhes/.test($('summary', det).textContent.trim()) && $$('option', $('[data-rows="materiais"] [data-col="filamentoId"]', f)).some(o => o.value === FIL_MEDIO);
    fechar35();
    ok(N43.topo, topo && resto && fechado, { topo, resto, fechado });
    put('produtos', { id: 'v32-velho', nome: 'Peça V32 velha', materiais: [{ filamentoId: 'v32-sumiu', pesoG: 10 }], horas: 1, estoque: 0, precos: {} });
    await assenta35();
    cadEditarProduto('v32-velho'); await pausa(120);
    const abriu1 = !!$('#modal details.cad-maisdet[open]');
    fechar35();
    cadFormProduto(null, null); await pausa(120);
    const f2 = $('#modal form');
    campoDoForm(f2, 'nome').value = 'Peça V32 erro';
    const h = campoDoForm(f2, 'horas'); h.value = 'abc'; h.dispatchEvent(new Event('input', { bubbles: true }));
    const antes2 = !!$('#modal details.cad-maisdet[open]');
    f2.requestSubmit(); await pausa(150);
    const abriu2 = !antes2 && !!$('#modal details.cad-maisdet[open]') && !S.produtos.some(p => p.nome === 'Peça V32 erro');
    fechar35();
    ok(N43.abre, abriu1 && abriu2, { abriu1, abriu2, antes2 });
  });

  await tenta([N43.soltar, N43.trocar, N43.salvar, N43.naoTroca, N43.recusa], async () => {
    medio43(110); limparAvisos();
    ir('produtos'); await pausa(80);
    cadFormProduto(null, null); await pausa(120);
    const f = $('#modal form'), canal = canal43();
    // solto no título da janela (fora da área): vale do mesmo jeito, e o navegador não abre o arquivo
    const s = solta43($('h3', f), fatiado42({ nome: 'Vaso_V32_PCTG.gcode.3mf', tipo: 'PCTG', placas: [{ segundos: 5400, gramas: 45 }] }));
    await lido43();
    const sug = sugerido43(f), precos = S.canais.map(c => (campoDoForm(f, 'preco_' + c.id) || {}).value);
    const v = { ...s, nome: campoDoForm(f, 'nome').value, horas: campoDoForm(f, 'horas').value, mats: linhasMat43(f), precos, sug, arquivo: FORM.files.arquivo,
      quadro: txt42('#cadFatiado'), selos: $$('#cadFatiado .selo').map(x => x.textContent), avisos: $$('#toasts .toast').map(t => t.textContent) };
    ok(N43.soltar, v.sobre && v.impedido && v.nome === 'Vaso V32 PCTG' && v.horas === '1,5' && v.mats.length === 1 && v.mats[0][0] === FIL_MEDIO && v.mats[0][1] === '45' && sug > 0 &&
      precos[S.canais.indexOf(canal)] === paraCampo(sug) && precos.filter(Boolean).length === 1 && !!v.arquivo && v.arquivo.nome === 'Vaso_V32_PCTG.gcode.3mf' && /^modelos\//.test(v.arquivo.path) &&
      v.selos.includes('Preço médio') && /Não há PCTG cadastrado: vale o preço médio \(R\$\s110,00\/kg\)\./.test(v.quadro) && v.avisos.some(t => /^Tempo, filamento e preço preenchidos com o arquivo do fatiador\. Confira antes de salvar\./.test(t)), v);
    // "Trocar o filamento" e o título de "Mais detalhes"
    const res = txt42('#modal details.cad-maisdet .cad-mais-res'), bt = $('#cadFatiado [data-trocar-fil]');
    if (bt) bt.click();
    await pausa(60);
    const det = $('details.cad-maisdet', f), primeiro = $('[data-rows="materiais"] [data-col="filamentoId"]', f);
    ok(N43.trocar, !!bt && det.open && document.activeElement === primeiro && res === '1h30 · 45 g · mão de obra 10 min', { bt: !!bt, aberto: det.open, res, ativo: document.activeElement && document.activeElement.outerHTML.slice(0, 90) });
    // as peças da placa: o preço que o arquivo pôs acompanha
    cadMudarPecas('3'); await pausa(80);
    const sug3 = sugerido43(f), acompanha = campoDoForm(f, 'preco_' + canal.id).value === paraCampo(sug3) && sug3 > 0 && sug3 < sug && campoDoForm(f, 'horas').value === '0,5';
    f.requestSubmit(); await pausa(250); await assenta35();
    const p = S.produtos.find(x => x.nome === 'Vaso V32 PCTG');
    ok(N43.salvar, !!p && p.materiais.length === 1 && p.materiais[0].filamentoId === FIL_MEDIO && p.materiais[0].pesoG === 15 && !!p.arquivo && p.arquivo.nome === 'Vaso_V32_PCTG.gcode.3mf' &&
      perto(num(p.precos[canal.id]), sug3, 0.001) && perto(custoProduto(p).filamento, 15 / 1000 * 110, 1e-6) && !noBanco('filamentos', FIL_MEDIO) && !!noBanco('produtos', p.id), p);
    // o nome digitado e o preço já posto ficam; o filamento do mesmo tipo é o ligado
    cadFormProduto(null, null); await pausa(120);
    const g = $('#modal form');
    campoDoForm(g, 'nome').value = 'Nome V32 digitado';
    const pd = campoDoForm(g, 'preco_' + canal.id); pd.value = '99'; pd.dispatchEvent(new Event('input', { bubbles: true }));
    await cadLerFatiado(fatiado42({ nome: 'outro_nome.gcode.3mf', tipo: 'PLA', placas: [{ segundos: 3600, gramas: 20 }] }), true); await pausa(80);
    const fica = campoDoForm(g, 'nome').value === 'Nome V32 digitado' && campoDoForm(g, 'preco_' + canal.id).value === '99' && campoDoForm(g, 'horas').value === '1';
    const ligPLA = (byId('filamentos', $('[data-rows="materiais"] [data-col="filamentoId"]', g).value) || {}).tipo === 'PLA';
    fechar35();
    ok(N43.naoTroca, acompanha && fica && ligPLA, { acompanha, fica, ligPLA, sug, sug3 });
    // arquivo que não é de impressão 3D
    cadFormProduto(null, null); await pausa(120);
    const hf = $('#modal form'); limparAvisos();
    solta43($('[data-solta]', hf), new File(['x'], 'foto.png', { type: 'image/png' }));
    await pausa(120);
    const recusou = $$('#toasts .toast').some(t => /não é de impressão 3D/.test(t.textContent)) && !FORM.files.arquivo && !campoDoForm(hf, 'nome').value && !cadFatiadoAtual && !FORM.enviando;
    fechar35();
    ok(N43.recusa, recusou, $$('#toasts .toast').map(t => t.textContent));
  });

  await tenta([N43.orcamento, N43.calc], async () => {
    medio43(110); limparAvisos();
    ir('orcamentos'); await pausa(80);
    comEditarOrcamento(); await pausa(150);
    const fo = $('#modal form'), z = $('[data-solta="orcamento"]', fo), bt = z && $('[data-escolher-peca]', z), inp = z && $('input[type=file]', z);
    solta43(z, stlBin42(30, 'Troféu_V32_Elis.stl'));
    for (let i = 0; i < 160 && !(FORM && FORM.baixo && cadFatiadoAtual && cadFatiadoAtual.escolhida >= 0); i++) await pausa(50);
    await pausa(200);
    const fc = FORM.form, d = lerCampos(fc, FORM.o.fields), peca = cadPecaDaJanela(d, []), c = custoProduto(peca), sug = precoVendaDireta(peca, c.custo).sugeridoCentavo;
    const v = { titulo: txt42('#modal form:not([hidden]) .modal-head h3'), baixo: !!FORM.baixo && FORM.baixo.form.hidden, nome: campoDoForm(fc, 'nome').value, horas: numTexto(campoDoForm(fc, 'horas').value),
      preco: campoDoForm(fc, 'precoUnit').value, sug, tit: txt42('#modal form:not([hidden]) #cadFatiado h4'), rot: txt42('#modal form:not([hidden]) #cadFatiado [data-rotulo]'), mats: linhasMat43(fc),
      zonaCalc: !!$('[data-solta="peca"]', fc) && !!$('#cadFatiadoArq', fc) && $$('button', fc).filter(b => /Ler peso e tempo/.test(b.textContent)).length === 1,
      avisos: $$('#toasts .toast').map(t => t.textContent) };
    fc.requestSubmit(); await pausa(250);
    const fo2 = FORM && FORM.form, item = fo2 ? $$('[data-rows="itens"] .row', fo2).map(comLerLinha).find(l => l.descricao === 'Troféu V32 Elis') : null, conta = item && contaDoItem(item.conta);
    ok(N43.orcamento, !!z && v.titulo === 'Calcular peça sob encomenda' && v.baixo && v.nome === 'Troféu V32 Elis' && v.horas > 0 && v.mats.length === 1 && Number(v.mats[0][1].replace(',', '.')) > 0 &&
      sug > 0 && v.preco === paraCampo(sug) && v.tit === 'Estimado sem fatiar' && ROTULO_EST42.test(v.rot) && v.avisos.some(t => /Confira a mão de obra desta peça\./.test(t)) &&
      fo2 === fo && !!item && !!conta && perto(conta.custo, c.custo, 1e-6) && perto(item.precoUnit, sug, 0.001), { v, item, conta });
    // a calculadora: soltar nela lê o arquivo (o nome vazio vem dele)
    comCalcularPeca(); await pausa(150);
    const fc2 = FORM.form;
    solta43($('[data-solta="peca"]', fc2), fatiado42({ nome: 'Chaveiro_V32.gcode.3mf', placas: [{ segundos: 1800, gramas: 8 }] }));
    await lido43();
    const leu = campoDoForm(fc2, 'nome').value === 'Chaveiro V32' && campoDoForm(fc2, 'horas').value === '0,5' && linhasMat43(fc2).length === 1 && linhasMat43(fc2)[0][1] === '8';
    fechar35();
    ok(N43.calc, v.zonaCalc && !!bt && bt.textContent.trim() === 'Escolher o arquivo da peça' && !!inp && inp.accept === '.3mf,.gcode,.gco,.stl,.zip' && leu, { zonaCalc: v.zonaCalc, bt: bt && bt.textContent, accept: inp && inp.accept, leu });
  });

  await tenta([N43.fila], async () => {
    medio43(110);
    put('produtos', { id: 'v32-pm', nome: 'Peça V32 média', materiais: [{ filamentoId: FIL_MEDIO, pesoG: 30 }], horas: 1, estoque: 0, precos: {} });
    const o = novaOrdem({ produtoId: 'v32-pm', qtd: 2 });
    await assenta35(); REV++;
    const gfila = gastoNaFila(byId('produtos', 'v32-pm'), 2, new Map(), new Map()), fio = opFio(gfila.fils[0] || {});
    const semFalta = gfila.fils.length === 1 && gfila.fils[0].falta === 0 && gfila.fils[0].medio === true && faltaParaIniciar(byId('ordens', o.id)).length === 0 && /escolha o filamento no produto/.test(fio);
    const comprar = !materiaisParaComprar().todos.some(x => x.id === FIL_MEDIO);
    iniciarOrdem(byId('ordens', o.id)); concluirOrdem(byId('ordens', o.id)); await assenta35();
    const oc = byId('ordens', o.id), p = byId('produtos', 'v32-pm');
    const concluiu = oc.status === 'concluido' && (oc.consumo || []).some(x => x.filamentoId === FIL_MEDIO && x.g === 60) && perto(oc.custoUnit, custoProduto(p).custo, 1e-9) && !noBanco('filamentos', FIL_MEDIO);
    ok(N43.fila, semFalta && comprar && concluiu, { semFalta, comprar, concluiu, fio, consumo: oc.consumo });
  });

  // revisão da 32: o preço que a leitura pôs segue a conta; o Modelo 3D é o último arquivo solto; sem o material, o preço médio; o motivo do erro
  await tenta([N43.segue], async () => {
    medio43(110); limparAvisos();
    ir('produtos'); await pausa(80);
    cadFormProduto(null, null); await pausa(120);
    const f = $('#modal form'), canal = canal43(), preco = () => campoDoForm(f, 'preco_' + canal.id).value;
    await cadLerFatiado(fatiado42({ nome: 'Segue_V32.gcode.3mf', tipo: 'PCTG', placas: [{ segundos: 5400, gramas: 45 }] }), true); await pausa(80);
    const p1 = preco(), s1 = paraCampo(sugerido43(f));
    // a pessoa troca o filamento do preço médio pelo PLA cadastrado: o preço acompanha a conta nova
    const sel = $('[data-rows="materiais"] [data-col="filamentoId"]', f); sel.value = 'v32-azul'; sel.dispatchEvent(new Event('input', { bubbles: true })); await pausa(60);
    const p2 = preco(), s2 = paraCampo(sugerido43(f));
    // outro arquivo (o primeiro estava errado): o preço vem dele
    await cadLerFatiado(fatiado42({ nome: 'Segue_V32_certo.gcode.3mf', tipo: 'PLA', placas: [{ segundos: 3600, gramas: 20 }] }), true); await pausa(80);
    const p3 = preco(), s3 = paraCampo(sugerido43(f));
    // o preço digitado fica, mesmo mudando a mão de obra
    const el = campoDoForm(f, 'preco_' + canal.id); el.value = '77'; el.dispatchEvent(new Event('input', { bubbles: true }));
    const mo = $('[data-rows="maoObra"] [data-col="minutos"]', f); mo.value = '30'; mo.dispatchEvent(new Event('input', { bubbles: true })); await pausa(60);
    const p4 = preco();
    fechar35();
    ok(N43.segue, !!p1 && p1 === s1 && p2 === s2 && p2 !== p1 && p3 === s3 && p3 !== p2 && p4 === '77', { p1, s1, p2, s2, p3, s3, p4 });
  });

  await tenta([N43.ordem], async () => {
    medio43(110);
    const enviar = DB.enviarArquivo;
    DB.enviarArquivo = async (path, blob, tipo) => { await pausa(/Lento_V32/.test(path) ? 400 : 20); return enviar.call(DB, path, blob, tipo); };
    let v = null;
    try {
      ir('produtos'); await pausa(80);
      cadFormProduto(null, null); await pausa(120);
      const f = $('#modal form');
      solta43($('h3', f), fatiado42({ nome: 'Lento_V32.gcode.3mf', placas: [{ segundos: 1800, gramas: 8 }] }));
      await pausa(60);
      solta43($('h3', f), fatiado42({ nome: 'Rapido_V32.gcode.3mf', placas: [{ segundos: 3600, gramas: 12 }] }));
      for (let i = 0; i < 80 && FORM && FORM.enviando; i++) await pausa(40);
      await pausa(80);
      v = { arq: FORM.files.arquivo && FORM.files.arquivo.nome, nome: txt42('#modal .filebox[data-file="arquivo"] .fname'), lido: cadFatiadoAtual && cadFatiadoAtual.nome };
    } finally { DB.enviarArquivo = enviar; if (FORM) limparArquivosDoForm(false); fechar35(); }
    ok(N43.ordem, !!v && v.arq === 'Rapido_V32.gcode.3mf' && /^Rapido_V32/.test(v.nome) && v.lido === 'Rapido_V32.gcode.3mf', v);
  });

  await tenta([N43.semMaterial], async () => {
    medio43(110);
    const a = cadLigarFilamento({ tipo: '', cor: '#1A2B3C', gramas: 5 }, []), b = cadLigarFilamento({ tipo: 'pla', cor: '#1A2B3C', gramas: 5 }, []);
    medio43('');
    const c = cadLigarFilamento({ tipo: '', cor: '#1A2B3C', gramas: 5 }, []);
    ok(N43.semMaterial, a.medio && a.alvo.id === FIL_MEDIO && /^o arquivo não diz o material: vale o preço médio/.test(a.nota) && !b.medio && b.alvo.id === 'v32-azul' && !c.medio && !!c.alvo && c.incerto, { a, b, c });
  });

  await tenta([N43.motivo], async () => {
    medio43(110); limparAvisos();
    ir('produtos'); await pausa(80);
    cadFormProduto(null, null); await pausa(120);
    const f = $('#modal form');
    solta43($('h3', f), new File(['isto não é um G-code'], 'Errado_V32.gcode'));
    for (let i = 0; i < 100 && (!FORM || FORM.enviando || $('#cadFatiado .spin', f)); i++) await pausa(40);
    await pausa(80);
    const quadro = txt42('#modal #cadFatiado'), avisos = $$('#toasts .toast').map(x => x.textContent), guardado = FORM && FORM.files.arquivo && FORM.files.arquivo.nome;
    if (FORM) limparArquivosDoForm(false);
    fechar35();
    ok(N43.motivo, /^Não deu para ler este arquivo\s*\S.{10,}/.test(quadro) && guardado === 'Errado_V32.gcode' && !avisos.some(x => /Ler peso e tempo do arquivo do fatiador/.test(x)), { quadro, avisos, guardado });
  });

  // limpeza: os registros da seção, a configuração e as perguntas do navegador como estavam
  fechar35(); limparAvisos();
  S.ordens.filter(o => o.produtoId === 'v32-pm').forEach(o => rm('ordens', o.id));
  S.produtos.filter(p => /V32/.test(String(p.nome || ''))).forEach(p => { removerArquivos([p.arquivo && p.arquivo.path]); rm('produtos', p.id); });
  if (byId('filamentos', 'v32-azul')) rm('filamentos', 'v32-azul');
  S.config.precoMedioKg = cfg43.precoMedioKg; S.config.custoConferido = cfg43.custoConferido; saveMeta('config');
  gesConferirDepois = false; gesRascunho = null;
  window.confirm = confirma43;
  ir('painel'); await pausa(150); await assenta35();

  // 29. persistência
  await new Promise(r => setTimeout(r, 400));
  const foto = () => JSON.stringify([S.filamentos, S.produtos, S.vendas, S.ordens, S.insumos, S.lancamentos, S.contas, S.pessoas].map(l => [...l].sort((a, b) => a.id.localeCompare(b.id))));
  const antes = foto();
  ok('sem pendências de gravação', !temPendencias(), [FILA.length, VOO.length]);
  await carregarTudo();
  ok('dados iguais depois de recarregar', antes === foto(), 0);

  localStorage.removeItem(DEMO_KEY); await carregarTudo(); render();
  const falhas = R.filter(x => x.startsWith('FALHOU'));
  console.log((falhas.length ? falhas.join('\n') + '\n' : '') + (R.length - falhas.length) + ' de ' + R.length + ' verificações passaram');
  return falhas;
})();
