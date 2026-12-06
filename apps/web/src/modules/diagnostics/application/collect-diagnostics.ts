import "server-only";

import { capabilitiesFor, profileForBaseUrl } from "@modules/agents/domain/ai-profile";
import { describeBackupStatus } from "@modules/diagnostics/domain/backup-status";
import type { Diagnostics, SectionStatus } from "@modules/diagnostics/domain/diagnostics";
import { probeHostTex, type HostTex } from "@modules/diagnostics/infrastructure/host-tex";
import {
  probeRendererHealth,
  readBackupStatusFile,
} from "@modules/diagnostics/infrastructure/service-probes";
import {
  renderStats,
  type RenderStats,
} from "@modules/rendering/infrastructure/prisma-render-stats";
import { thermalGuard } from "@modules/thermal/infrastructure/thermal-deps";
import { thermalPauseMessage, type ThermalStatus } from "@modules/thermal/domain/thermal-policy";
import { env as appEnv } from "@/shared/config/env";
import { formatarTamanho } from "@/shared/format/bytes";

/**
 * O que está no ar, e o que não está.
 *
 * A página existe para responder essa pergunta sem ninguém precisar ler o `.env.local` e
 * adivinhar. Cada seção distingue três estados que costumam ser confundidos num só:
 *
 * - **não configurado** — resolve-se editando variável de ambiente;
 * - **configurado e fora do ar** — resolve-se subindo um processo;
 * - **no ar** — não precisa de ninguém.
 *
 * Um indicador binário juntaria os dois primeiros e mandaria a pessoa procurar no lugar errado.
 *
 * Ver spec §25 · issue #119.
 */

export async function collectDiagnostics(
  readThermal: () => Promise<ThermalStatus | null> = readThermalStatus,
): Promise<Diagnostics> {
  const env = appEnv();

  const [renderer, backup, hostTex, stats, thermal] = await Promise.all([
    probeRenderer(env.rendererBaseUrl, env.rendererSecret),
    readBackupStatus(env.backupDestination, env.backupIntervalHours),
    probeHostTex(),
    // O cache é derivado e a consulta é de contagem: falhar aqui não pode derrubar a página, que
    // é justamente aonde se vai quando as coisas já estão estranhas.
    renderStats().catch(() => null),
    readThermal(),
  ]);

  return {
    app: {
      health: "ok",
      summary: `LatexBookBank ${env.appVersion}`,
      details: [
        { label: "Node/Bun", value: process.version },
        { label: "Ambiente", value: process.env["NODE_ENV"] ?? "development" },
        ...hostTexDetails(hostTex),
      ],
    },

    database: {
      health: "ok",
      summary: describeDatabase(env.databaseUrl),
      details: [{ label: "DATABASE_URL", value: redactUrl(env.databaseUrl) }],
    },

    storage: {
      health: "ok",
      summary: `Arquivos locais em ${env.storageRoot}`,
      details: [{ label: "Provider", value: "LocalFileStorageProvider" }],
    },

    renderer,
    renderCache: describeRenderCache(stats),
    ai: describeAi(env.aiBaseUrl, env.aiModel, env.aiApiKey !== null, env.aiToolCalling),
    thermal: describeThermal(thermal),
    backup,
  };
}

/**
 * O TeX da máquina, dito como o que é.
 *
 * "fallback opcional" está no texto e não só na ausência de alerta: quem lê "pdflatex 2023" numa
 * página de diagnóstico conclui que é ele quem compila, e vai depurar a versão errada quando o
 * PDF sair diferente. Quem compila é a imagem, que traz TeX Live 2022.
 */
function hostTexDetails(tex: HostTex): { label: string; value: string }[] {
  const describe = (found: string | null): string =>
    found === null
      ? "ausente — fallback opcional, não bloqueia"
      : `${found} — fallback opcional; quem compila é o worker`;

  return [
    { label: "pdflatex (host)", value: describe(tex.pdflatex) },
    { label: "pdftocairo (host)", value: describe(tex.pdftocairo) },
  ];
}

