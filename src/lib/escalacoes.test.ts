// anne/painel/src/lib/escalacoes.test.ts — rodar: node --test src/lib/escalacoes.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { SEL, VERSAO, MOTIVOS, MOTIVO_OUTRO, motivoValido, podeAtender, atender, encerrar, semMensagemDaEquipe, type Esc } from './escalacoes.ts'

const EU = 'vend1@teste.local', OUTRA = 'vend2@teste.local'
const T0 = '2026-12-18T12:00:00.000Z', ANTES = '2026-12-18T11:00:00.000Z', DEPOIS = '2026-12-18T12:30:00.000Z'

// Banco de mentira, na memória. `ve` imita a regra de acesso: diz quais conversas a pessoa logada enxerga.
// Também imita o gatilho do banco: quem assume o chamado vira responsável da conversa que estava sem responsável.
type Banco = { escalations: any[]; conversations: any[]; messages: any[]; ve?: (c: any) => boolean; falha?: Record<string, string> }
const vendedor = (c: any) => c.responsavel_email === EU || (c.status === 'human' && !c.responsavel_email)
function fake(b: Banco) {
  const pedidos: string[] = []
  const from = (t: 'escalations' | 'conversations' | 'messages') => {
    const q = { op: 'select', filtros: [] as ((r: any) => boolean)[], muda: null as any, devolve: false, conta: false }
    const api: any = {
      select(_s?: string, o?: any) { if (q.op === 'update') q.devolve = true; else q.conta = !!o?.head; return api },
      update(m: any) { q.op = 'update'; q.muda = m; return api },
      eq(c: string, v: any) { q.filtros.push(r => r[c] === v); return api },
      neq(c: string, v: any) { q.filtros.push(r => r[c] !== v); return api },
      gte(c: string, v: any) { q.filtros.push(r => r[c] >= v); return api },
      order() { return api }, limit() { return api },
      then(res: any, rej: any) { return Promise.resolve().then(exec).then(res, rej) },
    }
    const visivel = (r: any) => !b.ve || t === 'escalations' ? true
      : b.ve(t === 'conversations' ? r : b.conversations.find(c => c.id === r.conversation_id))
    const exec = () => {
      const nome = `${q.op} ${t}`
      pedidos.push(nome)
      if (b.falha?.[nome]) return { data: null, error: { message: b.falha[nome] } }
      const linhas = b[t].filter(r => visivel(r) && q.filtros.every(f => f(r)))
      if (q.op === 'update') {
        for (const r of linhas) {
          Object.assign(r, q.muda)
          if (t === 'escalations' && q.muda.claimed_by) {
            const c = b.conversations.find(c => c.id === r.conversation_id)
            if (c && !c.responsavel_email) c.responsavel_email = String(q.muda.claimed_by).toLowerCase()
          }
        }
        return { data: q.devolve ? linhas.map(r => ({ id: r.id })) : null, error: null }
      }
      return q.conta ? { data: null, count: linhas.length, error: null } : { data: linhas, error: null }
    }
    return api
  }
  return { from, pedidos }
}
// a linha como a tela recebe: a conversa embutida vem vazia quando a pessoa não enxerga a conversa
const linha = (b: Banco, id = 'e1'): Esc => {
  const e = b.escalations.find(x => x.id === id), c = b.conversations.find(x => x.id === e.conversation_id)
  const ve = !b.ve || b.ve(c)
  return { ...e, conversations: ve ? { id: c.id, status: c.status, contacts: { name: 'Pessoa Inventada', phone: '5592900000000' } } : null }
}
const banco = (conv: any, esc: any = {}, messages: any[] = [], ve: Banco['ve'] = vendedor): Banco => ({
  conversations: [{ id: 'c1', status: 'won', responsavel_email: null, ...conv }],
  escalations: [{ id: 'e1', conversation_id: 'c1', reason: 'motivo inventado', question_text: 'pergunta inventada', status: 'open',
    claimed_by: null, claimed_at: null, created_at: T0, resolved_at: null, resolution_note: null, ...esc }],
  messages, ve,
})

test('a lista de colunas traz o número da conversa e a nota do próprio chamado; a marca de versão existe', () => {
  assert.ok(SEL.split(',').includes('conversation_id'))
  assert.ok(SEL.split(',').includes('resolution_note'))
  assert.equal(VERSAO, 'm17-atender-v1')
})

