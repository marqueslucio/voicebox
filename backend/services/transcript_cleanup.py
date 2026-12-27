"""Remove STT artifacts and spoken fillers from transcripts."""

import re
import unicodedata


_FILLER_WORD = r"(?:ä|a\u0308)+h+m*"
# Match quotations first so a directly quoted filler stays part of the transcript.
_QUOTES_OR_FILLERS = re.compile(
    r"„[^„“]*“|“[^“”]*”|‚[^‚‘]*‘|‘(?:[^‘’]|(?<=\w)’(?=\w))*’(?!\w)|«[^«»]*»|»[^»«]*«|"
    r"‹[^‹›]*›|›[^›‹]*‹|\"[^\"]*\"|(?<!\w)'(?:[^']|(?<=\w)'(?=\w))*'(?!\w)|"
    rf"(?P<filler>(?<![^\s,]){_FILLER_WORD}(?:[, \t]+{_FILLER_WORD})*)"
    r"(?=[,.;:!?…]*(?:\s|$))",
    re.IGNORECASE,
)
_FILLER_SUFFIX = re.compile(r"[ \t]*([,.;:!?…]*)[ \t]*")
_SENTENCE_END = (".", "!", "?", "…", "\n", "\r")


def _capitalize_initial_word(text: str) -> str:
    words = text.split(maxsplit=1)
    if words:
        first = unicodedata.normalize("NFC", words[0].rstrip(",.;:!?…"))
        word_parts = first.replace("’", "'").split("'")
        if first.islower() and all(part.isalpha() for part in word_parts):
            return text[:1].upper() + text[1:]
    return text


def remove_german_fillers(text: str) -> str:
    """Remove standalone äh/ähm and their elongated forms from dictation."""
    parts = []
    end = 0
    capitalize_next = False
    for match in _QUOTES_OR_FILLERS.finditer(text):
        if match["filler"] is None:
            continue
        before = text[end:match.start()].rstrip(" ,\t")
        if capitalize_next:
            before = _capitalize_initial_word(before)
        at_sentence_start = not before or before.endswith(_SENTENCE_END)
        suffix = _FILLER_SUFFIX.match(text, match.end())
        if not at_sentence_start:
            before += suffix[1].lstrip(",")
        capitalize_next = at_sentence_start or before.endswith(_SENTENCE_END)
        end = suffix.end()
        if before and end < len(text) and not text[end].isspace() and not before.endswith(("\n", "\r")):
            before += " "
        parts.append(before)

    if not parts:
        return text

    tail = text[end:]
    if capitalize_next:
        tail = _capitalize_initial_word(tail)
    return ("".join(parts) + tail).strip()

_REPETITION_RUN_THRESHOLD = 6

# Upper bound on the length of a repeating unit that the character-level
# pass will detect. Covers every Whisper hallucination phrase we've
# observed ("Please like and subscribe to my channel." ≈ 41 chars,
# "Subtitles by the Amara.org community" ≈ 36 chars) while being short
# enough that coincidental long-phrase repetition stays below the
# threshold in legitimate speech.
_MAX_REPETITION_UNIT_CHARS = 60


def _token_key(word: str) -> str:
    """Normalize a token for repetition comparison — strip surrounding
    punctuation and lowercase so "URL", "url," and "URL." all compare
    equal inside a loop."""
    return re.sub(r"[^\w]", "", word).lower()


def collapse_repetitive_artifacts(text: str, min_run: int = _REPETITION_RUN_THRESHOLD) -> str:
    """Strip STT-artifact loops. Two passes handle the full space:

    1. Word-level: any token repeated ``min_run``+ times consecutively
       (with surrounding punctuation stripped for comparison). Catches
       single-word loops like "URL URL URL…" and normalizes punctuated
       variants like "URL, URL, URL, URL, URL, URL".
    2. Character-level: any substring 2–60 chars long that repeats
       ``min_run``+ times immediately after itself. Catches multi-word
       English loops ("thanks for watching" × 6) that the word-level
       pass misses (no consecutive identical tokens) and CJK loops
       ("谢谢观看" × 6) where ``text.split()`` yields a single unsplit
       token.

    Both passes preserve rhetorical repetition: "no, no, no, no, no"
    (5 repeats) and "yeah yeah yeah" (3 repeats) stay in the transcript
    because they don't cross the threshold.
    """
    collapsed = _collapse_word_runs(text, min_run)
    collapsed = _collapse_character_runs(collapsed, min_run)
    return collapsed


def _collapse_word_runs(text: str, min_run: int) -> str:
    words = text.split()
    if len(words) < min_run:
        return text

    out: list[str] = []
    i = 0
    while i < len(words):
        key = _token_key(words[i])
        j = i
        # Empty keys (all-punctuation tokens) shouldn't count as a match.
        if key:
            while j < len(words) and _token_key(words[j]) == key:
                j += 1
        else:
            j = i + 1
        run_len = j - i
        if run_len >= min_run:
            # Drop the whole run — the surrounding prose still carries
            # the speaker's thought, and a 6-token repeat almost always
            # means the speech-to-text model glitched.
            pass
        else:
            out.extend(words[i:j])
        i = j

    return " ".join(out)


def _collapse_character_runs(text: str, min_run: int) -> str:
    # Non-greedy unit so the shortest repeating substring wins. Lower
    # bound of 2 chars avoids stripping emphasized single-letter runs
    # ("wooooooow", "hmmmmm") that aren't hallucinations. re.DOTALL so a
    # newline inside a looped unit (rare) doesn't break the match.
    pattern = re.compile(
        r"(.{2," + str(_MAX_REPETITION_UNIT_CHARS) + r"}?)\1{" + str(min_run - 1) + r",}",
        flags=re.DOTALL,
    )
    result = pattern.sub("", text)
    if result == text:
        return text
    # Stripping a run leaves double whitespace where the loop used to
    # bridge surrounding context; normalize so the LLM prompt stays
    # clean. Only runs when we actually modified the text so transcripts
    # that didn't hit any loop keep their original whitespace.
    return re.sub(r"\s+", " ", result).strip()
