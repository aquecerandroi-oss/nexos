'use strict';
/* Nexos — tela "Otimizador de arquivos" (versão 28). Recebe o projeto .3mf do Bambu Studio e entrega SEMPRE duas cópias, uma para a
   Bambu Lab A1 e outra para a A1 mini (bico 0,4), com a receita de economia do prompt do dono (regras otm* da Configuração). O arquivo
   original nunca muda: as cópias são arquivos novos, e a página NÃO fatia — ela diz o que foi conferido e o que falta.
   Projeto da P2S (bico 0,4) também entra, só como origem: as duas cópias saem para a A1 e a A1 mini (o cartão diz "Arquivo da P2S"; o
   processo sem irmão de mesmo nome é escolhido pelo motor e a cópia diz qual), e na aba Comparar o original da P2S compara com a cópia.
   O trabalho pesado fica no motor, num Web Worker do próprio site (js/otimizador-worker.js, sem rede), conversado por js/otm-cliente.js
   (otmCriarCliente). Toda mensagem do motor (cartão, o que mudou, riscos, avisos, perguntas) é texto tirado do 3MF: na tela, sempre por esc().
   Abas numa tela só, no padrão de Contas: Otimizar, Comparar e Ajustes; a aba vai para o endereço (#otimizador?aba=ajustes) por
   history.replaceState. O estado fica em variáveis deste arquivo e a tela é redesenhada a partir delas (render() troca o #main inteiro).
   Ajustes: ensinar as máquinas (o motor confere o projeto de ensinar; o perfil vai para o bucket "arquivos", pasta otimizador/, e a
   Configuração guarda só o caminho, a impressão digital e a data), as regras do prompt (chaves otm*, com "Voltar ao padrão do prompt"), o
   suporte por material e "Conferir o que o Bambu Studio desfez" (a cópia contra o arquivo salvo depois de abrir no Bambu Studio).
   Comparar: dois arquivos fatiados (tempo e gramas pelo lerArquivoFatiado; máquina, material, peças, suporte, peça fora da mesa e a receita
   pelo motor), a diferença como "previsão do Bambu Studio", o custo e "Usar no produto" (o maior tempo da A1 e da A1 mini).
   Guardar no produto: as cópias vão para o bucket "arquivos" (pasta otimizados/, até 50 MB cada) e o produto ganha arquivoA1, arquivoA1mini e
   otimizacao (o resumo pequeno da última otimização); a janela do produto mostra os dois com Baixar (otmCamposDoProduto).
   Outros arquivos podem chamar otmAbrirComProduto(id) (Produtos → "Otimizar": abre a página já com o Modelo 3D do produto),
   otmTrocarAba(aba), otmCamposDoProduto(produto) e otmBaixarDoProduto(id, máquina). Tudo que é global aqui começa com "otm" (sem repetir os
   nomes do motor nem o otmCriarCliente). */

/* ---------- Estado ---------- */
const OTM_ABAS = [['otimizar', 'Otimizar'], ['comparar', 'Comparar'], ['ajustes', 'Ajustes']];
let otmAba = 'otimizar';
let otmProdutoId = '';            // Produtos → "Otimizar": o id vai aqui (nunca dentro do onclick) antes de ir('otimizador')
let otmFatiado = null;            // arquivo fatiado (.gcode.3mf) que chegou na aba Otimizar, à espera da aba Comparar
const OTM_MB = 1048576;
/* Tamanho do arquivo que a página aceita (API-PAGINA.md, seção 15, medido na 2ª revisão do motor: o pico de memória da aba fica em uns
   120 MB + 6,5 × o tamanho do arquivo, porque as duas cópias saem inteiras). Acima do aviso, a página avisa e segue; acima do limite, recusa
   antes de chamar o motor. O motor ainda limita o modelo descompactado (64 MB no celular, 256 MB no computador). */
const OTM_LIMITE_ARQUIVO = { celular: 30 * OTM_MB, computador: 150 * OTM_MB };
const OTM_AVISO_ARQUIVO = { celular: 15 * OTM_MB, computador: 50 * OTM_MB };
const OTM_ESPERA_ESCOLHA = 300;   // ms depois da última escolha antes de refazer as cópias (várias escolhas seguidas refazem uma vez só)
const OTM_MAQ = { A1: { rotulo: 'A1', mesa: 256 }, A1mini: { rotulo: 'A1 mini', mesa: 180 } };
const OTM_MAQUINAS = ['A1', 'A1mini'];
/* Máquinas que só entram como ORIGEM (o projeto delas vira as duas cópias, A1 e A1 mini): a P2S com bico 0,4 (pedido do dono em 02/12/2026). */
const OTM_ORIGENS = { P2S: { rotulo: 'P2S' } };
const OTM_ETAPAS = { baixando: 'Baixando o Modelo 3D do produto', lendo: 'Lendo o arquivo', conferindo: 'Conferindo o pacote', pinturas: 'Procurando pinturas nas peças',
  analisado: 'Arquivo lido', copiaA1: 'Montando a cópia A1', copiaA1mini: 'Montando a cópia A1 mini', pronto: 'Conferindo e entregando as cópias' };
const otmEscolhasPadrao = () => ({ camada: '', material: '', aplicarEmObjetos: [], manterPrimeiraCamada: false, girar: true, manterSuporte: false, respostas: {} });
/* fase: 'vazio' | 'baixando' (o Modelo 3D do produto) | 'lendo' (primeira leitura) | 'pronto' | 'fatiado' | 'erro' | 'cancelado'
   trabalhando: há um pedido no motor; pendente: uma escolha mudou e as cópias vão ser refeitas (espera OTM_ESPERA_ESCOLHA); fila: uma escolha
   chegou durante o pedido (refaz uma vez no fim); velhas: as cópias à vista são de escolhas de antes (o refazer foi cancelado ou falhou). */
const otmNovo = () => ({ fase: 'vazio', arquivo: null, origem: null, quando: null, etapa: '', fracao: 0, analise: null, copias: [], avisos: [], erro: '',
  escolhas: otmEscolhasPadrao(), trabalhando: false, pendente: false, fila: false, velhas: false, materiais: [], avisosPerfis: [] });
let otmAtual = otmNovo();
let otmSeq = 0;                   // muda a cada arquivo novo e a cada Cancelar: a resposta de um pedido antigo é ignorada
let otmEsperaTimer = 0;           // o refazer agendado depois da última escolha
let otmCliente = null;
let otmCartaoAberto = null;       // "Ver tudo" do cartão aberto ou fechado (null: aberto no computador, fechado no celular)
const otmEnsinadosCache = { A1: null, A1mini: null };   // { path, json, nomes, processos } do perfil ensinado lido do bucket
let otmRascunho = null;           // Ajustes: o que a pessoa digitou nas regras e no suporte e ainda não salvou ({ chave: texto ou sim/não })
/* Ajustes → Ensinar: trabalhando (o motor lendo um projeto de ensinar), nome (o arquivo da vez) e resultados (o que o motor reconheceu em
   cada arquivo, ou por que recusou): [{ nome, ok, erro, maquina, digital, versao, processos, filamentos, avisos }] */
let otmEnsino = { trabalhando: false, nome: '', resultados: [] };
let otmClienteEnsino = null;      // o motor das abas Ajustes e Comparar (ensinar, ler os fatiados, conferir o que o Bambu Studio desfez): o Cancelar
                                  // da aba Otimizar não para estes pedidos, e eles não entram na fila das cópias
const otmPerfisPedidos = new Set();   // perfis já pedidos ao bucket para a aba Ajustes mostrar os materiais (um pedido por caminho)
/* Aba Comparar: dois lugares, cada um com um arquivo fatiado: { arquivo, nome, tamanho, lendo, fat (lerArquivoFatiado), motor (otmLerFatiado),
   erro, ref ('copia' | 'produto' | '': de onde veio a receita conferida), seq, pecas: { placa: peças do produto digitadas } } */
let otmComp = [null, null];
let otmCompSeq = 0;
let otmAcaoProduto = null;        // o que espera a escolha do produto na janela: { tipo: 'usar' } ou { tipo: 'guardar' }
let otmGuardando = false;         // as cópias indo para o produto (um envio por vez)
/* Ajustes → "Conferir o que o Bambu Studio desfez": a cópia que a página gerou, o arquivo salvo depois de abrir no Bambu Studio e o resultado */
let otmDev = { copia: null, salvo: null, trabalhando: false, resultado: null, erro: '' };
const OTM_LIMITE_GUARDAR = 50 * OTM_MB;   // o enviarArquivo recusa acima disso: a cópia maior fica só com Baixar
const OTM_CAMINHO_OTIMIZADO = /^otimizados\/(?!\.+$)[A-Za-z0-9._-]{1,200}$/;   // só um arquivo direto da pasta otimizados/ (ler e apagar)
const OTM_IGUAL_MIN = 1, OTM_IGUAL_G = 0.5;   // diferença menor que 1 min e 0,5 g aparece como "igual" (decididoPorNos 29)

/* As regras do prompt (Ajustes), com os mesmos limites que o motor aceita (REGRAS_VALIDAS, no worker): fora deles a página nem grava.
   Os nomes entre parênteses são os do Bambu Studio. */
const OTM_PADROES = [['gyroid', 'Giroide (Gyroid)'], ['grid', 'Grade (Grid)'], ['cubic', 'Cúbico (Cubic)'], ['adaptivecubic', 'Cúbico adaptativo (Adaptive Cubic)'],
  ['lightning', 'Raio (Lightning)'], ['honeycomb', 'Colmeia (Honeycomb)'], ['3dhoneycomb', 'Colmeia 3D (3D Honeycomb)'], ['triangles', 'Triângulos (Triangles)'],
  ['tri-hexagon', 'Tri-hexágono (Tri-hexagon)'], ['line', 'Linha (Line)'], ['zig-zag', 'Zigue-zague (Zig Zag)'], ['crosshatch', 'Cruzado (Cross Hatch)'],
  ['concentric', 'Concêntrico (Concentric)'], ['hilbertcurve', 'Curva de Hilbert (Hilbert Curve)'], ['archimedeanchords', 'Cordas de Arquimedes (Archimedean Chords)'],
  ['octagramspiral', 'Espiral octagrama (Octagram Spiral)'], ['alignedrectilinear', 'Retilíneo alinhado (Aligned Rectilinear)'], ['supportcubic', 'Cúbico do suporte (Support Cubic)'],
  ['crosszag', 'Cross Zag'], ['lockedzag', 'Locked Zag']];
const OTM_ESTILOS = [['tree_slim', 'Árvore slim (Tree Slim)'], ['tree_strong', 'Árvore forte (Tree Strong)'], ['tree_hybrid', 'Árvore híbrida (Tree Hybrid)'],
  ['tree_organic', 'Orgânico (Organic)'], ['default', 'Normal (Default)'], ['grid', 'Grade (Grid)'], ['snug', 'Justo (Snug)']];
const OTM_ELEVACOES = [['Normal Lift', 'Normal (Normal Lift)'], ['Slope Lift', 'Inclinada (Slope Lift)'], ['Spiral Lift', 'Espiral (Spiral Lift)'], ['Auto Lift', 'Automática (Auto Lift)']];
const OTM_CAMPOS_REGRAS = [
  { k: 'otmCamada', label: 'Camada (mm)', t: 'num', min: 0.04, max: 1 },
  { k: 'otmPrimeiraCamada', label: 'Primeira camada (mm)', t: 'num', min: 0.04, max: 1 },
  { k: 'otmParedes', label: 'Paredes', t: 'int', min: 1, max: 50 },
  { k: 'otmPreenchimento', label: 'Preenchimento (%)', t: 'num', min: 0, max: 100 },
  { k: 'otmPadrao', label: 'Desenho do preenchimento', t: 'um', op: OTM_PADROES },
  { k: 'otmTopo', label: 'Camadas em cima', t: 'int', min: 0, max: 100 },
  { k: 'otmBase', label: 'Camadas embaixo', t: 'int', min: 0, max: 100 },
  { k: 'otmEspessuraTopo', label: 'Espessura mínima em cima (mm)', t: 'num', min: 0, max: 50 },
  { k: 'otmEspessuraBase', label: 'Espessura mínima embaixo (mm)', t: 'num', min: 0, max: 50, hint: '0 = vale só o número de camadas' },
  { k: 'otmElevacao', label: 'Elevação do bico, Z-hop (mm)', t: 'num', min: 0, max: 5 },
  { k: 'otmElevacaoTipo', label: 'Tipo da elevação', t: 'um', op: OTM_ELEVACOES },
  { k: 'otmDesvioMaximo', label: 'Desvio máximo (mm)', t: 'num', min: 0, max: 100000, hint: '0 = sem limite' },
  { k: 'otmSuporteEstilo', label: 'Estilo do suporte', t: 'um', op: OTM_ESTILOS, hint: 'Só quando o arquivo já tem suporte: a página nunca liga o suporte.' },
  { k: 'otmMaterialPreferido', label: 'Material preferido', t: 'texto', hint: 'Aparece primeiro na escolha do material.' },
  { k: 'otmDesvioParedes', label: 'Desviar das paredes nos deslocamentos', t: 'sim' },
];
/* A tabela de suporte por material: vazia, a página não mexe no suporte daquele material ("suporte não ajustado"). Mesmos limites do motor. */
const OTM_MATERIAIS_SUPORTE = ['PLA', 'PETG'];
const OTM_CAMPOS_SUPORTE = [['TopoZ', 'Distância Z em cima (mm)', 'num', 0, 5], ['FundoZ', 'Distância Z embaixo (mm)', 'num', 0, 5],
  ['FolgaXY', 'Folga para os lados, XY (mm)', 'num', 0, 10], ['InterfaceTopo', 'Camadas de interface em cima', 'int', 0, 10],
  ['InterfaceFundo', 'Camadas de interface embaixo', 'int', -1, 10, '-1 = igual a em cima'], ['EspacoInterface', 'Espaço da interface (mm)', 'num', 0, 10]];
const otmCamposSuporte = mat => OTM_CAMPOS_SUPORTE.map(([s, label, t, min, max, hint]) => ({ k: 'otmSuporte' + mat + s, label, t, min, max, hint, vazio: true }));
const otmTodosCampos = () => OTM_CAMPOS_REGRAS.concat(...OTM_MATERIAIS_SUPORTE.map(otmCamposSuporte));

/* ---------- Ajudantes ---------- */
const otmNumBR = v => { const s = String(v ?? ''); return /^-?\d+(\.\d+)?%?$/.test(s) ? s.replace('.', ',') : s; };
const otmMm = v => nf(v, 1) + ' mm';
const otmPlural = (n, um, varios) => nf(n) + ' ' + (num(n) === 1 ? um : varios);
const otmTexto = (v, max = 300) => { const s = typeof v === 'string' ? v : v == null ? '' : String(v); return s.length > max ? s.slice(0, max) + '…' : s; };
const otmLista = v => (Array.isArray(v) ? v : []);
/* Celular de verdade (tela de toque e pequena): vale para o limite do arquivo e para o limite do modelo no motor. */
function otmEhCelular() {
  try { return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 820; } catch (e) { return false; }
}
const otmEhToque = () => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } };
/* As regras que vão para o motor: as chaves otm* da Configuração (os perfis ensinados vão à parte). */
function otmRegras() {
  const r = {};
  Object.keys(S.config).forEach(k => { if (/^otm/.test(k) && !/^otmPerfil/.test(k)) r[k] = S.config[k]; });
  return r;
}
const otmMaquinasEnsinadas = () => OTM_MAQUINAS.filter(m => String(S.config['otmPerfil' + m] || ''));
/* O que impede de otimizar este arquivo antes de chamar o motor: '' (nada), um texto ou { fatiado: true } (vai para a aba Comparar). */
function otmProblemaDoArquivo(arq, celular = otmEhCelular()) {
  if (!arq) return 'Nenhum arquivo foi escolhido.';
  const nome = String(arq.name || ''), tam = Number(arq.size) || 0;
  if (/\.gcode\.3mf$/i.test(nome)) return { fatiado: true };
  if (!/\.3mf$/i.test(nome)) return 'Escolha o projeto salvo pelo Bambu Studio (arquivo .3mf).';
  if (!(tam > 0)) return 'O arquivo está vazio.';
  if (celular && tam > OTM_LIMITE_ARQUIVO.celular) {
    return 'Este arquivo tem ' + otmMB(tam) + ': pesado demais para otimizar no celular (até ' + otmMB(OTM_LIMITE_ARQUIVO.celular) + '). Use o computador.';
  }
  if (tam > OTM_LIMITE_ARQUIVO.computador) {
    return 'Este arquivo tem ' + otmMB(tam) + ', mais do que a página otimiza (até ' + otmMB(OTM_LIMITE_ARQUIVO.computador) + '). ' +
      'Tire fotos e vídeos de dentro do projeto no Bambu Studio ou divida em arquivos menores.';
  }
  return '';
}
const otmMB = n => nf(n / OTM_MB, n >= 10 * OTM_MB ? 0 : 1) + ' MB';
/* O aviso de arquivo pesado (a página segue): '' quando não precisa. */
function otmAvisoDoArquivo(arq, celular = otmEhCelular()) {
  const tam = Number(arq && arq.size) || 0;
  if (celular && tam > OTM_AVISO_ARQUIVO.celular) return 'Arquivo de ' + otmMB(tam) + ': no celular pode demorar e pesar. Se a página travar, use o computador.';
  if (!celular && tam > OTM_AVISO_ARQUIVO.computador) return 'Arquivo de ' + otmMB(tam) + ': as cópias passam de 50 MB e não dá para guardar no produto; só baixar.';
  return '';
}

/* ---------- Motor ---------- */
function otmClienteAtual() {
  if (!otmCliente && typeof otmCriarCliente === 'function') {
    otmCliente = otmCriarCliente(() => new Worker('js/otimizador-worker.js?v=' + VERSAO), { tempoLimite: otmEhCelular() ? 300000 : 180000 });
  }
  return otmCliente;
}
/* Os perfis ensinados (Ajustes → Ensinar), lidos do bucket "arquivos" pelo caminho guardado na Configuração; ficam guardados aqui até o
   caminho mudar (ensinar de novo, aqui ou no outro aparelho). Sem perfil, a cópia sai do jeito que o motor permite e diz o que falta. */
async function otmCarregarEnsinados() {
  const r = { ensinados: {}, materiais: [], avisos: [] };
  for (const m of OTM_MAQUINAS) {
    if (!String(S.config['otmPerfil' + m] || '')) { otmEnsinadosCache[m] = null; continue; }
    const c = await otmLerPerfil(m);
    if (!c) {
      r.avisos.push('Não consegui ler o perfil ensinado da ' + OTM_MAQ[m].rotulo + ' agora: a cópia ' + OTM_MAQ[m].rotulo + ' sai como se a máquina não tivesse sido ensinada. ' +
        (DEMO ? 'No modo demonstração, o perfil ensinado fica só até recarregar a página.' : 'Ensine de novo em Ajustes se continuar.'));
      continue;
    }
    r.ensinados[m] = c.json;
    c.nomes.forEach(n => { if (!r.materiais.includes(n)) r.materiais.push(n); });
  }
  const pref = String(S.config.otmMaterialPreferido || '');
  r.materiais.sort((a, b) => (b === pref) - (a === pref) || a.localeCompare(b, 'pt-BR'));
  return r;
}
/* O caminho de um perfil ensinado no bucket: só um arquivo direto na pasta otimizador/ (como o enviarArquivo monta), sem ../ nem subpasta.
   Vale para ler e para apagar o perfil de antes, porque o caminho vem da Configuração (o outro aparelho, um backup). */
const OTM_CAMINHO_PERFIL = /^otimizador\/(?!\.+$)[A-Za-z0-9._-]{1,160}$/;
/* O perfil ensinado de uma máquina: { path, json, nomes, processos } (guardado aqui até o caminho mudar) ou null (sem perfil, caminho fora da
   pasta otimizador/ ou arquivo que não deu para ler). Na nuvem vem pela URL assinada (DB.urlDownload); na demonstração, do banco do navegador. */
