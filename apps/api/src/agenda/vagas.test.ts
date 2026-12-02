import { describe, expect, it } from 'vitest';
import { VAGAS_PADRAO, gerarVagas, isoBrasilia, rotuloVaga, vagasLivres } from './vagas';

// Segunda, 07/12/2026, 08:00 em Brasília.
const segunda8h = new Date('2026-12-07T11:00:00Z');

describe('vagas da agenda para a IA', () => {
  it('a cada 30 minutos, das 9h às 18h, sem o almoço', () => {
    const v = gerarVagas({ ...VAGAS_PADRAO, antecedenciaMin: 0, diasAFrente: 0 }, segunda8h);
    const h = v.map((d) => isoBrasilia(d).slice(11));
    expect(h[0]).toBe('09:00');
    expect(h).toContain('11:30');
    expect(h).not.toContain('12:00');
    expect(h).not.toContain('12:30');
    expect(h).toContain('13:00');
    expect(h.at(-1)).toBe('17:30');
    expect(h.length).toBe(16);
  });
  it('pausa entre conversas: 30 min + 15 de pausa = de 45 em 45', () => {
    const v = gerarVagas({ ...VAGAS_PADRAO, intervaloMin: 15, pausas: [], antecedenciaMin: 0, diasAFrente: 0, inicio: '09:00', fim: '11:00' }, segunda8h);
    expect(v.map((d) => isoBrasilia(d).slice(11))).toEqual(['09:00', '09:45', '10:30']);
  });
  it('respeita a antecedência e pula o fim de semana', () => {
    const sexta17h = new Date('2026-12-11T20:00:00Z'); // sexta 17:00
    const v = gerarVagas({ ...VAGAS_PADRAO, antecedenciaMin: 120, diasAFrente: 3 }, sexta17h);
    expect(isoBrasilia(v[0])).toBe('2026-12-14T09:00'); // segunda
  });
  it('tira o que já está ocupado na agenda', () => {
    const v = gerarVagas({ ...VAGAS_PADRAO, antecedenciaMin: 0, diasAFrente: 0, inicio: '09:00', fim: '10:30', pausas: [] }, segunda8h);
    const livres = vagasLivres(v, 30, [{ inicio: new Date('2026-12-07T12:15:00Z'), fim: new Date('2026-12-07T12:45:00Z') }]); // 09:15–09:45
    expect(livres.map((d) => isoBrasilia(d).slice(11))).toEqual(['10:00']);
  });
  it('rótulo amigável', () => {
    expect(rotuloVaga(new Date('2026-12-08T17:30:00Z'))).toMatch(/terça.*08\/12.*14:30/);
  });
});
