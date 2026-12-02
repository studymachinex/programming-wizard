/**
 * Testes de robustez do executor Python: sintaxe, ImportError, laço infinito, rede bloqueada, esperado/obtido.
 * Uso: npx tsx scripts/test-python-runner.ts
 */
import { runPythonTests } from "../lib/runner/python";
import type { RunResult } from "../lib/runner/types";

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` -> ${JSON.stringify(detail)?.slice(0, 600)}`}`);
}
const tests = (r: RunResult) => (r.status === "passed" || r.status === "failed" ? r.tests : []);

async function main() {
  const T = "from solution import soma\n\ndef test_soma_simples():\n    assert soma(1, 2) == 3\n";

  let r = await runPythonTests({ code: "def soma(a, b):\n    return a + b\n", tests: T });
  check("caminho feliz passa", r.status === "passed", r);
  check("display em português", tests(r)[0]?.display === "soma simples", tests(r));

  r = await runPythonTests({ code: "def soma(a, b):\n    return a - b\n", tests: T });
  check("falha mostra esperado/obtido", r.status === "failed" && /esperado 3, obtido -1/.test(tests(r)[0]?.message ?? ""), tests(r));

  r = await runPythonTests({ code: "def soma(a, b):\n    return a +\n", tests: T });
  check("erro de sintaxe vira compile_error com linha", r.status === "compile_error" && r.diagnostics[0].line === 2 && r.diagnostics[0].file === "solution", r);

  r = await runPythonTests({ code: "def soma(a, b):\n  x = 1\n    return a\n", tests: T });
  check("IndentationError vira compile_error", r.status === "compile_error" && r.diagnostics[0].line === 3, r);

  r = await runPythonTests({ code: "def outra():\n    pass\n", tests: T });
  check("ImportError legível", r.status === "failed" && /não define `soma`/.test(tests(r)[0]?.message ?? ""), tests(r));

  const loop = "from solution import soma\n\ndef test_a():\n    assert soma(1, 1) == 2\n\ndef test_trava():\n    while True:\n        pass\n\ndef test_depois():\n    assert True\n";
  const t0 = Date.now();
  r = await runPythonTests({ code: "def soma(a, b):\n    return a + b\n", tests: loop });
  const ts = tests(r);
  check("laço infinito termina por timeout (< 20 s)", Date.now() - t0 < 20_000 && ts.find((t) => t.name === "test_trava")?.status === "timeout" && ts.find((t) => t.name === "test_a")?.status === "passed", { ms: Date.now() - t0, ts });
  check("teste posterior marcado como não executado", ts.find((t) => t.name === "test_depois")?.status === "error", ts);

  const net = "import socket\nfrom solution import soma\n\ndef test_abre_socket():\n    socket.create_connection(('example.com', 80))\n\ndef test_connect():\n    s = socket.socket()\n    s.connect(('127.0.0.1', 9))\n";
  r = await runPythonTests({ code: "def soma(a, b):\n    return a + b\n", tests: net });
  check("socket bloqueado com mensagem de rede desligada", r.status === "failed" && tests(r).every((t) => /rede desligada nos exercícios/.test(t.message ?? "")), tests(r));

  r = await runPythonTests({ code: "def soma(a, b):\n    print('depurando')\n    return a + b\n", tests: T });
  check("stdout capturado só quando há saída", r.status === "passed", r);

  const seed = "import random\nimport numpy as np\nfrom solution import soma\n\ndef test_sementes():\n    assert random.random() == 0.8444218515250481\n    assert np.random.rand() == 0.5488135039273248\n";
  r = await runPythonTests({ code: "def soma(a, b):\n    return a + b\n", tests: seed });
  check("sementes fixas", r.status === "passed", tests(r));

  console.log(failures ? `\n${failures} falha(s)` : "\nTodos os testes de robustez passaram");
  process.exit(failures ? 1 : 0);
}
main();
