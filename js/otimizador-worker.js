/* Nexos — Otimizador de Arquivos: o Web Worker inteiro, montado por testes/montar-worker.mjs a partir de
   otm-pacote.js + otm-otimizar.js + otm-estimar.js + otm-worker.js (nesta ordem). Não edite aqui: edite as partes e rode o montar-worker.mjs
   (o testes/rodar.mjs faz isso antes dos testes). */
/* Nexos — motor do Otimizador de Arquivos, parte 1: o pacote 3MF (sem tela).
   Lê o .3mf do Bambu Studio, mede as peças, calcula onde elas ficam nas placas de outra mesa (A1 de 256 mm,
   A1 mini de 180 mm), tira o que fica velho (prévias de placa e G-code) e grava a cópia. As partes que não
   mudam vão para a cópia com os mesmos bytes compactados do original; o arquivo do usuário nunca é alterado.
   Roda num Web Worker (sem DOM: o XML é lido como texto) e no Node 18 ou mais novo (testes). Usa só Blob,
   TextEncoder, TextDecoder, CompressionStream e DecompressionStream. Sem o formato 'deflate-raw' (Node 18 e
   navegadores antigos) descompacta pelo 'gzip' e compacta pelo 'deflate', ajustando os cabeçalhos; sem
   CompressionStream nenhum, grava as partes novas sem compactar (o .3mf aceita).
   Script clássico, como o resto do Nexos. Carregue antes da parte 2; no Worker, este arquivo vai colado no
   começo do arquivo do worker (o worker não carrega outros scripts). Teste: node testes/rodar.mjs

   ---------------------------------------------------------------------------------------------------------
   REGRAS PARA QUEM USA
   - Toda função global devolve { ok: true, ... } ou { ok: false, erro, codigo? } e nunca lança. erro é um
     texto de OTM_MSG; codigo (quando vem) separa os casos: 'modelo' (modelo grande),
     'config' (configuração grande), 'grande' (parte grande). Exceção: as funções de conta (otmCrc32,
     otmNumeroTexto, otmColunasPlacas, otmOrigemPlaca, otmPlacaDaCaixa e as de texto binário) devolvem o
     valor direto e, com entrada ruim, NaN, null ou '' — também sem lançar.
   - TODA mensagem do motor (erro, avisos, riscos, mudou[].texto, perguntas[].texto, opcoes[].rotulo,
     ofertas[].texto, motivo) é texto puro e pode trazer nomes tirados do 3MF (objeto, perfil, impressora)
     sem escapar, como vieram de um arquivo baixado da internet. Na tela, ponha sempre por textContent ou
     esc(); nunca direto em innerHTML.
   - Texto binário: string em que cada caractere é um byte (0 a 255). É assim que o motor lê e edita o XML
     sem estragar bytes que não são UTF-8 válido (o Bambu às vezes grava textos na página de código do
     Windows) e com posições em bytes. otmBinarioDeTexto(texto) converte um texto normal (em UTF-8);
     otmTextoDeBinario(binario) desfaz.
   - Medidas em milímetros, no "mundo" do Bambu Studio: as placas ficam lado a lado e a placa 1 começa em 0,0.
     mesa = { x0, y0, largura, profundidade, altura } (A1: 0, 0, 256, 256, 256; A1 mini: 0, 0, 180, 180, 180).
   - transform = 12 números, como no 3MF: "a b c d e f g h i tx ty tz" -> x' = a x + d y + g z + tx,
     y' = b x + e y + h z + ty, z' = c x + f y + i z + tz.
   - A parte 2 acrescenta mensagens com Object.assign(OTM_MSG, { ... }).

   FLUXO TÍPICO (parte 2)
     const a = await otmAnalisarPacote(arquivo, { celular: false });
     if (!a.ok) mostrar(a.erro); else if (a.tipo === 'fatiado') irParaComparar();
     const c = await otmGerarCopia(a, { mesaDestino: { x0: 0, y0: 0, largura: 180, profundidade: 180, altura: 180 },
                                        trocas: { 'Metadata/project_settings.config': { texto: jsonNovo } } });
     if (c.ok) baixar(c.blob);   // c.posicoes diz se coube, o giro e o modo de cada placa

   FUNÇÕES PRINCIPAIS
   otmAnalisarPacote(arquivo, opcoes) -> Promise
     arquivo: File ou Blob do .3mf. opcoes: { nome (quando é Blob), celular (true: modelo até 64 MB; o padrão
     é o limite do computador, 256 MB), contorno (false: mede só a caixa, sem o contorno; a conferência das
     cópias usa assim), pedaco (bytes por pedaço nas partes guardadas; só para testes) }. Partes sobrepostas
     dentro do ZIP (bomba de ZIP) são recusadas como arquivo danificado, como no zipfile do Python.
     Lê o ZIP, reconhece o tipo, lê project_settings e model_settings, mede cada peça pela malha (os dois
     formatos: malha no 3dmodel.model ou em 3D/Objects/object_N.model com p:path), confere o CRC das partes
     e diz em que placa cada peça está. Devolve:
     { ok, tipo: 'projeto' | 'projeto-com-gcode' | 'fatiado', nome, tamanho, avisos: [texto],
       (tipo 'fatiado' = arquivo .gcode.3mf, que vai para a aba Comparar: só vêm também mensagem e gcodes)
       zip           o pacote aberto (guarde para otmGerarCopia; tem o File dentro)
       aplicacao     'BambuStudio-02.03.01.51' (metadado Application do modelo); versao '02.03.01.51'
       metadados     { Title, Designer, License, ... } do modelo raiz, já decodificados (passe por esc())
       projeto       { texto, config } do Metadata/project_settings.config (config = objeto do JSON ou null)
       configModelo  model_settings.config lido (ver otmLerConfigModelo) ou null
       formato       'simples' (malha dentro do 3dmodel.model) ou 'producao' (malhas em 3D/Objects)
       raiz          { nome, build: { ini, fim, texto, itens } } (o <build> no modelo raiz, em bytes)
       fator         milímetros por unidade do modelo (1 em millimeter)
       mesa          mesa da impressora do arquivo (printable_area e printable_height) ou null
       nPlacas       placas do projeto (contadas no model_settings.config; no mínimo 1)
       itens         peças do <build>: [{ indice, objectid, nome (até 200 caracteres), printable, transform, caixa: { min, max }
                     ou null, tamanho: [dx, dy, dz], contorno: [[x, y], ...] (contorno convexo em XY, no
                     mundo; vazio com contorno: false), pontos (vértices × usos lidos), placa (1..n; 0 = fora
                     de todas as placas) }]. Os pontos dos contornos somados têm limite (OTM_LIMITES.contorno*).
       placas        [{ indice, itens: [índices], caixa }]
       vertices      vértices nas malhas
       gcodes        nomes das partes Metadata/plate_N.gcode (saem na cópia) }
   otmGerarCopia(analise, opcoes) -> Promise
     opcoes: { mesaDestino (sem ela, a mesa do próprio arquivo: confere e ajusta a posição na mesma máquina),
               folgas: [{ obrigatoria, suporte }] por peça (sem ela, otmFolgasDoProjeto),
               passoGiro (graus, padrão 1),
               posicoes (o resultado de otmPlanejarPosicoes já feito com as mesmas opções: vale como está, sem planejar
                         de novo; a parte 2 usa para conferir a torre de purga contra as peças antes de gravar),
               trocas: { 'nome/da/parte': Uint8Array | { texto } | { binario } } (conteúdo novo inteiro),
               edicoes: { 'nome/da/parte': function (binario) { return binario } } (roda depois da limpeza),
               remover: [nomes], removerGcode (padrão true), limparFatiamento (padrão true: tira os <plate>
               do slice_info.config, porque tempo e peso antigos não valem mais) }
     { ok, blob (o .3mf novo, tipo model/3mf), tamanho, posicoes (como otmPlanejarPosicoes), removidas,
       trocadas, avisos }
     Não ponha o modelo raiz (3D/3dmodel.model) em trocas: a posição nova entra nele por trechos (só o <build>
     muda, em fluxo) e as duas coisas juntas são recusadas. A cópia que não cabe sai assim mesmo, com
     posicoes.placas[i].cabe = false (critica.decididoPorNos 24: "não cabe como está").

   POSIÇÃO DAS PEÇAS (impressoras.md 3.4 e 3.5; critica.decididoPorNos 23)
   otmPlanejarPosicoes(analise, opcoes) -> { ok, placas, transforms, movimentos, mudou, avisos, mesaOrigem, mesaDestino }
     Peças da mesma placa se movem juntas. Para cada placa, nesta ordem: 1) a conta exata do Bambu (a peça
     fica no mesmo lugar em relação ao centro da placa); 2) o grupo centralizado na placa; 3) giro só em Z,
     do menor ângulo para o maior (passo de 1°, nos dois sentidos), com o grupo centralizado. "Caber" é o
     contorno + a folga obrigatória (brim/saia) dentro da mesa e a altura até a altura da máquina. A folga
     do suporte (12 mm na árvore, 6 mm no normal) nunca impede: só desempata — no centralizado e no giro,
     vale primeiro a posição que também deixa essa folga; sem ela, sai com aviso. Nunca reduz, divide nem
     tomba. placas[i] = { indice, itens, modo: 'mantida' | 'movida' | 'centralizada' | 'girada' | 'naoCabe',
     angulo (graus), cabe, motivo: '' | 'largura' | 'altura', folga (menor distância do contorno à borda,
     em mm), folgaSuporte (sobrou a folga do suporte), mudou, caixaAntes, caixaDepois, movimento: { th, piv, dx, dy } }.
     transforms[k] = novo transform da peça k (12 números, na unidade do arquivo) ou null.
     movimentos[k] = { th (radianos, giro em Z em torno de piv = { x, y }), dx, dy } em mm no mundo, ou null: um ponto
     (x, y) da peça vai para piv + giro(th) × ((x, y) − piv) + (dx, dy). Leva o contorno à posição nova.
     Peça fora de todas as placas (fora) continua fora de todas as placas da mesa nova, porque o Bambu Studio
     decide a placa pela posição: fica no mesmo lugar quando dá (foraMantidas) ou é levada pela conta da placa
     mais perto, ou para a esquerda das placas (foraLevadas, com aviso).
   otmMontarBuild(build, transforms) -> { ok, binario }   o <build> com os transform novos (o resto igual)
   otmColunasPlacas(n) -> número;  otmOrigemPlaca(i, n, mesa) -> { x, y } (i a partir de 0)
   otmPlacaDaCaixa(caixa, n, mesa) -> 1..n ou 0 (a primeira placa que a caixa encosta, como o Bambu)
   otmMesaDoProjeto(config) -> { ok, mesa }
   otmFolgasDoProjeto(config, configModelo, itens) -> { ok, global, porItem: [{ obrigatoria, suporte, ... }] }

   LIMPEZA (critica.decididoPorNos 25 e 26)
   otmTipoPacote(zip, nomeDoArquivo) -> Promise<{ ok, tipo, gcodes }>
     'fatiado' quando tem Metadata/plate_N.gcode e o nome termina em .gcode.3mf ou não há objetos;
     'projeto-com-gcode' quando tem G-code e objetos (o G-code sai); 'projeto' sem G-code.
   otmPlanejarLimpeza(zip, { placasMovidas: [ids], removerGcode, limparFatiamento }) -> Promise
     { ok, remover: [nomes], trocas: { nome: binario }, avisos }. Placa que mudou de lugar perde as prévias
     (plate_N.png, plate_N_small.png, plate_no_light_N.png, top_N.png, pick_N.png, plate_N.json) e as
     referências delas no model_settings.config, nas relações (.rels) e no [Content_Types].xml. G-code de
     projeto sai inteiro: plate_N.gcode, .md5, plate_N.json, a relação e o gcode_file. A pasta
     Auxiliaries fica (a capa mostra a posição antiga; o aviso diz isso).
   otmEditarPlacas(binario, [{ placa: id | '*', remover: [chaves], trocar: { chave: valor } }])
     -> { ok, binario, mudou }   edição pontual dos <metadata> das placas do model_settings.config.

   ZIP (lógica do leitor de js/fatiador.js, com os mesmos limites)
   otmAbrirZip(arquivo) -> Promise<{ ok, zip }>   zip = { arquivo, tamanho, entradas: [...], mapa, ... }
   otmLerParte(zip, nome, { limite }) -> Promise<{ ok, bytes }>   (confere tamanho e CRC)
   otmLerTexto(zip, nome) -> Promise<{ ok, texto }>   (UTF-8; até 8 MB)
   otmLerBinario(zip, nome) -> Promise<{ ok, binario }>   (texto binário; até 8 MB)
   otmPercorrerParte(zip, nome, aoPedaco, { limite }) -> Promise<{ ok, total, completo }>   descompacta aos pedaços
     sem guardar a parte (aoPedaco(Uint8Array) devolve false para parar; limite padrão 64 MB). Usada pela parte 2
     para procurar pinturas nas malhas.
   otmEscreverZip(zip, { trocas, remover, trechos }) -> Promise<{ ok, blob, tamanho, partes }>
     Copia crus os dados compactados das partes que não mudam; refaz o cabeçalho local a partir do
     diretório central, com o bit 3 limpo e sem descritor; recompacta só o que muda (deflate); CRC32 por
     tabela; nomes em UTF-8; sem Zip64 abaixo de 4 GB. trechos = { nome: [{ ini, fim, bytes | binario,
     esperado? }] } troca pedaços do conteúdo descompactado (em bytes) sem guardar a parte inteira.
   otmLerMalha(zip, opcoes) -> Promise<{ ok, formato, itens, build, ... }>   (usada pela análise)
   otmLerConfigModelo(texto ou binario) -> { ok, objetos, placas }   (nome de objeto e de placa até 200 caracteres)
   otmCrc32(bytes), otmNumeroTexto(n), otmBinario(bytes), otmBytesDeBinario(bin), otmTextoDeBinario(bin),
   otmBinarioDeTexto(texto)
   OTM_MSG (mensagens), OTM_LIMITES (limites em uso)
   --------------------------------------------------------------------------------------------------------- */
'use strict';

(function () {
  /* ======================================================================================================
     Limites
     ====================================================================================================== */
  // Os mesmos do leitor do fatiador (js/fatiador.js:9-17), com o mesmo porquê.
  const OTM_MAX_ENTRADA = 64 * 1024 * 1024;   // FAT_MAX_ENTRADA: maior parte (fora o modelo) descompactada; teto do diretório central
  const OTM_MAX_CONFIG = 8 * 1024 * 1024;     // FAT_MAX_CONFIG: configurações e relações (as de verdade têm poucos KB)
  const OTM_MAX_ITENS = 256;                  // FAT_MAX_ITENS: placas (a parte 2 usa também para filamentos)
  const OTM_FIM_ZIP = 65557;                  // FAT_FIM_ZIP: o fim do ZIP (22 bytes + comentário de até 65535) fica nesta faixa
  // Do otimizador (entender.json, critica.decididoPorNos 8)
  const OTM_MAX_MODELO = { celular: 64 * 1024 * 1024, computador: 256 * 1024 * 1024 };  // soma das partes .model descompactadas
  const OTM_MAX_VERTICES = { celular: 4000000, computador: 16000000 };     // vértices nas malhas (o SleighBowl tem 244 mil)
  const OTM_MAX_CONTAS = { celular: 25000000, computador: 100000000 };     // vértice × peça que usa a malha (a mesma malha em muitas peças)
  const OTM_MAX_PECAS = 4096;          // peças no <build>; componentes num objeto
  const OTM_MAX_OBJETOS = 65536;       // <object> somados nos modelos; <object> no model_settings.config
  const OTM_MAX_PARTES = 65535;        // partes no ZIP (mais que isso só com Zip64)
  const OTM_MAX_NIVEIS = 16;           // componente dentro de componente
  const OTM_MAX_USOS = 262144;         // malha × peça depois de abrir os componentes
  const OTM_MAX_TAG = 8 * 1024 * 1024; // uma tag, um metadado ou o <build> inteiro
  const OTM_MAX_METADADOS = 256;       // metadados do modelo raiz guardados
  const OTM_MAX_CONFERIR = 64 * 1024 * 1024;   // soma das partes que o motor confere pelo CRC além das que ele lê
  // pontos guardados nos contornos convexos de todas as peças juntas (a mesma malha redonda em milhares de peças
  // guardaria milhões de pontos: memória e tempo sem limite real); um produto de verdade fica muito abaixo disso
  const OTM_MAX_CONTORNO = { celular: 1000000, computador: 4000000 };
  // nomes tirados do 3MF (objeto, peça, placa): cortados para a tela e as mensagens (um nome de 64 KB repetido em 4000
  // peças virava centenas de MB a cada postMessage)
  const OTM_MAX_NOME = 200;
  const OTM_ZIP32 = 0xFFFFFFFF;
  const OTM_VAO_PLACAS = 0.2;          // vão entre placas = 1/5 da mesa (LOGICAL_PART_PLATE_GAP, PartPlate.cpp:56)
  const OTM_FOLGA_ARVORE = 12, OTM_FOLGA_NORMAL = 6;   // folga de suporte do arranjo do Bambu (ModelArrange.cpp:158-176)
  const OTM_EPS = 1e-6;                // mm
  const NS_PRODUCAO = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
  const OTM_UNIDADES = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
  const IDENTIDADE = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  // Prévias de placa: os nomes que o Bambu grava (bbs_3mf.hpp:26-31; plate_N_small.png em bbs_3mf.cpp:7005-7008)
  const CHAVES_PREVIA = ['thumbnail_file', 'thumbnail_no_light_file', 'top_file', 'pick_file', 'pattern_bbox_file'];
  const nomesPrevia = n => ['metadata/plate_' + n + '.png', 'metadata/plate_' + n + '_small.png', 'metadata/plate_no_light_' + n + '.png',
    'metadata/top_' + n + '.png', 'metadata/pick_' + n + '.png', 'metadata/plate_' + n + '.json'];

  const OTM_LIMITES = Object.freeze({
    entrada: OTM_MAX_ENTRADA, config: OTM_MAX_CONFIG, itens: OTM_MAX_ITENS,
    modeloCelular: OTM_MAX_MODELO.celular, modeloComputador: OTM_MAX_MODELO.computador,
    verticesCelular: OTM_MAX_VERTICES.celular, verticesComputador: OTM_MAX_VERTICES.computador,
    contasCelular: OTM_MAX_CONTAS.celular, contasComputador: OTM_MAX_CONTAS.computador,
    contornoCelular: OTM_MAX_CONTORNO.celular, contornoComputador: OTM_MAX_CONTORNO.computador,
    pecas: OTM_MAX_PECAS, objetos: OTM_MAX_OBJETOS, partes: OTM_MAX_PARTES, niveis: OTM_MAX_NIVEIS,
    folgaArvore: OTM_FOLGA_ARVORE, folgaSuporteNormal: OTM_FOLGA_NORMAL, vaoPlacas: OTM_VAO_PLACAS,
  });

  /* ======================================================================================================
     Mensagens (todas as de tela)
     ====================================================================================================== */
  const numBR = (v, casas) => { const f = Math.pow(10, casas == null ? 1 : casas); return String(Math.round(v * f) / f).replace('.', ','); };
  const OTM_MSG = {
    semArquivo: 'Nenhum arquivo foi escolhido.',
    vazio: 'O arquivo está vazio.',
    abrir: 'Não consegui abrir o arquivo. Escolha o arquivo de novo.',
    naoZip: 'Este arquivo não é um .3mf. Envie o projeto salvo pelo Bambu Studio (.3mf).',
    naoE3mf: 'Este arquivo compactado não é um .3mf do Bambu Studio.',
    semModelo: 'Este .3mf não traz o modelo 3D. Salve o projeto de novo no Bambu Studio e envie outra vez.',
    prusa3mf: 'Este .3mf é um projeto do PrusaSlicer. Abra no Bambu Studio, salve o projeto e envie de novo.',
    naoBambu: 'Este .3mf não foi salvo pelo Bambu Studio. Abra no Bambu Studio, salve o projeto e envie de novo.',
    fatiado: 'Este arquivo já está fatiado (.gcode.3mf): ele serve para a aba Comparar. Para otimizar, envie o projeto (.3mf).',
    danificado: 'O arquivo está danificado ou incompleto. Salve o projeto de novo no Bambu Studio e envie outra vez.',
    mudou: 'O arquivo mudou enquanto era lido. Escolha o arquivo de novo.',
    protegido: 'Este .3mf está protegido por senha e não dá para ler.',
    compactacao: 'Este .3mf usa uma compactação que não sei ler. Salve o projeto de novo no Bambu Studio.',
    navegador: 'Atualize o navegador para otimizar arquivos .3mf (este não sabe descompactar).',
    demais: 'Este arquivo traz placas demais para ser do Bambu Studio.',
    partesDemais: 'Este arquivo compactado traz partes demais para ser um .3mf.',
    configGrande: 'A configuração dentro deste .3mf passa de 8 MB, grande demais para ser do Bambu Studio. Salve o projeto de novo.',
    grande: 'Uma parte deste .3mf passa de 64 MB descompactada, grande demais para ler aqui.',
    modeloGrande: 'O modelo 3D deste arquivo passa de 256 MB descompactado, grande demais para ler aqui.',
    modeloGrandeCelular: 'O modelo 3D deste arquivo passa de 64 MB descompactado, pesado demais para o celular. Abra no computador.',
    verticesDemais: 'O modelo 3D tem pontos demais para conferir aqui. Abra no computador ou simplifique a malha no Bambu Studio.',
    verticesDemaisComputador: 'O modelo 3D tem pontos demais para conferir aqui. Simplifique a malha no Bambu Studio ou divida o projeto em arquivos menores.',
    pecasDemais: 'Este projeto traz peças ou objetos demais para ser de um produto.',
    modeloInvalido: 'O modelo 3D dentro deste .3mf está malformado. Salve o projeto de novo no Bambu Studio.',
    parteFaltando: 'O modelo 3D aponta para uma parte que não está no arquivo. Salve o projeto de novo no Bambu Studio.',
    componentesDemais: 'O modelo 3D tem componentes dentro de componentes em níveis demais (ou em círculo).',
    semPecas: 'Este projeto não tem nenhuma peça na mesa.',
    semParte: 'Esta parte não existe no arquivo.',
    semMesaDestino: 'O tamanho da mesa da impressora de destino veio errado.',
    zipGrande: 'A cópia passaria de 4 GB, mais do que um .3mf comum aceita.',
    erro: 'Não consegui ler este arquivo. Ele pode estar danificado.',
    // avisos (os que levam números são funções)
    avisoRepetidas: 'O arquivo tem partes repetidas (ou pastas) dentro do ZIP; valeu só a primeira de cada nome.',
    avisoSemRels: 'Falta o _rels/.rels dentro deste .3mf; o Bambu Studio pode recusar o arquivo.',
    avisoProjetoInvalido: 'A configuração do projeto (project_settings.config) não é um JSON válido.',
    avisoSemMesa: 'Não achei o tamanho da mesa na configuração do projeto; as posições das peças não foram conferidas.',
    avisoGcode: 'O projeto trazia o G-code de um fatiamento antigo; ele foi tirado da cópia.',
    avisoFatiamento: 'O resultado de um fatiamento antigo (tempo e peso) foi tirado da cópia, porque a configuração mudou.',
    avisoUnidade: u => 'O modelo usa a unidade "' + u + '"; as medidas foram convertidas para milímetros.',
    avisoNaoConferidas: n => (n === 1 ? '1 parte grande do arquivo (mais de 64 MB) não foi conferida pelo CRC; vai para a cópia como está.'
      : n + ' partes grandes do arquivo (mais de 64 MB cada) não foram conferidas pelo CRC; vão para a cópia como estão.'),
    avisoNaoConferidasCota: n => (n === 1 ? '1 parte do arquivo não foi conferida pelo CRC (a conferência para em 64 MB no total); vai para a cópia como está.'
      : n + ' partes do arquivo não foram conferidas pelo CRC (a conferência para em 64 MB no total); vão para a cópia como estão.'),
    avisoSemMalha: n => (n === 1 ? '1 peça não tem malha e não foi medida.' : n + ' peças não têm malha e não foram medidas.'),
    avisoForaDasPlacas: n => (n === 1 ? '1 peça está fora de todas as placas e ficou onde estava.' : n + ' peças estão fora de todas as placas e ficaram onde estavam.'),
    avisoForaLevadas: n => (n === 1 ? '1 peça estava fora de todas as placas: no mesmo lugar ela cairia numa placa desta mesa e passaria a ser impressa, ' +
      'então foi levada para continuar fora de todas as placas (não é impressa).'
      : n + ' peças estavam fora de todas as placas: no mesmo lugar elas cairiam numa placa desta mesa e passariam a ser impressas, ' +
      'então foram levadas para continuar fora de todas as placas (não são impressas).'),
    avisoPrevias: placas => (placas.length === 1 ? 'A prévia da placa ' + placas[0] + ' foi tirada' : 'As prévias das placas ' + placas.join(', ') + ' foram tiradas') +
      ' porque as peças mudaram de lugar; o Bambu Studio refaz ao salvar. A capa do arquivo (pasta Auxiliaries) ainda mostra a posição antiga.',
    avisoGiro: (placa, graus) => 'Placa ' + placa + ': as peças foram giradas ' + numBR(graus) + '° sobre a mesa (só em Z) para caber.',
    avisoSuporte: (placa, folga) => 'Placa ' + placa + ': sobram só ' + numBR(folga) + ' mm até a borda da mesa; o suporte pode passar da mesa. Confira depois de fatiar.',
    avisoNaoCabe: (placa, largura, profundidade) => 'Placa ' + placa + ': as peças não cabem na mesa de ' + numBR(largura) + ' × ' + numBR(profundidade) +
      ' mm em nenhum giro, contando a folga do brim. Não cabe como está: arrume no Bambu Studio.',
    avisoAlta: (placa, altura, limite) => 'Placa ' + placa + ': uma peça mede ' + numBR(altura) + ' mm de altura e a impressora vai até ' + numBR(limite) +
      ' mm. Não cabe como está: arrume no Bambu Studio.',
  };

  /* ======================================================================================================
     Erros
     ====================================================================================================== */
  function otmFalha(msg, codigo) { const e = new Error(msg); e.otmAmigavel = true; e.otmCodigo = codigo || ''; return e; }
  function otmErro(e) {
    if (e && e.otmAmigavel) return e.otmCodigo ? { ok: false, erro: e.message, codigo: e.otmCodigo } : { ok: false, erro: e.message };
    if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { ok: false, erro: OTM_MSG.abrir };
    return { ok: false, erro: OTM_MSG.erro, detalhe: String(e && e.message || e) };
  }
  const invalido = () => otmFalha(OTM_MSG.modeloInvalido);
  const limConfig = () => ({ bytes: OTM_MAX_CONFIG, msg: OTM_MSG.configGrande, codigo: 'config' });
  const limParte = () => ({ bytes: OTM_MAX_ENTRADA, msg: OTM_MSG.grande, codigo: 'grande' });

  /* ======================================================================================================
     Bytes e textos
     ====================================================================================================== */
  async function otmBytes(blob, ini, fim) {
    const parte = blob.slice(ini, fim);
    return new Uint8Array(typeof parte.arrayBuffer === 'function' ? await parte.arrayBuffer() : await new Response(parte).arrayBuffer());
  }
  function otmVisao(b) { return new DataView(b.buffer, b.byteOffset, b.byteLength); }
  function otmU64(dv, p) { return dv.getUint32(p, true) + dv.getUint32(p + 4, true) * 4294967296; }
  function otmJuntar(lista) {
    if (lista.length === 1) return lista[0];
    let n = 0;
    for (const p of lista) n += p.length;
    const r = new Uint8Array(n);
    let o = 0;
    for (const p of lista) { r.set(p, o); o += p.length; }
    return r;
  }
  const eBytes = x => x != null && ArrayBuffer.isView(x) && x.BYTES_PER_ELEMENT === 1;
  /* bytes -> texto binário (um caractere por byte) */
  function binario(b) {
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(b.length, i + 0x8000)));
    return s;
  }
  function deBinario(s) {
    const r = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) r[i] = s.charCodeAt(i) & 0xFF;
    return r;
  }
  function utf8(b) { return new TextDecoder('utf-8').decode(b); }
  function utf8Bytes(s) { return new TextEncoder().encode(String(s)); }
  function utf8Valido(b) { try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch (e) { return false; } }
  function soAscii(b) { for (let i = 0; i < b.length; i++) if (b[i] > 0x7F) return false; return true; }
  const binarioDeTexto = s => binario(utf8Bytes(s));
  const textoDeBinario = s => utf8(deBinario(s));
  /* Nome tirado do 3MF para a tela e as mensagens: até OTM_MAX_NOME caracteres (cortado por caractere, sem partir
     emoji), com "…" no fim quando foi cortado. */
  function cortarNome(s) {
    const t = s == null ? '' : String(s);
    if (t.length <= OTM_MAX_NOME) return t;
    return Array.from(t.slice(0, OTM_MAX_NOME + 1)).slice(0, OTM_MAX_NOME - 1).join('') + '…';
  }
  function escaparXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }
  function desescapar(s) {
    const nomes = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
    return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(quot|apos|amp|lt|gt));/gi, (t, hex, dec, nome) => {
      if (nome) return nomes[nome.toLowerCase()];
      const c = hex ? parseInt(hex, 16) : parseInt(dec, 10);
      return c > 0 && c <= 0x10FFFF ? String.fromCodePoint(c) : t;
    });
  }
  /* procura uma sequência de bytes (ASCII) num Uint8Array */
  function acharBytes(p, padrao, desde) {
    const n = padrao.length, c0 = padrao[0];
    for (let i = p.indexOf(c0, desde); i >= 0 && i + n <= p.length; i = p.indexOf(c0, i + 1)) {
      let k = 1;
      while (k < n && p[i + k] === padrao[k]) k++;
      if (k === n) return i;
    }
    return -1;
  }

  /* número para o 3MF: até 9 algarismos significativos, sem notação científica (como o Bambu grava) */
  function otmNumeroTexto(v) {
    if (typeof v !== 'number' || !isFinite(v) || Math.abs(v) < 1e-9) return '0';
    let s = String(Number(v.toPrecision(9)));
    if (s.indexOf('e') >= 0) s = v.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s;
  }

  /* ---------- CRC32 por tabela ---------- */
  let tabelaCrc = null;
  function crcAtualizar(crc, p) {
    let t = tabelaCrc;
    if (!t) {
      t = tabelaCrc = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c;
      }
    }
    for (let i = 0; i < p.length; i++) crc = t[(crc ^ p[i]) & 0xFF] ^ (crc >>> 8);
    return crc;
  }
  const crcFinal = crc => ((crc ^ 0xFFFFFFFF) >>> 0);

  /* ======================================================================================================
     XML como texto (os leitores do fatiador, sem custo ao quadrado)
     ====================================================================================================== */
  const ABRE_ATRIB = '((?:[^<>"\']|"[^"<]*"|\'[^\'<]*\')*)';
  /* Blocos <tag ...>corpo</tag> com as posições; os arquivos lidos assim não aninham tags de mesmo nome.
     <tag/> vazia fica de fora (como no fatiador). */
  function blocosPos(xml, tag, max) {
    const abre = new RegExp('<' + tag + '\\b' + ABRE_ATRIB + '>', 'gi');
    const fecha = new RegExp('</' + tag + '\\s*>', 'gi');
    const r = [];
    let m;
    while ((m = abre.exec(xml))) {
      if (/\/\s*$/.test(m[1])) continue;
      fecha.lastIndex = abre.lastIndex;
      const f = fecha.exec(xml);
      if (!f) break;
      if (r.length >= max) throw otmFalha(OTM_MSG.demais);
      r.push({ ini: m.index, abre: m[1], corpoIni: abre.lastIndex, corpoFim: f.index, fim: fecha.lastIndex });
      abre.lastIndex = fecha.lastIndex;
    }
    return r;
  }
  /* Cada <tag ...> (com ou sem barra) com as posições. */
  function tagsPos(xml, tag, max) {
    const re = new RegExp('<' + tag + '\\b' + ABRE_ATRIB + '>', 'gi');
    const r = [];
    let m;
    while ((m = re.exec(xml))) {
      if (r.length >= max) throw otmFalha(OTM_MSG.demais);
      r.push({ ini: m.index, fim: re.lastIndex, corpo: m[1] });
    }
    return r;
  }
  /* Atributos de uma tag. O "=valor" é opcional e o nome sem valor é pulado: cada nome é lido numa tentativa só. */
  function atributos(s) {
    const r = Object.create(null), re = /([A-Za-z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
    let m;
    while ((m = re.exec(s))) if ((m[2] != null || m[3] != null) && !(m[1] in r)) r[m[1]] = desescapar(m[2] != null ? m[2] : m[3]);
    return r;
  }
  /* Atributos com a posição do valor (sem as aspas) dentro de s. */
  function atributosPos(s) {
    const r = [], re = /([A-Za-z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
    let m;
    while ((m = re.exec(s))) {
      if (m[2] == null && m[3] == null) continue;
      const v = m[2] != null ? m[2] : m[3], fim = re.lastIndex - 1;
      r.push({ nome: m[1], valor: v, ini: fim - v.length, fim });
    }
    return r;
  }
  /* <metadata key="..." value="..."/> -> { key: value } (vale o primeiro de cada chave). */
  function metadados(xml) {
    const r = Object.create(null);
    for (const t of tagsPos(xml, 'metadata', Infinity)) {
      const a = atributos(t.corpo);
      if (a.key != null && !(a.key in r)) r[a.key] = a.value == null ? '' : a.value;
    }
    return r;
  }
  /* Amplia [ini, fim) para a linha inteira quando a tag está sozinha nela (tira o recuo e a quebra de linha). */
  function faixaDeLinha(t, ini, fim) {
    let a = ini;
    while (a > 0 && (t[a - 1] === ' ' || t[a - 1] === '\t')) a--;
    let b = fim;
    while (b < t.length && (t[b] === ' ' || t[b] === '\t')) b++;
    if ((a === 0 || t[a - 1] === '\n') && (b === t.length || t[b] === '\n' || t[b] === '\r')) {
      if (t[b] === '\r') b++;
      if (t[b] === '\n') b++;
      return { ini: a, fim: b };
    }
    return { ini, fim };
  }
  /* Aplica trocas [{ ini, fim, novo }] que não se sobrepõem (inserção, ini === fim, vem antes). */
  function aplicarFaixas(t, faixas) {
    faixas.sort((x, y) => (x.ini - y.ini) || ((x.fim - x.ini) - (y.fim - y.ini)));
    let out = '', ult = 0;
    for (const f of faixas) {
      if (f.ini < ult) continue;
      out += t.slice(ult, f.ini) + (f.novo || '');
      ult = f.fim;
    }
    return out + t.slice(ult);
  }
  /* Caminho de uma parte (alvo de relação, p:path) -> chave em minúsculas, sem barra no começo. */
  function resolverAlvo(alvo, base) {
    if (alvo == null) return null;
    let s = String(alvo).trim().replace(/\\/g, '/');
    if (/%[0-9a-f]{2}/i.test(s)) { try { s = decodeURIComponent(s); } catch (e) { /* fica como está */ } }
    if (s.charAt(0) === '/') s = s.slice(1);
    else if (base) s = base + s;
    const partes = [];
    for (const p of s.split('/')) {
      if (p === '' || p === '.') continue;
      if (p === '..') partes.pop(); else partes.push(p);
    }
    return partes.join('/').toLowerCase();
  }
  /* Pasta das partes descritas por um .rels: "X/_rels/Y.rels" -> "X/"; "_rels/.rels" -> "". */
  function baseDoRels(nome) {
    const m = /^(.*?)_rels\/[^/]*$/i.exec(nome);
    return m ? m[1] : '';
  }

  /* ======================================================================================================
     ZIP: leitura (lógica de js/fatiador.js: fatAbrirZip, fatRegistroZip64, fatDadosEntrada, fatLerEntrada,
     fatInflar), mais o que a escrita precisa guardar de cada parte
     ====================================================================================================== */
  async function zipAbrir(arq) {
    const tam = arq.size;
    if (tam < 22) throw otmFalha(OTM_MSG.danificado);
    const ini = Math.max(0, tam - OTM_FIM_ZIP);
    const fim = await otmBytes(arq, ini, tam), dv = otmVisao(fim);
    // fim do diretório central (EOCD), procurado de trás para frente; aceita lixo depois do fim
    let p = -1, folga = -1;
    for (let i = fim.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) !== 0x06054b50) continue;
      const fimComentario = i + 22 + dv.getUint16(i + 20, true);
      if (fimComentario === fim.length) { p = i; break; }
      if (folga < 0 && fimComentario < fim.length) folga = i;
    }
    if (p < 0) p = folga;
    if (p < 0) throw otmFalha(OTM_MSG.danificado);
    const eocd = ini + p;
    let qtd = dv.getUint16(p + 10, true), tamDir = dv.getUint32(p + 12, true), iniDir = dv.getUint32(p + 16, true);
    let fimDir = eocd;
    // Zip64: o localizador fica 20 bytes antes do EOCD e aponta o registro com os números de 64 bits
    if (eocd >= 20) {
      const loc = otmVisao(await otmBytes(arq, eocd - 20, eocd));
      if (loc.getUint32(0, true) === 0x07064b50) {
        const r = await zipRegistro64(arq, otmU64(loc, 8), eocd - 20);
        if (r) { qtd = r.qtd; tamDir = r.tamDir; iniDir = r.iniDir; fimDir = r.pos; }
      }
    }
    const zip = { arquivo: arq, tamanho: tam, entradas: [], mapa: new Map(), ignoradas: 0, conferidas: new Set(), dataMaisNova: 0 };
    if (tamDir === 0) return zip;    // ZIP vazio
    if (tamDir > OTM_MAX_ENTRADA || tamDir > fimDir) throw otmFalha(OTM_MSG.danificado);
    // se o diretório não está onde o EOCD diz, o ZIP tem algo antes: acha o deslocamento
    let desl = 0;
    if (!(await zipAssinatura(arq, iniDir, 0x02014b50))) {
      desl = fimDir - tamDir - iniDir;
      if (desl <= 0 || !(await zipAssinatura(arq, iniDir + desl, 0x02014b50))) throw otmFalha(OTM_MSG.danificado);
    }
    const dir = await otmBytes(arq, iniDir + desl, iniDir + desl + tamDir), dd = otmVisao(dir);
    const dec = new TextDecoder('utf-8');
    const offsets = new Set(), todosOffsets = new Set();
    let q = 0, n = 0;
    while (q + 46 <= dir.length && dd.getUint32(q, true) === 0x02014b50) {
      if (++n > OTM_MAX_PARTES) throw otmFalha(OTM_MSG.partesDemais);
      const feitoPor = dd.getUint16(q + 4, true), flags = dd.getUint16(q + 8, true), metodo = dd.getUint16(q + 10, true);
      const hora = dd.getUint16(q + 12, true), data = dd.getUint16(q + 14, true), crc = dd.getUint32(q + 16, true);
      let tamComp = dd.getUint32(q + 20, true), tamOrig = dd.getUint32(q + 24, true), offset = dd.getUint32(q + 42, true);
      const nNome = dd.getUint16(q + 28, true), nExtra = dd.getUint16(q + 30, true), nCom = dd.getUint16(q + 32, true);
      const atribInt = dd.getUint16(q + 36, true), atribExt = dd.getUint32(q + 38, true);
      const prox = q + 46 + nNome + nExtra + nCom;
      if (prox > dir.length) throw otmFalha(OTM_MSG.danificado);
      const nomeBytes = dir.slice(q + 46, q + 46 + nNome);
      const extra = dir.slice(q + 46 + nNome, q + 46 + nNome + nExtra);
      const nome = dec.decode(nomeBytes).replace(/\\/g, '/').replace(/^\.?\//, '');
      if (tamOrig === OTM_ZIP32 || tamComp === OTM_ZIP32 || offset === OTM_ZIP32) {
        // campo extra Zip64 (0x0001): traz só os valores que estouraram, nesta ordem
        let x = q + 46 + nNome;
        const xFim = x + nExtra;
        while (x + 4 <= xFim) {
          const id = dd.getUint16(x, true), nx = dd.getUint16(x + 2, true);
          if (id === 1) {
            let y = x + 4;
            const yFim = Math.min(xFim, y + nx);
            if (tamOrig === OTM_ZIP32 && y + 8 <= yFim) { tamOrig = otmU64(dd, y); y += 8; }
            if (tamComp === OTM_ZIP32 && y + 8 <= yFim) { tamComp = otmU64(dd, y); y += 8; }
            if (offset === OTM_ZIP32 && y + 8 <= yFim) offset = otmU64(dd, y);
            break;
          }
          x += 4 + nx;
        }
      }
      const chave = nome.toLowerCase();
      todosOffsets.add(offset + desl);
      // parte repetida no mesmo lugar do arquivo vale uma vez (bomba de ZIP); pasta fica de fora
      if (nome && !nome.endsWith('/') && !zip.mapa.has(chave) && !offsets.has(offset)) {
        offsets.add(offset);
        const e = {
          nome, chave, nomeBytes, flags, metodo, hora, data, crc, tamComp, tamOrig, offset: offset + desl,
          feitoPor, atribInt, atribExt, extra, comentario: dir.slice(q + 46 + nNome + nExtra, prox), ini: null,
        };
        zip.entradas.push(e);
        zip.mapa.set(chave, e);
        const quando = data * 65536 + hora;
        if (quando > zip.dataMaisNova) zip.dataMaisNova = quando;
      } else zip.ignoradas++;
      q = prox;
    }
    if (!zip.entradas.length && qtd > 0) throw otmFalha(OTM_MSG.danificado);
    // Partes sobrepostas (bomba de ZIP: vários cabeçalhos sobre os mesmos dados, cada um com o CRC certo) incham a
    // cópia, que copia cada parte crua. Como o zipfile do Python: os dados de cada parte acabam antes do próximo
    // cabeçalho local ou do diretório central. Aqui com o cabeçalho mínimo (30 bytes); zipInicioDados confere com o
    // cabeçalho de verdade.
    const fronteiras = [...todosOffsets, iniDir + desl].sort((a, b) => a - b);
    for (const e of zip.entradas) {
      let lo = 0, hi = fronteiras.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (fronteiras[m] > e.offset) hi = m; else lo = m + 1; }
      e.limite = fronteiras[lo] > e.offset ? fronteiras[lo] : iniDir + desl;
      if (e.offset + 30 + e.tamComp > e.limite) throw otmFalha(OTM_MSG.danificado);
    }
    return zip;
  }

  /* Registro Zip64 do fim do diretório: onde o localizador diz ou logo antes dele. */
  async function zipRegistro64(arq, pos, posLocalizador) {
    for (const q of [pos, posLocalizador - 56]) {
      if (!(q >= 0) || q + 56 > arq.size) continue;
      const dv = otmVisao(await otmBytes(arq, q, q + 56));
      if (dv.getUint32(0, true) !== 0x06064b50) continue;
      return { pos: q, qtd: otmU64(dv, 32), tamDir: otmU64(dv, 40), iniDir: otmU64(dv, 48) };
    }
    return null;
  }

  async function zipAssinatura(arq, pos, sig) {
    if (!(pos >= 0) || pos + 4 > arq.size) return false;
    return otmVisao(await otmBytes(arq, pos, pos + 4)).getUint32(0, true) === sig;
  }

  /* Onde começam os dados compactados: pula o cabeçalho local pelo tamanho do nome e do extra do PRÓPRIO
     cabeçalho local (o miniz grava ali um extra Zip64 zerado que o diretório central não tem). */
  async function zipInicioDados(zip, e) {
    if (e.ini != null) return e.ini;
    const lh = await otmBytes(zip.arquivo, e.offset, e.offset + 30);
    if (lh.length < 30) throw otmFalha(OTM_MSG.danificado);
    const dv = otmVisao(lh);
    if (dv.getUint32(0, true) !== 0x04034b50) throw otmFalha(OTM_MSG.danificado);
    const ini = e.offset + 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
    // os dados acabam antes do próximo cabeçalho (ou do diretório central): partes sobrepostas são recusadas
    if (ini + e.tamComp > zip.tamanho || (e.limite != null && ini + e.tamComp > e.limite)) throw otmFalha(OTM_MSG.danificado);
    e.ini = ini;
    return ini;
  }

  /* Descompacta a parte aos pedaços e confere o tamanho (declarado e real) e o CRC. Tamanhos sempre do
     diretório central. aoPedaco(Uint8Array) pode devolver uma Promise; se devolver false, a leitura para ali
     (sem conferir o CRC). lim = { bytes, msg, codigo }. */
  async function zipPercorrer(zip, e, aoPedaco, lim, opcoes) {
    if (e.flags & 1) throw otmFalha(OTM_MSG.protegido);
    if (e.metodo !== 0 && e.metodo !== 8) throw otmFalha(OTM_MSG.compactacao);
    const maximo = lim && lim.bytes > 0 ? lim.bytes : OTM_MAX_ENTRADA;
    const estouro = () => otmFalha((lim && lim.msg) || OTM_MSG.grande, (lim && lim.codigo) || 'grande');
    if (e.tamOrig > maximo) throw estouro();
    if (e.metodo === 0 && e.tamComp !== e.tamOrig) throw otmFalha(OTM_MSG.danificado);
    const ini = await zipInicioDados(zip, e);
    const dados = zip.arquivo.slice(ini, ini + e.tamComp);
    let crc = 0xFFFFFFFF, total = 0;
    const receber = async p => {
      total += p.length;
      if (total > maximo) throw estouro();
      if (total > e.tamOrig) throw otmFalha(OTM_MSG.danificado);   // saiu mais do que o diretório central diz
      crc = crcAtualizar(crc, p);
      let r = aoPedaco(p);
      if (r && typeof r.then === 'function') r = await r;
      return r !== false;
    };
    let completo = true;
    if (e.metodo === 0) {
      const passo = opcoes && opcoes.pedaco > 0 ? opcoes.pedaco : 4 * 1024 * 1024;
      for (let o = 0; o < dados.size; o += passo) {
        if (!(await receber(await otmBytes(dados, o, Math.min(dados.size, o + passo))))) { completo = false; break; }
      }
    } else {
      completo = await zipInflar(dados, e, receber);
    }
    if (!completo) return { total, completo: false };
    if (total !== e.tamOrig || crcFinal(crc) !== e.crc) throw otmFalha(OTM_MSG.danificado);
    zip.conferidas.add(e.chave);
    return { total, completo: true };
  }

  /* Deflate cru pelo próprio ambiente. Sem 'deflate-raw', embrulha os dados num gzip com o CRC e o tamanho
     do diretório central: o DecompressionStream('gzip') confere os dois no fim. */
  const GZIP_CABECA = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
  async function zipInflar(blob, e, receber) {
    let ds, fonte = blob;
    try { ds = new DecompressionStream('deflate-raw'); } catch (x) {
      try { ds = new DecompressionStream('gzip'); } catch (y) { throw otmFalha(OTM_MSG.navegador); }
      const rodape = new Uint8Array(8), dv = otmVisao(rodape);
      dv.setUint32(0, e.crc, true);
      dv.setUint32(4, e.tamOrig >>> 0, true);
      fonte = new Blob([GZIP_CABECA, blob, rodape]);
    }
    const leitor = (typeof fonte.stream === 'function' ? fonte.stream() : new Response(fonte).body).pipeThrough(ds).getReader();
    try {
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) return true;
        if (!(await receber(value))) { leitor.cancel().catch(() => {}); return false; }
      }
    } catch (x) {
      leitor.cancel().catch(() => {});
      throw x && x.otmAmigavel ? x : otmFalha(OTM_MSG.danificado);
    }
  }

  async function zipLerBytes(zip, e, lim) {
    const pedacos = [];
    await zipPercorrer(zip, e, p => { pedacos.push(p); }, lim || limParte());
    return pedacos.length ? otmJuntar(pedacos) : new Uint8Array(0);
  }
  async function zipLerTexto(zip, e) { return utf8(await zipLerBytes(zip, e, limConfig())); }
  async function zipLerBin(zip, e) { return binario(await zipLerBytes(zip, e, limConfig())); }
  function acharEntrada(zip, nome) {
    const e = zip && zip.mapa && zip.mapa.get(String(nome).replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase());
    if (!e) throw otmFalha(OTM_MSG.semParte);
    return e;
  }

  /* ======================================================================================================
     ZIP: escrita
     ====================================================================================================== */
  /* Compactador deflate cru. Sem 'deflate-raw', usa 'deflate' (zlib) e tira os 2 bytes do cabeçalho e os 4
     do Adler-32 do fim. Sem CompressionStream nenhum devolve null: quem chama grava sem compactar. */
  function zipCompactador() {
    let cs, tirar = false;
    try { cs = new CompressionStream('deflate-raw'); } catch (x) {
      try { cs = new CompressionStream('deflate'); tirar = true; } catch (y) { return null; }
    }
    const escritor = cs.writable.getWriter(), leitor = cs.readable.getReader();
    const saida = [];
    let tam = 0, cabeca = tirar ? 2 : 0, falhou = null;
    const lendo = (async () => {
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        let v = value;
        if (cabeca) { const n = Math.min(cabeca, v.length); v = v.subarray(n); cabeca -= n; }
        if (v.length) { saida.push(v); tam += v.length; }
      }
    })().catch(x => { falhou = x || new Error('compactação'); });
    return {
      async escrever(p) { if (falhou) throw falhou; await escritor.write(p); },
      async fechar() {
        await escritor.close();
        await lendo;
        if (falhou) throw falhou;
        if (tirar) {
          let falta = 4;
          while (falta > 0 && saida.length) {
            const u = saida[saida.length - 1];
            if (u.length <= falta) { saida.pop(); tam -= u.length; falta -= u.length; } else { saida[saida.length - 1] = u.subarray(0, u.length - falta); tam -= falta; falta = 0; }
          }
        }
        return { pedacos: saida, tamanho: tam };
      },
      abortar() { escritor.abort().catch(() => {}); leitor.cancel().catch(() => {}); },
    };
  }

  /* Conteúdo novo inteiro -> parte compactada. */
  async function zipCompactar(bytes) {
    const c = zipCompactador();
    if (!c) return { metodo: 0, pedacos: [bytes], tamComp: bytes.length };
    try {
      const passo = 1 << 20;
      for (let o = 0; o < bytes.length; o += passo) await c.escrever(bytes.subarray(o, Math.min(bytes.length, o + passo)));
      const r = await c.fechar();
      return { metodo: 8, pedacos: r.pedacos, tamComp: r.tamanho };
    } catch (x) {
      c.abortar();
      throw x && x.otmAmigavel ? x : otmFalha(OTM_MSG.erro);
    }
  }

  /* Só o extra 0x7075 (nome Unicode do Info-ZIP) passa para a cópia: tem o mesmo formato no cabeçalho local e
     no central. Zip64 (0x0001) e os outros saem. */
  function zipExtraUnicode(extra) {
    if (!extra || !extra.length) return new Uint8Array(0);
    const dv = otmVisao(extra), partes = [];
    for (let x = 0; x + 4 <= extra.length;) {
      const id = dv.getUint16(x, true), n = dv.getUint16(x + 2, true);
      if (x + 4 + n > extra.length) break;
      if (id === 0x7075) partes.push(extra.subarray(x, x + 4 + n));
      x += 4 + n;
    }
    return partes.length ? otmJuntar(partes) : new Uint8Array(0);
  }

  /* Campos comuns de uma parte de saída a partir da original (ou de um nome novo). */
  function zipBase(e, nome, zip) {
    if (e) {
      return {
        nome: e.nome, nomeBytes: e.nomeBytes, flagsOrig: e.flags, hora: e.hora, data: e.data, feitoPor: e.feitoPor,
        atribInt: e.atribInt, atribExt: e.atribExt, extra: zipExtraUnicode(e.extra), comentario: e.comentario,
      };
    }
    const quando = zip.dataMaisNova || ((((2026 - 1980) << 9) | (1 << 5) | 1) * 65536);
    return {
      nome, nomeBytes: utf8Bytes(nome), flagsOrig: 0, hora: quando & 0xFFFF, data: Math.floor(quando / 65536) & 0xFFFF,
      feitoPor: 20, atribInt: 0, atribExt: 0, extra: new Uint8Array(0), comentario: new Uint8Array(0),
    };
  }

  async function zipParteCopiada(zip, e) {
    if (e.flags & 1) throw otmFalha(OTM_MSG.protegido);
    if (e.metodo !== 0 && e.metodo !== 8) throw otmFalha(OTM_MSG.compactacao);
    const ini = await zipInicioDados(zip, e);
    const s = zipBase(e);
    s.metodo = e.metodo; s.crc = e.crc; s.tamComp = e.tamComp; s.tamOrig = e.tamOrig;
    s.flagsDeflate = e.flags & 0x0006;   // dica de nível do deflate: vale para os mesmos bytes
    s.dados = [zip.arquivo.slice(ini, ini + e.tamComp)];
    s.como = 'copiada';
    return s;
  }

  async function zipParteNova(zip, e, nome, bytes) {
    const crc = crcFinal(crcAtualizar(0xFFFFFFFF, bytes));
    // igual ao original: copia crua (nada de recompactar à toa)
    if (e && e.tamOrig === bytes.length && e.crc === crc && e.tamOrig <= OTM_MAX_CONFIG) {
      const orig = await zipLerBytes(zip, e, limConfig());
      let igual = orig.length === bytes.length;
      for (let i = 0; igual && i < bytes.length; i++) if (orig[i] !== bytes[i]) igual = false;
      if (igual) return zipParteCopiada(zip, e);
    }
    const c = await zipCompactar(bytes);
    const s = zipBase(e, nome, zip);
    s.metodo = c.metodo; s.crc = crc; s.tamComp = c.tamComp; s.tamOrig = bytes.length;
    s.flagsDeflate = 0; s.dados = c.pedacos; s.como = e ? 'trocada' : 'nova';
    return s;
  }

  /* Troca pedaços do conteúdo descompactado sem guardar a parte inteira: descompacta, troca e recompacta
     em fluxo. Confere que os bytes trocados eram os esperados (o arquivo pode ter mudado desde a análise). */
  async function zipParteComTrechos(zip, e, trechos, lim) {
    const lista = trechos.map(t => ({ ini: t.ini, fim: t.fim, bytes: t.bytes, esperado: t.esperado || null, feito: false }))
      .sort((a, b) => a.ini - b.ini || a.fim - b.fim);
    let antes = 0;
    for (const t of lista) {
      if (!(t.ini >= antes && t.fim >= t.ini && t.fim <= e.tamOrig) || !eBytes(t.bytes)) throw otmFalha(OTM_MSG.erro);
      if (t.esperado && t.esperado.length !== t.fim - t.ini) throw otmFalha(OTM_MSG.erro);
      antes = t.fim;
    }
    const c = zipCompactador();
    const guardados = [];
    let pos = 0, k = 0, crc = 0xFFFFFFFF, tam = 0;
    const emitir = async p => {
      if (!p.length) return;
      crc = crcAtualizar(crc, p);
      tam += p.length;
      if (c) await c.escrever(p); else guardados.push(p.slice());
    };
    try {
      await zipPercorrer(zip, e, async p => {
        let o = 0;
        while (o < p.length) {
          const t = lista[k];
          if (!t || pos + (p.length - o) <= t.ini) {    // o resto do pedaço vem antes do próximo trecho
            await emitir(p.subarray(o));
            pos += p.length - o;
            o = p.length;
            break;
          }
          if (pos < t.ini) { const n = t.ini - pos; await emitir(p.subarray(o, o + n)); pos += n; o += n; continue; }
          if (!t.feito) { await emitir(t.bytes); t.feito = true; }
          const n = Math.min(t.fim - pos, p.length - o);
          if (t.esperado) for (let j = 0; j < n; j++) if (p[o + j] !== t.esperado[pos - t.ini + j]) throw otmFalha(OTM_MSG.mudou);
          pos += n; o += n;
          if (pos >= t.fim) k++;
        }
      }, lim);
      // trechos que começam bem no fim (inserção depois do último byte)
      for (; k < lista.length; k++) {
        const t = lista[k];
        if (t.ini !== pos || t.fim !== pos) throw otmFalha(OTM_MSG.erro);
        if (!t.feito) { await emitir(t.bytes); t.feito = true; }
      }
      const s = zipBase(e);
      s.crc = crcFinal(crc); s.tamOrig = tam; s.flagsDeflate = 0; s.como = 'trocada';
      if (c) { const r = await c.fechar(); s.metodo = 8; s.dados = r.pedacos; s.tamComp = r.tamanho; } else { s.metodo = 0; s.dados = guardados; s.tamComp = tam; }
      return s;
    } catch (x) {
      if (c) c.abortar();
      throw x;
    }
  }

  /* Bit 11 (nome em UTF-8): ligado quando o nome tem bytes fora do ASCII e é UTF-8 válido; nome só ASCII
     mantém o que o original tinha; nome em outra codificação (antiga) fica com o bit desligado. */
  function zipFlags(s) {
    let utf = 0;
    if (soAscii(s.nomeBytes)) utf = s.flagsOrig & 0x0800; else if (utf8Valido(s.nomeBytes)) utf = 0x0800;
    return (s.flagsDeflate & 0x0006) | utf;
  }
  function zipCabecaLocal(s) {
    const b = new Uint8Array(30 + s.nomeBytes.length + s.extra.length), dv = otmVisao(b);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, s.flags, true);               // bit 3 limpo: sem descritor, tamanhos aqui mesmo
    dv.setUint16(8, s.metodo, true);
    dv.setUint16(10, s.hora, true);
    dv.setUint16(12, s.data, true);
    dv.setUint32(14, s.crc, true);
    dv.setUint32(18, s.tamComp, true);
    dv.setUint32(22, s.tamOrig, true);
    dv.setUint16(26, s.nomeBytes.length, true);
    dv.setUint16(28, s.extra.length, true);
    b.set(s.nomeBytes, 30);
    b.set(s.extra, 30 + s.nomeBytes.length);
    return b;
  }
  function zipCabecaCentral(s, pos) {
    const b = new Uint8Array(46 + s.nomeBytes.length + s.extra.length + s.comentario.length), dv = otmVisao(b);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, s.feitoPor, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, s.flags, true);
    dv.setUint16(10, s.metodo, true);
    dv.setUint16(12, s.hora, true);
    dv.setUint16(14, s.data, true);
    dv.setUint32(16, s.crc, true);
    dv.setUint32(20, s.tamComp, true);
    dv.setUint32(24, s.tamOrig, true);
    dv.setUint16(28, s.nomeBytes.length, true);
    dv.setUint16(30, s.extra.length, true);
    dv.setUint16(32, s.comentario.length, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, s.atribInt, true);
    dv.setUint32(38, s.atribExt, true);
    dv.setUint32(42, pos, true);
    b.set(s.nomeBytes, 46);
    b.set(s.extra, 46 + s.nomeBytes.length);
    b.set(s.comentario, 46 + s.nomeBytes.length + s.extra.length);
    return b;
  }

  /* Conteúdo vindo de quem chama: Uint8Array, { bytes }, { texto } (vira UTF-8) ou { binario }. */
  function conteudoBytes(v) {
    if (eBytes(v)) return v;
    if (v && eBytes(v.bytes)) return v.bytes;
    if (v && typeof v.texto === 'string') return utf8Bytes(v.texto);
    if (v && typeof v.binario === 'string') return deBinario(v.binario);
    if (typeof v === 'string') return utf8Bytes(v);
    throw otmFalha(OTM_MSG.erro);
  }

  /* plano = { trocas: { nome: conteúdo }, remover: [nomes], trechos: { nome: [{ ini, fim, bytes|binario|texto, esperado? }] } } */
  async function zipEscrever(zip, plano) {
    plano = plano || {};
    const chaveDe = n => String(n).replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
    const remover = new Set((plano.remover || []).map(chaveDe));
    const trocas = new Map();
    for (const n of Object.keys(plano.trocas || {})) trocas.set(chaveDe(n), { nome: String(n).replace(/\\/g, '/').replace(/^\.?\//, ''), dados: conteudoBytes(plano.trocas[n]) });
    const trechos = new Map();
    for (const n of Object.keys(plano.trechos || {})) {
      const l = (plano.trechos[n] || []).map(t => ({ ini: t.ini, fim: t.fim, bytes: conteudoBytes(t.bytes != null ? t.bytes : t), esperado: t.esperado ? conteudoBytes(t.esperado) : null }));
      if (l.length) trechos.set(chaveDe(n), l);
    }
    for (const k of trechos.keys()) if (trocas.has(k) || remover.has(k)) throw otmFalha(OTM_MSG.erro);
    const saida = [], removidas = [];
    for (const e of zip.entradas) {
      if (remover.has(e.chave)) { removidas.push(e.nome); continue; }
      const t = trocas.get(e.chave);
      if (t) { trocas.delete(e.chave); saida.push(await zipParteNova(zip, e, e.nome, t.dados)); continue; }
      const tr = trechos.get(e.chave);
      if (tr) { saida.push(await zipParteComTrechos(zip, e, tr, plano.limite || { bytes: OTM_MAX_MODELO.computador, msg: OTM_MSG.modeloGrande, codigo: 'modelo' })); continue; }
      saida.push(await zipParteCopiada(zip, e));
    }
    for (const t of trocas.values()) if (!remover.has(chaveDe(t.nome))) saida.push(await zipParteNova(zip, null, t.nome, t.dados));
    if (saida.length > 0xFFFF) throw otmFalha(OTM_MSG.zipGrande);
    const partes = [], centrais = [];
    let pos = 0;
    for (const s of saida) {
      s.flags = zipFlags(s);
      if (pos >= OTM_ZIP32 || s.tamComp >= OTM_ZIP32 || s.tamOrig >= OTM_ZIP32) throw otmFalha(OTM_MSG.zipGrande);
      const lh = zipCabecaLocal(s);
      centrais.push(zipCabecaCentral(s, pos));
      partes.push(lh);
      pos += lh.length;
      for (const d of s.dados) partes.push(d);
      pos += s.tamComp;
    }
    let tamDir = 0;
    for (const c of centrais) tamDir += c.length;
    if (pos >= OTM_ZIP32 || pos + tamDir + 22 >= OTM_ZIP32) throw otmFalha(OTM_MSG.zipGrande);
    const fim = new Uint8Array(22), dv = otmVisao(fim);
    dv.setUint32(0, 0x06054b50, true);
    dv.setUint16(8, saida.length, true);
    dv.setUint16(10, saida.length, true);
    dv.setUint32(12, tamDir, true);
    dv.setUint32(16, pos, true);
    const blob = new Blob(partes.concat(centrais, [fim]), { type: 'model/3mf' });
    return {
      blob, tamanho: blob.size, removidas,
      partes: saida.map(s => ({ nome: s.nome, como: s.como, metodo: s.metodo, tamComp: s.tamComp, tamOrig: s.tamOrig, crc: s.crc })),
    };
  }

  /* ======================================================================================================
     model_settings.config
     ====================================================================================================== */
  function tiraBlocos(texto, blocos) {
    let out = '', ult = 0;
    for (const b of blocos) { out += texto.slice(ult, b.ini); ult = b.fim; }
    return out + texto.slice(ult);
  }
  /* texto = model_settings.config já decodificado (UTF-8). */
  function lerConfigModelo(texto) {
    const objetos = [], placas = [];
    for (const b of blocosPos(texto, 'object', OTM_MAX_OBJETOS)) {
      const a = atributos(b.abre), corpo = texto.slice(b.corpoIni, b.corpoFim);
      const blocosParte = blocosPos(corpo, 'part', OTM_MAX_OBJETOS);
      const partes = blocosParte.map(pb => {
        const pa = atributos(pb.abre);
        return { id: idValido(pa.id), subtipo: pa.subtype || 'normal_part', metadados: metadados(corpo.slice(pb.corpoIni, pb.corpoFim)) };
      });
      const meta = metadados(tiraBlocos(corpo, blocosParte));
      objetos.push({ id: idValido(a.id), nome: cortarNome(meta.name || ''), metadados: meta, partes });
    }
    for (const b of blocosPos(texto, 'plate', OTM_MAX_ITENS)) {
      const corpo = texto.slice(b.corpoIni, b.corpoFim);
      const blocosInst = blocosPos(corpo, 'model_instance', OTM_MAX_OBJETOS);
      const instancias = blocosInst.map(ib => {
        const m = metadados(corpo.slice(ib.corpoIni, ib.corpoFim));
        return { objectId: idValido(m.object_id), instanceId: idValido(m.instance_id), identifyId: m.identify_id == null ? '' : m.identify_id };
      });
      const meta = metadados(tiraBlocos(corpo, blocosInst));
      placas.push({ id: idValido(meta.plater_id), nome: cortarNome(meta.plater_name || ''), metadados: meta, instancias });
    }
    return { objetos, placas };
  }
  function idValido(s) {
    if (s == null) return -1;
    const t = String(s).trim();
    return /^\d{1,10}$/.test(t) ? Number(t) : -1;
  }

  /* Edição pontual dos <metadata> das placas (fora dos <model_instance>). */
  function editarPlacas(t, edicoes) {
    const faixas = [];
    for (const b of blocosPos(t, 'plate', OTM_MAX_ITENS)) {
      const base = b.corpoIni, corpo = t.slice(b.corpoIni, b.corpoFim);
      const dentro = blocosPos(corpo, 'model_instance', OTM_MAX_OBJETOS);
      const metas = tagsPos(corpo, 'metadata', OTM_MAX_OBJETOS).filter(m => !dentro.some(d => m.ini >= d.ini && m.ini < d.fim));
      const attrs = metas.map(m => atributos(m.corpo));
      const iRef = attrs.findIndex(a => a.key === 'plater_id');
      const id = iRef >= 0 ? idValido(attrs[iRef].value) : -1;
      for (const ed of edicoes) {
        if (ed.placa !== '*' && Number(ed.placa) !== id) continue;
        const remover = new Set(ed.remover || []), trocar = ed.trocar || {}, vistos = new Set();
        metas.forEach((m, j) => {
          const k = attrs[j].key;
          if (k == null) return;
          if (remover.has(k)) { const f = faixaDeLinha(t, base + m.ini, base + m.fim); faixas.push({ ini: f.ini, fim: f.fim, novo: '' }); vistos.add(k); return; }
          if (Object.prototype.hasOwnProperty.call(trocar, k)) {
            vistos.add(k);
            const v = atributosPos(m.corpo).find(x => x.nome === 'value');
            const ini = base + m.ini + 9;   // '<metadata' tem 9 caracteres
            if (v) faixas.push({ ini: ini + v.ini, fim: ini + v.fim, novo: binarioDeTexto(escaparXml(trocar[k])) });
            else faixas.push({ ini: base + m.ini + 9, fim: base + m.ini + 9, novo: ' value="' + binarioDeTexto(escaparXml(trocar[k])) + '"' });
          }
        });
        const novas = Object.keys(trocar).filter(k => !vistos.has(k) && !remover.has(k));
        if (novas.length) {
          let pos = base, recuo = '    ';
          if (iRef >= 0) {
            const ref = metas[iRef], fimRef = base + ref.fim, nl = t.indexOf('\n', fimRef);
            pos = nl >= 0 ? nl + 1 : fimRef;
            const iniLinha = t.lastIndexOf('\n', base + ref.ini) + 1;
            recuo = /^[ \t]*/.exec(t.slice(iniLinha, base + ref.ini))[0];
          }
          faixas.push({ ini: pos, fim: pos, novo: novas.map(k => recuo + '<metadata key="' + binarioDeTexto(escaparXml(k)) + '" value="' + binarioDeTexto(escaparXml(trocar[k])) + '"/>\n').join('') });
        }
      }
    }
    if (!faixas.length) return { texto: t, mudou: false };
    return { texto: aplicarFaixas(t, faixas), mudou: true };
  }

  /* ======================================================================================================
     Malha: leitura em fluxo do XML do modelo, sem guardar os pontos
     ====================================================================================================== */
  const RE_TAG = /<(\/?)([A-Za-z_][-\w.:]*)((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/y;
  const RE_TAG_PARCIAL = /<\/?(?:[A-Za-z_][-\w.:]*(?:[^<>"']|"[^"<]*"|'[^'<]*')*(?:"[^"<]*|'[^'<]*)?)?$/y;   // tag cortada no fim do pedaço
  const RE_VERTICE = /<vertex\b((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g;
  const RE_XYZ = /^\s*x\s*=\s*"([^"]*)"\s+y\s*=\s*"([^"]*)"\s+z\s*=\s*"([^"]*)"/;
  const FIM_TRIANGULOS = [0x3c, 0x2f, 0x74, 0x72, 0x69, 0x61, 0x6e, 0x67, 0x6c, 0x65, 0x73];   // '</triangles'
  const numero = s => (s && s.length ? Number(s) : NaN);

  function lerTransform(s) {
    if (s == null) return IDENTIDADE.slice();
    const v = String(s).trim().split(/\s+/);
    if (v.length !== 12) return null;
    const r = new Array(12);
    for (let k = 0; k < 12; k++) { const n = numero(v[k]); if (!isFinite(n)) return null; r[k] = n; }
    return r;
  }
  /* A ∘ B: aplica B e depois A (componente dentro de peça: peça ∘ componente). */
  function compor(A, B) {
    const r = new Array(12);
    for (let j = 0; j < 4; j++) {
      const x = B[3 * j], y = B[3 * j + 1], z = B[3 * j + 2], t = j === 3 ? 1 : 0;
      r[3 * j] = A[0] * x + A[3] * y + A[6] * z + t * A[9];
      r[3 * j + 1] = A[1] * x + A[4] * y + A[7] * z + t * A[10];
      r[3 * j + 2] = A[2] * x + A[5] * y + A[8] * z + t * A[11];
    }
    return r;
  }
  const escalar = (T, f) => T.map(v => v * f);

  /* ---------- Contorno convexo aos pedaços (cadeia monótona de Andrew) ----------
     Os pontos entram num lote e o lote é fundido ao contorno. O lote cresce até o tamanho do contorno antes de
     fundir: assim cada fusão ordena no máximo o dobro dos pontos novos e o custo fica em n log n (sem isso, uma
     malha redonda numa peça com lote pequeno reordenava o contorno inteiro a cada 64 pontos). conta (compartilhada
     por todas as peças) soma os pontos guardados nos contornos e para no limite. lote 0 = sem contorno (só a caixa). */
  function novoAcumulador(lote, conta) {
    return { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity, n: 0, lote: lote > 0 ? new Float64Array(lote * 2) : null, k: 0, casco: [], conta: conta || null };
  }
  function acumular(a, X, Y, Z) {
    if (X < a.x0) a.x0 = X;
    if (X > a.x1) a.x1 = X;
    if (Y < a.y0) a.y0 = Y;
    if (Y > a.y1) a.y1 = Y;
    if (Z < a.z0) a.z0 = Z;
    if (Z > a.z1) a.z1 = Z;
    a.n++;
    if (!a.lote) return;
    a.lote[a.k++] = X;
    a.lote[a.k++] = Y;
    if (a.k === a.lote.length) {
      if (a.casco.length * 2 > a.lote.length) {   // contorno maior que o lote: o lote dobra antes de fundir
        const maior = new Float64Array(a.lote.length * 2);
        maior.set(a.lote);
        a.lote = maior;
      } else fundirCasco(a);
    }
  }
  function fundirCasco(a) {
    const pts = a.casco.slice(), antes = a.casco.length;
    for (let i = 0; i < a.k; i += 2) pts.push([a.lote[i], a.lote[i + 1]]);
    a.k = 0;
    a.casco = cascoConvexo(pts);
    if (a.conta) {
      a.conta.total += a.casco.length - antes;
      if (a.conta.total > a.conta.limite) throw otmFalha(a.conta.msg || OTM_MSG.verticesDemais);
    }
  }
  function cascoConvexo(pts) {
    pts.sort((p, q) => (p[0] - q[0]) || (p[1] - q[1]));
    const unicos = [];
    for (const p of pts) { const u = unicos[unicos.length - 1]; if (!u || u[0] !== p[0] || u[1] !== p[1]) unicos.push(p); }
    if (unicos.length < 3) return unicos;
    const cruz = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const baixo = [], cima = [];
    for (const p of unicos) {
      while (baixo.length >= 2 && cruz(baixo[baixo.length - 2], baixo[baixo.length - 1], p) <= 0) baixo.pop();
      baixo.push(p);
    }
    for (let i = unicos.length - 1; i >= 0; i--) {
      const p = unicos[i];
      while (cima.length >= 2 && cruz(cima[cima.length - 2], cima[cima.length - 1], p) <= 0) cima.pop();
      cima.push(p);
    }
    baixo.pop();
    cima.pop();
    return baixo.concat(cima);
  }

  /* Arquivo de modelo (raiz ou 3D/Objects/...) registrado na leitura; confere o limite pelo tamanho declarado. */
  function arquivoModelo(ctx, caminho, raiz) {
    const chave = resolverAlvo(caminho, '');
    let a = ctx.arquivos.get(chave);
    if (a) return a;
    const e = ctx.zip.mapa.get(chave);
    if (!e) throw otmFalha(OTM_MSG.parteFaltando);
    ctx.somaModelo += e.tamOrig;
    if (ctx.somaModelo > ctx.limModelo.bytes) throw otmFalha(ctx.limModelo.msg, 'modelo');
    a = { chave, nome: e.nome, entrada: e, objetos: new Map(), lido: false, raiz: !!raiz, prefixoP: 'p', unidade: 'millimeter', fator: 1 };
    ctx.arquivos.set(chave, a);
    return a;
  }

  /* Uma passada por um arquivo de modelo. Na primeira, guarda a estrutura (objetos, componentes, o <build> e os
     metadados da raiz) e conta os vértices. Para os objetos de usosPorObjeto (id -> [{ M, acc }]), leva cada
     vértice ao mundo por M e junta no acumulador da peça. Devolve nada: marca arq.lido. */
  async function malhaPassar(ctx, arq, usosPorObjeto) {
    const coletar = !arq.lido;
    let buf = '', base = 0, objeto = null, modo = '', usos = null;
    const pilha = [];

    function inicioModelo(corpo) {
      const a = atributos(corpo);
      const u = String(a.unit || 'millimeter').toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(OTM_UNIDADES, u)) throw invalido();
      arq.unidade = u;
      arq.fator = OTM_UNIDADES[u];
      for (const k in a) if (k.slice(0, 6) === 'xmlns:' && a[k] === NS_PRODUCAO) arq.prefixoP = k.slice(6);
    }
    function guardarMetadado(corpo, texto) {
      const a = atributos(corpo);
      if (!a.name || ctx.nMetadados >= OTM_MAX_METADADOS || a.name in ctx.metadados) return;
      ctx.nMetadados++;
      ctx.metadados[a.name] = desescapar(utf8(deBinario(texto.length > 65536 ? texto.slice(0, 65536) : texto))).trim();
    }
    function somarVertices(n) {
      ctx.vertices += n;
      if (ctx.vertices > ctx.limVertices) throw otmFalha(ctx.msgPontos);
    }
    /* vértices de [p, lim); aberto = o </vertices> ainda não chegou. Devolve até onde leu. */
    function lerVertices(p, lim, aberto) {
      if (!usos) {
        if (!coletar) return aberto ? Math.max(p, lim - 10) : lim;
        let q = p, n = 0;
        for (;;) {
          const k = buf.indexOf('<vertex', q);
          if (k < 0 || k >= lim) { q = aberto ? Math.max(q, lim - 10) : lim; break; }
          const g = buf.indexOf('>', k);
          if (g < 0 || g >= lim) { if (aberto) { q = k; break; } throw invalido(); }
          n++;
          q = g + 1;
        }
        somarVertices(n);
        return q;
      }
      RE_VERTICE.lastIndex = p;
      let fimUltimo = p, n = 0;
      const nu = usos.length;
      for (;;) {
        const m = RE_VERTICE.exec(buf);
        if (!m || m.index >= lim) break;
        fimUltimo = RE_VERTICE.lastIndex;
        n++;
        let x, y, z;
        const r = RE_XYZ.exec(m[1]);
        if (r) { x = numero(r[1]); y = numero(r[2]); z = numero(r[3]); } else { const a = atributos(m[1]); x = numero(a.x); y = numero(a.y); z = numero(a.z); }
        if (!(isFinite(x) && isFinite(y) && isFinite(z))) throw invalido();
        for (let u = 0; u < nu; u++) {
          const M = usos[u].M;
          acumular(usos[u].acc, M[0] * x + M[3] * y + M[6] * z + M[9], M[1] * x + M[4] * y + M[7] * z + M[10], M[2] * x + M[5] * y + M[8] * z + M[11]);
        }
      }
      if (coletar) somarVertices(n);
      ctx.contas += n * nu;
      if (ctx.contas > ctx.limContas) throw otmFalha(ctx.msgPontos);
      return aberto ? fimUltimo : lim;
    }
    function tag(m, i, q, fimFluxo) {
      const nome = m[2];
      if (m[1] === '/') {
        if (nome === 'object') objeto = null;
        const k = pilha.lastIndexOf(nome);
        if (k >= 0) pilha.length = k;
        return q;
      }
      const corpo = m[3];
      const vazia = corpo.charCodeAt(corpo.length - 1) === 47;   // termina em '/'
      switch (nome) {
        case 'model':
          if (coletar) inicioModelo(corpo);
          break;
        case 'metadata':
          if (!vazia && coletar && arq.raiz && pilha.length === 1) {
            const f = buf.indexOf('</metadata', q), g = f < 0 ? -1 : buf.indexOf('>', f);
            if (g < 0) { if (fimFluxo) throw invalido(); return -1; }
            guardarMetadado(corpo, buf.slice(q, f));
            return g + 1;
          }
          break;
        case 'object': {
          const a = atributos(corpo), id = idValido(a.id);
          if (coletar) {
            if (id < 0 || arq.objetos.has(id)) throw invalido();
            if (++ctx.nObjetos > OTM_MAX_OBJETOS) throw otmFalha(OTM_MSG.pecasDemais);
            const nomeBruto = atributosPos(corpo).find(x => x.nome === 'name');
            objeto = { id, tipo: '', componentes: [], nome: nomeBruto ? cortarNome(desescapar(textoDeBinario(nomeBruto.valor))) : '' };
            arq.objetos.set(id, objeto);
          } else objeto = arq.objetos.get(id) || null;
          if (vazia) objeto = null;
          break;
        }
        case 'mesh':
          if (objeto && coletar) objeto.tipo = 'malha';
          break;
        case 'components':
          if (objeto && coletar) objeto.tipo = 'componentes';
          break;
        case 'component':
          if (objeto && coletar) {
            const a = atributos(corpo), id = idValido(a.objectid), T = lerTransform(a.transform);
            if (id < 0 || !T) throw invalido();
            if (objeto.componentes.length >= OTM_MAX_PECAS) throw otmFalha(OTM_MSG.pecasDemais);
            const caminho = a[arq.prefixoP + ':path'];
            objeto.componentes.push({ objectid: id, T, arquivo: caminho ? resolverAlvo(caminho, '') : arq.chave });
          }
          break;
        case 'vertices':
          if (!vazia) {
            modo = 'vert';
            usos = objeto ? usosPorObjeto.get(objeto.id) || null : null;
            if (usos && !usos.length) usos = null;
            pilha.push(nome);
            return q;
          }
          break;
        case 'triangles':
          if (!vazia) { modo = 'tri'; pilha.push(nome); return q; }
          break;
        case 'build':
          if (arq.raiz && coletar) {
            let g = q;
            if (!vazia) {
              const f = buf.indexOf('</build', q);
              g = f < 0 ? -1 : buf.indexOf('>', f) + 1;
              if (g <= 0) { if (fimFluxo) throw invalido(); return -1; }
            }
            if (ctx.build) throw invalido();
            ctx.build = { ini: base + i, fim: base + g, texto: buf.slice(i, g) };
            return g;
          }
          break;
        default:
          break;
      }
      if (!vazia) {
        if (pilha.length >= 64) throw invalido();
        pilha.push(nome);
      }
      return q;
    }
    function processar(fimFluxo) {
      let p = 0;
      for (;;) {
        if (modo === 'tri') {
          const f = buf.indexOf('</triangles', p);
          if (f < 0) { p = Math.max(p, buf.length - 11); break; }
          p = f; modo = '';
          continue;
        }
        if (modo === 'vert') {
          const f = buf.indexOf('</vertices', p), lim = f < 0 ? buf.length : f;
          p = lerVertices(p, lim, f < 0);
          if (f < 0) break;
          p = f; modo = ''; usos = null;
          continue;
        }
        const i = buf.indexOf('<', p);
        if (i < 0) { p = buf.length; break; }
        if (buf.length - i < 9 && !fimFluxo) { p = i; break; }    // pouco para saber o que é ('<![CDATA[' tem 9)
        const c1 = buf.charCodeAt(i + 1);
        if (c1 === 63) {   // <? ... ?>
          const f = buf.indexOf('?>', i + 2);
          if (f < 0) { if (fimFluxo) throw invalido(); p = i; break; }
          p = f + 2;
          continue;
        }
        if (c1 === 33) {   // <!
          let fecha = '';
          if (buf.startsWith('<!--', i)) fecha = '-->';
          else if (buf.startsWith('<![CDATA[', i)) fecha = ']]>';
          else throw invalido();   // DOCTYPE e afins: o 3MF não usa (e assim não há entidades para expandir)
          const f = buf.indexOf(fecha, i + 4);
          if (f < 0) { if (fimFluxo) throw invalido(); p = i; break; }
          p = f + fecha.length;
          continue;
        }
        RE_TAG.lastIndex = i;
        const m = RE_TAG.exec(buf);
        if (!m) {
          RE_TAG_PARCIAL.lastIndex = i;
          if (!fimFluxo && RE_TAG_PARCIAL.test(buf)) { p = i; break; }
          throw invalido();
        }
        const r = tag(m, i, RE_TAG.lastIndex, fimFluxo);
        if (r < 0) { p = i; break; }
        p = r;
      }
      if (p > 0) { base += p; buf = buf.slice(p); }
      if (buf.length > OTM_MAX_TAG) throw invalido();
    }

    await zipPercorrer(ctx.zip, arq.entrada, p => {
      if (modo === 'tri' && p.length >= 64) {
        // pula o bloco de triângulos direto nos bytes, sem virar texto
        const juncao = buf + binario(p.subarray(0, 11));
        const j = juncao.indexOf('</triangles');
        if (j >= 0) { buf = juncao + binario(p.subarray(11)); processar(false); return; }
        const k = acharBytes(p, FIM_TRIANGULOS, 0);
        if (k >= 0) { base += buf.length + k; buf = binario(p.subarray(k)); processar(false); return; }
        const corte = p.length - 11;
        base += buf.length + corte;
        buf = binario(p.subarray(corte));
        return;
      }
      buf += binario(p);
      processar(false);
    }, ctx.limModelo, ctx.leitura);
    processar(true);
    if (modo) throw invalido();    // acabou no meio dos vértices ou dos triângulos
    arq.lido = true;
  }

  /* Itens do <build> (texto binário) com a posição do transform de cada um. */
  function lerItensBuild(texto, prefixoP) {
    const itens = [], re = new RegExp('<item\\b' + ABRE_ATRIB + '>', 'g');
    let m;
    while ((m = re.exec(texto))) {
      if (itens.length >= OTM_MAX_PECAS) throw otmFalha(OTM_MSG.pecasDemais);
      const pos = atributosPos(m[1]), a = Object.create(null);
      for (const x of pos) if (!(x.nome in a)) a[x.nome] = x;
      const id = a.objectid ? idValido(desescapar(a.objectid.valor)) : -1;
      const T = lerTransform(a.transform ? desescapar(a.transform.valor) : null);
      if (id < 0 || !T) throw invalido();
      const pr = a.printable ? desescapar(a.printable.valor) : null;
      const caminho = a[prefixoP + ':path'] ? resolverAlvo(desescapar(a[prefixoP + ':path'].valor), '') : null;
      const iniAtrib = m.index + 5;   // '<item' tem 5 caracteres
      itens.push({
        objectid: id, T, arquivo: caminho, printable: pr == null ? true : !/^\s*(0|false)\s*$/i.test(pr),
        tagIni: m.index, tagFim: re.lastIndex,
        transformIni: a.transform ? iniAtrib + a.transform.ini : -1, transformFim: a.transform ? iniAtrib + a.transform.fim : -1,
      });
    }
    return itens;
  }

  /* Lê as malhas: caixa e contorno convexo de cada peça, calculados aos pedaços (peça × componente × vértice). */
  async function lerMalha(zip, opcoes) {
    opcoes = opcoes || {};
    const aparelho = opcoes.celular ? 'celular' : 'computador';
    const ctx = {
      zip,
      limModelo: { bytes: opcoes.maxModelo > 0 ? opcoes.maxModelo : OTM_MAX_MODELO[aparelho], msg: opcoes.celular ? OTM_MSG.modeloGrandeCelular : OTM_MSG.modeloGrande, codigo: 'modelo' },
      limVertices: opcoes.maxVertices > 0 ? opcoes.maxVertices : OTM_MAX_VERTICES[aparelho],
      limContas: opcoes.maxContas > 0 ? opcoes.maxContas : OTM_MAX_CONTAS[aparelho],
      leitura: { pedaco: opcoes.pedaco },
      // no computador a mensagem não manda "abrir no computador" (a pessoa já está nele)
      msgPontos: opcoes.celular ? OTM_MSG.verticesDemais : OTM_MSG.verticesDemaisComputador,
      somaModelo: 0, vertices: 0, contas: 0, nObjetos: 0, nMetadados: 0,
      arquivos: new Map(), metadados: Object.create(null), build: null,
    };
    const raiz = arquivoModelo(ctx, opcoes.raiz || '3D/3dmodel.model', true);
    await malhaPassar(ctx, raiz, new Map());
    if (!ctx.build) throw otmFalha(OTM_MSG.semPecas);
    const itens = lerItensBuild(ctx.build.texto, raiz.prefixoP);
    if (!itens.length) throw otmFalha(OTM_MSG.semPecas);
    // contorno: false (a conferência de uma cópia) mede só a caixa, sem guardar pontos
    const lote = opcoes.contorno === false ? 0 : Math.max(64, Math.min(4096, Math.floor(262144 / itens.length)));
    const conta = { total: 0, limite: opcoes.maxContorno > 0 ? opcoes.maxContorno : OTM_MAX_CONTORNO[aparelho], msg: ctx.msgPontos };
    const accs = itens.map(() => novoAcumulador(lote, conta));
    const excluir = opcoes.excluir || null;   // Map(id do objeto da raiz -> Set(id das partes que não contam))
    const usos = [];
    let pendentes = [];
    const checar = () => { if (usos.length + pendentes.length > OTM_MAX_USOS) throw otmFalha(ctx.msgPontos); };
    const expandir = (arquivo, objId, M, item, nivel, cadeia, excl) => {
      if (nivel > OTM_MAX_NIVEIS) throw otmFalha(OTM_MSG.componentesDemais);
      const a = ctx.arquivos.get(arquivo) || arquivoModelo(ctx, arquivo, false);
      if (!a.lido) { pendentes.push({ arquivo, objId, M, item, nivel, cadeia, feito: false }); checar(); return; }
      const o = a.objetos.get(objId);
      if (!o) throw otmFalha(OTM_MSG.parteFaltando);
      const chave = arquivo + '#' + objId;
      if (cadeia.indexOf(chave) >= 0) throw otmFalha(OTM_MSG.componentesDemais);
      if (o.tipo === 'malha') { usos.push({ arquivo, objId, M, item, feito: false }); checar(); return; }
      if (o.tipo !== 'componentes') return;   // objeto vazio
      const c2 = cadeia.concat(chave);
      for (const c of o.componentes) {
        if (excl && excl.has(c.objectid)) continue;   // modificador, parte negativa, bloqueador ou reforço de suporte
        expandir(c.arquivo, c.objectid, compor(M, c.T), item, nivel + 1, c2, null);
      }
    };
    itens.forEach((it, k) => {
      const M = raiz.fator === 1 ? it.T : escalar(it.T, raiz.fator);
      expandir(it.arquivo || raiz.chave, it.objectid, M, k, 0, [], !it.arquivo && excluir ? excluir.get(it.objectid) || null : null);
    });
    for (let rodada = 0; ; rodada++) {
      const porArquivo = new Map();
      const juntar = x => {
        let m = porArquivo.get(x.arquivo);
        if (!m) porArquivo.set(x.arquivo, m = new Map());
        let l = m.get(x.objId);
        if (!l) m.set(x.objId, l = []);
        l.push(x);
      };
      for (const u of usos) if (!u.feito) juntar(u);
      for (const pd of pendentes) juntar(pd);
      if (!porArquivo.size) break;
      if (rodada >= 6) throw otmFalha(OTM_MSG.componentesDemais);
      const pendAntes = pendentes;
      pendentes = [];
      for (const [chave, mapa] of porArquivo) {
        const a = ctx.arquivos.get(chave);
        const usosPorObjeto = new Map();
        for (const [objId, lista] of mapa) usosPorObjeto.set(objId, lista.map(x => ({ M: x.M, acc: accs[x.item] })));
        await malhaPassar(ctx, a, usosPorObjeto);
        for (const [objId, lista] of mapa) {
          const o = a.objetos.get(objId);
          if (!o) throw otmFalha(OTM_MSG.parteFaltando);
          if (o.tipo === 'malha') for (const x of lista) x.feito = true;
        }
      }
      for (const pd of pendAntes) if (!pd.feito) expandir(pd.arquivo, pd.objId, pd.M, pd.item, pd.nivel, pd.cadeia, null);
    }
    let producao = false;
    for (const o of raiz.objetos.values()) for (const c of o.componentes) if (c.arquivo !== raiz.chave) producao = true;
    const unidades = new Set();
    for (const a of ctx.arquivos.values()) unidades.add(a.unidade);
    return {
      formato: producao ? 'producao' : 'simples',
      raiz: raiz.nome, unidade: raiz.unidade, fator: raiz.fator, unidades: [...unidades],
      arquivos: [...ctx.arquivos.values()].map(a => a.nome),
      metadados: ctx.metadados, vertices: ctx.vertices, contas: ctx.contas,
      build: {
        ini: ctx.build.ini, fim: ctx.build.fim, texto: ctx.build.texto,
        itens: itens.map(it => ({ tagIni: it.tagIni, tagFim: it.tagFim, transformIni: it.transformIni, transformFim: it.transformFim })),
      },
      objetosRaiz: [...raiz.objetos.values()].map(o => ({ id: o.id, tipo: o.tipo, nome: o.nome })),
      itens: itens.map((it, k) => {
        const a = accs[k];
        if (a.k) fundirCasco(a);
        const tem = a.n > 0;
        return {
          indice: k, objectid: it.objectid, arquivo: it.arquivo, printable: it.printable, transform: it.T.slice(), pontos: a.n,
          caixa: tem ? { min: [a.x0, a.y0, a.z0], max: [a.x1, a.y1, a.z1] } : null,
          tamanho: tem ? [a.x1 - a.x0, a.y1 - a.y0, a.z1 - a.z0] : null,
          contorno: tem ? a.casco : [],   // os pares do próprio acumulador (sem guardar uma segunda cópia)
        };
      }),
    };
  }

  /* ======================================================================================================
     Placas e posições
     ====================================================================================================== */
  /* compute_colum_count (PartPlate.hpp:38-50): teto de √n */
  function colunasPlacas(n) { const v = Math.sqrt(n), r = Math.round(v); return Math.max(1, v > r ? r + 1 : r); }
  /* Origem da placa i (0 = primeira) num projeto de n placas (PartPlate.cpp:4536-4548). */
  function origemPlaca(i, n, mesa) {
    const col = colunasPlacas(n), passo = 1 + OTM_VAO_PLACAS;
    return { x: (i % col) * mesa.largura * passo, y: -Math.floor(i / col) * mesa.profundidade * passo };
  }
  function regiaoPlaca(i, n, mesa) {
    const o = origemPlaca(i, n, mesa);
    return { x0: o.x + mesa.x0, x1: o.x + mesa.x0 + mesa.largura, y0: o.y + mesa.y0, y1: o.y + mesa.y0 + mesa.profundidade };
  }
  /* A primeira placa que a caixa encosta (PartPlate.cpp:5878-5945), com a folga de 0,0001 mm do Bambu. */
  function placaDaCaixa(caixa, n, mesa) {
    for (let i = 0; i < n; i++) {
      const r = regiaoPlaca(i, n, mesa);
      if (caixa.max[0] > r.x0 - 1e-4 && caixa.min[0] < r.x1 + 1e-4 && caixa.max[1] > r.y0 - 1e-4 && caixa.min[1] < r.y1 + 1e-4) return i + 1;
    }
    return 0;
  }
  function mesaValida(m) {
    return !!m && [m.x0, m.y0, m.largura, m.profundidade, m.altura].every(v => typeof v === 'number' && isFinite(v)) && m.largura > 0 && m.profundidade > 0 && m.altura > 0;
  }
  /* printable_area ["0x0","256x0","256x256","0x256"] e printable_height "256" */
  function mesaDoProjeto(config) {
    if (!config || typeof config !== 'object') return null;
    const area = config.printable_area, alt = Array.isArray(config.printable_height) ? config.printable_height[0] : config.printable_height;
    if (!Array.isArray(area) || area.length < 3) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of area) {
      const m = /^\s*(-?[\d.]+)\s*[x,]\s*(-?[\d.]+)\s*$/.exec(String(s));
      if (!m) return null;
      const x = Number(m[1]), y = Number(m[2]);
      if (!isFinite(x) || !isFinite(y)) return null;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const mesa = { x0, y0, largura: x1 - x0, profundidade: y1 - y0, altura: Number(alt) };
    return mesaValida(mesa) ? mesa : null;
  }
  /* Folgas de uma configuração (global ou com os ajustes do objeto por cima). */
  function folgaDe(ler) {
    const txt = k => { const v = ler(k); return v == null ? '' : String(Array.isArray(v) ? v[0] : v).trim(); };
    const num = (k, padrao) => { const n = parseFloat(txt(k)); return isFinite(n) ? n : padrao; };
    const brimTipo = txt('brim_type') || 'auto_brim';
    const brim = brimTipo === 'no_brim' || brimTipo === 'inner_only' ? 0 : Math.max(0, num('brim_width', 5)) + Math.max(0, num('brim_object_gap', 0.1));
    const voltas = num('skirt_loops', 0);
    const saia = voltas > 0 ? Math.max(0, num('skirt_distance', 2)) + voltas * 0.5 : 0;   // largura da linha estimada em 0,5 mm
    const obrigatoria = Math.max(brim, saia);
    const comSuporte = /^(1|true)$/i.test(txt('enable_support'));
    const arvore = /^tree/i.test(txt('support_type') || 'normal(auto)');
    const suporte = comSuporte ? (arvore ? OTM_FOLGA_ARVORE : OTM_FOLGA_NORMAL) : 0;
    return { obrigatoria, suporte: Math.max(obrigatoria, suporte), brim, saia, comSuporte, arvore: comSuporte && arvore, brimTipo };
  }
  function folgasDoProjeto(config, configModelo, itens) {
    const cfg = config && typeof config === 'object' ? config : {};
    const porObjeto = new Map();
    if (configModelo && configModelo.objetos) for (const o of configModelo.objetos) porObjeto.set(o.id, o.metadados || {});
    const global = folgaDe(k => cfg[k]);
    const porItem = (itens || []).map(it => {
      const m = porObjeto.get(it.objectid);
      return m ? folgaDe(k => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : cfg[k])) : global;
    });
    return { global, porItem };
  }

  function caixasGiradas(grupo, th, piv) {
    const c = Math.cos(th), s = Math.sin(th);
    return grupo.map(it => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of it.contorno) {
        const dx = p[0] - piv.x, dy = p[1] - piv.y;
        const X = piv.x + c * dx - s * dy, Y = piv.y + s * dx + c * dy;
        if (X < x0) x0 = X;
        if (X > x1) x1 = X;
        if (Y < y0) y0 = Y;
        if (Y > y1) y1 = Y;
      }
      return { x0, x1, y0, y1 };
    });
  }
  function cabeNa(caixas, margens, d, r) {
    for (let k = 0; k < caixas.length; k++) {
      const c = caixas[k], m = margens[k];
      if (c.x0 + d.dx - m < r.x0 - OTM_EPS || c.x1 + d.dx + m > r.x1 + OTM_EPS || c.y0 + d.dy - m < r.y0 - OTM_EPS || c.y1 + d.dy + m > r.y1 + OTM_EPS) return false;
    }
    return true;
  }
  function centrar(caixas, margens, r) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    caixas.forEach((c, k) => { x0 = Math.min(x0, c.x0 - margens[k]); x1 = Math.max(x1, c.x1 + margens[k]); y0 = Math.min(y0, c.y0 - margens[k]); y1 = Math.max(y1, c.y1 + margens[k]); });
    return { dx: (r.x0 + r.x1) / 2 - (x0 + x1) / 2, dy: (r.y0 + r.y1) / 2 - (y0 + y1) / 2 };
  }
  function uniao(caixas, d) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of caixas) { x0 = Math.min(x0, c.x0 + d.dx); x1 = Math.max(x1, c.x1 + d.dx); y0 = Math.min(y0, c.y0 + d.dy); y1 = Math.max(y1, c.y1 + d.dy); }
    return { min: [x0, y0], max: [x1, y1] };
  }
  /* Novo transform da peça: gira th em Z em torno de piv (mm, no mundo) e desloca (dx, dy). f = mm por unidade. */
  function moverTransform(T, th, piv, dx, dy, f) {
    const c = th ? Math.cos(th) : 1, s = th ? Math.sin(th) : 0;
    const r = new Array(12);
    for (let j = 0; j < 3; j++) {
      const x = T[3 * j], y = T[3 * j + 1];
      r[3 * j] = th ? c * x - s * y : x;
      r[3 * j + 1] = th ? s * x + c * y : y;
      r[3 * j + 2] = T[3 * j + 2];
    }
    const tx = f * T[9] - piv.x, ty = f * T[10] - piv.y;
    r[9] = (c * tx - s * ty + piv.x + dx) / f;
    r[10] = (s * tx + c * ty + piv.y + dy) / f;
    r[11] = T[11];
    return r;
  }
  /* Peça fora de todas as placas: continua fora de todas as placas da mesa nova. O Bambu Studio decide a placa pela
     posição (impressoras.md 3.3) e a grade das placas muda com a mesa (passo de 307,2 mm na A1 e 216 mm na A1 mini):
     no mesmo lugar, a peça parada ao lado pode cair dentro de uma placa da outra máquina e passar a ser impressa.
     Tenta, nesta ordem: 1) o mesmo lugar; 2) a conta da placa mais perto (o mesmo lugar em relação ao centro dela,
     como as peças daquela placa); 3) à esquerda de todas as placas, na mesma altura (y). Devolve { dx, dy } em mm. */
  function destinoFora(caixa, n, mesaO, mesaD) {
    const fora = (dx, dy) => placaDaCaixa({ min: [caixa.min[0] + dx, caixa.min[1] + dy], max: [caixa.max[0] + dx, caixa.max[1] + dy] }, n, mesaD) === 0;
    if (fora(0, 0)) return { dx: 0, dy: 0 };
    let perto = 0, dist = Infinity;
    for (let i = 0; i < n; i++) {
      const r = regiaoPlaca(i, n, mesaO);
      const ddx = Math.max(r.x0 - caixa.max[0], 0, caixa.min[0] - r.x1), ddy = Math.max(r.y0 - caixa.max[1], 0, caixa.min[1] - r.y1);
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      if (d < dist - 1e-9) { dist = d; perto = i; }
    }
    const rO = regiaoPlaca(perto, n, mesaO), rD = regiaoPlaca(perto, n, mesaD);
    const conta = { dx: (rD.x0 + rD.x1) / 2 - (rO.x0 + rO.x1) / 2, dy: (rD.y0 + rD.y1) / 2 - (rO.y0 + rO.y1) / 2 };
    if (fora(conta.dx, conta.dy)) return conta;
    let x0 = Infinity;
    for (let i = 0; i < n; i++) x0 = Math.min(x0, regiaoPlaca(i, n, mesaD).x0);
    return { dx: x0 - mesaD.largura * OTM_VAO_PLACAS - caixa.max[0], dy: 0 };
  }
  function angulosDeGiro(passo) {
    const r = [];
    for (let g = passo; g <= 90 + 1e-9; g += passo) {
      const v = Math.round(g * 1e6) / 1e6;
      r.push(v);
      if (v < 90 - 1e-9) r.push(-v);
    }
    return r;
  }

  /* Planeja as posições de todas as placas. itens: com caixa e contorno; folgas: [{ obrigatoria, suporte }]. */
  function planejar(itens, nPlacas, mesaO, mesaD, op) {
    const fator = op.fator > 0 ? op.fator : 1;
    const passo = op.passoGiro > 0 ? op.passoGiro : 1;
    const folgas = op.folgas;
    const avisos = [], placas = [], transforms = itens.map(() => null);
    // movimentos[k]: o giro em Z (th, em radianos, em torno de piv) e o deslocamento (dx, dy), em mm no mundo, da peça
    // que mudou de lugar (null = ficou). Serve para levar o contorno à posição nova (torre de purga e desenho da mesa).
    const movimentos = itens.map(() => null);
    const grupos = new Map(), foraLista = [];
    let semMalha = 0;
    itens.forEach((it, k) => {
      if (!it.caixa || !it.contorno || !it.contorno.length) { semMalha++; return; }
      const pl = placaDaCaixa(it.caixa, nPlacas, mesaO);
      if (!pl) { foraLista.push(k); return; }
      if (!grupos.has(pl)) grupos.set(pl, []);
      grupos.get(pl).push(k);
    });
    const fora = foraLista.length;
    let foraMantidas = 0, foraLevadas = 0;
    for (const k of foraLista) {
      const d = destinoFora(itens[k].caixa, nPlacas, mesaO, mesaD);
      if (!d.dx && !d.dy) { foraMantidas++; continue; }
      transforms[k] = moverTransform(itens[k].transform, 0, { x: 0, y: 0 }, d.dx, d.dy, fator);
      movimentos[k] = { th: 0, piv: { x: 0, y: 0 }, dx: d.dx, dy: d.dy };
      foraLevadas++;
    }
    const angulos = angulosDeGiro(passo);
    for (const [pl, ks] of [...grupos.entries()].sort((a, b) => a[0] - b[0])) {
      const grupo = ks.map(k => itens[k]);
      const mO = ks.map(k => folgas[k].obrigatoria), mS = ks.map(k => folgas[k].suporte);
      const temSuporte = ks.some(k => folgas[k].suporte > folgas[k].obrigatoria + OTM_EPS);
      const rO = regiaoPlaca(pl - 1, nPlacas, mesaO), rD = regiaoPlaca(pl - 1, nPlacas, mesaD);
      const formula = { dx: (rD.x0 + rD.x1) / 2 - (rO.x0 + rO.x1) / 2, dy: (rD.y0 + rD.y1) / 2 - (rO.y0 + rO.y1) / 2 };
      let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity, zMax = -Infinity;
      for (const it of grupo) {
        gx0 = Math.min(gx0, it.caixa.min[0]); gx1 = Math.max(gx1, it.caixa.max[0]);
        gy0 = Math.min(gy0, it.caixa.min[1]); gy1 = Math.max(gy1, it.caixa.max[1]);
        zMax = Math.max(zMax, it.caixa.max[2]);
      }
      const piv = { x: (gx0 + gx1) / 2, y: (gy0 + gy1) / 2 };
      const alta = zMax > mesaD.altura + OTM_EPS;
      const caixas0 = caixasGiradas(grupo, 0, piv);
      let escolha = null;
      if (!alta) {
        // 1) a conta do Bambu (mesmo lugar em relação ao centro da placa)
        if (cabeNa(caixas0, mO, formula, rD)) escolha = { th: 0, graus: 0, dx: formula.dx, dy: formula.dy, modo: 'formula' };
        // 2) o grupo centralizado (primeiro deixando a folga do suporte)
        if (!escolha) {
          const s = centrar(caixas0, mS, rD), o = centrar(caixas0, mO, rD);
          if (cabeNa(caixas0, mS, s, rD)) escolha = { th: 0, graus: 0, dx: s.dx, dy: s.dy, modo: 'centralizada' };
          else if (cabeNa(caixas0, mO, o, rD)) escolha = { th: 0, graus: 0, dx: o.dx, dy: o.dy, modo: 'centralizada' };
        }
        // 3) giro só em Z, do menor ângulo para o maior
        if (!escolha) {
          let primeiro = null;
          for (const g of angulos) {
            const th = g * Math.PI / 180, cx = caixasGiradas(grupo, th, piv);
            const s = centrar(cx, mS, rD);
            if (cabeNa(cx, mS, s, rD)) { escolha = { th, graus: g, dx: s.dx, dy: s.dy, modo: 'girada' }; break; }
            if (!primeiro) { const o = centrar(cx, mO, rD); if (cabeNa(cx, mO, o, rD)) primeiro = { th, graus: g, dx: o.dx, dy: o.dy, modo: 'girada' }; }
            if (!temSuporte && primeiro) break;
          }
          if (!escolha) escolha = primeiro;
        }
      }
      const cabe = !!escolha;
      if (!escolha) escolha = { th: 0, graus: 0, dx: formula.dx, dy: formula.dy, modo: 'naoCabe' };
      const mudou = escolha.th !== 0 || Math.abs(escolha.dx) > 1e-9 || Math.abs(escolha.dy) > 1e-9;
      const movimento = { th: escolha.th, piv: { x: piv.x, y: piv.y }, dx: escolha.dx, dy: escolha.dy };
      if (mudou) for (const k of ks) { transforms[k] = moverTransform(itens[k].transform, escolha.th, piv, escolha.dx, escolha.dy, fator); movimentos[k] = movimento; }
      const cxF = escolha.th ? caixasGiradas(grupo, escolha.th, piv) : caixas0;
      let folga = Infinity;
      for (const c of cxF) folga = Math.min(folga, c.x0 + escolha.dx - rD.x0, rD.x1 - (c.x1 + escolha.dx), c.y0 + escolha.dy - rD.y0, rD.y1 - (c.y1 + escolha.dy));
      const folgaSuporte = cabe && cabeNa(cxF, mS, escolha, rD);
      let modo = escolha.modo;
      if (modo === 'formula') modo = mudou ? 'movida' : 'mantida';
      const motivo = alta ? 'altura' : cabe ? '' : 'largura';
      placas.push({
        indice: pl, itens: ks, modo, angulo: escolha.graus, cabe, motivo, folga, folgaSuporte, mudou,
        caixaAntes: uniao(caixas0, { dx: 0, dy: 0 }), caixaDepois: uniao(cxF, escolha),
        zMax, regiao: rD, movimento,
      });
      if (escolha.modo === 'girada') avisos.push(OTM_MSG.avisoGiro(pl, escolha.graus));
      if (cabe && temSuporte && !folgaSuporte) avisos.push(OTM_MSG.avisoSuporte(pl, Math.max(0, folga)));
      if (alta) avisos.push(OTM_MSG.avisoAlta(pl, zMax, mesaD.altura));
      else if (!cabe) avisos.push(OTM_MSG.avisoNaoCabe(pl, mesaD.largura, mesaD.profundidade));
    }
    if (foraMantidas) avisos.push(OTM_MSG.avisoForaDasPlacas(foraMantidas));
    if (foraLevadas) avisos.push(OTM_MSG.avisoForaLevadas(foraLevadas));
    if (semMalha) avisos.push(OTM_MSG.avisoSemMalha(semMalha));
    return {
      placas, transforms, movimentos, mudou: placas.some(p => p.mudou) || foraLevadas > 0, fora, foraMantidas, foraLevadas, semMalha, avisos,
      mesaOrigem: mesaO, mesaDestino: mesaD, nPlacas,
    };
  }

  /* O <build> com os transform novos; o resto do texto fica igual, byte a byte. */
  function montarBuild(build, transforms) {
    const t = build.texto;
    let out = '', ult = 0;
    build.itens.forEach((it, k) => {
      const T = transforms[k];
      if (!T) return;
      if (!Array.isArray(T) || T.length !== 12 || !T.every(v => typeof v === 'number' && isFinite(v))) throw otmFalha(OTM_MSG.erro);
      const valor = T.map(otmNumeroTexto).join(' ');
      if (it.transformIni >= 0) { out += t.slice(ult, it.transformIni) + valor; ult = it.transformFim; } else {
        const pos = it.tagIni + 5;
        out += t.slice(ult, pos) + ' transform="' + valor + '"';
        ult = pos;
      }
    });
    return out + t.slice(ult);
  }

  /* ======================================================================================================
     Tipo do pacote e limpeza
     ====================================================================================================== */
  const RE_GCODE = /^metadata\/plate_\d+\.gcode$/;
  async function tipoPacote(zip, nome) {
    const gcodes = zip.entradas.filter(e => RE_GCODE.test(e.chave)).map(e => e.nome);
    if (!gcodes.length) return { tipo: 'projeto', gcodes };
    if (/\.gcode\.3mf$/i.test(String(nome || ''))) return { tipo: 'fatiado', gcodes };
    // "Exportar arquivo fatiado da placa" não grava os objetos (SkipModel, bbs_3mf.cpp:6238, 8196)
    const ms = zip.mapa.get('metadata/model_settings.config');
    if (ms && ms.tamOrig <= OTM_MAX_CONFIG) {
      const t = await zipLerBin(zip, ms);
      return { tipo: /<object\b/.test(t) ? 'projeto-com-gcode' : 'fatiado', gcodes };
    }
    const raiz = zip.mapa.get('3d/3dmodel.model');
    if (raiz && raiz.tamOrig <= OTM_MAX_CONFIG) {
      const t = await zipLerBin(zip, raiz);
      return { tipo: /<item\b/.test(t) ? 'projeto-com-gcode' : 'fatiado', gcodes };
    }
    return { tipo: raiz ? 'projeto-com-gcode' : 'fatiado', gcodes };
  }

  function limparSliceInfo(t) {
    const faixas = blocosPos(t, 'plate', Infinity).map(b => faixaDeLinha(t, b.ini, b.fim));
    return faixas.length ? aplicarFaixas(t, faixas) : t;
  }
  function editarRels(t, remover, base) {
    const rels = tagsPos(t, 'Relationship', OTM_MAX_OBJETOS);
    const faixas = [];
    let restantes = 0;
    for (const r of rels) {
      const a = atributos(r.corpo);
      const alvo = a.Target != null ? resolverAlvo(textoDeBinario(a.Target), base) : null;
      if (alvo && remover.has(alvo) && !/\/3dmodel$/i.test(a.Type || '')) faixas.push(faixaDeLinha(t, r.ini, r.fim)); else restantes++;
    }
    return { texto: faixas.length ? aplicarFaixas(t, faixas) : t, mudou: faixas.length > 0, restantes };
  }
  function editarTiposConteudo(t, remover) {
    const faixas = [];
    for (const r of tagsPos(t, 'Override', OTM_MAX_OBJETOS)) {
      const a = atributos(r.corpo);
      const alvo = a.PartName != null ? resolverAlvo(textoDeBinario(a.PartName), '') : null;
      if (alvo && remover.has(alvo)) faixas.push(faixaDeLinha(t, r.ini, r.fim));
    }
    return faixas.length ? aplicarFaixas(t, faixas) : t;
  }

  async function planejarLimpeza(zip, op) {
    op = op || {};
    const removerGcode = op.removerGcode !== false, limparFatiamento = op.limparFatiamento !== false;
    const movidas = new Set((op.placasMovidas || []).map(Number).filter(n => n > 0));
    const remover = new Set(), trocas = Object.create(null), avisos = [];
    let temGcode = false;
    if (removerGcode) {
      for (const e of zip.entradas) if (/^metadata\/plate_\d+\.gcode(?:\.md5)?$/.test(e.chave)) { remover.add(e.chave); temGcode = true; }
      if (temGcode) for (const e of zip.entradas) if (/^metadata\/plate_\d+\.json$/.test(e.chave)) remover.add(e.chave);
    }
    const antesPrevias = remover.size;
    for (const n of movidas) for (const nome of nomesPrevia(n)) if (zip.mapa.has(nome)) remover.add(nome);
    const eMS = zip.mapa.get('metadata/model_settings.config');
    if (eMS) {
      const t = await zipLerBin(zip, eMS);
      // prévias com nome fora do padrão: as que o próprio model_settings aponta nas placas que mudaram
      if (movidas.size) {
        for (const p of lerConfigModelo(textoDeBinario(t)).placas) {
          if (!movidas.has(p.id)) continue;
          for (const k of CHAVES_PREVIA) {
            const alvo = p.metadados[k] ? resolverAlvo(p.metadados[k], '') : null;
            if (alvo && zip.mapa.has(alvo) && /^metadata\//.test(alvo)) remover.add(alvo);
          }
        }
      }
      const edicoes = [];
      if (temGcode) edicoes.push({ placa: '*', remover: ['gcode_file', 'pattern_bbox_file'] });
      for (const n of movidas) edicoes.push({ placa: n, remover: CHAVES_PREVIA });
      if (edicoes.length) { const r = editarPlacas(t, edicoes); if (r.mudou) trocas[eMS.nome] = r.texto; }
    }
    const tirouPrevias = remover.size > antesPrevias;
    if (remover.size) {
      for (const e of zip.entradas) {
        if (remover.has(e.chave)) continue;
        if (/\.rels$/.test(e.chave)) {
          const t = await zipLerBin(zip, e);
          const r = editarRels(t, remover, baseDoRels(e.nome).toLowerCase());
          if (r.mudou) { if (r.restantes === 0 && e.chave !== '_rels/.rels') remover.add(e.chave); else trocas[e.nome] = r.texto; }
        } else if (e.chave === '[content_types].xml') {
          const t = await zipLerBin(zip, e), n = editarTiposConteudo(t, remover);
          if (n !== t) trocas[e.nome] = n;
        }
      }
    }
    if (limparFatiamento) {
      const e = zip.mapa.get('metadata/slice_info.config');
      if (e && !remover.has(e.chave)) {
        const t = await zipLerBin(zip, e), n = limparSliceInfo(t);
        if (n !== t) { trocas[e.nome] = n; avisos.push(OTM_MSG.avisoFatiamento); }
      }
    }
    if (temGcode) avisos.push(OTM_MSG.avisoGcode);
    if (tirouPrevias) avisos.push(OTM_MSG.avisoPrevias([...movidas].sort((a, b) => a - b)));
    for (const k of Object.keys(trocas)) if (remover.has(k.toLowerCase())) delete trocas[k];
    return { remover: [...remover].map(c => zip.mapa.get(c).nome), trocas, avisos };
  }

  /* ======================================================================================================
     Análise e cópia
     ====================================================================================================== */
  function checarArquivo(arquivo) {
    if (!arquivo || typeof arquivo.slice !== 'function' || !(arquivo.size >= 0)) throw otmFalha(OTM_MSG.semArquivo);
    if (arquivo.size === 0) throw otmFalha(OTM_MSG.vazio);
  }
  async function espiarAplicacao(zip, e, lim) {
    let texto = '';
    await zipPercorrer(zip, e, p => { texto += binario(p); return texto.length < 65536; }, lim);
    const m = /<metadata\b[^<>]*\bname\s*=\s*["']Application["'][^<>]*>([^<]*)<\/metadata>/i.exec(texto);
    return m ? desescapar(utf8(deBinario(m[1]))).trim() : null;
  }
  async function conferirPartes(zip, pular, avisos) {
    let gasto = 0, grandes = 0, pelaCota = 0;
    for (const e of zip.entradas) {
      if (zip.conferidas.has(e.chave) || pular.has(e.chave)) continue;
      if (e.tamOrig > OTM_MAX_ENTRADA) { grandes++; continue; }
      if (gasto + e.tamOrig > OTM_MAX_CONFERIR) { pelaCota++; continue; }
      gasto += e.tamOrig;
      await zipPercorrer(zip, e, () => {}, limParte());
    }
    if (grandes) avisos.push(OTM_MSG.avisoNaoConferidas(grandes));
    if (pelaCota) avisos.push(OTM_MSG.avisoNaoConferidasCota(pelaCota));
  }

  async function analisarPacote(arquivo, opcoes) {
    checarArquivo(arquivo);
    const nome = String(opcoes.nome || arquivo.name || '');
    const ini = await otmBytes(arquivo, 0, Math.min(arquivo.size, 4));
    if (!(ini.length >= 4 && ini[0] === 0x50 && ini[1] === 0x4b && (ini[2] === 3 || ini[2] === 5) && (ini[3] === 4 || ini[3] === 6))) throw otmFalha(OTM_MSG.naoZip);
    const zip = await zipAbrir(arquivo);
    const avisos = [];
    if (zip.ignoradas) avisos.push(OTM_MSG.avisoRepetidas);
    if (zip.mapa.has('metadata/slic3r_pe.config') || zip.mapa.has('metadata/slic3r_pe_model.config')) throw otmFalha(OTM_MSG.prusa3mf);
    for (const e of zip.entradas) {
      const configuracao = /^metadata\/[^/]+\.(config|json|xml|txt)$/.test(e.chave) || /\.rels$/.test(e.chave) || e.chave === '[content_types].xml';
      if (configuracao && e.tamOrig > OTM_MAX_CONFIG && !RE_GCODE.test(e.chave)) throw otmFalha(OTM_MSG.configGrande, 'config');
    }
    // modelo raiz: a relação 3dmodel do _rels/.rels (bbs_3mf.cpp:5195-5197)
    let raizNome = null;
    const eRels = zip.mapa.get('_rels/.rels');
    if (eRels) {
      const t = await zipLerBin(zip, eRels);
      for (const r of tagsPos(t, 'Relationship', OTM_MAX_OBJETOS)) {
        const a = atributos(r.corpo);
        if (/\/3dmodel$/i.test(a.Type || '') && a.Target) { raizNome = resolverAlvo(textoDeBinario(a.Target), ''); break; }
      }
    }
    if (!raizNome && zip.mapa.has('3d/3dmodel.model')) { raizNome = '3d/3dmodel.model'; if (!eRels) avisos.push(OTM_MSG.avisoSemRels); }
    const eRaiz = raizNome ? zip.mapa.get(raizNome) : null;
    if (!eRaiz) throw otmFalha(zip.mapa.has('[content_types].xml') || eRels ? OTM_MSG.semModelo : OTM_MSG.naoE3mf);
    const tipo = await tipoPacote(zip, nome);
    if (tipo.tipo === 'fatiado') return { ok: true, tipo: 'fatiado', mensagem: OTM_MSG.fatiado, nome, tamanho: arquivo.size, gcodes: tipo.gcodes, avisos };
    const aparelho = opcoes.celular ? 'celular' : 'computador';
    const limModelo = { bytes: OTM_MAX_MODELO[aparelho], msg: opcoes.celular ? OTM_MSG.modeloGrandeCelular : OTM_MSG.modeloGrande, codigo: 'modelo' };
    const ePS = zip.mapa.get('metadata/project_settings.config');
    const app0 = await espiarAplicacao(zip, eRaiz, limModelo);
    if (!ePS || (app0 != null && !/^BambuStudio-/i.test(app0))) throw otmFalha(OTM_MSG.naoBambu);
    const projetoTexto = await zipLerTexto(zip, ePS);
    let config = null;
    try { config = JSON.parse(projetoTexto); } catch (e) { config = null; }
    if (!config || typeof config !== 'object' || Array.isArray(config)) { config = null; avisos.push(OTM_MSG.avisoProjetoInvalido); }
    const eMS = zip.mapa.get('metadata/model_settings.config');
    const configModelo = eMS ? lerConfigModelo(await zipLerTexto(zip, eMS)) : null;
    // partes que não entram na medida: modificador, negativa, reforço e bloqueador de suporte (Model.cpp:3613-3644)
    const excluir = new Map();
    if (configModelo) for (const o of configModelo.objetos) {
      const s = new Set(o.partes.filter(p => p.subtipo && p.subtipo !== 'normal_part').map(p => p.id));
      if (s.size) excluir.set(o.id, s);
    }
    const malha = await lerMalha(zip, { raiz: eRaiz.nome, celular: !!opcoes.celular, excluir, pedaco: opcoes.pedaco, maxVertices: opcoes.maxVertices, maxContas: opcoes.maxContas,
      maxContorno: opcoes.maxContorno, contorno: opcoes.contorno });
    const aplicacao = malha.metadados.Application || app0 || '';
    if (!/^BambuStudio-/i.test(aplicacao)) throw otmFalha(OTM_MSG.naoBambu);
    for (const u of malha.unidades) if (u !== 'millimeter') avisos.push(OTM_MSG.avisoUnidade(u));
    const mesa = mesaDoProjeto(config);
    if (!mesa) avisos.push(OTM_MSG.avisoSemMesa);
    const nPlacas = Math.max(1, configModelo ? configModelo.placas.length : 0);
    const nomes = new Map();
    for (const o of malha.objetosRaiz) if (o.nome) nomes.set(o.id, o.nome);
    if (configModelo) for (const o of configModelo.objetos) if (o.nome) nomes.set(o.id, o.nome);
    const itens = malha.itens.map(it => Object.assign(it, { nome: nomes.get(it.objectid) || '', placa: mesa && it.caixa ? placaDaCaixa(it.caixa, nPlacas, mesa) : 0 }));
    const porPlaca = new Map();
    for (const it of itens) if (it.placa) { if (!porPlaca.has(it.placa)) porPlaca.set(it.placa, []); porPlaca.get(it.placa).push(it); }
    const placas = [...porPlaca.entries()].sort((a, b) => a[0] - b[0]).map(([indice, lista]) => {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const it of lista) for (let d = 0; d < 3; d++) { min[d] = Math.min(min[d], it.caixa.min[d]); max[d] = Math.max(max[d], it.caixa.max[d]); }
      return { indice, itens: lista.map(it => it.indice), caixa: { min, max } };
    });
    const semMalha = itens.filter(it => !it.caixa).length;
    if (semMalha) avisos.push(OTM_MSG.avisoSemMalha(semMalha));
    // integridade: o CRC das partes que ainda não foram lidas (o G-code que vai sair fica de fora)
    await conferirPartes(zip, new Set(zip.entradas.filter(e => /^metadata\/plate_\d+\.gcode(?:\.md5)?$/.test(e.chave)).map(e => e.chave)), avisos);
    return {
      ok: true, tipo: tipo.tipo, nome, tamanho: arquivo.size, zip,
      aplicacao, versao: aplicacao.replace(/^BambuStudio-/i, ''), metadados: malha.metadados,
      projeto: { texto: projetoTexto, config }, configModelo,
      formato: malha.formato, raiz: { nome: eRaiz.nome, build: malha.build }, fator: malha.fator, unidade: malha.unidade,
      arquivosModelo: malha.arquivos, mesa, nPlacas, itens, placas, vertices: malha.vertices, gcodes: tipo.gcodes, avisos,
    };
  }

  function planejarDaAnalise(analise, opcoes) {
    if (!analise || !Array.isArray(analise.itens)) throw otmFalha(OTM_MSG.erro);
    const mesaO = analise.mesa;
    if (!mesaValida(mesaO)) throw otmFalha(OTM_MSG.avisoSemMesa);
    const mesaD = opcoes.mesaDestino || mesaO;
    if (!mesaValida(mesaD)) throw otmFalha(OTM_MSG.semMesaDestino);
    const folgas = Array.isArray(opcoes.folgas) && opcoes.folgas.length === analise.itens.length ? opcoes.folgas
      : folgasDoProjeto(analise.projeto && analise.projeto.config, analise.configModelo, analise.itens).porItem;
    return planejar(analise.itens, analise.nPlacas > 0 ? analise.nPlacas : 1, mesaO, mesaD, { folgas, passoGiro: opcoes.passoGiro, fator: analise.fator });
  }

  async function gerarCopia(analise, opcoes) {
    if (analise && analise.tipo === 'fatiado') throw otmFalha(OTM_MSG.fatiado);
    if (!analise || analise.ok !== true || !analise.zip) throw otmFalha(OTM_MSG.erro);
    const zip = analise.zip, avisos = [];
    let posicoes = null;
    const trechos = {};
    if (mesaValida(analise.mesa)) {
      // o plano já feito pela parte 2 (a torre de purga é conferida contra as peças na posição nova) vale como está
      const dado = opcoes.posicoes;
      posicoes = dado && dado.ok !== false && Array.isArray(dado.transforms) && dado.transforms.length === analise.itens.length && Array.isArray(dado.placas) &&
        Array.isArray(dado.avisos) ? dado : planejarDaAnalise(analise, opcoes);
      if (posicoes.mudou) {
        const b = analise.raiz.build;
        trechos[analise.raiz.nome] = [{ ini: b.ini, fim: b.fim, bytes: deBinario(montarBuild(b, posicoes.transforms)), esperado: deBinario(b.texto) }];
      }
      avisos.push(...posicoes.avisos);
    } else avisos.push(OTM_MSG.avisoSemMesa);
    const limpeza = await planejarLimpeza(zip, {
      placasMovidas: posicoes ? posicoes.placas.filter(p => p.mudou).map(p => p.indice) : [],
      removerGcode: opcoes.removerGcode !== false, limparFatiamento: opcoes.limparFatiamento !== false,
    });
    avisos.push(...limpeza.avisos);
    const trocas = Object.create(null);
    for (const n of Object.keys(limpeza.trocas)) trocas[n] = { binario: limpeza.trocas[n] };
    const edicoes = opcoes.edicoes || {};
    for (const n of Object.keys(edicoes)) {
      if (typeof edicoes[n] !== 'function') throw otmFalha(OTM_MSG.erro);
      const atual = trocas[n] ? trocas[n].binario : await zipLerBin(zip, acharEntrada(zip, n));
      const novo = edicoes[n](atual);
      if (typeof novo !== 'string') throw otmFalha(OTM_MSG.erro);
      trocas[n] = { binario: novo };
    }
    const deFora = opcoes.trocas || {};
    for (const n of Object.keys(deFora)) trocas[n] = deFora[n];
    const r = await zipEscrever(zip, { trocas, trechos, remover: limpeza.remover.concat(opcoes.remover || []), limite: { bytes: OTM_MAX_MODELO.computador, msg: OTM_MSG.modeloGrande, codigo: 'modelo' } });
    return {
      ok: true, blob: r.blob, tamanho: r.tamanho, posicoes, removidas: r.removidas,
      trocadas: r.partes.filter(p => p.como !== 'copiada').map(p => p.nome), partes: r.partes, avisos,
    };
  }

  /* ======================================================================================================
     Funções globais (nenhuma lança)
     ====================================================================================================== */
  const seguro = f => async function () { try { return await f.apply(null, arguments); } catch (e) { return otmErro(e); } };
  const seguroSinc = f => function () { try { return f.apply(null, arguments); } catch (e) { return otmErro(e); } };

  const API = {
    OTM_MSG, OTM_LIMITES,
    otmAnalisarPacote: seguro((arquivo, opcoes) => analisarPacote(arquivo, opcoes || {})),
    otmGerarCopia: seguro((analise, opcoes) => gerarCopia(analise, opcoes || {})),
    otmAbrirZip: seguro(async arquivo => { checarArquivo(arquivo); return { ok: true, zip: await zipAbrir(arquivo) }; }),
    otmLerParte: seguro(async (zip, nome, opcoes) => {
      const lim = opcoes && opcoes.limite > 0 ? { bytes: opcoes.limite, msg: OTM_MSG.grande, codigo: 'grande' } : limParte();
      return { ok: true, bytes: await zipLerBytes(zip, acharEntrada(zip, nome), lim) };
    }),
    otmLerTexto: seguro(async (zip, nome) => ({ ok: true, texto: await zipLerTexto(zip, acharEntrada(zip, nome)) })),
    otmLerBinario: seguro(async (zip, nome) => ({ ok: true, binario: await zipLerBin(zip, acharEntrada(zip, nome)) })),
    otmPercorrerParte: seguro(async (zip, nome, aoPedaco, opcoes) => {
      if (typeof aoPedaco !== 'function') throw otmFalha(OTM_MSG.erro);
      const e = acharEntrada(zip, nome);
      const lim = opcoes && opcoes.limite > 0 ? { bytes: opcoes.limite, msg: OTM_MSG.modeloGrande, codigo: 'modelo' } : limParte();
      const r = await zipPercorrer(zip, e, aoPedaco, lim, { pedaco: opcoes && opcoes.pedaco });
      return { ok: true, total: r.total, completo: r.completo };
    }),
    otmEscreverZip: seguro(async (zip, plano) => {
      if (!zip || !Array.isArray(zip.entradas)) throw otmFalha(OTM_MSG.erro);
      return Object.assign({ ok: true }, await zipEscrever(zip, plano));
    }),
    otmLerMalha: seguro(async (zip, opcoes) => {
      if (!zip || !zip.mapa) throw otmFalha(OTM_MSG.erro);
      return Object.assign({ ok: true }, await lerMalha(zip, opcoes));
    }),
    otmLerConfigModelo: seguroSinc(texto => {
      const t = String(texto == null ? '' : texto);
      // texto binário (cada caractere um byte) vira UTF-8 antes
      const normal = /[\u0080-ÿ]/.test(t) && !/[^\u0000-ÿ]/.test(t) && utf8Valido(deBinario(t)) ? textoDeBinario(t) : t;
      return Object.assign({ ok: true }, lerConfigModelo(normal));
    }),
    otmEditarPlacas: seguroSinc((bin, edicoes) => {
      const r = editarPlacas(String(bin == null ? '' : bin), Array.isArray(edicoes) ? edicoes : []);
      return { ok: true, binario: r.texto, mudou: r.mudou };
    }),
    otmMesaDoProjeto: seguroSinc(config => { const mesa = mesaDoProjeto(config); return mesa ? { ok: true, mesa } : { ok: false, erro: OTM_MSG.avisoSemMesa }; }),
    otmFolgasDoProjeto: seguroSinc((config, configModelo, itens) => Object.assign({ ok: true }, folgasDoProjeto(config, configModelo, itens))),
    otmPlanejarPosicoes: seguroSinc((analise, opcoes) => Object.assign({ ok: true }, planejarDaAnalise(analise, opcoes || {}))),
    otmMontarBuild: seguroSinc((build, transforms) => {
      if (!build || typeof build.texto !== 'string' || !Array.isArray(build.itens) || !Array.isArray(transforms)) throw otmFalha(OTM_MSG.erro);
      return { ok: true, binario: montarBuild(build, transforms) };
    }),
    otmTipoPacote: seguro(async (zip, nome) => Object.assign({ ok: true }, await tipoPacote(zip, nome))),
    otmPlanejarLimpeza: seguro(async (zip, opcoes) => Object.assign({ ok: true }, await planejarLimpeza(zip, opcoes))),
    // funções de conta: devolvem o valor direto e não lançam
    otmCrc32: b => { try { return crcFinal(crcAtualizar(0xFFFFFFFF, b)); } catch (e) { return NaN; } },
    otmNumeroTexto: v => { try { return otmNumeroTexto(v); } catch (e) { return ''; } },
    otmColunasPlacas: n => { try { return n >= 1 && isFinite(n) ? colunasPlacas(Math.floor(n)) : NaN; } catch (e) { return NaN; } },
    otmOrigemPlaca: (i, n, mesa) => { try { return mesaValida(mesa) && i >= 0 && n >= 1 ? origemPlaca(Math.floor(i), Math.floor(n), mesa) : null; } catch (e) { return null; } },
    otmPlacaDaCaixa: (caixa, n, mesa) => { try { return mesaValida(mesa) && caixa && caixa.min && caixa.max ? placaDaCaixa(caixa, Math.max(1, Math.floor(n)), mesa) : NaN; } catch (e) { return NaN; } },
    otmBinario: b => { try { return binario(b); } catch (e) { return ''; } },
    otmBytesDeBinario: s => { try { return deBinario(String(s)); } catch (e) { return null; } },
    otmTextoDeBinario: s => { try { return textoDeBinario(String(s)); } catch (e) { return ''; } },
    otmBinarioDeTexto: s => { try { return binarioDeTexto(String(s)); } catch (e) { return ''; } },
  };
  for (const k of Object.keys(API)) globalThis[k] = API[k];
})();

/* Nexos — motor do Otimizador de Arquivos, parte 2: a configuração do projeto (sem tela).
   Em cima da parte 1 (otm-pacote.js, carregada antes): lê o project_settings.config, aplica a receita de economia
   do prompt do dono, troca a máquina entre A1 e A1 mini com os perfis que o dono ensinou, monta o
   different_settings_to_system por posição, descreve o arquivo para o cartão "O que tem no arquivo" e entrega
   SEMPRE as duas cópias (A1 e A1 mini, bico 0,4). O que não pode ser decidido sem o dono volta como pergunta.
   Roda num Web Worker (sem DOM) e no Node 18 ou mais novo (testes). Script clássico, globais com o prefixo otm e
   OTM_, como o resto do Nexos. No Worker vai colado depois da parte 1 (ver testes/montar-worker.mjs).
   Licença: aqui ficam só NOMES (de chaves, de perfis e de máquinas) e as regras reescritas. Nenhum valor de perfil
   da Bambu nem G-code (AGPL): os valores oficiais vêm dos perfis que o dono ensina (otmEnsinar).

   ---------------------------------------------------------------------------------------------------------
   REGRAS PARA QUEM USA (as mesmas da parte 1)
   - Toda função devolve { ok: true, ... } ou { ok: false, erro, codigo? } e nunca lança; erro é um texto de
     OTM_MSG. As funções de conta (otmNomeSaida, otmGrupoDaChave, otmRegrasPadrao,
     otmCompararVersao) devolvem o valor direto, sem lançar.
   - Valores do project_settings.config são sempre texto ou lista de texto, como o Bambu grava.
   - TODA mensagem (erro, motivo, avisos, riscos, mudou[].texto, perguntas[].texto, opcoes[].rotulo, ofertas[].texto,
     beneficio, validacao) é texto puro e pode trazer nomes tirados do 3MF (objeto, filamento, processo, impressora)
     já decodificados e sem escapar, como vieram de um arquivo baixado da internet. Os textos do cartão (nomes,
     título, licença) também. Na tela vão sempre por textContent ou esc(); nunca direto em innerHTML.

   ENTRADA (bytes): File, Blob, ArrayBuffer ou Uint8Array do .3mf. O arquivo nunca é alterado.

   FUNÇÕES PRINCIPAIS
   (O contrato para a página, com as mensagens do worker e exemplos, está em API-PAGINA.md, ao lado da pasta motor.)
   otmAnalisar(bytes, opcoes) -> Promise
     opcoes: { nome, celular, ensinados ({ A1, A1mini }, só para o aviso "ensine de novo"), quando (Date, para os
               nomes de saída), aoProgresso(etapa, fracao) }
     { ok, tipo: 'projeto' | 'projeto-com-gcode' | 'fatiado', nome, tamanho, sha256, maquina ('A1' | 'A1mini' | 'P2S' | ''),
       suportada (A1, A1 mini ou P2S com bico 0,4; a P2S só como origem: as cópias saem para a A1 e a A1 mini), motivo (quando
       não é), cartao (ver montarCartao), nomes: { A1, A1mini },
       avisos, ofertas, desenho (ver montarDesenho: a mesa, as placas com a torre de purga e as peças com caixa,
       contorno e folgas, em mm) }. 'fatiado' vem só com mensagem, nome, tamanho e sha256 (vai para a aba Comparar).
   otmGerar(bytes, escolhas, ensinados, regras) -> Promise
     escolhas: { camada ('0.28' | '0.24' | '0.20' | 'arquivo'; sem ela vale a regra otmCamada), material ('' = o do
                 arquivo; ou o nome de um filamento ensinado, como 'PETG Teste'), aplicarEmObjetos ([ids de objeto
                 que recebem a regra global por cima do ajuste próprio]), manterPrimeiraCamada (true: fica a primeira
                 camada do arquivo), respostas ({ idDaPergunta: valor }), referencia (true: só o perfil da máquina,
                 sem a receita), manterSuporte (true: não mexe no suporte), girar (false: não gira para caber),
                 maquinas (['A1', 'A1mini']), quando (Date), conferir (padrão true: cada cópia é lida de volta),
                 nome, celular, aoProgresso }
     ensinados: { A1: perfil ou JSON, A1mini: perfil ou JSON } (otmEnsinar); regras: chaves otm* (OTM_REGRAS_PADRAO)
     { ok, original: { nome, sha256, tipo, maquina, versao }, copias: [A1, A1 mini], avisos }
     Cada cópia: { maquina, rotulo, nome, estado: 'gerada' | 'naoCabe' | 'pergunta' | 'esperaEnsinar' | 'semCopia' |
       'erro', semPendencia, bytes (Uint8Array ou null), tamanho, mudou: [{ chave, texto, antes, depois }], riscos: [texto],
       avisos: [texto], perguntas: [{ id, texto, opcoes: [{ valor, rotulo }] }], ofertas, cabe, giro (graus),
       placas, desenho, motivo, erro, beneficio, validacao, escada, impressora: { fonte, versao }, receita (o que a cópia gravou das
       chaves da receita, do suporte e do modo vaso, { chave: valor }; null sem bytes) }
     semPendencia = cabe na mesa, sem pergunta e sem risco que impeça (mesa que nenhum filamento aceita, mesa mais quente
     do que a máquina alcança, torre de purga sem lugar livre). NÃO quer dizer "pronta para imprimir": só o fatiamento e
     o teste dizem isso (validacao: "não está pronto para imprimir"). validacao e beneficio só nas cópias com bytes
     ('gerada' e 'naoCabe'); nas outras, validacao diz que nada foi conferido e beneficio = ''. O benefício sai das
     mudanças que de fato reduzem (camada maior, menos paredes...); sem nenhuma, diz que nada da receita reduz o arquivo.
     'naoCabe' traz os bytes, com riscos[0] = "Não cabe como está: arrume no Bambu Studio." e semPendencia = false.
     A receita vale como teto em paredes, preenchimento e camadas de cima e de baixo (o arquivo abaixo dela fica, com
     aviso); com o modo vaso, paredes, topo, preenchimento e fundo ficam. A torre de purga só sai do lugar para caber na
     mesa ou para sair de cima das peças que mudaram de lugar (lugar livre mais perto, com o brim; sem lugar, risco).
     Perguntas (resposta em escolhas.respostas[id]): 'filamento-<máquina>-<posição>' (filamento sem versão para a
     máquina), 'material-<máquina>-<posição>' (o material pedido é de outro tipo que o da peça: TPU, material de
     suporte; 'trocar' | 'manter' | 'naoGerar'), 'material-<máquina>' (material de sistema sem versão para a máquina;
     'manter' | 'naoGerar') e 'mesa-<máquina>' (mesa que a máquina não aceita, ou em que um filamento usado tem
     temperatura 0 e o Bambu Studio não fatia; num projeto da P2S, também PLA não ensinado na Engineering Plate;
     'texturizada' | 'lisa' | 'naoGerar'). Ofertas: { id: 'aplicarEmObjetos', objeto }, { id: 'manterPrimeiraCamada' } e
     { id: 'camada', valor: 'arquivo' } (escolhas.camada = valor).
     Projeto da P2S: processo sem irmão de mesmo nome na A1/A1 mini vira o mais parecido da mesma camada, sem pergunta, com
     aviso e mudou[].escolhido = true; os valores da P2S dão lugar aos oficiais do irmão ensinado (ficam os ajustes do autor).
   otmEnsinar(bytes, opcoes) -> Promise<{ ok, maquina, perfil, json, avisos }>
     Lê um 3MF salvo pelo Bambu Studio do dono e guarda o perfil completo (impressora, processo e filamentos
     achatados) com a impressão digital. opcoes: { nome, juntarCom (perfil já ensinado da mesma máquina: junta
     processos e filamentos), quando }.
   otmLerFatiado(bytes, opcoes) -> Promise   (aba Comparar)
     Um arquivo fatiado (.gcode.3mf ou projeto salvo depois de fatiar). Lê só o project_settings.config, o slice_info.config e o
     model_settings.config. opcoes: { nome, receita (o copia.receita da cópia que foi fatiada: conferência exata), regras (sem a
     receita e só numa cópia do otimizador pelo nome: conferência pelas regras, com o teto) }.
     { ok, tipo, nome, tamanho, versao, maquina ('A1' | 'A1mini' | 'P2S' | ''), modelo (printer_model), impressora, bico, processo,
       placas: [{ indice, pecas, objetos: [{ nome, base }], fora, suporte, segundos, gramas, filamentos: [{ posicao, id (tray_info_idx),
       tipo, cor, gramas, metros, paraPeca, paraSuporte }] }], pecas, fora, suporte, materiais: [{ tipo, id, cor, nome, paraSuporte }],
       chaveMaterial ('PLA GFL99 + ...': o mesmo material = a mesma chave), copia: { ehCopia, maquina, referencia } (pelo nome),
       receita: { base: 'copia' | 'regras' | '', conferidas, desfeitas: [{ chave, rotulo, esperado, fatiado, suave, texto }], vaso } }
     Tempo e gramas para a tela vêm do lerArquivoFatiado (js/fatiador.js); segundos e gramas aqui são os mesmos do slice_info.
   otmCompararDevolvido(entregue, devolvido) -> Promise   (aba Ajustes: "Conferir o que o Bambu Studio desfez")
     A cópia que a página gerou contra o arquivo que o dono salvou depois de abrir no Bambu Studio (o comparar_devolvidos.py).
     { ok, passou, maquina, maquinaSalvo, versoes: { copia, salvo }, receitaVoltou: [{ chave, rotulo, copia, salvo, texto }] (a receita,
       e o suporte quando ele está ligado na cópia), maquinaMudou: [...], pecas: { copia, salvo, texto } | null, sumiu: [texto] (camada
       variável e faixas de altura), outras: [{ chave, rotulo, grupo, texto }] (até 60), nOutras, nFormato (só de formato),
       sairam: [chaves], entraram: [chaves] }. passou = nada da receita voltou, a máquina e as peças ficaram e nada sumiu.
   otmLerEnsinado(perfil ou JSON) -> { ok, perfil, maquina }
   otmMontarConfig(entrada, destino, ensinados, regras, escolhas) -> { ok, estado, config, texto, mudou, riscos, avisos,
     perguntas, ofertas, edicoesModelo, diferencas, herancas, naoPronta, beneficio, torres }   o miolo de otmGerar, sem ZIP
     (testes e tela). Sem a geometria, a torre de purga só é conferida contra a mesa (contra as peças, só no otmGerar).
     entrada: { config (objeto ou JSON), configModelo, usadas, camadaVariavel, faixas, pinturas, versao }.
   otmLerProjeto(texto) -> { ok, config, quebra, avisos };  otmGravarProjeto(config, { quebra }) -> { ok, texto }
   otmNormalizarRegras(regras) -> { ok, regras, avisos };  otmRegrasPadrao() -> cópia de OTM_REGRAS_PADRAO
   otmSha256(bytes) -> Promise<{ ok, sha256 }>;  otmNomeSaida(nome, maquina, quando, { referencia }) -> texto
     (só o fim que o motor põe sai do nome; nunca devolve o nome do arquivo que entrou: no mesmo minuto ganha -2)
   otmGrupoDaChave(chave) -> 'processo' | 'filamento' | 'impressora' | 'projeto';  otmCompararVersao(a, b) -> -1 | 0 | 1
   --------------------------------------------------------------------------------------------------------- */
'use strict';

(function () {
  /* ======================================================================================================
     Fatos pequenos: só nomes (de máquinas, perfis e chaves) e regras reescritas
     ====================================================================================================== */
  const MAQ = Object.freeze({
    A1: Object.freeze({ id: 'A1', rotulo: 'A1', arquivo: 'A1', impressora: 'Bambu Lab A1 0.4 nozzle', modelo: 'Bambu Lab A1', mesa: 256, sufixo: '@BBL A1' }),
    A1mini: Object.freeze({ id: 'A1mini', rotulo: 'A1 mini', arquivo: 'A1mini', impressora: 'Bambu Lab A1 mini 0.4 nozzle', modelo: 'Bambu Lab A1 mini', mesa: 180, sufixo: '@BBL A1M' }),
  });
  const MAQUINAS = ['A1', 'A1mini'];
  // P2S (bico 0,4) só como ORIGEM (pedido do dono em 02/12/2026: "a minha no momento é a P2S"): o projeto dela vira as duas
  // cópias, A1 e A1 mini. Ela não é cópia nem pode ser ensinada (MAQ continua só com as duas de destino).
  const ORIGENS = Object.freeze({
    P2S: Object.freeze({ id: 'P2S', rotulo: 'P2S', impressora: 'Bambu Lab P2S 0.4 nozzle', modelo: 'Bambu Lab P2S', mesa: 256, sufixo: '@BBL P2S' }),
  });
  const rotuloDe = m => (tem(MAQ, m) ? MAQ[m].rotulo : tem(ORIGENS, m) ? ORIGENS[m].rotulo : '');
  // Variante de extrusora das cópias: a A1 e a A1 mini só têm a "Direct Drive Standard" (a P2S tem 3; perfis 02.08.00.05)
  const VARIANTE_PADRAO = 'Direct Drive Standard';
  const outraMaquina = m => (m === 'A1' ? 'A1mini' : 'A1');
  const nomes = s => s.trim().split(/\s+/);

  // Grupos de chaves do Bambu Studio 02.08.02.61 (Preset.cpp: s_Preset_print_options, s_Preset_filament_options,
  // s_Preset_printer_options, s_Preset_machine_limits_options e as chaves por extrusora). Só os nomes.
  const CHAVES_PROCESSO = new Set(nomes(
    'layer_height initial_layer_print_height wall_loops slice_closing_radius spiral_mode spiral_mode_smooth ' +
    'spiral_mode_max_xy_smoothing slicing_mode top_shell_layers top_shell_thickness bottom_shell_layers ' +
    'bottom_shell_thickness ensure_vertical_shell_thickness reduce_crossing_wall detect_thin_wall ' +
    'detect_overhang_wall top_color_penetration_layers bottom_color_penetration_layers ' +
    'infill_instead_top_bottom_surfaces smooth_speed_discontinuity_area smooth_coefficient seam_position ' +
    'seam_placement_away_from_overhangs wall_sequence is_infill_first sparse_infill_density fill_multiline ' +
    'sparse_infill_pattern sparse_infill_anchor sparse_infill_anchor_max top_surface_pattern ' +
    'monotonic_travel_into_wall locked_skin_infill_pattern locked_skeleton_infill_pattern bottom_surface_pattern ' +
    'internal_solid_infill_pattern infill_direction bridge_angle infill_shift_step skeleton_infill_density ' +
    'infill_lock_depth skin_infill_depth skin_infill_density infill_rotate_step top_surface_density ' +
    'bottom_surface_density symmetric_infill_y_axis sparse_infill_lattice_angle_1 sparse_infill_lattice_angle_2 ' +
    'minimum_sparse_infill_area reduce_infill_retraction_mode ironing_pattern ironing_type ironing_flow ironing_speed ' +
    'ironing_spacing ironing_direction ironing_inset enable_support_ironing support_ironing_pattern ' +
    'support_ironing_speed support_ironing_flow support_ironing_spacing support_ironing_inset ' +
    'support_ironing_direction max_travel_detour_distance avoid_crossing_wall_includes_support fuzzy_skin ' +
    'fuzzy_skin_thickness fuzzy_skin_point_distance fuzzy_skin_first_layer fuzzy_skin_noise_type fuzzy_skin_scale ' +
    'fuzzy_skin_octaves fuzzy_skin_persistence fuzzy_skin_mode max_volumetric_extrusion_rate_slope_positive ' +
    'max_volumetric_extrusion_rate_slope_negative inner_wall_speed outer_wall_speed sparse_infill_speed ' +
    'internal_solid_infill_speed top_surface_speed support_speed support_object_xy_distance ' +
    'support_object_first_layer_gap support_interface_speed bridge_speed gap_infill_speed travel_speed travel_speed_z ' +
    'initial_layer_speed outer_wall_acceleration initial_layer_acceleration top_surface_acceleration ' +
    'default_acceleration travel_acceleration travel_short_distance_acceleration initial_layer_travel_acceleration ' +
    'inner_wall_acceleration sparse_infill_acceleration accel_to_decel_enable accel_to_decel_factor skirt_loops ' +
    'skirt_distance skirt_per_object skirt_height draft_shield brim_width brim_object_gap brim_type enable_support ' +
    'support_type support_threshold_angle enforce_support_layers raft_layers raft_first_layer_density ' +
    'raft_first_layer_expansion raft_contact_distance raft_expansion support_base_pattern ' +
    'support_base_pattern_spacing support_expansion support_style print_extruder_id print_extruder_variant ' +
    'independent_support_layer_height top_z_overrides_xy_distance support_angle support_interface_top_layers ' +
    'support_interface_bottom_layers support_interface_pattern support_interface_spacing ' +
    'support_interface_loop_pattern support_top_z_distance support_on_build_plate_only support_critical_regions_only ' +
    'support_remove_small_overhang bridge_no_support thick_bridges max_bridge_length print_sequence filename_format ' +
    'wall_filament support_bottom_z_distance sparse_infill_filament solid_infill_filament support_filament ' +
    'support_interface_filament support_interface_not_for_body ooze_prevention standby_temperature_delta ' +
    'interface_shells line_width initial_layer_line_width inner_wall_line_width outer_wall_line_width ' +
    'sparse_infill_line_width internal_solid_infill_line_width skin_infill_line_width skeleton_infill_line_width ' +
    'top_surface_line_width support_line_width infill_wall_overlap bridge_flow counterbore_hole_bridging ' +
    'elefant_foot_compensation xy_contour_compensation xy_hole_compensation resolution enable_prime_tower ' +
    'prime_tower_enable_framework prime_tower_width prime_tower_brim_width prime_tower_skip_points ' +
    'prime_tower_max_speed enable_tower_interface_features prime_tower_rib_wall prime_tower_extra_rib_length ' +
    'prime_tower_rib_width prime_tower_fillet_wall prime_tower_infill_gap prime_tower_lift_speed ' +
    'prime_tower_lift_height prime_tower_flat_ironing enable_circle_compensation circle_compensation_manual_offset ' +
    'apply_scarf_seam_on_circles wipe_tower_no_sparse_layers flush_into_infill flush_into_objects flush_into_support ' +
    'process_notes enable_mixed_color_sublayer tree_support_branch_angle tree_support_wall_count ' +
    'tree_support_branch_distance tree_support_branch_diameter tree_support_branch_diameter_angle ' +
    'detect_narrow_internal_solid_infill gcode_add_line_number enable_arc_fitting precise_z_height infill_combination ' +
    'support_bottom_interface_spacing enable_overhang_speed overhang_1_4_speed overhang_2_4_speed overhang_3_4_speed ' +
    'overhang_4_4_speed overhang_totally_speed enable_height_slowdown slowdown_start_height slowdown_start_speed ' +
    'slowdown_start_acc slowdown_end_height slowdown_end_speed slowdown_end_acc initial_layer_infill_speed ' +
    'top_one_wall_type top_area_threshold only_one_wall_first_layer timelapse_type internal_bridge_support_thickness ' +
    'wall_generator wall_transition_length wall_transition_filter_deviation wall_transition_angle ' +
    'wall_distribution_count min_feature_size min_bead_width post_process seam_gap wipe_speed ' +
    'top_solid_infill_flow_ratio initial_layer_flow_ratio default_jerk outer_wall_jerk inner_wall_jerk infill_jerk ' +
    'top_surface_jerk initial_layer_jerk travel_jerk filter_out_gap_fill mmu_segmented_region_max_width ' +
    'mmu_segmented_region_interlocking_depth small_perimeter_speed small_perimeter_threshold ' +
    'z_direction_outwall_speed_continuous vertical_shell_speed detect_floating_vertical_shell ' +
    'enable_wrapping_detection enable_order_independent_overlap_carving print_flow_ratio exclude_object ' +
    'override_filament_scarf_seam_setting seam_slope_type seam_slope_conditional scarf_angle_threshold ' +
    'seam_slope_start_height seam_slope_entire_loop seam_slope_min_length seam_slope_steps seam_slope_inner_walls ' +
    'role_base_wipe_speed seam_slope_gap precise_outer_wall interlocking_beam interlocking_orientation ' +
    'interlocking_beam_layer_count interlocking_depth interlocking_boundary_avoidance interlocking_beam_width ' +
    'embedding_wall_into_infill alternate_extra_wall print_settings_id print_compatible_printers'));
  const CHAVES_FILAMENTO = new Set(nomes(
    'default_filament_colour required_nozzle_HRC filament_diameter volumetric_speed_coefficients filament_type ' +
    'filament_soluble filament_is_support filament_printable filament_extruder_compatibility filament_scarf_seam_type ' +
    'filament_scarf_height filament_scarf_gap filament_scarf_length filament_max_volumetric_speed impact_strength_z ' +
    'filament_ramming_volumetric_speed filament_ramming_volumetric_speed_nc filament_adaptive_volumetric_speed ' +
    'filament_flow_ratio filament_density filament_adhesiveness_category filament_metal_stickiness filament_cost ' +
    'filament_minimal_purge_on_wipe_tower nozzle_temperature nozzle_temperature_initial_layer cool_plate_temp ' +
    'eng_plate_temp hot_plate_temp textured_plate_temp cool_plate_temp_initial_layer eng_plate_temp_initial_layer ' +
    'hot_plate_temp_initial_layer textured_plate_temp_initial_layer supertack_plate_temp_initial_layer ' +
    'supertack_plate_temp circle_compensation_speed counter_coef_1 counter_coef_2 counter_coef_3 hole_coef_1 ' +
    'hole_coef_2 hole_coef_3 counter_limit_min counter_limit_max hole_limit_min hole_limit_max diameter_limit ' +
    'temperature_vitrification reduce_fan_stop_start_freq slow_down_for_layer_cooling ' +
    'no_slow_down_for_cooling_on_outwalls cooling_slowdown_logic cooling_perimeter_transition_distance fan_min_speed ' +
    'filament_ramming_travel_time filament_pre_cooling_temperature filament_ramming_travel_time_nc ' +
    'filament_pre_cooling_temperature_nc fan_max_speed enable_overhang_bridge_fan overhang_fan_speed ' +
    'ironing_fan_speed pre_start_fan_time overhang_fan_threshold overhang_threshold_participating_cooling ' +
    'close_fan_the_first_x_layers first_x_layer_part_fan_speed close_additional_fan_first_x_layers ' +
    'first_x_layer_fan_speed full_fan_speed_layer additional_fan_full_speed_layer fan_cooling_layer_time ' +
    'slow_down_layer_time slow_down_min_speed filament_start_gcode filament_end_gcode activate_air_filtration ' +
    'during_print_exhaust_fan_speed complete_print_exhaust_fan_speed filament_retraction_length filament_z_hop ' +
    'filament_z_hop_types filament_retraction_speed filament_deretraction_speed filament_retract_length_nc ' +
    'filament_retract_restart_extra filament_retraction_minimum_travel filament_retract_when_changing_layer ' +
    'filament_wipe filament_retract_before_wipe filament_vendor filament_wipe_distance additional_cooling_fan_speed ' +
    'nozzle_temperature_range_low nozzle_temperature_range_high filament_extruder_variant enable_pressure_advance ' +
    'pressure_advance chamber_temperatures filament_notes filament_long_retractions_when_cut ' +
    'filament_retraction_distances_when_cut filament_shrink filament_velocity_adaptation_factor ' +
    'filament_change_length filament_change_length_nc filament_prime_volume filament_prime_volume_nc ' +
    'filament_flush_volumetric_speed filament_flush_temp filament_flush_temp_fast long_retractions_when_ec ' +
    'retraction_distances_when_ec filament_enable_overhang_speed filament_bridge_speed filament_overhang_1_4_speed ' +
    'filament_overhang_2_4_speed filament_overhang_3_4_speed filament_overhang_4_4_speed ' +
    'filament_overhang_totally_speed override_process_overhang_speed filament_preheat_temperature_delta ' +
    'filament_cooling_before_tower filament_tower_interface_pre_extrusion_dist ' +
    'filament_tower_interface_pre_extrusion_length filament_tower_ironing_area filament_tower_interface_purge_volume ' +
    'filament_tower_interface_print_temp filament_dev_ams_drying_ams_limitations filament_dev_ams_drying_temperature ' +
    'filament_dev_ams_drying_time filament_dev_ams_drying_heat_distortion_temperature ' +
    'filament_dev_chamber_drying_bed_temperature filament_dev_chamber_drying_time ' +
    'filament_dev_drying_softening_temperature filament_dev_drying_cooling_temperature filament_settings_id'));
  const CHAVES_IMPRESSORA = new Set(nomes(
    'printer_technology printable_area extruder_printable_area bed_exclude_area bed_heat_soak_area bed_custom_texture ' +
    'bed_custom_model gcode_flavor single_extruder_multi_material machine_start_gcode machine_end_gcode ' +
    'printing_by_object_gcode before_layer_change_gcode layer_change_gcode time_lapse_gcode wrapping_detection_gcode ' +
    'change_filament_gcode printer_model printer_variant printer_extruder_id printer_extruder_variant ' +
    'extruder_variant_list default_nozzle_volume_type printable_height extruder_printable_height ' +
    'extruder_clearance_dist_to_rod extruder_clearance_max_radius extruder_clearance_height_to_lid ' +
    'extruder_clearance_height_to_rod nozzle_height master_extruder_id default_print_profile silent_mode ' +
    'scan_first_layer wrapping_detection_layers wrapping_exclude_area machine_load_filament_time ' +
    'machine_unload_filament_time ams_filament_load_time_ams ams_filament_load_time_ams_lite ' +
    'ams_filament_load_time_n3f_s ams_filament_unload_time_ams ams_filament_unload_time_ams_lite ' +
    'ams_filament_unload_time_n3f_s default_ams_type machine_pause_gcode template_custom_gcode ' +
    'machine_hotend_change_time nozzle_type auxiliary_fan fan_direction nozzle_volume upward_compatible_machine ' +
    'z_hop_types support_chamber_temp_control support_air_filtration support_cooling_filter cooling_filter_enabled ' +
    'printer_structure farthest_point_timelapse thumbnail_size best_object_pos head_wrap_detect_zone printer_notes ' +
    'print_in_clockwise enable_long_retraction_when_cut long_retractions_when_cut retraction_distances_when_cut ' +
    'host_type print_host printhost_apikey print_host_webui printhost_cafile printhost_port ' +
    'printhost_authorization_type printhost_user printhost_password printhost_ssl_ignore_revoke ' +
    'use_relative_e_distances extruder_type use_firmware_retraction grab_length machine_switch_extruder_time ' +
    'hotend_cooling_rate hotend_heating_rate enable_pre_heating support_object_skip_flush physical_extruder_map ' +
    'bed_temperature_formula machine_prepare_compensation_time nozzle_flush_dataset group_algo_with_time ' +
    'extruder_max_nozzle_count support_fast_purge_mode machine_max_acceleration_extruding ' +
    'machine_max_acceleration_retracting machine_max_acceleration_travel machine_max_acceleration_x ' +
    'machine_max_acceleration_y machine_max_acceleration_z machine_max_acceleration_e machine_max_speed_x ' +
    'machine_max_speed_y machine_max_speed_z machine_max_speed_e machine_min_extruding_rate machine_min_travel_rate ' +
    'machine_max_jerk_x machine_max_jerk_y machine_max_jerk_z machine_max_jerk_e machine_max_force_Y ' +
    'machine_bed_mass_Y machine_max_printed_mass default_filament_profile deretraction_speed extruder_colour ' +
    'extruder_offset max_layer_height min_layer_height nozzle_diameter retract_before_wipe retract_length_toolchange ' +
    'retract_lift_above retract_lift_below retract_restart_extra retract_restart_extra_toolchange ' +
    'retract_when_changing_layer retraction_length retraction_minimum_travel retraction_speed wipe wipe_distance ' +
    'z_hop printer_settings_id'));
  // Conexão com a impressora (endereço, chave, senha): nunca sai do arquivo do dono nem entra no perfil ensinado.
  const CHAVES_CONEXAO = new Set(nomes('host_type print_host printhost_apikey print_host_webui printhost_cafile printhost_port ' +
    'printhost_authorization_type printhost_user printhost_password printhost_ssl_ignore_revoke'));
  // Chaves novas do Bambu Studio 02.09.02.62 (perfis 02.09.00.89; protótipo P2S), no grupo dos perfis em que aparecem. Sem elas, a
  // impressora ensinada na 02.09 não levaria estas chaves, e uma lista por variante nova (hotend_cooling_rate_on_rack, 3 na P2S) ficaria
  // com as posições da P2S na cópia. As que nenhum perfil traz (conformal_*, periodic_modifier*...) ficam fora, como chaves do projeto.
  for (const k of nomes('ams_nozzle_idx aux_fan_independent_control aux_fan_standard_side default_wipe_tower_pos handle_hotend_as_extruder ' +
    'hotend_cooling_rate_on_rack sync_auxiliary_fan_to_second_fan')) CHAVES_IMPRESSORA.add(k);
  for (const k of nomes('initial_layer_infill_line_width prime_tower_acceleration prime_tower_feedrate_factor prime_tower_ironing_speed ' +
    'prime_tower_line_ironing prime_tower_line_width prime_tower_ramming_line_width prime_tower_side_scrape prime_tower_side_scrape_along_length ' +
    'prime_tower_side_scrape_face prime_tower_side_scrape_height prime_tower_side_scrape_length prime_tower_side_scrape_point_spacing ' +
    'prime_tower_side_scrape_speed prime_tower_side_scrape_wall_gap prime_tower_tail_slowdown_volume prime_tower_tail_speed_factor ' +
    'prime_tower_wipe_distance prime_tower_wipe_speed seam_embedded_headroom')) CHAVES_PROCESSO.add(k);
  for (const k of nomes('close_optional_fan_first_x_layers effect_plate_temp effect_plate_temp_initial_layer filament_idle_travel_cooling_enabled ' +
    'filament_pre_heating_enabled filament_prime_tower_speed_factor_curve filament_retract_length_toolchange filament_retract_restart_extra_toolchange ' +
    'fins_extrude_safe_temp first_x_layer_optional_fan_speed min_temperature_when_ec optional_cooling_fan_speed optional_fan_full_speed_layer')) CHAVES_FILAMENTO.add(k);
  // Por posição de filamento, fora do grupo, mas que acompanham o perfil (a cor fica sempre a do arquivo)
  const FILAMENTO_POSICAO = new Set(['filament_ids']);
  // Chaves que mudam entre irmãos @BBL A1 e @BBL A1M (perfis 02.08.00.05; os valores vêm do que o dono ensina)
  const PROCESSO_MUDA_IRMAOS = ['elefant_foot_compensation', 'default_acceleration'];
  const FILAMENTO_MUDA_IRMAOS = ['hot_plate_temp', 'hot_plate_temp_initial_layer', 'textured_plate_temp', 'textured_plate_temp_initial_layer',
    'nozzle_temperature', 'nozzle_temperature_initial_layer', 'fan_cooling_layer_time', 'fan_max_speed', 'fan_min_speed', 'overhang_fan_speed'];
  // Nomes de processo com irmão nas duas máquinas (o nome base; o sufixo é @BBL A1 ou @BBL A1M)
  const PROCESSOS_BASE = new Set(['0.08mm Extra Fine', '0.08mm High Quality', '0.12mm Fine', '0.12mm High Quality', '0.16mm High Quality',
    '0.16mm Optimal', '0.20mm Standard', '0.20mm Strength', '0.24mm Draft', '0.28mm Extra Draft']);
  // Filamentos da A1 com irmão na A1 mini (mesmo filament_id). O irmão é o mesmo nome com @BBL A1M, menos as exceções.
  const FILAMENTOS_A1 = [
    'Bambu PLA Basic', 'Bambu PLA Matte', 'Bambu PLA Metal', 'Bambu PLA Silk', 'Bambu PLA Silk+', 'Bambu PLA Marble', 'Bambu PLA Sparkle',
    'Bambu PLA Tough', 'Bambu PLA Tough+', 'Bambu PLA Aero', 'Bambu PLA Glow', 'Bambu PLA Dynamic', 'Bambu PLA Galaxy', 'Bambu PLA Wood',
    'Bambu PLA Translucent', 'Bambu PLA Lite', 'Bambu PLA Pure', 'Bambu PLA-CF', 'Bambu PETG Basic', 'Bambu PETG Translucent', 'Bambu PETG HF',
    'Bambu PETG Matte', 'Bambu PETG-CF @BBL A1 0.4 nozzle', 'PolyLite PETG', 'Generic PETG HF', 'Generic PCTG', 'Generic PETG', 'PolyLite PLA',
    'PolyTerra PLA', 'eSUN PLA+', 'Overture PLA', 'Overture Matte PLA', 'Generic PLA High Speed', 'Generic PLA Silk', 'Generic PLA-CF',
    'Generic PLA', 'Generic PP', 'Generic PE-CF', 'Generic PE', 'Generic PHA', 'Generic EVA', 'Bambu Support W', 'Bambu Support For PLA',
    'Bambu PVA', 'Bambu Support For PLA/PETG', 'Generic BVOH', 'Generic HIPS', 'Generic PVA', 'Bambu TPU 95A HF', 'Bambu TPU 95A',
    'Bambu TPU for AMS', 'Bambu TPU 90A', 'Generic TPU for AMS', 'Generic TPU',
    'Bambu PLA Palette @BBL A1 0.4 nozzle',   // P2S: novo nos perfis 02.09.00.89 (GFA20)
  ].map(n => (/@BBL /.test(n) ? n : n + ' @BBL A1'));
  const FILAMENTO_EXCECOES = {
    'Bambu PETG Basic @BBL A1': 'Bambu PETG Basic @BBL A1M 0.4 nozzle',
    'Bambu PETG Matte @BBL A1': 'Bambu PETG Matte @BBL A1M 0.4 nozzle',
    'Bambu PETG-CF @BBL A1 0.4 nozzle': 'Bambu PETG-CF @BBL A1M 0.4 nozzle',
    'Bambu PLA Palette @BBL A1 0.4 nozzle': 'Bambu PLA Palette @BBL A1M 0.4 nozzle',
  };
  // Filamentos oficiais só da A1, sem versão para a A1 mini (incompatibilidade real: a página pergunta)
  const FILAMENTOS_SO_A1 = new Set([
    'Bambu ABS', 'Bambu ASA @BBL A1 0.4 nozzle', 'Bambu ASA-Aero', 'Bambu ABS-GF', 'Bambu ASA-CF', 'PolyLite ABS', 'PolyLite ASA', 'Generic ASA',
    'Generic ABS', 'Bambu PC', 'Bambu PC FR', 'Generic PC', 'Generic PETG-CF', 'Bambu PA-CF', 'Bambu PAHT-CF', 'Bambu PA6-CF', 'Bambu PA6-GF',
    'Generic PA-CF', 'Generic PA', 'Generic PP-GF', 'Generic PP-CF', 'Bambu Support G', 'Bambu Support For PA/PET', 'Bambu Support for ABS', 'Bambu PET-CF',
  ].map(n => (/@BBL /.test(n) ? n : n + ' @BBL A1')));
  const IDS_SO_A1 = new Set(nomes('GFB00 GFB01 GFB02 GFB50 GFB51 GFB60 GFB61 GFB98 GFB99 GFC00 GFC01 GFC99 GFG98 GFN03 GFN04 GFN05 GFN08 GFN98 GFN99 ' +
    'GFP95 GFP96 GFS01 GFS03 GFS06 GFT01'));
  const A1_PARA_MINI = new Map(), MINI_PARA_A1 = new Map();
  for (const n of FILAMENTOS_A1) {
    const m = FILAMENTO_EXCECOES[n] || n.replace(/ @BBL A1$/, ' @BBL A1M');
    A1_PARA_MINI.set(n, m);
    MINI_PARA_A1.set(m, n);
  }
  /* P2S como origem (estudo P2S, perfis 02.08.00.05 e 02.09.00.89; só nomes). Processo: o irmão de mesmo nome base na A1 e na
     A1 mini; sem irmão de mesmo nome, os da mesma camada, do mais parecido para o menos (chaves que diferem): a página usa o
     primeiro e avisa (sem pergunta: decisão do dono, um clique a menos). O primeiro da lista igual ao nome base = irmão de
     mesmo nome. */
  const PROCESSOS_P2S = Object.freeze({
    '0.08mm High Quality': ['0.08mm High Quality'], '0.12mm High Quality': ['0.12mm High Quality'], '0.16mm High Quality': ['0.16mm High Quality'],
    '0.20mm Standard': ['0.20mm Standard'], '0.16mm Standard': ['0.16mm Optimal', '0.16mm High Quality'],
    '0.20mm High Quality': ['0.20mm Standard', '0.20mm Strength'], '0.24mm Standard': ['0.24mm Draft'],
  });
  // Chaves de processo que mudam entre a P2S e o irmão da A1/A1 mini nos 7 pares, nos perfis 02.08.00.05 e 02.09.00.89 (os valores
  // vêm do processo ensinado)
  const PROCESSO_MUDA_P2S = nomes('elefant_foot_compensation monotonic_travel_into_wall prime_tower_flat_ironing smooth_coefficient travel_speed ' +
    'prime_tower_brim_width prime_tower_width default_acceleration overhang_1_4_speed overhang_2_4_speed overhang_3_4_speed overhang_4_4_speed ' +
    'internal_solid_infill_speed outer_wall_acceleration sparse_infill_speed inner_wall_speed outer_wall_speed sparse_infill_pattern ' +
    'top_color_penetration_layers top_surface_speed gap_infill_speed enable_arc_fitting');
  // Filamentos da P2S 0.4 com irmão na A1 (72 de 75 nos perfis 02.09.00.89; 71 de 74 nos 02.08.00.05; mesmo filament_id): o nome é "<base> @BBL P2S" ou, nos 14 de
  // FILAMENTOS_P2S_04, "<base> @BBL P2S 0.4 nozzle". O irmão da A1 é o nome A1 do motor de mesma base; o da A1 mini, o irmão A1M
  // desse (os 25 só da A1 não têm). Os 3 PPA não têm irmão em nenhuma das duas.
  const FILAMENTOS_P2S_BASE = [
    'Bambu PLA Basic', 'Bambu PLA Matte', 'Bambu PLA Metal', 'Bambu PLA Silk', 'Bambu PLA Silk+', 'Bambu PLA Marble', 'Bambu PLA Sparkle',
    'Bambu PLA Tough', 'Bambu PLA Tough+', 'Bambu PLA Aero', 'Bambu PLA Glow', 'Bambu PLA Dynamic', 'Bambu PLA Galaxy', 'Bambu PLA Wood',
    'Bambu PLA Translucent', 'Bambu PLA Lite', 'Bambu PLA Pure', 'Bambu PLA-CF', 'Bambu ABS', 'Bambu ASA', 'Bambu ASA-Aero', 'Bambu ABS-GF',
    'Bambu ASA-CF', 'Generic ASA', 'Generic ABS', 'Bambu PC', 'Bambu PC FR', 'Generic PC', 'Bambu PETG Basic', 'Bambu PETG Translucent',
    'Bambu PETG HF', 'Bambu PETG Matte', 'Bambu PETG-CF', 'Generic PETG HF', 'Generic PCTG', 'Generic PETG-CF', 'Generic PETG',
    'Generic PLA High Speed', 'Generic PLA Silk', 'Generic PLA-CF', 'Generic PLA', 'Bambu PA-CF', 'Bambu PAHT-CF', 'Bambu PA6-CF', 'Bambu PA6-GF',
    'Generic PA-CF', 'Generic PA', 'Generic PP-GF', 'Generic PP-CF', 'Generic PP', 'Generic PE-CF', 'Generic PE', 'Generic PHA', 'Generic EVA',
    'Bambu Support W', 'Bambu Support G', 'Bambu Support For PLA', 'Bambu Support For PA/PET', 'Bambu PVA', 'Bambu Support For PLA/PETG',
    'Bambu Support for ABS', 'Generic BVOH', 'Generic HIPS', 'Generic PVA', 'Bambu PET-CF', 'Bambu TPU 95A HF', 'Bambu TPU 95A', 'Bambu TPU for AMS',
    'Bambu TPU 90A', 'Generic TPU for AMS', 'Generic TPU', 'Bambu PLA Palette',
  ];
  const FILAMENTOS_P2S_04 = new Set(['Bambu PLA Translucent', 'Bambu PLA Lite', 'Bambu PLA Pure', 'Bambu PLA-CF', 'Bambu ASA', 'Bambu ASA-CF', 'Bambu PC',
    'Bambu PC FR', 'Bambu PETG Basic', 'Bambu PETG Translucent', 'Bambu PETG HF', 'Bambu PETG Matte', 'Bambu PETG-CF', 'Generic PETG HF']);
  const FILAMENTOS_SO_P2S = new Set(['Bambu PPA-CF @BBL P2S', 'Generic PPA-GF @BBL P2S', 'Generic PPA-CF @BBL P2S']);
  const IDS_SO_P2S = new Set(nomes('GFN06 GFN96 GFN97'));
  const A1_POR_BASE = new Map([...FILAMENTOS_A1, ...FILAMENTOS_SO_A1].map(n => [n.replace(/ @BBL A1( 0\.4 nozzle)?$/, ''), n]));
  const P2S_PARA_A1 = new Map(FILAMENTOS_P2S_BASE.filter(b => A1_POR_BASE.has(b))
    .map(b => [b + ' @BBL P2S' + (FILAMENTOS_P2S_04.has(b) ? ' 0.4 nozzle' : ''), A1_POR_BASE.get(b)]));
  // Na troca da P2S, estes ficam como no arquivo (identidade e cor do material), também com o irmão ensinado
  const FILAMENTO_IDENTIDADE = new Set(['filament_colour', 'filament_settings_id', 'filament_ids']);
  const PROCESSO_IDENTIDADE = new Set(['print_settings_id', 'print_compatible_printers']);
  // Mesas: a A1 mini não aceita Cool Plate nem Engineering Plate (machine/Bambu Lab A1 mini.json, not_support_bed_type)
  const MESA_RUIM_MINI = /^(cool plate|engineering plate|cool_plate|eng_plate)$/i;
  const MESA_NOME = { cool_plate: 'Cool Plate', eng_plate: 'Engineering Plate', hot_plate: 'High Temp Plate', textured_plate: 'Textured PEI Plate', supertack_plate: 'Supertack Plate' };
  const MESA_TEMPERATURA = { 'Cool Plate': 'cool_plate_temp', 'Engineering Plate': 'eng_plate_temp', 'High Temp Plate': 'hot_plate_temp', 'Textured PEI Plate': 'textured_plate_temp', 'Supertack Plate': 'supertack_plate_temp' };
  const MARGEM_TORRE = 15;   // WIPE_TOWER_MARGIN (libslic3r.h:77)
  const TOLERANCIA_TORRE = 1;   // mm: a profundidade da torre é estimada; até isso além da mesa a torre fica onde está
  const BRIM_TORRE = 3, FOLGA_TORRE = 1, PASSO_TORRE = 2;   // mm: brim da torre sem prime_tower_brim_width; folga até o brim das peças; grade da busca
  // Temperatura máxima da mesa aquecida (ficha técnica da Bambu Lab: A1 até 100 °C, A1 mini até 80 °C). Fato da máquina,
  // não valor de perfil: um filamento mantido que pede mais que isso não sai como "sem pendência".
  const MESA_MAXIMA = { A1: 100, A1mini: 80 };
  // Chaves da receita que valem como teto (PDF p.1: aumente o preenchimento só com necessidade concreta; p.4: priorize a
  // maior redução): o arquivo que já está abaixo fica como está; a receita só reduz.
  const TETO = new Set(['wall_loops', 'sparse_infill_density', 'skeleton_infill_density', 'skin_infill_density', 'top_shell_layers', 'bottom_shell_layers',
    'top_shell_thickness', 'bottom_shell_thickness']);
  // Com o modo vaso, o Bambu Studio força estas chaves (1 parede, nada em cima, 0%); o fundo é o fundo do vaso
  const VASO = new Set(['wall_loops', 'top_shell_layers', 'top_shell_thickness', 'sparse_infill_density', 'skeleton_infill_density', 'skin_infill_density',
    'sparse_infill_pattern', 'bottom_shell_layers', 'bottom_shell_thickness']);
  const MAX_TEXTO = 2000;   // caracteres por mensagem (um nome enorme dentro da configuração não incha a resposta)
  const MAX_NOME_TELA = 200, MAX_TEXTO_MODELO = 1000;
  const MAX_PONTOS_DESENHO = 20000, MAX_PONTOS_PECA = 64;   // contornos do desenho da mesa (todas as peças / uma peça)
  const eGcode = k => /gcode/i.test(k);
  const PADROES_PREENCHIMENTO = new Set(nomes('gyroid grid zig-zag line cubic triangles tri-hexagon honeycomb adaptivecubic lightning crosshatch ' +
    'concentric 3dhoneycomb hilbertcurve archimedeanchords octagramspiral alignedrectilinear supportcubic crosszag lockedzag'));
  const ESTILOS_SUPORTE = new Set(['default', 'grid', 'snug', 'tree_slim', 'tree_strong', 'tree_hybrid', 'tree_organic']);
  const TIPOS_ELEVACAO = new Set(['Auto Lift', 'Normal Lift', 'Slope Lift', 'Spiral Lift']);
  // Receita (critica.decididoPorNos 14): chave do Bambu -> grupo
  const RECEITA_PROCESSO = ['layer_height', 'initial_layer_print_height', 'wall_loops', 'sparse_infill_pattern', 'sparse_infill_density',
    'skeleton_infill_density', 'skin_infill_density', 'top_shell_layers', 'bottom_shell_layers', 'top_shell_thickness', 'bottom_shell_thickness',
    'reduce_crossing_wall', 'max_travel_detour_distance'];
  const RECEITA_IMPRESSORA = ['z_hop', 'z_hop_types'];
  // Tabela de suporte por material (critica.decididoPorNos 15; a pergunta 2): campo da regra -> chave do Bambu
  const SUPORTE_CAMPOS = [
    ['TopoZ', 'support_top_z_distance', 'num', 0, 5], ['FundoZ', 'support_bottom_z_distance', 'num', 0, 5],
    ['FolgaXY', 'support_object_xy_distance', 'num', 0, 10], ['InterfaceTopo', 'support_interface_top_layers', 'int', 0, 10],
    ['InterfaceFundo', 'support_interface_bottom_layers', 'int', -1, 10], ['EspacoInterface', 'support_interface_spacing', 'num', 0, 10],
  ];
  const IDENTIDADE_PARTE = new Set(nomes('name matrix source_file source_object_id source_volume_id source_offset_x source_offset_y source_offset_z ' +
    'source_in_inches source_in_meters uuid volume_type part_type mesh_shared assembly_src_guid extruder'));

  /* ======================================================================================================
     Regras do dono (chaves otm*, simples, como o CONFIG_PADRAO do Nexos)
     ====================================================================================================== */
  const OTM_REGRAS_PADRAO = Object.freeze({
    otmCamada: 0.28, otmPrimeiraCamada: 0.2, otmParedes: 2, otmPreenchimento: 3, otmPadrao: 'gyroid',
    otmTopo: 3, otmBase: 2, otmEspessuraTopo: 0.8, otmEspessuraBase: 0,
    otmElevacao: 0.6, otmElevacaoTipo: 'Normal Lift', otmDesvioParedes: true, otmDesvioMaximo: 0,
    otmSuporteEstilo: 'tree_slim', otmMaterialPreferido: '',
    otmSuportePLATopoZ: '', otmSuportePLAFundoZ: '', otmSuportePLAFolgaXY: '', otmSuportePLAInterfaceTopo: '', otmSuportePLAInterfaceFundo: '', otmSuportePLAEspacoInterface: '',
    otmSuportePETGTopoZ: '', otmSuportePETGFundoZ: '', otmSuportePETGFolgaXY: '', otmSuportePETGInterfaceTopo: '', otmSuportePETGInterfaceFundo: '', otmSuportePETGEspacoInterface: '',
  });
  const REGRAS_VALIDAS = {
    otmCamada: ['num', 0.04, 1], otmPrimeiraCamada: ['num', 0.04, 1], otmParedes: ['int', 1, 50], otmPreenchimento: ['num', 0, 100],
    otmPadrao: ['um', PADROES_PREENCHIMENTO], otmTopo: ['int', 0, 100], otmBase: ['int', 0, 100], otmEspessuraTopo: ['num', 0, 50],
    otmEspessuraBase: ['num', 0, 50], otmElevacao: ['num', 0, 5], otmElevacaoTipo: ['um', TIPOS_ELEVACAO], otmDesvioParedes: ['sim'],
    otmDesvioMaximo: ['num', 0, 100000], otmSuporteEstilo: ['um', ESTILOS_SUPORTE], otmMaterialPreferido: ['texto'],
  };
  const RE_REGRA_SUPORTE = /^otmSuporte([A-Za-z0-9-]{1,24}?)(TopoZ|FundoZ|FolgaXY|InterfaceTopo|InterfaceFundo|EspacoInterface)$/;

  /* ======================================================================================================
     Mensagens (as de tela vão para OTM_MSG, da parte 1)
     ====================================================================================================== */
  const numBR = v => String(v).replace('.', ',');
  const valorBR = v => {
    if (Array.isArray(v)) return v.map(valorBR).join(', ');
    const s = v == null ? '' : String(v);
    return /^-?\d+(\.\d+)?%?$/.test(s) ? s.replace('.', ',') : s === '' ? '(vazio)' : s;
  };
  const listaBR = l => (l.length <= 1 ? l.join('') : l.slice(0, -1).join(', ') + ' e ' + l[l.length - 1]);
  /* "Filamento 3", "Filamentos 1 a 6", "Filamentos 1, 3 e 4" */
  function rotuloFilamentos(ps) {
    if (ps.length === 1) return 'Filamento ' + ps[0];
    const seguidos = ps.every((p, i) => i === 0 || p === ps[i - 1] + 1);
    return 'Filamentos ' + (seguidos && ps.length > 2 ? ps[0] + ' a ' + ps[ps.length - 1] : listaBR(ps.map(String)));
  }
  /* Junta linhas iguais de posições diferentes: chave -> { posicoes, ... }, na ordem em que apareceram */
  function agrupar() {
    const mapa = new Map();
    return {
      por(chave, posicao, dados) { let g = mapa.get(chave); if (!g) mapa.set(chave, g = Object.assign({ posicoes: [] }, dados)); g.posicoes.push(posicao); },
      grupos() { return [...mapa.values()]; },
    };
  }
  const ROTULOS = {
    layer_height: 'Altura da camada', initial_layer_print_height: 'Primeira camada', wall_loops: 'Paredes', sparse_infill_pattern: 'Padrão do preenchimento',
    sparse_infill_density: 'Preenchimento', skeleton_infill_density: 'Preenchimento (esqueleto)', skin_infill_density: 'Preenchimento (pele)',
    top_shell_layers: 'Camadas de cima', bottom_shell_layers: 'Camadas de baixo', top_shell_thickness: 'Espessura mínima em cima',
    bottom_shell_thickness: 'Espessura mínima embaixo', reduce_crossing_wall: 'Desviar das paredes', max_travel_detour_distance: 'Desvio máximo',
    z_hop: 'Elevação do bico (Z-hop)', z_hop_types: 'Tipo da elevação', support_type: 'Tipo de suporte', support_style: 'Estilo do suporte',
    support_top_z_distance: 'Distância Z em cima do suporte', support_bottom_z_distance: 'Distância Z embaixo do suporte',
    support_object_xy_distance: 'Folga lateral do suporte', support_interface_top_layers: 'Camadas de interface em cima',
    support_interface_bottom_layers: 'Camadas de interface embaixo', support_interface_spacing: 'Espaçamento da interface',
    elefant_foot_compensation: 'Compensação do pé de elefante', default_acceleration: 'Aceleração padrão', curr_bed_type: 'Mesa',
    hot_plate_temp: 'mesa lisa', hot_plate_temp_initial_layer: 'mesa lisa na 1ª camada', textured_plate_temp: 'mesa texturizada',
    textured_plate_temp_initial_layer: 'mesa texturizada na 1ª camada', nozzle_temperature: 'bico', nozzle_temperature_initial_layer: 'bico na 1ª camada',
    fan_cooling_layer_time: 'tempo de camada da ventoinha', fan_max_speed: 'ventoinha máxima', fan_min_speed: 'ventoinha mínima',
    overhang_fan_speed: 'ventoinha nos balanços',
  };
  const rotulo = k => ROTULOS[k] || k;
  const comUnidade = (k, v) => (/temp/.test(k) ? valorBR(v) + ' °C' : /fan|speed$/.test(k) ? valorBR(v) + (/time/.test(k) ? ' s' : '%') : valorBR(v));

  Object.assign(OTM_MSG, {
    projetoInvalido: 'A configuração do projeto (project_settings.config) não é um JSON válido. Salve o projeto de novo no Bambu Studio e envie outra vez.',
    projetoTipos: chaves => 'A configuração tem valores que não são texto (' + listaBR(chaves.slice(0, 5)) + (chaves.length > 5 ? '...' : '') +
      '); o Bambu Studio deixaria de ler essas chaves.',
    semConfig: 'Este .3mf não traz a configuração do projeto. Salve o projeto de novo no Bambu Studio e envie outra vez.',
    semFilamentos: 'A configuração do projeto não diz quais filamentos usa. Salve o projeto de novo no Bambu Studio e envie outra vez.',
    outraImpressora: (modelo, bico) => 'Este projeto é para ' + (modelo ? 'a ' + modelo : 'outra impressora') + (bico ? ' com bico de ' + numBR(bico) + ' mm' : '') +
      '. Por enquanto a página só otimiza projetos da A1, da A1 mini ou da P2S com bico de 0,4 mm. No Bambu Studio, troque a impressora para ' +
      '"Bambu Lab A1 0.4 nozzle" ou "Bambu Lab A1 mini 0.4 nozzle", salve o projeto e envie de novo.',
    ensinarFatiado: 'Para ensinar a máquina, envie o projeto (.3mf) salvo pelo Bambu Studio, não o arquivo fatiado.',
    ensinarNaoOficial: nome => 'A impressora deste projeto é "' + nome + '". Para ensinar, use a impressora oficial "Bambu Lab A1 0.4 nozzle" ou ' +
      '"Bambu Lab A1 mini 0.4 nozzle", sem mudanças, e salve o projeto.',
    ensinarModelo: (nome, modelo) => 'O projeto diz "' + nome + '", mas o modelo da impressora é "' + modelo + '". Salve o projeto de novo com a impressora oficial.',
    ensinarMesa: (m, l, p, a) => 'A mesa deste projeto mede ' + valorBR(l) + ' × ' + valorBR(p) + ' × ' + valorBR(a) + ' mm, diferente da oficial da ' + m +
      '. Use a impressora oficial, sem mudanças.',
    ensinarBico: b => 'O bico deste projeto é de ' + valorBR(b) + ' mm. Para ensinar, use a impressora com bico de 0,4 mm.',
    ensinarPosicoes: quais => (quais.length > 1 ? 'O processo e a impressora deste projeto têm' : quais[0] === 'impressora' ? 'A impressora deste projeto tem' : 'O processo deste projeto tem') +
      ' mudanças em relação ao perfil oficial. Para ensinar, use a impressora e o processo oficiais, sem mudanças (o filamento pode ter as suas).',
    ensinarImpressoraUsuario: pai => 'A impressora deste projeto é um perfil do usuário (feito a partir de "' + pai + '"). Para ensinar, use a impressora oficial.',
    ensinarSemFilamento: 'Este projeto não tem filamento na posição 1. Ponha o filamento (o filamento que você usa) na posição 1 e salve de novo.',
    ensinarSemVersao: 'Não achei a versão do Bambu Studio que salvou este projeto. Salve o projeto de novo no Bambu Studio.',
    ensinarProcessoUsuario: (nome, pai) => 'O processo "' + nome + '" é um perfil do usuário' + (pai ? ' (feito a partir de "' + pai + '")' : '') +
      ': ele foi guardado, mas a troca de máquina usa os processos oficiais.',
    ensinarFilamento1: nome => 'O filamento da posição 1 é "' + nome + '".',
    ensinarJuntou: (p, f) => 'Juntado ao perfil já ensinado: ' + p + (p === 1 ? ' processo' : ' processos') + ' e ' + f + (f === 1 ? ' filamento.' : ' filamentos.'),
    ensinarVersaoNova: (antes, agora) => 'O perfil anterior era do Bambu Studio ' + antes + '; ficou só o novo (' + agora + ').',
    ensinarOutraMaquina: (m1, m2) => 'O perfil já ensinado é da ' + m1 + ' e este projeto é da ' + m2 + ': ficou só o novo.',
    ensinadoInvalido: m => 'O perfil ensinado da ' + m + ' está estragado e foi ignorado. Ensine a máquina de novo na aba Ajustes.',
    ensinadoTrocado: (lugar, m) => 'No lugar da ' + lugar + ' veio o perfil da ' + m + '; ele foi ignorado.',
    regraInvalida: (chave, valor) => 'A regra ' + chave + ' estava com um valor que não serve (' + String(valor).slice(0, 40) + '); valeu o padrão do prompt.',
    tempoLimite: 'A otimização passou do tempo-limite e foi parada. Tente de novo; com arquivo muito pesado, use o computador.',
    cancelado: 'Otimização cancelada.',
    conferenciaFalhou: motivo => 'A cópia não passou na conferência (' + motivo + ') e não foi liberada. Envie o arquivo de novo; se repetir, avise.',
    // cópias
    rotuloCopia: m => m + ' · bico 0,4',
    validacao: 'Estrutura conferida; ainda não fatiado; não está pronto para imprimir.',
    validacaoNaoGerada: 'Cópia não gerada: nada foi conferido nem fatiado.',
    validacaoErro: 'A cópia não saiu (parou antes de ser liberada): nada foi conferido nem fatiado.',
    // benefício: só das mudanças que de fato reduzem (PDF p.3: não invente economia; p.4: apresente o compromisso)
    beneficio: itens => 'Costuma encurtar o tempo e gastar menos filamento (' + listaBR(itens) + '); o suporte e os deslocamentos podem aumentar. ' +
      'Só o fatiamento no Bambu Studio diz o tempo e o peso.',
    beneficioNenhum: 'Nada da receita reduz este arquivo: camada, paredes, preenchimento e camadas de cima e de baixo já estavam iguais ou mais leves. ' +
      'As outras mudanças podem até acrescentar tempo. Só o fatiamento no Bambu Studio diz o tempo e o peso.',
    receitaTeto: itens => 'Ficou como no arquivo, abaixo da receita (a receita não aumenta o que o autor deixou mais leve): ' + itens.join('; ') +
      '. Se a peça precisar de mais, aumente no Bambu Studio.',
    modoVaso: 'Modo vaso ligado: paredes, camadas de cima, preenchimento e o fundo ficaram como no arquivo (o modo vaso controla esses ajustes e o ' +
      'fundo é o do vaso). A receita mudou só o resto.',
    naoCabeComoEsta: 'Não cabe como está: arrume no Bambu Studio.',
    posicaoNaoConferida: 'A posição das peças não foi conferida (a mesa do projeto não veio no arquivo).',
    esperaEnsinar: m => 'Para a cópia ' + m + ' falta o perfil completo da ' + m + '. Ensine a máquina na aba Ajustes (um projeto salvo pelo Bambu Studio ' +
      'com a "Bambu Lab ' + m + ' 0.4 nozzle"). Sem ele, a cópia teria só o rótulo trocado.',
    esperaEnsinarAjustes: (m, chaves) => 'A impressora deste arquivo tem ajustes do autor (' + listaBR(chaves.slice(0, 6)) + (chaves.length > 6 ? '...' : '') +
      '). Para trocar pelo perfil oficial da ' + m + ', ensine a máquina na aba Ajustes.',
    impressoraDoArquivo: (m, v) => 'Impressora: o perfil oficial que veio no próprio arquivo' + (v ? ' (Bambu Studio ' + v + ')' : '') +
      '; o Bambu Studio renova ao abrir. Ensine a ' + m + ' para gravar o perfil atual.',
    ensineDeNovo: (m, va, ve) => 'O arquivo foi salvo numa versão mais nova do Bambu Studio (' + va + ') que a do perfil ensinado da ' + m + ' (' + ve +
      '). Ensine de novo.',
    mudouImpressora: (m, v, n) => 'Impressora trocada para "Bambu Lab ' + m + ' 0.4 nozzle" com o perfil oficial ensinado' + (v ? ' (Bambu Studio ' + v + ')' : '') +
      ': mesa, G-codes de início, fim e troca de filamento, limites de movimento e compatibilidades (' + n + (n === 1 ? ' chave mudou).' : ' chaves mudaram).'),
    mudouImpressoraMesma: (m, v, n, chaves) => {
      const ks = Array.isArray(chaves) ? chaves : [], g = ks.filter(k => /gcode/i.test(k));
      return 'Impressora com o perfil oficial ensinado da ' + m + (v ? ' (Bambu Studio ' + v + ')' : '') + ': ' +
        (!n ? 'igual ao do arquivo.' : n + (n === 1 ? ' chave atualizada' : ' chaves atualizadas') +
          (g.length ? ', como os G-codes.' : ks.length ? ' (' + listaBR(ks.slice(0, 6)) + (ks.length > 6 ? '...' : '') + ').' : '.'));
    },
    ajustesImpressora: itens => 'Ajustes do autor na impressora não foram para a cópia: ' + itens.join('; ') + '.',
    impressoraNaoCoberta: chaves => 'O perfil ensinado não tem estas chaves de impressora, que ficaram como no arquivo: ' + listaBR(chaves.slice(0, 8)) +
      (chaves.length > 8 ? '...' : '') + '. Ensine a máquina de novo.',
    mudouProcesso: (antes, depois, m) => 'Processo: ' + antes + ' → ' + depois + ' (o mesmo processo, na versão da ' + m + ').',
    mudouProcessoPai: (nome, antes, depois) => 'Processo do usuário "' + nome + '": o pai passou de ' + antes + ' para ' + depois + '.',
    processoSemIrmao: (nome, m) => 'O processo "' + nome + '" não tem um irmão conhecido para a ' + m + '; o nome ficou. Confira o processo no Bambu Studio.',
    processoDesconhecido: nome => 'O processo "' + nome + '" não está na lista que o motor conhece; confira se ele existe no Bambu Studio.',
    mudouOficialProcesso: (r, antes, depois, m, ref) => r + ': ' + valorBR(antes) + ' → ' + valorBR(depois) + ' (valor oficial da ' + m +
      (ref ? ', tirado do processo ensinado ' + ref : '') + ').',
    processoAutorManteve: (r, v) => r + ' ficou ' + valorBR(v) + ': o autor tinha mudado esse valor.',
    processoOficialDesconhecido: (r, nome) => 'O valor oficial de ' + r + ' no processo ' + nome + ' não foi ensinado: ficou o do arquivo, sem marcar, e o ' +
      'Bambu Studio usa o oficial ao abrir. Para gravar o valor, ensine um projeto com esse processo.',
    mudouFilamento: (qual, antes, depois, usuario) => qual + ': ' + (usuario ? 'o pai passou de ' : '') + antes + ' → ' + depois +
      ' (mesmo material; os valores do arquivo ficaram).',
    filamentoDiferencas: (qual, itens, m) => qual + ': ficaram os valores do arquivo, diferentes do oficial da ' + m + ': ' + itens.join('; ') + '.',
    filamentoSemOficial: (qual, nome, m) => qual + ': temperaturas e ventilação ficaram como no arquivo; o oficial da ' + m + ' (' + nome +
      ') pode ser diferente (por exemplo, a temperatura da mesa).',
    filamentoSemPai: (p, nome) => 'Filamento ' + p + ' ("' + nome + '") é um perfil do projeto, sem pai de sistema: foi como está.',
    filamentoSemIrmaoNaoUsado: (p, nome, m) => 'Filamento ' + p + ' ("' + nome + '") não tem versão para a ' + m + ', mas nenhuma peça usa essa posição: ficou como está.',
    filamentoMantido: (p, nome, m) => 'Filamento ' + p + ' ("' + nome + '") não tem versão para a ' + m + ' e ficou assim, como você escolheu: o Bambu Studio ' +
      'pode trocar o filamento ao abrir.',
    perguntaFilamento: (p, nome, m, semIrmao, motivo) => 'O filamento ' + p + ' ("' + nome + '") ' + (semIrmao ? 'não tem versão oficial para a ' : 'não é conhecido pelo motor para a ') +
      m + '.' + (motivo || '') + ' O que fazer na cópia ' + m + '?',
    opcaoUsar: nome => 'Usar o ' + nome,
    opcaoManter: 'Manter como está (o Bambu Studio pode trocar ao abrir)',
    opcaoNaoGerar: m => 'Não gerar a cópia ' + m,
    perguntaMesa: mesa => 'A mesa do arquivo é a ' + mesa + ', que a A1 mini não aceita. Qual mesa usar na cópia A1 mini?',
    opcaoTexturizada: 'Textured PEI (a padrão da A1 e da A1 mini)',
    opcaoLisa: 'Smooth PEI (High Temp Plate)',
    mudouMesa: (antes, depois, temp) => 'Mesa: ' + antes + ' → ' + depois + '.' + (temp ? ' Passa a valer a temperatura de mesa ' + temp + '.' : ''),
    semCopiaEscolha: m => 'Você escolheu não gerar a cópia ' + m + '.',
    semCopiaPedido: m => 'A cópia ' + m + ' não foi pedida desta vez.',
    materialNaoEnsinado: nome => 'O material "' + nome + '" foi pedido, mas não está nos perfis ensinados. Ensine um projeto salvo com ele na aba Ajustes.',
    mudouMaterial: (qual, antes, depois) => qual + ': ' + antes + ' → ' + depois + ' (perfil completo ensinado; a cor do arquivo ficou).',
    materialOutraMaquina: (nome, m1, m2, pai) => 'O ' + nome + ' foi ensinado só na ' + m1 + ': na cópia ' + m2 + ' ele vai com os mesmos valores' +
      (pai ? ' e o pai ' + pai : '') + '. Confira as temperaturas de mesa.',
    materialOutraMaquinaIrmao: (nome, m1, m2, irmao) => 'O ' + nome + ' foi ensinado só na ' + m1 + ': na cópia ' + m2 + ' vai o irmão ' + irmao +
      ', com os valores ensinados na ' + m1 + '. Confira as temperaturas de mesa.',
    materialSuporteFica: (p, nome) => 'Filamento ' + p + ' ("' + nome + '") é o do suporte: o material pedido não entra nele (entra só nas posições das peças).',
    perguntaMaterial: (p, nome, tipo, material, tipoMaterial, m) => 'O filamento ' + p + ' ("' + nome + '", ' + tipo + ') é de outro tipo que o material pedido (' +
      material + ', ' + tipoMaterial + '): trocar pode mudar a função da peça. O que fazer com esta posição na cópia ' + m + '?',
    opcaoTrocarMaterial: material => 'Trocar pelo ' + material,
    opcaoManterPosicao: 'Manter o filamento do arquivo nesta posição',
    materialPosicaoMantida: (p, nome) => 'Filamento ' + p + ' ("' + nome + '") não recebeu o material pedido, como você escolheu: ele entrou só nas outras posições das peças.',
    perguntaMaterialSemVersao: (material, m, motivo) => 'O material pedido ("' + material + '") é um perfil oficial sem versão para a ' + m + '.' + (motivo || '') +
      ' O que fazer na cópia ' + m + '?',
    opcaoUsarAssim: 'Usar assim mesmo (o Bambu Studio pode trocar ao abrir)',
    materialSemVersaoMantido: (material, m) => 'O material "' + material + '" não tem versão oficial para a ' + m + ' e foi assim mesmo, como você escolheu: o Bambu Studio ' +
      'pode trocar o filamento ao abrir.',
    perguntaMesaFilamento: (mesa, p, nome, m) => 'A mesa do arquivo é a ' + mesa + ', mas o filamento ' + p + ' ("' + nome + '") não tem temperatura para ela (0 °C no perfil) ' +
      'e o Bambu Studio não fatia assim. Qual mesa usar na cópia ' + m + '?',
    mesaSemOpcao: mesa => 'Nenhuma mesa serve para os filamentos desta cópia (na ' + mesa + ', na Textured PEI e na Smooth PEI algum filamento tem temperatura de mesa 0): ' +
      'o Bambu Studio não fatia assim. Troque o filamento ou a mesa no Bambu Studio.',
    riscoCamadaSuporte: (camada, arquivo) => 'Com suporte ligado, a camada de ' + valorBR(camada) + ' mm pode aumentar muito o suporte e deixar a cópia mais lenta e mais ' +
      'pesada que o original. Compare com a camada do arquivo (' + valorBR(arquivo) + ' mm) fatiando as duas no Bambu Studio.',
    ofertaCamadaArquivo: v => 'Usar a camada do arquivo (' + valorBR(v) + ' mm) neste arquivo: com suporte, ela pode sair mais rápida e mais leve.',
    suporteEstiloAutor: (antes, depois) => 'O autor tinha escolhido o suporte ' + antes + '; o ' + depois + ' (regra do prompt) costuma sair mais fácil, mas pode custar ' +
      'tempo ou sustentar menos. A variante "manter o suporte do original" deixa o do autor.',
    mudouChave: (r, antes, depois) => r + ': ' + valorBR(antes) + ' → ' + valorBR(depois) + '.',
    camadaLimitada: (pedida, max) => 'A camada pedida (' + valorBR(pedida) + ' mm) passa do limite do bico (' + valorBR(max) + ' mm); ficou ' + valorBR(max) + ' mm.',
    camadaArquivo: v => 'Camada: ficou a do arquivo (' + valorBR(v) + ' mm), como escolhido para este arquivo.',
    topoMaisCamadas: (camadas, camada, espessura) => 'Com camada de ' + valorBR(camada) + ' mm, ' + camadas + ' camadas em cima dão ' +
      valorBR(Math.round(camadas * camada * 1000) / 1000) + ' mm, menos que a espessura mínima de ' + valorBR(espessura) + ' mm: o Bambu Studio vai pôr mais camadas em cima.',
    objetoAjusteProprio: (nome, chaves) => 'O objeto "' + nome + '" tem ajuste próprio de ' + listaBR(chaves.map(rotulo).map(x => x.toLowerCase())) +
      ': a regra global não vale nele (marque o objeto para aplicar).',
    mudouObjeto: (nome, r, antes, depois) => 'Objeto "' + nome + '": ' + r + ' ' + valorBR(antes) + ' → ' + valorBR(depois) + ' (marcado para receber a regra).',
    ofertaObjeto: (nome, chaves) => 'Aplicar a regra global também no objeto "' + nome + '" (' + listaBR(chaves.map(rotulo).map(x => x.toLowerCase())) + ').',
    suporteNaoAjustado: material => 'Suporte não ajustado para remoção fácil (' + material + ' sem valores na tabela de suporte da aba Ajustes).',
    suporteMateriais: tipos => 'Suporte não ajustado para remoção fácil: as peças usam materiais diferentes (' + listaBR(tipos) + ').',
    suporteObjeto: nome => 'O objeto "' + nome + '" tem ajuste próprio de suporte: não foi mexido.',
    suporteTipoDesconhecido: v => 'O tipo de suporte "' + v + '" não é conhecido: ficou como está.',
    suporteRemocao: 'Suporte mais fácil de tirar pode piorar o acabamento embaixo dos balanços ou soltar antes da hora: confira na prévia.',
    camadaVariavelDescarta: (nome, primeira, camada) => 'O Bambu Studio vai descartar a camada variável do objeto "' + nome + '": a primeira altura dela é ' +
      valorBR(primeira) + ' mm e a primeira camada ficou ' + valorBR(camada) + ' mm. Dá para manter a primeira camada do arquivo neste arquivo.',
    camadaVariavelMantida: nome => 'O objeto "' + nome + '" tem camada variável: ela fica, e a camada global não vale nele.',
    ofertaPrimeiraCamada: v => 'Manter a primeira camada do arquivo (' + valorBR(v) + ' mm) neste arquivo, para o Bambu Studio não descartar a camada variável.',
    camadaPropriaObjeto: (nome, v) => 'O objeto "' + nome + '" tem camada própria (' + valorBR(v) + ' mm): ela fica.',
    faixasAltura: (nome, n) => 'O objeto "' + nome + '" tem ' + (n === 1 ? '1 faixa de altura' : n + ' faixas de altura') + ' com ajustes próprios: ficaram.',
    zhopFilamento: (p, v) => 'O filamento ' + p + ' tem Z-hop próprio (' + valorBR(v) + ' mm): ele vence o da impressora. A página não mexe no filamento.',
    torre: (placa, antes, depois) => 'Torre de purga da placa ' + placa + ' trazida para dentro da mesa (margem de 15 mm): ' + antes + ' → ' + depois + '.',
    torreLivre: (placa, antes, depois) => 'Torre de purga da placa ' + placa + ' trazida para dentro da mesa, num lugar livre das peças (margem de 15 mm): ' +
      antes + ' → ' + depois + '.',
    torreAfastada: (placa, antes, depois, m) => 'Torre de purga da placa ' + placa + ' afastada das peças, que mudaram de lugar na mesa da ' + m + ': ' +
      antes + ' → ' + depois + '.',
    torreSemLugar: (placa, nome) => 'A torre de purga da placa ' + placa + ' fica sobre a peça "' + nome + '" (ou perto demais dela, contando o brim) e não há ' +
      'lugar livre na mesa com a margem de 15 mm: arraste a torre ou as peças no Bambu Studio antes de fatiar.',
    torreConferir: 'Torre de purga ligada com mais de um filamento: confira a posição dela na prévia do Bambu Studio.',
    mesaQuente: (p, nome, temp, max, m) => 'O filamento ' + p + ' ("' + nome + '") pede mesa de ' + valorBR(temp) + ' °C, e a mesa da ' + m + ' chega a ' + max +
      ' °C (ficha da Bambu): a peça pode descolar. Troque o filamento ou a máquina no Bambu Studio.',
    motivoMesaQuente: (temp, max, m) => ' Ele pede mesa de ' + valorBR(temp) + ' °C, e a mesa da ' + m + ' chega a ' + max + ' °C.',
    outrosMesa: itens => ' Outros filamentos nesta mesa: ' + itens.join('; ') + '.',
    riscoParedes: 'Duas paredes são o ponto de partida: não garantem que a peça não quebre. Se ela precisar de mais resistência, aumente no Bambu Studio.',
    riscoTopo: 'Preenchimento baixo com poucas camadas em cima: confira na prévia se o topo fecha e se nada fica sem sustentação.',
    riscoDesvio: 'Desviar das paredes costuma acrescentar tempo de deslocamento e não elimina todos os contatos do bico.',
    riscoElevacao: v => 'A elevação de ' + valorBR(v) + ' mm pode acrescentar tempo e não elimina todos os contatos; nenhum ajuste deixa o risco de colisão em zero ' +
      '(empenamento, excesso de material e peças soltas também batem).',
    referencia: 'Cópia de referência: só o perfil da máquina, sem a receita de economia (para comparar no Bambu Studio).',
    avisoLicenca: 'Confira se a licença permite vender a peça impressa (não é parecer jurídico).',
  });
  // P2S como origem (protótipo P2S, 02/12/2026)
  Object.assign(ROTULOS, {
    travel_speed: 'Velocidade de deslocamento', outer_wall_acceleration: 'Aceleração da parede externa', outer_wall_speed: 'Velocidade da parede externa',
    inner_wall_speed: 'Velocidade da parede interna', sparse_infill_speed: 'Velocidade do preenchimento', internal_solid_infill_speed: 'Velocidade do preenchimento sólido',
    top_surface_speed: 'Velocidade do topo', gap_infill_speed: 'Velocidade das frestas', overhang_1_4_speed: 'Velocidade nos balanços até 1/4',
    overhang_2_4_speed: 'Velocidade nos balanços até 2/4', overhang_3_4_speed: 'Velocidade nos balanços até 3/4', overhang_4_4_speed: 'Velocidade nos balanços até 4/4',
    prime_tower_width: 'Largura da torre de purga', prime_tower_brim_width: 'Brim da torre de purga', prime_tower_flat_ironing: 'Alisamento da torre de purga',
    smooth_coefficient: 'Suavização das mudanças de velocidade', monotonic_travel_into_wall: 'Ângulo de entrada na parede',
    top_color_penetration_layers: 'Camadas de cor no topo', enable_arc_fitting: 'Arcos no G-code',
  });
  const rotulosChaves = ks => listaBR(ks.slice(0, 6).map(k => rotulo(k).toLowerCase())) + (ks.length > 6 ? ' e outras' : '');
  Object.assign(OTM_MSG, {
    variantesDesconhecidas: 'Os filamentos deste projeto têm variantes de bico num formato que o motor não conhece. Salve o projeto de novo no Bambu Studio.',
    variantePadrao: v => 'O projeto estava com o bico "' + v + '" da P2S; as cópias levam os valores do bico padrão (Standard), o único da A1 e da A1 mini.',
    processoEscolhidoP2S: (nome, escolhido, m, outras) => 'O processo "' + nome + '" não tem irmão de mesmo nome na ' + m + ': a página escolheu o ' + escolhido +
      ', o mais parecido da mesma camada' + (outras.length ? ' (outra opção, para trocar no Bambu Studio: ' + listaBR(outras) + ')' : '') + '. A camada da receita vale do mesmo jeito.',
    mudouProcessoEscolhido: (antes, depois) => 'Processo: ' + antes + ' → ' + depois + ' (escolhido pela página: o mais parecido da mesma camada, porque não há irmão de mesmo nome).',
    perguntaMesaP2S: (mesa, p, nome, m) => 'A mesa do arquivo é a ' + mesa + ' e o filamento ' + p + ' ("' + nome + '") não foi ensinado: o Bambu Studio usa a temperatura ' +
      'oficial da ' + m + ' ao abrir, e nos perfis 02.08 o PLA da ' + m + ' não tem temperatura para essa mesa (o Bambu Studio não fatia). Qual mesa usar na cópia ' + m + '?',
    tempOficialAoAbrir: m => 'oficial da ' + m + ' para o filamento, que o Bambu Studio põe ao abrir (o filamento não foi ensinado)',
    mudouOficiaisProcessoP2S: (nome, q, ks) => 'Processo: ' + q + (q === 1 ? ' valor da P2S trocado' : ' valores da P2S trocados') + ' pelos oficiais do ' + nome +
      ' (processo ensinado): ' + rotulosChaves(ks) + '.',
    processoOficiaisP2S: (nome, m, ks) => 'O processo ' + nome + ' não foi ensinado: ' + rotulosChaves(ks) + ' ficaram como na P2S, sem marcar, e o Bambu ' +
      'Studio usa os oficiais da ' + m + ' ao abrir (a linha de comando fatia com os da P2S). Para gravar os oficiais, ensine um projeto com esse processo.',
    processoAutorP2S: itens => 'Ficaram os ajustes do autor no processo (feitos na P2S): ' + itens.join('; ') + '.',
    perguntaFilamentoPPA: (p, nome, m) => 'O filamento ' + p + ' ("' + nome + '") é PPA: pede bico de aço endurecido e impressora fechada, e a ' + m +
      ' (aberta, com bico de aço inox) não tem perfil para ele. A cópia ' + m + ' não sai com esse filamento. O que fazer na cópia ' + m + '?',
    mudouFilamentoP2S: (qual, antes, depois, usuario) => qual + ': ' + (usuario ? 'o pai passou de ' : '') + antes + ' → ' + depois +
      ' (mesmo material; ficam os ajustes do autor e o resto passa a ser o oficial da máquina).',
    filamentoOficiaisP2S: (qual, nome, q) => qual + ': ' + q + (q === 1 ? ' valor da P2S trocado' : ' valores da P2S trocados') + ' pelos oficiais do ' + nome +
      ' (perfil ensinado), como temperaturas de mesa e ventilação.',
    filamentoSemOficialP2S: (qual, nome, m) => qual + ': o ' + nome + ' não foi ensinado; os valores da P2S (temperaturas de mesa, ventilação e outros) ' +
      'ficaram no arquivo sem marcar e o Bambu Studio usa os oficiais da ' + m + ' ao abrir. Para gravar os oficiais, ensine um projeto com esse filamento.',
  });

  /* ======================================================================================================
     Erros (como na parte 1)
     ====================================================================================================== */
  function falha(msg, codigo) { const e = new Error(msg); e.otmAmigavel = true; e.otmCodigo = codigo || ''; return e; }
  function erroDe(e) {
    if (e && e.otmAmigavel) return e.otmCodigo ? { ok: false, erro: e.message, codigo: e.otmCodigo } : { ok: false, erro: e.message };
    return { ok: false, erro: OTM_MSG.erro, detalhe: String(e && e.message || e) };
  }
  const repassar = r => { const e = falha(r && r.erro ? r.erro : OTM_MSG.erro, r && r.codigo); return e; };

  /* ======================================================================================================
     Pequenas ajudas
     ====================================================================================================== */
  const texto = v => (v == null ? '' : Array.isArray(v) ? (v.length ? String(v[0]) : '') : String(v));
  const tem = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  /* Texto tirado do 3MF para a tela: até max caracteres (cortado por caractere, sem partir emoji), com "…" no fim. */
  function curto(v, max) {
    const t = v == null ? '' : String(v), m = max > 0 ? max : MAX_NOME_TELA;
    if (t.length <= m) return t;
    return Array.from(t.slice(0, m + 1)).slice(0, m - 1).join('') + '…';
  }
  /* As mensagens de uma resposta, cada uma com até MAX_TEXTO caracteres (nomes enormes dentro da configuração). */
  function limitarMensagens(o) {
    if (!o || typeof o !== 'object') return o;
    const lista = k => { if (Array.isArray(o[k])) o[k] = o[k].map(x => (typeof x === 'string' ? curto(x, MAX_TEXTO) : x)); };
    lista('avisos'); lista('riscos');
    for (const k of ['motivo', 'erro', 'beneficio', 'validacao']) if (typeof o[k] === 'string') o[k] = curto(o[k], MAX_TEXTO);
    for (const k of ['mudou', 'ofertas']) if (Array.isArray(o[k])) o[k] = o[k].map(x => (x && typeof x.texto === 'string' ? Object.assign({}, x, { texto: curto(x.texto, MAX_TEXTO) }) : x));
    if (Array.isArray(o.perguntas)) {
      o.perguntas = o.perguntas.map(q => Object.assign({}, q, { texto: curto(q.texto, MAX_TEXTO),
        opcoes: (q.opcoes || []).map(op => Object.assign({}, op, { rotulo: curto(op.rotulo, MAX_TEXTO) })) }));
    }
    return o;
  }
  const clonarValor = v => (Array.isArray(v) ? v.slice() : v);
  function clonarConfig(c) { const r = Object.create(null); for (const k of Object.keys(c)) r[k] = clonarValor(c[k]); return r; }
  function igual(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (String(a[i]) !== String(b[i])) return false;
      return true;
    }
    return String(a == null ? '' : a) === String(b == null ? '' : b);
  }
  const numero = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : NaN; };
  const eTextoOuLista = v => typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string'));
  function conferirTipos(c) { const r = []; for (const k of Object.keys(c)) if (!eTextoOuLista(c[k])) r.push(k); return r; }
  function grupoDaChave(k) {
    if (CHAVES_IMPRESSORA.has(k)) return 'impressora';
    if (CHAVES_PROCESSO.has(k)) return 'processo';
    if (CHAVES_FILAMENTO.has(k)) return 'filamento';
    return 'projeto';
  }
  function versaoNum(v) { const m = /(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(v || '')); return m ? [m[1], m[2], m[3], m[4] || '0'].map(Number) : null; }
  function compararVersao(a, b) {
    const x = versaoNum(a), y = versaoNum(b);
    if (!x || !y) return 0;
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  }
  function chamar(f, a, b) { try { if (typeof f === 'function') f(a, b); } catch (e) { /* a tela não derruba o motor */ } }

  /* XML como texto (como na parte 1; o 3MF não aninha tags de mesmo nome nos arquivos lidos aqui) */
  const ATRIB = '((?:[^<>"\']|"[^"<]*"|\'[^\'<]*\')*)';
  function blocos(xml, tag) {
    const abre = new RegExp('<' + tag + '\\b' + ATRIB + '>', 'gi'), fecha = new RegExp('</' + tag + '\\s*>', 'gi'), r = [];
    let m;
    while ((m = abre.exec(xml))) {
      if (/\/\s*$/.test(m[1])) continue;
      fecha.lastIndex = abre.lastIndex;
      const f = fecha.exec(xml);
      if (!f) break;
      r.push({ ini: m.index, abre: m[1], corpoIni: abre.lastIndex, corpoFim: f.index, fim: fecha.lastIndex });
      abre.lastIndex = fecha.lastIndex;
      if (r.length > 65536) break;
    }
    return r;
  }
  function tags(xml, tag) {
    const re = new RegExp('<' + tag + '\\b' + ATRIB + '>', 'gi'), r = [];
    let m;
    while ((m = re.exec(xml))) { r.push({ ini: m.index, fim: re.lastIndex, corpo: m[1] }); if (r.length > 262144) break; }
    return r;
  }
  function desescapar(s) {
    const nomesEnt = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
    return String(s).replace(/&(?:#x([0-9a-f]+)|#(\d+)|(quot|apos|amp|lt|gt));/gi, (t, hex, dec, nome) => {
      if (nome) return nomesEnt[nome.toLowerCase()];
      const c = hex ? parseInt(hex, 16) : parseInt(dec, 10);
      return c > 0 && c <= 0x10FFFF ? String.fromCodePoint(c) : t;
    });
  }
  function atributos(s) {
    const r = Object.create(null), re = /([A-Za-z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
    let m;
    while ((m = re.exec(s))) if ((m[2] != null || m[3] != null) && !(m[1] in r)) r[m[1]] = desescapar(m[2] != null ? m[2] : m[3]);
    return r;
  }
  function escaparXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  /* ======================================================================================================
     project_settings.config: lido e gravado como o Bambu grava (Config.cpp:1521-1574; critica.decididoPorNos 12)
     JSON de um nível, todo valor em texto ou lista de texto, chaves em ordem, 4 espaços, quebra de linha no fim,
     sem BOM. A quebra de linha é a do original: o Bambu no Windows grava CRLF. version, name e from ficam.
     ====================================================================================================== */
  function lerProjeto(t) {
    if (typeof t !== 'string') throw falha(OTM_MSG.projetoInvalido);
    let s = t;
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    let c;
    try { c = JSON.parse(s); } catch (e) { throw falha(OTM_MSG.projetoInvalido); }
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw falha(OTM_MSG.projetoInvalido);
    const config = clonarConfig(c);
    const ruins = conferirTipos(config), avisos = [];
    if (ruins.length) avisos.push(OTM_MSG.projetoTipos(ruins));
    return { config, quebra: /\r\n/.test(s) ? '\r\n' : '\n', avisos };
  }
  function gravarProjeto(c, quebra) {
    if (!c || typeof c !== 'object') throw falha(OTM_MSG.erro);
    const ruins = conferirTipos(c);
    if (ruins.length) throw falha(OTM_MSG.projetoTipos(ruins));
    const o = Object.create(null);
    for (const k of Object.keys(c).sort()) o[k] = c[k];
    const s = JSON.stringify(o, null, 4) + '\n';
    return quebra === '\r\n' ? s.replace(/\n/g, '\r\n') : s;
  }
  /* Atribui conservando a forma: lista continua lista do mesmo tamanho (todas as posições com o valor), texto continua
     texto. Chave que não existia: lista de 1 para as chaves por bico, texto para o resto. */
  const POR_BICO = new Set(['z_hop', 'z_hop_types', 'retract_lift_below', 'retract_lift_above']);
  function definir(c, k, valor) {
    const antes = c[k];
    let depois;
    if (Array.isArray(antes)) depois = antes.length ? antes.map(() => valor) : [valor];
    else if (antes === undefined && POR_BICO.has(k)) depois = [valor];
    else depois = valor;
    const mudou = !igual(antes, depois);
    c[k] = depois;
    return { antes, depois, mudou };
  }
  /* different_settings_to_system e inherits_group: n+2 posições [processo, filamento 1..n, impressora] */
  function posicoesDe(c, n) {
    const v = Array.isArray(c.different_settings_to_system) ? c.different_settings_to_system : [];
    const r = [];
    for (let i = 0; i < n + 2; i++) r.push(new Set(String(v[i] == null ? '' : v[i]).split(';').map(x => x.trim()).filter(Boolean)));
    return r;
  }
  const textoPosicoes = sets => sets.map(s => [...s].sort().join(';'));
  function herancasDe(c, n) {
    if (!Array.isArray(c.inherits_group)) return null;
    const r = [];
    for (let i = 0; i < n + 2; i++) r.push(c.inherits_group[i] == null ? '' : String(c.inherits_group[i]));
    return r;
  }

  /* ======================================================================================================
     Regras: padrão do prompt, validação e tabela de suporte
     ====================================================================================================== */
  function regrasPadrao() { return Object.assign({}, OTM_REGRAS_PADRAO); }
  function validarValor(tipo, v) {
    const t = tipo[0];
    if (t === 'sim') return v === true || v === false ? v : v === 'true' || v === '1' || v === 1 ? true : v === 'false' || v === '0' || v === 0 ? false : undefined;
    if (t === 'texto') return typeof v === 'string' && v.length <= 120 ? v.trim() : undefined;
    if (t === 'um') return typeof v === 'string' && tipo[1].has(v.trim()) ? v.trim() : undefined;
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? numero(v) : NaN;
    if (!isFinite(n) || n < tipo[1] - 1e-9 || n > tipo[2] + 1e-9) return undefined;
    if (t === 'int' && Math.abs(n - Math.round(n)) > 1e-9) return undefined;
    return t === 'int' ? Math.round(n) : n;
  }
  function normalizarRegras(regras) {
    const r = regrasPadrao(), avisos = [];
    if (!regras || typeof regras !== 'object') return { regras: r, avisos };
    for (const k of Object.keys(regras)) {
      const v = regras[k];
      if (tem(REGRAS_VALIDAS, k)) {
        const ok = validarValor(REGRAS_VALIDAS[k], v);
        if (ok === undefined) avisos.push(OTM_MSG.regraInvalida(k, v)); else r[k] = ok;
        continue;
      }
      const m = RE_REGRA_SUPORTE.exec(k);
      if (!m) continue;
      if (v === '' || v == null) { r[k] = ''; continue; }
      const campo = SUPORTE_CAMPOS.find(x => x[0] === m[2]);
      const ok = validarValor([campo[2], campo[3], campo[4]], v);
      if (ok === undefined) { avisos.push(OTM_MSG.regraInvalida(k, v)); r[k] = ''; } else r[k] = ok;
    }
    return { regras: r, avisos };
  }
  /* { PLA: { support_top_z_distance: '0.2', ... só o que foi preenchido }, ... } */
  function tabelaSuporte(regras) {
    const t = Object.create(null);
    for (const k of Object.keys(regras)) {
      const m = RE_REGRA_SUPORTE.exec(k);
      if (!m || regras[k] === '' || regras[k] == null) continue;
      const campo = SUPORTE_CAMPOS.find(x => x[0] === m[2]), mat = m[1].toUpperCase();
      if (!t[mat]) t[mat] = Object.create(null);
      t[mat][campo[1]] = otmNumeroTexto(Number(regras[k]));
    }
    return t;
  }

  /* ======================================================================================================
     Máquina do arquivo e irmãos (@BBL A1 <-> @BBL A1M)
     ====================================================================================================== */
  function maquinaDoConfig(c) {
    const modelo = texto(c.printer_model), nome = texto(c.printer_settings_id), bico = texto(c.nozzle_diameter);
    let maquina = modelo === MAQ.A1.modelo ? 'A1' : modelo === MAQ.A1mini.modelo ? 'A1mini' : modelo === ORIGENS.P2S.modelo ? 'P2S' : '';
    if (!maquina && !modelo) maquina = /^Bambu Lab A1 mini\b/.test(nome) ? 'A1mini' : /^Bambu Lab A1\b/.test(nome) ? 'A1' : /^Bambu Lab P2S\b/.test(nome) ? 'P2S' : '';
    const bicoOk = Math.abs(numero(bico) - 0.4) < 1e-6;
    return { maquina: maquina && bicoOk ? maquina : '', modelo: modelo || nome, bico, suportada: !!(maquina && bicoOk) };
  }
  function processoIrmao(nome, destino) {
    const m = /^(.*) @BBL A1M?$/.exec(String(nome || ''));
    if (!m) return null;
    return { nome: m[1] + ' ' + MAQ[destino].sufixo, conhecido: PROCESSOS_BASE.has(m[1]) };
  }
  /* { nome } com irmão; { mesmo } já é da máquina; { semIrmao } incompatibilidade real; { desconhecido } parece de sistema
     mas o motor não conhece; { semPai } perfil do projeto, sem pai de sistema */
  function filamentoIrmao(nome, id, origem, destino) {
    const n = String(nome || '');
    if (origem === 'P2S') return filamentoIrmaoP2S(n, id, destino);
    if (origem === destino) return { nome: n, mesmo: true };
    const ida = destino === 'A1mini' ? A1_PARA_MINI : MINI_PARA_A1, volta = destino === 'A1mini' ? MINI_PARA_A1 : A1_PARA_MINI;
    if (ida.has(n)) return { nome: ida.get(n) };
    if (volta.has(n)) return { nome: n, mesmo: true };
    if (destino === 'A1mini' && (FILAMENTOS_SO_A1.has(n) || IDS_SO_A1.has(String(id || '')))) return { semIrmao: true };
    if (/@BBL A1M?( 0\.4 nozzle)?$/.test(n)) return { desconhecido: true };
    return { semPai: true };
  }
  /* Irmão de um filamento da P2S (mesmo filament_id): na A1 pela tabela de nomes, na A1 mini o irmão A1M do da A1. Um nome da A1
     ou da A1 mini num projeto da P2S (a impressora foi trocada sem trocar o filamento) segue como na troca A1 <-> A1 mini. */
  function filamentoIrmaoP2S(n, id, destino) {
    if (P2S_PARA_A1.has(n)) {
      const a1 = P2S_PARA_A1.get(n);
      if (destino === 'A1') return { nome: a1 };
      return A1_PARA_MINI.has(a1) ? { nome: A1_PARA_MINI.get(a1) } : { semIrmao: true };
    }
    // PPA (só nas máquinas fechadas com bico de aço endurecido): sem irmão, e a cópia não sai com ele como está (ppa: sem "manter")
    if (FILAMENTOS_SO_P2S.has(n) || IDS_SO_P2S.has(String(id || ''))) return { semIrmao: true, ppa: true };
    if (A1_PARA_MINI.has(n) || FILAMENTOS_SO_A1.has(n)) return filamentoIrmao(n, id, 'A1', destino);
    if (MINI_PARA_A1.has(n)) return filamentoIrmao(n, id, 'A1mini', destino);
    if (/@BBL (P2S|A1M?)( 0\.\d nozzle)?$/.test(n)) return { desconhecido: true };
    return { semPai: true };
  }
  /* Variantes de extrusora (Bambu Studio 2.x). A P2S tem 3 ("Direct Drive Standard", "... High Flow" e "... E3D High Flow") e o
     projeto guarda uma posição por variante nas chaves que variam: processo (o tamanho de print_extruder_variant), filamento
     (filament_extruder_variant e filament_self_index: uma posição por filamento e variante) e impressora (printer_extruder_variant;
     os limites de movimento com 2 por variante). A A1 e a A1 mini só têm a "Direct Drive Standard": a cópia leva só a posição dela
     (o bico das duas é o padrão). Muda c no lugar; devolve { chaves, avisos }. Sem variantes a mais, não muda nada. */
  const GEOMETRIA_IMPRESSORA = new Set(['printable_area', 'bed_exclude_area', 'bed_heat_soak_area', 'wrapping_exclude_area', 'head_wrap_detect_zone',
    'extruder_printable_area', 'extruder_printable_height', 'upward_compatible_machine', 'thumbnail_size', 'extruder_variant_list', 'default_filament_profile',
    'bed_custom_texture', 'bed_custom_model']);
  function colapsarVariantes(c, n) {
    const chaves = [], avisos = [];
    const lista = k => (Array.isArray(c[k]) ? c[k] : null);
    const posicao = vs => { const i = vs.indexOf(VARIANTE_PADRAO); return i >= 0 ? i : 0; };
    const pv = lista('print_extruder_variant');
    if (pv && pv.length > 1) {
      const i = posicao(pv), L = pv.length;
      for (const k of Object.keys(c)) if (CHAVES_PROCESSO.has(k) && Array.isArray(c[k]) && c[k].length === L) { c[k] = [c[k][i]]; chaves.push(k); }
    }
    const iv = lista('printer_extruder_variant');
    if (iv && iv.length > 1) {
      const i = posicao(iv), L = iv.length;
      for (const k of Object.keys(c)) {
        if (!CHAVES_IMPRESSORA.has(k) || GEOMETRIA_IMPRESSORA.has(k) || !Array.isArray(c[k])) continue;
        if (c[k].length === L) { c[k] = [c[k][i]]; chaves.push(k); } else if (c[k].length === 2 * L && /^machine_(max|min)_/.test(k)) { c[k] = c[k].slice(2 * i, 2 * i + 2); chaves.push(k); }
      }
    }
    const fv = lista('filament_extruder_variant'), fs = lista('filament_self_index');
    if (fv && fv.length > n) {
      if (!fs || fs.length !== fv.length) throw falha(OTM_MSG.variantesDesconhecidas);
      const escolha = [];
      for (let f = 1; f <= n; f++) {
        let j = -1;
        for (let x = 0; x < fs.length; x++) {
          if (String(fs[x]).trim() !== String(f)) continue;
          if (j < 0) j = x;
          if (String(fv[x]) === VARIANTE_PADRAO) { j = x; break; }
        }
        if (j < 0) throw falha(OTM_MSG.variantesDesconhecidas);
        escolha.push(j);
      }
      const L = fv.length;
      for (const k of Object.keys(c)) {
        if (!(CHAVES_FILAMENTO.has(k) || k === 'filament_self_index') || !Array.isArray(c[k]) || c[k].length !== L) continue;
        // a secagem no AMS e na câmara (filament_dev_*) tem várias posições por filamento que não são variantes (na interface, 2 ou 4
        // por filamento; no ABS da 02.09, 3): 3 por filamento ali seria coincidência, não variante
        if (/^filament_dev_/.test(k)) continue;
        const v = c[k];
        c[k] = escolha.map(j => v[j]);
        chaves.push(k);
      }
    }
    const vol = lista('nozzle_volume_type');
    if (chaves.length && vol && vol.some(v => String(v) !== 'Standard')) {
      avisos.push(OTM_MSG.variantePadrao(vol.join(', ')));
      c.nozzle_volume_type = vol.map(() => 'Standard');
    }
    return { chaves, avisos };
  }

  /* ======================================================================================================
     Perfis ensinados (critica.decididoPorNos 3 a 5): um JSON pequeno por máquina
     ====================================================================================================== */
  const FORMATO_PERFIL = 'nexos-otimizador-perfil';
  function valoresLimpos(o, max) {
    const r = Object.create(null);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const ks = Object.keys(o);
    if (ks.length > max) return null;
    for (const k of ks) {
      const v = o[k];
      if (!eTextoOuLista(v)) return null;
      if ((typeof v === 'string' ? v.length : v.reduce((s, x) => s + x.length, 0)) > 1048576) return null;
      r[k] = clonarValor(v);
    }
    return r;
  }
  function lerEnsinado(entrada) {
    let p = entrada;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { return null; } }
    if (!p || typeof p !== 'object' || p.formato !== FORMATO_PERFIL || p.versaoFormato !== 1 || !tem(MAQ, p.maquina)) return null;
    const M = MAQ[p.maquina];
    const impressora = valoresLimpos(p.impressora, 4096);
    if (!impressora || texto(impressora.printer_settings_id) !== M.impressora) return null;
    if (!Array.isArray(p.processos) || !Array.isArray(p.filamentos) || p.processos.length > 256 || p.filamentos.length > 256) return null;
    const processos = [], filamentos = [];
    for (const x of p.processos) {
      const valores = x && valoresLimpos(x.valores, 4096);
      if (!valores || typeof x.nome !== 'string') return null;
      processos.push({ nome: x.nome, pai: typeof x.pai === 'string' ? x.pai : '', valores });
    }
    for (const x of p.filamentos) {
      const valores = x && valoresLimpos(x.valores, 4096);
      if (!valores || typeof x.nome !== 'string' || !Array.isArray(x.diferencas) || !x.diferencas.every(d => typeof d === 'string')) return null;
      filamentos.push({ nome: x.nome, pai: typeof x.pai === 'string' ? x.pai : '', diferencas: x.diferencas.slice(), valores });
    }
    return {
      formato: FORMATO_PERFIL, versaoFormato: 1, maquina: p.maquina, impressora, processos, filamentos,
      versao: typeof p.versao === 'string' ? p.versao : '', versaoProjeto: typeof p.versaoProjeto === 'string' ? p.versaoProjeto : '',
      impressaoDigital: p.impressaoDigital && typeof p.impressaoDigital === 'object' ? p.impressaoDigital : {},
      ensinadoEm: typeof p.ensinadoEm === 'string' ? p.ensinadoEm : '', arquivo: p.arquivo && typeof p.arquivo === 'object' ? p.arquivo : {},
    };
  }
  function normalizarEnsinados(e) {
    const r = { A1: null, A1mini: null, avisos: [] };
    if (!e || typeof e !== 'object') return r;
    for (const m of MAQUINAS) {
      if (e[m] == null || e[m] === '') continue;
      const p = lerEnsinado(e[m]);
      if (!p) { r.avisos.push(OTM_MSG.ensinadoInvalido(MAQ[m].rotulo)); continue; }
      if (p.maquina !== m) { r.avisos.push(OTM_MSG.ensinadoTrocado(MAQ[m].rotulo, MAQ[p.maquina].rotulo)); continue; }
      r[m] = p;
    }
    return r;
  }
  /* Valores oficiais de um filamento de sistema numa máquina, pelo que foi ensinado: o próprio filamento de sistema
     (valores = oficiais) ou um filamento do usuário feito dele (oficiais fora das diferenças desse filamento). */
  function oficiaisFilamento(nomeSistema, maquina, E) {
    const e = E[maquina];
    if (!e) return null;
    for (const f of e.filamentos) if (f.nome === nomeSistema && !f.pai) return { valores: f.valores, fora: new Set() };
    for (const f of e.filamentos) if (f.pai === nomeSistema) return { valores: f.valores, fora: new Set(f.diferencas) };
    return null;
  }
  /* Valor oficial de uma chave do processo irmão: o processo ensinado com esse nome; senão, um par de processos
     ensinados (o mesmo processo nas duas máquinas) que mostre o valor do arquivo virando outro. */
  function oficialProcesso(nomeDestino, k, destino, origem, E, valorArquivo) {
    const eD = E[destino], eO = E[origem];
    if (eD) for (const p of eD.processos) if (p.nome === nomeDestino && !p.pai && tem(p.valores, k)) return { valor: p.valores[k], ref: '' };
    if (eD && eO) {
      for (const p of eD.processos) {
        if (p.pai || !tem(p.valores, k)) continue;
        const irm = processoIrmao(p.nome, origem);
        const po = irm && eO.processos.find(q => q.nome === irm.nome && !q.pai && tem(q.valores, k));
        if (po && igual(po.valores[k], valorArquivo)) return { valor: p.valores[k], ref: p.nome };
      }
    }
    return null;
  }

  /* ======================================================================================================
     O que o arquivo usa: posições de filamento, camada variável, faixas de altura, trocas por camada
     ====================================================================================================== */
  function suporteLigado(c, cm) {
    if (/^(1|true)$/i.test(texto(c.enable_support))) return true;
    if (cm) for (const o of cm.objetos) {
      if (/^(1|true)$/i.test(String(o.metadados.enable_support || ''))) return true;
      for (const p of o.partes) if (/^(1|true)$/i.test(String(p.metadados.enable_support || ''))) return true;
    }
    return false;
  }
  /* Posições de filamento usadas, em três listas de n: objetos (extrusora dos objetos e das partes, fora negativas e
     reforço/bloqueio de suporte; faixas de altura, trocas por camada e as extrusoras da pintura de cor), suporte
     (support_filament e support_interface_filament de cada objeto com o suporte ligado OU com jangada: o ajuste do
     objeto ou da parte, senão o do projeto; 0 = a do próprio objeto, não acrescenta posição) e todas (uma ou outra).
     A jangada (raft_layers > 0) usa o filamento do suporte mesmo com o suporte desligado (o Bambu Studio gastou o
     filamento 2 numa jangada com enable_support 0). Pintura de cor sem decodificar (formato estranho): todas contam. */
  function posicoesUsadas(c, cm, n, extras) {
    const objetos = new Array(n).fill(false), suporte = new Array(n).fill(false);
    const marcar = (u, v) => { const k = parseInt(texto(v), 10); if (k >= 1 && k <= n) u[k - 1] = true; };
    const ligado = v => /^(1|true)$/i.test(texto(v));
    const comJangada = v => numero(texto(v)) > 0;
    const de = (m, k, padrao) => (m && tem(m, k) && m[k] !== '' && m[k] != null ? m[k] : padrao);
    const marcarSuporte = (m, pai) => { marcar(suporte, de(m, 'support_filament', pai.f)); marcar(suporte, de(m, 'support_interface_filament', pai.i)); };
    const global = { f: c.support_filament, i: c.support_interface_filament };
    let nObjetos = 0;
    if (cm) for (const o of cm.objetos) {
      nObjetos++;
      const ex = o.metadados.extruder;
      marcar(objetos, ex == null || ex === '' || ex === '0' ? 1 : ex);
      const supObjeto = ligado(de(o.metadados, 'enable_support', c.enable_support));
      const doObjeto = { f: de(o.metadados, 'support_filament', global.f), i: de(o.metadados, 'support_interface_filament', global.i) };
      if (supObjeto || comJangada(de(o.metadados, 'raft_layers', c.raft_layers))) marcarSuporte(o.metadados, global);
      for (const p of o.partes) {
        if (p.subtipo === 'negative_part' || p.subtipo === 'support_enforcer' || p.subtipo === 'support_blocker') continue;
        const e2 = p.metadados.extruder;
        if (e2 != null && e2 !== '' && e2 !== '0') marcar(objetos, e2);
        if (tem(p.metadados, 'enable_support') ? ligado(p.metadados.enable_support) : false) marcarSuporte(p.metadados, doObjeto);
      }
    }
    if (!nObjetos) { marcar(objetos, 1); if (ligado(c.enable_support) || comJangada(c.raft_layers)) marcarSuporte(null, global); }
    if (extras) {
      for (const f of extras.faixas || []) if (f.ajustes && f.ajustes.extruder) marcar(objetos, f.ajustes.extruder);
      for (const x of extras.trocasCamada || []) marcar(objetos, x);
      if (extras.pinturas && extras.pinturas.cor) {
        const pos = extras.pinturas.corPosicoes;
        if (Array.isArray(pos)) for (const x of pos) marcar(objetos, x); else objetos.fill(true);
      }
    }
    return { objetos, suporte, todas: objetos.map((x, i) => x || suporte[i]) };
  }
  /* Tipo do filamento para o material pedido: 'suporte' (material de suporte ou solúvel), 'flexivel' (TPU) ou 'rigido'.
     Trocar entre tipos diferentes muda a função da peça: incompatibilidade real (PDF p.2), pergunta antes. */
  function categoriaFilamento(tipo, eSuporte, soluvel, nome) {
    const t = String(tipo || '').trim().toUpperCase();
    if (/^(1|true)$/i.test(String(eSuporte || '')) || /^(1|true)$/i.test(String(soluvel || '')) || /^(PVA|BVOH)\b/.test(t) || /-S$|SUPPORT/.test(t) ||
      /\b(support|pva|bvoh)\b/i.test(String(nome || ''))) return 'suporte';
    if (/^(TPU|TPE|FLEX)/.test(t)) return 'flexivel';
    return 'rigido';
  }
  const rotuloCategoria = (cat, tipo) => (cat === 'suporte' ? 'material de suporte' : cat === 'flexivel' ? (tipo || 'TPU') + ', flexível' : tipo || 'rígido');
  function lerCamadaVariavel(t, objetos) {
    const r = [];
    for (const linha of String(t || '').split(/\r?\n/)) {
      const m = /^\s*object_id\s*=\s*(\d+)\s*\|(.*)$/.exec(linha);
      if (!m) continue;
      const v = m[2].split(';').map(s => parseFloat(s)).filter(x => isFinite(x));
      if (v.length < 4) continue;
      const pos = Number(m[1]), o = objetos[pos - 1];
      r.push({ objeto: pos, id: o ? o.id : null, nome: o ? o.nome : '', primeira: v[1], pontos: Math.floor(v.length / 2) });
      if (r.length >= 4096) break;
    }
    return r;
  }
  function lerFaixas(xml, objetos) {
    const r = [];
    for (const b of blocos(String(xml || ''), 'object')) {
      const pos = Number(atributos(b.abre).id), o = objetos[pos - 1], corpo = xml.slice(b.corpoIni, b.corpoFim);
      for (const rb of blocos(corpo, 'range')) {
        const a = atributos(rb.abre), ajustes = Object.create(null), dentro = corpo.slice(rb.corpoIni, rb.corpoFim);
        for (const ob of blocos(dentro, 'option')) {
          const k = atributos(ob.abre).opt_key;
          if (k) ajustes[k] = desescapar(dentro.slice(ob.corpoIni, ob.corpoFim)).trim();
        }
        r.push({ objeto: pos, id: o ? o.id : null, nome: o ? o.nome : '', min: numero(a.min_z), max: numero(a.max_z), ajustes });
        if (r.length >= 4096) return r;
      }
    }
    return r;
  }
  function lerTrocasCamada(xml) {
    const r = [];
    for (const t of tags(String(xml || ''), 'layer')) {
      const a = atributos(t.corpo), e = parseInt(a.extruder, 10);
      if (e > 0) r.push(e);
    }
    return r;
  }
  /* Estados de um paint_color (TriangleSelector::serialize, bbs_3mf.cpp): cada triângulo é uma sequência de dígitos
     hexadecimais gravada de trás para frente (o primeiro grupo de 4 bits é o último caractere). Grupo = xxyy: yy = lados
     divididos (0 = folha; 1 a 3 = a folha tem yy + 1 filhos, que vêm em seguida); numa folha, xx = estado (0 a 2) ou 3,
     e então o grupo seguinte + 3 é o estado. Estado n = extrusora n (0 = a do próprio objeto). Ex.: "4" = 1, "8" = 2,
     "0C" = 3, "1C" = 4. Devolve false quando o texto não é desse formato (quem chama conta todas as posições). */
  const HEX = '0123456789ABCDEF';
  function estadosDaPintura(s, estados) {
    if (s === '') return true;   // triângulo sem pintura
    let pos = s.length - 1, pendentes = 1;
    const proximo = () => {
      if (pos < 0) return -1;
      const v = HEX.indexOf(s.charAt(pos--).toUpperCase());
      return v;
    };
    while (pendentes > 0) {
      const g = proximo();
      if (g < 0) return false;
      pendentes--;
      const lados = g & 3;
      if (lados) { pendentes += lados + 1; if (pendentes > 4096) return false; continue; }
      let estado = g >> 2;
      if (estado === 3) {
        const z = proximo();
        if (z < 0 || z === 15) return false;   // 15: formato estendido que o motor não conhece
        estado = z + 3;
      }
      if (estado > 0) estados.add(estado);
    }
    return pos < 0;   // sobrou texto: não é o formato conhecido
  }
  /* Procura pinturas nas malhas (atributos paint_* dos triângulos) aos pedaços, sem guardar a malha. Da pintura de cor,
     decodifica as extrusoras pintadas (corPosicoes); se algum valor não for do formato conhecido, corPosicoes = null. */
  async function procurarPinturas(zip, nomesModelo, limite) {
    const achados = { cor: false, suporte: false, costura: false, fuzzy: false, corPosicoes: null };
    const marca = [0x70, 0x61, 0x69, 0x6e, 0x74, 0x5f];   // 'paint_'
    const ascii = (b, i, f) => { let s = ''; for (let k = i; k < f && k < b.length; k++) s += String.fromCharCode(b[k]); return s; };
    const NOME_COR = [0x70, 0x61, 0x69, 0x6e, 0x74, 0x5f, 0x63, 0x6f, 0x6c, 0x6f, 0x72];   // 'paint_color'
    const espaco = x => x === 0x20 || x === 0x09 || x === 0x0a || x === 0x0d;
    const estados = new Set();
    let decodifica = true;
    for (const nome of nomesModelo) {
      let resto = new Uint8Array(0);
      // leitura dos valores de paint_color, que podem passar de um pedaço para o outro: est 0 = procurando o nome
      // (casou = letras já casadas no fim do pedaço anterior), 1 = espera o '=', 2 = espera a aspa, 3 = lendo o valor
      let est = 0, casou = 0, aspa = 0, valor = '';
      const valores = p => {
        let i = 0;
        while (i < p.length && decodifica) {
          if (est === 3) {
            let j = i;
            while (j < p.length && p[j] !== aspa) j++;
            valor += ascii(p, i, j);
            if (valor.length > 1048576) { decodifica = false; break; }
            if (j < p.length) { if (!estadosDaPintura(valor, estados)) decodifica = false; valor = ''; est = 0; i = j + 1; } else i = j;
            continue;
          }
          if (est === 1) { if (espaco(p[i])) i++; else if (p[i] === 0x3d) { est = 2; i++; } else est = 0; continue; }
          if (est === 2) {
            if (espaco(p[i])) i++;
            else if (p[i] === 0x22 || p[i] === 0x27) { aspa = p[i]; est = 3; valor = ''; i++; } else decodifica = false;
            continue;
          }
          if (casou > 0) {
            while (casou < NOME_COR.length && i < p.length && p[i] === NOME_COR[casou]) { casou++; i++; }
            if (casou === NOME_COR.length) { casou = 0; est = 1; continue; }
            if (i >= p.length) break;
            casou = 0;
            continue;
          }
          const k = p.indexOf(0x70, i);
          if (k < 0) break;
          let m = 0;
          while (m < NOME_COR.length && k + m < p.length && p[k + m] === NOME_COR[m]) m++;
          if (m === NOME_COR.length) { est = 1; i = k + m; continue; }
          if (k + m >= p.length) { casou = m; break; }
          i = k + 1;
        }
      };
      const r = await otmPercorrerParte(zip, nome, p => {
        valores(p);
        const b = resto.length ? (() => { const j = new Uint8Array(resto.length + p.length); j.set(resto); j.set(p, resto.length); return j; })() : p;
        for (let i = b.indexOf(0x70); i >= 0 && i + 20 <= b.length; i = b.indexOf(0x70, i + 1)) {
          let k = 1;
          while (k < 6 && b[i + k] === marca[k]) k++;
          if (k < 6) continue;
          const s = ascii(b, i + 6, i + 20);
          if (s.startsWith('color')) achados.cor = true;
          else if (s.startsWith('supports')) achados.suporte = true;
          else if (s.startsWith('seam')) achados.costura = true;
          else if (s.startsWith('fuzzy')) achados.fuzzy = true;
        }
        resto = b.length > 20 ? b.slice(b.length - 20) : b.slice();
        // com pintura de cor, lê até o fim para achar todas as extrusoras pintadas
        return !(achados.cor && achados.suporte && achados.costura && achados.fuzzy && !decodifica);
      }, { limite });
      if (!r.ok) return null;
      if (est === 2 || est === 3) decodifica = false;   // o arquivo acabou no meio de um valor
    }
    if (achados.cor && decodifica) achados.corPosicoes = [...estados].sort((a, b) => a - b);
    return achados;
  }

  /* ======================================================================================================
     O miolo: a configuração de uma cópia (ordem do prompt: impressora -> processo -> filamento -> economia)
     ====================================================================================================== */
  function novoPlano() {
    return { estado: 'ok', motivo: '', config: null, perguntas: [], ofertas: [], mudou: [], riscos: [], avisos: [], edicoesModelo: [], impressora: null, diferencas: null, herancas: null,
      naoPronta: false,   // naoPronta: a cópia sai, mas nunca "sem pendência" (um risco diz por quê)
      beneficio: '', torres: [] };   // torres: as torres de purga (placa, se estava fora da mesa, posição de antes)
  }
  const idPergunta = (tipo, destino, i) => tipo + '-' + destino + (i == null ? '' : '-' + (i + 1));
  function nomeObjeto(info, id) { const o = info.objetos.find(x => x.id === id); return o && o.nome ? o.nome : 'objeto ' + id; }
  /* O material pedido nos perfis ensinados: na máquina de destino pelo nome, ou pelo nome do irmão quando é um filamento
     de sistema da outra máquina (o mesmo filament_id); senão, ensinado só na outra máquina (deOutra). */
  function acharMaterial(nome, destino, E) {
    const eD = E[destino], outra = outraMaquina(destino), eO = E[outra];
    const porNome = (e, x) => (e ? e.filamentos.find(f => f.nome === x) || null : null);
    let f = porNome(eD, nome);
    if (f) return { f, deOutra: false };
    const irm = filamentoIrmao(nome, '', outra, destino);
    if (irm.nome && irm.nome !== nome) { f = porNome(eD, irm.nome); if (f && !f.pai) return { f, deOutra: false }; }
    f = porNome(eO, nome);
    return f ? { f, deOutra: true } : null;
  }
  /* O que vai para a posição: { f (o perfil ensinado), nome (no destino), pai, diferencas (Set), aviso, semVersao }.
     Ensinado só na outra máquina: filamento do usuário vai com o pai trocado pelo irmão; filamento de sistema vai com o
     nome do irmão de mesmo filament_id (como no passo 3); nos dois, as chaves que mudam entre irmãos e diferem do
     oficial do destino (ou todas, sem o oficial) ficam marcadas para o Bambu Studio manter os valores ensinados.
     Filamento de sistema sem irmão para o destino: semVersao (incompatibilidade real: pergunta). */
  function materialPronto(achado, destino, E) {
    const f = achado.f, outra = outraMaquina(destino);
    const r = { f, nome: f.nome, pai: f.pai, diferencas: new Set(f.diferencas), aviso: '', semVersao: false };
    if (!achado.deOutra) return r;
    const marcarIrmaos = nomeOficial => {
      const of = oficiaisFilamento(nomeOficial, destino, E);
      for (const k of FILAMENTO_MUDA_IRMAOS) {
        if (!tem(f.valores, k)) continue;
        if (!(of && tem(of.valores, k) && !of.fora.has(k) && igual(of.valores[k], f.valores[k]))) r.diferencas.add(k);
      }
    };
    if (f.pai) {
      const irm = filamentoIrmao(f.pai, '', outra, destino);
      if (irm.nome) { r.pai = irm.nome; marcarIrmaos(irm.nome); }
      r.aviso = OTM_MSG.materialOutraMaquina(f.nome, MAQ[outra].rotulo, MAQ[destino].rotulo, r.pai);
      return r;
    }
    const irm = filamentoIrmao(f.nome, texto(f.valores.filament_ids), outra, destino);
    if (irm.nome) {
      r.nome = irm.nome;
      marcarIrmaos(irm.nome);
      r.aviso = OTM_MSG.materialOutraMaquinaIrmao(f.nome, MAQ[outra].rotulo, MAQ[destino].rotulo, irm.nome);
    } else if (irm.semIrmao || irm.desconhecido) r.semVersao = true;
    else r.aviso = OTM_MSG.materialOutraMaquina(f.nome, MAQ[outra].rotulo, MAQ[destino].rotulo, '');
    return r;
  }

  /* Mesa e temperatura de mesa de um filamento (cfg = a configuração, com listas por posição, ou os valores de um perfil
     ensinado, com texto). */
  const nomeMesa = v => MESA_NOME[String(v || '').toLowerCase()] || String(v || '');
  function tempMesa(cfg, mesa, i, ini) {
    const k = MESA_TEMPERATURA[nomeMesa(mesa)];
    if (!k || !cfg) return '';
    const v = cfg[k + (ini ? '_initial_layer' : '')];
    return Array.isArray(v) ? (v[i] == null ? '' : String(v[i])) : texto(v);
  }
  /* A maior temperatura de mesa (primeira camada ou as outras) que o filamento pede nas mesas dadas; NaN sem número. */
  function mesaPedida(cfg, mesas, i) {
    let pior = NaN;
    for (const mesa of mesas) for (const ini of [true, false]) { const v = numero(tempMesa(cfg, mesa, i, ini)); if (isFinite(v) && !(v <= pior)) pior = v; }
    return pior;
  }
  /* A mesa que a cópia deve usar (a do arquivo; na A1 mini, a Textured PEI no lugar da Cool e da Engineering). */
  const mesaProvavel = (c, destino) => {
    const m = nomeMesa(texto(c.curr_bed_type)) || 'Textured PEI Plate';
    return destino === 'A1mini' && MESA_RUIM_MINI.test(m) ? 'Textured PEI Plate' : m;
  };
  /* Texto do porquê, quando o filamento pede mesa mais quente do que a máquina alcança (ou ''). */
  function motivoMesa(cfg, i, mesa, destino) {
    const t = mesaPedida(cfg, [mesa], i), max = MESA_MAXIMA[destino];
    return isFinite(t) && t > max + 1e-9 ? OTM_MSG.motivoMesaQuente(t, max, MAQ[destino].rotulo) : '';
  }
  /* Modo vaso (spiral_mode) no projeto, numa placa ou num objeto. */
  function modoVasoDe(c, cm) {
    const sim = v => /^(1|true)$/i.test(String(v == null ? '' : v).trim());
    if (sim(texto(c.spiral_mode))) return true;
    if (cm) {
      for (const p of cm.placas || []) if (sim(p.metadados && p.metadados.spiral_mode)) return true;
      for (const o of cm.objetos || []) if (sim(o.metadados && o.metadados.spiral_mode)) return true;
    }
    return false;
  }
  const larguraTorre = c => (numero(texto(c.prime_tower_width)) > 0 ? numero(texto(c.prime_tower_width)) : 35);
  const brimTorre = c => { const v = numero(texto(c.prime_tower_brim_width)); return (isFinite(v) && v >= 0 ? v : BRIM_TORRE) + 0.5; };

  function montarConfig(info, destino, E, regras, escolhas) {
    const M = MAQ[destino], origem = info.maquina, n = info.n, plano = novoPlano();
    const c = clonarConfig(info.config);
    const dif = posicoesDe(c, n), difOriginal = dif.map(s => new Set(s));
    let ig = herancasDe(c, n);
    const respostas = escolhas.respostas && typeof escolhas.respostas === 'object' ? escolhas.respostas : {};
    const marcados = new Set((Array.isArray(escolhas.aplicarEmObjetos) ? escolhas.aplicarEmObjetos : []).map(Number));
    const gcodeDoPerfil = new Array(n + 2).fill(null).map(() => new Set());   // G-code que já vem no perfil ensinado do dono
    const usadas = info.usadas;
    const eD = E[destino], trocouMaquina = destino !== origem;
    if (!Array.isArray(c.filament_settings_id) || c.filament_settings_id.length !== n) throw falha(OTM_MSG.semFilamentos);

    // 1) Impressora (posição n+1): o perfil ensinado; sem ensinar, o do próprio arquivo, se for a mesma máquina e oficial
    let oficialImp;
    if (eD) {
      oficialImp = eD.impressora;
      plano.impressora = { fonte: 'ensinado', versao: eD.versao };
      if (compararVersao(info.versao, eD.versao) > 0) plano.avisos.push(OTM_MSG.ensineDeNovo(M.rotulo, info.versao, eD.versao));
    } else if (!trocouMaquina && !dif[n + 1].size && !(ig && ig[n + 1]) && texto(c.printer_settings_id) === M.impressora) {
      oficialImp = info.config;
      plano.impressora = { fonte: 'arquivo', versao: info.versao };
      plano.avisos.push(OTM_MSG.impressoraDoArquivo(M.rotulo, info.versao));
    } else {
      plano.estado = 'esperaEnsinar';
      plano.motivo = !trocouMaquina && dif[n + 1].size ? OTM_MSG.esperaEnsinarAjustes(M.rotulo, [...dif[n + 1]]) : OTM_MSG.esperaEnsinar(M.rotulo);
      return plano;
    }
    // O valor final de uma chave de impressora na cópia: a receita grava z_hop e z_hop_types (passo 6, na forma da lista
    // do perfil); o resto vem do perfil oficial (ou fica o do arquivo, quando o perfil não tem a chave). Assim o relatório
    // compara o arquivo com o que a cópia leva de fato (um Z-hop do autor igual ao da receita não "some" nem "muda").
    const receitaImp = escolhas.referencia ? {} : { z_hop: otmNumeroTexto(regras.otmElevacao), z_hop_types: regras.otmElevacaoTipo };
    const finalImp = k => {
      const forma = tem(oficialImp, k) ? oficialImp[k] : info.config[k];
      if (!tem(receitaImp, k)) return forma;
      return Array.isArray(forma) ? (forma.length ? forma.map(() => receitaImp[k]) : [receitaImp[k]]) : forma === undefined && POR_BICO.has(k) ? [receitaImp[k]] : receitaImp[k];
    };
    if (difOriginal[n + 1].size) {
      const naoForam = [...difOriginal[n + 1]].sort().filter(k => !igual(finalImp(k), info.config[k]));
      if (naoForam.length) {
        plano.riscos.push(OTM_MSG.ajustesImpressora(naoForam.map(k =>
          (eGcode(k) ? k : k + ' = ' + valorBR(info.config[k]) + (tem(oficialImp, k) && oficialImp !== info.config ? ' (oficial ' + valorBR(oficialImp[k]) + ')' : '')))));
      }
    }
    if (eD) {
      const mudaram = [];
      for (const k of Object.keys(eD.impressora)) {
        if (CHAVES_CONEXAO.has(k)) continue;
        // as chaves da receita (Z-hop) têm linha própria no relatório, comparada com o valor do arquivo (passo 6)
        if (!tem(receitaImp, k) && !igual(c[k], eD.impressora[k])) mudaram.push(k);
        c[k] = clonarValor(eD.impressora[k]);
      }
      c.printer_settings_id = M.impressora;
      if (ig) ig[n + 1] = '';
      const naoCobertas = Object.keys(c).filter(k => CHAVES_IMPRESSORA.has(k) && !CHAVES_CONEXAO.has(k) && !tem(eD.impressora, k));
      if (naoCobertas.length) plano.avisos.push(OTM_MSG.impressoraNaoCoberta(naoCobertas.sort()));
      plano.mudou.push({
        chave: 'printer_settings_id', antes: texto(info.config.printer_settings_id), depois: M.impressora, chaves: mudaram.sort(),
        texto: trocouMaquina ? OTM_MSG.mudouImpressora(M.rotulo, eD.versao, mudaram.length) : OTM_MSG.mudouImpressoraMesma(M.rotulo, eD.versao, mudaram.length, mudaram.slice().sort()),
      });
    }
    dif[n + 1] = new Set();

    if (info.variantes && info.variantes.avisos.length) plano.avisos.push(...info.variantes.avisos);

    // 2) Processo (posição 0): na troca de máquina, o irmão com os valores oficiais que mudam (salvo se o autor mudou)
    if (origem === 'P2S') {
      // Da P2S: o irmão de mesmo nome ou, sem ele, o mais parecido da mesma camada, escolhido pela página e avisado no relatório
      // (decisão do dono em 02/12/2026: sem pergunta, um clique a menos). Os valores: ficam os ajustes do autor (marcados) e o resto
      // passa a ser o oficial do irmão. Com o processo ensinado, os oficiais vão para o arquivo; sem ele, ficam os da P2S sem marcar
      // e o Bambu Studio troca pelos oficiais ao abrir. Nada novo é marcado.
      const pai = ig ? ig[0] : '', nomeProc = texto(c.print_settings_id), ref0 = pai || nomeProc;
      const mp = /^(.*) @BBL P2S$/.exec(ref0), op = mp && tem(PROCESSOS_P2S, mp[1]) ? PROCESSOS_P2S[mp[1]] : null;
      if (!op) plano.riscos.push(OTM_MSG.processoSemIrmao(ref0, M.rotulo));
      else {
        const escolhido = op[0] + ' ' + M.sufixo, mesmoNome = op[0] === mp[1];
        if (!mesmoNome) plano.avisos.push(OTM_MSG.processoEscolhidoP2S(ref0, escolhido, M.rotulo, op.slice(1).map(b => b + ' ' + M.sufixo)));
        // escolhido: a página destaca a troca feita sem irmão de mesmo nome (o mais parecido, escolhido sozinho)
        if (pai) { ig[0] = escolhido; plano.mudou.push({ chave: 'inherits_group', antes: pai, depois: escolhido, escolhido: !mesmoNome, texto: OTM_MSG.mudouProcessoPai(nomeProc, pai, escolhido) }); }
        else {
          c.print_settings_id = escolhido;
          plano.mudou.push({ chave: 'print_settings_id', antes: nomeProc, depois: escolhido, escolhido: !mesmoNome,
            texto: mesmoNome ? OTM_MSG.mudouProcesso(nomeProc, escolhido, M.rotulo) : OTM_MSG.mudouProcessoEscolhido(nomeProc, escolhido) });
        }
        const pe = eD.processos.find(p => p.nome === escolhido && !p.pai);
        if (pe) {
          const trocadas = [];
          for (const k of Object.keys(pe.valores)) {
            if (!CHAVES_PROCESSO.has(k) || PROCESSO_IDENTIDADE.has(k) || difOriginal[0].has(k) || !tem(c, k)) continue;
            const antes = c[k], valor = pe.valores[k];
            const depois = Array.isArray(antes) && !Array.isArray(valor) ? antes.map(() => valor) : clonarValor(valor);
            if (!igual(antes, depois)) { c[k] = depois; trocadas.push(k); }
          }
          if (trocadas.length) plano.mudou.push({ chave: 'processo', antes: ref0, depois: escolhido, chaves: trocadas.sort(), texto: OTM_MSG.mudouOficiaisProcessoP2S(escolhido, trocadas.length, trocadas) });
        } else {
          const ficaram = PROCESSO_MUDA_P2S.filter(k => tem(c, k) && !difOriginal[0].has(k));
          if (ficaram.length) plano.avisos.push(OTM_MSG.processoOficiaisP2S(escolhido, M.rotulo, ficaram));
        }
        const doAutor = [...difOriginal[0]].filter(k => PROCESSO_MUDA_P2S.includes(k)).sort();
        if (doAutor.length) plano.avisos.push(OTM_MSG.processoAutorP2S(doAutor.map(k => rotulo(k) + ' ' + valorBR(c[k]))));
      }
      if (tem(c, 'print_compatible_printers')) c.print_compatible_printers = Array.isArray(c.print_compatible_printers) ? [M.impressora] : M.impressora;
    } else if (trocouMaquina) {
      const pai = ig ? ig[0] : '', nomeProc = texto(c.print_settings_id);
      let ref = '';
      const irm = processoIrmao(pai || nomeProc, destino);
      if (!irm) plano.riscos.push(OTM_MSG.processoSemIrmao(pai || nomeProc, M.rotulo));
      else {
        ref = irm.nome;
        if (pai) { ig[0] = irm.nome; plano.mudou.push({ chave: 'inherits_group', antes: pai, depois: irm.nome, texto: OTM_MSG.mudouProcessoPai(nomeProc, pai, irm.nome) }); }
        else { c.print_settings_id = irm.nome; plano.mudou.push({ chave: 'print_settings_id', antes: nomeProc, depois: irm.nome, texto: OTM_MSG.mudouProcesso(nomeProc, irm.nome, M.rotulo) }); }
        if (!irm.conhecido) plano.avisos.push(OTM_MSG.processoDesconhecido(irm.nome));
      }
      if (tem(c, 'print_compatible_printers')) c.print_compatible_printers = Array.isArray(c.print_compatible_printers) ? [M.impressora] : M.impressora;
      if (ref) for (const k of PROCESSO_MUDA_IRMAOS) {
        if (!tem(c, k)) continue;
        if (difOriginal[0].has(k)) { plano.avisos.push(OTM_MSG.processoAutorManteve(rotulo(k), c[k])); continue; }
        const of = oficialProcesso(ref, k, destino, origem, E, c[k]);
        if (!of) { plano.avisos.push(OTM_MSG.processoOficialDesconhecido(rotulo(k), ref)); continue; }
        const antes = c[k];
        c[k] = Array.isArray(antes) && !Array.isArray(of.valor) ? antes.map(() => of.valor) : clonarValor(of.valor);
        if (!igual(antes, c[k])) plano.mudou.push({ chave: k, antes, depois: c[k], texto: OTM_MSG.mudouOficialProcesso(rotulo(k), antes, c[k], M.rotulo, of.ref) });
      }
    }

    // 2b) Material pedido (o filamento do dono; critica.decididoPorNos 21): entra nas posições usadas pelas PEÇAS, com as cores
    //     do arquivo. A posição só do suporte fica como está (o material de suporte existe para soltar da peça). Peça de
    //     outro tipo (TPU, material de suporte) é incompatibilidade real (PDF p.2): pergunta antes de trocar. As posições
    //     que o material vai ocupar não passam pela troca de irmão do passo 3 (nem perguntam, nem geram textos de troca).
    const substituir = new Map();   // posição -> o filamento ensinado que entra nela (ver materialPronto)
    const material = typeof escolhas.material === 'string' ? escolhas.material.trim() : '';
    if (material) {
      const achado = acharMaterial(material, destino, E);
      if (!achado) { plano.estado = 'esperaEnsinar'; plano.motivo = OTM_MSG.materialNaoEnsinado(material); return plano; }
      let mt = materialPronto(achado, destino, E);
      if (mt.semVersao) {
        const idp = idPergunta('material', destino), r = respostas[idp];
        if (r === 'naoGerar') { plano.estado = 'semCopia'; plano.motivo = OTM_MSG.semCopiaEscolha(M.rotulo); return plano; }
        if (r === 'manter') plano.riscos.push(OTM_MSG.materialSemVersaoMantido(material, M.rotulo));
        else {
          plano.perguntas.push({ id: idp, maquina: destino, texto: OTM_MSG.perguntaMaterialSemVersao(material, M.rotulo, motivoMesa(mt.f.valores, 0, mesaProvavel(c, destino), destino)), opcoes: [
            { valor: 'manter', rotulo: OTM_MSG.opcaoUsarAssim }, { valor: 'naoGerar', rotulo: OTM_MSG.opcaoNaoGerar(M.rotulo) }] });
          mt = null;
        }
      }
      if (mt) {
        const fv = mt.f.valores, tipoM = texto(fv.filament_type);
        const catM = categoriaFilamento(tipoM, texto(fv.filament_is_support), texto(fv.filament_soluble), mt.f.nome);
        const lista = k => (Array.isArray(c[k]) ? c[k] : []);
        for (let i = 0; i < n; i++) {
          const nomeP = texto(c.filament_settings_id[i]);
          if (!info.usadasObjetos[i]) {
            if (info.usadasSuporte[i]) plano.avisos.push(OTM_MSG.materialSuporteFica(i + 1, nomeP));
            continue;
          }
          const tipoP = texto(lista('filament_type')[i]);
          const catP = categoriaFilamento(tipoP, texto(lista('filament_is_support')[i]), texto(lista('filament_soluble')[i]), nomeP);
          if (catP !== catM) {
            const idp = idPergunta('material', destino, i), r = respostas[idp];
            if (r === 'naoGerar') { plano.estado = 'semCopia'; plano.motivo = OTM_MSG.semCopiaEscolha(M.rotulo); return plano; }
            if (r === 'manter') { plano.avisos.push(OTM_MSG.materialPosicaoMantida(i + 1, nomeP)); continue; }
            if (r !== 'trocar') {
              plano.perguntas.push({ id: idp, maquina: destino, posicao: i + 1, texto: OTM_MSG.perguntaMaterial(i + 1, nomeP, rotuloCategoria(catP, tipoP), material, rotuloCategoria(catM, tipoM), M.rotulo),
                opcoes: [{ valor: 'trocar', rotulo: OTM_MSG.opcaoTrocarMaterial(material) }, { valor: 'manter', rotulo: OTM_MSG.opcaoManterPosicao }, { valor: 'naoGerar', rotulo: OTM_MSG.opcaoNaoGerar(M.rotulo) }] });
              continue;
            }
          }
          substituir.set(i, mt);
        }
      }
    }

    // 3) Filamentos (posições 1..n): na troca de máquina, o nome do irmão; os valores do arquivo ficam e as chaves que
    //    diferem do pai novo entram na lista. Sem irmão (ou desconhecido) numa posição usada: pergunta.
    const gTroca = agrupar(), gDif = agrupar(), gSemOficial = agrupar(), gOficiaisP2S = agrupar();
    const semOficialP2S = new Set();   // da P2S, posições sem o perfil ensinado do irmão (ficaram as temperaturas da P2S; passo 5)
    if (trocouMaquina) {
      for (let i = 0; i < n; i++) {
        if (substituir.has(i)) continue;   // o material pedido entra nesta posição (passo 4)
        const nome = texto(c.filament_settings_id[i]), pai = ig ? ig[i + 1] : '';
        const id = Array.isArray(c.filament_ids) ? texto(c.filament_ids[i]) : '';
        const ref = pai || nome, irm = filamentoIrmao(ref, id, origem, destino);
        if (irm.mesmo) continue;
        if (irm.semPai) { plano.avisos.push(OTM_MSG.filamentoSemPai(i + 1, nome)); continue; }
        if (irm.semIrmao || irm.desconhecido) {
          if (!usadas[i]) { plano.avisos.push(OTM_MSG.filamentoSemIrmaoNaoUsado(i + 1, ref, M.rotulo)); continue; }
          const idp = idPergunta('filamento', destino, i), r = respostas[idp];
          // PPA de um projeto da P2S: a A1 e a A1 mini não imprimem PPA (bico de aço inox, impressora aberta): sem "manter", com o motivo
          const ppa = !!irm.ppa;
          const opcoes = (eD ? eD.filamentos.map(f => ({ valor: 'ensinado:' + f.nome, rotulo: OTM_MSG.opcaoUsar(f.nome) })) : [])
            .concat(ppa ? [] : [{ valor: 'manter', rotulo: OTM_MSG.opcaoManter }]).concat([{ valor: 'naoGerar', rotulo: OTM_MSG.opcaoNaoGerar(M.rotulo) }]);
          if (r === 'manter' && !ppa) { plano.riscos.push(OTM_MSG.filamentoMantido(i + 1, ref, M.rotulo)); continue; }
          if (r === 'naoGerar') { plano.estado = 'semCopia'; plano.motivo = OTM_MSG.semCopiaEscolha(M.rotulo); return plano; }
          const escolhido = typeof r === 'string' && r.indexOf('ensinado:') === 0 && opcoes.some(o => o.valor === r) ? eD.filamentos.find(f => f.nome === r.slice(9)) : null;
          if (escolhido) { substituir.set(i, materialPronto({ f: escolhido, deOutra: false }, destino, E)); continue; }
          plano.perguntas.push({ id: idp, maquina: destino, posicao: i + 1, texto: ppa ? OTM_MSG.perguntaFilamentoPPA(i + 1, ref, M.rotulo)
            : OTM_MSG.perguntaFilamento(i + 1, ref, M.rotulo, !!irm.semIrmao, motivoMesa(c, i, mesaProvavel(c, destino), destino)), opcoes });
          continue;
        }
        if (pai) ig[i + 1] = irm.nome; else c.filament_settings_id[i] = irm.nome;
        if (origem === 'P2S') {
          // Da P2S (outra máquina: fechada, com ventoinha auxiliar e outro bico): ficam os ajustes do autor (marcados) e o resto
          // passa a ser o oficial do irmão. Com o irmão ensinado (ou um filamento do usuário feito dele), os valores oficiais vão
          // para o arquivo; sem ele, ficam os da P2S sem marcar e o Bambu Studio troca pelos oficiais ao abrir. Nada novo é marcado.
          const ofP = oficiaisFilamento(irm.nome, destino, E);
          if (ofP) {
            let q = 0;
            for (const k of Object.keys(ofP.valores)) {
              if (!CHAVES_FILAMENTO.has(k) || FILAMENTO_IDENTIDADE.has(k) || ofP.fora.has(k) || difOriginal[i + 1].has(k)) continue;
              const v = c[k];
              if (Array.isArray(v) && v.length === n && String(v[i]) !== String(ofP.valores[k])) { v[i] = String(ofP.valores[k]); q++; }
            }
            if (q) gOficiaisP2S.por(irm.nome + '|' + q, i + 1, { nome: irm.nome, q });
          } else { gSemOficial.por(irm.nome, i + 1, { nome: irm.nome }); semOficialP2S.add(i); }
          gTroca.por((pai ? 'pai|' : 'nome|') + ref + '|' + irm.nome, i + 1, { chave: pai ? 'inherits_group' : 'filament_settings_id', antes: ref, depois: irm.nome, usuario: !!pai });
          continue;
        }
        const of = oficiaisFilamento(irm.nome, destino, E), detalhes = [];
        for (const k of FILAMENTO_MUDA_IRMAOS) {
          if (eGcode(k) || !Array.isArray(c[k]) || c[k].length !== n) continue;
          const v = c[k][i];
          if (of && tem(of.valores, k) && !of.fora.has(k)) {
            if (!igual(v, of.valores[k])) { dif[i + 1].add(k); detalhes.push(rotulo(k) + ' ' + comUnidade(k, v) + ' (oficial ' + comUnidade(k, of.valores[k]) + ')'); }
          } else dif[i + 1].add(k);   // sem o oficial: marca para o Bambu Studio manter o valor do arquivo
        }
        gTroca.por((pai ? 'pai|' : 'nome|') + ref + '|' + irm.nome, i + 1, { chave: pai ? 'inherits_group' : 'filament_settings_id', antes: ref, depois: irm.nome, usuario: !!pai });
        if (detalhes.length) gDif.por(detalhes.join('; '), i + 1, { detalhes });
        else if (!of) gSemOficial.por(irm.nome, i + 1, { nome: irm.nome });
      }
      const p2s = origem === 'P2S';
      for (const g of gTroca.grupos()) {
        plano.mudou.push({ chave: g.chave, posicoes: g.posicoes, antes: g.antes, depois: g.depois,
          texto: (p2s ? OTM_MSG.mudouFilamentoP2S : OTM_MSG.mudouFilamento)(rotuloFilamentos(g.posicoes), g.antes, g.depois, g.usuario) });
      }
      for (const g of gOficiaisP2S.grupos()) plano.mudou.push({ chave: 'filamento', posicoes: g.posicoes, depois: g.nome, texto: OTM_MSG.filamentoOficiaisP2S(rotuloFilamentos(g.posicoes), g.nome, g.q) });
      for (const g of gDif.grupos()) plano.avisos.push(OTM_MSG.filamentoDiferencas(rotuloFilamentos(g.posicoes), g.detalhes, M.rotulo));
      for (const g of gSemOficial.grupos()) plano.avisos.push((p2s ? OTM_MSG.filamentoSemOficialP2S : OTM_MSG.filamentoSemOficial)(rotuloFilamentos(g.posicoes), g.nome, M.rotulo));
    }

    // 4) O filamento ensinado em cada posição escolhida (o material pedido ou a resposta de uma pergunta), com as cores
    //    do arquivo
    const gMaterial = agrupar();
    for (const [i, mt] of [...substituir].sort((x, y) => x[0] - y[0])) {
      const f = mt.f;
      if (mt.aviso && !plano.avisos.includes(mt.aviso)) plano.avisos.push(mt.aviso);
      const antes = texto(c.filament_settings_id[i]);
      for (const k of Object.keys(f.valores)) {
        if (k === 'filament_colour' || k === 'filament_settings_id' || !(CHAVES_FILAMENTO.has(k) || FILAMENTO_POSICAO.has(k))) continue;
        const v = c[k];
        if (Array.isArray(v) && v.length === n) v[i] = String(f.valores[k]);
        else if (v === undefined && mt.diferencas.has(k)) c[k] = new Array(n).fill(String(f.valores[k]));
      }
      c.filament_settings_id[i] = mt.nome;
      if (mt.pai || ig) { if (!ig) ig = new Array(n + 2).fill(''); ig[i + 1] = mt.pai || ''; }
      dif[i + 1] = new Set([...mt.diferencas].filter(k => !(eGcode(k) && !f.diferencas.includes(k))));
      for (const k of f.diferencas) if (eGcode(k)) gcodeDoPerfil[i + 1].add(k);
      gMaterial.por(antes + '|' + mt.nome, i + 1, { antes, depois: mt.nome });
    }
    for (const g of gMaterial.grupos()) {
      plano.mudou.push({ chave: 'filament_settings_id', posicoes: g.posicoes, antes: g.antes, depois: g.depois, texto: OTM_MSG.mudouMaterial(rotuloFilamentos(g.posicoes), g.antes, g.depois) });
    }

    // 5) Mesa: a A1 mini não aceita Cool Plate nem Engineering Plate; e o Bambu Studio não fatia numa mesa em que um
    //    filamento usado tem temperatura de mesa 0 (o PETG na Cool Plate, por exemplo: "Cool Plate does not support
    //    filament 1"). Nos dois casos pergunta antes de trocar a mesa do projeto e a das placas.
    {
      const usados = [];
      for (let i = 0; i < n; i++) if (usadas[i]) usados.push(i);
      if (!usados.length) usados.push(0);
      const tempEm = tempMesa;
      const zero = v => v !== '' && isFinite(numero(v)) && numero(v) <= 0;
      const semTemperatura = mesa => usados.filter(i => zero(tempEm(c, mesa, i, false)) || zero(tempEm(c, mesa, i, true)));
      const naoAceita = mesa => destino === 'A1mini' && MESA_RUIM_MINI.test(nomeMesa(mesa));
      // Da P2S, PLA sem o perfil ensinado na Engineering Plate: o arquivo guarda a temperatura da P2S, mas o Bambu Studio põe a
      // oficial da máquina ao abrir, e nos perfis 02.08 o PLA da A1 não tem temperatura nessa mesa (não fatia; os 02.09 têm). Sem
      // o perfil, o motor não sabe a versão de quem abre: pergunta a mesa, como no caso do 0 °C (decisão do dono em 02/12/2026).
      const tipos = Array.isArray(c.filament_type) ? c.filament_type : [];
      const semOficialEng = mesa => (origem === 'P2S' && /^engineering plate$/i.test(nomeMesa(mesa))
        ? usados.filter(i => semOficialP2S.has(i) && /^PLA/i.test(texto(tipos[i]))) : []);
      const ruim = mesa => naoAceita(mesa) || semTemperatura(mesa).length > 0 || semOficialEng(mesa).length > 0;
      const mesaProjeto = texto(c.curr_bed_type);
      const projetoRuim = !!mesaProjeto && ruim(mesaProjeto);
      const placasRuins = info.mesasPlacas.filter(p => ruim(p.mesa));
      if (projetoRuim || placasRuins.length) {
        const mesa = projetoRuim ? mesaProjeto : nomeMesa(placasRuins[0].mesa);
        const candidatas = [['texturizada', 'Textured PEI Plate', 'textured_plate', OTM_MSG.opcaoTexturizada], ['lisa', 'High Temp Plate', 'hot_plate', OTM_MSG.opcaoLisa]]
          .filter(o => !ruim(o[1]));
        const idp = idPergunta('mesa', destino), r = respostas[idp];
        const escolhida = candidatas.find(o => o[0] === r);
        if (r === 'naoGerar') { plano.estado = 'semCopia'; plano.motivo = OTM_MSG.semCopiaEscolha(M.rotulo); return plano; }
        if (escolhida) {
          const nova = escolhida[1], chaveNova = escolhida[2];
          // o filamento do texto: o das peças que obrigou a troca (0 °C na mesa antiga), senão o primeiro das peças; nunca
          // o do suporte por ser o primeiro usado (o Bambu Studio esquenta a mesa pelo primeiro filamento das peças)
          const pecas = usados.filter(i => info.usadasObjetos[i]), sem0 = semTemperatura(mesa).length ? semTemperatura(mesa) : semOficialEng(mesa);
          const i0 = sem0.find(i => info.usadasObjetos[i]) != null ? sem0.find(i => info.usadasObjetos[i]) : pecas.length ? pecas[0] : sem0.length ? sem0[0] : usados[0];
          const mt0 = substituir.get(i0);
          // as temperaturas que passam a valer saem da cópia; as de antes, do arquivo (com o material pedido, as dele)
          const t1 = tempEm(c, nova, i0, true), t2 = tempEm(c, nova, i0, false);
          const outros = usados.filter(i => i !== i0 && (tempEm(c, nova, i, true) !== t1 || tempEm(c, nova, i, false) !== t2))
            .map(i => 'filamento ' + (i + 1) + ' ("' + texto(c.filament_settings_id[i]) + '"), ' + tempEm(c, nova, i, true) + ' e ' + tempEm(c, nova, i, false) + ' °C');
          const temp = !mt0 && semOficialP2S.has(i0) ? OTM_MSG.tempOficialAoAbrir(M.rotulo)
            : t1 + ' °C na primeira camada e ' + t2 + ' °C nas outras' + (mt0 ? ' (do ' + mt0.nome + ')'
              : ' (na ' + mesa + ' eram ' + tempEm(info.config, mesa, i0, true) + ' e ' + tempEm(info.config, mesa, i0, false) + ' °C)') +
              (outros.length ? '.' + OTM_MSG.outrosMesa(outros).replace(/\.$/, '') : '');
          if (projetoRuim) { const antes = c.curr_bed_type; c.curr_bed_type = nova; plano.mudou.push({ chave: 'curr_bed_type', antes, depois: nova, texto: OTM_MSG.mudouMesa(antes, nova, temp) }); }
          for (const p of placasRuins) {
            const valor = /_/.test(p.mesa) ? chaveNova : nova;
            plano.edicoesModelo.push({ tipo: 'placa', placa: p.placa, trocar: { bed_type: valor } });
            if (!projetoRuim) plano.mudou.push({ chave: 'bed_type', placa: p.placa, antes: p.mesa, depois: valor, texto: OTM_MSG.mudouMesa(mesa, nova, temp) });
          }
          if (projetoRuim && placasRuins.length) plano.mudou.push({ chave: 'bed_type', antes: mesa, depois: nova, texto: 'Placas com mesa própria: ' + listaBR(placasRuins.map(p => String(p.placa))) + ' → ' + nova + '.' });
        } else if (!candidatas.length) {
          plano.riscos.push(OTM_MSG.mesaSemOpcao(mesa));
          plano.naoPronta = true;
        } else {
          const sem = naoAceita(mesa) ? [] : semTemperatura(mesa), semP2S = naoAceita(mesa) || sem.length ? [] : semOficialEng(mesa);
          plano.perguntas.push({ id: idp, maquina: destino, texto: sem.length ? OTM_MSG.perguntaMesaFilamento(mesa, sem[0] + 1, texto(c.filament_settings_id[sem[0]]), M.rotulo)
            : semP2S.length ? OTM_MSG.perguntaMesaP2S(mesa, semP2S[0] + 1, texto(c.filament_settings_id[semP2S[0]]), M.rotulo) : OTM_MSG.perguntaMesa(mesa),
            opcoes: candidatas.map(o => ({ valor: o[0], rotulo: o[3] })).concat([{ valor: 'naoGerar', rotulo: OTM_MSG.opcaoNaoGerar(M.rotulo) }]) });
        }
      }
    }

    // 5b) Mesa mais quente do que a máquina alcança: um filamento usado (por exemplo, o ABS da A1 mantido na A1 mini, que
    //     pede 100 °C numa mesa que chega a 80 °C) é incompatibilidade real (PDF p.2) e a cópia nunca sai sem pendência
    //     (PDF p.4: não prometa uma versão imprimível que não cabe).
    {
      const trocadas = new Map(plano.edicoesModelo.filter(e => e.tipo === 'placa' && e.trocar && e.trocar.bed_type).map(e => [e.placa, e.trocar.bed_type]));
      const mesas = [texto(c.curr_bed_type) || 'Textured PEI Plate'].concat(info.mesasPlacas.map(p => (trocadas.has(p.placa) ? trocadas.get(p.placa) : p.mesa)));
      const max = MESA_MAXIMA[destino];
      for (let i = 0; i < n; i++) {
        if (!usadas[i]) continue;
        const t = mesaPedida(c, mesas, i);
        if (isFinite(t) && t > max + 1e-9) { plano.riscos.push(OTM_MSG.mesaQuente(i + 1, texto(c.filament_settings_id[i]), t, max, M.rotulo)); plano.naoPronta = true; }
      }
    }

    // 6) Receita de economia (critica.decididoPorNos 14), salvo na cópia de referência. Paredes, preenchimento e camadas
    //    valem como teto: o arquivo que já está abaixo fica, com aviso (PDF p.1: aumente o preenchimento só com necessidade
    //    concreta; p.4: priorize a maior redução). Com o modo vaso, o que ele controla (e o fundo do vaso) fica.
    const chavesProcesso = new Set();
    const vaso = modoVasoDe(c, info.configModelo);
    plano.beneficio = '';
    if (escolhas.referencia) plano.avisos.push(OTM_MSG.referencia);
    else {
      const maxCamada = numero(texto(c.max_layer_height)), minCamada = numero(texto(c.min_layer_height));
      let camada = escolhas.camada == null || escolhas.camada === '' ? regras.otmCamada : escolhas.camada;
      const manterCamada = camada === 'arquivo';
      if (!manterCamada) {
        camada = numero(camada);
        if (!isFinite(camada) || camada <= 0) camada = regras.otmCamada;
        if (isFinite(maxCamada) && camada > maxCamada + 1e-9) { plano.avisos.push(OTM_MSG.camadaLimitada(camada, maxCamada)); camada = maxCamada; }
        if (isFinite(minCamada) && camada < minCamada - 1e-9) camada = minCamada;
      } else plano.avisos.push(OTM_MSG.camadaArquivo(texto(c.layer_height)));
      const pct = otmNumeroTexto(regras.otmPreenchimento) + '%';
      const itens = [];
      if (!manterCamada) itens.push(['layer_height', otmNumeroTexto(camada)]);
      if (!escolhas.manterPrimeiraCamada) itens.push(['initial_layer_print_height', otmNumeroTexto(regras.otmPrimeiraCamada)]);
      itens.push(['wall_loops', String(regras.otmParedes)], ['sparse_infill_pattern', regras.otmPadrao], ['sparse_infill_density', pct],
        ['skeleton_infill_density', pct], ['skin_infill_density', pct], ['top_shell_layers', String(regras.otmTopo)], ['bottom_shell_layers', String(regras.otmBase)],
        ['top_shell_thickness', otmNumeroTexto(regras.otmEspessuraTopo)], ['bottom_shell_thickness', otmNumeroTexto(regras.otmEspessuraBase)],
        ['reduce_crossing_wall', regras.otmDesvioParedes ? '1' : '0'], ['max_travel_detour_distance', otmNumeroTexto(regras.otmDesvioMaximo)],
        ['z_hop', otmNumeroTexto(regras.otmElevacao)], ['z_hop_types', regras.otmElevacaoTipo]);
      if (vaso) plano.avisos.push(OTM_MSG.modoVaso);
      // teto: o valor do arquivo (ou do objeto) abaixo do da receita fica
      const abaixoDaReceita = (k, atual, receita) => {
        if (!TETO.has(k)) return false;
        const a = numero(texto(atual)), r = numero(receita);
        return isFinite(a) && isFinite(r) && a < r - 1e-9;
      };
      // o padrão do preenchimento não importa quando nada é preenchido (0% que ficou do arquivo)
      const densidadeFinal = vaso || abaixoDaReceita('sparse_infill_density', c.sparse_infill_density, pct) ? numero(texto(c.sparse_infill_density)) : numero(pct);
      const abaixo = [], gravadas = new Set();
      for (const [k, v] of itens) {
        if (vaso && VASO.has(k)) continue;
        if (abaixoDaReceita(k, c[k], v)) { abaixo.push(rotulo(k).toLowerCase() + ' ' + valorBR(c[k]) + ' (receita ' + valorBR(v) + ')'); continue; }
        if (k === 'sparse_infill_pattern' && isFinite(densidadeFinal) && densidadeFinal <= 0) continue;
        // o "antes" do relatório é o valor do arquivo (o passo 1 já trocou a impressora pelo perfil oficial)
        const antes = tem(info.config, k) ? info.config[k] : c[k];
        definir(c, k, v);
        gravadas.add(k);
        if (CHAVES_PROCESSO.has(k)) chavesProcesso.add(k);
        else if (!igual(c[k], oficialImp[k])) dif[n + 1].add(k);
        if (!igual(antes, c[k])) plano.mudou.push({ chave: k, antes, depois: c[k], texto: OTM_MSG.mudouChave(rotulo(k), antes, c[k]) });
      }
      if (abaixo.length) plano.avisos.push(OTM_MSG.receitaTeto(abaixo));
      // a regra global só entra no objeto que a pessoa marcar (com o mesmo teto e sem o que o modo vaso controla)
      const receitaObj = new Map(itens.filter(([k]) => CHAVES_PROCESSO.has(k) && !(vaso && VASO.has(k))));
      for (const o of info.objetos) {
        const proprias = Object.keys(o.ajustes).filter(k => receitaObj.has(k));
        if (!proprias.length) continue;
        if (!marcados.has(o.id)) {
          plano.avisos.push(OTM_MSG.objetoAjusteProprio(o.nome || 'objeto ' + o.id, proprias));
          plano.ofertas.push({ id: 'aplicarEmObjetos', objeto: o.id, texto: OTM_MSG.ofertaObjeto(o.nome || 'objeto ' + o.id, proprias) });
          continue;
        }
        const trocar = {};
        for (const k of proprias) {
          if (igual(o.ajustes[k], receitaObj.get(k)) || abaixoDaReceita(k, o.ajustes[k], receitaObj.get(k))) continue;
          trocar[k] = receitaObj.get(k);
          plano.mudou.push({ chave: k, objeto: o.id, antes: o.ajustes[k], depois: receitaObj.get(k), texto: OTM_MSG.mudouObjeto(o.nome || 'objeto ' + o.id, rotulo(k), o.ajustes[k], receitaObj.get(k)) });
        }
        if (Object.keys(trocar).length) plano.edicoesModelo.push({ tipo: 'objeto', objeto: o.id, trocar });
      }
      const camadaFinal = numero(texto(c.layer_height)), topo = numero(texto(c.top_shell_layers)), espTopo = numero(texto(c.top_shell_thickness));
      if (isFinite(camadaFinal) && isFinite(topo) && isFinite(espTopo) && topo * camadaFinal + 1e-9 < espTopo) plano.avisos.push(OTM_MSG.topoMaisCamadas(topo, camadaFinal, espTopo));
      // Com suporte ligado, a camada maior pode multiplicar o suporte e a cópia sair pior que o original (no SleighBowl, a
      // 0,28 mm o tempo de suporte foi a 3,5 vezes e a cópia ganhou 30 min e 10 g). O risco e a variante "camada do
      // arquivo" para comparar (PDF p.4: apresente o compromisso; compare configurações candidatas).
      const camadaArquivo = numero(texto(info.config.layer_height));
      if (!manterCamada && suporteLigado(c, info.configModelo) && isFinite(camadaFinal) && isFinite(camadaArquivo) && camadaFinal > camadaArquivo + 1e-9) {
        plano.riscos.push(OTM_MSG.riscoCamadaSuporte(camadaFinal, camadaArquivo));
        plano.ofertas.push({ id: 'camada', valor: 'arquivo', texto: OTM_MSG.ofertaCamadaArquivo(camadaArquivo) });
      }
      // riscos das paredes e do topo só quando a receita gravou esses valores (não no que ficou abaixo dela nem no vaso)
      if (gravadas.has('wall_loops')) plano.riscos.push(OTM_MSG.riscoParedes);
      if ((gravadas.has('sparse_infill_density') || gravadas.has('top_shell_layers')) && numero(texto(c.top_shell_layers)) > 0) plano.riscos.push(OTM_MSG.riscoTopo);
      if (regras.otmDesvioParedes) plano.riscos.push(OTM_MSG.riscoDesvio);
      if (regras.otmElevacao > 0) plano.riscos.push(OTM_MSG.riscoElevacao(regras.otmElevacao));
      // benefício: só o que de fato reduz em relação ao arquivo (PDF p.3: não invente economia)
      const reduz = k => { const a = numero(texto(info.config[k])), b = numero(texto(c[k])); return isFinite(a) && isFinite(b) && b < a - 1e-9; };
      const reducoes = [];
      if (numero(texto(c.layer_height)) > numero(texto(info.config.layer_height)) + 1e-9) reducoes.push('camada maior');
      if (reduz('wall_loops')) reducoes.push('menos paredes');
      if (reduz('sparse_infill_density')) reducoes.push('menos preenchimento');
      if (reduz('top_shell_layers') || reduz('top_shell_thickness')) reducoes.push('menos camadas em cima');
      if (reduz('bottom_shell_layers')) reducoes.push('menos camadas embaixo');
      if (plano.edicoesModelo.some(e => e.tipo === 'objeto')) reducoes.push('a receita nos objetos marcados');
      plano.beneficio = reducoes.length ? OTM_MSG.beneficio(reducoes) : OTM_MSG.beneficioNenhum;
    }

    // 7) Suporte (critica.decididoPorNos 15): nunca liga; com suporte ligado, árvore slim mantendo auto ou manual
    if (!escolhas.referencia && !escolhas.manterSuporte && suporteLigado(c, info.configModelo)) {
      const tipo = texto(c.support_type);
      const mapa = { 'normal(auto)': 'tree(auto)', 'normal(manual)': 'tree(manual)', 'tree(auto)': 'tree(auto)', 'tree(manual)': 'tree(manual)', normal: 'tree(auto)', tree: 'tree', 'hybrid(auto)': 'tree(auto)', '': 'tree(auto)' };
      if (tem(mapa, tipo)) {
        const r = definir(c, 'support_type', mapa[tipo] || tipo);
        chavesProcesso.add('support_type');
        if (r.mudou) plano.mudou.push({ chave: 'support_type', antes: r.antes, depois: r.depois, texto: OTM_MSG.mudouChave(rotulo('support_type'), r.antes, r.depois) });
        const r2 = definir(c, 'support_style', regras.otmSuporteEstilo);
        chavesProcesso.add('support_style');
        if (r2.mudou) plano.mudou.push({ chave: 'support_style', antes: r2.antes, depois: r2.depois, texto: OTM_MSG.mudouChave(rotulo('support_style'), r2.antes, r2.depois) });
        // estilo escolhido pelo autor (marcado no arquivo): a troca pode custar tempo (PDF p.2 e p.4: explique o compromisso)
        if (r2.mudou && difOriginal[0].has('support_style')) plano.riscos.push(OTM_MSG.suporteEstiloAutor(texto(r2.antes), texto(r2.depois)));
      } else plano.avisos.push(OTM_MSG.suporteTipoDesconhecido(tipo));
      // o material das peças (a posição só do suporte não conta: ela fica como está)
      const tipos = [...new Set(info.usadasObjetos.map((u, i) => (u && Array.isArray(c.filament_type) ? texto(c.filament_type[i]).toUpperCase() : null)).filter(Boolean))];
      const tabela = tabelaSuporte(regras);
      if (tipos.length > 1) plano.riscos.push(OTM_MSG.suporteMateriais(tipos));
      else if (!tipos.length || !tabela[tipos[0]] || !Object.keys(tabela[tipos[0]]).length) plano.riscos.push(OTM_MSG.suporteNaoAjustado(tipos[0] || 'material'));
      else {
        for (const k of Object.keys(tabela[tipos[0]])) {
          const r = definir(c, k, tabela[tipos[0]][k]);
          chavesProcesso.add(k);
          if (r.mudou) plano.mudou.push({ chave: k, antes: r.antes, depois: r.depois, texto: OTM_MSG.mudouChave(rotulo(k), r.antes, r.depois) });
        }
        plano.riscos.push(OTM_MSG.suporteRemocao);
      }
      for (const o of info.objetos) {
        const proprios = Object.keys(o.ajustes).filter(k => /^support_|^enable_support$/.test(k)).concat(...o.partes.map(p => Object.keys(p.ajustes).filter(k => /^support_|^enable_support$/.test(k))));
        if (proprios.length) plano.avisos.push(OTM_MSG.suporteObjeto(o.nome || 'objeto ' + o.id));
      }
    }

    // 8) Avisos do que fica: camada variável, faixas, camada própria, Z-hop do filamento, torre de purga
    const primeiraFinal = numero(texto(c.initial_layer_print_height)), jangada = numero(texto(c.raft_layers)) > 0;
    for (const cv of info.camadaVariavel) {
      const nome = cv.nome || 'objeto ' + (cv.id != null ? cv.id : cv.objeto);
      if (!jangada && isFinite(primeiraFinal) && Math.abs(cv.primeira - primeiraFinal) > 1e-6) {
        plano.riscos.push(OTM_MSG.camadaVariavelDescarta(nome, cv.primeira, primeiraFinal));
        if (!plano.ofertas.some(o => o.id === 'manterPrimeiraCamada')) plano.ofertas.push({ id: 'manterPrimeiraCamada', texto: OTM_MSG.ofertaPrimeiraCamada(texto(info.config.initial_layer_print_height)) });
      } else plano.avisos.push(OTM_MSG.camadaVariavelMantida(nome));
    }
    const porObjeto = new Map();
    for (const f of info.faixas) porObjeto.set(f.nome || 'objeto ' + f.objeto, (porObjeto.get(f.nome || 'objeto ' + f.objeto) || 0) + 1);
    for (const [nome, q] of porObjeto) plano.avisos.push(OTM_MSG.faixasAltura(nome, q));
    for (const o of info.objetos) if (tem(o.ajustes, 'layer_height') && !marcados.has(o.id)) plano.avisos.push(OTM_MSG.camadaPropriaObjeto(o.nome || 'objeto ' + o.id, o.ajustes.layer_height));
    if (Array.isArray(c.filament_z_hop)) c.filament_z_hop.forEach((v, i) => { if (usadas[i] && v != null && String(v) !== 'nil' && String(v) !== '' && isFinite(numero(v))) plano.riscos.push(OTM_MSG.zhopFilamento(i + 1, v)); });
    // Torre de purga (a página não mexe nela, critica.decididoPorNos 16, salvo para caber): só sai do lugar quando fica
    // fora da mesa da cópia, e então vem para dentro com 15 mm de margem (planoCorrigido, passo 1; a linha de comando
    // grava 15; 220 numa A1 mini). Torre que já está dentro da mesa fica onde o autor pôs, nas duas cópias. A
    // profundidade é estimada igual à largura (prime_tower_width); com essa estimativa, até 1 mm além da mesa não conta
    // como fora (o Bambu Studio põe a torre assim, como os 206,296 do SleighBowl na A1). Que a torre não caia sobre as
    // peças (as que mudaram de lugar na mesa nova, com o brim) é conferido com as posições planejadas (ajustarTorres).
    const md = otmMesaDoProjeto(c), mesaD = md.ok ? md.mesa : { x0: 0, y0: 0, largura: M.mesa, profundidade: M.mesa };
    plano.torres = [];
    if (Array.isArray(c.wipe_tower_x) && Array.isArray(c.wipe_tower_y)) {
      const w = larguraTorre(c), x0 = mesaD.x0 || 0, y0 = mesaD.y0 || 0, t = TOLERANCIA_TORRE;
      const lim = (v, a, b) => Math.min(Math.max(v, a), Math.max(a, b));
      for (let i = 0; i < Math.min(c.wipe_tower_x.length, c.wipe_tower_y.length); i++) {
        const x = numero(c.wipe_tower_x[i]), y = numero(c.wipe_tower_y[i]);
        if (!isFinite(x) || !isFinite(y)) continue;
        const fora = x < x0 - t || y < y0 - t || x + w > x0 + mesaD.largura + t || y + w > y0 + mesaD.profundidade + t;
        const antes = valorBR(c.wipe_tower_x[i]) + '; ' + valorBR(c.wipe_tower_y[i]);
        plano.torres.push({ i, placa: i + 1, fora, antes });
        if (!fora) continue;
        c.wipe_tower_x[i] = otmNumeroTexto(lim(x, x0 + MARGEM_TORRE, x0 + mesaD.largura - MARGEM_TORRE - w));
        c.wipe_tower_y[i] = otmNumeroTexto(lim(y, y0 + MARGEM_TORRE, y0 + mesaD.profundidade - MARGEM_TORRE - w));
        const depois = valorBR(c.wipe_tower_x[i]) + '; ' + valorBR(c.wipe_tower_y[i]);
        plano.mudou.push({ chave: 'wipe_tower', placa: i + 1, antes, depois, texto: OTM_MSG.torre(i + 1, antes, depois) });
      }
    }
    if (/^(1|true)$/i.test(texto(c.enable_prime_tower)) && usadas.filter(Boolean).length > 1) plano.riscos.push(OTM_MSG.torreConferir);

    // 9) Listas por posição: processo = original ∪ receita; filamento = original ∪ o que difere do pai novo;
    //    impressora = só z_hop e z_hop_types. Nunca chave de G-code acrescentada em filamento ou impressora.
    for (const k of chavesProcesso) dif[0].add(k);
    for (const k of [...dif[n + 1]]) if (eGcode(k) || !RECEITA_IMPRESSORA.includes(k)) dif[n + 1].delete(k);
    for (let i = 1; i <= n; i++) for (const k of [...dif[i]]) if (eGcode(k) && !difOriginal[i].has(k) && !gcodeDoPerfil[i].has(k)) dif[i].delete(k);
    c.different_settings_to_system = textoPosicoes(dif);
    if (ig) c.inherits_group = ig;
    // listas do mesmo tamanho: nenhuma lista do arquivo muda de tamanho (fora as de impressora, que vêm inteiras do perfil)
    for (const k of Object.keys(info.config)) {
      const a = info.config[k], b = c[k];
      if (!Array.isArray(a) || !Array.isArray(b) || a.length === b.length || k === 'different_settings_to_system' || k === 'inherits_group') continue;
      if (!(eD && tem(eD.impressora, k))) throw falha(OTM_MSG.erro);
    }
    if (plano.perguntas.length && plano.estado === 'ok') plano.estado = 'pergunta';
    plano.config = c;
    plano.diferencas = c.different_settings_to_system.slice();
    plano.herancas = ig ? ig.slice() : null;
    return plano;
  }

  /* ======================================================================================================
     model_settings.config: edição pontual dos ajustes de objeto (só valores que já existem) e das placas
     ====================================================================================================== */
  function editarObjetos(bin, edicoes) {
    const porId = new Map();
    for (const e of edicoes) porId.set(Number(e.objeto), Object.assign(porId.get(Number(e.objeto)) || {}, e.trocar));
    const faixas = [];
    for (const b of blocos(bin, 'object')) {
      const id = Number(atributos(b.abre).id), trocar = porId.get(id);
      if (!trocar) continue;
      const corpo = bin.slice(b.corpoIni, b.corpoFim), partes = blocos(corpo, 'part');
      for (const t of tags(corpo, 'metadata')) {
        if (partes.some(p => t.ini >= p.ini && t.ini < p.fim)) continue;
        const a = atributos(t.corpo);
        if (a.key == null || !tem(trocar, a.key)) continue;
        const m = /(\bvalue\s*=\s*)("([^"]*)"|'([^']*)')/.exec(t.corpo);
        if (!m) continue;
        const ini = b.corpoIni + t.ini + 9 + m.index + m[1].length + 1;   // '<metadata' tem 9 caracteres; +1 pula a aspa
        faixas.push({ ini, fim: ini + (m[3] != null ? m[3] : m[4]).length, novo: otmBinarioDeTexto(escaparXml(trocar[a.key])) });
      }
    }
    faixas.sort((x, y) => x.ini - y.ini);
    let out = '', ult = 0;
    for (const f of faixas) { if (f.ini < ult) continue; out += bin.slice(ult, f.ini) + f.novo; ult = f.fim; }
    return out + bin.slice(ult);
  }
  function aplicarEdicoesModelo(bin, edicoes) {
    let t = bin;
    const obj = edicoes.filter(e => e.tipo === 'objeto'), pl = edicoes.filter(e => e.tipo === 'placa');
    if (obj.length) t = editarObjetos(t, obj);
    if (pl.length) {
      const r = otmEditarPlacas(t, pl.map(e => ({ placa: e.placa, trocar: e.trocar })));
      if (!r.ok) throw repassar(r);
      t = r.binario;
    }
    return t;
  }

  /* ======================================================================================================
     Informações do arquivo (usadas pelo cartão e pelas cópias)
     ====================================================================================================== */
  function objetosDe(cm) {
    if (!cm) return [];
    return cm.objetos.map(o => {
      const ajustes = Object.create(null);
      for (const k of Object.keys(o.metadados)) if (k !== 'name' && k !== 'extruder' && k !== 'module') ajustes[k] = o.metadados[k];
      return {
        id: o.id, nome: o.nome || '', extrusora: o.metadados.extruder || '', ajustes,
        partes: o.partes.map(p => {
          const pa = Object.create(null);
          for (const k of Object.keys(p.metadados)) if (!IDENTIDADE_PARTE.has(k)) pa[k] = p.metadados[k];
          return { id: p.id, nome: curto(p.metadados.name || ''), subtipo: p.subtipo, extrusora: p.metadados.extruder || '', ajustes: pa };
        }),
      };
    });
  }
  function infoLeve(entrada) {
    let config = entrada.config, quebra = '\n', avisos = [];
    if (typeof config === 'string') { const r = lerProjeto(config); config = r.config; quebra = r.quebra; avisos = r.avisos; } else if (config && typeof config === 'object') config = clonarConfig(config);
    if (!config) throw falha(OTM_MSG.semConfig);
    const n = Array.isArray(config.filament_settings_id) ? config.filament_settings_id.length : 0;
    if (!n || !Array.isArray(config.filament_colour)) throw falha(OTM_MSG.semFilamentos);
    const cm = entrada.configModelo || null, objetos = objetosDe(cm), maq = maquinaDoConfig(config);
    // variantes de extrusora a mais (a P2S tem 3): a configuração passa a ter só a "Direct Drive Standard", a das cópias
    const variantes = maq.suportada ? colapsarVariantes(config, n) : { chaves: [], avisos: [] };
    const extras = { faixas: entrada.faixas || [], trocasCamada: entrada.trocasCamada || [], pinturas: entrada.pinturas || null };
    const u = posicoesUsadas(config, cm, n, extras);
    const dadas = Array.isArray(entrada.usadas) && entrada.usadas.length === n ? entrada.usadas.map(Boolean) : null;
    return {
      config, quebra, avisos, n, configModelo: cm, objetos, maquina: maq.maquina, maquinaInfo: maq, variantes,
      versao: entrada.versao || texto(config.version), usadas: dadas || u.todas,
      // usadas pelas peças (o material pedido entra só nelas) e só pelo suporte (ficam como estão)
      usadasObjetos: dadas ? dadas.map((x, i) => x && (u.objetos[i] || !u.suporte[i])) : u.objetos,
      usadasSuporte: dadas ? dadas.map((x, i) => x && u.suporte[i] && !u.objetos[i]) : u.suporte.map((x, i) => x && !u.objetos[i]),
      camadaVariavel: entrada.camadaVariavel || [], faixas: extras.faixas, trocasCamada: extras.trocasCamada, pinturas: extras.pinturas,
      mesasPlacas: cm ? cm.placas.filter(p => p.metadados.bed_type).map(p => ({ placa: p.id, mesa: p.metadados.bed_type })) : [],
      mesa: entrada.mesa || otmMesaDoProjeto(config).mesa || null,
    };
  }
  async function lerOpcional(zip, nome) {
    if (!zip.mapa.has(nome.toLowerCase())) return '';
    const r = await otmLerTexto(zip, nome);
    return r.ok ? r.texto : '';
  }
  async function montarInfo(a, opcoes) {
    if (!a.projeto || !a.projeto.config) throw falha(a.projeto && a.projeto.texto ? OTM_MSG.projetoInvalido : OTM_MSG.semConfig);
    const lido = lerProjeto(a.projeto.texto);
    const zip = a.zip, objetos = objetosDe(a.configModelo);
    const camadaVariavel = lerCamadaVariavel(await lerOpcional(zip, 'Metadata/layer_heights_profile.txt'), objetos);
    const faixas = lerFaixas(await lerOpcional(zip, 'Metadata/layer_config_ranges.xml'), objetos);
    const trocasCamada = lerTrocasCamada(await lerOpcional(zip, 'Metadata/custom_gcode_per_layer.xml'));
    chamar(opcoes.aoProgresso, 'pinturas', 0.45);
    const limite = opcoes.celular ? OTM_LIMITES.modeloCelular : OTM_LIMITES.modeloComputador;
    const pinturas = await procurarPinturas(zip, a.arquivosModelo || [a.raiz.nome], limite);
    const info = infoLeve({ config: lido.config, configModelo: a.configModelo, camadaVariavel, faixas, trocasCamada, pinturas, versao: a.versao, mesa: a.mesa });
    info.quebra = lido.quebra;
    info.avisos = lido.avisos;
    info.analise = a;
    info.nome = a.nome;
    info.tamanho = a.tamanho;
    return info;
  }

  /* ======================================================================================================
     Cartão "O que tem no arquivo" (plano passo 3; critica.decididoPorNos 33)
     ====================================================================================================== */
  function montarCartao(info, sha256) {
    const a = info.analise, c = info.config, n = info.n, md = a.metadados || {}, dif = posicoesDe(c, n), ig = herancasDe(c, n);
    const lista = k => (Array.isArray(c[k]) ? c[k] : []);
    const mesa = a.mesa;
    // cada peça só com o id do objeto e o nome curto; os nomes dos objetos vêm uma vez em objetos (um nome enorme repetido
    // em milhares de peças inchava a mensagem para a página)
    const pecas = a.itens.map(it => ({ indice: it.indice + 1, objeto: it.objectid, nome: curto(it.nome || ''), placa: it.placa, imprimivel: it.printable, tamanho: it.tamanho ? it.tamanho.slice() : null }));
    const objetos = [...new Map(a.itens.map(it => [it.objectid, curto(it.nome || '')])).entries()].map(([id, nome]) => ({ id, nome }));
    let maior = null;
    for (const p of pecas) if (p.tamanho && (!maior || p.tamanho[0] * p.tamanho[1] * p.tamanho[2] > maior[0] * maior[1] * maior[2])) maior = p.tamanho;
    const fuzzyObjetos = info.objetos.filter(o => tem(o.ajustes, 'fuzzy_skin') && o.ajustes.fuzzy_skin !== 'none').map(o => ({ id: o.id, nome: o.nome, valor: o.ajustes.fuzzy_skin }));
    return {
      arquivo: { nome: curto(info.nome, 255), tamanho: info.tamanho, sha256, tipo: a.tipo, versao: a.versao, aplicacao: curto(a.aplicacao), versaoProjeto: texto(c.version), formato: a.formato },
      modelo: { titulo: curto(md.Title || '', MAX_TEXTO_MODELO), designer: curto(md.Designer || '', MAX_TEXTO_MODELO), licenca: curto(md.License || '', MAX_TEXTO_MODELO),
        origem: curto(md.Origin || '', MAX_TEXTO_MODELO), aviso: OTM_MSG.avisoLicenca },
      impressora: {
        nome: curto(texto(c.printer_settings_id)), modelo: curto(texto(c.printer_model)), maquina: info.maquina, rotulo: rotuloDe(info.maquina),
        bico: texto(c.nozzle_diameter), mesa, usuario: !!(ig && ig[n + 1]), pai: ig ? curto(ig[n + 1]) : '', ajustesAutor: [...dif[n + 1]].sort(),
      },
      processo: {
        nome: curto(texto(c.print_settings_id)), pai: ig ? curto(ig[0]) : '', usuario: !!(ig && ig[0]), ajustesAutor: [...dif[0]].sort(),
        camada: texto(c.layer_height), primeiraCamada: texto(c.initial_layer_print_height), paredes: texto(c.wall_loops), preenchimento: texto(c.sparse_infill_density),
        padrao: texto(c.sparse_infill_pattern), camadasCima: texto(c.top_shell_layers), camadasBaixo: texto(c.bottom_shell_layers),
        zhop: texto(c.z_hop), zhopTipo: texto(c.z_hop_types), desvioParedes: texto(c.reduce_crossing_wall), modoVaso: modoVasoDe(c, info.configModelo),
      },
      materiais: lista('filament_settings_id').map((nome, i) => ({
        posicao: i + 1, nome: curto(String(nome)), tipo: texto(lista('filament_type')[i]), cor: texto(lista('filament_colour')[i]), id: texto(lista('filament_ids')[i]),
        usado: !!info.usadas[i], pai: ig ? ig[i + 1] : '', ajustes: [...dif[i + 1]].sort(),
        zhop: lista('filament_z_hop')[i] != null && String(lista('filament_z_hop')[i]) !== 'nil' && String(lista('filament_z_hop')[i]) !== '' ? { valor: String(lista('filament_z_hop')[i]), tipo: texto(lista('filament_z_hop_types')[i]) } : null,
      })),
      nPlacas: a.nPlacas,
      placas: (a.configModelo ? a.configModelo.placas : [{ id: 1, nome: '', metadados: {} }]).map(p => {
        const its = a.itens.filter(it => it.placa === p.id);
        return { indice: p.id, nome: p.nome || '', pecas: its.length, nomes: [...new Set(its.map(it => it.nome || ''))], mesa: p.metadados.bed_type || '' };
      }),
      objetos, pecas, totalPecas: pecas.length, foraDasPlacas: pecas.filter(p => !p.placa).length,
      medidas: { maior, mesa },
      ajustesPorObjeto: info.objetos.filter(o => Object.keys(o.ajustes).length).map(o => ({ id: o.id, nome: o.nome, ajustes: Object.assign({}, o.ajustes) })),
      partes: [].concat(...info.objetos.map(o => o.partes.filter(p => p.subtipo !== 'normal_part' || Object.keys(p.ajustes).length)
        .map(p => ({ objeto: o.id, nomeObjeto: o.nome, id: p.id, nome: p.nome, subtipo: p.subtipo, ajustes: Object.assign({}, p.ajustes) })))),
      faixasAltura: info.faixas.map(f => ({ objeto: f.id, nome: f.nome, min: f.min, max: f.max, ajustes: Object.assign({}, f.ajustes) })),
      camadaVariavel: info.camadaVariavel.map(v => ({ objeto: v.id, nome: v.nome, primeira: v.primeira, pontos: v.pontos })),
      fuzzy: { global: texto(c.fuzzy_skin) || 'none', objetos: fuzzyObjetos, pintado: info.pinturas ? info.pinturas.fuzzy : null },
      pinturas: info.pinturas ? Object.assign({}, info.pinturas) : null,
      zhopFilamento: lista('filament_z_hop').map((v, i) => ({ posicao: i + 1, valor: String(v), tipo: texto(lista('filament_z_hop_types')[i]) }))
        .filter(x => x.valor !== 'nil' && x.valor !== '' && info.usadas[x.posicao - 1]),
      suporte: { ligado: suporteLigado(c, info.configModelo), tipo: texto(c.support_type), estilo: texto(c.support_style), global: texto(c.enable_support) === '1' },
      torre: { ligada: texto(c.enable_prime_tower) === '1', x: lista('wipe_tower_x').slice(), y: lista('wipe_tower_y').slice() },
      mesaProjeto: texto(c.curr_bed_type), brim: { tipo: texto(c.brim_type), largura: texto(c.brim_width) },
    };
  }

  /* ======================================================================================================
     Torre de purga contra as peças e desenho da mesa (com as posições planejadas da parte 1)
     ====================================================================================================== */
  /* O contorno (pontos [x, y] no mundo) depois do movimento planejado (giro em Z em torno de piv e deslocamento). */
  function contornoMovido(pts, mov) {
    if (!mov) return pts;
    const co = mov.th ? Math.cos(mov.th) : 1, si = mov.th ? Math.sin(mov.th) : 0;
    return pts.map(p => { const dx = p[0] - mov.piv.x, dy = p[1] - mov.piv.y; return [mov.piv.x + co * dx - si * dy + mov.dx, mov.piv.y + si * dx + co * dy + mov.dy]; });
  }
  /* Distância entre dois segmentos (0 quando se cruzam). */
  function distPontoSeg(p, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2)) : 0;
    const x = a[0] + t * vx - p[0], y = a[1] + t * vy - p[1];
    return Math.sqrt(x * x + y * y);
  }
  function distSegSeg(a, b, c, d) {
    const cruz = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    const d1 = cruz(c, d, a), d2 = cruz(c, d, b), d3 = cruz(a, b, c), d4 = cruz(a, b, d);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
    return Math.min(distPontoSeg(a, c, d), distPontoSeg(b, c, d), distPontoSeg(c, a, b), distPontoSeg(d, a, b));
  }
  function dentroConvexo(q, pts) {
    let pos = false, neg = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const cr = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
      if (cr > 1e-12) pos = true; else if (cr < -1e-12) neg = true;
      if (pos && neg) return false;
    }
    return true;
  }
  /* Distância entre o retângulo R ({ x0, y0, x1, y1 }) e o contorno convexo pts (0 quando se tocam). */
  function distRetContorno(R, pts) {
    if (!pts.length) return Infinity;
    for (const p of pts) if (p[0] >= R.x0 && p[0] <= R.x1 && p[1] >= R.y0 && p[1] <= R.y1) return 0;
    const cantos = [[R.x0, R.y0], [R.x1, R.y0], [R.x1, R.y1], [R.x0, R.y1]];
    if (pts.length >= 3) for (const q of cantos) if (dentroConvexo(q, pts)) return 0;
    let d = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      for (let j = 0; j < 4; j++) {
        d = Math.min(d, distSegSeg(a, b, cantos[j], cantos[(j + 1) % 4]));
        if (d === 0) return 0;
      }
    }
    return d;
  }
  /* As peças de uma placa como obstáculos da torre: contorno na posição dada (movimentos = o plano da cópia; null = onde o
     autor pôs), em coordenadas da mesa (a placa começa na origem dela), com a folga obrigatória (brim/saia) da peça +
     FOLGA_TORRE. */
  function obstaculosDaPlaca(a, movimentos, placa, n, mesa, folgas) {
    const o = otmOrigemPlaca(placa - 1, n, mesa) || { x: 0, y: 0 }, r = [];
    a.itens.forEach((it, k) => {
      if (it.placa !== placa || !it.contorno || !it.contorno.length) return;
      const pts = contornoMovido(it.contorno, movimentos ? movimentos[k] : null).map(p => [p[0] - o.x, p[1] - o.y]);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
      r.push({ indice: k + 1, nome: it.nome || '', pts, x0, x1, y0, y1, d: (folgas && folgas[k] ? folgas[k].obrigatoria : 0) + FOLGA_TORRE });
    });
    return r;
  }
  /* A torre (canto em x, y; lado w; brim b) contra as peças: folga = a menor distância até o contorno de uma peça menos a
     folga dela (negativa = encosta, pela estimativa da torre); sobre = a área em que a torre entra nas caixas das peças
     com a folga (mede o quanto encosta); peca = a mais perto. */
  function avaliarTorre(x, y, w, b, obst) {
    const R = { x0: x - b, y0: y - b, x1: x + w + b, y1: y + w + b };
    let folga = Infinity, sobre = 0, peca = null;
    for (const o of obst) {
      const ix = Math.min(R.x1, o.x1 + o.d) - Math.max(R.x0, o.x0 - o.d), iy = Math.min(R.y1, o.y1 + o.d) - Math.max(R.y0, o.y0 - o.d);
      if (ix > 0 && iy > 0) sobre += ix * iy;
      const dx = Math.max(o.x0 - R.x1, 0, R.x0 - o.x1), dy = Math.max(o.y0 - R.y1, 0, R.y0 - o.y1);
      if (Math.sqrt(dx * dx + dy * dy) - o.d >= folga) continue;   // a caixa já está mais longe que a peça mais perto
      const f = distRetContorno(R, o.pts) - o.d;
      if (f < folga) { folga = f; peca = o; }
    }
    return { folga, sobre, peca };
  }
  /* A posição da torre na cópia é pior que a do arquivo? Só quando encosta (pela estimativa) e encosta mais que no
     original: a profundidade estimada (igual à largura) é maior que a de verdade, e o que o autor arrumou o Bambu Studio já
     aceitava. */
  const torrePior = (c, o) => c.folga < 0 && (c.sobre > o.sobre + 1 || c.folga < o.folga - 0.5);
  /* O lugar mais perto de (xp, yp), dentro da mesa com a margem de 15 mm (grade de PASSO_TORRE mm): livre das peças pela
     estimativa ou, sem isso, não pior que a posição do arquivo (original). null quando não há nenhum. */
  function lugarParaTorre(xp, yp, w, b, mesaD, obst, original) {
    const x0 = (mesaD.x0 || 0) + MARGEM_TORRE, x1 = (mesaD.x0 || 0) + mesaD.largura - MARGEM_TORRE - w;
    const y0 = (mesaD.y0 || 0) + MARGEM_TORRE, y1 = (mesaD.y0 || 0) + mesaD.profundidade - MARGEM_TORRE - w;
    if (x1 < x0 - 1e-9 || y1 < y0 - 1e-9) return null;
    const xs = [], ys = [];
    for (let x = x0; x <= x1 + 1e-9; x += PASSO_TORRE) xs.push(x);
    if (Math.abs(xs[xs.length - 1] - x1) > 1e-9) xs.push(x1);
    for (let y = y0; y <= y1 + 1e-9; y += PASSO_TORRE) ys.push(y);
    if (Math.abs(ys[ys.length - 1] - y1) > 1e-9) ys.push(y1);
    const cand = [[Math.min(Math.max(xp, x0), x1), Math.min(Math.max(yp, y0), y1)]];
    for (const x of xs) for (const y of ys) cand.push([x, y]);
    const dist = p => (p[0] - xp) * (p[0] - xp) + (p[1] - yp) * (p[1] - yp);
    cand.sort((p, q) => dist(p) - dist(q));
    let reserva = null;
    for (const p of cand) {
      const av = avaliarTorre(p[0], p[1], w, b, obst);
      if (av.folga >= 0) { reserva = p; break; }
      if (!reserva && !torrePior(av, original)) reserva = p;
    }
    return reserva ? { x: Math.round(reserva[0] * 1000) / 1000, y: Math.round(reserva[1] * 1000) / 1000 } : null;
  }
  /* Confere cada torre de purga da cópia contra as peças da placa na posição planejada. Só olha onde algo mudou (a torre
     trazida para dentro, ou as peças da placa movidas para a mesa nova), e só mexe quando a torre fica sobre uma peça e
     pior que no arquivo (o que o autor arrumou o Bambu Studio já aceitava): então vai para o lugar livre mais perto; sem
     lugar, risco e a cópia nunca sai sem pendência. A torre só é impressa com o recurso ligado e mais de um filamento
     (a regra do risco torreConferir). */
  function ajustarTorres(plano, info, posicoes, mesaD, folgas, destino) {
    const c = plano.config, a = info.analise;
    if (!c || !plano.torres.length || !posicoes || !Array.isArray(posicoes.placas) || !a.mesa) return;
    if (!/^(1|true)$/i.test(texto(c.enable_prime_tower)) || info.usadas.filter(Boolean).length <= 1) return;
    const n = a.nPlacas > 0 ? a.nPlacas : 1, w = larguraTorre(c), b = brimTorre(c);
    for (const t of plano.torres) {
      const placa = posicoes.placas.find(p => p.indice === t.placa);
      if (!t.fora && !(placa && placa.mudou)) continue;
      const x = numero(c.wipe_tower_x[t.i]), y = numero(c.wipe_tower_y[t.i]);
      const obst = obstaculosDaPlaca(a, posicoes.movimentos, t.placa, n, mesaD, folgas);
      if (!obst.length) continue;
      const agora = avaliarTorre(x, y, w, b, obst);
      const original = avaliarTorre(numero(info.config.wipe_tower_x[t.i]), numero(info.config.wipe_tower_y[t.i]), w, b, obstaculosDaPlaca(a, null, t.placa, n, a.mesa, folgas));
      if (!torrePior(agora, original)) continue;
      const lugar = lugarParaTorre(x, y, w, b, mesaD, obst, original);
      if (!lugar) {
        const p = agora.peca || obst[0];
        plano.riscos.push(OTM_MSG.torreSemLugar(t.placa, p.nome || 'peça ' + p.indice));
        plano.naoPronta = true;
        continue;
      }
      c.wipe_tower_x[t.i] = otmNumeroTexto(lugar.x);
      c.wipe_tower_y[t.i] = otmNumeroTexto(lugar.y);
      const depois = valorBR(c.wipe_tower_x[t.i]) + '; ' + valorBR(c.wipe_tower_y[t.i]);
      const novo = t.fora ? OTM_MSG.torreLivre(t.placa, t.antes, depois) : OTM_MSG.torreAfastada(t.placa, t.antes, depois, MAQ[destino].rotulo);
      const linha = plano.mudou.find(m => m.chave === 'wipe_tower' && m.placa === t.placa);
      if (linha) Object.assign(linha, { depois, texto: novo }); else plano.mudou.push({ chave: 'wipe_tower', placa: t.placa, antes: t.antes, depois, texto: novo });
    }
  }
  /* Desenho da mesa (plano passo 3: a mesa com a folga obrigatória e o aviso da folga do suporte), em números, para a
     página não precisar rodar o motor de novo: a mesa, cada placa com a torre de purga (canto, largura e profundidade
     estimada, brim) e cada peça com a caixa e o contorno convexo em XY (até MAX_PONTOS_PECA pontos; MAX_PONTOS_DESENHO no
     total) em coordenadas da mesa (x de mesa.x0 a mesa.x0 + largura em cada placa; a peça fora de todas as placas fica em
     coordenadas da placa 1, com placa 0), e as folgas obrigatória e do suporte em mm. posicoes = o plano da cópia (null
     na análise: as posições do arquivo). */
  function montarDesenho(info, config, posicoes, mesaD) {
    const a = info.analise, mesa = mesaD || a.mesa;
    if (!mesa || !Array.isArray(a.itens)) return null;
    const n = a.nPlacas > 0 ? a.nPlacas : 1;
    const f = otmFolgasDoProjeto(config, a.configModelo, a.itens), fol = f.ok ? f.porItem : [];
    const porPeca = Math.max(4, Math.min(MAX_PONTOS_PECA, Math.floor(MAX_PONTOS_DESENHO / Math.max(1, a.itens.length))));
    const r2 = v => Math.round(v * 100) / 100;
    const pecas = a.itens.map((it, k) => {
      const o = it.placa ? otmOrigemPlaca(it.placa - 1, n, mesa) || { x: 0, y: 0 } : { x: 0, y: 0 };
      const mov = posicoes && Array.isArray(posicoes.movimentos) ? posicoes.movimentos[k] : null;
      let pts = it.contorno && it.contorno.length ? contornoMovido(it.contorno, mov) : [];
      if (!pts.length && it.caixa) pts = contornoMovido([[it.caixa.min[0], it.caixa.min[1]], [it.caixa.max[0], it.caixa.min[1]], [it.caixa.max[0], it.caixa.max[1]], [it.caixa.min[0], it.caixa.max[1]]], mov);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
      const passo = pts.length > porPeca ? pts.length / porPeca : 1, red = [];
      for (let j = 0; j < pts.length && red.length < porPeca; j++) { const p = pts[Math.floor(j * passo)]; if (!p) break; red.push([r2(p[0] - o.x), r2(p[1] - o.y)]); }
      return {
        indice: k + 1, objeto: it.objectid, placa: it.placa, imprimivel: it.printable !== false,
        caixa: pts.length ? [r2(x0 - o.x), r2(y0 - o.y), r2(x1 - o.x), r2(y1 - o.y)] : null, altura: it.caixa ? r2(it.caixa.max[2] - it.caixa.min[2]) : null,
        contorno: red, folga: fol[k] ? r2(fol[k].obrigatoria) : 0, folgaSuporte: fol[k] ? r2(fol[k].suporte) : 0,
      };
    });
    const ligada = /^(1|true)$/i.test(texto(config.enable_prime_tower)), necessaria = ligada && info.usadas.filter(Boolean).length > 1;
    const w = larguraTorre(config), b = brimTorre(config) - 0.5;
    const placas = [];
    for (let i = 0; i < n; i++) {
      const xs = config.wipe_tower_x, ys = config.wipe_tower_y;
      const tx = Array.isArray(xs) ? numero(xs[i]) : NaN, ty = Array.isArray(ys) ? numero(ys[i]) : NaN;
      placas.push({
        indice: i + 1, pecas: pecas.filter(p => p.placa === i + 1).map(p => p.indice),
        torre: isFinite(tx) && isFinite(ty) ? { x: r2(tx), y: r2(ty), largura: r2(w), profundidade: r2(w), brim: r2(b), estimada: true, ligada, necessaria } : null,
      });
    }
    return { unidade: 'mm', mesa: { x0: mesa.x0 || 0, y0: mesa.y0 || 0, largura: mesa.largura, profundidade: mesa.profundidade, altura: mesa.altura }, nPlacas: n, placas, pecas };
  }

  /* ======================================================================================================
     Nomes de saída (critica.decididoPorNos 28) e SHA-256 do original (35)
     ====================================================================================================== */
  const PROIBIDO_NOME = /[\x00-\x1f\x7f<>:"/\\|?*]+/g;
  // caracteres de formato (direção do texto como U+202E, junções de largura zero etc.): o navegador troca por "_" ao
  // baixar, e o nome mostrado ficaria diferente do baixado (decididoPorNos 28)
  const FORMATO_NOME = /\p{Cf}+/gu;
  // só o fim que o próprio motor põe (de uma cópia anterior, com o contador de mesma hora) sai do nome base; marcas de
  // máquina escritas pelo dono ("Tampa A1 mini") são parte do nome do produto e ficam (dois produtos nunca colidem)
  const RE_SUFIXO_COPIA = /-(A1|A1mini)-0\.4-(otimizado|referencia)-\d{8}-\d{4}(-\d{1,3})?$/i;
  /* tira metades de pares UTF-16 soltas (o navegador grava U+FFFD no lugar) */
  function semMetades(s) {
    let r = '';
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) { const d = s.charCodeAt(i + 1); if (d >= 0xDC00 && d <= 0xDFFF) { r += s[i] + s[i + 1]; i++; } continue; }
      if (c >= 0xDC00 && c <= 0xDFFF) continue;
      r += s[i];
    }
    return r;
  }
  function nomeBase(nome) {
    let s = semMetades(String(nome == null ? '' : nome)).replace(/^.*[\\/]/, '').replace(/\.gcode\.3mf$/i, '').replace(/\.3mf$/i, '');
    s = s.replace(FORMATO_NOME, '').replace(PROIBIDO_NOME, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
    for (let i = 0; i < 4; i++) {
      const t = s.replace(RE_SUFIXO_COPIA, '').trim();
      if (t === s || !t) break;
      s = t;
    }
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += '_';
    // até 100 caracteres, cortado por caractere (sem partir emoji em duas metades)
    if (s.length > 100) { const cps = Array.from(s); if (cps.length > 100) s = cps.slice(0, 100).join('').trim().replace(/[. ]+$/, ''); }
    return s || 'projeto';
  }
  /* Data de qualquer origem (o Date que chega por postMessage ou de outro contexto não passa no instanceof) */
  const eData = q => Object.prototype.toString.call(q) === '[object Date]' && isFinite(q.getTime());
  function dataNome(quando) {
    const d = eData(quando) ? new Date(quando.getTime()) : quando != null && quando !== '' && isFinite(new Date(quando).getTime()) ? new Date(quando) : new Date();
    const p2 = v => (v < 10 ? '0' : '') + v;
    return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes());
  }
  function nomeSaida(nome, maquina, quando, opcoes) {
    const M = MAQ[maquina] || MAQ.A1;
    const base = nomeBase(nome) + '-' + M.arquivo + '-0.4-' + (opcoes && opcoes.referencia ? 'referencia' : 'otimizado') + '-' + dataNome(quando);
    // a cópia nunca tem o nome do arquivo que entrou (uma cópia otimizada de novo no mesmo minuto ganha -2; PDF p.1:
    // cópia com nome novo, nunca sobrescreva)
    const entrada = String(nome == null ? '' : nome).replace(/^.*[\\/]/, '').toLowerCase();
    let r = base + '.3mf';
    for (let k = 2; r.toLowerCase() === entrada && k < 1000; k++) r = base + '-' + k + '.3mf';
    return r;
  }
  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function sha256Novo() { return { h: new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), b: new Uint8Array(64), n: 0, total: 0, w: new Uint32Array(64) }; }
  function sha256Bloco(s, p, o) {
    const w = s.w, h = s.h;
    for (let i = 0; i < 16; i++) w[i] = (p[o + 4 * i] << 24) | (p[o + 4 * i + 1] << 16) | (p[o + 4 * i + 2] << 8) | p[o + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3), s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)), ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)), maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }
  function sha256Atualizar(s, p) {
    let i = 0;
    s.total += p.length;
    if (s.n) {
      const k = Math.min(64 - s.n, p.length);
      s.b.set(p.subarray(0, k), s.n);
      s.n += k;
      i = k;
      if (s.n === 64) { sha256Bloco(s, s.b, 0); s.n = 0; }
    }
    for (; i + 64 <= p.length; i += 64) sha256Bloco(s, p, i);
    if (i < p.length) { s.b.set(p.subarray(i), 0); s.n = p.length - i; }
  }
  function sha256Fim(s) {
    const bits = s.total * 8, b = s.b;
    b[s.n++] = 0x80;
    if (s.n > 56) { b.fill(0, s.n); sha256Bloco(s, b, 0); s.n = 0; }
    b.fill(0, s.n, 56);
    const alto = Math.floor(bits / 4294967296), baixo = bits >>> 0;
    b[56] = alto >>> 24; b[57] = (alto >>> 16) & 255; b[58] = (alto >>> 8) & 255; b[59] = alto & 255;
    b[60] = baixo >>> 24; b[61] = (baixo >>> 16) & 255; b[62] = (baixo >>> 8) & 255; b[63] = baixo & 255;
    sha256Bloco(s, b, 0);
    let r = '';
    for (let i = 0; i < 8; i++) r += (s.h[i] >>> 0).toString(16).padStart(8, '0');
    return r;
  }
  async function sha256Blob(blob) {
    const s = sha256Novo(), passo = 4 * 1024 * 1024;
    for (let o = 0; o < blob.size; o += passo) {
      const parte = blob.slice(o, Math.min(blob.size, o + passo));
      sha256Atualizar(s, new Uint8Array(await parte.arrayBuffer()));
    }
    return sha256Fim(s);
  }

  /* ======================================================================================================
     Entrada, cache da análise, análise, cópias e conferência
     ====================================================================================================== */
  function paraBlob(x) {
    if (x && typeof x.slice === 'function' && typeof x.size === 'number' && typeof x.arrayBuffer === 'function') return x;
    if (x instanceof ArrayBuffer || (x != null && ArrayBuffer.isView(x))) return new Blob([x]);
    throw falha(OTM_MSG.semArquivo);
  }
  const CACHE = new WeakMap();
  function chaveCache(x) { return x !== null && (typeof x === 'object' || typeof x === 'function') ? x : null; }

  /* O resultado de cada chamada: o que depende da hora (nomes) e dos perfis ensinados (avisos) é refeito sempre. */
  function resultadoDe(guardado, opcoes) {
    const b = guardado.base;
    if (b.tipo === 'fatiado') return { resultado: Object.assign({}, b, { avisos: b.avisos.slice() }), info: null };
    const avisos = b.avisos.slice(), E = normalizarEnsinados(opcoes.ensinados), versao = guardado.info.versao;
    avisos.push(...E.avisos);
    for (const m of MAQUINAS) if (E[m] && compararVersao(versao, E[m].versao) > 0) avisos.push(OTM_MSG.ensineDeNovo(MAQ[m].rotulo, versao, E[m].versao));
    const nomesSaida = { A1: nomeSaida(b.nome, 'A1', opcoes.quando), A1mini: nomeSaida(b.nome, 'A1mini', opcoes.quando) };
    return { resultado: limitarMensagens(Object.assign({}, b, { nomes: nomesSaida, avisos, ofertas: b.ofertas.slice() })), info: guardado.info };
  }

  async function analisar(entrada, opcoes) {
    opcoes = opcoes || {};
    const blob = paraBlob(entrada), chave = chaveCache(entrada), celular = !!opcoes.celular;
    const guardado = chave && CACHE.get(chave);
    if (guardado && guardado.celular === celular) return resultadoDe(guardado, opcoes);
    chamar(opcoes.aoProgresso, 'lendo', 0.02);
    const nome = String(opcoes.nome || (entrada && entrada.name) || '');
    const a = await otmAnalisarPacote(blob, { nome, celular, pedaco: opcoes.pedaco });
    if (!a.ok) throw repassar(a);
    chamar(opcoes.aoProgresso, 'conferindo', 0.4);
    const sha256 = await sha256Blob(blob);
    if (a.tipo === 'fatiado') {
      const g = { celular, info: null, base: { ok: true, tipo: 'fatiado', mensagem: a.mensagem, nome: a.nome, tamanho: a.tamanho, sha256, gcodes: a.gcodes, avisos: a.avisos.slice() } };
      if (chave) CACHE.set(chave, g);
      return resultadoDe(g, opcoes);
    }
    const info = await montarInfo(a, opcoes);
    const maq = info.maquinaInfo;
    const avisos = a.avisos.concat(info.avisos);
    const cartao = montarCartao(info, sha256);
    const ofertas = [];
    for (const o of info.objetos) {
      const proprias = Object.keys(o.ajustes).filter(k => RECEITA_PROCESSO.includes(k));
      if (proprias.length) ofertas.push({ id: 'aplicarEmObjetos', objeto: o.id, texto: OTM_MSG.ofertaObjeto(o.nome || 'objeto ' + o.id, proprias) });
    }
    const primeira = numero(texto(info.config.initial_layer_print_height));
    if (info.camadaVariavel.some(v => Math.abs(v.primeira - 0.2) > 1e-6) && isFinite(primeira)) ofertas.push({ id: 'manterPrimeiraCamada', texto: OTM_MSG.ofertaPrimeiraCamada(texto(info.config.initial_layer_print_height)) });
    const base = {
      ok: true, tipo: a.tipo, nome: a.nome, tamanho: a.tamanho, sha256, maquina: maq.maquina, suportada: maq.suportada,
      motivo: maq.suportada ? '' : OTM_MSG.outraImpressora(maq.modelo, maq.bico), cartao, avisos, ofertas,
      desenho: montarDesenho(info, info.config, null, null),
    };
    info.sha256 = sha256;
    const g = { celular, info, base };
    if (chave) CACHE.set(chave, g);
    chamar(opcoes.aoProgresso, 'analisado', 0.5);
    return resultadoDe(g, opcoes);
  }

  /* A cópia lida de volta (sem o contorno: só caixa, pontos e placa). posicoes = o plano das placas (null quando o
     arquivo não trazia a mesa). */
  async function conferirCopia(bytes, info, plano, texto, celular, posicoes) {
    const r = await otmAnalisarPacote(new Blob([bytes]), { nome: 'copia.3mf', celular, contorno: false });
    if (!r.ok) return r.erro;
    if (r.tipo !== 'projeto') return 'tipo';
    if (r.projeto.texto !== texto) return 'configuração';
    const a = info.analise;
    if (r.itens.length !== a.itens.length || r.vertices !== a.vertices) return 'peças';
    for (let k = 0; k < a.itens.length; k++) {
      const x = a.itens[k], y = r.itens[k];
      if (!x.tamanho !== !y.tamanho || (x.tamanho && Math.abs(x.tamanho[2] - y.tamanho[2]) > 1e-6 * Math.max(1, x.tamanho[2]))) return 'medidas';
      if (x.pontos !== y.pontos) return 'malha';
    }
    // A placa de cada peça (o Bambu Studio decide pela posição; PDF p.3: confira a quantidade de peças de cada placa).
    // Só pode mudar numa placa que não cabe, que já sai marcada "não cabe como está".
    if (posicoes && Array.isArray(posicoes.placas)) {
      const naoCabe = new Set(posicoes.placas.filter(p => !p.cabe).map(p => p.indice));
      for (let k = 0; k < a.itens.length; k++) if (a.itens[k].placa !== r.itens[k].placa && !naoCabe.has(a.itens[k].placa)) return 'placa das peças';
    }
    return '';
  }

  /* A cópia que não saiu não diz "estrutura conferida" nem promete benefício (PDF p.3: diferencie as etapas). */
  function semArquivo(copia, validacao) {
    return limitarMensagens(Object.assign(copia, { bytes: null, tamanho: 0, semPendencia: false, beneficio: '', validacao, desenho: null, receita: null,
      escada: { estrutura: false, aberto: false, fatiado: false, impresso: false } }));
  }
  /* O que a cópia gravou das chaves da receita, do suporte e do modo vaso (copia.receita): a página guarda no resumo do produto e
     passa para otmLerFatiado conferir se o fatiado ficou igual (planoCorrigido passo 4: "confere se a receita ficou"). */
  const CHAVES_RECEITA_COPIA = RECEITA_PROCESSO.concat(RECEITA_IMPRESSORA, ['enable_support', 'support_type', 'support_style'], SUPORTE_CAMPOS.map(x => x[1]), ['spiral_mode']);
  function receitaDe(c) {
    const r = {};
    for (const k of CHAVES_RECEITA_COPIA) if (tem(c, k) && eTextoOuLista(c[k])) r[k] = clonarValor(c[k]);
    return r;
  }
  async function gerarCopia(info, destino, E, regras, escolhas) {
    const M = MAQ[destino];
    const copia = {
      maquina: destino, rotulo: OTM_MSG.rotuloCopia(M.rotulo), nome: nomeSaida(info.nome, destino, escolhas.quando, { referencia: !!escolhas.referencia }),
      estado: 'erro', semPendencia: false, bytes: null, tamanho: 0, mudou: [], riscos: [], avisos: [], perguntas: [], ofertas: [],
      cabe: null, giro: 0, placas: [], motivo: '', erro: '', beneficio: '', validacao: '', desenho: null, receita: null,
      escada: { estrutura: false, aberto: false, fatiado: false, impresso: false }, impressora: null,
    };
    if (Array.isArray(escolhas.maquinas) && !escolhas.maquinas.includes(destino)) {
      copia.estado = 'semCopia'; copia.motivo = OTM_MSG.semCopiaPedido(M.rotulo);
      return semArquivo(copia, OTM_MSG.validacaoNaoGerada);
    }
    try {
      return await montarCopia(copia, info, destino, E, regras, escolhas);
    } catch (e) {
      // um problema numa cópia não derruba a outra (critica.decididoPorNos 24: sempre as duas)
      return semArquivo(Object.assign(copia, { estado: 'erro', erro: erroDe(e).erro }), OTM_MSG.validacaoErro);
    }
  }
  async function montarCopia(copia, info, destino, E, regras, escolhas) {
    const M = MAQ[destino];
    const plano = montarConfig(info, destino, E, regras, escolhas);
    Object.assign(copia, { mudou: plano.mudou, riscos: plano.riscos, avisos: plano.avisos, perguntas: plano.perguntas, ofertas: plano.ofertas, impressora: plano.impressora });
    if (plano.estado !== 'ok') { copia.estado = plano.estado; copia.motivo = plano.motivo; return semArquivo(copia, OTM_MSG.validacaoNaoGerada); }
    const zip = info.analise.zip, ePS = zip.mapa.get('metadata/project_settings.config'), eMS = zip.mapa.get('metadata/model_settings.config');
    const edicoes = {};
    if (plano.edicoesModelo.length && eMS) edicoes[eMS.nome] = bin => aplicarEdicoesModelo(bin, plano.edicoesModelo);
    const mesa = otmMesaDoProjeto(plano.config);
    const mesaDestino = mesa.ok ? mesa.mesa : { x0: 0, y0: 0, largura: M.mesa, profundidade: M.mesa, altura: M.mesa };
    const folgas = otmFolgasDoProjeto(plano.config, info.analise.configModelo, info.analise.itens);
    const opcoesPosicao = { mesaDestino, folgas: folgas.ok ? folgas.porItem : undefined, passoGiro: escolhas.girar === false ? 1000 : escolhas.passoGiro };
    // as posições antes de gravar: a torre de purga é conferida contra as peças onde elas vão ficar (e o plano vale
    // como está para a cópia, sem planejar de novo)
    let posicoes = null;
    if (info.analise.mesa) {
      const p = otmPlanejarPosicoes(info.analise, opcoesPosicao);
      if (p.ok) { posicoes = p; ajustarTorres(plano, info, p, mesaDestino, opcoesPosicao.folgas, destino); }
    }
    const texto = gravarProjeto(plano.config, info.quebra);
    const r = await otmGerarCopia(info.analise, Object.assign({}, opcoesPosicao, { posicoes,
      trocas: { [ePS ? ePS.nome : 'Metadata/project_settings.config']: { texto } }, edicoes }));
    if (!r.ok) { copia.estado = 'erro'; copia.erro = r.erro; return semArquivo(copia, OTM_MSG.validacaoErro); }
    copia.avisos = copia.avisos.concat(r.avisos);
    const placas = r.posicoes ? r.posicoes.placas : [];
    copia.placas = placas.map(p => ({ indice: p.indice, pecas: p.itens.length, modo: p.modo, angulo: p.angulo, cabe: p.cabe, motivo: p.motivo, folga: p.folga, folgaSuporte: p.folgaSuporte }));
    copia.cabe = r.posicoes ? placas.every(p => p.cabe) : null;
    copia.giro = placas.reduce((g, p) => (Math.abs(p.angulo) > Math.abs(g) ? p.angulo : g), 0);
    const bytes = new Uint8Array(await r.blob.arrayBuffer());
    if (escolhas.conferir !== false) {
      const falhou = await conferirCopia(bytes, info, plano, texto, !!escolhas.celular, r.posicoes);
      if (falhou) { copia.estado = 'erro'; copia.erro = OTM_MSG.conferenciaFalhou(falhou); return semArquivo(copia, OTM_MSG.validacaoErro); }
    }
    copia.bytes = bytes;
    copia.tamanho = bytes.length;
    copia.escada.estrutura = true;
    if (copia.cabe === false) { copia.estado = 'naoCabe'; copia.riscos.unshift(OTM_MSG.naoCabeComoEsta); }
    else { copia.estado = 'gerada'; if (copia.cabe === null) copia.riscos.unshift(OTM_MSG.posicaoNaoConferida); }
    // semPendencia: cabe na mesa, sem pergunta e sem risco que impeça. NÃO quer dizer "pronta para imprimir": isso só depois
    // de abrir e fatiar no Bambu Studio (a escada e o texto da validação dizem)
    copia.semPendencia = copia.cabe === true && !copia.perguntas.length && !plano.naoPronta;
    copia.validacao = OTM_MSG.validacao;
    copia.receita = receitaDe(plano.config);
    copia.beneficio = escolhas.referencia ? '' : plano.beneficio;
    copia.desenho = montarDesenho(info, plano.config, r.posicoes, r.posicoes ? mesaDestino : null);
    return limitarMensagens(copia);
  }

  async function gerar(entrada, escolhas, ensinados, regras) {
    escolhas = escolhas && typeof escolhas === 'object' ? escolhas : {};
    const { resultado, info } = await analisar(entrada, { nome: escolhas.nome, celular: escolhas.celular, aoProgresso: escolhas.aoProgresso, quando: escolhas.quando, ensinados });
    if (resultado.tipo === 'fatiado') throw falha(OTM_MSG.fatiado, 'fatiado');
    if (!resultado.suportada) throw falha(resultado.motivo, 'impressora');
    const E = normalizarEnsinados(ensinados), R = normalizarRegras(regras);
    const copias = [];
    for (const destino of MAQUINAS) {
      chamar(escolhas.aoProgresso, 'copia' + destino, destino === 'A1' ? 0.6 : 0.8);
      copias.push(await gerarCopia(info, destino, E, R.regras, escolhas));
    }
    chamar(escolhas.aoProgresso, 'pronto', 1);
    return {
      ok: true, original: { nome: resultado.nome, sha256: resultado.sha256, tipo: resultado.tipo, maquina: resultado.maquina, versao: info.versao },
      copias, avisos: E.avisos.concat(R.avisos),
    };
  }

  /* ======================================================================================================
     Ensinar a máquina (critica.decididoPorNos 3 e 4)
     ====================================================================================================== */
  async function ensinar(entrada, opcoes) {
    opcoes = opcoes || {};
    const blob = paraBlob(entrada), nome = String(opcoes.nome || (entrada && entrada.name) || '');
    const a = await otmAnalisarPacote(blob, { nome, celular: !!opcoes.celular });
    if (!a.ok) throw repassar(a);
    if (a.tipo === 'fatiado') throw falha(OTM_MSG.ensinarFatiado);
    if (!a.projeto || !a.projeto.config) throw falha(OTM_MSG.semConfig);
    const c = lerProjeto(a.projeto.texto).config;
    const nomeImp = texto(c.printer_settings_id), maquina = nomeImp === MAQ.A1.impressora ? 'A1' : nomeImp === MAQ.A1mini.impressora ? 'A1mini' : '';
    if (!maquina) throw falha(OTM_MSG.ensinarNaoOficial(nomeImp));
    const M = MAQ[maquina];
    if (texto(c.printer_model) !== M.modelo) throw falha(OTM_MSG.ensinarModelo(nomeImp, texto(c.printer_model)));
    const mesa = otmMesaDoProjeto(c);
    if (!mesa.ok || Math.abs(mesa.mesa.largura - M.mesa) > 1e-6 || Math.abs(mesa.mesa.profundidade - M.mesa) > 1e-6 || Math.abs(mesa.mesa.altura - M.mesa) > 1e-6) {
      throw falha(OTM_MSG.ensinarMesa(M.rotulo, mesa.ok ? mesa.mesa.largura : '?', mesa.ok ? mesa.mesa.profundidade : '?', mesa.ok ? mesa.mesa.altura : '?'));
    }
    if (Math.abs(numero(texto(c.nozzle_diameter)) - 0.4) > 1e-6 || (tem(c, 'printer_variant') && Math.abs(numero(c.printer_variant) - 0.4) > 1e-6)) throw falha(OTM_MSG.ensinarBico(texto(c.nozzle_diameter)));
    const n = Array.isArray(c.filament_settings_id) ? c.filament_settings_id.length : 0;
    if (!n || !texto(c.filament_settings_id[0])) throw falha(OTM_MSG.ensinarSemFilamento);
    const dif = posicoesDe(c, n), ig = herancasDe(c, n);
    const ruins = [];
    if (dif[0].size) ruins.push('processo');
    if (dif[n + 1].size) ruins.push('impressora');
    if (ruins.length) throw falha(OTM_MSG.ensinarPosicoes(ruins));
    if (ig && ig[n + 1]) throw falha(OTM_MSG.ensinarImpressoraUsuario(ig[n + 1]));
    if (!versaoNum(a.versao)) throw falha(OTM_MSG.ensinarSemVersao);
    const avisos = [];
    const impressora = Object.create(null);
    for (const k of Object.keys(c)) if (CHAVES_IMPRESSORA.has(k) && !CHAVES_CONEXAO.has(k)) impressora[k] = clonarValor(c[k]);
    impressora.printer_settings_id = M.impressora;
    const proc = Object.create(null);
    for (const k of Object.keys(c)) if (CHAVES_PROCESSO.has(k)) proc[k] = clonarValor(c[k]);
    const processo = { nome: texto(c.print_settings_id), pai: ig ? ig[0] : '', valores: proc };
    if (processo.pai) avisos.push(OTM_MSG.ensinarProcessoUsuario(processo.nome, processo.pai));
    const filamentos = [];
    for (let i = 0; i < n; i++) {
      const nomeF = texto(c.filament_settings_id[i]);
      if (!nomeF || filamentos.some(f => f.nome === nomeF)) continue;
      const valores = Object.create(null);
      for (const k of Object.keys(c)) {
        if (!(CHAVES_FILAMENTO.has(k) || FILAMENTO_POSICAO.has(k)) || !Array.isArray(c[k]) || c[k].length !== n) continue;
        valores[k] = String(c[k][i]);
      }
      filamentos.push({ nome: nomeF, pai: ig ? ig[i + 1] : '', diferencas: [...dif[i + 1]].sort(), valores });
    }
    avisos.push(OTM_MSG.ensinarFilamento1(texto(c.filament_settings_id[0])));
    const quando = eData(opcoes.quando) ? new Date(opcoes.quando.getTime()) : new Date();
    const sha256 = await sha256Blob(blob);
    let perfil = {
      formato: FORMATO_PERFIL, versaoFormato: 1, maquina, impressora, processos: [processo], filamentos,
      versao: a.versao, versaoProjeto: texto(c.version),
      impressaoDigital: {
        printer_settings_id: M.impressora, printer_model: M.modelo, mesa: M.mesa, altura: mesa.mesa.altura, bico: '0.4', posicoesVazias: true,
        filamento1: texto(c.filament_settings_id[0]), versao: a.versao,
      },
      ensinadoEm: quando.toISOString(), arquivo: { nome: a.nome, sha256 },
    };
    if (opcoes.juntarCom) {
      const antigo = lerEnsinado(opcoes.juntarCom);
      if (antigo && antigo.maquina !== maquina) avisos.push(OTM_MSG.ensinarOutraMaquina(MAQ[antigo.maquina].rotulo, M.rotulo));
      else if (antigo && antigo.versao !== perfil.versao) avisos.push(OTM_MSG.ensinarVersaoNova(antigo.versao, perfil.versao));
      else if (antigo) {
        const procs = antigo.processos.filter(p => !perfil.processos.some(q => q.nome === p.nome));
        const fils = antigo.filamentos.filter(f => !perfil.filamentos.some(g => g.nome === f.nome));
        perfil = Object.assign(perfil, { processos: perfil.processos.concat(procs), filamentos: perfil.filamentos.concat(fils) });
        avisos.push(OTM_MSG.ensinarJuntou(perfil.processos.length, perfil.filamentos.length));
      }
    }
    const json = JSON.stringify(perfil);
    return { ok: true, maquina, perfil: lerEnsinado(json), json, avisos };
  }

  /* ======================================================================================================
     Arquivo fatiado (aba Comparar; planoCorrigido passo 4, critica.decididoPorNos 29 e 30) e o que o Bambu Studio
     desfez (aba Ajustes; passo 3, chave a chave). Só lê o project_settings.config, o
     slice_info.config e o model_settings.config: nem a malha nem o G-code. Tempo e gramas ficam com o lerArquivoFatiado
     do js/fatiador.js, na página (decididoPorNos 29: números só de arquivos fatiados, como "previsão do Bambu Studio").
     ====================================================================================================== */
  Object.assign(OTM_MSG, {
    semFatiar: 'Este arquivo não está fatiado. No Bambu Studio, fatie e exporte o arquivo fatiado (.gcode.3mf) ou salve o projeto depois de fatiar.',
    fatiadoSemConfig: 'Este arquivo fatiado não traz a configuração do projeto (project_settings.config). Exporte de novo pelo Bambu Studio.',
    devolvidoSemConfig: qual => 'O ' + qual + ' não traz a configuração do projeto (project_settings.config). Use um .3mf salvo pelo Bambu Studio.',
    receitaCopia: (r, antes, depois) => r + ': na cópia ' + valorBR(antes) + ', no fatiado ' + valorBR(depois) + '.',
    receitaSumiu: r => r + ': a cópia tinha esse ajuste e o fatiado não tem.',
    receitaTetoFatiado: (r, v, max) => r + ': ' + valorBR(v) + ' no fatiado (a receita pede até ' + valorBR(max) + ').',
    receitaIgualFatiado: (r, v, pedido) => r + ': ' + valorBR(v) + ' no fatiado (a receita pede ' + valorBR(pedido) + ').',
    receitaCamadaFatiado: (r, v, regra) => r + ': ' + valorBR(v) + ' mm no fatiado (a regra é ' + valorBR(regra) + ' mm; se você escolheu outra para este arquivo, está certo).',
    voltou: (r, antes, depois) => r + ': ' + valorBR(antes) + ' na cópia → ' + valorBR(depois) + ' no arquivo salvo.',
    voltouSumiu: r => r + ': a cópia tinha esse ajuste e o arquivo salvo não tem.',
    pecasMudaram: (a, b) => 'Peças nas placas: ' + a + ' na cópia → ' + b + ' no arquivo salvo.',
    alturasSumiram: 'A camada variável (alturas por objeto) sumiu no arquivo salvo.',
    faixasSumiram: 'As faixas de altura com ajustes próprios sumiram no arquivo salvo.',
  });
  Object.assign(ROTULOS, {
    printer_settings_id: 'Impressora', printer_model: 'Modelo da impressora', printable_area: 'Área da mesa', printable_height: 'Altura da mesa',
    nozzle_diameter: 'Bico', print_settings_id: 'Processo', enable_support: 'Suporte ligado', spiral_mode: 'Modo vaso', version: 'Versão do Bambu Studio',
  });
  const RECEITA_TODA = RECEITA_PROCESSO.concat(RECEITA_IMPRESSORA);
  const SUPORTE_CHAVES = ['enable_support', 'support_type', 'support_style'].concat(SUPORTE_CAMPOS.map(x => x[1]));
  const MAQUINA_CHAVES = ['printer_settings_id', 'printer_model', 'printable_area', 'printable_height', 'nozzle_diameter', 'print_settings_id'];
  const IDENTIDADE_CHAVES = new Set(['printer_settings_id', 'printer_model', 'printer_variant', 'print_settings_id', 'filament_settings_id', 'printable_area',
    'printable_height', 'nozzle_diameter', 'print_compatible_printers', 'curr_bed_type']);
  const MAX_LISTA = 60;   // linhas de "outras mudanças" numa resposta
  const simNao = v => /^(1|true)$/i.test(String(v == null ? '' : v).trim());
  const numeroOuZero = v => { const n = numero(v); return isFinite(n) && n > 0 ? n : 0; };
  /* Valores do Bambu comparados pelo que valem (como o mesmo() do comparar_devolvidos.py): "3%" e "3.000" contam iguais,
     "100" e "100%" também, e a lista de um valor só vale para todas as posições da outra lista. */
  function normalValor(v) {
    const s = String(v == null ? '' : v).trim(), r6 = x => Math.round(parseFloat(x) * 1e6) / 1e6;
    let m;
    if (/^-?\d+(\.\d+)?%$/.test(s)) return '%' + r6(s);
    if (/^-?\d+(\.\d+)?([eE]-?\d+)?$/.test(s)) return 'n' + r6(s);
    if ((m = /^(-?\d+(?:\.\d+)?)[x,](-?\d+(?:\.\d+)?)$/.exec(s))) return 'p' + r6(m[1]) + ',' + r6(m[2]);
    return 's' + s.replace(/\r\n/g, '\n');
  }
  function valorEquivale(x, y) {
    const a = normalValor(x), b = normalValor(y);
    return a === b || ((a[0] === '%' && b[0] === 'n') || (a[0] === 'n' && b[0] === '%')) && a.slice(1) === b.slice(1);
  }
  function mesmoValor(a, b) {
    const la = Array.isArray(a) ? a : [a], lb = Array.isArray(b) ? b : [b];
    if (la.length !== lb.length && (la.length === 1 || lb.length === 1)) {
      const um = la.length === 1 ? la : lb, varios = la.length === 1 ? lb : la;
      return varios.every(y => valorEquivale(um[0], y));
    }
    return la.length === lb.length && la.every((x, i) => valorEquivale(x, lb[i]));
  }
  /* O nome diz se o arquivo é uma cópia do otimizador (o Bambu Studio exporta com o nome do projeto, às vezes com _plate_N no fim). */
  function copiaPeloNome(nome) {
    const base = String(nome || '').replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, '').replace(/[_ -]plate[_ -]?\d+$/i, '').trim();
    const m = RE_SUFIXO_COPIA.exec(base);
    return { ehCopia: !!m, maquina: m ? (/mini/i.test(m[1]) ? 'A1mini' : 'A1') : '', referencia: !!m && /^referencia$/i.test(m[2]) };
  }
  /* O pacote aberto sem ler a malha: ler(nome) devolve o texto da parte (até 8 MB) ou null quando ela não existe. */
  async function abrirLeve(blob) {
    const ini = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (!(ini.length >= 4 && ini[0] === 0x50 && ini[1] === 0x4b && (ini[2] === 3 || ini[2] === 5) && (ini[3] === 4 || ini[3] === 6))) throw falha(OTM_MSG.naoZip);
    const z = await otmAbrirZip(blob);
    if (!z.ok) throw repassar(z);
    const zip = z.zip;
    if (zip.mapa.has('metadata/slic3r_pe.config') || zip.mapa.has('metadata/slic3r_pe_model.config')) throw falha(OTM_MSG.prusa3mf);
    const ler = async nome => {
      if (!zip.mapa.has(nome)) return null;
      const r = await otmLerTexto(zip, nome);
      if (!r.ok) throw repassar(r);
      return r.texto;
    };
    return { zip, ler };
  }
  /* slice_info.config de um fatiado: por placa, o tempo e o peso que o Bambu previu, as peças (<object>, sem as puladas), peça fora
     da mesa (outside), suporte usado (support_used) e cada filamento (tray_info_idx, tipo, cor, gramas). Nomes cortados em 200. */
  function lerSliceInfo(t) {
    const placas = [];
    for (const b of blocos(t, 'plate').slice(0, OTM_LIMITES.itens)) {
      const corpo = t.slice(b.corpoIni, b.corpoFim), meta = Object.create(null);
      for (const x of tags(corpo, 'metadata')) { const a = atributos(x.corpo); if (a.key != null && !(a.key in meta)) meta[a.key] = a.value == null ? '' : a.value; }
      const objetos = tags(corpo, 'object').slice(0, OTM_LIMITES.pecas).map(x => atributos(x.corpo)).filter(a => !simNao(a.skipped))
        .map(a => { const nome = curto(a.name || '', MAX_NOME_TELA); return { nome, base: nome.replace(/_\d+$/, '') }; });
      const filamentos = tags(corpo, 'filament').slice(0, OTM_LIMITES.itens).map(x => atributos(x.corpo)).map(a => ({
        posicao: /^\d{1,4}$/.test(String(a.id || '').trim()) ? Number(a.id) : 0, id: curto(String(a.tray_info_idx || '').trim(), 40), tipo: curto(String(a.type || '').trim(), 40),
        cor: /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(String(a.color || '')) ? String(a.color) : '', gramas: numeroOuZero(a.used_g), metros: numeroOuZero(a.used_m),
        paraPeca: a.used_for_object == null ? true : simNao(a.used_for_object), paraSuporte: simNao(a.used_for_support) }));
      const indice = /^\d{1,4}$/.test(String(meta.index || '').trim()) ? Number(meta.index) : placas.length + 1;
      placas.push({ indice, pecas: objetos.length, objetos, fora: simNao(meta.outside), suporte: simNao(meta.support_used), segundos: numeroOuZero(meta.prediction),
        gramas: numeroOuZero(meta.weight), filamentos });
    }
    return placas;
  }
  /* A receita no fatiado: contra o que a cópia gravou (op.receita, o copia.receita do otmGerar: exato) ou, sem ele e só numa cópia
     do otimizador pelo nome, contra as regras de agora (com o teto e a camada desta vez, que pode ter sido outra). */
  function conferirReceita(c, cm, op) {
    const r = { base: '', conferidas: 0, desfeitas: [], vaso: modoVasoDe(c, cm) };
    const desfeita = (k, esperado, fatiado, txt, suave) => r.desfeitas.push({ chave: k, rotulo: rotulo(k), esperado, fatiado, suave: !!suave, texto: txt });
    if (op.receita && typeof op.receita === 'object' && !Array.isArray(op.receita)) {
      r.base = 'copia';
      for (const k of Object.keys(op.receita).slice(0, 200)) {
        const esperado = op.receita[k];
        if (!eTextoOuLista(esperado)) continue;
        r.conferidas++;
        if (!tem(c, k)) desfeita(k, esperado, null, OTM_MSG.receitaSumiu(rotulo(k)));
        else if (!mesmoValor(c[k], esperado)) desfeita(k, esperado, c[k], OTM_MSG.receitaCopia(rotulo(k), esperado, c[k]));
      }
      return r;
    }
    if (!op.regras || !op.copia || !op.copia.ehCopia || op.copia.referencia) return r;
    const R = normalizarRegras(op.regras).regras, pct = otmNumeroTexto(R.otmPreenchimento) + '%';
    r.base = 'regras';
    const itens = [['layer_height', otmNumeroTexto(R.otmCamada), 'camada'], ['initial_layer_print_height', otmNumeroTexto(R.otmPrimeiraCamada), 'camada'],
      ['wall_loops', String(R.otmParedes), 'teto'], ['sparse_infill_pattern', R.otmPadrao, 'igual'], ['sparse_infill_density', pct, 'teto'],
      ['top_shell_layers', String(R.otmTopo), 'teto'], ['bottom_shell_layers', String(R.otmBase), 'teto'], ['top_shell_thickness', otmNumeroTexto(R.otmEspessuraTopo), 'teto'],
      ['bottom_shell_thickness', otmNumeroTexto(R.otmEspessuraBase), 'teto'], ['reduce_crossing_wall', R.otmDesvioParedes ? '1' : '0', 'igual'],
      ['max_travel_detour_distance', otmNumeroTexto(R.otmDesvioMaximo), 'igual'], ['z_hop', otmNumeroTexto(R.otmElevacao), 'igual'], ['z_hop_types', R.otmElevacaoTipo, 'igual']];
    const densidade = numero(texto(c.sparse_infill_density));
    for (const [k, v, modo] of itens) {
      if ((r.vaso && VASO.has(k)) || !tem(c, k)) continue;
      if (k === 'sparse_infill_pattern' && isFinite(densidade) && densidade <= 0) continue;
      r.conferidas++;
      if (modo === 'teto') {
        const a = numero(texto(c[k])), b = numero(v);
        if (!(isFinite(a) && isFinite(b) && a <= b + 1e-9)) desfeita(k, v, c[k], OTM_MSG.receitaTetoFatiado(rotulo(k), c[k], v));
      } else if (!mesmoValor(c[k], v)) {
        desfeita(k, v, c[k], modo === 'camada' ? OTM_MSG.receitaCamadaFatiado(rotulo(k), c[k], v) : OTM_MSG.receitaIgualFatiado(rotulo(k), c[k], v), modo === 'camada');
      }
    }
    return r;
  }
  async function lerFatiado(entrada, opcoes) {
    opcoes = opcoes || {};
    const blob = paraBlob(entrada), nome = String(opcoes.nome || (entrada && entrada.name) || '');
    const L = await abrirLeve(blob);
    const tSlice = await L.ler('metadata/slice_info.config');
    const placas = tSlice ? lerSliceInfo(tSlice) : [];
    const temGcode = L.zip.entradas.some(e => /^metadata\/plate_\d+\.gcode$/.test(e.chave));
    if (!placas.length || !temGcode) throw falha(OTM_MSG.semFatiar);
    const tProj = await L.ler('metadata/project_settings.config');
    if (tProj == null) throw falha(OTM_MSG.fatiadoSemConfig);
    const c = lerProjeto(tProj).config;
    const tMs = await L.ler('metadata/model_settings.config');
    const cm = tMs ? otmLerConfigModelo(tMs) : null;
    const maq = maquinaDoConfig(c), tipo = await otmTipoPacote(L.zip, nome);
    const n = Array.isArray(c.filament_settings_id) ? c.filament_settings_id.length : 0;
    // o material de cada filamento usado (tipo + tray_info_idx, decididoPorNos 30), em todas as placas
    const usados = new Map();
    for (const p of placas) {
      for (const f of p.filamentos) {
        if (!(f.gramas > 0 || f.metros > 0)) continue;
        const k = f.tipo.toUpperCase() + (f.id ? ' ' + f.id : '');
        const nomeF = f.posicao >= 1 && f.posicao <= n ? curto(texto(c.filament_settings_id[f.posicao - 1]), 80) : '';
        if (!usados.has(k)) usados.set(k, { tipo: f.tipo, id: f.id, cor: f.cor, nome: nomeF, paraSuporte: f.paraSuporte && !f.paraPeca });
      }
    }
    const copia = copiaPeloNome(nome);
    const receita = conferirReceita(c, cm && cm.ok ? cm : null, { receita: opcoes.receita, regras: opcoes.regras, copia });
    return {
      ok: true, tipo: tipo.ok ? tipo.tipo : 'fatiado', nome: curto(nome, MAX_NOME_TELA), tamanho: blob.size, versao: curto(texto(c.version), 40),
      maquina: maq.maquina, modelo: curto(texto(c.printer_model), 80), impressora: curto(texto(c.printer_settings_id), MAX_NOME_TELA), bico: curto(texto(c.nozzle_diameter), 20),
      processo: curto(texto(c.print_settings_id), MAX_NOME_TELA), placas, pecas: placas.reduce((s, p) => s + p.pecas, 0), fora: placas.some(p => p.fora),
      suporte: placas.some(p => p.suporte), materiais: [...usados.values()], chaveMaterial: [...usados.keys()].sort().join(' + '), copia,
      receita: Object.assign(receita, { desfeitas: receita.desfeitas.map(d => Object.assign(d, { texto: curto(d.texto, MAX_TEXTO) })) }),
    };
  }
  /* As peças nas placas pelo model_settings.config (as instâncias de cada <plate>), o mesmo jeito nos dois arquivos. */
  const pecasNasPlacas = cm => (cm && cm.ok ? cm.placas.reduce((s, p) => s + p.instancias.length, 0) : null);
  async function lerProjetoLeve(entrada, qual) {
    const blob = paraBlob(entrada), L = await abrirLeve(blob);
    const t = await L.ler('metadata/project_settings.config');
    if (t == null) throw falha(OTM_MSG.devolvidoSemConfig(qual));
    const tMs = await L.ler('metadata/model_settings.config');
    return { config: lerProjeto(t).config, cm: tMs ? otmLerConfigModelo(tMs) : null, alturas: await L.ler('metadata/layer_heights_profile.txt'),
      faixas: await L.ler('metadata/layer_config_ranges.xml') };
  }
  function grupoComparacao(k) {
    if (RECEITA_TODA.includes(k)) return 'receita';
    if (SUPORTE_CHAVES.includes(k)) return 'suporte';
    if (IDENTIDADE_CHAVES.has(k)) return 'identidade';
    if (k === 'different_settings_to_system' || k === 'inherits_group') return 'marcas';
    if (k === 'version') return 'versao';
    return grupoDaChave(k);
  }
  /* A cópia que a página entregou contra o arquivo que o dono salvou depois de abrir no Bambu Studio: o que voltou da receita (e do
     suporte, quando ele está ligado), se a máquina mudou, as peças nas placas e a camada variável que sumiu. passou = nada disso. */
  async function compararDevolvido(entregue, devolvido, opcoes) {
    const A = await lerProjetoLeve(entregue, 'arquivo da cópia'), B = await lerProjetoLeve(devolvido, 'arquivo salvo');
    const a = A.config, b = B.config, comSuporte = simNao(texto(a.enable_support));
    const r = { ok: true, passou: true, maquina: maquinaDoConfig(a).maquina, maquinaSalvo: maquinaDoConfig(b).maquina, versoes: { copia: curto(texto(a.version), 40), salvo: curto(texto(b.version), 40) },
      receitaVoltou: [], maquinaMudou: [], pecas: null, sumiu: [], outras: [], nOutras: 0, nFormato: 0, sairam: [], entraram: [] };
    const linha = (k, x, y) => ({ chave: k, rotulo: rotulo(k), copia: x, salvo: y });
    for (const k of [...new Set(Object.keys(a).concat(Object.keys(b)))].sort()) {
      const g = grupoComparacao(k);
      if (!tem(b, k)) {
        if (g === 'receita' || (g === 'suporte' && comSuporte)) r.receitaVoltou.push(Object.assign(linha(k, a[k], null), { texto: OTM_MSG.voltouSumiu(rotulo(k)) }));
        else if (r.sairam.length < MAX_LISTA) r.sairam.push(k);
        continue;
      }
      if (!tem(a, k)) { if (r.entraram.length < MAX_LISTA) r.entraram.push(k); continue; }
      if (igual(a[k], b[k])) continue;
      if (mesmoValor(a[k], b[k])) { r.nFormato++; continue; }
      if (g === 'receita' || (g === 'suporte' && comSuporte)) r.receitaVoltou.push(Object.assign(linha(k, a[k], b[k]), { texto: OTM_MSG.voltou(rotulo(k), a[k], b[k]) }));
      else if (!MAQUINA_CHAVES.includes(k)) {
        // as outras mudanças vão só com o texto (sem os valores, que podem ser G-codes de muitos KB)
        r.nOutras++;
        if (r.outras.length < MAX_LISTA) r.outras.push({ chave: k, rotulo: rotulo(k), grupo: g, texto: eGcode(k) ? rotulo(k) + ': o G-code mudou.' : curto(OTM_MSG.mudouChave(rotulo(k), a[k], b[k]), 300) });
      }
    }
    for (const k of MAQUINA_CHAVES) if (!mesmoValor(a[k], b[k])) r.maquinaMudou.push(Object.assign(linha(k, a[k], b[k]), { texto: curto(OTM_MSG.voltou(rotulo(k), a[k], b[k]), 400) }));
    const pa = pecasNasPlacas(A.cm), pb = pecasNasPlacas(B.cm);
    if (pa != null && pb != null) r.pecas = { copia: pa, salvo: pb, texto: pa !== pb ? OTM_MSG.pecasMudaram(pa, pb) : '' };
    if (A.alturas && A.alturas.trim() && !(B.alturas && B.alturas.trim())) r.sumiu.push(OTM_MSG.alturasSumiram);
    if (A.faixas && A.faixas.trim() && !(B.faixas && B.faixas.trim())) r.sumiu.push(OTM_MSG.faixasSumiram);
    r.passou = !r.receitaVoltou.length && !r.maquinaMudou.length && !(r.pecas && r.pecas.texto) && !r.sumiu.length;
    for (const l of [r.receitaVoltou, r.maquinaMudou]) l.forEach(x => { x.texto = curto(x.texto, MAX_TEXTO); });
    return r;
  }

  /* ======================================================================================================
     Funções globais (nenhuma lança)
     ====================================================================================================== */
  const seguro = f => async function () { try { return await f.apply(null, arguments); } catch (e) { return erroDe(e); } };
  const seguroSinc = f => function () { try { return f.apply(null, arguments); } catch (e) { return erroDe(e); } };

  const API = {
    OTM_REGRAS_PADRAO,
    otmAnalisar: seguro(async (bytes, opcoes) => (await analisar(bytes, opcoes || {})).resultado),
    otmGerar: seguro(gerar),
    otmEnsinar: seguro(ensinar),
    otmLerFatiado: seguro(lerFatiado),
    otmCompararDevolvido: seguro(compararDevolvido),
    otmSha256: seguro(async bytes => ({ ok: true, sha256: await sha256Blob(paraBlob(bytes)) })),
    otmLerEnsinado: seguroSinc(entrada => { const p = lerEnsinado(entrada); return p ? { ok: true, perfil: p, maquina: p.maquina } : { ok: false, erro: OTM_MSG.ensinadoInvalido('máquina') }; }),
    otmLerProjeto: seguroSinc(t => Object.assign({ ok: true }, lerProjeto(t))),
    otmGravarProjeto: seguroSinc((config, opcoes) => ({ ok: true, texto: gravarProjeto(config, opcoes && opcoes.quebra) })),
    otmNormalizarRegras: seguroSinc(regras => Object.assign({ ok: true }, normalizarRegras(regras))),
    otmMontarConfig: seguroSinc((entrada, destino, ensinados, regras, escolhas) => {
      if (!entrada || typeof entrada !== 'object' || !tem(MAQ, destino)) throw falha(OTM_MSG.erro);
      const info = infoLeve(entrada);
      if (!info.maquinaInfo.suportada) throw falha(OTM_MSG.outraImpressora(info.maquinaInfo.modelo, info.maquinaInfo.bico), 'impressora');
      const plano = montarConfig(info, destino, normalizarEnsinados(ensinados), normalizarRegras(regras).regras, escolhas && typeof escolhas === 'object' ? escolhas : {});
      const r = Object.assign({ ok: true }, plano);
      if (plano.config) r.texto = gravarProjeto(plano.config, info.quebra);
      return r;
    }),
    // funções de conta: devolvem o valor direto e não lançam
    otmRegrasPadrao: () => regrasPadrao(),
    otmNomeSaida: (nome, maquina, quando, opcoes) => { try { return nomeSaida(nome, maquina, quando, opcoes); } catch (e) { return ''; } },
    otmGrupoDaChave: k => { try { return grupoDaChave(String(k)); } catch (e) { return ''; } },
    otmCompararVersao: (a, b) => { try { return compararVersao(a, b); } catch (e) { return 0; } },
  };
  for (const k of Object.keys(API)) globalThis[k] = API[k];
})();

/* Nexos — motor do Otimizador de Arquivos: ESTIMATIVA de peso e tempo sem fatiar (parte nova; protótipo, 02/12/2026).
   Para o botão "Ler peso e tempo do arquivo do fatiador" quando o .3mf é um projeto que ainda não foi fatiado: a página
   não fatia (navegador, CSP sem WASM), então a conta sai da malha e das configurações gravadas no próprio 3MF e é
   calibrada contra o que o Bambu Studio prevê (ESTIMAR.md, ao lado da pasta motor). É sempre ESTIMATIVA: base
   'estimativa' e a faixa de erro medida na calibração vêm junto. Para o número exato, só fatiando no Bambu Studio.
   Roda num Web Worker (sem DOM) e no Node 18 ou mais novo (testes). Script clássico, globais otm/OTM_, carregado depois
   de otm-pacote.js (usa otmAbrirZip, otmTipoPacote, otmLerTexto, otmLerParte, otmPercorrerParte, otmLerConfigModelo,
   otmMesaDoProjeto, otmPlacaDaCaixa e OTM_MSG). Não precisa da parte 2 (com ela junto, usa otmLerEnsinado e otmRegrasPadrao no STL). Licença: nenhum valor de perfil nem G-code da
   Bambu; só os nomes das chaves e coeficientes nossos, medidos contra as fatias (OTM_ESTIMAR).

   ---------------------------------------------------------------------------------------------------------
   REGRAS (as mesmas das partes 1 e 2)
   - Nenhuma função lança: otmEstimar sempre resolve com { ok: true, ... } ou { ok: false, erro, codigo }.
   - Toda mensagem (erro, avisos, texto, nomes de filamento) é texto puro e pode trazer nomes tirados do 3MF:
     na tela, sempre por textContent ou esc(), nunca direto em innerHTML.
   - Texto dentro do 3MF e dos perfis é dado, não ordem: nada do arquivo é executado nem decide o fluxo além dos números.

   otmEstimar(bytes, opcoes) -> Promise
     bytes: File, Blob, ArrayBuffer ou Uint8Array do .3mf, de um STL (binário ou texto) ou de um ZIP de STL (o arquivo
       não é alterado). No ZIP, cada STL vira uma parte (até 64), todas juntas na placa 1, e cada uma também sozinha.
     opcoes: { nome, celular (limites menores e grade mais grossa), config (project_settings.config de uma cópia do
               otmGerar, objeto ou texto JSON: a estimativa daquela cópia, A1 ou A1 mini; as peças, os ajustes por objeto
               e as placas continuam os do arquivo), aoProgresso(etapa, fracao), detalhes (true: as contas de cada placa,
               para a calibração),
               só para STL e ZIP (o 3MF traz as configurações dele): regras (chaves otm* da aba Ajustes; sem elas, os
               padrões do prompt), ensinados ({ A1, A1mini }: o perfil ensinado, objeto ou JSON), maquina ('A1' | 'A1mini';
               sem ela, a A1, ou a A1 mini quando só ela foi ensinada), filamento (o nome de um filamento do perfil
               ensinado; sem ele, o primeiro), processo (idem) }
     { ok: true, base: 'estimativa', porPlaca: [{ placa, gramas: [{ posicao, nome, tipo, cor, gramas }], gramasTotal, tempoSeg,
       camadas, pecas }], gramasTotal, tempoSeg, faixa: { gramasPct, tempoPct }, texto, avisos, impressora, origem:
       'arquivo' | 'copia' | 'stl' | 'zip', versao; no STL e no ZIP também maquina ('A1' | 'A1mini'); no ZIP também
       partes: [{ nome, gramas, gramasTotal, tempoSeg, camadas }] (cada STL sozinho, como as "partes" do programa no PC) }
     Erros (codigo): 'fatiado' (já fatiado: tempo e peso de verdade pelo lerArquivoFatiado do fatiador.js), 'semPecas'
     (nenhuma peça imprimível dentro de uma placa), 'malha' (sem triângulos, STL danificado ou malha grande demais),
     'modelo' (modelo grande demais), 'config' (opcoes.config ruim) e os da parte 1 (arquivo danificado, não é .3mf...).
   COMO A CONTA FUNCIONA (resumo; detalhes e números em ESTIMAR.md)
     1) Malha: vértices e triângulos de cada peça (os dois formatos do 3MF, componentes, transformações com escala e
        espelho), apoiada na mesa. Peças fora das placas e não imprimíveis ficam de fora; modificadores, bloqueadores e
        reforços de suporte não contam; parte negativa desconta.
     2) Fatias: cada peça é cortada nas alturas das camadas dela (primeira camada, camada do objeto, camada variável e
        faixas de altura), como o fatiador faz, no meio de cada camada. De cada corte saem a área exata, o perímetro, os
        contornos (ilhas e furos), as quinas e as saliências, e uma grade (bitmap) que diz o que fica embaixo e em cima.
     3) Linhas: paredes (a faixa das paredes, limitada pela área), topo e fundo (o que não tem peça a N camadas acima ou
        abaixo, pela grade, como o fatiador), pontes, preenchimento (a densidade do padrão), suporte (colunas embaixo das
        saliências, normal ou árvore), aba (brim) e torre de purga e purga entre cores.
     4) Peso: volume × fluxo do filamento × densidade do filamento (filament_density), por posição de filamento.
     5) Tempo: comprimento / velocidade de cada tipo de linha (com o limite de vazão do filamento e a aceleração em cada
        segmento), tempo mínimo de camada, deslocamentos, troca de camada, troca de cor e o começo e o fim da impressão;
        coeficientes calibrados contra a previsão do Bambu Studio (OTM_ESTIMAR).
   --------------------------------------------------------------------------------------------------------- */
'use strict';

(function () {
  /* ======================================================================================================
     Coeficientes (calibrados: ESTIMAR.md). Números nossos, medidos contra as fatias do Bambu Studio.
     ====================================================================================================== */
  const OTM_ESTIMAR = Object.freeze({
    versao: 1,
    calibrado: '02/12/2026 · Bambu Studio 02.09.02.62 (fatias novas) e 02.08.02.61 refatiadas no 02.09 · 99 placas de ajuste',
    // por impressora: começo e fim da impressão (G-code inicial e final e a carga do filamento, s), o que roda em toda
    // camada (troca de camada e o bloco de cada camada, s), cada ilha a mais na camada (s), troca de cor (s fixos + s por
    // mm³ de purga) e a purga do G-code inicial (mm de filamento). Impressora que não está aqui usa 'outra' (média).
    maquinas: Object.freeze({
      'Bambu Lab A1': Object.freeze({ inicio: 394, porCamada: 2.465, porIlha: 0.808, purgaMm: 21.74, troca: 63.6, porTroca: 0.182 }),
      'Bambu Lab A1 mini': Object.freeze({ inicio: 386.7, porCamada: 0.679, porIlha: 0.808, purgaMm: 21.74, troca: 63.6, porTroca: 0.182 }),
      outra: Object.freeze({ inicio: 390.4, porCamada: 1.572, porIlha: 0.808, purgaMm: 21.74, troca: 63.6, porTroca: 0.182 }),
    }),
    // multiplicadores do tempo de cada tipo de linha sobre a conta física (comprimento, velocidade, aceleração por trecho);
    // juntaCurva = velocidade nas juntas do preenchimento curvo (giroide...), mm/s; porCamadaSuporte = deslocamentos a mais
    // numa camada com suporte (s); torrePorCamada = s por camada da torre de purga; viagemConta = os deslocamentos da
    // camada contam no tempo mínimo de camada
    tempo: Object.freeze({ paredeExterna: 1.295, paredeInterna: 1.121, solido: 1.116, topo: 0.988, fundo: 0.973, ponte: 1.094, esparso: 0.824,
      suporte: 0.945, viagem: 1, viagemConta: 1, juntaCurva: 45, porCamadaSuporte: 4.389, torrePorCamada: 6 }),
    // material: multiplicadores do volume de cada tipo de linha (mínimos quadrados contra o G-code), ponte (linha grossa),
    // faixa sólida dos topos inclinados (só acima da inclinação fvsMinNz), sólido que entra no esparso na borda (mm),
    // âncoras do preenchimento, suporte (árvore: mm × área de contato; normal: contato e colunas), jangada e torre
    material: Object.freeze({ parede: 0.945, solido: 0.894, esparso: 0.972, ponte: 1.317, faixaTopo: 1, fvsMinNz: 0.45, alarga: 0.8, ancora: 1,
      arvoreContato: 2.4, normalContato: 3.85, normalColuna: 0.0228, jangada: 1.8, torrePorCamada: 1.8, torrePorTroca: 53.5,
      // correção do total (mediana verdade/estimativa nas placas de ajuste sem suporte e de uma cor)
      global: 1.05 }),
    // pontes: espaço entre as linhas (mm)
    ponteEspaco: 0.45,
    // preenchimento esparso: volume relativo de cada padrão para a mesma densidade
    padrao: Object.freeze({ gyroid: 1, grid: 1, rectilinear: 1, 'zig-zag': 1, line: 1, cubic: 1, triangles: 1, 'tri-hexagon': 1,
      honeycomb: 1.08, '3dhoneycomb': 1, adaptivecubic: 0.75, supportcubic: 0.6, lightning: 0.3, crosshatch: 1, concentric: 1,
      'quarter-cubic': 1, 'cross-zag': 1, 'locked-zag': 1, 'zig-zag-cross': 1, hilbertcurve: 1, archimedeanchords: 1, octagramspiral: 1 }),
    // faixa de erro para o texto da tela (percentil 90 do erro absoluto medido em cada tipo de arquivo, arredondado para
    // cima): base = A1 ou A1 mini, sem suporte, uma cor; e o que cada coisa a mais pede. stlSemPerfilTempo: STL sem perfil
    // ensinado (valores comuns): o tempo mínimo de camada do filamento de verdade não é conhecido (medido contra o programa
    // no PC em 6 formas: peso até 5%, tempo até −28%; com o perfil ensinado, peso até 5% e tempo até 7%)
    faixa: Object.freeze({ gramasPct: 10, tempoPct: 20, suporteGramas: 20, suporteTempo: 30, coresGramas: 15, coresTempo: 15,
      materialSuporteGramas: 50, outraTempo: 55, stlSemPerfilTempo: 30 }),
  });

  /* ======================================================================================================
     Mensagens (texto puro; a página põe por textContent)
     ====================================================================================================== */
  const M0 = typeof OTM_MSG === 'object' && OTM_MSG ? OTM_MSG : {};
  const MSG = {
    estErro: 'Não consegui estimar este arquivo.',
    estFatiado: 'Este arquivo já está fatiado: use o tempo e o peso gravados nele (leitura do arquivo fatiado).',
    estSemPecas: 'Não achei peças para estimar: nenhuma peça imprimível dentro de uma placa.',
    estSemMalha: 'As peças deste arquivo não têm triângulos: não dá para estimar o peso nem o tempo.',
    estMalhaGrande: 'A malha deste arquivo é grande demais para estimar aqui. Simplifique a malha no Bambu Studio ou fatie lá.',
    estMalhaGrandeCelular: 'A malha deste arquivo é grande demais para estimar no celular. Abra no computador ou fatie no Bambu Studio.',
    estConfig: 'As configurações da cópia vieram estragadas: não dá para estimar esta cópia.',
    estSemConfig: 'O arquivo não traz as configurações do Bambu Studio: usei valores comuns (camada 0,2 mm, 2 paredes, 15% de preenchimento, PLA).',
    estPrusa: 'Arquivo do PrusaSlicer: usei valores comuns do Bambu Studio (camada 0,2 mm, 2 paredes, 15%, PLA), não os do arquivo.',
    estCopia: 'Estimativa com as configurações da cópia (as peças e as placas são as do arquivo).',
    estOutraImpressora: nome => 'O tempo foi calculado com as velocidades do próprio arquivo, feito para a ' + nome + '; numa A1 ou A1 mini ele muda.',
    estFora: n => (n === 1 ? '1 peça está fora das placas e ficou de fora da conta.' : n + ' peças estão fora das placas e ficaram de fora da conta.'),
    estNaoImprimivel: n => (n === 1 ? '1 peça está marcada como não imprimível e ficou de fora.' : n + ' peças estão marcadas como não imprimíveis e ficaram de fora.'),
    estAberta: nome => 'A malha de "' + nome + '" tem furos ou lados soltos: o peso dela pode sair errado.',
    estModificador: nome => 'O objeto "' + nome + '" tem modificadores (ajustes numa parte dele): eles não entram na conta.',
    estFaixas: 'Faixas de altura com ajustes próprios: só a altura da camada delas entra na conta.',
    estPintura: 'Peças com pintura de cores: a divisão do peso entre os filamentos é aproximada.',
    estArvore: 'Suporte em árvore: o peso e o tempo do suporte são a parte mais incerta da conta.',
    estSuporte: 'Suporte ligado: o peso e o tempo do suporte são aproximados.',
    estCores: n => 'Impressão com ' + n + ' cores na mesma placa: a purga e a torre entram na conta, mas variam com a ordem das cores.',
    estMaterialSuporte: 'Material de suporte numa posição própria: a torre de purga costuma sair bem maior que a conta, e o peso pode passar do estimado.',
    estPorObjeto: 'Impressão objeto por objeto: o tempo de cada objeto foi somado.',
    estVaso: 'Modo vaso: só a parede e o fundo entram na conta.',
    estGrade: 'Peça grande: a grade da conta ficou mais grossa (até 1 mm) e a estimativa, menos precisa.',
    estAfundada: nome => 'A peça "' + nome + '" está abaixo da mesa: a parte de baixo foi cortada, como o fatiador faz.',
    estFlutuando: nome => 'A peça "' + nome + '" estava acima da mesa: foi apoiada na mesa, como o fatiador faz.',
    estTexto: (g, t, pg, pt) => 'Estimativa sem fatiar: ~' + g + ' e ~' + t + ' (costuma variar até ' + pg + '% no peso e ' + pt +
      '% no tempo). Para o número exato, ligue o programa no PC ou envie o arquivo fatiado.',
    // STL e ZIP de STL (sem as configurações do Bambu Studio)
    estStlRuim: 'Este STL está danificado ou vazio: não achei triângulos nele.',
    estStlGrande: 'Este STL é grande demais para estimar aqui. Fatie no Bambu Studio ou use o programa no PC.',
    estZipSemStl: 'Este arquivo compactado não tem STL nem 3MF dentro.',
    estZipLimite: n => 'Só as primeiras ' + n + ' partes do ZIP entraram na conta.',
    estStlRegras: (rot, fil) => 'STL não traz as configurações do Bambu Studio: usei as regras do Otimizador (Ajustes) e o perfil ensinado da ' + rot +
      (fil ? ' (' + fil + ')' : '') + '.',
    estStlPadrao: rot => 'STL não traz as configurações do Bambu Studio: usei as regras do Otimizador (Ajustes) e valores comuns da ' + rot +
      ' (PLA), sem perfil ensinado.',
    estStlMesa: (nome, rot, l) => 'A peça "' + nome + '" passa da mesa da ' + rot + ' (' + l + ' mm): no Bambu Studio ela não cabe como está.',
    estZipMesas: 'As partes juntas não cabem numa mesa: no Bambu Studio elas vão para mais de uma placa, e cada placa a mais soma uns 6 min.',
    // malha sem volume (só pontos repetidos, chata ou minúscula): sem isso a conta saía "~0 g e ~7 min" (só o começo da impressão)
    estStlSemVolume: zip => (zip ? 'Os STL deste ZIP não têm volume para imprimir: as malhas estão vazias, chatas ou pequenas demais.'
      : 'Este STL não tem volume para imprimir: a malha está vazia, chata ou pequena demais.'),
  };
  const msg = k => M0[k] || MSG[k];

  /* ======================================================================================================
     Pequenos
     ====================================================================================================== */
  function falha(m, codigo) { const e = new Error(m); e.otmAmigavel = true; e.otmCodigo = codigo || ''; return e; }
  function erroDe(e) {
    if (e && e.otmAmigavel) return { ok: false, erro: String(e.message).slice(0, 2000), codigo: e.otmCodigo || '' };
    return { ok: false, erro: MSG.estErro, codigo: '' };
  }
  function paraBlob(x) {
    if (x && typeof x.slice === 'function' && typeof x.size === 'number' && typeof x.arrayBuffer === 'function') return x;
    if (x instanceof ArrayBuffer || (x != null && ArrayBuffer.isView(x))) return new Blob([x]);
    throw falha(M0.semArquivo || 'Nenhum arquivo foi escolhido.');
  }
  const cortar = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const lim = (v, a, b) => (v < a ? a : v > b ? b : v);
  function progresso(op, etapa, fracao) { try { if (op && typeof op.aoProgresso === 'function') op.aoProgresso(etapa, fracao); } catch (e) { /* a página cuida */ } }

  /* Valores do project_settings.config: texto ou lista de texto. i = posição (filamento); listas por variante de bico
     (k × n entradas) usam a primeira variante de cada filamento. */
  function bruto(c, k, i, n) {
    if (!c) return undefined;
    const v = c[k];
    if (Array.isArray(v)) {
      if (!v.length) return undefined;
      let j = i || 0;
      if (n > 0 && v.length > n && v.length % n === 0) j = j * (v.length / n);
      return v[Math.min(Math.max(j, 0), v.length - 1)];
    }
    return v;
  }
  function num(c, k, def, i, n) {
    const v = bruto(c, k, i, n);
    if (v == null) return def;
    const x = parseFloat(String(v).replace(',', '.'));
    return isFinite(x) ? x : def;
  }
  const ehPct = (c, k, i, n) => /%\s*$/.test(String(bruto(c, k, i, n) == null ? '' : bruto(c, k, i, n)));
  const texto = (c, k, def, i, n) => { const v = bruto(c, k, i, n); return v == null ? def : String(v); };
  const ligado = (c, k) => /^\s*(1|true)\s*$/i.test(texto(c, k, '0'));

  /* Configuração efetiva de um objeto: o projeto com os ajustes do objeto por cima (metadados do model_settings). */
  const NAO_AJUSTE = new Set(['name', 'extruder', 'matrix', 'source_file', 'source_object_id', 'source_volume_id', 'source_offset_x',
    'source_offset_y', 'source_offset_z', 'source_in_inches', 'source_in_meters', 'face_count', 'mesh_stat', 'id', 'subtype']);
  function configObjeto(base, meta) {
    if (!meta) return base;
    let c = null;
    for (const k in meta) {
      if (NAO_AJUSTE.has(k) || !Object.prototype.hasOwnProperty.call(meta, k)) continue;
      if (!c) c = Object.assign(Object.create(null), base);
      const atual = base ? base[k] : undefined;
      c[k] = Array.isArray(atual) ? atual.map(() => String(meta[k])) : String(meta[k]);
    }
    return c || base;
  }

  // Valores comuns quando o arquivo não traz configuração (números de uso geral, não de um perfil da Bambu)
  const PADRAO = Object.freeze({
    layer_height: '0.2', initial_layer_print_height: '0.2', wall_loops: '2', top_shell_layers: '4', bottom_shell_layers: '3',
    top_shell_thickness: '0.8', bottom_shell_thickness: '0', sparse_infill_density: '15%', sparse_infill_pattern: 'grid',
    line_width: '0.42', outer_wall_line_width: '0.42', inner_wall_line_width: '0.45', sparse_infill_line_width: '0.45',
    internal_solid_infill_line_width: '0.42', top_surface_line_width: '0.42', initial_layer_line_width: '0.5', support_line_width: '0.42',
    nozzle_diameter: ['0.4'], filament_diameter: ['1.75'], filament_density: ['1.24'], filament_type: ['PLA'], filament_flow_ratio: ['0.98'],
    filament_max_volumetric_speed: ['12'], outer_wall_speed: '200', inner_wall_speed: '300', sparse_infill_speed: '270',
    internal_solid_infill_speed: '250', top_surface_speed: '200', gap_infill_speed: '250', bridge_speed: '50', travel_speed: '500',
    initial_layer_speed: '50', initial_layer_infill_speed: '105', support_speed: '150', support_interface_speed: '80',
    default_acceleration: '6000', outer_wall_acceleration: '5000', inner_wall_acceleration: '0', top_surface_acceleration: '2000',
    travel_acceleration: '10000', initial_layer_acceleration: '500', sparse_infill_acceleration: '100%',
    slow_down_layer_time: ['4'], slow_down_min_speed: ['20'], slow_down_for_layer_cooling: ['1'], enable_support: '0',
    support_type: 'normal(auto)', support_threshold_angle: '30', enable_prime_tower: '0', printer_model: '', curr_bed_type: 'Textured PEI Plate',
  });

  /* ======================================================================================================
     Malha: leitor em fluxo (bytes), vértices E triângulos, nos dois formatos do Bambu (malha no modelo raiz ou em
     3D/Objects/*.model com p:path). Sem DOM: varre os bytes procurando as tags.
     ====================================================================================================== */
  function numeroBytes(b, i, f) {
    while (i < f && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
    let s = 1, v = 0, k = i, dig = false;
    if (b[k] === 45) { s = -1; k++; } else if (b[k] === 43) k++;
    while (k < f && b[k] >= 48 && b[k] <= 57) { v = v * 10 + (b[k] - 48); k++; dig = true; }
    if (k < f && b[k] === 46) {
      k++;
      let d = 0, esc = 1;
      while (k < f && b[k] >= 48 && b[k] <= 57) { if (esc < 1e17) { d = d * 10 + (b[k] - 48); esc *= 10; } k++; dig = true; }
      v += d / esc;
    }
    if (dig && k < f && (b[k] === 101 || b[k] === 69)) {
      k++;
      let se = 1, e = 0;
      if (b[k] === 45) { se = -1; k++; } else if (b[k] === 43) k++;
      while (k < f && b[k] >= 48 && b[k] <= 57) { e = e * 10 + (b[k] - 48); k++; if (e > 400) break; }
      v *= Math.pow(10, se * e);
    }
    return dig ? s * v : NaN;
  }
  function inteiroBytes(b, i, f) {
    while (i < f && (b[i] === 32 || b[i] === 9)) i++;
    let v = 0, dig = false;
    while (i < f && b[i] >= 48 && b[i] <= 57) { v = v * 10 + (b[i] - 48); i++; dig = true; if (v > 4294967295) return -1; }
    return dig ? v : -1;
  }
  const txtBytes = (b, i, f) => { let s = ''; for (let k = i; k < f; k++) s += String.fromCharCode(b[k]); return s; };
  function utf8Bytes(b, i, f) { try { return new TextDecoder('utf-8').decode(b.subarray(i, f)); } catch (e) { return txtBytes(b, i, f); } }
  function desescapar(s) {
    return String(s).replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, n) => {
      const l = n.toLowerCase();
      if (l === 'lt') return '<'; if (l === 'gt') return '>'; if (l === 'amp') return '&'; if (l === 'quot') return '"'; if (l === 'apos') return "'";
      const c = l.charAt(1) === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
      return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
    });
  }
  /* Caminho de uma parte -> chave do zip.mapa (minúsculas, sem barra no começo). */
  function chaveParte(alvo) {
    let s = String(alvo == null ? '' : alvo).trim().replace(/\\/g, '/');
    if (/%[0-9a-f]{2}/i.test(s)) { try { s = decodeURIComponent(s); } catch (e) { /* fica */ } }
    const partes = [];
    for (const p of s.split('/')) { if (p === '' || p === '.') continue; if (p === '..') partes.pop(); else partes.push(p); }
    return partes.join('/').toLowerCase();
  }
  function lerTransform(s) {
    if (s == null) return [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    const v = String(s).trim().split(/\s+/);
    if (v.length !== 12) return null;
    const r = v.map(Number);
    return r.every(isFinite) ? r : null;
  }
  function compor(A, B) {   // aplica B e depois A
    const r = new Array(12);
    for (let j = 0; j < 4; j++) {
      const x = B[3 * j], y = B[3 * j + 1], z = B[3 * j + 2], t = j === 3 ? 1 : 0;
      r[3 * j] = A[0] * x + A[3] * y + A[6] * z + t * A[9];
      r[3 * j + 1] = A[1] * x + A[4] * y + A[7] * z + t * A[10];
      r[3 * j + 2] = A[2] * x + A[5] * y + A[8] * z + t * A[11];
    }
    return r;
  }
  const det3 = T => T[0] * (T[4] * T[8] - T[7] * T[5]) - T[3] * (T[1] * T[8] - T[7] * T[2]) + T[6] * (T[1] * T[5] - T[4] * T[2]);
  const UNIDADES = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

  /* Estados de uma pintura de cor (o mesmo formato que a parte 2 decodifica): devolve a máscara das extrusoras pintadas
     (bit n = extrusora n; bit 0 = a do próprio objeto) ou -1 quando o texto não é do formato conhecido. */
  const HEX = '0123456789ABCDEF';
  function mascaraPintura(b, i, f) {
    if (f <= i) return 0;
    let pos = f - 1, pend = 1, masc = 0;
    const prox = () => { if (pos < i) return -1; const c = b[pos--]; const ch = String.fromCharCode(c).toUpperCase(); return HEX.indexOf(ch); };
    while (pend > 0) {
      const g = prox();
      if (g < 0) return -1;
      pend--;
      const lados = g & 3;
      if (lados) { pend += lados + 1; if (pend > 4096) return -1; continue; }
      let est = g >> 2;
      if (est === 3) { const z = prox(); if (z < 0 || z === 15) return -1; est = z + 3; }
      masc |= 1 << Math.min(est, 15);
    }
    return pos < i ? masc : -1;
  }

  function novoObjeto(id) {
    return { id, tipo: '', comps: [], nv: 0, nt: 0, vx: null, tri: null, pint: null, nome: '' };
  }
  function crescer(arr, Tipo, min) {
    if (arr && arr.length >= min) return arr;
    const n = Math.max(min, arr ? arr.length * 2 : 3 * 4096);
    const novo = new Tipo(n);
    if (arr) novo.set(arr);
    return novo;
  }

  /* Lê um arquivo de modelo. guardar(id) diz se a malha do objeto interessa (as outras só são contadas). */
  async function lerArquivoModelo(zip, nome, guardar, conta, limiteBytes) {
    const r = { chave: chaveParte(nome), objetos: new Map(), itens: [], fator: 1, prefixoP: 'p', metadados: Object.create(null) };
    let resto = null, obj = null, guarda = false, modo = 0, pilha = 0;
    const TAG = b => b;
    void TAG;
    function atributosGerais(b, i, f) {   // tag inteira -> { nome: valor } (texto já desescapado)
      const a = Object.create(null);
      let k = i;
      while (k < f) {
        while (k < f && (b[k] === 32 || b[k] === 9 || b[k] === 10 || b[k] === 13)) k++;
        const n0 = k;
        while (k < f && b[k] !== 61 && b[k] !== 32 && b[k] !== 62 && b[k] !== 47) k++;
        const nomeA = txtBytes(b, n0, k);
        while (k < f && b[k] === 32) k++;
        if (b[k] !== 61) { k++; continue; }
        k++;
        while (k < f && b[k] === 32) k++;
        const q = b[k];
        if (q !== 34 && q !== 39) { k++; continue; }
        const v0 = ++k;
        while (k < f && b[k] !== q) k++;
        if (nomeA && !(nomeA in a)) a[nomeA] = desescapar(utf8Bytes(b, v0, k));
        k++;
      }
      return a;
    }
    function vertice(b, i, f) {
      let x = NaN, y = NaN, z = NaN, k = i;
      while (k < f) {
        while (k < f && b[k] !== 61) k++;
        if (k >= f) break;
        const c = b[k - 1];
        let q = k + 1;
        while (q < f && b[q] !== 34 && b[q] !== 39) q++;
        const aspa = b[q], v0 = q + 1;
        let v1 = v0;
        while (v1 < f && b[v1] !== aspa) v1++;
        const val = numeroBytes(b, v0, v1);
        if (c === 120) x = val; else if (c === 121) y = val; else if (c === 122) z = val;
        k = v1 + 1;
      }
      if (!guarda) { obj.nv++; return; }
      if (!(isFinite(x) && isFinite(y) && isFinite(z))) throw falha(M0.invalido || MSG.estErro);
      obj.vx = crescer(obj.vx, Float32Array, 3 * obj.nv + 3);
      obj.vx[3 * obj.nv] = x; obj.vx[3 * obj.nv + 1] = y; obj.vx[3 * obj.nv + 2] = z;
      obj.nv++;
    }
    function triangulo(b, i, f) {
      if (!guarda) { obj.nt++; return; }
      let v1 = -1, v2 = -1, v3 = -1, k = i, pint = 0;
      while (k < f) {
        while (k < f && b[k] !== 61) k++;
        if (k >= f) break;
        // nome do atributo: de trás para frente até o espaço
        let n1 = k; while (n1 > i && b[n1 - 1] === 32) n1--;
        let n0 = n1; while (n0 > i && b[n0 - 1] !== 32 && b[n0 - 1] !== 9 && b[n0 - 1] !== 10) n0--;
        let q = k + 1;
        while (q < f && b[q] !== 34 && b[q] !== 39) q++;
        const aspa = b[q], a0 = q + 1;
        let a1 = a0;
        while (a1 < f && b[a1] !== aspa) a1++;
        const len = n1 - n0;
        if (len === 2 && b[n0] === 118) {
          const d = b[n0 + 1];
          if (d === 49) v1 = inteiroBytes(b, a0, a1); else if (d === 50) v2 = inteiroBytes(b, a0, a1); else if (d === 51) v3 = inteiroBytes(b, a0, a1);
        } else if (len === 11 && b[n0] === 112 && b[n0 + 6] === 99) {   // paint_color
          const m = mascaraPintura(b, a0, a1);
          pint = m < 0 ? 0x8000 : m;
        }
        k = a1 + 1;
      }
      if (v1 < 0 || v2 < 0 || v3 < 0) throw falha(M0.invalido || MSG.estErro);
      obj.tri = crescer(obj.tri, Uint32Array, 3 * obj.nt + 3);
      obj.tri[3 * obj.nt] = v1; obj.tri[3 * obj.nt + 1] = v2; obj.tri[3 * obj.nt + 2] = v3;
      if (pint) {
        if (!obj.pint) obj.pint = new Uint16Array(Math.max(1024, obj.tri.length / 3));
        else if (obj.pint.length <= obj.nt) obj.pint = crescer(obj.pint, Uint16Array, obj.tri.length / 3);
        obj.pint[obj.nt] = pint;
      }
      obj.nt++;
      if (++conta.triangulos > conta.limite) throw falha(conta.msg, 'malha');
    }
    function tag(b, i, f) {   // b[i] = '<', b[f] = '>'
      const c1 = b[i + 1];
      if (c1 === 118 && b[i + 2] === 101 && b[i + 3] === 114 && b[i + 4] === 116) {   // vert...
        if (b[i + 5] === 101 && b[i + 6] === 120) { if (obj) vertice(b, i + 7, f); return; }   // vertex
        if (b[i + 5] === 105) { modo = 1; return; }   // vertices
        return;
      }
      if (c1 === 116 && b[i + 2] === 114 && b[i + 3] === 105 && b[i + 8] === 101) {   // triangle(s)
        if (b[i + 9] === 115) { modo = 2; return; }   // triangles
        if (obj) triangulo(b, i + 9, f);
        return;
      }
      if (c1 === 47) {   // fechamento
        if (b[i + 2] === 111 && b[i + 3] === 98 && b[i + 4] === 106) { obj = null; guarda = false; }   // </object>
        else if (b[i + 2] === 118 || b[i + 2] === 116) modo = 0;
        pilha = Math.max(0, pilha - 1);
        return;
      }
      if (c1 === 111 && b[i + 2] === 98 && b[i + 3] === 106 && b[i + 4] === 101) {   // object
        const a = atributosGerais(b, i + 7, f);
        const id = /^\d{1,10}$/.test(String(a.id || '').trim()) ? Number(a.id) : -1;
        if (id < 0) throw falha(M0.invalido || MSG.estErro);
        obj = novoObjeto(id);
        obj.nome = cortar(a.name || '', 200);
        r.objetos.set(id, obj);
        guarda = guardar(id);
        if (b[f - 1] === 47) { obj = null; guarda = false; }
        return;
      }
      if (c1 === 99 && b[i + 2] === 111 && b[i + 3] === 109 && b[i + 4] === 112 && b[i + 9] === 116) {   // component(s)
        if (b[i + 10] === 115) { if (obj) obj.tipo = 'componentes'; return; }
        if (!obj) return;
        const a = atributosGerais(b, i + 10, f);
        let caminho = null;
        for (const k in a) if (/:path$/i.test(k) || k === 'path') caminho = a[k];
        const T = lerTransform(a.transform);
        const id = /^\d{1,10}$/.test(String(a.objectid || '').trim()) ? Number(a.objectid) : -1;
        if (id < 0 || !T) throw falha(M0.invalido || MSG.estErro);
        obj.tipo = 'componentes';
        if (obj.comps.length < 4096) obj.comps.push({ objectid: id, arquivo: caminho ? chaveParte(caminho) : r.chave, T });
        return;
      }
      if (c1 === 109 && b[i + 2] === 101 && b[i + 3] === 115 && b[i + 4] === 104) { if (obj) obj.tipo = 'malha'; return; }   // mesh
      if (c1 === 109 && b[i + 2] === 111 && b[i + 3] === 100 && b[i + 4] === 101 && b[i + 5] === 108) {   // model
        const a = atributosGerais(b, i + 6, f);
        const u = String(a.unit || 'millimeter').toLowerCase();
        r.fator = UNIDADES[u] || 1;
        return;
      }
      if (c1 === 105 && b[i + 2] === 116 && b[i + 3] === 101 && b[i + 4] === 109) {   // item
        const a = atributosGerais(b, i + 5, f);
        let caminho = null;
        for (const k in a) if (/:path$/i.test(k)) caminho = a[k];
        const id = /^\d{1,10}$/.test(String(a.objectid || '').trim()) ? Number(a.objectid) : -1;
        const T = lerTransform(a.transform);
        if (r.itens.length < 4096 && id >= 0 && T) {
          const pr = a.printable;
          r.itens.push({ objectid: id, T, arquivo: caminho ? chaveParte(caminho) : null, printable: pr == null ? true : !/^\s*(0|false)\s*$/i.test(pr) });
        }
        return;
      }
    }
    function processar(b, final) {
      let p = 0;
      const n = b.length;
      for (;;) {
        const i = b.indexOf(60, p);
        if (i < 0) { p = n; break; }
        if (i + 12 > n && !final) { p = i; break; }
        const c1 = b[i + 1];
        if (c1 === 33) {   // <!-- --> ou <![CDATA[ ]]>
          const ehCom = b[i + 2] === 45;
          let j = i + 4;
          for (;;) {
            j = b.indexOf(62, j);
            if (j < 0) break;
            if (ehCom ? (b[j - 1] === 45 && b[j - 2] === 45) : (b[j - 1] === 93 && b[j - 2] === 93)) break;
            j++;
          }
          if (j < 0) { if (final) throw falha(M0.invalido || MSG.estErro); p = i; break; }
          p = j + 1;
          continue;
        }
        let f = b.indexOf(62, i + 1);
        if (f < 0) { if (final) throw falha(M0.invalido || MSG.estErro); p = i; break; }
        if (c1 === 63) { p = f + 1; continue; }
        // aspas podem ter '>' dentro: confere a paridade das aspas até o '>'
        let aspas = 0;
        for (let k = i + 1; k < f; k++) if (b[k] === 34) aspas++;
        while (aspas % 2 === 1) {
          const g = b.indexOf(62, f + 1);
          if (g < 0) { f = -1; break; }
          for (let k = f; k < g; k++) if (b[k] === 34) aspas++;
          f = g;
        }
        if (f < 0) { if (final) throw falha(M0.invalido || MSG.estErro); p = i; break; }
        if (modo === 0 || c1 === 118 || c1 === 116 || c1 === 47) tag(b, i, f);
        p = f + 1;
      }
      return p;
    }
    const pedaco = p => {
      let b = p;
      if (resto && resto.length) { b = new Uint8Array(resto.length + p.length); b.set(resto); b.set(p, resto.length); }
      const usado = processar(b, false);
      resto = usado < b.length ? b.slice(usado) : null;
      if (resto && resto.length > 8 * 1024 * 1024) throw falha(M0.invalido || MSG.estErro);
    };
    const res = await otmPercorrerParte(zip, nome, pedaco, { limite: limiteBytes });
    if (!res.ok) throw falha(res.erro, res.codigo);
    if (resto && resto.length) processar(resto, true);
    void pilha;
    return r;
  }

  /* ======================================================================================================
     Fatias de uma peça: contornos (área, perímetro, ilhas, quinas, saliência) e grade por camada
     ====================================================================================================== */
  /* Camadas de um objeto: [{ z (topo), h }]. alturas: perfil de camada variável [z, h, z, h...] ou null; faixas:
     [{ min, max, h }] com altura própria. */
  function camadasDoObjeto(H, h0, h, perfil, faixas) {
    const r = [];
    if (!(H > 0)) return r;
    const hMin = 0.04;
    let z = Math.min(h0, H);
    r.push({ z, h: z });
    const alturaEm = zz => {
      if (perfil && perfil.length >= 4) {
        let hh = perfil[1];
        for (let k = 0; k + 1 < perfil.length; k += 2) if (perfil[k] <= zz + 1e-6) hh = perfil[k + 1];
        if (hh > 0.02) return hh;
      }
      if (faixas) for (const fx of faixas) if (zz >= fx.min - 1e-6 && zz < fx.max - 1e-6 && fx.h > 0.02) return fx.h;
      return h;
    };
    let guarda = 0;
    while (z < H - 1e-4 && guarda++ < 100000) {
      let hh = alturaEm(z);
      if (!(hh > 0.02)) hh = 0.2;
      if (z + hh > H - hMin * 0.5) hh = H - z;
      if (hh < hMin && r.length > 1) { r[r.length - 1].z = H; r[r.length - 1].h += hh; break; }
      z += hh;
      r.push({ z, h: hh });
    }
    return r;
  }

  /* Prepara a geometria de uma peça (instância) no mundo: vértices em Float64Array, triângulos orientados para fora,
     a extrusora e a pintura de cada triângulo. partes: [{ malha, M, neg, extrusora }]. */
  function montarPeca(partes) {
    let nv = 0, nt = 0;
    for (const p of partes) { nv += p.malha.nv; nt += p.malha.nt; }
    const V = new Float64Array(3 * nv), T = new Uint32Array(3 * nt), EX = new Uint8Array(nt), NEG = new Uint8Array(nt);
    let PI = null;
    let bv = 0, bt = 0;
    const caixa = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity };
    let abertas = 0;
    for (const p of partes) {
      const m = p.malha, A = p.M, vx = m.vx, tri = m.tri;
      for (let k = 0; k < m.nv; k++) {
        const x = vx[3 * k], y = vx[3 * k + 1], z = vx[3 * k + 2];
        const X = A[0] * x + A[3] * y + A[6] * z + A[9], Y = A[1] * x + A[4] * y + A[7] * z + A[10], Z = A[2] * x + A[5] * y + A[8] * z + A[11];
        V[3 * (bv + k)] = X; V[3 * (bv + k) + 1] = Y; V[3 * (bv + k) + 2] = Z;
        if (!p.neg) {
          if (X < caixa.x0) caixa.x0 = X; if (X > caixa.x1) caixa.x1 = X;
          if (Y < caixa.y0) caixa.y0 = Y; if (Y > caixa.y1) caixa.y1 = Y;
          if (Z < caixa.z0) caixa.z0 = Z; if (Z > caixa.z1) caixa.z1 = Z;
        }
      }
      const vira = (det3(A) < 0) !== !!p.neg;
      for (let t = 0; t < m.nt; t++) {
        let a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
        if (a >= m.nv || b >= m.nv || c >= m.nv) { a = b = c = 0; abertas++; }
        if (vira) { const s = b; b = c; c = s; }
        T[3 * (bt + t)] = a + bv; T[3 * (bt + t) + 1] = b + bv; T[3 * (bt + t) + 2] = c + bv;
        EX[bt + t] = p.extrusora;
        NEG[bt + t] = p.neg ? 1 : 0;
        if (m.pint && m.pint[t]) { if (!PI) PI = new Uint16Array(nt); PI[bt + t] = m.pint[t]; }
      }
      bv += m.nv; bt += m.nt;
    }
    return { V, T, EX, NEG, PI, nv, nt, caixa, ruins: abertas };
  }

  /* Volume (tetraedros com sinal), área e a área das faces de baixo por inclinação. */
  function medirPeca(P) {
    const V = P.V, T = P.T;
    let vol = 0, area = 0;
    for (let t = 0; t < P.nt; t++) {
      const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
      const ax = V[a], ay = V[a + 1], az = V[a + 2], bx = V[b], by = V[b + 1], bz = V[b + 2], cx = V[c], cy = V[c + 1], cz = V[c + 2];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    }
    return { volume: vol, area };
  }

  /* Arestas sem par (malha aberta): conta rápida por chave de aresta. */
  function arestasSoltas(P) {
    if (P.nt > 3000000) return 0;
    const mapa = new Map();
    const T = P.T, N = P.nv + 1;
    for (let t = 0; t < P.nt; t++) {
      for (let e = 0; e < 3; e++) {
        const a = T[3 * t + e], b = T[3 * t + (e + 1) % 3];
        if (a === b) continue;
        const k = a < b ? a * N + b : b * N + a, s = a < b ? 1 : -1;
        mapa.set(k, (mapa.get(k) || 0) + s);
      }
    }
    let soltas = 0;
    for (const v of mapa.values()) if (v !== 0) soltas++;
    return soltas;
  }

  /* Fatia uma peça. Devolve uma camada por altura com: área, perímetro, ilhas (contornos com área positiva), furos,
     quinas, comprimento de parede em saliência por quarto (1/4..4/4), comprimento por extrusora (pintura), e as frações
     da grade: topo, fundo, ponte, área de suporte. cfg = configuração efetiva do objeto. */
  function fatiarPeca(P, camadas, cfg, op) {
    const V = P.V, T = P.T, nt = P.nt;
    const n = camadas.length;
    // triângulos ordenados pela menor altura
    const zmin = new Float64Array(nt), zmax = new Float64Array(nt);
    for (let t = 0; t < nt; t++) {
      const a = V[3 * T[3 * t] + 2], b = V[3 * T[3 * t + 1] + 2], c = V[3 * T[3 * t + 2] + 2];
      zmin[t] = Math.min(a, b, c); zmax[t] = Math.max(a, b, c);
    }
    const ordem = new Uint32Array(nt);
    for (let t = 0; t < nt; t++) ordem[t] = t;
    ordem.sort((p, q) => zmin[p] - zmin[q]);
    const ativos = [];
    let prox = 0;
    // grade (bitmap)
    const cx = P.caixa, larg = Math.max(0.1, cx.x1 - cx.x0), prof = Math.max(0.1, cx.y1 - cx.y0);
    const orcamento = op.celular ? 4e6 : 1.6e7;
    let px = Math.sqrt(larg * prof * Math.max(1, n) / orcamento);
    px = lim(px, op.celular ? 0.35 : 0.25, 1.0);
    if (Math.sqrt(larg * prof * Math.max(1, n) / orcamento) > 1.0) op.gradeGrossa = true;
    const nx = Math.ceil(larg / px) + 3, ny = Math.ceil(prof / px) + 3, NPX = nx * ny;
    const gx0 = cx.x0 - px, gy0 = cx.y0 - px;
    // janela de bits por pixel: bit 0 = camada mais nova fatiada; avalia a camada que ficou kt camadas atrás
    const espessura = (k, esp, h) => Math.max(k, esp > 0 ? Math.ceil(esp / Math.max(h, 0.04) - 1e-6) : 0);
    const hsOrd = camadas.slice(1).map(c => c.h).sort((a, b) => a - b);
    const hRef = hsOrd.length ? hsOrd[Math.floor(hsOrd.length / 2)] : (camadas[0] ? camadas[0].h : 0.2);
    let kt = espessura(Math.round(num(cfg, 'top_shell_layers', 4)), num(cfg, 'top_shell_thickness', 0), hRef);
    let kb = espessura(Math.round(num(cfg, 'bottom_shell_layers', 3)), num(cfg, 'bottom_shell_thickness', 0), hRef);
    const vaso = ligado(cfg, 'spiral_mode');
    if (vaso) kt = 0;
    kt = lim(kt, 0, 20); kb = lim(kb, 0, 20);
    if (kt + kb > 30) kb = 30 - kt;   // a janela de bits tem 32 posições
    const JAN = new Uint32Array(NPX);
    const ultimoCheio = new Int32Array(NPX).fill(-1);   // última camada (já avaliada) em que o pixel tinha peça
    const atual = new Uint8Array(NPX), interior = new Uint8Array(NPX), aux = new Uint8Array(NPX), aux2 = new Uint8Array(NPX);
    const estado = new Uint8Array(NPX);   // classe do pixel na camada avaliada antes: 0 fora do miolo, 1 esparso, 2 sólido
    const classe = new Uint8Array(NPX);   // a mesma classe na camada avaliada agora
    function erodir(m, passos) {   // cruz e quadrado alternados (aproxima um disco)
      for (let passo = 0; passo < passos; passo++) {
        aux2.set(m);
        const quadrado = passo % 2 === 1;
        for (let j = 1; j < ny - 1; j++) {
          const base = j * nx;
          for (let ii = 1; ii < nx - 1; ii++) {
            const p = base + ii;
            if (!aux2[p]) continue;
            if (!aux2[p - 1] || !aux2[p + 1] || !aux2[p - nx] || !aux2[p + nx] ||
              (quadrado && (!aux2[p - nx - 1] || !aux2[p - nx + 1] || !aux2[p + nx - 1] || !aux2[p + nx + 1]))) m[p] = 0;
          }
        }
        for (let ii = 0; ii < nx; ii++) { m[ii] = 0; m[(ny - 1) * nx + ii] = 0; }
        for (let j = 0; j < ny; j++) { m[j * nx] = 0; m[j * nx + nx - 1] = 0; }
      }
    }
    function dilatar(m, passos, teto) {   // dilata em cruz, sem passar de teto (o miolo antes da abertura)
      for (let passo = 0; passo < passos; passo++) {
        aux2.set(m);
        for (let j = 1; j < ny - 1; j++) {
          const base = j * nx;
          for (let ii = 1; ii < nx - 1; ii++) {
            const p = base + ii;
            if (aux2[p] || !teto[p]) continue;
            if (aux2[p - 1] || aux2[p + 1] || aux2[p - nx] || aux2[p + nx]) m[p] = 1;
          }
        }
      }
    }
    const mascTopo = kt > 0 ? (((1 << kt) >>> 0) - 1) >>> 0 : 0;
    // suporte
    const sup = ligado(cfg, 'enable_support') || num(cfg, 'raft_layers', 0) > 0;
    const angSup = num(cfg, 'support_threshold_angle', 30) > 0 ? num(cfg, 'support_threshold_angle', 30) : 30;
    const cosSup = Math.cos(angSup * Math.PI / 180);
    const soMesa = ligado(cfg, 'support_on_build_plate_only');
    const supDif = new Float64Array(n + 2);   // área de suporte por camada (diferenças)
    let supInterface = 0, supColunas = 0;
    // saliências (faces de baixo, mais deitadas que o limite) por camada: [área projetada, cx, cy]
    const salPorCamada = [];
    if (sup) {
      const zt = camadas.map(c => c.z);
      for (let t = 0; t < nt; t++) {
        const a = 3 * T[3 * t], b = 3 * T[3 * t + 1], c = 3 * T[3 * t + 2];
        const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
        const nX = uy * vz - uz * vy, nY = uz * vx - ux * vz, nZ = ux * vy - uy * vx;
        const nn = Math.sqrt(nX * nX + nY * nY + nZ * nZ);
        if (!(nn > 0) || nZ >= 0 || -nZ / nn < cosSup) continue;
        const zc = (V[a + 2] + V[b + 2] + V[c + 2]) / 3;
        if (zc < (camadas[0] ? camadas[0].z : 0.2) + 1e-6) continue;   // no chão
        // camada desta face (a primeira com topo acima do centro)
        let lo = 0, hi = zt.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (zt[mid] < zc) lo = mid + 1; else hi = mid; }
        (salPorCamada[lo] || (salPorCamada[lo] = [])).push(-nZ / 2, (V[a] + V[b] + V[c]) / 3, (V[a + 1] + V[b + 1] + V[c + 1]) / 3);
      }
    }
    // espessura das paredes, para tirar a faixa das paredes da grade
    const nParedes = vaso ? 1 : Math.max(0, Math.round(num(cfg, 'wall_loops', 2)));
    const bico = num(cfg, 'nozzle_diameter', 0.4);
    const largura = k => { const v = num(cfg, k, 0); const pct = ehPct(cfg, k); const lw = num(cfg, 'line_width', 0.42); return v > 0 ? (pct ? v / 100 * bico : v) : (lw > 0 ? lw : bico * 1.05); };
    const wO = largura('outer_wall_line_width'), wI = largura('inner_wall_line_width');
    const espParedes = nParedes > 0 ? wO + (nParedes - 1) * wI : 0;
    const passosErosao = Math.max(1, Math.round(espParedes / px));
    const res = [];
    // segmentos da camada atual
    let sx1 = new Float64Array(4096), sy1 = new Float64Array(4096), sx2 = new Float64Array(4096), sy2 = new Float64Array(4096);
    let sIni = new Float64Array(4096), sFim = new Float64Array(4096), sTri = new Uint32Array(4096);
    const ehPintada = !!P.PI;
    const NV1 = P.nv + 1;
    for (let i = 0; i < n + kt; i++) {
      // ---- fatia a camada i (se existe) e põe na janela
      if (i < n) {
        const c = camadas[i], zc = c.z - c.h / 2;
        while (prox < nt && zmin[ordem[prox]] <= zc) { ativos.push(ordem[prox]); prox++; }
        let ns = 0;
        let w = 0;
        for (let r = 0; r < ativos.length; r++) {
          const t = ativos[r];
          if (zmax[t] < zc) continue;
          ativos[w++] = t;
          if (zmax[t] <= zc) continue;   // todo abaixo (ou tocando)
          const ia = T[3 * t], ib = T[3 * t + 1], ic = T[3 * t + 2];
          const za = V[3 * ia + 2], zb = V[3 * ib + 2], zcc = V[3 * ic + 2];
          const aa = za > zc, ab = zb > zc, ac = zcc > zc;
          if (aa === ab && ab === ac) continue;
          // aresta que desce (de cima para baixo) e a que sobe, na ordem a->b->c->a
          let dI = -1, dJ = -1, uI = -1, uJ = -1;
          const ver = (p, q, ap, aq) => { if (ap && !aq) { dI = p; dJ = q; } else if (!ap && aq) { uI = p; uJ = q; } };
          ver(ia, ib, aa, ab); ver(ib, ic, ab, ac); ver(ic, ia, ac, aa);
          if (dI < 0 || uI < 0) continue;
          const corte = (p, q) => {
            const zp = V[3 * p + 2], zq = V[3 * q + 2], s = (zc - zp) / (zq - zp);
            return [V[3 * p] + s * (V[3 * q] - V[3 * p]), V[3 * p + 1] + s * (V[3 * q + 1] - V[3 * p + 1])];
          };
          const A1 = corte(dI, dJ), A2 = corte(uI, uJ);
          if (ns >= sx1.length) {
            const g = x => { const nn = new (x.constructor)(x.length * 2); nn.set(x); return nn; };
            sx1 = g(sx1); sy1 = g(sy1); sx2 = g(sx2); sy2 = g(sy2); sIni = g(sIni); sFim = g(sFim); sTri = g(sTri);
          }
          sx1[ns] = A1[0]; sy1[ns] = A1[1]; sx2[ns] = A2[0]; sy2[ns] = A2[1];
          sIni[ns] = dI < dJ ? dI * NV1 + dJ : dJ * NV1 + dI;
          sFim[ns] = uI < uJ ? uI * NV1 + uJ : uJ * NV1 + uI;
          sTri[ns] = t;
          ns++;
        }
        ativos.length = w;
        // ---- contornos: encadeia pelos lados (aresta onde um segmento termina = onde o próximo começa)
        let area = 0, perim = 0, ilhas = 0, furos = 0, quinas = 0, abertos = 0, aIlhas = 0, aFuros = 0, pIlhas = 0, pFuros = 0;
        const sal = [0, 0, 0, 0];
        let fvs = 0;
        const porExt = new Map();
        const comeco = new Map();
        for (let s = 0; s < ns; s++) comeco.set(sIni[s], s);
        const usado = new Uint8Array(ns);
        const hCam = c.h;
        for (let s0 = 0; s0 < ns; s0++) {
          if (usado[s0]) continue;
          let s = s0, a = 0, L = 0, q = 0, k = 0, fechado = false;
          let dxAnt = 0, dyAnt = 0, primeiroDx = 0, primeiroDy = 0;
          while (s !== undefined && !usado[s] && k < 10000000) {
            usado[s] = 1; k++;
            const x1 = sx1[s], y1 = sy1[s], x2 = sx2[s], y2 = sy2[s];
            a += (x1 * y2 - x2 * y1) / 2;
            const dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
            L += len;
            if (len > 1e-9) {
              if (k === 1) { primeiroDx = dx / len; primeiroDy = dy / len; } else {
                const cos = (dxAnt * dx + dyAnt * dy) / len;
                if (cos < 0.5) q++;   // vira mais de 60 graus
              }
              dxAnt = dx / len; dyAnt = dy / len;
            }
            // saliência da parede: inclinação da face do triângulo
            const t = sTri[s];
            const ia = 3 * T[3 * t], ib = 3 * T[3 * t + 1], ic = 3 * T[3 * t + 2];
            const ux = V[ib] - V[ia], uy = V[ib + 1] - V[ia + 1], uz = V[ib + 2] - V[ia + 2], vx = V[ic] - V[ia], vy = V[ic + 1] - V[ia + 1], vz = V[ic + 2] - V[ia + 2];
            const nX = uy * vz - uz * vy, nY = uz * vx - ux * vz, nZ = ux * vy - uy * vx;
            const nn = Math.sqrt(nX * nX + nY * nY + nZ * nZ);
            if (nn > 0 && nZ < 0 && len > 0) {
              const sz = -nZ / nn, hor = Math.sqrt(Math.max(1e-12, 1 - sz * sz));
              const frac = hCam * (sz / hor) / wO;   // parte da linha sem apoio
              if (frac > 0.25) sal[frac >= 1 ? 3 : frac >= 0.75 ? 2 : frac >= 0.5 ? 1 : 0] += len;
            } else if (nn > 0 && nZ > OTM_ESTIMAR.material.fvsMinNz * nn && len > 0 && kt > 0) {
              // topo inclinado: o fatiador põe sólido numa faixa de kt × deslocamento por camada logo dentro das paredes
              // ("floating vertical shell"); a grade só vê o que passa da faixa das paredes
              const sz = nZ / nn, hor = Math.sqrt(Math.max(1e-12, 1 - sz * sz));
              fvs += len * Math.min(kt * hCam * sz / hor, espParedes);
            }
            if (ehPintada || P.EX[t] !== 1) {
              let ex = P.EX[t];
              const pm = ehPintada ? P.PI[t] : 0;
              if (pm && pm !== 0x8000) {
                let cont = 0;
                for (let e = 0; e < 16; e++) if (pm & (1 << e)) cont++;
                for (let e = 0; e < 16; e++) if (pm & (1 << e)) { const ee = e === 0 ? ex : e; porExt.set(ee, (porExt.get(ee) || 0) + len / cont); }
              } else porExt.set(ex, (porExt.get(ex) || 0) + len);
            } else porExt.set(1, (porExt.get(1) || 0) + len);
            const nxt = comeco.get(sFim[s]);
            if (nxt === s0) { fechado = true; const cos = dxAnt * primeiroDx + dyAnt * primeiroDy; if (cos < 0.5) q++; break; }
            s = nxt;
          }
          area += a; perim += L; quinas += q;
          if (!fechado) abertos++;
          if (a > 1e-6) { ilhas++; aIlhas += a; pIlhas += L; } else if (a < -1e-6) { furos++; aFuros -= a; pFuros += L; }
        }
        res.push({ z: c.z, h: c.h, area: Math.max(0, area), perim, ilhas, furos, aIlhas, aFuros, pIlhas, pFuros, quinas, abertos, sal, porExt, fvs,
          fTopoSup: 0, fSol: 0, fFundoSup: 0, fPonteExt: 0, fPonteInt: 0, fEsp: 0, fFino: 0, nInterior: 0, supArea: 0 });
        // ---- grade: preenchimento pela regra do enrolamento (nonzero), linha a linha
        atual.fill(0);
        if (ns) {
          const cont = new Int32Array(ny + 1);
          for (let s = 0; s < ns; s++) {
            const ya = sy1[s], yb = sy2[s];
            if (ya === yb) continue;
            let j0 = Math.ceil((Math.min(ya, yb) - gy0) / px - 0.5), j1 = Math.ceil((Math.max(ya, yb) - gy0) / px - 0.5) - 1;
            j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
            for (let j = j0; j <= j1; j++) cont[j + 1]++;
          }
          for (let j = 0; j < ny; j++) cont[j + 1] += cont[j];
          const tot = cont[ny];
          const xs = new Float64Array(tot), ds = new Int8Array(tot), pos = cont.slice(0, ny);
          for (let s = 0; s < ns; s++) {
            const xa = sx1[s], ya = sy1[s], xb = sx2[s], yb = sy2[s];
            if (ya === yb) continue;
            let j0 = Math.ceil((Math.min(ya, yb) - gy0) / px - 0.5), j1 = Math.ceil((Math.max(ya, yb) - gy0) / px - 0.5) - 1;
            j0 = Math.max(0, j0); j1 = Math.min(ny - 1, j1);
            const d = yb > ya ? -1 : 1;
            for (let j = j0; j <= j1; j++) {
              const yc = gy0 + (j + 0.5) * px, s2 = (yc - ya) / (yb - ya);
              const k = pos[j]++;
              xs[k] = xa + s2 * (xb - xa); ds[k] = d;
            }
          }
          for (let j = 0; j < ny; j++) {
            const a0 = cont[j], a1 = cont[j + 1];
            if (a1 - a0 < 2) continue;
            // ordena o trecho (inserção: poucos cruzamentos por linha)
            for (let k = a0 + 1; k < a1; k++) {
              const xv = xs[k], dv = ds[k];
              let m = k - 1;
              while (m >= a0 && xs[m] > xv) { xs[m + 1] = xs[m]; ds[m + 1] = ds[m]; m--; }
              xs[m + 1] = xv; ds[m + 1] = dv;
            }
            let wind = 0;
            for (let k = a0; k < a1 - 1; k++) {
              wind += ds[k];
              if (wind > 0) {
                const i0 = Math.max(0, Math.ceil((xs[k] - gx0) / px - 0.5)), i1 = Math.min(nx - 1, Math.ceil((xs[k + 1] - gx0) / px - 0.5) - 1);
                const base = j * nx;
                for (let ii = i0; ii <= i1; ii++) atual[base + ii] = 1;
              }
            }
          }
        }
        for (let p = 0; p < NPX; p++) JAN[p] = ((JAN[p] << 1) | atual[p]) >>> 0;
      } else {
        for (let p = 0; p < NPX; p++) JAN[p] = (JAN[p] << 1) >>> 0;
      }
      // ---- avalia a camada e = i - kt (já tem as kt camadas de cima na janela)
      const e = i - kt;
      if (e < 0 || e >= n) continue;
      const bitE = kt;   // posição da camada e na janela
      // miolo = peça erodida pela faixa das paredes (cruz e quadrado alternados), depois aberto (erode e dilata 1
      // pixel): o que some na abertura é estreito demais para o preenchimento (vira parede ou preenchimento de vão)
      for (let p = 0; p < NPX; p++) interior[p] = (JAN[p] >>> bitE) & 1;
      erodir(interior, passosErosao);
      let nE1 = 0;
      for (let p = 0; p < NPX; p++) nE1 += interior[p];
      aux.set(interior);
      erodir(interior, 1);
      dilatar(interior, 1, aux);
      const mascFundo = kb > 0 ? ((((1 << kb) >>> 0) - 1) << (bitE + 1)) >>> 0 : 0;
      const bitCima = bitE - 1, bitBaixo = bitE + 1;
      let nI = 0, nTopoSup = 0, nSol = 0, nFundoSup = 0, nPonteExt = 0, nPonteInt = 0, nEsp = 0, nCheio = 0;
      for (let p = 0; p < NPX; p++) {
        const jv = JAN[p];
        if ((jv >>> bitE) & 1) nCheio++;
        if (!interior[p]) { classe[p] = 0; continue; }
        nI++;
        const topo = kt > 0 && ((jv & mascTopo) >>> 0) !== mascTopo;
        const fundo = e < kb || (kb > 0 && ((jv & mascFundo) >>> 0) !== mascFundo);
        if (fundo) {
          if (e === 0) nFundoSup++;
          else if (!((jv >>> bitBaixo) & 1)) nPonteExt++;   // sobre o ar: ponte
          else nSol++;
          classe[p] = 2;
        } else if (topo) {
          if (bitCima >= 0 && !((jv >>> bitCima) & 1)) nTopoSup++;
          else if (estado[p] === 1) nPonteInt++;   // primeira camada sólida sobre o preenchimento: ponte interna
          else nSol++;
          classe[p] = 2;
        } else { nEsp++; classe[p] = 1; }
      }
      // borda entre o sólido e o esparso (o fatiador alarga o sólido para dentro do esparso)
      let borda = 0;
      for (let j = 0; j < ny - 1; j++) {
        const base = j * nx;
        for (let ii = 0; ii < nx - 1; ii++) {
          const p = base + ii, a = classe[p], b = classe[p + 1], c2 = classe[p + nx];
          if ((a === 1 && b === 2) || (a === 2 && b === 1)) borda++;
          if ((a === 1 && c2 === 2) || (a === 2 && c2 === 1)) borda++;
        }
      }
      estado.set(classe);
      const R = res[e];
      R.nInterior = nI; R.nCheio = nCheio; R.borda = borda * px;
      R.fFino = nE1 > 0 ? lim(1 - nI / nE1, 0, 1) : (R.area > 0 ? 1 : 0);
      if (nI) {
        R.fTopoSup = nTopoSup / nI; R.fSol = nSol / nI; R.fFundoSup = nFundoSup / nI; R.fPonteExt = nPonteExt / nI;
        R.fPonteInt = nPonteInt / nI; R.fEsp = nEsp / nI;
      } else {   // grade grossa demais para o miolo: tudo sólido nas camadas de topo e fundo, senão esparso
        const ehFundo = e < kb, ehTopo = e >= n - kt;
        R.fFundoSup = e === 0 ? 1 : 0; R.fSol = !R.fFundoSup && (ehFundo || ehTopo) ? 1 : 0; R.fEsp = R.fFundoSup || R.fSol ? 0 : 1;
        R.fTopoSup = 0; R.fPonteExt = 0; R.fPonteInt = 0;
      }
      // suporte: colunas embaixo das saliências desta camada até a peça de baixo (ou a mesa)
      const lista = salPorCamada[e];
      if (lista) {
        for (let k = 0; k < lista.length; k += 3) {
          const A = lista[k], ii = Math.floor((lista[k + 1] - gx0) / px), jj = Math.floor((lista[k + 2] - gy0) / px);
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
          const de = ultimoCheio[jj * nx + ii];
          if (soMesa && de >= 0) continue;
          const a0 = de + 1, a1 = e - 1;
          if (a1 < a0) continue;
          supDif[a0] += A; supDif[a1 + 1] -= A;
          supInterface += A; supColunas++;
          if (a1 >= 0 && res[a1]) res[a1].contatoAqui = (res[a1].contatoAqui || 0) + A;
        }
      }
      for (let p = 0; p < NPX; p++) if ((JAN[p] >>> bitE) & 1) ultimoCheio[p] = e;
    }
    let acc = 0;
    let supTotal = 0;
    for (let e = 0; e < n; e++) { acc += supDif[e]; res[e].supArea = Math.max(0, acc); supTotal += res[e].supArea; }
    return { camadas: res, px, kt, kb, supInterface, supColunas, supTotal, vaso };
  }

  /* ======================================================================================================
     Linhas, peso e tempo de cada camada de um objeto
     ====================================================================================================== */
  function tempoSegmento(c, v, a, vj) {   // trecho de comprimento c entre duas juntas a vj (0 = parado nas pontas)
    if (!(c > 0) || !(v > 0)) return 0;
    if (!(a > 0)) return c / v;
    const j = vj > 0 ? Math.min(vj, v) : 0;
    if (c >= (v * v - j * j) / a) return c / v + (v - j) * (v - j) / (a * v);
    return 2 * (Math.sqrt(j * j + a * c) - j) / a;
  }
  /* Trecho típico do preenchimento esparso (mm entre paradas): o giroide e a colmeia são curvas em trechos curtos, que
     a aceleração não deixa chegar à velocidade (medido nos G-codes: 4,5 mm a 3%, 2,4 mm a 10%, 1 mm a 40%); os padrões
     de linhas retas vão de parede a parede (metade da corda média do miolo). */
  function trechoPadrao(padrao, d, corda) {
    const dd = Math.max(0.01, d || 0.15), meia = Math.max(0.5, corda * 0.5);
    if (/gyroid/i.test(padrao)) return Math.min(meia, lim(4.5 * Math.pow(dd / 0.03, -0.557), 0.6, 10));
    if (/honeycomb/i.test(padrao)) return Math.min(meia, lim(1.6 * Math.pow(dd / 0.25, -0.5), 0.6, 10));
    if (/crosshatch/i.test(padrao)) return Math.min(meia, lim(2.6 * Math.pow(dd / 0.2, -0.5), 0.6, 10));
    if (/lightning|hilbert|archimedean|octagram/i.test(padrao)) return Math.min(meia, 2);
    return Math.max(1, meia);
  }
  function tempoLinhas(L, v, a, trecho, vj) {   // L mm em trechos de "trecho" mm
    if (!(L > 0)) return 0;
    const t = Math.max(trecho, 0.5);
    return (L / t) * tempoSegmento(t, v, a, vj);
  }

  /* Parâmetros do objeto (larguras, velocidades, acelerações, densidade, material) */
  function parametros(cfg, nFil) {
    const bico = num(cfg, 'nozzle_diameter', 0.4);
    const lw = num(cfg, 'line_width', 0) > 0 ? (ehPct(cfg, 'line_width') ? num(cfg, 'line_width', 105) / 100 * bico : num(cfg, 'line_width', 0.42)) : bico * 1.05;
    const larg = k => { const v = num(cfg, k, 0); return v > 0 ? (ehPct(cfg, k) ? v / 100 * bico : v) : lw; };
    const acel0 = num(cfg, 'default_acceleration', 6000) > 0 ? num(cfg, 'default_acceleration', 6000) : 6000;
    const acelMax = num(cfg, 'machine_max_acceleration_extruding', 0) > 0 ? num(cfg, 'machine_max_acceleration_extruding', 0) : 20000;
    const acel = k => {
      const v = num(cfg, k, 0);
      const r = v > 0 ? (ehPct(cfg, k) ? v / 100 * acel0 : v) : acel0;
      return Math.min(r, acelMax);
    };
    const vel = (k, def) => { const v = num(cfg, k, def); return v > 0 ? v : def; };
    const dens = String(texto(cfg, 'sparse_infill_density', '15%')).replace('%', '');
    return {
      bico, wO: larg('outer_wall_line_width'), wI: larg('inner_wall_line_width'), wS: larg('sparse_infill_line_width'),
      wSol: larg('internal_solid_infill_line_width'), wT: larg('top_surface_line_width'), w0: larg('initial_layer_line_width'),
      wSup: larg('support_line_width'),
      paredes: Math.max(0, Math.round(num(cfg, 'wall_loops', 2))),
      densidade: lim(parseFloat(dens) / 100 || 0, 0, 1), padrao: texto(cfg, 'sparse_infill_pattern', 'grid'),
      vO: vel('outer_wall_speed', 200), vI: vel('inner_wall_speed', 300), vS: vel('sparse_infill_speed', 270),
      vSol: vel('internal_solid_infill_speed', 250), vT: vel('top_surface_speed', 200), vGap: vel('gap_infill_speed', 250),
      vPonte: vel('bridge_speed', 50), vSup: vel('support_speed', 150), vSupI: vel('support_interface_speed', 80),
      v0: vel('initial_layer_speed', 50), v0i: vel('initial_layer_infill_speed', 105), vViagem: vel('travel_speed', 500),
      vSal: [num(cfg, 'overhang_1_4_speed', 0), num(cfg, 'overhang_2_4_speed', 50), num(cfg, 'overhang_3_4_speed', 30), num(cfg, 'overhang_4_4_speed', 10)],
      salLigado: !/^\s*(0|false)\s*$/i.test(texto(cfg, 'enable_overhang_speed', '1')),
      aO: acel('outer_wall_acceleration'), aI: acel('inner_wall_acceleration'), aS: acel('sparse_infill_acceleration'),
      aSol: acel('internal_solid_infill_acceleration'), aT: acel('top_surface_acceleration'), a0: acel('initial_layer_acceleration'),
      aViagem: Math.min(num(cfg, 'travel_acceleration', 10000) > 0 ? num(cfg, 'travel_acceleration', 10000) : 10000,
        num(cfg, 'machine_max_acceleration_travel', 0) > 0 ? num(cfg, 'machine_max_acceleration_travel', 0) : 20000),
      aDef: Math.min(acel0, acelMax),
      vMaxMaq: num(cfg, 'machine_max_speed_x', 0) > 0 ? num(cfg, 'machine_max_speed_x', 0) : 1000,
      suporte: ligado(cfg, 'enable_support') || num(cfg, 'raft_layers', 0) > 0,
      arvore: /tree/i.test(texto(cfg, 'support_type', 'normal(auto)')),
      espacoSup: num(cfg, 'support_base_pattern_spacing', 2.5) > 0 ? num(cfg, 'support_base_pattern_spacing', 2.5) : 2.5,
      espacoSupI: num(cfg, 'support_interface_spacing', 0.5) >= 0 ? num(cfg, 'support_interface_spacing', 0.5) : 0.5,
      criticas: ligado(cfg, 'support_critical_regions_only'),
      ancora: (() => {   // comprimento da âncora do preenchimento (mm): sparse_infill_anchor (% da largura ou mm), até o máximo
        const w = larg('sparse_infill_line_width');
        const a = num(cfg, 'sparse_infill_anchor', 400), mx = num(cfg, 'sparse_infill_anchor_max', 20);
        // sem a chave (STL sem perfil, 3MF sem configuração): o padrão é 400% da largura, não 400 mm
        const mm = bruto(cfg, 'sparse_infill_anchor') == null || ehPct(cfg, 'sparse_infill_anchor') ? a / 100 * w : a;
        return Math.max(0, Math.min(mm, mx > 0 ? mx : mm));
      })(),
      camadasSupI: Math.max(0, Math.round(num(cfg, 'support_interface_top_layers', 2))),
      passarFerro: !/^\s*(no ironing|none|0|)\s*$/i.test(texto(cfg, 'ironing_type', 'no ironing')),
      vFerro: vel('ironing_speed', 30), espFerro: num(cfg, 'ironing_spacing', 0.1) > 0 ? num(cfg, 'ironing_spacing', 0.1) : 0.1,
      brim: texto(cfg, 'brim_type', 'auto_brim'), larguraBrim: Math.max(0, num(cfg, 'brim_width', 5)),
      nFil,
    };
  }

  const espacamento = (w, h) => Math.max(0.05, w - h * (1 - Math.PI / 4));

  /* Tempo das camadas de uma placa: em cada camada, as linhas (tv: paredes externa e interna, esparso, sólido, topo,
     fundo, ponte, suporte, passar a ferro) com os multiplicadores calibrados, os deslocamentos (por camada e por ilha), o
     tempo mínimo de camada do filamento (o fatiador desacelera as linhas até ele, sem passar da velocidade mínima) e as
     trocas de cor (tempo fixo mais a purga). A calibração usa a mesma conta. */
  function tempoDasCamadas(camadas, K, km) {
    const T = K.tempo, mult = [T.paredeExterna, T.paredeInterna, T.esparso, T.solido, T.topo, T.fundo, T.ponte, T.suporte, 1];
    let soma = 0, trocas = 0;
    for (const c of camadas) {
      let t = 0;
      for (let k = 0; k < 9; k++) t += c.tv[k] * mult[k];
      // no modo vaso a parede sobe sem parar: sem troca de camada nem deslocamento entre camadas
      const tViagem = c.vaso ? 0 : (km.porCamada + km.porIlha * c.ilhas + (c.tv[7] > 0 ? T.porCamadaSuporte : 0)) * T.viagem;
      let tc = t;
      if (c.tMin > 0 && t + tViagem * T.viagemConta < c.tMin) tc = Math.max(t, Math.min(c.tMin - tViagem * T.viagemConta, c.tLento / Math.max(c.vMin, 1)));
      soma += tc + tViagem;
      if (c.tr > 0) trocas += c.tr * (km.troca + km.porTroca * c.purga);
    }
    return { camadas: soma, trocas };
  }

  /* Contas de um objeto (todas as camadas): devolve por camada { z, h, t (s, sem tempo mínimo), vol: { porExtrusora },
     linhas (mm extrudados), ilhas } e os totais por tipo de linha (para a calibração). */
  function contarObjeto(fat, cfg, par, extrusoraBase, filamentos, totais) {
    const out = [];
    const K = OTM_ESTIMAR;
    const kPad = K.padrao[par.padrao] != null ? K.padrao[par.padrao] : 1;
    const nC = fat.camadas.length;
    // suporte do objeto: árvore ~ área de contato; normal ~ contato e volume das colunas (calibrado), repartido nas camadas
    let supColuna = 0;
    for (const C of fat.camadas) supColuna += C.supArea * C.h;
    const contato = fat.supInterface || 0;
    const volSupObjeto = !par.suporte ? 0 : par.arvore ? K.material.arvoreContato * contato
      : K.material.normalContato * contato + K.material.normalColuna * supColuna;
    for (let e = 0; e < nC; e++) {
      const C = fat.camadas[e];
      const h = C.h, prim = e === 0;
      const ext0 = extrusoraBase;
      const fil = filamentos[Math.max(0, Math.min(filamentos.length - 1, ext0 - 1))];
      const mvs = fil.mvs > 0 ? fil.mvs : 12;
      const capV = (v, w) => Math.min(v, mvs / (espacamento(w, h) * h), par.vMaxMaq);
      // paredes: faixa = perímetro × espessura com o desconto das voltas (ilhas e furos), limitada à área
      const nP = fat.vaso ? 1 : par.paredes;
      const wO = prim ? par.w0 : par.wO, wI = prim ? par.w0 : par.wI;
      const sO = espacamento(wO, h), sI = espacamento(wI, h);
      let compO = 0, compI = 0, faixa = 0;
      if (nP > 0 && C.perim > 0) {
        const chi = C.ilhas - C.furos;
        compO = Math.max(0, C.perim - 2 * Math.PI * chi * sO / 2);
        for (let k = 1; k < nP; k++) compI += Math.max(0, C.perim - 2 * Math.PI * chi * (sO + (k - 0.5) * sI));
        faixa = compO * sO + compI * sI;
        if (faixa > C.area && faixa > 0) { const f = C.area / faixa; compO *= f; compI *= f; faixa = C.area; }
      }
      // miolo estreito demais para o preenchimento vira parede (o Arachne alarga as paredes ou preenche o vão)
      const miolo0 = Math.max(0, C.area - faixa);
      const fino = fat.vaso ? 0 : miolo0 * lim(C.fFino || 0, 0, 1);
      faixa += fino;
      const interior = miolo0 - fino;
      // topo, fundo, pontes, esparso (frações da grade) e a faixa sólida dos topos inclinados
      let aTopoSup = 0, aSol = 0, aFundo = 0, aPonte = 0, aEsp = 0;
      if (fat.vaso) {
        if (e < fat.kb) aFundo = interior;   // fundo do vaso
      } else if (prim) aFundo = interior;
      else {
        aTopoSup = interior * C.fTopoSup;
        aSol = interior * C.fSol;
        aFundo = interior * (C.fFundoSup || 0);
        aPonte = interior * (C.fPonteExt + C.fPonteInt);
        aEsp = interior * C.fEsp;
        const fvs = Math.min(aEsp, (C.fvs || 0) * K.material.faixaTopo);
        aEsp -= fvs; aSol += fvs;
        const alarga = Math.min(aEsp, (C.borda || 0) * K.material.alarga);   // o sólido entra um pouco no esparso
        aEsp -= alarga; aSol += alarga;
      }
      const dens = fat.vaso ? 0 : par.densidade;
      // volumes (mm³)
      const volParede = faixa * h * K.material.parede;
      const volSol = (aSol + aTopoSup + aFundo) * h * K.material.solido;
      const volPonte = aPonte * h * K.material.ponte;
      // âncoras do preenchimento ao longo das paredes (cobrem parte do contorno do miolo)
      const sAnc = espacamento(prim ? par.w0 : par.wS, h);
      // (com o preenchimento cheio não sobra parede livre para âncora: cai com a densidade)
      const cobre = dens > 0 ? Math.min(1, par.ancora * dens / (Math.max(par.wS, 0.1) * Math.SQRT2)) * Math.max(0, 1 - dens) : 0;
      const contornoEsp = interior > 0 ? C.perim * Math.min(1, aEsp / interior) : 0;
      const volAnc = contornoEsp * cobre * sAnc * h * K.material.ancora;
      const volEsp = aEsp * h * dens * kPad * K.material.esparso + volAnc;
      // suporte desta camada
      let volSup = 0, compSup = 0;
      if (par.suporte && C.supArea > 0 && supColuna > 0) {
        const sS = espacamento(par.wSup, h);
        volSup = volSupObjeto * (C.supArea * h / supColuna);
        compSup = volSup / (sS * h);
      }
      // comprimentos para o tempo
      const sS = espacamento(prim ? par.w0 : par.wS, h), sSol = espacamento(prim ? par.w0 : par.wSol, h), sT = espacamento(par.wT, h);
      const compSol = aSol / sSol, compTopo = aTopoSup / sT, compFundo = aFundo / sSol;
      const compPonte = aPonte / K.ponteEspaco;
      const compEsp = volEsp / (sS * h);
      // tempos (física: comprimento / velocidade, aceleração por trecho)
      const T = K.tempo;
      const ilhas = Math.max(1, C.ilhas);
      const vO = capV(prim ? par.v0 : par.vO, wO), vI = capV(prim ? par.v0 : par.vI, wI);
      const aO = prim ? par.a0 : par.aO, aI = prim ? par.a0 : par.aI;
      const voltas = ilhas + C.furos;
      const trechoParede = C.perim > 0 ? C.perim / Math.max(1, C.quinas + voltas) : 1;
      let tO = 0;
      if (compO > 0) {
        // parede em saliência mais devagar (quartos 2/4..4/4); o resto na velocidade da parede externa
        let resto = compO;
        if (par.salLigado && !prim) for (let q = 1; q < 4; q++) {
          const ls = Math.min(resto, C.sal[q] * (compO / Math.max(C.perim, 1e-9)));
          const vq = par.vSal[q] > 0 ? Math.min(par.vSal[q], vO) : vO;
          tO += tempoLinhas(ls, vq, aO, trechoParede);
          resto -= ls;
        }
        tO += tempoLinhas(resto, vO, aO, trechoParede);
      }
      const tI = tempoLinhas(compI, vI, aI, trechoParede);
      // preenchimento: trechos do tamanho da largura típica do miolo
      const corda = interior > 0 && C.perim > 0 ? Math.max(1, Math.PI * interior / Math.max(C.perim, 1e-9)) : 2;
      const vS = capV(prim ? par.v0i : par.vS, prim ? par.w0 : par.wS), vSol = capV(prim ? par.v0i : par.vSol, prim ? par.w0 : par.wSol);
      const vT = capV(par.vT, par.wT), vPonte = capV(par.vPonte, par.bico);
      const acS = prim ? par.a0 : par.aS, acSol = prim ? par.a0 : par.aSol;
      const curvo = /gyroid|honeycomb|crosshatch|lightning|hilbert|archimedean|octagram/i.test(par.padrao);
      const tEsp = tempoLinhas(compEsp, vS, acS, trechoPadrao(par.padrao, dens, corda), curvo ? K.tempo.juntaCurva : 0);
      const tSol = tempoLinhas(compSol, vSol, acSol, corda);
      const tTopo = tempoLinhas(compTopo, vT, par.aT, corda);
      const tFundo = tempoLinhas(compFundo, prim ? capV(par.v0i, par.w0) : vSol, prim ? par.a0 : acSol, corda);
      const tPonte = tempoLinhas(compPonte, vPonte, par.aDef, corda);
      const tSup = compSup > 0 ? tempoLinhas(compSup, capV(par.vSup, par.wSup), par.aDef, 5) : 0;
      const tFerro = par.passarFerro && aTopoSup > 0 ? tempoLinhas(aTopoSup / par.espFerro, par.vFerro, par.aT, corda) : 0;
      const tExtr = tO * T.paredeExterna + tI * T.paredeInterna + tEsp * T.esparso + tSol * T.solido + tTopo * T.topo + tFundo * T.fundo +
        tPonte * T.ponte + tSup * T.suporte + tFerro;
      // material por extrusora (pintura: a parte pintada vai para a outra extrusora, pela fração do contorno)
      const volTotal = volParede + volSol + volPonte + volEsp;
      const porExt = new Map();
      let somaExt = 0;
      for (const v of C.porExt.values()) somaExt += v;
      if (somaExt > 0 && (C.porExt.size > 1 || !C.porExt.has(ext0))) {
        for (const [ex, l] of C.porExt) {
          const e2 = ex === 1 && !C.porExt.has(ext0) && ext0 !== 1 ? ext0 : ex;
          porExt.set(e2, (porExt.get(e2) || 0) + volTotal * l / somaExt);
        }
      } else porExt.set(ext0, volTotal);
      const supExt = Math.round(num(cfg, 'support_filament', 0)) > 0 ? Math.round(num(cfg, 'support_filament', 0)) : ext0;
      const supExtI = Math.round(num(cfg, 'support_interface_filament', 0)) > 0 ? Math.round(num(cfg, 'support_interface_filament', 0)) : supExt;
      if (volSup > 0) {
        const vI = supExtI !== supExt && C.contatoAqui ? Math.min(volSup, C.contatoAqui * par.camadasSupI * h * 0.45) : 0;
        porExt.set(supExt, (porExt.get(supExt) || 0) + volSup - vI);
        if (vI > 0) porExt.set(supExtI, (porExt.get(supExtI) || 0) + vI);
      }
      out.push({ z: C.z, h, vaso: fat.vaso && e >= fat.kb, t: tExtr, tv: [tO, tI, tEsp, tSol, tTopo, tFundo, tPonte, tSup, tFerro], tLento: (compO + compI + compEsp + compSol + compTopo + compFundo + compPonte + compSup), ilhas, voltas,
        porExt, extrusoras: new Set(porExt.keys()), area: C.area, perim: C.perim });
      if (totais) {
        totais.volParede += volParede; totais.volSol += volSol; totais.volPonte += volPonte; totais.volEsp += volEsp; totais.volSup += volSup;
        totais.tO += tO; totais.tI += tI; totais.tEsp += tEsp; totais.tSol += tSol; totais.tTopo += tTopo; totais.tFundo += tFundo;
        totais.tPonte += tPonte; totais.tSup += tSup; totais.compO += compO; totais.compI += compI; totais.compEsp += compEsp;
        totais.compSol += compSol + compTopo + compFundo; totais.compSup += compSup; totais.ilhas += ilhas; totais.camadasObj++;
        totais.aTopo += aTopoSup; totais.aFundo += aFundo; totais.aPonte += aPonte; totais.aSol += aSol; totais.aEsp += aEsp; totais.faixa += faixa;
        totais.interior += interior; totais.area += C.area; totais.perim += C.perim;
        totais.supColuna += C.supArea * h; totais.volAnc += volAnc; totais.fvs += (C.fvs || 0) * h; totais.borda += (C.borda || 0) * h;
      }
    }
    if (totais) totais.supContato += fat.supInterface || 0;
    // jangada (raft): camadas embaixo da peça, na área da primeira camada alargada, no filamento do suporte
    const nJ = Math.max(0, Math.round(num(cfg, 'raft_layers', 0)));
    if (nJ > 0 && fat.camadas[0] && fat.camadas[0].area > 0) {
      const C0 = fat.camadas[0], exp = Math.max(0, num(cfg, 'raft_expansion', 1.5));
      const areaJ = C0.area + C0.perim * exp + Math.PI * exp * exp * Math.max(1, C0.ilhas);
      const hJ = C0.h, sJ = espacamento(par.wSup, hJ), volJ = areaJ * hJ * K.material.jangada;
      const extJ = Math.round(num(cfg, 'support_filament', 0)) > 0 ? Math.round(num(cfg, 'support_filament', 0)) : extrusoraBase;
      const compJ = volJ / (sJ * hJ), tJ = tempoLinhas(compJ, par.v0, par.a0, Math.max(5, Math.sqrt(areaJ)));
      const camadasJ = [];
      for (let k = 0; k < nJ; k++) {
        camadasJ.push({ z: C0.z - (nJ - k) * 0.001, h: hJ, vaso: false, t: tJ / nJ, tv: [0, 0, 0, 0, 0, 0, 0, tJ / nJ, 0], tLento: compJ / nJ,
          ilhas: Math.max(1, C0.ilhas), voltas: 1, porExt: new Map([[extJ, volJ / nJ]]), extrusoras: new Set([extJ]), area: areaJ, perim: C0.perim });
      }
      out.unshift(...camadasJ);
      if (totais) { totais.volSup += volJ; totais.tSup += tJ; }
    }
    return out;
  }

  /* ======================================================================================================
     STL (binário e texto) e ZIP de STL: só a malha, sem configurações. Elas saem das regras do dono (aba Ajustes do
     Otimizador, chaves otm*; sem elas, os padrões do prompt) e do perfil ensinado da máquina, quando há (o mesmo que
     o programa no PC usa para fatiar um STL). Sem perfil ensinado: valores comuns da A1 (PLA).
     ====================================================================================================== */
  const MAX_PARTES_ZIP = 64;
  const MAQ_STL = Object.freeze({ A1: { modelo: 'Bambu Lab A1', rotulo: 'A1', mesa: 256 }, A1mini: { modelo: 'Bambu Lab A1 mini', rotulo: 'A1 mini', mesa: 180 } });
  // as regras do prompt (as mesmas do OTM_REGRAS_PADRAO da parte 2), para quando a parte 2 não está junto
  const REGRAS_PROMPT = Object.freeze({ otmCamada: 0.28, otmPrimeiraCamada: 0.2, otmParedes: 2, otmPreenchimento: 3, otmPadrao: 'gyroid', otmTopo: 3, otmBase: 2,
    otmEspessuraTopo: 0.8, otmEspessuraBase: 0 });
  // regra -> chave do Bambu Studio, com os limites que o motor aceita (REGRAS_VALIDAS da parte 2)
  const REGRAS_STL = [['otmCamada', 'layer_height', 0.04, 1], ['otmPrimeiraCamada', 'initial_layer_print_height', 0.04, 1], ['otmParedes', 'wall_loops', 1, 50, 'int'],
    ['otmPreenchimento', 'sparse_infill_density', 0, 100, '%'], ['otmTopo', 'top_shell_layers', 0, 100, 'int'], ['otmBase', 'bottom_shell_layers', 0, 100, 'int'],
    ['otmEspessuraTopo', 'top_shell_thickness', 0, 50], ['otmEspessuraBase', 'bottom_shell_thickness', 0, 50]];

  /* O nome de uma parte para a tela: o nome do arquivo sem a pasta e sem a extensão. */
  function nomeDaParte(n) {
    const s = String(n == null ? '' : n).replace(/\\/g, '/').split('/').pop().replace(/\.(stl|zip|3mf)$/i, '');
    return cortar(s || 'peça', 200);
  }
  /* É STL? Pelo começo do arquivo (84 bytes) e o tamanho: binário (84 + 50 × triângulos) ou texto ("solid"). */
  function ehStl(cab, tamanho, nome) {
    if (!cab || cab.length < 6 || !(tamanho >= 15)) return false;
    if (cab.length >= 84) {
      const n = (cab[80] | (cab[81] << 8) | (cab[82] << 16) | (cab[83] << 24)) >>> 0;
      if (n > 0 && 84 + 50 * n === tamanho) return true;
    }
    let i = 0;
    while (i < cab.length && (cab[i] === 32 || cab[i] === 9 || cab[i] === 10 || cab[i] === 13)) i++;
    if (txtBytes(cab, i, Math.min(cab.length, i + 5)).toLowerCase() === 'solid') return true;
    return /\.stl$/i.test(String(nome || '')) && tamanho >= 134;
  }
  /* Soldador de vértices: o STL repete os três vértices de cada triângulo, e a conta dos contornos precisa dos lados
     compartilhados (o mesmo ponto com o mesmo número). Tabela de espalhamento pelos bits do Float32 (−0 vira 0). */
  function soldador(previstos) {
    let cap = 1024;
    while (cap < 2 * previstos && cap < 1 << 28) cap *= 2;
    let tab = new Int32Array(cap).fill(-1), vx = new Float32Array(3 * Math.max(1024, previstos)), nv = 0;
    const f = new Float32Array(3), u = new Uint32Array(f.buffer);
    const espalhar = () => {
      let h = Math.imul(u[0] ^ (u[0] >>> 16), 0x85ebca6b) ^ Math.imul(u[1] ^ (u[1] >>> 13), 0xc2b2ae35) ^ Math.imul(u[2] ^ (u[2] >>> 15), 0x27d4eb2f);
      h ^= h >>> 15;
      return h;
    };
    function dobrar() {
      cap *= 2;
      tab = new Int32Array(cap).fill(-1);
      for (let v = 0; v < nv; v++) {
        f[0] = vx[3 * v]; f[1] = vx[3 * v + 1]; f[2] = vx[3 * v + 2];
        let i = espalhar() & (cap - 1);
        while (tab[i] >= 0) i = (i + 1) & (cap - 1);
        tab[i] = v;
      }
    }
    return {
      indice(x, y, z) {
        f[0] = x + 0; f[1] = y + 0; f[2] = z + 0;
        // 1e300 passa no isFinite do número lido, mas vira Infinity no Float32: STL estragado
        if (!(isFinite(f[0]) && isFinite(f[1]) && isFinite(f[2]))) throw falha(MSG.estStlRuim, 'malha');
        let i = espalhar() & (cap - 1);
        for (;;) {
          const v = tab[i];
          if (v < 0) break;
          if (vx[3 * v] === f[0] && vx[3 * v + 1] === f[1] && vx[3 * v + 2] === f[2]) return v;
          i = (i + 1) & (cap - 1);
        }
        vx = crescer(vx, Float32Array, 3 * nv + 3);
        vx[3 * nv] = f[0]; vx[3 * nv + 1] = f[1]; vx[3 * nv + 2] = f[2];
        tab[i] = nv;
        nv++;
        if (2 * nv > cap) dobrar();
        return nv - 1;
      },
      malha(tri, nt, nome) {
        const o = novoObjeto(1);
        o.tipo = 'malha'; o.nv = nv; o.nt = nt; o.vx = vx; o.tri = tri; o.nome = cortar(nome, 200);
        return o;
      },
    };
  }
  function stlBinario(b, conta, nome) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const max = Math.floor((b.byteLength - 84) / 50);
    let n = dv.getUint32(80, true);
    if (!(n > 0) || n > max) n = max;
    if (!(n > 0)) throw falha(MSG.estStlRuim, 'malha');
    if (conta.triangulos + n > conta.limite) throw falha(conta.msg, 'malha');
    conta.triangulos += n;
    const s = soldador(Math.ceil(n * 0.5) + 8), tri = new Uint32Array(3 * n);
    for (let t = 0, o = 96, k = 0; t < n; t++, o += 50) {
      for (let j = 0; j < 3; j++) {
        const x = dv.getFloat32(o + 12 * j, true), y = dv.getFloat32(o + 12 * j + 4, true), z = dv.getFloat32(o + 12 * j + 8, true);
        if (!(isFinite(x) && isFinite(y) && isFinite(z))) throw falha(MSG.estStlRuim, 'malha');
        tri[k++] = s.indice(x, y, z);
      }
    }
    return s.malha(tri, n, nome);
  }
  function stlTexto(b, conta, nome) {
    const n = b.length, s = soldador(Math.ceil(n / 400) + 8);
    let tri = new Uint32Array(3 * Math.max(1024, Math.ceil(n / 250))), k = 0, pos = 0;
    const branco = c => c === 32 || c === 9 || c === 10 || c === 13;
    const numero = p => {
      while (p < n && branco(b[p])) p++;
      let q = p;
      while (q < n && !branco(b[q])) q++;
      pos = q;
      return q > p ? numeroBytes(b, p, q) : NaN;
    };
    for (let i = 0; i + 6 < n; i++) {
      // "vertex" (maiúsculas ou minúsculas) entre espaços
      if ((b[i] | 32) !== 118 || (b[i + 1] | 32) !== 101 || (b[i + 2] | 32) !== 114 || (b[i + 3] | 32) !== 116 || (b[i + 4] | 32) !== 101 || (b[i + 5] | 32) !== 120) continue;
      if ((i > 0 && !branco(b[i - 1])) || !branco(b[i + 6])) continue;
      const x = numero(i + 6), y = numero(pos), z = numero(pos);
      if (!(isFinite(x) && isFinite(y) && isFinite(z))) throw falha(MSG.estStlRuim, 'malha');
      tri = crescer(tri, Uint32Array, k + 1);
      tri[k++] = s.indice(x, y, z);
      if (k % 3 === 0 && ++conta.triangulos > conta.limite) throw falha(conta.msg, 'malha');
      i = pos - 1;
    }
    const nt = Math.floor(k / 3);
    return s.malha(tri, nt, nome);
  }
  /* Lê um STL (binário, texto, ou binário que começa com "solid" no cabeçalho). */
  function lerStl(b, conta, nome) {
    if (!b || b.length < 15) throw falha(MSG.estStlRuim, 'malha');
    if (b.length >= 84) {
      const n = (b[80] | (b[81] << 8) | (b[82] << 16) | (b[83] << 24)) >>> 0;
      if (n > 0 && 84 + 50 * n === b.length) return stlBinario(b, conta, nome);
    }
    let i = 0;
    while (i < b.length && i < 512 && (b[i] === 32 || b[i] === 9 || b[i] === 10 || b[i] === 13)) i++;
    if (txtBytes(b, i, Math.min(b.length, i + 5)).toLowerCase() === 'solid') {
      const antes = conta.triangulos;
      const m = stlTexto(b, conta, nome);
      if (m.nt > 0) return m;
      conta.triangulos = antes;
    }
    if (b.length >= 134) return stlBinario(b, conta, nome);
    throw falha(MSG.estStlRuim, 'malha');
  }
  /* O perfil ensinado (aba Ajustes) de uma máquina, conferido pela parte 2 quando ela está junto; senão, só a forma. */
  function perfilEnsinado(p, maquina) {
    if (p == null || p === '') return null;
    if (typeof otmLerEnsinado === 'function') {
      const r = otmLerEnsinado(p);
      return r && r.ok && r.perfil && r.perfil.maquina === maquina ? r.perfil : null;
    }
    let o = p;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { return null; } }
    if (!o || typeof o !== 'object' || o.maquina !== maquina || !o.impressora || typeof o.impressora !== 'object' || !Array.isArray(o.processos) || !Array.isArray(o.filamentos)) return null;
    return o;
  }
  /* A configuração de um STL: máquina (opcoes.maquina; sem ela, a A1, ou a A1 mini quando só ela foi ensinada), o perfil
     ensinado (impressora, o processo e o filamento: opcoes.filamento pelo nome, senão o primeiro) e as regras por cima. */
  function configDoStl(op) {
    const ens = op.ensinados && typeof op.ensinados === 'object' ? op.ensinados : {};
    let maquina = op.maquina === 'A1' || op.maquina === 'A1mini' ? op.maquina : '';
    if (!maquina) maquina = !ens.A1 && ens.A1mini ? 'A1mini' : 'A1';
    const M = MAQ_STL[maquina];
    const c = Object.assign({}, PADRAO, { printer_settings_id: M.modelo + ' 0.4 nozzle', printable_area: ['0x0', M.mesa + 'x0', M.mesa + 'x' + M.mesa, '0x' + M.mesa],
      printable_height: String(M.mesa), filament_settings_id: ['Generic PLA'] });
    const perfil = perfilEnsinado(ens[maquina], maquina);
    let aviso;
    if (perfil) {
      const copiar = v => {
        if (!v || typeof v !== 'object') return;
        for (const k of Object.keys(v)) {
          const x = v[k];
          if (typeof x === 'string') c[k] = x;
          else if (Array.isArray(x) && x.length && x.every(y => typeof y === 'string')) c[k] = x.slice();
        }
      };
      copiar(perfil.impressora);
      const proc = perfil.processos.find(p => p && op.processo && p.nome === op.processo) || perfil.processos[0];
      if (proc) copiar(proc.valores);
      const fil = perfil.filamentos.find(f => f && op.filamento && f.nome === op.filamento) || perfil.filamentos[0];
      if (fil) { copiar(fil.valores); c.filament_settings_id = [cortar(fil.nome, 200)]; }
      aviso = MSG.estStlRegras(M.rotulo, fil ? cortar(fil.nome, 80) : '');
    } else aviso = MSG.estStlPadrao(M.rotulo);
    c.printer_model = M.modelo;   // o perfil não troca a máquina
    // cada regra: a do dono quando vale; fora do limite (ou estranha), a do prompt
    const padrao = typeof otmRegrasPadrao === 'function' ? otmRegrasPadrao() : REGRAS_PROMPT;
    const dono = op.regras && typeof op.regras === 'object' ? op.regras : {};
    const numero = (v, a, b) => {
      if (v === '' || v == null || typeof v === 'object') return NaN;
      const x = Number(String(v).replace(',', '.'));
      return isFinite(x) && x >= a && x <= b ? x : NaN;
    };
    for (const [k, chave, a, b, tipo] of REGRAS_STL) {
      let v = numero(dono[k], a, b);
      if (!isFinite(v)) v = numero(padrao[k], a, b);
      if (!isFinite(v)) continue;
      c[chave] = tipo === 'int' ? String(Math.round(v)) : tipo === '%' ? String(v) + '%' : String(v);
    }
    const desenho = [dono.otmPadrao, padrao.otmPadrao].find(v => typeof v === 'string' && /^[a-z0-9-]{1,30}$/i.test(v));
    if (desenho) c.sparse_infill_pattern = desenho;
    return { config: c, maquina, aviso, comPerfil: !!perfil };
  }
  /* A estimativa de um ou mais STL (lista: [{ nome, ler: async () => bytes }]); zip: cada parte também sozinha. */
  async function estimarStls(lista, op, zip, avisosAntes) {
    const avisos = avisosAntes.slice();
    const cs = configDoStl(op), M = MAQ_STL[cs.maquina];
    avisos.push(cs.aviso);
    const conta = { triangulos: 0, limite: op.celular ? 4000000 : 16000000, msg: op.celular ? MSG.estMalhaGrandeCelular : MSG.estMalhaGrande };
    progresso(op, 'malha', 0.08);
    const pecas = [];
    let areaJuntas = 0;
    for (let i = 0; i < lista.length; i++) {
      const it = lista[i];
      const malha = lerStl(await it.ler(), conta, it.nome);
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      const vx = malha.vx;
      for (let k = 0; k < malha.nv; k++) {
        const x = vx[3 * k], y = vx[3 * k + 1], z = vx[3 * k + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      if (!(malha.nt > 0) || !(x1 >= x0)) throw falha(MSG.estStlRuim, 'malha');
      // no centro da mesa, apoiada nela (o Bambu Studio faz assim ao abrir um STL)
      const T = [1, 0, 0, 0, 1, 0, 0, 0, 1, M.mesa / 2 - (x0 + x1) / 2, M.mesa / 2 - (y0 + y1) / 2, -z0];
      if (x1 - x0 > M.mesa + 0.01 || y1 - y0 > M.mesa + 0.01 || z1 - z0 > M.mesa + 0.01) avisos.push(MSG.estStlMesa(it.nome, M.rotulo, M.mesa));
      areaJuntas += (x1 - x0 + 5) * (y1 - y0 + 5);
      pecas.push({ indice: i, objectid: i + 1, nome: it.nome, partes: [{ malha, M: T, neg: false, extrusora: 1, nome: it.nome }], placa: 1, oc: null, z0: 0, z1: z1 - z0 });
      progresso(op, 'malha', 0.08 + 0.27 * (i + 1) / lista.length);
    }
    if (zip && pecas.length > 1 && areaJuntas > M.mesa * M.mesa) avisos.push(MSG.estZipMesas);
    const r = contar({ op, config: cs.config, origem: zip ? 'zip' : 'stl', avisos, pecas, cm: null, perfis: new Map(), faixas: new Map(), partes: zip,
      tempoMin: cs.comPerfil ? 0 : OTM_ESTIMAR.faixa.stlSemPerfilTempo });
    if (r.ok) r.maquina = cs.maquina;
    return r;
  }

  /* ======================================================================================================
     A estimativa
     ====================================================================================================== */
  function maquinaDe(config) {
    const m = texto(config, 'printer_model', '');
    return OTM_ESTIMAR.maquinas[m] ? { nome: m, k: OTM_ESTIMAR.maquinas[m] } : { nome: m, k: OTM_ESTIMAR.maquinas.outra };
  }
  function formatarGramas(g) {
    if (!(g >= 0)) return '0 g';
    if (g >= 1000) return String(Math.round(g / 10) / 100).replace('.', ',') + ' kg';
    if (g >= 10) return Math.round(g) + ' g';
    return String(Math.round(g * 10) / 10).replace('.', ',') + ' g';
  }
  function formatarTempo(s) {
    const m = Math.max(1, Math.round(s / 60));
    const h = Math.floor(m / 60), r = m % 60;
    if (!h) return r + ' min';
    return r ? h + ' h ' + r + ' min' : h + ' h';
  }

  async function estimar(bytes, opcoes) {
    const op = opcoes && typeof opcoes === 'object' ? opcoes : {};
    const blob = paraBlob(bytes);
    const nome = String(op.nome || blob.name || 'arquivo.3mf');
    progresso(op, 'lendo', 0.02);
    // STL solto (binário ou texto): não é ZIP; as configurações saem das regras e do perfil ensinado
    const cab = new Uint8Array(await blob.slice(0, 84).arrayBuffer());
    if (!(cab[0] === 0x50 && cab[1] === 0x4b) && ehStl(cab, blob.size, nome)) {
      if (blob.size > (op.celular ? 128 : 1024) * 1048576) return { ok: false, erro: op.celular ? MSG.estMalhaGrandeCelular : MSG.estStlGrande, codigo: 'malha' };
      return estimarStls([{ nome: nomeDaParte(nome), ler: async () => new Uint8Array(await blob.arrayBuffer()) }], op, false, []);
    }
    const az = await otmAbrirZip(blob);
    if (!az.ok) return { ok: false, erro: az.erro, codigo: az.codigo || '' };
    const zip = az.zip;
    const tp = await otmTipoPacote(zip, nome);
    if (!tp.ok) return { ok: false, erro: tp.erro, codigo: tp.codigo || '' };
    if (tp.tipo === 'fatiado') return { ok: false, erro: MSG.estFatiado, codigo: 'fatiado' };
    const avisos = [];
    // modelo raiz
    let raizNome = null;
    if (zip.mapa.has('_rels/.rels')) {
      const t = await otmLerTexto(zip, '_rels/.rels');
      if (t.ok) {
        const re = /<Relationship\b([^>]*)>/gi;
        let m;
        while ((m = re.exec(t.texto))) {
          const tipo = /\bType\s*=\s*["']([^"']*)["']/i.exec(m[1]), alvo = /\bTarget\s*=\s*["']([^"']*)["']/i.exec(m[1]);
          if (tipo && alvo && /\/3dmodel$/i.test(tipo[1])) { raizNome = chaveParte(desescapar(alvo[1])); break; }
        }
      }
    }
    if (!raizNome || !zip.mapa.has(raizNome)) raizNome = zip.mapa.has('3d/3dmodel.model') ? '3d/3dmodel.model' : null;
    if (!raizNome) {
      // ZIP de STL (sem modelo 3MF dentro): cada STL vira uma parte, com o peso dela
      const stls = zip.entradas.filter(e => /\.stl$/i.test(e.chave) && !/(^|\/)(__macosx\/|\._)/.test(e.chave));
      if (!stls.length) return { ok: false, erro: zip.mapa.has('[content_types].xml') ? (M0.semModelo || MSG.estSemMalha) : MSG.estZipSemStl, codigo: '' };
      const avisosZip = [];
      if (stls.length > MAX_PARTES_ZIP) avisosZip.push(MSG.estZipLimite(MAX_PARTES_ZIP));
      const lista = [];
      const limite = (op.celular ? 128 : 1024) * 1048576;
      for (const e of stls.slice(0, MAX_PARTES_ZIP)) {
        if (e.tamOrig > limite) return { ok: false, erro: op.celular ? MSG.estMalhaGrandeCelular : MSG.estStlGrande, codigo: 'malha' };
        // lida na hora da conta (uma parte por vez na memória)
        lista.push({ nome: nomeDaParte(e.nome), ler: async () => {
          const lp = await otmLerParte(zip, e.nome, { limite });
          if (!lp.ok) throw falha(lp.erro, lp.codigo || '');
          return lp.bytes;
        } });
      }
      return estimarStls(lista, op, true, avisosZip);
    }
    // configurações
    let config = null, origem = 'arquivo';
    const prusa = zip.mapa.has('metadata/slic3r_pe.config');
    if (zip.mapa.has('metadata/project_settings.config')) {
      const t = await otmLerTexto(zip, 'metadata/project_settings.config');
      if (!t.ok) return { ok: false, erro: t.erro, codigo: t.codigo || '' };
      try { const c = JSON.parse(String(t.texto).replace(/^﻿/, '')); if (c && typeof c === 'object' && !Array.isArray(c)) config = c; } catch (e) { config = null; }
    }
    if (op.config != null) {
      let c = op.config;
      if (typeof c === 'string') { try { c = JSON.parse(c.replace(/^﻿/, '')); } catch (e) { c = null; } }
      if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, erro: MSG.estConfig, codigo: 'config' };
      config = c; origem = 'copia';
      avisos.push(MSG.estCopia);
    }
    if (!config) { config = Object.assign({}, PADRAO); avisos.push(prusa ? MSG.estPrusa : MSG.estSemConfig); }
    else for (const k in PADRAO) if (!(k in config)) config[k] = PADRAO[k];
    const maq = maquinaDe(config);
    if (maq.nome && !/^Bambu Lab A1( mini)?$/.test(maq.nome)) avisos.push(MSG.estOutraImpressora(maq.nome));
    // model_settings: objetos (ajustes, extrusora, partes) e placas
    let cm = null;
    if (zip.mapa.has('metadata/model_settings.config')) {
      const t = await otmLerTexto(zip, 'metadata/model_settings.config');
      if (t.ok) { const r = otmLerConfigModelo(t.texto); if (r.ok) cm = r; }
    }
    const objCfg = new Map();
    if (cm) for (const o of cm.objetos) objCfg.set(o.id, o);
    // camada variável e faixas de altura
    const perfis = new Map(), faixas = new Map();
    if (zip.mapa.has('metadata/layer_heights_profile.txt')) {
      const t = await otmLerTexto(zip, 'metadata/layer_heights_profile.txt');
      if (t.ok) for (const linha of String(t.texto).split(/\r?\n/)) {
        const m = /^\s*object_id\s*=\s*(\d+)\s*\|(.*)$/.exec(linha);
        if (!m) continue;
        const v = m[2].split(';').map(s => parseFloat(s)).filter(x => isFinite(x));
        if (v.length >= 4) perfis.set(Number(m[1]), v);
      }
    }
    if (zip.mapa.has('metadata/layer_config_ranges.xml')) {
      const t = await otmLerTexto(zip, 'metadata/layer_config_ranges.xml');
      if (t.ok) {
        const reO = /<object\b[^>]*\bid\s*=\s*["'](\d+)["'][^>]*>([\s\S]*?)<\/object>/gi;
        let m, outros = false;
        while ((m = reO.exec(t.texto))) {
          const lista = [];
          const reR = /<range\b([^>]*)>([\s\S]*?)<\/range>/gi;
          let r;
          while ((r = reR.exec(m[2]))) {
            const mi = /min_z\s*=\s*["']([^"']*)["']/.exec(r[1]), ma = /max_z\s*=\s*["']([^"']*)["']/.exec(r[1]);
            const lh = /<option\b[^>]*opt_key\s*=\s*["']layer_height["'][^>]*>([^<]*)</.exec(r[2]);
            if (/<option\b/.test(r[2].replace(/<option\b[^>]*opt_key\s*=\s*["'](layer_height|extruder)["'][^>]*>[^<]*<\/option>/g, ''))) outros = true;
            if (mi && ma) lista.push({ min: parseFloat(mi[1]), max: parseFloat(ma[1]), h: lh ? parseFloat(lh[1]) : NaN });
          }
          if (lista.length) faixas.set(Number(m[1]), lista);
        }
        if (outros) avisos.push(MSG.estFaixas);
      }
    }
    progresso(op, 'malha', 0.08);
    // ---- malha: raiz, depois os arquivos de objetos que as peças usam
    const conta = { triangulos: 0, limite: op.celular ? 4000000 : 16000000, msg: op.celular ? MSG.estMalhaGrandeCelular : MSG.estMalhaGrande };
    const limBytes = op.celular ? 128 * 1024 * 1024 : 1024 * 1024 * 1024;
    const raiz = await lerArquivoModelo(zip, zip.mapa.get(raizNome).nome, () => true, conta, limBytes);
    if (!raiz.itens.length) return { ok: false, erro: MSG.estSemPecas, codigo: 'semPecas' };
    const arquivos = new Map([[raiz.chave, raiz]]);
    // quais (arquivo, objeto) as peças usam
    const precisa = new Map();
    const marcar = (arq, id, nivel) => {
      if (nivel > 16) return;
      if (arq === raiz.chave) {
        const o = raiz.objetos.get(id);
        if (!o) return;
        if (o.tipo === 'componentes') for (const c of o.comps) marcar(c.arquivo, c.objectid, nivel + 1);
        return;
      }
      if (!precisa.has(arq)) precisa.set(arq, new Set());
      precisa.get(arq).add(id);
    };
    for (const it of raiz.itens) marcar(it.arquivo || raiz.chave, it.objectid, 0);
    for (const [arq, ids] of precisa) {
      const e = zip.mapa.get(arq);
      if (!e) return { ok: false, erro: M0.parteFaltando || MSG.estErro, codigo: '' };
      const r = await lerArquivoModelo(zip, e.nome, id => ids.has(id), conta, limBytes);
      arquivos.set(arq, r);
      // componentes dentro de arquivos de objeto (raro): lê o que faltar no mesmo arquivo
    }
    progresso(op, 'malha', 0.35);
    // ---- peças: partes com transformação, subtipo e extrusora
    const mesaR = otmMesaDoProjeto(config);
    const mesa = mesaR && mesaR.ok ? mesaR.mesa : { x0: 0, y0: 0, largura: 256, profundidade: 256, altura: 256 };
    const nPlacas = Math.max(1, cm ? cm.placas.length : 1);
    let fora = 0, naoImprime = 0, pintadas = false, modificados = new Set();
    const pecas = [];
    const fatorRaiz = raiz.fator || 1;
    raiz.itens.forEach((it, idx) => {
      const partes = [];
      const oc = objCfg.get(it.objectid);
      const extObj = oc && oc.metadados && parseInt(oc.metadados.extruder, 10) > 0 ? parseInt(oc.metadados.extruder, 10) : 1;
      const subtipo = new Map(), extParte = new Map();
      if (oc) for (const p of oc.partes) {
        subtipo.set(p.id, p.subtipo || 'normal_part');
        const ep = p.metadados && parseInt(p.metadados.extruder, 10);
        if (ep > 0) extParte.set(p.id, ep);
      }
      const Mitem = fatorRaiz === 1 ? it.T : it.T.map(v => v * fatorRaiz);
      const juntar = (arq, id, M, nivel, partId) => {
        if (nivel > 16) return;
        const A = arquivos.get(arq);
        if (!A) return;
        const o = A.objetos.get(id);
        if (!o) return;
        if (o.tipo === 'componentes' || (o.comps.length && !o.nt)) {
          for (const c of o.comps) {
            const pid = nivel === 0 ? c.objectid : partId;
            const st = subtipo.get(pid) || 'normal_part';
            if (st === 'modifier_part' || st === 'support_blocker' || st === 'support_enforcer') { if (st === 'modifier_part') modificados.add(oc ? oc.nome : ''); continue; }
            juntar(c.arquivo, c.objectid, compor(M, c.T), nivel + 1, pid);
          }
          return;
        }
        if (!o.nt || !o.vx) return;
        const st = subtipo.get(partId) || 'normal_part';
        partes.push({ malha: o, M, neg: st === 'negative_part', extrusora: Math.min(255, extParte.get(partId) || extObj), nome: o.nome });
        if (o.pint) pintadas = true;
      };
      juntar(it.arquivo || raiz.chave, it.objectid, Mitem, 0, it.objectid);
      if (!partes.length) return;
      if (!it.printable) { naoImprime++; return; }
      // caixa para a placa
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const p of partes) {
        if (p.neg) continue;
        const A = p.M, vx = p.malha.vx;
        for (let k = 0; k < p.malha.nv; k++) {
          const x = vx[3 * k], y = vx[3 * k + 1], z = vx[3 * k + 2];
          const X = A[0] * x + A[3] * y + A[6] * z + A[9], Y = A[1] * x + A[4] * y + A[7] * z + A[10], Z = A[2] * x + A[5] * y + A[8] * z + A[11];
          if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; if (Z < z0) z0 = Z; if (Z > z1) z1 = Z;
        }
      }
      if (!(x1 >= x0)) return;
      const placa = otmPlacaDaCaixa({ min: [x0, y0, z0], max: [x1, y1, z1] }, nPlacas, mesa);
      if (!(placa >= 1)) { fora++; return; }
      pecas.push({ indice: idx, objectid: it.objectid, nome: oc ? oc.nome : (raiz.objetos.get(it.objectid) || {}).nome || '', partes, placa, oc, z0, z1 });
    });
    if (fora) avisos.push(MSG.estFora(fora));
    if (naoImprime) avisos.push(MSG.estNaoImprimivel(naoImprime));
    for (const n of modificados) avisos.push(MSG.estModificador(n));
    if (pintadas) avisos.push(MSG.estPintura);
    if (!pecas.length) {
      const temTri = [...arquivos.values()].some(a => [...a.objetos.values()].some(o => o.nt > 0));
      return temTri ? { ok: false, erro: MSG.estSemPecas, codigo: 'semPecas' } : { ok: false, erro: MSG.estSemMalha, codigo: 'malha' };
    }
    return contar({ op, config, origem, avisos, pecas, cm, perfis, faixas, partes: false });
  }

  /* Os filamentos da configuração (posição, nome, tipo, cor, densidade, fluxo, vazão, tempo mínimo de camada). */
  function filamentosDe(config) {
    const filamentos = [];
    const nFil = Math.max(1, Array.isArray(config.filament_settings_id) ? config.filament_settings_id.length : (Array.isArray(config.filament_type) ? config.filament_type.length : 1));
    for (let i = 0; i < nFil; i++) {
      const d = num(config, 'filament_diameter', 1.75, i, nFil);
      filamentos.push({
        posicao: i + 1, nome: cortar(texto(config, 'filament_settings_id', '', i, nFil), 200), tipo: cortar(texto(config, 'filament_type', 'PLA', i, nFil), 40),
        cor: /^#[0-9a-f]{3,8}$/i.test(texto(config, 'filament_colour', '', i, nFil)) ? texto(config, 'filament_colour', '', i, nFil) : '',
        densidade: num(config, 'filament_density', 1.24, i, nFil) > 0 ? num(config, 'filament_density', 1.24, i, nFil) : 1.24,
        area: Math.PI * Math.pow((d > 0 ? d : 1.75) / 2, 2), fluxo: num(config, 'filament_flow_ratio', 1, i, nFil) > 0 ? num(config, 'filament_flow_ratio', 1, i, nFil) : 1,
        mvs: num(config, 'filament_max_volumetric_speed', 12, i, nFil), tMin: num(config, 'slow_down_layer_time', 4, i, nFil),
        vMin: num(config, 'slow_down_min_speed', 20, i, nFil), esfriar: !/^\s*(0|false)\s*$/i.test(texto(config, 'slow_down_for_layer_cooling', '1', i, nFil)),
      });
    }
    return { nFil, filamentos };
  }

  /* A conta, depois de montar as peças (do 3MF ou dos STL): fatias de cada peça, cada placa (camadas juntas, tempo
     mínimo de camada, viagens, cores, torre, começo e fim), os totais e, num ZIP de STL (ctx.partes), cada parte sozinha. */
  function contar(ctx) {
    const { op, config, origem, avisos, pecas, cm, perfis, faixas } = ctx;
    const { nFil, filamentos } = filamentosDe(config);
    const maq = maquinaDe(config);
    const abertas = new Set();
    // ---- cada peça: geometria, camadas, fatias e contas
    const porObjeto = /object/i.test(texto(config, 'print_sequence', 'by layer'));
    if (porObjeto) avisos.push(MSG.estPorObjeto);
    const placas = new Map();
    const placaDe = n => { let p = placas.get(n); if (!p) { p = {}; placas.set(n, p); } return p; };
    const opF = { celular: !!op.celular, gradeGrossa: false };
    let feitas = 0, temSuporte = false, temArvore = false, volMalhas = 0;
    for (const pc of pecas) {
      const cfg = configObjeto(config, pc.oc ? pc.oc.metadados : null);
      const P = montarPeca(pc.partes);
      if (P.ruins || arestasSoltas(P) > 0) abertas.add(pc.nome || 'peça');
      // apoia na mesa (o fatiador põe a peça sobre a mesa; abaixo da mesa corta)
      const dz = -P.caixa.z0;
      if (P.caixa.z0 < -0.01) avisos.push(MSG.estAfundada(pc.nome || 'peça'));
      if (Math.abs(dz) > 1e-9) { for (let k = 2; k < P.V.length; k += 3) P.V[k] += dz; P.caixa.z1 += dz; P.caixa.z0 = 0; }
      const H = P.caixa.z1;
      const h = num(cfg, 'layer_height', 0.2) > 0 ? num(cfg, 'layer_height', 0.2) : 0.2;
      const h0 = num(cfg, 'initial_layer_print_height', h) > 0 ? num(cfg, 'initial_layer_print_height', h) : h;
      // camada variável: o perfil do objeto (posição do objeto no model_settings, a partir de 1)
      let perfil = null;
      if (cm && perfis.size) {
        const pos = cm.objetos.findIndex(o => o.id === pc.objectid) + 1;
        const v = perfis.get(pos);
        if (v && Math.abs(v[1] - h0) < 1e-6) perfil = v.slice(2);
      }
      let fx = null;
      if (cm && faixas.size) {
        const pos = cm.objetos.findIndex(o => o.id === pc.objectid) + 1;
        fx = faixas.get(pos) || null;
      }
      const camadas = camadasDoObjeto(H, h0, h, perfil, fx);
      const fat = fatiarPeca(P, camadas, cfg, opF);
      const par = parametros(cfg, nFil);
      if (par.suporte) { temSuporte = true; if (par.arvore) temArvore = true; }
      const extBase = Math.max(1, Math.min(nFil, pc.partes.find(p => !p.neg) ? pc.partes.find(p => !p.neg).extrusora : 1));
      let pl = placaDe(pc.placa);
      if (!pl.objetos) {
        Object.assign(pl, { placa: pc.placa, objetos: [], totais: { volParede: 0, volSol: 0, volPonte: 0, volEsp: 0, volSup: 0, tO: 0, tI: 0, tEsp: 0, tSol: 0,
          tTopo: 0, tFundo: 0, tPonte: 0, tSup: 0, compO: 0, compI: 0, compEsp: 0, compSol: 0, compSup: 0, ilhas: 0, camadasObj: 0,
          aTopo: 0, aFundo: 0, aPonte: 0, aSol: 0, aEsp: 0, faixa: 0, interior: 0, area: 0, perim: 0, volume: 0, primeiraArea: 0, primeiroPerim: 0,
          supColuna: 0, supContato: 0, volAnc: 0, fvs: 0, borda: 0, arvore: 0, criticas: 0 }, cfgs: [] });
        placas.set(pc.placa, pl);
      }
      if (par.suporte && par.arvore) pl.totais.arvore = 1;
      if (par.suporte && par.criticas) pl.totais.criticas = 1;
      const med = medirPeca(P);
      volMalhas += Math.abs(med.volume) || 0;
      pl.totais.volume += med.volume;
      const linhas = contarObjeto(fat, cfg, par, extBase, filamentos, pl.totais);
      if (op.detalhes === 'camadas') pl.depurar = (pl.depurar || []).concat([fat.camadas.map(c => ({ z: c.z, h: c.h, area: c.area, perim: c.perim, ilhas: c.ilhas, furos: c.furos, fvs: c.fvs, fTopoSup: c.fTopoSup, fSol: c.fSol, fFundoSup: c.fFundoSup, fPonteExt: c.fPonteExt, fPonteInt: c.fPonteInt, fEsp: c.fEsp, fFino: c.fFino, nI: c.nInterior, supArea: c.supArea }))]);
      if (fat.camadas[0]) { pl.totais.primeiraArea += fat.camadas[0].area; pl.totais.primeiroPerim += fat.camadas[0].perim; }
      pl.objetos.push({ nome: pc.nome, linhas, par, cfg, fat: { px: fat.px, kt: fat.kt, kb: fat.kb, vaso: fat.vaso }, volume: med.volume, area0: fat.camadas[0] ? fat.camadas[0].area : 0, perim0: fat.camadas[0] ? fat.camadas[0].perim : 0, ilhas0: fat.camadas[0] ? fat.camadas[0].ilhas : 0 });
      pl.cfgs.push(cfg);
      if (fat.vaso) avisos.push(MSG.estVaso);
      feitas++;
      progresso(op, 'fatias', 0.35 + 0.55 * feitas / pecas.length);
    }
    // STL e ZIP de STL sem volume (pontos repetidos, malha chata ou minúscula): erro, não "~0 g" com o tempo do começo da impressão
    if ((origem === 'stl' || origem === 'zip') && !(volMalhas >= 0.1)) return { ok: false, erro: MSG.estStlSemVolume(origem === 'zip'), codigo: 'malha' };
    for (const n of abertas) avisos.push(MSG.estAberta(n));
    if (temArvore) avisos.push(MSG.estArvore); else if (temSuporte) avisos.push(MSG.estSuporte);
    if (opF.gradeGrossa) avisos.push(MSG.estGrade);
    // ---- cada placa: camadas juntas (por altura), tempo mínimo de camada, viagens, cores, torre, começo e fim
    const K = OTM_ESTIMAR, km = maq.k;
    const porPlaca = [];
    let comCores = false, materialSuporte = false;
    let gTot = 0, tTot = 0, camTot = 0;
    // uma placa (ou uma parte sozinha do ZIP de STL): { item, g, t, nCam, cores, matSup }
    const contarPlaca = pl => {
      const volExt = new Float64Array(nFil + 1);
      // camadas da placa
      let grupos;
      if (porObjeto) grupos = pl.objetos.map(o => o.linhas.map(l => [l]));
      else {
        const todas = [];
        for (const o of pl.objetos) for (const l of o.linhas) todas.push(l);
        todas.sort((a, b) => a.z - b.z);
        const lista = [];
        for (const l of todas) {
          const u = lista[lista.length - 1];
          if (u && Math.abs(u[0].z - l.z) < 0.005) u.push(l); else lista.push([l]);
        }
        grupos = [lista];
      }
      let tCamadas = 0, nCam = 0, trocas = 0, volTorre = 0, volPurga = 0, tTrocas = 0, ilhasTot = 0, ultimaTroca = -1;
      const camadasPlaca = [];
      const usadas = new Set();
      const flushMat = Array.isArray(config.flush_volumes_matrix) ? config.flush_volumes_matrix.map(Number) : null;
      const flushMult = num(config, 'flush_multiplier', 1) > 0 ? num(config, 'flush_multiplier', 1) : 1;
      const torre = ligado(config, 'enable_prime_tower');
      for (const lista of grupos) {
        let antes = null;
        for (const g of lista) {
          nCam++;
          let tLento = 0, ilhas = 0, vasoCam = true;
          const tv = [0, 0, 0, 0, 0, 0, 0, 0, 0];
          const ex = new Set();
          for (const l of g) {
            tLento += l.tLento; ilhas += l.ilhas;
            if (!l.vaso) vasoCam = false;
            for (let k = 0; k < 9; k++) tv[k] += l.tv[k];
            for (const [e, v] of l.porExt) { volExt[Math.min(nFil, Math.max(1, e))] += v; ex.add(Math.min(nFil, Math.max(1, e))); }
          }
          ilhasTot += ilhas;
          for (const e of ex) usadas.add(e);
          // trocas de cor nesta camada (a ordem do fatiador começa pela última cor da camada de baixo)
          let tr = Math.max(0, ex.size - 1), purgaCam = 0;
          if (antes && ex.size && ![...ex].some(e => antes.has(e))) tr++;
          if (tr > 0) {
            trocas += tr;
            ultimaTroca = nCam - 1;
            // purga: média da matriz entre as cores da camada
            let soma = 0, q = 0;
            const lst = [...ex];
            if (flushMat && flushMat.length >= nFil * nFil) {
              for (const a of lst) for (const b of lst) if (a !== b) { const v = flushMat[(a - 1) * nFil + (b - 1)]; if (isFinite(v)) { soma += v; q++; } }
            }
            const purga = (q ? soma / q : 280) * flushMult;
            volPurga += purga * tr;
            purgaCam = purga;
            for (const e of lst) volExt[e] += purga * tr / lst.length;
          }
          if (ex.size) antes = ex;
          // torre de purga: em toda camada, quando a placa usa mais de uma cor
          // (somada depois, quando se sabe quantas cores a placa usa)
          // tempo mínimo de camada (o filamento mais exigente da camada)
          let tMin = 0, vMin = 20;
          for (const e of ex) { const f = filamentos[e - 1]; if (f && f.esfriar && f.tMin > tMin) { tMin = f.tMin; vMin = f.vMin > 0 ? f.vMin : 20; } }
          camadasPlaca.push({ tv, tLento, ilhas, tMin, vMin, tr, purga: purgaCam, vaso: vasoCam });
        }
      }
      const tp = tempoDasCamadas(camadasPlaca, K, km);
      tCamadas += tp.camadas; tTrocas += tp.trocas;
      if (torre && usadas.size > 1) {
        // torre de purga: as camadas até a última troca e a purga de cada troca na torre (calibrado)
        volTorre = (ultimaTroca + 1) * K.material.torrePorCamada + trocas * K.material.torrePorTroca;
        const e1 = Math.min(...usadas);
        volExt[e1] += volTorre;
      }
      // começo: purga do G-code inicial (na primeira cor usada)
      const primeiraCor = usadas.size ? Math.min(...usadas) : 1;
      volExt[primeiraCor] += km.purgaMm * (filamentos[primeiraCor - 1] ? filamentos[primeiraCor - 1].area : 2.405);
      // aba (brim) explícita
      for (const o of pl.objetos) {
        const tipoBrim = o.par.brim;
        if (/outer|inner|brim_ears|painted/i.test(tipoBrim) && !/no_brim/i.test(tipoBrim) && o.par.larguraBrim > 0 && o.perim0 > 0) {
          const L = o.par.larguraBrim, s0 = espacamento(o.par.w0, 0.2);
          const area = o.perim0 * L + Math.PI * L * L * Math.max(1, o.ilhas0);
          const vol = area * num(o.cfg, 'initial_layer_print_height', 0.2);
          volExt[o.linhas[0] ? [...o.linhas[0].extrusoras][0] || 1 : 1] += vol;
          tCamadas += tempoLinhas(area / s0, o.par.v0, o.par.a0, Math.max(10, o.perim0 / Math.max(1, o.ilhas0)));
        }
      }
      let matSup = false;
      for (const e of usadas) if (/support|-S$|PVA|BVOH/i.test(filamentos[e - 1] ? filamentos[e - 1].tipo + ' ' + filamentos[e - 1].nome : '') && usadas.size > 1) matSup = true;
      const tPlaca = km.inicio + tCamadas + tTrocas + (torre && usadas.size > 1 ? (ultimaTroca + 1) * K.tempo.torrePorCamada : 0);
      const gramas = [];
      let gPlaca = 0;
      for (let e = 1; e <= nFil; e++) {
        if (!(volExt[e] > 0)) continue;
        const f = filamentos[e - 1];
        const g = volExt[e] * f.fluxo * f.densidade / 1000 * K.material.global;
        gramas.push({ posicao: e, nome: f.nome, tipo: f.tipo, cor: f.cor, gramas: Math.round(g * 100) / 100 });
        gPlaca += g;
      }
      const item = { placa: pl.placa, gramas, gramasTotal: Math.round(gPlaca * 100) / 100, tempoSeg: Math.round(tPlaca), camadas: nCam, pecas: pl.objetos.length };
      if (op.detalhes === 'camadas') item.camadasDepurar = pl.depurar;
      if (op.detalhes) item.camadasTempo = camadasPlaca.map(c => [c.tv.map(v => Math.round(v * 1000) / 1000), Math.round(c.tLento), c.ilhas, c.tMin, c.vMin, c.tr, Math.round(c.purga), c.vaso ? 1 : 0]);
      if (op.detalhes) item.detalhes = Object.assign({}, pl.totais, { trocas, volPurga, volTorre, tTrocas, tCamadas, nCam, ilhasTot, inicio: km.inicio, camTorre: torre && usadas.size > 1 ? ultimaTroca + 1 : 0, fluxo: filamentos[primeiraCor - 1] ? filamentos[primeiraCor - 1].fluxo : 1,
        objetos: pl.objetos.map(o => ({ nome: o.nome, px: o.fat.px, kt: o.fat.kt, kb: o.fat.kb, volume: o.volume, camadas: o.linhas.length })) });
      return { item, g: gPlaca, t: tPlaca, nCam, cores: usadas.size, matSup };
    };
    for (const pl of [...placas.values()].sort((a, b) => a.placa - b.placa)) {
      const r = contarPlaca(pl);
      if (r.cores > 1) { avisos.push(MSG.estCores(r.cores)); comCores = true; }
      if (r.matSup) materialSuporte = true;
      porPlaca.push(r.item);
      gTot += r.g; tTot += r.t; camTot += r.nCam;
    }
    // ZIP de STL: cada parte sozinha (o peso e o tempo de cada uma, como as "partes" do programa no PC)
    let partes = null;
    if (ctx.partes) {
      partes = [];
      for (const pl of placas.values()) for (const o of pl.objetos) {
        const r = contarPlaca({ placa: pl.placa, objetos: [o], totais: pl.totais, depurar: null });
        partes.push({ nome: o.nome, gramas: r.item.gramas, gramasTotal: r.item.gramasTotal, tempoSeg: r.item.tempoSeg, camadas: r.item.camadas });
      }
    }
    progresso(op, 'pronto', 1);
    // faixa de erro: a medida na calibração para este tipo de arquivo
    const F = K.faixa, faixa = { gramasPct: F.gramasPct, tempoPct: F.tempoPct };
    if (temSuporte) { faixa.gramasPct = Math.max(faixa.gramasPct, F.suporteGramas); faixa.tempoPct = Math.max(faixa.tempoPct, F.suporteTempo); }
    if (comCores) { faixa.gramasPct = Math.max(faixa.gramasPct, F.coresGramas); faixa.tempoPct = Math.max(faixa.tempoPct, F.coresTempo); }
    if (materialSuporte) { faixa.gramasPct = Math.max(faixa.gramasPct, F.materialSuporteGramas); avisos.push(MSG.estMaterialSuporte); }
    if (!maq.k || maq.k === K.maquinas.outra) faixa.tempoPct = Math.max(faixa.tempoPct, F.outraTempo);
    if (ctx.tempoMin > 0) faixa.tempoPct = Math.max(faixa.tempoPct, ctx.tempoMin);   // STL sem perfil ensinado
    const unicos = [];
    for (const a of avisos) if (unicos.indexOf(a) < 0 && unicos.length < 40) unicos.push(cortar(a, 2000));
    const r = {
      ok: true, base: 'estimativa', versao: K.versao, origem, impressora: maq.nome,
      porPlaca, gramasTotal: Math.round(gTot * 100) / 100, tempoSeg: Math.round(tTot), camadas: camTot, faixa,
      texto: MSG.estTexto(formatarGramas(gTot), formatarTempo(tTot), faixa.gramasPct, faixa.tempoPct),
      avisos: unicos,
    };
    if (partes) r.partes = partes;
    return r;
  }

  const API = {
    OTM_ESTIMAR,
    otmEstimar: async (bytes, opcoes) => {
      try { return await estimar(bytes, opcoes); } catch (e) { return erroDe(e); }
    },
    otmFormatarEstimativa: (gramas, segundos) => { try { return { gramas: formatarGramas(Number(gramas)), tempo: formatarTempo(Number(segundos)) }; } catch (e) { return { gramas: '', tempo: '' }; } },
  };
  if (typeof OTM_MSG === 'object' && OTM_MSG) Object.assign(OTM_MSG, {
    estFatiado: MSG.estFatiado, estSemPecas: MSG.estSemPecas, estSemMalha: MSG.estSemMalha, estMalhaGrande: MSG.estMalhaGrande,
    estMalhaGrandeCelular: MSG.estMalhaGrandeCelular, estConfig: MSG.estConfig,
  });
  void msg;
  for (const k of Object.keys(API)) globalThis[k] = API[k];
})();

/* Nexos — Otimizador de Arquivos: o tratamento das mensagens dentro do Web Worker.
   Não é carregado sozinho: o arquivo que a página usa é motor/otimizador-worker.js, montado por
   testes/montar-worker.mjs com otm-pacote.js + otm-otimizar.js + otm-estimar.js + este arquivo, colados nessa ordem (o worker não
   carrega outros scripts). Sem rede e sem código dinâmico: o worker só lê o arquivo que recebe e devolve bytes.
   O contrato completo (com exemplos) está em API-PAGINA.md, ao lado da pasta motor.

   Mensagens da página (uma de cada vez, na ordem em que chegam):
     { tipo: 'analisar', id, arquivo, nome, opcoes: { celular, quando, ensinados } }   análise, cartão e desenho da mesa
     { tipo: 'otimizar', id, arquivo, nome, escolhas, ensinados, regras }   análise e as duas cópias
     { tipo: 'gerar', id, escolhas, ensinados, regras }         refaz as cópias com o último arquivo (cada escolha)
     { tipo: 'ensinar', id, arquivo, nome, opcoes }              perfil de uma máquina (não troca o arquivo atual)
     { tipo: 'lerFatiado', id, arquivo, nome, opcoes: { receita, regras } }   um arquivo fatiado (aba Comparar; não troca o atual)
     { tipo: 'compararDevolvido', id, entregue, devolvido }      a cópia contra o arquivo salvo no Bambu Studio (aba Ajustes)
     { tipo: 'estimar', id, arquivo, nome, opcoes: { celular, config, regras, ensinados, maquina, filamento, processo } }   peso e
       tempo estimados sem fatiar (otmEstimar: 3MF, STL ou ZIP de STL; as regras, os ensinados, a máquina, o filamento e o processo
       só valem para STL e ZIP; não troca o arquivo atual; sem arquivo, estima o arquivo atual). Responde { tipo: 'estimado', id,
       resultado } e 'fim'
     Qualquer uma aceita tempoLimite (ms, até 2^31 − 1): passou dele, o worker avisa e se fecha. Cancelar = terminate()
     na página.
   Respostas (na ordem): { tipo: 'inicio', id } quando o pedido sai da fila e começa; { tipo: 'progresso', id, etapa,
     fracao }; { tipo: 'analise', id, resultado }; para cada cópia { tipo: 'copia', id, indice, copia (sem os bytes),
     pedacos } e os bytes em pedaços de 1 MB { tipo: 'bytes', id, indice, parte, total, dados (ArrayBuffer transferido) };
     { tipo: 'ensinado', id, resultado }; { tipo: 'lido', id, resultado } (lerFatiado e compararDevolvido); no fim { tipo: 'fim', id, ok, original, avisos } ou { tipo: 'erro', id, erro,
     codigo }. 'otimizar' de um arquivo fatiado ou de outra impressora manda a 'analise' (o cartão) e termina com 'erro'
     (codigo 'fatiado' ou 'impressora'), como o 'gerar'. */
'use strict';

(function () {
  const PEDACO = 1024 * 1024;
  const MAX_ESPERA = 2147483647;   // o maior tempo que o setTimeout aceita (acima disso ele dispara na hora)
  let arquivoAtual = null, nomeAtual = '';
  let fila = Promise.resolve();

  function enviar(msg, transferir) { postMessage(msg, transferir || []); }
  const tempoDe = v => (typeof v === 'number' && v > 0 ? Math.min(v, MAX_ESPERA) : 0);
  /* As opções da análise: as que vieram em opcoes, e por cima só as que vieram definidas em escolhas e ensinados. */
  function opcoesDaAnalise(d) {
    const op = Object.assign({}, d.opcoes && typeof d.opcoes === 'object' ? d.opcoes : {});
    const esc = d.escolhas && typeof d.escolhas === 'object' ? d.escolhas : {};
    if (esc.celular !== undefined) op.celular = esc.celular;
    if (esc.quando !== undefined) op.quando = esc.quando;
    if (d.ensinados !== undefined) op.ensinados = d.ensinados;
    return op;
  }

  async function tratar(d) {
    const id = d && typeof d === 'object' ? d.id : undefined;
    let parado = false, relogio = null;
    const falhou = r => { if (!parado) enviar({ tipo: 'erro', id, erro: r && r.erro ? r.erro : OTM_MSG.erro, codigo: r && r.codigo ? r.codigo : '' }); };
    if (!d || typeof d !== 'object' || typeof d.tipo !== 'string') { falhou(null); return; }
    enviar({ tipo: 'inicio', id });
    const limite = tempoDe(d.tempoLimite);
    if (limite) relogio = setTimeout(() => { if (parado) return; enviar({ tipo: 'erro', id, erro: OTM_MSG.tempoLimite, codigo: 'tempo' }); parado = true; close(); }, limite);
    const progresso = (etapa, fracao) => { if (!parado) enviar({ tipo: 'progresso', id, etapa, fracao }); };
    try {
      if (d.tipo === 'ensinar') {
        const r = await otmEnsinar(d.arquivo, Object.assign({}, d.opcoes, { nome: d.nome || (d.opcoes && d.opcoes.nome) }));
        if (parado) return;
        if (!r.ok) { falhou(r); return; }
        enviar({ tipo: 'ensinado', id, resultado: r });
        enviar({ tipo: 'fim', id, ok: true });
        return;
      }
      // a estimativa sem fatiar (botão "Ler peso e tempo" com um projeto): não troca o arquivo atual
      if (d.tipo === 'estimar') {
        if (typeof otmEstimar !== 'function') { falhou(null); return; }
        const op = d.opcoes && typeof d.opcoes === 'object' ? d.opcoes : {};
        const arq = d.arquivo != null ? d.arquivo : arquivoAtual;
        if (!arq) { falhou({ erro: OTM_MSG.semArquivo }); return; }
        const r = await otmEstimar(arq, { nome: d.nome || op.nome || (d.arquivo == null ? nomeAtual : ''), celular: !!op.celular, config: op.config,
          regras: op.regras, ensinados: op.ensinados, maquina: op.maquina, filamento: op.filamento, processo: op.processo, aoProgresso: progresso });
        if (parado) return;
        if (!r.ok) { falhou(r); return; }
        enviar({ tipo: 'estimado', id, resultado: r });
        enviar({ tipo: 'fim', id, ok: true });
        return;
      }
      // as leituras das abas Comparar e Ajustes: arquivos próprios, que não trocam o arquivo atual
      if (d.tipo === 'lerFatiado' || d.tipo === 'compararDevolvido') {
        const op = d.opcoes && typeof d.opcoes === 'object' ? d.opcoes : {};
        const r = d.tipo === 'lerFatiado' ? await otmLerFatiado(d.arquivo, Object.assign({}, op, { nome: d.nome || op.nome }))
          : await otmCompararDevolvido(d.entregue, d.devolvido, op);
        if (parado) return;
        if (!r.ok) { falhou(r); return; }
        enviar({ tipo: 'lido', id, resultado: r });
        enviar({ tipo: 'fim', id, ok: true });
        return;
      }
      if (d.tipo !== 'analisar' && d.tipo !== 'otimizar' && d.tipo !== 'gerar') { falhou(null); return; }
      if (d.arquivo != null) { arquivoAtual = d.arquivo; nomeAtual = String(d.nome || d.arquivo.name || ''); }
      if (!arquivoAtual) { falhou({ erro: OTM_MSG.semArquivo }); return; }
      const escolhas = Object.assign({}, d.escolhas, { nome: nomeAtual, aoProgresso: progresso });
      if (d.tipo === 'analisar' || d.tipo === 'otimizar') {
        const a = await otmAnalisar(arquivoAtual, Object.assign(opcoesDaAnalise(d), { nome: nomeAtual, aoProgresso: progresso }));
        if (parado) return;
        if (!a.ok) { falhou(a); return; }
        enviar({ tipo: 'analise', id, resultado: a });
        if (d.tipo === 'analisar') { enviar({ tipo: 'fim', id, ok: true }); return; }
        // otimizar de um fatiado ou de outra impressora: o cartão já foi; termina como o gerar (sem cópias)
        if (a.tipo === 'fatiado') { falhou({ erro: OTM_MSG.fatiado, codigo: 'fatiado' }); return; }
        if (!a.suportada) { falhou({ erro: a.motivo, codigo: 'impressora' }); return; }
      }
      const g = await otmGerar(arquivoAtual, escolhas, d.ensinados, d.regras);
      if (parado) return;
      if (!g.ok) { falhou(g); return; }
      g.copias.forEach((c, indice) => {
        const bytes = c.bytes, pedacos = [];
        if (bytes) for (let o = 0; o < bytes.length; o += PEDACO) pedacos.push(bytes.slice(o, Math.min(bytes.length, o + PEDACO)).buffer);
        enviar({ tipo: 'copia', id, indice, copia: Object.assign({}, c, { bytes: null }), pedacos: bytes ? pedacos.length : 0 });
        pedacos.forEach((b, parte) => enviar({ tipo: 'bytes', id, indice, parte, total: pedacos.length, dados: b }, [b]));
      });
      enviar({ tipo: 'fim', id, ok: true, original: g.original, avisos: g.avisos });
    } catch (e) {
      falhou(null);
    } finally {
      if (relogio) clearTimeout(relogio);
    }
  }

  addEventListener('message', ev => {
    const d = ev && ev.data;
    fila = fila.then(() => tratar(d), () => tratar(d));
  });
})();
