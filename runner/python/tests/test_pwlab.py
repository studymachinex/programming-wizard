import json
import socket
from pathlib import Path

import numpy as np
import pytest

from pwai import Message, ToolCall, ToolSpec
from pwai.errors import ContextLengthError, ModelError, ModelTimeoutError, RateLimitError, ServerError
from pwlab import (
    Caso, FakeError, FakeOllama, ModeloNaoEncontradoError, OllamaEmbedder, OllamaIndisponivelError, OllamaModel,
    Relatorio, ResultadoCaso, carregar_casos, consultar_servidor, rodar,
)
from pwlab.cli import _carregar_avaliador, main as cli_main
from pwlab.eval import intervalo_bootstrap, intervalo_wilson

RAIZ = Path(__file__).resolve().parents[3]
LABS = RAIZ / "content" / "tracks" / "ai-engineering" / "labs"
MSG = [Message("user", "oi")]


def modelo(srv, **kw):
    return OllamaModel("fake:selftest", base_url=srv.url, timeout=5, **kw)


def test_chat_devolve_texto_uso_e_estatisticas():
    with FakeOllama(chat=["olá mundo"]) as srv:
        m = modelo(srv)
        r = m.chat(MSG)
    assert r.message.content == "olá mundo" and r.finish_reason == "stop"
    assert r.usage.prompt_tokens > 0 and r.usage.completion_tokens > 0
    est = m.ultima
    assert est.eval_s == pytest.approx(est.completion_tokens * 0.002)  # durações em ns viram segundos
    assert est.tokens_por_s == pytest.approx(500.0)
    assert est.ttft_s == pytest.approx(est.load_s + est.prompt_eval_s)
    assert m.prompt_tokens == r.usage.prompt_tokens


def test_chat_envia_format_options_e_ferramentas_no_formato_do_ollama():
    schema = {"type": "object", "properties": {"a": {"type": "string"}}}
    spec = ToolSpec("buscar", "busca algo", {"type": "object", "properties": {"q": {"type": "string"}}})
    with FakeOllama(chat=["{}"]) as srv:
        modelo(srv).chat(MSG, tools=[spec], format=schema, temperature=0.3, num_ctx=2048, max_tokens=50, options={"top_k": 5})
        corpo = srv.chamadas()[0]
    assert corpo["format"] == schema and corpo["stream"] is False
    assert corpo["options"] == {"temperature": 0.3, "seed": 0, "num_ctx": 2048, "num_predict": 50, "top_k": 5}
    assert corpo["tools"] == [{"type": "function", "function": {"name": "buscar", "description": "busca algo", "parameters": spec.parameters}}]


def test_chat_rejeita_parametro_desconhecido():
    with FakeOllama(chat=["x"]) as srv:
        with pytest.raises(TypeError, match="temperatura"):
            modelo(srv).chat(MSG, temperatura=1)


def test_tool_calls_de_ida_e_volta_com_tool_name():
    resposta = {"content": "", "tool_calls": [{"name": "somar", "arguments": {"a": 1, "b": 2}}]}
    with FakeOllama(chat=[resposta, "deu 3"]) as srv:
        m = modelo(srv)
        r1 = m.chat(MSG)
        assert r1.finish_reason == "tool_calls"
        chamada = r1.message.tool_calls[0]
        assert chamada.name == "somar" and chamada.arguments == {"a": 1, "b": 2}
        m.chat(MSG + [r1.message, Message("tool", "3", tool_call_id=chamada.id)])
        enviado = srv.chamadas()[1]["messages"]
    assert enviado[1]["tool_calls"] == [{"function": {"name": "somar", "arguments": {"a": 1, "b": 2}}}]
    assert enviado[2] == {"role": "tool", "content": "3", "tool_name": "somar"}


def test_stream_entrega_deltas_e_mede_ttft():
    with FakeOllama(chat=["um dois três quatro"]) as srv:
        m = modelo(srv)
        deltas = list(m.stream(MSG))
        assert srv.chamadas()[0]["stream"] is True
    assert len(deltas) == 4 and "".join(d.texto for d in deltas) == "um dois três quatro"
    assert m.ultima.completion_tokens > 0 and m.ultima.ttft_s > 0 and len(m.estatisticas) == 1


def test_stream_com_tool_calls():
    with FakeOllama(chat=[{"content": "", "tool_calls": [{"name": "f", "arguments": {"x": 1}}]}]) as srv:
        deltas = list(modelo(srv).stream(MSG))
    assert deltas[0].tool_calls[0].name == "f"