async function otmLerPerfil(m) {
  const path = String(S.config['otmPerfil' + m] || ''), c0 = otmEnsinadosCache[m];
  if (!path) return null;
  if (c0 && c0.path === path) return c0;
  try {
    if (!OTM_CAMINHO_PERFIL.test(path)) return null;
    const blob = await DB.lerArquivo(path);
    if (!blob || !(blob.size > 0) || blob.size > 8 * OTM_MB) return null;
    const json = await blob.text();
    const c = { path, json, nomes: otmNomesDoPerfil(json), processos: otmProcessosDoPerfil(json) };
    if (String(S.config['otmPerfil' + m] || '') === path) otmEnsinadosCache[m] = c;
    return c;
  } catch (e) { return null; }
}
/* Os nomes dos filamentos de um perfil ensinado (para escolher o material na hora); o motor confere o perfil inteiro. */
function otmNomesDoPerfil(json) {
  try {
    const p = JSON.parse(json);
    return otmLista(p && p.filamentos).map(f => (f && typeof f.nome === 'string' ? f.nome.trim() : '')).filter(n => n && n.length <= 80).slice(0, 30);
  } catch (e) { return []; }
}
const otmProcessosDoPerfil = json => {
  try { return otmLista(JSON.parse(json).processos).map(p => (p && typeof p.nome === 'string' ? p.nome.trim() : '')).filter(n => n && n.length <= 80).slice(0, 30); } catch (e) { return []; }
};
function otmEscolhasParaMotor() {
  const e = otmAtual.escolhas, r = { nome: otmAtual.arquivo ? String(otmAtual.arquivo.name || '') : '', quando: otmAtual.quando || new Date(),
    celular: otmEhCelular(), respostas: Object.assign({}, e.respostas) };
  if (e.camada) r.camada = e.camada;
  if (e.material) r.material = e.material;
  if (e.aplicarEmObjetos.length) r.aplicarEmObjetos = e.aplicarEmObjetos.slice();
  if (e.manterPrimeiraCamada) r.manterPrimeiraCamada = true;
  if (e.girar === false) r.girar = false;
  if (e.manterSuporte) r.manterSuporte = true;
  return r;
}

/* ---------- Fluxo ---------- */
/* Começa a otimização de um arquivo (o botão, arrastar e soltar ou o Modelo 3D de um produto). origem: { tipo: 'arquivo' | 'produto', produtoId } */
async function otmComecar(arquivo, origem) {
  const problema = otmProblemaDoArquivo(arquivo);
  if (problema && problema.fatiado) {
    otmParar();
    otmAtual = Object.assign(otmNovo(), { fase: 'fatiado', arquivo, origem: origem || { tipo: 'arquivo' } });
    otmFatiado = arquivo;
    otmRedesenhar(true);
    return;
  }
  if (problema) { toast(problema, 'bad'); return; }
  const cli = otmClienteAtual();
  otmParar();
  otmAtual = Object.assign(otmNovo(), { fase: 'lendo', arquivo, origem: origem || { tipo: 'arquivo' }, quando: new Date(), etapa: 'lendo', fracao: 0.02, trabalhando: true });
  const seq = otmSeq;
  if (!cli) { otmTerminou(seq, { ok: false, erro: 'Este navegador não consegue otimizar arquivos aqui. Atualize o navegador ou use o computador.' }); return; }
  otmRedesenhar(true);
  const pesado = otmAvisoDoArquivo(arquivo);
  if (pesado) toast(pesado, 'warn');
  const E = await otmCarregarEnsinados();
  if (seq !== otmSeq) return;
  otmAtual.materiais = E.materiais; otmAtual.avisosPerfis = E.avisos;
  const r = await cli.otimizar(arquivo, otmEscolhasParaMotor(), E.ensinados, otmRegras(), {
    aoProgresso: (etapa, fracao) => { if (seq === otmSeq) otmProgresso(etapa, fracao); },
    aoAnalise: a => { if (seq === otmSeq && a && a.ok) { otmAtual.analise = a; otmRedesenhar(); } },
  });
  otmTerminou(seq, r);
}
/* Uma escolha mudou: as cópias de agora ficam apagadas (sem Baixar) e são refeitas OTM_ESPERA_ESCOLHA depois da última escolha. */
function otmPedirRefazer() {
  if (!otmAtual.arquivo || !otmAtual.analise) return;
  otmAtual.pendente = true;
  clearTimeout(otmEsperaTimer);
  otmEsperaTimer = setTimeout(otmRefazer, OTM_ESPERA_ESCOLHA);
  otmRedesenhar(true);
}
/* Refaz as duas cópias do mesmo arquivo com as escolhas de agora (cada escolha refaz). Durante um pedido, guarda para o fim (uma vez só). */
async function otmRefazer() {
  clearTimeout(otmEsperaTimer);
  if (!otmAtual.arquivo || !otmAtual.analise) { otmAtual.pendente = false; return; }
  if (otmAtual.trabalhando) { otmAtual.fila = true; otmRedesenhar(); return; }
  const cli = otmClienteAtual();
  if (!cli) { otmAtual.pendente = false; return; }
  Object.assign(otmAtual, { trabalhando: true, pendente: false, fila: false, etapa: 'copiaA1', fracao: 0.55 });
  const seq = otmSeq;
  otmRedesenhar(true);
  const E = await otmCarregarEnsinados();
  if (seq !== otmSeq) return;
  otmAtual.materiais = E.materiais; otmAtual.avisosPerfis = E.avisos;
  const r = await cli.gerar(otmEscolhasParaMotor(), E.ensinados, otmRegras(), { aoProgresso: (etapa, fracao) => { if (seq === otmSeq) otmProgresso(etapa, fracao); } });
  otmTerminou(seq, r);
}
/* A resposta do motor. Erros com código: 'fatiado' (vai para a aba Comparar) e 'impressora' (outra impressora: o cartão mostra o motivo), os
   dois com a análise junto; 'cancelado' (foi a pessoa); 'tempo', 'modelo' e os outros mostram o erro com "Tentar de novo". */
function otmTerminou(seq, r) {
  if (seq !== otmSeq) return;
  const A = otmAtual;
  A.trabalhando = false;
  r = r && typeof r === 'object' ? r : { ok: false };
  if (r.analise && r.analise.ok) A.analise = r.analise;
  if (r.ok || r.codigo === 'impressora') {
    if (Array.isArray(r.copias) && r.copias.length) { A.copias = r.copias.filter(c => c && typeof c === 'object'); A.velhas = false; }
    A.avisos = otmLista(r.avisos).filter(x => typeof x === 'string');
    A.fase = A.analise ? 'pronto' : 'erro';
    if (!A.analise) A.erro = otmTexto(r.erro || 'Não consegui ler este arquivo agora. Tente de novo.');
  } else if (r.codigo === 'fatiado' || (A.analise && A.analise.tipo === 'fatiado')) {
    A.fase = 'fatiado'; A.fila = false; A.pendente = false; otmFatiado = A.arquivo;
  } else if (r.codigo === 'cancelado') {
    A.fila = false;
    if (A.fase === 'lendo') A.fase = 'cancelado'; else if (A.copias.length) A.velhas = true;
  } else {
    const erro = otmTexto(r.erro || 'Não consegui otimizar este arquivo agora. Tente de novo.');
    A.fila = false;
    if (A.fase === 'pronto' && A.copias.length) { A.velhas = true; toast(erro, 'bad'); } else { A.fase = 'erro'; A.erro = erro; }
  }
  otmRedesenhar();
  if (A.fila && A.fase === 'pronto') otmRefazer();
  else if (A.fase === 'pronto') otmPesoAtualizar();   // o filamento e o tempo do original e das cópias (estimativa; o exato pelo programa no PC)
}
/* Para o que estiver no motor (outro arquivo, Cancelar): a resposta que ainda vier é ignorada. */
function otmParar() {
  otmSeq++;
  clearTimeout(otmEsperaTimer);
  if (otmCliente && otmCliente.ocupado()) otmCliente.cancelar();
}
function otmCancelar() {
  const A = otmAtual;
  if (A.fase === 'baixando') { otmSeq++; otmAtual = otmNovo(); otmRedesenhar(true); toast('Otimização cancelada.'); return; }
  if (!A.trabalhando && !A.pendente) return;
  otmSeq++;
  clearTimeout(otmEsperaTimer);
  if (otmCliente && A.trabalhando) otmCliente.cancelar();
  A.trabalhando = false; A.pendente = false; A.fila = false;
  if (A.fase === 'lendo') A.fase = 'cancelado'; else if (A.copias.length) A.velhas = true;
  otmRedesenhar(true);
  toast('Otimização cancelada.');
}
function otmDeNovo() { if (otmAtual.arquivo) otmComecar(otmAtual.arquivo, otmAtual.origem); }
function otmProgresso(etapa, fracao) {
  otmAtual.etapa = String(etapa || '');
  otmAtual.fracao = Math.max(0, Math.min(1, Number(fracao) || 0));
  const el = document.getElementById('otm-trabalho');
  if (!el) return;
  const t = el.querySelector('.otm-etapa'), barra = el.querySelector('.otm-barra'), i = barra && barra.querySelector('i');
  const p = Math.round(otmAtual.fracao * 100);
  if (t) t.textContent = (OTM_ETAPAS[otmAtual.etapa] || 'Trabalhando no arquivo') + '…';
  if (barra) barra.setAttribute('aria-valuenow', String(p));
  if (i) i.style.width = Math.max(3, p) + '%';
}
/* Redesenha a página, se ela estiver aberta (agora: sem esperar; senão como o que chega do outro aparelho). Com uma janela aberta, espera ela fechar. */
function otmRedesenhar(agora) {
  if (paginaAtual() !== 'otimizador' || !$('#main')) return;
  if ($('#modal.open')) { renderPendente = true; return; }
  // quem está escrevendo num campo da aba Ajustes não perde o foco: o redesenho espera (pedirRender espera o campo perder o foco)
  const ae = document.activeElement;
  const escrevendo = !!(ae && ae.closest && ae.closest('#main form') && (/^(SELECT|TEXTAREA)$/.test(ae.tagName) || (ae.tagName === 'INPUT' && ae.type !== 'checkbox' && ae.type !== 'file')));
  if (agora && !escrevendo) render(); else pedirRender();
}

/* ---------- Entradas: botão, arrastar e soltar, Modelo 3D de um produto ---------- */
function otmEscolherArquivo() { const i = $('#otm-arquivo'); if (i) { i.value = ''; i.click(); } }
function otmArquivoEscolhido(input) {
  const f = input && input.files && input.files[0];
  if (f) otmComecar(f, { tipo: 'arquivo' });
}
/* Arrastar e soltar no computador: em qualquer lugar da página (soltar fora da caixa não pode abrir o arquivo no navegador e tirar a pessoa do
   sistema). Cada aba recebe a lista dos arquivos soltos em OTM_SOLTAR: a Otimizar usa o primeiro; a Ajustes ensina as máquinas (os dois
   projetos de ensinar de uma vez); a Comparar põe os arquivos fatiados nos dois lugares (dois de uma vez, ou um no lugar vazio). */
const OTM_SOLTAR = {
  otimizar: fs => {
    if (fs.length > 1) toast('Um arquivo por vez: usei o primeiro (' + otmTexto(fs[0].name, 60) + ').', 'warn');
    otmComecar(fs[0], { tipo: 'arquivo' });
  },
  ajustes: fs => otmEnsinarArquivos(fs),
  comparar: fs => {
    if (fs.length > 2) toast('Dois arquivos por vez: usei os dois primeiros.', 'warn');
    if (fs.length >= 2) { otmCompLer(0, fs[0]); otmCompLer(1, fs[1]); } else otmCompLer(otmComp[0] ? 1 : 0, fs[0]);   // os dois cheios: troca o 2º
  },
};
const otmTemArquivos = e => { try { return !!(e.dataTransfer && [...e.dataTransfer.types].includes('Files')); } catch (x) { return false; } };
function otmMarcarSobre(sim) { const z = $('#otm-entrada') || $('#otm-maquinas') || $('#otm-comparar'); if (z) z.classList.toggle('sobre', !!sim); }
// uma janela com a área "Solte o arquivo da peça aqui" aberta por cima (o produto do "Usar no produto"): o soltar é dela (views-cadastros.js)
const otmJanelaSolta = () => typeof cadZonaSolta === 'function' && !!cadZonaSolta();
document.addEventListener('dragover', e => {
  if (paginaAtual() !== 'otimizador' || !otmTemArquivos(e) || otmJanelaSolta()) return;
  e.preventDefault();
  try { e.dataTransfer.dropEffect = $('#modal.open') ? 'none' : 'copy'; } catch (x) { /* sem efeito */ }
  otmMarcarSobre(true);
});
document.addEventListener('dragleave', e => { if (paginaAtual() === 'otimizador' && !e.relatedTarget) otmMarcarSobre(false); });
document.addEventListener('drop', e => {
  if (paginaAtual() !== 'otimizador' || !otmTemArquivos(e) || otmJanelaSolta()) return;
  e.preventDefault();
  otmMarcarSobre(false);
  if ($('#modal.open')) return;
  const fs = [...(e.dataTransfer.files || [])];
  if (!fs.length) return;
  const fazer = OTM_SOLTAR[otmAba];
  if (fazer) fazer(fs);
  else { otmTrocarAba('otimizar'); OTM_SOLTAR.otimizar(fs); }
});
/* Produtos com Modelo 3D em .3mf (o arquivo guardado no cadastro do produto). */
const otmProdutosComModelo = () => (S.produtos || []).filter(p => p && p.arquivo && p.arquivo.path && /\.3mf$/i.test(String(p.arquivo.nome || p.arquivo.path)))
  .sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' }));
function otmEscolherProduto() {
  const lista = otmProdutosComModelo();
  if (!lista.length) {
    abrirModal(`<p>Nenhum produto tem um Modelo 3D em .3mf guardado.</p><p class="hint">No cadastro do produto, escolha o projeto do Bambu Studio em "Modelo 3D". Ou escolha o arquivo direto neste aparelho.</p>
      <div class="actions"><button type="button" class="btn ghost" onclick="fecharModal()">Fechar</button></div>`, { title: 'Usar o Modelo 3D de um produto' });
    return;
  }
  const linhas = lista.map(p => `<li class="otm-prod" data-busca="${esc(otmNorm(p.nome + ' ' + (p.arquivo.nome || '')))}"><div><b>${esc(p.nome || 'Produto')}</b>
      <small>${esc(p.arquivo.nome || 'modelo.3mf')}${p.arquivo.tamanho ? ' · ' + tamanhoFmt(p.arquivo.tamanho) : ''}</small></div>
      <button type="button" class="btn sm" data-id="${esc(p.id)}" onclick="otmUsarProduto(this.dataset.id)">Usar</button></li>`).join('');
  abrirModal(`${lista.length > 6 ? `<div class="otm-filtro"><label for="otmBuscaProd">Buscar produto</label><input id="otmBuscaProd" type="search" autocomplete="off" oninput="otmFiltrarProdutos(this.value)"></div>` : ''}
    <ul class="lista otm-prods">${linhas}</ul><p class="hint">O arquivo do produto não muda: a página lê uma cópia dele.</p>`, { title: 'Usar o Modelo 3D de um produto' });
}
const otmNorm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function otmFiltrarProdutos(txt) {
  const termo = otmNorm(txt).split(/\s+/).filter(Boolean);
  $$('#modal .otm-prod').forEach(li => { li.hidden = !termo.every(t => (li.dataset.busca || '').includes(t)); });
}
/* Lê o Modelo 3D do produto (pela URL assinada do Storage; na demonstração, do banco do navegador) e começa a otimização. */
async function otmUsarProduto(id) {
  if ($('#modal.open')) fecharModal();
  const p = byId('produtos', id);
  if (!p || !p.arquivo || !p.arquivo.path) { toast('Este produto não tem Modelo 3D guardado.', 'bad'); return; }
  const nome = String(p.arquivo.nome || 'modelo.3mf');
  if (!/\.3mf$/i.test(nome)) { toast('O Modelo 3D deste produto não é um .3mf do Bambu Studio.', 'bad'); return; }
  const antes = otmProblemaDoArquivo({ name: nome, size: num(p.arquivo.tamanho) || 1 });
  if (antes && !antes.fatiado) { toast(antes, 'bad'); return; }
  otmParar();
  otmAtual = Object.assign(otmNovo(), { fase: 'baixando', origem: { tipo: 'produto', produtoId: id, nome: String(p.nome || '') }, etapa: 'baixando', fracao: 0.05 });
  const seq = otmSeq;
  otmAba = 'otimizar';
  otmRedesenhar(true);
  let blob = null;
  try { blob = await DB.lerArquivo(p.arquivo.path, nome); } catch (e) { blob = null; }
  if (seq !== otmSeq) return;
  if (!blob || !(blob.size > 0)) {
    otmAtual = Object.assign(otmNovo(), { fase: 'erro', origem: otmAtual.origem,
      erro: DEMO ? 'O Modelo 3D deste produto não está neste navegador (no modo demonstração o arquivo só fica até recarregar a página).'
        : 'Não consegui ler o Modelo 3D deste produto agora. Confira a internet e tente de novo.' });
    otmRedesenhar(true);
    return;
  }
  const arquivo = typeof File === 'function' ? new File([blob], nome, { type: blob.type || 'application/octet-stream' }) : Object.assign(blob, { name: nome });
  otmComecar(arquivo, { tipo: 'produto', produtoId: id, nome: String(p.nome || '') });
}
/* Produtos → "Otimizar" (e outras telas): abre a página já com o Modelo 3D do produto. */
function otmAbrirComProduto(id) {
  otmProdutoId = String(id || '');
  otmAba = 'otimizar';
  if (paginaAtual() === 'otimizador') { history.replaceState(null, '', '#otimizador?aba=otimizar'); render(); } else location.hash = 'otimizador?aba=otimizar';
}

/* ---------- Escolhas deste arquivo (cada uma refaz as duas cópias) ---------- */
function otmEscolherCamada(v) { otmAtual.escolhas.camada = ['0.28', '0.24', '0.20', 'arquivo'].includes(v) ? v : ''; otmPedirRefazer(); }
function otmEscolherMaterial(i) {
  const n = i === '' || i == null ? '' : otmAtual.materiais[Number(i)];
  otmAtual.escolhas.material = typeof n === 'string' ? n : '';
  otmPedirRefazer();
}
function otmEscolherGiro(sim) { otmAtual.escolhas.girar = !!sim; otmPedirRefazer(); }
function otmEscolherSuporte(sim) { otmAtual.escolhas.manterSuporte = !!sim; otmPedirRefazer(); }
function otmEscolherPrimeira(sim) { otmAtual.escolhas.manterPrimeiraCamada = !!sim; otmPedirRefazer(); }
function otmEscolherObjeto(i, sim) {
  const o = otmOfertas().filter(x => x.id === 'aplicarEmObjetos')[Number(i)];
  if (!o) return;
  const l = otmAtual.escolhas.aplicarEmObjetos.filter(x => x !== o.objeto);
  if (sim) l.push(o.objeto);
  otmAtual.escolhas.aplicarEmObjetos = l;
  otmPedirRefazer();
}
/* Resposta a uma pergunta do motor (data-m: a cópia, data-p: a pergunta, data-o: a opção). Confere o id: a tela pode ter mudado. */
function otmResponder(el) {
  const c = otmAtual.copias.find(x => x.maquina === el.dataset.m), q = c && otmLista(c.perguntas)[Number(el.dataset.p)];
  const op = q && otmLista(q.opcoes)[Number(el.dataset.o)];
  if (!q || !op || String(q.id) !== el.dataset.id) { otmRedesenhar(true); toast('A pergunta mudou. Confira e responda de novo.', 'warn'); return; }
  otmAtual.escolhas.respostas[String(q.id)] = op.valor;
  otmPedirRefazer();
}
/* "Gerar esta cópia": desfaz o "Não gerar" respondido para a máquina. */
function otmGerarDeNovo(m) {
  const r = otmAtual.escolhas.respostas;
  Object.keys(r).forEach(k => { if (r[k] === 'naoGerar' && k.split('-').includes(m)) delete r[k]; });
  otmPedirRefazer();
}
/* As ofertas do motor, sem repetir (as duas cópias trazem as mesmas): { id: 'camada', valor }, { id: 'aplicarEmObjetos', objeto }, { id: 'manterPrimeiraCamada' } */
function otmOfertas() {
  const vistas = new Set(), r = [];
  const todas = [].concat(otmAtual.analise ? otmLista(otmAtual.analise.ofertas) : [], ...otmAtual.copias.map(c => otmLista(c.ofertas)));
  for (const o of todas) {
    if (!o || typeof o.id !== 'string') continue;
    const k = o.id + '|' + (o.objeto ?? '') + '|' + (o.valor ?? '');
    if (vistas.has(k)) continue;
    vistas.add(k); r.push(o);
  }
  return r;
}

/* ---------- Baixar ---------- */
function otmBaixar(m) {
  const c = otmAtual.copias.find(x => x.maquina === m);
  if (!c || !c.bytes || !c.bytes.length) { toast('Esta cópia não tem arquivo para baixar.', 'bad'); return; }
  if (otmAtual.velhas || otmAtual.trabalhando || otmAtual.pendente) { toast('Espere as cópias ficarem prontas com as escolhas de agora.', 'warn'); return; }
  const nome = String(c.nome || ('copia-' + m + '.3mf'));
  const url = URL.createObjectURL(new Blob([c.bytes], { type: 'model/3mf' }));
  const a = document.createElement('a');
  a.href = url; a.download = nome; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('Cópia ' + OTM_MAQ[m].rotulo + ' baixada: ' + nome);
}

