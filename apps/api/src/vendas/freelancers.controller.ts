import { Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { DB, type Db } from '../comum/db.module';
import { Permissao, Usuario, temPermissao, type UsuarioLogado } from '../comum/auth';
import { validar } from '../comum/validacao';
import { AuditoriaService } from '../comum/auditoria.service';
import { freelancers } from '../db/schema';

const opcional = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const schema = z.object({
  nome: z.string().trim().min(2, 'Informe o nome').max(150),
  cpf: opcional(20).transform((v) => (v ? v.replace(/\D/g, '') || null : null)),
  telefone: opcional(30).transform((v) => (v ? v.replace(/\D/g, '') || null : null)),
  email: opcional(150),
  cidade: opcional(100),
  tipoChavePix: z.enum(['cpf', 'cnpj', 'telefone', 'email', 'aleatoria']).nullable().optional(),
  chavePix: opcional(150),
  titularPix: opcional(150),
  banco: opcional(100),
  observacao: opcional(1000),
  comissaoPb: z.number().int().min(0).max(10000).nullable().optional(),
  ativo: z.boolean().optional(),
});

/** Freelancers (Configurações › Freelancers): cadastro com Pix para pagamento; aparecem na venda para marcar quem vendeu. */
@Controller('freelancers')
export class FreelancersController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditoria: AuditoriaService,
  ) {}

  @Get()
  async listar(@Usuario() u: UsuarioLogado, @Query('ativos') ativos?: string) {
    const completo = temPermissao(u.permissoes, 'configuracoes', 'ver') || temPermissao(u.permissoes, 'financeiro', 'ver');
    if (!completo && !temPermissao(u.permissoes, 'vendas', 'ver') && !temPermissao(u.permissoes, 'lojas', 'ver')) throw new ForbiddenException('Sem permissão.');
    const lista = await this.db.select().from(freelancers).where(ativos === '1' ? eq(freelancers.ativo, true) : undefined).orderBy(asc(freelancers.nome));
    // Quem só vende vê o nome, não os dados de pagamento.
    return completo ? lista : lista.map((f) => ({ id: f.id, nome: f.nome, ativo: f.ativo }));
  }

  @Post()
  @Permissao('configuracoes', 'editar')
  async criar(@Usuario() u: UsuarioLogado, @Body() body: unknown) {
    const d = validar(schema, body);
    const [f] = await this.db.insert(freelancers).values(d).returning();
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'criar', entidade: 'freelancer', entidadeId: f.id, dados: { nome: f.nome } });
    return f;
  }

  @Patch(':id')
  @Permissao('configuracoes', 'editar')
  async editar(@Usuario() u: UsuarioLogado, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const d = validar(schema.partial(), body);
    const [f] = await this.db.update(freelancers).set(d).where(eq(freelancers.id, id)).returning();
    if (!f) throw new NotFoundException('Freelancer não encontrado.');
    await this.auditoria.registrar({ usuarioId: u.id, acao: 'editar', entidade: 'freelancer', entidadeId: id, dados: d });
    return f;
  }
}