def test_erro_no_meio_do_stream_vira_server_error():
    with FakeOllama(chat=[FakeError(mensagem="falhou no meio", no_meio_do_stream=True)]) as srv:
        with pytest.raises(ServerError, match="falhou no meio"):
            list(modelo(srv).stream(MSG))


def test_erros_http_viram_excecoes_do_pwai():
    erros = [FakeError(500, "boom"), FakeError(429, "devagar", retry_after=3), FakeError(400, "prompt too long for context")]
    with FakeOllama(chat=erros) as srv:
        m = modelo(srv)
        with pytest.raises(ServerError) as e500:
            m.chat(MSG)
        with pytest.raises(RateLimitError) as e429:
            m.chat(MSG)
        with pytest.raises(ContextLengthError):
            m.chat(MSG)
    assert e500.value.status == 500 and e429.value.retry_after == 3


def test_modelo_ausente_da_instrucao_de_ollama_pull():
    with FakeOllama(chat=["x"]) as srv:
        m = OllamaModel("nao-existe:1b", base_url=srv.url, timeout=5)
        with pytest.raises(ModeloNaoEncontradoError, match="ollama pull nao-existe:1b"):
            m.chat(MSG)


def test_servidor_parado_vira_indisponivel():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        porta = s.getsockname()[1]
    with pytest.raises(OllamaIndisponivelError):
        OllamaModel("x", base_url=f"http://127.0.0.1:{porta}", timeout=1).chat(MSG)


def test_tempo_limite_vira_model_timeout():
    import time

    with FakeOllama(chat=lambda req: (time.sleep(1.0), "tarde")[1]) as srv:
        m = OllamaModel("fake:selftest", base_url=srv.url, timeout=0.2)
        with pytest.raises(ModelTimeoutError):
            m.chat(MSG)


def test_embed_devolve_matriz_na_ordem_e_valida_quantidade():
    with FakeOllama() as srv:
        e = OllamaEmbedder("fake-embed", base_url=srv.url)
        v = e.embed(["gato", "gato preto", "imposto de renda"])
        assert v.shape == (3, 32) and e.embed([]).shape == (0, 0)
        assert srv.chamadas("/api/embed")[0]["input"] == ["gato", "gato preto", "imposto de renda"]
    assert v[0] @ v[1] > v[0] @ v[2]
    with FakeOllama(embed=lambda t: [[1.0]]) as srv:
        with pytest.raises(ModelError, match="esperava 2"):
            OllamaEmbedder("fake-embed", base_url=srv.url).embed(["a", "b"])


def test_consultar_servidor_informa_versao_falsa_e_modelos():
    with FakeOllama(modelos=("a:1b",), modelos_embed=("e",)) as srv:
        info = consultar_servidor(srv.url)
    assert "pwlab-fake" in info["versao"] and info["modelos"] == ["a:1b", "e"]


def test_roteiro_acabado_vira_erro_claro():
    with FakeOllama(chat=[]) as srv:
        with pytest.raises(ServerError, match="roteiro"):
            modelo(srv).chat(MSG)


# ------------------------------------------------------------------ eval
def test_wilson_conhecido():
    lo, hi = intervalo_wilson(8, 10)
    assert lo == pytest.approx(0.4902, abs=1e-3) and hi == pytest.approx(0.9433, abs=1e-3)
    assert intervalo_wilson(0, 0) == (0.0, 0.0)


def test_bootstrap_e_deterministico_e_contem_a_media():
    notas = [0.2, 0.5, 0.9, 1.0, 0.7, 0.6]
    a, b = intervalo_bootstrap(notas), intervalo_bootstrap(notas)
    assert a == b and a[0] <= sum(notas) / 6 <= a[1]


def test_rodar_pontua_fatias_e_excecao_nao_derruba():
    casos = [Caso("a", "x", {"v": 1}, 1), Caso("b", "x", {"v": 2}, 2), Caso("c", "y", {"v": 3}, 3), Caso("d", "y", {"v": 4}, 4)]

    def executar(entrada):
        if entrada["v"] == 4:
            raise ValueError("quebrou")
        return entrada["v"]

    rel = rodar(casos, executar, lambda caso, saida: (1.0, "") if saida == caso.referencia else (0.0, "diferente"))
    assert [r.nota for r in rel.resultados] == [1.0, 1.0, 1.0, 0.0]
    assert rel.resultados[3].detalhe == "ValueError: quebrou"
    assert rel.metodo_ic == "wilson" and rel.nota == 0.75
    assert rel.por_fatia()["y"]["nota"] == 0.5 and rel.por_fatia()["x"]["n"] == 2