/* ---------- Abas ---------- */
const otmAbaValida = a => OTM_ABAS.some(([k]) => k === a);
function otmAbaDoEndereco() { const m = /[?&]aba=([a-z]+)/.exec(location.hash); return m && otmAbaValida(m[1]) ? m[1] : ''; }
/* A aba no endereço (#otimizador?aba=...), sem entrar no histórico: recarregar a página abre a mesma aba. */
function otmEnderecoDaAba() {
  if (paginaAtual() !== 'otimizador') return;
  const h = '#otimizador?aba=' + otmAba;
  if (location.hash !== h) { try { history.replaceState(null, '', h); } catch (e) { /* endereço fica como está */ } }
}
function otmTrocarAba(aba) {
  otmAba = otmAbaValida(aba) ? aba : 'otimizar';
  otmEnderecoDaAba();
  render();
  const b = $(`[data-otm-aba="${otmAba}"]`);
  if (b) b.focus({ preventScroll: true });
}

/* ---------- Tela ---------- */
VIEWS.otimizador = function () {
  const doEndereco = otmAbaDoEndereco();
  if (doEndereco) otmAba = doEndereco;
  const abas = `<div class="tabs otm-abas" role="group" aria-label="Partes do otimizador">${OTM_ABAS.map(([k, r]) =>
    `<button type="button" class="${k === otmAba ? 'on' : ''}" aria-pressed="${k === otmAba}" data-otm-aba="${k}" onclick="otmTrocarAba('${k}')">${r}</button>`).join('')}</div>`;
  const corpo = otmAba === 'comparar' ? otmTelaComparar() : otmAba === 'ajustes' ? otmTelaAjustes() : otmTelaOtimizar();
  return head('Otimizador de arquivos', 'Duas cópias do projeto do Bambu Studio: uma para a A1 e outra para a A1 mini, bico 0,4') + abas + corpo;
};
VIEWS.otimizador.depois = function () {
  otmEnderecoDaAba();
  if (otmProdutoId) { const id = otmProdutoId; otmProdutoId = ''; otmUsarProduto(id); }
  if (otmAba === 'ajustes') otmPedirPerfisDaTela();
};

/* A aba Otimizar */
function otmTelaOtimizar() {
  const A = otmAtual;
  let h = otmEntradaHTML();
  if (A.fase === 'baixando' || A.trabalhando || A.pendente) h += otmTrabalhoHTML();
  if (A.fase === 'fatiado') {
    h += `<div class="panel otm-aviso" id="otm-fatiado"><h2>Este arquivo já está fatiado</h2>
      <p>${esc(otmTexto(A.arquivo && A.arquivo.name, 120))} é um arquivo fatiado (.gcode.3mf). A página otimiza o projeto de antes de fatiar.</p>
      <p class="hint">Para otimizar, envie o projeto (.3mf) salvo pelo Bambu Studio. O arquivo fatiado serve para comparar o tempo e o filamento.</p>
      <div class="inline"><button type="button" class="btn" onclick="otmEscolherArquivo()">Escolher o projeto .3mf</button>
        <button type="button" class="btn ghost" id="otm-para-comparar" onclick="otmFatiadoParaComparar()">Comparar este arquivo</button></div></div>`;
  }
  if (A.fase === 'erro') {
    h += `<div class="panel otm-aviso otm-ruim" id="otm-erro"><h2>Não deu para otimizar</h2><p>${esc(A.erro)}</p>
      <div class="inline">${A.arquivo ? '<button type="button" class="btn" onclick="otmDeNovo()">Tentar de novo</button>' : ''}<button type="button" class="btn ghost" onclick="otmEscolherArquivo()">Escolher outro arquivo</button></div></div>`;
  }
  if (A.fase === 'cancelado') {
    h += `<div class="panel otm-aviso" id="otm-cancelado"><h2>Otimização cancelada</h2><p>Nada foi gerado. O arquivo continua escolhido.</p>
      <div class="inline"><button type="button" class="btn" onclick="otmDeNovo()">Otimizar de novo</button><button type="button" class="btn ghost" onclick="otmEscolherArquivo()">Escolher outro arquivo</button></div></div>`;
  }
  const a = A.analise;
  if (a && a.ok && a.tipo !== 'fatiado' && A.fase !== 'fatiado') {
    if (!a.suportada) {
      h += `<div class="panel otm-aviso otm-ruim" id="otm-outra"><h2>Impressora fora da lista</h2><p>${esc(otmTexto(a.motivo, 600))}</p></div>`;
    }
    h += otmCartaoHTML(a);
    if (a.suportada) h += otmPlanoHTML(a) + otmPesoHTML() + otmCopiasHTML() + otmGuardarHTML();
  }
  return h;
}

/* A entrada: botão grande, arrastar e soltar (computador) e "Usar o Modelo 3D de um produto". Com um arquivo aberto, fica curta. */
function otmEntradaHTML() {
  const A = otmAtual, cel = otmEhCelular();
  const input = '<input type="file" id="otm-arquivo" accept=".3mf" hidden onchange="otmArquivoEscolhido(this)">';
  const produto = '<button type="button" class="btn ghost" onclick="otmEscolherProduto()">Usar o Modelo 3D de um produto</button>';
  const limite = cel ? 'Até ' + nf(OTM_LIMITE_ARQUIVO.celular / OTM_MB) + ' MB no celular; arquivo maior, use o computador.'
    : 'Até ' + nf(OTM_LIMITE_ARQUIVO.computador / OTM_MB) + ' MB no computador e ' + nf(OTM_LIMITE_ARQUIVO.celular / OTM_MB) + ' MB no celular.';
  if (A.fase === 'vazio') {
    const ensinadas = otmMaquinasEnsinadas(), falta = OTM_MAQUINAS.filter(m => !ensinadas.includes(m));
    const aviso = falta.length
      ? `<div class="otm-falta" id="otm-falta-ensinar"><p>${falta.length === 2 ? 'Nenhuma máquina ensinada ainda.' : 'A ' + OTM_MAQ[falta[0]].rotulo + ' ainda não foi ensinada.'}
          A cópia da mesma máquina do arquivo sai com o perfil que veio nele; ${falta.length === 2 ? 'a outra espera' : 'a cópia ' + OTM_MAQ[falta[0]].rotulo + ' espera'} o ensinar (num arquivo da P2S, ${falta.length === 2 ? 'as duas esperam' : 'ela espera'}).</p>
          <button type="button" class="btn ghost sm" onclick="otmTrocarAba('ajustes')">Ensinar em Ajustes</button></div>` : '';
    return `<div class="panel otm-entrada" id="otm-entrada">
      <div class="otm-caixa">${icone('otimizador')}
        <button type="button" class="btn otm-grande" onclick="otmEscolherArquivo()">Escolher o projeto .3mf</button>
        ${otmEhToque() ? '' : '<p class="otm-arraste">ou arraste o arquivo para cá</p>'}
        ${produto}
        <p class="hint">O original nunca muda: as duas cópias são arquivos novos. ${esc(limite)}</p>
      </div>${input}${aviso}</div>`;
  }
  const arq = A.arquivo, origem = A.origem && A.origem.tipo === 'produto' ? 'Modelo 3D do produto ' + (A.origem.nome || '') : '';
  const nome = arq ? String(arq.name || '') : (A.origem && A.origem.nome) || '';
  return `<div class="panel otm-entrada otm-curta" id="otm-entrada"><div class="otm-arq">
      <div class="otm-arq-nome"><b>${esc(otmTexto(nome, 140) || 'Arquivo')}</b><small>${[arq && arq.size ? tamanhoFmt(arq.size) : '', origem].filter(Boolean).map(x => esc(otmTexto(x, 120))).join(' · ')}</small></div>
      <div class="otm-arq-bts"><button type="button" class="btn ghost" onclick="otmEscolherArquivo()">Trocar o arquivo</button>${produto}</div>
    </div>${input}<p class="hint">O original nunca muda: as duas cópias são arquivos novos.${otmEhToque() ? '' : ' Arraste outro arquivo para cá para trocar.'}</p></div>`;
}
function otmTrabalhoHTML() {
  const A = otmAtual, p = A.pendente && !A.trabalhando ? 50 : Math.round(A.fracao * 100), refazendo = A.fase === 'pronto';
  return `<div class="panel otm-trabalho" id="otm-trabalho" role="status" aria-live="polite">
    <div class="otm-trab-topo"><b class="otm-etapa">${esc(OTM_ETAPAS[A.etapa] || 'Trabalhando no arquivo')}…</b><button type="button" class="btn ghost" onclick="otmCancelar()">Cancelar</button></div>
    <div class="meter otm-barra" role="progressbar" aria-label="Andamento" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${Math.max(3, p)}%"></i></div>
    <p class="hint">${refazendo ? 'Refazendo as duas cópias com as escolhas de agora.' : 'O arquivo é lido aqui mesmo, neste aparelho: nada é enviado para fora.'}${A.fila ? ' Mais uma escolha chegou: as cópias são refeitas de novo no fim.' : ''}</p></div>`;
}

/* O cartão "O que tem no arquivo" */
function otmCartaoHTML(a) {
  const c = a.cartao && typeof a.cartao === 'object' ? a.cartao : {};
  const imp = c.impressora || {}, pr = c.processo || {}, arq = c.arquivo || {}, mod = c.modelo || {};
  const mesa = imp.mesa && imp.mesa.largura ? `${nf(imp.mesa.largura)} × ${nf(imp.mesa.profundidade)} × ${nf(imp.mesa.altura)} mm` : '';
  const pecas = num(c.totalPecas), placas = num(c.nPlacas) || otmLista(c.placas).length;
  const resumo = [imp.nome || imp.modelo, imp.bico ? 'bico ' + otmNumBR(imp.bico) + ' mm' : '', pr.nome, otmPlural(pecas, 'peça', 'peças') + ' em ' + otmPlural(placas, 'placa', 'placas'),
    arq.versao ? 'Bambu Studio ' + arq.versao : ''].filter(Boolean).map(x => esc(otmTexto(x, 120))).join(' · ');
  const linhas = [];
  const linha = (rot, html) => { if (html) linhas.push(`<dt>${rot}</dt><dd>${html}</dd>`); };
  const lista = (itens, max = 12) => {
    const l = otmLista(itens);
    return l.length ? `<ul class="otm-lista">${l.slice(0, max).join('')}${l.length > max ? `<li class="muted">e mais ${nf(l.length - max)}</li>` : ''}</ul>` : '';
  };
  const chaves = (o, max = 8) => { const ks = Object.keys(o || {}); return ks.slice(0, max).map(k => esc(otmTexto(k, 60)) + ' ' + esc(otmTexto(otmNumBR(o[k]), 40))).join('; ') + (ks.length > max ? '…' : ''); };
  if (mod.titulo || mod.designer) linha('Modelo', esc(otmTexto(mod.titulo, 160)) + (mod.designer ? ' <span class="muted">· ' + esc(otmTexto(mod.designer, 80)) + '</span>' : ''));
  linha('Impressora', esc(otmTexto(imp.nome || imp.modelo || 'não informada', 120)) + (mesa ? ' <span class="muted">· mesa ' + esc(mesa) + '</span>' : '') +
    (imp.usuario ? ' <span class="muted">· perfil do usuário (de ' + esc(otmTexto(imp.pai, 80)) + ')</span>' : '') +
    (otmLista(imp.ajustesAutor).length ? '<br><span class="muted">Ajustes do autor: ' + esc(otmTexto(otmLista(imp.ajustesAutor).join(', '), 300)) + '</span>' : ''));
  linha('Bico', imp.bico ? esc(otmNumBR(imp.bico)) + ' mm' : 'não informado');
  linha('Processo', esc(otmTexto(pr.nome || 'não informado', 120)) + (pr.usuario ? ' <span class="muted">· do usuário (de ' + esc(otmTexto(pr.pai, 80)) + ')</span>' : '') +
    `<br><span class="muted">Camada ${esc(otmNumBR(pr.camada))} mm · primeira ${esc(otmNumBR(pr.primeiraCamada))} mm · ${esc(otmNumBR(pr.paredes))} paredes · ` +
    `preenchimento ${esc(otmNumBR(pr.preenchimento))} ${esc(otmTexto(pr.padrao, 30))} · ${esc(otmNumBR(pr.camadasCima))} em cima e ${esc(otmNumBR(pr.camadasBaixo))} embaixo · ` +
    `Z-hop ${esc(otmNumBR(pr.zhop))} mm${pr.zhopTipo ? ' (' + esc(otmTexto(pr.zhopTipo, 30)) + ')' : ''} · desviar das paredes: ${pr.desvioParedes === '1' ? 'sim' : 'não'}${pr.modoVaso ? ' · modo vaso ligado' : ''}</span>` +
    (otmLista(pr.ajustesAutor).length ? '<br><span class="muted">Ajustes do autor: ' + esc(otmTexto(otmLista(pr.ajustesAutor).join(', '), 300)) + '</span>' : ''));
  linha('Materiais', lista(otmLista(c.materiais).map(m => `<li>${cor(m.cor)} <b>Filamento ${esc(m.posicao)}</b> ${esc(otmTexto(m.nome, 80))}${m.tipo ? ' · ' + esc(otmTexto(m.tipo, 20)) : ''}` +
    `${m.usado ? '' : ' <span class="muted">· não usado</span>'}${otmLista(m.ajustes).length ? ' <span class="muted">· ajustes: ' + esc(otmTexto(m.ajustes.join(', '), 200)) + '</span>' : ''}` +
    `${m.zhop ? ' <span class="muted">· Z-hop próprio ' + esc(otmNumBR(m.zhop.valor)) + ' mm</span>' : ''}</li>`), 16));
  linha('Versão', arq.versao ? 'Bambu Studio ' + esc(otmTexto(arq.versao, 30)) : 'não informada');
  linha('Placas', esc(otmPlural(placas, 'placa', 'placas')) + lista(otmLista(c.placas).map(p => `<li>Placa ${esc(p.indice)}${p.nome ? ' (' + esc(otmTexto(p.nome, 60)) + ')' : ''}: ${esc(otmPlural(p.pecas, 'peça', 'peças'))}` +
    `${p.mesa ? ' <span class="muted">· ' + esc(otmTexto(p.mesa, 40)) + '</span>' : ''}</li>`), 8));
  linha('Peças', esc(otmPlural(pecas, 'peça', 'peças')) + (num(c.foraDasPlacas) ? ` <span class="aviso">· ${esc(otmPlural(c.foraDasPlacas, 'fora das placas (não é impressa)', 'fora das placas (não são impressas)'))}</span>` : ''));
  const maior = c.medidas && Array.isArray(c.medidas.maior) ? c.medidas.maior : null;
  if (maior) linha('Medidas', 'Maior peça: ' + maior.slice(0, 3).map(v => nf(v, 1)).join(' × ') + ' mm');
  linha('Ajustes por objeto', lista(otmLista(c.ajustesPorObjeto).map(o => `<li><b>${esc(otmTexto(o.nome || 'objeto ' + o.id, 80))}</b>: ${chaves(o.ajustes)}</li>`)));
  const SUB = { modifier_part: 'modificador', negative_part: 'parte negativa', support_enforcer: 'reforço de suporte', support_blocker: 'bloqueio de suporte', normal_part: 'peça com ajuste próprio' };
  linha('Modificadores', lista(otmLista(c.partes).map(p => `<li><b>${esc(otmTexto(p.nome || 'parte ' + p.id, 80))}</b> (${esc(SUB[p.subtipo] || otmTexto(p.subtipo, 30))}, em ${esc(otmTexto(p.nomeObjeto, 60))})` +
    `${Object.keys(p.ajustes || {}).length ? ': ' + chaves(p.ajustes) : ''}</li>`)));
  linha('Faixas de altura', lista(otmLista(c.faixasAltura).map(f => `<li><b>${esc(otmTexto(f.nome, 80))}</b>: de ${esc(otmNumBR(f.min))} a ${esc(otmNumBR(f.max))} mm${Object.keys(f.ajustes || {}).length ? ' · ' + chaves(f.ajustes) : ''}</li>`)));
  linha('Camada variável', lista(otmLista(c.camadaVariavel).map(v => `<li><b>${esc(otmTexto(v.nome, 80))}</b>: primeira altura ${esc(otmNumBR(v.primeira))} mm</li>`)));
  const fz = c.fuzzy || {};
  linha('Fuzzy skin', esc(fz.global && fz.global !== 'none' ? otmTexto(fz.global, 40) : 'desligado no projeto') +
    (otmLista(fz.objetos).length ? ' · nos objetos ' + esc(otmTexto(fz.objetos.map(o => o.nome).join(', '), 200)) : '') + (fz.pintado ? ' · pintado nas peças' : ''));
  const pint = c.pinturas || {}, pintadas = [['cor', 'cor'], ['suporte', 'suporte'], ['costura', 'costura'], ['fuzzy', 'fuzzy skin']].filter(([k]) => pint[k]).map(([, r]) => r);
  if (pintadas.length) linha('Pinturas', 'Nas peças: ' + esc(pintadas.join(', ')) + ' (ficam como estão)');
  linha('Z-hop do filamento', lista(otmLista(c.zhopFilamento).map(z => `<li>Filamento ${esc(z.posicao)}: ${esc(otmNumBR(z.valor))} mm${z.tipo ? ' (' + esc(otmTexto(z.tipo, 30)) + ')' : ''}</li>`)));
  const sup = c.suporte || {};
  linha('Suporte', sup.ligado ? 'Ligado · ' + esc(otmTexto(sup.tipo, 30)) + (sup.estilo ? ', ' + esc(otmTexto(sup.estilo, 30)) : '') + (sup.global ? '' : ' (só em objetos)') : 'Desligado');
  if (c.torre) linha('Torre de purga', c.torre.ligada ? 'Ligada' : 'Desligada');
  if (c.mesaProjeto) linha('Mesa', esc(otmTexto(c.mesaProjeto, 40)));
  if (c.brim && c.brim.tipo) linha('Brim', esc(otmTexto(c.brim.tipo, 30)) + (c.brim.largura && c.brim.tipo !== 'no_brim' ? ', ' + esc(otmNumBR(c.brim.largura)) + ' mm' : ''));
  linha('Licença do modelo', (mod.licenca ? esc(otmTexto(mod.licenca, 120)) : 'não informada') + ` <span class="aviso">· ${esc(otmTexto(mod.aviso || 'Confira se a licença permite vender a peça.', 200))}</span>`);
  const avisos = otmLista(a.avisos).concat(otmAtual.avisosPerfis || []);
  const aberto = otmCartaoAberto === null ? !otmEhCelular() : otmCartaoAberto;
  // arquivo de uma versão do Bambu Studio mais nova que a do perfil ensinado: o motor diz "Ensine de novo", e o botão leva até lá
  const deNovo = avisos.some(x => /Ensine de novo/.test(String(x)));
  // projeto de uma máquina que só entra como origem (a P2S): as duas cópias saem para a A1 e a A1 mini, com os perfis ensinados das duas
  const origem = a.suportada && OTM_ORIGENS[a.maquina] ? `<div class="otm-falta" id="otm-origem" data-maquina="${esc(a.maquina)}"><p><b>Arquivo da ${esc(OTM_ORIGENS[a.maquina].rotulo)}:</b> ` +
    `as cópias saem para a A1 e a A1 mini.${otmMaquinasEnsinadas().length < 2 ? ' As duas usam o perfil ensinado da máquina: ensine as duas em Ajustes.' : ''}</p></div>` : '';
  return `<div class="panel otm-cartao" id="otm-cartao"><h2>O que tem no arquivo</h2><p class="otm-resumo">${resumo}</p>${origem}
    ${avisos.length ? `<ul class="otm-lista otm-avisos">${avisos.slice(0, 8).map(x => `<li>${esc(otmTexto(x, 400))}</li>`).join('')}</ul>` : ''}
    ${deNovo ? `<div class="inline"><button type="button" class="btn ghost sm" id="otm-ensinar-de-novo" onclick="otmTrocarAba('ajustes')">Ensinar de novo em Ajustes</button></div>` : ''}
    <details class="otm-det"${aberto ? ' open' : ''} ontoggle="otmCartaoAberto = this.open"><summary>Ver tudo o que tem no arquivo</summary><dl class="otm-dl">${linhas.join('')}</dl>
    ${a.sha256 ? `<p class="hint">Código do original (SHA-256): ${esc(String(a.sha256).slice(0, 16))}…</p>` : ''}</details></div>`;
}

