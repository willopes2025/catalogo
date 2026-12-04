import { cpfValido, soDigitos } from '../comum/documentos';

/** Campos do cadastro da revendedora que dá para tirar das respostas do formulário guardadas no card. */
export interface DadosCadastro {
  documento?: string; email?: string; nascimento?: string; rg?: string; profissao?: string; estadoCivil?: string; localTrabalho?: string;
  cep?: string; logradouro?: string; numero?: string; complemento?: string; bairro?: string; cidade?: string; uf?: string; instagram?: string;
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Nome da pergunta (do jeito que estiver no formulário) → campo do cadastro. A ordem importa: o primeiro que casar vence. */
const REGRAS: [RegExp, keyof DadosCadastro][] = [
  [/\bcpf\b/, 'documento'],
  [/\be ?mail\b/, 'email'],
  [/(data de )?nascimento|aniversario|data nasc/, 'nascimento'],
  [/\brg\b|identidade/, 'rg'],
  [/onde (voce )?trabalha|local de trabalho|empresa onde/, 'localTrabalho'],
  [/profissao|ocupacao|o que voce faz/, 'profissao'],
  [/estado civil/, 'estadoCivil'],
  [/\bcep\b/, 'cep'],
  [/\b(endereco|rua|logradouro)\b/, 'logradouro'],
  [/^(numero|n)$/, 'numero'],
  [/complemento/, 'complemento'],
  [/\bbairro\b/, 'bairro'],
  [/\bcidade\b/, 'cidade'],
  [/^(uf|estado)$/, 'uf'],
  [/instagram/, 'instagram'],
];

function dataIso(v: string): string | undefined {
  const m = v.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const ano = m[3].length === 2 ? `19${m[3]}` : m[3];
    return `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : undefined;
}

export function dadosDoCard(...fontes: (Record<string, unknown> | null | undefined)[]): DadosCadastro {
  const r: DadosCadastro = {};
  for (const f of fontes) {
    for (const [k, bruto] of Object.entries(f ?? {})) {
      const v = typeof bruto === 'string' ? bruto.trim() : typeof bruto === 'number' ? String(bruto) : '';
      if (!v) continue;
      const chave = norm(k);
      const regra = REGRAS.find(([re]) => re.test(chave));
      if (!regra || r[regra[1]]) continue;
      const campo = regra[1];
      if (campo === 'documento') { const c = soDigitos(v); if (c.length === 11 && cpfValido(c)) r.documento = c; }
      else if (campo === 'email') { if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) r.email = v.toLowerCase(); }
      else if (campo === 'nascimento') { const d = dataIso(v); if (d) r.nascimento = d; }
      else if (campo === 'cep') { const c = soDigitos(v); if (c.length === 8) r.cep = c; }
      else if (campo === 'uf') { if (/^[a-z]{2}$/i.test(v)) r.uf = v.toUpperCase(); }
      else r[campo] = v.slice(0, 200);
    }
  }
  return r;
}
