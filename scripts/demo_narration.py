"""Narration synthesis and media helpers for the demo pipeline.

Kept separate from the assembler so the tricky, network-touching part (TTS) can
be run and inspected on its own: `python scripts/demo_narration.py`.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

import demo_storyboard as storyboard

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORK = ROOT / ".scratch" / "video"
AUDIO = WORK / "audio"


def ffmpeg() -> str:
    try:
        import imageio_ffmpeg
    except ImportError:  # pragma: no cover - dependency hint
        raise SystemExit("imageio-ffmpeg is missing: python -m pip install imageio-ffmpeg")
    return imageio_ffmpeg.get_ffmpeg_exe()


def run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")


def probe_duration(path: pathlib.Path) -> float:
    completed = run([ffmpeg(), "-hide_banner", "-i", str(path)])
    for line in completed.stderr.splitlines():
        if "Duration:" in line:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            hours, minutes, seconds = stamp.split(":")
            return round(int(hours) * 3600 + int(minutes) * 60 + float(seconds), 3)
    raise RuntimeError(f"No duration in ffmpeg output for {path}")


def stream_info(path: pathlib.Path) -> dict:
    """Return width/height/fps/duration for the first video stream."""
    completed = run([ffmpeg(), "-hide_banner", "-i", str(path)])
    text = completed.stderr
    info: dict = {"duration": None, "video": False, "audio": False}
    for line in text.splitlines():
        if "Duration:" in line and info["duration"] is None:
            stamp = line.split("Duration:")[1].split(",")[0].strip()
            hours, minutes, seconds = stamp.split(":")
            info["duration"] = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
        if "Video:" in line:
            info["video"] = True
            for token in line.split(","):
                token = token.strip()
                # Tokens look like "1920x1080 [SAR 1:1 DAR 16:9]" or "yuv420p".
                size = token.split()[0] if token else ""
                if "x" in size and size.split("x")[0].isdigit() and size.split("x")[1].isdigit():
                    width, height = size.split("x")[:2]
                    info["width"], info["height"] = int(width), int(height)
                if token.endswith("fps"):
                    try:
                        info["fps"] = float(token[:-3])
                    except ValueError:
                        pass
        if "Audio:" in line:
            info["audio"] = True
    return info


def frames(seconds: float) -> int:
    """Round a duration up to a whole number of frames."""
    import math

    return max(1, math.ceil(round(seconds * storyboard.FPS, 6)))


def captions(text: str, start: float, duration: float, max_chars: int = 46) -> list[dict]:
    """Split narration into readable on-screen chunks, timed by character share.

    The subtitle bar must match the voice it sits under, so chunks are timed by
    how much of the sentence they carry rather than by a fixed tick. Chunks stay
    under ``max_chars`` so the bar renders as one or two short lines, and a
    chunk never ends on a dash or a dangling conjunction.
    """
    import re

    words = text.replace("\u2014 ", ", ").split()
    chunks: list[str] = []
    line = ""
    for word in words:
        # Re-attach punctuation that was split from its word, so a chunk never
        # renders "webhook ,".
        joiner = "" if word in {",", ";", ":", ".", "?", "!"} else " "
        candidate = f"{line}{joiner}{word}".strip()
        if len(candidate) > max_chars and line:
            chunks.append(line)
            line = word
        else:
            line = candidate
    if line:
        chunks.append(line)

    # A trailing stub ("today.") reads badly alone; fold it back in.
    if len(chunks) > 1 and len(chunks[-1]) < 14:
        merged = f"{chunks[-2]} {chunks[-1]}"
        if len(merged) <= max_chars + 14:
            chunks = chunks[:-2] + [merged]

    total_chars = sum(len(chunk) for chunk in chunks) or 1
    result = []
    cursor = start
    for index, chunk in enumerate(chunks):
        share = len(chunk) / total_chars
        end = start + duration if index == len(chunks) - 1 else cursor + duration * share
        result.append({"at": round(cursor, 3), "until": round(end, 3), "text": chunk})
        cursor = end
    return result


async def voice(text: str, target: pathlib.Path) -> float:
    """Synthesise one line if it does not exist, then measure it."""
    import edge_tts

    if not target.is_file():
        communicate = edge_tts.Communicate(text, storyboard.VOICE, rate=storyboard.RATE)
        await communicate.save(str(target))
    return probe_duration(target)


async def synthesise() -> None:
    AUDIO.mkdir(parents=True, exist_ok=True)
    manifest_path = WORK / "manifest.json"
    previous = {}
    if manifest_path.is_file():
        try:
            previous = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            previous = {}

    scenes = []
    for scene in storyboard.SCENES:
        measured = await voice(scene["narration"], AUDIO / f"{scene['id']}.mp3")
        # Frame-trim every clip so the audio offset is exact on the grid.
        count = frames(storyboard.clip_length(scene, measured))
        merged = dict(scene)
        merged.pop("narration", None)
        merged.update(
            {
                "audioFile": f"{scene['id']}.mp3",
                "narration": measured,
                "frames": count,
                "clip": round(count / storyboard.FPS, 4),
                "captions": captions(scene["narration"], scene["audio_start"], measured),
            }
        )
        scenes.append(merged)
        print(f"  {scene['id']}: voice {measured:6.2f}s -> {count:4d} frames ({merged['clip']:6.2f}s)")

    outro = dict(storyboard.OUTRO)
    outro_text = outro["narration"]
    measured = await voice(outro_text, AUDIO / "outro.mp3")
    count = frames(storyboard.clip_length({"plan": outro["plan"], "audio_start": outro["audio_start"], "tail": outro["tail"]}, measured))
    outro.pop("narration", None)
    outro.update(
        {
            "audioFile": "outro.mp3",
            "narration": measured,
            "frames": count,
            "clip": round(count / storyboard.FPS, 4),
            "captions": captions(outro_text, outro["audio_start"], measured),
        }
    )
    print(f"  outro: voice {measured:6.2f}s -> {count:4d} frames ({outro['clip']:6.2f}s)")

    manifest = {
        "voice": storyboard.VOICE,
        "rate": storyboard.RATE,
        "width": storyboard.WIDTH,
        "height": storyboard.HEIGHT,
        "fps": storyboard.FPS,
        "intro": storyboard.INTRO,
        "outro": outro,
        "scenes": scenes,
    }

    manifest["total"] = round(
        storyboard.INTRO["duration"] + sum(scene["clip"] for scene in scenes) + outro["clip"],
        4,
    )
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    print(f"\n  intro {storyboard.INTRO['duration']:.2f}s")
    print(f"  TOTAL {manifest['total']:.2f}s (must stay under 120.0)")
    if manifest["total"] >= 120:
        raise SystemExit(f"Storyboard is {manifest['total']:.2f}s, over the 120s cap")
    if previous.get("total") and abs(previous["total"] - manifest["total"]) > 0.01:
        print(f"  (previous run was {previous['total']:.2f}s)")
    print(f"  manifest -> {manifest_path.relative_to(ROOT)}")


def main() -> int:
    if sys.argv[1:] and sys.argv[1] not in {"all", "narrate", "--force"}:
        print(f"usage: python {pathlib.Path(__file__).name} [narrate]", file=sys.stderr)
        return 2
    if "--force" in sys.argv:
        for stale in (AUDIO.glob("*.mp3") if AUDIO.is_dir() else []):
            stale.unlink()
    import asyncio

    print("Synthesising narration with edge-tts ...")
    asyncio.run(synthesise())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
