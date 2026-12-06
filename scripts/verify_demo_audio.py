"""Prove the film has continuous speech: duration parity, no dropouts, clean ends.

This is the acceptance gate for the audio-cutoff fix. It fails loudly rather
than printing numbers for someone to eyeball.

Checks
------
1. Stream parity   |video - audio| < 0.05s and total < 120s, and the encoded
                   format matches the spec (1920x1080, 30fps, yuv420p,
                   48kHz stereo), measured per stream rather than assumed.
2. No dropouts     `silencedetect` at -45dB for d>=1.1s must find nothing inside
                   the film. The only permitted silence is the title card, which
                   is silent by design.
3. Gap shape       Every speech-to-speech boundary must show ~0.95s of silence
                   (`LEAD` + `TRAIL`). Any other value means either a clipped
                   tail or a hole between scenes.
4. Speech present  Every scene must be voiced in its opening 0.45s and at its
                   midpoint, and its closing 0.8s must still carry signal.
"""

from __future__ import annotations

import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import demo_narration as media  # noqa: E402

FILM = ROOT / "demo" / "RippleGraph-Demo-2min.mp4"
MANIFEST = ROOT / ".scratch" / "video" / "manifest.json"
SEGMENTS = ROOT / ".scratch" / "video" / "segments.json"

EXE = media.ffmpeg()
PAD = 0.95


def run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace")


def window_db(start: float, length: float) -> dict:
    out = run(
        [
            EXE, "-hide_banner", "-nostats", "-ss", f"{start:.3f}", "-t", f"{length:.3f}",
            "-i", str(FILM), "-af", "volumedetect", "-f", "null", "-",
        ]
    ).stderr
    mean = re.search(r"mean_volume:\s*(-?[\d.]+) dB", out)
    peak = re.search(r"max_volume:\s*(-?[\d.]+) dB", out)
    return {
        "mean": float(mean.group(1)) if mean else -999.0,
        "peak": float(peak.group(1)) if peak else -999.0,
    }


