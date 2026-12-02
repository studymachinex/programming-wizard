"""Roda o seu `benchmark` com um conjunto pequeno de problemas de treino e imprime um resumo.

Uso (pela raiz do projeto): npm run lab -- benchmark-quantizacao --rodar experimentar.py
Precisa das duas quantizações baixadas (veja o README). Os problemas aqui são só 6, para ser rápido; o avaliador usa
outros 30. O resumo é só um painel: quem confere o relatório de verdade é o avaliador.
"""

from pwlab import OllamaModel
from solucao import benchmark

TREINO = [
    {"id": "x1", "pergunta": "Uma caixa tem 9 lápis. Quantos lápis há em 8 caixas?", "referencia": 72},
    {"id": "x2", "pergunta": "Lia tinha R$ 150 e gastou R$ 64. Quantos reais sobraram?", "referencia": 86},
    {"id": "x3", "pergunta": "Um ônibus anda 50 km por hora. Quantos km percorre em 3 horas?", "referencia": 150},
    {"id": "x4", "pergunta": "Um produto de R$ 200 tem 15% de desconto. Quantos reais custa depois do desconto?", "referencia": 170},
    {"id": "x5", "pergunta": "Cinco amigos dividem R$ 345 igualmente. Quantos reais paga cada um?", "referencia": 69},
    {"id": "x6", "pergunta": "Uma turma tem 30 alunos e 40% faltaram. Quantos alunos vieram?", "referencia": 18},
]
TAREFA = {
    "prompt_velocidade": "Explique em um parágrafo, para uma pessoa de tecnologia, o que é quantização de um modelo de linguagem.",
    "num_predict": 128, "aquecimento": 1, "rodadas": 5, "casos": TREINO,
}
NOMES = ("qwen3.5:4b-q4_K_M", "qwen3.5:4b-q8_0")

modelos = {n: OllamaModel(n, timeout=300) for n in NOMES}
rel = benchmark(modelos, TAREFA)
for nome, v in rel["variantes"].items():
    vel, q = v["velocidade"], v["qualidade"]
    print(f"{nome}: tokens/s mediana {vel['tokens_por_s']['mediana']:.1f} IC {vel['tokens_por_s']['ic95'][0]:.1f}-{vel['tokens_por_s']['ic95'][1]:.1f} | "
          f"TTFT mediana {vel['ttft_s']['mediana']:.2f}s | acertos {q['acertos']}/{q['n']}")
print(f"\ncomparação: {rel['comparacao']}")
print(f"conclusão: {rel['conclusao']['texto']}")
