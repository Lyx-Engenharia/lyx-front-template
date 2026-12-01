// Lint da checagem da resolução de conflito por IA (lyx-checar-resolucao-ia.yml,
// 30/11/2026, TB-4483).
//
// A junção não pode trazer erro de lint que nenhum dos dois lados tinha. Para
// cada arquivo de código que a IA reescreveu, conta os erros do ESLint por
// (arquivo, regra) em três versões: a da lateral (o merge, HEAD), a da PR
// (HEAD^1) e a da main (HEAD^2). Passa quando a lateral não tem, em nenhum
// arquivo, mais erros de uma regra do que o maior dos dois lados. Dívida que já
// existia em um dos lados não reprova a resolução, como na catraca do lyx-audit;
// o CI da PR (lyx-audit.yml) ainda roda inteiro depois que o agente avança a
// branch.
//
// Roda dentro do container da checagem, na pasta da lateral (cwd), com o ESLint
// do próprio front (node_modules/.bin/eslint). Troca os arquivos pela versão de
// cada lado só para lintar, e devolve a pasta ao commit da lateral no fim.
// Saída 0: passa; 1: a junção trouxe erro novo (o passo "Lint" falha, e o agente
// manda este log para a IA tentar de novo).
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Os arquivos que o ESLint dos fronts linta. */
export const LINTAVEL = /\.[cm]?[jt]sx?$/;

/** A lista do input `arquivos` (separada por vírgula), só os de código. */
export function arquivosDeCodigo(texto) {
  return [...new Set(String(texto ?? '').split(',').map((a) => a.trim()).filter((a) => a && LINTAVEL.test(a)))];
}

function caminhoRelativo(caminho, raiz) {
  const rel = isAbsolute(caminho) && raiz ? relative(raiz, caminho) : caminho;
  return rel.split(sep).join('/');
}

/** Os erros (severity 2) do JSON do ESLint, contados por "arquivo|regra". */
export function contarErros(resultados, raiz) {
  const contagem = new Map();
  for (const r of resultados ?? []) {
    const arquivo = caminhoRelativo(r.filePath, raiz);
    for (const m of r.messages ?? []) {
      if (m.severity !== 2) continue;
      const chave = `${arquivo}|${m.ruleId ?? (m.fatal ? '(parse)' : '(sem regra)')}`;
      contagem.set(chave, (contagem.get(chave) ?? 0) + 1);
    }
  }
  return contagem;
}

/** Os erros da lateral acima do maior dos dois lados, em ordem: [{ chave, lateral, permitido }]. */
export function errosNovos(lateral, ladoPr, ladoMain) {
  const novos = [];
  for (const [chave, n] of lateral) {
    const permitido = Math.max(ladoPr.get(chave) ?? 0, ladoMain.get(chave) ?? 0);
    if (n > permitido) novos.push({ chave, lateral: n, permitido });
  }
  return novos.sort((a, b) => a.chave.localeCompare(b.chave));
}

/** As linhas do log para os erros novos: "arquivo:linha:coluna  mensagem  (regra)", só das chaves novas. */
export function linhasDosErros(resultados, raiz, novos) {
  const chaves = new Set(novos.map((n) => n.chave));
  const linhas = [];
  for (const r of resultados ?? []) {
    const arquivo = caminhoRelativo(r.filePath, raiz);
    for (const m of r.messages ?? []) {
      const regra = m.ruleId ?? (m.fatal ? '(parse)' : '(sem regra)');
      if (m.severity !== 2 || !chaves.has(`${arquivo}|${regra}`)) continue;
      linhas.push(`${arquivo}:${m.line ?? 0}:${m.column ?? 0}  error  ${String(m.message ?? '').split('\n')[0]}  (${regra})`);
    }
  }
  return linhas;
}

function eslint(arquivos) {
  if (!arquivos.length) return [];
  try {
    const saida = execFileSync('node_modules/.bin/eslint', ['--format', 'json', ...arquivos.map((a) => `./${a}`)],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] });
    return JSON.parse(saida);
  } catch (e) {
    // Saída 1 do ESLint é "achei erro", com o JSON no stdout; 2 é a configuração ou o ESLint que quebrou.
    if (e && e.status === 1 && e.stdout) return JSON.parse(e.stdout);
    throw e;
  }
}

function versao(rev, arquivo) {
  try {
    return execFileSync('git', ['show', `${rev}:${arquivo}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** Linta os arquivos na versão de um lado (o que não existe lá fica de fora) e devolve a pasta à lateral. */
function lintDoLado(rev, arquivos) {
  const presentes = [];
  try {
    for (const a of arquivos) {
      const conteudo = versao(rev, a);
      if (conteudo == null) { rmSync(a, { force: true }); continue; }
      writeFileSync(a, conteudo);
      presentes.push(a);
    }
    return eslint(presentes);
  } finally {
    // literal: [id] e [...rota] da rota do Next não são glob
    execFileSync('git', ['--literal-pathspecs', 'checkout', '-q', 'HEAD', '--', ...arquivos]);
  }
}

export function principal(env = process.env, raiz = process.cwd()) {
  const arquivos = arquivosDeCodigo(env.ARQUIVOS).filter((a) => existsSync(a));
  if (!arquivos.length) { console.log('== nenhum arquivo de código para o lint'); return 0; }
  if (!existsSync('node_modules/.bin/eslint')) { console.log('== sem ESLint neste front: lint pulado'); return 0; }
  console.log(`== lint de ${arquivos.length} arquivo(s): ${arquivos.join(' ')}`);
  const resultadosDaLateral = eslint(arquivos);
  const lateral = contarErros(resultadosDaLateral, raiz);
  if (!lateral.size) { console.log('== nenhum erro de lint nos arquivos da resolução'); return 0; }
  const novos = errosNovos(lateral, contarErros(lintDoLado('HEAD^1', arquivos), raiz), contarErros(lintDoLado('HEAD^2', arquivos), raiz));
  if (!novos.length) {
    console.log('== os erros de lint destes arquivos já existiam na PR ou na main (dívida): a resolução passa');
    return 0;
  }
  console.log('== a resolução trouxe erro de lint que nenhum dos dois lados tinha:');
  for (const n of novos) console.log(`error: ${n.chave.replace('|', ': ')}: ${n.lateral} erro(s) no merge, no máximo ${n.permitido} nos lados`);
  for (const l of linhasDosErros(resultadosDaLateral, raiz, novos)) console.log(l);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(principal());
