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

# How many language models stay resident, about 420 MB each. Three lets a
# station whose DJs speak three languages change speaker without a reload; a
# fourth pushes out the least recently used, which reloads from disk when next
# asked for (under a second once downloaded). English loads at boot, so a
# one-language station holds at most its own model and English.
MODEL_CACHE_SIZE = 3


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

        # Make room BEFORE loading, so max_size is the peak and not one short of
        # it. The worker must drop its own reference to the last model too.
        while len(self._models) >= self.max_size:
            evicted_language, evicted_model = self._models.popitem(last=False)
            if self.on_evict:
                self.on_evict(evicted_language)
            del evicted_model
            gc.collect()
        model = self.loader(language)
        self._models[language] = model
        return model
