> **Em uma frase:** validar e tratar texto no Postgres é escolher a ferramenta certa (`LIKE`, regex ou quebra em partes), converter só depois de provar que o valor é número e lembrar que nenhuma dessas consultas vira garantia de integridade nem usa índice por conta própria.

## O problema

A tabela `usuarios` tem uma coluna `email` preenchida por três origens: o formulário, uma importação antiga e um script de suporte. O time pede "só os e-mails válidos". Alguém escreve `WHERE email LIKE '%@empresa.com.br'` e a lista vem com `ana silva@empresa.com.br` (espaço no meio) e com `@empresa.com.br` (sem prefixo). Quando tenta filtrar `ana_silva%`, o `_` casa com qualquer caractere e traz `anaXsilva`.

Outro caso: um log de acesso guarda o IP como texto. Para achar os endereços malformados, alguém escreve `WHERE split_part(ip, '.', 1)::int > 255`. Funciona até a primeira linha com `a.b.c.d`: a consulta inteira falha com `invalid input syntax for type integer`.

## Como funciona

### LIKE, ILIKE e seus limites

No `LIKE`, `%` é qualquer sequência e `_` é exatamente um caractere. O padrão cobre a string **inteira**. Para tratar um desses curingas como literal, use a barra invertida (o escape padrão) ou `ESCAPE`. `ILIKE` ignora maiúsculas e minúsculas.

O `LIKE` não tem classes de caracteres nem repetição: responde "contém este trecho?", não "tem este formato?".

### Regex POSIX: `~`, `~*`, `!~`

`~` testa casamento, `~*` ignora maiúsculas e `!~` nega. Diferente do `LIKE`, a regex pode casar **em qualquer lugar** da string: sem `^` e `$`, `'empresa.com.br'` casa dentro de `ana@empresa.com.br.evil.io`. Isso, junto do `.` que casa qualquer caractere, é a fonte da maioria dos bugs de validação.

```sql
WITH usuarios(id, email) AS (
    VALUES (1, 'ana.silva@empresa.com.br'), (2, 'ana_silva@empresa.com.br'),
           (3, 'anaXsilva@empresa.com.br'), (4, 'ana@empresa.com.br.evil.io'),
           (5, 'Ana@Empresa.com.br'),       (6, 'ana@empresaXcom.br')
)
SELECT id, email,
       email LIKE  'ana_silva@%'                           AS like_curinga,
       email LIKE  'ana\_silva@%'                          AS like_escapado,
       email ~     'empresa.com.br'                        AS sem_ancora,
       email ~     '^[a-z0-9._-]+@empresa\.com\.br$'       AS regex,
       email ~*    '^[a-z0-9._-]+@empresa\.com\.br$'       AS regex_ci
FROM usuarios
ORDER BY id;
```

Compare as linhas. A de id 3 casa com `like_curinga` (o `_` virou "qualquer caractere") e não com `like_escapado`. A de id 4 casa com `sem_ancora`, mas falha na `regex`, que tem `$`. A de id 5 só passa em `regex_ci`.

Dentro dos colchetes, o `-` vai no fim para ser literal, e o `.` já é literal. Fora deles, escape: `\.`. Classes úteis: `[0-9]`, `[[:alpha:]]`, `[[:space:]]`. O `$` do Postgres casa só no fim real da string; o do Java se comporta diferente, veja adiante.

### Extrair e limpar

```sql
SELECT regexp_replace('(11) 91234-5678', '[^0-9]', '', 'g')       AS so_digitos,
       regexp_replace('  ana   silva ', '\s+', ' ', 'g')           AS espacos,
       (regexp_match('ana@empresa.com.br', '^([^@]+)@(.+)$'))[2]   AS dominio,
       lower(trim('  Ana@Empresa.COM '))                           AS normalizado;
```

- `regexp_replace` troca só a primeira ocorrência; a flag `'g'` troca todas.
- `regexp_match` devolve um `text[]` com a **primeira** correspondência (cada grupo vira um elemento) ou `NULL`; `regexp_matches` com `'g'` devolve uma linha por ocorrência.

### Quebrar em partes

| Função | Uso |
|---|---|
| `split_part(s, '.', n)` | n-ésima parte; fora do intervalo devolve texto vazio; n negativo conta do fim (PostgreSQL 14+) |
| `string_to_array(s, '.')` | divide por texto fixo e devolve `text[]` |
| `regexp_split_to_array(s, '\.')` | divide por regex |
| `cardinality(a)` / `array_length(a, 1)` | quantas partes; para array vazio, `cardinality` dá 0 e `array_length` dá `NULL` |

### Cast seguro e zeros à esquerda

A documentação diz que a ordem de avaliação das subexpressões não é definida e que `AND` não faz curto-circuito garantido. Então `octeto ~ '^[0-9]+$' AND octeto::int <= 255` **pode** tentar o cast antes do teste. Só `CASE` força a ordem. Um zero à esquerda (`01`) também precisa de regra própria, porque `'01'::int` vale 1 sem reclamar; a regex `^(0|[1-9][0-9]{0,2})$` aceita `0` e recusa `01`.

Para combinar tudo, abra o array em linhas (`unnest ... WITH ORDINALITY`), avalie cada parte e agrupe de volta:

