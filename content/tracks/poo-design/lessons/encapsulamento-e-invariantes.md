> **Em uma frase:** projetar uma classe com estado é escolher uma API mínima, uma representação interna pelo custo das operações e um invariante que nenhum método, em nenhuma ordem de chamadas, consegue quebrar.

## O problema

Numa rodada de machine coding, pedem "uma fila de eventos com capacidade fixa" ou "um registro de sessões que expiram". O código que funciona no exemplo do enunciado é fácil. O que separa uma boa resposta é o que acontece na quinta chamada seguida de `offer` em uma fila cheia, ou na renovação de uma sessão no milissegundo exato em que ela vence.

Esses bugs têm a mesma origem: o estado interno tem uma regra que só existe na cabeça de quem escreveu a classe. Um campo é atualizado e o outro não, uma borda é tratada em um método e esquecida em outro. A solução é tornar a regra explícita, protegê-la com encapsulamento e verificá-la com testes.

## Como funciona

Três decisões, nesta ordem:

| Decisão | Pergunta |
|---|---|
| API | Qual o menor conjunto de métodos que resolve o caso de uso? |
| Representação | Qual estrutura deixa as operações mais frequentes baratas? |
| Invariante | O que é sempre verdadeiro entre duas chamadas públicas? |

**Invariante** é uma afirmação sobre o estado que vale depois do construtor e depois de cada método público. Campos `private final`, validação no construtor e nenhum `getter` que devolva a estrutura mutável fazem o compilador ajudar a mantê-la.

### Buffer circular: o invariante que separa cheio de vazio

Um gateway guarda os últimos eventos numa fila de capacidade fixa. Com um array e dois índices, `head == tail` aparece tanto na fila vazia quanto na cheia: o par de índices não distingue os dois estados. Há duas saídas: sacrificar um slot ou manter um contador. O contador é a mais simples de provar:

```java
import java.util.Objects;

public final class BufferDeEventos {
    private final String[] slots;
    private int head; // índice do evento mais antigo
    private int size; // quantos eventos válidos

    // Invariante: 0 <= size <= slots.length; os eventos ocupam
    // head, head+1, ... (módulo capacidade) e o resto é null.
    public BufferDeEventos(int capacidade) {
        if (capacidade <= 0) throw new IllegalArgumentException("capacidade deve ser positiva");
        this.slots = new String[capacidade];
    }

    public boolean offer(String evento) {
        Objects.requireNonNull(evento);
        if (size == slots.length) return false; // cheio: rejeita, não sobrescreve
        slots[(head + size) % slots.length] = evento;
        size++;
        return true;
    }

    public String poll() {
        if (size == 0) return null;
        String evento = slots[head];
        slots[head] = null; // não retém referência
        head = (head + 1) % slots.length;
        size--;
        return evento;
    }

    public int size() { return size; }
}
```

O índice de escrita nem é guardado: sai de `head + size`. Por que não `ArrayDeque`? Ele cresce sem limite, e o argumento do construtor é só uma dica de tamanho. Dá para embrulhá-lo e checar `size()` antes de inserir, e isso funciona. Mas quando a capacidade é parte do contrato, e o caminho quente não pode alocar, o array fixo expressa a regra no próprio tipo.

### Estado com expiração: o relógio é uma dependência

Uma sessão vale por um TTL. Chamar `System.currentTimeMillis()` dentro da classe obriga o teste a dar `sleep`. Injete o relógio:

```java
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.function.LongSupplier;

public final class Sessoes {
    private final long ttlMs;
    private final LongSupplier relogioMs;
    private final Map<String, Long> expiraEm = new HashMap<>();

    public Sessoes(long ttlMs, LongSupplier relogioMs) {
        if (ttlMs <= 0) throw new IllegalArgumentException("ttl deve ser positivo");
        this.ttlMs = ttlMs;
        this.relogioMs = Objects.requireNonNull(relogioMs);
    }

    public void criar(String id) {
        expiraEm.put(id, relogioMs.getAsLong() + ttlMs);
    }

    // Sessão com limite <= agora está expirada: a fronteira é exclusiva.
    public boolean renovar(String id) {
        long agora = relogioMs.getAsLong();
        Long limite = expiraEm.get(id);
        if (limite == null || limite <= agora) {
            expiraEm.remove(id); // limpeza preguiçosa
            return false;
        }
        expiraEm.put(id, agora + ttlMs);
        return true;
    }

    public int ativas() {
        long agora = relogioMs.getAsLong();
        expiraEm.values().removeIf(limite -> limite <= agora); // O(n)
        return expiraEm.size();
    }
}
```

O invariante aqui é de comportamento: nenhum método público trata como viva uma sessão vencida. A limpeza **preguiçosa** (remover ao consultar) custa O(1) por operação, mas sessões abandonadas ficam na memória até alguém tocá-las, e contar as ativas é O(n). A limpeza **ativa** (uma thread ou um `PriorityQueue` ordenado pelo vencimento) mantém a memória limitada e a contagem barata, ao custo de O(log n) por renovação, de cuidar de entradas obsoletas na fila e de sincronizar com a thread de limpeza. Comece pela preguiçosa e meça antes de pagar a outra.

### Agregados em vez de recálculo

Para medir latência por rota, guardar toda medição e calcular a média na consulta custa memória sem limite e O(n) por pergunta. Mantenha a **soma** e a **contagem** por chave: registrar e consultar viram O(1).

