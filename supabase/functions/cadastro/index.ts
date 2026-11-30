// Nexos — cadastro de conta sem e-mail de confirmação.
// Só cria (ou redefine a senha de) uma conta em dois casos, sempre com um código:
//  1. primeira conta do sistema (a dona): código de primeiro acesso;
//  2. e-mail convidado por alguém da equipe (Perfil > Equipe): código do convite, válido por 7 dias.
// A senha da conta dona nunca é trocada por convite: só com o código de primeiro acesso, que serve de
// chave de recuperação para quem administra o sistema. Toda conta criada aqui recebe a marca
// app_metadata.nexos = true, que o banco exige para liberar o acesso.
// Publicada com verify_jwt = false: quem chama ainda não tem conta, e as regras acima fazem a proteção.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
// Chave de serviço: a nova (SUPABASE_SECRET_KEYS, um JSON com a chave "default") quando existir; senão a antiga,
// que o Supabase desliga no fim de 2026.
function chaveServico(): string {
  try {
    const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
    if (k) return k;
  } catch { /* projeto só com as chaves antigas */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}
// Senha recusada pelas regras de senha do painel (tamanho mínimo, tipos de caractere, "senhas vazadas"): a biblioteca lança
// o erro weak_password com os motivos (length, characters, pwned). senhaFraca devolve o motivo em português, com o mínimo e os
// tipos que a própria mensagem do servidor traz, ou "" quando o erro é outro. As frases são as mesmas de porqueDaSenha e
// senhaRecusada, em js/auth.js (tests/senha/testar.mjs confere que as duas dão o mesmo texto).
const SENHA_LONGA = "A senha passou do limite de tamanho: cabem até 72 letras sem acento, e cada letra com acento ou ç conta como 2. Use uma senha um pouco mais curta.";
function tiposDaSenha(m: string): string {   // os conjuntos que a mensagem lista em "at least one character of each: ..."
  const t: string[] = [];
  if (/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(m)) t.push("uma letra");
  else {
    if (/abcdefghijklmnopqrstuvwxyz/.test(m)) t.push("uma letra minúscula");
    if (/ABCDEFGHIJKLMNOPQRSTUVWXYZ/.test(m)) t.push("uma letra maiúscula");
  }
  if (/0123456789/.test(m)) t.push("um número");
  if (/each:[\s\S]*[!@#$%^&*]/.test(m)) t.push("um símbolo (como ! @ # $)");
  return t.length < 2 ? t.join("") : t.slice(0, -1).join(", ") + " e " + t[t.length - 1];
}
function senhaFraca(e: unknown): string {
  const x = (e ?? {}) as { code?: unknown; name?: unknown; message?: unknown; reasons?: unknown };
  const motivos = Array.isArray(x.reasons) ? x.reasons.map(String) : [];
  const msg = String(x.message ?? "");
  if (/cannot be longer than|exceeds 72 bytes/i.test(msg)) return SENHA_LONGA;
  if (!(x.code === "weak_password" || x.name === "AuthWeakPasswordError" || motivos.length ||
    /weak|easy to guess|at least \d+ char|should contain/i.test(msg))) return "";   // sem "pwned": o erro do HaveIBeenPwned fora do ar não é senha vazada
  const p: string[] = [];
  if (motivos.includes("pwned") || /known to be weak|easy to guess/i.test(msg)) p.push("já apareceu em vazamentos de senhas de outros sites");
  if (motivos.includes("length") || /at least \d+ char/i.test(msg)) {
    const n = /at least (\d+) char/i.exec(msg);
    p.push(n ? "é mais curta do que o mínimo de " + n[1] + " caracteres" : "é mais curta do que o mínimo definido");
  }
  if (motivos.includes("characters") || /should contain/i.test(msg)) {
    const t = tiposDaSenha(msg);
    p.push(t ? "precisa ter pelo menos " + t : "não tem os tipos de caractere exigidos");
  }
  return "O servidor recusou essa senha" + (p.length ? ": ela " + p.join(" e ") : "") + ". Escolha outra, longa e que você não use em nenhum outro lugar.";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Método não permitido." }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, chaveServico(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { count, error: eM } = await admin.from("membros").select("user_id", { count: "exact", head: true });
    if (eM) throw eM;
    const primeiro = (count ?? 0) === 0;

    // a tela de cadastro pergunta se ainda falta criar a primeira conta, para explicar qual código pedir
    if (body.consulta === true) return json({ primeiro });

    // no máximo 30 tentativas por minuto vindas do mesmo endereço de internet
    // endereço de verdade de quem chama: o da Cloudflare (que ninguém consegue forjar) ou o último da cadeia de proxies
    const cadeia = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-real-ip") ?? cadeia[cadeia.length - 1] ?? "sem-ip";
    const { data: liberado, error: eLim } = await admin.rpc("cadastro_limite", { p_ip: ip });
    if (eLim) throw eLim;
    if (liberado === false) return json({ erro: "Muitas tentativas seguidas. Espere um minuto e tente de novo." }, 429);

    const mail = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const codigo = String(body.codigo ?? "").slice(0, 40);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail) || mail.length > 200) return json({ erro: "E-mail inválido." }, 400);
    if (password.length < 8 || password.length > 72) return json({ erro: "A senha precisa ter de 8 a 72 caracteres." }, 400);
    if (new TextEncoder().encode(password).length > 72) return json({ erro: SENHA_LONGA }, 400);   // o servidor de login conta bytes

    let recuperaDona = false;
    if (primeiro) {
      const { data: situacao, error: eK } = await admin.rpc("confere_codigo", { p: codigo });
      if (eK) throw eK;
      if (situacao !== "ok") return json({ erro: "Código de primeiro acesso incorreto.", precisaCodigo: true }, 403);
    } else {
      const { data: situacao, error: eC } = await admin.rpc("confere_convite", { p_email: mail, p_codigo: codigo });
      if (eC) throw eC;
      if (situacao === "vencido") return json({ erro: "Este convite venceu. Peça um convite novo em Perfil → Equipe.", precisaCodigo: true }, 403);
      if (situacao !== "ok") {
        // sem convite válido: só passa se for a conta dona com o código de primeiro acesso (recuperação de senha)
        const { data: dona, error: eDo } = await admin.from("membros").select("user_id").eq("email", mail).eq("papel", "dono").maybeSingle();
        if (eDo) throw eDo;
        if (dona) {
          const { data: chave, error: eCh } = await admin.rpc("confere_codigo", { p: codigo });
          if (eCh) throw eCh;
          recuperaDona = chave === "ok";
        }
        if (!recuperaDona) {
          return json({ erro: "E-mail não convidado ou código incorreto. Confira com quem convidou você.", precisaCodigo: true }, 403);
        }
      }
    }

    // acha a conta pelo e-mail direto no banco (sem limite de quantidade de contas)
    const { data: uid, error: eU } = await admin.rpc("usuario_por_email", { p: mail });
    if (eU) throw eU;
    let existente: { id: string; app_metadata?: Record<string, unknown> } | null = null;
    if (uid) {
      const { data: achado, error: eG } = await admin.auth.admin.getUserById(String(uid));
      if (eG) throw eG;
      existente = achado.user;
    }
    if (existente) {
      if (!primeiro && !recuperaDona) {
        const { data: m, error: eD } = await admin.from("membros").select("papel").eq("user_id", existente.id).maybeSingle();
        if (eD) throw eD;
        if (m && m.papel === "dono") return json({ erro: "A senha da conta dona não é redefinida por convite." }, 403);
      }
      const { error } = await admin.auth.admin.updateUserById(existente.id, {
        password, email_confirm: true, app_metadata: { ...(existente.app_metadata ?? {}), nexos: true },
      });
      if (error) throw error;
    } else {
      const { error } = await admin.auth.admin.createUser({ email: mail, password, email_confirm: true, app_metadata: { nexos: true } });
      if (error) throw error;
    }
    return json({ ok: true });
  } catch (e) {
    const fraca = senhaFraca(e);   // repetir a mesma senha não adianta: diz o motivo
    if (fraca) return json({ erro: fraca }, 400);
    console.error("cadastro", e);
    return json({ erro: "Não foi possível criar a conta agora. Tente de novo." }, 500);
  }
});