```sql
WITH entradas(id, ip) AS (
    VALUES (1, '192.168.0.1'), (2, '256.1.1.1'), (3, '1.2.3'), (4, '01.2.3.4'),
           (5, '1.2.3.4.5'), (6, 'a.b.c.d'), (7, '1..2.3'), (8, ''), (9, '10.0.0.255')
),
octetos AS (
    SELECT e.id, e.ip, o.valor, o.pos
    FROM entradas e
    LEFT JOIN LATERAL unnest(string_to_array(e.ip, '.')) WITH ORDINALITY AS o(valor, pos) ON true
),
avaliados AS (
    SELECT id, ip, pos,
           CASE WHEN valor ~ '^(0|[1-9][0-9]{0,2})$'
                THEN valor::int <= 255
                ELSE false
           END AS octeto_ok
    FROM octetos
)
SELECT id, ip,
       count(pos) AS partes,
       CASE
         WHEN count(pos) <> 4 THEN 'numero de partes'
         WHEN count(*) FILTER (WHERE NOT octeto_ok) > 0 THEN 'octeto invalido'
         ELSE 'ok'
       END AS veredito
FROM avaliados
GROUP BY id, ip
ORDER BY id;
```

O `LEFT JOIN LATERAL` mantém a linha `''` (array vazio não gera linhas no `unnest`; com `JOIN` comum ela sumiria). `count(pos)` conta só partes reais, porque `pos` é `NULL` quando não há parte.

## Na prática

O mesmo critério vale no lado da aplicação. Compile o `Pattern` uma vez e use `matches()`, que exige a string inteira: com `find()` e `$`, o Java aceita uma quebra de linha no fim e deixa passar `"ana@empresa.com.br\n"`.

```java
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.regex.Pattern;

public final class ValidacaoTexto {

    private static final Pattern EMAIL =
            Pattern.compile("[a-z0-9._-]+@empresa\\.com\\.br", Pattern.CASE_INSENSITIVE);
    private static final Pattern OCTETO = Pattern.compile("0|[1-9][0-9]{0,2}");

    private ValidacaoTexto() {}

    public static boolean emailValido(String email) {
        return email != null && EMAIL.matcher(email.strip()).matches();
    }

    public static boolean ipv4Valido(String ip) {
        if (ip == null) return false;
        String[] partes = ip.split("\\.", -1); // -1 preserva vazios no fim
        if (partes.length != 4) return false;
        for (String parte : partes) {
            if (!OCTETO.matcher(parte).matches() || Integer.parseInt(parte) > 255) {
                return false;
            }
        }
        return true;
    }

    // usa o índice em lower(email)
    public static boolean emailExiste(Connection con, String email) throws SQLException {
        String sql = "SELECT 1 FROM usuarios WHERE lower(email) = lower(?)";
        try (PreparedStatement ps = con.prepareStatement(sql)) {
            ps.setString(1, email.strip());
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }
}
```

**Regex não substitui `CHECK`.** A validação na consulta só filtra o que já está na tabela; a da aplicação só vale para quem passa por ela. Importações, scripts e outros serviços escrevem direto. Para garantir o formato, ponha a regra no banco: `CHECK (email ~ '^...$')`, com `NOT NULL` à parte (um `CHECK` aceita `NULL`). Em tabela existente com dados sujos, `ADD CONSTRAINT ... NOT VALID` protege as novas linhas e `VALIDATE CONSTRAINT` confere o legado depois.

**Custo e índice.** Um B-tree comum em `email` não atende `LIKE '%x%'`, `ILIKE` nem `~` com trecho no meio: o plano tende a ser Seq Scan. O que ajuda:

```sql
-- igualdade sem diferenciar caixa: a consulta precisa usar a mesma expressão
CREATE INDEX idx_usuarios_email_lower ON usuarios (lower(email));
--   WHERE lower(email) = lower($1)

-- busca por trecho ou padrão: trigramas
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX idx_usuarios_email_trgm ON usuarios USING GIN (email gin_trgm_ops);
```

Segundo a documentação do `pg_trgm`, esses índices suportam `LIKE`, `ILIKE`, `~`, `~*` e `=`, e a eficiência cresce com a quantidade de trigramas extraíveis do padrão; um padrão sem trigramas degenera em varredura completa do índice. Prefixo fixo (`LIKE 'ana%'`) pode usar B-tree com `text_pattern_ops` quando o banco não usa a collation C.

## Armadilhas comuns

- **`_`, `%` e `.` sem escape.** `ana_silva` casa com `anaXsilva` no `LIKE`; `empresa.com.br` aceita `empresaXcom.br` na regex.
- **Regex sem `^` e `$`.** Casa em qualquer posição e aprova lixo ao redor.
- **Cast antes de validar.** `AND` não garante a ordem; use `CASE`.
- **`unnest` perdendo linhas.** Texto vazio gera array vazio e some do `JOIN`; use `LEFT JOIN LATERAL`.
- **Regex vinda do usuário.** A documentação alerta que certos padrões podem consumir tempo e memória arbitrários; imponha `statement_timeout`.

## Checklist de domínio

- [ ] Você explica por que `_` e `.` quebram uma validação ingênua e como escapá-los
- [ ] Você escolhe entre `LIKE`, `~` e `split_part`/`string_to_array` para um problema novo
- [ ] Você faz cast só depois de provar o formato, usando `CASE`
- [ ] Você sabe dizer qual índice atende `lower(email) = ...` e qual atende `~*`

## Para ir além

- [PostgreSQL — Pattern Matching](https://www.postgresql.org/docs/current/functions-matching.html)
- [PostgreSQL — String Functions and Operators](https://www.postgresql.org/docs/current/functions-string.html)
- [PostgreSQL — pg_trgm](https://www.postgresql.org/docs/current/pgtrgm.html)
- [PostgreSQL — Expression Evaluation Rules](https://www.postgresql.org/docs/current/sql-expressions.html#SYNTAX-EXPRESS-EVAL)