test('botão Atender: chamado aberto sempre; chamado assumido e travado só para quem assumiu e para a administração', () => {
  const e = (o: any): Esc => ({ ...linha(banco({})), ...o })
  const travada = { id: 'c1', status: 'won', contacts: null }, livre = { id: 'c1', status: 'human', contacts: null }
  assert.equal(podeAtender(e({ status: 'open', conversations: null }), EU, false), true)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: EU, conversations: travada }), EU, false), true)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: 'Vend1@Teste.Local', conversations: travada }), EU, false), true)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: EU, conversations: null }), EU, false), true)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: OUTRA, conversations: null }), EU, false), false)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: OUTRA, conversations: travada }), EU, true), true)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: EU, conversations: livre }), EU, true), false)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: EU, conversations: { ...livre, status: 'humano_comercial' } }), EU, false), false)
  assert.equal(podeAtender(e({ status: 'resolved', conversations: travada }), EU, true), false)
  assert.equal(podeAtender(e({ status: 'claimed', claimed_by: EU, conversations: travada }), '', false), false)
})

for (const status of ['won', 'opted_out']) {
  test(`Atender, vendedor, conversa "${status}" sem responsável (linha sem nome): assume, libera e devolve a conversa para abrir`, async () => {
    const b = banco({ status }), sb = fake(b), e = linha(b)
    assert.equal(e.conversations, null)
    const r = await atender(sb, e, EU)
    assert.deepEqual(r, { ok: true, conversa: 'c1' })
    assert.deepEqual([b.escalations[0].status, b.escalations[0].claimed_by], ['claimed', EU])
    assert.deepEqual([b.conversations[0].status, b.conversations[0].responsavel_email], ['human', EU])
    assert.deepEqual(sb.pedidos, ['update escalations', 'update conversations'])
  })
}

test('Atender, vendedor, conversa no nome de outra pessoa: avisa e devolve o chamado para a lista, aberto', async () => {
  const b = banco({ responsavel_email: OUTRA }), sb = fake(b)
  const r = await atender(sb, linha(b), EU)
  assert.equal(r.ok, false)
  assert.match(r.aviso!, /outra pessoa da equipe.*voltou para a lista, aberto/)
  assert.deepEqual([b.escalations[0].status, b.escalations[0].claimed_by, b.escalations[0].claimed_at], ['open', null, null])
  assert.deepEqual([b.conversations[0].status, b.conversations[0].responsavel_email], ['won', OUTRA])
})

test('Atender em chamado que outra pessoa assumiu um instante antes: avisa e não toca na conversa', async () => {
  const b = banco({}), sb = fake(b), e = linha(b)          // a tela ainda mostra a linha como aberta
  Object.assign(b.escalations[0], { status: 'claimed', claimed_by: OUTRA }); b.conversations[0].responsavel_email = OUTRA
  const r = await atender(sb, e, EU)
  assert.equal(r.ok, false)
  assert.match(r.aviso!, /Outra pessoa assumiu/)
  assert.deepEqual(sb.pedidos, ['update escalations', 'select escalations'])
  assert.deepEqual([b.escalations[0].status, b.escalations[0].claimed_by], ['claimed', OUTRA])
})

test('Atender em linha desatualizada de chamado que EU MESMA já assumi (outra aba, clique repetido): segue e libera a conversa', async () => {
  const b = banco({}), sb = fake(b), e = linha(b)          // a tela ainda mostra a linha como aberta
  Object.assign(b.escalations[0], { status: 'claimed', claimed_by: 'Vend1@Teste.Local' }); b.conversations[0].responsavel_email = EU
  const r = await atender(sb, e, EU)
  assert.deepEqual(r, { ok: true, conversa: 'c1' })
  assert.deepEqual(sb.pedidos, ['update escalations', 'select escalations', 'update conversations'])
  assert.deepEqual([b.escalations[0].status, b.escalations[0].claimed_by, b.conversations[0].status], ['claimed', 'Vend1@Teste.Local', 'human'])
})

test('Atender em linha desatualizada de chamado que já foi encerrado: avisa e não toca em nada', async () => {
  const b = banco({}), sb = fake(b), e = linha(b)
  Object.assign(b.escalations[0], { status: 'resolved', claimed_by: EU })
  const r = await atender(sb, e, EU)
  assert.deepEqual(r, { ok: false, aviso: 'Este chamado já foi encerrado. Nada mudou.' })
  assert.deepEqual(sb.pedidos, ['update escalations', 'select escalations'])
  assert.deepEqual([b.escalations[0].status, b.conversations[0].status], ['resolved', 'won'])
})

