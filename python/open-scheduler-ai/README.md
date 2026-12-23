# open-scheduler-ai

[Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler)'s optional AI, with your own key (BYOK): AI
workspace setup, natural-language booking and an MCP server. A built-in plugin named `ai`, off until an admin adds a
key. Providers: Anthropic, OpenAI and any OpenAI-compatible endpoint (Ollama, vLLM, OpenRouter, Azure OpenAI's v1
endpoint, …).

Install a provider's SDK with its extra: `pip install 'open-scheduler-ai[anthropic]'` or `'open-scheduler-ai[openai]'`
(the OpenAI SDK also serves compatible endpoints). The package is on PyPI from 0.1.0 on; before that, install it
from a checkout of the repository (`pip install -e "path/to/open-scheduler/python/open-scheduler-ai[openai]"`). See [the
AI guide](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/ai.md).

MIT licensed.