/* As escolhas deste arquivo (valem só para ele): camada desta vez, material, giro, suporte do original e as ofertas do motor */
function otmPlanoHTML(a) {
  const e = otmAtual.escolhas, c = a.cartao || {}, pr = c.processo || {}, R = otmRegras();
  const regra = String(num(R.otmCamada) || 0.28);
  const fixas = ['0.28', '0.24', '0.20'].filter(v => Math.abs(Number(v) - Number(regra)) > 1e-9);
  const opcoesCamada = [['', otmNumBR(regra) + ' mm (regra)'], ...fixas.map(v => [v, otmNumBR(v) + ' mm']), ['arquivo', 'A do arquivo' + (pr.camada ? ' (' + otmNumBR(pr.camada) + ' mm)' : '')]];
  const seg = opcoesCamada.map(([v, r]) => `<button type="button" class="${e.camada === v ? 'on' : ''}" aria-pressed="${e.camada === v}" data-v="${v}" onclick="otmEscolherCamada(this.dataset.v)">${esc(r)}</button>`).join('');
  const ofertas = otmOfertas(), ofCamada = ofertas.find(o => o.id === 'camada'), ofObjetos = ofertas.filter(o => o.id === 'aplicarEmObjetos'), ofPrimeira = ofertas.find(o => o.id === 'manterPrimeiraCamada');
  const mats = otmAtual.materiais, pref = String(R.otmMaterialPreferido || '');
  const chips = [`<button type="button" class="otm-chip${!e.material ? ' on' : ''}" aria-pressed="${!e.material}" data-i="" onclick="otmEscolherMaterial(this.dataset.i)">O do arquivo</button>`]
    .concat(mats.map((n, i) => `<button type="button" class="otm-chip${e.material === n ? ' on' : ''}" aria-pressed="${e.material === n}" data-i="${i}" onclick="otmEscolherMaterial(this.dataset.i)">${esc(n)}${n === pref ? ' <small>preferido</small>' : ''}</button>`)).join('');
  const sup = c.suporte && c.suporte.ligado;
  const ck = (marcado, fn, texto, extra = '') => `<label class="check"><input type="checkbox"${marcado ? ' checked' : ''}${extra} onchange="${fn}"> <span>${texto}</span></label>`;
  return `<div class="panel otm-plano" id="otm-plano"><h2>Escolhas deste arquivo <small>cada uma refaz as duas cópias</small></h2>
    <div class="otm-escolha"><div class="otm-rot">Camada desta vez</div><div class="otm-seg" role="group" aria-label="Camada desta vez">${seg}</div>
      ${ofCamada && e.camada !== 'arquivo' ? `<p class="hint aviso">${esc(otmTexto(ofCamada.texto, 300))}</p>` : ''}</div>
    <div class="otm-escolha"><div class="otm-rot">Material</div><div class="otm-chips" role="group" aria-label="Material">${chips}</div>
      <p class="hint">${mats.length ? 'O material escolhido entra nas peças das duas cópias, com as cores do arquivo.' : 'Para usar um material ensinado (como o PETG que você usa), ensine as máquinas em Ajustes.'}</p></div>
    <div class="otm-escolhas">
      ${ck(e.girar !== false, 'otmEscolherGiro(this.checked)', 'Girar sobre a mesa (só em Z) quando a peça não couber')}
      ${sup ? ck(e.manterSuporte, 'otmEscolherSuporte(this.checked)', 'Manter o suporte do original (sem trocar pelo árvore slim)') : ''}
      ${ofObjetos.map((o, i) => ck(e.aplicarEmObjetos.includes(o.objeto), 'otmEscolherObjeto(this.dataset.i, this.checked)', esc(otmTexto(o.texto, 300)), ` data-i="${i}"`)).join('')}
      ${ofPrimeira ? ck(e.manterPrimeiraCamada, 'otmEscolherPrimeira(this.checked)', esc(otmTexto(ofPrimeira.texto, 300))) : ''}
    </div>
    <p class="hint">Regras desta vez: camada ${esc(otmNumBR(regra))} mm, primeira camada ${esc(otmNumBR(R.otmPrimeiraCamada))} mm, ${esc(otmNumBR(R.otmParedes))} paredes,
      ${esc(otmTexto(R.otmPadrao, 20) === 'gyroid' ? 'giroide' : otmTexto(R.otmPadrao, 20))} ${esc(otmNumBR(R.otmPreenchimento))}%, ${esc(otmNumBR(R.otmTopo))} camadas em cima e ${esc(otmNumBR(R.otmBase))} embaixo,
      elevação do bico ${esc(otmNumBR(R.otmElevacao))} mm. As velocidades ficam como no arquivo. As regras ficam em Ajustes.</p></div>`;
}

/* As duas cópias */
const OTM_ESTADOS = { gerada: ['Gerada, sem pendência', 'ok'], naoCabe: ['Não cabe como está', 'bad'], pergunta: ['Falta responder', 'warn'], esperaEnsinar: ['Falta ensinar a máquina', 'warn'],
  semCopia: ['Não gerada', 'mute'], erro: ['Não saiu', 'bad'] };
function otmCopiasHTML() {
  const A = otmAtual;
  const avisos = otmLista(A.avisos);
  if (!A.copias.length) return A.trabalhando ? '' : `<div class="panel">${vazio('As cópias aparecem aqui.')}</div>`;
  const porMaquina = OTM_MAQUINAS.map(m => A.copias.find(c => c.maquina === m)).filter(Boolean);
  return `${avisos.length ? `<div class="panel otm-aviso"><ul class="otm-lista otm-avisos">${avisos.slice(0, 8).map(x => `<li>${esc(otmTexto(x, 400))}</li>`).join('')}</ul></div>` : ''}
    ${A.velhas ? `<div class="panel otm-aviso" id="otm-velhas"><p><b>Estas cópias são das escolhas de antes.</b> As de agora não ficaram prontas.</p>
      <div class="inline"><button type="button" class="btn" onclick="otmRefazer()">Refazer as cópias</button></div></div>` : ''}
    <div class="otm-copias${A.velhas || A.trabalhando || A.pendente ? ' otm-velhas' : ''}">${porMaquina.map(otmCopiaHTML).join('')}</div>`;
}
function otmCopiaHTML(c) {
  const m = c.maquina, M = OTM_MAQ[m] || { rotulo: String(m), mesa: 256 };
  // semPendencia (o antigo "pronta" do motor): cabe, sem pergunta e sem risco que impeça. Nunca quer dizer "pronto para imprimir".
  const semPendencia = c.semPendencia !== undefined ? !!c.semPendencia : !!c.pronta;
  const [rotEstado, tipo] = c.estado === 'gerada' && !semPendencia ? ['Gerada, confira os riscos', 'warn'] : OTM_ESTADOS[c.estado] || ['—', 'mute'];
  const temBytes = !!(c.bytes && c.bytes.length), bloqueado = otmAtual.velhas || otmAtual.trabalhando || otmAtual.pendente;
  const baixar = temBytes ? `<div class="otm-baixar"><button type="button" class="btn${c.estado === 'naoCabe' ? ' ghost' : ''} otm-bt-baixar" data-m="${esc(m)}" onclick="otmBaixar(this.dataset.m)"${bloqueado ? ' disabled' : ''}>` +
    `${c.estado === 'naoCabe' ? 'Baixar para arrumar' : 'Baixar a cópia ' + esc(M.rotulo)}</button><span class="otm-nomearq">${esc(otmTexto(c.nome, 160))}${c.tamanho ? ' · ' + tamanhoFmt(c.tamanho) : ''}</span></div>` : '';
  const esc4 = c.escada && typeof c.escada === 'object' ? c.escada : {};
  const degraus = [['estrutura', 'Estrutura conferida'], ['aberto', 'Aberto no Bambu Studio'], ['fatiado', 'Fatiado'], ['impresso', 'Impresso']];
  const escada = `<ol class="otm-escada" aria-label="Até onde esta cópia foi conferida">${degraus.map(([k, r]) => `<li class="${esc4[k] ? 'feito' : ''}">${r}${esc4[k] ? '' : ' <span class="muted">· falta</span>'}</li>`).join('')}</ol>
    <p class="otm-naopronto">Não está pronto para imprimir.</p><p class="hint">${temBytes ? 'Abra no Bambu Studio, fatie e confira o suporte e o topo na prévia antes de imprimir. A página não fatia.'
      : esc(otmTexto(c.validacao || 'Esta cópia ainda não saiu.', 300))}</p>`;
  const perguntas = otmLista(c.perguntas).map((q, p) => `<div class="otm-pergunta"><p>${esc(otmTexto(q.texto, 600))}</p><div class="otm-chips">${otmLista(q.opcoes).map((o, i) =>
    `<button type="button" class="otm-chip" data-m="${esc(m)}" data-p="${p}" data-o="${i}" data-id="${esc(q.id)}" onclick="otmResponder(this)">${esc(otmTexto(o.rotulo, 120))}</button>`).join('')}</div></div>`).join('');
  let motivo = '';
  if (c.estado === 'esperaEnsinar') motivo = `<p>${esc(otmTexto(c.motivo, 600))}</p><div class="inline"><button type="button" class="btn ghost" onclick="otmTrocarAba('ajustes')">Ensinar a ${esc(M.rotulo)} em Ajustes</button></div>`;
  else if (c.estado === 'semCopia') motivo = `<p>${esc(otmTexto(c.motivo, 400))}</p>${Object.keys(otmAtual.escolhas.respostas).some(k => otmAtual.escolhas.respostas[k] === 'naoGerar' && k.split('-').includes(m))
    ? `<div class="inline"><button type="button" class="btn ghost" data-m="${esc(m)}" onclick="otmGerarDeNovo(this.dataset.m)">Gerar esta cópia</button></div>` : ''}`;
  else if (c.estado === 'erro') motivo = `<p class="neg">${esc(otmTexto(c.erro || c.motivo || 'A cópia não saiu.', 600))}</p>`;
  else if (c.motivo) motivo = `<p>${esc(otmTexto(c.motivo, 400))}</p>`;
  const naoCabe = c.estado === 'naoCabe' ? `<p class="otm-nao-cabe">Não cabe como está: arrume no Bambu Studio.</p>` : '';
  // processo sem irmão de mesmo nome (projeto da P2S): o motor escolheu sozinho o mais parecido e a cópia diz qual (mudou[].escolhido)
  const pe = otmLista(c.mudou).find(x => x && x.escolhido === true && typeof x.depois === 'string' && x.depois);
  const escolhido = pe ? `<p class="otm-beneficio" data-escolhido="1"><b>Processo escolhido pela página:</b> ${esc(otmTexto(pe.depois, 120))}, o mais parecido da mesma camada` +
    `${typeof pe.antes === 'string' && pe.antes ? ' (o ' + esc(otmTexto(pe.antes, 120)) + ' do arquivo não tem irmão de mesmo nome na ' + esc(M.rotulo) + ')' : ''}.</p>` : '';
  const imp = c.impressora && c.impressora.fonte ? `<p class="hint">Perfil da impressora: ${c.impressora.fonte === 'ensinado' ? 'o ensinado' : 'o que veio no arquivo'}${c.impressora.versao ? ' (Bambu Studio ' + esc(otmTexto(c.impressora.versao, 30)) + ')' : ''}.</p>` : '';
  const cel = otmEhCelular();
  const bloco = (titulo, itens, aberto, cls = '') => { const l = otmLista(itens).filter(x => x); return l.length ? `<details class="otm-det${cls}"${aberto ? ' open' : ''}><summary>${titulo} (${nf(l.length)})</summary><ul class="otm-lista">${l.slice(0, 40).map(x => `<li>${esc(otmTexto(x, 600))}</li>`).join('')}</ul></details>` : ''; };
  return `<div class="panel otm-copia" id="otm-copia-${esc(m)}" data-estado="${esc(c.estado)}">
    <div class="panel-head"><h2>Cópia ${esc(M.rotulo)} <small>bico 0,4 · mesa ${nf(M.mesa)} mm</small></h2>${selo(rotEstado, tipo)}</div>
    ${naoCabe}${baixar}${perguntas}${motivo}${escolhido}${escada}${imp}${otmMesasHTML(c)}
    ${c.beneficio ? `<p class="otm-beneficio"><b>Benefício esperado:</b> ${esc(otmTexto(c.beneficio, 600))}</p>` : ''}
    ${bloco('O que muda nesta cópia', otmLista(c.mudou).map(x => x && x.texto), !cel)}
    ${bloco('Riscos', c.riscos, true, ' otm-riscos')}
    ${bloco('Avisos', c.avisos, !cel)}
  </div>`;
}

/* Desenho da mesa de cada placa da cópia, com o desenho que o motor manda (copia.desenho): a mesa (A1: 256 mm; A1 mini: 180 mm), o contorno de
   cada peça visto de cima na posição nova (depois de levar a peça para a mesa da cópia e de girar), a faixa do brim em volta (a folga
   obrigatória), a faixa da folga do suporte (só aviso) e a torre de purga quando ela é usada (o tamanho é estimado). */
function otmMesasHTML(c) {
  const d = c.desenho && typeof c.desenho === 'object' ? c.desenho : null, placas = otmLista(c.placas);
  if (!d || !d.mesa || !placas.length) return '';
  const x0 = num(d.mesa.x0), y0 = num(d.mesa.y0), W = num(d.mesa.largura), P = num(d.mesa.profundidade);
  if (!(W > 0 && P > 0)) return '';
  const cartao = otmAtual.analise && otmAtual.analise.cartao || {}, sup = !!(cartao.suporte && cartao.suporte.ligado);
  const pecas = otmLista(d.pecas).filter(x => x && Array.isArray(x.contorno)), placasDes = otmLista(d.placas);
  const ponto = q => Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]);
  const yt = y => y0 + P - y;                                  // y da mesa (cresce para o fundo) -> y da tela (cresce para baixo)
  const pontos = l => l.filter(ponto).map(q => num(q[0]).toFixed(2) + ',' + yt(num(q[1])).toFixed(2)).join(' ');
  const mm = v => nf(Math.max(0, num(v)), 0) + ' mm';
  const MODO = { mantida: 'Ficou no mesmo lugar da placa.', movida: 'Levada para o mesmo lugar na placa desta mesa.', centralizada: 'Centralizada na mesa.', naoCabe: 'Não cabe como está.' };
  const figuras = placas.slice(0, 6).map(p => {
    const daPlaca = pecas.filter(x => x.placa === p.indice && x.contorno.filter(ponto).length >= 3);
    const pd = placasDes.find(x => x && x.indice === p.indice) || {}, torre = pd.torre && pd.torre.necessaria ? pd.torre : null;
    const brim = daPlaca.reduce((g, x) => Math.max(g, num(x.folga)), 0), folgaSup = sup ? daPlaca.reduce((g, x) => Math.max(g, num(x.folgaSuporte)), 0) : 0;
    // a vista: a mesa e o que passar dela (a peça que não cabe), com 6 mm de margem e no máximo meia mesa para cada lado
    let ax = x0, bx = x0 + W, ay = y0, by = y0 + P;
    daPlaca.forEach(x => { const f = Math.max(num(x.folga), sup ? num(x.folgaSuporte) : 0); x.contorno.filter(ponto).forEach(q => { ax = Math.min(ax, q[0] - f); bx = Math.max(bx, q[0] + f); ay = Math.min(ay, q[1] - f); by = Math.max(by, q[1] + f); }); });
    ax = Math.max(ax, x0 - W / 2) - 6; bx = Math.min(bx, x0 + W * 1.5) + 6; ay = Math.max(ay, y0 - P / 2) - 6; by = Math.min(by, y0 + P * 1.5) + 6;
    const grade = [];
    for (let v = 50; v < W; v += 50) grade.push(`M${x0 + v} ${y0}V${y0 + P}`);
    for (let v = 50; v < P; v += 50) grade.push(`M${x0} ${y0 + v}H${x0 + W}`);
    // em três passadas: a folga do suporte, o brim e as peças por cima (a faixa de uma peça nunca cobre a outra). As duas folgas contam a partir
    // do contorno da peça, como o motor confere ("sobra a folga do suporte" quando a borda da mesa fica a ela ou mais)
    const faixa = (cls, larg) => daPlaca.map(x => { const w = 2 * Math.max(0, larg(x)); return w > 0 ? `<polygon class="${cls}" points="${pontos(x.contorno)}" stroke-width="${w.toFixed(2)}"/>` : ''; }).join('');
    const corpo = (sup ? faixa('otm-m-sup', x => num(x.folgaSuporte)) : '') + faixa('otm-m-brim', x => num(x.folga)) +
      daPlaca.map(x => `<polygon class="otm-m-peca${p.cabe ? '' : ' fora'}" points="${pontos(x.contorno)}"/>`).join('');
    const tw = torre ? num(torre.largura) : 0, tp = torre ? num(torre.profundidade) : 0, tb = torre ? Math.max(0, num(torre.brim)) : 0;
    const desenhoTorre = torre && tw > 0 && tp > 0 ? `<rect class="otm-m-torre-brim" x="${num(torre.x) - tb}" y="${yt(num(torre.y) + tp) - tb}" width="${tw + 2 * tb}" height="${tp + 2 * tb}"/>` +
      `<rect class="otm-m-torre" x="${num(torre.x)}" y="${yt(num(torre.y) + tp)}" width="${tw}" height="${tp}"/>` : '';
    const rot = OTM_MAQ[c.maquina] ? OTM_MAQ[c.maquina].rotulo : String(c.maquina || '');
    const svg = `<svg viewBox="${ax.toFixed(2)} ${yt(by).toFixed(2)} ${(bx - ax).toFixed(2)} ${(by - ay).toFixed(2)}" role="img" aria-label="Mesa da ${esc(rot)}, placa ${esc(p.indice)}, vista de cima"` +
      ` data-mesa="${W}" data-angulo="${num(p.angulo)}"><rect class="otm-m-mesa" x="${x0}" y="${y0}" width="${W}" height="${P}"/><path class="otm-m-grade" d="${grade.join('')}"/>${corpo}${desenhoTorre}</svg>`;
    const modo = p.modo === 'girada' ? 'Girada ' + nf(Math.abs(num(p.angulo))) + '° sobre a mesa (só em Z) para caber.' : MODO[p.modo] || '';
    const linhas = [`Placa ${esc(p.indice)}: ${esc(otmPlural(p.pecas, 'peça', 'peças'))}.`, esc(modo)];
    if (!p.cabe) linhas.push(p.motivo === 'altura' ? 'Passa da altura da máquina (' + nf(W) + ' mm).' : 'Passa da mesa (' + nf(W) + ' × ' + nf(P) + ' mm).');
    else if (isFinite(num(p.folga))) linhas.push('Da peça até a borda: ' + mm(p.folga) + (brim > 0.05 ? '; o brim precisa de ' + nf(brim, 1) + ' mm.' : '.'));
    if (sup && p.cabe) linhas.push(p.folgaSuporte ? 'Sobra a folga do suporte (' + mm(folgaSup || 12) + ').' : '<span class="aviso">A folga do suporte (' + mm(folgaSup || 12) + ') não coube: o suporte pode passar da mesa. Confira depois de fatiar.</span>');
    if (desenhoTorre) linhas.push('Torre de purga com o tamanho estimado.');
    return `<figure class="otm-mesa-fig">${svg}<figcaption>${linhas.filter(Boolean).join(' ')}</figcaption></figure>`;
  });
  const fora = pecas.filter(x => !x.placa).length;
  return `<div class="otm-mesas" aria-label="Desenho da mesa">${figuras.join('')}${placas.length > 6 ? `<p class="hint">E mais ${nf(placas.length - 6)} placas.</p>` : ''}</div>
    <p class="hint">Visto de cima, como as peças ficam nesta cópia. Faixa amarela: o brim (a folga obrigatória)${sup ? '; faixa azul: a folga do suporte (só aviso)' : ''}.` +
    `${fora ? ' ' + esc(otmPlural(fora, 'peça fora de todas as placas fica', 'peças fora de todas as placas ficam')) + ' fora do desenho (não são impressas).' : ''}</p>`;
}

/* ---------- Filamento e tempo do original e de cada cópia (js/fatiador-pc.js) ----------
   Sem fatiar, a estimativa do motor (otmEstimar num worker só dela), com o rótulo e a faixa de cada arquivo; o EXATO vem do programa no PC (o
   Bambu Studio deste computador, http://127.0.0.1:47821): pelo botão "Calcular no meu PC" ou sozinho quando ele já respondeu neste navegador.
   O estado fica por arquivo (o File do original e o objeto de cada cópia): cópia refeita = conta nova. Só o quadro #otm-peso é redesenhado. */
