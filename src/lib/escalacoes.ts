// anne/painel/src/lib/escalacoes.ts — regras da aba Escalações (M17, 12/2026). Testes: node --test src/lib/escalacoes.test.ts
//
// Por que existe: o vendedor só enxerga a conversa que está no nome dele (regra de acesso do banco). O chamado de aluno ou de
// quem saiu da lista chega com a conversa escondida (e.conversations === null, linha sem nome). A tela antiga lia
// e.conversations.id, quebrava calada no meio do "Atender" e deixava o chamado assumido com a conversa bloqueada.
// Aqui o número da conversa vem do próprio chamado (conversation_id) e cada passo confere se o banco mudou mesmo.
// Nada aqui muda regra de acesso: quem decide o que cada pessoa pode ver e gravar continua sendo o banco.

export const VERSAO = 'm17-atender-v1'

export type Esc = {
  id: string; conversation_id: string; reason: string | null; question_text: string | null; status: string
  claimed_by: string | null; created_at: string; resolved_at: string | null; resolution_note: string | null
  conversations: { id: string; status: string; contacts: { name: string | null; phone: string } | null } | null
}
export type Resultado = { ok: boolean; aviso?: string; conversa?: string; pedirMotivo?: boolean }

export const SEL = 'id,conversation_id,reason,question_text,status,claimed_by,created_at,resolved_at,resolution_note,conversations(id,status,contacts(name,phone))'

export async function carregarPendentes(sb: any): Promise<{ linhas?: Esc[]; erro?: string }> {
  const r = await sb.from('escalations').select(SEL).neq('status', 'resolved').order('created_at', { ascending: false })
  return r.error ? { erro: r.error.message } : { linhas: (r.data ?? []) as Esc[] }
}

export async function carregarResolvidas(sb: any): Promise<{ linhas?: Esc[]; erro?: string }> {
  const r = await sb.from('escalations').select(SEL).eq('status', 'resolved').order('created_at', { ascending: false }).limit(100)
  return r.error ? { erro: r.error.message } : { linhas: (r.data ?? []) as Esc[] }
}

const igual = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

// a conversa aparece para quem está logado e já está com a equipe (mesma regra do campo de escrever do Inbox)
export const comHumano = (e: Esc) => !!e.conversations && ['human', 'humano_comercial'].includes(e.conversations.status)

// a conversa está escondida de quem está logado (linha sem nome)
export const escondida = (e: Esc) => !e.conversations

// Botão "Atender": chamado aberto; ou chamado já assumido cuja conversa não chegou a ir para a equipe (a trava da tela
// antiga). No segundo caso, só para quem assumiu e para a administração.
export function podeAtender(e: Esc, eu: string | null | undefined, isAdmin: boolean): boolean {
  if (e.status === 'open') return true
  if (e.status !== 'claimed' || comHumano(e)) return false
  return isAdmin || igual(e.claimed_by, eu)
}

// Atender = assumir o chamado + conversa com a equipe. Devolve ok e o número da conversa para abrir no Inbox,
// ou ok = false e o aviso que a tela mostra.
export async function atender(sb: any, e: Esc, email: string | null | undefined): Promise<Resultado> {
  if (!email) return { ok: false, aviso: 'Não achei o seu login. Saia do painel, entre de novo e clique em Atender. Nada mudou.' }
  let dono = igual(e.claimed_by, email) ? e.claimed_by : null   // chamado já estava no meu nome (tentar de novo)
  if (e.status === 'open') {
    const p1 = await sb.from('escalations')
      .update({ status: 'claimed', claimed_by: email, claimed_at: new Date().toISOString() })
      .eq('id', e.id).eq('status', 'open').select('id')
    if (p1.error) return { ok: false, aviso: `Não consegui assumir o chamado (${p1.error.message}). Nada mudou.` }
    if (p1.data?.length) dono = email
    else {
      // a linha da tela estava desatualizada: o chamado já não está aberto. Se quem assumiu fui eu mesma
      // (outra aba, clique repetido), sigo para liberar a conversa; senão aviso, sem tocar em nada.
      const a = await sb.from('escalations').select('status,claimed_by').eq('id', e.id)
      const agora = a.data?.[0]
      if (agora?.status === 'resolved') return { ok: false, aviso: 'Este chamado já foi encerrado. Nada mudou.' }
      if (agora?.status !== 'claimed' || !igual(agora.claimed_by, email)) {
        return { ok: false, aviso: 'Outra pessoa assumiu este chamado antes de você. Nada mudou.' }
      }
      dono = agora.claimed_by
    }
  }
  // neste ponto o banco já pôs a conversa no nome de quem assumiu, se ela estava sem responsável
  const p2 = await sb.from('conversations').update({ status: 'human' }).eq('id', e.conversation_id).select('id')
  if (p2.error) {
    return { ok: false, aviso: `Não consegui liberar a conversa (${p2.error.message}). Clique em Atender de novo.` }
  }
  if (p2.data?.length) return { ok: true, conversa: e.conversation_id }
  // nenhuma linha mudou: a conversa está no nome de outra pessoa. O chamado não pode ficar preso comigo.
  if (dono) {
    const d = await sb.from('escalations').update({ status: 'open', claimed_by: null, claimed_at: null })
      .eq('id', e.id).eq('status', 'claimed').eq('claimed_by', dono).select('id')
    if (!d.error && d.data?.length) {
      return { ok: false, aviso: 'Esta conversa está no nome de outra pessoa da equipe e você não pode responder por ela. O chamado voltou para a lista, aberto. Avise a administração.' }
    }
    return { ok: false, aviso: 'Esta conversa está no nome de outra pessoa da equipe e você não pode responder por ela. O chamado ficou no seu nome: avise a administração.' }
  }
  return { ok: false, aviso: 'Não consegui liberar esta conversa. Avise a administração.' }
}

