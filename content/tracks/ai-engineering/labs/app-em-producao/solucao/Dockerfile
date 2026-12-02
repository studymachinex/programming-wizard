# Imagem da API: só os arquivos do laboratório, sem segredo e sem root.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

# Usuário sem privilégio e a pasta onde o trace é gravado (um volume nomeado herda o dono desta pasta).
RUN useradd --system --uid 10001 --no-create-home app \
    && mkdir /traces \
    && chown app /traces

WORKDIR /app
COPY solucao.py apoio.py ./
COPY dados ./dados

USER app
EXPOSE 8000

# Forma de lista: o Python é o processo 1 e recebe o SIGTERM do `docker stop` (com `sh -c` ele nunca o veria).
CMD ["python", "solucao.py"]
