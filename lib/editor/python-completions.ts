import { completeFromList, type CompletionSource } from "@codemirror/autocomplete";

/** Conjunto pequeno de palavras para o Ctrl+Espaço nos exercícios de Python. */
const WORDS = [
  "def", "return", "import", "from", "class", "dataclass", "self", "None", "True", "False", "yield", "lambda", "with", "as",
  "try", "except", "finally", "raise", "for", "in", "while", "if", "elif", "else", "not", "and", "or", "is", "pass",
  "enumerate", "zip", "sorted", "sum", "min", "max", "len", "range", "isinstance", "defaultdict", "Counter", "deque",
  "ScriptedModel", "Message", "ToolCall", "ToolSpec", "ChatResponse", "HashEmbedder", "FakeClock", "count_tokens", "cosine",
];

export const pythonCompletions: CompletionSource = completeFromList(WORDS.map((label) => ({ label, type: "keyword" })));
