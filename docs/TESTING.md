# Como escrever testes na Lyx

> Doc canônica de testes. Vale pra **todos os repos Lyx** (monolito, fronts, BIs). Cada repo importa o reusable workflow `lyx-audit.yml` que aplica as regras descritas aqui.

## Por que testar

Tu vai escrever código que **outras pessoas vão mexer**. Sem teste, qualquer alteração futura pode quebrar comportamento que tu garantiu. Teste = documentação executável do que o código DEVE fazer.

Na Lyx, **teste é obrigatório**:
- Coverage gate de **75% lines / 40% branches** (regra `error`, bloqueia merge). Na PR vale a catraca: barra o que a PR piora; o arquivo que ela cria ou altera abaixo do mínimo aparece como aviso (ver [Catraca na PR](#catraca-na-pr-padrão))
- Todo `*.service.ts` e `*.controller.ts` precisa de `*.spec.ts` sibling (regra ESLint `lyx/missing-spec`)
- CI roda em cada PR: o `pr.yml` do repo chama o `lyx-audit.yml` do lyx-front-template (modelo em [`consumidor/pr.yml`](../consumidor/pr.yml))

## Os 3 tipos de teste

Cada tipo cobre um nível diferente. Pensa em camadas:

```
┌─────────────────────────┐
│  SMOKE (pós-deploy)     │  ← curl/Playwright contra app real em prod/preview
├─────────────────────────┤
│  INTEGRATION (PR)       │  ← function + dep externa (fetch mock, DB, etc)
├─────────────────────────┤
│  UNIT (PR)              │  ← function pura, mocks pesados
└─────────────────────────┘
```

### 1. Unit test (`*.spec.ts`)

**O que testa:** lógica pura. Função recebe X, retorna Y. Zero I/O.

**Quando escrever:** sempre que houver decisão (if/switch), cálculo, transformação. Cada caminho da função = 1 caso de teste.

**Como roda:** `npm run test:unit` (ou `npm test` que roda tudo).

**Exemplo:**

```ts
import { describe, it, expect } from "vitest";
import { calculateTotal } from "./calc.service";

describe("calc.service", () => {
  describe("calculateTotal", () => {
    it("retorna 0 pra carrinho vazio", () => {
      expect(calculateTotal([])).toBe(0);
    });

    it("VIP + bulk = 28% combinado (multiplicativo, NÃO 30%)", () => {
      const items = [{ id: "a", price: 100, quantity: 10 }];
      expect(calculateTotal(items, "vip")).toBe(720);
    });
  });
});
```

**Regras:**
- `describe('<arquivo>')` no topo, `describe('<função>')` por função
- `it('cenário descritivo')` — NÃO `it('works')`
- 1 `expect` central por teste (vários OK se exercitam o mesmo cenário)
- Sem mock de fetch/DB/network — se precisar, é integration

### 2. Integration test (`*.integration.spec.ts`)

**O que testa:** fluxo do consumidor com dependência EXTERNA simulada.

**Quando escrever:**
- Função chama `fetch` → testa que envia URL/headers corretos + parsea response certo
- Função chama auth client → testa que envia cookie + lida com 401
- Hook usa TanStack Query → testa que cachéia resposta corretamente

**Como roda:** `npm run test:integration` (ou `npm test`).

**Como roda separado do unit:** o `vitest.config.ts` do front define 2 projects (`unit` + `integration`) pelo sufixo do nome do arquivo (`.spec.ts` vs `.integration.spec.ts`). Modelo em [`consumidor/vitest.config.ts`](../consumidor/vitest.config.ts).

**Exemplo:**

```ts
import { describe, it, expect, vi } from "vitest";
import { fetchExchangeRate } from "./calc.service";

describe("calc.service [integration]", () => {
  it("retorna result da API quando 200 OK", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: 5.42 }),
    });
    const rate = await fetchExchangeRate("USD", "BRL", mockFetch);
    expect(rate).toBe(5.42);
  });

  it("lança erro quando API responde non-2xx", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    await expect(fetchExchangeRate("USD", "BRL", mockFetch))
      .rejects.toThrow("exchange rate fetch failed: 503");
  });
});
```

**Regras:**
- Inject the dependency (recebe `fetcher = fetch` como param). Permite mockar sem `vi.spyOn(global, 'fetch')`.
- Mock **só do que sai do processo** (fetch, db, smtp). Lógica interna NÃO mocka.
- Testa contrato (formato URL, formato response, error codes).

### 3. Smoke test (pós-deploy)

**O que testa:** o app está vivo e fluxo crítico funciona em ambiente real.

**Quando escrever:** rota crítica de cada repo. Login, dashboard principal, fluxo de pagamento.

**Como roda:** workflow separado (`smoke-after-deploy.yml`) — roda DEPOIS do deploy via `workflow_run`. NÃO bloqueia PR.

**Exemplo (sketch — fica pra task separada):**
```yaml
on:
  workflow_run:
    workflows: ["Deploy"]
    types: [completed]
jobs:
  smoke:
    steps:
      - run: curl -fsS https://distribuidor.hubtecnologia.com/api/health
      - run: npx playwright test --grep @smoke
```

Smoke test **NÃO entra no coverage gate** — é signal complementar, não substitui unit/integration.

## Estrutura de pastas

Sempre **co-locate** o spec com o código testado:

```
src/lib/example/
  calc.service.ts                       ← código
  calc.service.spec.ts                  ← unit (mesma pasta)
  calc.service.integration.spec.ts      ← integration (mesma pasta)
```

Justificativa: mover arquivo = mover spec junto. Sem orfanizar.

Fixtures compartilhadas (se houver):
```
src/lib/example/__fixtures__/items.ts
```

## Regra ESLint `lyx/missing-spec`

Todo `*.service.ts` e `*.controller.ts` precisa de `*.spec.ts` sibling. ESLint quebra o build se faltar:

```
error: Faltando spec sibling: src/services/users.service.spec.ts
```

**Por quê?** Reviewer humano esquece. Lint não.

**Como justificar exceção:** raro. Se for genuinamente desnecessário (ex: file só com `export const X = 1`), renomeia pra `users.constants.ts` ao invés de `users.service.ts`.

## Coverage gate

CI roda `npm run test:coverage` → gera `coverage/lcov.info` → `lyx-coverage-gate` (bin do `@lyxai/front-audit`) valida:

- **Lines ≥ 75%** (mínimo)
- **Branches ≥ 40%** (mínimo)
- **Mode: error** (bloqueia merge)

Ajustável por repo via `with:` no `pr.yml`:

```yaml
uses: Lyx-Engenharia/lyx-front-template/.github/workflows/lyx-audit.yml@main
with:
  coverage-lines: 75       # default
  coverage-branches: 40    # default
  gate-mode: error         # default
  ratchet: true            # default (catraca na PR, ver abaixo)
  coverage-files-gate: warn  # default (off | warn | error: cobertura por arquivo na PR)
  lume-check: true         # default (false desliga a conferência do lume)
```

Arquivos **excluídos** do coverage (não contam pro denominator):
- `*.d.ts`, `*.spec.ts`, `__fixtures__/**`, `__mocks__/**`
- `src/components/ui/**` (shadcn — gerado por CLI)
- `src/app/**/{layout,loading,error,not-found,page}.tsx` (Server Components — testar via integration ou e2e)
- `src/**/types.ts`

Lista completa: `lyxCoverageExclude`, em [`packages/front-audit/src/vitest-coverage.ts`](../packages/front-audit/src/vitest-coverage.ts).

### Catraca na PR (padrão)

Na PR, lint e cobertura cobram só o que a PR piora em relação à base dela. Repo com dívida antiga não deixa mais toda PR vermelha, e o que é novo continua no mínimo:

- **Lint:** nenhum erro novo. O ESLint roda no head e na base; um erro é (arquivo, regra, mensagem com os números trocados por `#`), contado por quantidade. Erro que já existia na base não conta. Erro novo conta, mesmo em arquivo antigo.
  - Piorar um erro que já existe não conta, por desenho: a mesma função passar de complexidade 13 para 40, ou um arquivo de 600 linhas ir para 2000, segue como o mesmo erro. A catraca barra erro novo, não o tamanho do antigo.
  - PR que mexe nas dependências (`package.json`, lock ou `.npmrc` da raiz, ou um pacote do próprio repo ligado no `node_modules`, como workspace ou `file:`): a base é lintada com as dependências dela (`npm ci` na base, com o cache do npm), e o erro vira (arquivo, regra), sem a mensagem, que pode mudar de texto entre versões. Assim, regra que chega por upgrade de `eslint-config-next`, sonarjs ou `@lyxai/front-audit` conta como erro novo. Sem mexer nas dependências, a base usa o `node_modules` do head.
- **Cobertura global** (lines e branches): head no mínimo passa. Base no mínimo e head abaixo dele barra, como antes. Base já abaixo do mínimo (dívida): o head não pode cair mais de 0,1 ponto. Arquivo que a PR apaga sai da conta da base.
  - A tolerância é por PR e acumula: dez PRs seguidas podem tirar até 1 ponto de um repo em dívida.
  - Base medida com teste falhando (a suíte quebrou na worktree da base) não vale como referência, porque teste que não rodou baixa a cobertura dela: com o head abaixo do mínimo, a PR barra, e o relatório diz o motivo. Essa base não vai para o cache; a próxima rodada mede de novo.
- **Arquivo com lógica que a PR cria ou altera** (os mesmos excluídos de hoje ficam fora): o mínimo de lines e de branches no próprio arquivo. Input `coverage-files-gate`:
  - `warn` (padrão): aparece no comentário como aviso e não barra;
  - `error`: barra (mexeu num arquivo antigo abaixo do mínimo: cubra o arquivo);
  - `off`: não avalia.

  Em `warn`, código novo sem teste num repo com dívida só é contido pela global (0,1 ponto por PR). Ligue `error` repo a repo, quando a dívida por arquivo do repo permitir.

Typecheck, testes e ciclos de import continuam absolutos. O comentário do bot mostra primeiro o gate da PR e, embaixo, a dívida do repo inteiro, como informativa. `ratchet: false` no `with:` volta ao gate absoluto do repo inteiro (e aí `coverage-files-gate` não se aplica).

```yaml
jobs:
  audit:
    uses: Lyx-Engenharia/lyx-front-template/.github/workflows/lyx-audit.yml@main
    with:
      coverage-files-gate: error   # padrão warn
```

**Custo.** Repo sem dívida não paga nada a mais. Com dívida de lint, o ESLint roda na base só nos arquivos com erro no head (segundos), mais um `npm ci` na base quando a PR mexe nas dependências. Com dívida de cobertura, a catraca precisa da cobertura da base: vem do cache publicado pela main ou, sem ele, de uma rodada da suíte na base (uma suíte a mais por base em cada PR). Para a main publicar o cache, o `pr.yml` do repo também roda no push da main:

```yaml
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
```

Com o `push`, todo job do `pr.yml` passa a rodar também no push da main. Job que lê dados da PR (por exemplo `github.event.pull_request.base.sha` e `head.sha`, que ficam vazios no push) precisa de `if: github.event_name == 'pull_request'`.

Testes da catraca (neste repo): `npm run test:catraca`, que é `node --test .github/lyx-audit/*.test.mjs`. Eles rodam os passos do `lyx-audit.yml` de verdade (git, npm offline e ESLint num repo de teste), inclusive o job inteiro simulado, com as condições `if:` avaliadas como o GitHub avalia.

## Comandos canônicos

| Comando | O que faz |
|---|---|
| `npm test` | Roda unit + integration |
| `npm run test:unit` | Só unit (rápido) |
| `npm run test:integration` | Só integration |
| `npm run test:watch` | Watch mode (dev) |
| `npm run test:coverage` | Roda tudo + gera coverage |
| `npm run coverage:gate` | Valida thresholds (após `test:coverage`) |
| `npm run audit:all` | Pipeline completo (lint + typecheck + deps + tests + coverage + report) |

## Anti-patterns que o CI vai pegar

1. **`it('works', ...)`** — descrição genérica. Use cenário concreto.
2. **Função sem teste correspondente** — lint `lyx/missing-spec` quebra.
3. **Mock de função interna do mesmo módulo** — testa o mock, não o código.
4. **Spec gigante (>500 linhas)** — split por cenário (`describe`).
5. **Coverage de teste de UI quando podia ser unit** — testa lógica em util/hook puro, não no componente.

## Como me convencer que cobertura está OK

Não está. Coverage de 75% lines com asserts ruins (`expect(x).toBeDefined()`) é **pior** que 50% com asserts bons (`expect(x).toEqual({ id: '...', ... })`). O gate é mínimo necessário — não é o teto.

## Quando perguntar

- "Tem que testar render?" — só se tiver lógica (state, effect). Componente puro só recebe props → não precisa.
- "Posso mockar service interno?" — não em service spec. Pode em controller spec (raso, 1-2 linhas) pra testar wiring.
- "Spec do hook precisa?" — sim se o hook tem lógica (não é só re-export). Use `@testing-library/react-hooks`.

## Referência

- [`consumidor/`](../consumidor/): os arquivos que um front precisa para o CI (pr.yml, ESLint, dependency-cruiser e vitest com os projects)
- [`packages/front-audit/src/eslint/missing-spec.ts`](../packages/front-audit/src/eslint/missing-spec.ts): a regra `lyx/missing-spec`
- [`packages/front-audit/src/bin/coverage-gate.ts`](../packages/front-audit/src/bin/coverage-gate.ts): o gate de cobertura
- [`.github/workflows/lyx-audit.yml`](../.github/workflows/lyx-audit.yml): o reusable workflow
