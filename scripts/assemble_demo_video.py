"""Mux the recorded clips with narration and write the final demo artefacts.

Reads .scratch/video/manifest.json + recording.json, trims each clip's lead-in,
muxes its narration at the manifest's audio offset, concatenates everything,
and writes:

    demo/RippleGraph-Demo-2min.mp4   libx264, crf 20, yuv420p, faststart, aac 192k
    demo/captions.srt                one cue per caption chunk, media-relative

Every claim it prints is measured from the produced file with ffmpeg, so the
duration and stream checks in the final report are real.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import demo_narration as media  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORK = ROOT / ".scratch" / "video"
CLIPS = WORK / "clips"
AUDIO = WORK / "audio"
MUXED = WORK / "muxed"
DEMO = ROOT / "demo"
FINAL = DEMO / "RippleGraph-Demo-2min.mp4"
CAPTIONS = DEMO / "captions.srt"


def load(name: str) -> dict:
    path = WORK / name
    if not path.is_file():
        raise SystemExit(f"Missing {path}. Run the previous stage first.")
    return json.loads(path.read_text(encoding="utf-8"))


def ff(*args: str) -> None:
    completed = media.run([media.ffmpeg(), "-y", "-hide_banner", "-loglevel", "error", *args])
    if completed.returncode != 0:
        raise RuntimeError(f"ffmpeg failed: {' '.join(args)}\n{completed.stderr[-2000:]}")


def mux(record: dict, manifest_scene: dict, narration_seconds: float | None, shape: dict) -> pathlib.Path:
    """Trim the lead-in, lay the voice at audio_start, pad to the clip length."""
    source = pathlib.Path(record["video"])
    length = manifest_scene["clip"]
    lead = float(record.get("lead") or 0)
    out = MUXED / f"{record['id']}.mp4"
    width, height, fps = shape["width"], shape["height"], shape["fps"]

    args = ["-ss", f"{lead:.3f}", "-t", f"{length:.3f}", "-i", str(source)]
    if narration_seconds:
        voice = AUDIO / manifest_scene["audioFile"]
        args += ["-i", str(voice)]
        # Delay the voice by audio_start, pad the video with its last frame so
        # the stream is exactly `length` whether or not it ran short.
        args += [
            "-filter_complex",
            f"[0:v]trim=duration={length:.3f},setpts=PTS-STARTPTS,"
            f"tpad=stop_mode=clone:stop_duration={length:.3f},"
            f"scale={width}:{height},setsar=1,fps={fps}[v];"
            f"[1:a]adelay={int(manifest_scene['audio_start'] * 1000)}|{int(manifest_scene['audio_start'] * 1000)},"
            f"apad=whole_dur={length:.3f},atrim=duration={length:.3f},"
            f"aresample=48000,aformat=channel_layouts=stereo[a]",
            "-map", "[v]", "-map", "[a]",
        ]
    else:
        args += [
            "-filter_complex",
            f"[0:v]trim=duration={length:.3f},setpts=PTS-STARTPTS,"
            f"tpad=stop_mode=clone:stop_duration={length:.3f},"
            f"scale={width}:{height},setsar=1,fps={fps}[v]",
            "-map", "[v]",
        ]

    args += [
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
        "-t", f"{length:.3f}", str(out),
    ]
    ff(*args)
    return out


def cards(clip_id: str, clip_seconds: float) -> pathlib.Path:
    """A title card carries no voice, so it is only trimmed and normalised."""
    source = CLIPS / f"{clip_id}.webm"
    out = MUXED / f"{clip_id}.mp4"
    information = media.stream_info(source)
    lead = max(0.0, (information["duration"] or clip_seconds) - clip_seconds)
    ff(
        "-ss", f"{lead:.3f}", "-t", f"{clip_seconds:.3f}", "-i", str(source),
        "-filter_complex",
        f"[0:v]scale=1920:1080,setsar=1,fps=25,"
        f"tpad=stop_mode=clone:stop_duration={clip_seconds:.3f}[v];"
        f"anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={clip_seconds:.3f}[a]",
        "-map", "[v]", "-map", "[a]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "192k",
        "-t", f"{clip_seconds:.3f}", str(out),
    )
    return out


def srt_time(seconds: float) -> str:
    total = max(0.0, seconds)
    hours = int(total // 3600)
    minutes = int((total % 3600) // 60)
    remainder = total % 60
    whole = int(remainder)
    millis = int(round((remainder - whole) * 1000))
    if millis == 1000:
        whole += 1
        millis = 0
    return f"{hours:02d}:{minutes:02d}:{whole:02d},{millis:03d}"


def write_captions(manifest: dict) -> int:
    cues: list[tuple[float, float, str]] = []
    cursor = float(manifest["intro"]["duration"])
    for scene in manifest["scenes"]:
        for caption in scene.get("captions", []):
            start = cursor + caption["at"]
            end = cursor + caption.get("until", caption["at"] + 2)
            cues.append((start, end, caption["text"]))
        # The closing line is spoken on screen but not in the voice track, so it
        # must be in the SRT too — otherwise the subtitle file disagrees with the
        # picture it is shipped beside.
        if scene.get("hold"):
            spoken_end = scene["audio_start"] + scene["narration"]
            start = cursor + min(scene["clip"] - 1.2, spoken_end + 0.45)
            cues.append((start, cursor + scene["clip"], scene["hold"]))
        cursor += scene["clip"]
    for caption in manifest["outro"].get("captions", []):
        start = cursor + caption["at"]
        end = cursor + caption.get("until", caption["at"] + 2)
        cues.append((start, end, caption["text"]))

    lines = []
    for index, (start, end, text) in enumerate(cues, 1):
        lines.append(str(index))
        lines.append(f"{srt_time(start)} --> {srt_time(end)}")
        lines.append(text)
        lines.append("")
    CAPTIONS.write_text("\n".join(lines), encoding="utf-8")
    return len(cues)


def main() -> int:
    manifest = load("manifest.json")
    recording = load("recording.json")
    if recording.get("problems"):
        print("Recording reported problems:", file=sys.stderr)
        for problem in recording["problems"]:
            print("  - " + problem, file=sys.stderr)
        return 1

    by_id = {item["id"]: item for item in recording["recorded"]}
    required = ["00-intro"] + [scene["id"] for scene in manifest["scenes"]] + ["outro"]
    missing = [key for key in required if key not in by_id]
    if missing:
        print(f"Missing recordings: {', '.join(missing)}", file=sys.stderr)
        return 1

    MUXED.mkdir(parents=True, exist_ok=True)
    for stale in MUXED.glob("*.mp4"):
        stale.unlink()

    parts = []
    parts.append(cards("00-intro", manifest["intro"]["duration"]))
    shape = {"width": manifest["width"], "height": manifest["height"], "fps": manifest["fps"]}
    for scene in manifest["scenes"]:
        parts.append(mux(by_id[scene["id"]], scene, scene["narration"], shape))
        print(f"  muxed {scene['id']} ({scene['clip']:.2f}s)")
    parts.append(mux(by_id["outro"], manifest["outro"], manifest["outro"]["narration"], shape))
    print(f"  muxed outro ({manifest['outro']['clip']:.2f}s)")

    listing = MUXED / "concat.txt"
    listing.write_text("".join(f"file '{part.as_posix()}'\n" for part in parts), encoding="utf-8")

    DEMO.mkdir(parents=True, exist_ok=True)
    ff(
        "-f", "concat", "-safe", "0", "-i", str(listing),
        "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p",
        "-profile:v", "high", "-level", "4.2", "-g", "50", "-keyint_min", "25",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
        "-movflags", "+faststart", "-shortest", str(FINAL),
    )

    cues = write_captions(manifest)
    information = media.stream_info(FINAL)
    size_mb = FINAL.stat().st_size / 1024 / 1024

    print(f"\n  {FINAL.relative_to(ROOT)}")
    print(f"  {information.get('width')}x{information.get('height')}  {information.get('fps')} fps")
    print(f"  duration {information['duration']:.3f}s  ({information['duration'] / 60:.2f} min)")
    print(f"  streams: video={information['video']} audio={information['audio']}")
    print(f"  size {size_mb:.2f} MB")
    print(f"  {CAPTIONS.relative_to(ROOT)}: {cues} cues")

    failures = []
    if not information["video"]:
        failures.append("no video stream")
    if not information["audio"]:
        failures.append("no audio stream")
    if (information.get("width"), information.get("height")) != (1920, 1080):
        failures.append(f"resolution is {information.get('width')}x{information.get('height')}")
    if information["duration"] >= 120:
        failures.append(f"duration {information['duration']:.2f}s is not under 120s")
    if cues == 0:
        failures.append("captions.srt is empty")

    if failures:
        print("\nASSEMBLY FAILED", file=sys.stderr)
        for failure in failures:
            print("  - " + failure, file=sys.stderr)
        return 1
    print("\nASSEMBLY OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