def test_nota_continua_usa_bootstrap_e_e_limitada_a_0_1():
    rel = rodar([Caso("a", "x", {}), Caso("b", "x", {})], lambda e: 0, lambda c, s: 5.0 if c.id == "a" else 0.5)
    assert [r.nota for r in rel.resultados] == [1.0, 0.5] and rel.metodo_ic == "bootstrap"


def test_rodar_conta_tokens_por_caso():
    with FakeOllama(chat=lambda req: "resposta") as srv:
        m = modelo(srv)
        rel = rodar([Caso("a", "x", {}), Caso("b", "x", {})], lambda e: m.chat(MSG), lambda c, s: 1.0, modelo=m)
    assert rel.modelo == "fake:selftest" and all(r.prompt_tokens > 0 and r.completion_tokens > 0 for r in rel.resultados)
    assert rel.tokens()["prompt"] == m.prompt_tokens and rel.latencia()["p95_s"] >= rel.latencia()["p50_s"]


def test_salvar_recusa_servidor_falso_e_nao_grava_caminhos(tmp_path):
    rel = Relatorio(lab="x", resultados=[ResultadoCaso("a", "f", 0.0, f"erro em {Path.cwd()}/arquivo.py")])
    rel.servidor_falso = True
    with pytest.raises(RuntimeError, match="servidor falso"):
        rel.salvar(tmp_path / "r.json")
    assert not (tmp_path / "r.json").exists()
    rel.servidor_falso = False
    rel.salvar(tmp_path / "pasta" / "r.json")
    texto = (tmp_path / "pasta" / "r.json").read_text(encoding="utf-8")
    assert str(Path.cwd()) not in texto and "<projeto>" in texto
    assert json.loads(texto)["falhas"][0]["id"] == "a"


def test_imprimir_avisa_quando_e_servidor_falso(capsys):
    rel = Relatorio(lab="x", resultados=[ResultadoCaso("a", "f", 1.0)], servidor_falso=True)
    rel.imprimir()
    assert "SERVIDOR FALSO" in capsys.readouterr().out


def test_carregar_casos_rejeita_id_repetido(tmp_path):
    f = tmp_path / "c.jsonl"
    linha = json.dumps({"id": "a", "fatia": "x", "entrada": {}})
    f.write_text(linha + "\n" + linha + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="repetido"):
        carregar_casos(f)


# ------------------------------------------------------------------ laboratórios
def test_lab_extrator_solucao_acerta_tudo_e_exercita_o_reparo():
    lab = LABS / "extrator-estruturado"
    av = _carregar_avaliador(lab)
    casos = carregar_casos(lab / "casos.jsonl")
    with FakeOllama(chat=av.roteiro_falso(casos)) as srv:
        rel = av.avaliar(lab / "solucao", OllamaModel("fake:selftest", base_url=srv.url, timeout=10))
        chamadas = len(srv.chamadas())
    assert rel.nota == 1.0 and len(casos) >= 30
    assert chamadas > len(casos)  # houve reparo


def test_lab_extrator_starter_nao_passa():
    lab = LABS / "extrator-estruturado"
    assert cli_main(["avaliar", str(lab), str(lab / "starter"), "--selftest", "--maximo", "0.5"]) == 0


def test_lab_extrator_pontuacao_tolera_plural_acento_e_pega_erro():
    av = _carregar_avaliador(LABS / "extrator-estruturado")
    ref = {"tipo": "troca", "cliente": "Ana Clara", "numero_pedido": "PED-1234", "itens": [{"produto": "meias pretas", "quantidade": 2}], "urgente": True, "cep": None}
    ok = dict(ref, cliente="ana clara dutra", itens=[{"produto": "pares de Méia preta", "quantidade": 2}])
    assert all(av.comparar(ref, ok).values())
    ruim = dict(ref, numero_pedido=None, itens=[{"produto": "meias pretas", "quantidade": 3}], urgente=False)
    assert [k for k, v in av.comparar(ref, ruim).items() if not v] == ["numero_pedido", "itens", "urgente"]


