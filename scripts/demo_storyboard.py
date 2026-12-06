"""Storyboard data for the RippleGraph demo.

Pure data, no side effects: `produce_demo_video.py` imports this, and the
recorder reads the manifest the narrator writes.

Timing model
------------
Each scene has:
  audio_start  seconds of picture before the voice begins
  tail         seconds of picture after the voice ends
  plan         the *minimum* clip length; the real length is
               max(plan, audio_start + narration + tail)

A slow voice therefore never truncates its own visuals, and the recorder and the
narrator agree because both read the same measured numbers. Clip lengths are
then trimmed to the frame, so audio offsets are exact by construction.

`hold` is a short closing line shown after the voice stops. Every scene has a
few seconds of quiet at the end while the graph settles and the cursor keeps
moving; without a line there the caption bar reads as frozen.
"""

from __future__ import annotations

VOICE = "en-US-AndrewNeural"
RATE = "+4%"
WIDTH, HEIGHT, FPS = 1920, 1080, 25

INTRO = {
    "id": "intro",
    "kind": "card",
    "duration": 3.5,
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
    "plan": 6.0,
    "audio_start": 1.0,
    "tail": 2.8,
    "narration": (
        "One bundle, three ways to check it: the app you just used, a Cypher "
        "export, and a store replayed by the native Relate engine."
    ),
    "title": "One property graph.",
    "kicker": "Zero keys \u00b7 Zero servers \u00b7 Runs in the browser",
    "tagline": "Export .rl / .cypher, then verify it against the native engine.",
    "footer": "github.com/joffinranjith/ripplegraph",
}

SCENES = [
    {
        "id": "s1",
        "chapter": "01 \u00b7 The problem",
        "plan": 15.0,
        "audio_start": 1.8,
        "tail": 3.2,
        "narration": (
            "A payments gateway, three problems at once: a critical CVE, two "
            "architecture rules being broken, and a refactor due. None of those "
            "live in the same tool today."
        ),
        "beats": [
            {"at": 1.0, "do": "focus", "sel": "canvas", "fx": 0.36, "fy": 0.44},
            {"at": 3.2, "do": "focus", "sel": "canvas", "fx": 0.63, "fy": 0.29},
            {"at": 5.6, "do": "focus", "sel": "header", "fx": 0.74, "fy": 0.5},
            {"at": 7.8, "do": "focus", "sel": "canvas", "fx": 0.45, "fy": 0.64},
            {"at": 9.8, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.24},
            {"at": 11.8, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.46},
            {"at": 13.4, "do": "focus", "sel": "header", "fx": 0.62, "fy": 0.45},
        ],
        "hold": "One repo, every question answered from the same graph.",
    },
    {
        "id": "s2",
        "chapter": "02 \u00b7 Blast radius",
        "plan": 15.8,
        "audio_start": 1.4,
        "tail": 4.0,
        "narration": (
            "One function, signPayload. RippleGraph walks five hops both ways, and "
            "separates what breaks downstream from what this depends on upstream. "
            "Three public endpoints, risk eighty."
        ),
        "beats": [
            {"at": 1.2, "do": "nodeClick", "label": "Symbol signPayload"},
            {"at": 3.2, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.15},
            {"at": 5.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.29},
            {"at": 7.2, "do": "scroll", "sel": "aside", "dy": 330},
            {"at": 9.0, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.45},
            {"at": 11.2, "do": "scroll", "sel": "aside", "dy": 300},
            {"at": 13.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.5},
        ],
        "hold": "Downstream impact and upstream callers, never mixed.",
    },
    {
        "id": "s3",
        "chapter": "03 \u00b7 Proof by query",
        "plan": 15.0,
        "audio_start": 1.4,
        "tail": 4.0,
        "narration": (
            "The Cypher console runs the same graph. One hop from a CVSS nine point "
            "eight to a public webhook \u2014 and this is the exact envelope the "
            "native Relate engine returns."
        ),
        "beats": [
            {"at": 1.3, "do": "click", "role": "button", "name": "Cypher Console", "exact": True},
            {"at": 2.9, "do": "click", "role": "button", "name": "Run", "exact": True},
            {"at": 4.6, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.42},
            {"at": 6.6, "do": "click", "role": "button", "name": "relate CLI bytes"},
            {"at": 8.4, "do": "scroll", "sel": "aside", "dy": 280},
            {"at": 10.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.5},
            {"at": 12.6, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.22},
        ],
        "hold": "Same envelope the native engine returns, byte for byte.",
    },
    {
        "id": "s4",
        "chapter": "04 \u00b7 Multi-agent collision",
        "plan": 15.8,
        "audio_start": 1.4,
        "tail": 5.0,
        "narration": (
            "Now three agents. Agent Security tries to write applyDiscounts \u2014 a "
            "different file, a different module. It is blocked: three hops through "
            "the call graph."
        ),
        "beats": [
            {"at": 0.9, "do": "click", "role": "button", "name": "Load Winning Demo Scenario"},
            {"at": 2.9, "do": "click", "role": "menuitem", "name": "Multi-Agent Swarm"},
            {"at": 4.6, "do": "click", "role": "button", "name": "War Room", "exact": True},
            {"at": 6.4, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.26},
            {"at": 7.8, "do": "click", "role": "button", "name": "Simulate Collision"},
            {"at": 10.0, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.55},
            {"at": 12.0, "do": "scroll", "sel": "aside", "dy": 260},
            {"at": 13.9, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.38},
        ],
        "hold": "Agent-Security blocked three hops from the file it wants.",
    },
    {
        "id": "s5",
        "chapter": "05 \u00b7 Governance and close",
        "plan": 17.0,
        "audio_start": 1.4,
        "tail": 4.6,
        "narration": (
            "Governance is a path, not a tag. Every fix is a real graph patch, so the "
            "score moves because the graph changed. Zero keys, zero servers, one "
            "property graph."
        ),
        "beats": [
            {"at": 1.2, "do": "click", "role": "button", "name": "Load Winning Demo Scenario"},
            {"at": 2.4, "do": "click", "role": "menuitem", "name": "FinCore Gateway"},
            {"at": 4.0, "do": "click", "role": "button", "name": "ADR & CVE"},
            {"at": 5.6, "do": "fix", "id": "ADR-004"},
            {"at": 8.2, "do": "fix", "id": "CVE-2026-4189"},
            {"at": 10.8, "do": "focus", "sel": "aside", "fx": 0.5, "fy": 0.12},
            {"at": 12.4, "do": "click", "role": "button", "name": "Blast Radius", "exact": True},
            {"at": 14.2, "do": "focus", "sel": "header", "fx": 0.62, "fy": 0.45},
        ],
        "hold": "Two real patches: score 56 to 81, because the graph changed.",
    },
]


def clip_length(scene: dict, narration_seconds: float | None) -> float:
    """Final on-screen length for a clip."""
    if narration_seconds is None:
        return float(scene.get("plan") or scene["duration"])
    need = scene["audio_start"] + narration_seconds + scene["tail"]
    return round(max(float(scene["plan"]), need), 3)