// Motivos de encerrar sem mensagem (texto da tela; o último abre um campo para escrever)
export const MOTIVO_OUTRO = 'Outro motivo'
export const MOTIVOS = ['Já respondi por outro canal', 'Não precisa de resposta', 'Chamado repetido', MOTIVO_OUTRO]
const limpa = (s?: string | null) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
export const motivoValido = (s?: string | null) => limpa(s).length >= 3 && limpa(s) !== MOTIVO_OUTRO

// A equipe mandou alguma mensagem nesta conversa desde que o chamado abriu? Se não deu para saber, vale como "não".
export async function semMensagemDaEquipe(sb: any, e: Esc): Promise<boolean> {
  const r = await sb.from('messages').select('id', { count: 'exact', head: true })
    .eq('conversation_id', e.conversation_id).eq('from_type', 'human').gte('created_at', e.created_at)
  return !!r.error || !(Number(r.count) > 0)
}

const junta = (antes: string | null | undefined, nova: string) => [antes, nova].filter(Boolean).join(' · ')

// "✓ Encerrar" (devolverIa = false) e "Resolver + IA" (devolverIa = true).
// Sem mensagem da equipe desde a abertura do chamado: "Encerrar" só fecha com o motivo (pedirMotivo = true pede à tela);
// "Resolver + IA" fecha e deixa a nota sozinho. O motivo e quem fechou ficam em resolution_note.
export async function encerrar(sb: any, e: Esc, o: { devolverIa: boolean; motivo?: string | null; email?: string | null }): Promise<Resultado> {
  if (o.devolverIa && escondida(e)) {
    return { ok: false, aviso: 'Esta conversa não está no seu nome, então você não pode devolvê-la para a Anne. Nada mudou. Avise a administração.' }
  }
  const quem = o.email || 'operador'
  let nota = ''
  if (await semMensagemDaEquipe(sb, e)) {
    if (o.devolverIa) nota = `devolvido à Anne sem mensagem da equipe · ${quem}`
    else if (!motivoValido(o.motivo)) return { ok: false, pedirMotivo: true }
    else nota = `${escondida(e) ? 'encerrado por quem não vê a conversa' : 'encerrado sem mensagem da equipe'}: ${limpa(o.motivo)} · ${quem}`
  }
  const muda: Record<string, unknown> = { status: 'resolved', resolved_at: new Date().toISOString() }
  if (nota) muda.resolution_note = junta(e.resolution_note, nota)
  const p1 = await sb.from('escalations').update(muda).eq('id', e.id).neq('status', 'resolved').select('id')
  if (p1.error) return { ok: false, aviso: `Não consegui encerrar o chamado (${p1.error.message}). Nada mudou.` }
  if (!p1.data?.length) return { ok: true, aviso: 'Este chamado já tinha sido encerrado por outra pessoa.' }
  if (o.devolverIa) {
    const p2 = await sb.from('conversations').update({ status: 'ia' }).eq('id', e.conversation_id).select('id')
    if (p2.error) return { ok: true, aviso: `Chamado encerrado, mas não consegui devolver a conversa para a Anne (${p2.error.message}). Avise a administração.` }
    if (!p2.data?.length) return { ok: true, aviso: 'Chamado encerrado. Não consegui confirmar que a conversa voltou para a Anne, porque ela não está mais no seu nome.' }
  }
  return { ok: true }
}