test('Atender de novo em chamado meu que ficou travado: só libera a conversa', async () => {
  const b = banco({ responsavel_email: EU }, { status: 'claimed', claimed_by: EU }), sb = fake(b)
  const r = await atender(sb, linha(b), EU)
  assert.deepEqual(r, { ok: true, conversa: 'c1' })
  assert.deepEqual(sb.pedidos, ['update conversations'])
  assert.equal(b.conversations[0].status, 'human')
})

test('Atender de novo em chamado meu, conversa de outra pessoa (estado deixado pela tela antiga): solta o chamado e avisa', async () => {
  const b = banco({ responsavel_email: OUTRA }, { status: 'claimed', claimed_by: EU }), sb = fake(b)
  const r = await atender(sb, linha(b), EU)
  assert.equal(r.ok, false)
  assert.deepEqual([b.escalations[0].status, b.escalations[0].claimed_by], ['open', null])
  assert.equal(b.conversations[0].status, 'won')
})

test('Administração destrava chamado assumido por vendedor: libera a conversa e o chamado segue no nome do vendedor', async () => {
  const b = banco({ responsavel_email: EU }, { status: 'claimed', claimed_by: EU }, [], () => true), sb = fake(b)
  const r = await atender(sb, linha(b), 'admin@teste.local')
  assert.equal(r.ok, true)
  assert.deepEqual([b.escalations[0].claimed_by, b.conversations[0].status, b.conversations[0].responsavel_email], [EU, 'human', EU])
})

test('Atender sem login: avisa e não pede nada ao banco', async () => {
  const b = banco({}), sb = fake(b)
  const r = await atender(sb, linha(b), '')
  assert.equal(r.ok, false)
  assert.deepEqual(sb.pedidos, [])
})

test('Atender com erro do banco: no passo 1 nada muda; no passo 2 avisa e o botão continua para tentar de novo', async () => {
  const b1 = banco({}); b1.falha = { 'update escalations': 'rede caiu' }
  const r1 = await atender(fake(b1), linha(b1), EU)
  assert.match(r1.aviso!, /rede caiu.*Nada mudou/)
  assert.equal(b1.escalations[0].status, 'open')
  const b2 = banco({}); b2.falha = { 'update conversations': 'rede caiu' }
  const r2 = await atender(fake(b2), linha(b2), EU)
  assert.match(r2.aviso!, /Clique em Atender de novo/)
  assert.equal(podeAtender(linha(b2), EU, false), true)
})

test('mensagem da equipe: conta só a enviada depois que o chamado abriu; erro de leitura vale como "sem mensagem"', async () => {
  const msg = (created_at: string, from_type = 'human') => ({ id: 'm' + created_at + from_type, conversation_id: 'c1', from_type, created_at })
  const b = banco({ responsavel_email: EU })
  assert.equal(await semMensagemDaEquipe(fake(b), linha(b)), true)
  b.messages = [msg(ANTES), msg(DEPOIS, 'ia'), msg(DEPOIS, 'user')]
  assert.equal(await semMensagemDaEquipe(fake(b), linha(b)), true)
  b.messages.push(msg(DEPOIS))
  assert.equal(await semMensagemDaEquipe(fake(b), linha(b)), false)
  b.falha = { 'select messages': 'rede caiu' }
  assert.equal(await semMensagemDaEquipe(fake(b), linha(b)), true)
})

test('Encerrar em conversa que a pessoa não enxerga: pede o motivo e não muda nada; com o motivo, fecha e a nota diz que quem fechou não via a conversa', async () => {
  const b = banco({}), sb = fake(b), e = linha(b)
  assert.equal(e.conversations, null)
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, email: EU }), { ok: false, pedirMotivo: true })
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, motivo: '  ', email: EU }), { ok: false, pedirMotivo: true })
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, motivo: MOTIVO_OUTRO, email: EU }), { ok: false, pedirMotivo: true })
  assert.equal(b.escalations[0].status, 'open')
  assert.equal(sb.pedidos.includes('update escalations'), false)
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, motivo: MOTIVOS[2], email: EU }), { ok: true })
  assert.equal(b.escalations[0].status, 'resolved')
  assert.equal(b.escalations[0].resolution_note, `encerrado por quem não vê a conversa: Chamado repetido · ${EU}`)
  assert.equal(b.conversations[0].status, 'won')
})