/**
 * O cache de render.
 *
 * `health` nunca é `off` por haver falha: um job que falhou é **resultado**, não indisponibilidade
 * — o LaTeX de alguém estava quebrado, e isso não é defeito do produto. Pintar de vermelho aqui
 * mandaria procurar problema de infraestrutura onde há erro de documento.
 */
function describeRenderCache(stats: RenderStats | null): SectionStatus {
  if (stats === null) {
    return {
      health: "off",
      summary: "Não foi possível ler o cache de render",
      details: [{ label: "Provável causa", value: "banco indisponível — ver a seção Banco" }],
    };
  }

  return {
    health: "ok",
    summary:
      stats.jobs === 0
        ? "Nada compilado ainda"
        : `${stats.jobs} job(s) · ${formatarTamanho(stats.cacheBytes)} em ${stats.artifacts} artefato(s)`,
    details: [
      { label: "Jobs", value: `${stats.jobs} (${stats.failed} com falha)` },
      // Derivado é descartável (D29): este número é quanto se recupera apagando, e é a única
      // razão de ele estar na tela.
      {
        label: "Tamanho do cache",
        value: `${formatarTamanho(stats.cacheBytes)} — descartável (D29)`,
      },
      {
        label: "Último erro",
        value:
          stats.lastError === null
            ? "nenhum"
            : `${format(stats.lastError.at)} · ${stats.lastError.message.slice(0, 160)}`,
      },
    ],
  };
}

async function probeRenderer(
  baseUrl: string | null,
  secret: string | null,
): Promise<SectionStatus> {
  if (baseUrl === null || secret === null) {
    return {
      health: "unconfigured",
      summary: "Worker de render não configurado",
      details: [
        { label: "Como configurar", value: "docker compose up -d, e RENDERER_* em .env.local" },
      ],
    };
  }

  const probe = await probeRendererHealth(baseUrl);

  if (probe.kind === "unreachable") {
    // Configurado e fora do ar é diferente de não configurado: aqui a solução é subir o
    // contêiner, não editar variável.
    return {
      health: "off",
      summary: "Worker configurado, mas não respondeu",
      details: [
        { label: "Endereço", value: baseUrl },
        { label: "Provável causa", value: "contêiner parado — `docker compose up -d`" },
      ],
    };
  }

  if (probe.kind === "http-error") {
    return {
      health: "off",
      summary: `Worker respondeu HTTP ${probe.status}`,
      details: [{ label: "Endereço", value: baseUrl }],
    };
  }

  return {
    health: "ok",
    summary: "Worker de render no ar",
    details: [
      { label: "Endereço", value: baseUrl },
      ...["rendererVersion", "pdfLatexVersion", "pdfToCairoVersion", "profileCount"].flatMap(
        (key) => (key in probe.payload ? [{ label: key, value: String(probe.payload[key]) }] : []),
      ),
    ],
  };
}

/** As temperaturas de agora; a leitura falha em silêncio, porque esta página é onde se vai quando algo está estranho. */
const readThermalStatus = (): Promise<ThermalStatus | null> =>
  thermalGuard()
    .refresh()
    .catch(() => null);

/**
 * A autopausa térmica. `ok` é "a regra está viva e não há pausa"; com a regra desligada ou sem
 * nenhum sensor ela não protege nada, e isso aparece como não configurado.
 */
