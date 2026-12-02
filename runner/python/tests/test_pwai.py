import numpy as np
import pytest

from pwai import (
    ChatModel, ChatResponse, EchoModel, FakeClock, HashEmbedder, Message, ModelError, RateLimitError,
    RuleModel, ScriptedModel, ScriptExhaustedError, ServerError, ToolCall, ToolSpec, cosine,
    count_message_tokens, count_tokens,
)
from pwai.data import corpus_politicas, faq_suporte


def test_count_tokens_e_deterministico_e_aproximado():
    assert count_tokens("") == 0
    assert count_tokens("oi") == 1
    assert count_tokens("Olá, mundo!") == 5  # Olá(1) ,(1) mundo(2) !(1)
    assert count_tokens("12345678") == 2


def test_count_message_tokens_soma_overhead():
    msgs = [Message("system", "seja breve"), Message("user", "oi")]
    assert count_message_tokens(msgs) == 2 * 4 + count_tokens("seja breve") + count_tokens("oi")


def test_scripted_model_texto_ferramenta_e_excecao():
    call = ToolCall("c1", "buscar", {"q": "x"})
    m = ScriptedModel(["olá", [call], RateLimitError(retry_after=2), ServerError])
    assert isinstance(m, ChatModel)
    r1 = m.chat([Message("user", "oi")])
    assert r1.message.content == "olá" and r1.finish_reason == "stop" and r1.usage.prompt_tokens > 0
    r2 = m.chat([Message("user", "x")], tools=[ToolSpec("buscar", "busca", {"type": "object"})])
    assert r2.finish_reason == "tool_calls" and r2.message.tool_calls == [call]
    with pytest.raises(RateLimitError) as e:
        m.chat([])
    assert e.value.retry_after == 2
    with pytest.raises(ServerError):
        m.chat([])
    with pytest.raises(ScriptExhaustedError):
        m.chat([])
    assert len(m.calls) == 5


def test_scripted_model_registra_copia_das_mensagens_e_aceita_callable():
    msgs = [Message("user", "a")]
    m = ScriptedModel([lambda messages, tools: f"viu {len(messages)}", ChatResponse(Message("assistant", "ok"))])
    assert m.chat(msgs).message.content == "viu 1"
    msgs.append(Message("user", "b"))
    assert len(m.calls[0].messages) == 1
    assert m.chat(msgs).message.content == "ok"


def test_echo_e_rule_model():
    assert EchoModel().chat([Message("user", "oi")]).message.content == "eco: oi"
    rm = RuleModel([(r"f[ée]rias", "30 dias")], default="não sei")
    assert rm.chat([Message("user", "Quantas FÉRIAS?")]).message.content == "30 dias"
    assert rm.chat([Message("user", "outra coisa")]).message.content == "não sei"


def test_erros_herdam_de_model_error():
    assert issubclass(RateLimitError, ModelError) and issubclass(ServerError, ModelError)


def test_hash_embedder_estavel_normalizado_e_semelhante():
    e = HashEmbedder()
    a = e.embed("política de reembolso de despesas")
    assert a.shape == (128,) and abs(np.linalg.norm(a) - 1) < 1e-9
    assert np.array_equal(a, HashEmbedder().embed("política de reembolso de despesas"))
    perto = cosine(a, e.embed("reembolso das despesas da política"))
    longe = cosine(a, e.embed("vale refeição mensal creditado"))
    assert perto > longe
    assert e.embed("...").sum() == 0 and cosine(e.embed(""), a) == 0.0
    assert e.embed_many(["a b", "c d"]).shape == (2, 128)


def test_hash_embedder_valor_fixo_entre_processos():
    # crc32 é estável: este número não pode mudar de uma execução para outra.
    v = HashEmbedder(dim=16).embed("teste")
    import subprocess, sys
    out = subprocess.run([sys.executable, "-c", "from pwai import HashEmbedder; print(HashEmbedder(16).embed('teste').tolist())"], capture_output=True, text=True).stdout
    assert out.strip() == str(v.tolist())


def test_fake_clock_so_avanca():
    c = FakeClock(10)
    c.sleep(2.5)
    c.advance(0.5)
    assert c.now() == 13.0
    with pytest.raises(ValueError):
        c.sleep(-1)


def test_dados_consistentes():
    corpus, faq = corpus_politicas(), faq_suporte()
    assert len(corpus) >= 40 and len(faq) >= 30
    ids = {c["id"] for c in corpus}
    assert len(ids) == len(corpus)
    for item in faq:
        assert item["chunk_ids"] and set(item["chunk_ids"]) <= ids
    assert all({"id", "title", "section", "text", "date"} <= c.keys() for c in corpus)
