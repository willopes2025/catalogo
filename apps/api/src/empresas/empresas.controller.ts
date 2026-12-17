import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, type UsuarioLogado } from '../comum/auth';
import { opcional, validar } from '../comum/validacao';
import { cnpjValido, soDigitos } from '../comum/documentos';
import { AuditoriaService } from '../comum/auditoria.service';
import { empresas, locaisEstoque } from '../db/schema';

const empresaSchema = z
  .object({
    nome: z.string().trim().min(2).max(150),
    razaoSocial: opcional(200),
    cnpj: opcional(20),
    inscricaoEstadual: opcional(30),
    cidade: opcional(80),
    uf: opcional(2),
    endereco: opcional(300),
    telefone: opcional(30),
    email: opcional(150),
    ativo: z.boolean().optional(),
  })
  .superRefine((e, ctx) => {
    if (e.cnpj && !cnpjValido(e.cnpj)) ctx.addIssue({ code: 'custom', path: ['cnpj'], message: 'CNPJ inválido' });
  });

/** Matriz e lojas: os dados entram nos contratos, promissórias e, depois, nas notas fiscais. */
@Controller('empresas')
export class EmpresasController {
  constructor(@Inject(DB) private readonly db: Db, private readonly auditoria: AuditoriaService) {}

  /** Só as ativas (a "Loja" unificada na Matriz sai das listas); `todas=1` mostra também as inativas. */
  @Get()
  listar(@Query('todas') todas?: string) {
    return this.db.select().from(empresas).where(todas === '1' ? undefined : eq(empresas.ativo, true)).orderBy(asc(empresas.tipo), asc(empresas.nome));
  }

  /** Lojas (pontos de venda fixos), com a empresa (CNPJ) por onde vendem. Inclui as desativadas. */
  @Get('lojas')
  lojas() {
    return this.db
      .select({ id: locaisEstoque.id, nome: locaisEstoque.nome, cidade: locaisEstoque.cidade, ativo: locaisEstoque.ativo, empresaId: locaisEstoque.empresaId, empresa: empresas.nome, empresaCnpj: empresas.cnpj, empresaTipo: empresas.tipo })
      .from(locaisEstoque)
      .innerJoin(empresas, eq(empresas.id, locaisEstoque.empresaId))
      .where(eq(locaisEstoque.tipo, 'loja'))
      .orderBy(asc(locaisEstoque.nome));
  }

  /**
   * Loja nova. Com CNPJ próprio, cria a empresa (aparece aqui para completar os dados fiscais) e o estoque da loja;
   * sem CNPJ, a loja vende pela empresa escolhida e só ganha estoque, caixa e relatórios próprios.
   */
  @Post('lojas')
  @Permissao('configuracoes', 'editar')
  async criarLoja(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(
      z.object({
        nome: z.string().trim().min(2, 'Nome da loja').max(120),
        cidade: opcional(80),
        cnpjProprio: z.boolean(),
        empresaId: z.string().uuid().optional(),
        empresa: empresaSchema.optional(),
      }),
      body,
    );
    return this.db.transaction(async (tx) => {
      let empresaId = d.empresaId;
      if (d.cnpjProprio) {
        const e = d.empresa;
        if (!e?.cnpj) throw new BadRequestException('Informe o CNPJ da loja (ou marque que ela vende pelo CNPJ de outra empresa).');
        const cnpj = soDigitos(e.cnpj);
        const [dup] = await tx.select({ id: empresas.id }).from(empresas).where(eq(empresas.cnpj, cnpj));
        if (dup) throw new BadRequestException('Já existe uma empresa com este CNPJ. Escolha "sem CNPJ próprio" e selecione essa empresa.');
        const [nova] = await tx.insert(empresas).values({ ...e, nome: e.nome || d.nome, cnpj, cidade: e.cidade ?? d.cidade ?? null, tipo: 'loja' }).returning();
        empresaId = nova.id;
      } else {
        if (!empresaId) throw new BadRequestException('Escolha por qual empresa (CNPJ) a loja vai vender.');
        const [e] = await tx.select({ id: empresas.id }).from(empresas).where(eq(empresas.id, empresaId));
        if (!e) throw new NotFoundException('Empresa não encontrada.');
      }
      const [igual] = await tx.select({ id: locaisEstoque.id }).from(locaisEstoque).where(and(eq(locaisEstoque.tipo, 'loja'), eq(locaisEstoque.nome, d.nome)));
      if (igual) throw new BadRequestException('Já existe uma loja com este nome.');
      const [local] = await tx.insert(locaisEstoque).values({ empresaId: empresaId!, nome: d.nome, tipo: 'loja', cidade: d.cidade ?? null }).returning();
      await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'loja', entidadeId: local.id, dados: { nome: d.nome, cnpjProprio: d.cnpjProprio } }, tx);
      return local;
    });
  }

  /** Renomear, mudar a cidade, trocar a empresa (CNPJ) ou desativar uma loja. */
  @Patch('lojas/:id')
  @Permissao('configuracoes', 'editar')
  async editarLoja(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(z.object({ nome: z.string().trim().min(2).max(120).optional(), cidade: opcional(80), ativo: z.boolean().optional(), empresaId: z.string().uuid().optional() }), body);
    const [atual] = await this.db.select().from(locaisEstoque).where(and(eq(locaisEstoque.id, id), eq(locaisEstoque.tipo, 'loja')));
    if (!atual) throw new NotFoundException('Loja não encontrada.');
    if (d.nome) {
      const [igual] = await this.db.select({ id: locaisEstoque.id }).from(locaisEstoque).where(and(eq(locaisEstoque.tipo, 'loja'), eq(locaisEstoque.nome, d.nome), ne(locaisEstoque.id, id)));
      if (igual) throw new BadRequestException('Já existe uma loja com este nome.');
    }
    const [l] = await this.db.update(locaisEstoque).set({ ...(d.nome && { nome: d.nome }), ...(d.cidade !== undefined && { cidade: d.cidade }), ...(d.ativo !== undefined && { ativo: d.ativo }), ...(d.empresaId && { empresaId: d.empresaId }) }).where(eq(locaisEstoque.id, id)).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'loja', entidadeId: id, dados: d });
    return l;
  }

  @Patch(':id')
  @Permissao('configuracoes', 'editar')
  async editar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const [atual] = await this.db.select().from(empresas).where(eq(empresas.id, id));
    if (!atual) throw new NotFoundException('Empresa não encontrada.');
    const d = validar(empresaSchema, { ...atual, ...(body as object) });
    const [e] = await this.db.update(empresas).set({ ...d, cnpj: d.cnpj ? soDigitos(d.cnpj) : null }).where(eq(empresas.id, id)).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'empresa', entidadeId: id });
    return e;
  }
}
