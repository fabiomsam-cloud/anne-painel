import { useEffect, useRef, useState } from 'react'
import { coalescer } from '../lib/coalescer'
import { supabase, fmtHora, fmtFone } from '../lib/supabase'
import AgendarModal, { useReguaAberta } from './AgendarModal'
import { podeAgendar } from '../lib/agendamento'
import { VERSAO, MOTIVOS, MOTIVO_OUTRO, motivoValido, escondida, carregarPendentes, carregarResolvidas, podeAtender, atender, encerrar, type Esc } from '../lib/escalacoes'

type Vendedor = { id: string; nome: string; tipo: string; ativo: boolean }

export default function Escalacoes({ irParaInbox, isAdmin = false }:
  { irParaInbox: (convId?: string) => void; isAdmin?: boolean }) {
  const [escs, setEscs] = useState<Esc[]>([])
  const [mostrarResolvidas, setMostrarResolvidas] = useState(false)
  const mostrarResolvidasRef = useRef(mostrarResolvidas)
  // "Enviar para Comercial" (só admin): escolhe o vendedor → RPC fn_enviar_para_comercial (migration 33)
  const [vendedores, setVendedores] = useState<Vendedor[]>([])
  const [enviando, setEnviando] = useState<Esc | null>(null)
  const [vendEscolhido, setVendEscolhido] = useState('')
  const [enviandoBusy, setEnviandoBusy] = useState(false)
  const [aviso, setAviso] = useState('')
  // M17 (12/2026): quem está logado (para o botão Atender), a linha em andamento (evita clique dobrado)
  // e o pedido de motivo do "✓ Encerrar" quando a equipe não mandou mensagem
  const [eu, setEu] = useState('')
  const [ocupado, setOcupado] = useState('')
  const [encerrando, setEncerrando] = useState<Esc | null>(null)
  const [motivo, setMotivo] = useState('')
  const [motivoTexto, setMotivoTexto] = useState('')
  const motivoFinal = motivo === MOTIVO_OUTRO ? motivoTexto : motivo
  // 🗓 Agendar matrícula (migration 38): a escalação "pagamento agendado" vira agendamento e a Anne retoma na data
  const [agendando, setAgendando] = useState<Esc | null>(null)
  // botão de agendar: régua aberta para todos OU admin (migration 38f)
  const reguaAberta = useReguaAberta()

  // 16/10: estado de carregamento próprio — antes a tela mostrava "Nenhuma escalação pendente"
  // enquanto a lista ainda nem tinha chegado (o contador da barra lateral já marcava 5)
  const [carregando, setCarregando] = useState(true)
  const [erroCarga, setErroCarga] = useState('')
  // 28/10: pendentes (open/claimed) SEMPRE e sem limite; resolvidas só com o toggle, as 100 mais recentes.
  // Antes era um único select com limit(100) por created_at de qualquer status: com >100 escalações criadas
  // e resolvidas desde 23/10, as 13 abertas ficavam fora do corte e a tela dizia "nenhuma pendente"
  // enquanto o contador da barra lateral (count de status=open) marcava 13.
  const carregar = async (comResolvidas = mostrarResolvidasRef.current) => {
    const pend = await carregarPendentes(supabase)
    if (pend.erro) { setErroCarga(pend.erro); setCarregando(false); return }
    let lista = pend.linhas ?? []
    if (comResolvidas) {
      const res = await carregarResolvidas(supabase)
      if (res.erro) { setErroCarga(res.erro); setCarregando(false); return }
      lista = [...lista, ...(res.linhas ?? [])]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
    }
    setErroCarga(''); setEscs(lista)
    setCarregando(false)
  }
  useEffect(() => { mostrarResolvidasRef.current = mostrarResolvidas; carregar(mostrarResolvidas) }, [mostrarResolvidas])

  useEffect(() => { supabase.auth.getUser().then(({ data }) => setEu(data.user?.email ?? '')) }, [])

  useEffect(() => {
    if (!isAdmin) return
    supabase.from('vendedores').select('id,nome,tipo,ativo').eq('ativo', true).order('nome')
      .then(({ data }) => setVendedores((data as any) ?? []))
  }, [isAdmin])

  useEffect(() => {
    const recarregar = coalescer(() => carregar(), 2000)
    const ch = supabase.channel('escs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'escalations' }, recarregar)
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [])

  const SEM_ACESSO = '⚠️ Esta conversa não está no seu nome. Se o botão Atender aparece nesta linha, clique nele. Se não aparece, outra pessoa da equipe já está com este chamado.'

  // Atender = assumir a escalação + conversa em modo humano + abrir a conversa no Inbox.
  // As regras ficam em lib/escalacoes.ts: se algum passo não der, nada fica pela metade e o aviso aparece aqui.
  const claim = async (e: Esc) => {
    if (ocupado) return
    setOcupado(e.id)
    try {
      const { data: u } = await supabase.auth.getUser()
      const r = await atender(supabase, e, u.user?.email)
      if (r.ok) { irParaInbox(r.conversa); return }
      setAviso('⚠️ ' + r.aviso); carregar()
    } catch (x: any) {
      setAviso('⚠️ Não consegui atender (' + (x?.message || 'erro') + '). Tente de novo.'); carregar()
    } finally { setOcupado('') }
  }

  // "✓ Encerrar" e "Resolver + IA". Sem mensagem da equipe desde a abertura, "Encerrar" pede o motivo antes.
  const resolver = async (e: Esc, devolverIa: boolean, motivoDado?: string) => {
    if (ocupado) return
    setOcupado(e.id)
    try {
      const { data: u } = await supabase.auth.getUser()
      const r = await encerrar(supabase, e, { devolverIa, motivo: motivoDado, email: u.user?.email })
      if (r.pedirMotivo) { setEncerrando(e); setMotivo(''); setMotivoTexto(''); return }
      if (r.aviso) setAviso((r.ok ? 'ℹ️ ' : '⚠️ ') + r.aviso)
      setEncerrando(null); carregar()
    } catch (x: any) {
      setAviso('⚠️ Não consegui encerrar (' + (x?.message || 'erro') + '). Tente de novo.'); carregar()
    } finally { setOcupado('') }
  }

  // lead vira card ATIVO do vendedor (coluna Recebidos), conversa → humano_comercial,
  // vendedor vira responsável, escalação encerra com nota. Tudo atômico no banco.
  const enviarParaComercial = async () => {
    if (!enviando || !vendEscolhido || enviandoBusy) return
    setEnviandoBusy(true)
    const { data, error } = await supabase.rpc('fn_enviar_para_comercial', {
      p_escalation_id: enviando.id, p_vendedor_id: vendEscolhido,
    })
    setEnviandoBusy(false)
    const r = (data as any) ?? {}
    if (error || !r.ok) { setAviso('⚠️ ' + (error?.message || r.erro || 'Falha ao enviar.')); return }
    setAviso(`✅ ${enviando.conversations?.contacts?.name || fmtFone(enviando.conversations?.contacts?.phone)} enviado para ${r.vendedor} — já está em "Recebidos" na aba ☎️ Comercial.`)
    setEnviando(null); setVendEscolhido('')
    carregar()
  }

  const lista = escs.filter(e => mostrarResolvidas || e.status !== 'resolved')
  const minutosAberta = (e: Esc) => Math.round((Date.now() - new Date(e.created_at).getTime()) / 60000)

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6" data-versao={VERSAO}>
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display font-bold text-2xl">Escalações</h1>
        <label className="text-xs text-dim flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={mostrarResolvidas} onChange={e => setMostrarResolvidas(e.target.checked)}
            className="accent-[#f5b942]" />
          mostrar resolvidas
        </label>
      </div>

      {aviso && (
        <div className="rise max-w-3xl mb-4 text-xs rounded-lg border border-line bg-panel px-3 py-2 flex items-center gap-3">
          <span className="flex-1">{aviso}</span>
          <button onClick={() => setAviso('')} className="text-dim hover:text-cream">✕</button>
        </div>
      )}

      <div className="space-y-3 max-w-3xl">
        {lista.map(e => (
          <div key={e.id} className={`rise border rounded-xl p-4
            ${e.status === 'open' ? 'border-danger/40 bg-danger/5' :
              e.status === 'claimed' ? 'border-gold/40 bg-gold/5' : 'border-line bg-panel/50'}`}>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-sm">
                    {e.conversations
                      ? (e.conversations.contacts?.name || fmtFone(e.conversations.contacts?.phone))
                      : <span className="text-dim">Conversa fora do seu nome</span>}
                  </span>
                  <span className="font-mono text-[10px] text-dim">{fmtFone(e.conversations?.contacts?.phone)}</span>
                  {e.status === 'open' && (
                    <span className="text-[10px] font-mono text-danger">aberta há {minutosAberta(e)} min</span>
                  )}
                  {e.status === 'claimed' && (
                    <span className="text-[10px] font-mono text-gold">com {e.claimed_by}</span>
                  )}
                  {e.status === 'resolved' && (
                    <span className="text-[10px] font-mono text-win">resolvida {fmtHora(e.resolved_at)}</span>
                  )}
                </div>
                {e.question_text && (
                  <div className="text-sm mt-2 bg-panel2 border border-line rounded-lg px-3 py-2">"{e.question_text}"</div>
                )}
                {e.reason && <div className="text-xs text-dim mt-2 leading-relaxed">{e.reason}</div>}
                {e.status === 'resolved' && e.resolution_note && (
                  <div className="text-xs text-dim mt-2 leading-relaxed">Nota: {e.resolution_note}</div>
                )}
                <div className="font-mono text-[10px] text-dim/60 mt-2">{fmtHora(e.created_at)}</div>
              </div>
              <div className="flex flex-col gap-2 shrink-0">
                {podeAtender(e, eu, isAdmin) && (
                  <button onClick={() => claim(e)} disabled={!!ocupado}
                    className="text-xs font-semibold bg-gold/15 text-gold border border-gold/40 rounded-lg px-3 py-1.5 hover:bg-gold/25 transition disabled:opacity-40">
                    Atender
                  </button>
                )}
                {e.status !== 'resolved' && (
                  <>
                    <button onClick={() => e.conversations ? irParaInbox(e.conversation_id) : setAviso(SEM_ACESSO)}
                      className="text-xs text-dim border border-line rounded-lg px-3 py-1.5 hover:text-cream transition">
                      Abrir no Inbox
                    </button>
                    <button onClick={() => resolver(e, true)} disabled={!!ocupado}
                      className="text-xs font-semibold bg-teal/15 text-teal border border-teal/40 rounded-lg px-3 py-1.5 hover:bg-teal/25 transition disabled:opacity-40">
                      Resolver + IA ↩
                    </button>
                    <button onClick={() => resolver(e, false)} disabled={!!ocupado}
                      title="Marca como resolvida e some desta tela; a conversa fica como está. Sem mensagem da equipe, pede o motivo"
                      className="text-xs font-semibold bg-win/10 text-win border border-win/40 rounded-lg px-3 py-1.5 hover:bg-win/20 transition disabled:opacity-40">
                      ✓ Encerrar
                    </button>
                    {podeAgendar(reguaAberta, isAdmin) && (
                      <button onClick={() => e.conversations ? setAgendando(e) : setAviso(SEM_ACESSO)}
                        title="O lead combinou uma data para pagar: registra a data, encerra a escalação e a Anne retoma no dia"
                        className="text-xs font-semibold bg-gold/10 text-gold border border-gold/40 rounded-lg px-3 py-1.5 hover:bg-gold/20 transition">
                        🗓 Agendar matrícula
                      </button>
                    )}
                    {isAdmin && (
                      <button onClick={() => { setEnviando(e); setVendEscolhido('') }}
                        title="Escolher um vendedor: o lead vira card dele no Comercial Humano (coluna Recebidos) e ele passa a ser o responsável"
                        className="text-xs font-semibold bg-gold/10 text-gold border border-gold/40 rounded-lg px-3 py-1.5 hover:bg-gold/20 transition">
                        ☎️ Enviar para Comercial
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
        {agendando && (
          <AgendarModal conversationId={agendando.conversation_id}
            nome={agendando.conversations?.contacts?.name || fmtFone(agendando.conversations?.contacts?.phone)}
            aberta={reguaAberta} onClose={() => setAgendando(null)}
            onOk={() => { setAviso('✅ Matrícula agendada — a escalação foi encerrada e a Anne retoma na data.'); setAgendando(null); carregar() }} />
        )}
        {encerrando && (
          <div className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-4" onClick={() => !ocupado && setEncerrando(null)}>
            <div className="rise w-full max-w-md bg-panel border border-line rounded-2xl p-5 space-y-4" onClick={ev => ev.stopPropagation()}>
              <div>
                <div className="font-display font-semibold text-lg">{escondida(encerrando) ? '✓ Encerrar conversa fora do seu nome' : '✓ Encerrar sem mensagem'}</div>
                <div className="text-sm text-dim mt-1">
                  {escondida(encerrando)
                    ? 'Esta conversa não está no seu nome, então não dá para ver daqui se a equipe já respondeu. Se outra pessoa está com ela, deixe para ela encerrar. Para encerrar mesmo assim, diga o motivo.'
                    : 'A equipe não mandou mensagem nesta conversa desde que o chamado abriu. Para encerrar, diga o motivo.'}
                </div>
              </div>
              <label className="block">
                <span className="text-[10px] font-mono text-dim uppercase tracking-widest">Motivo</span>
                <select value={motivo} onChange={ev => setMotivo(ev.target.value)} autoFocus
                  className="mt-1 w-full bg-panel2 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gold/60">
                  <option value="">Escolha…</option>
                  {MOTIVOS.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
              {motivo === MOTIVO_OUTRO && (
                <input value={motivoTexto} onChange={ev => setMotivoTexto(ev.target.value)} maxLength={200} placeholder="Escreva o motivo"
                  className="w-full bg-panel2 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gold/60" />
              )}
              <div className="flex justify-end gap-2">
                <button onClick={() => setEncerrando(null)} disabled={!!ocupado}
                  className="text-xs text-dim border border-line rounded-lg px-3 py-1.5 hover:text-cream transition">Cancelar</button>
                <button onClick={() => resolver(encerrando, false, motivoFinal)} disabled={!motivoValido(motivoFinal) || !!ocupado}
                  className="text-xs font-semibold bg-win text-ink rounded-lg px-4 py-1.5 hover:brightness-110 transition disabled:opacity-40">
                  {ocupado ? 'Encerrando…' : 'Encerrar'}
                </button>
              </div>
            </div>
          </div>
        )}
        {enviando && (
          <div className="fixed inset-0 z-50 bg-black/60 grid place-items-center p-4" onClick={() => !enviandoBusy && setEnviando(null)}>
            <div className="rise w-full max-w-md bg-panel border border-line rounded-2xl p-5 space-y-4" onClick={ev => ev.stopPropagation()}>
              <div>
                <div className="font-display font-semibold text-lg">☎️ Enviar para Comercial</div>
                <div className="text-sm text-dim mt-1">
                  <b className="text-cream">{enviando.conversations?.contacts?.name || fmtFone(enviando.conversations?.contacts?.phone)}</b>
                  {' '}vira card do vendedor na coluna <b className="text-cream">Recebidos</b>, com posse de 14 dias.
                  O vendedor passa a ser o responsável e a escalação é encerrada.
                </div>
              </div>
              <label className="block">
                <span className="text-[10px] font-mono text-dim uppercase tracking-widest">Vendedor</span>
                <select value={vendEscolhido} onChange={ev => setVendEscolhido(ev.target.value)} autoFocus
                  className="mt-1 w-full bg-panel2 border border-line rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-gold/60">
                  <option value="">Escolha…</option>
                  {vendedores.map(v => (
                    <option key={v.id} value={v.id}>{v.nome}{v.tipo === 'escalacao' ? ' (escalação)' : ''}</option>
                  ))}
                </select>
                {vendedores.length === 0 && (
                  <div className="text-xs text-danger mt-1">Nenhum vendedor ativo — cadastre na aba ☎️ Comercial › Gestão.</div>
                )}
              </label>
              <div className="flex justify-end gap-2">
                <button onClick={() => setEnviando(null)} disabled={enviandoBusy}
                  className="text-xs text-dim border border-line rounded-lg px-3 py-1.5 hover:text-cream transition">Cancelar</button>
                <button onClick={enviarParaComercial} disabled={!vendEscolhido || enviandoBusy}
                  className="text-xs font-semibold bg-gold text-ink rounded-lg px-4 py-1.5 hover:brightness-110 transition disabled:opacity-40">
                  {enviandoBusy ? 'Enviando…' : 'Enviar'}
                </button>
              </div>
            </div>
          </div>
        )}
        {carregando ? (
          <div className="text-center py-16 text-dim">
            <div className="text-2xl mb-3 animate-pulse">⏳</div>
            <div className="text-sm">Carregando escalações…</div>
          </div>
        ) : erroCarga ? (
          <div className="text-center py-16 text-danger">
            <div className="text-sm">Não consegui carregar as escalações: {erroCarga}</div>
            <button onClick={() => { setCarregando(true); carregar() }}
              className="mt-3 text-xs border border-line rounded-lg px-3 py-1.5 text-dim hover:text-cream transition">Tentar de novo</button>
          </div>
        ) : lista.length === 0 && (
          <div className="text-center py-16 text-dim">
            <div className="text-4xl mb-3">✅</div>
            <div className="text-sm">Nenhuma escalação pendente — a Anne está dando conta.</div>
          </div>
        )}
      </div>
    </div>
  )
}
