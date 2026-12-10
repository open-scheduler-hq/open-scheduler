# open-scheduler-ai

Open Scheduler's optional AI, with your own key (BYOK): AI workspace setup, natural-language booking and an MCP server.
A built-in plugin named `ai`, off until an admin adds a key. Providers: Anthropic, OpenAI and any OpenAI-compatible
endpoint (Ollama, vLLM, OpenRouter, Azure OpenAI's v1 endpoint, …).

Install a provider's SDK with its extra: `pip install 'open-scheduler-ai[anthropic]'` or `'open-scheduler-ai[openai]'`
(the OpenAI SDK also serves compatible endpoints). See `docs/ai.md` in the Open Scheduler repository.

MIT licensed.
