"""Scoped offline state for cached Whisper loading."""

import importlib
import logging
import os
import threading
from contextlib import contextmanager, ExitStack

logger = logging.getLogger(__name__)
_offline_lock = threading.RLock()
_offline_refcount = 0
_offline_stack = None


@contextmanager
def force_offline_if_cached(is_cached: bool, model_label: str = ""):
    if not is_cached:
        yield
        return
    global _offline_refcount, _offline_stack
    with _offline_lock:
        if _offline_refcount == 0:
            with ExitStack() as restore:
                modules = []
                for name, attribute in (("huggingface_hub.constants", "HF_HUB_OFFLINE"),
                                        ("transformers.utils.hub", "_is_offline_mode")):
                    try:
                        modules.append((importlib.import_module(name), attribute))
                    except ImportError:
                        pass
                for module, attribute in modules:
                    original = getattr(module, attribute)
                    restore.callback(setattr, module, attribute, original)
                    setattr(module, attribute, True)
                previous = os.environ.get("HF_HUB_OFFLINE")
                if previous is None:
                    restore.callback(os.environ.pop, "HF_HUB_OFFLINE", None)
                else:
                    restore.callback(os.environ.__setitem__, "HF_HUB_OFFLINE", previous)
                os.environ["HF_HUB_OFFLINE"] = "1"
                _offline_stack = restore.pop_all()
            logger.debug("Offline load: %s", model_label)
        _offline_refcount += 1
    try:
        yield
    finally:
        with _offline_lock:
            _offline_refcount -= 1
            if _offline_refcount == 0:
                stack, _offline_stack = _offline_stack, None
                stack.close()


_mistral_regex_patched = False


def patch_transformers_mistral_regex():
    """Make transformers' tokenizer load robust to HuggingFace metadata failures.

    transformers 4.57.x added ``PreTrainedTokenizerBase._patch_mistral_regex``
    which unconditionally calls ``huggingface_hub.model_info(repo_id)`` during
    every non-local tokenizer load to check whether the model is a Mistral
    variant. That call raises on ``HF_HUB_OFFLINE=1`` and on plain network
    failures, killing unrelated tokenizer loads.

    Voicebox never loads Mistral models, so the rewrite the function would
    apply is a no-op for us anyway. Wrap the method so any exception from the
    metadata lookup returns the tokenizer unchanged — matching the success-path
    behavior for non-Mistral repos (transformers 4.57.3,
    ``tokenization_utils_base.py:2503``).
    """
    global _mistral_regex_patched
    if _mistral_regex_patched:
        return

    try:
        from transformers.tokenization_utils_base import PreTrainedTokenizerBase
    except ImportError:
        logger.debug("transformers not available, skipping mistral-regex patch")
        return

    original = getattr(PreTrainedTokenizerBase, "_patch_mistral_regex", None)
    if original is None:
        logger.debug(
            "transformers has no _patch_mistral_regex attribute, skipping patch",
        )
        return

    def safe_patch_mistral_regex(cls, tokenizer, pretrained_model_name_or_path, *args, **kwargs):
        try:
            return original(tokenizer, pretrained_model_name_or_path, *args, **kwargs)
        except Exception as exc:
            logger.debug(
                "[mistral-regex-patch] suppressed %s for %r, returning tokenizer as-is",
                type(exc).__name__,
                pretrained_model_name_or_path,
            )
            return tokenizer

    PreTrainedTokenizerBase._patch_mistral_regex = classmethod(safe_patch_mistral_regex)
    _mistral_regex_patched = True
    logger.debug("installed _patch_mistral_regex wrapper")


if os.environ.get("VOICEBOX_OFFLINE_PATCH", "1") != "0":
    patch_transformers_mistral_regex()
