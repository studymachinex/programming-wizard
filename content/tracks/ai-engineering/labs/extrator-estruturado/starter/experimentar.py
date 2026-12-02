"""Roda `extrair_pedido` em alguns e-mails com o modelo real e mostra tokens e tempo por chamada.

Uso (pela raiz do projeto): npm run lab -- extrator-estruturado --rodar experimentar.py
"""

from pwlab import OllamaModel
from solucao import extrair_pedido

EMAILS = [
    "Oi! Aqui é o Tiago Reis. Quero 3 camisetas pretas M e 1 boné. CEP 01001-000.",
    "Cancelem o PED-1234 por favor. Nina",
    "Vocês aceitam pagamento por Pix?",
]

modelo = OllamaModel()
print(f"modelo: {modelo.model}\n")
for email in EMAILS:
    try:
        print(extrair_pedido(modelo, email).model_dump_json(indent=2))
    except Exception as e:
        print(f"falhou: {type(e).__name__}: {e}")
    est = modelo.ultima
    if est:
        print(f"  ({est.prompt_tokens} tokens de prompt, {est.completion_tokens} de saída, "
              f"{est.tokens_por_s:.1f} tokens/s, TTFT {est.ttft_s:.2f}s)\n")
