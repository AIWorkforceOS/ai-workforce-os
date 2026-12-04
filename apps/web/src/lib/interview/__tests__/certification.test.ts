import { describe, expect, it } from 'vitest'
import { evaluateEmployeeCertification } from '../certification'

describe('evaluateEmployeeCertification', () => {
  it('bloqueia Recepcionista sem catálogo operacional completo', () => {
    const result = evaluateEmployeeCertification({
      config: {
        agent_type: 'receptionist',
        interview_status: 'completed',
        business_profile: {
          tipo_negocio: 'Clínica', como_atende_hoje: 'WhatsApp', tarefas_automaticas: ['Agendar e reagendar consultas'],
          quando_avisar_humano: 'Urgência', quem_avisar: 'Gestor', horario_funcionamento: '8h às 18h',
          informacoes_proibidas_inventar: ['Preço', 'disponibilidade'],
        },
      },
      services: [],
      scenarioReviewCompleted: true,
    })
    expect(result.status).toBe('missing_information')
    expect(result.issues.join(' ')).toContain('serviço ativo')
  })

  it('não exige agenda de Recepcionista treinada somente para suporte e triagem', () => {
    const result = evaluateEmployeeCertification({
      config: {
        agent_type: 'receptionist',
        interview_status: 'completed',
        business_profile: {
          tipo_negocio: 'Rede de estágios', como_atende_hoje: 'WhatsApp',
          tarefas_automaticas: ['Atendimento e orientação geral', 'Suporte básico ao sistema'],
          quando_avisar_humano: 'Casos sensíveis', quem_avisar: 'Equipe responsável',
          horario_funcionamento: '8h às 18h', informacoes_proibidas_inventar: ['Status de contrato', 'prazos'],
        },
      },
      services: [],
      scenarioReviewCompleted: true,
    })
    expect(result).toEqual({ status: 'ready', issues: [] })
  })

  it('exige revisão de cenários mesmo com dados completos', () => {
    const result = evaluateEmployeeCertification({
      config: {
        agent_type: 'sdr',
        interview_status: 'completed',
        business_profile: {
          sobre_a_empresa: 'Empresa', produtos: [{ nome: 'Plano', preco: '100', detalhes: 'Mensal' }],
          perfis_cliente: [{ perfil: 'Clínicas', dores: ['Demora no atendimento'], impactos: ['Perda de pacientes'], casos_de_uso: ['Triagem'], beneficios: ['Mais agilidade'] }],
          diferenciais: ['Atendimento integrado'], perguntas_diagnostico: ['Como atende hoje?', 'Onde perde leads?', 'Quem decide?'],
          objecoes: [{ objecao: 'Preço', resposta_aprovada: 'Comparar com o custo da perda de leads' }],
          proximos_passos: ['Agendar demonstração hoje ou amanhã'],
          politica_desconto: 'Não oferece', tipo_cliente: 'b2b', prospeccao: { tipos_empresa: ['clínica'], regioes: ['SP'] },
          fechamento: 'qualifica_e_passa_para_humano', fechamento_campos: [], fechamento_acao: 'Avisar comercial',
          fechamento_cria_vaga_recrutamento: false, observacoes: ['Nenhuma'],
        },
      },
      scenarioReviewCompleted: false,
    })
    expect(result).toEqual({ status: 'requires_review', issues: ['Executar e aprovar os cenários de teste antes da ativação.'] })
  })

  it('não certifica Sales com cadastro comercial raso', () => {
    const result = evaluateEmployeeCertification({
      config: {
        agent_type: 'sdr', interview_status: 'completed',
        business_profile: {
          sobre_a_empresa: 'Empresa', produtos: [{ nome: 'Plano' }], politica_desconto: 'Sem desconto',
          tipo_cliente: 'b2b', fechamento: 'fecha_sozinho', fechamento_acao: 'Fechar na conversa',
        },
      },
      scenarioReviewCompleted: true,
    })
    expect(result.status).toBe('missing_information')
    expect(result.issues.join(' ')).toContain('perfis de cliente')
    expect(result.issues.join(' ')).toContain('perguntas de diagnóstico')
    expect(result.issues.join(' ')).toContain('objeções')
  })
})
