import { ForbiddenException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from './db.module';
import { usuarios } from '../db/schema';

/** Locais em que o usuário pode vender. null = sem restrição (todos). */
export async function locaisDeVenda(db: Db, usuarioId: string): Promise<string[] | null> {
  const [u] = await db.select({ l: usuarios.locaisVenda }).from(usuarios).where(eq(usuarios.id, usuarioId));
  return u?.l?.length ? u.l : null;
}

export async function exigirLocalDeVenda(db: Db, usuarioId: string, localId: string) {
  const l = await locaisDeVenda(db, usuarioId);
  if (l && !l.includes(localId)) throw new ForbiddenException('Você não vende neste local. Peça para liberar em Configurações › Usuários.');
}
