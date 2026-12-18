import { useState } from 'react';
import { api, ErroApi } from '../api';
import type { ConsultaCpf } from './DadosAssertiva';


/** Chave, em "outros dados", do endereço que veio da Assertiva (guardado só para arquivo). */
export const CHAVE_ENDERECO_ASSERTIVA = 'Endereço na Assertiva';

/** Chaves, em "outros dados", dos telefones e e-mails da Assertiva que não couberam nos campos vazios. */
export const CHAVE_TELEFONES_ASSERTIVA = 'Telefones na Assertiva';
export const CHAVE_EMAILS_ASSERTIVA = 'E-mails na Assertiva';

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const mesmoTelefone = (a: unknown, b: unknown) => { const x = soDigitos(a).replace(/^55(?=\d{10,11}$)/, ''); const y = soDigitos(b).replace(/^55(?=\d{10,11}$)/, ''); return !!x && !!y && (x === y || x.slice(-8) === y.slice(-8)); };
const vazio = (v: unknown) => v == null || String(v).trim() === '';
const juntar = (antes: string | undefined, novos: string[]) => {
  const lista = (antes ?? '').split(/\s*;\s*/).filter(Boolean);
  for (const n of novos) if (!lista.some((x) => x.toLowerCase() === n.toLowerCase())) lista.push(n);
  return lista.join('; ').slice(0, 1000);
};

/**
 * Busca o CPF na Assertiva e SÓ ACRESCENTA ao cadastro: nunca troca o que já está preenchido.
 * - Campo vazio (nome, nascimento, RG, gênero, e-mail, telefone 1/2/3) recebe o dado da Assertiva.
 * - Telefones e e-mails novos que não cabem nos campos vazios ficam em "outros dados".
 * - Endereços da Assertiva (quase sempre desatualizados) nunca entram no endereço do cadastro, que é o do comprovante:
 *   ficam em "outros dados" como endereços secundários, somando aos que já estavam lá.
 * Nada é salvo até clicar em Salvar.
 */
export function BotaoAssertiva({ cpf, aplicar, aoConsultar, camposExtras, atual }: { cpf?: string | null; aplicar: (dados: Record<string, unknown>) => void; aoConsultar?: (d: ConsultaCpf) => void; camposExtras?: Record<string, string> | null; atual?: Record<string, unknown> }) {
  const [estado, setEstado] = useState<{ carregando?: boolean; msg?: string; erro?: boolean }>({});
  async function buscar() {
    const c = (cpf ?? '').replace(/\D/g, '');
    if (c.length !== 11) return setEstado({ msg: 'Digite o CPF primeiro.', erro: true });
    setEstado({ carregando: true });
    try {
      const d = await api<ConsultaCpf>(`/integracoes/assertiva/cpf/${c}`);
      aoConsultar?.(d);
      const a = atual ?? {};
      const novo: Record<string, unknown> = {};
      const preenchidos: string[] = [];
      const seVazio = (k: string, v: unknown, rotulo: string) => { if (v && vazio(a[k])) { novo[k] = v; preenchidos.push(rotulo); } };
      seVazio('nome', d.nome, 'nome');
      seVazio('nascimento', d.nascimento, 'nascimento');
      seVazio('rg', d.completo?.cadastro.rg, 'RG');
      if (d.genero) seVazio('genero', /^f/i.test(d.genero) ? 'Feminino' : /^m/i.test(d.genero) ? 'Masculino' : null, 'gênero');
      // Telefones: os que ainda não estão no cadastro vão para os campos vazios; o resto fica em "outros dados".
      const telsAssertiva = [...new Set([...(d.telefones ?? []), ...(d.completo?.telefones ?? []).map((t) => t.numero)].map(soDigitos).filter((t) => t.length >= 10))];
      const jaTem = ['telefone1', 'telefone2', 'telefone3'].map((k) => a[k]).filter((v) => !vazio(v));
      const telsNovos = telsAssertiva.filter((t) => !jaTem.some((x) => mesmoTelefone(x, t)));
      const sobraTel: string[] = [];
      for (const t of telsNovos) {
        const livre = ['telefone1', 'telefone2', 'telefone3'].find((k) => vazio(a[k]) && !(k in novo));
        if (livre) { novo[livre] = t; preenchidos.push(livre === 'telefone1' ? 'telefone' : `telefone ${livre.slice(-1)}`); } else sobraTel.push(t);
      }
      // E-mails: o primeiro novo vai para o campo, se estiver vazio; os demais ficam em "outros dados".
      const emails = [...new Set([...(d.emails ?? []), ...(d.completo?.emails ?? [])].map((x) => x.trim().toLowerCase()).filter(Boolean))].filter((x) => String(a.email ?? '').trim().toLowerCase() !== x);
      const sobraEmail: string[] = [];
      for (const em of emails) { if (vazio(a.email) && !('email' in novo)) { novo.email = em; preenchidos.push('e-mail'); } else sobraEmail.push(em); }
      // Endereços: sempre secundários.
      const fmt = (e: NonNullable<ConsultaCpf['endereco']>) => [e.logradouro, e.numero, e.complemento, e.bairro, [e.cidade, e.uf].filter(Boolean).join('/'), e.cep ? `CEP ${String(e.cep).replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : null].filter(Boolean).join(', ');
      const enderecos = [...new Set([d.endereco, ...(d.completo?.enderecos ?? [])].filter(Boolean).map((e) => fmt(e!)).filter(Boolean))];
      const extras = { ...(camposExtras ?? {}) };
      if (enderecos.length) extras[CHAVE_ENDERECO_ASSERTIVA] = juntar(extras[CHAVE_ENDERECO_ASSERTIVA], enderecos);
      if (sobraTel.length) extras[CHAVE_TELEFONES_ASSERTIVA] = juntar(extras[CHAVE_TELEFONES_ASSERTIVA], sobraTel);
      if (sobraEmail.length) extras[CHAVE_EMAILS_ASSERTIVA] = juntar(extras[CHAVE_EMAILS_ASSERTIVA], sobraEmail);
      if (enderecos.length || sobraTel.length || sobraEmail.length) novo.camposExtras = extras;
      aplicar(novo);
      const guardados = [enderecos.length && `${enderecos.length} endereço(s)`, sobraTel.length && `${sobraTel.length} telefone(s)`, sobraEmail.length && `${sobraEmail.length} e-mail(s)`].filter(Boolean).join(', ');
      setEstado({ msg: `Nada do que já estava no cadastro foi alterado. ${preenchidos.length ? `Preenchido onde estava vazio: ${preenchidos.join(', ')}.` : 'Nenhum campo vazio para preencher.'}${guardados ? ` Guardado em "outros dados": ${guardados}.` : ''} Confira e clique em Salvar.` });
    } catch (err) {
      setEstado({ msg: err instanceof ErroApi ? err.dados.mensagem : 'Não foi possível consultar.', erro: true });
    }
  }
  return (
    <div className="coluna" style={{ gap: 4 }}>
      <button type="button" className="botao claro" onClick={buscar} disabled={estado.carregando}>{estado.carregando ? 'Consultando…' : 'Buscar pela Assertiva'}</button>
      {estado.msg && <span className="muted" style={{ color: estado.erro ? 'var(--erro)' : undefined }}>{estado.msg}</span>}
    </div>
  );
}