test('Encerrar sem mensagem da equipe em conversa que a pessoa enxerga: pede o motivo; com o motivo, fecha com a nota "encerrado sem mensagem da equipe"', async () => {
  const b = banco({ responsavel_email: EU }), sb = fake(b), e = linha(b)
  assert.notEqual(e.conversations, null)
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, email: EU }), { ok: false, pedirMotivo: true })
  assert.equal(b.escalations[0].status, 'open')
  assert.deepEqual(await encerrar(sb, e, { devolverIa: false, motivo: MOTIVOS[2], email: EU }), { ok: true })
  assert.equal(b.escalations[0].status, 'resolved')
  assert.equal(b.escalations[0].resolution_note, `encerrado sem mensagem da equipe: Chamado repetido · ${EU}`)
  assert.equal(b.conversations[0].status, 'won')
})

test('motivo escrito à mão: espaços a mais saem, corta em 200 letras, menos de 3 letras não vale', async () => {
  assert.equal(motivoValido('ok'), false)
  assert.equal(motivoValido(' liguei   para ela '), true)
  const b = banco({})
  await encerrar(fake(b), linha(b), { devolverIa: false, motivo: ' liguei   para ela ' + 'x'.repeat(300), email: EU })
  const nota = b.escalations[0].resolution_note as string
  assert.ok(nota.startsWith('encerrado por quem não vê a conversa: liguei para ela xxx'))
  assert.equal(nota.length, 'encerrado por quem não vê a conversa: '.length + 200 + ` · ${EU}`.length)
})

test('Encerrar com mensagem da equipe depois da abertura: fecha direto, sem nota, como hoje', async () => {
  const b = banco({ status: 'human', responsavel_email: EU }, { status: 'claimed', claimed_by: EU },
    [{ id: 'm1', conversation_id: 'c1', from_type: 'human', created_at: DEPOIS }])
  assert.deepEqual(await encerrar(fake(b), linha(b), { devolverIa: false, email: EU }), { ok: true })
  assert.deepEqual([b.escalations[0].status, b.escalations[0].resolution_note, b.conversations[0].status], ['resolved', null, 'human'])
})

test('a nota que o chamado já tinha fica; a nova entra depois', async () => {
  const b = banco({}, { resolution_note: 'Comercial v2 (teste)' })
  await encerrar(fake(b), linha(b), { devolverIa: false, motivo: MOTIVOS[0], email: EU })
  assert.equal(b.escalations[0].resolution_note, `Comercial v2 (teste) · encerrado por quem não vê a conversa: Já respondi por outro canal · ${EU}`)
})

test('Resolver + IA em conversa que a pessoa não enxerga: avisa e não muda nada', async () => {
  const b = banco({}), sb = fake(b)
  const r = await encerrar(sb, linha(b), { devolverIa: true, email: EU })
  assert.equal(r.ok, false)
  assert.match(r.aviso!, /Nada mudou/)
  assert.deepEqual(sb.pedidos, [])
  assert.equal(b.escalations[0].status, 'open')
})

test('Resolver + IA em conversa minha, sem mensagem da equipe: fecha, devolve para a Anne e deixa a nota sozinho', async () => {
  const b = banco({ status: 'human', responsavel_email: EU }, { status: 'claimed', claimed_by: EU })
  assert.deepEqual(await encerrar(fake(b), linha(b), { devolverIa: true, email: EU }), { ok: true })
  assert.deepEqual([b.escalations[0].status, b.conversations[0].status], ['resolved', 'ia'])
  assert.equal(b.escalations[0].resolution_note, `devolvido à Anne sem mensagem da equipe · ${EU}`)
})

test('chamado que outra pessoa já encerrou: avisa e não grava nota por cima', async () => {
  const b = banco({ status: 'human', responsavel_email: EU }), e = linha(b)
  Object.assign(b.escalations[0], { status: 'resolved', resolution_note: 'nota de quem fechou' })
  const r = await encerrar(fake(b), e, { devolverIa: false, motivo: MOTIVOS[1], email: EU })
  assert.equal(r.ok, true)
  assert.match(r.aviso!, /já tinha sido encerrado/)
  assert.equal(b.escalations[0].resolution_note, 'nota de quem fechou')
})
