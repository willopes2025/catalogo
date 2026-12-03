import { describe, expect, it } from 'vitest';
import { digitoEan8, ean8Valido, ean13Interno } from './codigos';

describe('códigos de barras', () => {
  it('reconhece os códigos de 8 números do Jueri como EAN-8 válidos', () => {
    for (const c of ['85231689', '37009120', '90109218', '97758198', '64752327']) expect(ean8Valido(c)).toBe(true);
    expect(ean8Valido('85231688')).toBe(false);
  });
  it('calcula o dígito do EAN-8 e mantém o EAN-13 interno antigo', () => {
    expect(digitoEan8('8523168')).toBe('9');
    expect(ean13Interno(1)).toBe('2000000000015');
  });
});