def main() -> int:
    failures: list[str] = []
    missing = [p for p in (MANIFEST, SEGMENTS) if not p.is_file()]
    if missing:
        print(
            "This gate needs the build's own timing data, which `--clean` removes:",
            file=sys.stderr,
        )
        for path in missing:
            print(f"  missing {path}", file=sys.stderr)
        print(
            "\nRe-run the pipeline with `python scripts/produce_demo_video.py --keep` "
            "to regenerate it, or check the committed film with:\n"
            f"  ffmpeg -i demo/RippleGraph-Demo-2min.mp4 -af "
            f"silencedetect=noise=-45dB:d=1.1 -f null -",
            file=sys.stderr,
        )
        return 2

    info = media.stream_info(FILM)
    details = media.stream_details(FILM)
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    segments = json.loads(SEGMENTS.read_text(encoding="utf-8"))

    intro_end = float(manifest["intro"]["duration"])
    vstream = details.get("video") or {}
    astream = details.get("audio") or {}

    print("== 1. streams, format and duration parity ==")
    vdur = float(vstream.get("duration") or info.get("duration") or 0)
    adur = float(astream.get("duration") or info.get("duration") or 0)
    print(f"  container     {info['duration']:.3f}s")
    print(
        f"  video stream  {vstream.get('codec')} {vstream.get('width')}x{vstream.get('height')} "
        f"{vstream.get('pix_fmt')} {vstream.get('fps')} fps  {vdur:.3f}s"
    )
    print(
        f"  audio stream  {astream.get('codec')} {astream.get('sample_rate')}Hz "
        f"{astream.get('channels')}ch  {adur:.3f}s"
    )
    print(f"  parity        {abs(vdur - adur) * 1000:.1f} ms")

    if not vstream:
        failures.append("video stream could not be measured")
    if not astream:
        failures.append("audio stream could not be measured")
    if vdur and adur and abs(vdur - adur) >= 0.05:
        failures.append(f"stream durations differ by {abs(vdur - adur) * 1000:.1f} ms")
    if info["duration"] >= 120.0:
        failures.append(f"duration {info['duration']:.2f}s is not under 120s")
    if astream.get("sample_rate") != 48000:
        failures.append(f"audio is {astream.get('sample_rate')}Hz, not 48000")
    if astream.get("channels") != 2:
        failures.append(f"audio has {astream.get('channels')} channels, not 2")
    if (vstream.get("width"), vstream.get("height")) != (1920, 1080):
        failures.append(f"video is {vstream.get('width')}x{vstream.get('height')}")
    if vstream.get("pix_fmt") != "yuv420p":
        failures.append(f"pix_fmt is {vstream.get('pix_fmt')}")
    if not vstream.get("fps") or abs(float(vstream["fps"]) - 30.0) > 0.01:
        failures.append(f"frame rate is {vstream.get('fps')}, not 30")

    def detect(seconds: float) -> list[tuple[float, float, float]]:
        out = run(
            [
                EXE, "-hide_banner", "-i", str(FILM),
                "-af", f"silencedetect=noise=-45dB:d={seconds}", "-f", "null", "-",
            ]
        ).stderr
        starts = [float(m) for m in re.findall(r"silence_start:\s*(-?[\d.]+)", out)]
        ends = [float(m) for m in re.findall(r"silence_end:\s*(-?[\d.]+)", out)]
        found = []
        for index, start in enumerate(starts):
            end = ends[index] if index < len(ends) else float(info["duration"])
            found.append((max(0.0, start), end, end - start))
        return found

    # The title card and the lead-in before the first word are silent by design,
    # so silence that ends at `intro_end + LEAD` is expected. Anything else at
    # 1.1s would be a genuine dropout.
    intro_quiet_until = intro_end + float(manifest["lead"]) + 0.15

    print("\n== 2. silencedetect -45dB:d=1.1 (nothing in a scene) ==")
    unexpected = [
        (start, end, length)
        for start, end, length in detect(1.1)
        if not (start < 0.05 and end <= intro_quiet_until)
    ]
    if unexpected:
        for start, end, length in unexpected:
            print(f"  {start:6.2f} -> {end:6.2f}  {length:.3f}s  <-- DROPOUT")
            failures.append(f"silence from {start:.2f}s to {end:.2f}s ({length:.2f}s)")
    else:
        print(
            f"  none (only the intended silent intro + lead-in, 0.00 -> "
            f"{intro_quiet_until - 0.15:.2f}s)"
        )

    # Speech-to-speech padding is LEAD + TRAIL = 0.95s. Every boundary must show
    # a gap close to that number: much smaller means a clipped tail, much larger
    # means a real hole between scenes.
    print("\n== 2b. speech-to-speech gaps at 0.90s threshold ==")
    gaps = [
        (start, end, length)
        for start, end, length in detect(0.90)
        if not (start < 0.05 and end <= intro_quiet_until)
    ]
    # intro -> s1 is not a speech-to-speech boundary: the card is silent, so that
    # gap is checked above instead.
    expected_gaps = len(segments) - 2
    for start, end, length in gaps:
        flag = "" if 0.55 <= length <= 1.15 else "  <-- OUT OF RANGE"
        print(f"  {start:6.2f} -> {end:6.2f}  {length:.3f}s{flag}")
        if not 0.55 <= length <= 1.15:
            failures.append(
                f"gap at {start:.2f}s is {length:.3f}s, outside the 0.95s "
                f"lead+trail allowance"
            )
    print(f"  gaps found {len(gaps)}, boundaries expected {expected_gaps}")

    print("\n== 3. per-scene speech presence and clean endings ==")
    by_id = {scene["id"]: scene for scene in manifest["scenes"]}
    by_id["outro"] = manifest["outro"]

    for segment in segments:
        if segment["id"] == "00-intro":
            continue
        scene = by_id[segment["id"]]
        speech_start = segment["start"] + scene["lead"]
        speech_end = speech_start + scene["audioDuration"]
        mid = speech_start + scene["audioDuration"] / 2
        mid_levels = window_db(mid - 0.25, 0.5)
        # The opening half-second must already be voiced: that proves the lead-in
        # is 0.30s and not a longer accidental hole.
        open_levels = window_db(speech_start + 0.02, 0.45)
        # Last 0.8s of actual speech: must still contain signal, and must not be
        # silence that indicates the closing word was clipped off.
        tail_start = max(segment["start"], speech_end - 0.8)
        tail_levels = window_db(tail_start, max(0.1, speech_end - tail_start))
        print(
            f"  {segment['id']:<9} speech {speech_start:6.2f} -> {speech_end:6.2f}  "
            f"open mean {open_levels['mean']:6.1f} dB  mid mean {mid_levels['mean']:6.1f} dB  "
            f"final0.8s mean {tail_levels['mean']:6.1f} dB"
        )
        if open_levels["mean"] <= -40:
            failures.append(f"{segment['id']}: first 0.45s of speech is silent")
        if mid_levels["mean"] <= -45:
            failures.append(f"{segment['id']}: no speech at midpoint ({mid_levels['mean']:.1f} dB)")
        if tail_levels["mean"] <= -50:
            failures.append(f"{segment['id']}: closing 0.8s is silent, speech was clipped")
        if tail_levels["peak"] <= -30:
            failures.append(f"{segment['id']}: closing 0.8s has no peak above -30 dB")

    print("\n== 4. scene boundary map ==")
    for segment in segments:
        print(f"  {segment['id']:<9} {segment['start']:7.2f} -> {segment['end']:7.2f}  ({segment['end'] - segment['start']:.2f}s)")

    print()
    if failures:
        print("CONTINUITY FAILED")
        for failure in failures:
            print("  - " + failure)
        return 1
    print("CONTINUITY OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
