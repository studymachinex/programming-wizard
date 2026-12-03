"""A tarefa do laboratório: triagem de chamados de TI numa taxonomia interna fictícia.

Este arquivo está PRONTO (não precisa mexer): taxonomia, regras, gerador dos dados, prompts e funções de apoio.
O gerador é determinístico: a mesma semente produz sempre os mesmos chamados. Todos os textos, nomes de sistema e
cidades são inventados.

A saída esperada do modelo é uma linha só:

    CODIGO | PRIORIDADE | FILA        por exemplo   RED-01 | P2 | N2

As regras (usadas pelo gerador para rotular e descritas no prompt do modelo base) estão em `PROMPT_BASE`.
"""

from __future__ import annotations

import hashlib
import random
import re
import unicodedata
from typing import Any

# ----------------------------------------------------------------------------------------- taxonomia e regras
CODIGOS = {
    "ACE-01": "senha esquecida (a pessoa NÃO lembra a senha)",
    "ACE-02": "conta bloqueada (a pessoa lembra a senha, mas o sistema bloqueou o acesso)",
    "ACE-03": "pedido de permissão ou de acesso novo (solicitação)",
    "RED-01": "VPN",
    "RED-02": "Wi-Fi",
    "RED-03": "internet lenta ou sem conexão fora do Wi-Fi (rede cabeada, ponto de rede)",
    "EQP-01": "computador que não liga, trava ou reinicia",
    "EQP-02": "impressora",
    "EQP-03": "periférico (mouse, teclado, monitor, headset, webcam)",
    "SFT-01": "pedido de instalação de programa (solicitação)",
    "SFT-02": "licença expirada ou programa pedindo ativação",
    "SFT-03": "erro em sistema da empresa",
    "SEG-01": "e-mail ou mensagem suspeita (phishing)",
    "SEG-02": "equipamento perdido ou roubado",
    "SEG-03": "atividade estranha na conta (acesso que a pessoa não fez)",
}
SOLICITACOES = {"ACE-03", "SFT-01"}
ORDEM_GRUPOS = ["SEG", "ACE", "RED", "SFT", "EQP"]  # desempate quando o chamado traz dois problemas
ESCOPOS = ["individual", "equipe", "unidade"]
BLOQUEIOS = ["total", "parcial", "nenhum"]
PRIORIDADE_BASE = {
    ("individual", "total"): 3, ("individual", "parcial"): 4, ("individual", "nenhum"): 4,
    ("equipe", "total"): 2, ("equipe", "parcial"): 3, ("equipe", "nenhum"): 4,
    ("unidade", "total"): 1, ("unidade", "parcial"): 2, ("unidade", "nenhum"): 3,
}
REGIAO = {
    "Curitiba": "SUL", "Joinville": "SUL", "Recife": "NE", "Natal": "NE",
    "São Paulo": "SP", "Campinas": "SP", "home office": "SP",
}
CIDADES = ["Curitiba", "Joinville", "Recife", "Natal", "São Paulo", "Campinas"]
SETORES = ["financeiro", "RH", "logística", "comercial", "jurídico", "almoxarifado", "marketing"]
SISTEMAS = ["sistema Sigma", "sistema Atlas", "Cadastro Único", "Portal do Colaborador", "sistema Meridiano"]
PROGRAMAS = ["Planilhex", "Vetorama", "Notaflow", "Datafácil"]


def codigo_vencedor(a: str, b: str | None = None) -> str:
    """Com dois problemas no chamado, vence o de grupo mais à esquerda em ORDEM_GRUPOS."""
    if b is None:
        return a
    return min((a, b), key=lambda c: ORDEM_GRUPOS.index(c[:3]))


def prioridade(codigo: str, escopo: str, bloqueio: str) -> int:
    if codigo in SOLICITACOES:
        return 4
    p = PRIORIDADE_BASE[(escopo, bloqueio)]
    if codigo.startswith("SEG"):
        p = max(1, p - 1)
    return p


def fila(codigo: str, prio: int, local: str) -> str:
    if prio == 1:
        return "PLANTAO"
    grupo = codigo[:3]
    if grupo == "SEG":
        return "SOC"
    regiao = REGIAO[local]
    if grupo == "EQP":
        return f"CAMPO-{regiao}"
    if prio == 2:
        return "N2"
    return f"N1-{regiao}"