export function describeThermal(status: ThermalStatus | null): SectionStatus {
  if (status === null || !status.enabled) {
    return {
      health: "unconfigured",
      summary: "Autopausa térmica desligada",
      details: [{ label: "Como ligar", value: "tire THERMAL_PAUSE=off do .env.local" }],
    };
  }
  const degrees = (value: number | null) => (value === null ? "sem sensor" : `${value} °C`);
  const window = status.windowS % 60 === 0 ? `${status.windowS / 60} min` : `${status.windowS} s`;
  const noSensor = status.cpuC === null && status.gpuC === null && status.readAt !== null;
  return {
    health: noSensor ? "unconfigured" : "ok",
    summary: noSensor
      ? "Sem leitura de temperatura: a regra não pausa nada"
      : status.paused && status.reason !== null
        ? `Trabalho pesado em pausa — ${thermalPauseMessage(status.reason)}`
        : `CPU ${degrees(status.cpuC)} · GPU ${degrees(status.gpuC)} — sem pausa`,
    details: [
      { label: "CPU agora", value: degrees(status.cpuC) },
      { label: "GPU agora", value: degrees(status.gpuC) },
      { label: `CPU média ${window}`, value: degrees(status.cpuAverageC) },
      { label: `GPU média ${window}`, value: degrees(status.gpuAverageC) },
      { label: "Pausa acima de", value: `${status.pauseAboveC} °C (média de ${window})` },
      {
        label: "Retoma em",
        value: `${status.resumeAtOrBelowC} °C ou menos, por ${status.stabilityS} s seguidos`,
      },
      ...(status.paused
        ? [
            {
              label: "Frio há",
              value: status.coolForS === null ? "ainda quente" : `${status.coolForS} s de ${status.stabilityS} s`,
            },
          ]
        : []),
      { label: "Última leitura", value: status.readAt ?? "ainda não leu" },
    ],
  };
}

function describeAi(
  baseUrl: string | null,
  model: string | null,
  hasKey: boolean,
  toolCallingDeclared: boolean,
): SectionStatus {
  if (baseUrl === null) {
    return {
      health: "unconfigured",
      summary: "Nenhum endpoint de IA configurado",
      details: [{ label: "Como configurar", value: "AI_BASE_URL e AI_MODEL em .env.local" }],
    };
  }

  const profile = profileForBaseUrl(baseUrl);

  return {
    // "ok" aqui é "configurado", não "respondendo": só o botão de testar sabe a segunda coisa, e
    // fazer a página inteira esperar um modelo local carregar seria trocar diagnóstico por espera.
    health: model === null ? "unconfigured" : "ok",
    summary: model === null ? "Endpoint definido, mas sem AI_MODEL" : `${profile.label} · ${model}`,
    details: [
      { label: "Endereço", value: baseUrl },
      // A chave **nunca** aparece — nem truncada. O que a página precisa dizer é se existe.
      { label: "Chave", value: hasKey ? "definida" : "ausente" },
      // O mesmo cálculo da rota do agente: `AI_TOOL_CALLING=true` liga o que o perfil não assume.
      {
        label: "Tool calling",
        value: capabilitiesFor(baseUrl, { toolCalling: toolCallingDeclared }).toolCalling
          ? "sim"
          : "não",
      },
    ],
  };
}

/**
 * O backup, a partir do estado que o serviço deixou no destino.
 *
 * Sem arquivo de estado — ou com um que não se lê — o serviço nunca rodou. Dizer isso é melhor que
 * "erro ao ler", que mandaria procurar defeito onde há só ausência.
 */
async function readBackupStatus(
  destination: string | null,
  intervalHours: number,
): Promise<SectionStatus> {
  if (destination === null) {
    return {
      health: "unconfigured",
      summary: "Backup automático não configurado",
      details: [{ label: "Como configurar", value: "BACKUP_DESTINATION e o serviço de backup" }],
    };
  }

  const neverRan: SectionStatus = {
    health: "off",
    summary: "Backup configurado, mas nunca executado",
    details: [{ label: "Destino", value: destination }],
  };

  const status = await readBackupStatusFile(destination);
  if (status === null) return neverRan;

  try {
    // Verde só enquanto o último sucesso é recente (PLT-13): um "ok" de vinte dias atrás é um
    // serviço parado, não um backup em dia.
    const described = describeBackupStatus(status, { now: new Date(), intervalHours });
    return {
      ...described,
      details: [{ label: "Destino", value: destination }, ...described.details],
    };
  } catch {
    return neverRan;
  }
}

const format = (date: Date | null): string =>
  date === null ? "—" : date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

const describeDatabase = (url: string): string =>
  url.startsWith("file:") ? `SQLite em ${url.slice("file:".length)}` : "PostgreSQL";

/** Senha em URL de banco não aparece na tela — nem para quem já está logado. */
const redactUrl = (url: string): string => url.replace(/\/\/([^:]+):[^@]+@/, "//$1:•••@");
