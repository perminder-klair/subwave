"""Small, dependency-free runtime helpers for the PocketTTS worker."""

from collections import OrderedDict
from collections.abc import Callable
import gc
import threading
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

# The opt-in community checkpoint (#2671): one model for all of these, following
# the text it is given. It takes one place in the cache like any language model.
COMMUNITY_PROFILE = "community-multilingual"
COMMUNITY_LANGUAGES = (
    "english",
    "hindi",
    "marathi",
    "kannada",
    "tamil",
    "malayalam",
    "telugu",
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
        if language != COMMUNITY_PROFILE and language not in SUPPORTED_LANGUAGES:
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


class NotReady(Exception):
    """The request can't be served yet. Expected, so it is logged without a trace."""


class BackgroundDownload:
    """Fetches a checkpoint beside the request loop, never inside a request.

    A spoken line must not wait on a download (it would hold the DJ for minutes),
    so `require()` starts one and raises at once, and the caller's rescue voice
    takes the line. A failed attempt is reported once and tried again on the next
    request.
    """

    def __init__(self, is_ready: Callable[[], bool], fetch: Callable[[], None]):
        self.is_ready = is_ready
        self.fetch = fetch
        self.error: str | None = None
        self.thread: threading.Thread | None = None

    def _run(self) -> None:
        try:
            self.fetch()
        except Exception as e:
            self.error = str(e)

    def require(self) -> None:
        if self.thread is not None and self.thread.is_alive():
            raise NotReady("the community model is still downloading; try again in a few minutes")
        if self.is_ready():
            return
        failed, self.error = self.error, None
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        if failed:
            raise NotReady(f"the community model download failed ({failed}); trying again")
        raise NotReady("the community model is downloading (about 418 MB); try again in a few minutes")
