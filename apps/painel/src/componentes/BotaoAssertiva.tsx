import { useState } from 'react';
import { api, ErroApi } from '../api';
import type { ConsultaCpf } from './DadosAssertiva';


/** Chave, em "outros dados", do endereço que veio da Assertiva (guardado só para arquivo). */
export const CHAVE_ENDERECO_ASSERTIVA = 'Endereço na Assertiva';

/**
 * Busca o CPF na Assertiva e preenche só os campos que vierem; nada é salvo até clicar em Salvar.
 * O endereço da Assertiva quase sempre está desatualizado: ele NÃO entra no endereço do cadastro (que é o do
 * comprovante de residência, para onde vai a maleta) e fica guardado como endereço secundário.
 */
export function BotaoAssertiva({ cpf, aplicar, aoConsultar, camposExtras }: { cpf?: string | null; aplicar: (dados: Record<string, unknown>) => void; aoConsultar?: (d: ConsultaCpf) => void; camposExtras?: Record<string, string> | null }) {
  const [estado, setEstado] = useState<{ carregando?: boolean; msg?: string; erro?: boolean }>({});
  async function buscar() {
    const c = (cpf ?? '').replace(/\D/g, '');
    if (c.length !== 11) return setEstado({ msg: 'Digite o CPF primeiro.', erro: true });
    setEstado({ carregando: true });
    try {
      const d = await api<ConsultaCpf>(`/integracoes/assertiva/cpf/${c}`);
      aoConsultar?.(d);
      const e = d.endereco;
      const novo: Record<string, unknown> = {};
      const por = (k: string, v: unknown) => { if (v) novo[k] = v; };
      por('nome', d.nome); por('nascimento', d.nascimento); por('telefone1', d.telefones[0]); por('telefone2', d.telefones[1]); por('email', d.emails[0]); por('rg', d.completo?.cadastro.rg);
      if (d.genero) novo.genero = /^f/i.test(d.genero) ? 'Feminino' : /^m/i.test(d.genero) ? 'Masculino' : undefined;
      const endTexto = e ? [e.logradouro, e.numero, e.complemento, e.bairro, [e.cidade, e.uf].filter(Boolean).join('/'), e.cep ? `CEP ${e.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}` : null].filter(Boolean).join(', ') : '';
      const campos = Object.keys(novo).length;
      if (endTexto) novo.camposExtras = { ...(camposExtras ?? {}), [CHAVE_ENDERECO_ASSERTIVA]: endTexto.slice(0, 500) };
      aplicar(novo);
      setEstado({ msg: `${campos} campos preenchidos. Confira e salve.${endTexto ? ' O endereço da Assertiva NÃO entrou no cadastro: ficou guardado como endereço secundário. Preencha o endereço pelo comprovante de residência.' : ''} Os demais dados aparecem embaixo e ficam no histórico.` });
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
