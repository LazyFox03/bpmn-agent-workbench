# BPMN workbench для AI-агентов

> **In English:** a workbench that lets CLI coding agents (Claude Code, Codex, Gemini CLI,
> opencode) author BPMN 2.0 process models with executable code inside. The agent writes
> only the semantic XML; the toolbox lays the diagram out (ELK, pools and lanes),
> validates it (bpmnlint plus rules for conventions, embedded code and geometry), renders
> it for visual review, runs scenario tests on a local engine with element coverage and
> mutation testing. Agent instructions are in English: start with [SETUP.md](SETUP.md)
> and [AGENTS.md](AGENTS.md). The rest of this README is in Russian.

Среда, в которой CLI-агенты (Claude Code, Codex, Gemini CLI, opencode, Cursor) строят
**BPMN 2.0 диаграммы с кодом внутри** — аккуратно нарисованные, проверенные и реально
исполняемые. Агент пишет только смысл процесса; раскладку, проверки, картинку и прогон
делают инструменты.

```
описание процесса
      │
      ▼
  агент пишет семантический XML (элементы, потоки, скрипты) ── без координат
      │
      ▼  npm run bpmn -- layout     авто-раскладка (ELK), канонический формат, скрипты в CDATA
      ▼  npm run bpmn -- check      XML → bpmnlint → конвенции → код → геометрия
      ▼  npm run bpmn -- render     PNG/SVG/PDF — агент открывает картинку и смотрит глазами
      ▼  npm test                   сценарные тесты на движке + покрытие элементов 100 %
      ▼  npm run bpmn -- mutate     ловят ли тесты ошибку в условии, а не только проходят ли ветку
      ▼  независимое ревью          отдельный агент пытается сломать процесс
      ▼
  готовая диаграмма, которую можно открыть в Camunda Modeler / bpmn.io
```

## Быстрый старт

```bash
npm install
```

```bash
npm run verify
```

`npm install` скачивает headless-браузер для рендера (нужен один раз, около 210 МБ).
Требуется Node.js ≥ 22.12. Проверить, что всё готово: `npm run doctor`.

Можно не ставить руками, а поручить агенту: откройте папку в агенте и скажите «выполни
SETUP.md». [SETUP.md](SETUP.md) — пошаговая инструкция для агента: он сам установит
зависимости, проверит окружение, прогонит пробный процесс и отчитается.

Дальше откройте папку в своём агенте и попросите, например:

> Смоделируй процесс согласования договора: юрист проверяет, при сумме больше миллиона
> нужен ещё финансовый директор, на согласование 3 дня, потом эскалация.

Агент сам прочитает `AGENTS.md`, пройдёт цикл и покажет результат. В Claude Code есть
короткие команды: `/bpmn-model <что смоделировать>` и `/bpmn-review <файл>`.

## Что внутри

| Путь | Назначение |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | главная инструкция для агентов: цикл работы и жёсткие правила |
| `.claude/skills/` | навыки: `bpmn-model` (моделирование, шпаргалка XML, стиль, паттерны), `bpmn-code` (скрипты, условия, сервисы), `bpmn-test` (сценарные тесты), `bpmn-review` (ревью) |
| `.agents/skills` | ссылка на те же навыки для Codex / Gemini CLI / opencode |
| `.claude/agents/` | субагенты: `bpmn-modeler` (делает задачу целиком), `bpmn-reviewer` (независимое ревью, только чтение), `bpmn-tester` (тесты от требований) |
| `.claude/hooks/`, `.claude/settings.json` | хуки: после каждой правки `.bpmn` — редактором или командой в терминале (`sed`, скрипт) — агент сразу получает отчёт проверок; сессия не завершится молча, пока в диаграммах есть ошибки |
| `tools/bpmn.mjs` | CLI со всеми командами |
| `runtime/engine.mjs` | эталонный рантайм (bpmn-engine + три простых соглашения), на котором идут тесты |
| `processes/<id>/` | процессы: `<id>.bpmn` и `<id>.test.mjs` |
| `tools/test/` | тесты самих инструментов (`npm run test:tools`) |

Примеры в `processes/`:

- `order-fulfillment` — скрипты, параллельная ветка, ошибка платежа (boundary error),
  напоминание по таймеру, подпроцесс;
- `loan-application` — пулы и потоки сообщений, старт по сообщению, цикл дозапроса
  данных, ручная проверка;
- `leave-request` — дорожки (lanes).

## Команды

```bash
npm run bpmn -- new <id> --name "Название"       # заготовка процесса и теста
                                                  #   --doc: схема-иллюстрация без кода и тестов
                                                  #   --profile camunda8: заготовка под Zeebe / FEEL
npm run bpmn -- describe <файл> --scripts         # текстовый конспект диаграммы (вместо чтения XML)
npm run bpmn -- layout <файл>                     # перерисовать диаграмму по модели
npm run bpmn -- check [файл|папка] [--json]       # все проверки; без аргументов — все процессы
npm run bpmn -- render [файл] [--svg] [--pdf]     # PNG (а также SVG и PDF) в .bpmn-out/
npm run bpmn -- run <файл> --vars '{...}' --do 'complete:Task_X={...}' --do timer:Event_Y
npm test                                          # сценарии + покрытие элементов
npm run bpmn -- test --json                       # то же в машиночитаемом виде, для CI
npm run bpmn -- mutate <файл>                     # мутационная проверка тестов
npm run verify                                    # строгий check + test: критерий «готово»
npm run doctor                                    # готова ли машина: Node, пакеты, браузер, шрифт, хуки
```

