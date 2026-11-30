// Nexos — senha recusada (versão 24), em node puro: o texto que js/auth.js (senhaRecusada, porqueDaSenha, tiposDaSenha,
// senhaLongaDemais) e a função cadastro (supabase/functions/cadastro/index.ts: senhaFraca, tiposDaSenha, SENHA_LONGA) mostram quando
// o servidor de login recusa uma senha, com as respostas de verdade do servidor (supabase/auth), e a ordem dos passos que importam.
// As funções são recortadas do texto dos arquivos (a função de borda não pode ser importada no node: import "npm:" e Deno.serve no
// topo) e os tipos do TypeScript saem com trocas ancoradas: se o código mudar de forma, o teste falha em vez de passar sem conferir.
// Uso: node tests/senha/testar.mjs [--auth=caminho] [--borda=caminho]   (os caminhos trocam os arquivos por cópias, para testar mutantes)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = n => (process.argv.find(a => a.startsWith('--' + n + '=')) || '').slice(n.length + 3);
const ler = (f, alt) => fs.readFileSync(alt || path.join(RAIZ, f), 'utf8').replace(/\r\n?/g, '\n');
const AUTH = ler('js/auth.js', arg('auth')), BORDA = ler('supabase/functions/cadastro/index.ts', arg('borda'));

const R = [];
const ok = (nome, cond, info) => {
  R.push(!!cond);
  console.log((cond ? 'OK     ' : 'FALHOU ') + nome + (cond ? '' : ' -> ' + JSON.stringify(info)));
};
function recorta(txt, inicio) {   // de "inicio" até a chave que fecha o primeiro bloco
  const i = txt.indexOf(inicio);
  if (i < 0) throw new Error('não achei: ' + inicio);
  let n = 0;
  for (let k = txt.indexOf('{', i); k < txt.length; k++) {
    if (txt[k] === '{') n++;
    else if (txt[k] === '}' && --n === 0) return txt.slice(i, k + 1);
  }
  throw new Error('fim não achado: ' + inicio);
}
const linha = (txt, inicio) => {
  const i = txt.indexOf(inicio);
  if (i < 0) throw new Error('não achei: ' + inicio);
  return txt.slice(i, txt.indexOf('\n', i));
};
function semTipos(txt, trocas) {
  for (const [de, para] of trocas) {
    const n = txt.split(de).length - 1;
    if (n !== 1) throw new Error('troca de tipo achada ' + n + ' vezes: ' + de);
    txt = txt.split(de).join(para);
  }
  return txt;
}

let A = null, B = null, erroCarga = '';
try {
  const ctxA = { TextEncoder };
  vm.runInNewContext([linha(AUTH, 'const SENHA_LONGA = '), linha(AUTH, 'const senhaLongaDemais = '), recorta(AUTH, 'function tiposDaSenha('),
    recorta(AUTH, 'function porqueDaSenha('), recorta(AUTH, 'function senhaRecusada('),
    'this.r = { SENHA_LONGA, senhaLongaDemais, senhaRecusada };'].join('\n'), ctxA);
  A = ctxA.r;
  const ctxB = { TextEncoder };
  vm.runInNewContext([linha(BORDA, 'const SENHA_LONGA = '),
    semTipos(recorta(BORDA, 'function tiposDaSenha('), [['(m: string): string {', '(m) {'], ['const t: string[] = [];', 'const t = [];']]),
    semTipos(recorta(BORDA, 'function senhaFraca('), [['(e: unknown): string {', '(e) {'],
      [' as { code?: unknown; name?: unknown; message?: unknown; reasons?: unknown };', ';'], ['const p: string[] = [];', 'const p = [];']]),
    'this.r = { SENHA_LONGA, senhaFraca };'].join('\n'), ctxB);
  B = ctxB.r;
} catch (e) { erroCarga = String((e && e.message) || e); }
ok('as funções da senha recusada saem do js/auth.js e da função cadastro', A && B, erroCarga);
if (!A || !B) { console.log('\n' + R.filter(Boolean).length + ' de ' + R.length + ' verificações passaram.'); process.exit(1); }

