// Official RISE NOW 6-month track. Mirrors the rows seeded in the database;
// the demo mode renders this file directly.
export type TrackLesson = {
  title: string;
  kind: "aula" | "encontro";
  format?: "Coletivo" | "1:1";
  mentor: string;
  duration: number;
  description: string;
  topics: string[];
};

export type TrackPhase = {
  month: number;
  title: string;
  pillar: string;
  mentor: string;
  question: string;
  description: string;
  deliverable: { title: string; description: string };
  lessons: TrackLesson[];
};

const CU = "Camila Um";
const GR = "Gabriela Ribeiro";
const LM = "Ana Luiza";
const CM = "Camila Mariano";
const ALL = "As quatro mentoras";

export const track: TrackPhase[] = [
  {
    month: 1,
    title: "Reflexão",
    pillar: "R",
    mentor: CU,
    question: "Onde estou?",
    description:
      "Escuta ativa, diagnóstico de trajetória, forças, gaps, autoconsciência (DISC) e clareza de momento.",
    deliverable: {
      title: "Mapa de Clareza RISE",
      description: "Sua leitura de momento: trajetória, forças, gaps e o que precisa mudar.",
    },
    lessons: [
      {
        title: "Onboarding RISE",
        kind: "encontro",
        format: "Coletivo",
        mentor: ALL,
        duration: 90,
        description:
          "Boas vindas à jornada, apresentação das mentoras, do método e dos combinados do grupo.",
        topics: [
          "Abertura da jornada",
          "Metodologia, expectativas e objetivos",
          "Presença das 4 mentoras",
        ],
      },
      {
        title: "Mapa de Esclarecimento",
        kind: "encontro",
        format: "1:1",
        mentor: CU,
        duration: 60,
        description:
          "Sessão individual de escuta ativa para mapear trajetória, momento e dilemas atuais.",
        topics: [
          "Trajetória",
          "Momento atual",
          "Forças e gaps",
          "Ambição",
          "Dores e riscos invisíveis",
          "Próximo nível desejado",
        ],
      },
      {
        title: "Consciência & Leitura de Ambiente",
        kind: "aula",
        mentor: CU,
        duration: 38,
        description:
          "Autoconsciência, padrões de comportamento e leitura de contexto para decisões mais claras.",
        topics: ["Autoconsciência", "Comportamento", "Padrões", "Leitura de contexto"],
      },
      {
        title: "Forward Reflection",
        kind: "encontro",
        format: "Coletivo",
        mentor: CU,
        duration: 90,
        description: "Encontro coletivo para transformar reflexão em perspectiva de futuro.",
        topics: [
          "Reflexão sobre situações reais",
          "Troca entre mentorados",
          "Provocações e ampliação de visão",
        ],
      },
      {
        title: "Consolidação",
        kind: "encontro",
        format: "1:1",
        mentor: CU,
        duration: 60,
        description:
          "Fechamento do mês: consolidar aprendizados e preparar o Mapa de Clareza RISE.",
        topics: [
          "Fechamento do diagnóstico",
          "Priorização dos principais gaps",
          "Definição dos focos de desenvolvimento",
          "Narrativa Profissional",
        ],
      },
    ],
  },
  {
    month: 2,
    title: "Identidade + Segurança",
    pillar: "I · S",
    mentor: `${GR} · ${LM}`,
    question: "Quem sou e como amplio minha capacidade?",
    description:
      "Semana 1: posicionamento executivo e marca pessoal. Semanas 2 a 4: IA aplicada à rotina com critério e autonomia.",
    deliverable: {
      title: "Mapa de Identidade & Posicionamento + Plano Individual de Aplicação de IA",
      description: "Mapa de Identidade & Posicionamento e Plano Individual de Aplicação de IA.",
    },
    lessons: [
      {
        title: "Self Brand & Posicionamento",
        kind: "encontro",
        format: "Coletivo",
        mentor: GR,
        duration: 90,
        description:
          "Transforme competência em identidade, reconheça diferenciais e construa uma percepção de valor coerente.",
        topics: [
          "Identidade profissional",
          "Diferenciais",
          "Reputação",
          "Percepção de valor",
          "Posicionamento",
        ],
      },
      {
        title: "Identity Session",
        kind: "encontro",
        format: "1:1",
        mentor: GR,
        duration: 60,
        description: "Diagnóstico 360 da sua presença: LinkedIn, Instagram, TikTok e WhatsApp.",
        topics: [
          "Diagnóstico de identidade",
          "Percepção atual × desejada",
          "360 LinkedIn, IG, WhatsApp e TikTok",
        ],
      },
      {
        title: "O Novo Profissional | Aula 1: a era da IA",
        kind: "encontro",
        format: "Coletivo",
        mentor: LM,
        duration: 60,
        description:
          "Quais inteligências existem, o limite de cada uma e como se posicionar numa era digital.",
        topics: [
          "Transformação do trabalho",
          "Inteligências disponíveis e seus limites",
          "Competências humanas",
          "Adaptabilidade",
        ],
      },
      {
        title: "O Novo Profissional | Aula 2: ChatGPT",
        kind: "encontro",
        format: "Coletivo",
        mentor: LM,
        duration: 90,
        description:
          "O que o ChatGPT faz, como e quando usar no trabalho, o que nunca colocar nele e como ganhar produtividade.",
        topics: [
          "Funções do ChatGPT",
          "Como e quando usar",
          "O que não colocar na ferramenta",
          "Produtividade",
        ],
      },
      {
        title: "O Novo Profissional | Aula 3: Claude",
        kind: "encontro",
        format: "Coletivo",
        mentor: LM,
        duration: 90,
        description:
          "O que o Claude faz, como e quando usar no trabalho, o que nunca colocar nele e como ganhar produtividade.",
        topics: [
          "Funções do Claude",
          "Como e quando usar",
          "O que não colocar na ferramenta",
          "Produtividade",
        ],
      },
      {
        title: "O Novo Profissional | Aula 4: Copilot",
        kind: "encontro",
        format: "Coletivo",
        mentor: LM,
        duration: 90,
        description:
          "O que o Copilot faz, como e quando usar no trabalho, o que nunca colocar nele e como ganhar produtividade.",
        topics: [
          "Funções do Copilot",
          "Como e quando usar",
          "O que não colocar na ferramenta",
          "Produtividade",
        ],
      },
      {
        title: "IA na Prática",
        kind: "encontro",
        format: "Coletivo",
        mentor: LM,
        duration: 60,
        description:
          "Projeto prático ao vivo: cada participante usa a IA na hora para montar uma planilha, um dashboard ou uma automação.",
        topics: [
          "Aplicações reais",
          "Casos do dia a dia",
          "Produtividade",
          "Identificação de oportunidades",
        ],
      },
      {
        title: "AI & Productivity Session",
        kind: "encontro",
        format: "1:1",
        mentor: LM,
        duration: 90,
        description: "Sessão individual para montar o seu plano de aplicação de IA na rotina.",
        topics: [
          "Diagnóstico individual",
          "Aplicação de IA à rotina",
          "Ferramentas",
          "Experimentação",
          "Ganho de produtividade",
        ],
      },
    ],
  },
  {
    month: 3,
    title: "Direção",
    pillar: "E",
    mentor: CM,
    question: "Para onde vou?",
    description: "Tomada de decisão, escolhas, riscos e o custo da não decisão.",
    deliverable: {
      title: "Mapa de Direção",
      description: "As escolhas que definem o seu próximo movimento.",
    },
    lessons: [
      {
        title: "Tomada de Decisão Profissional",
        kind: "aula",
        mentor: CM,
        duration: 44,
        description: "Escolhas, riscos, concessões e o custo da não decisão.",
        topics: ["Escolhas", "Riscos", "Trade-offs", "Custo da não decisão"],
      },
      {
        title: "RISE Decision Room",
        kind: "encontro",
        format: "Coletivo",
        mentor: ALL,
        duration: 90,
        description: "Dilemas reais com a perspectiva das quatro mentoras.",
        topics: ["Dilemas reais", "Provocações", "Diferentes perspectivas", "Tomada de decisão"],
      },
      {
        title: "1:1 Direção",
        kind: "encontro",
        format: "1:1",
        mentor: CM,
        duration: 60,
        description: "Sessão individual para definir a direção dos próximos meses.",
        topics: [
          "Próximo movimento",
          "Ambição",
          "Competências necessárias",
          "Posicionamento para o próximo nível",
          "Prioridades",
        ],
      },
    ],
  },
  {
    month: 4,
    title: "Execução",
    pillar: "E",
    mentor: CM,
    question: "O que vou fazer?",
    description: "Liderança, competências do próximo nível e o início do método RISE 90.",
    deliverable: {
      title: "RISE 90 START",
      description: "Seu plano de 90 dias com metas e indicadores.",
    },
    lessons: [
      {
        title: "Competências do Próximo Nível",
        kind: "aula",
        mentor: CM,
        duration: 36,
        description: "Comportamentos, liderança e capacidades para sustentar o próximo nível.",
        topics: [
          "Objetivo de 90 dias",
          "Prioridades",
          "Competências",
          "Comportamentos",
          "Ações",
          "Indicadores",
          "Riscos",
        ],
      },
      {
        title: "RISE 90 START",
        kind: "encontro",
        format: "1:1",
        mentor: CM,
        duration: 60,
        description: "Construção do seu plano RISE 90.",
        topics: ["Metas", "Indicadores", "Rotina de execução"],
      },
      {
        title: "Next Level Lab",
        kind: "encontro",
        format: "Coletivo",
        mentor: CM,
        duration: 90,
        description: "Laboratório coletivo de liderança e execução.",
        topics: ["Casos reais", "Liderança", "Posicionamento", "Influência", "Execução"],
      },
    ],
  },
  {
    month: 5,
    title: "Consistência",
    pillar: "E",
    mentor: CM,
    question: "Estou evoluindo de verdade?",
    description: "Accountability, ajustes de rota e evidências de evolução.",
    deliverable: {
      title: "RISE 90 ajustado + evidências",
      description: "Plano revisado e as evidências do que já mudou.",
    },
    lessons: [
      {
        title: "Consistência & Accountability",
        kind: "aula",
        mentor: CM,
        duration: 35,
        description: "Como manter o ritmo e medir a evolução real.",
        topics: ["Sustentar mudanças", "Disciplina", "Hábitos", "Responsabilidade pela evolução"],
      },
      {
        title: "RISE 90 CHECKPOINT",
        kind: "encontro",
        format: "1:1",
        mentor: CM,
        duration: 60,
        description: "Revisão do plano RISE 90 e ajustes.",
        topics: ["Plano", "Execução", "Evidências", "Desvios", "Ajustes"],
      },
      {
        title: "Next Level Lab, Consistência",
        kind: "encontro",
        format: "Coletivo",
        mentor: CM,
        duration: 90,
        description: "Encontro coletivo de troca sobre consistência.",
        topics: [
          "Desafios reais",
          "Liderança",
          "Conversas difíceis",
          "Posicionamento",
          "Accountability",
        ],
      },
    ],
  },
  {
    month: 6,
    title: "Sustentação",
    pillar: "E",
    mentor: CM,
    question: "Como sustento o próximo nível?",
    description: "Sustentabilidade da evolução, revisão final e plano de continuidade.",
    deliverable: {
      title: "RISE 90 Review + Plano de Continuidade",
      description: "Balanço da jornada e os próximos passos.",
    },
    lessons: [
      {
        title: "Sustentar a Evolução",
        kind: "aula",
        mentor: CM,
        duration: 38,
        description: "Como sustentar o próximo nível depois da mentoria.",
        topics: [
          "Performance",
          "Energia",
          "Equilíbrio",
          "Propósito",
          "Qualidade de vida",
          "Sustentabilidade profissional",
        ],
      },
      {
        title: "RISE Board",
        kind: "encontro",
        format: "Coletivo",
        mentor: ALL,
        duration: 90,
        description: "Apresentação da evolução para o grupo.",
        topics: ["Onde eu estava", "O que descobri", "O que mudei", "O que estou construindo"],
      },
      {
        title: "RISE 90 REVIEW",
        kind: "encontro",
        format: "1:1",
        mentor: CU,
        duration: 60,
        description: "Revisão final do plano RISE 90.",
        topics: ["Resultados", "Aprendizados", "Próximos movimentos", "START → NOW → NEXT"],
      },
      {
        title: "RISE Closing",
        kind: "encontro",
        format: "Coletivo",
        mentor: ALL,
        duration: 90,
        description: "Encerramento da jornada com as quatro mentoras.",
        topics: ["Integração da jornada", "Reconhecimento da evolução", "Próximo ciclo"],
      },
    ],
  },
];