let otmPeso = new WeakMap();      // arquivo -> { estado: 'estimando' | 'pronto' | 'erro', origem: 'estimativa' | 'pc', gramas, horas, faixa, versao, erro, pc, pcErro }
let otmPesoPC = false;            // fatiando no programa do PC agora (um arquivo por vez; o botão fica parado)
let otmPesoFila = Promise.resolve();
/* O original e as cópias que têm arquivo: { k, rot, obj, blob(), nome } */
function otmPesoAlvos() {
  const A = otmAtual, r = [], a = A.analise || {};
  if (A.arquivo) r.push({ k: 'original', rot: 'Original' + (a.maquina ? ' (' + otmRotMaquina(a.maquina, a.cartao && a.cartao.impressora && a.cartao.impressora.modelo) + ')' : ''),
    obj: A.arquivo, blob: () => A.arquivo, nome: String(A.arquivo.name || 'original.3mf') });
  for (const m of OTM_MAQUINAS) {
    const c = A.copias.find(x => x.maquina === m);
    if (c && c.bytes && c.bytes.length) r.push({ k: m, rot: 'Cópia ' + OTM_MAQ[m].rotulo, obj: c, blob: () => new Blob([c.bytes], { type: 'model/3mf' }), nome: String(c.nome || 'copia-' + m + '.3mf') });
  }
  return r;
}
const otmPesoVale = t => (t.k === 'original' ? otmAtual.arquivo === t.obj : otmAtual.copias.includes(t.obj));
function otmPesoRepintar() {
  const el = document.getElementById('otm-peso');
  if (el && paginaAtual() === 'otimizador') el.outerHTML = otmPesoHTML() || '<div id="otm-peso" hidden></div>';
}
/* As cópias ficaram prontas: estima o que ainda não tem número (um arquivo por vez) e, com o programa no PC já visto ligado, pede o exato. */
function otmPesoAtualizar() {
  const A = otmAtual;
  if (typeof fpcEstimar !== 'function' || A.fase !== 'pronto' || A.trabalhando || A.pendente || A.velhas) return;
  const novos = otmPesoAlvos().filter(t => !otmPeso.has(t.obj));
  novos.forEach(t => otmPeso.set(t.obj, { estado: 'estimando' }));
  if (novos.length) {
    otmPesoFila = otmPesoFila.then(async () => {
      for (const t of novos) {
        const it = otmPeso.get(t.obj);
        if (!it || !otmPesoVale(t)) { otmPeso.delete(t.obj); continue; }
        if (it.origem === 'pc') continue;   // o exato já chegou
        const e = await fpcEstimar(t.blob(), t.nome, {});
        if (it.origem === 'pc') continue;
        if (e.ok) Object.assign(it, { estado: 'pronto', origem: 'estimativa', gramas: num(e.gramasTotal), horas: num(e.tempoSeg) / 3600, faixa: e.faixa || {} });
        else Object.assign(it, { estado: 'erro', erro: otmTexto(e.erro, 300) });
        otmPesoRepintar();
      }
    }).catch(e => console.error(e));
  }
  if (typeof fpcLembrado === 'function' && (fpcLembrado() || (fpcVisto && fpcVisto.ligado))) otmPesoNoPC(true);
}
/* "Calcular no meu PC" (auto: sozinho, sem aviso quando o programa não responde): o número exato do Bambu Studio deste computador. */
async function otmPesoNoPC(auto) {
  if (typeof fpcEstado !== 'function' || otmPesoPC) return;
  otmPesoPC = true;
  otmPesoRepintar();
  try {
    const est = await fpcEstado(!auto);
    if (!est.ligado) {
      if (!auto) toast(est.programa && est.erro ? est.erro : FPC_SEM_RESPOSTA, 'warn');
      return;
    }
    for (const t of otmPesoAlvos()) {
      const it0 = otmPeso.get(t.obj);
      if ((it0 && it0.origem === 'pc') || !otmPesoVale(t)) continue;
      const it = it0 || { estado: 'estimando' };
      otmPeso.set(t.obj, it);
      it.pc = true; it.pcErro = '';
      otmPesoRepintar();
      const j = await fpcFatiar(t.blob(), t.nome, null);
      it.pc = false;
      if (j.ok) Object.assign(it, { estado: 'pronto', origem: 'pc', gramas: num(j.gramasTotal), horas: num(j.tempoSeg) / 3600, versao: otmTexto(j.versaoBambu, 40) });
      else it.pcErro = otmTexto(j.erro, 300);
      otmPesoRepintar();
    }
  } finally {
    otmPesoPC = false;
    otmPesoRepintar();
  }
}
/* O quadro: uma linha por arquivo, com os gramas, o tempo e de onde veio o número (o programa no PC ou a estimativa com a faixa). */
function otmPesoHTML() {
  const A = otmAtual, alvos = A.copias.length && typeof fpcEstimar === 'function' ? otmPesoAlvos() : [];
  if (!alvos.length) return '';
  const velhas = A.velhas || A.trabalhando || A.pendente;
  const linhas = alvos.map(t => {
    const it = otmPeso.get(t.obj) || { estado: velhas ? '' : 'estimando' }, est = it.origem === 'estimativa', til = est ? '~' : '', f = it.faixa || {};
    const rotulo = it.estado !== 'pronto' ? '' : est ? 'Estimativa sem fatiar (costuma variar até ' + nf(f.gramasPct) + '% no peso e ' + nf(f.tempoPct) + '% no tempo)'
      : 'Fatiado no seu PC pelo Bambu Studio' + (it.versao ? ' ' + it.versao : '');
    const sob = [it.pc ? 'Fatiando no seu PC com o Bambu Studio…' : '', rotulo, it.estado === 'erro' ? it.erro : '', it.estado === 'estimando' && !it.pc ? 'Estimando sem fatiar…' : '',
      it.pcErro ? 'O programa no PC não fatiou este arquivo: ' + it.pcErro : ''].filter(Boolean);
    const numeros = it.estado === 'pronto' ? `<b class="nowrap">${til}${gramas(it.gramas)} · ${til}${horasFmt(it.horas)}</b>`
      : it.estado === 'erro' ? '<span class="neg nowrap">sem número</span>' : velhas ? '' : '<span class="spin"></span>';
    return `<li data-k="${esc(t.k)}" data-origem="${esc(it.origem || '')}"><div style="flex:1;min-width:0"><b>${esc(t.rot)}</b>${sob.map(s => `<div class="muted txt-sm">${esc(s)}</div>`).join('')}</div>${numeros}</li>`;
  }).join('');
  const todosPC = alvos.every(t => (otmPeso.get(t.obj) || {}).origem === 'pc');
  const bt = !todosPC && typeof fpcPodeTerPC === 'function' && fpcPodeTerPC()
    ? `<button type="button" class="btn ghost sm" id="otm-peso-pc" onclick="otmPesoNoPC(false)"${otmPesoPC || velhas ? ' disabled' : ''}>${otmPesoPC ? 'Calculando no seu PC…' : 'Calcular no meu PC'}</button>` : '';
  return `<div class="panel otm-peso${velhas ? ' otm-velhas' : ''}" id="otm-peso"><div class="panel-head"><h2>Filamento e tempo <small>o original e cada cópia</small></h2>${bt}</div>
    <ul class="lista">${linhas}</ul>
    <p class="hint">${todosPC ? 'Números do Bambu Studio deste computador.' : 'Para o número exato, ligue o programa no PC (o Bambu Studio deste computador fatia; o arquivo não sai dele) ou envie o arquivo fatiado na aba Comparar.'}</p></div>`;
}

/* ---------- Aba Comparar: dois arquivos fatiados (planoCorrigido passo 4; critica.decididoPorNos 29 a 31) ----------
   Cada lugar recebe um arquivo fatiado (.gcode.3mf ou o projeto salvo depois de fatiar). O tempo e as gramas vêm do lerArquivoFatiado
   (js/fatiador.js); a máquina (printer_model), o material (tipo + tray_info_idx), as peças (<object> do slice_info), o suporte usado, a peça
   fora da mesa e a receita no fatiado vêm do motor (otmLerFatiado, no motor das abas Ajustes e Comparar). Só compara a mesma máquina, o
   mesmo material e a mesma quantidade; a diferença leva o rótulo "previsão do Bambu Studio" e menos de 1 min e 0,5 g aparece como "igual".
   "Usar no produto" abre a janela do produto com o tempo e o filamento de uma peça (cadLerFatiado com a leitura pronta); com a A1 e a
   A1 mini, vale o maior tempo das duas (decisão 5). Salvar continua com a pessoa. */
const otmRotMaquina = (maq, modelo) => (OTM_MAQ[maq] ? OTM_MAQ[maq].rotulo : OTM_ORIGENS[maq] ? OTM_ORIGENS[maq].rotulo : otmTexto(modelo || 'outra impressora', 80));
/* O original da P2S contra uma cópia A1 ou A1 mini (decisão do dono em 02/12/2026): máquinas diferentes, mas comparáveis, com o rótulo
   claro. O original é o arquivo da máquina de origem que não é cópia; a cópia é reconhecida pelo nome (motor.copia.ehCopia), como a
   receita. { original, copia, texto } ou null (os outros casos de máquina diferente continuam recusados). */
function otmParDeOrigem(a, b) {
  const original = L => !!OTM_ORIGENS[L.motor.maquina] && !(L.motor.copia && L.motor.copia.ehCopia);
  const copia = L => !!OTM_MAQ[L.motor.maquina] && !!(L.motor.copia && L.motor.copia.ehCopia);
  const par = original(a) && copia(b) ? { original: a, copia: b, i: 1 } : original(b) && copia(a) ? { original: b, copia: a, i: 2 } : null;
  if (!par) return null;
  const o = otmRotMaquina(par.original.motor.maquina), c = otmRotMaquina(par.copia.motor.maquina);
  par.texto = 'Máquinas diferentes: original na ' + o + ' (o ' + (par.i === 1 ? '1º' : '2º') + '), cópia na ' + c + ' (o ' + (par.i === 1 ? '2º' : '1º') + ').';
  return par;
}
const otmG = g => nf(g, 1) + ' g';
/* O nome sem o fim que o navegador e o Bambu Studio põem (" (1)", "_plate_1", ".gcode.3mf"): o mesmo nome da cópia que foi fatiada. */
function otmBaseDoNome(n) {
  let s = String(n || '').replace(/\.gcode\.3mf$|\.3mf$/i, '').trim(), antes = '';
  while (s !== antes) { antes = s; s = s.replace(/\s*\(\d{1,3}\)$/, '').replace(/[_ -]plate[_ -]?\d{1,3}$/i, '').trim(); }
  return s;
}
/* A receita da cópia que foi fatiada (copia.receita): pelo nome do arquivo, entre as cópias desta página e as guardadas nos produtos. */
function otmReceitaPeloNome(nome) {
  const base = otmBaseDoNome(nome);
  if (!base) return null;
  const achar = (lista, de) => {
    for (const c of otmLista(lista)) if (c && c.receita && typeof c.receita === 'object' && !Array.isArray(c.receita) && otmBaseDoNome(c.nome) === base) return { receita: c.receita, de };
    return null;
  };
  let r = achar(otmAtual.copias, 'copia');
  for (const p of S.produtos || []) { if (r) break; r = achar(p && p.otimizacao && p.otimizacao.copias, 'produto'); }
  return r;
}
const otmLidoPronto = L => !!(L && !L.lendo && L.fat && L.motor);
function otmCompEscolher(i) { const el = $('#otm-comp-arq-' + Number(i)); if (el) { el.value = ''; el.click(); } }
function otmCompArquivo(input) { const f = input && input.files && input.files[0], i = Number(input && input.dataset.i); if (f && (i === 0 || i === 1)) otmCompLer(i, f); }
/* Lê um arquivo fatiado num lugar: o tempo e as gramas (lerArquivoFatiado) e o resto pelo motor, ao mesmo tempo. */
async function otmCompLer(i, arq) {
  if (!(i === 0 || i === 1) || !arq) return;
  const nome = String(arq.name || '');
  if (!/\.3mf$/i.test(nome)) { toast('Escolha o arquivo fatiado do Bambu Studio (.gcode.3mf) ou o projeto salvo depois de fatiar (.3mf).', 'bad'); return; }
  if (!(Number(arq.size) > 0)) { toast('O arquivo está vazio.', 'bad'); return; }
  const seq = ++otmCompSeq, ref = otmReceitaPeloNome(nome);
  otmComp[i] = { arquivo: arq, nome, tamanho: Number(arq.size) || 0, lendo: true, fat: null, motor: null, erro: '', ref: ref ? ref.de : '', seq, pecas: {} };
  otmRedesenhar(true);
  const cli = otmClienteDoEnsino();
  const tempo = typeof lerArquivoFatiado === 'function' ? Promise.resolve().then(() => lerArquivoFatiado(arq)).catch(() => null) : Promise.resolve(null);
  const motor = cli ? cli.lerFatiado(arq, { nome, receita: ref ? ref.receita : null, regras: otmRegras() })
    : Promise.resolve({ ok: false, erro: 'Este navegador não consegue ler o arquivo aqui. Atualize o navegador ou use o computador.' });
  const [fat, mot] = await Promise.all([tempo, motor]);
  otmLiberarAux();
  const L = otmComp[i];
  if (!L || L.seq !== seq) return;              // o lugar recebeu outro arquivo no meio
  L.lendo = false;
  L.motor = mot && mot.ok && mot.resultado && typeof mot.resultado === 'object' ? mot.resultado : null;
  L.fat = fat && fat.ok && Array.isArray(fat.placas) && fat.placas.length ? fat : null;
  if (!L.motor) L.erro = otmTexto((mot && mot.erro) || 'Não consegui ler este arquivo agora. Tente de novo.', 600);
  else if (!L.fat) L.erro = otmTexto((fat && fat.erro) || 'O arquivo não traz o tempo e o peso da impressão.', 600);
  otmRedesenhar(true);
}
/* O motor das abas Ajustes e Comparar fecha quando ninguém está usando (libera a memória; o próximo pedido abre outro). */
function otmLiberarAux() { if (otmClienteEnsino && !otmClienteEnsino.ocupado() && !otmEnsino.trabalhando) otmClienteEnsino.cancelar(); }
/* O arquivo fatiado que chegou na aba Otimizar vai para o primeiro lugar vazio da aba Comparar. */
function otmFatiadoParaComparar() {
  const f = otmFatiado || otmAtual.arquivo;
  if (!f) return;
  otmTrocarAba('comparar');
  otmCompLer(!otmComp[0] ? 0 : !otmComp[1] ? 1 : 0, f);
}
/* "cubo ×2, tampa ×1" */
function otmContagemObjetos(objetos) {
  const m = new Map();
  otmLista(objetos).forEach(o => { const b = String((o && o.base) || '').trim() || 'peça'; m.set(b, (m.get(b) || 0) + 1); });
  return [...m.entries()].slice(0, 6).map(([b, n]) => b + ' ×' + n).join(', ') + (m.size > 6 ? '…' : '');
}
/* As placas de um arquivo lido: o tempo e as gramas do lerArquivoFatiado e, do motor (pelo número da placa), as peças, o suporte e a peça fora
   da mesa. Peças do produto: as cópias do mesmo objeto; com objetos diferentes, a pessoa diz quantas (decididoPorNos 31). */
function otmPlacasDoLido(L) {
  const mp = otmLista(L && L.motor && L.motor.placas), fp = otmLista(L && L.fat && L.fat.placas);
  return fp.filter(pl => pl && typeof pl === 'object').map((pl, k) => {
    const idx = Math.round(num(pl.indice)) || k + 1, m = mp.find(x => x && num(x.indice) === idx) || mp[k] || {};
    const objetos = otmLista(m.objetos), bases = new Set(objetos.map(o => String((o && o.base) || '')));
    const digitado = Math.round(num(L.pecas && L.pecas[idx]));
    return { indice: idx, nome: String(pl.nome || ''), horas: num(pl.horas), gramas: num(pl.gramas) || soma(otmLista(pl.filamentos), 'gramas'), filamentos: otmLista(pl.filamentos),
      objetos, mesmos: bases.size <= 1, pecasArquivo: objetos.length, pecas: digitado >= 1 ? digitado : Math.max(1, objetos.length), fora: !!m.fora, suporte: !!m.suporte };
  });
}
function otmCompPecas(el) {
  const L = otmComp[Number(el && el.dataset.i)], p = el && el.dataset.p;
  if (!L || !p) return;
  const n = Math.round(num(el.value));
  if (n >= 1) L.pecas[p] = n; else delete L.pecas[p];
  // o texto do "Usar no produto" acompanha o número digitado, sem redesenhar a tela (o campo continua com o foco e o botão no lugar)
  const plano = otmPlanoProduto(), t = $('#otm-usar > p');
  if (plano && t) t.textContent = plano.explica;
}
/* O que impede comparar os dois (decididoPorNos 30): outra máquina (printer_model), outro material (tipo + tray_info_idx) ou outra quantidade.
   Exceção: o original da P2S contra a cópia A1 ou A1 mini (otmParDeOrigem), que compara com o rótulo "máquinas diferentes". */
function otmMotivosNaoCompara(a, b) {
  const m1 = a.motor, m2 = b.motor, r = [];
  if (String(m1.modelo || '') !== String(m2.modelo || '') && !otmParDeOrigem(a, b)) r.push('As máquinas são diferentes: o 1º é da ' + otmRotMaquina(m1.maquina, m1.modelo) + ' e o 2º é da ' + otmRotMaquina(m2.maquina, m2.modelo) + '.');
  if (String(m1.chaveMaterial || '') !== String(m2.chaveMaterial || '')) {
    r.push('Os materiais são diferentes: ' + otmTexto(m1.chaveMaterial || 'nenhum', 120) + ' no 1º e ' + otmTexto(m2.chaveMaterial || 'nenhum', 120) + ' no 2º.');
  }
  if (num(m1.pecas) !== num(m2.pecas)) r.push('A quantidade de peças é diferente: ' + otmPlural(m1.pecas, 'peça', 'peças') + ' no 1º e ' + otmPlural(m2.pecas, 'peça', 'peças') + ' no 2º.');
  return r;
}
/* O custo de imprimir o arquivo inteiro pelo custoProduto (filamento, energia, máquina, gastos fixos e reserva para falhas), com cada filamento
   do arquivo ligado ao cadastrado do mesmo tipo e com a cor mais parecida, como no cadastro do produto. null sem filamento cadastrado. */