```java
import java.util.HashMap;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Objects;

public final class LatenciaPorRota {
    public record Rota(String origem, String destino) {
        public Rota {
            Objects.requireNonNull(origem);
            Objects.requireNonNull(destino);
        }
    }

    private static final class Agregado {
        long somaMs;
        long contagem;
    }

    private final Map<Rota, Agregado> porRota = new HashMap<>();

    public void registrar(String origem, String destino, long ms) {
        if (ms < 0) throw new IllegalArgumentException("latência negativa");
        Agregado a = porRota.computeIfAbsent(new Rota(origem, destino), k -> new Agregado());
        a.somaMs += ms;
        a.contagem++;
    }

    public double media(String origem, String destino) {
        Agregado a = porRota.get(new Rota(origem, destino));
        if (a == null) throw new NoSuchElementException("sem medições");
        return (double) a.somaMs / a.contagem;
    }
}
```

A chave é um `record`: `equals` e `hashCode` saem dos componentes, e `Rota("A", "B")` difere de `Rota("B", "A")`, o que preserva o sentido da viagem. Concatenar `origem + "|" + destino` parece equivalente, mas quebra se algum nome contiver o separador, e a chave mutável é pior ainda: alterar um campo depois de inserida a deixa invisível no mapa. O invariante é `contagem > 0` em todo agregado existente, e a divisão nunca vê zero.

### Trabalho adiado

Quando uma operação toca muitos elementos, às vezes dá para **registrar a intenção** agora e aplicá-la só quando o elemento for lido. Numa pilha de valores em que `somarATodos(d)` deve ser O(1), guarde um ajuste global:

```java
public final class PilhaAjustavel {
    private final long[] valores;
    private int tamanho;
    private long ajuste; // somado a todos os elementos, na leitura

    // Invariante: valor real do elemento i = valores[i] + ajuste
    public PilhaAjustavel(int capacidade) {
        this.valores = new long[capacidade];
    }

    public boolean push(long v) {
        if (tamanho == valores.length) return false;
        valores[tamanho++] = v - ajuste; // compensa o ajuste já acumulado
        return true;
    }

    public long pop() {
        if (tamanho == 0) throw new IllegalStateException("pilha vazia");
        return valores[--tamanho] + ajuste;
    }

    public void somarATodos(long d) { ajuste += d; }
}
```

Se o ajuste valer só para os `k` elementos de baixo, um valor global não serve. A ideia generaliza: o ajuste fica pendurado na posição `k - 1` e, ao sair da pilha, esse elemento o repassa ao de baixo. O custo do trabalho foi trocado de "agora, em cada elemento" para "depois, uma vez por elemento".

## Na prática

O teste mais útil para essas classes compara a implementação com um modelo ingênuo sob uma sequência longa de operações e confere o invariante a cada passo:

```java
import org.junit.jupiter.api.Test;

import java.util.ArrayDeque;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

class BufferDeEventosTest {
    @Test
    void seguiOModeloEMantemOInvariante() {
        var buffer = new BufferDeEventos(3);
        var modelo = new ArrayDeque<String>();
        var sorteio = new Random(42);

        for (int i = 0; i < 1_000; i++) {
            if (sorteio.nextBoolean()) {
                boolean aceitou = buffer.offer("e" + i);
                assertEquals(modelo.size() < 3, aceitou);
                if (aceitou) modelo.addLast("e" + i);
            } else {
                assertEquals(modelo.pollFirst(), buffer.poll());
            }
            assertEquals(modelo.size(), buffer.size());
            assertTrue(buffer.size() >= 0 && buffer.size() <= 3);
        }
    }
}
```

Para o relógio, o teste usa `long[] agora = {0}` e passa `() -> agora[0]`: avançar o tempo é uma atribuição, e a fronteira exata do TTL entra no teste sem esperar nada.

Quando **não** investir nisso: em código de uso único e sem regra entre os campos, um `record` simples basta. O custo de pensar no invariante compensa quando dois ou mais campos precisam andar juntos.

## Armadilhas comuns

- **Expor a representação.** Um `getSlots()` que devolve o array entrega a regra a quem não a conhece. Devolva cópia, visão imutável ou nada.
- **Campo derivado guardado e esquecido.** Se `size` e o conteúdo podem divergir, um método vai atualizar só um deles. Guarde o mínimo e calcule o resto.
- **Fronteira de tempo indefinida.** Decida se vencer em `t` significa vivo ou expirado em `t`, escreva no comentário e teste o instante exato.
- **Limpeza que nunca roda.** Expiração só preguiçosa em chaves que ninguém mais consulta vira vazamento de memória lento.
- **Chave de mapa mutável ou sem `equals`.** O mapa "perde" a entrada. Prefira `record` com componentes imutáveis.

## Checklist de domínio

- [ ] Você enuncia o invariante de uma classe antes de escrever os métodos
- [ ] Você explica por que `head == tail` é ambíguo e como o contador resolve
- [ ] Você injeta o relógio e testa a fronteira de expiração sem `sleep`
- [ ] Você troca recálculo por soma e contagem e escolhe a chave com `record`
- [ ] Você reconhece quando um trabalho pode ser adiado para a leitura

## Para ir além

- [Record Classes (Java 21)](https://docs.oracle.com/en/java/javase/21/language/records.html) — o que o compilador gera e como validar no construtor compacto.
- [java.time.Clock](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/Clock.html) — o relógio substituível da biblioteca padrão.
- [LongSupplier](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/function/LongSupplier.html) — a alternativa mínima quando só o instante em milissegundos importa.
- [ArrayDeque](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/ArrayDeque.html) — o que a fila da biblioteca garante sobre capacidade e crescimento.
