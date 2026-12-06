"""Storyboard data for the RippleGraph demo.

Pure data, no side effects: `produce_demo_video.py` imports this, and the
recorder reads the manifest the narrator writes.

Timing model (audio-first)
--------------------------
The voice is the clock. Nothing in this file sets a scene's duration, because a
duration chosen before the voice exists is a guess that either truncates speech
or leaves dead air.

For every scene:

    target_dur = audio_dur + LEAD + TRAIL          = audio_dur + 0.95

`LEAD` (0.30s) is silence before the first word, `TRAIL` (0.65s) is silence
after the last one. Both are applied by the assembler with `adelay`/`apad`, not
by trimming the speech, so a soft final consonant is never clipped.

Video then conforms to the audio: the recorded clip is cloned or trimmed to
exactly `target_dur`. Speech is never cut to fit a picture.

`beats` are authored in "script seconds" — the narration's own timeline — and
the recorder rescales them onto `target_dur`. If the last beat would run past
the end of the clip the recorder reports it instead of silently dropping it.
"""

from __future__ import annotations

VOICE = "en-US-AndrewNeural"
RATE = "+4%"
WIDTH, HEIGHT, FPS = 1920, 1080, 30

# Silence wrapped around every scene's speech. Deliberately small: a long lead
# or tail here is what produced the multi-second gaps the old cut suffered from.
LEAD = 0.30
TRAIL = 0.65
PAD = LEAD + TRAIL

# The intro card is silent by design, so it has no voice to anchor to. It is the
# only fixed duration in the film.
INTRO_SECONDS = 2.6

INTRO = {
    "id": "intro",
    "kind": "card",
    "duration": INTRO_SECONDS,
    "title": "What actually breaks if I touch this?",
    "kicker": "Relate by Neo4j \u00b7 CONTEXT, CONNECTED",
    "tagline": "Every answer is a path query.",
    "footer": (
        "Code structure, architecture decisions, supply-chain advisories and "
        "AI agent write-locks, on one property graph."
    ),
}

OUTRO = {
    "id": "outro",
    "kind": "card",
    "narration": (
        "One bundle, three ways to check it: the app you just used, a Cypher "
        "export, and a store replayed by the native Relate engine."
    ),
    "title": "One property graph.",
    "kicker": "Zero keys \u00b7 Zero servers \u00b7 Runs in the browser",
    "tagline": "Export .rl / .cypher, then verify it against the native engine.",
    "footer": "github.com/joffinranjith/ripplegraph",
}

# `beat_at` values are narration-script seconds. The recorder maps them onto the
# real clip length, so retiming the voice never strands a click.
SCENES = [
    {
        "id": "s1",
        "chapter": "01 \u00b7 The problem",
        "narration": (
            "A payments gateway, three problems at once: a critical CVE, two "
            "architecture rules being broken, and a refactor due. None of those "
            "live in the same tool today."
        ),
        "beats": [
            {"at": 0.4, "do": "focus", "sel": "canvas", "fx": 0.36, "fy": 0.44},
            {"at": 2.3, "do": "focus", "sel": "canvas", "fx": 0.63, "fy": 0.29},
            {"at": 4.2, "do": "focus", "sel": "header", "fx": 0.74, "fy": 0.5},
            {"at": 5.9, "do": "focus", "sel": "canvas", "fx": 0.45, "fy": 0.64},
            {"at": 7.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.24},
            {"at": 8.8, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.46},
            {"at": 9.9, "do": "focus", "sel": "header", "fx": 0.62, "fy": 0.45},
        ],
    },
    {
        "id": "s2",
        "chapter": "02 \u00b7 Blast radius",
        "narration": (
            "One function, signPayload. RippleGraph walks five hops both ways, and "
            "separates what breaks downstream from what this depends on upstream. "
            "Three public endpoints, risk eighty."
        ),
        "beats": [
            {"at": 0.5, "do": "nodeClick", "label": "Symbol signPayload"},
            {"at": 2.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.15},
            {"at": 4.1, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.29},
            {"at": 5.5, "do": "scroll", "sel": "aside", "dy": 330},
            {"at": 6.9, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.45},
            {"at": 8.4, "do": "scroll", "sel": "aside", "dy": 300},
            {"at": 9.8, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.5},
        ],
    },
    {
        "id": "s3",
        "chapter": "03 \u00b7 Proof by query",
        "narration": (
            "The Cypher console runs the same graph. One hop from a CVSS nine point "
            "eight to a public webhook \u2014 and this is the exact envelope the "
            "native Relate engine returns."
        ),
        "beats": [
            {"at": 0.4, "do": "click", "role": "button", "name": "Cypher Console", "exact": True},
            {"at": 1.6, "do": "click", "role": "button", "name": "Run", "exact": True},
            {"at": 3.0, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.42},
            {"at": 4.4, "do": "click", "role": "button", "name": "relate CLI bytes"},
            {"at": 5.8, "do": "scroll", "sel": "aside", "dy": 280},
            {"at": 7.2, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.5},
            {"at": 8.6, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.22},
        ],
    },
    {
        "id": "s4",
        "chapter": "04 \u00b7 Multi-agent collision",
        "narration": (
            "Now three agents. Agent Security tries to write applyDiscounts \u2014 a "
            "different file, a different module. It is blocked: three hops through "
            "the call graph."
        ),
        "beats": [
            {"at": 0.4, "do": "click", "role": "button", "name": "Load Winning Demo Scenario"},
            {"at": 1.5, "do": "click", "role": "menuitem", "name": "Multi-Agent Swarm"},
            {"at": 2.9, "do": "click", "role": "button", "name": "War Room", "exact": True},
            {"at": 4.1, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.26},
            {"at": 5.1, "do": "click", "role": "button", "name": "Simulate Collision"},
            {"at": 6.6, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.55},
            {"at": 8.0, "do": "scroll", "sel": "aside", "dy": 260},
            {"at": 9.5, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.38},
        ],
    },
    {
        "id": "s5",
        "chapter": "05 \u00b7 Governance and close",
        "narration": (
            "Governance is a path, not a tag. Every fix is a real graph patch, so the "
            "score moves because the graph changed. Zero keys, zero servers, one "
            "property graph."
        ),
        "beats": [
            {"at": 0.4, "do": "click", "role": "button", "name": "Load Winning Demo Scenario"},
            {"at": 1.5, "do": "click", "role": "menuitem", "name": "FinCore Gateway"},
            {"at": 2.7, "do": "click", "role": "button", "name": "ADR & CVE"},
            {"at": 3.8, "do": "fix", "id": "ADR-004"},
            {"at": 6.0, "do": "fix", "id": "CVE-2026-4189"},
            {"at": 8.1, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.12},
            {"at": 9.2, "do": "click", "role": "button", "name": "Blast Radius", "exact": True},
            {"at": 10.2, "do": "focus", "sel": "header", "fx": 0.62, "fy": 0.45},
        ],
    },
]


def target_duration(audio_seconds: float) -> float:
    """Exact on-screen length for a scene, derived from its voice.

    Both lead-in and tail are silence *added around* the speech, so the voice is
    never shortened. The result is rounded to milliseconds, which keeps the
    cumulative SRT timestamps free of float drift.
    """
    return round(audio_seconds + PAD, 3)


def frames(seconds: float) -> int:
    """Whole frames in a duration, rounded up so a clip is never short."""
    import math

    return max(1, math.ceil(round(seconds * FPS, 6)))