function otmCustoDoLido(L) {
  if (typeof custoProduto !== 'function' || typeof cadLigarFilamento !== 'function' || typeof cadFilamentosDaPlaca !== 'function' || !(S.filamentos || []).length) return null;
  const pls = otmPlacasDoLido(L), materiais = [];
  pls.forEach(pl => cadFilamentosDaPlaca(pl).forEach(f => { const alvo = cadLigarFilamento(f, []).alvo; if (alvo) materiais.push({ filamentoId: alvo.id, pesoG: num(f.gramas) }); }));
  return custoProduto({ materiais, horas: soma(pls, 'horas') }).custo;
}
/* A receita no fatiado: ficou, ou o que não ficou (o Bambu Studio desfez ou alguém mudou no Bambu Studio). Texto do motor: sempre por esc(). */
function otmReceitaHTML(L) {
  const R = (L.motor && L.motor.receita) || {}, d = otmLista(R.desfeitas);
  if (!R.base) return `<span class="muted">${L.motor.copia && L.motor.copia.referencia ? 'Cópia de referência: sem a receita.' : 'Não conferida: o arquivo não parece uma cópia do otimizador (o original, por exemplo).'}</span>`;
  const de = R.base === 'copia' ? (L.ref === 'produto' ? 'pela cópia guardada no produto' : 'pela cópia desta página') : 'pelas regras de agora';
  if (!d.length) return `<span class="pos">A receita ficou no fatiado.</span> <span class="muted">Conferida ${de}.</span>`;
  const fortes = d.some(x => !x.suave);
  return `<span class="${fortes ? 'aviso' : 'muted'}">${fortes ? 'O Bambu Studio desfez parte da receita (ou alguém mudou no Bambu Studio):' : 'A receita ficou, com uma observação:'}</span>
    <span class="muted">conferida ${de}.</span><ul class="otm-lista otm-desfeitas">${d.slice(0, 12).map(x => `<li${x.suave ? ' class="muted"' : ''}>${esc(otmTexto(x.texto, 400))}</li>`).join('')}</ul>`;
}
function otmLugarHTML(i) {
  const L = otmComp[i], titulo = i ? '2º arquivo fatiado' : '1º arquivo fatiado';
  const input = `<input type="file" id="otm-comp-arq-${i}" accept=".3mf" hidden data-i="${i}" onchange="otmCompArquivo(this)">`;
  const bt = rot => `<button type="button" class="btn${L ? ' ghost' : ''}" data-i="${i}" onclick="otmCompEscolher(this.dataset.i)">${rot}</button>`;
  if (!L) {
    return `<div class="panel otm-lugar" id="otm-lugar-${i}" data-estado="vazio"><h2>${titulo}</h2>
      <p class="hint">${i ? 'Por exemplo, a cópia otimizada fatiada na mesma máquina. Ou a cópia da outra máquina, para o produto.' : 'Por exemplo, o original fatiado no Bambu Studio.'}</p>
      <div class="otm-arq-bts">${bt('Escolher o arquivo fatiado')}</div>${input}</div>`;
  }
  const cab = `<div class="otm-arq"><div class="otm-arq-nome"><b>${esc(otmTexto(L.nome, 140))}</b><small>${esc(tamanhoFmt(L.tamanho))}</small></div><div class="otm-arq-bts">${bt('Trocar o arquivo')}</div></div>${input}`;
  if (L.lendo) return `<div class="panel otm-lugar" id="otm-lugar-${i}" data-estado="lendo"><h2>${titulo}</h2>${cab}<p class="otm-lendo" role="status" aria-live="polite">Lendo o arquivo…</p></div>`;
  if (L.erro) return `<div class="panel otm-lugar otm-ruim" id="otm-lugar-${i}" data-estado="erro"><h2>${titulo}</h2>${cab}<p class="neg">${esc(L.erro)}</p></div>`;
  const M = L.motor, pls = otmPlacasDoLido(L);
  const linha = (rot, html) => (html ? `<dt>${rot}</dt><dd>${html}</dd>` : '');
  const mats = otmLista(M.materiais).map(m => esc(otmTexto([m.tipo, m.id].filter(Boolean).join(' ') || 'sem tipo', 60)) + (m.nome ? ' <span class="muted">(' + esc(otmTexto(m.nome, 80)) + ')</span>' : '') +
    (m.paraSuporte ? ' <span class="muted">· só no suporte</span>' : '')).join('; ');
  const placas = pls.map(pl => `<li>Placa ${esc(pl.indice)}: ${esc(horasFmt(pl.horas))} · ${esc(otmG(pl.gramas))} · ${esc(otmPlural(pl.pecasArquivo, 'peça', 'peças'))}` +
    `${pl.objetos.length ? ' <span class="muted">(' + esc(otmContagemObjetos(pl.objetos)) + ')</span>' : ''}${pl.fora ? ' <span class="neg">· peça fora da mesa</span>' : ''}</li>`).join('');
  const perguntas = pls.filter(pl => !pl.mesmos && pl.pecasArquivo > 1).map(pl => `<div class="otm-pecas"><label for="otm-pecas-${i}-${esc(pl.indice)}">Placa ${esc(pl.indice)}: objetos diferentes
      (${esc(otmContagemObjetos(pl.objetos))}). Quantas peças do produto ela imprime?</label>
    <input id="otm-pecas-${i}-${esc(pl.indice)}" type="text" inputmode="numeric" autocomplete="off" value="${esc(pl.pecas)}" data-i="${i}" data-p="${esc(pl.indice)}" oninput="otmCompPecas(this)"></div>`).join('');
  return `<div class="panel otm-lugar" id="otm-lugar-${i}" data-estado="lido"><h2>${titulo}</h2>${cab}
    <dl class="otm-dl">${linha('Máquina', esc(otmRotMaquina(M.maquina, M.modelo)) + (M.impressora ? ' <span class="muted">· ' + esc(otmTexto(M.impressora, 120)) + '</span>' : ''))}
      ${linha('Processo', esc(otmTexto(M.processo, 120)))}${linha('Material', mats || 'não veio no arquivo')}
      ${linha('Tempo e filamento', `${esc(horasFmt(soma(pls, 'horas')))} · ${esc(otmG(soma(pls, 'gramas')))} <span class="muted">· previsão do Bambu Studio</span>`)}
      ${linha('Peças', esc(otmPlural(M.pecas, 'peça', 'peças')) + ' em ' + esc(otmPlural(pls.length, 'placa', 'placas')) + `<ul class="otm-lista">${placas}</ul>`)}
      ${linha('Suporte', M.suporte ? 'Usado' : 'Não usado')}${M.fora ? linha('Fora da mesa', '<span class="neg">O Bambu Studio avisou peça fora da mesa. Confira a placa antes de imprimir.</span>') : ''}
      ${linha('Receita', otmReceitaHTML(L))}</dl>
    ${perguntas ? `<form class="otm-pecas-form" onsubmit="event.preventDefault()">${perguntas}</form>` : ''}</div>`;
}
/* A diferença do 1º para o 2º (mesma máquina, material e quantidade), com o custo de cada um. */
function otmDiferencaHTML(a, b) {
  const pa = otmPlacasDoLido(a), pb = otmPlacasDoLido(b), t1 = soma(pa, 'horas'), t2 = soma(pb, 'horas'), g1 = soma(pa, 'gramas'), g2 = soma(pb, 'gramas');
  const c1 = otmCustoDoLido(a), c2 = otmCustoDoLido(b), pecas = Math.max(1, num(a.motor.pecas));
  const dif = (d, igual, fmt) => (Math.abs(d) < igual ? '<span class="otm-igual">igual</span>' : `<span class="${d < 0 ? 'pos' : 'neg'}">${d < 0 ? '−' : '+'}${esc(fmt(Math.abs(d)))}</span>`);
  const linha = (rot, v1, v2, d) => `<tr><td>${rot}</td><td class="right num">${esc(v1)}</td><td class="right num">${esc(v2)}</td><td class="right num">${d}</td></tr>`;
  let linhas = linha('Tempo', horasFmt(t1), horasFmt(t2), dif((t2 - t1) * 60, OTM_IGUAL_MIN, m => horasFmt(m / 60))) +
    linha('Filamento', otmG(g1), otmG(g2), dif(g2 - g1, OTM_IGUAL_G, otmG));
  if (c1 != null && c2 != null) linhas += linha('Custo', brl(c1), brl(c2), dif(c2 - c1, 0.005, v => brl(v)));
  if (pecas > 1) {
    linhas += linha('Tempo por peça', horasFmt(t1 / pecas), horasFmt(t2 / pecas), dif((t2 - t1) * 60 / pecas, OTM_IGUAL_MIN, m => horasFmt(m / 60)));
    if (c1 != null && c2 != null) linhas += linha('Custo por peça', brl(c1 / pecas), brl(c2 / pecas), dif((c2 - c1) / pecas, 0.005, v => brl(v)));
  }
  const par = otmParDeOrigem(a, b);
  // a cópia de referência (só o perfil da máquina, sem a receita): a diferença é só a da troca de máquina
  const soMaquina = !!(par && par.copia.motor.copia.referencia);
  const mesma = par ? `${esc(par.texto)} Mesmo material (${esc(otmTexto(a.motor.chaveMaterial || 'nenhum', 120))}) e ${esc(otmPlural(pecas, 'peça', 'peças'))}: ` +
      (soMaquina ? 'a cópia é a de referência (sem a receita de economia): a diferença é só a da troca de máquina.' : 'a diferença junta a troca de máquina e a receita de economia.')
    : `Mesma máquina (${esc(otmRotMaquina(a.motor.maquina, a.motor.modelo))}), mesmo material (${esc(otmTexto(a.motor.chaveMaterial || 'nenhum', 120))}) e ${esc(otmPlural(pecas, 'peça', 'peças'))}.`;
  return `<div class="panel otm-dif" id="otm-dif"${par ? ' data-maquinas="diferentes"' : ''}><h2>Diferença <small>previsão do Bambu Studio</small></h2>
    ${par ? `<p class="aviso" id="otm-dif-maquinas"><b>${esc(par.texto)}</b></p>` : ''}
    ${tabela(['', { t: '1º', r: 1 }, { t: '2º', r: 1 }, { t: 'Diferença', r: 1 }], linhas)}
    <p class="hint">${mesma}
      Tempo e filamento são a previsão do Bambu Studio ao fatiar: a impressão pode variar. Menos de 1 min e 0,5 g aparece como igual.</p>
    ${c1 != null ? '<p class="hint">O custo é só o da impressão: filamento, energia, máquina, gastos fixos e reserva para falhas. Mão de obra e insumos do produto ficam de fora.</p>' +
      avisoConferirCusto() : '<p class="hint">Cadastre os filamentos para ver o custo.</p>'}</div>`;
}
/* O que vai para o produto: a leitura pronta para o cadLerFatiado (placas com o tempo, os filamentos e as peças de cada placa). Um arquivo: ele
   mesmo. A A1 e a A1 mini: placa a placa, a do arquivo mais demorado por peça (o tempo do produto é o MAIOR dos dois). Dois da mesma máquina:
   a cópia otimizada (pelo nome) ou, sem ela, o 2º. */
function otmPlanoProduto() {
  const lidos = otmComp.filter(otmLidoPronto);
  if (!lidos.length) return null;
  const placasDe = L => otmPlacasDoLido(L).filter(pl => pl.horas > 0 || pl.gramas > 0).map(pl => ({ indice: pl.indice, nome: pl.nome, horas: pl.horas, gramas: pl.gramas, filamentos: pl.filamentos, pecas: pl.pecas, de: L }));
  const maqDe = L => otmRotMaquina(L.motor.maquina, L.motor.modelo), porPeca = pl => pl.horas / Math.max(1, pl.pecas);
  const [a, b] = lidos;
  let placas, nome, explica, nota = '';
  // a A1 e a A1 mini juntas (o original da P2S com uma cópia cai no outro caso: vai a cópia, que é a otimizada)
  if (lidos.length === 2 && OTM_MAQ[a.motor.maquina] && OTM_MAQ[b.motor.maquina] && a.motor.maquina !== b.motor.maquina) {
    const pa = placasDe(a), pb = placasDe(b);
    placas = [];
    for (let k = 0; k < Math.max(pa.length, pb.length); k++) { const x = pa[k], y = pb[k]; placas.push(!y || (x && porPeca(x) >= porPeca(y)) ? x : y); }
    nome = 'A1 e A1 mini (o maior tempo)';
    const um = placas.length === 1 ? placas[0] : null, outro = um ? (um.de === a ? pb[0] : pa[0]) : null;
    explica = um ? 'Vai o maior tempo das duas máquinas: ' + horasFmt(porPeca(um)) + ' por peça, da ' + maqDe(um.de) + (outro ? ' (a ' + maqDe(outro.de) + ' leva ' + horasFmt(porPeca(outro)) + ').' : '.')
      : 'Para cada placa vai o arquivo mais demorado por peça (' + [...new Set(placas.map(p => maqDe(p.de)))].join(' e ') + '). Escolha a placa do produto na janela.';
    if (a.motor.chaveMaterial !== b.motor.chaveMaterial) nota = 'Os materiais são diferentes nas duas: o filamento vai do arquivo mais demorado.';
  } else {
    let L = lidos[lidos.length - 1];
    if (lidos.length === 2) { const copias = lidos.filter(x => x.motor.copia && x.motor.copia.ehCopia && !x.motor.copia.referencia); if (copias.length === 1) L = copias[0]; }
    placas = placasDe(L); nome = L.nome;
    const um = placas.length === 1 ? placas[0] : null;
    explica = 'Vai o tempo e o filamento de ' + otmTexto(L.nome, 120) + (um ? ': ' + horasFmt(porPeca(um)) + ' e ' + otmG(um.gramas / Math.max(1, um.pecas)) + ' por peça (' +
      otmPlural(um.pecas, 'peça', 'peças') + ' na placa).' : '. O arquivo tem ' + otmPlural(placas.length, 'placa', 'placas') + ': escolha a do produto na janela.');
  }
  placas = placas.filter(Boolean);
  if (!placas.length) return null;
  return { pronto: { ok: true, origem: 'bambu-3mf', placas: placas.map(p => ({ indice: p.indice, nome: p.nome, horas: p.horas, gramas: p.gramas, filamentos: p.filamentos, pecas: p.pecas })), avisos: [] },
    nome, explica, nota };
}
function otmUsarHTML() {
  const plano = otmPlanoProduto();
  if (!plano) return '';
  const prod = otmProdutoDaOrigem();
  const bts = prod ? `<button type="button" class="btn" id="otm-bt-usar" data-id="${esc(prod.id)}" onclick="otmUsarNoProduto(this.dataset.id)">Usar no produto ${esc(otmTexto(prod.nome, 60))}</button>
      <button type="button" class="btn ghost" onclick="otmEscolherProdutoPara('usar')">Outro produto</button>`
    : `<button type="button" class="btn" id="otm-bt-usar" onclick="otmEscolherProdutoPara('usar')">Usar no produto</button>`;
  return `<div class="panel otm-usar" id="otm-usar"><h2>Usar no produto</h2><p>${esc(plano.explica)}</p>${plano.nota ? `<p class="aviso">${esc(plano.nota)}</p>` : ''}
    <div class="inline">${bts}</div>
    <p class="hint">Abre a janela do produto já com o tempo e o filamento de uma peça. As peças por placa vêm do arquivo e dá para corrigir. Salvar continua com você.</p></div>`;
}
/* Abre a janela do produto (sem id: produto novo) já com o tempo e o filamento de uma peça. */
function otmUsarNoProduto(id) {
  otmAcaoProduto = null;
  const plano = otmPlanoProduto();
  if (!plano) { toast('Escolha um arquivo fatiado primeiro.', 'warn'); return; }
  if (typeof cadEditarProduto !== 'function' || typeof cadLerFatiado !== 'function') { toast('O cadastro de produtos não está disponível agora.', 'bad'); return; }
  if (id && !byId('produtos', id)) { toast('Este produto não existe mais.', 'bad'); return; }
  if ($('#modal.open')) fecharModal();
  cadEditarProduto(id || undefined);
  if (!FORM) return;                              // sem filamento cadastrado, o cadastro leva para Filamentos
  cadLerFatiado({ name: plano.nome }, true, plano.pronto);
}
function otmTelaComparar() {
  return `<div class="otm-comparar otm-solta" id="otm-comparar"><p class="otm-explica">Escolha dois arquivos fatiados no Bambu Studio (.gcode.3mf ou o projeto salvo depois de fatiar).
      Para comparar: o original e a cópia, fatiados na mesma máquina, com o mesmo material e as mesmas peças (o original da P2S compara com a cópia A1 ou A1 mini). Para o produto: as cópias da A1 e da A1 mini, fatiadas.
      ${otmEhToque() ? '' : 'Dá para arrastar os dois arquivos para cá.'}</p>
    <div class="otm-lugares">${otmLugarHTML(0)}${otmLugarHTML(1)}</div></div>${otmCompResultadoHTML()}`;
}
function otmCompResultadoHTML() {
  const [a, b] = otmComp;
  if (!otmLidoPronto(a) && !otmLidoPronto(b)) return '';
  let h = '';
  if (otmLidoPronto(a) && otmLidoPronto(b)) {
    const motivos = otmMotivosNaoCompara(a, b), duas = OTM_MAQ[a.motor.maquina] && OTM_MAQ[b.motor.maquina] && a.motor.maquina !== b.motor.maquina;
    h += motivos.length ? `<div class="panel otm-aviso" id="otm-nao-compara"><h2>Não dá para comparar estes dois</h2><ul class="otm-lista">${motivos.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
      <p class="hint">Para comparar, fatie os dois na mesma máquina, com o mesmo material e as mesmas peças.${duas ? ' A A1 e a A1 mini servem juntas para o produto: vale o maior tempo das duas.' : ''}</p></div>`
      : otmDiferencaHTML(a, b);
  }
  return h + otmUsarHTML();
}

/* ---------- Escolher o produto (Usar no produto e Guardar no produto) ---------- */
function otmProdutoDaOrigem() { const o = otmAtual.origem; return (o && o.tipo === 'produto' && o.produtoId && byId('produtos', o.produtoId)) || null; }
function otmEscolherProdutoPara(tipo) {
  otmAcaoProduto = { tipo: tipo === 'guardar' ? 'guardar' : 'usar' };
  const lista = [...(S.produtos || [])].filter(p => p && p.id).sort((x, y) => String(x.nome || '').localeCompare(String(y.nome || ''), 'pt-BR', { sensitivity: 'base' }));
  const usar = otmAcaoProduto.tipo === 'usar', titulo = usar ? 'Usar no produto' : 'Guardar no produto';
  const novo = usar ? `<div class="inline otm-novo"><button type="button" class="btn ghost" data-id="" onclick="otmProdutoEscolhido(this.dataset.id)">+ Novo produto</button></div>` : '';
  if (!lista.length) {
    abrirModal(`<p>Nenhum produto cadastrado.</p>${usar ? novo : '<p class="hint">Cadastre o produto em Produtos e guarde as cópias depois.</p>'}
      <div class="actions"><button type="button" class="btn ghost" onclick="fecharModal()">Fechar</button></div>`, { title: titulo });
    return;
  }
  const linhas = lista.map(p => `<li class="otm-prod" data-busca="${esc(otmNorm(p.nome + ' ' + (p.categoria || '')))}"><div><b>${esc(p.nome || 'Produto')}</b>
      <small>${esc([p.categoria, p.arquivoA1 || p.arquivoA1mini ? 'já tem cópias guardadas' : ''].filter(Boolean).join(' · '))}</small></div>
      <button type="button" class="btn sm" data-id="${esc(p.id)}" onclick="otmProdutoEscolhido(this.dataset.id)">Escolher</button></li>`).join('');
  abrirModal(`${novo}${lista.length > 6 ? `<div class="otm-filtro"><label for="otmBuscaProd">Buscar produto</label><input id="otmBuscaProd" type="search" autocomplete="off" oninput="otmFiltrarProdutos(this.value)"></div>` : ''}
    <ul class="lista otm-prods">${linhas}</ul>`, { title: titulo });
}
function otmProdutoEscolhido(id) {
  const A = otmAcaoProduto;
  if ($('#modal.open')) fecharModal();
  if (!A) return;
  if (A.tipo === 'guardar') otmGuardarEm(id); else otmUsarNoProduto(id);
}

/* ---------- Guardar no produto (pergunta 4; planoCorrigido passo 5) ----------
   As cópias geradas (até 50 MB cada) vão para o bucket "arquivos", pasta otimizados/, pelo enviarArquivo; o produto ganha arquivoA1 e
   arquivoA1mini ({ path, nome, tamanho }) e otimizacao (o resumo pequeno da última otimização, API-PAGINA.md seção 14). Só os campos novos
   vão ao banco (put grava só o que mudou). A cópia de uma máquina que não saiu desta vez fica como estava no produto. */