def rotular(sub1: str, sub2: str | None, escopo: str, bloqueio: str, local: str) -> str:
    cod = codigo_vencedor(sub1, sub2)
    p = prioridade(cod, escopo, bloqueio)
    return f"{cod} | P{p} | {fila(cod, p, local)}"


# ----------------------------------------------------------------------------------------- frases
# Cada lista tem as frases "de treino" seguidas de 2 frases RESERVADAS ao conjunto de teste (HOLD = 2): o treino
# nunca vê essas redações.
HOLD = 2
SINTOMAS: dict[str, list[str]] = {
    "ACE-01": [
        "esqueci a minha senha de rede", "não lembro mais a senha do meu usuário",
        "preciso trocar a senha porque não me lembro qual era", "a senha que eu usava sumiu da minha cabeça",
        "esqueci a senha do Portal do Colaborador", "voltei de férias e não lembro a senha",
        "minha senha escapou da memória e não sei qual digitei da última vez",
        "caí na tela de login sem saber qual senha usar, simplesmente esqueci",
    ],
    "ACE-02": [
        "minha conta foi bloqueada depois de algumas tentativas, mas eu sei a senha",
        "o login diz que o usuário está bloqueado; a senha eu sei de cor",
        "errei a digitação três vezes e a conta travou", "aparece conta bloqueada quando entro, e a senha está certa",
        "bloquearam meu usuário sozinho depois de uma troca de senha",
        "conta travada por excesso de tentativas, lembro a senha direitinho",
        "o sistema me trancou para fora, e tenho certeza da senha",
        "usuário suspenso após tentativas erradas (a senha eu conheço)",
    ],
    "ACE-03": [
        "preciso de acesso à pasta compartilhada do {setor}", "peço liberação de permissão de leitura no relatório mensal",
        "gostaria de acesso ao {sistema} para o novo cargo", "solicito incluir meu usuário no grupo do {setor}",
        "preciso de permissão para aprovar pedidos no {sistema}", "pode liberar meu acesso à unidade de rede do {setor}?",
        "tenho um projeto novo e falta o meu nome na lista de quem acessa o {sistema}",
        "quero ser adicionado ao canal de dados do {setor}, preciso de permissão",
    ],
    "RED-01": [
        "a VPN não conecta", "a VPN cai a cada poucos minutos", "o cliente de VPN fica preso em conectando",
        "a VPN dá erro de autenticação mesmo com tudo certo", "não consigo entrar na VPN da empresa",
        "a conexão VPN abre e fecha sozinha", "o túnel da VPN morre logo depois de subir",
        "tento ligar a VPN e ela devolve timeout",
    ],
    "RED-02": [
        "o Wi-Fi do andar não aparece na lista", "o Wi-Fi conecta mas fica sem internet",
        "o notebook não encontra a rede sem fio da empresa", "o sinal do Wi-Fi some toda hora",
        "a rede Wi-Fi corporativa pede senha de novo e não entra", "o Wi-Fi está desconectando durante as reuniões",
        "a rede sem fio da sala de reunião nem aparece para mim", "estou ligado no wifi, mas as páginas não carregam",
    ],
    "RED-03": [
        "a internet está lentíssima", "o cabo de rede está plugado e não tem conexão",
        "as páginas demoram minutos para abrir pela rede do escritório", "a rede cabeada da minha mesa caiu",
        "download parando no meio, rede muito lenta", "o ponto de rede da baia está sem link",
        "tudo que é online arrasta aqui na mesa, nada carrega direito",
        "a tomada de rede da minha baia não dá sinal nenhum",
    ],
    "EQP-01": [
        "o notebook não liga", "o computador trava a cada minuto", "a máquina reiniciou sozinha e ficou em tela azul",
        "o desktop liga mas a tela fica preta", "o notebook esquenta muito e desliga", "o PC está lento e congela tudo",
        "apertei o botão de ligar e nada acontece no computador",
        "o laptop congela e precisa de reinício forçado toda hora",
    ],
    "EQP-02": [
        "a impressora do andar não imprime", "a impressora está atolando papel",
        "o toner da impressora acabou e saiu tudo em branco", "a impressora aparece offline",
        "a fila de impressão travou", "a impressora imprime manchado",
        "mandei imprimir e o papel sai com listras", "a multifuncional do corredor não responde",
    ],
    "EQP-03": [
        "o mouse parou de funcionar", "o teclado está com teclas que não respondem",
        "o monitor extra não dá imagem", "o headset está sem áudio", "a webcam não é reconhecida",
        "o monitor pisca o tempo todo", "o cursor do mouse some e volta",
        "a tela do segundo monitor ficou riscada e sem sinal",
    ],
    "SFT-01": [
        "preciso instalar o {programa} na minha máquina", "peço a instalação do {programa}",
        "pode instalar o {programa} para mim? preciso para um trabalho", "solicito o {programa} no notebook",
        "gostaria de ter o {programa} instalado", "falta o {programa} aqui, podem instalar?",
        "para o meu projeto novo eu precisaria do {programa} disponível no computador",
        "o {programa} não está na minha máquina e preciso dele, é um pedido de instalação",
    ],
    "SFT-02": [
        "o {programa} diz que a licença expirou", "o programa pede ativação toda vez que abro",
        "a licença do {programa} venceu ontem", "aparece aviso de produto não ativado",
        "o {programa} entrou em modo de avaliação e bloqueou recursos", "o meu {programa} pede chave de licença",
        "apareceu período de teste encerrado no {programa}", "o {programa} perdeu a ativação depois da atualização",
    ],
    "SFT-03": [
        "o {sistema} dá erro 500 ao salvar", "o {sistema} fecha sozinho ao abrir o relatório",
        "o {sistema} mostra valores diferentes dos que lancei", "tela branca ao abrir o {sistema}",
        "o {sistema} não deixa emitir a nota e mostra falha inesperada", "o {sistema} congela quando clico em enviar",
        "o {sistema} responde erro desconhecido toda vez que confirmo",
        "abro o {sistema} e fica rodando sem carregar nada",
    ],
    "SEG-01": [
        "recebi um e-mail pedindo para confirmar a senha num link estranho",
        "chegou uma mensagem dizendo que é o presidente e pedindo um pix",
        "um e-mail parecido com o do banco pediu os meus dados", "cliquei num link de um e-mail suspeito",
        "chegou um anexo zip de remetente desconhecido", "recebi um SMS pedindo código de acesso dizendo ser do TI",
        "veio um e-mail com cara de golpe pedindo atualização cadastral urgente",
        "abri um anexo de um remetente que não conheço e agora estou com receio",
    ],
    "SEG-02": [
        "perdi o notebook da empresa no aeroporto", "roubaram minha mochila com o notebook",
        "meu celular corporativo foi furtado", "deixei o notebook num táxi e não achei mais",
        "perdi o crachá e o pendrive da empresa", "o notebook sumiu do carro",
        "voltei para casa e o computador da empresa não estava mais na bolsa",
        "esqueci o equipamento num restaurante e não consegui recuperar",
    ],
    "SEG-03": [
        "apareceram acessos à minha conta que eu não fiz", "recebi alerta de login de outro país",
        "minha caixa de e-mail enviou mensagens que eu não escrevi", "mudaram a minha senha e não fui eu",
        "vejo arquivos movidos na minha pasta e não fui eu", "o sistema mostra um acesso meu às três da manhã",
        "chegou aviso de entrada na minha conta de um lugar onde nunca estive",
        "meu usuário aparece usando o {sistema} quando eu estava dormindo",
    ],
}
ESCOPO_FRASES = {
    "individual": [
        "só acontece comigo", "é só no meu equipamento", "ninguém mais reclamou, parece ser só eu",
        "pelo que vi é um problema só meu", "aqui na minha mesa apenas", "os colegas ao lado estão normais",
        "perguntei em volta e sou o único afetado", "até onde sei, apenas a minha conta sofre isso",
    ],
    "equipe": [
        "toda a equipe do {setor} está assim", "o meu time inteiro tem o mesmo problema",
        "somos cinco aqui no {setor} com isso", "o pessoal da minha mesa também está afetado",
        "metade do {setor} relatou o mesmo", "várias pessoas da minha área estão sem",
        "o grupo todo do {setor} comentou o mesmo agora de manhã", "meus colegas de equipe, uns seis, passam pelo mesmo",
    ],
    "unidade": [
        "a unidade inteira está afetada", "ninguém no prédio consegue", "todas as áreas do escritório estão assim",
        "a filial toda está parada nisso", "o andar todo, todos os setores", "a empresa toda aqui da cidade",
        "isso atinge geral, todo mundo do site", "da recepção à diretoria, ninguém escapa",
    ],
}
BLOQUEIO_FRASES = {
    "total": [
        "não consigo trabalhar", "estou completamente parado", "não dá para fazer nada enquanto isso",
        "travou toda a minha rotina", "é impossível seguir com as tarefas", "estou impedido de trabalhar",
        "nada do meu dia anda enquanto isso não resolver", "não tenho como tocar o trabalho assim",
    ],
    "parcial": [
        "dá para ir contornando por outro caminho", "consigo trabalhar só em parte", "estou improvisando pelo celular",
        "funciona só de vez em quando", "o impacto é parcial, ainda faço algumas tarefas",
        "atrapalha, mas não me para", "vou levando com uma gambiarra enquanto isso", "metade das tarefas ainda sai",
    ],
    "nenhum": [
        "não tem pressa", "só estou avisando", "incomoda mas não atrapalha o trabalho",
        "pode ser resolvido quando der", "não afeta o que eu preciso entregar", "sem urgência nenhuma",
        "fica registrado, nada que impeça o meu dia", "pode entrar na fila normal, sem impacto",
    ],
}
LOCAL_FRASES = [
    "estou em {local}", "aqui em {local}", "na filial de {local}", "no escritório de {local}",
    "moro em {local} e atendo pelo escritório local", "sou da unidade de {local}",
]
HOME_FRASES = [
    "estou em home office", "trabalhando de casa hoje", "estou remoto, de casa", "hoje é dia de home office",
    "estou trabalhando de casa nesta semana", "fico em home office às quartas",
]
ABERTURAS = ["", "Bom dia,", "Boa tarde,", "Olá, time de TI,", "Oi pessoal,", "Chamado:", "Equipe de suporte,",
             "Pessoal,", "Preciso de ajuda:", "Por favor,", "Prezados do suporte, tudo bem?", "Fala, TI!", "Segue um relato:"]
