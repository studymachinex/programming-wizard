# Build Your Own HTTP Server — Java

Este é o starter repo de referência para o desafio
[Build Your Own HTTP Server](https://example.com)
do desafios.

- **Ponto de entrada:** `src/main/java/Main.java`
- **Guia dos stages:** [`../../../docs/desafios/http-server.md`](../../../docs/desafios/http-server.md)
- **Roadmap geral:** [`../../../docs/desafios/ROADMAP.md`](../../../docs/desafios/ROADMAP.md)

## Rodar localmente

```bash
mvn -q -B package
java -jar target/http-server.jar --directory C:\tmp\data
```

Ou use os scripts:

```bash
./your_program.sh          # Unix
your_program.cmd           # Windows
```

## Estrutura no estilo desafios

```text
desafios.yml           # configuração da linguagem
.desafios/compile.sh   # como compilar no runner
.desafios/run.sh       # como executar no runner
your_program.sh            # atalho local (Unix)
your_program.cmd           # atalho local (Windows)
```

O servidor escuta na porta **4221** e aceita `--directory <pasta>` para os
stages de arquivos. A implementação cobre os 14 stages; detalhes de cada um
estão no guia linkado acima.