function otmGuardarHTML() {
  const A = otmAtual;
  if (A.fase !== 'pronto') return '';
  const geradas = A.copias.filter(c => c && c.estado === 'gerada' && c.bytes && c.bytes.length);
  if (!geradas.length) return '';
  const grandes = geradas.filter(c => c.bytes.length > OTM_LIMITE_GUARDAR), cabem = geradas.filter(c => c.bytes.length <= OTM_LIMITE_GUARDAR);
  const prod = otmProdutoDaOrigem(), parado = A.velhas || A.trabalhando || A.pendente || otmGuardando, des = parado ? ' disabled' : '';
  const rot = c => (OTM_MAQ[c.maquina] ? OTM_MAQ[c.maquina].rotulo : String(c.maquina));
  const ficam = OTM_MAQUINAS.filter(m => !cabem.some(c => c.maquina === m)).map(m => OTM_MAQ[m].rotulo);
  const bts = !cabem.length ? '' : prod ? `<button type="button" class="btn" id="otm-bt-guardar" data-id="${esc(prod.id)}" onclick="otmGuardarEm(this.dataset.id)"${des}>Guardar no produto ${esc(otmTexto(prod.nome, 60))}</button>
      <button type="button" class="btn ghost" onclick="otmEscolherProdutoPara('guardar')"${des}>Outro produto</button>`
    : `<button type="button" class="btn" id="otm-bt-guardar" onclick="otmEscolherProdutoPara('guardar')"${des}>Guardar num produto</button>`;
  return `<div class="panel otm-guardar" id="otm-guardar"><h2>Guardar no produto</h2>
    ${cabem.length ? `<p>Guarda ${cabem.length === 2 ? 'as duas cópias (A1 e A1 mini)' : 'a cópia ' + esc(rot(cabem[0]))} e o resumo desta otimização dentro do produto, para baixar quando for imprimir.${ficam.length ? ' A cópia ' + esc(ficam.join(' e ')) + ' que já estiver no produto fica como está.' : ''}</p>` : ''}
    ${grandes.map(c => `<p class="aviso">A cópia ${esc(rot(c))} tem ${esc(otmMB(c.bytes.length))}: passa de 50 MB e não dá para guardar no produto. Use Baixar.</p>`).join('')}
    ${otmGuardando ? '<p class="otm-lendo" role="status" aria-live="polite">Guardando as cópias…</p>' : ''}
    ${bts ? `<div class="inline">${bts}</div>` : ''}
    <p class="hint">${DEMO ? 'No modo demonstração, os arquivos ficam só até recarregar a página.' : 'Fica no Nexos (só a equipe vê).'} O tempo e o filamento vão para o produto pela aba Comparar, com o arquivo fatiado.</p></div>`;
}
async function otmGuardarEm(id) {
  otmAcaoProduto = null;
  if (otmGuardando) return;
  const A = otmAtual;
  if (!byId('produtos', id)) { toast('Este produto não existe mais.', 'bad'); return; }
  if (A.velhas || A.trabalhando || A.pendente || A.fase !== 'pronto') { toast('Espere as cópias ficarem prontas com as escolhas de agora.', 'warn'); return; }
  const cabem = A.copias.filter(c => c && c.estado === 'gerada' && c.bytes && c.bytes.length && c.bytes.length <= OTM_LIMITE_GUARDAR);
  if (!cabem.length) { toast('Nenhuma cópia cabe no produto (até 50 MB cada). Use Baixar.', 'bad'); return; }
  // o arquivo e as escolhas destas cópias, guardados antes do envio: uma escolha mudada (ou outro arquivo aberto) no meio refaz as cópias da tela,
  // mas o resumo do produto tem que dizer como foram feitas as que subiram
  const foto = { analise: A.analise || {}, escolhas: JSON.parse(JSON.stringify(A.escolhas)), nome: A.arquivo ? String(A.arquivo.name || '') : '' };
  otmGuardando = true;
  otmRedesenhar(true);
  const enviados = {};
  try {
    for (const c of cabem) enviados[c.maquina] = await enviarArquivo(new File([c.bytes], String(c.nome || 'copia-' + c.maquina + '.3mf'), { type: 'model/3mf' }), 'otimizados');
  } catch (e) {
    otmGuardando = false;
    removerArquivos(Object.values(enviados).map(x => x.path));
    otmRedesenhar(true);
    toast('Não consegui guardar as cópias agora. Confira a internet e tente de novo.', 'bad');
    return;
  }
  otmGuardando = false;
  const p = byId('produtos', id);
  if (!p) { removerArquivos(Object.values(enviados).map(x => x.path)); otmRedesenhar(true); toast('O produto foi excluído enquanto as cópias eram guardadas. Nada foi guardado.', 'bad'); return; }
  const rec = Object.assign({}, p, { otimizacao: otmResumoParaProduto(p, cabem, foto) }), velhos = [];
  OTM_MAQUINAS.forEach(m => {
    if (!enviados[m]) return;
    const antes = p['arquivo' + m];
    if (antes && antes.path && antes.path !== enviados[m].path) velhos.push(String(antes.path));
    rec['arquivo' + m] = enviados[m];
  });
  put('produtos', rec);
  // as cópias de antes saem do bucket: só arquivos da pasta otimizados/ que nenhum outro produto usa (otmCaminhosParaApagar)
  removerArquivos(otmCaminhosParaApagar(velhos, p.id));
  otmRedesenhar(true);
  toast('Guardado no produto ' + otmTexto(p.nome, 60) + ': ' + cabem.map(c => 'cópia ' + OTM_MAQ[c.maquina].rotulo).join(' e ') + ' e o resumo desta otimização.');
}
/* O resumo pequeno da última otimização (API-PAGINA.md, seção 14), com o copia.receita de cada cópia guardada (a aba Comparar confere o fatiado
   por ele depois) e os textos cortados. A cópia de antes de uma máquina que não veio desta vez fica com o resumo dela.
   foto: { analise, escolhas, nome } do arquivo, tirados antes do envio (otmGuardarEm). */
function otmResumoParaProduto(p, guardadas, foto) {
  const a = foto.analise || {}, e = foto.escolhas, agora = new Date().toISOString();
  const textos = (v, n, max) => otmLista(v).filter(x => typeof x === 'string').slice(0, n).map(x => otmTexto(x, max));
  const antes = p.otimizacao && typeof p.otimizacao === 'object' ? otmLista(p.otimizacao.copias) : [];
  const original = otmTexto(a.nome || foto.nome || '', 160);
  const copias = OTM_MAQUINAS.map(m => {
    const c = guardadas.find(x => x.maquina === m);
    if (!c) { const velha = antes.find(x => x && x.maquina === m); return velha && p['arquivo' + m] ? velha : null; }
    return { maquina: m, nome: otmTexto(c.nome, 160), em: agora, original, estado: String(c.estado || ''), semPendencia: c.semPendencia !== undefined ? !!c.semPendencia : !!c.pronta,
      giro: num(c.giro), cabe: c.cabe === true, mudou: textos(otmLista(c.mudou).map(x => x && x.texto), 10, 160), riscos: textos(c.riscos, 5, 200),
      perguntas: otmLista(c.perguntas).map(q => otmTexto(q && q.id, 60)).slice(0, 6), escada: Object.assign({ estrutura: false, aberto: false, fatiado: false, impresso: false }, c.escada || {}),
      receita: c.receita && typeof c.receita === 'object' && !Array.isArray(c.receita) ? c.receita : null };
  }).filter(Boolean);
  return { versao: 1, em: agora, original: { nome: original, sha256: String(a.sha256 || '').slice(0, 64), maquina: String(a.maquina || ''), tipo: String(a.tipo || '') },
    escolhas: { camada: String(e.camada || ''), material: otmTexto(e.material || '', 80), referencia: false, manterSuporte: !!e.manterSuporte, girar: e.girar !== false,
      manterPrimeiraCamada: !!e.manterPrimeiraCamada }, copias };
}
/* Os caminhos das cópias que podem sair do bucket: só um arquivo direto da pasta otimizados/ que nenhum OUTRO produto usa. O Duplicar de uma aba
   ainda na 27 copia arquivoA1 e arquivoA1mini (dois produtos com o mesmo arquivo), e um backup pode trazer um caminho torto (o Modelo 3D de
   outro produto, por exemplo): nos dois casos, nada que outro produto usa é apagado. menosId: o produto que está largando o arquivo. */
function otmCaminhosParaApagar(paths, menosId) {
  const usados = new Set();
  (S.produtos || []).forEach(x => {
    if (x && String(x.id) !== String(menosId)) OTM_MAQUINAS.forEach(m => { const a = x['arquivo' + m]; if (a && a.path) usados.add(String(a.path)); });
  });
  return [...new Set(otmLista(paths).filter(Boolean).map(String))].filter(x => OTM_CAMINHO_OTIMIZADO.test(x) && !usados.has(x));
}
/* Excluir o produto (views-cadastros.js, cadExcluirProduto): as cópias guardadas que saem do bucket junto com ele. */
const otmArquivosDoProduto = p => (p ? otmCaminhosParaApagar(OTM_MAQUINAS.map(m => p['arquivo' + m] && p['arquivo' + m].path), p.id) : []);
/* A janela do produto mostra as cópias guardadas com Baixar e o resumo da última otimização (views-cadastros.js, cadCamposProduto, chama). */
function otmCamposDoProduto(p) {
  if (!p || !p.id || !OTM_MAQUINAS.some(m => p['arquivo' + m] && p['arquivo' + m].path)) return [];
  const R = p.otimizacao && typeof p.otimizacao === 'object' ? p.otimizacao : {}, copias = otmLista(R.copias);
  const linhas = OTM_MAQUINAS.map(m => {
    const a = p['arquivo' + m], c = copias.find(x => x && x.maquina === m) || {};
    if (!a || !a.path) return `<li data-maquina="${m}"><div><b>Cópia ${OTM_MAQ[m].rotulo}</b><small>nenhuma cópia guardada</small></div></li>`;
    const sub = [a.nome, a.tamanho ? tamanhoFmt(a.tamanho) : '', otmDataBR(c.em) ? 'guardada em ' + otmDataBR(c.em) : ''].filter(Boolean).map(x => esc(otmTexto(String(x), 160))).join(' · ');
    return `<li data-maquina="${m}"><div><b>Cópia ${OTM_MAQ[m].rotulo}</b><small>${sub}</small></div>
      <button type="button" class="btn ghost sm" data-id="${esc(p.id)}" data-m="${m}" onclick="otmBaixarDoProduto(this.dataset.id, this.dataset.m)">Baixar</button></li>`;
  }).join('');
  const es = R.escolhas && typeof R.escolhas === 'object' ? R.escolhas : null;
  const resumo = [otmDataBR(R.em) ? 'Última otimização em ' + otmDataBR(R.em) : '', R.original && R.original.nome ? 'de ' + R.original.nome : '',
    es ? (es.camada === 'arquivo' ? 'camada do arquivo' : es.camada ? 'camada ' + otmNumBR(es.camada) + ' mm' : 'camada da regra') : '', es && es.material ? 'material ' + es.material : '']
    .filter(Boolean).map(x => esc(otmTexto(String(x), 160))).join(' · ');
  const mudou = copias.filter(c => c && OTM_MAQ[c.maquina] && otmLista(c.mudou).length).map(c => `<details class="otm-det"><summary>O que mudou na cópia ${OTM_MAQ[c.maquina].rotulo}</summary>
    <ul class="otm-lista">${otmLista(c.mudou).slice(0, 10).map(t => `<li>${esc(otmTexto(t, 200))}</li>`).join('')}</ul></details>`).join('');
  return [{ type: 'html', html: `<div class="otm-guardadas" id="otm-guardadas"><label>Cópias otimizadas</label><ul class="lista">${linhas}</ul>
    ${resumo ? `<p class="hint">${resumo}</p>` : ''}${mudou}</div>` }];
}
function otmBaixarDoProduto(id, m) {
  const p = byId('produtos', id), a = p && OTM_MAQ[m] ? p['arquivo' + m] : null;
  if (!a || !a.path || !OTM_CAMINHO_OTIMIZADO.test(String(a.path))) { toast('Esta cópia não está guardada no produto.', 'bad'); return; }
  baixarArquivo(String(a.path), String(a.nome || 'copia-' + m + '.3mf'));
}

/* ---------- Aba Ajustes: as máquinas ensinadas, as regras do prompt e o suporte por material ---------- */
function otmTelaAjustes() {
  if (otmRascunho) {   // tira do rascunho o que já ficou igual ao valor salvo (também o que chegou do outro aparelho)
    otmTodosCampos().forEach(f => { if (f.k in otmRascunho && otmIgualAoSalvo(f, otmRascunho[f.k])) delete otmRascunho[f.k]; });
    if (!Object.keys(otmRascunho).length) otmRascunho = null;
  }
  return otmPainelMaquinas() + otmPainelRegras() + otmPainelSuporte() + otmPainelDevolvido();
}

/* "Conferir o que o Bambu Studio desfez" (planoCorrigido passo 3): a cópia que a página gerou e o arquivo que o dono salvou depois de abrir no
   Bambu Studio. O motor compara chave a chave (otmCompararDevolvido) e a tela lista, em palavras,
   as regras da receita que voltaram, a máquina que mudou, as peças e o que sumiu; o resto fica em "Outras mudanças". */
function otmPainelDevolvido() {
  const D = otmDev, des = D.trabalhando ? ' disabled' : '';
  const escolha = (k, rot, ajuda) => {
    const f = D[k];
    return `<div class="otm-dev-arq" data-k="${k}"><div class="otm-arq-nome"><b>${rot}</b><small>${f ? esc(otmTexto(f.name, 140)) + ' · ' + esc(tamanhoFmt(f.size)) : esc(ajuda)}</small></div>
      <button type="button" class="btn${f ? ' ghost' : ''}" data-k="${k}" onclick="otmDevEscolher(this.dataset.k)"${des}>${f ? 'Trocar' : 'Escolher'}</button>
      <input type="file" id="otm-dev-${k}" accept=".3mf" hidden data-k="${k}" onchange="otmDevArquivo(this)"></div>`;
  };
  return `<div class="panel otm-devolvido" id="otm-devolvido"><h2>Conferir o que o Bambu Studio desfez</h2>
    <p class="otm-explica">Abra a cópia no Bambu Studio, salve o projeto com outro nome e escolha os dois aqui. A página compara as configurações e diz se alguma regra da receita voltou.</p>
    ${escolha('copia', 'A cópia que a página gerou', 'o .3mf baixado daqui')}${escolha('salvo', 'O arquivo salvo no Bambu Studio', 'o mesmo projeto, salvo depois de abrir')}
    ${D.trabalhando ? '<p class="otm-lendo" role="status" aria-live="polite">Comparando…</p>' : ''}${D.erro ? `<p class="neg">${esc(D.erro)}</p>` : ''}
    ${D.resultado ? otmDevResultadoHTML(D.resultado) : ''}</div>`;
}
function otmDevEscolher(k) { const el = $('#otm-dev-' + (k === 'salvo' ? 'salvo' : 'copia')); if (el && !otmDev.trabalhando) { el.value = ''; el.click(); } }
function otmDevArquivo(input) {
  const k = input && input.dataset.k, f = input && input.files && input.files[0];
  if (!f || (k !== 'copia' && k !== 'salvo') || otmDev.trabalhando) return;
  if (!/\.3mf$/i.test(String(f.name || ''))) { toast('Escolha o projeto .3mf: a cópia e o arquivo salvo pelo Bambu Studio.', 'bad'); return; }
  otmDev[k] = f; otmDev.resultado = null; otmDev.erro = '';
  if (otmDev.copia && otmDev.salvo) otmDevComparar(); else otmRedesenhar(true);
}
async function otmDevComparar() {
  const D = otmDev, copia = D.copia, salvo = D.salvo;
  if (!copia || !salvo || D.trabalhando) return;
  const cli = otmClienteDoEnsino();
  if (!cli) { D.erro = 'Este navegador não consegue ler o arquivo aqui. Atualize o navegador ou use o computador.'; otmRedesenhar(true); return; }
  Object.assign(D, { trabalhando: true, resultado: null, erro: '' });
  otmRedesenhar(true);
  const r = await cli.compararDevolvido(copia, salvo);
  D.trabalhando = false;
  otmLiberarAux();
  if (otmDev !== D || D.copia !== copia || D.salvo !== salvo) return;
  if (r && r.ok && r.resultado && typeof r.resultado === 'object') D.resultado = r.resultado;
  else D.erro = otmTexto((r && r.erro) || 'Não consegui comparar agora. Tente de novo.', 600);
  otmRedesenhar(true);
}
/* O resultado em palavras (os textos vêm do motor e podem trazer nomes do 3MF: sempre por esc()). */
function otmDevResultadoHTML(R) {
  const voltou = otmLista(R.receitaVoltou), maq = otmLista(R.maquinaMudou), sumiu = otmLista(R.sumiu).filter(x => typeof x === 'string'), pecas = R.pecas && R.pecas.texto ? [R.pecas.texto] : [];
  const m = OTM_MAQ[R.maquinaSalvo] ? OTM_MAQ[R.maquinaSalvo].rotulo : '';
  const partes = [voltou.length ? otmPlural(voltou.length, 'regra da receita voltou', 'regras da receita voltaram') : '', maq.length ? 'a máquina mudou' : '',
    pecas.length ? 'as peças nas placas mudaram' : '', sumiu.length ? 'parte do projeto sumiu' : ''].filter(Boolean);
  const titulo = R.passou ? `<b>Nada da receita voltou.</b> ${m ? 'A máquina continua a ' + esc(m) : 'A máquina continua a mesma'}${R.pecas ? ', com ' + esc(otmPlural(R.pecas.salvo, 'peça', 'peças')) + ' nas placas' : ''}.`
    : `<b>O Bambu Studio desfez parte da cópia:</b> ${esc(partes.join(', '))}.`;
  const bloco = (rot, itens) => (itens.length ? `<p class="otm-rot">${rot}</p><ul class="otm-lista">${itens.map(t => `<li>${esc(otmTexto(String(t || ''), 600))}</li>`).join('')}</ul>` : '');
  const outras = otmLista(R.outras), nOutras = num(R.nOutras), nFormato = num(R.nFormato), v = R.versoes || {};
  return `<div class="otm-dev-res ${R.passou ? 'ok' : 'ruim'}" id="otm-dev-res" data-passou="${R.passou ? 1 : 0}"><p>${titulo}</p>
    ${bloco('Regras da receita que voltaram', voltou.map(x => x && x.texto))}${bloco('A máquina mudou', maq.map(x => x && x.texto))}${bloco('Peças', pecas)}${bloco('O que sumiu', sumiu)}
    ${nOutras || nFormato ? `<details class="otm-det"><summary>Outras mudanças do Bambu Studio (${nf(nOutras)}${nFormato ? '; mais ' + nf(nFormato) + ' só de formato' : ''})</summary>
      <ul class="otm-lista">${outras.map(x => `<li>${esc(otmTexto(String((x && x.texto) || ''), 300))}</li>`).join('')}${nOutras > outras.length ? `<li class="muted">e mais ${nf(nOutras - outras.length)}</li>` : ''}</ul></details>` : ''}
    <p class="hint">Cópia salva pelo Bambu Studio ${esc(otmTexto(v.copia || '?', 30))}; arquivo salvo no Bambu Studio ${esc(otmTexto(v.salvo || '?', 30))}. Esta conferência olha a configuração:
      o suporte e o topo ainda se conferem na prévia do fatiado.</p></div>`;
}

/* Máquinas ensinadas: o perfil completo de cada máquina vem de um projeto salvo pelo Bambu Studio do dono (ensinar-A1.3mf e ensinar-A1mini.3mf).
   O motor confere a impressão digital (impressora e modelo oficiais, mesa, bico 0,4, processo e impressora sem mudanças, o filamento da posição 1
   e a versão) e devolve o perfil, que vai para o bucket "arquivos" (pasta otimizador/, com a máquina, a versão e a data no nome). A Configuração
   guarda só o caminho, a impressão digital e a data (otmPerfil<máquina>, ...Digital e ...Em): ensinar num computador vale no outro. */