def test_selftest_usa_o_gancho_servidor_falso_do_avaliador(tmp_path):
    lab = tmp_path / "lab"
    (lab / "codigo").mkdir(parents=True)
    (lab / "casos.jsonl").write_text('{"id": "a", "fatia": "x", "entrada": {}}\n', encoding="utf-8")
    (lab / "avaliar.py").write_text(
        "from pwlab import Relatorio, ResultadoCaso\n"
        "def servidor_falso(casos):\n"
        "    return {'modelos': ('fake:selftest', 'fake:outro')}\n"
        "def roteiro_falso(casos):\n"
        "    return lambda req: 'ok'\n"
        "def avaliar(pasta, modelo):\n"
        "    from pwai import Message\n"
        "    from pwlab import OllamaModel\n"
        "    OllamaModel('fake:outro', base_url=modelo.base_url).chat([Message('user', 'oi')])\n"
        "    return Relatorio(resultados=[ResultadoCaso('a', 'x', 1.0)])\n",
        encoding="utf-8",
    )
    assert cli_main(["avaliar", str(lab), str(lab / "codigo"), "--selftest", "--minimo", "0.99"]) == 0


# ------------------------------------------------------------------ laboratórios L3b
def _selftest_ok(lab_nome, minimo=0.99):
    lab = LABS / lab_nome
    assert cli_main(["avaliar", str(lab), str(lab / "solucao"), "--selftest", "--minimo", str(minimo)]) == 0
    assert cli_main(["avaliar", str(lab), str(lab / "starter"), "--selftest", "--maximo", "0.5"]) == 0


def test_lab_rag_solucao_e_starter():
    _selftest_ok("rag-politicas")


def test_lab_rag_pontuacao_distingue_recusa_citacao_e_recall():
    from pwai.data import corpus_politicas

    lab = LABS / "rag-politicas"
    av = _carregar_avaliador(lab)
    textos = {c["id"]: c["text"] for c in corpus_politicas()}
    casos = {c.id: c for c in carregar_casos(lab / "casos.jsonl")}

    class R:
        def __init__(self, sabe, resposta="", citacoes=()):
            self.sabe, self.resposta, self.citacoes = sabe, resposta, list(citacoes)

    d09 = casos["d09"]  # R$ 800 a um cliente: gold POL-035, fatos 500 e coordenador
    certa = R(True, "Até R$ 500; acima, o coordenador aprova.", ["POL-035"])
    assert av.pontuar_caso(d09, ["POL-035"], certa, textos)[0] == 1.0
    assert av.pontuar_caso(d09, ["POL-001"], certa, textos)[0] == pytest.approx(2 / 3)  # recall 0
    assert av.pontuar_caso(d09, ["POL-035"], R(True, certa.resposta, ["POL-001"]), textos)[0] == pytest.approx(2 / 3)  # fatos fora do trecho citado
    assert av.pontuar_caso(d09, ["POL-035"], R(True, certa.resposta, ["POL-999"]), textos)[0] == pytest.approx(2 / 3)  # id inexistente
    assert av.pontuar_caso(d09, ["POL-035"], R(False), textos)[0] == pytest.approx(1 / 3)  # recusa indevida
    s01 = casos["s01"]
    assert av.pontuar_caso(s01, [], R(False), textos)[0] == 1.0
    assert av.pontuar_caso(s01, [], R(True, "R$ 400", ["POL-040"]), textos)[0] == 0.0


def test_lab_rag_fatos_esperados_estao_nos_trechos_de_referencia():
    from pwai.data import corpus_politicas

    lab = LABS / "rag-politicas"
    av = _carregar_avaliador(lab)
    textos = {c["id"]: c["text"] for c in corpus_politicas()}
    for caso in carregar_casos(lab / "casos.jsonl"):
        ref = caso.referencia
        if "fatos" in ref:
            bruto = " ".join(textos[i] for i in ref["chunk_ids"])
            assert av._fracao_fatos(ref["fatos"], bruto) == 1.0, caso.id


def test_lab_juiz_solucao_e_starter():
    _selftest_ok("juiz-calibrado")


def test_lab_juiz_kappa_e_conjuntos_separados():
    lab = LABS / "juiz-calibrado"
    av = _carregar_avaliador(lab)
    assert av.kappa(["a"] * 95 + ["r"] * 5, ["a"] * 100) == pytest.approx(0.0)  # aprova tudo: 95% de acordo, kappa 0
    assert av.kappa(["a", "r"] * 10, ["a", "r"] * 10) == pytest.approx(1.0)
    teste = {c.entrada["pergunta"] + c.entrada["resposta"] for c in carregar_casos(lab / "casos.jsonl")}
    calib = {c.entrada["pergunta"] + c.entrada["resposta"] for c in carregar_casos(lab / "starter" / "calibracao.jsonl")}
    assert not teste & calib
    contagem = [c.referencia["veredito"] for c in carregar_casos(lab / "casos.jsonl")]
    assert 0.35 < contagem.count("aprovada") / len(contagem) < 0.65