// respostas do servidor de login (supabase/auth): weak_password traz os motivos; o texto traz o mínimo e os conjuntos exigidos
const fraca = (reasons, message) => Object.assign(new Error(message), { name: 'AuthWeakPasswordError', code: 'weak_password', status: 422, reasons });
const api = (code, status, message) => Object.assign(new Error(message), { name: 'AuthApiError', code, status });
const INI = 'O servidor recusou essa senha: ela ', FIM = '. Escolha outra, longa e que você não use em nenhum outro lugar.';
const casos = [
  ['vazada', fraca(['pwned'], 'Password is known to be weak and easy to guess, please choose a different one.'), INI + 'já apareceu em vazamentos de senhas de outros sites' + FIM],
  ['curta, com o mínimo de 12', fraca(['length'], 'Password should be at least 12 characters.'), INI + 'é mais curta do que o mínimo de 12 caracteres' + FIM],
  ['sem um dos tipos (minúsculas, maiúsculas e números)', fraca(['characters'], 'Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, ABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789.'),
    INI + 'precisa ter pelo menos uma letra minúscula, uma letra maiúscula e um número' + FIM],
  ['sem um dos tipos (letras e números)', fraca(['characters'], 'Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789.'),
    INI + 'precisa ter pelo menos uma letra e um número' + FIM],
  ['sem um dos tipos (com símbolos)', fraca(['characters'], "Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, ABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789, !@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~."),
    INI + 'precisa ter pelo menos uma letra minúscula, uma letra maiúscula, um número e um símbolo (como ! @ # $)' + FIM],
  ['curta e vazada', fraca(['length', 'pwned'], 'Password should be at least 12 characters. Password is known to be weak and easy to guess, please choose a different one.'),
    INI + 'já apareceu em vazamentos de senhas de outros sites e é mais curta do que o mínimo de 12 caracteres' + FIM],
  ['só os motivos, sem texto', { reasons: ['pwned'] }, INI + 'já apareceu em vazamentos de senhas de outros sites' + FIM],
  ['longa demais (servidor atual)', api('validation_failed', 422, 'Password cannot be longer than 72 characters'), 'SENHA_LONGA'],
  ['longa demais (servidor antigo)', api('unexpected_failure', 500, 'bcrypt: password length exceeds 72 bytes'), 'SENHA_LONGA'],
  ['outro erro: mesma senha', api('same_password', 422, 'New password should be different from the old password.'), ''],
  ['outro erro: senha atual errada (Require current password)', api('current_password_invalid', 400, 'Current password required when setting new password.'), ''],
  ['outro erro: reautenticar (Secure password change)', api('reauthentication_needed', 400, 'Password update requires reauthentication'), ''],
  ['outro erro: e-mail já cadastrado', api('email_exists', 422, 'A user with this email address has already been registered'), ''],
  ['outro erro: limite de pedidos', api('over_request_rate_limit', 429, 'Request rate limit reached'), ''],
  ['outro erro: sem internet', Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }), ''],
  ['outro erro: HaveIBeenPwned fora do ar (não é senha vazada)', Object.assign(new Error('Unable to perform password strength check with HaveIBeenPwned.org.'), { name: 'AuthRetryableFetchError', status: 500 }), ''],
  ['outro erro: banco', { code: '42501', message: 'permission denied for table membros', details: null, hint: null }, ''],
  ['outro erro: nada', null, ''],
];
for (const [nome, erro, esperado] of casos) {
  const e = esperado === 'SENHA_LONGA' ? A.SENHA_LONGA : esperado;
  const a = A.senhaRecusada(erro), b = B.senhaFraca(erro);
  ok('mesmo texto no site e na função: ' + nome, a === e && b === e, { site: a, funcao: b, esperado: e });
}
ok('a frase da senha longa demais é a mesma no site e na função', A.SENHA_LONGA === B.SENHA_LONGA && /72/.test(A.SENHA_LONGA), { site: A.SENHA_LONGA, funcao: B.SENHA_LONGA });

// 72 bytes, não 72 letras: a frase de 64 letras com acento passa no maxlength e no .length, mas o servidor recusa
const frase = 'Não esqueço: a canção do sabiá às três da manhã é a minha senha!';
const bytes = s => new TextEncoder().encode(s).length;
ok('senhaLongaDemais conta bytes (acento e ç contam 2)', frase.length <= 72 && bytes(frase) > 72 && A.senhaLongaDemais(frase)
  && !A.senhaLongaDemais('a'.repeat(72)) && A.senhaLongaDemais('a'.repeat(73)) && !A.senhaLongaDemais('ç'.repeat(36)) && A.senhaLongaDemais('ç'.repeat(37)),
  { letras: frase.length, bytes: bytes(frase) });

// a ordem dos passos: a função confere os 72 bytes antes de olhar os códigos; o catch explica a senha recusada antes do erro genérico.
// As âncoras começam na quebra de linha e no recuo: uma linha comentada ("// if ...") ou levada para dentro de outro bloco não passa.
const iTam = BORDA.indexOf('\n    if (password.length < 8 || password.length > 72)');
const iBytes = BORDA.indexOf('\n    if (new TextEncoder().encode(password).length > 72) return json({ erro: SENHA_LONGA }, 400);');
const iPrimeiro = BORDA.indexOf('\n    if (primeiro) {'), iCodigo = BORDA.indexOf('admin.rpc("confere_codigo"');
ok('a função cadastro recusa a senha de mais de 72 bytes antes de conferir os códigos e de mexer na conta (nos dois caminhos: primeira conta e convite)',
  iTam >= 0 && iBytes > iTam && iPrimeiro > iBytes && iCodigo > iBytes, { iTam, iBytes, iPrimeiro, iCodigo });
const iCatch = BORDA.indexOf('\n  } catch (e) {\n    const fraca = senhaFraca(e);');
const i400 = BORDA.indexOf('\n    if (fraca) return json({ erro: fraca }, 400);');
const i500 = BORDA.indexOf('\n    return json({ erro: "Não foi possível criar a conta agora. Tente de novo." }, 500);');
ok('o catch final da função explica a senha recusada (400) antes do erro genérico (500)',
  iCatch >= 0 && iCatch === BORDA.lastIndexOf('\n  } catch (e) {') && i400 > iCatch && i500 > i400, { iCatch, i400, i500 });
const trocar = recorta(AUTH, 'async function trocarSenha('), cad = recorta(AUTH, 'async function fazerCadastro(');
const tLonga = trocar.indexOf("\n  if (senhaLongaDemais(nova)) return toast(SENHA_LONGA, 'bad');"), tConfere = trocar.indexOf('await confereSenhaAtual(atual)');
const cLonga = cad.indexOf('\n  if (senhaLongaDemais(senha)) return authMsg(SENHA_LONGA);'), cChama = cad.indexOf('chamarCadastro(');
ok('Minha conta e Criar conta recusam a senha de mais de 72 bytes antes de falar com o servidor', tLonga >= 0 && tConfere > tLonga && cLonga >= 0 && cChama > cLonga,
  { tLonga, tConfere, cLonga, cChama });

const passou = R.filter(Boolean).length;
console.log('\n' + passou + ' de ' + R.length + ' verificações passaram.');
process.exitCode = passou === R.length ? 0 : 1;