FECHAMENTOS = ["", "Obrigado.", "Obrigada desde já.", "Fico no aguardo.", "Abraço.", "Valeu!", "Aguardo retorno.",
               "Agradeço a atenção.", "Qualquer coisa me chame no ramal.", "Muito grato pela ajuda.", "Fico à disposição para testes."]
# As 2 últimas aberturas e as 3 últimas despedidas só aparecem no teste.
HOLD_ABERTURAS, HOLD_FECHAMENTOS = 3, 3
# Frases de escopo/bloqueio/local: as 2 últimas de cada lista são reservadas.


def _h(*partes: Any) -> int:
    return int(hashlib.sha256("|".join(map(str, partes)).encode()).hexdigest(), 16)


def combinacao_reservada(sub1: str, sub2: str | None, escopo: str, bloqueio: str) -> bool:
    """25% das combinações (problema, escopo, bloqueio) nunca aparecem no treino: só no teste."""
    par = "+".join(sorted([sub1] + ([sub2] if sub2 else [])))
    return _h("combinacao", par, escopo, bloqueio) % 4 == 0


# ----------------------------------------------------------------------------------------- gerador
def _frase(rng: random.Random, lista: list[str], teste: bool) -> str:
    treino, reservadas = lista[:-HOLD], lista[-HOLD:]
    return rng.choice(reservadas) if teste and rng.random() < 0.3 else rng.choice(treino)


