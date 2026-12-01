// Testes do lint da checagem da resolução por IA (lint-da-resolucao.mjs).
// O JSON é o formato real do ESLint (--format json); caminhos e mensagens são
// inventados. O teste de ponta a ponta monta um repo git com os dois lados e o
// merge, e um "eslint" de mentira em node_modules/.bin, que conta as linhas com
// "ERRO" de cada arquivo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arquivosDeCodigo, contarErros, errosNovos, linhasDosErros, principal } from './lint-da-resolucao.mjs';

const RAIZ = '/w';
const res = (arquivo, ...msgs) => ({ filePath: `${RAIZ}/${arquivo}`, messages: msgs });
const erro = (ruleId, line = 1, message = 'x') => ({ ruleId, severity: 2, line, column: 1, message });
const aviso = (ruleId) => ({ ruleId, severity: 1, line: 1, column: 1, message: 'aviso' });

test('arquivosDeCodigo: só os de código, sem repetir, aceitando rota do Next', () => {
  assert.deepEqual(arquivosDeCodigo('src/a.ts, src/b.css,src/app/(painel)/[id]/page.tsx,src/a.ts,,README.md,x.mjs'),
    ['src/a.ts', 'src/app/(painel)/[id]/page.tsx', 'x.mjs']);
  assert.deepEqual(arquivosDeCodigo(undefined), []);
});

test('contarErros: conta só erro (severity 2), por arquivo e regra, com o caminho relativo', () => {
  const c = contarErros([res('src/a.ts', erro('no-unused-vars'), erro('no-unused-vars', 3), aviso('no-console')), res('src/b.ts', { severity: 2, fatal: true, message: 'Parsing error' })], RAIZ);
  assert.deepEqual([...c], [['src/a.ts|no-unused-vars', 2], ['src/b.ts|(parse)', 1]]);
});

test('errosNovos: passa o que um dos lados já tinha (dívida), barra o que passa do maior dos dois', () => {
  const lateral = new Map([['a|r1', 2], ['a|r2', 1], ['b|r1', 3]]);
  const pr = new Map([['a|r1', 2], ['b|r1', 1]]);
  const main = new Map([['a|r2', 1], ['b|r1', 2]]);
  assert.deepEqual(errosNovos(lateral, pr, main), [{ chave: 'b|r1', lateral: 3, permitido: 2 }]);
  assert.deepEqual(errosNovos(new Map([['a|r', 1]]), new Map([['a|r', 1]]), new Map()), []);
});

test('linhasDosErros: só os erros das chaves novas, com linha e regra', () => {
  const r = [res('src/a.ts', erro('r1', 4, 'primeira linha\nsegunda'), erro('r2', 9)), res('src/b.ts', erro('r1', 2))];
  assert.deepEqual(linhasDosErros(r, RAIZ, [{ chave: 'src/a.ts|r1', lateral: 1, permitido: 0 }]), ['src/a.ts:4:1  error  primeira linha  (r1)']);
});

function repoDeTeste() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lint-resolucao-')));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'teste');
  git('config', 'user.email', 'teste@exemplo.invalid');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a.ts'), 'base\nERRO antigo\n');
  writeFileSync(join(dir, 'src/b.ts'), 'base\n');
  mkdirSync(join(dir, 'src/app/(painel)/[...rota]'), { recursive: true });
  writeFileSync(join(dir, 'src/app/(painel)/[...rota]/page.tsx'), 'base\nERRO da rota\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'pr');
  writeFileSync(join(dir, 'src/a.ts'), 'base\nERRO antigo\nda pr\n');
  git('commit', '-q', '-am', 'pr');
  git('checkout', '-q', 'main');
  writeFileSync(join(dir, 'src/b.ts'), 'base\nda main\n');
  git('commit', '-q', '-am', 'main');
  const main = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', 'pr');
  git('merge', '-q', '--no-edit', main);
  // O "eslint" de mentira: um erro por linha com ERRO, no formato JSON do ESLint, e saída 1 quando acha.
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  const falso = join(dir, 'node_modules/.bin/eslint');
  writeFileSync(falso, `#!/usr/bin/env node
const fs = require('fs'); const path = require('path');
const arquivos = process.argv.slice(2).filter((a) => !a.startsWith('--') && a !== 'json');
const out = arquivos.map((a) => ({ filePath: path.resolve(a), messages: fs.readFileSync(a, 'utf8').split('\\n').flatMap((l, i) => l.includes('ERRO') ? [{ ruleId: 'regra', severity: 2, line: i + 1, column: 1, message: l }] : []) }));
process.stdout.write(JSON.stringify(out));
process.exit(out.some((r) => r.messages.length) ? 1 : 0);
`);
  chmodSync(falso, 0o755);
  return { dir, git };
}

test('de ponta a ponta: o erro que já existia passa; o que a junção trouxe barra; a pasta volta à lateral', (t) => {
  const { dir, git } = repoDeTeste();
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(dir);
  const log = [];
  t.mock.method(console, 'log', (...a) => log.push(a.join(' ')));

  assert.equal(principal({ ARQUIVOS: 'src/a.ts,src/b.ts,src/c.css,src/app/(painel)/[...rota]/page.tsx' }, dir), 0);
  assert.match(log.join('\n'), /já existiam na PR ou na main/);

  // a "IA" deixa um erro novo dentro do próprio merge (a lateral é sempre o commit de merge, com os dois pais)
  writeFileSync(join(dir, 'src/b.ts'), 'base\nda main\nERRO novo\n');
  git('commit', '-q', '--amend', '--no-edit', '-a');
  log.length = 0;
  assert.equal(principal({ ARQUIVOS: 'src/a.ts,src/b.ts,src/app/(painel)/[...rota]/page.tsx' }, dir), 1);
  assert.match(log.join('\n'), /src\/b\.ts: regra: 1 erro\(s\) no merge, no máximo 0 nos lados/);
  assert.match(log.join('\n'), /src\/b\.ts:3:1 {2}error {2}ERRO novo {2}\(regra\)/);
  // a pasta voltou à lateral depois de lintar as versões dos dois lados
  assert.equal(readFileSync(join(dir, 'src/b.ts'), 'utf8'), 'base\nda main\nERRO novo\n');
  assert.equal(git('status', '--porcelain', '--', 'src').trim(), '');
});

test('sem arquivo de código, ou sem ESLint no front, passa sem lintar', (t) => {
  const log = [];
  t.mock.method(console, 'log', (...a) => log.push(a.join(' ')));
  assert.equal(principal({ ARQUIVOS: 'README.md,src/x.css' }), 0);
  assert.match(log.join('\n'), /nenhum arquivo de código/);
});