Для широких диаграмм `render` дополнительно режет картинку на крупные фрагменты
(`<id>.part1.png`, …), чтобы агент мог прочитать подписи. `run` исполняет процесс локально и печатает путь, переменные и то, чего процесс ждёт —
удобно быстро посмотреть поведение. Незаданные сервисы подменяются заглушками;
`--service name='{"x":1}'` задаёт ответ, `--fail name=Err_Code` — BPMN-ошибку.

## Как это устроено и почему

Подход взят из практики и исследований по генерации BPMN языковыми моделями:

1. **Модель не пишет координаты.** Раздел BPMNDI — больше половины файла и главный
   источник ошибок. Агент пишет только семантику, раскладку детерминированно строит
   layout-движок на [ELK](https://github.com/kieler/elkjs): слоистая раскладка,
   ортогональные потоки, раскрытые подпроцессы, граничные события, пулы и дорожки.
   Размер задачи подбирается под название по реальным метрикам шрифта, слова не рвутся.
   [bpmn-auto-layout](https://github.com/bpmn-io/bpmn-auto-layout) остался запасным
   вариантом для вложенных дорожек. Единственный «руль» — порядок исходящих потоков в XML: первый — счастливый
   путь, он идёт прямо, остальные ответвляются.
2. **Проверки в несколько слоёв с подсказкой, как чинить.** Разбор XML → `bpmnlint`
   (recommended) → собственные правила: соглашения об id и названиях, условия и default
   у шлюзов, ссылки событий, таймеры ISO 8601, достижимость, несоответствие split/join
   (взаимоблокировки) → код (синтаксис скриптов, `next()`, песочница, выражения) →
   геометрия (потоки сквозь фигуры, стыковка, пересечения, наложение подписей, названия,
   не влезающие в фигуру, рисунок, устаревший относительно модели).
   Предупреждение нельзя просто оставить: его исправляют либо записывают с причиной в
   `processes/<id>/<id>.accepted.json` — `npm run verify` иначе не пройдёт.
3. **Агент смотрит на картинку.** Линтер не оценит, читается ли диаграмма. Рендер в PNG
   через bpmn-js в headless-Chrome — та же отрисовка, что в Camunda Modeler.
4. **Код внутри диаграммы исполняется в тестах.** Сценарии запускают процесс на
   движке с виртуальными таймерами и моками сервисов; `npm test` падает, если какой-то
   элемент или поток ни разу не пройден. Покрытие показывает, что ветку прошли, но не
   что проверили её условие, поэтому есть `mutate`: он по одной меняет операторы и
   константы в скриптах (`>=` на `>`, `&&` на `||`, 100 на 101) и показывает изменения,
   которых ни один тест не заметил.
5. **Независимое ревью.** Отдельный субагент без доступа на запись проверяет
   соответствие требованиям, корректность и читаемость и пытается сломать процесс.

### Соглашения о коде (профиль `node`)

- Скрипт: `scriptFormat="javascript"`, тело в CDATA, обязательно завершается `next(...)`.
- Результаты становятся переменными: объект из `next(null, {...})`, из сервиса, из
  завершённой пользовательской задачи или сообщения сливается в переменные процесса.
- Сервис: `implementation="${environment.services.имя}"`, реализация —
  `async (variables, context) => result`; `throw bpmnError('Err_Code')` ловится
  граничным событием ошибки, а обработчик видит детали в переменной `lastError`.
- Условие: `${environment.variables.flag}` для простого флага, иначе скрипт
  `next(null, <boolean>)`. Операторы внутри `${…}` молча дают `undefined` — проверка это ловит.

Подробно — в `.claude/skills/bpmn-code/SKILL.md`. Чтобы встроить процесс в своё приложение:

```js
import { createRuntime } from './runtime/engine.mjs';

const { engine, listener } = await createRuntime({ source: xml, services: { chargePayment } });
await engine.execute({ listener, variables: { order } });
```

## Профили движка

Целевой движок задаётся в `bpmn.config.json` (`profile`) или определяется по файлу.

| Профиль | Когда | Что проверяется | Исполнение |
| --- | --- | --- | --- |
| `node` (по умолчанию) | JavaScript внутри диаграммы | всё, включая код | локально, тесты обязательны |
| `camunda8` | в файле объявлен namespace `zeebe` (`new --profile camunda8`) | + `bpmnlint-plugin-camunda-compat`: расширения Zeebe, синтаксис FEEL; сверх того — несуществующие операторы и функции FEEL, вероятные опечатки в именах переменных | не исполняется локально |
| `generic` | ни один процесс в файле не помечен `isExecutable="true"` — схема-иллюстрация (`new --doc`) | структура, стиль, геометрия | нет, тесты не нужны |

Нужен другой движок (Camunda 7, Flowable, SpiffWorkflow)? Добавляется профилем: правила
для его расширений в `tools/lib/check/code-rules.mjs` и раздел в навыке `bpmn-code`.

## Настройка

`bpmn.config.json`:

```json
{
  "profile": "node",
  "processes": "processes",
  "camunda8": { "version": "8.8" },
  "coverage": { "threshold": 100 },
  "rules": { "model/id-convention": "warn", "layout/crossings": "off" }
}
```

`rules` меняет строгость любого правила (`off` / `warn` / `error`) по его идентификатору
из отчёта. Правила bpmnlint — в `.bpmnlintrc`.

Отдельное предупреждение для одного процесса принимается с причиной — файл рядом с
диаграммой, `processes/<id>/<id>.accepted.json`:

```json
{ "bpmnlint/no-inclusive-gateway:Gateway_ChannelsNeeded": "Каналов несколько одновременно, это и есть смысл шага" }
```

### Разрешения для Claude Code

Чтобы агент не спрашивал подтверждение на каждый запуск инструментов, можно добавить в
`.claude/settings.json` (или в личный `.claude/settings.local.json`):

```json
{
  "permissions": {
    "allow": [
      "Bash(npm run bpmn -- *)",
      "Bash(npm run check*)",
      "Bash(npm run verify)",
      "Bash(npm test*)"
    ]
  }
}
```

Это ваше решение: `run` и `test` исполняют код из диаграмм и тестов на вашей машине.

## Другие агенты

- **Codex CLI, opencode** читают `AGENTS.md`; **Gemini CLI** — `GEMINI.md`, который
  подключает тот же `AGENTS.md`.
- Навыки в формате Agent Skills лежат в `.claude/skills`; для инструментов, которые ищут
  их в `.agents/skills` (Codex, Gemini CLI, opencode), там стоит символическая ссылка.
  Если ваш агент навыки не подхватил — они перечислены в `AGENTS.md`, это обычные
  Markdown-файлы.
- Хуки и субагенты специфичны для Claude Code; остальным агентам тот же цикл
  предписывает `AGENTS.md`, а `npm run verify` служит общим критерием готовности (и
  шагом CI — см. `.github/workflows/bpmn.yml`).

## Docker

```bash
docker build -t bpmn-workbench .
```

```bash
docker run --rm -v "$PWD/processes:/work/processes" -v "$PWD/.bpmn-out:/work/.bpmn-out" bpmn-workbench verify
```

Образ содержит Node и Chromium, поэтому проверки и рендер воспроизводимы в CI.

## Ограничения

- Раскладка всегда строится заново: ручная расстановка фигур в Modeler будет потеряна
  при следующем `layout`, а `check` сообщит, что рисунок не соответствует модели
  (`layout/stale`). Для диаграмм, которые ведутся руками, отключите это правило в
  `bpmn.config.json`: `"rules": { "layout/stale": "off" }`.
- При многоуровневых согласованиях с общим «отказом» линии всё ещё получаются длинными
  и пересекаются — проверка предупреждает, лечится перестройкой модели.
- Сроки в таймерах календарные: «2 рабочих дня» напрямую не выражаются.
- Call activity вызывает только процесс из того же файла.
- Локальный рантайм не исполняет event-based gateway, событийные подпроцессы и complex
  gateway (проверка это запрещает и подсказывает замену) и снисходителен к
  несогласованным шлюзам — их ловит статическое правило `model/gateway-mismatch`.
- Профиль `camunda8` проверяется статически; поведение таких процессов нужно тестировать
  на Camunda (Camunda Process Test или dev-кластер).

## Источники

- BPMN Assistant: An LLM-Based Approach to Business Process Modeling — <https://arxiv.org/abs/2509.24592>
- Automated BPMN Model Generation from Textual Process Descriptions: A Multi-Stage LLM-Driven Approach — <https://arxiv.org/pdf/2604.12105>
- A Multi-Layered AI Pipeline for BPMN Generation from Natural Language — <https://arxiv.org/pdf/2611.18157>
- Camunda Best Practices: Creating readable process models, Naming BPMN elements, Naming technically relevant IDs, Modeling beyond the happy path — <https://docs.camunda.io/docs/components/best-practices/>
- bpmnlint — <https://github.com/bpmn-io/bpmnlint>, bpmnlint-plugin-camunda-compat — <https://www.npmjs.com/package/bpmnlint-plugin-camunda-compat>
- bpmn-auto-layout — <https://github.com/bpmn-io/bpmn-auto-layout>, elkjs — <https://github.com/kieler/elkjs>
- bpmn-engine — <https://github.com/paed01/bpmn-engine>
- MCP-BPMN (сервер и навык bpmn-modeler, изучен как прототип) — <https://github.com/sebahrens/bpmn-mcp>
- Claude Code: skills, subagents, hooks — <https://code.claude.com/docs/en/skills.md>