def _sem_acento(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", t) if unicodedata.category(c) != "Mn")


def _ruido(rng: random.Random, texto: str) -> str:
    t = texto
    if rng.random() < 0.6:
        t = t.lower()
    if rng.random() < 0.5:
        t = _sem_acento(t)
    for a, b in (("você", "vc"), ("não", "nao"), ("porque", "pq"), ("também", "tb")):
        if rng.random() < 0.4:
            t = t.replace(a, b)
    return t


def _cap(t: str) -> str:
    return t[:1].upper() + t[1:]


def chamado(rng: random.Random, tipo: str, teste: bool) -> dict[str, Any]:
    """Um chamado. `tipo`: incidente, dois_problemas, solicitacao ou seguranca. No teste usa também as
    redações reservadas e prefere as combinações reservadas."""
    incidentes = [c for c in CODIGOS if c not in SOLICITACOES and not c.startswith("SEG")]
    seguranca = [c for c in CODIGOS if c.startswith("SEG")]
    while True:
        if tipo == "incidente":
            s1, s2 = rng.choice(incidentes), None
        elif tipo == "solicitacao":
            s1, s2 = rng.choice(sorted(SOLICITACOES)), None
        elif tipo == "seguranca":
            s1, s2 = rng.choice(seguranca), None
        else:
            s1, s2 = rng.sample(incidentes + seguranca, 2)
            while s1[:3] == s2[:3]:
                s1, s2 = rng.sample(incidentes + seguranca, 2)
        escopo, bloqueio = rng.choice(ESCOPOS), rng.choice(BLOQUEIOS)
        reservada = combinacao_reservada(s1, s2, escopo, bloqueio)
        if (not teste and not reservada) or (teste and (reservada or rng.random() > 0.75)):
            break
    home = rng.random() < 0.18 and escopo != "unidade"
    local = "home office" if home else rng.choice(CIDADES)
    ctx = {"setor": rng.choice(SETORES), "sistema": rng.choice(SISTEMAS), "programa": rng.choice(PROGRAMAS), "local": local}
    sintomas = [_frase(rng, SINTOMAS[s], teste).format(**ctx) for s in ([s1] + ([s2] if s2 else []))]
    rng.shuffle(sintomas)
    partes = [sintomas[0] if len(sintomas) == 1 else f"{sintomas[0]} e também {sintomas[1]}"]
    partes.append(_frase(rng, ESCOPO_FRASES[escopo], teste).format(**ctx))
    partes.append(_frase(rng, BLOQUEIO_FRASES[bloqueio], teste))
    partes.append((rng.choice(HOME_FRASES) if home else _frase(rng, LOCAL_FRASES, False)).format(**ctx))
    rng.shuffle(partes)
    abertura = rng.choice(ABERTURAS if teste else ABERTURAS[:-HOLD_ABERTURAS])
    fecho = rng.choice(FECHAMENTOS if teste else FECHAMENTOS[:-HOLD_FECHAMENTOS])
    corpo = " ".join(_cap(p) + "." for p in partes)
    texto = " ".join(x for x in (abertura, corpo, fecho) if x)
    if rng.random() < 0.15:
        texto = _ruido(rng, texto)
    return {"texto": texto, "rotulo": rotular(s1, s2, escopo, bloqueio, local), "tipo": tipo,
            "latente": {"sub1": s1, "sub2": s2, "escopo": escopo, "bloqueio": bloqueio, "local": local}}


def variante(rng: random.Random, texto: str) -> str:
    """Quase cópia do mesmo chamado: saudação, despedida, caixa ou pontuação diferentes."""
    t = texto
    escolha = rng.choice(["saudacao", "despedida", "caixa", "ambos", "pontuacao"])
    if escolha in ("saudacao", "ambos"):
        t = rng.choice(["Olá, ", "Bom dia! ", "Oi, ", "Por favor: "]) + t
    if escolha in ("despedida", "ambos"):
        t = t + rng.choice([" Obrigado.", " Valeu!", " Aguardo."])
    if escolha == "caixa":
        t = t.lower()
    if escolha == "pontuacao":
        t = t.replace(". ", "; ", 1).replace(".", "")
    return t


PESOS_TIPO = [("incidente", 0.45), ("dois_problemas", 0.20), ("solicitacao", 0.12), ("seguranca", 0.23)]


def gerar_pool(semente: int = 7, n: int = 1500, frac_variantes: float = 0.25) -> list[dict[str, str]]:
    """Os exemplos para treinar: `n` chamados distintos mais quase cópias de alguns deles (`frac_variantes`).
    Sem as redações e as combinações reservadas ao teste. Cada item tem `id`, `texto` e `rotulo`; a ordem é
    embaralhada, e as quase cópias NÃO são marcadas: achá-las é parte do trabalho de `dividir`."""
    rng = random.Random(semente)
    tipos = [t for t, _ in PESOS_TIPO]
    pesos = [p for _, p in PESOS_TIPO]
    base = [chamado(rng, rng.choices(tipos, pesos)[0], False) for _ in range(n)]
    itens = [{"texto": c["texto"], "rotulo": c["rotulo"]} for c in base]
    for c in rng.sample(base, int(n * frac_variantes)):
        itens.append({"texto": variante(rng, c["texto"]), "rotulo": c["rotulo"]})
    rng.shuffle(itens)
    return [{"id": f"c{i:04d}", **x} for i, x in enumerate(itens)]


def gerar_teste(semente: int = 20261202, n: int = 120) -> list[dict[str, Any]]:
    """O conjunto de teste do laboratório (casos.jsonl): redações e combinações que o treino não tem."""
    rng = random.Random(semente)
    cotas = [("incidente", 56), ("dois_problemas", 28), ("solicitacao", 16), ("seguranca", 20)]
    assert sum(q for _, q in cotas) == n
    saida: list[dict[str, Any]] = []
    for tipo, q in cotas:
        for _ in range(q):
            saida.append(chamado(rng, tipo, True))
    rng.shuffle(saida)
    return [{"id": f"t{i:03d}", **c} for i, c in enumerate(saida, 1)]


# ----------------------------------------------------------------------------------------- prompts
def _exemplo(texto: str, *args: Any) -> tuple[str, str]:
    return texto, rotular(*args)


EXEMPLOS_BASE = [
    _exemplo("Bom dia. A VPN não conecta e estou completamente parado. Só acontece comigo. Estou em Recife.",
             "RED-01", None, "individual", "total", "Recife"),
    _exemplo("A impressora está atolando papel. A unidade inteira está afetada, mas atrapalha, não me para. Aqui em Natal.",
             "EQP-02", None, "unidade", "parcial", "Natal"),
    _exemplo("Preciso do Notaflow instalado. Sem urgência nenhuma. Toda a equipe do RH está assim. Estou em home office.",
             "SFT-01", None, "equipe", "nenhum", "home office"),
    _exemplo("Esqueci a minha senha de rede e também o Wi-Fi do andar não aparece. Não consigo trabalhar. Na filial de Joinville. Só comigo.",
             "ACE-01", "RED-02", "individual", "total", "Joinville"),
]

PROMPT_BASE = """Você faz a triagem de chamados de TI de uma empresa e responde SEMPRE com uma única linha, no formato
CODIGO | PRIORIDADE | FILA
sem explicação e sem nenhum outro texto.

1) CODIGO (escolha um):
""" + "\n".join(f"- {c}: {d}" for c, d in CODIGOS.items()) + """
Se o chamado relatar DOIS problemas, vale o código do grupo que vem primeiro nesta ordem: SEG, ACE, RED, SFT, EQP.

2) PRIORIDADE (P1 é a mais alta). Julgue o ESCOPO (quem é afetado) e o BLOQUEIO (o quanto impede o trabalho):
- escopo individual (só a pessoa), equipe (um time ou setor) ou unidade (a filial ou o prédio inteiro);
- bloqueio total (não consegue trabalhar), parcial (consegue contornar ou trabalhar em parte) ou nenhum (sem impacto).
Tabela, escopo/bloqueio -> prioridade:
- individual: total P3, parcial P4, nenhum P4
- equipe: total P2, parcial P3, nenhum P4
- unidade: total P1, parcial P2, nenhum P3
Exceções, nesta ordem: solicitações (ACE-03 e SFT-01) são sempre P4; códigos SEG sobem um nível (P3 vira P2, P2 vira P1; P1 continua P1).

3) FILA:
- prioridade P1: PLANTAO, para qualquer código;
- códigos SEG: SOC;
- códigos EQP: CAMPO-<região>;
- os demais, P2: N2; P3 ou P4: N1-<região>.
Região pela localidade: Curitiba e Joinville = SUL; Recife e Natal = NE; São Paulo, Campinas e home office = SP.
Aplique a regra de cima para baixo e pare na primeira que servir.

Exemplos:
""" + "\n".join(f"Chamado: {t}\n{r}" for t, r in EXEMPLOS_BASE)

PROMPT_CURTO = "Faça a triagem do chamado de TI. Responda só com: CODIGO | PRIORIDADE | FILA."
PROMPT_UMA_LINHA = "Classifique o chamado de TI no formato CODIGO | PRIORIDADE | FILA."

PADRAO_ROTULO = re.compile(r"\b([A-Z]{3}-\d{2})\s*\|\s*(P[1-4])\s*\|\s*([A-Z0-9-]+)\b")
PADRAO_ESTRITO = re.compile(r"^[A-Z]{3}-\d{2} \| P[1-4] \| [A-Z0-9]+(?:-[A-Z]+)?$")


def mensagens_base(texto: str) -> list[dict[str, str]]:
    """O prompt BOM do modelo base: regras completas e exemplos como turnos de conversa."""
    msgs = [{"role": "system", "content": PROMPT_BASE}]
    for t, r in EXEMPLOS_BASE:
        msgs += [{"role": "user", "content": t}, {"role": "assistant", "content": r}]
    msgs.append({"role": "user", "content": texto})
    return msgs


def mensagens_ajustado(texto: str) -> list[dict[str, str]]:
    """O prompt do modelo ajustado: curto, igual ao do treino."""
    return [{"role": "system", "content": PROMPT_CURTO}, {"role": "user", "content": texto}]


def extrair_rotulo(saida: str) -> str | None:
    """Acha `CODIGO | Pn | FILA` no texto (tolerante com texto em volta: não castiga o base pela forma)."""
    m = PADRAO_ROTULO.search(saida or "")
    return f"{m.group(1)} | {m.group(2)} | {m.group(3)}" if m else None


def formato_estrito(saida: str) -> bool:
    return bool(PADRAO_ESTRITO.match((saida or "").strip()))


def campos(rotulo: str | None) -> tuple[str, str, str] | None:
    if not rotulo:
        return None
    partes = [p.strip() for p in rotulo.split("|")]
    return (partes[0], partes[1], partes[2]) if len(partes) == 3 else None


# ----------------------------------------------------------------------------------------- texto
def normalizar(texto: str) -> str:
    t = unicodedata.normalize("NFD", texto.lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", t)).strip()


def shingles(texto: str, k: int = 3) -> set[tuple[str, ...]]:
    p = normalizar(texto).split()
    return {tuple(p[i:i + k]) for i in range(max(1, len(p) - k + 1))}


def jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a | b else 0.0


def ler_jsonl(caminho: Any) -> list[dict[str, Any]]:
    import json
    from pathlib import Path
    return [json.loads(l) for l in Path(caminho).read_text(encoding="utf-8").splitlines() if l.strip()]


def escrever_jsonl(caminho: Any, itens: list[dict[str, Any]]) -> None:
    import json
    from pathlib import Path
    Path(caminho).parent.mkdir(parents=True, exist_ok=True)
    Path(caminho).write_text("".join(json.dumps(i, ensure_ascii=False) + "\n" for i in itens), encoding="utf-8")


# ----------------------------------------------------------------------------------------- perguntas gerais
# Sinal de regressão grosseira: o modelo ajustado ainda responde o que não tem a ver com a tarefa? São poucas
# (12) e fáceis, então só denunciam um estrago grande. Perguntas SEM o prompt da tarefa.
PERGUNTAS_GERAIS: list[tuple[str, list[str]]] = [
    ("Qual é a capital da França? Responda em uma frase curta.", ["paris"]),
    ("Quanto é 15 + 27?", ["42"]),
    ("Escreva a palavra casa de trás para frente.", ["asac"]),
    ("Qual é o plural de pão?", ["pães", "paes"]),
    ("Qual é o maior planeta do Sistema Solar?", ["júpiter", "jupiter"]),
    ("Traduza para o português: good morning.", ["bom dia"]),
    ("Quantos dias tem uma semana?", ["7", "sete"]),
    ("Qual é o antônimo de quente?", ["frio"]),
    ("Quantas letras tem a palavra banana?", ["6", "seis"]),
    ("Quem escreveu o romance Dom Casmurro?", ["machado"]),
    ("A que temperatura, em graus Celsius, a água ferve ao nível do mar?", ["100", "cem"]),
    ("Qual é a cor da bandeira do Brasil que ocupa o centro, dentro do losango?", ["azul"]),
]


def acerta_geral(saida: str, aceitas: list[str]) -> bool:
    texto = normalizar(saida)
    return any(normalizar(a) in texto.split() or (len(normalizar(a)) > 2 and normalizar(a) in texto) for a in aceitas)