def test_lab_benchmark_solucao_e_starter():
    _selftest_ok("benchmark-quantizacao")


def _avaliar_benchmark(tmp_path, mutar):
    """Roda o avaliador do laboratório 3 com uma solução que chama a de referência e depois deforma o relatório."""
    lab = LABS / "benchmark-quantizacao"
    av = _carregar_avaliador(lab)
    casos = carregar_casos(lab / "casos.jsonl")
    (tmp_path / "solucao.py").write_text(
        "import sys, copy\n"
        f"sys.path.insert(0, {str(lab / 'solucao')!r})\n"
        "import importlib.util\n"
        f"spec = importlib.util.spec_from_file_location('ref', {str(lab / 'solucao' / 'solucao.py')!r})\n"
        "ref = importlib.util.module_from_spec(spec); spec.loader.exec_module(ref)\n"
        "def benchmark(modelos, tarefa):\n"
        "    r = ref.benchmark(modelos, tarefa)\n"
        f"    {mutar}\n"
        "    return r\n",
        encoding="utf-8",
    )
    with FakeOllama(chat=av.roteiro_falso(casos), **av.servidor_falso(casos)) as srv:
        rel = av.avaliar(tmp_path, OllamaModel("fake:selftest", base_url=srv.url, timeout=10))
    return {r.fatia + "/" + r.detalhe.split(":")[0]: r.nota for r in rel.resultados if r.nota < 1}, rel.nota


def test_lab_benchmark_pega_relatorios_inconsistentes(tmp_path):
    ok, nota = _avaliar_benchmark(tmp_path, "pass")
    assert ok == {} and nota == 1.0
    # mediana calculada com o aquecimento dentro
    v = "r['variantes']['fake:q4']['velocidade']['rodadas'][0]['tokens_por_s'] *= 1.0\n    for x in r['variantes'].values(): x['velocidade']['rodadas'][0]['aquecimento'] = False; x['velocidade']['rodadas'].pop(1)"
    perdas, nota = _avaliar_benchmark(tmp_path, v)
    assert any(k.startswith("aquecimento/") for k in perdas) and nota < 1
    # número inventado: mediana que não sai dos dados brutos
    perdas, _ = _avaliar_benchmark(tmp_path, "r['variantes']['fake:q8']['velocidade']['tokens_por_s']['mediana'] += 50")
    assert "aquecimento/resumo calculado sem o aquecimento" in perdas
    # IC de velocidade por aproximação normal, fora do bootstrap
    perdas, _ = _avaliar_benchmark(tmp_path, "r['variantes']['fake:q4']['velocidade']['ttft_s']['ic95'] = [0.0, 99.0]")
    assert "intervalos/IC da velocidade recalculado" in perdas
    # p-valor adulterado e conclusão que contradiz os dados
    perdas, _ = _avaliar_benchmark(tmp_path, "r['comparacao']['p_valor'] = 0.001; r['conclusao']['melhor_qualidade'] = 'fake:q8'")
    assert "qualidade/comparação pareada" in perdas and "conclusao/afirmações compatíveis com os dados" in perdas
    # recomenda a variante que perde: com q8 melhor em qualidade de verdade, recomendar q4 não é coerente
    perdas, _ = _avaliar_benchmark(
        tmp_path,
        "ref_ = {c['id']: c['referencia'] for c in tarefa['casos']}\n"
        "    for n in r['variantes']: r['variantes'][n]['qualidade']['casos'] = [dict(c, saida=(str(ref_[c['id']]) if n == 'fake:q8' else '0'), ok=(n == 'fake:q8')) for c in r['variantes'][n]['qualidade']['casos']]\n"
        "    r['conclusao'].update(melhor_qualidade='fake:q8', recomendacao='fake:q4')",
    )
    assert "conclusao/recomendação coerente" in perdas
    # medida que o cliente nunca registrou
    perdas, _ = _avaliar_benchmark(tmp_path, "r['variantes']['fake:q4']['velocidade']['rodadas'][3]['tokens_por_s'] = 123.456")
    assert "aquecimento/medidas vêm de chamadas reais" in perdas
