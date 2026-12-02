/**
 * Vagas da agenda para a IA marcar: dias e horário de atendimento, duração de cada conversa,
 * pausa entre uma e outra e intervalos fechados (almoço). Tudo no horário de Brasília (UTC−3, sem horário de verão).
 */
export interface VagasAgenda {
  /** Dias da semana com atendimento (0 = domingo). */
  dias: number[];
  /** Primeiro horário do dia, "HH:MM". */
  inicio: string;
  /** Até quando pode terminar a última conversa, "HH:MM". */
  fim: string;
  /** Duração de cada conversa, em minutos (ex.: 30). */
  duracaoMin: number;
  /** Pausa entre uma conversa e a próxima, em minutos (0 = emendadas). */
  intervaloMin: number;
  /** Horários fechados no dia (ex.: almoço 12:00–13:00). */
  pausas: { inicio: string; fim: string }[];
  /** Antecedência mínima para marcar, em minutos (ex.: 120 = só a partir de 2 horas depois de agora). */
  antecedenciaMin: number;
  /** Quantos dias para frente a IA pode oferecer. */
  diasAFrente: number;
}

export const VAGAS_PADRAO: VagasAgenda = { dias: [1, 2, 3, 4, 5], inicio: '09:00', fim: '18:00', duracaoMin: 30, intervaloMin: 0, pausas: [{ inicio: '12:00', fim: '13:00' }], antecedenciaMin: 120, diasAFrente: 7 };

const FUSO_MS = 3 * 3600_000;
const min = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Todos os inícios de vaga entre `de` e `ate` (sem olhar a agenda), respeitando dias, horário, pausas e antecedência. */
export function gerarVagas(v: VagasAgenda, agora = new Date(), ate?: Date): Date[] {
  const out: Date[] = [];
  const dur = Math.max(5, v.duracaoMin);
  const passo = dur + Math.max(0, v.intervaloMin);
  const primeiro = agora.getTime() + Math.max(0, v.antecedenciaMin) * 60_000;
  const local = new Date(agora.getTime() - FUSO_MS);
  const limite = ate?.getTime() ?? Infinity;
  for (let d = 0; d <= Math.max(0, v.diasAFrente); d++) {
    const dia = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + d);
    if (!v.dias.includes(new Date(dia).getUTCDay())) continue;
    let t = min(v.inicio);
    const fim = min(v.fim);
    while (t + dur <= fim) {
      const pausa = v.pausas.find((p) => t < min(p.fim) && t + dur > min(p.inicio));
      if (pausa) {
        t = min(pausa.fim);
        continue;
      }
      const inicio = dia + t * 60_000 + FUSO_MS;
      if (inicio > limite) return out;
      if (inicio >= primeiro) out.push(new Date(inicio));
      t += passo;
    }
  }
  return out;
}

/** Tira as vagas que batem com compromissos já marcados (inicio/fim). */
export function vagasLivres(vagas: Date[], duracaoMin: number, ocupados: { inicio: Date; fim: Date }[]) {
  return vagas.filter((v) => {
    const f = v.getTime() + duracaoMin * 60_000;
    return !ocupados.some((o) => v.getTime() < o.fim.getTime() && f > o.inicio.getTime());
  });
}

/** "terça, 09/12 às 14:30" */
export function rotuloVaga(d: Date) {
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' ').replace(/ (\d{2}:\d{2})$/, ' às $1');
}

/** "2026-12-09T14:30" no horário de Brasília (o formato que a IA usa para marcar). */
export function isoBrasilia(d: Date) {
  return new Date(d.getTime() - FUSO_MS).toISOString().slice(0, 16);
}