function otmPainelMaquinas() {
  const E = otmEnsino;
  const maquinas = OTM_MAQUINAS.map(m => {
    const path = String(S.config['otmPerfil' + m] || ''), em = otmDataBR(S.config['otmPerfil' + m + 'Em']);
    const c = otmEnsinadosCache[m] && otmEnsinadosCache[m].path === path ? otmEnsinadosCache[m] : null;
    const linhas = path ? [otmDigitalResumo(otmDigital(m)), c && c.nomes.length ? 'Materiais: ' + c.nomes.join(', ') : '', c && c.processos.length ? 'Processos: ' + c.processos.join(', ') : ''] : [];
    return `<li data-maquina="${m}"><div class="otm-maq"><div><b>${OTM_MAQ[m].rotulo}</b> ${path ? selo('Ensinada' + (em ? ' em ' + em : ''), 'ok') : selo('Ainda não ensinada', 'warn')}</div>
      ${linhas.filter(Boolean).map(t => `<small>${esc(otmTexto(t, 300))}</small>`).join('')}</div></li>`;
  }).join('');
  const lendo = E.trabalhando ? `<div class="otm-ensinando" id="otm-ensinando" role="status" aria-live="polite"><b>Lendo ${esc(otmTexto(E.nome, 120))}…</b>
    <span class="muted">O motor confere a impressora, a mesa, o bico e a versão.</span></div>` : '';
  return `<div class="panel otm-solta" id="otm-maquinas"><h2>Máquinas ensinadas</h2>
    <p class="otm-explica">Ensine as duas para cada cópia sair com o perfil completo da máquina. No Bambu Studio, salve um projeto com a impressora oficial
      (Bambu Lab A1 0.4 nozzle ou Bambu Lab A1 mini 0.4 nozzle), o processo oficial sem mudanças e o seu filamento (por exemplo, o PETG que você usa) na posição 1. Depois escolha os dois aqui:
      ensinar-A1.3mf e ensinar-A1mini.3mf.</p>
    <ul class="lista otm-maqs">${maquinas}</ul>
    <div class="otm-ensinar-bts"><button type="button" class="btn" id="otm-bt-ensinar" onclick="otmEnsinarEscolher()"${E.trabalhando ? ' disabled' : ''}>Escolher os projetos de ensinar</button>
      ${otmEhToque() ? '' : '<span class="muted">ou arraste os dois arquivos para cá</span>'}</div>
    <input type="file" id="otm-ensinar-arquivo" accept=".3mf" multiple hidden onchange="otmEnsinarEscolhidos(this)">
    ${lendo}${E.resultados.map(otmResultadoEnsinoHTML).join('')}
    <p class="hint">O perfil fica guardado no Nexos (só a equipe vê) e vale nos dois computadores. Os materiais ensinados aparecem na escolha do material, na aba Otimizar.
      Atualizou o Bambu Studio? Ensine de novo.</p></div>`;
}
/* O que o motor reconheceu num projeto de ensinar (ou por que recusou). Tudo o que veio do 3MF passa por esc(). */
function otmResultadoEnsinoHTML(r) {
  if (!r.ok) return `<div class="otm-reconhecido otm-ruim" data-ok="0"><p><b>${esc(otmTexto(r.nome, 120))}</b>: não deu para ensinar.</p>
    <p>${esc(r.erro)}</p></div>`;
  const d = r.digital || {}, M = OTM_MAQ[r.maquina];
  const linha = (rot, txt) => (txt ? `<dt>${rot}</dt><dd>${esc(otmTexto(String(txt), 300))}</dd>` : '');
  return `<div class="otm-reconhecido" data-ok="1" data-maquina="${esc(r.maquina)}"><p><b>${esc(otmTexto(r.nome, 120))}</b>: reconheci a ${esc(M.rotulo)}.
      ${DEMO ? 'No modo demonstração, o perfil fica só até recarregar a página.' : 'Ficou guardado e vale também no outro computador.'}</p>
    <dl class="otm-dl">${linha('Impressora', [d.printer_settings_id, d.printer_model ? '(' + d.printer_model + ')' : ''].filter(Boolean).join(' '))}
      ${linha('Mesa', num(d.mesa) ? nf(d.mesa) + ' × ' + nf(d.mesa) + ' mm, altura ' + nf(num(d.altura) || num(d.mesa)) + ' mm' : '')}
      ${linha('Bico', d.bico ? otmNumBR(d.bico) + ' mm' : '')}${linha('Mudanças', d.posicoesVazias === true ? 'Processo e impressora sem mudanças' : '')}
      ${linha('Filamento na posição 1', d.filamento1)}${linha('Bambu Studio', r.versao)}
      ${linha('Processos guardados', r.processos.join(', '))}${linha('Materiais guardados', r.filamentos.join(', '))}</dl>
    ${r.avisos.length ? `<ul class="otm-lista otm-avisos">${r.avisos.slice(0, 6).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
}
const otmDataBR = iso => { const d = new Date(String(iso || '')); return iso && !isNaN(d) ? d.toLocaleDateString('pt-BR') : ''; };
const otmCarimbo = d => { const p = n => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()); };
/* A impressão digital guardada na Configuração: um texto JSON pequeno com o que o motor conferiu no projeto de ensinar. */
function otmDigitalTexto(dig, versao) {
  const t = v => otmTexto(String(v ?? ''), 120);
  return JSON.stringify({ impressora: t(dig.printer_settings_id), modelo: t(dig.printer_model), mesa: num(dig.mesa), altura: num(dig.altura), bico: t(dig.bico),
    semMudancas: dig.posicoesVazias === true, filamento1: t(dig.filamento1), versao: t(versao || dig.versao) });
}
function otmDigital(m) {
  try { const o = JSON.parse(String(S.config['otmPerfil' + m + 'Digital'] || '')); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (e) { return null; }
}
function otmDigitalResumo(d) {
  if (!d) return '';
  return [d.impressora, num(d.mesa) ? 'mesa ' + nf(d.mesa) + ' mm' : '', d.bico ? 'bico ' + otmNumBR(d.bico) + ' mm' : '', d.filamento1 ? d.filamento1 + ' na posição 1' : '',
    d.versao ? 'Bambu Studio ' + d.versao : ''].filter(Boolean).map(x => otmTexto(String(x), 120)).join(' · ');
}
/* Aba Ajustes: lê os perfis ensinados que ainda não foram lidos, para mostrar os materiais e os processos (um pedido por caminho). */
function otmPedirPerfisDaTela() {
  OTM_MAQUINAS.forEach(m => {
    const path = String(S.config['otmPerfil' + m] || ''), c = otmEnsinadosCache[m];
    if (!path || (c && c.path === path) || otmPerfisPedidos.has(path)) return;
    otmPerfisPedidos.add(path);
    otmLerPerfil(m).then(r => { if (r && otmAba === 'ajustes') otmRedesenhar(); });
  });
}

/* Ensinar: um ou mais projetos de uma vez (os dois arquivos de ensinar), um de cada vez no motor do ensinar. */
function otmEnsinarEscolher() { const i = $('#otm-ensinar-arquivo'); if (i && !otmEnsino.trabalhando) { i.value = ''; i.click(); } }
function otmEnsinarEscolhidos(input) { const fs = input && input.files ? [...input.files] : []; if (fs.length) otmEnsinarArquivos(fs); }
function otmClienteDoEnsino() {
  if (!otmClienteEnsino && typeof otmCriarCliente === 'function') {
    otmClienteEnsino = otmCriarCliente(() => new Worker('js/otimizador-worker.js?v=' + VERSAO), { tempoLimite: otmEhCelular() ? 300000 : 180000 });
  }
  return otmClienteEnsino;
}
/* O projeto de ensinar antes de ir para o motor: '' (pode ir) ou o motivo (os mesmos limites de tamanho da aba Otimizar). */
function otmProblemaDoEnsinar(arq, celular = otmEhCelular()) {
  const nome = String((arq && arq.name) || ''), tam = Number(arq && arq.size) || 0, lim = celular ? OTM_LIMITE_ARQUIVO.celular : OTM_LIMITE_ARQUIVO.computador;
  if (/\.gcode\.3mf$/i.test(nome)) return 'Para ensinar a máquina, envie o projeto (.3mf) salvo pelo Bambu Studio, não o arquivo fatiado.';
  if (!/\.3mf$/i.test(nome)) return 'Escolha o projeto de ensinar salvo pelo Bambu Studio (arquivo .3mf).';
  if (!(tam > 0)) return 'O arquivo está vazio.';
  if (tam > lim) return 'Este arquivo tem ' + otmMB(tam) + ', mais do que a página lê ' + (celular ? 'no celular (até ' + otmMB(lim) + '). Use o computador.' : '(até ' + otmMB(lim) + ').');
  return '';
}
async function otmEnsinarArquivos(lista) {
  const arqs = [...(lista || [])].filter(Boolean);
  if (!arqs.length) return;
  if (otmEnsino.trabalhando) { toast('Espere terminar o projeto que está sendo lido.', 'warn'); return; }
  if (arqs.length > 4) { toast('No máximo 4 projetos de cada vez: usei os 4 primeiros.', 'warn'); arqs.length = 4; }
  otmEnsino = { trabalhando: true, nome: '', resultados: [] };
  for (const f of arqs) {
    otmEnsino.nome = String(f.name || 'projeto.3mf');
    otmRedesenhar(true);
    let r;
    try { r = await otmEnsinarUm(f); } catch (e) { r = { nome: otmEnsino.nome, ok: false, erro: 'Não consegui ler este projeto agora. Tente de novo.' }; }
    otmEnsino.resultados.push(r);
  }
  otmEnsino.trabalhando = false; otmEnsino.nome = '';
  // fecha o motor do ensinar: sem pedido na fila, o cancelar só libera a memória (o próximo ensinar abre outro)
  if (otmClienteEnsino && !otmClienteEnsino.ocupado()) otmClienteEnsino.cancelar();
  const bons = otmEnsino.resultados.filter(r => r.ok), ruins = otmEnsino.resultados.length - bons.length;
  otmRedesenhar(true);
  if (bons.length) {
    toast((bons.length === 1 ? 'Máquina ensinada: ' : 'Máquinas ensinadas: ') + bons.map(r => OTM_MAQ[r.maquina].rotulo).join(' e ') + '.' +
      (ruins ? ' ' + otmPlural(ruins, 'arquivo não serviu', 'arquivos não serviram') + ': veja o motivo.' : ''), ruins ? 'warn' : '');
    otmRefazerSeAberto();
  } else toast(arqs.length === 1 ? 'Este projeto não serviu para ensinar: veja o motivo.' : 'Nenhum projeto serviu para ensinar: veja o motivo.', 'bad');
}
async function otmEnsinarUm(f) {
  const nome = String((f && f.name) || 'projeto.3mf'), falhou = erro => ({ nome, ok: false, erro: otmTexto(String(erro || ''), 600) });
  const problema = otmProblemaDoEnsinar(f);
  if (problema) return falhou(problema);
  const cli = otmClienteDoEnsino();
  if (!cli) return falhou('Este navegador não consegue ler o projeto aqui. Atualize o navegador ou use o computador.');
  const quando = new Date(), celular = otmEhCelular();
  const r = await cli.ensinar(f, { quando, celular, nome });
  let e = r && r.ok && r.ensinado && r.ensinado.ok ? r.ensinado : null;
  if (!e) return falhou((r && r.erro) || 'Não consegui ler este projeto agora. Tente de novo.');
  const m = e.maquina;
  if (!OTM_MAQ[m]) return falhou('Não reconheci a máquina deste projeto.');
  // a máquina já tinha perfil: ensina de novo juntando com ele (mesma versão do Bambu Studio: o motor junta processos e filamentos; versão
  // nova: fica só o novo, e o motor avisa)
  const antigo = await otmLerPerfil(m);
  if (antigo) {
    const r2 = await cli.ensinar(f, { quando, celular, nome, juntarCom: antigo.json });
    if (r2 && r2.ok && r2.ensinado && r2.ensinado.ok && r2.ensinado.maquina === m) e = r2.ensinado;
  }
  const json = typeof e.json === 'string' ? e.json : '';
  if (!json || json.length > 8 * OTM_MB) return falhou('O perfil lido deste projeto não serve. Salve o projeto de novo no Bambu Studio.');
  const perfil = e.perfil && typeof e.perfil === 'object' ? e.perfil : {};
  const dig = perfil.impressaoDigital && typeof perfil.impressaoDigital === 'object' ? perfil.impressaoDigital : {};
  const versao = otmTexto(String(perfil.versao || dig.versao || ''), 40);
  let enviado = null;
  try {
    enviado = await enviarArquivo(new File([json], 'perfil-' + m + '-' + (versao || 'sem-versao') + '-' + otmCarimbo(quando) + '.json', { type: 'application/json' }), 'otimizador');
  } catch (x) { return falhou('Não consegui guardar o perfil agora. Confira a internet e ensine de novo.'); }
  const antes = String(S.config['otmPerfil' + m] || '');
  S.config['otmPerfil' + m] = enviado.path;
  S.config['otmPerfil' + m + 'Digital'] = otmDigitalTexto(dig, versao);
  S.config['otmPerfil' + m + 'Em'] = quando.toISOString();
  saveMeta('config');
  const c = { path: enviado.path, json, nomes: otmNomesDoPerfil(json), processos: otmProcessosDoPerfil(json) };
  otmEnsinadosCache[m] = c;
  // o perfil de antes sai do bucket: o novo já leva o que ele tinha (mesma versão) ou o substitui (versão nova). Só um arquivo da pasta
  // otimizador/: um caminho com ../ (de um backup ou do outro aparelho) nunca apaga nada fora dela
  if (antes && antes !== enviado.path && OTM_CAMINHO_PERFIL.test(antes)) removerArquivos([antes]);
  return { nome, ok: true, maquina: m, digital: dig, versao, processos: c.processos, filamentos: c.nomes,
    avisos: otmLista(e.avisos).filter(x => typeof x === 'string').map(x => otmTexto(x, 600)) };
}
/* As regras ou as máquinas ensinadas mudaram: as cópias à vista na aba Otimizar são refeitas com o que vale agora (o arquivo é o mesmo). */
function otmRefazerSeAberto() {
  const A = otmAtual;
  if (A.arquivo && A.analise && A.analise.suportada && A.fase === 'pronto') otmPedirRefazer();
}

/* As regras do prompt e o suporte por material: dois formulários com Salvar; o que a pessoa digita fica no rascunho até salvar. */
function otmPainelRegras() {
  const v = otmValoresDaTela();
  return `<form class="panel otm-form" id="otm-regras" onsubmit="otmSalvarCampos(event, 'regras')" oninput="otmRascunhar(event)" novalidate>
    <h2>Regras do prompt <small>valem para as próximas cópias</small></h2>
    <div class="grid3">${OTM_CAMPOS_REGRAS.map(f => otmCampoHTML(f, v[f.k])).join('')}</div>
    <p class="hint">As velocidades ficam como no arquivo. Paredes, preenchimento e camadas valem como teto: o que o autor deixou mais leve fica.</p>
    <div class="actions"><span class="aviso txt-sm" data-otm-rascunho="regras"${otmRascunhoDe('regras') ? '' : ' hidden'}>Há alterações que ainda não foram salvas.</span>
      <button type="button" class="btn ghost" id="otm-bt-padrao" onclick="otmVoltarPadrao()">Voltar ao padrão do prompt</button><button type="submit" class="btn">Salvar as regras</button></div></form>`;
}
function otmPainelSuporte() {
  const v = otmValoresDaTela();
  const mats = OTM_MATERIAIS_SUPORTE.map(mat => {
    const campos = otmCamposSuporte(mat), salvos = campos.filter(f => String(S.config[f.k] ?? '') !== '').length;
    return `<fieldset class="otm-sup-mat" data-mat="${mat}"><legend>${mat} ${salvos ? selo('Ajustado: ' + otmPlural(salvos, 'valor', 'valores'), 'ok') : selo('Suporte não ajustado', 'mute')}</legend>
      <div class="grid3">${campos.map(f => otmCampoHTML(f, v[f.k])).join('')}</div>
      ${salvos ? '' : `<p class="hint">Sem nenhum valor, a página não mexe no suporte do ${mat}.</p>`}</fieldset>`;
  }).join('');
  return `<form class="panel otm-form" id="otm-suporte" onsubmit="otmSalvarCampos(event, 'suporte')" oninput="otmRascunhar(event)" novalidate>
    <h2>Suporte por material</h2>
    <p class="hint">Vale só quando o arquivo já tem suporte. Campo vazio: aquele valor fica como está no arquivo.</p>
    <div class="otm-sup-mats">${mats}</div>
    <div class="actions"><span class="aviso txt-sm" data-otm-rascunho="suporte"${otmRascunhoDe('suporte') ? '' : ' hidden'}>Há alterações que ainda não foram salvas.</span>
      <button type="submit" class="btn">Salvar o suporte</button></div></form>`;
}
const otmTextoDoValor = (f, v) => (f.t === 'sim' ? v === true || v === 'true' || v === 1 : f.t === 'num' || f.t === 'int' ? (v === '' || v == null ? '' : paraCampo(v)) : String(v ?? ''));
function otmValoresDaTela() {
  const r = {};
  otmTodosCampos().forEach(f => { r[f.k] = otmRascunho && f.k in otmRascunho ? otmRascunho[f.k] : otmTextoDoValor(f, S.config[f.k]); });
  return r;
}
function otmCampoHTML(f, v) {
  const id = 'otm_' + f.k, hint = f.hint ? `<div class="hint">${esc(f.hint)}</div>` : '';
  if (f.t === 'sim') return `<div class="full"><label class="check"><input type="checkbox" name="${f.k}"${v ? ' checked' : ''}> <span>${esc(f.label)}</span></label>${hint}</div>`;
  if (f.t === 'um') {
    const ops = f.op.some(([x]) => x === v) ? f.op : [[String(v), String(v) + ' (fora da lista)']].concat(f.op);
    return `<div><label for="${id}">${esc(f.label)}</label><select name="${f.k}" id="${id}">${ops.map(([x, r]) => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select>${hint}</div>`;
  }
  const modo = f.t === 'texto' ? ' maxlength="120"' : f.min < 0 ? '' : ' inputmode="decimal"';
  return `<div><label for="${id}">${esc(f.label)}</label><input name="${f.k}" id="${id}" type="text" autocomplete="off"${modo}${f.vazio ? ' placeholder="sem ajuste"' : ''} value="${esc(v)}">${hint}</div>`;
}
const otmGrupoDoCampo = k => (/^otmSuporte/.test(k) ? 'suporte' : 'regras');
const otmRascunhoDe = g => Object.keys(otmRascunho || {}).some(k => otmGrupoDoCampo(k) === g);
function otmIgualAoSalvo(f, v) { const s = otmTextoDoValor(f, S.config[f.k]); return f.t === 'sim' ? !!v === s : String(v ?? '').trim() === s; }
/* Guarda o que a pessoa digita (a tela pode ser redesenhada por outra coisa, como o que chega do outro aparelho, sem perder o que foi escrito)
   e mostra o aviso de alterações que ainda não foram salvas. */
function otmRascunhar(ev) {
  const el = ev && ev.target, f = el && el.name ? otmTodosCampos().find(c => c.k === el.name) : null;
  if (!f) return;
  const v = f.t === 'sim' ? !!el.checked : String(el.value), d = Object.assign({}, otmRascunho);
  if (otmIgualAoSalvo(f, v)) delete d[f.k]; else d[f.k] = v;
  otmRascunho = Object.keys(d).length ? d : null;
  $$('[data-otm-rascunho]').forEach(x => { x.hidden = !otmRascunhoDe(x.dataset.otmRascunho); });
}
/* O valor de um campo como o motor aceita: { ok: true, valor } ou { ok: false, erro }. Vazio na tabela de suporte = sem ajuste (''). */
function otmLerCampo(f, el) {
  if (f.t === 'sim') return { ok: true, valor: !!el.checked };
  const t = String(el.value ?? '').trim();
  if (f.t === 'um') return f.op.some(([x]) => x === t) ? { ok: true, valor: t } : { ok: false, erro: f.label + ': escolha uma das opções da lista.' };
  if (f.t === 'texto') return t.length <= 120 ? { ok: true, valor: t } : { ok: false, erro: f.label + ': use no máximo 120 letras.' };
  const faixa = 'de ' + nf(f.min, 2) + ' a ' + nf(f.max, 2);
  if (!t) return f.vazio ? { ok: true, valor: '' } : { ok: false, erro: f.label + ': preencha com um número ' + faixa + '.' };
  const n = numTexto(t);
  if (!isFinite(n) || n < f.min - 1e-9 || n > f.max + 1e-9) return { ok: false, erro: f.label + ': use um número ' + faixa + '.' };
  if (f.t === 'int' && Math.abs(n - Math.round(n)) > 1e-9) return { ok: false, erro: f.label + ': use um número inteiro.' };
  return { ok: true, valor: f.t === 'int' ? Math.round(n) : Math.round(n * 1e6) / 1e6 };
}
const otmMesmoValor = (a, b) => (typeof a === 'boolean' ? a === (b === true || b === 'true' || b === 1)
  : typeof a === 'number' ? b !== '' && b != null && typeof b !== 'boolean' && Math.abs(a - num(b)) < 1e-9 : String(b ?? '') === a);
/* Salva só o que a pessoa mexeu (o rascunho) naquele formulário; o resto da Configuração fica como estiver (também o que veio do outro aparelho). */
function otmSalvarCampos(ev, grupo) {
  if (ev) ev.preventDefault();
  const form = ev && ev.target, campos = grupo === 'suporte' ? OTM_MATERIAIS_SUPORTE.flatMap(otmCamposSuporte) : OTM_CAMPOS_REGRAS;
  const mexidos = campos.filter(f => otmRascunho && f.k in otmRascunho), novos = {};
  for (const f of mexidos) {
    const el = campoDoForm(form, f.k), r = el ? otmLerCampo(f, el) : { ok: false, erro: f.label + ': campo não achado.' };
    if (!r.ok) { toast(r.erro, 'bad'); if (el) el.focus(); return; }
    if (!otmMesmoValor(r.valor, S.config[f.k])) novos[f.k] = r.valor;
  }
  if (otmRascunho) { mexidos.forEach(f => delete otmRascunho[f.k]); if (!Object.keys(otmRascunho).length) otmRascunho = null; }
  if (!Object.keys(novos).length) { render(); toast('Nada mudou.'); return; }
  Object.assign(S.config, novos);
  saveMeta('config');
  render();
  toast(grupo === 'suporte' ? 'Suporte por material salvo. Vale para as próximas cópias.' : 'Regras salvas. Valem para as próximas cópias.');
  otmRefazerSeAberto();
}
/* "Voltar ao padrão do prompt": as regras do prompt voltam aos padrões (os mesmos do motor, otmRegrasPadrao); a tabela de suporte fica. Desfazer por 8 s. */
function otmVoltarPadrao() {
  if (otmRascunho) { OTM_CAMPOS_REGRAS.forEach(f => delete otmRascunho[f.k]); if (!Object.keys(otmRascunho).length) otmRascunho = null; }
  const chaves = OTM_CAMPOS_REGRAS.map(f => f.k).filter(k => !otmMesmoValor(CONFIG_PADRAO[k], S.config[k]));
  if (!chaves.length) { render(); toast('As regras já estão no padrão do prompt.'); return; }
  const antes = {};
  chaves.forEach(k => { antes[k] = S.config[k]; });
  const marca = marcaDesfazer();
  chaves.forEach(k => { S.config[k] = CONFIG_PADRAO[k]; });
  saveMeta('config'); render(); otmRefazerSeAberto();
  avisoDesfazer('Regras de volta ao padrão do prompt (' + otmPlural(chaves.length, 'regra mudou', 'regras mudaram') + ').', marca, () => {
    Object.assign(S.config, antes); saveMeta('config'); render(); otmRefazerSeAberto(); toast('As regras de antes voltaram.');
  });
}
