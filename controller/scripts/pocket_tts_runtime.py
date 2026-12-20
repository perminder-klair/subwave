"""Small, dependency-free runtime helpers for the PocketTTS worker."""

from collections import OrderedDict
from collections.abc import Callable
import gc
from typing import Any


SUPPORTED_LANGUAGES = (
    "english",
    "french",
    "german",
    "italian",
    "spanish",
    "portuguese",
    "dutch",
)

# Keep only two language models resident. Model weights are loaded on demand;
# evicting the least-recently-used model also lets the worker discard its
# language-specific voice states and release the model's memory.
MODEL_CACHE_SIZE = 2


class LanguageModelCache:
    def __init__(
        self,
        loader: Callable[[str], Any],
        max_size: int = MODEL_CACHE_SIZE,
        on_evict: Callable[[str], None] | None = None,
    ):
        self.loader = loader
        self.max_size = max(1, int(max_size))
        self.on_evict = on_evict
        self._models: OrderedDict[str, Any] = OrderedDict()

    def get(self, language: str) -> Any:
        if language not in SUPPORTED_LANGUAGES:
            raise ValueError(
                f"unsupported PocketTTS model language {language!r}; "
                f"choose one of: {', '.join(SUPPORTED_LANGUAGES)}"
            )
        if language in self._models:
            self._models.move_to_end(language)
            return self._models[language]

        model = self.loader(language)
        self._models[language] = model
        while len(self._models) > self.max_size:
            evicted_language, evicted_model = self._models.popitem(last=False)
            if self.on_evict:
                self.on_evict(evicted_language)
            del evicted_model
            gc.collect()
        return model
